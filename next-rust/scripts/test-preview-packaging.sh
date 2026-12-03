#!/usr/bin/env bash
# macOS integration regressions. The two-product fixture needs the sibling
# tools/package-macos-preview.sh, but no 1Question checkout or build products.
set -euo pipefail
P="$(cd "$(dirname "$0")/.." && pwd)"
PACKAGER="${1:-$P/../../tools/package-macos-preview.sh}"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
F="$T/work"; paper="$F/1Paper/next-rust"; question="$F/1Question"
mkdir -p "$F/tools" "$paper/desktop/bundle" "$paper/desktop/icons" "$paper/scripts" "$paper/web/public/icons" "$paper/web/dist"
cp "$PACKAGER" "$F/tools/package-macos-preview.sh"
cp "$P/scripts/app-icons.py" "$paper/scripts/"
cp -R "$P/desktop/icons/1paper" "$paper/desktop/icons/"
cp "$P/desktop/tauri.conf.json" "$paper/desktop/"
cp "$P/desktop/bundle/Info.plist" "$paper/desktop/bundle/"
cp "$P/web/index.html" "$paper/web/"
cp "$P/web/public/icons/1paper.svg" "$paper/web/public/icons/"
touch "$paper/desktop/icons/1paper/.DS_Store"
python3 "$paper/scripts/app-icons.py" --check
touch "$paper/desktop/icons/1paper/extra.png"
if python3 "$paper/scripts/app-icons.py" --check >"$T/icon.log" 2>&1; then exit 1; fi
grep -Fq 'AssertionError: Untracked icon assets' "$T/icon.log"
echo 'PASS icons: accepted .DS_Store and rejected extra.png'

export PRODUCT_PREBUILT_BIN_DIR="$F/bin" STUDY_PDFCRAFT_BIN="$F/pdf/pdfcraft-cli"
mkdir -p "$F/bin" "$F/pdf" "$question/desktop/icons/v2" "$question/web/dist" "$question/tools/schemas" "$question/server/assets"
for exe in cpaper-core cpaper-desktop onequestion-core onequestion-desktop; do cp /bin/echo "$F/bin/$exe"; done
cp /bin/echo "$STUDY_PDFCRAFT_BIN"
touch "$F/pdf/unrelated-sibling.txt" "$F/pdf/NOTICE" "$paper/web/dist/index.html" "$question/web/dist/index.html"
# Missing second icon forces failure after the first signed ZIP round trip.
if bash "$F/tools/package-macos-preview.sh" "$F/out" >"$T/failure.log" 2>&1; then exit 1; fi
grep -Fq '/desktop/icons/v2/icon.icns' "$T/failure.log"
[[ ! -e "$F/out" ]]
echo 'PASS publication: second product failed; output absent'
cp "$P/desktop/icons/1paper/icon.icns" "$question/desktop/icons/v2/"
bash "$F/tools/package-macos-preview.sh" "$F/out"
[[ -s "$F/out/1Paper.zip" ]]
unzip -Z1 "$F/out/1Question.zip" >"$T/entries"
grep -Fq '/pdfcraft-cli-0.20.0-macos-universal/pdfcraft-cli' "$T/entries"
grep -Fq '/pdfcraft-cli-0.20.0-macos-universal/NOTICE' "$T/entries"
if grep -Fq 'unrelated-sibling.txt' "$T/entries"; then exit 1; fi
echo 'PASS allowlist: retry published both ZIPs without unrelated-sibling.txt'

# Exercise the actual standalone entry point (including the real Cargo builds).
# Record the actual build invocations too: a cached binary might already
# contain the expected string, which by itself would mask a skipped build.
source "$P/scripts/rust-toolchain.sh"
resolve_cargo "$P"
export REAL_CARGO="$CARGO" BUILD_LOG="$T/builds"
mkdir -p "$T/path"
cat >"$T/path/cargo" <<'CARGO_WRAPPER'
#!/bin/bash
if [[ "$1" == build ]]; then printf '%s\n' "$*" >>"$BUILD_LOG"; fi
exec "$REAL_CARGO" "$@"
CARGO_WRAPPER
chmod +x "$T/path/cargo"
PATH="$T/path:$PATH" bash "$P/scripts/package-preview.sh" "$T/standalone"
for crate in core desktop; do
 line="$(grep -F "$P/$crate/Cargo.toml" "$BUILD_LOG")"
 for flag in --release --locked --offline; do [[ " $line " == *" $flag "* ]]; done
done
unzip -p "$T/standalone/"*.zip '*/Contents/Resources/core/cpaper-core' >"$T/packaged-core"
strings "$T/packaged-core" >"$T/strings"
version="$(sed -nE 's/^version *= *"([^"]+)".*/\1/p' "$P/core/Cargo.toml")"
grep -Fo "1Paper/$version" "$T/strings"
if grep -Fq 'C-Paper/0.1 local-migration' "$T/strings"; then exit 1; fi
echo 'PASS standalone: packaged core has current user agent'
