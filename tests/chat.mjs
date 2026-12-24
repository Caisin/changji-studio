// Exercise the production bundle using synthetic workspaces only.
import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const server = await preview({ preview: { host: '127.0.0.1', port: 4196 } })
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1210, height: 800 } })
p.setDefaultTimeout(8000)
fs.mkdirSync('.evidence', { recursive: true })
const errors = []
p.on('pageerror', (err) => {
  console.error(err.message)
  errors.push(err.message)
})
p.on('response', (res) => {
  if (res.status() >= 400 && !res.url().endsWith('favicon.ico')) errors.push(res.url())
})
const nav = (name) => p.locator('.nav').filter({ hasText: name }).first().click()
const input = p.getByLabel('输入消息')
const send = () => p.getByRole('button', { name: '发送', exact: true }).click()
const paste = (text, file = false) =>
  input.evaluate(
    (el, { text, file }) => {
      const data = new DataTransfer()
      if (file) data.items.add(new File([text], '分镜清单.md', { type: 'text/markdown' }))
      else data.setData('text/plain', text)
      el.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      )
    },
    { text, file },
  )
try {
  await p.addInitScript(() => {
    window.isTauri = true
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    const id = 'f'.repeat(64)
    const peers = Array.from({ length: 250 }, (_, i) => ({
      id: i.toString(16).padStart(64, '0'),
      name: i === 0 ? '夏雨' : i === 1 ? '林清' : '组员' + i,
      ip: '192.168.1.' + (i + 1),
    }))
    const people = { [id]: '我', [peers[0].id]: '夏雨', [peers[1].id]: '林清' }
    const status = (window.st = {
      id,
      name: '剪辑室',
      peers,
      online: true,
      events: [],
      changes: 0,
      ips: ['192.168.1.253'],
      chatRevision: 1,
    })
    const room = (window.room = {
      id: 'sample',
      people,
      title: '分镜制作组',
      last: '今天的分镜',
      unread: 0,
    })
    const rooms = [
      room,
      ...Array.from({ length: 900 }, (_, i) => ({ ...room, id: 'group' + i, title: '制作' + i })),
    ]
    const messages = (window.msgs = [
      {
        id: 'start',
        seq: 1,
        text: '## 今日安排\n\n请在 **18:00** 前确认。\n\n- 分镜\n- 音效',
        from: peers[0].id,
        time: Date.now(),
      },
    ])
    const db = {
      version: 1,
      rev: 1,
      groups: [{ id: 'a0', name: '资产组', aliases: [] }],
      members: Array.from({ length: 3000 }, (_, i) => ({
        id: 'm' + i,
        name: '本机成员' + i,
        group: 'a0',
      })),
      projects: [],
      tasks: [],
      marks: {},
      actual: {},
      seen: [],
      logs: [],
    }
    window.trace = []
    window.callbacks = {}
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: (handler) => handler,
      invoke: async (cmd, { op, payload, event, handler } = {}) => {
        if (cmd === 'plugin:event|listen') {
          window.callbacks[event] = handler
          return 1
        }
        if (cmd === 'studios') return { active: 'main', rows: [{ id: 'main', name: '我的工作室' }] }
        if (cmd === 'workspace') return { db, root: '临时工作室', missing: [] }
        if (cmd !== 'network') return 1
        window.trace.push({ op, payload })
        if (op === 'status') return structuredClone(status)
        if (op === 'chat_rooms') return structuredClone(rooms)
        if (op === 'chat_history') {
          if (!payload.hidden) {
            status.notice = null
            status.unread = room.unread = 0
          }
          return structuredClone(
            messages
              .filter(
                (m) =>
                  (!payload.before || m.seq < payload.before) &&
                  (!payload.target || m.id === payload.target) &&
                  (!payload.query || m.text.includes(payload.query)) &&
                  (!payload.waiting || m.waiting),
              )
              .slice(-100),
          )
        }
        if (op === 'chat_send') {
          const seq = messages.length + 1
          const original = messages.find((m) => m.id === payload.replyTo)
          const quote = original
            ? { id: original.id, from: original.from, text: original.text, file: original.file }
            : undefined
          messages.push({
            ...payload,
            quote,
            seq,
            id: String(seq),
            from: id,
            time: Date.now(),
            pending: 0,
          })
          status.chatRevision++
          return seq
        }
        if (op === 'chat_confirm') {
          messages.find((m) => m.id === payload.id).waiting = false
          status.chatRevision++
          return true
        }
        if (op === 'chat_drop') {
          const list = [
            { name: '调色说明.md', folder: false, size: 4370 },
            { name: '第一集 · 交接素材', folder: true, size: 47231530 },
          ]
          for (const file of list)
            messages.push({
              file,
              from: status.peers[0].id,
              seq: messages.length + 1,
              id: 'share-' + messages.length,
              text: '',
              time: Date.now(),
            })
          status.chatRevision++
          return { count: list.length }
        }
        if (op === 'list') {
          const folder = payload.path.at(-1)
          const names =
            folder === '第一集 · 交接素材'
              ? ['01 剧本', '02 镜头', '03 录音', '交片确认单.xlsx']
              : folder === '02 镜头'
                ? ['A 组', 'B 组', '片头预览.mov', '镜头脚本.md', '分镜清单.xlsx', '场景参考.png']
                : folder === 'A 组'
                  ? ['第一镜.mp4']
                  : []
          return {
            source: '群成员副本',
            rows: names.map((name, i) => ({
              name,
              folder: !name.includes('.'),
              time: 1798041918 - i * 1234,
              size: (6 - i) * 221074,
            })),
          }
        }
        if (op === 'download' || op === 'preview') return { count: 1, source: '群成员副本' }
        if (op === 'chat_paste') return { count: 0 }
        if (op === 'chat_upload_begin') return 'token'
        if (op === 'chat_upload_finish') return payload.token
        if (op === 'hello') return { access: 0 }
        if (op === 'my_shares')
          return {
            rules: {},
            rows: Array.from({ length: 10000 }, (_, i) => ({
              name: '分镜-' + i + '.png',
              size: i,
              folder: false,
            })),
          }
        return true
      },
    }
  })
  await p.goto(server.resolvedUrls.local[0])
  await nav('消息')
  await p.locator('.rooms>button').first().click()
  await input.waitFor()
  assert.equal(await p.locator('.rooms>button').count(), 60)
  await p.locator('.messages h2').getByText('今日安排').waitFor()
  await p.getByTitle('引用回复').first().click()
  await p
    .locator('.replyDraft')
    .getByText(/今日安排/)
    .waitFor()
  const draft = '剪辑说明。'.repeat(180)
  await input.fill(draft)
  const height = async () => (await input.boundingBox()).height
  const original = await height()
  await p.getByTitle('放大输入框').click()
  assert.ok((await height()) > original * 2)
  await p.screenshot({ path: '.evidence/chat-expanded.png' })
  await p.keyboard.press('Escape')
  await p.getByTitle('放大输入框').waitFor()
  assert.equal(await height(), original)
  await p.setViewportSize({ width: 1000, height: 680 })
  await p.getByTitle('放大输入框').click()
  await p.getByTitle('还原输入框').click()
  await p.setViewportSize({ width: 1210, height: 800 })
  assert.equal(await input.innerText(), draft)
  await p
    .locator('.replyDraft')
    .getByText(/今日安排/)
    .waitFor()
  console.log('聊天输入框放大、还原、草稿与引用保留通过')
  await input.fill('已经交接给剪辑组')
  await send()
  await p
    .locator('.chatQuote')
    .getByText(/今日安排/)
    .waitFor()
  assert.equal(await p.evaluate(() => window.msgs.at(-1).replyTo), 'start')
  await p.getByTitle('查看原消息').click()
  assert.equal(await p.locator('.replyDraft').count(), 0)
  const drag = async (selector) =>
    p
      .locator(selector)
      .first()
      .evaluate((el) => {
        const r = el.getBoundingClientRect()
        const payload = {
          paths: ['/sample/调色说明.md', '/sample/第一集 · 交接素材'],
          position: { x: r.left + 10, y: r.top + 10 },
        }
        for (const step of ['enter', 'over', 'drop'])
          window.callbacks['tauri://drag-' + step]({ payload })
      })
  await drag('.rooms')
  await drag('.chatInput')
  await p.getByTitle('打开 第一集 · 交接素材').click()
  const viewer = p.getByRole('dialog', { name: '共享目录内容' })
  await viewer.getByTitle('展开 02 镜头').click()
  await viewer.getByTitle('打开 片头预览.mov').waitFor()
  await p.screenshot({ path: '.evidence/group-folder.png' })
  await drag('.chatInput')
  assert.deepEqual(
    await p.evaluate(() => window.trace.filter((t) => t.op === 'chat_drop').map((t) => t.payload.paths)),
    [['/sample/调色说明.md', '/sample/第一集 · 交接素材']],
  )
  await viewer.getByTitle('打开 A 组').click()
  await viewer.getByTitle('下载到本地 第一镜.mp4').click()
  await viewer.getByRole('button', { name: '下载当前目录' }).click()
  const downloads = await p.evaluate(() =>
    window.trace
      .filter((t) => t.op === 'download')
      .map((t) => [t.payload.path.slice(2), t.payload.name, t.payload.folder]),
  )
  assert.deepEqual(downloads, [
    [['第一集 · 交接素材', '02 镜头', 'A 组'], '第一镜.mp4', false],
    [['第一集 · 交接素材', '02 镜头'], 'A 组', true],
  ])
  await viewer.getByTitle('返回上一级').click()
  await viewer.getByLabel('搜索当前目录').fill('分镜')
  await viewer.getByTitle('打开 分镜清单.xlsx').click()
  assert.equal(await viewer.locator('.fcItems .fcColumns').count(), 1)
  await viewer.locator('.fcTrail button').first().click()
  await viewer.getByTitle('打开 03 录音').click()
  await viewer.getByText('目录为空').waitFor()
  await viewer.getByTitle('关闭目录').click()
  await p.locator('article').filter({ hasText: '第一集 · 交接素材' }).getByTitle('引用回复').click()
  await p
    .locator('.replyDraft')
    .getByText(/交接素材/)
    .waitFor()
  await p.screenshot({ path: '.evidence/group-quote.png' })
  await p.getByTitle('取消回复').click()
  await input.fill('请看@')
  await p.getByRole('option', { name: /夏雨/ }).click()
  await p.keyboard.type(' Check')
  await p.getByTitle('钉提醒，指定成员或全体确认').click()
  await p.getByRole('button', { name: '发送钉' }).click()
  await p.locator('.messages .out mark').waitFor()
  const first = await p.evaluate(() => window.msgs.at(-1))
  assert.deepEqual(first.mentions, ['0'.repeat(64)])
  assert.equal(first.ding, true)
  await input.fill('@林')
  await input.press('Enter')
  await input.press('Backspace')
  await input.press('Backspace')
  await input.fill('普通消息')
  await send()
  await p.getByText('普通消息', { exact: true }).waitFor()
  assert.deepEqual(await p.evaluate(() => window.msgs.at(-1).mentions), [])
  await input.fill('@所有')
  await p.getByRole('option', { name: /所有人/ }).click()
  await send()
  await p.waitForFunction(() => window.msgs.at(-1).mentions?.length === 2)
  await p.getByTitle('编辑 Markdown 文档').click()
  const markdown =
    '# 制作进度\n\n**第一集**\n\n|任务|状态|\n|---|---|\n|分镜|复核|\n\n~~~js\nconst scene = 2\n~~~'
  await p
    .locator('.mdDocument input[type=file]')
    .setInputFiles({ name: 'script.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) })
  await p.locator('.mdDocument article table').waitFor()
  await p.getByText('应用到输入框').click()
  await input.locator('table').waitFor()
  await send()
  await p.locator('.messages .out table').waitFor()
  await p.locator('.messages .out pre code').waitFor()
  await p.locator('.messages .out h1').waitFor()
  await p.getByTitle('搜索聊天记录').click()
  await p.getByLabel('查找聊天记录').fill('制作进度')
  await p.locator('.chatMatches table').waitFor()
  await p.getByTitle('关闭记录').click()
  await input.click()
  await paste('## 片头\n\n**加粗**')
  await input.locator('h2').waitFor()
  await input.press('Enter')
  await p.locator('.messages .out h2').waitFor()
  await input.fill('保留草稿')
  await paste('剪辑', true)
  await p.waitForFunction(() => window.trace.some((t) => t.op === 'chat_upload_finish'))
  assert.equal(await input.innerText(), '保留草稿')
  assert.equal(
    await p.evaluate(() => window.trace.find((t) => t.op === 'chat_upload_chunk').payload.data),
    Buffer.from('剪辑').toString('base64'),
  )
  await nav('成员列表')
  await p.getByLabel('搜索工作室成员').fill('本机成员2999')
  await p.getByText('本机成员2999', { exact: false }).first().waitFor()
  await p.evaluate(() => {
    const st = window.st,
      r = window.room
    st.notice = { room: r.id, seq: 999, priority: 2 }
    st.chatRevision++
    st.unread = r.unread = 1
    r.priority = 2
    window.msgs.push({
      seq: 999,
      id: 'ding',
      from: st.peers[1].id,
      text: '请确认今日出片',
      time: Date.now(),
      ding: true,
      waiting: true,
      mentions: [st.id],
    })
  })
  await p.getByText('收到钉提醒').click()
  await p.getByText('确认收到').click()
  await p.waitForFunction(() =>
    window.trace.some((t) => t.op === 'chat_confirm' && t.payload.id === 'ding'),
  )
  assert.equal(await input.innerText(), '保留草稿')
  await p.screenshot({ path: '.evidence/tiptap-chat.png' })
  for (const [priority, title] of [
    [0, '收到新消息'],
    [1, '有人 @ 了你'],
  ]) {
    await nav('成员列表')
    await p.evaluate((priority) => {
      const st = window.st
      st.notice = { room: window.room.id, seq: 2000 + priority, priority }
      st.chatRevision++
      st.unread = 1
    }, priority)
    await p.getByText(title, { exact: true }).click()
    await input.waitFor()
  }
  console.log(
    'Tiptap • @指定成员、删除提及、钉通知和回执、Markdown 导入/表格/代码/历史、粘贴文件和草稿通过',
  )
  await p.evaluate(() => {
    const st = window.st
    window.msgs.splice(0)
    for (let i = 1; i <= 20000; i++)
      window.msgs.push({
        seq: i,
        id: String(i),
        from: st.peers[0].id,
        text: '第 ' + i + ' 条 **分镜** <img src=x onerror=alert(1)> [文本](javascript:alert(1))',
        time: Date.now(),
      })
    st.chatRevision++
  })
  await p
    .locator('.messages')
    .getByText(/第 20000 条/)
    .waitFor()
  assert.equal(await p.locator('.messages article').count(), 100)
  assert.equal(await p.locator('.messages img,.messages script,.messages a').count(), 0)
  await p.getByText('查看更早消息').click()
  await p
    .locator('.messages')
    .getByText(/第 19900 条/)
    .waitFor()
  assert.equal(await p.locator('.messages article').count(), 100)
  await p.getByText('回到最新').click()
  await p
    .locator('.messages')
    .getByText(/第 20000 条/)
    .waitFor()
  await p.evaluate(() => {
    window.msgs.at(-1).quote = { id: '1', from: window.st.peers[0].id, text: '第一条记录' }
    window.st.chatRevision++
  })
  await p.getByTitle('查看原消息').click()
  await p
    .locator('.chatMatches')
    .getByText(/第 1 条/)
    .waitFor()
  await p.getByTitle('关闭记录').click()
  console.log('群文件目录树、逐层预览、目录搜索、下载路径、拖放命中区域、引用回复和跨页原消息通过')
  await p.setViewportSize({ width: 1000, height: 680 })
  await input.fill('@')
  await p.getByRole('option', { name: /所有人/ }).waitFor()
  await p.screenshot({ path: '.evidence/tiptap-mention.png' })
  assert.ok(await p.locator('.chatGrid').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.keyboard.press('Escape')
  await nav('共享目录')
  await p.getByRole('button', { name: '共享文件', exact: true }).click()
  await p.getByLabel('搜索共享文件').fill('分镜-9999')
  await p.getByText('分镜-9999.png', { exact: true }).waitFor()
  assert.equal(await p.locator('.sharedGroup .lanEntry').count(), 1)
  console.log(
    '界面负载通过，250 台设备、3000 名成员、901 个会话、2 万条消息、1 万个共享文件，分页与全量搜索可用',
  )
  assert.deepEqual(errors, [])
} catch (e) {
  await p.screenshot({ path: '.evidence/tiptap-fail.png' })
  console.log(
    (
      await p
        .locator('.thread')
        .innerText({ timeout: 500 })
        .catch(() => '')
    ).slice(-300),
  )
  throw e
} finally {
  await browser.close()
  await server.close()
}
