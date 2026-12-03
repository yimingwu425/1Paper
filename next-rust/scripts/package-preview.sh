#!/usr/bin/env bash
# Build and package the current release binaries without changing any installed application.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:?Usage: package-preview.sh NEW_OUTPUT_DIRECTORY}"
[[ ! -e "$OUT" ]] || { echo 'Refusing to overwrite an existing output directory.' >&2; exit 1; }
source "$ROOT/scripts/rust-toolchain.sh"
resolve_cargo "$ROOT"
npm --prefix "$ROOT/web" run build
for crate in core desktop; do
 target="${CARGO_TARGET_DIR:-$ROOT/$crate/target}"
 args=(--locked --offline --release --manifest-path "$ROOT/$crate/Cargo.toml" --target-dir "$target")
 # Relink our own crate even if an old/copied binary has a newer mtime;
 # keep cached third-party dependencies.
 "$CARGO" clean "${args[@]}" -p "cpaper-$crate"
 if [[ "$crate" = desktop ]]; then args+=(--features custom-protocol); fi
 "$CARGO" build "${args[@]}"
done
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
STAGE="$(mktemp -d /tmp/1paper-bundle.XXXXXX)"
trap 'rm -rf "$STAGE"' EXIT
APP="$STAGE/1Paper Preview.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/core"
cp -X "${CARGO_TARGET_DIR:-$ROOT/desktop/target}/release/cpaper-desktop" "$APP/Contents/MacOS/cpaper-desktop"
cp -X "${CARGO_TARGET_DIR:-$ROOT/core/target}/release/cpaper-core" "$APP/Contents/Resources/core/cpaper-core"
ditto "$ROOT/web/dist" "$APP/Contents/Resources/web"
cp -X "$ROOT/desktop/icons/1paper/icon.icns" "$APP/Contents/Resources/icon.icns"
cp -X "$ROOT/desktop/bundle/Info.plist" "$APP/Contents/Info.plist"
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleName 1Paper Preview' "$PLIST"
/usr/libexec/PlistBuddy -c 'Set :CFBundleDisplayName 1Paper Preview' "$PLIST"
plutil -lint "$PLIST"
# Remove copied Finder/resource-fork metadata from this newly generated bundle only.
xattr -cr "$APP"
# Ad-hoc signing for this local preview, not Developer ID distribution or notarization.
codesign --force --sign - "$APP/Contents/Resources/core/cpaper-core"
codesign --force --sign - "$APP/Contents/MacOS/cpaper-desktop"
xattr -cr "$APP"
codesign --force --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
# Verify the ZIP on local staging storage. An output folder managed by a
# macOS File Provider can reattach FinderInfo to an unpacked signed app.
ZIP="1Paper-Preview-macOS-arm64.zip"
ditto -c -k --noextattr --norsrc --keepParent "$APP" "$STAGE/$ZIP"
ditto -x -k "$STAGE/$ZIP" "$STAGE/verify"
codesign --verify --deep --strict --verbose=2 "$STAGE/verify/1Paper Preview.app"
cp -X "$STAGE/$ZIP" "$OUT/$ZIP"
(cd "$OUT" && shasum -a 256 "$ZIP" > SHA256SUMS.txt)
cat > "$OUT/README.txt" <<'NOTES'
1Paper Preview — Apple Silicon / macOS 11+

本地预览包，不是经过 Apple 公证的正式发行版。
本包包含 Rust 核心、桌面窗口和前端，无需 Node、Rust 或终端服务。
请将 ZIP 解压到未同步的本地目录，再双击 1Paper Preview.app。无需覆盖旧版或移入 Applications。
数据默认保存在 ~/Library/Application Support/1Paper Preview/downloads。
不会自动导入、迁移或覆盖旧版数据；可以在设置里选择保存目录。
请先退出已有的找卷本地服务（端口 47831）；本应用不会终止其他服务。
退出应用后会停止自身启动的核心；未完成任务按现有核心规则恢复为中断状态。
日志：~/Library/Application Support/1Paper Preview/core.log。
仅做 ad-hoc 本地签名，未做 Developer ID 签名、公证或 Intel 兼容验证。
若 macOS 阻止打开，请先核对来源与 SHA256，不要全局关闭系统安全保护。
NOTES
printf '\nPackage: %s\n' "$OUT/$ZIP"
