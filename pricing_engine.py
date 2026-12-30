# -*- coding: utf-8 -*-
"""
公共数据资源授权运营 · 智能定价平台 —— 定价计算引擎
将 6 大模型封装为纯函数，供 Flask API 调用。
"""
import math
import numpy as np

DIMS = ["数据质量", "稀缺性", "场景价值", "使用频次", "融合复杂度"]
DEFAULT_W_AHP = [0.30, 0.20, 0.25, 0.15, 0.10]


# ---------------- 基础算法 ----------------
def shapley(n, V):
    """Shapley 值：n 个参与者，联盟值函数 V(S)。"""
    phi = [0.0] * n
    for i in range(n):
        for mask in range(1 << n):
            if mask & (1 << i):
                continue
            S = [j for j in range(n) if mask & (1 << j)]
            s = len(S)
            w = math.factorial(s) * math.factorial(n - s - 1) / math.factorial(n)
            phi[i] += w * (V(S + [i]) - V(S))
    return phi


def entropy_weight(X):
    """熵权法：X 为 (样本×指标)，正向指标。"""
    X = np.asarray(X, dtype=float)
    if X.shape[0] < 2:
        return np.full(X.shape[1], 1.0 / X.shape[1])
    Xn = (X - X.min(axis=0)) / (X.max(axis=0) - X.min(axis=0) + 1e-9)
    P = Xn / (Xn.sum(axis=0) + 1e-9)
    k = 1.0 / math.log(X.shape[0])
    E = -k * (P * np.log(P + 1e-9)).sum(axis=0)
    d = 1 - E
    if d.sum() == 0:
        return np.full(X.shape[1], 1.0 / X.shape[1])
    return d / d.sum()


def default_params():
    """平台默认参数（可被前端覆盖）。"""
    return {
        "products": [
            {"name": "金融信贷核验", "var_cost": 120, "score": [5, 4, 5, 5, 4], "base_price": 1.0, "q_expect": 200},
            {"name": "交通出行", "var_cost": 90, "score": [4, 3, 4, 5, 3], "base_price": 0.8, "q_expect": 300},
            {"name": "医疗健康", "var_cost": 150, "score": [5, 5, 4, 3, 4], "base_price": 1.2, "q_expect": 150},
            {"name": "企业信用", "var_cost": 80, "score": [4, 4, 5, 4, 3], "base_price": 0.6, "q_expect": 250},
            {"name": "文旅消费", "var_cost": 60, "score": [3, 3, 3, 4, 2], "base_price": 0.5, "q_expect": 200},
        ],
        "shared_cost": 300.0,
        "synergy": 15.0,          # 金融信贷核验(0) 与 企业信用(3) 的协同优惠
        "RAB": 3000.0,
        "r_f": 0.025,
        "delta": 0.04,
        "tax_rate": 0.06,
        "w_ahp": DEFAULT_W_AHP,
        "alpha": 0.5,
        "tiers": {"edges": [10, 50, 1000], "prices": [1.2, 0.9, 0.6]},
        "elasticity": -0.8,
        "price_change": -0.05,
        "parties": [
            {"name": "数据提供单位", "contrib": 0.35},
            {"name": "运营机构", "contrib": 0.30},
            {"name": "开发主体", "contrib": 0.15},
            {"name": "平台方", "contrib": 0.12},
            {"name": "技术服务商", "contrib": 0.08},
        ],
        "profit_total": 500.0,
    }


# ---------------- 主计算 ----------------
def compute_all(p):
    products = p.get("products", [])
    n = len(products)
    names = [x["name"] for x in products]
    var_cost = [float(x["var_cost"]) for x in products]
    base_price = np.array([float(x["base_price"]) for x in products], dtype=float)
    q_expect = np.array([float(x.get("q_expect", 0)) for x in products], dtype=float)
    score = np.array([[float(v) for v in x["score"]] for x in products], dtype=float)

    shared_cost = float(p.get("shared_cost", 300))
    synergy = float(p.get("synergy", 0))
    RAB = float(p.get("RAB", 3000))
    r_f = float(p.get("r_f", 0.025))
    delta = float(p.get("delta", 0.04))
    tax_rate = float(p.get("tax_rate", 0.06))
    alpha = float(p.get("alpha", 0.5))
    w_ahp = np.array(p.get("w_ahp", DEFAULT_W_AHP), dtype=float)
    w_ahp = w_ahp / w_ahp.sum()

    # 1. 成本归集与 Shapley 分摊
    def C(S):
        if len(S) == 0:
            return 0.0
        val = shared_cost + sum(var_cost[i] for i in S)
        if 0 in S and 3 in S and n > 3:
            val -= synergy
        return val

    alloc_shapley = shapley(n, C) if n > 0 else []
    C_op = shared_cost + sum(var_cost)
    C_N = C(list(range(n)))
    alloc_equal = [var_cost[i] + (C_N - sum(var_cost)) / n for i in range(n)] if n else []

    # 2. 最高准许收入
    r = r_f + delta
    P_allow = r * RAB
    T_tax = tax_rate * (C_op + P_allow)
    R_max = C_op + P_allow + T_tax

    # 3. 价值调整定价
    if n >= 2 and score.size:
        w_ent = entropy_weight(score)
        w = alpha * w_ahp + (1 - alpha) * w_ent
        w = w / w.sum()
        s_norm = (score - score.min(axis=0)) / (score.max(axis=0) - score.min(axis=0) + 1e-9)
        theta = (s_norm * w).sum(axis=1)
        theta = theta / theta.mean() if theta.mean() != 0 else theta
    else:
        w = w_ahp
        s_norm = np.zeros_like(score)
        theta = np.ones(n)
    p_up = base_price * theta
    revenue_cap = float((p_up * q_expect).sum())
    ok = bool(revenue_cap <= R_max)

    # 4. 阶梯累进计费
    tiers = p.get("tiers", {"edges": [10, 50, 1000], "prices": [1.2, 0.9, 0.6]})
    edges = tiers["edges"]
    prices = tiers["prices"]

    def tiered_fee(x):
        fee, prev = 0.0, 0.0
        for e, pr in zip(edges, prices):
            if x > prev:
                fee += (min(x, e) - prev) * pr
                prev = e
            else:
                break
        return fee

    xmax = edges[-1] if edges else 100
    xs = np.linspace(0, xmax, 60)
    curve = [{"x": round(float(x), 2), "y": round(float(tiered_fee(x)), 2)} for x in xs]

    # 5. 动态调价
    eps = float(p.get("elasticity", -0.8))
    dpc = float(p.get("price_change", -0.05))
    base_p = float(base_price[0]) if n else 1.0
    q0 = float(q_expect[0]) if n else 100.0
    dq = eps * dpc
    rev0 = base_p * q0
    rev1 = base_p * (1 + dpc) * q0 * (1 + dq)

    # 6. Shapley 收益分配
    parties = p.get("parties", [])
    m = len(parties)
    contrib = [float(x["contrib"]) for x in parties]
    profit_total = float(p.get("profit_total", 500))

    def V(S):
        if len(S) == 0:
            return 0.0
        base = sum(contrib[i] for i in S) * profit_total
        loss = 0.6 + 0.4 * len(S) / m if m else 1.0
        return base * loss

    share = shapley(m, V) if m else []
    tot = sum(share) if share else 1.0
    share = [x / tot * profit_total for x in share]

    # 7. 敏感性
    sens = []
    for d in np.linspace(0, 0.06, 13):
        sens.append({"delta": round(float(d), 4),
                     "R_max": round(float(C_op + (r_f + d) * RAB * (1 + tax_rate) + tax_rate * C_op), 2)})

    return {
        "names": names,
        "dims": DIMS,
        "cost": {
            "C_op": round(C_op, 2),
            "alloc_shapley": [round(float(x), 2) for x in alloc_shapley],
            "alloc_equal": [round(float(x), 2) for x in alloc_equal],
            "score": score.tolist(),
            "s_norm": [[round(float(v), 3) for v in row] for row in s_norm.tolist()],
        },
        "revenue": {
            "r": round(r, 4), "P_allow": round(P_allow, 2),
            "T_tax": round(T_tax, 2), "R_max": round(R_max, 2),
        },
        "value": {
            "w": [round(float(x), 4) for x in w],
            "w_ahp": [round(float(x), 4) for x in w_ahp],
            "theta": [round(float(x), 3) for x in theta],
            "p_up": [round(float(x), 3) for x in p_up],
            "revenue_cap": round(revenue_cap, 2),
            "ok": ok,
        },
        "tier": {"edges": edges, "prices": prices, "curve": curve},
        "adjust": {
            "eps": eps, "dp": round(dpc, 4), "dq": round(dq, 4),
            "rev0": round(rev0, 2), "rev1": round(rev1, 2),
        },
        "distribution": {
            "parties": [x["name"] for x in parties],
            "share": [round(float(x), 2) for x in share],
            "profit_total": profit_total,
        },
        "sens": sens,
    }


# ================= V3.18 新增：数据资产价值评估（成本法 / 收益法 / 市场法） =================
def value_three_methods(p):
    v = (p or {}).get("valuation", {}) or {}
    rc = max(0.0, float(v.get("resetCost", 0) or 0))
    nr = min(1.0, max(0.0, float(v.get("newRate", 0.7) if v.get("newRate") is not None else 0.7)))
    cost_val = rc * nr                                   # 成本法：重置成本 × 成新率
    a = max(0.0, float(v.get("annualIncome", 0) or 0))
    dr = max(0.0, float(v.get("discountRate", 0) or 0))
    n = max(1, int(round(float(v.get("years", 5) or 5))))
    g = float(v.get("growth", 0) or 0)
    inc_val = 0.0
    detail = []
    for t in range(1, n + 1):
        cf = a * ((1 + g) ** (t - 1))
        pv = cf / ((1 + dr) ** t)
        inc_val += pv
        detail.append({"t": t, "cf": round(cf, 2), "pv": round(pv, 2)})
    up = max(0.0, float(v.get("unitPrice", 0) or 0))
    q = max(0.0, float(v.get("quantity", 0) or 0))
    k = float(v.get("adjust", 1) or 1) or 1.0
    mkt_val = up * q * k                                 # 市场法：可比单价 × 数量 × 调整系数
    w1 = max(0.0, float(v.get("wCost", 0) or 0))
    w2 = max(0.0, float(v.get("wIncome", 0) or 0))
    w3 = max(0.0, float(v.get("wMarket", 0) or 0))
    ws = w1 + w2 + w3
    if ws <= 0:
        w1, w2, w3 = 0.3, 0.4, 0.3
    else:
        w1, w2, w3 = w1 / ws, w2 / ws, w3 / ws
    combined = w1 * cost_val + w2 * inc_val + w3 * mkt_val
    vals = [x for x in (cost_val, inc_val, mkt_val) if x > 0]
    return {"costVal": round(cost_val, 2), "incVal": round(inc_val, 2), "mktVal": round(mkt_val, 2),
            "combined": round(combined, 2), "weights": [round(w1, 3), round(w2, 3), round(w3, 3)],
            "range": [round(min(vals), 2) if vals else 0, round(max(vals), 2) if vals else 0],
            "schedule": detail}


# ================= V3.18 新增：数据资产质押融资测算 =================
def pledge_finance(p):
    q = (p or {}).get("pledge", {}) or {}
    v0 = max(0.0, float(q.get("value", 0) or 0))
    ratio = min(1.0, max(0.0, float(q.get("pledgeRatio", 0.6) if q.get("pledgeRatio") is not None else 0.6)))
    years = max(0.5, float(q.get("years", 1) or 1))
    rate = max(0.0, float(q.get("rate", 0.05) if q.get("rate") is not None else 0.05))
    cov = max(1.0, float(q.get("covReq", 1.5) if q.get("covReq") is not None else 1.5))
    warn = max(1.0, float(q.get("warn", 1.2) if q.get("warn") is not None else 1.2))
    s1 = min(1.0, max(0.0, float(q.get("stress1", 0.2) if q.get("stress1") is not None else 0.2)))
    s2 = min(1.0, max(0.0, float(q.get("stress2", 0.35) if q.get("stress2") is not None else 0.35)))
    pledgeable = v0 * ratio
    by_ratio = pledgeable
    by_cov = (v0 / cov) if cov > 0 else pledgeable
    loan = min(by_ratio, by_cov)                         # 审慎：质押率与覆盖率约束取小
    coverage = (v0 / loan) if loan > 0 else 0.0
    stress = []
    for st in (0.0, s1, s2):
        val = v0 * (1 - st)
        c = (val / loan) if loan > 0 else 0.0
        stress.append({"drop": round(st * 100, 1), "value": round(val, 2), "coverage": round(c, 2),
                       "pass": bool(loan > 0 and c >= cov), "breachWarn": bool(loan > 0 and c < warn)})
    return {"value": round(v0, 2), "pledgeable": round(pledgeable, 2), "byRatio": round(by_ratio, 2),
            "byCoverage": round(by_cov, 2), "loan": round(loan, 2), "coverage": round(coverage, 2),
            "covReq": cov, "warn": warn, "interest": round(loan * rate * years, 2),
            "warnValue": round(loan * warn, 2), "headroom": round(v0 - loan * cov, 2), "stress": stress}
