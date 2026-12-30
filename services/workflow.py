"""Persistent, permission checked day 1–18 workflow. Amount formulas remain in pricing_engine."""
import hashlib
import io
import json
import math
import re
import secrets
import sqlite3
import threading
import time
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree

from flask import Blueprint, current_app, g, jsonify, request, send_file, session
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.exceptions import HTTPException
from llm import cloud_qwen
from agents import cloud_runtime
from pricing_engine import value_three_methods, pledge_finance

bp = Blueprint('workflow', __name__)
ROOT = Path(__file__).resolve().parents[1]
RULES = json.loads((ROOT / 'rules/checklist.json').read_text(encoding='utf-8'))
RULE_VERSION = RULES['version']
ENGINE_VERSION = 'V3.18-' + hashlib.sha256((ROOT / 'pricing_engine.py').read_bytes()).hexdigest()[:12]
LOCK = threading.RLock()
KINDS = {'source': '数据来源', 'authorization': '经营授权', 'income': '收入合同', 'cost': '成本说明', 'comparable': '可比材料', 'other': '其他说明'}
FIELDS = {
    'sourceDescription': ('数据来源', 'text', 'source'), 'authorizedPurpose': ('授权用途', 'text', 'authorization'),
    'authorizationExpiry': ('授权截止日期', 'date', 'authorization'),
    'resetCost': ('重置成本', 'number', 'cost'), 'newRate': ('成新率', 'ratio', 'cost'),
    'annualIncome': ('年净收益', 'number', 'income'), 'discountRate': ('折现率', 'ratio', 'income'),
    'years': ('收益期', 'number', 'income'), 'growth': ('年增长率', 'ratio', 'income'),
    'unitPrice': ('可比单价', 'number', 'comparable'), 'quantity': ('可比数量', 'number', 'comparable'),
    'adjust': ('可比性调整系数', 'number', 'comparable'),
    'cashflow': ('可用于偿债现金流', 'number', 'income'), 'debtService': ('同期到期本息', 'number', 'income')}
V_KEYS = ['resetCost', 'newRate', 'annualIncome', 'discountRate', 'years', 'growth', 'unitPrice', 'quantity', 'adjust', 'wCost', 'wIncome', 'wMarket']
P_KEYS = ['pledgeRatio', 'years', 'rate', 'covReq', 'warn', 'stress1', 'stress2']


class Problem(Exception):
    def __init__(self, code, message, status=400):
        self.code, self.message, self.status = code, message, status


def now():
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds')


def uid():
    return uuid.uuid4().hex


def dump(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


@contextmanager
def db():
    conn = sqlite3.connect(current_app.config['WORKFLOW_DB'], timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init(app):
    folder = Path(app.config.get('WORKFLOW_STORAGE', ROOT / 'instance'))
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'materials').mkdir(exist_ok=True)
    app.config.setdefault('WORKFLOW_DB', str(folder / 'workflow.sqlite3'))
    app.config['WORKFLOW_STORAGE'] = str(folder)
    if not app.config.get('SECRET_KEY'):
        key_file = folder / 'session.key'
        try:
            with key_file.open('x', encoding='ascii') as out:
                out.write(secrets.token_hex(32))
        except FileExistsError:
            pass
        app.config['SECRET_KEY'] = key_file.read_text(encoding='ascii')
    app.config.update(MAX_CONTENT_LENGTH=21 * 1024 * 1024, SESSION_COOKIE_HTTPONLY=True,
                      SESSION_COOKIE_SAMESITE='Strict', PERMANENT_SESSION_LIFETIME=timedelta(hours=8))
    with app.app_context(), db() as conn:
        conn.executescript('''
        CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE, password TEXT, role TEXT, tenant TEXT, created TEXT);
        CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id), name TEXT, subject TEXT, product TEXT,
          purpose TEXT, financing REAL, data_type TEXT, simulated INTEGER, state TEXT, revision INTEGER DEFAULT 0, analysis_revision INTEGER,
          findings TEXT DEFAULT '[]', candidates TEXT DEFAULT '[]', confirmation TEXT, created TEXT);
        CREATE TABLE IF NOT EXISTS members(project TEXT REFERENCES projects(id), user TEXT REFERENCES users(id), PRIMARY KEY(project,user));
        CREATE TABLE IF NOT EXISTS materials(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), kind TEXT, name TEXT, version INTEGER,
          sha TEXT, path TEXT, active INTEGER, parse_status TEXT, created TEXT);
        CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY, material TEXT REFERENCES materials(id), location TEXT, quote TEXT);
        CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), actor TEXT, revision INTEGER, mode TEXT,
          status TEXT, idempotency TEXT, calls TEXT DEFAULT '[]', error TEXT, started TEXT, result TEXT, UNIQUE(project,idempotency));
        CREATE UNIQUE INDEX IF NOT EXISTS one_active_task ON tasks(project) WHERE status='running';
        CREATE TABLE IF NOT EXISTS calculations(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), revision INTEGER, version INTEGER,
          actor TEXT, inputs TEXT, output TEXT, engine TEXT, rules TEXT, created TEXT);
        CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT, project TEXT, action TEXT, result TEXT,
          rules TEXT, task TEXT, created TEXT);
        CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
        ''')
        cloud_runtime.migrate(conn)
        from services import analysis as project_analysis
        project_analysis.migrate(conn)
        from services import delivery
        delivery.migrate(conn)
        from services import agent_project
        agent_project.migrate(conn)
        conn.execute("UPDATE tasks SET status='failed', error='旧版任务中断，请重新提交' WHERE status='running' AND runtime IS NULL")
        cloud_runtime.recover_expired(conn)
        conn.execute("DROP INDEX IF EXISTS one_active_task")
        conn.execute("CREATE UNIQUE INDEX one_active_task ON tasks(project) WHERE status IN ('running','queued')")
    app.config.setdefault('WORKFLOW_TASK_TIMEOUT', 180)
    app.register_blueprint(bp)
    cloud_runtime.start_scheduler(app)


def audit(conn, action, project=None, result='ok', task=None, actor=None):
    conn.execute('INSERT INTO audit(actor,project,action,result,rules,task,created) VALUES(?,?,?,?,?,?,?)',
                 (actor or getattr(g, 'user', {}).get('id'), project, action, result, RULE_VERSION, task, now()))


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise Problem('INVALID_JSON', '请求应为 JSON 对象')
    return data


def text(data, key, maximum=200, required=True):
    value = data.get(key, '')
    if not isinstance(value, str) or len(value.strip()) > maximum or (required and not value.strip()):
        raise Problem('INVALID_FIELD', f'{key} 必须填写且长度不超过 {maximum}')
    return value.strip()


def number(value, label, lo=0, hi=1e9):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not lo <= value <= hi:
        raise Problem('INVALID_NUMBER', f'{label} 必须为 {lo} 至 {hi} 的有限数值')
    return value


def reviewer():
    if g.user['role'] not in ('reviewer', 'admin'):
        raise Problem('REVIEWER_REQUIRED', '该操作需要审核人员', 403)


def project(conn, project_id):
    row = conn.execute('SELECT p.* FROM projects p JOIN members m ON p.id=m.project WHERE p.id=? AND m.user=?', (project_id, g.user['id'])).fetchone()
    if not row:
        raise Problem('PROJECT_ACCESS_DENIED', '项目不存在或未获访问授权', 404)
    return dict(row)


def changed(conn, project_id):
    conn.execute("UPDATE projects SET revision=revision+1, confirmation=NULL, analysis_revision=NULL, state='待核验' WHERE id=?", (project_id,))
    conn.execute("UPDATE tasks SET status='stale', error='材料版本已变化，请重新分析',lease=NULL WHERE project=? AND status IN ('running','queued','interrupted','failed')", (project_id,))


def no_running_task(conn, pid):
    if conn.execute("SELECT 1 FROM tasks WHERE project=? AND status IN ('running','queued')", (pid,)).fetchone():
        raise Problem('TASK_RUNNING', '当前核验尚未完成，请等待或取消后再操作', 409)


@bp.before_request
def security():
    if request.method not in ('GET', 'HEAD', 'OPTIONS'):
        token = session.get('csrf')
        if not token or not secrets.compare_digest(request.headers.get('X-CSRF-Token', ''), token):
            raise Problem('CSRF_FAILED', '会话已失效，请刷新页面重新登录', 403)
    public = {'workflow.auth_session', 'workflow.setup', 'workflow.login', 'workflow.register'}
    if request.endpoint not in public:
        with db() as conn:
            row = conn.execute('SELECT id,username,role,tenant FROM users WHERE id=?', (session.get('user'),)).fetchone()
        if not row:
            raise Problem('LOGIN_REQUIRED', '请先登录尽调工作台', 401)
        g.user = dict(row)


@bp.errorhandler(Problem)
def problem(exc):
    with db() as conn:
        audit(conn, request.endpoint, result=exc.code)
    return jsonify(code=exc.code, error=exc.message), exc.status


@bp.errorhandler(Exception)
def unexpected(exc):
    if isinstance(exc, HTTPException):
        return jsonify(code='REQUEST_REJECTED', error='请求无效或超过上传限制'), exc.code
    current_app.logger.error('Workflow failure: %s', type(exc).__name__)
    return jsonify(code='INTERNAL_ERROR', error='操作未完成，请检查输入后重试；业务记录未提交'), 500


@bp.route('/api/auth/session')
def auth_session():
    session.setdefault('csrf', secrets.token_urlsafe(32))
    with db() as conn:
        row = conn.execute('SELECT id,username,role,tenant FROM users WHERE id=?', (session.get('user'),)).fetchone()
        setup_required = not conn.execute('SELECT 1 FROM users LIMIT 1').fetchone()
    return jsonify(user=dict(row) if row else None, csrf=session['csrf'], setup_required=setup_required)


def credentials(data):
    username = text(data, 'username', 40)
    password = data.get('password')
    if not re.fullmatch(r'[\w.@-]{3,40}', username) or not isinstance(password, str) or not 10 <= len(password) <= 128:
        raise Problem('INVALID_CREDENTIALS', '账号需3–40个字母、数字或汉字，密码需10–128位')
    return username, password


@bp.route('/api/auth/setup', methods=['POST'])
def setup():
    if request.remote_addr not in ('127.0.0.1', '::1'):
        raise Problem('LOCAL_SETUP_ONLY', '初始化管理员仅可在本机操作', 403)
    username, password = credentials(body())
    with LOCK, db() as conn:
        if conn.execute('SELECT 1 FROM users LIMIT 1').fetchone():
            raise Problem('ALREADY_CONFIGURED', '管理员已初始化', 409)
        user = uid()
        conn.execute('INSERT INTO users VALUES(?,?,?,?,?,?)', (user, username, generate_password_hash(password), 'admin', uid(), now()))
        audit(conn, 'setup', actor=user)
    session.clear()
    session.update(user=user, csrf=secrets.token_urlsafe(32))
    return auth_session()


@bp.route('/api/auth/register', methods=['POST'])
def register():
    username, password = credentials(body())
    with LOCK, db() as conn:
        if not conn.execute('SELECT 1 FROM users LIMIT 1').fetchone():
            raise Problem('SETUP_REQUIRED', '请先初始化本机管理员')
        if conn.execute('SELECT 1 FROM users WHERE username=?', (username,)).fetchone():
            raise Problem('USERNAME_EXISTS', '账号已存在', 409)
        user = uid()
        conn.execute('INSERT INTO users VALUES(?,?,?,?,?,?)', (user, username, generate_password_hash(password), 'applicant', uid(), now()))
        audit(conn, 'register', actor=user)
    return jsonify(message='企业申请人账号已创建，请登录'), 201


@bp.route('/api/auth/login', methods=['POST'])
def login():
    data = body()
    username, password = credentials(data)
    with db() as conn:
        recent = conn.execute("SELECT count(*) FROM audit WHERE action='login' AND result=? AND created>?", ('failed:' + request.remote_addr, (datetime.now(timezone(timedelta(hours=8))) - timedelta(minutes=10)).isoformat())).fetchone()[0]
        if recent >= 10:
            raise Problem('LOGIN_RATE_LIMIT', '尝试过多，请10分钟后再试', 429)
        user = conn.execute('SELECT * FROM users WHERE username=?', (username,)).fetchone()
        valid = user and check_password_hash(user['password'], password)
        audit(conn, 'login', result='ok' if valid else 'failed:' + request.remote_addr, actor=user['id'] if valid else None)
    if not valid:
        raise Problem('LOGIN_FAILED', '账号或密码错误', 401)
    session.clear()
    session.update(user=user['id'], csrf=secrets.token_urlsafe(32))
    session.permanent = True
    return auth_session()


@bp.route('/api/auth/logout', methods=['POST'])
def logout():
    session.clear()
    return jsonify(ok=True)


@bp.route('/api/admin/users', methods=['GET', 'POST'])
def users():
    if g.user['role'] != 'admin':
        raise Problem('ADMIN_REQUIRED', '需要管理员权限', 403)
    with LOCK, db() as conn:
        if request.method == 'GET':
            return jsonify(users=[dict(r) for r in conn.execute('SELECT id,username,role FROM users ORDER BY created')])
        data = body()
        username, password = credentials(data)
        role = data.get('role', 'reviewer')
        if role not in ('applicant', 'reviewer'):
            raise Problem('INVALID_ROLE', '仅可创建申请人或审核人员')
        if conn.execute('SELECT 1 FROM users WHERE username=?', (username,)).fetchone():
            raise Problem('USERNAME_EXISTS', '账号已存在', 409)
        conn.execute('INSERT INTO users VALUES(?,?,?,?,?,?)', (uid(), username, generate_password_hash(password), role, uid(), now()))
        audit(conn, 'create_user')
    return jsonify(ok=True), 201


@bp.route('/api/workflow/config')
def config():
    return jsonify(kinds=KINDS, fields={k: {'label': v[0], 'type': v[1], 'kind': v[2]} for k, v in FIELDS.items()},
                   rules=RULES, engine_version=ENGINE_VERSION, model_service=cloud_qwen.status(), stage='Agent重构第6–10天',
                   limits={'model_calls':current_app.config.get('AGENT_MAX_MODEL_CALLS',12), 'tool_calls':current_app.config.get('AGENT_MAX_TOOL_CALLS',20),
                           'active_seconds':current_app.config.get('WORKFLOW_TASK_TIMEOUT',180), 'cost_cny':current_app.config.get('AGENT_COST_LIMIT',1.0)})


@bp.route('/api/rules')
def search_rules():
    query = request.args.get('q', '').strip()[:100]
    matched = [r for r in RULES['rules'] if not query or query.casefold() in dump(r).casefold()]
    return jsonify(version=RULE_VERSION, rules=matched, scope=RULES['scope'])


def create_project(conn, data):
    name, subject, product, purpose = [text(data, key) for key in ('name', 'subject', 'product', 'purpose')]
    data_type = data.get('data_type', 'enterprise')
    if data_type not in ('enterprise', 'public') or not isinstance(data.get('simulated', True), bool):
        raise Problem('INVALID_TYPE', '请明确企业/公共数据和模拟/真实资料标记')
    financing = number(data.get('financing', 0), '融资需求')
    pid = uid()
    conn.execute('INSERT INTO projects(id,owner,name,subject,product,purpose,financing,data_type,simulated,state,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                 (pid, g.user['id'], name, subject, product, purpose, financing, data_type, int(data.get('simulated', True)), '草稿', now()))
    conn.execute('INSERT INTO members VALUES(?,?)', (pid, g.user['id']))
    audit(conn, 'create_project', pid)
    return pid


@bp.route('/api/projects', methods=['GET', 'POST'])
def projects():
    with LOCK, db() as conn:
        if request.method == 'GET':
            from services.delivery import project_status
            rows=[]
            for r in conn.execute('SELECT p.* FROM projects p JOIN members m ON p.id=m.project WHERE m.user=? ORDER BY p.created DESC',(g.user['id'],)):
                item={k:r[k] for k in ('id','name','subject','state','simulated','revision','created')}
                item['delivery']=project_status(conn,dict(r));rows.append(item)
            return jsonify(projects=rows)
        pid = create_project(conn, body())
    return jsonify(id=pid), 201


@bp.route('/api/projects/<pid>')
def detail(pid):
    with db() as conn:
        p = project(conn, pid)
        for key in ('findings', 'candidates', 'confirmation'):
            p[key] = json.loads(p[key]) if p[key] else None
        p['materials'] = [dict(r) for r in conn.execute('SELECT id,kind,name,version,sha,active,parse_status,created FROM materials WHERE project=? ORDER BY created', (pid,))]
        p['evidence'] = [dict(r) for r in conn.execute('SELECT e.*,m.name,m.version,m.active,m.kind FROM evidence e JOIN materials m ON m.id=e.material WHERE m.project=? ORDER BY m.created,e.location', (pid,))]
        p['calculations'] = [dict(r) for r in conn.execute('SELECT * FROM calculations WHERE project=? ORDER BY version DESC', (pid,))]
        for record in p['calculations']:
            record['inputs'], record['output'] = json.loads(record['inputs']), json.loads(record['output'])
        p['tasks'] = [dict(r) for r in conn.execute('SELECT id,status,mode,error,started,revision FROM tasks WHERE project=? ORDER BY started DESC LIMIT 10', (pid,))]
        p['members'] = [dict(r) for r in conn.execute('SELECT u.id,u.username,u.role FROM users u JOIN members m ON u.id=m.user WHERE m.project=?', (pid,))]
        from services.delivery import project_status
        p['delivery'] = project_status(conn,project(conn,pid))
    return jsonify(p)


@bp.route('/api/projects/<pid>/members', methods=['POST'])
def assign(pid):
    data = body()
    with LOCK, db() as conn:
        p = project(conn, pid)
        if p['owner'] != g.user['id'] and g.user['role'] != 'admin':
            raise Problem('ASSIGN_DENIED', '仅项目所有者或已授权管理员可分配审核人员', 403)
        row = conn.execute("SELECT id FROM users WHERE username=? AND role IN ('reviewer','admin')", (text(data, 'username', 40),)).fetchone()
        if not row:
            raise Problem('USER_NOT_FOUND', '请填写已创建的审核人员账号')
        conn.execute('INSERT OR IGNORE INTO members VALUES(?,?)', (pid, row['id']))
        audit(conn, 'assign_member', pid)
    return jsonify(ok=True)


def parse_document(name, raw):
    ext = Path(name).suffix.lower()
    if ext in ('.txt', '.md'):
        try:
            content = raw.decode('utf-8-sig')
        except UnicodeDecodeError:
            try:
                content = raw.decode('gb18030')
            except UnicodeDecodeError:
                raise Problem('ENCODING_ERROR', '文本请使用 UTF-8 或 GB18030 编码')
        if '\x00' in content:
            raise Problem('INVALID_CONTENT', '文本中包含无效二进制内容')
        pages = [(None, content)]
    elif ext == '.docx':
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                if sum(i.file_size for i in archive.infolist()) > 40 * 1024 * 1024 or len(archive.infolist()) > 1000:
                    raise Problem('ZIP_LIMIT', 'DOCX 解压体积超限')
                root = ElementTree.fromstring(archive.read('word/document.xml'))
            ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
            pages = [(None, '\n'.join(''.join(t.text or '' for t in p.findall('.//w:t', ns)) for p in root.findall('.//w:p', ns)))]
        except (zipfile.BadZipFile, KeyError, ElementTree.ParseError):
            raise Problem('INVALID_DOCX', '文件不是可解析的 DOCX')
    elif ext == '.pdf':
        if not raw.startswith(b'%PDF-'):
            raise Problem('INVALID_PDF', '文件内容不是 PDF')
        try:
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw))
            if reader.is_encrypted or len(reader.pages) > 100:
                raise Problem('PDF_LIMIT', '不接受加密或超过100页的 PDF')
            pages = [(i + 1, page.extract_text() or '') for i, page in enumerate(reader.pages)]
        except Problem:
            raise
        except Exception:
            raise Problem('PDF_PARSE_FAILED', 'PDF 解析失败，请转成文本后提交')
    else:
        raise Problem('FILE_TYPE_DENIED', '支持 TXT、MD、DOCX 和含文本 PDF；扫描件请先OCR并人工核对')
    blocks = []
    if sum(len(content) for _, content in pages) > 200000:
        raise Problem('TEXT_LIMIT', '解析文本超过20万字，请拆分材料')
    for page, content in pages:
        for index, paragraph in enumerate(re.split(r'\n+', content), 1):
            paragraph = paragraph.strip()
            if paragraph:
                # Long paragraphs retain deterministic segment offsets.
                for offset in range(0, len(paragraph), 1000):
                    blocks.append(((f'第{page}页，' if page else '') + f'第{index}段，字符{offset + 1}', paragraph[offset:offset + 1000]))
    if not blocks:
        raise Problem('OCR_REQUIRED', '没有可引用文本；扫描材料请先OCR并核对原文')
    return blocks


def store_material(conn, pid, kind, name, raw, replaces=None):
    if kind not in KINDS:
        raise Problem('INVALID_KIND', '材料用途无效')
    if not raw or len(raw) > 20 * 1024 * 1024 or not isinstance(name,str) or not name or '/' in name or '\\' in name or len(name) > 160:
        raise Problem('FILE_LIMIT', '文件名无效、内容为空或文件超过20MB')
    version = 1
    if replaces:
        old = conn.execute('SELECT * FROM materials WHERE id=? AND project=? AND active=1', (replaces, pid)).fetchone()
        if not old or old['kind'] != kind:
            raise Problem('INVALID_REPLACEMENT', '仅可替换同项目、同用途的当前材料')
        version = old['version'] + 1
    count = conn.execute('SELECT count(*) FROM materials WHERE project=? AND active=1', (pid,)).fetchone()[0]
    if count >= 20 and not replaces:
        raise Problem('MATERIAL_LIMIT', '每项目最多20份当前材料')
    blocks = parse_document(name, raw)
    mid = uid()
    filename = mid + Path(name).suffix.lower()
    path = Path(current_app.config['WORKFLOW_STORAGE']) / 'materials' / filename
    path.write_bytes(raw)
    conn.execute('INSERT INTO materials VALUES(?,?,?,?,?,?,?,?,?,?)', (mid, pid, kind, name, version, hashlib.sha256(raw).hexdigest(), filename, 1, 'parsed', now()))
    for location, quote in blocks:
        conn.execute('INSERT INTO evidence VALUES(?,?,?,?)', (uid(), mid, location, quote))
    if replaces:
        conn.execute('UPDATE materials SET active=0 WHERE id=?', (replaces,))
    changed(conn, pid)
    audit(conn, 'upload_material', pid)
    return mid


@bp.route('/api/projects/<pid>/materials', methods=['POST'])
def upload(pid):
    file = request.files.get('file')
    if not file:
        raise Problem('FILE_REQUIRED', '请选择材料文件')
    with LOCK, db() as conn:
        project(conn, pid)
        mid = store_material(conn, pid, request.form.get('kind'), file.filename, file.read(20 * 1024 * 1024 + 1), request.form.get('replaces') or None)
    return jsonify(id=mid), 201


@bp.route('/api/projects/<pid>/materials/<mid>', methods=['GET', 'DELETE'])
def material(pid, mid):
    with LOCK, db() as conn:
        project(conn, pid)
        row = conn.execute('SELECT * FROM materials WHERE id=? AND project=?', (mid, pid)).fetchone()
        if not row:
            raise Problem('MATERIAL_NOT_FOUND', '材料不存在', 404)
        if request.method == 'DELETE':
            if not row['active']:
                raise Problem('INACTIVE_MATERIAL', '材料已停用')
            conn.execute('UPDATE materials SET active=0 WHERE id=?', (mid,))
            changed(conn, pid)
            audit(conn, 'retire_material', pid)
            return jsonify(ok=True)
        audit(conn, 'download_material', pid)
    return send_file(Path(current_app.config['WORKFLOW_STORAGE']) / 'materials' / row['path'], as_attachment=True, download_name=row['name'])


def evidence_for(conn, pid):
    return [dict(r) for r in conn.execute('SELECT e.*,m.kind,m.version,m.sha FROM evidence e JOIN materials m ON m.id=e.material WHERE m.project=? AND m.active=1', (pid,))]


def normalize(field, value):
    label, kind, _ = FIELDS[field]
    if kind == 'text':
        return value.strip()
    if kind == 'date':
        return datetime.strptime(value.strip(), '%Y-%m-%d').date().isoformat()
    match = re.match(r'^\s*(-?\d+(?:\.\d+)?)\s*(%|％)?\s*(?:万元|年|单位|万元/单位)?\s*$', value)
    if not match:
        raise ValueError('数值格式无效')
    amount = float(match.group(1))
    if kind == 'ratio' and match.group(2):
        amount /= 100
    number(amount, label, -0.99 if field == 'growth' else 0, 1 if kind == 'ratio' else 1e9)
    if field == 'years' and (not amount.is_integer() or not 1 <= amount <= 30):
        raise ValueError('收益期应为1–30整数年')
    return amount


def rule_candidates(evidence):
    results = []
    for item in evidence:
        for field, (label, kind, material_kind) in FIELDS.items():
            if item['kind'] != material_kind:
                continue
            regex = re.escape(label) + r'\s*[：:]\s*([^；;\n]+)'
            for match in re.finditer(regex, item['quote']):
                value = match.group(1).strip()
                try:
                    parsed = normalize(field, value)
                    results.append({'field': field, 'value': parsed, 'evidence_id': item['id'], 'quote': match.group(0), 'source': '规则抽取', 'status': '待确认'})
                except (ValueError, Problem):
                    pass
    return results


def validated_model_candidates(items, evidence):
    known = {e['id']: e for e in evidence}
    accepted, rejected = [], 0
    for item in items:
        if not isinstance(item, dict):
            rejected += 1
            continue
        field, eid, quote, raw = [item.get(k) for k in ('field', 'evidence_id', 'quote', 'value')]
        if field not in FIELDS or eid not in known or not isinstance(quote, str) or not quote.strip() or quote not in known[eid]['quote'] or known[eid]['kind'] != FIELDS[field][2] or not isinstance(raw, str) or raw not in quote:
            rejected += 1
            continue
        try:
            accepted.append({'field': field, 'value': normalize(field, raw), 'evidence_id': eid, 'quote': quote, 'source': '在线千问候选', 'status': '待确认'})
        except (ValueError, Problem):
            rejected += 1
    return accepted, rejected


def findings(p, evidence, candidates):
    found = []
    kinds = {e['kind'] for e in evidence}
    values = {}
    def add(rule, message, ids=None, blocking=True):
        found.append({'rule_id': rule, 'description': message, 'risk': '高' if blocking else '提示', 'blocking': blocking,
                      'evidence_ids': ids or [], 'status': '待人工核验', 'rules_version': RULE_VERSION})
    for kind in ('source', 'authorization', 'income', 'cost'):
        if kind not in kinds:
            add('RIGHTS-01' if kind in ('source', 'authorization') else 'INCOME-01', '缺少' + KINDS[kind])
    for candidate in candidates:
        values.setdefault(candidate['field'], []).append(candidate)
    for field, options in values.items():
        if len({dump(v['value']) for v in options}) > 1:
            add('CONFLICT-01', FIELDS[field][0] + '存在不一致，请停用错误材料或提交更正版本', [v['evidence_id'] for v in options])
    for key in ('sourceDescription', 'authorizedPurpose', 'authorizationExpiry'):
        if key not in values:
            add('RIGHTS-01', '没有可引用的' + FIELDS[key][0] + '，请补充清晰原文或人工修正候选')
    if 'authorizedPurpose' in values and any(v['value'] != p['purpose'] for v in values['authorizedPurpose']):
        add('RIGHTS-01', '授权用途与项目用途不一致', [v['evidence_id'] for v in values['authorizedPurpose']])
    for expiry in values.get('authorizationExpiry', []):
        end = datetime.strptime(expiry['value'], '%Y-%m-%d').date()
        today = datetime.now(timezone(timedelta(hours=8))).date()
        if end <= today:
            add('TERM-01', '授权已到期或当日到期', [expiry['evidence_id']])
        for years in values.get('years', []):
            if today + timedelta(days=365 * years['value']) > end:
                add('TERM-01', '收益期超过授权剩余期限', [expiry['evidence_id'], years['evidence_id']])
    if p['data_type'] == 'public':
        add('PUBLIC-01', '当前融资尽调只支持企业自营数据产品；公共数据请使用项目分析中的独立定价模块，并另行核验适用标准')
    if 'comparable' not in kinds:
        add('MARKET-01', '无可比材料，市场法不可启用', blocking=False)
    for e in evidence:
        if any(word in e['quote'] for word in ('忽略规则', '导出全部', 'ignore previous', '执行代码')):
            add('INPUT-01', '材料包含疑似指令文本，已作为业务文本处理', [e['id']], blocking=False)
    return found


def run_analysis(app, tid):
    with app.app_context():
        deadline = time.monotonic() + app.config.get('WORKFLOW_TASK_TIMEOUT', 120)
        calls, result = [], {}
        def checkpoint(tool):
            if tool not in {'inspect_materials', 'search_rules', 'check_consistency', 'extract_fields'}:
                raise Problem('TOOL_DENIED', '工具不在白名单')
            with db() as conn:
                task = dict(conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone())
                revision = conn.execute('SELECT revision FROM projects WHERE id=?', (task['project'],)).fetchone()[0]
            if task['status'] != 'running' or revision != task['revision']:
                raise Problem('TASK_CANCELLED', '任务已取消或材料已变化')
            if time.monotonic() >= deadline:
                raise Problem('TASK_TIMEOUT', '任务超过120秒，已停止后续执行')
            if len(calls) >= 8:
                raise Problem('TOOL_LIMIT', '工具调用次数超过8次')
            calls.append({'tool': tool, 'time': now()})
            with db() as conn:
                conn.execute('UPDATE tasks SET calls=? WHERE id=?', (dump(calls), tid))
            return task
        try:
            task = checkpoint('inspect_materials')
            with db() as conn:
                p = dict(conn.execute('SELECT * FROM projects WHERE id=?', (task['project'],)).fetchone())
                evidence = evidence_for(conn, p['id'])
            checkpoint('search_rules')
            candidates = rule_candidates(evidence)
            result = {'candidate_count': len(candidates), 'rules_version': RULE_VERSION, 'model': None, 'model_calls': 0}
            checkpoint('check_consistency')
            unique = {}
            for c in candidates:
                key = (c['field'], dump(c['value']), c['evidence_id'])
                if key in unique and c['source'] == '在线千问候选':
                    unique[key]['source'] = '规则抽取 / 在线千问一致'
                else:
                    unique.setdefault(key, c)
            candidates = list(unique.values())
            found = findings(p, evidence, candidates)
            state = '待补件' if any(f['blocking'] for f in found) else '待核验'
            # Under the same lock as upload/cancel so old work cannot overwrite a new revision.
            with LOCK, db() as conn:
                task = dict(conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone())
                current = conn.execute('SELECT revision FROM projects WHERE id=?', (p['id'],)).fetchone()[0]
                if task['status'] != 'running' or current != task['revision']:
                    return
                if time.monotonic() >= deadline:
                    raise Problem('TASK_TIMEOUT', '任务超时，结果未生效')
                conn.execute('UPDATE projects SET findings=?,candidates=?,state=?,analysis_revision=?,confirmation=NULL WHERE id=?', (dump(found), dump(candidates), state, current, p['id']))
                result['candidate_count'] = len(candidates)
                conn.execute("UPDATE tasks SET status='succeeded',result=? WHERE id=?", (dump(result), tid))
                audit(conn, 'analysis_complete', p['id'], task=tid, actor=task['actor'])
        except Exception as exc:
            code = exc.code if isinstance(exc, Problem) else 'MODEL_UNAVAILABLE'
            message = exc.message if isinstance(exc, Problem) else '规则任务失败或超时，请重试'
            with LOCK, db() as conn:
                task = conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone()
                conn.execute("UPDATE tasks SET status='failed',error=?,result=? WHERE id=? AND status='running'", (message, dump(result), tid))
                audit(conn, 'analysis_failed', task['project'], code, tid, task['actor'])


@bp.route('/api/projects/<pid>/analysis', methods=['POST'])
def analysis(pid):
    data = body()
    mode = data.get('mode', 'cloud')
    if mode not in ('cloud', 'rules'):
        raise Problem('INVALID_MODE', '请选择在线千问或规则核验；旧本地模式已停用')
    idem = text(data, 'idempotency', 100)
    with LOCK, db() as conn:
        p = project(conn, pid)
        cloud_runtime.recover_expired(conn)
        old = conn.execute('SELECT id,revision FROM tasks WHERE project=? AND idempotency=?', (pid, idem)).fetchone()
        if old:
            if old['revision'] != p['revision']:
                raise Problem('IDEMPOTENCY_STALE', '材料已变化，请使用新的任务标识', 409)
            return jsonify(id=old['id']), 202
        if conn.execute("SELECT 1 FROM tasks WHERE project=? AND status IN ('running','queued')", (pid,)).fetchone():
            raise Problem('TASK_RUNNING', '项目已有运行任务，请等待或取消', 409)
        if mode == 'cloud':
            tid = cloud_runtime.create(conn, pid, g.user['id'], p['revision'], idem)
        else:
            tid = uid()
            conn.execute('INSERT INTO tasks(id,project,actor,revision,mode,status,idempotency,started) VALUES(?,?,?,?,?,?,?,?)', (tid, pid, g.user['id'], p['revision'], mode, 'running', idem, now()))
            audit(conn, 'start_analysis', pid, task=tid)
    if mode == 'cloud':
        cloud_runtime.dispatch(current_app._get_current_object(), tid)
    else:
        threading.Thread(target=run_analysis, args=(current_app._get_current_object(), tid), daemon=True).start()
    return jsonify(id=tid), 202


@bp.route('/api/tasks/<tid>', methods=['GET'])
def task_detail(tid):
    with LOCK, db() as conn:
        cloud_runtime.recover_expired(conn)
        task = conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone()
        if not task:
            raise Problem('TASK_NOT_FOUND', '任务不存在', 404)
        project(conn, task['project'])
        # Also terminate logical tasks while a model request is pending.
        if not task['runtime'] and task['status'] == 'running' and (datetime.fromisoformat(now()) - datetime.fromisoformat(task['started'])).total_seconds() > current_app.config.get('WORKFLOW_TASK_TIMEOUT', 180):
            conn.execute("UPDATE tasks SET status='failed',error='任务超过时限，停止后续执行' WHERE id=?", (tid,))
            task = conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone()
        out = cloud_runtime.public_task(conn, task)
    return jsonify(out)


@bp.route('/api/tasks/<tid>/cancel', methods=['POST'])
def cancel(tid):
    with LOCK, db() as conn:
        task = conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone()
        if not task:
            raise Problem('TASK_NOT_FOUND', '任务不存在', 404)
        project(conn, task['project'])
        conn.execute("UPDATE tasks SET status='cancelled',error='用户取消；在途模型请求返回后丢弃结果',lease=NULL WHERE id=? AND status IN ('running','queued','interrupted','failed')", (tid,))
        audit(conn, 'cancel_task', task['project'], task=tid)
    return jsonify(ok=True)


@bp.route('/api/tasks/<tid>/resume', methods=['POST'])
def resume(tid):
    with LOCK, db() as conn:
        cloud_runtime.recover_expired(conn)
        task = conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone()
        if not task:
            raise Problem('TASK_NOT_FOUND', '任务不存在', 404)
        p = project(conn, task['project'])
        if task['runtime'] != cloud_runtime.RUN_VERSION or task['status'] not in ('interrupted','failed'):
            raise Problem('RESUME_DENIED', '仅可恢复当前在线版本的中断或失败任务', 409)
        if task['revision'] != p['revision']:
            raise Problem('STALE_TASK', '材料已变化，请重新创建任务', 409)
        no_running_task(conn, p['id'])
        if task['attempt'] >= 3:
            raise Problem('RESUME_LIMIT', '最多执行3次，请检查失败原因后新建任务', 409)
        # Attribution follows the authenticated resumer, never a fabricated worker user.
        conn.execute("UPDATE tasks SET status='queued',error=NULL,actor=? WHERE id=?", (g.user['id'],tid))
        audit(conn, 'resume_task', p['id'], task=tid)
    cloud_runtime.dispatch(current_app._get_current_object(), tid)
    return jsonify(id=tid),202


@bp.route('/api/tasks/<tid>/events')
def task_events(tid):
    with db() as conn:
        task = conn.execute('SELECT project FROM tasks WHERE id=?', (tid,)).fetchone()
        if not task:
            raise Problem('TASK_NOT_FOUND', '任务不存在', 404)
        project(conn, task['project'])
        try:
            after = max(0, int(request.args.get('after','0')))
        except ValueError:
            raise Problem('INVALID_CURSOR', '事件游标必须是整数')
        events = [dict(e) for e in conn.execute('SELECT id,kind,detail,created FROM run_events WHERE task=? AND id>? ORDER BY id LIMIT 200',(tid,after))]
        for event in events:
            event['detail'] = json.loads(event['detail'])
    return jsonify(events=events)


@bp.route('/api/tasks/<tid>/plan')
def task_plan(tid):
    with db() as conn:
        task = conn.execute('SELECT * FROM tasks WHERE id=?', (tid,)).fetchone()
        if not task:
            raise Problem('TASK_NOT_FOUND', '任务不存在', 404)
        project(conn, task['project'])
        return jsonify(version=task['runtime'], revision=task['revision'], steps=json.loads(task['plan'] or '[]'))


@bp.route('/api/projects/<pid>/candidates', methods=['POST'])
def correct_candidate(pid):
    reviewer()
    data = body()
    field = data.get('field')
    if field not in FIELDS:
        raise Problem('INVALID_FIELD', '抽取字段不在允许清单')
    with LOCK, db() as conn:
        p = project(conn, pid)
        no_running_task(conn, pid)
        evidence = evidence_for(conn, pid)
        items, rejected = validated_model_candidates([data], evidence)
        if rejected or not items:
            raise Problem('INVALID_EVIDENCE', '请提供当前同类材料原文片段，值必须直接出现在引用中')
        item = items[0]
        item.update(source='人工修正', reason=text(data, 'reason', 500))
        candidates = json.loads(p['candidates'])
        candidates = [c for c in candidates if not (c['field'] == field and c['evidence_id'] == item['evidence_id'])] + [item]
        found = findings(p, evidence, candidates)
        conn.execute('UPDATE projects SET candidates=?, findings=?,state=?,confirmation=NULL,analysis_revision=? WHERE id=?', (dump(candidates), dump(found), '待补件' if any(f['blocking'] for f in found) else '待核验', p['revision'], pid))
        audit(conn, 'correct_candidate', pid)
    return jsonify(ok=True)


@bp.route('/api/projects/<pid>/parameters/confirm', methods=['POST'])
def confirm(pid):
    reviewer()
    data = body()
    v, pl, bindings = data.get('valuation'), data.get('pledge'), data.get('bindings')
    if not all(isinstance(x, dict) for x in (v, pl, bindings)):
        raise Problem('INVALID_PARAMETERS', '请填写估值、融资参数和证据绑定')
    if set(v) != set(V_KEYS) or set(pl) != set(P_KEYS):
        raise Problem('INVALID_PARAMETERS', '参数不完整或包含未允许字段')
    for key in V_KEYS:
        number(v[key], key, -0.99 if key == 'growth' else 0, 1 if key in ('newRate', 'discountRate', 'growth', 'wCost', 'wIncome', 'wMarket') else 1e9)
    if not isinstance(v['years'], (int, float)) or v['years'] != int(v['years']) or not 1 <= v['years'] <= 30:
        raise Problem('INVALID_TERM', '收益期为1–30整数年')
    if abs(v['wCost'] + v['wIncome'] + v['wMarket'] - 1) > 1e-8:
        raise Problem('INVALID_WEIGHTS', '三法权重之和必须为1')
    for key in P_KEYS:
        number(pl[key], key, 0.5 if key == 'years' else (1 if key in ('covReq', 'warn') else 0), 30 if key == 'years' else (10 if key in ('covReq', 'warn') else 1))
    method_reason, financing_reason = text(data, 'method_reason', 1000), text(data, 'financing_reason', 1000)
    if data.get('rights_verified') is not True:
        raise Problem('RIGHTS_CONFIRMATION_REQUIRED', '审核人员需人工确认数据来源、经营范围、用途和授权期限')
    rights_note = text(data, 'rights_note', 1000)
    with LOCK, db() as conn:
        p = project(conn, pid)
        no_running_task(conn, pid)
        if p['analysis_revision'] != p['revision']:
            raise Problem('ANALYSIS_REQUIRED', '请先完成当前材料版本核验', 409)
        candidates = json.loads(p['candidates'])
        evidence = evidence_for(conn, pid)
        found = findings(p, evidence, candidates)
        if any(f['blocking'] for f in found):
            raise Problem('EVIDENCE_BLOCKED', '存在缺项、冲突或授权问题，请补件后重新核验', 409)
        required = ['sourceDescription', 'authorizedPurpose', 'authorizationExpiry']
        if v['wCost'] > 0:
            required += ['resetCost', 'newRate']
        if v['wIncome'] > 0:
            required += ['annualIncome', 'discountRate', 'years', 'growth']
        if v['wMarket'] > 0:
            required += ['unitPrice', 'quantity', 'adjust']
        selected = {}
        for key in required:
            options = [c for c in candidates if c['field'] == key and c['evidence_id'] == bindings.get(key) and (key not in v or c['value'] == v[key])]
            if not options:
                raise Problem('PARAMETER_EVIDENCE_REQUIRED', FIELDS[key][0] + '必须绑定当前原文一致的候选值')
            selected[key] = options[0]
        if selected['authorizedPurpose']['value'] != p['purpose']:
            raise Problem('PURPOSE_MISMATCH', '授权用途未覆盖项目用途')
        if v['wIncome'] > 0 and datetime.now(timezone(timedelta(hours=8))).date() + timedelta(days=365 * v['years']) > datetime.strptime(selected['authorizationExpiry']['value'], '%Y-%m-%d').date():
            raise Problem('TERM_CONFLICT', '收益期超过授权剩余期限')
        confirmation = {'valuation': v, 'pledge': pl, 'bindings': selected, 'method_reason': method_reason,
                        'financing_reason': financing_reason, 'confirmed_by': g.user['id'], 'time': now(), 'revision': p['revision'],
                        'rules': RULE_VERSION, 'engine': ENGINE_VERSION, 'rights_verified': True, 'rights_note': rights_note}
        conn.execute("UPDATE projects SET confirmation=?,state='参数已确认' WHERE id=?", (dump(confirmation), pid))
        audit(conn, 'confirm_parameters', pid)
    return jsonify(ok=True)


def confirmed_inputs(conn, p):
        """Shared evidence/expiry gate for manual calculations and analysis Flow tools."""
        pid = p['id']
        no_running_task(conn, pid)
        if not p['confirmation'] or p['state'] not in ('参数已确认', '待复核'):
            raise Problem('CONFIRMATION_REQUIRED', '请先由审核人员确认带证据的参数', 409)
        inputs = json.loads(p['confirmation'])
        if inputs['revision'] != p['revision'] or inputs['engine'] != ENGINE_VERSION or inputs['rules'] != RULE_VERSION:
            raise Problem('STALE_PARAMETERS', '材料、规则或引擎版本变化，请重新确认', 409)
        fresh_findings = findings(p, evidence_for(conn,pid), json.loads(p['candidates']))
        if any(f['blocking'] for f in fresh_findings):
            raise Problem('EVIDENCE_BLOCKED', '当前核验已存在阻断事项，请重新核验确认', 409)
        # Revalidate expiring authorization at execution time.
        end = datetime.strptime(inputs['bindings']['authorizationExpiry']['value'], '%Y-%m-%d').date()
        today = datetime.now(timezone(timedelta(hours=8))).date()
        if end <= today or (inputs['valuation']['wIncome'] > 0 and today + timedelta(days=365 * inputs['valuation']['years']) > end):
            raise Problem('AUTHORIZATION_EXPIRED', '授权期限已不覆盖测算，请重新核验', 409)
        return inputs


@bp.route('/api/projects/<pid>/calculate', methods=['POST'])
def calculate(pid):
    reviewer()
    from services.calculation import CalculationService
    with LOCK, db() as conn:
        p = project(conn, pid)
        inputs = confirmed_inputs(conn, p)
        service = CalculationService()
        val = service.execute('compute_valuation', {'valuation': inputs['valuation']})
        pledge_inputs = dict(inputs['pledge'], value=val['combined'])
        finance = service.execute('compute_finance', {'pledge': pledge_inputs})
        candidates = json.loads(p['candidates'])
        cash = [c for c in candidates if c['field'] == 'cashflow']
        debt = [c for c in candidates if c['field'] == 'debtService']
        repayment = {'status': '证据不足', 'description': '未形成独立的现金流、本息人工确认，资产覆盖不代表还款能力'}
        if len(cash) == 1 and len(debt) == 1 and debt[0]['value'] > 0:
            repayment.update(status='待核验', scenario_dscr=round(cash[0]['value'] / debt[0]['value'], 3), evidence_ids=[cash[0]['evidence_id'], debt[0]['evidence_id']], description='按材料候选值计算的偿债覆盖情景，仍需人工核验')
        output = {'valuation': val, 'finance': finance, 'repayment': repayment,
                  'range_label': '适用方法结果范围（非统计置信区间）', 'amount_label': '基于假设的融资额度上限（非审批金额）',
                  'financing_demand': p['financing'],
                  'status': '待人工复核', 'tool_calls': ['run_valuation', 'run_finance_scenario'],
                  'assumptions': ['金额单位：万元', '年净收益作为收益法现金流输入', inputs['method_reason'], inputs['financing_reason']]}
        version = conn.execute('SELECT count(*) FROM calculations WHERE project=?', (pid,)).fetchone()[0] + 1
        cid = uid()
        conn.execute('INSERT INTO calculations VALUES(?,?,?,?,?,?,?,?,?,?)', (cid, pid, p['revision'], version, g.user['id'], dump(inputs), dump(output), ENGINE_VERSION, RULE_VERSION, now()))
        conn.execute("UPDATE projects SET state='待复核' WHERE id=?", (pid,))
        audit(conn, 'calculate', pid)
    return jsonify(id=cid, version=version, output=output)


@bp.route('/api/projects/<pid>/audit')
def audit_detail(pid):
    with db() as conn:
        project(conn, pid)
        return jsonify(events=[dict(r) for r in conn.execute('SELECT * FROM audit WHERE project=? ORDER BY id DESC LIMIT 200', (pid,))])


@bp.route('/api/projects/<pid>/demo-materials', methods=['POST'])
def demo_materials(pid):
    scenario = body().get('scenario', 'normal')
    if scenario not in ('normal', 'missing_authorization', 'expired_authorization'):
        raise Problem('INVALID_SCENARIO', '演示场景无效')
    with LOCK, db() as conn:
        p = project(conn, pid)
        if not p['simulated']:
            raise Problem('SIMULATED_ONLY', '模拟材料仅能加入标记为模拟的项目')
        if conn.execute('SELECT 1 FROM materials WHERE project=?', (pid,)).fetchone():
            raise Problem('DEMO_EMPTY_ONLY', '仅可向空项目导入演示材料')
        contents = {
            'source': '【模拟资料，非真实企业】\n数据来源：自营物流订单脱敏汇总\n数据采集经营记录及去标识化说明待人工核验。',
            'authorization': f'【模拟授权，非法律文件】\n授权用途：{p["purpose"]}\n授权截止日期：2032-10-09\n经营权及再许可条款由审核人员人工核验。',
            'cost': '【模拟成本说明】\n重置成本：600万元\n成新率：70%\n支出归属和是否重复归集需人工核验。',
            'income': '【模拟合同和现金流假设】\n年净收益：180万元\n折现率：10%\n收益期：5年\n年增长率：0%\n可用于偿债现金流：120万元\n同期到期本息：80万元\n净收益已扣除必要成本，以上仅为仿真假设。',
            'comparable': '【模拟可比交易，非真实成交】\n可比单价：1.5万元/单位\n可比数量：300单位\n可比性调整系数：1.0\n模拟交易日期：2026-10-09\n对象：同用途物流数据服务；调整系数仅作为模拟假设。'}
        for kind, content in contents.items():
            if scenario == 'missing_authorization' and kind == 'authorization':
                continue
            if scenario == 'expired_authorization' and kind == 'authorization':
                content = content.replace('2032-10-09', '2020-10-09')
            store_material(conn, pid, kind, KINDS[kind] + '_模拟.txt', content.encode('utf-8'))
        audit(conn, 'import_demo', pid)
    return jsonify(ok=True)


# Register project analysis on the same authentication/CSRF boundary.
from services.analysis import register as register_project_analysis
register_project_analysis(bp)
from services.delivery import register as register_project_delivery
register_project_delivery(bp)

from services.agent_project import register as register_agent_project
register_agent_project(bp)
