"""Finite legal action sets and versioned plans, built from trusted business state."""
import copy
from agents import project_registry as registry
from services.calculation import digest

PRIMARY={'observe':'get_analysis_readiness','candidates':'extract_parameter_candidates',
         'calculate':'run_analysis_modules','results':'read_analysis_results','collaborate':'collaborate_specialists'}


def goal_modules(goal):
    found=[]
    for words, modules in [(['定价','成本','产品价格','收益分配'],['pricing','distribution']),
            (['大屏','概览'],['dashboard']),(['估值','价值评估'],['valuation']),
            (['融资','覆盖','压力'],['valuation','finance']),(['入表','会计','摊销'],['asset']),
            (['统计','FM','GRS','检验'],['tests']),(['沙盘'],['pricing','sandbox']),
            (['扫描'],['pricing','scan']),(['基准'],['pricing','benchmark']),(['方案对比'],['comparison'])]:
        if any(w.casefold() in goal.casefold() for w in words):found.extend(modules)
    return list(dict.fromkeys(found or ['valuation','finance']))


def legal_actions(runtime):
    phase=runtime.state['phase']
    enabled={t for s in runtime.state['loaded_skills'] for t in s['tools']}
    names=[PRIMARY[phase]] if phase in PRIMARY else []
    if phase in ('observe','candidates','calculate','results','collaborate'):
        for name in ('read_project_evidence','search_project_rules'):
            if not any(t['role']=='coordinator' and t['tool']==name for t in runtime.state.get('investigations',[])):
                names.append(name)
    return [n for n in names if n in enabled]


def revise(runtime, reason):
    state=runtime.state
    ready=state.get('readiness',{})
    missing=any(not x['ready'] for x in ready.values())
    roles=registry.roles_for(runtime.modules)
    signature=digest({'modules':runtime.modules,'checked':bool(ready),'missing':missing,'roles':roles,
                      'risk_codes':sorted({x for e in state.get('explanations',[]) for x in e.get('risks',[])})})
    if state.get('plan_signature')==signature:
        for step in state.get('plan',{}).get('steps',[]):
            if step['id']=='calculate' and state.get('batch_id'):step['status']='done'
            if step['id']=='results' and state.get('explanations'):step['status']='done'
            if step['id']=='candidates' and state['phase']=='waiting_inputs':step['status']='done'
        return
    revision=state.get('plan_revision',0)+1
    steps=[{'id':'readiness','title':'核验输入、版本与依赖','tool':'get_analysis_readiness','status':'done' if ready else 'pending'}]
    if missing:
        steps += [{'id':'candidates','title':'查证缺项并生成原文候选','tool':'extract_parameter_candidates','status':'pending'},
                  {'id':'human','title':'等待补件与人工确认','status':'waiting'}]
    else:
        steps += [{'id':'calculate','title':'按所选范围运行原算法','tool':'run_analysis_modules','status':'done' if state.get('batch_id') else 'pending'},
                  {'id':'results','title':'读取原结果与专业风险','tool':'read_analysis_results','status':'done' if state.get('explanations') else 'pending'}]
        steps += [{'id':role,'title':registry.ROLES[role]['title']+'：主动查证与交接','role':role,
                   'status':'done' if role in state.get('completed_roles',[]) else 'pending'} for role in roles]
        steps += [{'id':'human','title':'人工处理分歧、复核与交付','status':'waiting'}]
    plan={'revision':revision,'reason':reason,'modules':runtime.modules,'roles':roles,'steps':steps,
          'constraints':['原金额引擎不改','候选不得自动采用','复核与报告由人工处理']}
    state.update(plan_signature=signature,plan_revision=revision,plan=plan)
    state.setdefault('plan_history',[]).append(copy.deepcopy(plan))
    runtime.save(kind='plan_revised' if revision>1 else 'plan_created',detail=plan)
