/* Business input editors; values are reviewed and validated again by the server. */
(() => {
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clone=v=>JSON.parse(JSON.stringify(v));
  function parsePanel(text){
    const lines=text.trim().split(/\r?\n/).filter(l=>l.trim());
    const cells=line=>{const result=[];let cell='',quote=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(quote&&line[i+1]==='"'){cell+='"';i++;}else quote=!quote;}else if(c===','&&!quote){result.push(cell.trim());cell='';}else cell+=c;}if(quote)throw new Error('面板数据存在未闭合的引号');result.push(cell.trim());return result;};
    const header=cells(lines.shift()||'');
    if(header.join(',')!=='period,name,price,s1,s2,s3,s4,s5')throw new Error('面板表头应为 period,name,price,s1,s2,s3,s4,s5');
    return lines.map((line,i)=>{const row=cells(line);if(row.length!==8||row.some(c=>c==='')||row.slice(2).some(c=>!Number.isFinite(Number(c))))throw new Error(`面板第 ${i+2} 行需要8列完整数据，价格和评分应为数值`);return {period:row[0],name:row[1],price:Number(row[2]),s:row.slice(3).map(Number)};});
  }
  function mount(host,group,payload,options={}){
    let value=clone(payload);
    let compareModule=options.results?.find(r=>value.result_ids?.includes(r.id))?.module||'pricing';
    const get=path=>path.split('.').reduce((v,k)=>v?.[k],value);
    const set=(path,v)=>{const keys=path.split('.');let node=value;keys.slice(0,-1).forEach(k=>node=node[k]??={});if(v===undefined)delete node[keys.at(-1)];else node[keys.at(-1)]=v;};
    const input=(path,title,opts={})=>`<label>${esc(title)}<input data-path="${path}" type="${opts.text?'text':'number'}" ${opts.optional?'':'required'} ${opts.text?'maxlength="200"':`step="${opts.step||'any'}" ${opts.min!==undefined?`min="${opts.min}"`:''} ${opts.max!==undefined?`max="${opts.max}"`:''}`} value="${esc(get(path)??'')}" ${opts.optional?'data-optional="true"':''}></label>`;
    const select=(path,title,choices)=>`<label>${title}<select data-path="${path}">${get(path)===undefined?'<option value="" disabled selected>未指定（沿用原口径）</option>':''}${choices.map(([v,label])=>`<option value="${v}" ${get(path)===v?'selected':''}>${label}</option>`).join('')}</select></label>`;
    const check=(path,title)=>`<label class="dd-check"><input type="checkbox" data-path="${path}" ${get(path)?'checked':''}>${title}</label>`;
    const fields=(title,html)=>`<fieldset><legend>${title}</legend><div class="dd-params">${html}</div></fieldset>`;
    const list=(path,make)=>`<div class="da-entry-list">${(get(path)||[]).map((row,i)=>`<div class="da-entry"><div class="dd-params">${make(row,i)}</div><button type="button" class="da-remove" data-remove="${path}" data-index="${i}" aria-label="删除第${i+1}条">删除</button></div>`).join('')||'<p class="hint">尚未添加本项目数据。</p>'}<button type="button" class="btn" data-add="${path}">＋ 添加一条</button></div>`;
    function render(){
      let html='';
      if(group==='pricing'){
        html='<p class="hint">产品单价：元/条；用量：万条；成本和收益：万元。填写本项目数据，五维评分为1–5。</p>';
        html+=fields('数据产品',list('params.products',(_,i)=>input(`params.products.${i}.name`,'产品名称',{text:true})+['var_cost','base_price','q_expect'].map((k,j)=>input(`params.products.${i}.${k}`,['变动成本（万元）','基准单价（元/条）','预期用量（万条）'][j],{min:0})).join('')+['数据质量','稀缺性','场景价值','使用频次','融合复杂度'].map((s,j)=>input(`params.products.${i}.score.${j}`,s,{min:1,max:5})).join('')));
        html+=fields('成本、监管与定价假设',[['shared_cost','共用固定成本（万元）'],['synergy','协同优惠（万元）'],['RAB','监管资产基础（万元）'],['r_f','国债收益率（0–1）'],['delta','风险补偿（0–1）'],['tax_rate','综合税率（0–1）'],['alpha','AHP权重占比（0–1）'],['elasticity','需求价格弹性'],['price_change','价格变动（小数）']].map(([k,t])=>input('params.'+k,t)).join('')+['数据质量','稀缺性','场景价值','使用频次','融合复杂度'].map((s,i)=>input('params.w_ahp.'+i,s+'权重',{min:0,max:1})).join(''));
        html+=fields('收费方式',`<label>阶梯用量上界（万条，逗号分隔）<input data-array="params.tiers.edges" required value="${esc(get('params.tiers.edges').join(','))}"></label><label>对应单价（元/条，逗号分隔）<input data-array="params.tiers.prices" required value="${esc(get('params.tiers.prices').join(','))}"></label>`+input('params.twoPart.fixed_fee','两部制固定费（万元）',{optional:true,min:0})+input('params.twoPart.free_quota','免费额度（万条）',{optional:true,min:0})+input('params.serviceCoef.scen','场景创新系数',{optional:true,min:0})+input('params.serviceCoef.cplx','复杂度系数',{optional:true,min:0}));
        html+=fields('收益与参与方',input('params.profit_total','可分配收益（万元）',{min:0})+input('params.distributionAvailable','实际分配限额（可不填）',{optional:true,min:0})+list('params.parties',(_,i)=>input(`params.parties.${i}.name`,'参与方名称',{text:true})+input(`params.parties.${i}.contrib`,'贡献份额（0–1）',{min:0,max:1})+select(`params.parties.${i}.layer`,'所属层',['供给层','加工层','运营层','平台层','其他'].map(x=>[x,x]))));
      }
      if(group==='sandbox')html=fields('情景参数',[['delta','风险补偿（小数）'],['alpha','AHP权重占比'],['r_f','国债收益率（小数）'],['price_change','价格变动（小数）']].map(([k,t])=>input('changes.'+k,t,{optional:true})).join(''))+fields('多期预测',input('forecast.qGrowth','年用量增长（小数）')+input('forecast.pGrowth','年价格增长（小数）'));
      if(group==='scan')html=fields('扫描范围',input('d0','风险补偿起点')+input('d1','风险补偿终点')+input('a0','权重起点')+input('a1','权重终点')+input('N','每个维度的点数（5–60）',{step:1,min:5,max:60})+select('target','优化目标',[['rev','组合收入'],['ratio','收入贴合度']]))+'<p class="hint">先保存公共定价参数；完整网格会使用该组产品和成本，不生成默认案例。</p>';
      if(group==='benchmark')html='<p class="hint">按定价产品的同名、同口径填写基准单价（元/条），并在来源中注明出处及日期。</p>'+list('rows',(_,i)=>input(`rows.${i}.name`,'产品名称',{text:true})+input(`rows.${i}.price`,'基准单价（元/条）',{min:0}));
      if(group==='panel'){
        const rows=value.rows||[],csv=['period,name,price,s1,s2,s3,s4,s5',...rows.map(r=>[r.period,r.name,r.price,...r.s].map(v=>`"${String(v).replace(/"/g,'""')}"`).join(','))].join('\n');
        html='<p class="hint">粘贴带表头的面板数据。每期至少8个观测、至少两个有效期次；单价为元/条，五维评分为1–5。统计条件由原引擎检查。</p>'+check('simulated','此数据为模拟面板（真实项目不能使用）')+`<label>统计面板（逗号分隔）<textarea data-panel rows="12" spellcheck="false">${esc(csv)}</textarea></label><p class="hint">已载入 ${rows.length} 行，保存时会校验完整性。</p>`;
      }
      if(group==='asset')html=fields('投入与资本化判断',[['collect','采集成本'],['store','存储成本'],['govern','治理成本'],['process','加工成本'],['researchShare','研究阶段占比（0–1）']].map(([k,t])=>input('assetCost.'+k,t+'（'+(k==='researchShare'?'比例':'万元')+'）',{min:0})).join('')+['技术可行','有完成并使用或出售的意图','能产生经济利益','具备足够资源','成本能可靠计量'].map((t,i)=>check('assetCost.conditions.'+i,t)).join(''))+fields('计量与摊销',check('assetCost.asInventory','按存货口径计量')+input('assetCost.years','年限',{step:1,min:1,max:30})+select('assetCost.method','摊销方法',[['sl','直线法'],['uop','工作量法'],['ddb','双倍余额递减法']])+input('assetCost.residualRate','残值率（小数）',{min:0,max:0.9})+['totalUnits','firstUnits','salePrice','unitsGrowth'].map((k,i)=>input('assetCost.'+k,['总工作量','首年工作量','销售单价','工作量增长（小数）'][i],{optional:true})).join(''))+fields('减值测试（万元）',input('assetCost.impairTest.fairValue','公允价值',{min:0})+input('assetCost.impairTest.disposalCost','处置成本',{min:0})+input('assetCost.impairTest.rate','折现率（小数）',{min:0,max:1})+`<label>未来现金流（逗号分隔，可留空）<input data-array="assetCost.impairTest.cashflows" value="${esc((get('assetCost.impairTest.cashflows')||[]).join(','))}"></label>`);
      if(group==='comparison'){
        const candidates=options.results||[],chosen=value.result_ids||[];
        const modules=[...new Set(candidates.map(r=>r.module))];if(!modules.includes(compareModule))compareModule=modules[0];
        html='<p class="hint">显示最近10个批次。选择同一分析模块的至少两份结果；可比较当前和历史批次。</p>'+ (candidates.length?`<label>对比模块<select data-compare-module>${modules.map(m=>`<option value="${m}" ${m===compareModule?'selected':''}>${esc(options.titles?.[m]||m)}</option>`).join('')}</select></label><div class="da-compare-options">${candidates.filter(r=>r.module===compareModule).map(r=>`<label class="dd-check"><input type="checkbox" data-result="${esc(r.id)}" ${chosen.includes(r.id)?'checked':''}><span>${esc(options.titles?.[r.module]||r.module)} · 批次 ${r.sequence} · ${esc(r.created)}<small>结果 ${esc(r.id.slice(0,12))}</small></span></label>`).join('')}</div>`:'<p class="hint">当前还没有可对比的结果。先完成两个分析批次，再返回选择。</p>');
      }
      host.innerHTML=html;
      host.querySelectorAll('[data-path]').forEach(el=>el.oninput=()=>{set(el.dataset.path,el.type==='checkbox'?el.checked:el.type==='number'?(el.value===''&&el.dataset.optional?undefined:Number(el.value)):el.value);options.onchange?.();});
      host.querySelectorAll('[data-array]').forEach(el=>el.oninput=()=>{set(el.dataset.array,el.value.trim()?el.value.split(/[,，]/).map(x=>Number(x.trim())):[]);options.onchange?.();});
      host.querySelectorAll('[data-result]').forEach(el=>el.onchange=()=>{value.result_ids=Array.from(host.querySelectorAll('[data-result]:checked')).map(e=>e.dataset.result);options.onchange?.();});
      host.querySelector('[data-compare-module]')?.addEventListener('change',event=>{compareModule=event.target.value;value.result_ids=[];render();options.onchange?.();});
      host.querySelector('[data-panel]')?.addEventListener('input',()=>options.onchange?.());
      host.querySelectorAll('[data-remove]').forEach(el=>el.onclick=()=>{get(el.dataset.remove).splice(Number(el.dataset.index),1);render();options.onchange?.();});
      host.querySelectorAll('[data-add]').forEach(el=>el.onclick=()=>{const path=el.dataset.add;get(path).push(path==='params.products'?{name:'',var_cost:0,base_price:0,q_expect:0,score:[3,3,3,3,3]}:path==='params.parties'?{name:'',contrib:0,layer:'供给层'}:{name:'',price:0});render();options.onchange?.();});
    }
    render();
    return {value(){if(group==='panel')value.rows=parsePanel(host.querySelector('[data-panel]').value);for(const parent of ['twoPart','serviceCoef']){const object=value.params?.[parent],filled=object?Object.values(object).filter(v=>v!==undefined).length:0;if(object&&filled===0)delete value.params[parent];if(object&&filled===1)throw new Error(parent==='twoPart'?'两部制固定费与免费额度请同时填写或同时留空':'两个服务系数请同时填写或同时留空');}return clone(value);}};
  }
  const api={mount,parsePanel};
  if(typeof window!=='undefined')window.DSAnalysisForms=api;
  if(typeof module!=='undefined')module.exports=api;
})();
