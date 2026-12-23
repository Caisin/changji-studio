import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const srv = await preview({ preview: { port: 4185, host: '127.0.0.1', open: false } })
const c = await chromium.launch({ channel: 'chrome' })
const p = await c.newPage({ viewport: { width: 1280, height: 835 } })
p.setDefaultTimeout(8000)
let errors = []
p.on('pageerror', (e) => errors.push(e.message))
const click = async (name) => p.getByRole('button', { name, exact: true }).last().click()
const nav = async (name) => p.locator('.nav').filter({ hasText: name }).click()
const field = (name) =>
  p.locator('label').filter({ hasText: name }).locator('input,select,textarea').first()
const db = () => p.evaluate(() => JSON.parse(localStorage.getItem('local-db') || 'null'))
fs.mkdirSync('.evidence', { recursive: true })
try {
  await p.goto(srv.resolvedUrls.local[0])
  await click('进入我的工作室')
  await nav('数据管理')
  const file = p.getByLabel('选择导入清单')
  const d = await p.evaluate(() => {
    const d = new Date()
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    ].join('-')
  })
  const legacy = {
    dirs: { g1: '陈导' },
    teamNames: { a1: '资产一组' },
    projects: [{ name: '水面', id: 'AIGC-321', stage: 'dir', g: 'g1', ep: 12, start: d, note: '补拍' }],
    teamItems: [{ scope: 'a1', sourceId: 'AIGC-321', state: '资产制作中', date: d }],
  }
  const upload = () =>
    file.setInputFiles({
      name: 'state.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(legacy)),
    })
  await upload()
  await p
    .getByText(/新增 1 部剧目/)
    .first()
    .waitFor()
  assert.equal(await db(), null)
  await click('取消')
  await upload()
  await click('确认导入')
  assert.equal((await db()).projects[0].notes, '补拍')
  await nav('资产组')
  await p.getByTitle('管理成员 资产一组').click()
  for (const name of ['小满', '夏初', '阿晨']) {
    await field('成员姓名').fill(name)
    if (name === '小满') await field('每周可用工时').fill('2')
    await click('添加成员')
    await p.getByTitle('删除成员 ' + name).waitFor()
  }
  await click('关闭')
  await p.locator('.cell.today .entry').first().click()
  await field('任务负责人').selectOption({ label: '小满' })
  await field('工序').fill('场景建模')
  await field('预计工时').fill('12')
  await p.getByLabel('夏初', { exact: true }).check()
  await p.getByLabel('拆分集数').fill('4')
  await p.getByText(/超过可用 2 小时/).waitFor()
  await p.screenshot({ path: '.evidence/split.png' })
  await click('保存并拆分')
  const before = await db()
  assert.equal(before.tasks.length, 2)
  assert.equal(before.tasks[0].toEp, 4)
  assert.equal(before.tasks[1].fromEp, 5)
  await click('每周负荷')
  await p.getByText(/超出 10 小时/).waitFor()
  await p.screenshot({ path: '.evidence/load.png' })
  await p.keyboard.press('Escape')
  await nav('导演制作')
  await p.locator('tbody tr').first().click()
  await field('资产负责人').selectOption({ label: '阿晨' })
  await click('保存')
  await p.getByText(/将调整以下 2 条/).waitFor()
  assert.deepEqual((await db()).tasks, before.tasks)
  await click('返回修改')
  await click('保存')
  await click('确认派单')
  assert.ok((await db()).tasks.every((t) => t.assignee === before.members[2].id))
  await p.reload()
  await nav('操作日志')
  await click('撤销改派')
  assert.deepEqual((await db()).tasks, before.tasks)
  await nav('导演制作')
  await click('陈导')
  await click('删除导演')
  await field('关联记录处理方式').selectOption('d0')
  await click('确认删除')
  assert.equal((await db()).projects[0].dir, 'd0')
  await nav('资产组')
  await click('删除资产组')
  await field('关联记录处理方式').selectOption('a1')
  await click('确认删除')
  assert.ok((await db()).tasks.every((t) => t.group === 'a1'))
  await nav('剪辑组')
  await click('删除剪辑组')
  await click('确认删除')
  assert.ok(!(await db()).groups.find((g) => g.id === 'e0'))
  await nav('数据管理')
  await file.setInputFiles('.evidence/成员测试.xlsx')
  await p
    .getByText(/新增 1 部剧目/)
    .first()
    .waitFor()
  await click('确认导入')
  assert.equal((await db()).projects.length, 2)
  await p.reload()
  await nav('资产组')
  await p.screenshot({ path: '.evidence/quick-delete.png' })
  await p.locator('.cell.today .entry').first().click()
  await click('新增工序')
  await field('工序').fill('材质检查')
  await click('创建工序')
  assert.equal((await db()).tasks.at(-1).step, '材质检查')
  assert.equal((await db()).tasks[0].step, '场景建模')
  assert.deepEqual(errors, [])
  console.log(
    '历史迁移预览与取消、Excel 导入、工时与协作、任务拆分、批量预览及撤销、三类直接删除与转交通过',
  )
} catch (e) {
  console.error(errors)
  await p.screenshot({ path: '.evidence/operations-failure.png' })
  throw e
} finally {
  await c.close()
  srv.httpServer.close()
}
