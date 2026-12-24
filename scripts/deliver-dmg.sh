#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
bundle=src-tauri/target/aarch64-apple-darwin/release/bundle
src="$bundle/dmg/场记统筹_${version}_aarch64.dmg"
out="${1:-release-$version}"
name="场记统筹-$version-macOS-arm64.dmg"
test -f "$src"
if [[ -e "$out" ]]; then
  echo '交付目录已存在，请指定新的输出目录。' >&2
  exit 1
fi
hdiutil verify "$src"
tmp="$(mktemp -d)"
mount="$tmp/mount"
mkdir "$mount"
mounted=0
cleanup() {
  if [[ $mounted == 1 ]]; then hdiutil detach "$mount"; fi
  if [[ -d "$mount" ]]; then rmdir "$mount"; fi
  rmdir "$tmp"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$src"
mounted=1
test "$(readlink "$mount/Applications")" = /Applications
app="$mount/场记统筹.app"
bash scripts/verify-mac.sh "$app"
cmp "$app/Contents/MacOS/changji" "$bundle/macos/场记统筹.app/Contents/MacOS/changji"
hdiutil detach "$mount"
mounted=0
mkdir "$out"
cp "$src" "$out/$name"
cmp "$src" "$out/$name"
(cd "$out"; shasum -a 256 "$name" > SHA256.txt; shasum -a 256 -c SHA256.txt)
