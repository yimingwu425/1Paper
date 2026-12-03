#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if lsof -nP -iTCP:47831 -sTCP:LISTEN >/dev/null 2>&1; then
 echo '47831 已有服务。请先确认并退出已有 1Paper 核心；本脚本不终止已有进程。' >&2; exit 1
fi
source "$ROOT/scripts/rust-toolchain.sh"
resolve_cargo "$ROOT"
[[ -d "$ROOT/web/node_modules" ]] || npm --prefix "$ROOT/web" ci
npm --prefix "$ROOT/web" run build
"$CARGO" build --locked --manifest-path "$ROOT/core/Cargo.toml"
"$CARGO" build --locked --manifest-path "$ROOT/desktop/Cargo.toml"
bash "$ROOT/scripts/assemble-desktop.sh"
export CPAPER_WEB_DIR="$ROOT/web/dist"
"$ROOT/core/target/debug/cpaper-core" & CORE_PID=$!
cleanup(){ kill "$CORE_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
for attempt in {1..40}; do
 if curl -fsS http://127.0.0.1:47831/api/health >/dev/null; then break; fi
 kill -0 "$CORE_PID" 2>/dev/null || { echo '本地核心启动失败。' >&2; exit 1; }
 sleep .25
done
curl -fsS http://127.0.0.1:47831/api/health >/dev/null
"$ROOT/desktop/1Paper Preview.app/Contents/MacOS/cpaper-desktop"
