import { chromium } from 'playwright'
import { preview } from 'vite'
import fs from 'node:fs'
import assert from 'node:assert/strict'
fs.mkdirSync('.evidence', { recursive: true })
const srv = await preview({ preview: { port: 4186, host: '127.0.0.1', open: false } })
const c = await chromium.launch({ channel: 'chrome' })
const p = await c.newPage({ viewport: { width: 1320, height: 890 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
try {
  await p.goto(srv.resolvedUrls.local[0])
  await p.waitForSelector('.kpi', { timeout: 12000 })
  for (const [width, height, file] of [
    [1320, 890, 'ui'],
    [1000, 680, 'small'],
  ]) {
    await p.setViewportSize({ width, height })
    await p.screenshot({ path: '.evidence/' + file + '.png' })
    for (const selector of ['nav', '.tableWrap', '.scroll']) {
      const fits = await p
        .locator(selector)
        .first()
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            (el.tagName !== 'NAV' || el.clientHeight >= el.scrollHeight),
        )
      assert.ok(fits, selector + ' 在窗口 ' + width + '×' + height + ' 出现截断')
    }
  }
  await p.setViewportSize({ width: 1320, height: 890 })
  await p.locator('.kpi.k2').click()
  assert.equal(await p.locator('tbody tr').count(), 4)
  await p.locator('.nav').filter({ hasText: '制作排期' }).click()
  await p.locator('select').selectOption('12')
  assert.equal(await p.locator('.calendar').count(), 12)
  await p.locator('select').selectOption('1')
  await p.screenshot({ path: '.evidence/calendar.png' })
  await p.locator('.nav').filter({ hasText: '交片日历' }).click()
  await p.locator('.heading select').selectOption('0')
  assert.equal(await p.locator('.cell').count(), 7)
  assert.deepEqual(errors, [])
  console.log('两种窗口布局、临期与超期筛选、全年排期与周交片日历检查通过')
} finally {
  await c.close()
  srv.httpServer.close()
}
