// UI contract test using synthetic Tauri responses. Real sockets are tested in Rust.
import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ExcelJS from 'exceljs'
const server = await preview({ preview: { host: '127.0.0.1', port: 4192 } })
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1230, height: 840 } })
p.setDefaultTimeout(11000)
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
fs.mkdirSync('.evidence', { recursive: true })
const click = (name) => p.getByRole('button', { name, exact: true }).last().click()
try {
  await p.addInitScript(() => {
    window.isTauri = true
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    localStorage.setItem('mode', 'demo')
    const peer = { id: '451509ca1210ad8b'.repeat(4), name: '夏雨的 Mac', ip: '192.168.1.55' }
    const status = (window.deviceStatus = {
      name: '制作工作室',
      id: 'cc892010f406ae19'.repeat(4),
      ips: ['192.168.1.21'],
      peers: [],
      online: false,
      events: [],
      changes: 0,
    })
    const calls = (window.calls = [])
    const rooms = [],
      messages = {}

    const localShares = {
      rows: [
        { name: '海报素材', folder: true },
        { name: '剧本清单.xlsx', folder: false, size: 12880 },
      ],
      rules: {},
    }
    let roster = []
    const db = {
      version: 1,
      rev: 1,
      groups: [{ id: 'a0', name: '资产一组', aliases: [] }],
      members: [
        { id: 'm1', name: '夏雨', group: 'a0' },
        { id: 'm2', name: '林清', group: 'a0' },
      ],
      projects: [
        {
          id: 'local',
          code: 'AIGC-111',
          title: '我的本机项目',
          stage: 'pool',
          start: '2026-02-01',
          original: '2026-02-01',
          dir: '',
          episodes: 40,
          files: [],
          chief: '',
          writer: '',
          notes: '',
          art: 0,
          film: '',
          locked: false,
          schedule: '2026-02-01',
        },
      ],
      tasks: [],
      marks: {},
      actual: {},
      seen: [],
      logs: [],
    }
    const rights = {
      report: true,
      team: true,
      details: true,
      edit: true,
      assign: true,
      deliver: true,
      export: true,
    }
    const now = new Date()
    const day = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-')
    const shared = (window.testShared = {
      rev: 'v1',
      mine: ['r1'],
      memberId: 'm1',
      rights: { remote: rights, second: Object.fromEntries(Object.keys(rights).map((k) => [k, false])) },
      db: {
        ...structuredClone(db),
        groups: [...db.groups, { id: 'd0', name: '顾远', aliases: [] }],
        projects: [
          {
            ...db.projects[0],
            title: '烟雨长河',
            id: 'remote',
            code: 'AIGC321',
            dir: 'd0',
            episodes: 8,
            stage: 'active',
            start: day,
            schedule: day,
          },
          { ...db.projects[0], title: '海岸日记', id: 'second', code: 'AIGC322', episodes: 12 },
        ],
        tasks: [
          { id: 'r1', group: 'a0', day, pid: 'remote', notes: '搭建场景', assignee: 'm1', done: false },
        ],
      },
    })
    const defaults = {}
    const batches = { m1: {}, m2: { local: { ...rights }, p4: { ...rights, export: false } } }
    const projects = [
      '春日来信',
      '春日归途',
      '星河入梦',
      '山海之间',
      '冬日序曲',
      '风与故乡',
      '旧城新事',
      '向北出发',
      '日落之前',
    ]
    for (const [i, title] of projects.entries())
      db.projects.push({
        ...db.projects[0],
        title,
        code: '国内AIGC' + (200 + i),
        id: 'p' + (i + 2),
        episodes: i + 8,
      })
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      invoke: async (cmd, { op, payload, studio } = {}) => {
        if (cmd === 'studios')
          return {
            active: 'main',
            rows: [
              { id: 'main', name: '我的工作室' },
              { id: 'second', name: '晨星制作' },
            ],
          }
        if (['workspace', 'network'].includes(cmd) && studio !== 'main') throw Error('工作室标识缺失')
        if (cmd === 'workspace' && op === 'pick')
          return { files: [{ id: 'en-file', name: 'English Final.docx', hash: 'en-test' }], skipped: 0 }
        if (cmd === 'workspace' && op === 'open') window.openedFile = payload
        if (cmd === 'workspace' && op === 'xlsx') {
          window.sharedWorkbook = payload
          return true
        }
        if (cmd === 'workspace' && op === 'save') Object.assign(db, payload)
        if (cmd === 'workspace') return { db, root: '临时工作室', missing: [] }
        if (cmd !== 'network') return 1
        calls.push({ op, payload })
        switch (op) {
          case 'link_member': {
            const peer = status.peers.find((x) => x.id === payload.id)
            peer.grant = { ...peer.grant, member: payload.member }
            return null
          }
          case 'chat_create': {
            const id = String(rooms.length + 1)
            const people = { [status.id]: status.name }
            for (const pid of payload.ids)
              people[pid] = status.peers.find((x) => x.id === pid)?.name || '周可'
            rooms.unshift({ id, title: payload.title, people, unread: 0 })
            messages[id] = []
            return id
          }
          case 'chat_files':
            return Object.entries(messages).flatMap(([id, rows]) =>
              rows
                .filter((m) => m.file)
                .map((m) => ({ ...m, title: rooms.find((r) => r.id === id).title })),
            )
          case 'chat_rooms':
            return structuredClone(rooms)
          case 'chat_history':
            return structuredClone(
              messages[payload.room].filter(
                (m) =>
                  (!payload.files || m.file) &&
                  (!payload.query || (m.text + (m.file?.name || '')).includes(payload.query)),
              ),
            )
          case 'chat_send':
          case 'chat_file':
          case 'chat_folder': {
            const rows = messages[payload.room]
            rows.push({
              seq: rows.length + 1,
              id: crypto.randomUUID(),
              text: payload.text,
              from: status.id,
              time: Date.now(),
              pending: 0,
              file:
                op === 'chat_send'
                  ? null
                  : {
                      name: op === 'chat_file' ? '第一集.pdf' : '分镜参考',
                      folder: op === 'chat_folder',
                      size: 37521,
                    },
            })
            if (op === 'chat_send')
              rows.push({
                seq: rows.length + 1,
                id: crypto.randomUUID(),
                text: '',
                from: Object.keys(rooms[0].people)[1],
                time: Date.now(),
                file: { name: '场景预览.png', folder: false, size: 16832 },
              })
            return true
          }
          case 'status':
            return structuredClone(status)
          case 'profile':
            Object.assign(status, payload, { peers: peer.grant ? [{ ...peer, ip: null }] : [] })
            return null
          case 'discover':
            if (!status.online) throw Error('请先上线')
            status.peers = [peer]
            return null
          case 'my_shares':
            return structuredClone(localShares)
          case 'share_rule':
            if (payload.rule) localShares.rules[payload.name] = payload.rule
            else delete localShares.rules[payload.name]
            return structuredClone(localShares)
          case 'issue':
            return {
              link: 'changji://join/' + peer.id + '/' + peer.ip + '/' + 'b'.repeat(32),
              copied: true,
            }
          case 'add_members':
            roster = payload.members.map((member) => ({ key: member, kind: 'member', member }))
            return null
          case 'member_projects':
            return Object.fromEntries(db.members.map((m) => [m.id, Object.keys(batches[m.id] ?? {})]))
          case 'member_rights':
            return structuredClone(
              payload.withDefault
                ? { projects: batches[payload.member], automatic: defaults[payload.member] ?? null }
                : batches[payload.member],
            )
          case 'batch_members':
            for (const row of payload.members) {
              if (payload.revoke) delete batches[row.id][payload.pid]
              else batches[row.id][payload.pid] = payload.rights
            }
            return null
          case 'batch_rights':
            if (payload.stopAutomatic) {
              delete defaults[payload.member]
              return null
            }
            if (payload.allProjects) defaults[payload.member] = payload.rights
            for (const row of payload.projects) {
              if (payload.revoke) delete batches[payload.member][row.id]
              else batches[payload.member][row.id] = payload.rights
            }
            return structuredClone(batches[payload.member])
          case 'set_rights':
            roster.find((r) => r.key === payload.key).rights = payload.rights
            return null
          case 'shared_view':
            if (window.hostOffline) throw Error('模拟工作室主机离线')
            return structuredClone(shared)
          case 'shared_export':
            return { ...shared, db: { ...shared.db, projects: [shared.db.projects[0]] } }
          case 'task_comments':
            if (!window.discussionAvailable) return { count: 1 }
            return {
              me: 'm1',
              people: [{ id: '', name: '管理员' }],
              canPost: true,
              items: [],
              count: 0,
              offset: 0,
            }
          case 'task_submit':
            if (payload.rev !== shared.rev || payload.task !== 'r1') throw Error('无权提交')
            shared.db.tasks[0].submission = {
              text: payload.text,
              location: payload.location,
              at: new Date().toISOString(),
              by: '夏雨',
            }
            shared.rev += 'x'
            return { ok: true }
          case 'shared_save':
            if (payload.rev !== shared.rev || payload.pid !== 'remote') throw Error('无权更新')
            Object.assign(shared.db.projects[0], payload.fields)
            for (const t of payload.tasks)
              Object.assign(
                shared.db.tasks.find((x) => x.id === t.id),
                t,
              )
            shared.rev += 'x'
            return { ok: true }
          case 'invites':
            if (payload.pid !== 'local')
              return Object.entries(batches)
                .filter(([, scope]) => scope[payload.pid])
                .map(([member, scope]) => ({
                  member,
                  kind: 'member',
                  key: member,
                  rights: scope[payload.pid],
                }))
            return structuredClone(roster)
          case 'join':
            status.hosts = [{ ...peer, name: '海岸制作工作室' }]
            status.pending = null
            return { id: peer.id, title: '烟雨长河' }
          case 'resume':
          case 'hello':
            if (payload.id === 'e'.repeat(64)) return { name: '录音室工作站', access: 1 }
            if (payload.id === 'f'.repeat(64)) return { name: '未开放工作站', access: 0 }
            return { name: peer.name, inbox: true, access: 2, tasks: true }
          case 'grant':
            peer.grant = payload
            return null
          case 'list':
            if (payload.id === 'f'.repeat(64)) throw Error('不可访问')
            if (payload.id === 'e'.repeat(64))
              return {
                access: 1,
                rows: [{ name: '配音.wav', folder: false, size: 21000000, time: 1772980012 }],
              }
            return {
              rows: payload.path.length
                ? [{ name: '场景参考.png', folder: false, size: 3000000, time: 1772980012 }]
                : [
                    { name: '场景设计', folder: true },
                    { name: '分镜表.xlsx', folder: false, size: 183000, time: 1772980012 },
                  ],
            }
          default:
            return { count: 1 }
        }
      },
    }
  })
  await p.goto(server.resolvedUrls.local[0])
  await p.getByRole('button', { name: '切换工作室 · 我的工作室 · 管理员' }).waitFor()
  assert.equal(
    await p.locator('.appVersion').textContent(),
    'v' + JSON.parse(fs.readFileSync('package.json')).version,
  )
  await click('成员列表')
  await p.locator('.directoryRow').filter({ hasText: '林清' }).getByText('2 个项目').click()
  await p.getByText('已加入 2 / 10 个项目').waitFor()
  assert.equal(await p.getByLabel('筛选项目').inputValue(), 'assigned')
  assert.equal(await p.locator('.batchRow:not(.batchTop)').count(), 2)
  await click('成员列表')
  await p.getByRole('button', { name: '离线 0', exact: true }).click()
  assert.equal(await p.locator('.directoryRow:not(.directoryTitle)').count(), 0)
  await p.getByRole('button', { name: '待关联 2', exact: true }).click()
  assert.equal(await p.locator('.directoryRow:not(.directoryTitle)').count(), 2)
  await click('管理成员 夏雨')
  await p.getByText('移除成员', { exact: true }).waitFor()
  await click('管理成员 夏雨')
  await p.getByLabel('搜索工作室成员').fill('夏')
  assert.equal(await p.locator('.directoryRow:not(.directoryTitle)').count(), 1)
  await p.getByLabel('搜索工作室成员').fill('')
  await p.locator('.directoryRow').filter({ hasText: '林清' }).getByText('设置权限').click()
  await p.locator('.batchPeople [aria-pressed=true]').filter({ hasText: '林清' }).waitFor()
  assert.equal(await p.getByLabel('筛选项目').inputValue(), 'all')
  console.log('已授权数量直达已授权项目，设置权限展示全部项目通过')
  await click('成员列表')
  await p.evaluate(() =>
    window.deviceStatus.peers.push({
      id: '6'.repeat(64),
      grant: { id: '6'.repeat(64), alias: '周可', access: 0, member: '', inbox: false },
    }),
  )
  await p.getByText('添加为成员').waitFor()
  await p.screenshot({ path: '.evidence/directory.png' })
  await click('添加成员')
  await p.getByRole('combobox', { name: '选择成员' }).click()
  await p.getByRole('searchbox', { name: '搜索选择成员' }).fill('周')
  await p.getByRole('option', { name: /周可.*离线/ }).waitFor()
  await p.screenshot({ path: '.evidence/directory-pick.png' })
  await p.getByRole('option', { name: /周可/ }).click()
  await click('关闭')
  await p.evaluate(() => (window.deviceStatus.peers = []))
  console.log('正式工作室启动、版本、成员列表、精确跳转权限及离线下拉搜索通过')
  await p.locator('.nav').filter({ hasText: '共享目录' }).click()
  await click('成员与设备')
  const people = p.locator('.lanRoster[aria-label="工作室成员"] button')
  const states = p.locator('.lanPresence')
  const search = p.getByLabel('搜索成员、分组或设备')
  await p.getByRole('heading', { name: '成员列表' }).waitFor()
  assert.deepEqual(await states.allTextContents(), ['离线', '离线'])
  await search.fill('林清')
  assert.equal(await people.count(), 1)
  await search.fill('资产一组')
  assert.equal(await people.count(), 2)
  await search.fill('')
  await people.filter({ hasText: '夏雨' }).click()
  await click('上线并刷新')
  await p.locator('.lanEmpty button').filter({ hasText: '夏雨的 Mac' }).click()
  assert.equal(await p.getByRole('combobox', { name: '关联成员' }).textContent(), '夏雨')
  assert.equal(await p.evaluate(() => window.calls.some((c) => c.op === 'grant')), false)
  await p.getByPlaceholder(/如 张宁/).fill('夏雨 · 资产')
  await p.getByRole('combobox', { name: '关联成员' }).click()
  await p.getByRole('searchbox', { name: '搜索关联成员' }).fill('夏')
  await p.getByRole('option', { name: /夏雨/ }).click()
  await p.locator('.lanGrant select').last().selectOption('2')
  await p.locator('.lanGrant input[type=checkbox]').check()
  await click('保存设置')
  await p.locator('.lanPresence.on').waitFor()
  assert.deepEqual(await states.allTextContents(), ['在线', '离线'])
  await p.screenshot({ path: '.evidence/lan-grant.png' })
  await click('下线')
  await p.getByRole('button', { name: '上线', exact: true }).waitFor()
  assert.deepEqual(await states.allTextContents(), ['离线', '离线'])
  assert.equal(await people.first().getByText('未关联设备', { exact: false }).count(), 0)
  await click('上线')
  await click('刷新成员')
  await p.locator('.lanPresence.on').waitFor()
  assert.equal(await p.evaluate(() => window.calls.filter((c) => c.op === 'discover').length), 2)
  await p.evaluate(() => {
    const { peers } = window.deviceStatus
    peers.push({
      id: 'd'.repeat(64),
      ip: null,
      grant: { ...peers[0].grant, alias: '备用电脑', id: 'd'.repeat(64) },
    })
    peers.push({ id: 'e'.repeat(64), ip: '192.168.1.82', name: '录音室工作站' })
  })
  await p.locator('.lanSwitcher').waitFor()
  assert.deepEqual(await states.allTextContents(), ['在线', '离线'])
  assert.equal(await p.locator('.lanDevices button').count(), 1)
  await click('备用电脑 · 离线')
  await p.locator('.lanDetail h2').filter({ hasText: '备用电脑' }).waitFor()
  await click('夏雨 · 资产 · 在线')
  await p.locator('.lanDetail h2').filter({ hasText: '夏雨 · 资产' }).waitFor()
  await p.getByText('已发送发现请求，成员列表会自动更新').waitFor({ state: 'hidden' })
  await p.screenshot({ path: '.evidence/lan-members.png' })
  await search.fill('备用电脑')
  assert.equal(await people.count(), 1)
  await search.fill('')
  await p.evaluate(() => {
    const peers = window.deviceStatus.peers
    peers[2].grant = { member: 'm2', id: peers[2].id, access: 1, alias: '录音室工作站' }
    peers.push({ id: 'f'.repeat(64), ip: '192.168.1.83', name: '未开放工作站' })
  })
  await click('共享文件')
  await click('平铺')
  await p.locator('.fileTiles').first().waitFor()
  await p.screenshot({ path: '.evidence/shared-tiles.png' })
  await click('列表')
  await p.getByText('配音.wav', { exact: true }).waitFor()
  await p.getByText('分镜表.xlsx', { exact: true }).waitFor()
  await p.getByText('未向本机开放', { exact: true }).waitFor()
  assert.ok(
    !(await p.evaluate(() =>
      window.calls.some((c) => c.op === 'list' && c.payload.id === 'f'.repeat(64)),
    )),
  )
  await p.setViewportSize({ width: 1230, height: 1110 })
  await p.locator('.scroll').evaluate((el) => (el.scrollTop = 0))
  await p.screenshot({ path: '.evidence/lan-all-shares.png', fullPage: true })
  await p.getByLabel('搜索共享文件').fill('配音')
  assert.equal(await p.locator('.sharedGroup').count(), 1)
  await click('进入目录')
  await p.getByText('配音.wav', { exact: true }).waitFor()
  assert.equal(await p.getByRole('button', { name: '上传' }).count(), 0)
  await click('返回全部共享文件')
  await p.getByTitle('预览目录 场景设计').click()
  await p.getByRole('dialog', { name: '共享目录内容' }).getByTitle('打开 场景参考.png').waitFor()
  await p.getByTitle('关闭目录').click()
  await click('场景设计')
  await p.getByText('场景参考.png', { exact: true }).waitFor()
  await p.getByRole('button', { name: '上传' }).waitFor()
  await click('共享权限')
  await p.getByLabel('默认权限', { exact: true }).selectOption('1')
  await p.getByLabel('夏雨的共享权限').selectOption('2')
  await click('保存共享权限')
  await p.locator('.ruleList button').first().filter({ hasText: '指定 1 人' }).waitFor()
  await p.locator('.ruleList button').filter({ hasText: '海报素材' }).click()
  await p.getByLabel('默认权限', { exact: true }).selectOption('0')
  await p.getByLabel('林清的共享权限').selectOption('2')
  await click('保存共享权限')
  await p
    .locator('.ruleList button')
    .filter({ hasText: '海报素材' })
    .filter({ hasText: '指定 1 人' })
    .waitFor()
  assert.deepEqual(
    await p.evaluate(() => window.calls.filter((c) => c.op === 'share_rule').map((c) => c.payload)),
    [
      { name: '', rule: { access: 1, members: { m1: 2 } } },
      { name: '海报素材', rule: { access: 0, members: { m2: 2 } } },
    ],
  )
  await p.getByText('已保存共享权限').first().waitFor({ state: 'hidden' })
  await p.screenshot({ path: '.evidence/lan-permissions.png', fullPage: true })
  await p.setViewportSize({ width: 1000, height: 680 })
  assert.ok(
    await p.locator('aside > nav').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    '管理员最小窗口侧栏应完整显示',
  )
  assert.equal(await p.locator('.scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true)
  await p.setViewportSize({ width: 1230, height: 840 })
  await p.evaluate(() => window.deviceStatus.peers.splice(1))
  await click('成员与设备')
  await p.locator('.lanSwitcher').waitFor({ state: 'hidden' })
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
  assert.equal(await p.getByText('我的协作任务').count(), 0)
  await click('备注与授权')
  await click('撤销全部权限')
  const calls = await p.evaluate(() => window.calls)
  const grants = calls.filter((c) => c.op === 'grant')
  assert.equal(grants[0].payload.member, 'm1')
  assert.equal(grants[1].payload.access, 0)
  assert.equal(grants[1].payload.member, '')
  assert.equal(grants[1].payload.inbox, false)
  assert.deepEqual(calls.find((c) => c.op === 'paste').payload.path, ['场景设计'])
  assert.ok(calls.some((c) => c.op === 'send'))
  await p.setViewportSize({ width: 1260, height: 870 })
  await p.locator('.nav').filter({ hasText: '剧本池' }).click()
  await p.getByText('我的本机项目', { exact: true }).first().click()
  await click('邀请成员')
  await p.locator('.inviteRoster input').first().check()
  await p.locator('.inviteRoster input').last().check()
  await click('统一设置权限')
  await p.getByRole('dialog', { name: '批量设置成员权限' }).waitFor()
  await p.keyboard.press('Escape')
  await p.getByRole('dialog', { name: '批量设置成员权限' }).waitFor({ state: 'hidden' })
  await click('添加所选 · 2')
  await p.locator('.inviteRoster').getByText('执行成员', { exact: true }).first().waitFor()
  await click('复制分享链接')
  const link = await p.getByLabel('项目分享链接').inputValue()
  assert.match(link, /^changji:\/\/join\//)
  await p.screenshot({ path: '.evidence/lan-invite.png' })
  await click('取消')
  await click('成员权限')
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  await p.getByRole('button', { name: '设置权限', exact: true }).first().click()
  await click('项目统筹')
  await p.getByLabel('导出 Excel', { exact: true }).uncheck()
  await p.screenshot({ path: '.evidence/permissions.png' })
  await click('保存权限')
  await p.locator('.inviteRoster').getByText('自定义', { exact: true }).waitFor()
  const assigned = await p.evaluate(() => window.calls.find((c) => c.op === 'set_rights').payload)
  assert.equal(assigned.rights.assign, true)
  assert.equal(assigned.rights.export, false)
  assert.equal(assigned.member, 'm1')
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  await click('按成员批量设置')
  const chooseProject = (title) => p.getByLabel('选择项目 ' + title, { exact: true })
  await chooseProject('春日来信').check()
  const peopleSearch = p.getByLabel('搜索成员或小组')
  await peopleSearch.fill('林清')
  await p.locator('.batchPeople button').filter({ hasText: '林清' }).click()
  await peopleSearch.fill('')
  await p.getByText('已加入 2 / 10 个项目').waitFor()
  assert.equal(await chooseProject('春日来信').isChecked(), false)
  await chooseProject('我的本机项目').check()
  const projectSearch = p.getByLabel('搜索项目名称或编号')
  await projectSearch.fill('春日')
  await p.getByLabel('全选筛选结果').check()
  await p.getByText('含筛选外 1 个').waitFor()
  await projectSearch.fill('')
  await p.getByText('已选 3 个项目').waitFor()
  await p.screenshot({ path: '.evidence/batch-projects.png' })
  await p.setViewportSize({ width: 1000, height: 680 })
  assert.ok(await p.locator('.batchScope').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await click('统一设置权限')
  await p.getByText(/将加入 2 个新项目，更新 1 个已有项目的权限/).waitFor()
  await click('取消修改')
  assert.equal(await p.evaluate(() => window.calls.filter((c) => c.op === 'batch_rights').length), 0)
  await p.setViewportSize({ width: 1260, height: 870 })
  await click('统一设置权限')
  await click('项目统筹')
  await p.getByRole('dialog').getByLabel('导出 Excel').uncheck()
  await p.screenshot({ path: '.evidence/batch-apply.png' })
  await click('确认应用到 3 个项目')
  await p.getByText('已加入 4 / 10 个项目').waitFor()
  const batch = await p.evaluate(() => window.calls.filter((c) => c.op === 'batch_rights'))
  assert.equal(batch.length, 1)
  assert.equal(batch[0].payload.member, 'm2')
  assert.deepEqual(
    batch[0].payload.projects.map((row) => row.id),
    ['local', 'p2', 'p3'],
  )
  assert.equal(batch[0].payload.rights.assign, true)
  assert.equal(batch[0].payload.rights.export, false)
  await p.getByLabel('筛选项目').selectOption('assigned')
  assert.equal(await p.locator('.batchRow.picked').count(), 0)
  assert.equal(await p.locator('.batchRow .assigned').count(), 4)
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  await click('按项目设置')
  console.log('按成员批量设置通过，含成员切换、跨搜索勾选、全选、预览取消、授权 3 个项目和窄屏')

  const choosePerson = (name) => p.getByLabel('选择成员 资产一组 · ' + name, { exact: true })
  const projectPicker = p.getByLabel('搜索权限项目')
  const memberSearch = p.getByLabel('搜索分组或成员')
  const memberCalls = () => p.evaluate(() => window.calls.filter((c) => c.op === 'batch_members'))
  await choosePerson('夏雨').check()
  await projectPicker.fill('春日来信')
  await p.locator('.projectChoices button').filter({ hasText: '春日来信' }).click()
  await projectPicker.fill('')
  await p.locator('.inviteRoster').getByText('自定义').waitFor()
  assert.equal(await choosePerson('夏雨').isChecked(), false)
  await p.getByLabel('筛选成员授权').selectOption('assigned')
  assert.equal(await p.locator('.grantRoster .rosterLine').count(), 1)
  await p.getByLabel('筛选成员授权').selectOption('new')
  assert.equal(await choosePerson('夏雨').count(), 1)
  await p.getByLabel('筛选成员授权').selectOption('all')
  await click('邀请与设备')
  await p.getByRole('dialog').getByText('多人邀请链接').waitFor()
  await p.keyboard.press('Escape')
  await choosePerson('林清').check()
  await memberSearch.fill('夏雨')
  await p.getByLabel('全选筛选结果').check()
  await p.getByText('含筛选外 1 位').waitFor()
  await memberSearch.fill('')
  await p.getByText('已选 2 位成员').waitFor()
  await p.screenshot({ path: '.evidence/batch-members.png' })
  await p.setViewportSize({ width: 1000, height: 680 })
  assert.ok(await p.locator('.memberActions').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await p.screenshot({ path: '.evidence/grant-narrow.png' })
  await click('统一设置权限')
  const review = p.getByRole('dialog', { name: '批量设置成员权限' })
  await review.getByText(/将添加 1 位新成员，更新 1 位已有成员的权限/).waitFor()
  assert.equal(await review.locator('.batchReview span').count(), 2)
  await click('取消修改')
  assert.equal((await memberCalls()).length, 0)
  await p.setViewportSize({ width: 1260, height: 870 })
  await click('统一设置权限')
  await click('仅查看')
  await review.getByLabel('查看项目详情').check()
  await p.screenshot({ path: '.evidence/batch-member-apply.png' })
  await click('确认应用到 2 位成员')
  await p.getByText('已选 0 位成员').waitFor()
  const submissions = await memberCalls()
  assert.equal(submissions.length, 1)
  const applied = submissions[0].payload
  assert.equal(applied.pid, 'p2')
  assert.deepEqual(applied.members, [
    { id: 'm1', before: null },
    { id: 'm2', before: batch[0].payload.rights },
  ])
  assert.equal(applied.rights.details, true)
  assert.equal(applied.rights.report, false)
  assert.equal(applied.rights.assign, false)
  assert.equal(await p.locator('.inviteRoster strong').count(), 2)
  console.log('按项目批量设置通过，含项目切换、跨搜索全选、取消、混合新老成员和单次提交')

  const removeGrants = p.getByRole('button', { name: '批量移除授权', exact: true })
  const revokeDialog = p.getByRole('dialog', { name: '批量移除授权' })
  const revokeRequests = () => p.evaluate(() => window.calls.filter((c) => c.payload?.revoke === true))
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  assert.ok(await removeGrants.isDisabled())
  await p.getByLabel('全选筛选结果').check()
  await memberSearch.fill('林清')
  await removeGrants.click()
  assert.equal(await revokeDialog.locator('.batchReview span').count(), 2)
  await revokeDialog.getByText(/春日来信/).waitFor()
  await p.screenshot({ path: '.evidence/revoke-members.png' })
  await revokeDialog.getByRole('button', { name: '取消' }).click()
  assert.equal((await revokeRequests()).length, 0)
  await removeGrants.click()
  await click('确认移除 2 位成员的授权')
  await p.getByText('已选 0 位成员').waitFor()
  await p.locator('.inviteRoster').getByText('未加入').last().waitFor()
  assert.equal(await p.locator('.inviteRoster strong').count(), 0)
  await p.getByLabel('全选筛选结果').check()
  assert.ok(await removeGrants.isDisabled())
  const [byProject] = await revokeRequests()
  assert.equal(byProject.op, 'batch_members')
  assert.deepEqual(byProject.payload, {
    pid: 'p2',
    revoke: true,
    members: [
      { id: 'm1', before: applied.rights },
      { id: 'm2', before: applied.rights },
    ],
  })

  await click('按成员批量设置')
  await p.locator('.batchPeople button').filter({ hasText: '林清' }).click()
  await p.getByText('已加入 3 / 10 个项目').waitFor()
  await chooseProject('春日来信').check()
  assert.ok(await removeGrants.isDisabled())
  await chooseProject('春日归途').check()
  await chooseProject('星河入梦').check()
  await projectSearch.fill('星河')
  await p.setViewportSize({ width: 1000, height: 680 })
  assert.ok(await p.locator('.batchScope').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await removeGrants.click()
  await revokeDialog.getByText(/已跳过未加入的 1 个项目/).waitFor()
  assert.equal(await revokeDialog.locator('.batchReview span').count(), 2)
  await p.keyboard.press('Escape')
  await revokeDialog.waitFor({ state: 'hidden' })
  assert.equal((await revokeRequests()).length, 1)
  await p.setViewportSize({ width: 1260, height: 870 })
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  await removeGrants.click()
  await p.screenshot({ path: '.evidence/revoke-projects.png' })
  await click('确认移除 2 个项目的授权')
  await p.getByText('已加入 1 / 10 个项目').waitFor()
  await projectSearch.fill('')
  assert.equal(await p.locator('.batchRow.picked').count(), 0)
  assert.equal(await p.locator('.batchRow .assigned').count(), 1)
  const removed = await revokeRequests()
  assert.equal(removed.length, 2)
  assert.equal(removed[1].op, 'batch_rights')
  assert.deepEqual(removed[1].payload, {
    member: 'm2',
    revoke: true,
    projects: ['p3', 'p4'].map((id) => ({ id, before: batch[0].payload.rights })),
  })
  console.log('按项目、按成员批量移除授权通过，含未加入跳过、跨搜索核对、取消、窄屏与授权数量刷新')

  await p.locator('.studioSwitch .space').click()
  await click('分享工作室')
  await p.getByText('已加入 0 / 10 个项目').waitFor()
  assert.ok(await p.getByLabel('仅勾选项目').isChecked())
  await p.getByLabel('全部项目（含后续新增）', { exact: true }).check()
  assert.equal(await p.locator('.batchRow.picked').count(), 10)
  await click('设置全部项目权限')
  await p.getByRole('dialog', { name: '分享整个工作室' }).waitFor()
  await click('取消修改')
  assert.equal(await p.evaluate(() => window.calls.filter((c) => c.payload?.allProjects).length), 0)
  await click('设置全部项目权限')
  await click('仅查看')
  await click('确认应用到 全部项目（含后续新增）')
  await p.getByText('已加入 10 / 10 个项目').waitFor()
  await p.locator('.autoShare').filter({ hasText: '仅查看' }).waitFor()
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  await p.screenshot({ path: '.evidence/studio-permissions.png' })
  await click('停止自动分享')
  await p.locator('.autoShare').waitFor({ state: 'hidden' })
  assert.equal(await p.locator('.batchRow .assigned').count(), 10)
  console.log('分享工作室通过，默认勾选模式、全部项目授权、预览取消、停止自动分享保留现有项目')
  await click('按项目设置')
  await p.locator('.projectChoices button').filter({ hasText: '春日来信' }).click()
  const singleButton = p
    .locator('.grantRoster .rosterLine')
    .filter({ hasText: '林清' })
    .getByText('分配权限')
  const countBefore = (await memberCalls()).length
  await singleButton.click()
  await click('取消修改')
  assert.equal((await memberCalls()).length, countBefore)
  await singleButton.click()
  await click('仅查看')
  await click('保存权限')
  await p.locator('.grantRoster .rosterLine').filter({ hasText: '林清' }).getByText('仅查看').waitFor()
  const one = (await memberCalls()).at(-1).payload
  assert.deepEqual(one.members, [{ id: 'm2', before: null }])
  assert.equal(one.pid, 'p2')
  assert.ok(Object.values(one.rights).every((flag) => !flag))
  console.log('成员互斥状态、项目搜索、权限筛选和单人分配通过')
  await p.locator('.nav').filter({ hasText: '剧本池' }).click()
  await p.evaluate((link) => (window.deviceStatus.pending = link), link)
  await click('确认加入')
  await p.locator('.memberStats').waitFor()
  assert.deepEqual(await p.locator('.memberStats b').allTextContents(), ['2', '20', '1', '0'])
  assert.equal(await p.getByText('我的本机项目').count(), 0)
  assert.equal(await p.getByText('工作室设置').count(), 0)
  assert.equal(
    await p.getByRole('button', { name: /删除剧本|剧本回收站|恢复到剧本池|确认删除/ }).count(),
    0,
  )
  assert.equal(await p.locator('.poolRemove').count(), 0)
  assert.equal(await p.getByText('备注与授权').count(), 0)
  assert.equal(await p.locator('.sharedProject').count(), 2)
  assert.ok(
    await p.evaluate(() =>
      window.calls.some(
        (c) => c.op === 'add_members' && c.payload.members.length === 2 && c.payload.pid === 'local',
      ),
    ),
  )
  await p.locator('.myStatus').filter({ hasText: '在线' }).waitFor()
  await p.locator('.studioSwitch .space').filter({ hasText: '协作者' }).waitFor()
  await p.getByText('已加入「烟雨长河」').waitFor({ state: 'hidden' })
  await p.screenshot({ path: '.evidence/lan-member.png' })
  await p.locator('.studioSwitch .space').click()
  await p
    .locator('.studioPopover button')
    .filter({ hasText: '海岸制作工作室' })
    .filter({ hasText: '协作者' })
    .waitFor()
  assert.equal(await p.locator('.studioPopover button').filter({ hasText: '管理员' }).count(), 2)
  await p.getByText('所有本机工作室在线。切换不影响成员协作。').waitFor()
  await p.screenshot({ path: '.evidence/studio-switch.png' })
  await p.keyboard.press('Escape')
  await p.locator('.sharedProject').first().click()
  await click('显示全部任务')
  await click('回报进度')
  await p.locator('.lanTask textarea').fill('已核对')
  await click('同步进度')
  await p.waitForFunction(() => window.testShared.db.tasks[0].notes === '已核对')
  const report = await p.evaluate(() => window.calls.find((c) => c.op === 'shared_save'))
  assert.equal(report.payload.tasks[0].done, false)
  assert.equal(report.payload.rev, 'v1')
  await p.locator('.lanTask').getByText('提交任务', { exact: true }).click()
  await p
    .locator('.discussion')
    .getByText(/主机已升级/)
    .waitFor()
  await p.evaluate(() => {
    window.discussionAvailable = true
  })
  await p.locator('.discussion').getByText('重试').click()
  await p.getByLabel('评论内容').fill('保留这条评论草稿')
  await p.getByLabel('提交说明').fill('交付第一版')
  await p.getByLabel('成果链接或共享路径').fill('共享目录/第一版')
  await click('提交验收')
  await p.locator('.lanTask .workState').filter({ hasText: '待验收' }).waitFor()
  assert.equal(await p.locator('.lanTask').getByText('提交任务', { exact: true }).count(), 0)
  assert.equal(await p.evaluate(() => window.testShared.db.tasks[0].submission.text), '交付第一版')
  await p.locator('.lanTask').getByText('讨论', { exact: true }).click()
  assert.equal(await p.getByLabel('评论内容').inputValue(), '保留这条评论草稿')
  await p.keyboard.press('Escape')
  await p.evaluate(() => {
    window.testShared.db.tasks[0].submission.feedback = '请改镜头'
    window.testShared.rev += 'x'
  })
  await click('刷新项目')
  await p.locator('.lanTask').getByText('重新提交', { exact: true }).waitFor()
  await p.evaluate(() => {
    delete window.testShared.db.tasks[0].submission
    window.testShared.rev += 'x'
  })
  await click('刷新项目')
  await p.getByRole('button', { name: '回报进度', exact: true }).waitFor()
  assert.equal(await p.evaluate(() => window.testShared.db.tasks[0].done), false)
  assert.match(await p.locator('.sharedProject').first().innerText(), /AIGC321/)
  await click('共享目录')
  await p.getByText('分镜表.xlsx', { exact: true }).waitFor()
  assert.equal(await p.getByText('我的共享', { exact: true }).count(), 0)
  await p.locator('.studioSwitch .space').click()
  await p.locator('.studioPopover button').filter({ hasText: '通过邀请加入' }).click()
  await p.getByLabel('邀请链接', { exact: true }).waitFor()
  await click('共享目录')
  await p.locator('.studioSwitch .space').click()
  await p.locator('.studioPopover button').filter({ hasText: '海岸制作工作室' }).click()
  await p.locator('.remoteApp .kpis').waitFor()
  assert.equal(await p.locator('aside .nav').filter({ hasText: '协作项目' }).count(), 0)
  await click('我的任务')
  await p.locator('.memberStats').waitFor()
  assert.equal(await p.locator('.joinBox').count(), 0)
  await click('返回本机工作室')
  await p.getByText('我的本机项目', { exact: true }).first().waitFor()
  await p.locator('.studioSwitch .space').filter({ hasText: '管理员' }).waitFor()
  assert.equal(await p.locator('aside .nav').filter({ hasText: '协作项目' }).count(), 0)
  const statusButton = p.locator('.myStatus')
  const profileCount = () => p.evaluate(() => window.calls.filter((c) => c.op === 'profile').length)
  const changesBefore = await profileCount()
  await statusButton.click()
  const offlinePrompt = p.getByRole('dialog', { name: '确认让所有本机工作室下线？' })
  await offlinePrompt.waitFor()
  await p.screenshot({ path: '.evidence/status-confirm.png' })
  await offlinePrompt.getByRole('button', { name: '取消' }).click()
  assert.equal(await profileCount(), changesBefore)
  await statusButton.click()
  await p.keyboard.press('Escape')
  await offlinePrompt.waitFor({ state: 'hidden' })
  assert.equal(await profileCount(), changesBefore)
  await statusButton.click()
  await click('确认下线')
  await statusButton.filter({ hasText: '离线' }).waitFor()
  await statusButton.click()
  await p.getByRole('dialog', { name: '确认让所有本机工作室上线？' }).waitFor()
  assert.equal(await profileCount(), changesBefore + 1)
  await click('确认上线')
  await statusButton.filter({ hasText: '在线' }).waitFor()
  assert.equal(await profileCount(), changesBefore + 2)
  await p.locator('.studioSwitch .space').click()
  await click('查找已授权项目')
  assert.equal(await p.locator('aside .nav').filter({ hasText: '协作项目' }).count(), 0)
  console.log('底部状态二次确认、取消、Escape、上下线单次提交、侧栏精简与工作室入口通过')
  await p.locator('.memberStats').waitFor()
  await click('制作总览')
  await p.locator('.remoteApp .kpis').waitFor()
  assert.deepEqual(await p.locator('.kpi b').allTextContents(), ['1', '1', '0', '0'])
  assert.match(await p.locator('.scopeNote').innerText(), /2 个项目/)
  assert.equal(await p.locator('.remoteApp').getByText('我的本机项目').count(), 0)
  assert.equal(await p.locator('.remoteApp').getByText('成员权限').count(), 0)
  await p.screenshot({ path: '.evidence/shared-dashboard.png' })
  await click('导出 Excel')
  await p.waitForFunction(() => !!window.sharedWorkbook)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Buffer.from(await p.evaluate(() => window.sharedWorkbook)))
  const list = workbook.getWorksheet('项目清单')
  assert.equal(list.rowCount, 2)
  const cells = JSON.stringify(workbook.worksheets.map((sheet) => sheet.getSheetValues()))
  assert.match(cells, /烟雨长河/)
  assert.doesNotMatch(cells, /海岸日记|我的本机项目/)
  console.log('Excel 工作簿回读通过，仅有一个已授权导出的项目')
  await p.locator('.toast').click()
  await p.locator('.remoteApp .nav').filter({ hasText: '剧本池' }).click()
  await p.getByText('海岸日记', { exact: true }).click()
  assert.equal(
    await p
      .getByRole('dialog')
      .getByRole('button', { name: /删除|邀请|保存/ })
      .count(),
    0,
  )
  assert.equal(await p.getByLabel('剧目名称').isDisabled(), true)
  await click('取消')
  await click('导演制作')
  await p.getByText('烟雨长河', { exact: true }).first().click()
  await p.getByLabel('项目备注').fill('协作工作台修改')
  await p.getByLabel('资产负责人').selectOption('m2')
  await p.screenshot({ path: '.evidence/shared-edit.png' })
  await click('保存')
  await p.waitForFunction(() => window.testShared.db.projects[0].notes === '协作工作台修改')
  assert.equal(await p.evaluate(() => window.testShared.db.tasks[0].assignee), 'm2')
  await p.locator('.modal').waitFor({ state: 'hidden' })
  await click('资产组')
  await p.locator('.entry').first().click()
  assert.equal(await p.getByRole('button', { name: '删除任务' }).count(), 0)
  await click('取消')
  await p.evaluate(() => {
    window.testShared.rights.remote.assign = false
    window.testShared.mine = ['r1']
    window.testShared.rev += 'a'
  })
  await p.getByTitle('刷新协作工作室').click()
  await p.waitForFunction(() => window.calls.filter((c) => c.op === 'shared_view').length >= 4)
  await p.locator('.entry').first().click()
  await p.getByRole('dialog', { name: '回报进度' }).waitFor()
  await p.getByLabel('任务备注').fill('日历回报')
  await click('同步进度')
  await p.waitForFunction(() => window.testShared.db.tasks[0].notes === '日历回报')
  await p.locator('.modal').waitFor({ state: 'hidden' })
  await click('制作排期')
  await p.locator('.entry').first().waitFor()
  await p.getByPlaceholder('搜索剧名、编号、负责人').fill('我的本机项目')
  await p.getByText('没有找到相关项目').waitFor()
  await p.keyboard.press('Escape')
  await p.evaluate(() => {
    window.testShared.db.projects.pop()
    delete window.testShared.rights.second
    window.testShared.rev += 'y'
  })
  await p.getByTitle('刷新协作工作室').click()
  await p.locator('.scopeNote').filter({ hasText: '1 个项目' }).waitFor()
  await p.evaluate(() => {
    const d = window.testShared
    d.rights.remote = Object.fromEntries(Object.keys(d.rights.remote).map((k) => [k, false]))
    d.mine = []
    d.db.tasks = []
    d.rev += 'locked'
  })
  await p.getByTitle('刷新协作工作室').click()
  await p.locator('aside .nav').filter({ hasText: '制作排期' }).waitFor({ state: 'hidden' })
  await p.locator('.remoteApp .kpis').waitFor()
  assert.equal(
    await p
      .locator('aside .nav')
      .filter({ hasText: /资产组|剪辑组|交片日历|完成结项|成员权限|数据管理|剧本池/ })
      .count(),
    0,
  )
  assert.equal(await p.getByRole('button', { name: '导出 Excel' }).count(), 0)
  if (await p.locator('.toast').isVisible()) await p.locator('.toast').click()
  await p.screenshot({ path: '.evidence/member-readonly.png' })
  console.log('权限变更后页面回退与菜单收缩通过')
  await p.evaluate(() => {
    window.hostOffline = true
    window.deviceStatus.peers.push({ id: 'f'.repeat(64), name: '直连测试同事', ip: '192.168.1.54' })
  })
  await p.getByTitle('刷新协作工作室').click()
  await p
    .getByText(/模拟工作室主机离线/)
    .first()
    .waitFor()
  await click('成员列表')
  await p.getByLabel('搜索局域网成员').waitFor()
  assert.equal(await p.locator('.directoryPage').getByText('添加成员').count(), 0)
  await p.getByLabel('搜索局域网成员').fill('直连测试')
  await p.locator('.directoryRow').filter({ hasText: '直连测试同事' }).getByText('发消息').click()
  await p.getByText('局域网直连 · 无需群主在线').waitFor()
  await p.getByLabel('输入消息').waitFor()
  console.log('协作主机断连时仍可搜索局域网成员并进入直连会话')
  await click('返回本机工作室')
  await p.getByText('我的本机项目', { exact: true }).first().waitFor()
  console.log('成员权限保存、授权总览、只读详情、编辑派单、日历、搜索、撤权后刷新和返回本机通过')
  await p.evaluate(() => {
    window.deviceStatus.online = true
    window.deviceStatus.peers = [
      { id: 'a'.repeat(64), name: '夏雨', ip: '192.168.1.55', grant: { member: 'm1' } },
      { id: 'b'.repeat(64), name: '林清', ip: '192.168.1.56', grant: { member: 'm2' } },
      {
        id: 'c'.repeat(64),
        grant: { id: 'c'.repeat(64), alias: '周可', member: '', access: 0, inbox: false },
      },
    ]
  })
  await click('成员权限')
  await p.getByRole('button', { name: '刷新成员' }).waitFor()
  await p.locator('.nearbyMembers button').filter({ hasText: '周可' }).click()
  await p.getByRole('dialog').getByRole('button', { name: '添加成员', exact: true }).click()
  await click('成员列表')
  await p.locator('.directoryRow').filter({ hasText: '周可' }).getByText('发消息').waitFor()
  await p.locator('.directoryRow').filter({ hasText: '夏雨' }).getByText('发消息').click()
  await p.getByLabel('输入消息').fill('已整理好第一集的分镜，请确认。')
  await click('发送')
  await p.getByTitle('打开 场景预览.png').click()
  await p.getByTitle('下载到本地 场景预览.png').click()
  await p.waitForFunction(() =>
    ['download', 'preview'].every((op) =>
      window.calls.some((c) => c.op === op && c.payload.path?.[0] === '.chat'),
    ),
  )
  await click('发起群聊')
  await p.getByLabel('群聊名称').fill('分镜制作组')
  await p.locator('.chatChoices button').nth(0).click()
  await p.locator('.chatChoices button').nth(1).click()
  await click('创建群聊（2）')
  await p.locator('.threadTop').filter({ hasText: '分镜制作组' }).waitFor()
  await p.getByLabel('输入消息').fill('下午一起确认这组场景。')
  await click('发送')
  await p.getByTitle('分享文件').click()
  await p.getByTitle('分享目录').click()
  await p.getByTitle('打开 分镜参考').waitFor()
  await p.setViewportSize({ width: 1000, height: 680 })
  assert.ok(await p.locator('.chatGrid').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.getByTitle('置顶会话').click()
  await click('置顶')
  assert.equal(await p.locator('.rooms>button').count(), 1)
  await p.getByTitle('搜索聊天记录').click()
  await p.getByLabel('查找聊天记录').fill('下午')
  await p.locator('.chatMatches').getByText('下午一起确认这组场景。').waitFor()
  await p.getByTitle('关闭记录').click()
  await p.getByTitle('查看会话文件').click()
  await p.locator('.chatMatches').getByTitle('打开 第一集.pdf').waitFor()
  await p.getByTitle('关闭记录').click()
  await p.getByLabel('输入消息').fill('下次继续')
  await p.locator('.messages').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await p.screenshot({ path: '.evidence/chat-group.png' })
  await click('共享目录')
  await click('会话文件')
  await p.getByLabel('搜索会话文件').fill('第一集')
  await p.getByTitle('打开 第一集.pdf').waitFor()
  assert.equal(await p.locator('.conversationFiles .attachment').count(), 1)
  await click('平铺')
  await p.locator('.conversationFiles.tiles').waitFor()
  await p.getByLabel('搜索会话文件').fill('')
  assert.ok(await p.locator('.scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.screenshot({ path: '.evidence/chat-files.png' })
  await p.locator('.nav').filter({ hasText: '消息' }).click()
  await p.getByLabel('输入消息').waitFor()
  assert.equal(await p.getByLabel('输入消息').innerText(), '下次继续')
  await p.locator('.nav').filter({ hasText: '剧本池' }).click()
  await p.getByText('我的本机项目', { exact: true }).first().click()
  await click('＋ 关联英文版')
  await click('取消关联')
  await click('＋ 关联英文版')
  await p.getByText('English Final.docx · 待保存').waitFor()
  await click('保存')
  await p.locator('.enBadge').filter({ hasText: '英文版 1' }).first().click()
  assert.equal(await p.getByLabel('English Final.docx 稿件类型').inputValue(), 'en')
  await p.locator('.scriptVersions .file').click()
  await p.waitForFunction(() => window.openedFile === 'en-file')
  await p.locator('.scriptVersions').screenshot({ path: '.evidence/english-versions.png' })
  await p.getByLabel('English Final.docx 稿件类型').selectOption('original')
  await click('保存')
  await p.getByText('我的本机项目', { exact: true }).first().waitFor()
  assert.equal(await p.locator('.enBadge').count(), 0)
  console.log('英文版手动关联、取消、保存、打开与稿件类型纠正通过')
  console.log('权限页发现并添加离线设备、名单私聊、群聊、文件和目录分享、直接打开与下载通过')
  assert.deepEqual(errors, [])
  console.log(
    '局域网界面通过：多人文件汇总、只读与指定读写、目录权限、在线离线名单、手动发现、搜索、设备切换、多人邀请、批量直接添加、个人统计、上线、备注授权与撤销、关联、互传、目录、复制粘贴、拖放、回报及窄屏',
  )
} catch (e) {
  console.error(errors)
  await p.screenshot({ path: '.evidence/lan-error.png' })
  throw e
} finally {
  await browser.close()
  server.httpServer.close()
}
