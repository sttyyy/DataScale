"""Read-only, role-scoped investigation tools. No model-supplied project identity."""
import json
from jsonschema import validate, ValidationError
from agents import project_registry as registry
from services import analysis, delivery
from services.calculation import digest

VERSION = 'project-investigation-v1'
SCHEMAS = {
    'read_project_evidence': {'type':'object','additionalProperties':False,'properties':{
        'evidence_ids':{'type':'array','maxItems':8,'uniqueItems':True,'items':{'type':'string','maxLength':100}},
        'query':{'type':'string','maxLength':100}}},
    'search_project_rules': {'type':'object','additionalProperties':False,'properties':{'query':{'type':'string','maxLength':100}}},
    'read_saved_results': {'type':'object','additionalProperties':False,'properties':{
        'result_ids':{'type':'array','maxItems':11,'uniqueItems':True,'items':{'type':'string','maxLength':100}}}},
    'read_verified_handoffs': {'type':'object','additionalProperties':False,'properties':{}},
}


def execute(runtime, role, name, arguments):
    from services.agent_project import wf, results
    runtime.check()
    permitted = registry.ROLES[role]['tools'] if role!='coordinator' else ['read_project_evidence','search_project_rules']
    if name not in permitted or name not in SCHEMAS:
        raise wf().Problem('ROLE_TOOL_DENIED','当前角色没有此查证工具权限')
    enabled={t for s in runtime.state['loaded_skills'] for t in s['tools']}
    if name not in enabled:raise wf().Problem('SKILL_TOOL_DENIED','本次 Skill 未授权此查证工具')
    try:validate(arguments,SCHEMAS[name])
    except ValidationError:raise wf().Problem('INVALID_TOOL_ARGUMENTS','查证参数未通过契约校验') from None
    key=digest({'generation':runtime.state.get('generation',0),'role':role,'name':name,'arguments':arguments})
    traces=runtime.state.setdefault('investigations',[])
    old=next((t for t in traces if t['key']==key),None)
    if old:return old
    runtime.charge('tool_calls')
    with wf().db() as conn:
        p=__import__('services.agent_project',fromlist=['project_row']).project_row(conn,runtime.pid)
        if name=='read_project_evidence':
            rows=wf().evidence_for(conn,runtime.pid);known={e['id']:e for e in rows}
            selected=arguments.get('evidence_ids',[])
            if any(e not in known for e in selected):raise wf().Problem('EVIDENCE_ACCESS_DENIED','证据不属于本项目当前材料')
            rows=[known[e] for e in selected] if selected else rows
            query=arguments.get('query','').strip()
            if query:rows=[e for e in rows if query.casefold() in e['quote'].casefold()]
            output={'evidence':[{'id':e['id'],'kind':e['kind'],'location':e['location'],
                'quote':e['quote'][:4000],'truncated':len(e['quote'])>4000} for e in rows[:8]],
                'total_matches':len(rows),'revision':p['revision'],
                'scope':'仅核验返回原文片段；不代表权属或来源真实性已获法律确认'}
        elif name=='search_project_rules':
            query=arguments.get('query','').strip().casefold()
            rows=[r for r in wf().RULES['rules'] if not query or query in wf().dump(r).casefold()]
            output={'version':wf().RULE_VERSION,'scope':wf().RULES['scope'],'rules':rows[:12],'total_matches':len(rows)}
        else:
            bid=runtime.state.get('batch_id')
            b=conn.execute('SELECT * FROM analysis_batches WHERE id=? AND project=?',(bid,runtime.pid)).fetchone()
            if not b or not analysis.is_current(conn,dict(b),p):raise wf().Problem('STALE_RUN','查证结果批次已失效')
            if name=='read_saved_results':
                allowed_modules=registry.ROLES[role]['modules']
                rows=[r for r in results(conn,bid) if allowed_modules is None or r['module'] in allowed_modules]
                known={r['id']:r for r in rows};selected=arguments.get('result_ids',[])
                if any(ident not in known for ident in selected):raise wf().Problem('RESULT_ACCESS_DENIED','结果不属于当前角色及本批次')
                rows=[known[i] for i in selected] if selected else rows
                output={'batch_id':bid,'results':[delivery.interpret(r) for r in rows]}
            else:
                rows=conn.execute('SELECT role,payload FROM agent_handoffs WHERE run=? AND batch=? ORDER BY rowid',(runtime.rid,bid)).fetchall()
                output={'batch_id':bid,'handoffs':[{'role':r['role'],
                    'summary':json.loads(r['payload'])['summary'],
                    'recommendation':json.loads(r['payload'])['recommendation'],
                    'issues':json.loads(r['payload'])['issues'],
                    'facts_hash':digest(json.loads(r['payload'])['facts']),
                    'investigation_ids':json.loads(r['payload']).get('investigation_ids',[])} for r in rows],
                        'scope':'已保存且经服务端结构与事实校验的交接，不等同于人工批准'}
    runtime.check()
    trace={'id':wf().uid(),'key':key,'role':role,'tool':name,'arguments':arguments,'output':output}
    traces.append(trace)
    runtime.save(kind='investigation_completed',detail={'trace_id':trace['id'],'role':role,'tool':name,
        'evidence_ids':[e['id'] for e in output.get('evidence',[])],
        'result_ids':[r['result_id'] for r in output.get('results',[])]})
    return trace
