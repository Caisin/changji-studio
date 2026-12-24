#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
src=src-tauri/target/aarch64-apple-darwin/release/bundle/macos/场记统筹.app
version=$(node -p "require('./package.json').version")
out="${1:-release-$version}"
zip="场记统筹-$version-macOS-arm64.zip"
test -d "$src"
if [[ -e "$out" ]]; then
  echo '交付目录已存在，请指定新的输出目录。' >&2
  exit 1
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/场记统筹/docs"
ditto "$src" "$tmp/场记统筹/场记统筹.app"
cp README.md "$tmp/场记统筹/"
cp docs/功能复查.md docs/成员管理.png docs/项目派单.png docs/直接删除.png docs/任务拆分.png docs/每周负荷.png "$tmp/场记统筹/docs/"
ditto -c -k --keepParent --sequesterRsrc "$tmp/场记统筹" "$tmp/$zip"
ditto -x -k "$tmp/$zip" "$tmp/check"
check="$tmp/check/场记统筹/场记统筹.app"
bash scripts/verify-mac.sh "$check"
mkdir "$out"
ditto "$tmp/场记统筹" "$out"
cp "$tmp/$zip" "$out/"
codesign --verify --deep --strict "$out/场记统筹.app"
(cd "$out"; shasum -a 256 *.zip > SHA256.txt; shasum -a 256 -c SHA256.txt)
