#!/bin/sh
# 可重复验证脚本（task 39）：从零安装 → 可重复验证。
# npm run verify 内部已有：主路径 → 测试 → 依据表 → 导出包关键文件校验。
# 本脚本在其外层补一个 npm install，保证「安装 → 使用 → 验证」全链可重复。
set -eu
cd "$(dirname "$0")/.."
echo "[verify.sh] 1/2 安装依赖"
npm install --no-audit --no-fund
echo "[verify.sh] 2/2 可重复验证（主路径 + 测试 + 导出包 + 依据表）"
npm run verify
echo "[verify.sh] 全链验证通过"
