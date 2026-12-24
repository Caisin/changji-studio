// Exercise the packaged UI with a synthetic local workspace only.
import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const server = await preview({ preview: { host: '127.0.0.1', port: 4197 } })
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1240, height: 810 } })
fs.mkdirSync('.evidence', { recursive: true })
p.setDefaultTimeout(4500)
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
const button = (name) => p.getByRole('button', { name, exact: true }).click()
const field = (label, el = 'select') =>
  p.locator('[role=dialog] label').filter({ hasText: label }).locator(el)
const center = () => p.locator('.nav').filter({ hasText: '任务中心' }).click()
try {
  await p.addInitScript(() => {
    if (!localStorage.getItem('local-db')) {
      localStorage.setItem('mode', 'real')
      localStorage.setItem(
        'local-db',
        JSON.stringify({
          version: 1,
          rev: 1,
          groups: [
            { id: 'd0', name: '林导演', aliases: [] },
            { id: 'a0', name: '资产一组', aliases: [] },
            { id: 'e0', name: '剪辑一组', aliases: [] },
          ],
          members: [{ id: 'm1', group: 'e0', name: '夏雨' }],
          projects: [
            {
              id: 'p1',
              title: '星河',
              code: '海外AIGC22',
              episodes: 12,
              chief: '',
              writer: '',
              dir: 'd0',
              stage: 'active',
              start: '2026-12-22',
              original: '2026-12-22',
              schedule: '2026-12-22',
              film: '',
              locked: false,
              files: [],
              art: 1,
              notes: '',
            },
          ],
          tasks: [],
          marks: {},
          actual: {},
          logs: [],
          seen: [],
        }),
      )
    }
  })
  await p.goto(server.resolvedUrls.local[0])
  await center()
  await button('管理任务类型')
  for (const type of ['资产', '剪辑', '顺场'])
    assert.ok(
      (
        await p.getByPlaceholder('填写类型名称').evaluateAll((els) => els.map((el) => el.value))
      ).includes(type),
    )
  await button('添加类型')
  await p.getByPlaceholder('填写类型名称').last().fill('混音')
  await button('保存')
  await button('分配任务')
  await field('任务类型').selectOption('顺场')
  await field('任务名称', 'input').fill('核对首集场次')
  await field('执行小组').selectOption('e0')
  await field('任务负责人').selectOption('m1')
  await button('确认派单')
  await button('提交任务')
  await field('提交说明', 'textarea').fill('首集检查完毕，附场次对照表')
  await field('成果链接或共享路径', 'input').fill('共享目录/星河/场次.xlsx')
  await button('提交验收')
  await button('验收任务')
  await p.screenshot({ path: '.evidence/task-review.png' })
  await button('退回修改')
  await p.locator('.toast').filter({ hasText: '退回时请填写修改意见' }).waitFor()
  await field('验收意见', 'textarea').fill('请补最后一场')
  await button('退回修改')
  await button('重新提交')
  await p.getByText(/退回意见.*请补最后一场/).waitFor()
  await field('提交说明', 'textarea').fill('已补齐最后一场')
  await button('提交验收')
  await button('验收任务')
  await button('验收通过')
  await p.locator('tbody').getByText('已完成').waitFor()
  await p.reload()
  await center()
  await p.locator('tbody').getByText('已完成').waitFor()
  await button('分配任务')
  await field('任务类型').selectOption('混音')
  await field('任务类型').selectOption('')
  await p.getByPlaceholder('如 音效设计').fill('声音设计')
  await field('任务名称', 'input').fill('制作片尾音效')
  await button('确认派单')
  await p.getByLabel('搜索任务').fill('夏雨')
  assert.equal(await p.locator('tbody tr').count(), 1)
  await p.getByLabel('搜索任务').fill('')
  await p.getByLabel('筛选任务类型').selectOption('声音设计')
  assert.equal(await p.locator('tbody tr').count(), 1)
  await p.getByLabel('筛选任务类型').selectOption('')
  await p.screenshot({ path: '.evidence/task-center.png' })
  assert.deepEqual(errors, [])
  console.log('任务类型、派单、提交、退回、重提、验收与筛选通过')
} catch (e) {
  console.error(errors, (await p.locator('body').innerText()).slice(-460))
  await p.screenshot({ path: '.evidence/tasks-fail.png' })
  throw e
} finally {
  await browser.close()
  server.httpServer.close()
}
