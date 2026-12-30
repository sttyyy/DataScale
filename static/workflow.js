/* Online Qwen / CrewAI workflow; all authorization and state checks live on the server. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let auth = {}, config = {}, selected = null, project = null, polling = null;
  const projectStages=new Map();
  function openStage(stage) {
    projectStages.set(selected,stage);
    document.querySelectorAll('#ddDetail [data-stage-panel]').forEach(el=>el.hidden=el.dataset.stagePanel!==stage);
    document.querySelectorAll('#ddDetail [data-stage]').forEach(el=>{
      const active=el.dataset.stage===stage;el.classList.toggle('selected',active);el.setAttribute('aria-selected',String(active));
    });
    if(stage==='analysis')window.dispatchEvent(new Event('resize'));
    if(stage==='delivery')window.DSDelivery?.refresh();
    window.dispatchEvent(new CustomEvent('datascale-stage',{detail:stage}));
    if(selected){const url=new URL(location.href);url.searchParams.set('project',selected);url.searchParams.set('stage',stage);history.replaceState(null,'',url);}
  }
  function organizeProject(p) {
    const detail=$('ddDetail'), sections=Array.from(detail.children);
    const [overview,materials,verification,execution,confirmation,legacy,evidence,audit]=sections;
    overview.classList.add('dd-project-header');
    overview.querySelector('form').outerHTML=`<details class="dd-members"><summary>项目成员与权限</summary>${overview.querySelector('form').outerHTML}</details>`;
    const memberInfo=overview.querySelector('.hint');if(memberInfo)overview.querySelector('.dd-members').append(memberInfo);
    const tabs=document.createElement('nav');tabs.className='dd-stages';tabs.setAttribute('aria-label','尽调处理阶段');tabs.setAttribute('role','tablist');
    const stages=[['materials','材料核验',p.materials.some(m=>m.active)?`${p.materials.filter(m=>m.active).length} 份材料`:'上传材料'],['confirm','参数确认',p.data_type==='public'?'企业融资专用':p.confirmation?'已确认':'待核对原文'],['analysis','分析结果',p.data_type==='public'?'公共数据独立定价':p.confirmation?'可开展估值与融资':'独立配置分析输入'],['agents','专业协作','CrewAI 专业交接'],['delivery','复核与报告',p.delivery?.status||'明确范围后交付'],['archive','历史与审计','版本与操作记录']];
    tabs.innerHTML=stages.map(([key,title,hint],i)=>`<button type="button" role="tab" data-stage="${key}" aria-controls="ddStage${key}"><span>${String(i+1).padStart(2,'0')}</span><b>${title}</b><small>${esc(hint)}</small></button>`).join('');
    overview.after(tabs);
    for(const [key] of stages){const pane=document.createElement('div');pane.id='ddStage'+key;pane.dataset.stagePanel=key;pane.setAttribute('role','tabpanel');detail.append(pane);}
    $('ddStagematerials').append(materials,verification,evidence);
    const log=document.createElement('details');log.className='dd-execution-details';log.innerHTML='<summary>核验执行记录与用量</summary>';log.append(execution);verification.append(log);
    verification.querySelector('.hint').textContent='在线千问会将必要的脱敏段落发送至国内百炼；规则方式在本机运行。计划、用量和执行记录可在下方展开查看。';
    const findingHint=verification.querySelector('#ddTask + .hint');
    if(findingHint)findingHint.textContent=p.tasks[0]?.status==='succeeded'?'本次核验未发现已记录的风险项；仍需核对候选字段与原文依据。':'请提交材料并开始核验，完成后查看风险项与候选字段。';
    $('ddStageconfirm').append(confirmation);
    if(p.data_type==='public'){
      confirmation.querySelector('details').hidden=true;
      confirmation.insertAdjacentHTML('afterbegin','<p class="dd-confirmed">此项目用于公共数据独立定价。融资尽调确认当前只支持企业自营数据产品，请在“分析结果”中配置公共定价输入。</p>');
    }
    const archived=document.createElement('details');archived.innerHTML='<summary>旧版估值快照与兼容测算</summary>';archived.append(legacy);
    $('ddStagearchive').append(archived,audit);
    tabs.querySelectorAll('[data-stage]').forEach(button=>button.onclick=()=>openStage(button.dataset.stage));
    const requested=new URL(location.href).searchParams.get('stage');
    openStage(projectStages.get(p.id)||(stages.some(([key])=>key===requested)?requested:(p.confirmation||p.data_type==='public'?'analysis':'materials')));
  }
  const vDefaults = {resetCost:0,newRate:0,annualIncome:0,discountRate:0,years:1,growth:0,unitPrice:0,quantity:0,adjust:1,wCost:0.3,wIncome:0.7,wMarket:0};
  const plDefaults = {pledgeRatio:0.6,years:1,rate:0.05,covReq:1.5,warn:1.2,stress1:0.2,stress2:0.35};
  const plLabels = {pledgeRatio:'质押率（小数）',years:'融资期限（年）',rate:'利率（小数）',covReq:'要求覆盖率（倍）',warn:'预警覆盖率（倍）',stress1:'压力降幅1（小数）',stress2:'压力降幅2（小数）'};
  const vLabels = {wCost:'成本法权重',wIncome:'收益法权重',wMarket:'市场法权重'};
  function message(value, error = false) { $('ddMessage').textContent = value; $('ddMessage').className = error ? 'dd-error' : ''; }
  async function api(path, options = {}) {
    const headers = {'X-CSRF-Token':auth.csrf || '', ...(options.headers || {})};
    if (options.body && !(options.body instanceof FormData)) { headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(options.body); }
    const response = await fetch(path, {...options, headers, credentials:'same-origin'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '请求失败');
    return result;
  }
  const post = (path, data = {}) => api(path, {method:'POST', body:data});
  const formData = form => Object.fromEntries(new FormData(form).entries());
  const canReview = () => ['admin','reviewer'].includes(auth.user?.role);
  const evidenceLink = id => `<a href="#dd-e-${esc(id)}">定位原文</a>`;
  async function protect(fn) { try { await fn(); } catch(error) { message(error.message, true); } }
  async function refresh() {
    auth = await api('/api/auth/session');
    $('ddAuth').hidden = !!auth.user;
    $('ddWorkspace').hidden = !auth.user;
    $('ddLogout').hidden = !auth.user;
    $('ddUser').textContent = auth.user ? `${auth.user.username} · ${{admin:'管理员',reviewer:'审核人员',applicant:'企业申请人'}[auth.user.role]}` : '';
    $('ddAuthTitle').textContent = auth.setup_required ? '首次启动 · 设置本机管理员' : '登录尽调工作台';
    $('ddLogin').textContent = auth.setup_required ? '创建管理员并登录' : '登录';
    $('ddRegister').hidden = auth.setup_required;
    $('ddAuthHint').textContent = auth.setup_required ? '请设置自己的账号和至少10位密码。管理员可创建审核账号，企业可独立注册。' : '原有模拟测算无需登录。项目材料与计算记录需要登录后访问。';
    if (!auth.user) { $('ddModel').textContent = '在线千问 · 登录后查看服务配置'; return; }
    $('ddAdmin').hidden = auth.user.role !== 'admin';
    config = await api('/api/workflow/config');
    $('ddModel').textContent = config.model_service.available ? `● ${config.model_service.model} · ${config.model_service.verified ? '连通已验证' : '凭据已配置'} · 国内在线服务` : '○ 在线凭据未配置 · 可先规则核验';
    await listProjects();
    if (selected) await loadProject(selected);
  }
  async function listProjects() {
    const result = await api('/api/projects');
    if(!selected){const remembered=new URL(location.href).searchParams.get('project');if(result.projects.some(p=>p.id===remembered))selected=remembered;}
    $('ddProjects').innerHTML = result.projects.length ? result.projects.map(p => `<button class="btn dd-project ${p.id === selected ? 'selected' : ''}" data-project="${esc(p.id)}">${esc(p.name)}<br><small>${p.simulated ? '模拟' : '真实'} · ${esc(p.delivery&&p.delivery.status!=='尚未运行分析'?p.delivery.status:p.state)} · 材料修订 ${p.revision}</small></button>`).join('') : '<p class="hint">暂无获授权项目</p>';
    $('ddProjects').querySelectorAll('[data-project]').forEach(button => button.onclick = () => protect(async () => { selected = button.dataset.project; await loadProject(selected); await listProjects(); }));
  }
  function numberInput(group, key, value, label) {
    const lower = key === 'growth' ? '-0.99' : '0';
    return `<label>${esc(label)}<input type="number" name="${group}.${key}" value="${esc(value)}" step="${key === 'years' && group === 'valuation' ? '1' : 'any'}" min="${lower}" required></label>`;
  }
  function renderParams(p) {
    const v = {...vDefaults}, pl = {...plDefaults}, c = p.candidates || [];
    Object.keys(v).forEach(key => { const item = c.find(row => row.field === key); if (item) v[key] = item.value; });
    if (p.materials.some(m => m.active && m.kind === 'comparable')) { v.wMarket = 0.3; v.wIncome = 0.4; }
    Object.assign(v, p.confirmation?.valuation || {}); Object.assign(pl, p.confirmation?.pledge || {});
    const inputs = Object.keys(v).map(key => {
      const label = config.fields[key]?.label || vLabels[key];
      const options = c.filter(row => row.field === key);
      const hint = options.length ? `${options[0].source} · 原文值 ${options[0].value}` : config.fields[key] ? '未抽取到依据；启用对应方法前需补齐' : '人工方法选择假设';
      return `<div>${numberInput('valuation', key, v[key], label)}<small>${esc(hint)}</small>${config.fields[key] ? `<select name="binding.${key}" aria-label="${esc(label)}证据"><option value="">选择原文证据</option>${options.map(row => `<option value="${esc(row.evidence_id)}" ${p.confirmation?.bindings[key]?.evidence_id === row.evidence_id ? 'selected' : ''}>${esc(p.evidence.find(e => e.id === row.evidence_id)?.location)} · ${esc(row.value)}</option>`).join('')}</select>` : ''}</div>`;
    }).join('');
    const rights = ['sourceDescription','authorizedPurpose','authorizationExpiry'].map(key => `<label>${esc(config.fields[key].label)}原文<select name="binding.${key}" required><option value="">请逐项核对并选择</option>${c.filter(row => row.field === key).map(row => `<option value="${esc(row.evidence_id)}" ${p.confirmation?.bindings[key]?.evidence_id === row.evidence_id ? 'selected' : ''}>${esc(row.value)} · ${esc(p.evidence.find(e => e.id === row.evidence_id)?.location)}</option>`).join('')}</select></label>`).join('');
    return `<section class="card"><h2>参数与原文确认</h2><p class="hint">金额：万元；比例：0–1。参数与所选原文保持一致，未启用的方法权重填0。</p>${p.confirmation?'<p class="dd-confirmed">✓ 当前材料参数已确认，可进入分析结果开展测算。</p>':''}<details ${p.confirmation?'':'open'}><summary>${p.confirmation?'修改已确认参数':'核对并确认本项目参数'}</summary><form id="ddConfirm" class="dd-form">
      <fieldset><legend>权益与授权依据</legend><div class="dd-params">${rights}</div></fieldset><fieldset><legend>估值参数与方法权重</legend><div class="dd-params">${inputs}</div></fieldset>
      <label>方法适用性、可比性与权重依据<textarea name="method_reason" required maxlength="1000">${esc(p.confirmation?.method_reason || '')}</textarea></label>
      <fieldset><legend>融资情景假设</legend><div class="dd-params">${Object.keys(pl).map(key => numberInput('pledge',key,pl[key],plLabels[key])).join('')}</div></fieldset>
      <label>融资情景假设及来源<textarea name="financing_reason" required maxlength="1000">${esc(p.confirmation?.financing_reason || '')}</textarea></label>
      <label class="dd-check"><input type="checkbox" name="rights_verified" required ${p.confirmation?.rights_verified ? 'checked' : ''}>我已核对数据来源、经营范围、用途及期限（模拟项目按模拟资料核验）</label>
      <label>权益核验意见<textarea name="rights_note" required maxlength="1000">${esc(p.confirmation?.rights_note || '')}</textarea></label>
      <button class="btn primary" ${!canReview() ? 'disabled' : ''}>确认当前材料版本与参数</button>
      ${!canReview() ? '<p class="hint">仅分配到本项目的审核人员可确认参数和测算。</p>' : ''}
    </form></details></section>`;
  }
  async function loadProject(pid) {
    if (polling) clearTimeout(polling);
    const fetched = await api('/api/projects/' + pid);
    if (selected !== pid) return;
    project = fetched;
    window.DSAgentWorkspace?.clear();
    const p = project, base = '/api/projects/' + pid;
    const active = p.materials.filter(m => m.active);
    const materials = p.materials.map(m => `<tr class="${m.active ? '' : 'dd-stale'}"><td>${esc(config.kinds[m.kind])}</td><td>${esc(m.name)}<br><small>v${m.version} · ${m.active ? '当前' : '已停用'} · SHA ${esc(m.sha.slice(0,12))}</small></td><td><a href="${base}/materials/${esc(m.id)}">下载</a> ${m.active ? `<button class="btn" data-retire="${esc(m.id)}">停用</button>` : ''}</td></tr>`).join('');
    const risks = (p.findings || []).map(f => `<div class="dd-risk ${f.blocking ? '' : 'info'}"><b>${f.blocking ? '阻断' : '提示'} · ${esc(f.rule_id)}</b> ${esc(f.description)} ${(f.evidence_ids || []).map(evidenceLink).join(' ')}<br><small>${esc(f.status)} · ${esc(f.rules_version)}</small></div>`).join('');
    const candidates = (p.candidates || []).map(c => `<tr><td>${esc(config.fields[c.field]?.label || c.field)}</td><td>${esc(c.value)}</td><td>${esc(c.source)} · ${p.confirmation?.bindings[c.field]?.evidence_id===c.evidence_id?'已确认':'待人工确认'}<br>${evidenceLink(c.evidence_id)}</td></tr>`).join('');
    const running = p.tasks.find(t => ['running','queued'].includes(t.status));
    const latest = p.calculations[0];
    let resultHTML = '<p class="hint">审核人员确认带证据的参数后，可调用既有引擎测算。</p>';
    if (latest) {
      const out = latest.output;
      const current = latest.revision === p.revision && p.state === '待复核' && JSON.stringify(latest.inputs) === JSON.stringify(p.confirmation);
      resultHTML = `<p class="hint">计算版本 ${latest.version} · ${current ? '当前材料版本' : '历史快照，当前需重新确认与测算'} · ${esc(latest.created)}</p><div class="dd-kpis"><div class="kpi"><div class="k">综合估值</div><div class="v">${out.valuation.combined.toFixed(2)}<small> 万元</small></div></div><div class="kpi"><div class="k">融资测算额度上限</div><div class="v">${out.finance.loan.toFixed(2)}<small> 万元</small></div></div><div class="kpi"><div class="k">资产覆盖率</div><div class="v">${out.finance.coverage.toFixed(2)}<small> 倍</small></div></div></div>
      <p>${esc(out.range_label)}：${out.valuation.range.join(' – ')} 万元</p><p>${esc(out.amount_label)}</p><p>偿债来源：${esc(out.repayment.status)} · ${esc(out.repayment.description)} ${out.repayment.scenario_dscr !== undefined ? '情景 DSCR ' + out.repayment.scenario_dscr : ''}</p>
      <div class="dd-table"><table><thead><tr><th>压力降幅</th><th>价值（万元）</th><th>覆盖率</th><th>要求覆盖</th><th>预警</th></tr></thead><tbody>${out.finance.stress.map(s => `<tr><td>${s.drop}%</td><td>${s.value}</td><td>${s.coverage}</td><td>${s.pass ? '满足' : '未满足'}</td><td>${s.breachWarn ? '触及' : '未触及'}</td></tr>`).join('')}</tbody></table></div>
      <p class="hint">${esc(latest.engine)} · ${esc(latest.rules)} · 待人工复核</p><button class="btn" id="ddViewCharts">将此快照送入原有图表查看</button>`;
    }
    $('ddDetail').innerHTML = `<section class="card"><h2>${esc(p.name)} <span class="badge">${p.simulated ? '模拟资料' : '真实资料'}</span></h2><p>${esc(p.subject)} · ${esc(p.product)} · 用途：${esc(p.purpose)}</p><div class="dd-toolbar"><span class="badge" data-delivery-state>${esc(p.delivery?.completed?p.delivery.status:p.state)}</span><span>材料修订 ${p.revision}</span><span>融资需求 ${p.financing} 万元</span></div><p class="hint">项目成员：${p.members.map(m => esc(m.username) + '（' + esc(m.role) + '）').join('、')}</p><form id="ddAssign" class="dd-toolbar"><label>分配审核账号<input name="username" placeholder="审核人员账号" required maxlength="40"></label><button class="btn">分配</button></form></section>
    <section class="card"><h2>材料与版本</h2><p class="hint">支持 TXT、MD、DOCX、含文本 PDF，每份20MB、每项目20份当前材料。扫描件先OCR并核对。旧材料保留历史，停用后不能用于当前参数。</p>
      <form id="ddUpload" class="dd-form"><div class="dd-params"><label>用途<select name="kind">${Object.keys(config.kinds).map(key => `<option value="${key}">${esc(config.kinds[key])}</option>`).join('')}</select></label><label>替换版本<select name="replaces"><option value="">新增材料</option>${active.map(m => `<option value="${esc(m.id)}">${esc(m.name)} v${m.version}</option>`).join('')}</select></label><label>文件<input name="file" type="file" accept=".txt,.md,.docx,.pdf" required></label></div><button class="btn">上传并解析</button></form>
      ${p.simulated && !p.materials.length ? '<div class="dd-toolbar"><select id="ddDemoScenario"><option value="normal">齐备材料</option><option value="missing_authorization">授权缺失</option><option value="expired_authorization">授权到期</option></select><button class="btn" id="ddDemo">导入模拟材料</button></div>' : ''}
      <div class="dd-table"><table><thead><tr><th>用途</th><th>文件版本与摘要</th><th>操作</th></tr></thead><tbody>${materials || '<tr><td colspan="3">尚未提交材料</td></tr>'}</tbody></table></div></section>
    <section class="card"><h2>材料核验与候选字段</h2><div class="dd-toolbar"><button class="btn primary" id="ddAnalyze" ${running ? 'disabled' : ''}>在线千问核验</button><button class="btn" id="ddRules" ${running ? 'disabled' : ''}>仅规则核验</button>${running ? '<button class="btn" id="ddCancel">取消任务</button>' : ''}</div><p class="hint">在线千问会把本项目必要的脱敏段落发送至国内百炼。CrewAI Flow保存计划和步骤；最多12次模型调用、20次工具动作、180秒主动执行，字段格式失败最多重试1次。规则模式独立执行。</p><div id="ddTask">${p.tasks.slice(0,1).map(t => `<p>${esc(t.mode)} · ${esc(t.status)} · ${esc(t.error || '')}</p>`).join('')}</div>${risks || '<p class="hint">本次核验未发现已记录的风险项；仍需核对材料与原文依据。</p>'}<div class="dd-table"><table><thead><tr><th>字段</th><th>候选值</th><th>依据与状态</th></tr></thead><tbody>${candidates || '<tr><td colspan="3">暂无候选字段</td></tr>'}</tbody></table></div>
    ${canReview() ? `<details><summary>人工修正候选字段</summary><form id="ddCorrect" class="dd-form"><label>字段<select name="field">${Object.entries(config.fields).map(([key,val]) => `<option value="${key}">${esc(val.label)}</option>`).join('')}</select></label><label>原文证据<select name="evidence_id">${p.evidence.filter(e => e.active).map(e => `<option value="${esc(e.id)}">${esc(e.name)} · ${esc(e.location)}</option>`).join('')}</select></label><label>原文中的值（含单位或百分号）<input name="value" required></label><label>包含该值的连续原文片段<textarea name="quote" required></textarea></label><label>修正理由<input name="reason" required maxlength="500"></label><button class="btn">保存修正并重新检查</button></form></details>` : ''}</section>
<section class="card"><h2>执行计划与调用记录</h2><div id="ddAgentRun"><p class="hint">启动在线任务后显示计划、步骤状态和用量。计划的人工确认环节由审核人员操作。</p></div></section>
    ${renderParams(p)}
    <section class="card"><h2>④ 引擎测算与版本</h2><div class="dd-toolbar"><button class="btn primary" id="ddCalculate" ${!canReview() || !p.confirmation ? 'disabled' : ''}>调用现有引擎并保存快照</button></div>${resultHTML}
    <details><summary>历史计算与复算输入（${p.calculations.length}版）</summary>${p.calculations.map(c => `<details><summary>版本 ${c.version} · 材料修订 ${c.revision} · ${esc(c.created)}</summary><pre class="dd-json">${esc(JSON.stringify(c,null,2))}</pre></details>`).join('')}</details></section>
    <section class="card"><h2>原文证据对照</h2><p class="hint">文本按段落与字符定位，PDF按页和段落定位，DOCX按段落定位。已停用材料仅供历史追溯。</p>${p.evidence.map(e => `<details class="dd-evidence ${e.active ? '' : 'dd-stale'}" id="dd-e-${esc(e.id)}"><summary>${esc(e.name)} · v${e.version} · ${esc(e.location)} · ${e.active ? '当前' : '已停用'}</summary><pre>${esc(e.quote)}</pre></details>`).join('') || '<p class="hint">暂无证据</p>'}</section>
    <section class="card"><details><summary>规则版本与适用对象</summary><p class="hint">${esc(config.rules.scope)}</p>${config.rules.rules.map(r => `<p><b>${esc(r.id)} · ${esc(r.title)}</b><br>${esc(r.applicability)}<br>${String(r.source).startsWith('https://') ? `<a href="${esc(r.source)}" target="_blank" rel="noopener">政策原文</a>` : esc(r.source)}</p>`).join('')}</details><button class="btn" id="ddAudit">查看项目审计记录</button><div id="ddAuditOutput"></div></section>`;
    organizeProject(p);
    document.querySelectorAll('#ddDetail [data-retire]').forEach(button => button.onclick = () => protect(async () => { await api(`${base}/materials/${button.dataset.retire}`,{method:'DELETE'}); message('材料已停用，旧确认失效；请重新核验。'); await reload(); }));
    $('ddUpload').onsubmit = event => { event.preventDefault(); protect(async () => { await api(base+'/materials',{method:'POST',body:new FormData(event.target)}); message('材料上传解析完成。'); await reload(); }); };
    $('ddAssign').onsubmit = event => { event.preventDefault(); protect(async () => { await post(base+'/members',formData(event.target)); message('审核人员已获得本项目访问权。'); await reload(); }); };
    if ($('ddDemo')) $('ddDemo').onclick = () => protect(async () => { await post(base+'/demo-materials',{scenario:$('ddDemoScenario').value}); message('模拟材料已导入，请开始核验。'); await reload(); });
    function start(mode) { protect(async () => { const task = await post(base+'/analysis',{mode,idempotency:crypto.randomUUID()}); message(mode === 'cloud' ? '在线千问核验已启动。' : '规则核验已启动。'); await loadProject(pid); poll(task.id,pid); }); }
    const modeSelect=document.createElement('select');modeSelect.id='ddVerifyMode';modeSelect.setAttribute('aria-label','材料核验方式');
    modeSelect.innerHTML=`<option value="cloud" ${config.model_service.available?'':'disabled'}>在线千问核验</option><option value="rules" ${config.model_service.available?'':'selected'}>本机规则核验</option>`;
    $('ddRules').replaceWith(modeSelect);$('ddAnalyze').textContent='开始材料核验';$('ddAnalyze').disabled=!!running||!active.length;
    $('ddAnalyze').onclick = () => start(modeSelect.value);
    if ($('ddCancel')) $('ddCancel').onclick = () => protect(async () => { await post('/api/tasks/'+running.id+'/cancel'); message('已取消任务，后续工具停止，在途结果会被丢弃。'); await reload(); });
    if ($('ddCorrect')) $('ddCorrect').onsubmit = event => { event.preventDefault(); protect(async () => { await post(base+'/candidates',formData(event.target)); message('人工修正已保存，原有确认已失效。'); await reload(); }); };
    $('ddConfirm').onsubmit = event => { event.preventDefault(); protect(async () => { const raw = formData(event.target), data = {valuation:{},pledge:{},bindings:{}}; Object.entries(raw).forEach(([key,value]) => { const [group,name] = key.split('.'); if (group === 'valuation' || group === 'pledge') data[group][name] = Number(value); else if (group === 'binding') data.bindings[name] = value; else data[key] = value; }); data.rights_verified = event.target.elements.rights_verified.checked; await post(base+'/parameters/confirm',data); projectStages.set(pid,'analysis');message('参数及权益依据已确认，请在分析结果中开始测算。'); await reload(); }); };
    $('ddCalculate').onclick = () => protect(async () => { await post(base+'/calculate'); message('兼容测算已保存。需在项目分析中运行当前批次，再进入“复核与报告”交付。'); await reload(); });
    $('ddAudit').onclick = () => protect(async () => { const result = await api(base+'/audit'); $('ddAuditOutput').innerHTML = '<div class="dd-table"><table><thead><tr><th>时间</th><th>动作</th><th>结果</th><th>规则</th></tr></thead><tbody>'+result.events.map(e => `<tr><td>${esc(e.created)}</td><td>${esc(e.action)}</td><td>${esc(e.result)}</td><td>${esc(e.rules)}</td></tr>`).join('')+'</tbody></table></div>'; });
    if ($('ddViewCharts')) $('ddViewCharts').onclick = () => { const record = p.calculations[0], v = record.inputs.valuation, pl = record.inputs.pledge; const map = {resetCost:'v_rc',newRate:'v_rate',annualIncome:'v_a',discountRate:'v_r',years:'v_n',growth:'v_g',unitPrice:'v_p',quantity:'v_q',adjust:'v_k',wCost:'v_w1',wIncome:'v_w2',wMarket:'v_w3'}; Object.entries(map).forEach(([key,id]) => { if ($(id)) $(id).value = v[key]*(['newRate','discountRate','growth'].includes(key)?100:1); }); const pm = {pledgeRatio:'pl_ratio',years:'pl_years',rate:'pl_rate',covReq:'pl_cov',warn:'pl_warn',stress1:'pl_s1',stress2:'pl_s2'}; Object.entries(pm).forEach(([key,id]) => { if ($(id)) $(id).value = pl[key]*(key==='years'?1:100); }); $('pl_v').value = record.output.valuation.combined; document.querySelector('[data-tab="val"]').click(); $('valRun').click(); message('已送入原有图表；项目审核依据仍以服务器快照为准。'); };
    if (p.tasks[0]?.mode === 'cloud') await showRun(p.tasks[0].id,pid);
    if (selected !== pid) return;
    const workspaceContext={pid,project:p,api,post,message,canReview:canReview(),openStage,reload,model:config.model_service,stage:projectStages.get(p.id)};
    if (window.DSProjectAnalysis) await window.DSProjectAnalysis.mount(workspaceContext);
    if(selected===pid)window.DSAgentWorkspace?.mount(workspaceContext);
    if (running) poll(running.id,pid);
  }
  async function reload() { await loadProject(selected); await listProjects(); }
  async function showRun(id,pid,known) {
    const task = known || await api('/api/tasks/'+id);
    if (selected !== pid || !$('ddAgentRun')) return;
    const events = await api('/api/tasks/'+id+'/events');
    const stateLabels = {pending:'待执行',completed:'已完成',waiting:'待人工处理'};
    const total = (task.usage || []).reduce((a,u)=>({input:a.input+u.input_tokens,output:a.output+u.output_tokens,cost:a.cost+u.estimated_cost}),{input:0,output:0,cost:0});
    $('ddAgentRun').innerHTML = `<p><b>当前目标：</b>核验当前项目材料，形成带证据的候选字段与风险发现</p><p>任务状态：${esc(task.status)} · 执行次数：${task.attempt || 0}</p>
      <ol class="dd-plan">${(task.plan || []).map(step=>`<li><b>${esc(step.title)}</b> <span class="badge">${esc(stateLabels[step.status] || step.status)}</span></li>`).join('')}</ol>
      <p class="hint">模型用量：输入 ${total.input} / 输出 ${total.output} token · 费用估算 ¥${total.cost.toFixed(6)}（配置价目估算，非账单）</p>
      ${task.error ? `<p class="dd-error">${esc(task.error)}</p>` : ''}
      ${['failed','interrupted'].includes(task.status) ? '<button class="btn" id="ddResume">从已保存步骤恢复</button>' : ''}
      <details><summary>执行动作（${events.events.length}条）</summary><div class="dd-table"><table><thead><tr><th>时间</th><th>动作</th><th>摘要</th></tr></thead><tbody>${events.events.map(e=>`<tr><td>${esc(e.created)}</td><td>${esc(e.kind)}</td><td>${esc(e.detail.tool || e.detail.message || e.detail.status || e.detail.runtime || '')}</td></tr>`).join('')}</tbody></table></div></details>`;
    if ($('ddResume')) $('ddResume').onclick = () => protect(async()=>{ await post('/api/tasks/'+id+'/resume');message('任务恢复已提交；已完成工具不会重复执行。'); await reload();poll(id,pid); });
  }
  function poll(id,pid) {
    if (polling) clearTimeout(polling);
    polling = setTimeout(() => protect(async () => {
      if (selected !== pid || !auth.user) return;
      const result = await api('/api/tasks/'+id);
      if (result.mode === 'cloud') await showRun(id,pid,result);
      if (['running','queued'].includes(result.status)) {
        if ($('ddTask')) $('ddTask').textContent = '执行中 · '+result.calls.map(c=>c.tool).join(' → ');
        poll(id,pid);
      } else {
        message(result.status === 'succeeded' ? `核验完成 · ${result.mode} · 候选${result.result?.candidate_count ?? 0}项 · 请检查风险并人工确认` : (result.error || '任务已停止'),result.status !== 'succeeded');
        await reload();
      }
    }),2000);
  }
  $('ddAuthForm').onsubmit = event => { event.preventDefault(); protect(async () => { const data = formData(event.target); auth = await post('/api/auth/'+(auth.setup_required?'setup':'login'),data); event.target.reset(); message('已登录尽调工作台。'); await refresh(); }); };
  $('ddRegister').onclick = () => protect(async () => { const result = await post('/api/auth/register',formData($('ddAuthForm'))); $('ddAuthForm').elements.password.value=''; message(result.message); });
  $('ddLogout').onclick = () => protect(async () => { await post('/api/auth/logout'); if (polling) clearTimeout(polling); window.DSAgentWorkspace?.clear(); window.DSProjectAnalysis?.clear(); selected=null; project=null; $('ddDetail').innerHTML=''; await refresh(); message('已退出。'); });
  $('ddCreate').onsubmit = event => { event.preventDefault(); protect(async () => { const data=formData(event.target); data.financing=Number(data.financing); data.simulated=data.simulated==='true'; const p=await post('/api/projects',data); selected=p.id; message('项目已创建。'); await reload(); }); };
  $('ddAddUser').onsubmit = event => { event.preventDefault(); protect(async () => { await post('/api/admin/users',formData(event.target)); event.target.reset(); message('账号已创建。企业项目需由所有者分配此审核账号。'); }); };
  $('ddRefresh').onclick = () => protect(refresh);
  document.querySelector('[data-tab="due"]').addEventListener('click',()=>protect(refresh));
  document.addEventListener('click',event => { const link=event.target.closest('a[href^="#dd-e-"]'); if (link) { const target=document.querySelector(link.getAttribute('href')); if (target) {openStage('materials');target.open=true;} } });
  protect(refresh);
})();
