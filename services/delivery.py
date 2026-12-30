"""Deterministic interpretation, append-only human review and frozen report delivery."""
import base64
import hashlib
import json
import struct
from pathlib import Path

from flask import Response, g, jsonify, request
from services import analysis
from services.calculation import digest, validate_package

VERSION = 'delivery-v1-' + hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]
CHECKS = ('sources', 'units', 'assumptions', 'risks', 'scope')


def migrate(conn):
    conn.executescript('''
    CREATE TABLE IF NOT EXISTS analysis_reviews(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id),
      batch TEXT REFERENCES analysis_batches(id), actor TEXT REFERENCES users(id), decision TEXT,
      modules TEXT, checks TEXT, note TEXT, fingerprint TEXT, created TEXT);
    CREATE TABLE IF NOT EXISTS analysis_reports(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id),
      batch TEXT REFERENCES analysis_batches(id), review TEXT REFERENCES analysis_reviews(id), actor TEXT REFERENCES users(id),
      snapshot TEXT, snapshot_hash TEXT, created TEXT, UNIQUE(review));
    CREATE TRIGGER IF NOT EXISTS review_no_update BEFORE UPDATE ON analysis_reviews BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TRIGGER IF NOT EXISTS review_no_delete BEFORE DELETE ON analysis_reviews BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TRIGGER IF NOT EXISTS report_no_update BEFORE UPDATE ON analysis_reports BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TRIGGER IF NOT EXISTS report_no_delete BEFORE DELETE ON analysis_reports BEGIN SELECT RAISE(ABORT,'append only'); END;
    ''')


def fingerprint(batch):
    return digest({'context': batch['context'], 'revision': batch['revision'], 'modules': batch['modules'],
                   'results': batch['results'], 'delivery_version': VERSION})


def get_batch(conn, pid, bid, require_current=False):
    wf = analysis.wf()
    project = wf.project(conn, pid)
    row = conn.execute('SELECT * FROM analysis_batches WHERE project=? AND id=?', (pid, bid)).fetchone()
    if not row:
        raise wf.Problem('BATCH_NOT_FOUND', '批次不存在', 404)
    batch = analysis.decode_batch(conn, row, project)
    if require_current and (not batch['current'] or batch['status'] not in ('ready', 'partial')):
        raise wf.Problem('REVIEW_STALE', '仅当前输入版本的已结束批次可以复核和出具报告；请重新运行分析', 409)
    return project, batch


def interpret(result):
    """Describe only persisted original-engine outputs. Never supply new calculated prices."""
    name, out = result['module'], result['output']
    facts, risks = [], []
    def fact(label, value, unit=''):
        facts.append({'label': label, 'value': value, 'unit': unit})
    if name == 'pricing':
        fact('经营成本', out['cost']['C_op'], '万元'); fact('准许收入', out['revenue']['R_max'], '万元')
        fact('组合收入', out['value']['revenue_cap'], '万元')
        conclusion = '当前组合收入未超过准许收入上限。' if out['value']['ok'] else '当前组合收入超过准许收入上限，需调整参数或方案。'
        if not out['value']['ok']: risks.append('收入上限约束未满足，不能将本结果表述为合规定价结论。')
        risks.append('上限检查依赖已录入的成本、用量和政策假设；不代表价格已获主管部门批准。')
    elif name == 'valuation':
        for label, key in [('成本法','costVal'),('收益法','incVal'),('市场法','mktVal'),('综合估值','combined')]: fact(label,out[key],'万元')
        fact('适用方法结果范围',out['range'],'万元（非统计置信区间）')
        conclusion = '综合估值按本批次已确认的方法权重形成，三种方法的依据见确认记录。'
        risks.append('方法结果差异、收益预测与可比性调整需要由审核人员结合原文判断。')
    elif name == 'finance':
        for label,key,unit in [('评估价值','value','万元'),('可质押价值','pledgeable','万元'),('融资情景上限','loan','万元'),('资产覆盖率','coverage','倍')]: fact(label,out[key],unit)
        conclusion = '融资结果为已确认质押率、期限、利率和偿债假设下的情景测算。'
        risks.append('融资情景上限不等于授信承诺或实际可贷金额。')
        risks.append('资产覆盖率不代表还款能力；现金流与同期到期本息需要独立核验。')
        if any(r['breachWarn'] for r in out['stress']): risks.append('至少一个压力情景触及预警覆盖率，请在复核意见中说明应对措施。')
    elif name == 'scan':
        fact('完整网格',out['N']*out['N'],'组'); fact('满足程序约束',out['compliant'],'组')
        conclusion = '已在设定范围内完成网格扫描；最佳候选只针对本次目标与边界。'
        if out['best']:
            fact('最佳候选 δ',out['best']['delta']); fact('最佳候选 α',out['best']['alpha'])
            fact('候选目标值',out['best']['v'])
        else: risks.append('本范围没有满足程序约束的候选，需修改边界或假设。')
        risks.append('候选方案尚未写回公共定价输入；采用时需人工修改输入、保存新版本并重新计算。')
    elif name == 'asset':
        fact('总投入',out['total'],'万元'); fact('资本化金额',out['capitalizable'],'万元')
        conclusion = '按所选确认条件和计量方法形成资产测算与摊销安排。'
        risks.append('勾选入表条件是项目假设，实际会计确认仍需核对支出凭证与适用依据。')
    elif name == 'tests':
        fact('FM有效期次',(out.get('fm') or {}).get('T',0),'期')
        if out.get('grs'): fact('GRS F统计量',out['grs']['F']); fact('GRS p值',out['grs']['p'])
        else: fact('GRS结果','未形成有效结果')
        conclusion = '统计结果用于检验录入面板；模拟面板不能作为真实市场定价证据。' if result['inputs'].get('simulated') else '统计结果反映本次面板与模型设定，需核对样本与统计假设。'
        if not out.get('fm') or not out.get('grs'): risks.append('部分检验未产生有效结果，需核对样本规模、变量变化和协方差条件。')
        risks.append('显著性不等于因果关系或预测有效性；机器学习定价尚未接入。')
    elif name == 'distribution':
        fact('实际可分配额',out['available'],'万元'); fact('主分配最大超额',out['data']['maxEx']['layered'],'万元')
        conclusion = '主分配满足本次博弈核稳定性检验。' if out['data']['coreStable']['layered'] else '主分配未通过本次博弈核稳定性检验。'
        risks.append('这是原有确定性分配算法结果；动态多 Agent 协商尚未接入。')
    elif name == 'benchmark':
        fact('基准匹配产品',len(out['rows']),'项'); conclusion = '当前产品价格与人工提供的同口径基准逐项对照。'
        risks.append('基准库并非自动获取的市场数据，需核对日期、单位和产品可比性。')
    elif name == 'sandbox':
        fact('情景准许收入',out['data']['revenue']['R_max'],'万元'); fact('情景组合收入',out['data']['value']['revenue_cap'],'万元')
        conclusion = '所选政策参数与增长假设形成独立情景结果，原输入版本保留。'
        risks.append('预测沿用原算法口径，不代表收益保证；采用情景需另行保存输入。')
    elif name == 'dashboard':
        for label,k in [('经营成本','C_op'),('准许利润','P_allow'),('税金','T_tax'),('准许收入','Rmax'),('组合收入','Rcap')]: fact(label,out['metrics']['raw'][k],'万元')
        conclusion = '大屏由本批次公共定价结果衍生，适合展示结构与敏感性。'
        risks.append('分析指数用于定位，不能替代估值、权属判断或真实经营绩效。')
    else:
        fact('纳入对比的结果',len(out['rows']),'项')
        conclusion = '对比引用本项目已保存的同模块结果，各方案保留自己的输入版本。'
        risks.append('历史方案可能对应不同材料或参数，不能直接混用其结论。')
    return {'module':name,'title':analysis.MODULES[name][0], 'result_id':result['id'], 'input_hash':result['input_hash'],
            'conclusion':conclusion,'facts':facts,'risks':risks,'method':'固定规则解释已保存结果（无模型生成）', 'version':VERSION}


def professional_snapshot(conn,bid,require_complete=False):
    wf=analysis.wf()
    row=conn.execute('SELECT * FROM agent_runs WHERE batch=? ORDER BY rowid DESC LIMIT 1',(bid,)).fetchone()
    if not row:return None
    handoffs=[dict(r,payload=json.loads(r['payload'])) for r in conn.execute('SELECT * FROM agent_handoffs WHERE run=? AND batch=? ORDER BY rowid',(row['id'],bid))]
    disagreements=[dict(r,detail=json.loads(r['detail'])) for r in conn.execute('SELECT * FROM agent_disagreements WHERE run=? ORDER BY rowid',(row['id'],))]
    state=json.loads(row['state']);required=state.get('required_roles',['evidence','pricing','finance','review'])
    if require_complete and (row['status']!='waiting_review' or len(handoffs)!=len(required) or
            {h['role'] for h in handoffs}!=set(required) or any(d['status']=='open' for d in disagreements)):
        raise wf.Problem('PROFESSIONAL_REVIEW_REQUIRED','请完成专业交接并记录分歧处理意见后再通过复核',409)
    return {'run_id':row['id'],'mode':row['mode'],'goal':row['goal'],'status':row['status'],'usage':json.loads(row['usage']),
        'snapshot':row['snapshot'],'handoffs':handoffs,'disagreements':disagreements,'framework':'CrewAI Agent / Task / Crew',
        'required_roles':required,'plan':state.get('plan'),'plan_history':state.get('plan_history',[]),
        'investigations':state.get('investigations',[]),'task_contract':state.get('task_contract'),
        'skills':[{'id':s['id'],'version':s['version'],'content_hash':s['content_hash']} for s in state.get('loaded_skills',[])]}


def latest_review(conn, bid):
    row = conn.execute('SELECT r.*,u.username FROM analysis_reviews r JOIN users u ON u.id=r.actor WHERE batch=? ORDER BY r.rowid DESC LIMIT 1',(bid,)).fetchone()
    if not row: return None
    review = dict(row)
    for key in ('modules','checks'): review[key] = json.loads(review[key])
    return review


def report_current(conn, report, project):
    _, batch = get_batch(conn, project['id'], report['batch'])
    review = latest_review(conn, report['batch'])
    valid=bool(batch['current'] and batch['status'] in ('ready','partial') and review and review['decision']=='approved'
               and review['id']==report['review'] and review['fingerprint']==fingerprint(batch))
    if valid and any(m in review['modules'] for m in ('valuation','finance')):
        try: analysis.wf().confirmed_inputs(conn,project)
        except analysis.wf().Problem: valid=False
    return valid


def project_status(conn, project):
    row=conn.execute('SELECT * FROM analysis_batches WHERE project=? ORDER BY sequence DESC LIMIT 1',(project['id'],)).fetchone()
    if not row: return {'status':'尚未运行分析','completed':False}
    batch=analysis.decode_batch(conn,row,project)
    review=latest_review(conn,batch['id'])
    if not batch['current']: return {'status':'输入变化，需重新分析','completed':False}
    if review and review['fingerprint']==fingerprint(batch):
        report=conn.execute('SELECT * FROM analysis_reports WHERE review=?',(review['id'],)).fetchone()
        if report and report_current(conn,dict(report),project): return {'status':'报告已生成','completed':True}
        if review['decision']=='approved': return {'status':'复核通过，待生成报告','completed':False}
        return {'status':'复核退回，需修改','completed':False}
    return {'status':'待人工复核' if batch['results'] else '待补齐分析输入','completed':False}


def validate_images(value, results):
    wf = analysis.wf()
    if not isinstance(value,list) or len(value)>22: raise wf.Problem('REPORT_IMAGES','图表快照格式无效')
    expected={(r['id'],c['chart_id']) for r in results for c in r['charts']}
    seen=set(); images=[]; total=0
    for image in value:
        if not isinstance(image,dict): raise wf.Problem('REPORT_IMAGES','图表快照格式无效')
        key=(image.get('result_id'),image.get('chart_id')); data=image.get('data_url','')
        if key not in expected or key in seen or not isinstance(data,str) or not data.startswith('data:image/png;base64,') or len(data)>600000:
            raise wf.Problem('REPORT_IMAGES','图表必须来自本复核范围的唯一结果，且为PNG快照')
        try:
            raw=base64.b64decode(data.split(',',1)[1],validate=True)
            width,height=struct.unpack('>II',raw[16:24])
            valid=raw[:16]==b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' and raw[-12:]==b'\x00\x00\x00\x00IEND\xaeB`\x82' and 100<=width<=2400 and 100<=height<=1600
        except (ValueError,struct.error): valid=False
        total+=len(data)
        if not valid or total>8*1024*1024: raise wf.Problem('REPORT_IMAGES','PNG快照无效或总大小超过8MB')
        seen.add(key); images.append({'result_id':key[0],'chart_id':key[1],'data_url':data})
    if seen!=expected: raise wf.Problem('REPORT_IMAGES','请等待全部原图表生成后再出具报告')
    return images


def register(bp):
    wf=analysis.wf()

    @bp.route('/api/projects/<pid>/analysis-batches/<bid>/delivery')
    def delivery(pid,bid):
        with wf.db() as conn:
            _,batch=get_batch(conn,pid,bid)
            review=latest_review(conn,bid)
            applicable=bool(review and batch['current'] and review['fingerprint']==fingerprint(batch))
            return jsonify(current=batch['current'],status=batch['status'],modules=batch['modules'],explanations=[interpret(r) for r in batch['results']], review=review,review_current=applicable,
                           ready_modules=[k for k,v in batch['modules'].items() if v['status']=='ready'],version=VERSION)

    @bp.route('/api/projects/<pid>/analysis-batches/<bid>/reviews',methods=['POST'])
    def review_batch(pid,bid):
        wf.reviewer(); data=wf.body()
        with wf.LOCK,wf.db() as conn:
            project,batch=get_batch(conn,pid,bid,True)
            modules=data.get('modules'); decision=data.get('decision'); checks=data.get('checks')
            note=wf.text(data,'note',3000)
            if decision not in ('approved','rejected'): raise wf.Problem('REVIEW_DECISION','请选择通过或退回复核')
            if not isinstance(modules,list) or not modules or len(modules)>11 or any(not isinstance(k,str) or k not in analysis.MODULES for k in modules) or len(set(modules))!=len(modules):
                raise wf.Problem('REVIEW_SCOPE','请选择明确的复核范围')
            if decision=='approved':
                professional_snapshot(conn,bid,True)
                if any(batch['modules'][k]['status']!='ready' for k in modules): raise wf.Problem('REVIEW_INCOMPLETE','复核范围只能包含已完成结果',409)
                if 'finance' in modules and 'valuation' not in modules: raise wf.Problem('REVIEW_SCOPE','复核融资时须同时纳入其估值依据')
                if any(m in modules for m in ('valuation','finance')): wf.confirmed_inputs(conn,project)
                if not isinstance(checks,dict) or any(checks.get(k) is not True for k in CHECKS): raise wf.Problem('REVIEW_CHECKS','请完成来源、单位、假设、风险与范围五项核对')
            elif not isinstance(checks,dict): checks={}
            ident=wf.uid()
            conn.execute('INSERT INTO analysis_reviews VALUES(?,?,?,?,?,?,?,?,?,?)',(ident,pid,bid,g.user['id'],decision,wf.dump(modules),wf.dump({k:checks.get(k) is True for k in CHECKS}),note,fingerprint(batch),wf.now()))
            wf.audit(conn,'analysis_review_'+decision,pid,result=wf.dump({'review_id':ident,'batch':bid,'modules':modules}))
        return jsonify(id=ident,decision=decision),201

    @bp.route('/api/projects/<pid>/reports',methods=['GET','POST'])
    def reports(pid):
        with wf.LOCK,wf.db() as conn:
            project=wf.project(conn,pid)
            if request.method=='GET':
                rows=[]
                for r in conn.execute('SELECT id,batch,review,snapshot_hash,created FROM analysis_reports WHERE project=? ORDER BY rowid DESC',(pid,)):
                    r=dict(r); r['current']=report_current(conn,r,project); rows.append(r)
                return jsonify(reports=rows)
            wf.reviewer(); data=wf.body(); bid=wf.text(data,'batch_id',100)
            project,batch=get_batch(conn,pid,bid,True); review=latest_review(conn,bid)
            if not review or review['decision']!='approved' or review['fingerprint']!=fingerprint(batch): raise wf.Problem('REPORT_REVIEW','本批次须先完成人工通过复核',409)
            professional=professional_snapshot(conn,bid,True)
            if any(m in review['modules'] for m in ('valuation','finance')): wf.confirmed_inputs(conn,project)
            old=conn.execute('SELECT id FROM analysis_reports WHERE review=?',(review['id'],)).fetchone()
            if old: return jsonify(id=old['id']),200
            results=[r for r in batch['results'] if r['module'] in review['modules']]
            images=validate_images(data.get('images',[]),results)
            materials=[dict(r) for r in conn.execute('SELECT id,kind,name,version,sha,active,parse_status FROM materials WHERE project=? ORDER BY created',(pid,))]
            evidence=[dict(r) for r in conn.execute('SELECT e.*,m.name,m.version,m.sha FROM evidence e JOIN materials m ON m.id=e.material WHERE m.project=? ORDER BY e.id',(pid,))]
            snapshot={'project':{k:project[k] for k in ('id','name','subject','product','purpose','financing','data_type','simulated','revision')},
                      'batch':{k:batch[k] for k in ('id','sequence','revision','created','status','context','modules')},
                      'results':results,'explanations':[interpret(r) for r in results],'review':review,
                      'materials':materials,'evidence':evidence,'findings':json.loads(project['findings'] or '[]'),
                      'images':images,'created':wf.now(),'version':VERSION}
            if professional:snapshot['professional_collaboration']=professional
            ident=wf.uid(); sha=digest(snapshot)
            conn.execute('INSERT INTO analysis_reports VALUES(?,?,?,?,?,?,?,?)',(ident,pid,bid,review['id'],g.user['id'],wf.dump(snapshot),sha,snapshot['created']))
            wf.audit(conn,'analysis_report_issue',pid,result=wf.dump({'report_id':ident,'snapshot_hash':sha,'review':review['id']}))
        return jsonify(id=ident),201

    @bp.route('/api/projects/<pid>/reports/<rid>')
    def report(pid,rid):
        with wf.db() as conn:
            project=wf.project(conn,pid)
            row=conn.execute('SELECT * FROM analysis_reports WHERE project=? AND id=?',(pid,rid)).fetchone()
            if not row: raise wf.Problem('REPORT_NOT_FOUND','报告不存在',404)
            row=dict(row); current=report_current(conn,row,project); snapshot=json.loads(row['snapshot'])
            if request.args.get('format')=='json':
                response=Response(wf.dump({'id':rid,'current':current,'snapshot_hash':row['snapshot_hash'],'snapshot':snapshot}),mimetype='application/json')
            else:
                from jinja2 import Environment, FileSystemLoader, select_autoescape
                env=Environment(loader=FileSystemLoader(str(Path(__file__).resolve().parents[1]/'templates')),autoescape=select_autoescape(['html']))
                env.policies['json.dumps_kwargs']={'sort_keys':True,'ensure_ascii':False}
                env.filters['num']=lambda v: f'{v:.4f}'.rstrip('0').rstrip('.') if isinstance(v,float) else str(v)
                html=env.get_template('analysis_report.html').render(report=snapshot,rid=rid,sha=row['snapshot_hash'],current=current,titles={k:v[0] for k,v in analysis.MODULES.items()})
                response=Response(html,mimetype='text/html')
                response.headers['Content-Security-Policy']="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
            if request.args.get('download')=='1':
                suffix='json' if request.args.get('format')=='json' else 'html'
                response.headers['Content-Disposition']=f'attachment; filename="DataScale_report_{rid[:12]}.{suffix}"'
            response.headers['Cache-Control']='no-store'
            return response

    @bp.route('/api/projects/<pid>/demo-analysis-inputs',methods=['POST'])
    def demo_inputs(pid):
        wf.reviewer(); data=wf.body()
        with wf.LOCK,wf.db() as conn:
            project=wf.project(conn,pid)
            if not project['simulated']: raise wf.Problem('SIMULATED_ONLY','仅模拟项目可以载入演示输入')
            if data.get('reviewed') is not True: raise wf.Problem('REVIEW_REQUIRED','请确认本组输入只用于模拟演示')
            if analysis.versions(conn,pid): raise wf.Problem('DEMO_EMPTY_ONLY','已有分析输入，不能覆盖；请逐项修改或新建模拟项目',409)
            packages=json.loads((Path(__file__).resolve().parents[1]/'data/demo_analysis.json').read_text(encoding='utf-8'))
            for group,payload in packages.items():
                validate_package(group,payload)
                conn.execute('INSERT INTO analysis_parameters VALUES(?,?,?,?,?,?,?,?,?,?)',(wf.uid(),pid,group,1,project['revision'],wf.dump(payload),digest(payload),'【模拟演示】内置原算法验收输入，非真实经营或市场数据；金额万元，单价元/条',g.user['id'],wf.now()))
                analysis.invalidate(conn,pid,group)
            wf.audit(conn,'demo_analysis_inputs',pid,result=wf.dump({'groups':list(packages)}))
        return jsonify(groups=list(packages)),201
