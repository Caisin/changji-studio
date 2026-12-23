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
        if (cmd === 'workspace') return { db, root: '临时工作室', missing: [] }
        if (cmd !== 'network') return 1
        calls.push({ op, payload })
        switch (op) {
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
          case 'invites':
            return roster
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
          case 'tasks':
            return {
              rev: 4,
              stats: { projects: 1, episodes: 8, completed: 0, tasks: 1 },
              projects: [
                {
                  id: 'remote',
                  title: '烟雨长河',
                  code: 'AIGC-321',
                  episodes: 8,
                  stage: 'active',
                  start: '2026-02-01',
                },
              ],
              rows: [
                {
                  id: 't1',
                  name: '夏雨',
                  pid: 'remote',
                  title: '烟雨长河',
                  day: '2026-02-09',
                  notes: '确认分镜',
                  done: false,
                },
              ],
            }
          default:
            return { count: 1 }
        }
      },
    }
  })
  await p.goto(server.resolvedUrls.local[0])
  await p.locator('.nav').filter({ hasText: '局域网协作' }).click()
  const people = p.locator('.lanRoster[aria-label="工作室成员"] button')
  const states = p.locator('.lanPresence')
  const search = p.getByLabel('搜索成员、分组或设备')
  await p.getByText('成员列表', { exact: true }).waitFor()
  assert.deepEqual(await states.allTextContents(), ['离线', '离线'])
  await search.fill('林清')
  assert.equal(await people.count(), 1)
  await search.fill('资产一组')
  assert.equal(await people.count(), 2)
  await search.fill('')
  await people.filter({ hasText: '夏雨' }).click()
  await click('上线并刷新')
  await p.locator('.lanEmpty button').filter({ hasText: '夏雨的 Mac' }).click()
  assert.equal(await p.locator('.lanGrant select').first().inputValue(), 'm1')
  assert.equal(await p.evaluate(() => window.calls.some((c) => c.op === 'grant')), false)
  await p.getByPlaceholder(/如 张宁/).fill('夏雨 · 资产')
  await p.locator('.lanGrant select').first().selectOption('m1')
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
  await click('添加所选 · 2')
  await p.getByText('已添加', { exact: true }).first().waitFor()
  await click('复制分享链接')
  const link = await p.getByLabel('项目分享链接').inputValue()
  assert.match(link, /^changji:\/\/join\//)
  await p.screenshot({ path: '.evidence/lan-invite.png' })
  await click('取消')
  await p.evaluate((link) => (window.deviceStatus.pending = link), link)
  await click('确认加入')
  await p.locator('.memberStats').waitFor()
  assert.deepEqual(await p.locator('.memberStats b').allTextContents(), ['1', '8', '1', '0'])
  assert.equal(await p.getByText('我的本机项目').count(), 0)
  assert.equal(await p.getByText('工作室设置').count(), 0)
  assert.equal(
    await p.getByRole('button', { name: /删除剧本|剧本回收站|恢复到剧本池|确认删除/ }).count(),
    0,
  )
  assert.equal(await p.locator('.poolRemove').count(), 0)
  assert.equal(await p.getByText('备注与授权').count(), 0)
  assert.equal(await p.locator('.sharedProject').count(), 1)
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
  await p.locator('.lanTask input').check()
  await click('同步进度')
  const report = await p.evaluate(() => window.calls.find((c) => c.op === 'report'))
  assert.equal(report.payload.done, true)
  assert.equal(report.payload.rev, 4)
  assert.match(await p.locator('.sharedProject').innerText(), /AIGC321/)
  await click('共享文件')
  await p.getByText('分镜表.xlsx', { exact: true }).waitFor()
  assert.equal(await p.getByText('我的共享', { exact: true }).count(), 0)
  await p.locator('.studioSwitch .space').click()
  await p.locator('.studioPopover button').filter({ hasText: '通过邀请加入' }).click()
  await p.getByLabel('邀请链接', { exact: true }).waitFor()
  await click('共享文件')
  await p.locator('.studioSwitch .space').click()
  await p.locator('.studioPopover button').filter({ hasText: '海岸制作工作室' }).click()
  await p.locator('.memberStats').waitFor()
  assert.equal(await p.locator('.joinBox').count(), 0)
  await click('返回本机工作室')
  await p.getByText('我的本机项目', { exact: true }).first().waitFor()
  await p.locator('.studioSwitch .space').filter({ hasText: '管理员' }).waitFor()
  await p.locator('.myStatus').click()
  await p.locator('.myStatus').filter({ hasText: '离线' }).waitFor()
  await p.locator('.myStatus').click()
  await p.locator('.myStatus').filter({ hasText: '在线' }).waitFor()
  await click('协作项目')
  await p.locator('.memberStats').waitFor()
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
