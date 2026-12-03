#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for port in 47831 47832; do
 if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
   echo "端口 $port 已有进程占用。本脚本不会停止它；请确认已有 1Paper 服务或退出后重试。" >&2; exit 1
 fi
done
source "$ROOT/scripts/rust-toolchain.sh"
resolve_cargo "$ROOT"
if [[ ! -d "$ROOT/web/node_modules" ]]; then npm --prefix "$ROOT/web" ci; fi
npm --prefix "$ROOT/web" run build
"$CARGO" build --locked --manifest-path "$ROOT/core/Cargo.toml"
cd "$ROOT/core"
"$ROOT/core/target/debug/cpaper-core" & CORE_PID=$!
cleanup(){ kill "$CORE_PID" 2>/dev/null || true; [[ -z "${WEB_PID:-}" ]] || kill "$WEB_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
npm --prefix "$ROOT/web" run dev & WEB_PID=$!
echo '1Paper 本地预览：http://127.0.0.1:47832 ；按 Ctrl+C 退出本脚本启动的服务。'
wait "$WEB_PID"
