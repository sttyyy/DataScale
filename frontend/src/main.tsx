import React,{useEffect,useState} from 'react';
import {createRoot,Root} from 'react-dom/client';
import {Alert,Button,Card,Checkbox,Collapse,ConfigProvider,Empty,Input,InputNumber,Progress,Select,Space,Table,Tag,Typography,theme as antdTheme} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import './workspace.css';

type Item=Record<string,any>;
type Context={pid:string;project:Item;api:(p:string,o?:Item)=>Promise<any>;post:(p:string,d?:Item)=>Promise<any>;message:(m:string,e?:boolean)=>void;canReview:boolean;openStage:(s:string)=>void;reload:()=>Promise<void>;model:Item;stage:string};
declare global {interface Window {DSAgentWorkspace:{mount:(c:Context)=>void;clear:()=>void};DSProjectAnalysis?:{mount:(c:Context)=>Promise<void>}}}
const stages=[['materials','材料核验'],['confirm','参数确认'],['analysis','分析结果'],['agents','专业协作'],['delivery','复核与报告'],['archive','历史与审计']];
const labels:Item={queued:'排队中',running:'执行中',waiting_inputs:'待补充输入',waiting_review:'待人工复核',failed:'执行未完成',budget_exceeded:'预算已达上限',cancelled:'已取消',interrupted:'重启后待恢复',stale:'版本已失效',review:'可进入复核',attention:'需关注',blocked:'建议补件',rules:'本机规则 · 离线',cloud:'在线千问'};
const display=(v:any)=>typeof v==='object'?JSON.stringify(v):String(v??'—');
const number=(v:any)=>Number(v||0).toFixed(3);
function Workspace({ctx}:{ctx:Context}){
 const [dark,setDark]=useState(document.body.classList.contains('dark'));
 useEffect(()=>{const observer=new MutationObserver(()=>setDark(document.body.classList.contains('dark')));observer.observe(document.body,{attributes:true,attributeFilter:['class']});return()=>observer.disconnect();},[]);
 const base='/api/projects/'+ctx.pid;
 const [stage,setStage]=useState(ctx.stage),[registry,setRegistry]=useState<Item>({roles:{},skills:[]}),[ready,setReady]=useState<Item>({}),[history,setHistory]=useState<Item[]>([]),[run,setRun]=useState<Item|null>(null),[budget,setBudget]=useState<Item|null>(null);
 const [mode,setMode]=useState('rules'),[goal,setGoal]=useState('核对成本与定价依据，解释原计算结果并整理融资风险，形成待人工复核的专业交接。'),[modules,setModules]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notes,setNotes]=useState<Item>({}),[edits,setEdits]=useState<Item>({}),[source,setSource]=useState(''),[reviewed,setReviewed]=useState(false),[caps,setCaps]=useState<Item>({});
 const key='datascale-agent-run:'+ctx.pid;
 const [autoScope,setAutoScope]=useState(false);
 const chooseStage=(s:string)=>{ctx.openStage(s);setStage(s);};
 const action=async(fn:()=>Promise<any>)=>{setBusy(true);setError('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 const loadRun=async(id:string)=>{const r=await ctx.api(base+'/agent-runs/'+id);setRun(r);setBudget(r.project_budget);sessionStorage.setItem(key,id);return r;};
 const loadHistory=async()=>{const h=await ctx.api(base+'/agent-runs');setHistory(h.runs);return h.runs;};
 useEffect(()=>{let active=true;
   Promise.all([ctx.api('/api/agent-project/registry'),ctx.api(base+'/agent-readiness'),ctx.api(base+'/agent-budget'),ctx.api(base+'/agent-runs')]).then(([reg,r,b,h])=>{
    if(!active)return;setRegistry(reg);setReady(r.modules);setModules(Object.keys(r.modules).filter(k=>r.modules[k].ready));setBudget(b);setCaps(b.limits);setHistory(h.runs);
    const saved=sessionStorage.getItem(key),id=h.runs.some((x:Item)=>x.id===saved)?saved:h.runs[0]?.id;if(id)void loadRun(id).catch(e=>active&&setError(e.message));
   }).catch(e=>active&&setError(e.message));
   const changed=(e:Event)=>setStage((e as CustomEvent).detail);window.addEventListener('datascale-stage',changed);
   return()=>{active=false;window.removeEventListener('datascale-stage',changed);};
 },[ctx.pid]);
 useEffect(()=>{if(!run||!['queued','running'].includes(run.status))return;let active=true;
   const timer=setTimeout(()=>ctx.api(base+'/agent-runs/'+run.id).then(async r=>{if(!active)return;setRun(r);setBudget(r.project_budget);if(!['queued','running'].includes(r.status)){await loadHistory();if(r.batch)await window.DSProjectAnalysis?.mount(ctx);}}).catch(e=>active&&setError(e.message)),1200);
   return()=>{active=false;clearTimeout(timer);};
 },[run]);
 const launch=()=>action(async()=>{const r=await ctx.post(base+'/agent-runs',{goal,mode,...(autoScope?{}:{modules}),idempotency:crypto.randomUUID()});await loadRun(r.id);await loadHistory();});
 const scenario=(module:string)=>action(async()=>{const b=await ctx.api(base+'/analysis-batches/'+run!.batch),r=b.results.find((x:Item)=>x.module===module);if(!r)throw new Error('本批次没有所选情景结果');const sid=module==='scan'?r.output.best?.scenario_id:r.output.scenario_id;if(!sid)throw new Error('未找到合规情景');await ctx.post(base+'/scenario-proposals',{result_id:r.id,scenario_id:sid,run_id:run!.id});await loadRun(run!.id);});
 const roleIds=run?.state?.required_roles||Object.keys(registry.roles||{}).filter(id=>['evidence','review'].includes(id)||registry.roles[id].modules?.some((m:string)=>modules.includes(m)));
 const roles=roleIds.filter((id:string)=>registry.roles?.[id]).map((id:string)=>[id,registry.roles[id]] as [string,Item]);
 const active=run&&['queued','running'].includes(run.status);
 const pending=run?.disagreements?.filter((d:Item)=>d.status==='open')||[];
 const cards=roles.map(([id,spec]:[string,any])=>{
  const h=run?.handoffs?.find((x:Item)=>x.role===id),op=h?.payload;
  return <Card key={id} size="small" title={spec.title} extra={<Tag color={op?'green':'default'}>{op?'已验证交接':'待执行'}</Tag>}>
   <Typography.Paragraph type="secondary">{spec.duty}</Typography.Paragraph>
   {op?<><p>{op.summary}</p><Tag>{labels[op.recommendation]}</Tag><p className="ds-source">原批次：{h.batch} · 事实指纹：{h.source_hash.slice(0,16)}</p>
    {op.facts.slice(0,3).map((f:Item,i:number)=><p key={i} className="ds-fact-preview">{f.label} <b>{display(f.value)}</b> {f.unit}</p>)}
    <Collapse size="small" items={[{key:'facts',label:'已绑定原结果事实 · '+op.facts.length+' 项',children:<Table<Item> size="small" pagination={false} rowKey={(f)=>f.result_id+f.label} dataSource={op.facts} scroll={{x:390}} columns={[
      {title:'原结果事实',dataIndex:'label'},{title:'值',dataIndex:'value',render:display},{title:'单位',dataIndex:'unit'}]}/>},
      {key:'risks',label:'专业风险与适用范围 · '+op.issues.length+' 项',children:op.issues.length?op.issues.map((x:Item,i:number)=><Alert key={i} type={x.severity==='blocking'?'error':'warning'} title={x.message} className="ds-gap"/>):<p>此角色未记录额外风险；仍需人工复核。</p>},
      {key:'investigations',label:'主动查证记录 · '+(op.investigation_ids?.length||0)+' 项',children:<Collapse size="small" items={(run?.state?.investigations||[]).filter((t:Item)=>op.investigation_ids?.includes(t.id)).map((t:Item)=>({key:t.id,label:registry.tools?.[t.tool]?.description||t.tool,children:<pre className="ds-investigation">{JSON.stringify(t.output,null,2)}</pre>}))}/>}]} />
   </>:<p>专业意见通过结构和金额一致性校验后显示。</p>}
  </Card>;
 });
 return <ConfigProvider locale={zhCN} theme={{algorithm:dark?antdTheme.darkAlgorithm:antdTheme.defaultAlgorithm,token:{colorPrimary:'#167c7c',borderRadius:10,fontFamily:'system-ui, Microsoft YaHei, sans-serif'},components:{Card:{headerFontSize:15}}}}>
  <div className="ds-agent-shell">
   <nav aria-label="项目阶段" className="ds-stage-nav">{stages.map(([id,title],i)=><Button key={id} type={stage===id?'primary':'default'} onClick={()=>chooseStage(id)}><span className="ds-step">{i+1}</span>{title}</Button>)}</nav>
   <div hidden={stage!=='agents'}>
   <Card className="ds-control" title={<span>专业协作工作台 <Tag>CrewAI · 多 Agent</Tag></span>} extra={<Button onClick={()=>chooseStage('analysis')}>查看原算法图表</Button>}>
    <Alert type="info" title="金额以原算法保存的结果为准；专业角色解释依据与风险，交付由人工复核。" />
    {error&&<Alert className="ds-gap" type="error" title={error} closable onClose={()=>setError('')}/>}
    <div className="ds-controls">
     <label>协作模式<Select aria-label="协作模式" value={mode} onChange={setMode} options={[{value:'rules',label:labels.rules},{value:'cloud',label:labels.cloud,disabled:!ctx.model?.available}]}/></label>
     <label className="ds-goal">本次目标<Input.TextArea aria-label="本次协作目标" value={goal} onChange={e=>setGoal(e.target.value)} maxLength={500} autoSize={{minRows:2,maxRows:3}}/></label>
    </div>
    <p className="ds-caption">{mode==='rules'?'本机规则模式使用真实 CrewAI 角色与任务流程，专业说明由固定规则生成，可离线演示。':'在线千问参与受控编排与专业意见生成，必要的脱敏上下文会发送至已配置服务。'}</p>
    <Checkbox checked={autoScope} onChange={e=>setAutoScope(e.target.checked)}>按目标关键词规划分析范围</Checkbox>
    {autoScope&&<p className="ds-caption">系统按已注册业务关键词确定范围，并核验输入；缺项会进入待补件。最终范围在执行计划中展示。</p>}
    <Collapse items={[{key:'scope',label:'手动分析范围 · '+modules.length+' 个模块',children:<div className="ds-module-grid">{Object.entries(ready).map(([id,m]:[string,any])=><label key={id}><Checkbox disabled={autoScope} checked={modules.includes(id)} onChange={e=>setModules(xs=>e.target.checked?[...xs,id]:xs.filter(x=>x!==id))}>{m.title}</Checkbox><small>{m.ready?'输入已就绪':m.missing.join('；')}</small></label>)}</div>}]}/>
    <Space wrap className="ds-gap">
     <Button type="primary" loading={busy} disabled={!ctx.canReview||!!active||(!autoScope&&!modules.length)} onClick={launch}>启动专业协作</Button>
     {active&&<Button danger onClick={()=>action(async()=>{await ctx.post(base+'/agent-runs/'+run!.id+'/cancel');await loadRun(run!.id);})}>取消执行</Button>}
     {run&&['cancelled','interrupted','failed','waiting_inputs'].includes(run.status)&&<Button disabled={!ctx.canReview||busy} onClick={()=>action(async()=>{await ctx.post(base+'/agent-runs/'+run.id+'/resume');await loadRun(run.id);})}>恢复已保存步骤</Button>}
     <Button onClick={()=>chooseStage('analysis')}>配置输入 / 查看结果</Button>
     <Button onClick={()=>chooseStage('delivery')}>人工复核与报告</Button>
    </Space>
    {budget&&<div className="ds-budget-grid">{[['model_calls','模型调用','次'],['tool_calls','工具动作','次'],['active_seconds','主动执行时间','秒'],['cost','费用估算','元']].map(([key,title,unit])=><div key={key}><b>{title}</b><span>{number(budget.usage[key])} / {budget.limits[key]} {unit}</span><Progress size="small" showInfo={false} percent={budget.limits[key]?Math.min(100,100*(budget.usage[key]+(key==='cost'?budget.usage.reserved_cost:0))/budget.limits[key]):0}/></div>)}</div>}
    <Collapse className="ds-gap" items={[{key:'budget',label:'项目总预算 · 包含材料在线核验和专业协作，恢复与新任务继续累计',children:<>
     <p>费用根据配置单价估算，预留费用 {number(budget?.usage.reserved_cost)} 元；服务商账单为实际费用依据。等待人工处理不计主动执行时间。</p>
     <Space wrap>{[['model_calls','模型次数'],['tool_calls','工具次数'],['active_seconds','执行秒数'],['cost','估算费用上限']].map(([id,title])=><label key={id}>{title}<InputNumber aria-label={title} value={caps[id]} min={budget?.usage[id]||0} onChange={v=>setCaps(x=>({...x,[id]:v}))}/></label>)}<Button disabled={!ctx.canReview||busy} onClick={()=>action(async()=>{setBudget(await ctx.post(base+'/agent-budget',caps));ctx.message('预算已保存，累计用量保留。');})}>保存上限</Button></Space>
    </>},{key:'skills',label:'已注册 Skill 与职责',children:<Collapse items={(run?.state?.loaded_skills||registry.skills||[]).map((s:Item)=>({key:s.id,label:(s.title||s.id)+' · '+s.version,children:<><p>内容指纹：{s.content_hash?.slice(0,16)}</p><pre className="ds-investigation">{s.instructions}</pre></>}))}/>}]} />
   </Card>
   <div className="ds-run-heading"><h3>专业交接与分歧</h3><Select aria-label="协作运行历史" placeholder="选择协作运行" value={run?.id} onChange={id=>action(()=>loadRun(id))} options={history.map(r=>({value:r.id,label:r.created+' · '+labels[r.status]}))}/></div>
   {run?<><Space wrap><Tag color={run.status==='waiting_review'?'green':'blue'}>{labels[run.status]||run.status}</Tag><Tag>{labels[run.mode]}</Tag><span>{run.current?'当前输入版本':'历史输入版本'} · {run.modules.length} 个模块</span></Space>
    {run.error&&<Alert className="ds-gap" type="warning" title={run.error}/>}
    {run.status==='waiting_inputs'&&<Alert className="ds-gap" type="warning" title="输入尚未齐全。核对候选或在分析结果中配置参数后，恢复此任务。"/>}
    {run.state?.plan&&<Card size="small" className="ds-gap" title={'协作执行计划 · 第 '+run.state.plan.revision+' 版'} extra={<Tag>{run.state.task_contract?.source==='goal_rules'?'按目标规划':'手动范围'}</Tag>}>
     <p>{run.state.plan.reason}</p>
     <Table<Item> size="small" pagination={false} rowKey="id" dataSource={run.state.plan.steps} columns={[{title:'任务',dataIndex:'title'},{title:'状态',dataIndex:'status',render:(s:string)=><Tag color={s==='done'?'green':s==='waiting'?'orange':'default'}>{s==='done'?'已完成':s==='waiting'?'人工处理':'待执行'}</Tag>}]}/>
     <Collapse className="ds-gap" items={[{key:'plans',label:'计划修订记录 · '+(run.state.plan_history?.length||0)+' 版',children:<pre className="ds-investigation">{JSON.stringify(run.state.plan_history,null,2)}</pre>},
      {key:'coordinator',label:'协调器查证记录',children:<Collapse items={(run.state.investigations||[]).filter((t:Item)=>t.role==='coordinator').map((t:Item)=>({key:t.id,label:registry.tools?.[t.tool]?.description||t.tool,children:<pre className="ds-investigation">{JSON.stringify(t.output,null,2)}</pre>}))}/>}]} />
    </Card>}
    <div className="ds-role-grid">{cards}</div>
    {run.batch&&run.current&&run.status==='waiting_review'&&<Space wrap className="ds-gap">{run.modules.includes('scan')&&<Button disabled={!ctx.canReview||busy} onClick={()=>scenario('scan')}>生成最优扫描情景候选</Button>}{run.modules.includes('sandbox')&&<Button disabled={!ctx.canReview||busy} onClick={()=>scenario('sandbox')}>生成沙盘情景候选</Button>}</Space>}
    {run.proposals?.map((p:Item)=><Card key={p.id} size="small" title="材料参数候选 · 人工核对后采用" className="ds-gap">
     <Table<Item> pagination={false} size="small" rowKey={(e)=>e.evidence_id+e.field} scroll={{x:520}} dataSource={p.evidence} columns={[{title:'字段',dataIndex:'field'},{title:'原文值',dataIndex:'value'},{title:'单位',dataIndex:'unit'},{title:'定位',dataIndex:'location'},{title:'原文',dataIndex:'quote'}]}/>
     <Input.TextArea aria-label="候选完整参数 JSON" className="ds-gap" rows={6} value={edits[p.id]??JSON.stringify(p.payload,null,2)} onChange={e=>setEdits(x=>({...x,[p.id]:e.target.value}))}/>
     <Input aria-label="候选采用依据" placeholder="填写核对来源与单位的依据" value={source} onChange={e=>setSource(e.target.value)}/>
     <Checkbox checked={reviewed} onChange={e=>setReviewed(e.target.checked)}>已核对完整参数、原文来源与单位</Checkbox>
     <Button disabled={!ctx.canReview||!reviewed||!source||p.status==='adopted'||busy} onClick={()=>action(async()=>{await ctx.post(base+'/agent-proposals/'+p.id+'/adopt',{payload:JSON.parse(edits[p.id]??JSON.stringify(p.payload)),source,reviewed});await ctx.reload();})}>{p.status==='adopted'?'已生成新参数版本':'采用为新参数版本'}</Button>
    </Card>)}
    {run.disagreements?.map((d:Item)=><Card key={d.id} size="small" title={<Space><Tag color={d.status==='open'?'orange':'green'}>{d.status==='open'?'待处理':'已记录人工意见'}</Tag>{d.code}</Space>} className="ds-gap">
     <p>{d.detail.reason}</p>{d.detail.opinions&&<Space wrap>{d.detail.opinions.map((o:Item)=><Tag key={o.role}>{registry.roles[o.role]?.title}：{labels[o.recommendation]}</Tag>)}</Space>}
     {d.status==='resolved'?<p>{d.resolution}</p>:<Space.Compact className="ds-resolution"><Input aria-label="分歧处理意见" placeholder="填写核验意见，保留各方原始结论" value={notes[d.id]||''} onChange={e=>setNotes(x=>({...x,[d.id]:e.target.value}))}/><Button disabled={!ctx.canReview||!notes[d.id]||busy} onClick={()=>action(async()=>{await ctx.post(base+'/agent-runs/'+run.id+'/disagreements/'+d.id+'/resolve',{note:notes[d.id]});await loadRun(run.id);})}>记录处理意见</Button></Space.Compact>}
    </Card>)}
    {!!pending.length&&<p className="ds-caption">分歧保留至人工处理，不因角色多数意见自动批准。</p>}
    <Collapse className="ds-gap" items={[{key:'events',label:'结构化执行轨迹 · '+run.events.length+' 条记录',children:<Table size="small" pagination={{pageSize:8}} rowKey="id" scroll={{x:600}} dataSource={run.events} columns={[{title:'时间',dataIndex:'created'},{title:'步骤',dataIndex:'kind'},{title:'记录',dataIndex:'detail',render:v=><span className="ds-event-json">{JSON.stringify(v)}</span>}]}/>}]}/>
   </>:<Empty className="ds-gap" description="选择范围并启动后，适用专业角色的查证、交接与原结果事实会显示在这里。"/>}
   </div>
  </div>
 </ConfigProvider>;
}
let root:Root|null=null;
function clear(){root?.unmount();root=null;document.getElementById('ddReactRoot')?.remove();document.querySelector('#ddDetail .dd-stages')?.removeAttribute('hidden');}
function mount(ctx:Context){clear();const host=document.createElement('div');host.id='ddReactRoot';document.querySelector('#ddDetail .dd-stages')?.after(host);if(!host.parentNode)return;root=createRoot(host);root.render(<Workspace ctx={ctx}/>);document.querySelector('#ddDetail .dd-stages')?.setAttribute('hidden','');}
window.DSAgentWorkspace={mount,clear};
