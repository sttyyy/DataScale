/* 数衡 DataScale · 数据大屏（V3.18 · 深空金主题 Deep-Space Gold）
   —— 面向内部业务使用者的指标驾驶舱：
   · 指标归一化：全部指标统一映射为 0–100 指数，可跨量纲同图比较、按色分级
   · 同类整合：原分散在 8 个模块的重复指标，归并为 价格 / 成本 / 收益 / 合规 四大类
   · 动态图表：达成结构、敏感性、多期预测、方案扫描全部实时重算
   · 零公式、零解释文字，仅保留颜色图例
   · 实时时钟（每秒刷新）
*/
(function () {
  'use strict';
  var PD = window.PD;
  var $ = function (id) { return document.getElementById(id); };
  var timer = null;

  /* ---------- 主题感知取色（跟随深浅主题切换） ---------- */
  function cssv(k, fb) {
    try {
      var v = getComputedStyle(document.body).getPropertyValue(k).trim();
      return v || fb;
    } catch (e) { return fb; }
  }
  function pal() {
    return {
      ink: cssv('--ink', '#dce9f8'),
      mut: cssv('--muted', '#a9bdd8'),
      line: cssv('--line', 'rgba(148,178,210,.18)'),
      grid: cssv('--line', 'rgba(148,178,210,.18)'),
      s1: cssv('--primary', '#E5B84B'),
      s2: cssv('--accent', '#3FD0F0'),
      s3: cssv('--ok', '#34d399'),
      s4: cssv('--gold', '#fbbf24'),
      s5: cssv('--primary2', '#94A3B8'),
      bad: cssv('--warn', '#f87171')
    };
  }
  var STATE = { ok: '#34d399', mid: '#fbbf24', bad: '#f87171' };
  function stateColor(idx) { return idx >= 78 ? STATE.ok : (idx >= 58 ? '#3FD0F0' : (idx >= 40 ? STATE.mid : STATE.bad)); }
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

  /* ---------- 画布基础 ---------- */
  function fit(cv, h) {
    if (!cv) return null;
    var r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    var W = Math.max(220, r.width || cv.parentNode.clientWidth || 320), H = h || r.height || 200;
    cv.width = W * dpr; cv.height = H * dpr;
    if (cv.style) { cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    return { ctx: ctx, W: W, H: H };
  }
  function text(ctx, s, x, y, color, size, align, bold) {
    ctx.fillStyle = color; ctx.font = (bold ? '600 ' : '') + (size || 10.5) + 'px "Noto Sans SC",sans-serif';
    ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s, x, y);
  }

  /* 雷达图（6 维归一化） */
  function dsRadar(cv, items) {
    var c = fit(cv, 240); if (!c) return; var ctx = c.ctx, W = c.W, H = c.H, P = pal();
    var cx = W / 2, cy = H / 2 + 4, R = Math.min(W, H) * 0.32, N = items.length;
    if (!N) return;
    for (var g = 1; g <= 4; g++) {
      ctx.beginPath();
      for (var i = 0; i <= N; i++) {
        var a = -Math.PI / 2 + i * 2 * Math.PI / N, rr = R * g / 4;
        var x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.strokeStyle = g === 4 ? P.line : 'rgba(148,178,210,.16)'; ctx.lineWidth = 1; ctx.stroke();
    }
    for (var j = 0; j < N; j++) {
      var aj = -Math.PI / 2 + j * 2 * Math.PI / N;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(aj) * R, cy + Math.sin(aj) * R);
      ctx.strokeStyle = 'rgba(148,178,210,.16)'; ctx.stroke();
      text(ctx, items[j].label, cx + Math.cos(aj) * (R + 22), cy + Math.sin(aj) * (R + 16), P.mut, 9.5);
    }
    ctx.beginPath();
    for (var m2 = 0; m2 < N; m2++) {
      var a2 = -Math.PI / 2 + m2 * 2 * Math.PI / N, r2 = R * clamp(items[m2].value, 0, 100) / 100;
      var x2 = cx + Math.cos(a2) * r2, y2 = cy + Math.sin(a2) * r2;
      m2 ? ctx.lineTo(x2, y2) : ctx.moveTo(x2, y2);
    }
    ctx.closePath();
    var grd = ctx.createRadialGradient(cx, cy, 4, cx, cy, R);
    grd.addColorStop(0, 'rgba(229,184,75,.38)'); grd.addColorStop(1, 'rgba(63,208,240,.16)');
    ctx.fillStyle = grd; ctx.fill();
    ctx.strokeStyle = P.s1; ctx.lineWidth = 1.6; ctx.stroke();
    for (var m3 = 0; m3 < N; m3++) {
      var a3 = -Math.PI / 2 + m3 * 2 * Math.PI / N, r3 = R * clamp(items[m3].value, 0, 100) / 100;
      ctx.beginPath(); ctx.arc(cx + Math.cos(a3) * r3, cy + Math.sin(a3) * r3, 2.6, 0, 7);
      ctx.fillStyle = stateColor(items[m3].value); ctx.fill();
    }
  }

  /* 达成结构：R_max = 经营成本 + 准许利润 + 税金（水平堆叠） */
  function dsStack(cv, raw) {
    var c = fit(cv, 168); if (!c) return; var ctx = c.ctx, W = c.W, H = c.H, P = pal();
    var segs = [
      { nm: '经营成本', v: raw.C_op, col: P.s1 },
      { nm: '准许利润', v: raw.P_allow, col: P.s5 },
      { nm: '税金', v: raw.T_tax, col: P.s2 }
    ];
    var tot = segs.reduce(function (a, b) { return a + b.v; }, 0) || 1;
    var barH = 34, y0 = 46, x0 = 16, xw = W - 32;
    text(ctx, '最高准许收入构成', x0, 20, P.mut, 10, 'left');
    text(ctx, fmt(tot, 0) + ' 万元', W - 16, 20, P.ink, 11, 'right', true);
    var x = x0;
    segs.forEach(function (s, i) {
      var w = xw * s.v / tot;
      ctx.fillStyle = s.col; ctx.globalAlpha = 0.88;
      ctx.fillRect(x, y0, Math.max(0, w - 2), barH);
      ctx.globalAlpha = 1;
      if (w > 44) text(ctx, s.nm, x + w / 2, y0 + barH / 2, '#06182e', 10, 'center', true);
      text(ctx, fmt(s.v / tot * 100) + '%', x + w / 2, y0 + barH + 16, P.mut, 9.5);
      x += w;
    });
    /* 组合收入达成线 */
    var ratio = clamp(raw.Rcap / tot, 0, 1);
    var lx = x0 + xw * ratio;
    ctx.beginPath(); ctx.moveTo(lx, y0 - 8); ctx.lineTo(lx, y0 + barH + 6);
    ctx.strokeStyle = P.s4; ctx.lineWidth = 1.4; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
    text(ctx, '组合收入 ' + fmt(raw.Rcap, 0), lx, y0 - 16, P.s4, 9.5, ratio > 0.7 ? 'right' : 'left');
    text(ctx, '达成 ' + fmt(ratio * 100) + '%', W - 16, H - 12, ratio <= 1 ? STATE.ok : P.bad, 11, 'right', true);
  }

  /* 多期收入预测（滚动折线） */
  function dsLine(cv, p, d) {
    var c = fit(cv, 168); if (!c) return; var ctx = c.ctx, W = c.W, H = c.H, P = pal();
    var fc;
    try {
      fc = PD.forecastRev({ qGrowth: p.qGrowth === undefined ? 0.15 : +p.qGrowth, pGrowth: p.pGrowth === undefined ? 0 : +p.pGrowth },
        { revenue_cap: d.value.revenue_cap, R_max: d.revenue.R_max, eps: p.elasticity === undefined ? -0.8 : +p.elasticity });
    } catch (e) { fc = []; }
    var pts = [{ x: '当前', y: d.value.revenue_cap }].concat(fc.map(function (f) { return { x: '第' + f.year + '年', y: f.rev }; }));
    var vs = pts.map(function (o) { return o.y; }), vmax = Math.max.apply(null, vs) * 1.15 || 1;
    var x0 = 34, xw = W - 52, y0 = H - 26, yh = H - 58, P2 = pal();
    for (var g = 0; g <= 3; g++) {
      var gy = y0 - yh * g / 3;
      ctx.beginPath(); ctx.moveTo(x0, gy); ctx.lineTo(x0 + xw, gy); ctx.strokeStyle = P2.line; ctx.lineWidth = 1; ctx.stroke();
      text(ctx, fmt(vmax * g / 3, 0), x0 - 6, gy, P2.mut, 9, 'right');
    }
    /* R_max 参考线 */
    if (d.revenue.R_max > 0 && d.revenue.R_max < vmax) {
      var ry = y0 - yh * d.revenue.R_max / vmax;
      ctx.beginPath(); ctx.moveTo(x0, ry); ctx.lineTo(x0 + xw, ry);
      ctx.strokeStyle = P2.s4; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.beginPath();
    pts.forEach(function (o, i) {
      var x = x0 + xw * i / (pts.length - 1 || 1), y = y0 - yh * o.y / vmax;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = P2.s2; ctx.lineWidth = 2; ctx.stroke();
    ctx.lineTo(x0 + xw, y0); ctx.lineTo(x0, y0); ctx.closePath();
    var lg = ctx.createLinearGradient(0, y0 - yh, 0, y0);
    lg.addColorStop(0, 'rgba(229,184,75,.32)'); lg.addColorStop(1, 'rgba(229,184,75,.02)');
    ctx.fillStyle = lg; ctx.fill();
    pts.forEach(function (o, i) {
      var x = x0 + xw * i / (pts.length - 1 || 1), y = y0 - yh * o.y / vmax;
      ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fillStyle = P2.s2; ctx.fill();
      text(ctx, o.x, x, H - 12, P2.mut, 9.5);
      if (i) text(ctx, fmt(o.y, 0), x, y - 12, P2.ink, 9.5, 'center', true);
    });
  }

  /* 敏感性龙卷风（±20% 四参数扰动，实时重算） */
  function dsTornado(cv, p, d) {
    var c = fit(cv, 168); if (!c) return; var ctx = c.ctx, W = c.W, H = c.H, P = pal();
    var base = d.value.revenue_cap || 0; if (base <= 0) { text(ctx, '待测算', W / 2, H / 2, P.mut, 11); return; }
    var defs = [{ nm: '共用固定成本', k: 'shared_cost' }, { nm: '需求弹性', k: 'elasticity' }, { nm: '风险补偿 δ', k: 'delta' }, { nm: '赋权系数 α', k: 'alpha' }];
    var items = defs.map(function (def) {
      var out = [];
      [-0.2, 0.2].forEach(function (f) {
        var p2 = JSON.parse(JSON.stringify(p));
        p2[def.k] = (p[def.k] || 0) * (1 + f);
        try { out.push((PD.computeAll(p2).value.revenue_cap - base) / base * 100); } catch (e) { out.push(0); }
      });
      return { nm: def.nm, low: out[0], high: out[1] };
    });
    items.sort(function (a, b) { return Math.max(Math.abs(b.low), Math.abs(b.high)) - Math.max(Math.abs(a.low), Math.abs(a.high)); });
    var mx = 0; items.forEach(function (it) { mx = Math.max(mx, Math.abs(it.low), Math.abs(it.high)); });
    mx = mx || 1;
    var cx = W / 2, half = (W - 120) / 2, y0 = 26, rh = Math.min(28, (H - 40) / items.length);
    ctx.beginPath(); ctx.moveTo(cx, 18); ctx.lineTo(cx, H - 8); ctx.strokeStyle = P.mut; ctx.lineWidth = 1; ctx.stroke();
    text(ctx, '0', cx, H - 2, P.mut, 9);
    items.forEach(function (it, i) {
      var y = y0 + i * rh, mid = y + rh / 2;
      var wl = it.low / mx * half, wh = it.high / mx * half;
      text(ctx, it.nm, 12, mid, P.mut, 9.5, 'left');
      ctx.fillStyle = STATE.bad; ctx.globalAlpha = .85;
      ctx.fillRect(cx + Math.min(wl, 0), mid - 6, Math.abs(wl), 12);
      ctx.fillStyle = P.s3; ctx.globalAlpha = .85;
      ctx.fillRect(cx + Math.min(wh, 0), mid - 6, Math.abs(wh), 12);
      ctx.globalAlpha = 1;
      text(ctx, fmt(it.low, 1) + '%', cx + wl + (wl < 0 ? -4 : 4), mid, P.mut, 8.5, wl < 0 ? 'right' : 'left');
      text(ctx, fmt(it.high, 1) + '%', cx + wh + (wh < 0 ? -4 : 4), mid, P.mut, 8.5, wh < 0 ? 'right' : 'left');
    });
  }

  /* 方案扫描：保守 / 中性 / 进取 三档参数实时对比 */
  function dsCompare(cv, p) {
    var c = fit(cv, 168); if (!c) return; var ctx = c.ctx, W = c.W, H = c.H, P = pal();
    var presets = [
      { nm: '保守', d: 0.02, a: 0.30, col: P.s1 },
      { nm: '中性', d: 0.04, a: 0.50, col: P.s2 },
      { nm: '进取', d: 0.06, a: 0.70, col: P.s5 }
    ];
    var rows = presets.map(function (q) {
      var p2 = JSON.parse(JSON.stringify(p));
      p2.delta = q.d; p2.alpha = q.a;
      var r; try { r = PD.computeAll(p2); } catch (e) { return null; }
      return { nm: q.nm, col: q.col, Rmax: r.revenue.R_max, Rcap: r.value.revenue_cap, ok: r.value.ok };
    }).filter(Boolean);
    if (!rows.length) { text(ctx, '待测算', W / 2, H / 2, P.mut, 11); return; }
    var mx = Math.max.apply(null, rows.map(function (r) { return Math.max(r.Rmax, r.Rcap); })) * 1.15 || 1;
    var x0 = 40, xw = W - 56, y0 = H - 26, yh = H - 52, bw = xw / rows.length;
    for (var g = 0; g <= 3; g++) {
      var gy = y0 - yh * g / 3;
      ctx.beginPath(); ctx.moveTo(x0, gy); ctx.lineTo(x0 + xw, gy); ctx.strokeStyle = P.line; ctx.stroke();
      text(ctx, fmt(mx * g / 3, 0), x0 - 6, gy, P.mut, 9, 'right');
    }
    rows.forEach(function (r, i) {
      var bx = x0 + bw * i + bw * 0.12, w1 = bw * 0.32, w2 = bw * 0.32;
      var h1 = yh * r.Rmax / mx, h2 = yh * r.Rcap / mx;
      ctx.fillStyle = r.col; ctx.globalAlpha = .5; ctx.fillRect(bx, y0 - h1, w1, h1);
      ctx.globalAlpha = .95; ctx.fillRect(bx + w1 + 4, y0 - h2, w2, h2);
      ctx.globalAlpha = 1;
      text(ctx, r.nm, x0 + bw * i + bw / 2, H - 12, P.mut, 10);
      text(ctx, fmt(r.Rmax, 0), bx + w1 / 2, y0 - h1 - 9, P.mut, 8.5);
      text(ctx, fmt(r.Rcap, 0), bx + w1 + 4 + w2 / 2, y0 - h2 - 9, r.ok ? STATE.ok : P.bad, 8.5, 'center', true);
    });
    /* 图例 */
    ctx.fillStyle = P.s1; ctx.globalAlpha = .5; ctx.fillRect(x0, 8, 10, 8); ctx.globalAlpha = 1;
    text(ctx, '最高准许收入', x0 + 15, 12, P.mut, 9, 'left');
    ctx.fillStyle = P.s3; ctx.fillRect(x0 + 92, 8, 10, 8);
    text(ctx, '组合收入（绿=合规）', x0 + 107, 12, P.mut, 9, 'left');
  }

  /* ---------- 渲染 ---------- */
  function render(d, p) {
    if (!$('dsKpis')) return;
    var M = buildMetrics(p, d);
    /* KPI 大卡 */
    var h = '';
    M.kpis.forEach(function (k) {
      var col = stateColor(k.idx);
      h += '<div class="dsk"><div class="dsk-t">' + k.k + '</div>' +
        '<div class="dsk-v" style="color:' + col + '">' + fmt(k.idx) + '<i>指数</i></div>' +
        '<div class="dsk-s">' + k.sub + '</div>' +
        '<div class="dsk-b"><i style="width:' + k.idx + '%;background:' + col + '"></i></div>' +
        '<div class="dsk-st" style="color:' + col + '">' + stateText(k.idx) + '</div></div>';
    });
    $('dsKpis').innerHTML = h;
    /* 四类归一化指标表 */
    var t = '';
    M.cats.forEach(function (c) {
      var ci = c.items.reduce(function (a, x) { return a + x.idx; }, 0) / c.items.length;
      t += '<div class="dsgrp"><div class="dsh"><span>' + c.nm + '</span><b style="color:' + stateColor(ci) + '">' + fmt(ci) + '</b></div>';
      c.items.forEach(function (x) {
        t += '<div class="dsrow"><span class="lamp" style="background:' + stateColor(x.idx) + '"></span>' +
          '<span class="nm">' + x.k + '</span><span class="vv">' + x.v + ' <em>' + x.u + '</em></span>' +
          '<span class="ix" style="color:' + stateColor(x.idx) + '">' + fmt(x.idx) + '</span></div>';
      });
      t += '</div>';
    });
    $('dsClass').innerHTML = t;
    /* 图表 */
    dsRadar($('dsRadar'), M.radar);
    dsStack($('dsStack'), M.raw);
    dsLine($('dsLine'), p, d);
    dsTornado($('dsTornado'), p, d);
    dsCompare($('dsCompare'), p);
    var sc = $('dsScene');
    if (sc) sc.textContent = (d.names || []).length + ' 个数据产品 · ' + fmt(M.raw.Rmax, 0) + ' 万元准许收入基线';
    var up = $('dsUpd');
    if (up) up.textContent = '数据更新 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }

  /* ---------- 实时时钟（每秒刷新） ---------- */
  function tick() {
    var now = new Date();
    var hh = ('0' + now.getHours()).slice(-2), mm = ('0' + now.getMinutes()).slice(-2), ss = ('0' + now.getSeconds()).slice(-2);
    var wk = '日一二三四五六'.charAt(now.getDay());
    var c1 = $('dsClock'); if (c1) c1.textContent = hh + ':' + mm + ':' + ss;
    var d1 = $('dsDate'); if (d1) d1.textContent = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2) + ' 星期' + wk;
    var c2 = $('clockTop'); if (c2) c2.textContent = hh + ':' + mm + ':' + ss;
  }
  function startClock() { tick(); if (!timer) timer = setInterval(tick, 1000); }

  window.DSBoard = { render: render, startClock: startClock, buildMetrics: buildMetrics };
  startClock();     /* 本文件在 body 末尾加载，DOM 就绪：立即启动实时时钟（顶栏 + 大屏） */
})();
