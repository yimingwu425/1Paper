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
 local literal="$1"; shift
 printf '#include <stdio.h>\nstatic const char record[]="%s";\nint main(void){return fwrite(record,1,sizeof record,stdout)!=sizeof record;}\n' "$literal" |
  cc "$@" -x c - -o "$F/bin/cpaper-core"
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
 package "$F/rejected-out" >"$T/failure.log" 2>&1 || rc=$?
 if [[ "$rc" -eq 0 ]] || ! grep -Fq "$1" "$T/failure.log" || [[ -e "$F/rejected-out" ]]; then
  cat "$T/failure.log" >&2; return 1
 fi
 last_rc=$rc
 echo "PASS rejected (exit $rc): $1"
}
core_fixture "\0001Paper/$version"
trust_fixture
unset PRODUCT_TRUSTED_SHA256_FILE
reject 'requires a readable trusted current-build SHA256 manifest'
export PRODUCT_TRUSTED_SHA256_FILE='trust=manifest'
printf 'checksum mismatch' >> "$F/bin/cpaper-core"
reject 'Prebuilt checksum missing, ambiguous or incorrect: cpaper-core'
core_fixture " 1Paper/$version arbitrary"; trust_fixture
reject 'Rejected cpaper-core'; [[ $last_rc == 1 ]]
echo "PASS unframed marker: rejected space-delimited 1Paper/$version (exit $last_rc)"
for marker in "1Paper/${version}\0C-Paper/0.1 local-migration" "1Paper/${version}1" "1Paper/$version-rc.1" "1Paper/${version}extra"; do
 core_fixture "\000$marker"; trust_fixture
 reject 'Rejected cpaper-core'
 [[ $last_rc == 1 ]]; echo "PASS invalid marker: $marker"
done
core_fixture "\0001Paper/$version"; trust_fixture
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
 cp "$P/scripts/rust-toolchain.sh" "$paper/scripts/"
 source "$paper/scripts/rust-toolchain.sh"; resolve_cargo "$paper"
 host="$(rustc -vV | sed -n 's/^host: //p')"
 export CARGO_BUILD_TARGET="$host" CARGO_TARGET_DIR="$F/target" PROFILE=release
 for spec in "$paper/core:cpaper-core" "$paper/desktop:cpaper-desktop" "$question/server:onequestion-core" "$question/desktop:onequestion-desktop"; do
  dir="${spec%:*}"; exe="${spec##*:}"; mkdir -p "$dir/src"
  printf '[package]\nname="%s"\nversion="%s"\nedition="2021"\n[features]\ncustom-protocol=[]\n' "$exe" "$version" >"$dir/Cargo.toml"
  printf 'fn main(){println!("fresh:%s\\01Paper/%s\\0");}\n' "$exe" "$version" >"$dir/src/main.rs"
  "$CARGO" generate-lockfile --offline --manifest-path "$dir/Cargo.toml"
 done
 # Let Cargo initialize its cache tag before seeding stale host artifacts.
 "$CARGO" build --release --locked --offline --manifest-path "$paper/core/Cargo.toml" --target-dir "$CARGO_TARGET_DIR" --target "$CARGO_BUILD_TARGET"
 mkdir -p "$CARGO_TARGET_DIR/release"
 cp "$F/bin/"* "$CARGO_TARGET_DIR/release/"
 for web in "$paper/web" "$question/web"; do
  printf '{"scripts":{"build":"test -f dist/index.html"}}\n' >"$web/package.json"
 done
 for mode in env config; do
  if [[ "$mode" = config ]]; then
   unset CARGO_BUILD_TARGET
   mkdir -p "$F/.cargo"
   printf '[build]\ntarget="%s"\n' "$host" >"$F/.cargo/config.toml"
  fi
  # Poison the fingerprint-fresh executable in place (including its Cargo
  # hardlink). Merely locating the active target without cleaning must fail.
  cat /bin/echo >"$CARGO_TARGET_DIR/$host/release/cpaper-core"
  /bin/bash "$F/tools/package-macos-preview.sh" "$F/target-out-$mode"
  for entry in '1Paper:MacOS/cpaper-desktop' '1Paper:Resources/core/cpaper-core' '1Question:MacOS/onequestion-desktop' '1Question:Resources/runtime/bin/onequestion-core'; do
   name="${entry%:*}"; path="${entry#*:}"
   unzip -p "$F/target-out-$mode/$name.zip" "$name.app/Contents/$path" >"$T/target-exe"
   python3 -c 'import pathlib,sys; assert sys.argv[2].encode() + b"\0" + sys.argv[3].encode() + b"\0" in pathlib.Path(sys.argv[1]).read_bytes()' "$T/target-exe" "fresh:${path##*/}" "1Paper/$version"
  done
  echo "PASS $mode Cargo target: both ZIPs contain all four fresh $host binaries"
 done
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
 for flag in '--profile release' --locked --offline; do [[ " $line " == *" $flag "* ]]; done
done
unzip -p "$T/standalone/"*.zip '*/Contents/Resources/core/cpaper-core' >"$T/packaged-core"
python3 -c 'import pathlib,sys; assert b"\0" + sys.argv[2].encode() + b"\0" in pathlib.Path(sys.argv[1]).read_bytes()' "$T/packaged-core" "1Paper/$version"
strings "$T/packaged-core" >"$T/strings"
grep -Fo "1Paper/$version" "$T/strings"
if grep -Fq 'C-Paper/0.1 local-migration' "$T/strings"; then exit 1; fi
echo 'PASS standalone: packaged core has current user agent'
# Run complete trusted-manifest, signing and ZIP round trips for each form.
cp "$T/packaged-core" "$F/bin/cpaper-core"
trust_fixture; package "$F/real-core-out"
echo 'PASS shared packager: actual current release core'
strip "$F/bin/cpaper-core"
trust_fixture; package "$F/stripped-out"
echo 'PASS shared packager: stripped release core'
native="$(lipo -archs "$F/bin/cpaper-core")"
case "$native" in arm64) other=x86_64;; x86_64) other=arm64;; *) exit 1;; esac
cp "$F/bin/cpaper-core" "$T/native"
for identity in current stale; do
 marker="1Paper/$version"; [[ "$identity" != stale ]] || marker+="extra"
 core_fixture "\000$marker" -arch "$other"
 cp "$F/bin/cpaper-core" "$T/other"
 if [[ "$identity" = current ]]; then
  trust_fixture; package "$F/other-out"
  echo "PASS shared packager: thin $other"
 fi
 lipo -create "$T/native" "$T/other" -output "$F/bin/cpaper-core"
 trust_fixture
 if [[ "$identity" = current ]]; then
  package "$F/universal-out"; echo 'PASS shared packager: universal release + alternate architecture'
 else
  reject 'Rejected cpaper-core'; [[ $last_rc == 1 ]]
  echo 'PASS shared packager: rejected universal with stale alternate slice'
 fi
done
