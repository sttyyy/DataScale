"""Chart contracts preserve source values and original plotting functions."""


def build(module, inputs, output):
    charts = []

    def add(cid, kind, title, labels=None, series=None, unit='', payload=None):
        charts.append({'chart_id':cid,'type':kind,'title':title,'labels':labels or [],'series':series or [],
                       'unit':unit,'axes':{'x':'类别/期次','y':unit},'payload':payload})

    def bar(cid, title, labels, series, unit='万元'):
        add(cid,'bar',title,labels,[{'label':k,'data':v} for k,v in series],unit)

    if module in ('pricing', 'sandbox'):
        d = output if module == 'pricing' else output['data']
        p = inputs['params'] if module == 'pricing' else output['params']
        if module == 'pricing':
            bar('chartCost','成本分摊对比',d['names'],[('均分',d['cost']['alloc_equal']),('Shapley',d['cost']['alloc_shapley'])])
            add('chartRadar','radar','价值维度雷达',d['dims'],[{'label':n,'data':d['cost']['s_norm'][i]} for i,n in enumerate(d['names'])],'归一化评分')
            add('chartTier','line','阶梯累进计费',[x['x'] for x in d['tier']['curve']],[{'label':'费用','data':[x['y'] for x in d['tier']['curve']]}],'万元')
            add('chartPie','pie','Shapley收益分配',d['distribution']['parties'],[{'label':'收益','data':d['distribution']['share']}],'万元')
            vc = [r['var_cost'] for r in p['products']]
            add('chartStack','stack','成本结构',d['names'],[{'label':'变动成本','data':vc},
                {'label':'分摊共用成本','data':[max(0,v-vc[i]) for i,v in enumerate(d['cost']['alloc_shapley'])]}],'万元')
        add('chartSens' if module=='pricing' else 'chartSand','line','风险补偿敏感性',
            [f"{x['delta']*100:.0f}%" for x in d['sens']],[{'label':'R_max','data':[x['R_max'] for x in d['sens']]}],'万元')
        if module=='sandbox':
            bar('chartSandBar','沙盘产品上限价',d['names'],[('上限价',d['value']['p_up'])],'元/条')
            rows=output['forecast']
            labels=['当前']+[f"第{x['year']}年" for x in rows]
            bar('chartForecast','多期收入预测',labels,[('预测收入',[d['value']['revenue_cap']]+[x['rev'] for x in rows]),('R_max',[d['revenue']['R_max']]*len(labels))])
    elif module=='dashboard':
        m=output['metrics']
        add('dsRadar','radar','六维分析指数',[r['label'] for r in m['radar']],[{'label':'指数','data':[r['value'] for r in m['radar']]}],'指数（分析定位）')
        raw=m['raw']
        add('dsStack','stack','准许收入结构',['收入组成'],[{'label':k,'data':[raw[k]]} for k in ('C_op','P_allow','T_tax')],'万元')
        add('dsTornado','tornado','±20%扰动',unit='%',payload=output['tornado'])
        add('chartTornado','tornado','工作台敏感性',unit='%',payload=output['tornado'])
        add('dsLine','line','大屏多期收入',['当前']+[f"第{x['year']}年" for x in output['forecast']],
            [{'label':'收入','data':[raw['Rcap']]+[x['rev'] for x in output['forecast']]}],'万元')
        bar('dsCompare','政策三档对比',[r['nm'] for r in output['comparison']],
            [('R_max',[r['Rmax'] for r in output['comparison']]),('组合收入',[r['Rcap'] for r in output['comparison']])])
    elif module=='scan':
        add('chartScan','heat','δ × α扫描',unit='组合收入/贴合度',payload=output['grid'])
    elif module=='benchmark':
        rows=output['rows']
        bar('chartBench','行业基准对照',[r['name'] for r in rows],[('当前基准价',[r['current'] for r in rows]),('行业基准',[r['reference'] for r in rows])],'元/条')
    elif module=='tests':
        if output['fm']:
            add('chartFmSeries','fm_series','逐期系数',unit='系数',payload=output['fm'])
            add('chartFmBar','fm_bar','平均定价效应与显著性',unit='系数 / 95% CI',payload=output['fm'])
    elif module=='asset':
        rows=output['schedule']
        if rows:
            bar('chartAsset','摊销与账面价值',[f"第{x['year']}年" for x in rows],
                [('摊销',[x['amort'] for x in rows]),('账面价值',[x['nbv'] for x in rows])])
    elif module=='valuation':
        bar('chartVal','三法估值与综合评估值',['成本法','收益法','市场法','综合值'],
            [('价值',[output[k] for k in ('costVal','incVal','mktVal','combined')])])
    elif module=='finance':
        bar('chartPledge','质押融资测算',['评估价值','可质押价值','可融资额','预警线'],
            [('金额',[output[k] for k in ('value','pledgeable','loan','warnValue')])])
    return charts
