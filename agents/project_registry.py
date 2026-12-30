"""Versioned business skills and tools, enforced by the project runner."""
import json
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = 'project-registry-v2-investigation'
TOOLS = {
    'get_analysis_readiness': {'description': '检查所选模块的版本、确认与缺项', 'phase': 'observe'},
    'extract_parameter_candidates': {'description': '从明确原文生成带单位和引用的候选，等待人工确认', 'phase': 'candidates'},
    'run_analysis_modules': {'description': '通过共用应用服务调用原引擎并保存批次、结果和图表', 'phase': 'calculate'},
    'read_analysis_results': {'description': '读取当前批次的原结果与固定事实', 'phase': 'results'},
    'collaborate_specialists': {'description': '按职责运行专业角色，验证金额并保存交接与分歧', 'phase': 'collaborate'},
    'read_project_evidence': {'description': '按原文引用读取本项目证据，返回位置与截断状态', 'phase': 'investigate'},
    'search_project_rules': {'description': '读取版本化核验规则及适用范围', 'phase': 'investigate'},
    'read_saved_results': {'description': '读取本批次、当前角色范围内的固定结果事实', 'phase': 'investigate'},
    'read_verified_handoffs': {'description': '读取本运行已验证专业交接供独立复核', 'phase': 'investigate'},
}
ROLES = {
    'evidence': {'title': '材料与权益核验', 'duty': '主动查证本项目来源、授权、缺项与原文依据；不修改确认', 'modules': [], 'tools':['read_project_evidence','search_project_rules']},
    'pricing': {'title': '成本与定价分析', 'duty': '查证原成本、收入约束、收益分配与情景适用性', 'modules': ['pricing','dashboard','distribution','sandbox','scan','benchmark'], 'tools':['read_saved_results','read_project_evidence','search_project_rules']},
    'finance': {'title': '估值与融资分析', 'duty': '查证估值方法、参数依据与融资压力；不替代授信', 'modules': ['valuation','finance','comparison'], 'tools':['read_saved_results','read_project_evidence','search_project_rules']},
    'asset': {'title':'会计与入表分析','duty':'核对入表条件、摊销与减值依据；不自动入账','modules':['asset'], 'tools':['read_saved_results','read_project_evidence','search_project_rules']},
    'statistics': {'title':'统计与方法核验','duty':'核对统计样本、前提与方法局限，不将显著性当成因果证明','modules':['tests'], 'tools':['read_saved_results','search_project_rules']},
    'review': {'title': '独立结果复核', 'duty': '主动核对已验证交接、证据支持、金额来源与分歧；不代替人工批准', 'modules': None, 'tools':['read_verified_handoffs','read_saved_results','read_project_evidence','search_project_rules']},
}


def roles_for(modules):
    return [name for name, spec in ROLES.items()
            if name in ('evidence','review') or set(spec['modules'] or []).intersection(modules)]


def skills():
    result = []
    for file in sorted((ROOT/'skills').glob('*/skill.json')):
        item = json.loads(file.read_text(encoding='utf-8'))
        if not set(item['tools']).issubset(TOOLS):
            raise RuntimeError('Skill 引用了未注册工具')
        instructions = (file.parent / 'SKILL.md').read_text(encoding='utf-8')
        if not instructions.strip() or len(instructions)>12000:
            raise RuntimeError('Skill 流程说明为空或超过允许长度')
        item['instructions']=instructions
        item['content_hash']=hashlib.sha256(instructions.encode('utf-8')).hexdigest()
        result.append(item)
    return result


def public_registry():
    return {'version': VERSION, 'skills': skills(), 'tools': TOOLS, 'roles': ROLES}
