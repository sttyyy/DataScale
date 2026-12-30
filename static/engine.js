/* 公共数据资源授权运营 · 智能定价引擎（JavaScript 版，与 Python 版逻辑一致） */
(function (global) {
  'use strict';

  const DIMS = ["数据质量", "稀缺性", "场景价值", "使用频次", "融合复杂度"];
  const DEFAULT_W_AHP = [0.30, 0.20, 0.25, 0.15, 0.10];

  const fact = (n) => (n <= 1 ? 1 : n * fact(n - 1));
  const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

  function shapley(n, V) {
    const phi = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let mask = 0; mask < (1 << n); mask++) {
        if (mask & (1 << i)) continue;
        const S = [];
        for (let j = 0; j < n; j++) if (mask & (1 << j)) S.push(j);
        const s = S.length;
        const w = fact(s) * fact(n - s - 1) / fact(n);
        phi[i] += w * (V(S.concat([i])) - V(S));
      }
    }
    return phi;
  }

  function entropyWeight(X) {
    const m = X.length, k = X[0].length;
    if (m < 2) return new Array(k).fill(1 / k);
    const mins = new Array(k).fill(Infinity), maxs = new Array(k).fill(-Infinity);
    for (const row of X) for (let j = 0; j < k; j++) {
      mins[j] = Math.min(mins[j], row[j]); maxs[j] = Math.max(maxs[j], row[j]);
    }
    const norm = X.map(row => row.map((v, j) => (v - mins[j]) / (maxs[j] - mins[j] + 1e-9)));
    const colSum = new Array(k).fill(0);
    for (const row of norm) for (let j = 0; j < k; j++) colSum[j] += row[j];
    const P = norm.map(row => row.map((v, j) => v / (colSum[j] + 1e-9)));
    const K = 1 / Math.log(m);
    const E = new Array(k).fill(0);
    for (let j = 0; j < k; j++) {
      let e = 0;
      for (const row of P) e += row[j] * Math.log(row[j] + 1e-9);
      E[j] = -K * e;
    }
    const d = E.map(e => 1 - e);
    const ds = d.reduce((a, b) => a + b, 0) || 1;
    return d.map(x => x / ds);
  }

  function defaultParams() {
    return {
      products: [
        { name: "金融信贷核验", var_cost: 120, score: [5, 4, 5, 5, 4], base_price: 1.0, q_expect: 200 },
        { name: "交通出行", var_cost: 90, score: [4, 3, 4, 5, 3], base_price: 0.8, q_expect: 300 },
        { name: "医疗健康", var_cost: 150, score: [5, 5, 4, 3, 4], base_price: 1.2, q_expect: 150 },
        { name: "企业信用", var_cost: 80, score: [4, 4, 5, 4, 3], base_price: 0.6, q_expect: 250 },
        { name: "文旅消费", var_cost: 60, score: [3, 3, 3, 4, 2], base_price: 0.5, q_expect: 200 },
      ],
      shared_cost: 300.0, synergy: 15.0,
      RAB: 3000.0, r_f: 0.025, delta: 0.04, tax_rate: 0.06,
      w_ahp: DEFAULT_W_AHP.slice(), alpha: 0.5,
      tiers: { edges: [10, 50, 1000], prices: [1.2, 0.9, 0.6] },
      elasticity: -0.8, price_change: -0.05,
      parties: [
        { name: "数据提供单位", contrib: 0.35 },
        { name: "运营机构", contrib: 0.30 },
        { name: "开发主体", contrib: 0.15 },
        { name: "平台方", contrib: 0.12 },
        { name: "技术服务商", contrib: 0.08 },
      ],
      profit_total: 500.0,
    };
  }

  function computeAll(p) {
    const products = p.products || [];
    const n = products.length;
    const names = products.map(x => x.name);
    const var_cost = products.map(x => +x.var_cost || 0);
    const base_price = products.map(x => +x.base_price || 0);
    const q_expect = products.map(x => +x.q_expect || 0);
    const score = products.map(x => (x.score || [3, 3, 3, 3, 3]).map(v => +v || 3));

    const shared_cost = +p.shared_cost || 0;
    const synergy = +p.synergy || 0;
    const RAB = +p.RAB || 0;
    const r_f = +p.r_f || 0;
    const delta = +p.delta || 0;
    const tax_rate = +p.tax_rate || 0;
    const alpha = (p.alpha === undefined ? 0.5 : +p.alpha);

    let w_ahp = (p.w_ahp || DEFAULT_W_AHP).map(Number);
    const wSum = w_ahp.reduce((a, b) => a + b, 0) || 1;
    w_ahp = w_ahp.map(x => x / wSum);

    // 1. 成本归集与 Shapley 分摊
    const C = (S) => {
      if (S.length === 0) return 0;
      let val = shared_cost + S.reduce((a, i) => a + var_cost[i], 0);
      if (S.includes(0) && S.includes(3) && n > 3) val -= synergy;
      return val;
    };
    const alloc_shapley = n ? shapley(n, C) : [];
    const C_op = shared_cost + var_cost.reduce((a, b) => a + b, 0);
    const C_N = C(Array.from({ length: n }, (_, i) => i));
    const varSum = var_cost.reduce((a, b) => a + b, 0);
    const alloc_equal = var_cost.map(v => v + (C_N - varSum) / (n || 1));

    // 2. 最高准许收入
    const r = r_f + delta;
    const P_allow = r * RAB;
    const T_tax = tax_rate * (C_op + P_allow);
    const R_max = C_op + P_allow + T_tax;

    // 3. 价值调整定价
    let w, s_norm;
    if (n >= 2) {
      const w_ent = entropyWeight(score);
      w = w_ahp.map((x, j) => alpha * x + (1 - alpha) * w_ent[j]);
      const ws = w.reduce((a, b) => a + b, 0) || 1;
      w = w.map(x => x / ws);
      const mins = new Array(DIMS.length).fill(Infinity), maxs = new Array(DIMS.length).fill(-Infinity);
      for (const row of score) for (let j = 0; j < DIMS.length; j++) {
        mins[j] = Math.min(mins[j], row[j]); maxs[j] = Math.max(maxs[j], row[j]);
      }
      s_norm = score.map(row => row.map((v, j) => (v - mins[j]) / (maxs[j] - mins[j] + 1e-9)));
    } else { w = w_ahp.slice(); s_norm = score.map(row => row.map(() => 0)); }

    let theta = s_norm.map(row => row.reduce((a, v, j) => a + v * w[j], 0));
    const tMean = theta.reduce((a, b) => a + b, 0) / (theta.length || 1);
    if (tMean !== 0) theta = theta.map(t => t / tMean); else theta = theta.map(() => 1);
    const svc = p.serviceCoef || {};
    const kScen = svc.scen === undefined ? 1 : +svc.scen;   // 场景创新系数（安徽模式：≥0.8，产业扶持折扣）
    const kCplx = svc.cplx === undefined ? 1 : +svc.cplx;   // 复杂度系数（安徽模式：≤2.0，复杂性溢价）
    const p_up = base_price.map((b, i) => b * theta[i] * kScen * kCplx);
    const revenue_cap = p_up.reduce((a, v, i) => a + v * q_expect[i], 0);
    const ok = revenue_cap <= R_max;

    // 4. 阶梯累进计费
    const edges = (p.tiers && p.tiers.edges) || [10, 50, 1000];
    const prices = (p.tiers && p.tiers.prices) || [1.2, 0.9, 0.6];
    const tiered_fee = (x) => {
      let fee = 0, prev = 0;
      for (let i = 0; i < edges.length; i++) {
        if (x > prev) { fee += (Math.min(x, edges[i]) - prev) * prices[i]; prev = edges[i]; }
        else break;
      }
      return fee;
    };
    const xmax = edges.length ? edges[edges.length - 1] : 100;
    const curve = [];
    for (let i = 0; i <= 59; i++) {
      const x = xmax * i / 59;
      curve.push({ x: round(x, 2), y: round(tiered_fee(x), 2) });
    }
    // 两部制（固定年费 + 含免费额度 + 超量阶梯计价）——对齐贵州“包月/包年”与广州“基础服务费+调用费”模式
    const tp = p.twoPart || {};
    const fixed_fee = +tp.fixed_fee || 0;
    const free_quota = +tp.free_quota || 0;
    const twoPartFee = (x) => fixed_fee + tiered_fee(Math.max(0, +x - free_quota));

    // 5. 动态调价
    const eps = (p.elasticity === undefined ? -0.8 : +p.elasticity);
    const dpc = (p.price_change === undefined ? -0.05 : +p.price_change);
    const base_p = base_price.length ? base_price[0] : 1;
    const q0 = q_expect.length ? q_expect[0] : 100;
    const dq = eps * dpc;
    const rev0 = base_p * q0;
    const rev1 = base_p * (1 + dpc) * q0 * (1 + dq);

    // 6. Shapley 收益分配
    const parties = p.parties || [];
    const m = parties.length;
    const contrib = parties.map(x => +x.contrib || 0);
    const profit_total = +p.profit_total || 0;
    const V = (S) => {
      if (S.length === 0) return 0;
      const base = S.reduce((a, i) => a + contrib[i], 0) * profit_total;
      return base * (0.6 + 0.4 * S.length / (m || 1));
    };
    let share = m ? shapley(m, V) : [];
    const sTot = share.reduce((a, b) => a + b, 0) || 1;
    share = share.map(x => x / sTot * profit_total);

    // 7. 敏感性
    const sens = [];
    for (let i = 0; i <= 12; i++) {
      const d = 0.06 * i / 12;
      sens.push({ delta: round(d, 4), R_max: round(C_op + (r_f + d) * RAB * (1 + tax_rate) + tax_rate * C_op, 2) });
    }

    return {
      names, dims: DIMS,
      cost: {
        C_op: round(C_op), alloc_shapley: alloc_shapley.map(x => round(x)),
        alloc_equal: alloc_equal.map(x => round(x)),
        score, s_norm: s_norm.map(row => row.map(v => round(v, 3))),
      },
      revenue: { r: round(r, 4), P_allow: round(P_allow), T_tax: round(T_tax), R_max: round(R_max) },
      value: {
        w: w.map(x => round(x, 4)), w_ahp: w_ahp.map(x => round(x, 4)),
        theta: theta.map(x => round(x, 3)), p_up: p_up.map(x => round(x, 3)),
        revenue_cap: round(revenue_cap), ok, serviceCoef: { scen: kScen, cplx: kCplx },
      },
      tier: {
        edges, prices, curve,
        twoPart: { fixed_fee, free_quota, fee100: round(twoPartFee(100)), pure100: round(tiered_fee(100)), feeMid: round(twoPartFee(xmax * 0.5)), feeXmax: round(twoPartFee(xmax)) },
      },
      adjust: { eps, dp: round(dpc, 4), dq: round(dq, 4), rev0: round(rev0), rev1: round(rev1) },
      distribution: {
        parties: parties.map(x => x.name),
        share: share.map(x => round(x)), profit_total,
      },
      sens,
    };
  }

  /* ============ Fama-MacBeth 两阶段检验（模型检验模块） ============ */
  function matInv(A) {                       // 高斯-约当求逆
    const n = A.length;
    const M = A.map((row, i) => row.concat(Array.from({ length: n }, (_, j) => i === j ? 1 : 0)));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      const tmp = M[c]; M[c] = M[p]; M[p] = tmp;
      const pv = M[c][c];
      for (let j = 0; j < 2 * n; j++) M[c][j] /= pv;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c];
        if (f === 0) continue;
        for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j];
      }
    }
    return M.map(row => row.slice(n));
  }
  function ols(X, y) {                       // beta = (X'X)^-1 X'y
    const n = X.length, p = X[0].length;
    const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
    const Xty = new Array(p).fill(0);
    for (let i = 0; i < n; i++)
      for (let a = 0; a < p; a++) {
        Xty[a] += X[i][a] * y[i];
        for (let b = a; b < p; b++) XtX[a][b] += X[i][a] * X[i][b];
      }
    for (let a = 0; a < p; a++) for (let b = 0; b < a; b++) XtX[a][b] = XtX[b][a];
    const inv = matInv(XtX);
    if (!inv) return null;
    return inv.map(row => row.reduce((s, v, j) => s + v * Xty[j], 0));
  }
  function fmTest(panel) {                   // panel: [{period, price, s:[5]}]
    if (!panel || !panel.length) return null;
    const n = panel.length, D = panel[0].s.length;
    const mu = new Array(D).fill(0), sd = new Array(D).fill(0);
    for (const r of panel) for (let d = 0; d < D; d++) mu[d] += r.s[d];
    for (let d = 0; d < D; d++) mu[d] /= n;
    for (const r of panel) for (let d = 0; d < D; d++) sd[d] += Math.pow(r.s[d] - mu[d], 2);
    for (let d = 0; d < D; d++) sd[d] = Math.sqrt(sd[d] / n);
    const Z = panel.map(r => r.s.map((v, d) => sd[d] > 0 ? (v - mu[d]) / sd[d] : 0));
    const groups = {}, order = [];
    panel.forEach((r, i) => {
      if (!groups[r.period]) { groups[r.period] = []; order.push(r.period); }
      groups[r.period].push(i);
    });
    const K = D + 1, series = [], periods = [];
    for (const per of order) {
      const idx = groups[per];
      if (idx.length < K + 2) continue;
      const X = idx.map(i => [1].concat(Z[i]));
      const y = idx.map(i => panel[i].price);
      const b = ols(X, y);
      if (b) { series.push(b); periods.push(per); }
    }
    const T = series.length;
    if (!T) return null;
    const names = ['截距'].concat(DIMS);
    const result = names.map((nm, d) => {
      const col = series.map(r => r[d]);
      const mean = col.reduce((a, b) => a + b, 0) / T;
      const varr = col.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (T - 1);
      const se = Math.sqrt(varr / T);
      const t = se > 0 ? mean / se : 0;
      const at = Math.abs(t);
      const star = at > 3.012 ? '***' : (at > 2.160 ? '**' : (at > 1.771 ? '*' : ''));
      return { name: nm, mean: +mean.toFixed(4), se: +se.toFixed(4), t: +t.toFixed(3), star };
    });
    return { T, n, D, periods, series, result, names };
  }

  function normCdf(z) {                       // 标准正态 CDF 近似（Abramowitz-Stegun 26.2.17）
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989422804014327 * Math.exp(-z * z / 2);
    const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z >= 0 ? 1 - p : p;
  }
  function fPvalue(F, d1, d2) {               // F 分布上尾 p 值（Wilson-Hilferty 近似）
    if (!(F > 0)) return 1;
    const z = (Math.pow(F, 1 / 3) * (1 - 2 / (9 * d2)) - (1 - 2 / (9 * d1))) /
      Math.sqrt(2 / (9 * d2) * Math.pow(F, 2 / 3) + 2 / (9 * d1));
    return 1 - normCdf(z);
  }
  function grsTest(panel) {                   // GRS 联合检验：各类别增长的 alpha 是否同时为 0
    if (!panel || !panel.length) return null;
    const catOf = r => String(r.name).replace(/-\d+$/, '');
    const cats = [], periods = [];
    panel.forEach(r => {
      const c = catOf(r);
      if (cats.indexOf(c) < 0) cats.push(c);
      if (periods.indexOf(r.period) < 0) periods.push(r.period);
    });
    const N0 = cats.length, T0 = periods.length;
    if (N0 < 2 || T0 < N0 + 3) return null;
    const P = Array.from({ length: N0 }, () => new Array(T0).fill(0));
    const cnt = Array.from({ length: N0 }, () => new Array(T0).fill(0));
    const mv = new Array(T0).fill(0), mvc = new Array(T0).fill(0);
    panel.forEach(r => {
      const i = cats.indexOf(catOf(r)), t = periods.indexOf(r.period);
      P[i][t] += r.price; cnt[i][t] += 1;
      mv[t] += r.price; mvc[t] += 1;
    });
    for (let i = 0; i < N0; i++) for (let t = 0; t < T0; t++) if (cnt[i][t]) P[i][t] /= cnt[i][t];
    for (let t = 0; t < T0; t++) mv[t] /= mvc[t];
    // 收益率视角：资产 = 各类别价格增长率，因子 = 市场增长率（对数差分）
    const M = T0 - 1;
    const g = Array.from({ length: N0 }, () => new Array(M).fill(0));
    const gm = new Array(M).fill(0);
    for (let t = 0; t < M; t++) {
      gm[t] = Math.log(mv[t + 1] / mv[t]);
      for (let i = 0; i < N0; i++) g[i][t] = Math.log(P[i][t + 1] / P[i][t]);
    }
    function run(Nu) {
      const alphas = [], resid = Array.from({ length: Nu }, () => new Array(M).fill(0));
      for (let i = 0; i < Nu; i++) {
        const b = ols(gm.map(v => [1, v]), g[i]);
        if (!b) return null;
        alphas.push(b[0]);
        for (let t = 0; t < M; t++) resid[i][t] = g[i][t] - b[0] - b[1] * gm[t];
      }
      const Sig = Array.from({ length: Nu }, () => new Array(Nu).fill(0));
      for (let i = 0; i < Nu; i++) for (let j = 0; j < Nu; j++) {
        let s = 0; for (let t = 0; t < M; t++) s += resid[i][t] * resid[j][t];
        Sig[i][j] = s / M;
      }
      const inv = matInv(Sig);
      if (!inv) return null;
      let quad = 0;
      for (let i = 0; i < Nu; i++) for (let j = 0; j < Nu; j++) quad += alphas[i] * inv[i][j] * alphas[j];
      const mm = gm.reduce((a, b) => a + b, 0) / M;
      const sd = Math.sqrt(gm.reduce((s, v) => s + Math.pow(v - mm, 2), 0) / M);
      const SR2 = sd > 0 ? Math.pow(mm / sd, 2) : 0;
      const F = ((M - Nu - 1) / Nu) * quad / (1 + SR2);
      const df2 = M - Nu - 1;
      return { F: +F.toFixed(4), N: Nu, T: M, df2, quad: +quad.toFixed(6), SR2: +SR2.toFixed(4), cats: cats.slice(0, Nu), alphas: alphas.map(a => +a.toFixed(5)), p: +fPvalue(F, Nu, df2).toFixed(4) };
    }
    return run(N0) || run(N0 - 1);
  }

  /* ============ 收益分配：分层 Shapley / 核仁稳定性对照 ============ */
  function guessLayer(name) {
    const s = String(name);
    if (/提供|供给|源|部门|厅|局|医院|高校/.test(s)) return '供给层';
    if (/开发|加工|技术|治理|服务商/.test(s)) return '加工层';
    if (/运营|实施/.test(s)) return '运营层';
    if (/平台|财政|基金|监管|账户/.test(s)) return '平台层';
    return '其他';
  }
  function distAlloc(parties, profitTotal) {
    const m = (parties || []).length;
    if (!m) return null;
    const P = +profitTotal || 0;
    const contrib = parties.map(x => Math.max(0, +x.contrib || 0));
    const totalC = contrib.reduce((a, b) => a + b, 0) || 1;
    const norm = contrib.map(c => c / totalC);
    const layerOf = parties.map(x => x.layer || guessLayer(x.name));
    const layerNames = [];
    // 特征函数：分层能力（同类主体存在替代性上限）＋ 互补协同（供给与运营同时在场才产生）
    const layerCap = { '加工层': 0.20 };
    const rawV = (S) => {
      if (S.length === 0) return 0;
      const byLayer = {};
      S.forEach(i => { const l = layerOf[i]; byLayer[l] = (byLayer[l] || 0) + norm[i]; });
      let base = 0;
      for (const l in byLayer) base += (layerCap[l] !== undefined ? Math.min(byLayer[l], layerCap[l]) : byLayer[l]);
      const complementary = (byLayer['供给层'] && byLayer['运营层']) ? 0.15 : 0;
      const scale = 0.85 + 0.15 * S.length / m;
      return base * scale + complementary;
    };
    const ALL = Array.from({ length: m }, (_, i) => i);
    const VN = rawV(ALL) || 1;
    const V = (S) => (S.length >= m ? P : (S.length === 0 ? 0 : P * rawV(S) / VN));   // 缩放使 V(N)=P，保证有效性
    // ① 平铺 Shapley
    const sh = shapley(m, V);
    const shSum = sh.reduce((a, b) => a + b, 0) || 1;
    const shapleyAlloc = sh.map(x => x / shSum * P);
    // ② 分层 Shapley（先层间、再层内）
    layerOf.forEach(l => { if (layerNames.indexOf(l) < 0) layerNames.push(l); });
    const k = layerNames.length;
    let layeredAlloc = shapleyAlloc.slice();
    if (k > 1) {
      const groups = layerNames.map(l => layerOf.map((x, i) => x === l ? i : -1).filter(i => i >= 0));
      const vLayer = (T) => { let idx = []; T.forEach(l => { idx = idx.concat(groups[l]); }); return V(idx); };
      const phiL = shapley(k, vLayer);
      const phiLSum = phiL.reduce((a, b) => a + b, 0) || 1;
      layeredAlloc = new Array(m).fill(0);
      groups.forEach((g, l) => {
        const pool = phiL[l] / phiLSum * P;
        if (g.length === 1) { layeredAlloc[g[0]] = pool; return; }
        const sub = shapley(g.length, (S) => V(S.map(j => g[j])));
        const subSum = sub.reduce((a, b) => a + b, 0) || 1;
        g.forEach((gi, j) => { layeredAlloc[gi] = sub[j] / subSum * pool; });
      });
    }
    // ③ 核仁（迭代逼近：最小化最大超额）
    const subs = [];
    for (let mask = 1; mask < (1 << m); mask++) {
      const S = []; for (let j = 0; j < m; j++) if (mask & (1 << j)) S.push(j);
      if (S.length === m) continue;
      subs.push({ idx: S, v: V(S) });
    }
    const maxExcess = (alloc) => {
      let mx = -Infinity;
      subs.forEach(s => { const e = s.v - s.idx.reduce((a, i) => a + alloc[i], 0); if (e > mx) mx = e; });
      return mx;
    };
    let x = shapleyAlloc.slice();
    for (let it = 0; it < 400; it++) {
      let worst = null, we = -Infinity;
      subs.forEach(s => { const e = s.v - s.idx.reduce((a, i) => a + x[i], 0); if (e > we) { we = e; worst = s; } });
      if (we <= 1e-9 || !worst) break;
      const inside = worst.idx;
      const outside = []; for (let i = 0; i < m; i++) if (inside.indexOf(i) < 0) outside.push(i);
      const avail = outside.reduce((a, i) => a + Math.max(0, x[i]), 0);
      if (avail < 1e-9) break;
      const step = Math.min(we * 0.5, avail * 0.5);
      const inC = inside.reduce((a, i) => a + norm[i], 0) || 1;
      inside.forEach(i => { x[i] += step * norm[i] / inC; });
      outside.forEach(i => { x[i] -= step * (Math.max(0, x[i]) / avail); });
    }
    return {
      parties: parties.map(p => p.name), layerOf, layerNames,
      shapley: shapleyAlloc, layered: layeredAlloc, nucleolus: x,
      maxEx: { shapley: maxExcess(shapleyAlloc), layered: maxExcess(layeredAlloc), nucleolus: maxExcess(x) },
      coreStable: {
        shapley: maxExcess(shapleyAlloc) <= 1e-6,
        layered: maxExcess(layeredAlloc) <= 1e-6,
        nucleolus: maxExcess(x) <= 1e-6,
      },
    };
  }

  function ceaAlloc(claims, E) {              // 破产博弈 CEA：总额受限时按主张权益同比例（封顶）分配
    const total = (claims || []).reduce((a, b) => a + b, 0) || 1;
    if (E >= total) return (claims || []).slice();
    const lam = E / total;
    return claims.map(c => c * lam);
  }

  /* ============ 数据资产会计核算（财会〔2023〕11号，含分录与报表影响） ============ */
  function assetRecog(p) {
    const ac = p.assetCost || {};
    const collect = Math.max(0, +ac.collect || 0);
    const store = Math.max(0, +ac.store || 0);
    const govern = Math.max(0, +ac.govern || 0);
    const process2 = Math.max(0, +ac.process || 0);
    const total = collect + store + govern + process2;
    // 资本化五项条件（任一不满足则全部费用化）
    const cond = Array.isArray(ac.conditions) && ac.conditions.length === 5 ? ac.conditions.map(Boolean) : [false, false, false, false, false];
    const allCond = cond.every(Boolean);
    const rdRaw = Math.min(1, Math.max(0, ac.researchShare === undefined ? 0.3 : +ac.researchShare));
    const rdShare = allCond ? rdRaw : 1;
    const expensed = total * rdShare;
    const capitalizable = total - expensed;
    const asInventory = !!ac.asInventory;
    const years = asInventory ? 0 : Math.max(1, Math.round(+ac.years || 3));
    const salePrice = Math.max(0, +ac.salePrice || 0);
    // ---- 摊销方法：sl 直线法 / uop 工作量法 / ddb 双倍余额递减 ----
    const method = (['sl', 'uop', 'ddb'].indexOf(ac.method) >= 0) ? ac.method : 'sl';
    const residualRate = Math.min(0.9, Math.max(0, ac.residualRate === undefined ? 0 : +ac.residualRate));
    const residual = asInventory ? 0 : capitalizable * residualRate;
    const depreciable = Math.max(0, capitalizable - residual);
    const schedule = [];
    if (!asInventory && years > 0) {
      if (method === 'ddb') {
        const rate2 = 2 / years;
        let nbv = capitalizable;
        for (let i = 0; i < years; i++) {
          const remain = years - i;
          let amt = nbv * rate2;
          const slAmt = (nbv - residual) / remain;
          if (amt < slAmt) amt = slAmt;
          amt = Math.min(amt, nbv - residual);
          if (i === years - 1) amt = nbv - residual;
          nbv -= amt;
          schedule.push({ year: i + 1, amort: round(amt), accum: round(capitalizable - nbv), nbv: round(nbv) });
        }
      } else if (method === 'uop') {
        const totalUnits = +ac.totalUnits || 0;
        const firstUnits = +ac.firstUnits || 0;
        const gU = ac.unitsGrowth === undefined ? 0.1 : +ac.unitsGrowth;
        const units = [];
        for (let i = 0; i < years; i++) units.push(firstUnits * Math.pow(1 + gU, i));
        const sumUnits = units.reduce((a, b) => a + b, 0) || 1;
        const denom = totalUnits > 0 ? totalUnits : sumUnits;
        let acc2 = 0, nbv2 = capitalizable;
        for (let i = 0; i < years; i++) {
          let amt = depreciable * (units[i] / denom);
          amt = Math.min(amt, nbv2 - residual);
          acc2 += amt; nbv2 -= amt;
          schedule.push({ year: i + 1, amort: round(amt), accum: round(acc2), nbv: round(Math.max(nbv2, residual)) });
        }
      } else {
        const sl = depreciable / years;
        for (let i = 0; i < years; i++) {
          schedule.push({ year: i + 1, amort: round(sl), accum: round(sl * (i + 1)), nbv: round(Math.max(residual, capitalizable - sl * (i + 1))) });
        }
      }
    }
    const annual = schedule.length ? schedule[0].amort : 0;
    // ---- 减值测试：可收回金额 = max(公允价值－处置费用, 预计未来现金流量现值) ----
    const it = ac.impairTest || {};
    const fv = Math.max(0, +it.fairValue || 0);
    const dcost = Math.max(0, +it.disposalCost || 0);
    const rate = (it.rate === undefined ? 0.08 : +it.rate);
    const cfs = Array.isArray(it.cashflows) ? it.cashflows.map(x => +x || 0) : [];
    const fvLessCost = Math.max(0, fv - dcost);
    let pv = 0;
    cfs.forEach((cf, i) => { pv += cf / Math.pow(1 + rate, i + 1); });
    const recoverable = Math.max(fvLessCost, pv);
    const bvBeforeImpair = capitalizable;
    const impairAuto = recoverable > 0 ? Math.max(0, bvBeforeImpair - recoverable) : 0;
    const impair = Math.max(0, +ac.impair || 0) || impairAuto;
    // ---- 账务年表（多期：年初账面 → 摊销/减值 → 年末账面）----
    const ledger = [];
    if (!asInventory && schedule.length) {
      let bv = capitalizable;
      let curAmort = schedule[0].amort;
      for (let i = 0; i < schedule.length; i++) {
        const imp = (i === 0 ? impair : 0);
        const remain = schedule.length - i;
        if (i === 1 && impair > 0) curAmort = (bv - residual) / remain;   // 减值后按新账面价值在剩余年限内重新摊销
        let am = Math.min(curAmort, Math.max(0, bv - residual));
        const endBv = Math.max(residual, bv - am - imp);
        ledger.push({ year: i + 1, beginBv: round(bv), amort: round(am), impair: round(imp), endBv: round(endBv), accum: round(capitalizable - endBv), plImpact: round(-(am + imp)) });
        bv = endBv;
      }
    }
    // 会计分录（自动生成）
    const entries = [];
    if (expensed > 0) entries.push({ d: '研发费用／管理费用——数据资源研究支出', c: '银行存款／应付职工薪酬等', amt: round(expensed), note: allCond ? '研究阶段支出，计入当期损益' : '不满足资本化条件，全部计入当期损益' });
    if (asInventory && capitalizable > 0) {
      entries.push({ d: '存货——数据产品（开发成本）', c: '银行存款／应付职工薪酬等', amt: round(capitalizable), note: '拟对外出售的数据产品，确认为存货' });
    } else if (capitalizable > 0) {
      entries.push({ d: '研发支出——资本化支出', c: '银行存款／应付职工薪酬等', amt: round(capitalizable), note: '开发阶段满足资本化条件的支出' });
      entries.push({ d: '无形资产——数据资源', c: '研发支出——资本化支出', amt: round(capitalizable), note: '达到预定用途，确认为无形资产' });
    }
    if (!asInventory && annual > 0) entries.push({ d: '管理费用／主营业务成本——数据资源摊销', c: '累计摊销', amt: round(annual), note: '按 ' + years + ' 年直线法摊销（首年）' });
    if (impair > 0) entries.push({ d: '资产减值损失', c: asInventory ? '存货跌价准备' : '无形资产减值准备', amt: round(impair), note: '可收回金额／可变现净值低于账面价值，计提减值' });
    if (asInventory && salePrice > 0) {
      entries.push({ d: '银行存款', c: '主营业务收入／应交税费', amt: round(salePrice), note: '出售数据产品实现收入' });
      entries.push({ d: '主营业务成本', c: '存货——数据产品', amt: round(capitalizable), note: '结转存货成本' });
    }
    // 报表影响
    const assetEnd = asInventory ? Math.max(0, capitalizable - impair) : Math.max(0, capitalizable - annual - impair);
    const plImpact = -(expensed + (asInventory ? 0 : annual) + impair) + (asInventory && salePrice > 0 ? salePrice - capitalizable : 0);
    const statements = {
      assetEnd: round(assetEnd),
      plImpact: round(plImpact),
      cashflow: round(total),
      note: '投资／经营活动现金流：本次数据资源投入合计 ' + round(total) + ' 万元；资本化处理改变费用确认时点，从而影响各期损益与资产总额。',
    };
    // 披露要点（财会〔2023〕11号）
    const disclosures = [
      '数据资源的类别、取得方式与账面价值（区分无形资产／存货）',
      '摊销方法、摊销年限及本期摊销额',
      '减值测试方法、可收回金额与减值金额',
      '资本化的开发支出金额及资本化条件满足情况',
      '对当期损益、资产总额与现金流量的影响',
    ];
    return {
      items: { collect, store, govern, process: process2 }, total,
      cond, allCond, rdShare, expensed: round(expensed), capitalizable: round(capitalizable),
      ratio: total > 0 ? capitalizable / total : 0,
      asInventory, years, annual: round(annual), impair: round(impair), salePrice: round(salePrice),
      costAllExpense: round(total), costCapitalized: round(asInventory ? 0 : expensed + annual),
      saving: round(total - (asInventory ? 0 : expensed + annual)),
      schedule, ledger, method, residual: round(residual), depreciable: round(depreciable),
      impairTest: { fv: round(fv), disposalCost: round(dcost), rate, cashflows: cfs, pv: round(pv), fvLessCost: round(fvLessCost), recoverable: round(recoverable), bvBefore: round(bvBeforeImpair), impair: round(impairAuto) },
      entries, statements, disclosures,
      caliber: asInventory ? '存货（拟对外出售的数据产品）' : '无形资产（内部使用或对外提供服务）',
    };
  }

  /* ============ 多期收入预测（用于“定期评估调整”前瞻） ============ */
  function forecastRev(p, base) {
    const pr = p.forecast || {};
    const gQ = pr.qGrowth === undefined ? 0.15 : +pr.qGrowth;   // 用量年增长率
    const gP = pr.pGrowth === undefined ? 0.0 : +pr.pGrowth;    // 价格年调整幅度
    const eps = (base && base.eps !== undefined) ? +base.eps : -0.8;
    const rev0 = (base && +base.revenue_cap) || 0;
    const Rmax = (base && +base.R_max) || 0;
    const out = [];
    for (let y = 1; y <= 3; y++) {
      const priceMul = Math.pow(1 + gP, y);
      const qMul = Math.pow(1 + gQ, y) * Math.pow(1 + eps * gP, y);
      const rev = rev0 * priceMul * qMul;
      const dev = Rmax > 0 ? rev / Rmax - 1 : 0;
      out.push({ year: y, rev: round(rev), dev: round(dev, 4), trigger: Math.abs(dev) > 0.1 });
    }
    return out;
  }


  /* ============ 数据资产价值评估：成本法 / 收益法 / 市场法（V3.18 新增） ============ */
  function valueThreeMethods(p) {
    const v = (p && p.valuation) || {};
    const rc = Math.max(0, +v.resetCost || 0);
    const nr = Math.min(1, Math.max(0, v.newRate === undefined ? 0.7 : +v.newRate));
    const costVal = rc * nr;                                  // 成本法：重置成本 × 成新率
    const a = Math.max(0, +v.annualIncome || 0);
    const dr = Math.max(0, +v.discountRate || 0);
    const n = Math.max(1, Math.round(+v.years || 5));
    const g = +v.growth || 0;
    let incVal = 0; const detail = [];
    for (let t = 1; t <= n; t++) {
      const cf = a * Math.pow(1 + g, t - 1);
      const pv = cf / Math.pow(1 + dr, t);
      incVal += pv; detail.push({ t: t, cf: round(cf), pv: round(pv) });
    }
    const up = Math.max(0, +v.unitPrice || 0);
    const q = Math.max(0, +v.quantity || 0);
    const k = (+v.adjust || 0) === 0 ? 1 : +v.adjust;
    const mktVal = up * q * k;                                // 市场法：可比单价 × 数量 × 调整系数
    let w1 = Math.max(0, +v.wCost || 0), w2 = Math.max(0, +v.wIncome || 0), w3 = Math.max(0, +v.wMarket || 0);
    const ws = w1 + w2 + w3;
    if (ws <= 0) { w1 = 0.3; w2 = 0.4; w3 = 0.3; } else { w1 /= ws; w2 /= ws; w3 /= ws; }
    const combined = w1 * costVal + w2 * incVal + w3 * mktVal;
    const vals = [costVal, incVal, mktVal].filter(function (x) { return x > 0; });
    const lo = vals.length ? Math.min.apply(null, vals) : 0;
    const hi = vals.length ? Math.max.apply(null, vals) : 0;
    return {
      costVal: round(costVal), incVal: round(incVal), mktVal: round(mktVal), combined: round(combined),
      weights: [round(w1, 3), round(w2, 3), round(w3, 3)], range: [round(lo), round(hi)],
      schedule: detail,
      basis: {
        cost: '重置成本 ' + rc + ' 万元 × 成新率 ' + round(nr * 100, 1) + '%',
        income: '年净收益 ' + a + ' 万元，折现率 ' + round(dr * 100, 2) + '%，收益期 ' + n + ' 年，年增长率 ' + round(g * 100, 2) + '%',
        market: '可比单价 ' + up + ' 万元/单位 × ' + q + ' 单位 × 调整系数 ' + k
      }
    };
  }

  /* ============ 数据资产质押融资测算（V3.18 新增） ============ */
  function pledgeFinance(p) {
    const q = (p && p.pledge) || {};
    const v0 = Math.max(0, +q.value || 0);
    const ratio = Math.min(1, Math.max(0, q.pledgeRatio === undefined ? 0.6 : +q.pledgeRatio));
    const years = Math.max(0.5, +q.years || 1);
    const rate = Math.max(0, q.rate === undefined ? 0.05 : +q.rate);
    const covReq = Math.max(1, q.covReq === undefined ? 1.5 : +q.covReq);
    const warn = Math.max(1, q.warn === undefined ? 1.2 : +q.warn);
    const s1 = Math.min(1, Math.max(0, q.stress1 === undefined ? 0.2 : +q.stress1));
    const s2 = Math.min(1, Math.max(0, q.stress2 === undefined ? 0.35 : +q.stress2));
    const pledgeable = v0 * ratio;
    const byRatio = pledgeable;
    const byCoverage = covReq > 0 ? v0 / covReq : pledgeable;
    const loan = Math.min(byRatio, byCoverage);               // 审慎：两种约束取小
    const coverage = loan > 0 ? v0 / loan : 0;
    const interest = loan * rate * years;
    const stress = [0, s1, s2].map(function (s) {
      const v = v0 * (1 - s);
      const c = loan > 0 ? v / loan : 0;
      return { drop: round(s * 100, 1), value: round(v), coverage: round(c, 2),
               pass: loan > 0 && c >= covReq, breachWarn: loan > 0 && c < warn };
    });
    return {
      value: round(v0), pledgeable: round(pledgeable), byRatio: round(byRatio), byCoverage: round(byCoverage),
      loan: round(loan), coverage: round(coverage, 2), covReq: covReq, warn: warn,
      interest: round(interest), warnValue: round(loan * warn), headroom: round(v0 - loan * covReq), stress: stress
    };
  }

  const PD = { DIMS, shapley, entropyWeight, defaultParams, computeAll, matInv, ols, fmTest, grsTest, distAlloc, guessLayer, ceaAlloc, assetRecog, forecastRev, valueThreeMethods, pledgeFinance };
  if (typeof module !== 'undefined' && module.exports) module.exports = PD;
  global.PD = PD;
})(typeof window !== 'undefined' ? window : globalThis);
