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
    const admin = { id: '', name: '管理员' }
    const member = { id: 'm1', name: '方舟' }
    const folder = { name: '第三集分镜参考', folder: true, size: 4382912, time: now }
    const file = { name: '场次核对表.xlsx', folder: false, size: 58726, time: now }
    const comments = [
      {
        id: 'c1',
        name: '方舟',
        author: 'm1',
        time: now - 1560000,
        text: '第三集第 12 场和第 13 场的时间有出入，按哪一版调整？',
        mentions: [],
      },
      {
        id: 'c2',
        name: '管理员',
        author: '',
        time: now - 720000,
        text: '按昨晚的分镜调整，雨夜戏放在第 13 场。',
        mentions: [member],
        quote: { id: 'c1', name: '方舟', text: '第三集第 12 场和第 13 场的时间有出入…' },
        file: folder,
      },
      {
        id: 'c3',
        name: '方舟',
        author: 'm1',
        time: now - 240000,
        text: '已更新表格，标黄的两处请再确认。',
        mentions: [],
        file,
      },
    ]
    const locationInfo = { root: '/示例/场记统筹', note: '' }
    window.storageCalls = []
    const sampleDest = '/工作盘/场记数据-演示'
    let cleared = false
    window.callbacks = {}
    window.drops = []
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: (cb) => cb,
      invoke: async (cmd, { op, payload, event, handler } = {}) => {
        if (cmd === 'plugin:event|listen') {
          window.callbacks[event] = handler
          return 1
        }
        if (op === 'drop' || op === 'chat_drop') throw Error('误发到其他页面')
        if (cmd === 'client_data') {
          window.storageCalls.push(op)
          if (op === 'info') return { ...locationInfo }
          if (op === 'stats') {
            const groups = {
              剧本文件: { files: 24, bytes: 31457280 },
              数据库与配置: { files: 7, bytes: 3145728 },
              聊天附件与群副本: { files: 32, bytes: 128000000 },
              任务附件: { files: 13, bytes: 53482900 },
              备份与恢复: { files: 8, bytes: 14480000 },
              局域网文件: { files: 7, bytes: 62000000 },
              预览缓存: { files: 12, bytes: 31000000 },
              剪贴板临时文件: { files: 4, bytes: 12000000 },
            }
            return {
              ticket: 'scan-' + payload,
              sessions:
                payload === 0 && !cleared
                  ? {
                      dm: {
                        studio: '星光工作室',
                        title: '小周',
                        kind: '私聊',
                        total: { files: 3, bytes: 12000000 },
                        eligible: { files: 3, bytes: 12000000 },
                      },
                      group: {
                        studio: '星光工作室',
                        title: '剪辑组',
                        kind: '群聊',
                        total: { files: 13, bytes: 31000000 },
                        eligible: { files: 13, bytes: 31000000 },
                      },
                    }
                  : {},

              total: { files: 107, bytes: Object.values(groups).reduce((n, g) => n + g.bytes, 0) },
              eligible: cleared
                ? { files: 0, bytes: 0 }
                : payload === 7
                  ? { files: 9, bytes: 21000000 }
                  : payload === 0
                    ? { files: 16, bytes: 43000000 }
                    : { files: 1, bytes: 480000 },
              groups,
            }
          }
          if (op === 'clean' && payload?.ticket === 'scan-0') {
            window.cleanedRooms = payload.sessions
            return { removed: { files: 3, bytes: 12000000 }, skipped: 0 }
          }
          if (op === 'clean' && payload === 'scan-0') {
            cleared = true
            return { removed: { files: 16, bytes: 43000000 }, skipped: 0 }
          }
          if (op === 'merge_legacy' && payload === 'scan-7') return { merged: 2, skipped: 1 }
          if (op === 'choose') return sampleDest
          if (op === 'schedule' && payload === sampleDest) {
            locationInfo.pending = payload
            return { ...locationInfo }
          }
          if (op === 'cancel') {
            delete locationInfo.pending
            return { ...locationInfo }
          }
          throw Error('未知存储操作 ' + op)
        }
        if (cmd === 'studios') return { active: 'main', rows: [{ id: 'main', name: '我的工作室' }] }
        if (cmd === 'workspace') {
          if (op === 'save') Object.assign(db, payload)
          return { db: structuredClone(db), root: '临时目录', missing: [] }
        }
        if (cmd !== 'network') return 1
        switch (op) {
          case 'task_comments':
            if (payload.id && payload.id !== host) throw Error('讨论所在工作室错误')
            if (payload.focus && !comments.some((c) => c.id === payload.focus)) throw Error('评论已失效')
            return structuredClone({
              count: comments.length,
              offset: 0,
              items: payload.id ? comments : [],
              people: [admin, member],
              me: payload.id ? 'm1' : '',
              canPost: !window.readOnly,
            })
          case 'task_comment_drop': {
            window.drops.push(payload)
            if (window.failDrop) throw Error('连接中断')
            for (const f of [file, folder])
              comments.push({
                id: 'c' + (comments.length + 1),
                name: '方舟',
                author: 'm1',
                time: Date.now(),
                mentions: [],
                file: f,
                text: '',
              })
            return { id: comments.at(-1).id, count: 2 }
          }
          case 'task_comment_post': {
            window.post = payload
            const id = 'c' + (comments.length + 1)
            comments.push({
              id,
              time: Date.now(),
              author: 'm1',
              name: '方舟',
              text: payload.text,
              mentions: payload.mentions.map(() => admin),
              quote: comments.find((c) => c.id === payload.reply),
              file: payload.attach === 'folder' ? folder : payload.attach ? file : undefined,
            })
            return { id }
          }
          case 'task_comment_files':
            if (
              payload.task !== 't1' ||
              payload.id !== host ||
              payload.comment !== 'c2' ||
              payload.path[0] !== folder.name
            )
              throw Error('未按评论读取附件')
            return { rows: [file] }
          case 'task_comment_download':
            window.download = payload
            return { ok: true }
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
  await click('本机存储')
  const storage = p.getByRole('dialog', { name: '本机存储' })
  await storage.getByText(/可清理 9 个文件/).waitFor()
  await p.screenshot({ path: '.evidence/client-storage.png' })
  await click('合并旧附件')
  await p.keyboard.press('Escape')
  assert.equal(await p.evaluate(() => window.storageCalls.includes('merge_legacy')), false)
  await click('合并旧附件')
  await click('确认合并')
  await storage.getByText(/已合并 2 个重复文件，跳过 1 项/).waitFor()
  console.log('旧附件合并确认、取消与跳过提示通过')
  await storage.getByLabel('临时文件范围').selectOption('30')
  await storage.getByText(/可清理 1 个文件/).waitFor()
  await storage.getByLabel('临时文件范围').selectOption('0')
  await storage.getByText(/可清理 16 个文件/).waitFor()
  await click('清理临时文件')
  await storage.getByText(/将永久删除/).waitFor()
  await p.keyboard.press('Escape')
  assert.equal(await p.evaluate(() => window.storageCalls.includes('clean')), false)
  await click('按会话清理')
  assert.ok(await storage.getByText('清理临时文件', { exact: true }).isDisabled())
  await storage.getByLabel('搜索会话').fill('小周')
  assert.equal(await storage.getByRole('checkbox').count(), 1)
  await storage.getByRole('checkbox').check()
  await storage.getByLabel('搜索会话').fill('')
  await storage.getByText(/可清理 3 个文件/).waitFor()
  await p.screenshot({ path: '.evidence/conversation-cleanup.png' })
  await click('清理临时文件')
  await storage.getByText(/已选 1 个会话.*小周/).waitFor()
  await click('确认清理')
  await storage.getByText(/已清理 3 个文件/).waitFor()
  assert.deepEqual(await p.evaluate(() => window.cleanedRooms), ['dm'])
  await click('返回全部会话')
  console.log('按会话搜索、勾选与独立清理通过')
  await click('清理临时文件')
  await click('确认清理')
  await storage.getByText(/已清理 16 个文件/).waitFor()
  assert.ok(await storage.getByText('清理临时文件', { exact: true }).isDisabled())
  await click('更换目录')
  await storage.getByText('取消', { exact: true }).click()
  assert.equal(await p.evaluate(() => window.storageCalls.includes('schedule')), false)
  await click('更换目录')
  await click('下次启动时迁移')
  await storage.getByText(/已安排迁移至/).waitFor()
  await click('取消迁移')
  await storage.getByText('更换目录').waitFor()
  await storage.getByTitle('关闭存储管理').click()
  await storage.waitFor({ state: 'hidden' })
  console.log('本机存储统计、清理范围、二次确认、安排和取消迁移通过')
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
  await click('本机存储')
  await storage.getByText('数据库与配置').waitFor()
  assert.ok(await storage.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.keyboard.press('Escape')
  await storage.waitFor({ state: 'hidden' })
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
  await p.keyboard.press('Escape')
  await p.setViewportSize({ width: 1200, height: 812 })
  await p.evaluate(() =>
    window.cards.unshift({
      ...window.cards[0],
      seq: 6,
      unread: true,
      kind: 'mention',
      comment: 'c2',
      detail: '管理员 · 按昨晚的分镜调整',
    }),
  )
  await p.locator('.taskAlert[data-kind=mention]').click()
  const talk = p.locator('.discussion')
  const drag = async (selector, steps = ['enter', 'over', 'drop']) =>
    p
      .locator(selector)
      .first()
      .evaluate((el, steps) => {
        const r = el.getBoundingClientRect()
        const payload = {
          paths: ['/sample/场次核对表.xlsx', '/sample/第三集分镜参考'],
          position: { x: r.left + 12, y: r.top + 10 },
        }
        for (const step of steps) window.callbacks['tauri://drag-' + step]({ payload })
      }, steps)
  await talk
    .locator('article[data-focus=true]')
    .getByText(/按昨晚的分镜调整/)
    .waitFor()
  await p.waitForFunction(() => !window.cards[0].unread)
  await p.screenshot({ path: '.evidence/task-comments.png' })
  await talk.getByTitle('打开 第三集分镜参考').click()
  const folder = p.locator('dialog.folderDialog')
  await folder.getByText('场次核对表.xlsx').waitFor()
  await drag('.talkCompose')
  await folder.getByText('下载当前目录').click()
  await p.waitForFunction(() => window.download?.comment === 'c2' && window.download.folder === true)
  await p.keyboard.press('Escape')
  await folder.waitFor({ state: 'hidden' })
  await talk.getByTitle('定位原评论').click()
  await talk.locator('article[data-focus=true][data-id=c1]').waitFor()
  await talk.getByTitle('回复 管理员').click()
  const body = talk.getByLabel('评论内容')
  await body.press('@')
  await talk.getByLabel('搜索可提及成员').fill('管')
  await talk.getByRole('button', { name: '管理员', exact: true }).click()
  await body.fill('请确认新场次')
  const height = async () => (await body.boundingBox()).height
  const initial = await height()
  await talk.getByTitle('放大输入框').click()
  assert.ok((await height()) > initial * 2)
  await p.screenshot({ path: '.evidence/discussion-expanded.png' })
  await p.keyboard.press('Escape')
  assert.equal(await height(), initial)
  assert.equal(await body.inputValue(), '请确认新场次')
  await talk.getByTitle('取消回复').waitFor()
  await talk.getByTitle('移除 管理员').waitFor()
  await click('发送回复')
  await talk
    .locator('article[data-focus=true]')
    .getByText(/请确认新场次/)
    .waitFor()
  assert.deepEqual(await p.evaluate(() => [window.post.reply, window.post.mentions, window.post.task]), [
    'c2',
    [''],
    't1',
  ])
  await click('发送文件')
  await p.waitForFunction(() => window.post.attach === 'file')
  await click('发送目录')
  await p.waitForFunction(() => window.post.attach === 'folder')
  await p.setViewportSize({ width: 1000, height: 680 })
  await drag('.withDiscussion .modal')
  await drag('.talkCompose', ['enter', 'leave', 'drop'])
  assert.equal(await p.evaluate(() => window.drops.length), 0)
  await body.fill('最新文件')
  await talk.getByTitle('放大输入框').click()
  await drag('.talkCompose textarea', ['enter', 'over'])
  await talk.locator('xpath=self::*[@data-dropping]').waitFor()
  await p.screenshot({ path: '.evidence/discussion-drop.png' })
  await p.evaluate(() => (window.failDrop = true))
  await drag('.talkCompose textarea', ['drop'])
  await p.locator('.toast').filter({ hasText: '连接中断' }).waitFor()
  assert.equal(await body.inputValue(), '最新文件')
  await p.evaluate(() => (window.failDrop = false))
  await drag('.talkList')
  await p.waitForFunction(
    () => window.drops.length === 2 && document.querySelector('.talkCompose textarea').value === '',
  )
  const drops = await p.evaluate(() => window.drops)
  assert.deepEqual(drops[0], drops[1])
  assert.deepEqual(drops[0].paths, ['/sample/场次核对表.xlsx', '/sample/第三集分镜参考'])
  assert.equal(drops[0].task, 't1')
  assert.equal(drops[0].id, 'a'.repeat(64))
  assert.equal(new Set(drops[0].tokens).size, 2)
  await talk.getByTitle('还原输入框').click()
  await p.evaluate(() => {
    window.readOnly = true
  })
  await talk.getByTitle('刷新讨论').click()
  await talk.getByText(/只读权限/).waitFor()
  assert.equal(await body.count(), 0)
  await drag('.talkList')
  assert.equal(await p.evaluate(() => window.drops.length), 2)
  console.log('任务评论混合拖放、失败重试、放大还原及草稿引用保留通过')
  await p.keyboard.press('Escape')
  await p.evaluate(() =>
    window.cards.unshift({
      ...window.cards[0],
      seq: 7,
      unread: true,
      kind: 'reply',
      comment: 'expired',
    }),
  )
  await p.locator('.taskAlert[data-kind=reply]').click()
  await talk.getByText(/评论已失效/).waitFor()
  assert.equal(await p.evaluate(() => window.cards[0].unread), true)
  console.log('任务评论、回复、提及、附件目录、只读与消息定位通过')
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
