"""Prepare the local environment and start DataScale using only the standard library."""
import argparse
import json
import os
from pathlib import Path
import socket
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser


ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:5000"
VENV = ROOT / ".venv-crewai"
VENV_PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
PORTABLE_PYTHON = ROOT / "runtime" / ("python.exe" if os.name == "nt" else "bin/python")
PYTHON = PORTABLE_PYTHON if PORTABLE_PYTHON.is_file() else VENV_PYTHON


def run_command(args):
    subprocess.run(args, cwd=ROOT, check=True)


def prepare_environment():
    for name in ("app.py", "pricing_engine.py", "requirements.txt"):
        if not (ROOT / name).is_file():
            raise RuntimeError(f"缺少项目文件：{name}。请完整解压平台文件。")
    if PORTABLE_PYTHON.is_file():
        print("[1/3] 使用交付包内置 Python 运行时", flush=True)
    elif not VENV_PYTHON.is_file():
        if not (3, 12) <= sys.version_info[:2] < (3, 14):
            raise RuntimeError("当前锁定依赖需要 Python 3.12–3.13；推荐3.12。请使用兼容Python创建 .venv-crewai。")
        print("[1/3] 创建项目独立 Python 环境……", flush=True)
        run_command([sys.executable, "-m", "venv", str(VENV)])
    else:
        print("[1/3] 使用项目独立 Python 环境", flush=True)

    # Check both imports and the minimum versions declared in requirements.txt.
    check = (
        "import flask, numpy, pypdf, crewai, openai, jsonschema; from importlib.metadata import version; "
        "assert tuple(map(int, version('flask').split('.')[:2])) >= (3, 0); "
        "assert tuple(map(int, version('numpy').split('.')[:2])) >= (1, 24); "
        "assert version('crewai') == '1.15.26'"
    )
    result = subprocess.run([str(PYTHON), "-c", check], cwd=ROOT, capture_output=True)
    if result.returncode and PORTABLE_PYTHON.is_file():
        raise RuntimeError(
            "交付包内置 Python 运行时不完整。请重新完整解压 ZIP，确保 runtime 文件夹与启动_Windows.bat 位于同一目录。"
        )
    if result.returncode:
        print("[2/3] 安装缺少的依赖（首次启动需要联网）……", flush=True)
        pip_check = subprocess.run(
            [str(PYTHON), "-m", "pip", "--version"], capture_output=True
        )
        if pip_check.returncode:
            run_command([str(PYTHON), "-m", "ensurepip", "--upgrade"])
        try:
            run_command([
                str(PYTHON), "-m", "pip", "install", "--disable-pip-version-check",
                "--timeout", "30", "--retries", "2", "-r", str(ROOT / "requirements.txt"),
            ])
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(
                "依赖安装失败。请查看上方 pip 错误，检查网络或软件源配置后重试。"
                "也可以打开“离线单文件版”中的 HTML 使用本地测算。"
            ) from exc
        run_command([str(PYTHON), "-c", check])
    else:
        print("[2/3] 依赖已就绪，跳过安装", flush=True)
    bundled_node = ROOT / 'runtime' / ('node.exe' if os.name == 'nt' else 'bin/node')
    node = os.environ.get('DATASCALE_NODE') or (str(bundled_node) if bundled_node.is_file() else shutil.which('node'))
    if node:
        os.environ["DATASCALE_NODE"] = node
        check = subprocess.run([node, '--version'], capture_output=True, text=True)
        if check.returncode:
            raise RuntimeError('Node.js无法运行，请检查DATASCALE_NODE配置。')
        print('项目分析 Node.js 运行时：' + check.stdout.strip(), flush=True)
    else:
        print('未检测到Node.js：项目公共定价、扫描和统计工具待配置运行时；原浏览器探索与Python融资测算仍可使用。', flush=True)


def check_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("0.0.0.0", 5000))
        except OSError as exc:
            raise RuntimeError(
                f"5000 端口不可用或已被占用。如果平台已经启动，请访问 {URL}；"
                "否则请关闭占用端口的程序后重试。"
            ) from exc


def start_server(open_browser):
    print(f"[3/3] 启动平台：{URL}", flush=True)
    print("服务启动后自动打开浏览器；关闭本窗口或按 Ctrl+C 停止服务。", flush=True)
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
    process = subprocess.Popen([str(PYTHON), str(ROOT / "app.py")], cwd=ROOT, env=env)
    try:
        deadline = time.monotonic() + 120
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"服务提前退出（退出码 {process.returncode}），请查看上方错误。")
            try:
                with opener.open(URL + "/api/health", timeout=1) as response:
                    health = json.load(response)
                if health.get("status") == "ok" and health.get("service") == "public-data-pricing-platform":
                    print(f"平台已就绪：{URL}", flush=True)
                    if open_browser:
                        try:
                            webbrowser.open(URL)
                        except webbrowser.Error:
                            print("无法自动打开浏览器，请手动访问上方地址。", flush=True)
                    break
            except (urllib.error.URLError, TimeoutError, ValueError):
                pass
            time.sleep(0.25)
        else:
            raise RuntimeError("服务未能在 120 秒内就绪，请查看上方启动日志。")
        code = process.wait()
        if code:
            raise RuntimeError(f"服务异常退出（退出码 {code}）。")
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def main():
    parser = argparse.ArgumentParser(description="数衡 DataScale 一键启动")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    parser.add_argument("--check", action="store_true", help="仅检查并准备运行环境")
    args = parser.parse_args()
    try:
        print("数衡 DataScale V3.18", flush=True)
        if not args.check:
            check_port()
        prepare_environment()
        if args.check:
            print("运行环境检查通过。", flush=True)
        else:
            start_server(not args.no_browser)
        return 0
    except KeyboardInterrupt:
        print("\n已停止。", flush=True)
        return 0
    except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"\n启动失败：{exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
