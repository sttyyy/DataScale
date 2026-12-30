/* Fixed JSON worker: never accepts source code, paths, or dynamic module names. */
'use strict';
const PD = require('../static/engine.js');
const metrics = require('../static/analysis_metrics.js');
const clone = value => JSON.parse(JSON.stringify(value));

function tornado(p, d) {
  const base = d.value.revenue_cap || 0;
  if (base <= 0) return [];
  const defs = [{nm:'共用固定成本',k:'shared_cost'}, {nm:'需求弹性',k:'elasticity'},
    {nm:'风险补偿 δ',k:'delta'}, {nm:'赋权系数 α',k:'alpha'}];
  const items = defs.map(def => {
    const out = [-0.2,0.2].map(f => {
      const p2 = clone(p); p2[def.k] = (p[def.k] || 0) * (1 + f);
      return (PD.computeAll(p2).value.revenue_cap - base) / base * 100;
    });
    return {nm:def.nm,low:out[0],high:out[1]};
  });
  items.sort((a,b) => Math.max(Math.abs(b.low),Math.abs(b.high))-Math.max(Math.abs(a.low),Math.abs(a.high)));
  return items;
}
function forecast(params, data, config) {
  return PD.forecastRev({forecast:config}, {revenue_cap:data.value.revenue_cap,
    R_max:data.revenue.R_max,eps:data.adjust.eps});
}
function scan(input) {
  const {params:base,config:{d0,d1,a0,a1,N,target}} = input;
  const grid = [], flat = [];
  for (let yi=0; yi<N; yi++) {
    const row=[], dv=d0+(d1-d0)*yi/(N-1);
    for (let xi=0; xi<N; xi++) {
      const av=a0+(a1-a0)*xi/(N-1);
      const r=PD.computeAll(Object.assign({},base,{delta:dv,alpha:av}));
      const ok=r.value.ok;
      // JSON null represents the legacy NaN of a non-compliant cell. Never substitute zero.
      const val=ok?(target==='ratio'?r.value.revenue_cap/r.revenue.R_max:r.value.revenue_cap):null;
      const cell={v:val,ok,delta:dv,alpha:av,rmax:r.revenue.R_max,rev:r.value.revenue_cap,
        scenario_id:`scan-${yi}-${xi}`};
      row.push(cell); if(ok) flat.push(cell);
    }
    grid.push(row);
  }
  flat.sort((a,b)=>b.v-a.v);
  return {grid,best:flat[0]||null,top:flat.slice(0,8),N,target,compliant:flat.length};
}
const registry = Object.freeze({
  compute_pricing: input => PD.computeAll(input.params),
  compute_distribution: input => PD.distAlloc(input.parties,input.profit_total),
  build_distribution_metrics: input => {
    const data=PD.distAlloc(input.params.parties,input.params.profit_total);
    const P=input.params.profit_total, availIn=input.params.distributionAvailable || 0;
    const available=availIn>0?availIn:P, limited=available<P-1e-6;
    return {data,available,limited,cea:limited?PD.ceaAlloc(data.layered,available):null};
  },
  compute_asset: input => PD.assetRecog(input),
  run_model_tests: input => {
    const fm=PD.fmTest(input.rows),grs=PD.grsTest(input.rows);
    const finite=value=>JSON.stringify(value,(key,v)=>{if(typeof v==='number'&&!Number.isFinite(v))throw new Error('invalid');return v;});
    let validGrs=grs;
    try {finite(grs);} catch(error) {validGrs=null;}
    return {fm:fm && fm.T>1?fm:null,grs:validGrs};
  },
  scan_scenarios: scan,
  run_policy_scenarios: input => {
    const params=Object.assign({},input.params,input.config.changes);
    const data=PD.computeAll(params);
    return {params,data,forecast:forecast(params,data,input.config.forecast),scenario_id:'policy-0'};
  },
  build_dashboard_metrics: input => {
    const d=PD.computeAll(input.params), p=input.params;
    const presets=[{nm:'保守',d:0.02,a:0.30},{nm:'中性',d:0.04,a:0.50},{nm:'进取',d:0.06,a:0.70}];
    const comparison=presets.map(q=>{
      const p2=clone(p);p2.delta=q.d;p2.alpha=q.a;const r=PD.computeAll(p2);
      return {nm:q.nm,Rmax:r.revenue.R_max,Rcap:r.value.revenue_cap,ok:r.value.ok};
    });
    // Preserve the old dashboard's forecast call as-is, separately from sandbox forecast.
    const boardForecast=PD.forecastRev({qGrowth:p.qGrowth===undefined?0.15:+p.qGrowth,pGrowth:p.pGrowth===undefined?0:+p.pGrowth},
      {revenue_cap:d.value.revenue_cap,R_max:d.revenue.R_max,eps:p.elasticity===undefined?-0.8:+p.elasticity});
    return {metrics:metrics.buildMetrics(p,d),tornado:tornado(p,d),forecast:boardForecast,comparison};
  }
});
function execute(name, input) {
  if (!Object.hasOwn(registry,name)) throw new Error('ALGORITHM_DENIED');
  const out=registry[name](input);
  // Unexpected nonfinite outputs are errors, not plausible-looking chart values.
  JSON.stringify(out, (key,value)=>{
    if(typeof value==='number' && !Number.isFinite(value)) throw new Error('NONFINITE_RESULT');
    return value;
  });
  return out;
}
if(require.main===module) {
  let text='';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data',chunk=>{text+=chunk;if(Buffer.byteLength(text)>4*1024*1024) process.exit(2);});
  process.stdin.on('end',()=>{
    try {const request=JSON.parse(text);process.stdout.write(JSON.stringify({ok:true,output:execute(request.algorithm,request.input)}));}
    catch(error) {process.stdout.write(JSON.stringify({ok:false,error:error.message}));process.exitCode=1;}
  });
}
module.exports={execute,tornado,scan};
