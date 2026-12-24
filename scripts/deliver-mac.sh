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
codesign --verify --deep --strict --verbose=2 "$check"
bin="$check/Contents/MacOS/changji"
plutil -extract NSLocalNetworkUsageDescription raw "$check/Contents/Info.plist" >/dev/null
arch="$(lipo -archs "$bin")"
echo "macOS $arch"
test "$arch" = arm64
test "$(plutil -extract CFBundleIdentifier raw "$check/Contents/Info.plist")" = studio.changji.desk
test "$(plutil -extract CFBundleShortVersionString raw "$check/Contents/Info.plist")" = "$version"
node - "$bin" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict')
const binary=fs.readFileSync(process.argv[2])
for(const asset of fs.readdirSync('dist/assets').filter(name=>/\.(css|js)$/.test(name))){
 assert(binary.includes(asset),'交付文件未包含前端资源 '+asset)
}
assert(binary.includes('文件校验.json'),'缺少完整备份校验')
assert(binary.includes('lan.sqlite3'),'缺少局域网配置')
assert(binary.includes('ON CONFLICT(id) DO UPDATE SET revoked=0') && binary.includes('成员的项目权限已变化'),'缺少成员批量授权模块')
assert(binary.includes('studio_defaults') && binary.includes('blocked_invites'),'缺少工作室自动分享或旧邀请撤权模块')
assert(binary.includes('conversations.sqlite3') && binary.includes('群聊信息无效') && !binary.includes('请等待群主同步群聊'),'缺少去中心化群聊模块')
assert(binary.includes('chat_offer') && binary.includes('chat_receipt'),'缺少群消息同步或回执')
// Optimized Rust string comparisons may not retain the complete command literal.
assert(binary.includes('文件分片不连续') && binary.includes('粘贴文件超过声明长度'),'缺少粘贴分片校验')
assert(fs.readdirSync('dist/assets').some(name=>/^ChatEditor-.*\.js$/.test(name) &&
 fs.readFileSync('dist/assets/'+name).includes('chat_upload_chunk')),'缺少聊天编辑器或粘贴分片命令')
for (const marker of ['data-location.json','统计已过期，请重新统计','附件编号重复','task_comments','task_comment_get','task_inbox','task_events','任务通知未确认','任务交付','只能提交已授权并分配给本人的任务','群文件副本','changji.attachment.v1','原消息不在当前会话','拖放已失效']) {
 assert(binary.includes(marker),'未找到群文件或回复校验 '+marker)
}
const frontend=fs.readdirSync('dist/assets').filter(name=>/^(index|ChatEditor)-.*\.js$/.test(name)).map(name=>fs.readFileSync('dist/assets/'+name,'utf8')).join('')
for (const marker of ['task_comment_drop','discussion-drop','临时文件范围','清理临时文件','下次启动时迁移','task_comment_post','搜索可提及成员','发送评论','chat_task_inbox','chat_task_read','搜索任务通知','查看并验收','放大输入框','还原输入框','task_submit','管理任务类型','验收通过','chat_drop','引用回复','下载当前目录','预览目录']) {
 assert(frontend.includes(marker),'未找到目录预览或聊天交互 '+marker)
}
assert(binary.includes('studios.sqlite3'),'缺少多工作室清单')
assert(binary.includes('studio.sqlite3'),'缺少 SQLite 存储模块')
assert(binary.includes('无效的收件目录'),'缺少自动接收功能')
JS
mkdir "$out"
ditto "$tmp/场记统筹" "$out"
cp "$tmp/$zip" "$out/"
codesign --verify --deep --strict "$out/场记统筹.app"
(cd "$out"; shasum -a 256 *.zip > SHA256.txt; shasum -a 256 -c SHA256.txt)
