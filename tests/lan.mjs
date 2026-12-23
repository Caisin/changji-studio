// UI contract test using synthetic Tauri responses. Real sockets are tested in Rust.
import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const server = await preview({ preview: { host: '127.0.0.1', port: 4192 } })
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1230, height: 840 } })
p.setDefaultTimeout(6500)
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
fs.mkdirSync('.evidence', { recursive: true })
const click = (name) => p.getByRole('button', { name, exact: true }).last().click()
try {
  await p.addInitScript(() => {
    window.isTauri = true
    localStorage.setItem('mode', 'real')
    const peer = { id: '451509ca1210ad8b'.repeat(4), name: '夏雨的 Mac', ip: '192.168.1.55' }
    const status = {
      name: '制作工作室',
      id: 'cc892010f406ae19'.repeat(4),
      ips: ['192.168.1.21'],
      peers: [],
      online: false,
      events: [],
      changes: 0,
    }
    const calls = (window.calls = [])
    const db = {
      version: 1,
      rev: 1,
      groups: [{ id: 'a0', name: '资产一组', aliases: [] }],
      members: [{ id: 'm1', name: '夏雨', group: 'a0' }],
      projects: [],
      tasks: [],
      marks: {},
      actual: {},
      seen: [],
      logs: [],
    }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      invoke: async (cmd, { op, payload } = {}) => {
        if (cmd === 'workspace') return { db, root: '临时工作室', missing: [] }
        if (cmd !== 'network') return 1
        calls.push({ op, payload })
        switch (op) {
          case 'status':
            return structuredClone(status)
          case 'profile':
            Object.assign(status, payload, { peers: payload.online ? [peer] : [] })
            return null
          case 'hello':
            return { name: peer.name, inbox: true, access: 2, tasks: true }
          case 'grant':
            peer.grant = payload
            return null
          case 'list':
            return {
              rows: payload.path.length
                ? [{ name: '场景参考.png', folder: false, size: 3000000, time: 1772980012 }]
                : [
                    { name: '场景设计', folder: true },
                    { name: '分镜表.xlsx', folder: false, size: 183000, time: 1772980012 },
                  ],
            }
          case 'tasks':
            return {
              rev: 4,
              member: '夏雨',
              rows: [{ id: 't1', title: '烟雨长河', day: '2026-02-09', notes: '确认分镜', done: false }],
            }
          default:
            return { count: 1 }
        }
      },
    }
  })
  await p.goto(server.resolvedUrls.local[0])
  await p.locator('.nav').filter({ hasText: '局域网协作' }).click()
  await click('上线')
  await p.locator('.lanPeers>button').first().click()
  await p.getByPlaceholder(/如 张宁/).fill('夏雨 · 资产')
  await p.locator('.lanGrant select').first().selectOption('m1')
  await p.locator('.lanGrant select').last().selectOption('2')
  await p.locator('.lanGrant input[type=checkbox]').check()
  await click('保存设置')
  await p.locator('.lanPeers b').filter({ hasText: '夏雨 · 资产' }).waitFor()
  await p.screenshot({ path: '.evidence/lan-grant.png' })
  await click('发送文件')
  await click('对方的共享')
  await click('场景设计')
  await click('场景参考.png')
  await p.keyboard.press('Control+c')
  await p.waitForFunction(() => window.calls.some((c) => c.op === 'copy'))
  await p.keyboard.press('Control+v')
  await p.waitForFunction(() => window.calls.some((c) => c.op === 'paste'))
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('lan-drop', { detail: ['example.png'] })))
  await p.waitForFunction(() => window.calls.some((c) => c.op === 'drop'))
  await p.screenshot({ path: '.evidence/lan-share.png' })
  await p.setViewportSize({ width: 1000, height: 680 })
  assert.equal(await p.locator('.scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true)
  await click('我的协作任务')
  await click('回报进度')
  await p.locator('.lanTask textarea').fill('已核对')
  await p.locator('.lanTask input').check()
  await click('同步进度')
  await click('备注与授权')
  await click('撤销全部权限')
  const calls = await p.evaluate(() => window.calls)
  const grants = calls.filter((c) => c.op === 'grant')
  assert.equal(grants[0].payload.member, 'm1')
  assert.equal(grants[1].payload.access, 0)
  assert.equal(grants[1].payload.member, '')
  assert.equal(grants[1].payload.inbox, false)
  assert.deepEqual(calls.find((c) => c.op === 'paste').payload.path, ['场景设计'])
  assert.equal(calls.find((c) => c.op === 'report').payload.done, true)
  assert.equal(calls.find((c) => c.op === 'report').payload.rev, 4)
  assert.ok(calls.some((c) => c.op === 'send'))
  assert.deepEqual(errors, [])
  console.log('局域网界面通过：上线、备注授权与撤销、关联、互传、目录、复制粘贴、拖放、回报及窄屏')
} catch (e) {
  console.error(errors)
  await p.screenshot({ path: '.evidence/lan-error.png' })
  throw e
} finally {
  await browser.close()
  server.httpServer.close()
}
