"""Versioned deterministic calculation boundary shared by manual UI and CrewAI Flow."""
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import threading

from jsonschema import Draft202012Validator
from pricing_engine import value_three_methods, pledge_finance

ROOT = Path(__file__).resolve().parents[1]
SLOTS = threading.BoundedSemaphore(2)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def file_hash(name):
    return hashlib.sha256((ROOT / name).read_bytes()).hexdigest()[:16]


JS_VERSION = 'V3.18-js-' + file_hash('static/engine.js')
PY_VERSION = 'V3.18-python-' + file_hash('pricing_engine.py')
ADAPTER_VERSION = 'analysis-v1-' + file_hash('services/js_worker.js') + '-' + file_hash('static/analysis_metrics.js')
ALGORITHMS = {
    name: {'runtime': 'node', 'version': JS_VERSION, 'adapter': ADAPTER_VERSION}
    for name in ('compute_pricing', 'compute_distribution', 'build_distribution_metrics', 'compute_asset', 'run_model_tests',
                 'scan_scenarios', 'run_policy_scenarios', 'build_dashboard_metrics')
}
ALGORITHMS.update({name: {'runtime': 'python', 'version': PY_VERSION, 'adapter': 'confirmed-valuation-v1'}
                   for name in ('compute_valuation', 'compute_finance')})
ALGORITHMS.update({name:{'runtime':'python','version':'analysis-v1-'+file_hash('services/analysis.py')}
                   for name in ('compare_benchmark','compare_results')})
CHART_VERSION='charts-v1-'+file_hash('services/chart_artifacts.py')
for spec in ALGORITHMS.values():
    spec['chart_adapter']=CHART_VERSION


class CalculationError(ValueError):
    pass


def finite_json(value, depth=0):
    if depth > 12:
        raise CalculationError('参数嵌套过深')
    if isinstance(value, float) and not math.isfinite(value):
        raise CalculationError('参数必须为有限数值')
    if isinstance(value, (float, int)) and not isinstance(value, bool) and abs(value) > 1e12:
        raise CalculationError('数值超出计算范围')
    if isinstance(value, dict):
        if len(value) > 100:
            raise CalculationError('对象字段过多')
        for key, item in value.items():
            if not isinstance(key, str) or len(key) > 200:
                raise CalculationError('字段名称无效')
            finite_json(item, depth + 1)
    elif isinstance(value, list):
        if len(value) > 10000:
            raise CalculationError('数据最多10000条')
        for item in value:
            finite_json(item, depth + 1)
    elif isinstance(value, str) and len(value) > 2000:
        raise CalculationError('文本字段过长')


NUM = {'type': 'number', 'minimum': 0, 'maximum': 1e9}
RATIO = {'type': 'number', 'minimum': 0, 'maximum': 1}


def obj(properties, required=None):
    return {'type': 'object', 'properties': properties, 'required': list(properties) if required is None else required,
            'additionalProperties': False}


def arr(items, lo=1, hi=10):
    return {'type': 'array', 'items': items, 'minItems': lo, 'maxItems': hi}


TEXT = {'type': 'string', 'minLength': 1, 'maxLength': 200}
PRICING = obj({
    'products': arr(obj({'name': TEXT, 'var_cost': NUM, 'base_price': NUM, 'q_expect': NUM,
                        'score': arr({'type': 'number', 'minimum': 1, 'maximum': 5}, 5, 5)})),
    'parties': arr(obj({'name': TEXT, 'contrib': RATIO, 'layer': TEXT}, ['name', 'contrib'])),
    'shared_cost': NUM, 'synergy': NUM, 'RAB': NUM, 'r_f': RATIO, 'delta': RATIO, 'tax_rate': RATIO,
    'w_ahp': arr(RATIO, 5, 5), 'alpha': RATIO, 'profit_total': NUM,
    'elasticity': {'type': 'number', 'minimum': -20, 'maximum': 20},
    'price_change': {'type': 'number', 'minimum': -0.99, 'maximum': 1},
    'tiers': obj({'edges': arr(NUM, 1, 12), 'prices': arr(NUM, 1, 12)}),
    'twoPart': obj({'fixed_fee':NUM,'free_quota':NUM}),
    'distributionAvailable': NUM,
    'serviceCoef': obj({'scen': {'type': 'number', 'minimum': 0, 'maximum': 10}, 'cplx': {'type': 'number', 'minimum': 0, 'maximum': 10}}),
}, ['products','parties','shared_cost','synergy','RAB','r_f','delta','tax_rate','w_ahp','alpha','profit_total','elasticity','price_change','tiers'])
FORECAST = obj({'qGrowth': {'type': 'number', 'minimum': -0.99, 'maximum': 1},
                'pGrowth': {'type': 'number', 'minimum': -0.99, 'maximum': 1}})
SCHEMAS = {
    'pricing': obj({'params': PRICING}),
    'sandbox': obj({'changes': obj({k: PRICING['properties'][k] for k in ('delta','alpha','r_f','price_change')}, []), 'forecast': FORECAST}),
    'scan': obj({'d0': RATIO, 'd1': RATIO, 'a0': RATIO, 'a1': RATIO, 'N': {'type':'integer','minimum':5,'maximum':60},
                 'target': {'enum':['rev','ratio']}}),
    'panel': obj({'rows': arr(obj({'period': TEXT, 'name': TEXT, 'price': {'type':'number','exclusiveMinimum':0,'maximum':1e9},
                                  's': arr({'type':'number','minimum':1,'maximum':5},5,5)}),8,10000),
                  'simulated': {'type':'boolean'}, 'unit': {'const':'元/条'}}),
    'benchmark': obj({'rows': arr(obj({'name':TEXT,'price':NUM}),1,200), 'unit': {'const':'元/条'}}),
    'asset': obj({'assetCost': obj({**{k:NUM for k in ('collect','store','govern','process','salePrice','totalUnits','firstUnits')},
                 'conditions':arr({'type':'boolean'},5,5),'researchShare':RATIO,'asInventory':{'type':'boolean'},
                 'years':{'type':'integer','minimum':1,'maximum':30},'method':{'enum':['sl','uop','ddb']},
                 'residualRate':{'type':'number','minimum':0,'maximum':0.9},
                 'unitsGrowth':{'type':'number','minimum':-0.99,'maximum':1},
                 'impairTest':obj({'fairValue':NUM,'disposalCost':NUM,'cashflows':arr(NUM,0,30),'rate':RATIO})},
                 ['collect','store','govern','process','conditions','researchShare','asInventory','years','method'])}),
    'comparison': obj({'result_ids':{**arr(TEXT,2,10),'uniqueItems':True}}),
}


def validate_package(group, data):
    if group not in SCHEMAS:
        raise CalculationError('分析参数组未注册')
    finite_json(data)
    errors = sorted(Draft202012Validator(SCHEMAS[group]).iter_errors(data), key=lambda e: str(e.path))
    if errors:
        path = '.'.join(map(str, errors[0].path)) or group
        raise CalculationError(f'{path}：{errors[0].message}')
    if group == 'pricing':
        p = data['params']
        if sum(p['w_ahp']) <= 0:
            raise CalculationError('权重之和必须大于0')
        edges, prices = p['tiers']['edges'], p['tiers']['prices']
        if len(edges) != len(prices) or edges[0] <= 0 or any(a >= b for a,b in zip(edges,edges[1:])):
            raise CalculationError('阶梯数量须一致且上界严格递增')
    if group == 'scan' and (data['d0'] > data['d1'] or data['a0'] > data['a1']):
        raise CalculationError('扫描起点不得超过终点')
    if group == 'benchmark' and len({r['name'] for r in data['rows']}) != len(data['rows']):
        raise CalculationError('基准产品名称不可重复')
    if group == 'panel':
        ids = [(r['period'], r['name']) for r in data['rows']]
        if len(ids) != len(set(ids)):
            raise CalculationError('面板期次与产品不可重复')


class CalculationService:
    def __init__(self, node=None, timeout=20):
        self.node = node or os.environ.get('DATASCALE_NODE') or shutil.which('node')
        self.timeout = timeout

    def execute(self, algorithm, inputs, check=None):
        if algorithm not in ALGORITHMS:
            raise CalculationError('未授权算法')
        finite_json(inputs)
        if check:
            check()
        if algorithm == 'compute_valuation':
            out = value_three_methods({'valuation': inputs['valuation']})
            usable = [out[k] for k,w in zip(('costVal','incVal','mktVal'),
                      (inputs['valuation']['wCost'],inputs['valuation']['wIncome'],inputs['valuation']['wMarket'])) if w > 0]
            out['range'] = [min(usable), max(usable)]
            return out
        if algorithm == 'compute_finance':
            return pledge_finance({'pledge': inputs['pledge']})
        if not self.node:
            raise CalculationError('未找到 Node.js；请安装或设置 DATASCALE_NODE，原浏览器探索入口仍可使用')
        if not SLOTS.acquire(timeout=1):
            raise CalculationError('计算工作进程繁忙，请稍后重试')
        try:
            # shell=False, fixed worker and modules; no model-provided executable, scripts or paths.
            flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
            with subprocess.Popen([self.node, '--max-old-space-size=256', str(ROOT/'services/js_worker.js')],
                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False,
                 creationflags=flags, cwd=ROOT) as process:
                import time
                deadline = time.monotonic() + self.timeout
                message = json.dumps({'algorithm':algorithm,'input':inputs},ensure_ascii=False,allow_nan=False).encode()
                first = True
                try:
                    while True:
                        if check:
                            check()
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise CalculationError('计算超时，工作进程已停止')
                        try:
                            stdout, _ = process.communicate(input=message if first else None, timeout=min(0.25,remaining))
                            break
                        except subprocess.TimeoutExpired:
                            first = False
                    if len(stdout) > 16*1024*1024:
                        raise CalculationError('计算输出超过上限')
                    result = json.loads(stdout)
                    if process.returncode or not result.get('ok'):
                        raise CalculationError('原算法计算失败：' + str(result.get('error','WORKER_FAILED')))
                    finite_json(result['output'])
                    return result['output']
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.communicate()
        except (OSError, json.JSONDecodeError) as exc:
            raise CalculationError('Node工作进程不可用或未返回有效JSON') from exc
        finally:
            SLOTS.release()
