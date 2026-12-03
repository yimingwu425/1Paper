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

# Cargo discovers target configuration from its working directory, not
# --manifest-path. Let the same Cargo context resolve it for clean and build.
preview_build_bin() (
 set -euo pipefail
 local dir="$1" name="$2" profile="$3" target_dir="$4"
 [[ "$target_dir" = /* ]] || target_dir="$PWD/$target_dir"
 cd "$dir"
 local args=(--locked --offline --profile "$profile" --manifest-path "$dir/Cargo.toml" --target-dir "$target_dir")
 "$CARGO" clean "${args[@]}" -p "$name" >&2
 if [[ "$dir" = */desktop ]]; then args+=(--features custom-protocol); fi
 "$CARGO" build "${args[@]}" --bin "$name" --message-format=json-render-diagnostics |
  python3 -c '
import json, sys
paths = {m["executable"] for m in map(json.loads, sys.stdin)
         if m["reason"] == "compiler-artifact" and m["target"]["name"] == sys.argv[1]
         and "bin" in m["target"]["kind"] and m.get("executable")}
if len(paths) != 1:
    sys.exit(f"Expected one Cargo executable for {sys.argv[1]}, got {sorted(paths)}")
print(paths.pop())' "$name"
)
