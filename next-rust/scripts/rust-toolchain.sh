#!/usr/bin/env bash
# Source this file, then use resolve_cargo with the next-rust directory.
resolve_cargo() {
 local root="$1" toolchain
 local reference="${REFERENCE:-/Users/yimingwu/Documents/Codex/2026-11-09/task/local-v5/study-app-v2}"
 if CARGO="$(command -v cargo)"; then
   return
 fi
 for toolchain in "$root/.toolchain" "$root/../.toolchain" "$root/../../.toolchain" "$reference/.toolchain"; do
   if [[ -x "$toolchain/cargo/bin/cargo" ]]; then
     toolchain="$(cd "$toolchain" && pwd -P)"
     export CARGO_HOME="$toolchain/cargo" RUSTUP_HOME="$toolchain/rustup"
     export PATH="$CARGO_HOME/bin:$PATH"
     CARGO="$CARGO_HOME/bin/cargo"
     return
   fi
 done
 echo 'Rust toolchain not found on PATH or in .toolchain; install Rust separately.' >&2
 return 1
}
