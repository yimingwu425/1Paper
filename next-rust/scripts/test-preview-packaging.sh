#!/usr/bin/env bash
# macOS integration regressions. The two-product fixture needs the sibling
# tools/package-macos-preview.sh, but no 1Question checkout or build products.
set -euo pipefail
P="$(cd "$(dirname "$0")/.." && pwd)"
PACKAGER="${1:-$P/../../tools/package-macos-preview.sh}"
T="$(mktemp -d /private/tmp/1paper-preview-test.XXXXXX)"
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
mkdir -p "$paper/core"
cp "$P/core/Cargo.toml" "$paper/core/"
version="$(python3 -c 'import sys,tomllib; print(tomllib.load(open(sys.argv[1],"rb"))["package"]["version"])' "$paper/core/Cargo.toml")"
# Build a signable Mach-O fixture instead of appending bytes to a signed tool.
core_fixture() {
 printf '#include <stdio.h>\nint main(void){return puts("%s") < 0;}\n' "$1" |
  cc -x c - -o "$F/bin/cpaper-core"
}
trust_fixture() {
 (cd "$F/bin" && shasum -a 256 cpaper-{core,desktop} onequestion-{core,desktop}) |
  awk '{printf "%s\r\n", $0}' > "$F/trust=manifest"
}
package() {
 (cd "$F" && /bin/bash tools/package-macos-preview.sh "${1:-$F/out}")
}
reject() {
 local rc=0
 package >"$T/failure.log" 2>&1 || rc=$?
 if [[ "$rc" == 0 ]] || ! grep -Fq "$1" "$T/failure.log" || [[ -e "$F/out" ]]; then
  cat "$T/failure.log" >&2; return 1
 fi
 echo "PASS rejected (exit $rc): $1"
}
core_fixture "1Paper/$version"
trust_fixture
unset PRODUCT_TRUSTED_SHA256_FILE
reject 'requires a readable trusted current-build SHA256 manifest'
export PRODUCT_TRUSTED_SHA256_FILE='trust=manifest'
printf 'checksum mismatch' >> "$F/bin/cpaper-core"
reject 'Prebuilt checksum missing, ambiguous or incorrect: cpaper-core'
for marker in "1Paper/$version C-Paper/0.1 local-migration" "1Paper/${version}1" "1Paper/$version-rc.1" "1Paper/${version}extra"; do
 core_fixture "$marker"; trust_fixture
 reject 'Rejected cpaper-core'
done
core_fixture "1Paper/$version"; trust_fixture
# Missing second icon forces failure after the first signed ZIP round trip.
reject '/desktop/icons/v2/icon.icns'
echo 'PASS publication: second product failed; output absent'
cp "$P/desktop/icons/1paper/icon.icns" "$question/desktop/icons/v2/"
package
[[ -s "$F/out/1Paper.zip" ]]
unzip -Z1 "$F/out/1Question.zip" >"$T/entries"
grep -Fq '/pdfcraft-cli-0.20.0-macos-universal/pdfcraft-cli' "$T/entries"
grep -Fq '/pdfcraft-cli-0.20.0-macos-universal/NOTICE' "$T/entries"
if grep -Fq 'unrelated-sibling.txt' "$T/entries"; then exit 1; fi
echo 'PASS allowlist: retry published both ZIPs without unrelated-sibling.txt'

# Exercise Cargo's real target layout with four tiny offline crates. Leave
# valid but stale host artifacts in place so the wrong lookup cannot pass.
(
 unset PRODUCT_PREBUILT_BIN_DIR PRODUCT_TRUSTED_SHA256_FILE
 export CARGO_BUILD_TARGET=aarch64-apple-darwin CARGO_TARGET_DIR="$F/target" PROFILE=release
 cp "$P/scripts/rust-toolchain.sh" "$paper/scripts/"
 source "$paper/scripts/rust-toolchain.sh"; resolve_cargo "$paper"
 for spec in "$paper/core:cpaper-core" "$paper/desktop:cpaper-desktop" "$question/server:onequestion-core" "$question/desktop:onequestion-desktop"; do
  dir="${spec%:*}"; exe="${spec##*:}"; mkdir -p "$dir/src"
  printf '[package]\nname="%s"\nversion="%s"\n[features]\ncustom-protocol=[]\n' "$exe" "$version" >"$dir/Cargo.toml"
  printf 'fn main(){println!("fresh:%s [1Paper/%s]");}\n' "$exe" "$version" >"$dir/src/main.rs"
  "$CARGO" generate-lockfile --offline --manifest-path "$dir/Cargo.toml"
 done
 # Let Cargo initialize its cache tag before seeding stale host artifacts.
 "$CARGO" build --release --locked --offline --manifest-path "$paper/core/Cargo.toml" --target-dir "$CARGO_TARGET_DIR" --target "$CARGO_BUILD_TARGET"
 mkdir -p "$CARGO_TARGET_DIR/release"
 cp "$F/bin/"* "$CARGO_TARGET_DIR/release/"
 for web in "$paper/web" "$question/web"; do
  printf '{"scripts":{"build":"test -f dist/index.html"}}\n' >"$web/package.json"
 done
 /bin/bash "$F/tools/package-macos-preview.sh" "$F/target-out"
 for entry in '1Paper:MacOS/cpaper-desktop' '1Paper:Resources/core/cpaper-core' '1Question:MacOS/onequestion-desktop' '1Question:Resources/runtime/bin/onequestion-core'; do
  name="${entry%:*}"; path="${entry#*:}"
  unzip -p "$F/target-out/$name.zip" "$name.app/Contents/$path" >"$T/target-exe"
  LC_ALL=C grep -aFq "fresh:${path##*/} [1Paper/$version]" "$T/target-exe"
 done
 echo "PASS explicit Cargo target: both ZIPs contain all four fresh $CARGO_BUILD_TARGET binaries"
)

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
grep -Fo "1Paper/$version" "$T/strings"
if grep -Fq 'C-Paper/0.1 local-migration' "$T/strings"; then exit 1; fi
echo 'PASS standalone: packaged core has current user agent'
# Unlike the C fixture, a Rust &str may directly abut another string in
# __TEXT,__const. Exercise the shared validator on the actual release core.
cp "$T/packaged-core" "$F/bin/cpaper-core"
trust_fixture
package "$F/real-core-out"
echo 'PASS shared packager: accepted the actual current release core'
