/* Project-scoped charts, input packages and analysis Flow controls. */
(() => {
  'use strict';
  const header=document.querySelector('.topbar');
  if(header&&window.ResizeObserver){
    new ResizeObserver(()=>document.documentElement.style.setProperty('--ds-topbar-height',`${header.getBoundingClientRect().height}px`)).observe(header);
  }
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const titles={pricing:'公共数据定价',dashboard:'数据大屏',distribution:'收益分配',sandbox:'政策沙盘',benchmark:'行业基准',scan:'情景扫描',
    tests:'模型检验',asset:'资产入表',valuation:'三法估值',finance:'质押融资',comparison:'方案对比'};
  const labels={queued:'等待执行',running:'计算中',ready:'已完成',partial:'部分完成',missing_inputs:'待配置',
    not_applicable:'不适用',not_selected:'本次未选择',failed:'失败',stale:'版本已失效',superseded:'已有新批次',cancelled:'已取消',interrupted:'已中断'};
  const groups={pricing:'公共数据定价',sandbox:'沙盘情景',scan:'扫描范围',benchmark:'行业基准库',panel:'统计面板',asset:'资产入表',comparison:'对比结果'};
  const dependencies={pricing:['pricing'],dashboard:['pricing'],distribution:['pricing'],sandbox:['pricing','sandbox'],scan:['pricing','scan'],benchmark:['pricing','benchmark'],tests:['panel'],asset:['asset'],comparison:['comparison'],valuation:['confirmation'],finance:['confirmation']};
  const families={finance:['valuation','finance','asset'],pricing:['pricing','dashboard','distribution','sandbox','benchmark','scan'],research:['tests','comparison']};
  const familyTitles={finance:'估值与融资',pricing:'公共定价与情景',research:'统计与对比'};
  let editor=null,comparisonResults=[];
  let epoch=0,dataEpoch=0,timer=null,context=null,currentBatch=null,packages={},activeModule='pricing';
  const registry=new Map();
  function clear() {epoch++;dataEpoch++;clearTimeout(timer);context=null;currentBatch=null;registry.clear();window.DSDelivery?.clear();$('ddAnalysis')?.remove();$('ddAnalysisProgress')?.remove();}
  function redraw() {
    for(const {canvas,artifact} of registry.values()) {
      if(canvas.isConnected && canvas.getBoundingClientRect().width>0 && canvas.getBoundingClientRect().height>0)
        window.DSCharts.draw(canvas,artifact);
    }
  }
  function template(group) {
    return {
      pricing:{params:{products:[],parties:[],shared_cost:0,synergy:0,RAB:0,r_f:0,delta:0,tax_rate:0,
        w_ahp:[0.3,0.2,0.25,0.15,0.1],alpha:0.5,profit_total:0,elasticity:-0.8,price_change:0,tiers:{edges:[10,50,1000],prices:[1.2,0.9,0.6]}}},
      sandbox:{changes:{delta:0.04,alpha:0.5,r_f:0.025,price_change:0},forecast:{qGrowth:0.15,pGrowth:0}},
      scan:{d0:0,d1:0.06,a0:0,a1:1,N:25,target:'rev'},
      benchmark:{rows:[],unit:'元/条'},panel:{rows:[],simulated:!!context.project.simulated,unit:'元/条'},
      asset:{assetCost:{collect:0,store:0,govern:0,process:0,conditions:[false,false,false,false,false],researchShare:0.3,
        asInventory:false,years:3,method:'sl',residualRate:0,totalUnits:0,firstUnits:0,salePrice:0,
        impairTest:{fairValue:0,disposalCost:0,cashflows:[],rate:0.08}}},comparison:{result_ids:[]}
    }[group];
  }
  function download(value,name) {
    const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportCurrent() {
    if(currentBatch && context) download(currentBatch,`数衡_${context.project.name}_分析批次${currentBatch.sequence}.json`);
    else context?.message('尚无可导出的分析批次',true);
  }
  async function protect(action) {try {await action();} catch(error) {context?.message(error.message,true);}}
  function readiness(name){
    if(context.project.data_type==='public'&&dependencies[name].includes('confirmation'))return {needed:['confirmation'],outdated:[],status:'not_applicable',message:'公共数据项目使用独立定价流程；当前融资尽调确认仅支持企业自营数据产品。'};
    const needed=dependencies[name].filter(key=>key==='confirmation'?!context.project.confirmation:!packages[key]);
    const outdated=dependencies[name].filter(key=>key!=='confirmation'&&packages[key]&&packages[key].material_revision!==context.project.revision);
    return {needed,outdated,status:outdated.length?'needs_review':needed.length?'needs_data':'not_started',message:outdated.length?'材料已更新，请核对并重新保存输入。':needed.length?'尚需：'+needed.map(k=>groups[k]||'已确认的估值及融资参数').join('、'):'输入已就绪，运行分析后生成项目结果。'};
  }
  function configure(name){
    const own={sandbox:'sandbox',scan:'scan',benchmark:'benchmark',tests:'panel',asset:'asset',comparison:'comparison'};
    const r=readiness(name),key=r.needed[0]||r.outdated[0]||own[name]||dependencies[name][0];
    if(key==='confirmation'){context.openStage('confirm');return;}
    $('daConfigDetails').open=true;$('daGroup').value=key;sourceForm(key);$('daGroup').focus();
  }
  function renderModules(){
    const family=Object.keys(families).find(k=>families[k].includes(activeModule));
    $('daFamilies').innerHTML=Object.entries(familyTitles).map(([key,title])=>`<button type="button" data-family="${key}" class="${key===family?'selected':''}">${title}</button>`).join('');
    $('daFamilies').querySelectorAll('[data-family]').forEach(b=>b.onclick=()=>{activeModule=families[b.dataset.family][0];renderCurrent();});
    $('daModules').innerHTML=families[family].map(name=>{
      const r=readiness(name),state=currentBatch?.modules[name],status=state?.status;
      const text=r.status==='not_applicable'?'当前不适用':status==='missing_inputs'?(r.outdated.length?'需重新核对':'缺少输入'):status?labels[status]||status:r.status==='not_started'?'已就绪 · 未运行':r.status==='needs_review'?'需重新核对':'未提供数据';
      return `<button type="button" class="da-module ${name===activeModule?'selected':''}" data-module="${name}"><b>${titles[name]}</b><small>${esc(text)}</small></button>`;
    }).join('');
    $('daModules').querySelectorAll('[data-module]').forEach(b=>b.onclick=()=>{activeModule=b.dataset.module;renderCurrent();});
  }
  function emptyResult(state){
    if(['queued','running'].includes(state?.status)){$('daResults').innerHTML=`<section class="da-empty"><h3>${titles[activeModule]} · ${labels[state.status]}</h3><p class="hint">使用本批次输入计算，结果生成后自动显示。</p></section>`;return;}
    const r=readiness(activeModule),label=state?.status==='missing_inputs'?'输入尚未齐备':state?labels[state.status]||state.status:r.status==='not_started'?'可以开始分析':'先补齐本模块输入';
    if(r.status==='not_applicable'){$('daResults').innerHTML=`<section class="da-empty"><h3>当前不适用</h3><p>${esc(r.message)}</p></section>`;return;}
    const help=activeModule==='pricing'||activeModule==='dashboard'||activeModule==='distribution'?'一份公共定价参数供定价、大屏与收益分配共同使用。尽调确认值不会替代产品、成本和用量。':activeModule==='valuation'||activeModule==='finance'?'在“参数确认”中核对原文与测算假设，确认后即可运行估值与融资。':r.message;
    $('daResults').innerHTML=`<section class="da-empty"><span class="dd-eyebrow">${titles[activeModule]}</span><h3>${esc(label)}</h3><p>${esc(state?.message||r.message)}</p><p class="hint">${esc(help)}</p><button type="button" class="btn" id="daResolve">${dependencies[activeModule][0]==='confirmation'?'核对确认参数':'配置本模块输入'}</button></section>`;
    $('daResolve').onclick=()=>configure(activeModule);
  }
  function renderCurrent(){if(currentBatch)showBatch(currentBatch,!currentBatch.current);else{renderModules();emptyResult();}}
  function sourceForm(group) {
    const current=packages[group];
    $('daAdvanced').open=false;
    $('daPayload').value=JSON.stringify(current?.payload || template(group),null,2);
    editor=window.DSAnalysisForms.mount($('daBusinessForm'),group,current?.payload||template(group),{results:comparisonResults,titles,onchange:()=>{$('daReviewed').checked=false;}});
    $('daSource').value=current?.source || '';$('daReviewed').checked=false;
    $('daPackageVersion').textContent=current?`参数版本 ${current.version} · 对应材料修订 ${current.material_revision}`:'尚未配置。填写本项目输入或明确选取旧入口输入后保存。';
  }
  function showBatch(batch,historical=false) {
    if(!context || batch.project!==context.pid) return;
    currentBatch=batch;
    registry.clear();
    const live=batch.current && !historical;
    const count=Object.values(batch.modules).filter(m=>m.status==='ready').length;
    $('daContext').textContent=`${context.project.name} · 材料修订 ${batch.revision} · 批次 ${batch.sequence} · ${live?'当前版本':'历史批次'} · ${labels[batch.status]||batch.status}`;
    $('daCancel').hidden=!live || !['queued','running'].includes(batch.status);
    $('daResume').hidden=!live || !['cancelled','interrupted'].includes(batch.status);
    $('daExport').disabled=false;
    $('daRun').disabled=!context.canReview||['queued','running'].includes(batch.status);
    renderModules();
    const state=batch.modules[activeModule],result=batch.results.find(r=>r.module===activeModule);
    $('daSummary').textContent=`本批次已生成 ${count} 项分析结果 · ${live?'当前输入版本':'历史结果'} · 未提供输入的模块可按需补齐，数值待人工复核。`;
    if(!result || (state.status!=='ready' && !historical)) {
      emptyResult(state);
      return;
    }
    // Server state fixes expected hash and result ID. Results from a different version cannot render.
    if(result.input_hash!==state.input_hash || result.id!==state.result_id) return;
    let detail='';const out=result.output;
    if(activeModule==='pricing') detail=`经营成本 ${out.cost.C_op} 万元 · 准许收入 ${out.revenue.R_max} 万元 · 组合收入 ${out.value.revenue_cap} 万元 · ${out.value.ok?'未超上限':'超出上限'}`;
    if(activeModule==='scan') detail=`完整网格 ${out.N*out.N} 组 · 合规 ${out.compliant} 组 · ${out.best?`最优 δ=${out.best.delta.toFixed(4)}, α=${out.best.alpha.toFixed(4)}, 目标=${out.best.v.toFixed(4)}`:'未找到合规方案'}`;
    if(activeModule==='valuation') detail=`综合估值 ${out.combined} 万元 · 方法结果范围 ${out.range.join(' – ')} 万元`;
    if(activeModule==='finance') detail=`融资情景上限 ${out.loan} 万元 · 覆盖率 ${out.coverage} 倍（基于已确认假设，待复核）`;
    if(activeModule==='tests') detail=`${result.inputs.simulated?'模拟面板':'项目面板'} · FM有效期次 ${out.fm?.T||0} · GRS ${out.grs?`F=${out.grs.F}，p=${out.grs.p}`:'数据条件不足或协方差奇异，未生成有效结果'}`;
    if(activeModule==='asset') detail=`总投入 ${out.total} 万元 · 资本化 ${out.capitalizable} 万元 · ${out.asInventory?'存货计量，摊销图不适用':'按所选方法摊销'}`;
    if(activeModule==='distribution') detail=`实际可分配总额 ${out.available} 万元 · 主分配最大超额 ${out.data.maxEx.layered.toFixed(3)} 万元 · ${out.data.coreStable.layered?'分配落在博弈核内':'未落在博弈核内'}`;
    $('daResults').innerHTML=`<p class="da-caption">${esc(detail)}</p><p class="hint">${live?'当前批次':'历史批次'} · 结果 ${esc(result.id.slice(0,12))} · 输入摘要 ${esc(result.input_hash.slice(0,12))}</p>
      <div class="da-charts ${result.charts.length===1?'da-single':''}">${result.charts.map((a,i)=>`<section class="card chart"><h3>${esc(a.title)}</h3><p class="hint">${esc(a.unit)}</p><canvas id="daCanvas${i}" aria-label="${esc(a.title)}" role="img"></canvas></section>`).join('')}</div>
      ${tableFor(activeModule,out)}<details><summary>计算明细与复算输入</summary><pre class="dd-json">${esc(JSON.stringify(result,null,2))}</pre></details>`;
    result.charts.forEach((artifact,i)=>{
      if(artifact.batch_id===batch.id && artifact.project_id===context.pid && artifact.input_hash===result.input_hash && artifact.source_result_id===result.id)
        registry.set(artifact.chart_id,{canvas:$('daCanvas'+i),artifact});
    });
    requestAnimationFrame(redraw);
  }
  function tableFor(module,out) {
    const table=(head,rows)=>`<div class="dd-table"><table><thead><tr>${head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    if(module==='benchmark') return table(['产品','当前价（元/条）','基准（元/条）','偏离%'],out.rows.map(r=>[r.name,r.current,r.reference,r.deviation_pct===null?'基准为零，无法计算':r.deviation_pct.toFixed(2)]));
    if(module==='finance') return table(['压力降幅%','价值（万元）','覆盖率','预警'],out.stress.map(r=>[r.drop,r.value,r.coverage,r.breachWarn?'触及':'未触及']));
    if(module==='tests') return table(['变量','平均系数','标准误','t','显著性'],(out.fm?.result||[]).map(r=>[r.name,r.mean,r.se,r.t,r.star||'n.s.']));
    if(module==='comparison') return table(['结果','模块','主要指标'],out.rows.map(r=>[r.id,titles[r.module],r.output.revenue?`准许收入 ${r.output.revenue.R_max}；组合收入 ${r.output.value.revenue_cap}`:r.output.combined!==undefined?`综合值 ${r.output.combined}`:r.output.loan!==undefined?`融资上限 ${r.output.loan}`:'详见计算明细']));
    if(module==='scan') return table(['候选','δ','α','准许收入','组合收入'],out.top.map((r,i)=>[i+1,r.delta.toFixed(4),r.alpha.toFixed(4),r.rmax,r.rev]));
    if(module==='distribution') return table(['参与方','所属层','分层Shapley','平铺Shapley','核仁','CEA限额'],out.data.parties.map((p,i)=>[p,out.data.layerOf[i],out.data.layered[i].toFixed(1),out.data.shapley[i].toFixed(1),out.data.nucleolus[i].toFixed(1),out.limited?out.cea[i].toFixed(1):'—']));
    return '';
  }
  async function loadBatch(bid,stamp,historical=false) {
    const ctx=context,generation=dataEpoch;
    const batch=await ctx.api(`/api/projects/${ctx.pid}/analysis-batches/${bid}`);
    if(stamp!==epoch || context!==ctx || generation!==dataEpoch) return;
    showBatch(batch,historical);
    window.DSDelivery?.update(batch);
    const option=Array.from($('daHistory').options).find(o=>o.value===batch.id);
    if(option)option.textContent=`批次 ${batch.sequence} · ${labels[batch.status]||batch.status} · ${batch.current?'当前':'历史'}`;
    clearTimeout(timer);
    if(!historical && ['queued','running'].includes(batch.status)) timer=setTimeout(()=>protect(()=>loadBatch(bid,stamp)),800);
  }
  async function list(stamp) {
    const ctx=context;
    const data=await ctx.api(`/api/projects/${ctx.pid}/analysis-batches`);
    if(stamp!==epoch || context!==ctx) return;
    $('daHistory').innerHTML='<option value="">选择历史批次</option>'+data.batches.map(b=>`<option value="${esc(b.id)}">批次 ${b.sequence} · ${esc(labels[b.status]||b.status)} · ${b.current?'当前':'历史'}</option>`).join('');
    if(data.batches[0]) await loadBatch(data.batches[0].id,stamp,!data.batches[0].current);
    else {$('daContext').textContent=`材料修订 ${ctx.project.revision} · 尚未运行分析`;renderCurrent();}
    // Comparison selection uses actual project-owned results, never pasted arbitrary IDs.
    const history=await Promise.all(data.batches.slice(0,10).map(b=>ctx.api(`/api/projects/${ctx.pid}/analysis-batches/${b.id}`)));
    if(stamp!==epoch||context!==ctx)return;
    comparisonResults=history.flatMap(b=>b.results.filter(r=>r.module!=='comparison').map(r=>({...r,sequence:b.sequence})));
    if($('daGroup').value==='comparison')sourceForm('comparison');
  }
  async function mount(ctx) {
    clear();context=ctx;comparisonResults=[];activeModule=ctx.project.data_type==='public'?'pricing':'valuation';const stamp=epoch;
    const data=await ctx.api(`/api/projects/${ctx.pid}/analysis-packages`);
    if(stamp!==epoch) return;packages=data.parameters;
    const host=document.createElement('section');host.id='ddAnalysis';host.className='card';
    host.innerHTML=`<div class="da-heading"><div><h2>项目分析</h2><p id="daContext" class="hint"></p></div><button class="btn primary" id="daRun" ${ctx.canReview?'':'disabled'}>运行已就绪分析</button></div>
      <div class="dd-toolbar da-result-toolbar"><button class="btn" id="daCancel" hidden>取消批次</button><button class="btn" id="daResume" hidden>恢复未完成模块</button><button class="btn" id="daExport" disabled>导出结果包</button><select id="daHistory" aria-label="选择历史分析批次"></select><button type="button" class="btn" id="daConfigure">配置当前模块</button></div>
      <div id="daFamilies" class="da-families"></div><div id="daModules" class="da-modules"></div><p id="daSummary" class="hint">选择分析模块，查看输入状态或已有结果。</p>
      <details id="daConfigDetails"><summary>分析输入与来源</summary><form id="daConfig" class="dd-form"><div class="dd-params"><label>输入组<select id="daGroup">${Object.entries(groups).map(([key,title])=>`<option value="${key}">${title}</option>`).join('')}</select></label><label>数据来源与适用口径<input id="daSource" required maxlength="1000" placeholder="填写来源、日期、单位和适用条件"></label></div><p id="daPackageVersion" class="hint"></p>
      <div id="daBusinessForm"></div><details id="daAdvanced"><summary>高级输入与原入口读取</summary><p class="hint">需要批量处理时可使用JSON；展开高级输入后，保存将以JSON内容为准。</p><button type="button" class="btn" id="daCapture">读取原入口当前输入，供核对</button><label>结构化输入<textarea id="daPayload" spellcheck="false" rows="10"></textarea></label></details><label class="dd-check"><input type="checkbox" id="daReviewed" required>已核对参数属于本项目、来源及单位正确</label><button class="btn primary" ${ctx.canReview?'':'disabled'}>保存输入版本</button></form></details>
      <div id="daResults"></div>
      <details><summary>旧浏览器数据迁移到此项目</summary><p class="hint">导入保留原记录，不覆盖原浏览器记忆。摘要记录只保留摘要，输入版本未知的记录需另行核验后复算。</p><div class="dd-toolbar"><button class="btn" id="daLegacy">将当前浏览器旧记录归入此项目</button><label>选择原入口导出文件<input type="file" id="daLegacyFile" accept=".json"></label></div><p id="daMigration" role="status"></p></details>`;
    ($('ddStageanalysis')||$('ddDetail')).prepend(host);
    window.DSDelivery?.mount(ctx);
    if(ctx.project.simulated&&ctx.canReview&&!Object.keys(packages).length){
      const demo=document.createElement('details');demo.className='da-demo';demo.innerHTML='<summary>模拟演示 · 快速准备分析输入</summary><p class="hint">载入公共定价、情景、基准、统计面板及资产六组模拟输入，供本项目演示。融资参数仍需从材料候选人工确认；方案对比需选择已计算结果。</p><label class="dd-check"><input type="checkbox" id="daDemoReviewed">已确认仅用于模拟演示，非真实业务数据</label><button type="button" class="btn" id="daDemoLoad">载入六组模拟输入</button>';
      host.querySelector('.da-heading').after(demo);
      $('daDemoLoad').onclick=()=>protect(async()=>{await ctx.post(`/api/projects/${ctx.pid}/demo-analysis-inputs`,{reviewed:$('daDemoReviewed').checked});if(stamp!==epoch)return;const fresh=await ctx.api(`/api/projects/${ctx.pid}/analysis-packages`);if(stamp!==epoch)return;packages=fresh.parameters;demo.remove();sourceForm($('daGroup').value);renderCurrent();ctx.message('六组模拟输入已保存为本项目版本，可以运行分析。');});
    }
    sourceForm(ctx.project.data_type==='public'?'pricing':'asset');$('daGroup').value=ctx.project.data_type==='public'?'pricing':'asset';
    $('daGroup').onchange=()=>sourceForm($('daGroup').value);
    $('daConfigure').onclick=()=>configure(activeModule);
    $('daAdvanced').ontoggle=()=>{if($('daAdvanced').open)protect(async()=>{$('daPayload').value=JSON.stringify(editor.value(),null,2);});};
    $('daCapture').onclick=()=>protect(async()=>{
      const group=$('daGroup').value,b=window.__dsExportBundle();let payload;
      if(group==='pricing') payload={params:window.__dsCollectAnalysis()};
      if(group==='panel') {if(!b.runtime.panelData?.length) throw new Error('原入口未载入面板数据');payload={rows:b.runtime.panelData,unit:'元/条',simulated:true};}
      if(group==='benchmark') {if(!b.bench?.length) throw new Error('请先在原入口保存基准库');payload={rows:b.bench.map(r=>({name:r.name,price:r.price})),unit:'元/条'};}
      if(group==='asset') payload=b.runtime.asset?.params;
      if(group==='sandbox') payload={changes:b.runtime.sandbox,forecast:b.runtime.forecast};
      if(!payload) throw new Error('本参数组请填写独立输入；对比需选择本项目已保存的结果ID');
      $('daPayload').value=JSON.stringify(payload,null,2);editor=window.DSAnalysisForms.mount($('daBusinessForm'),group,payload,{results:comparisonResults,titles,onchange:()=>{$('daReviewed').checked=false;}});$('daReviewed').checked=false;
      ctx.message('已读取原入口输入，请核对归属、来源及单位后保存。');
    });
    $('daConfig').onsubmit=event=>{event.preventDefault();protect(async()=>{
      const payload=$('daAdvanced').open?JSON.parse($('daPayload').value):editor.value();
      await ctx.post(`/api/projects/${ctx.pid}/analysis-packages`,{group:$('daGroup').value,payload,source:$('daSource').value,reviewed:$('daReviewed').checked});
      if(stamp!==epoch) return;
      const refreshed=await ctx.api(`/api/projects/${ctx.pid}/analysis-packages`);if(stamp!==epoch)return;packages=refreshed.parameters;
      dataEpoch++;clearTimeout(timer);currentBatch=null;sourceForm($('daGroup').value);registry.clear();
      window.DSDelivery?.invalidate();
      $('daContext').textContent=`${ctx.project.name} · 参数版本已更新，等待新批次`;
      $('daCancel').hidden=true;$('daResume').hidden=true;
      $('daExport').disabled=true;$('daSummary').textContent='输入版本已更新，请运行分析生成新结果。旧版本可在历史批次查看。';
      $('daConfigDetails').open=false;renderCurrent();
      ctx.message('参数版本已保存，依赖此参数的模块已失效。');
    });};
    $('daRun').onclick=()=>protect(async()=>{if(!Object.keys(titles).some(name=>readiness(name).status==='not_started')){configure(activeModule);ctx.message('请先补齐一个模块的输入，再运行分析。',true);return;}dataEpoch++;clearTimeout(timer);registry.clear();currentBatch=null;window.DSDelivery?.invalidate();$('daResults').innerHTML='<div class="empty">正在创建新分析批次…</div>';const r=await ctx.post(`/api/projects/${ctx.pid}/analysis-batches`,{idempotency:crypto.randomUUID()});if(stamp!==epoch)return;await list(stamp);await loadBatch(r.id,stamp);});
    $('daCancel').onclick=()=>protect(async()=>{await ctx.post(`/api/projects/${ctx.pid}/analysis-batches/${currentBatch.id}/cancel`);if(stamp===epoch)await loadBatch(currentBatch.id,stamp);});
    $('daResume').onclick=()=>protect(async()=>{await ctx.post(`/api/projects/${ctx.pid}/analysis-batches/${currentBatch.id}/resume`);if(stamp===epoch)await loadBatch(currentBatch.id,stamp);});
    $('daHistory').onchange=()=>{dataEpoch++;clearTimeout(timer);if($('daHistory').value)protect(()=>loadBatch($('daHistory').value,stamp,true));};
    $('daExport').onclick=exportCurrent;
    async function importLegacy(bundle,origin) {
      const report=await ctx.post(`/api/projects/${ctx.pid}/legacy-import`,{legacy_origin:origin,bundle});
      if(stamp===epoch)$('daMigration').textContent=`项目 ${ctx.project.name}：新增 ${report.imported} 条，跳过重复 ${report.duplicates} 条。摘要及版本未知记录已分别标记。`;
    }
    $('daLegacy').onclick=()=>protect(()=>importLegacy(window.__dsExportBundle(),location.origin));
    $('daLegacyFile').onchange=event=>protect(async()=>{const file=event.target.files[0];if(!file)return;if(file.size>4*1024*1024)throw new Error('历史备份最多4MB');const bundle=JSON.parse(await file.text());await importLegacy(bundle,bundle.legacy_origin||`file-import:${file.name}`);});
    await list(stamp);
  }
  window.DSProjectAnalysis={mount,clear,exportCurrent};
  window.addEventListener('resize',()=>requestAnimationFrame(redraw));
  document.querySelector('[data-tab="due"]').addEventListener('click',()=>requestAnimationFrame(redraw));
  new MutationObserver(()=>requestAnimationFrame(redraw)).observe(document.body,{attributes:true,attributeFilter:['class']});
})();
