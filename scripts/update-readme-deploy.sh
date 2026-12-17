#!/usr/bin/env bash
# 更新 README 中 <!-- deploy:start --> ... <!-- deploy:end --> 之间的部署信息块
set -euo pipefail
README_PATH="${README_PATH:-README.md}"
DEPLOY_URL="${DEPLOY_URL:?DEPLOY_URL required}"
SERVICE_NAME="${SERVICE_NAME:?SERVICE_NAME required}"
COMMIT_SHA="${COMMIT_SHA:?COMMIT_SHA required}"
RUN_URL="${RUN_URL:-}"
DEPLOYED_AT="${DEPLOYED_AT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
export DEPLOYED_AT
HEALTH_STATUS="${HEALTH_STATUS:-}"
READY_STATUS="${READY_STATUS:-}"
DEPLOY_STATUS="${DEPLOY_STATUS:-}"
PLATFORM="${PLATFORM:-kubernetes}"

python3 - "$README_PATH" <<'PY'
import os, re, sys

path = sys.argv[1]
env = os.environ
block = "\n".join(
    [
        "<!-- deploy:start -->",
        "## 部署信息",
        "",
        "| 项 | 值 |",
        "| --- | --- |",
        f"| 线上地址 | {env['DEPLOY_URL']} |",
        f"| 服务 | {env['SERVICE_NAME']} |",
        f"| 平台 | {env.get('PLATFORM') or '-'} |",
        f"| 版本 | `{env['COMMIT_SHA']}` |",
        f"| 部署时间 | {env.get('DEPLOYED_AT') or '-'} |",
        f"| 部署状态 | {env.get('DEPLOY_STATUS') or '-'} |",
        f"| 健康检查 | {env.get('HEALTH_STATUS') or '-'} |",
        f"| 就绪检查 | {env.get('READY_STATUS') or '-'} |",
        f"| CI Run | {env.get('RUN_URL') or '-'} |",
        "<!-- deploy:end -->",
    ]
)
text = open(path, encoding="utf-8").read()
new, n = re.subn(r"<!-- deploy:start -->.*?<!-- deploy:end -->", block, text, count=1, flags=re.S)
if n == 0:
    sys.exit("deploy block markers not found in README")
if new != text:
    open(path, "w", encoding="utf-8").write(new)
    print("README deploy block updated")
else:
    print("README deploy block unchanged")
PY
