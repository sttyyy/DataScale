/* Evidence-backed interpretations and immutable, human-reviewed delivery snapshots. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const titles={pricing:'公共数据定价',dashboard:'数据大屏',distribution:'收益分配',sandbox:'政策沙盘',benchmark:'行业基准',scan:'情景扫描',tests:'模型检验',asset:'资产入表',valuation:'三法估值',finance:'质押融资',comparison:'方案对比'};
  const checks={sources:'已核对输入来源及材料依据',units:'已核对单位与计算结果',assumptions:'已核对方法、权重及情景假设',risks:'已阅读风险项并在意见中说明',scope:'已确认报告范围，未完成模块不纳入结论'};
  let ctx=null,batch=null,epoch=0,generation=0,data=null,key='';
  function setState(text){
    const state=document.querySelector('[data-delivery-state]');if(state)state.textContent=text;
    if(ctx){const item=document.querySelector(`[data-project="${CSS.escape(ctx.pid)}"] small`);if(item)item.textContent=`${ctx.project.simulated?'模拟':'真实'} · ${text} · 材料修订 ${ctx.project.revision}`;}
  }
  function clear(){epoch++;generation++;ctx=null;batch=null;data=null;key='';$('ddDelivery')?.remove();}
  function invalidate(){generation++;batch=null;data=null;key='';render();setState('输入已更新，需重新分析');protect(refreshReports);}
  async function protect(fn){try{await fn();}catch(error){ctx?.message(error.message,true);}}
  function mount(context){
    clear();ctx=context;
    const host=document.createElement('section');host.id='ddDelivery';host.className='card';
    host.innerHTML='<div class="da-heading"><div><span class="dd-eyebrow">REVIEW & DELIVERY</span><h2>复核与报告</h2><p class="hint">按实际完成的模块确定交付范围，保留输入、原结果、证据与人工意见。</p></div><button class="btn" id="drRefresh">刷新状态</button></div><div id="drBody"></div><div id="drReports"></div>';
    $('ddStagedelivery').append(host);$('drRefresh').onclick=()=>protect(refresh);render();protect(refreshReports);
  }
  function update(value){
    if(!ctx||value.project!==ctx.pid)return;
    batch=value;
    const next=[batch.id,batch.current,batch.status,...batch.results.map(r=>r.id),...Object.values(batch.modules).map(m=>m.status)].join('|');
    if(next===key)return;key=next;data=null;generation++;render();protect(refresh);
  }
  function render(){
    if(!$('drBody'))return;
    if(!batch){$('drBody').innerHTML='<div class="da-empty"><h3>先生成当前项目结果</h3><p>完成材料与参数确认，或配置独立分析输入，然后运行项目分析。</p><button class="btn" id="drToAnalysis">前往分析结果</button></div>';$('drToAnalysis').onclick=()=>ctx.openStage('analysis');return;}
    if(['queued','running'].includes(batch.status)){$('drBody').innerHTML='<p class="hint">分析正在执行，结束后可选择范围并复核。</p>';return;}
    if(!data){$('drBody').innerHTML='<p class="hint">正在读取结果解释与复核记录…</p>';return;}
    const usable=batch.current&&['ready','partial'].includes(batch.status),review=data.review;
    const approved=usable&&data.review_current&&review?.decision==='approved';
    setState(approved?'复核通过，待生成报告':usable&&review?.decision==='rejected'&&data.review_current?'复核退回，需修改':usable?'待人工复核':ctx.project.state);
    $('drBody').innerHTML=`<p class="${usable?'dd-confirmed':'dd-error'}">批次 ${batch.sequence} · ${usable?'当前输入版本，可进行复核':'历史或未完成批次，仅可查看；请运行当前输入版本'}</p>
      <div class="dr-explanations">${data.explanations.map(item=>`<details><summary>${esc(item.title)} · 结果解释与风险</summary><p>${esc(item.conclusion)}</p><div class="dr-facts">${item.facts.map(f=>`<div><small>${esc(f.label)}</small><b>${esc(typeof f.value==='object'?JSON.stringify(f.value):f.value)} ${esc(f.unit)}</b></div>`).join('')}</div><ul>${item.risks.map(r=>`<li>${esc(r)}</li>`).join('')}</ul><p class="hint">${esc(item.method)} · 结果 ${esc(item.result_id.slice(0,12))}</p></details>`).join('')||'<p>本批次没有已完成结果。</p>'}</div>
      ${review?`<div class="dr-review-record"><b>${review.decision==='approved'?'复核通过':'复核退回'}${data.review_current?'':'（对应历史输入）'}</b><p>${esc(review.note)}</p><small>${esc(review.username)} · ${esc(review.created)}</small></div>`:''}
      <details id="drReviewEdit" ${approved?'':'open'}><summary>${review?'新增复核意见 / 退回修改':'确认范围并进行人工复核'}</summary><form id="drForm" class="dd-form"><fieldset><legend>本次复核与交付范围</legend><div class="dr-scope">${data.ready_modules.map(m=>`<label class="dd-check"><input type="checkbox" name="module" value="${m}" ${!review||review.modules.includes(m)?'checked':''}>${titles[m]}</label>`).join('')}</div><p class="hint">未就绪模块不纳入报告。融资复核同时包括三法估值；可只交付已完成的独立定价结果。</p></fieldset>
      <fieldset><legend>人工核对</legend>${Object.entries(checks).map(([k,title])=>`<label class="dd-check"><input type="checkbox" name="check" value="${k}">${title}</label>`).join('')}</fieldset>
      <label>复核意见（必填）<textarea id="drNote" required maxlength="3000" rows="3" placeholder="说明依据、适用范围、主要风险和处理意见"></textarea></label><div class="dd-toolbar"><button class="btn primary" id="drApprove" ${usable&&ctx.canReview&&data.ready_modules.length?'':'disabled'}>通过复核</button><button type="button" class="btn" id="drReject" ${usable&&ctx.canReview&&data.ready_modules.length?'':'disabled'}>退回修改</button></div></form></details>
      <div class="dr-issue"><h3>生成交付报告</h3><p class="hint">${approved?'当前范围已通过复核，可生成含原图表快照的报告。':'先通过人工复核。报告与具体批次及复核记录绑定，输入变化后转为历史快照。'}</p><button type="button" class="btn primary" id="drIssue" ${approved&&ctx.canReview?'':'disabled'}>生成可打印报告</button></div>`;
    async function reviewAction(decision){
      const form=$('drForm');if(!form.reportValidity())return;
      const modules=Array.from(form.querySelectorAll('[name="module"]:checked')).map(c=>c.value);
      const checked=Object.fromEntries(Array.from(form.querySelectorAll('[name="check"]')).map(c=>[c.value,c.checked]));
      const context=ctx,stamp=epoch;
      await context.post(`/api/projects/${context.pid}/analysis-batches/${batch.id}/reviews`,{decision,modules,checks:checked,note:$('drNote').value});
      if(stamp!==epoch)return;await refresh();context.message(decision==='approved'?'已保存人工通过复核记录，可生成报告。':'已保存退回意见，现有报告按历史记录保留。');
    }
    $('drForm').onsubmit=event=>{event.preventDefault();protect(()=>reviewAction('approved'));};
    $('drReject').onclick=()=>protect(()=>reviewAction('rejected'));
    $('drForm').oninput=()=>{if(approved){$('drIssue').disabled=true;document.querySelector('.dr-issue .hint').textContent='复核表单已修改，请重新提交并通过复核后生成报告。';}};
    $('drIssue').onclick=()=>protect(async()=>{
      const context=ctx,stamp=epoch,source=batch,gen=generation;const button=$('drIssue');button.disabled=true;button.textContent='正在保存原图表快照…';
      try{
        const images=captureCharts(source.results.filter(r=>review.modules.includes(r.module)));
        if(stamp!==epoch||gen!==generation)return;
        const response=await context.post(`/api/projects/${context.pid}/reports`,{batch_id:source.id,images});
        if(stamp!==epoch||gen!==generation)return;await refreshReports();context.message('报告已保存。可预览、打印为PDF，或下载离线HTML与完整JSON。');
      }finally{if(button.isConnected){button.disabled=false;button.textContent='生成可打印报告';}}
    });
  }
  function captureCharts(results){
    const host=document.createElement('div');Object.assign(host.style,{position:'fixed',left:'-10000px',top:'0',width:'720px',height:'360px',pointerEvents:'none'});host.setAttribute('aria-hidden','true');document.body.append(host);
    const images=[];
    try{for(const result of results)for(const artifact of result.charts){
      const canvas=document.createElement('canvas');canvas.id=`drCapture_${result.id}_${artifact.chart_id}`;canvas.style.width='720px';canvas.style.height='360px';host.replaceChildren(canvas);
      window.DSCharts.draw(canvas,artifact);
      const painter=canvas.getContext('2d');painter.save();painter.globalCompositeOperation='destination-over';painter.fillStyle=document.body.classList.contains('dark')?'#0b1422':'#ffffff';painter.fillRect(0,0,canvas.width,canvas.height);painter.restore();
      images.push({result_id:result.id,chart_id:artifact.chart_id,data_url:canvas.toDataURL('image/png')});
    }}finally{host.remove();}
    return images;
  }
  async function refresh(){
    if(!ctx)return;if(!batch){await refreshReports();return;}const context=ctx,source=batch,stamp=epoch,gen=generation;
    const response=await context.api(`/api/projects/${context.pid}/analysis-batches/${source.id}/delivery`);
    if(stamp!==epoch||gen!==generation||context!==ctx||source!==batch)return;data=response;batch.current=response.current;batch.status=response.status;batch.modules=response.modules;render();await refreshReports();
  }
  async function refreshReports(){
    if(!ctx)return;const context=ctx,stamp=epoch;
    const response=await context.api(`/api/projects/${context.pid}/reports`);
    if(stamp!==epoch||context!==ctx||!$('drReports'))return;
    $('drReports').innerHTML='<h3>报告记录</h3>'+ (response.reports.length?response.reports.map(r=>{const url=`/api/projects/${context.pid}/reports/${r.id}`;return `<div class="dr-report"><div><b>${r.current?'当前交付报告':'历史交付快照'}</b><small>${esc(r.created)} · ${esc(r.id.slice(0,12))}</small></div><div class="dd-toolbar"><a class="btn" href="${url}" target="_blank" rel="noopener">预览与打印</a><a class="btn" href="${url}?download=1">下载 HTML</a><a class="btn" href="${url}?format=json&download=1">完整 JSON</a></div></div>`;}).join(''):'<p class="hint">尚未生成报告。</p>');
    const step=document.querySelector('[data-stage="delivery"] small');
    if(response.reports.some(r=>r.current)){setState('报告已生成');if(step)step.textContent='当前报告已保存';}
    else if(step)step.textContent=batch&&data?.review_current?(data.review?.decision==='approved'?'复核通过，待生成报告':'复核退回，需修改'):batch?'明确范围后交付':'等待当前分析';
  }
  window.DSDelivery={mount,clear,update,invalidate,refresh:()=>protect(refresh)};
})();
