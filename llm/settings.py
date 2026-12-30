"""Non-secret configuration and Windows user-bound encrypted credentials."""
import ctypes
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


class Blob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_ulong), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def unprotect(raw):
    if os.name != 'nt':
        raise RuntimeError('Use DATASCALE_LLM_API_KEY on this operating system')
    buffer = ctypes.create_string_buffer(raw)
    source = Blob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
    target = Blob()
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(source), None, None, None, None, 0, ctypes.byref(target)):
        raise RuntimeError('无法解密模型凭据，请使用保存凭据的 Windows 账号')
    try:
        return ctypes.string_at(target.data, target.size).decode('utf-8')
    finally:
        ctypes.windll.kernel32.LocalFree(target.data)


def settings():
    path = ROOT / 'instance/llm.json'
    data = json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else {}
    data.setdefault('base_url', 'https://dashscope.aliyuncs.com/compatible-mode/v1')
    data.setdefault('model', 'qwen-plus')
    data.setdefault('request_timeout', 60)
    data.setdefault('input_price_per_million', 0.8)
    data.setdefault('output_price_per_million', 2.0)
    data.setdefault('price_version', 'illustrative-CNY-configure-before-production')
    data['base_url'] = os.environ.get('DATASCALE_LLM_BASE_URL', data['base_url']).rstrip('/')
    data['model'] = os.environ.get('DATASCALE_LLM_MODEL', data['model'])
    parsed = urlsplit(data['base_url'])
    allowed = parsed.hostname == 'dashscope.aliyuncs.com' or bool(parsed.hostname and parsed.hostname.endswith('.cn-beijing.maas.aliyuncs.com'))
    if parsed.scheme != 'https' or not allowed or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise RuntimeError('仅允许配置国内百炼官方 HTTPS 接口')
    return data


def api_key():
    value = os.environ.get('DATASCALE_LLM_API_KEY', '')
    if value:
        return value
    path = ROOT / 'instance/qwen-api-key.dpapi'
    return unprotect(path.read_bytes()) if path.exists() else ''


def status():
    config = settings()
    try:
        ready = bool(api_key())
    except Exception:
        ready = False
    return {'available': ready, 'configured': ready, 'provider': '阿里云百炼',
            'model': config['model'], 'local_only': False, 'verified': config.get('verified', False),
            'message': '服务端凭据已配置；连通性以实际调用为准' if ready else '在线模型未配置服务端凭据',
            'sending_scope': '本项目必要的脱敏段落发送到国内百炼接口',
            'price_version': config['price_version']}
