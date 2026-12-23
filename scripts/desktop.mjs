import { readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function prepareVersion(root, tag = '') {
  const names = [
    'package.json',
    'package-lock.json',
    'src-tauri/tauri.conf.json',
    'src-tauri/Cargo.toml',
    'src-tauri/Cargo.lock',
  ]
  const paths = names.map((n) => resolve(root, n))
  const before = paths.map((p) => readFileSync(p, 'utf8'))
  const current = JSON.parse(before[0]).version
  const match = /^(\d+\.\d+)\.(\d+)$/.exec(current)
  if (!match) throw Error('需要三段数字版本号')
  const cargoVersion = /(name = "changji"\r?\nversion = ")([^"]+)"/
  const lock = JSON.parse(before[1])
  if (
    [
      lock.version,
      lock.packages[''].version,
      JSON.parse(before[2]).version,
      ...before.slice(3).map((s) => s.match(cargoVersion)?.[2]),
    ].some((v) => v !== current)
  )
    throw Error('前端、Tauri 和 Rust 版本不一致，已停止打包')
  if (tag) {
    if (tag !== 'v' + current) throw Error('构建标签与应用版本不一致')
    return current
  }
  const next = match[1] + '.' + (Number(match[2]) + 1)
  const after = before.map((s, i) => {
    if (i >= 3) return s.replace(cargoVersion, (_, start) => start + next + '"')
    const config = JSON.parse(s)
    config.version = next
    if (i === 1) config.packages[''].version = next
    if (i === 2) return s.replace('"version": "' + current + '"', '"version": "' + next + '"')
    return JSON.stringify(config, null, 2) + '\n'
  })
  if (JSON.parse(after[2]).version !== next) throw Error('Tauri 版本更新失败')
  try {
    after.forEach((s, i) => writeFileSync(paths[i], s))
  } catch (error) {
    before.forEach((s, i) => writeFileSync(paths[i], s))
    throw error
  }
  return next
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const build =
    args[0] === 'build' && !args.includes('--debug') && !args.includes('--help') && !args.includes('-h')
  const lock = 'node_modules/.changji-package.lock'
  if (build) closeSync(openSync(lock, 'wx'))
  try {
    if (build) {
      const tag =
        process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF_TYPE === 'tag'
          ? process.env.GITHUB_REF_NAME
          : ''
      console.log('场记统筹 v' + prepareVersion('.', tag))
    }
    const cli = resolve('node_modules/@tauri-apps/cli/tauri.js')
    const result = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    if (build) unlinkSync(lock)
  }
}
