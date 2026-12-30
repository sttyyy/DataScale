#!/usr/bin/env bash
# 公共数据资源授权运营 · 智能定价平台 —— 一键启动
set -eu
cd "$(dirname "$0")"
if [ -x .venv-crewai/bin/python ]; then
  exec .venv-crewai/bin/python start_platform.py "$@"
elif command -v python3 >/dev/null 2>&1; then
  exec python3 start_platform.py "$@"
elif command -v python >/dev/null 2>&1; then
  exec python start_platform.py "$@"
else
  echo "当前依赖需要 Python 3.12–3.13，请安装后重新启动。" >&2
  exit 1
fi
