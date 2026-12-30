# -*- coding: utf-8 -*-
"""公共数据资源授权运营 · 智能定价平台 —— Flask 后端"""
from flask import Flask, render_template, request, jsonify
from pricing_engine import compute_all, default_params, DIMS, value_three_methods, pledge_finance
import math
import os
from services.workflow import init as init_workflow

app = Flask(__name__)
init_workflow(app)


def validate_simulation(payload):
    """Bound legacy simulation requests without changing accepted-input formulas."""
    if not isinstance(payload, dict):
        raise ValueError('请求必须为 JSON 对象')
    def walk(value, depth=0):
        if depth > 8:
            raise ValueError('参数嵌套过深')
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if not math.isfinite(value) or abs(value) > 1e12:
                raise ValueError('数值须有限且在合理范围内')
        elif isinstance(value, list):
            if len(value) > 1000:
                raise ValueError('数组过长')
            for item in value:
                walk(item, depth + 1)
        elif isinstance(value, dict):
            for item in value.values():
                walk(item, depth + 1)
    walk(payload)
    def finite(value, low=0, high=1e9):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
            raise ValueError('参数须为范围内的有限数值')
    for key in ('shared_cost', 'synergy', 'RAB', 'r_f', 'delta', 'tax_rate', 'alpha', 'elasticity', 'price_change', 'profit_total'):
        if key in payload:
            bounds = (-20, 20) if key == 'elasticity' else ((-0.99, 1) if key == 'price_change' else ((0,1) if key in ('r_f','delta','tax_rate','alpha') else (0,1e9)))
            finite(payload[key], *bounds)
    for key in ('products', 'parties'):
        if key in payload and (not isinstance(payload[key], list) or len(payload[key]) > 10):
            raise ValueError('精确 Shapley 原型最多支持10个产品或参与方')
    for product in payload.get('products', []):
        if not isinstance(product, dict) or not isinstance(product.get('name'), str) or len(product['name']) > 200:
            raise ValueError('产品名称或结构无效')
        for key in ('var_cost','base_price','q_expect'):
            finite(product.get(key,0))
        score = product.get('score')
        if not isinstance(score,list) or len(score) != 5:
            raise ValueError('产品评分必须包含五个维度')
        for value in score:
            finite(value,1,5)
    for party in payload.get('parties', []):
        if not isinstance(party,dict) or not isinstance(party.get('name'),str):
            raise ValueError('参与方结构无效')
        finite(party.get('contrib',0),0,1)
    if 'w_ahp' in payload:
        weights=payload['w_ahp']
        if not isinstance(weights,list) or len(weights)!=5:
            raise ValueError('AHP 权重需有五项')
        for weight in weights:
            finite(weight,0,1)
        if sum(weights)<=0:
            raise ValueError('权重之和必须大于0')
    if 'tiers' in payload:
        tiers=payload['tiers']
        if not isinstance(tiers,dict) or not isinstance(tiers.get('edges'),list) or not isinstance(tiers.get('prices'),list):
            raise ValueError('阶梯参数结构无效')
        if not 1<=len(tiers['edges'])<=12 or len(tiers['edges'])!=len(tiers['prices']):
            raise ValueError('阶梯数量需匹配且最多12级')
        for value in tiers['edges']+tiers['prices']:
            finite(value)
        if tiers['edges'][0]<=0 or any(a>=b for a,b in zip(tiers['edges'],tiers['edges'][1:])):
            raise ValueError('阶梯上界须为正且严格递增')
    for group in ('valuation', 'pledge'):
        values = payload.get(group, {})
        if not isinstance(values, dict):
            raise ValueError('参数组必须为对象')
        for key, value in values.items():
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError('计算参数必须为数值')
            if key != 'growth' and value < 0:
                raise ValueError('数量、成本、金额、权重和期限不可为负')
            if key in ('newRate', 'discountRate', 'pledgeRatio', 'rate', 'stress1', 'stress2') and value > 1:
                raise ValueError('比例参数应在0至1范围')
            if key == 'growth' and not -0.99 <= value <= 1:
                raise ValueError('增长率超出范围')
            if key == 'years' and not 0.5 <= value <= 30:
                raise ValueError('期限应在0.5至30年范围')


@app.after_request
def response_headers(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'SAMEORIGIN'
    if request.path.startswith('/api/'):
        response.headers['Cache-Control'] = 'no-store'
    return response


@app.errorhandler(413)
def too_large(_):
    return jsonify(code='FILE_LIMIT', error='请求超过21MB；每份材料最多20MB'), 413


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/health")
def health():
    return jsonify(status="ok", service="public-data-pricing-platform")


@app.route("/api/defaults")
def defaults():
    d = default_params()
    d["dims"] = DIMS
    return jsonify(d)


@app.route("/api/compute", methods=["POST"])
def compute():
    payload = request.get_json(force=True, silent=True) or {}
    try:
        validate_simulation(payload)
        return jsonify(compute_all(payload))
    except Exception as e:  # noqa
        return jsonify(error=str(e)), 400


@app.route("/api/valuation", methods=["POST"])
def valuation():
    """数据资产价值评估：成本法 / 收益法 / 市场法"""
    payload = request.get_json(force=True, silent=True) or {}
    try:
        validate_simulation(payload)
        return jsonify(value_three_methods(payload))
    except Exception as e:  # noqa
        return jsonify(error=str(e)), 400


@app.route("/api/pledge", methods=["POST"])
def pledge():
    """数据资产质押融资测算：可质押价值、可融资金额、覆盖率与压力情景"""
    payload = request.get_json(force=True, silent=True) or {}
    try:
        validate_simulation(payload)
        return jsonify(pledge_finance(payload))
    except Exception as e:  # noqa
        return jsonify(error=str(e)), 400


if __name__ == "__main__":
    app.run(host=os.environ.get('DATASCALE_HOST', '127.0.0.1'), port=int(os.environ.get('DATASCALE_PORT', '5000')), debug=False)
