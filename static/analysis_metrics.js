/* Extracted verbatim from frozen screen.js; changes require a new adapter version. */
(function (global) {
'use strict';
const PD = typeof module !== 'undefined' && module.exports ? require('./engine.js') : global.PD;
  function stateText(idx) { return idx >= 78 ? '健康' : (idx >= 58 ? '正常' : (idx >= 40 ? '关注' : '预警')); }

  /* ---------- 归一化引擎 ---------- */
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  /* 归一化：max=越大越好 / min=越小越好 / range=区间最优（区间内满分，外按距离衰减） */
  function norm(v, kind, a, b) {
    if (!isFinite(v)) return 0;
    if (kind === 'max') return clamp((v - a) / (b - a + 1e-9) * 100, 0, 100);
    if (kind === 'min') return clamp((b - v) / (b - a + 1e-9) * 100, 0, 100);
    /* range: [a,b] 为满分区，外侧每超出 (b-a) 距离衰减 40 分 */
    if (v >= a && v <= b) return 100;
    var d = v < a ? (a - v) : (v - b);
    return clamp(100 - d / (Math.abs(b - a) + 1e-9) * 40, 0, 100);
  }
  function avg(arr) { if (!arr || !arr.length) return 0; return arr.reduce(function (x, y) { return x + y; }, 0) / arr.length; }
  function fmt(v, dec) { var d = dec === undefined ? 1 : dec; return (+v || 0).toFixed(d); }

  /* ---------- 指标构建：12 项原指标 → 4 大类 / 6 维指数 ---------- */
  function buildMetrics(p, d) {
    p = p || {}; var prods = p.products || [];
    var n = (d.names || []).length || 1;
    var Rmax = d.revenue.R_max || 0, C_op = d.cost.C_op || 0, Rcap = d.value.revenue_cap || 0;
    var pUp = d.value.p_up || [], q = prods.map(function (x) { return +x.q_expect || 0; });
    var base = prods.map(function (x) { return +x.base_price || 0; });
    var pbar = avg(pUp), basebar = avg(base);
    var prices = (p.tiers && p.tiers.prices) || [1.2, 0.9, 0.6];

    /* ① 价格类：定价空间利用率与价格水平 */
    var fitRatio = Rmax > 0 ? Rcap / Rmax : 0;                       /* 组合收入贴合度 */
    var i1 = norm(fitRatio * 100, 'range', 88, 99.5);
    var priceRel = basebar > 0 ? pbar / basebar : 1;                  /* 均价相对基准倍率 */
    var i2 = norm(priceRel, 'range', 0.95, 1.25);
    var i3 = norm(prices[0], 'range', 1.0, 1.5);                      /* 阶梯起步费率 */

    /* ② 成本类 */
    var cRec = C_op > 0 ? Rmax / C_op * 100 : 0;                      /* 成本回收率（含准许利润与税，公用事业常见 105–145） */
    var i4 = norm(cRec, 'range', 105, 145);
    var alloc = d.cost.alloc_shapley || [], eq = d.cost.alloc_equal || [];
    var diffSum = 0, baseSum = 0;
    for (var i = 0; i < alloc.length; i++) { diffSum += Math.abs(alloc[i] - (eq[i] || 0)); baseSum += Math.abs(eq[i] || 0); }
    var sep = baseSum > 0 ? diffSum / baseSum : 0;                    /* 分摊区分度（按贡献 vs 均分） */
    var i5 = norm(sep * 100, 'range', 2, 25);
    var fixedShare = C_op > 0 ? (+p.shared_cost || 0) / C_op * 100 : 0;/* 固定成本占比 */
    var i6 = norm(fixedShare, 'range', 20, 50);

    /* ③ 收益类：增长动能（替代与价格类重复的“实现率”）、分配均衡、调价效应 */
    var cagr = 0, fcA = null;
    try {
      fcA = PD.forecastRev({ qGrowth: (p.qGrowth === undefined ? 0.15 : +p.qGrowth), pGrowth: (p.pGrowth === undefined ? 0 : +p.pGrowth) },
        { revenue_cap: Rcap, R_max: Rmax, eps: (p.elasticity === undefined ? -0.8 : +p.elasticity) });
    } catch (e) { fcA = null; }
    if (fcA && fcA.length && Rcap > 0) cagr = (Math.pow(fcA[fcA.length - 1].rev / Rcap, 1 / 3) - 1) * 100;
    var i7 = norm(cagr, 'range', 8, 22);
    var sh = d.distribution.share || [], m = sh.length;
    var sTot = 0; for (var j = 0; j < m; j++) sTot += sh[j];
    var hhi = 0;
    for (var k = 0; k < m; k++) { var wgt = sTot > 0 ? sh[k] / sTot : 0; hhi += wgt * wgt; }
    var balance = m > 1 ? (1 - hhi) / (1 - 1 / m) : 1;                /* 分配均衡度 */
    var i8 = norm(balance * 100, 'range', 55, 95);
    var adj = d.adjust || {};
    var adjEff = adj.rev0 > 0 ? adj.rev1 / adj.rev0 - 1 : 0;          /* 调价收入效应 */
    var i9 = norm(adjEff * 100, 'range', -2, 3);

    /* ④ 合规类 */
    var i10 = d.value.ok ? 100 : 30;                                  /* 合规校验 */
    var dev = Rmax > 0 ? Math.abs(Rcap - Rmax) / Rmax * 100 : 0;      /* 与上限的偏离幅度 */
    var i11 = norm(dev, 'min', 8, 25);
    /* 合规压力测试：±20% 四参数扰动共 8 种情形下，仍不超最高准许收入的比例（越小越脆弱） */
    var stressOK = 0, stressAll = 0;
    ['shared_cost', 'elasticity', 'delta', 'alpha'].forEach(function (k) {
      var b0 = +p[k] || 0;
      [-0.2, 0.2].forEach(function (f) {
        var p2 = JSON.parse(JSON.stringify(p)); p2[k] = b0 * (1 + f);
        try { stressAll++; if (PD.computeAll(p2).value.ok) stressOK++; } catch (e) { }
      });
    });
    var i12 = stressAll ? stressOK / stressAll * 100 : 100;

    var cats = [
      { nm: '价格类', items: [
        { k: '组合收入贴合度', v: fmt(fitRatio * 100), u: '%', idx: i1 },
        { k: '均价相对基准', v: fmt(priceRel, 2), u: '倍', idx: i2 },
        { k: '阶梯起步费率', v: fmt(prices[0], 2), u: '元/条', idx: i3 }] },
      { nm: '成本类', items: [
        { k: '成本回收率', v: fmt(cRec), u: '%', idx: i4 },
        { k: '分摊区分度', v: fmt(sep * 100), u: '%', idx: i5 },
        { k: '固定成本占比', v: fmt(fixedShare), u: '%', idx: i6 }] },
      { nm: '收益类', items: [
        { k: '增长动能', v: fmt(cagr), u: '%/年', idx: i7 },
        { k: '分配均衡度', v: fmt(balance * 100), u: '指数', idx: i8 },
        { k: '调价收入效应', v: fmt(adjEff * 100, 2), u: '%', idx: i9 }] },
      { nm: '合规类', items: [
        { k: '合规校验', v: d.value.ok ? '通过' : '超限', u: '', idx: i10 },
        { k: '收入偏离度', v: fmt(dev), u: '%', idx: i11 },
        { k: '扰动合规率', v: fmt(i12, 0), u: '%', idx: i12 }] }
    ];
    var catIdx = cats.map(function (c) { return avg(c.items.map(function (x) { return x.idx; })); });
    var all = []; cats.forEach(function (c) { c.items.forEach(function (x) { all.push(x.idx); }); });
    var kpis = [
      { k: '定价合理性', idx: catIdx[0], sub: '均价 ' + fmt(pbar, 2) + ' 元/条 · 起步 ' + fmt(prices[0], 2) },
      { k: '成本效率', idx: catIdx[1], sub: '回收率 ' + fmt(cRec) + '% · 固定占比 ' + fmt(fixedShare) + '%' },
      { k: '收益表现', idx: catIdx[2], sub: '增长 ' + fmt(cagr) + '%/年 · 池 ' + fmt(d.distribution.profit_total, 0) + ' 万元' },
      { k: '合规水平', idx: catIdx[3], sub: (d.value.ok ? '未超收入上限' : '超限需回调') + ' · 偏离 ' + fmt(dev) + '%' },
      { k: '规模基线', idx: norm(Rmax, 'max', 0, Math.max(Rmax * 1.4, 1)), sub: '准许收入 ' + fmt(Rmax, 0) + ' 万元 · 成本 ' + fmt(C_op, 0) },
      { k: '综合健康度', idx: avg(all), sub: stateText(avg(all)) + ' · ' + (d.names || []).length + ' 个数据产品' }
    ];
    var radar = kpis.map(function (x) { return { label: x.k, value: x.idx }; });
    return { kpis: kpis, cats: cats, radar: radar, raw: { Rmax: Rmax, C_op: C_op, Rcap: Rcap, P_allow: d.revenue.P_allow || 0, T_tax: d.revenue.T_tax || 0 } };
  }


const api = {buildMetrics};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.DSMetrics = api;
})(typeof window !== 'undefined' ? window : globalThis);
