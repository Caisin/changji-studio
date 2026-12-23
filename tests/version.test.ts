import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareVersion } from '../scripts/desktop.mjs'

test('连续本地打包递增补丁，标签构建双端复用同版，版本失配时拒绝写入', () => {
  const root = mkdtempSync(join(tmpdir(), 'changji-pack-'))
  try {
    mkdirSync(join(root, 'src-tauri'))
    const files = [
      'package.json',
      'package-lock.json',
      'src-tauri/tauri.conf.json',
      'src-tauri/Cargo.toml',
      'src-tauri/Cargo.lock',
    ]
    for (const n of files) writeFileSync(join(root, n), readFileSync(n))
    const [a, b, c] = JSON.parse(readFileSync('package.json', 'utf8')).version.split('.')
    const next = a + '.' + b + '.' + (+c + 1)
    assert.equal(prepareVersion(root), next)
    assert.equal(prepareVersion(root, 'v' + next), next)
    assert.equal(prepareVersion(root, 'v' + next), next)
    assert.throws(() => prepareVersion(root, 'v0.0.0'))
    const latest = a + '.' + b + '.' + (+c + 2)
    assert.equal(prepareVersion(root), latest)
    for (const n of files) assert.ok(readFileSync(join(root, n), 'utf8').includes('"' + latest + '"'))
    writeFileSync(join(root, 'src-tauri/Cargo.toml'), '')
    assert.throws(() => prepareVersion(root))
    assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, latest)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
