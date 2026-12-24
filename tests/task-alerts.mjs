// Controlled local and remote studios deliberately reuse a task/project ID.
import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const server = await preview({ preview: { host: '127.0.0.1', port: 4198 } })
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1200, height: 812 } })
p.setDefaultTimeout(6000)
fs.mkdirSync('.evidence', { recursive: true })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
const click = (name) => p.getByRole('button', { name, exact: true }).click()
try {
  await p.addInitScript(() => {
    window.isTauri = true
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    localStorage.setItem('mode', 'real')
    const host = 'a'.repeat(64)
    const day = '2026-12-23'
    const now = Date.now()
    const db = {
      version: 1,
      rev: 1,
      groups: [
        { id: 'a0', name: '资产组', aliases: [] },
        { id: 'd0', name: '张导', aliases: [] },
      ],
      members: [{ id: 'm1', group: 'a0', name: '方舟' }],
      projects: [
        {
          id: 'p1',
          title: '长夜微光',
          code: '海外AIGC221',
          stage: 'active',
          dir: 'd0',
          episodes: 12,
          writer: '',
          chief: '',
          start: day,
          schedule: day,
          film: '',
          original: day,
          files: [],
          art: 1,
          notes: '',
        },
      ],
      tasks: [
        {
          id: 't1',
          pid: 'p1',
          group: 'a0',
          assignee: 'm1',
          step: '首集角色设定',
          day,
          done: false,
          notes: '',
          submission: {
            text: '设定稿已更新',
            by: '方舟',
            at: new Date(now).toISOString(),
            location: '',
          },
        },
      ],
      logs: [],
      marks: {},
      actual: {},
      seen: [],
    }
    const remote = structuredClone(db)
    remote.projects[0].title = '海岸来信'
    remote.tasks[0].step = '核对第 3 集场次'
    remote.tasks[0].taskType = '顺场'
    delete remote.tasks[0].submission
    const shared = (window.shared = {
      rev: 'v1',
      db: remote,
      rights: { p1: { report: true } },
      memberId: 'm1',
      mine: ['t1', 't2', 't3'],
    })
    const cards = (window.cards = ['assigned', 'submitted', 'returned', 'approved'].map((kind, i) => ({
      kind,
      host: i === 1 ? '' : host,
      seq: 4 - i,
      pid: 'p1',
      task: i < 2 ? 't1' : 't' + i,
      unread: i < 3,
      studio: i === 1 ? '我的工作室' : '海岸工作室',
      title: ['核对第 3 集场次', '首集角色设定', '修改人物转面图', '片头粗剪'][i],
      project: i === 1 ? '长夜微光' : '海岸来信',
      time: now - i * 3600000,
      detail: ['负责人', '方舟', '请补充侧面视图', ''][i],
    })))
    for (const i of [2, 3])
      remote.tasks.push({
        ...remote.tasks[0],
        step: cards[i].title,
        id: cards[i].task,
        done: i === 3,
        submission: { ...db.tasks[0].submission, feedback: cards[i].detail },
      })
    const status = {
      id: 'b'.repeat(64),
      online: true,
      name: '制作部',
      peers: [],
      hosts: [
        { id: 'c'.repeat(64), name: '其他工作室' },
        { id: host, name: '海岸工作室' },
      ],
      ips: [],
      events: [],
      changes: 0,
      unread: 0,
      chatRevision: 1,
    }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: (cb) => cb,
      invoke: async (cmd, { op, payload } = {}) => {
        if (cmd === 'studios') return { active: 'main', rows: [{ id: 'main', name: '我的工作室' }] }
        if (cmd === 'workspace') {
          if (op === 'save') Object.assign(db, payload)
          return { db: structuredClone(db), root: '临时目录', missing: [] }
        }
        if (cmd !== 'network') return 1
        switch (op) {
          case 'status':
            return structuredClone({
              ...status,
              taskInbox: {
                seq: cards[0].seq,
                latest: cards.find((c) => c.unread)?.seq,
                unread: cards.filter((c) => c.unread).length,
                last: cards[0],
              },
            })
          case 'chat_rooms':
            return []
          case 'chat_task_inbox':
            return structuredClone(
              cards.filter(
                (c) => (!payload.unread || c.unread) && (c.title + c.project).includes(payload.query),
              ),
            )
          case 'chat_task_read':
            for (const c of cards)
              if (c.seq === payload.seq || (payload.all && c.seq <= payload.seq)) c.unread = false
            return null
          case 'resume':
            return { tasks: payload.id === host, access: 0 }
          case 'shared_view':
            if (payload.id !== host) throw Error('错误的工作室')
            return structuredClone(shared)
          default:
            throw Error(op)
        }
      },
    }
  })
  await p.goto(server.resolvedUrls.local[0])
  await p
    .locator('.taskPopup')
    .getByText(/新任务/)
    .waitFor()
  await p.getByTitle('收起任务提醒').click()
  await p.locator('.nav').filter({ hasText: '消息' }).click()
  await p.locator('.taskRoom').click()
  await p.locator('.taskAlert').first().waitFor()
  assert.equal(await p.locator('.taskAlert').count(), 4)
  await p.screenshot({ path: '.evidence/task-inbox.png' })
  await click('只看未读')
  await p.waitForFunction(() => document.querySelectorAll('.taskAlert').length === 3)
  await p.getByLabel('搜索任务通知').fill('场次')
  await p.waitForFunction(() => document.querySelectorAll('.taskAlert').length === 1)
  await p.locator('.taskAlert').click()
  const dialog = p.getByRole('dialog')
  await dialog.getByText(/海岸来信.*核对第 3 集场次/).waitFor()
  await dialog.getByRole('button', { name: '提交任务' }).waitFor()
  await p.waitForFunction(() => !window.cards[0].unread)
  await p.keyboard.press('Escape')
  await p.locator('.taskAlert[data-kind=submitted]').click()
  await p.getByRole('dialog', { name: '验收任务' }).waitFor()
  await dialog.getByText(/长夜微光.*首集角色设定/).waitFor()
  await click('验收通过')
  await dialog.waitFor({ state: 'hidden' })
  await p.setViewportSize({ width: 1000, height: 680 })
  await p.locator('.taskAlert[data-kind=returned]').click()
  await dialog.getByRole('button', { name: '重新提交' }).waitFor()
  await dialog.getByText(/请补充侧面视图/).waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.taskAlert[data-kind=approved]').click()
  await p.getByRole('dialog', { name: '任务详情' }).waitFor()
  await dialog
    .getByText(/片头粗剪/)
    .first()
    .waitFor()
  await p.keyboard.press('Escape')
  await p.evaluate(() => {
    window.shared.mine = []
    window.shared.rev = 'v2'
    window.cards[0].unread = true
  })
  await p.locator('.taskAlert[data-kind=assigned]').click()
  await p.locator('.toast').filter({ hasText: '不再有访问权限' }).waitFor()
  assert.equal(await dialog.count(), 0)
  assert.equal(await p.evaluate(() => window.cards[0].unread), true)
  await click('全部已读')
  await p.waitForFunction(() => window.cards.every((c) => !c.unread))
  await p.reload()
  await p.locator('.nav').filter({ hasText: '消息' }).waitFor()
  assert.equal(await p.locator('.taskPopup').count(), 0)
  await p.evaluate(() => {
    window.cards.unshift({ ...window.cards[0], seq: 5, unread: true })
  })
  await p.locator('.taskPopup button').first().click()
  await p
    .getByRole('dialog')
    .getByText(/海岸来信.*核对第 3 集场次/)
    .waitFor()
  assert.deepEqual(errors, [])
  console.log('任务通知、跨工作室同编号跳转、验收、重提、撤权拦截和未读筛选通过')
} catch (e) {
  console.error(errors, (await p.locator('body').innerText()).slice(-550))
  await p.screenshot({ path: '.evidence/task-inbox-fail.png' })
  throw e
} finally {
  await browser.close()
  server.httpServer.close()
}
