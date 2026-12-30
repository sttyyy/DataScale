"""Project analysis packages, durable batches, traceable charts and additive legacy imports."""
import json
import threading
import time

from flask import current_app, g, jsonify, request
from crewai.flow.flow import Flow, start, listen
from pydantic import BaseModel

from services.calculation import ALGORITHMS, SCHEMAS, CalculationService, CalculationError, digest, validate_package
from services.chart_artifacts import build as build_charts

WORKERS = {}
WORKER_LOCK = threading.Lock()
MODULES = {
    'pricing': ('公共数据定价', 'compute_pricing', ['pricing']),
    'dashboard': ('数据大屏', 'build_dashboard_metrics', ['pricing']),
    'distribution': ('收益分配与稳定性', 'build_distribution_metrics', ['pricing']),
    'sandbox': ('政策沙盘', 'run_policy_scenarios', ['pricing','sandbox']),
    'benchmark': ('行业基准', 'compare_benchmark', ['pricing','benchmark']),
    'scan': ('情景扫描', 'scan_scenarios', ['pricing','scan']),
    'tests': ('模型检验', 'run_model_tests', ['panel']),
    'asset': ('资产入表', 'compute_asset', ['asset']),
    'valuation': ('三法估值', 'compute_valuation', ['confirmation']),
    'finance': ('质押融资', 'compute_finance', ['confirmation']),
    'comparison': ('方案对比', 'compare_results', ['comparison']),
}
INPUT_LABELS = {'pricing':'公共定价参数','sandbox':'沙盘情景与预测参数','scan':'扫描范围与目标',
                'benchmark':'同口径行业基准库','panel':'统计面板数据','asset':'资产入表参数','comparison':'参加对比的结果'}


def wf():
    from services import workflow
    return workflow


def migrate(conn):
    conn.executescript('''
    CREATE TABLE IF NOT EXISTS analysis_parameters(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id),
      group_name TEXT, version INTEGER, material_revision INTEGER, payload TEXT, input_hash TEXT, source TEXT,
      actor TEXT REFERENCES users(id), created TEXT, UNIQUE(project,group_name,version));
    CREATE TABLE IF NOT EXISTS analysis_batches(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), actor TEXT REFERENCES users(id),
      revision INTEGER, idempotency TEXT, status TEXT, context TEXT, modules TEXT, created TEXT, updated TEXT,
      sequence INTEGER, UNIQUE(project,idempotency), UNIQUE(project,sequence));
    CREATE TABLE IF NOT EXISTS analysis_results(id TEXT PRIMARY KEY, batch TEXT REFERENCES analysis_batches(id), project TEXT REFERENCES projects(id),
      module TEXT, input_hash TEXT, algorithm TEXT, runtime TEXT, version TEXT, inputs TEXT, output TEXT, created TEXT,
      UNIQUE(batch,module));
    CREATE TABLE IF NOT EXISTS chart_artifacts(id TEXT PRIMARY KEY, result TEXT REFERENCES analysis_results(id), batch TEXT REFERENCES analysis_batches(id),
      module TEXT, chart_id TEXT, payload TEXT, UNIQUE(result,chart_id));
    CREATE TABLE IF NOT EXISTS analysis_events(id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT REFERENCES analysis_batches(id),
      kind TEXT, detail TEXT, created TEXT);
    CREATE TABLE IF NOT EXISTS legacy_analysis_records(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), actor TEXT REFERENCES users(id),
      legacy_origin TEXT, legacy_key TEXT, legacy_record_id TEXT, content_hash TEXT, capability TEXT, payload TEXT, created TEXT,
      UNIQUE(project,legacy_origin,legacy_key,content_hash));
    ''')
    # This process can recover only its own work. Old runs remain explicitly interrupted.
    with WORKER_LOCK:
        active = {key[1] for key in WORKERS}
    for row in conn.execute("SELECT id,modules FROM analysis_batches WHERE status IN ('queued','running')").fetchall():
        if row['id'] not in active:
            modules=json.loads(row['modules'])
            for state in modules.values():
                if state['status'] in ('queued','running'):
                    state.update(status='interrupted',message='服务中断，可恢复未完成模块')
            conn.execute("UPDATE analysis_batches SET status='interrupted',modules=?,updated=? WHERE id=?",
                         (wf().dump(modules),wf().now(),row['id']))


def versions(conn, pid):
    rows=conn.execute('SELECT * FROM analysis_parameters WHERE project=? ORDER BY version DESC', (pid,)).fetchall()
    latest={}
    for row in rows:
        if row['group_name'] not in latest:
            record=dict(row);record['payload']=json.loads(record['payload']);latest[row['group_name']]=record
    return latest


def event(conn, bid, kind, detail):
    conn.execute('INSERT INTO analysis_events(batch,kind,detail,created) VALUES(?,?,?,?)', (bid,kind,wf().dump(detail),wf().now()))


def decode_batch(conn, row, project):
    batch=dict(row)
    batch['context']=json.loads(batch['context']);batch['modules']=json.loads(batch['modules'])
    batch['current']=is_current(conn,batch,project)
    batch['results']=[]
    for result in conn.execute('SELECT * FROM analysis_results WHERE batch=? ORDER BY created,module', (batch['id'],)):
        result=dict(result)
        result['inputs']=json.loads(result['inputs']);result['output']=json.loads(result['output'])
        result['charts']=[json.loads(c['payload']) for c in conn.execute('SELECT payload FROM chart_artifacts WHERE result=? ORDER BY chart_id',(result['id'],))]
        batch['results'].append(result)
    return batch


def is_current(conn, batch, project):
    if batch['revision'] != project['revision'] or batch['status'] in ('superseded','stale'):
        return False
    latest=conn.execute('SELECT id FROM analysis_batches WHERE project=? ORDER BY sequence DESC LIMIT 1',(project['id'],)).fetchone()
    if not latest or latest['id'] != batch['id']:
        return False
    context=batch['context'] if isinstance(batch['context'],dict) else json.loads(batch['context'])
    current=versions(conn,project['id'])
    for group, param in context['parameters'].items():
        if not current.get(group) or current[group]['id']!=param['id']:
            return False
    # A group that was missing and has since been configured also changes this batch's context.
    if set(current) != set(context['parameters']):
        return False
    if context['confirmation_hash'] != digest(json.loads(project['confirmation']) if project['confirmation'] else None):
        return False
    return context['algorithms']==ALGORITHMS and context['rules_version']==wf().RULE_VERSION


def invalidate(conn, pid, group):
    rows=conn.execute("SELECT id,modules FROM analysis_batches WHERE project=? AND status NOT IN ('cancelled','superseded','stale')",(pid,)).fetchall()
    for row in rows:
        modules=json.loads(row['modules'])
        for name,(_,_,deps) in MODULES.items():
            if group in deps:
                modules[name].update(status='stale',message='依赖参数已变化，请运行新批次')
        conn.execute('UPDATE analysis_batches SET modules=?,updated=? WHERE id=?',(wf().dump(modules),wf().now(),row['id']))
        event(conn,row['id'],'parameters_changed',{'group':group})


class BatchRuntime:
    def __init__(self, app, bid):
        self.app,self.bid=app,bid
        self.deadline=time.monotonic()+app.config.get('ANALYSIS_TIMEOUT',120)
        with wf().db() as conn:
            self.batch=dict(conn.execute('SELECT * FROM analysis_batches WHERE id=?',(bid,)).fetchone())
            self.context=json.loads(self.batch['context'])
        self.service=CalculationService(node=app.config.get('ANALYSIS_NODE'),timeout=app.config.get('ANALYSIS_MODULE_TIMEOUT',20))

    def check(self):
        if time.monotonic()>=self.deadline:
            raise wf().Problem('BATCH_TIMEOUT','本批次主动执行时限耗尽')
        with wf().db() as conn:
            row=conn.execute('SELECT * FROM analysis_batches WHERE id=?',(self.bid,)).fetchone()
            p=dict(conn.execute('SELECT * FROM projects WHERE id=?',(self.batch['project'],)).fetchone())
            member=conn.execute('SELECT u.role FROM members m JOIN users u ON u.id=m.user WHERE m.project=? AND m.user=?',
                                (p['id'],self.batch['actor'])).fetchone()
            if not row or row['status']!='running':
                raise wf().Problem('BATCH_STOPPED','批次已停止，晚到结果已丢弃')
            if not member or member['role'] not in ('admin','reviewer') or not is_current(conn,dict(row),p):
                raise wf().Problem('STALE_BATCH','项目、权限或参数版本已变化')

    def set_module(self, module, status, message='', **extra):
        self.check()
        with wf().LOCK,wf().db() as conn:
            row=conn.execute('SELECT modules,status FROM analysis_batches WHERE id=?',(self.bid,)).fetchone()
            if row['status']!='running':
                raise wf().Problem('BATCH_STOPPED','批次已停止')
            modules=json.loads(row['modules']);modules[module].update(status=status,message=message,**extra)
            conn.execute('UPDATE analysis_batches SET modules=?,updated=? WHERE id=?',(wf().dump(modules),wf().now(),self.bid))
            event(conn,self.bid,'module_'+status,{'module':module,'message':message,**extra})

    def input_for(self, module):
        packages=self.context['parameters']
        def payload(group):
            return packages[group]['payload']
        if module in ('pricing','dashboard','distribution'):
            return payload('pricing')
        if module in ('sandbox','scan'):
            return {'params':payload('pricing')['params'],'config':payload(module)}
        if module=='benchmark':
            return {'params':payload('pricing')['params'],'dataset':payload('benchmark')}
        if module=='tests':
            return payload('panel')
        if module=='asset':
            return payload('asset')
        if module=='comparison':
            return payload('comparison')
        with wf().db() as conn:
            p=dict(conn.execute('SELECT * FROM projects WHERE id=?',(self.batch['project'],)).fetchone())
            confirmation=wf().confirmed_inputs(conn,p)
        if module=='valuation':
            return {'valuation':confirmation['valuation'],'confirmation_hash':self.context['confirmation_hash']}
        # This dependency is read from the same batch, never from the latest project result.
        with wf().db() as conn:
            result=conn.execute("SELECT id,output FROM analysis_results WHERE batch=? AND module='valuation'",(self.bid,)).fetchone()
        if not result:
            raise CalculationError('当前批次估值未完成')
        value=json.loads(result['output'])['combined']
        return {'pledge':dict(confirmation['pledge'],value=value),'valuation_result_id':result['id'],
                'confirmation_hash':self.context['confirmation_hash']}

    def calculate(self, module, algorithm, inputs):
        if module=='benchmark':
            ref={row['name']:row['price'] for row in inputs['dataset']['rows']}
            missing=[p['name'] for p in inputs['params']['products'] if p['name'] not in ref]
            if missing:
                raise CalculationError('缺少同名同口径基准：'+'、'.join(missing))
            return {'unit':'元/条','rows':[{'name':p['name'],'current':p['base_price'],'reference':ref[p['name']],
                'deviation_pct':(p['base_price']-ref[p['name']])/ref[p['name']]*100 if ref[p['name']] else None}
                for p in inputs['params']['products']]}
        if module=='comparison':
            with wf().db() as conn:
                rows=[]
                for rid in inputs['result_ids']:
                    row=conn.execute('SELECT id,module,inputs,output,version FROM analysis_results WHERE id=? AND project=?',
                                     (rid,self.batch['project'])).fetchone()
                    if not row:
                        raise CalculationError('比较结果不存在或不属于本项目')
                    record=dict(row);record['inputs']=json.loads(record['inputs']);record['output']=json.loads(record['output']);rows.append(record)
            if len({r['module'] for r in rows})!=1:
                raise CalculationError('仅能比较同一分析模块、同一单位的结果')
            return {'rows':rows,'module':rows[0]['module']}
        return self.service.execute(algorithm,inputs,self.check)

    def run_modules(self):
        for module,(_,algorithm,deps) in MODULES.items():
            self.check()
            with wf().db() as conn:
                state=json.loads(conn.execute('SELECT modules FROM analysis_batches WHERE id=?',(self.bid,)).fetchone()['modules'])[module]
            if state['status'] in ('ready','not_selected'):
                continue  # Recovery never repeats committed calculations.
            missing=[k for k in deps if k!='confirmation' and k not in self.context['parameters']]
            if 'confirmation' in deps and not self.context['confirmation']:
                missing.append('已确认的估值/融资参数及原文证据')
            if missing:
                self.set_module(module,'missing_inputs','待配置：'+'、'.join(INPUT_LABELS.get(k,k) for k in missing));continue
            if any(self.context['parameters'][k]['material_revision']!=self.batch['revision'] for k in deps if k!='confirmation'):
                self.set_module(module,'missing_inputs','材料已变化，请核对并重新保存本模块参数');continue
            if module=='finance':
                with wf().db() as conn:
                    exists=conn.execute("SELECT 1 FROM analysis_results WHERE batch=? AND module='valuation'",(self.bid,)).fetchone()
                if not exists:
                    self.set_module(module,'missing_inputs','等待当前批次有效估值');continue
            self.set_module(module,'running')
            try:
                if module=='distribution' and len(self.context['parameters']['pricing']['payload']['params']['parties'])<2:
                    self.set_module(module,'not_applicable','仅一个参与方，无需多方分配稳定性检验；金额分配可查看公共定价结果');continue
                if module=='distribution' and self.context['parameters']['pricing']['payload']['params']['profit_total']<=0:
                    self.set_module(module,'not_applicable','可分配收益为零，不适用分配稳定性检验');continue
                inputs=self.input_for(module)
                spec=ALGORITHMS.get(algorithm,{'runtime':'python','version':'analysis-adapter-v1'})
                ih=digest({'input':inputs,'algorithm':algorithm,'spec':spec,
                           'dependencies':{k:self.context['parameters'][k]['id'] for k in deps if k!='confirmation'}})
                output=self.calculate(module,algorithm,inputs)
                if module=='tests' and not output['fm']:
                    self.set_module(module,'missing_inputs','面板无法估计：需至少两个有效期次，每期至少8个观测且设计矩阵满秩');continue
                artifacts=build_charts(module,inputs,output)
                self.check()
                with wf().LOCK,wf().db() as conn:
                    # Recheck under the commit lock to reject races with cancel/configuration changes.
                    row=dict(conn.execute('SELECT * FROM analysis_batches WHERE id=?',(self.bid,)).fetchone())
                    p=dict(conn.execute('SELECT * FROM projects WHERE id=?',(self.batch['project'],)).fetchone())
                    if row['status']!='running' or not is_current(conn,row,p):
                        raise wf().Problem('STALE_BATCH','晚到结果已丢弃')
                    rid=wf().uid()
                    version=wf().dump(spec)
                    conn.execute('INSERT INTO analysis_results VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                        (rid,self.bid,p['id'],module,ih,algorithm,spec['runtime'],version,wf().dump(inputs),wf().dump(output),wf().now()))
                    for artifact in artifacts:
                        artifact.update(source_result_id=rid,batch_id=self.bid,input_hash=ih,module=module,
                                        project_id=p['id'],data_version=version)
                        conn.execute('INSERT INTO chart_artifacts VALUES(?,?,?,?,?,?)',
                            (wf().uid(),rid,self.bid,module,artifact['chart_id'],wf().dump(artifact)))
                    modules=json.loads(row['modules']);modules[module].update(status='ready',message='',result_id=rid,input_hash=ih)
                    conn.execute('UPDATE analysis_batches SET modules=?,updated=? WHERE id=?',(wf().dump(modules),wf().now(),self.bid))
                    event(conn,self.bid,'module_ready',{'module':module,'result_id':rid,'input_hash':ih})
            except (CalculationError,wf().Problem) as exc:
                if isinstance(exc,wf().Problem) and exc.code in ('BATCH_STOPPED','STALE_BATCH','BATCH_TIMEOUT'):
                    raise
                self.set_module(module,'failed',str(exc.message if isinstance(exc,wf().Problem) else exc))


class AnalysisState(BaseModel):
    batch_id: str=''
    phase: str='planning'


class ProjectAnalysisFlow(Flow[AnalysisState]):
    """CrewAI owns stages; registered deterministic services own all numeric values."""
    def __init__(self,runtime):
        super().__init__(suppress_flow_events=True,tracing=False)
        self.runtime=runtime;self.state.batch_id=runtime.bid

    @start()
    def validate_context(self):
        self.runtime.check()
        self.state.phase='calculating'
        with wf().db() as conn:
            event(conn,self.runtime.bid,'flow_started',{'runtime':'crewai-project-analysis-v1','model_calls':0})

    @listen(validate_context)
    def calculate_modules(self):
        self.runtime.run_modules()

    @listen(calculate_modules)
    def publish(self):
        self.runtime.check()
        with wf().LOCK,wf().db() as conn:
            row=conn.execute('SELECT * FROM analysis_batches WHERE id=?',(self.runtime.bid,)).fetchone()
            p=dict(conn.execute('SELECT * FROM projects WHERE id=?',(self.runtime.batch['project'],)).fetchone())
            if row['status']!='running' or not is_current(conn,dict(row),p):
                raise wf().Problem('STALE_BATCH','批次已失效')
            modules=json.loads(row['modules'])
            status='ready' if all(m['status'] in ('ready','not_selected') for m in modules.values()) else 'partial'
            conn.execute('UPDATE analysis_batches SET status=?,updated=? WHERE id=?',(status,wf().now(),self.runtime.bid))
            event(conn,self.runtime.bid,'results_ready',{'status':status,'review':'待人工复核','model_calls':0})
            wf().audit(conn,'analysis_batch_complete',p['id'],actor=self.runtime.batch['actor'])
        self.state.phase='waiting_review'


def run(app,bid):
    with app.app_context():
        try:
            with wf().LOCK,wf().db() as conn:
                if not conn.execute("UPDATE analysis_batches SET status='running' WHERE id=? AND status='queued'",(bid,)).rowcount:
                    return
            ProjectAnalysisFlow(BatchRuntime(app,bid)).kickoff()
        except Exception as exc:
            message=exc.message if isinstance(exc,wf().Problem) else '批次执行失败，可恢复；已完成数值保留'
            with wf().LOCK,wf().db() as conn:
                row=conn.execute('SELECT status,modules FROM analysis_batches WHERE id=?',(bid,)).fetchone()
                if row and row['status'] in ('running','queued'):
                    states=json.loads(row['modules'])
                    for state in states.values():
                        if state['status'] in ('queued','running'):
                            state.update(status='interrupted',message=message)
                    status='stale' if isinstance(exc,wf().Problem) and exc.code=='STALE_BATCH' else 'interrupted'
                    conn.execute('UPDATE analysis_batches SET status=?,modules=?,updated=? WHERE id=?',(status,wf().dump(states),wf().now(),bid))
                    event(conn,bid,'flow_stopped',{'message':message})
        finally:
            with WORKER_LOCK:
                WORKERS.pop((app,bid),None)


def dispatch(app,bid):
    with WORKER_LOCK:
        if (app,bid) in WORKERS:
            return
        worker=threading.Thread(target=run,args=(app,bid),daemon=True,name='datascale-analysis-'+bid[:8])
        WORKERS[(app,bid)]=worker;worker.start()


def require_actor(conn, pid, actor):
    row=conn.execute('SELECT u.role FROM members m JOIN users u ON u.id=m.user WHERE m.project=? AND m.user=?',(pid,actor)).fetchone()
    if not row or row['role'] not in ('admin','reviewer'):
        raise wf().Problem('REVIEWER_REQUIRED','仅获授权审核人员可执行项目分析',403)


def save_package(conn, p, actor, group, payload, source, reviewed):
    pid=p['id']; require_actor(conn,pid,actor)
    if reviewed is not True:
        raise wf().Problem('REVIEW_REQUIRED','请核对本分析包的参数、来源及单位')
    try:
        validate_package(group,payload)
        if group=='scan':
            current=versions(conn,pid)
            if 'pricing' in current and max(len(current['pricing']['payload']['params']['products']),len(current['pricing']['payload']['params']['parties']))>6:
                raise CalculationError('扫描精确Shapley最多支持6个产品/参与方')
        if group=='panel' and payload['simulated'] and not p['simulated']:
            raise CalculationError('真实项目不能使用模拟面板形成项目分析结果')
        if group=='comparison':
            for rid in payload['result_ids']:
                if not conn.execute('SELECT 1 FROM analysis_results WHERE id=? AND project=?',(rid,pid)).fetchone():
                    raise CalculationError('比较结果不属于本项目')
    except (CalculationError,TypeError) as exc:
        raise wf().Problem('INVALID_ANALYSIS_PARAMETERS',str(exc)) from None
    prior=conn.execute('SELECT max(version) FROM analysis_parameters WHERE project=? AND group_name=?',(pid,group)).fetchone()[0] or 0
    ident=wf().uid()
    conn.execute('INSERT INTO analysis_parameters VALUES(?,?,?,?,?,?,?,?,?,?)',
        (ident,pid,group,prior+1,p['revision'],wf().dump(payload),digest(payload),source,actor,wf().now()))
    invalidate(conn,pid,group)
    wf().audit(conn,'analysis_parameters_'+group,pid,actor=actor)
    return ident,prior+1


def create_batch(conn, p, actor, idem, selected=None):
    pid=p['id']; require_actor(conn,pid,actor)
    old=conn.execute('SELECT * FROM analysis_batches WHERE project=? AND idempotency=?',(pid,idem)).fetchone()
    if old: return old['id'],False
    if selected is not None and (not isinstance(selected,list) or any(not isinstance(k,str) for k in selected)):
        raise wf().Problem('INVALID_MODULES','请选择已注册分析模块')
    selected=list(MODULES) if selected is None else list(dict.fromkeys(selected))
    if not selected or any(k not in MODULES for k in selected):
        raise wf().Problem('INVALID_MODULES','请选择已注册分析模块')
    if 'finance' in selected and 'valuation' not in selected: selected.append('valuation')
    parameters=versions(conn,pid)
    if 'pricing' in parameters and 'scan' in parameters:
        pp=parameters['pricing']['payload']['params']
        if max(len(pp['products']),len(pp['parties']))>6:
            raise wf().Problem('SCAN_LIMIT','扫描精确Shapley最多支持6个产品/参与方')
    context={'parameters':parameters,'confirmation':json.loads(p['confirmation']) if p['confirmation'] else None,
             'confirmation_hash':digest(json.loads(p['confirmation']) if p['confirmation'] else None),'algorithms':ALGORITHMS,
             'rules_version':wf().RULE_VERSION,'flow_version':'crewai-project-analysis-v1','selected_modules':selected}
    bid=wf().uid();seq=(conn.execute('SELECT max(sequence) FROM analysis_batches WHERE project=?',(pid,)).fetchone()[0] or 0)+1
    conn.execute("UPDATE analysis_batches SET status='superseded',updated=? WHERE project=? AND status IN ('queued','running','interrupted')",(wf().now(),pid))
    states={k:{'status':'queued' if k in selected else 'not_selected','message':'' if k in selected else '本次未选择','dependencies':v[2]} for k,v in MODULES.items()}
    conn.execute('INSERT INTO analysis_batches VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                 (bid,pid,actor,p['revision'],idem,'queued',wf().dump(context),wf().dump(states),wf().now(),wf().now(),seq))
    event(conn,bid,'batch_created',{'sequence':seq,'revision':p['revision']})
    wf().audit(conn,'analysis_batch_start',pid,actor=actor)
    return bid,True


def register(bp):
    @bp.route('/api/analysis/registry')
    def analysis_registry():
        return jsonify(algorithms=ALGORITHMS,schemas=SCHEMAS,modules={k:{'title':v[0],'algorithm':v[1],'dependencies':v[2]} for k,v in MODULES.items()})

    @bp.route('/api/projects/<pid>/analysis-packages',methods=['GET','POST'])
    def analysis_packages(pid):
        with wf().LOCK,wf().db() as conn:
            p=wf().project(conn,pid)
            if request.method=='GET':
                return jsonify(parameters=versions(conn,pid),material_revision=p['revision'])
            wf().reviewer(); data=wf().body()
            ident,prior=save_package(conn,p,g.user['id'],data.get('group'),data.get('payload'),wf().text(data,'source',1000),data.get('reviewed'))

        return jsonify(id=ident,version=prior),201

    @bp.route('/api/projects/<pid>/analysis-batches',methods=['GET','POST'])
    def analysis_batches(pid):
        with wf().LOCK,wf().db() as conn:
            p=wf().project(conn,pid)
            if request.method=='GET':
                return jsonify(batches=[{'id':r['id'],'status':r['status'],'revision':r['revision'],'created':r['created'],
                                         'sequence':r['sequence'],'current':is_current(conn,dict(r),p)}
                    for r in conn.execute('SELECT * FROM analysis_batches WHERE project=? ORDER BY sequence DESC LIMIT 50',(pid,))])
            wf().reviewer();data=wf().body();idem=wf().text(data,'idempotency',100)
            bid,created=create_batch(conn,p,g.user['id'],idem,data.get('modules'))
            if not created:
                old=conn.execute('SELECT status FROM analysis_batches WHERE id=?',(bid,)).fetchone()
                return jsonify(id=bid,status=old['status']),200
        dispatch(current_app._get_current_object(),bid)
        return jsonify(id=bid,status='queued'),202

    def get_batch(conn,pid,bid):
        p=wf().project(conn,pid)
        row=conn.execute('SELECT * FROM analysis_batches WHERE id=? AND project=?',(bid,pid)).fetchone()
        if not row:
            raise wf().Problem('BATCH_NOT_FOUND','批次不存在',404)
        return p,row

    @bp.route('/api/projects/<pid>/analysis-batches/<bid>')
    def analysis_batch(pid,bid):
        with wf().db() as conn:
            p,row=get_batch(conn,pid,bid)
            return jsonify(decode_batch(conn,row,p))

    @bp.route('/api/projects/<pid>/analysis-batches/<bid>/events')
    def analysis_events(pid,bid):
        with wf().db() as conn:
            get_batch(conn,pid,bid)
            after=request.args.get('after',0,type=int)
            rows=[dict(r) for r in conn.execute('SELECT * FROM analysis_events WHERE batch=? AND id>? ORDER BY id LIMIT 200',(bid,after))]
            for row in rows:
                row['detail']=json.loads(row['detail'])
            return jsonify(events=rows)

    @bp.route('/api/projects/<pid>/analysis-batches/<bid>/cancel',methods=['POST'])
    def cancel_batch(pid,bid):
        wf().reviewer()
        with wf().LOCK,wf().db() as conn:
            _,row=get_batch(conn,pid,bid)
            if row['status'] not in ('queued','running','interrupted'):
                raise wf().Problem('BATCH_FINISHED','该批次已结束',409)
            states=json.loads(row['modules'])
            for state in states.values():
                if state['status'] in ('queued','running','interrupted'):
                    state.update(status='cancelled',message='用户取消')
            conn.execute("UPDATE analysis_batches SET status='cancelled',modules=?,updated=? WHERE id=?",(wf().dump(states),wf().now(),bid))
            event(conn,bid,'batch_cancelled',{});wf().audit(conn,'analysis_batch_cancel',pid)
        return jsonify(ok=True)

    @bp.route('/api/projects/<pid>/analysis-batches/<bid>/resume',methods=['POST'])
    def resume_batch(pid,bid):
        wf().reviewer()
        with wf().LOCK,wf().db() as conn:
            p,row=get_batch(conn,pid,bid)
            if row['status'] not in ('interrupted','cancelled') or not is_current(conn,dict(row),p):
                raise wf().Problem('BATCH_CANNOT_RESUME','仅当前版本中断或取消批次可恢复；参数变化请运行新批次',409)
            if row['actor']!=g.user['id']:
                raise wf().Problem('BATCH_ACTOR_REQUIRED','请由原执行人恢复批次',403)
            with WORKER_LOCK:
                if (current_app._get_current_object(),bid) in WORKERS:
                    raise wf().Problem('BATCH_STOPPING','工作进程正在停止，请稍后恢复',409)
            states=json.loads(row['modules'])
            for state in states.values():
                if state['status'] not in ('ready','not_selected'):
                    state.update(status='queued',message='')
            conn.execute("UPDATE analysis_batches SET status='queued',modules=?,updated=? WHERE id=?",(wf().dump(states),wf().now(),bid))
            event(conn,bid,'batch_resumed',{})
        dispatch(current_app._get_current_object(),bid)
        return jsonify(id=bid),202

    @bp.route('/api/projects/<pid>/legacy-import',methods=['GET','POST'])
    def legacy_import(pid):
        with wf().LOCK,wf().db() as conn:
            wf().project(conn,pid)
            if request.method=='GET':
                rows=[dict(r) for r in conn.execute('SELECT * FROM legacy_analysis_records WHERE project=? ORDER BY created DESC',(pid,))]
                for row in rows:
                    row['payload']=json.loads(row['payload'])
                return jsonify(records=rows)
            data=wf().body();origin=wf().text(data,'legacy_origin',500);bundle=data.get('bundle')
            try:
                size=len(wf().dump(bundle).encode())
            except (ValueError,TypeError,RecursionError):
                raise wf().Problem('INVALID_LEGACY_DATA','历史备份须为有效JSON，数值不能含NaN或无穷') from None
            if not isinstance(bundle,dict) or size>4*1024*1024:
                raise wf().Problem('LEGACY_LIMIT','历史备份须为对象且最多4MB')
            # Accept the original export format and the extended format, never assign ownership implicitly.
            mapping={'prefs':'pd_prefs','params':'pd_params','snapshots':'pd_snapshots','history':'pd_history',
                     'bench':'pd_bench','versions':'pd_versions','runtime':'runtime'}
            report={'imported':0,'duplicates':0,'capabilities':{},'project_id':pid,'legacy_origin':origin}
            for key,legacy_key in mapping.items():
                value=bundle.get(key)
                if value is None:
                    continue
                values=value if isinstance(value,list) else [value]
                if len(values)>2000:
                    raise wf().Problem('LEGACY_LIMIT','单类历史记录最多2000条')
                for i,record in enumerate(values):
                    if isinstance(record,dict) and ('params' in record or key=='params'):
                        capability='inputs_version_unverified'
                    elif key=='snapshots':
                        capability='summary_only'
                    else:
                        capability='archive_only'
                    ih=digest(record)
                    rid=str(record.get('id',i))[:200] if isinstance(record,dict) else str(i)
                    inserted=conn.execute('INSERT OR IGNORE INTO legacy_analysis_records VALUES(?,?,?,?,?,?,?,?,?,?)',
                        (wf().uid(),pid,g.user['id'],origin,legacy_key,rid,ih,capability,wf().dump(record),wf().now())).rowcount
                    report['imported' if inserted else 'duplicates']+=1
                    report['capabilities'][capability]=report['capabilities'].get(capability,0)+1
            wf().audit(conn,'legacy_import',pid,result=wf().dump(report))
        return jsonify(report)
