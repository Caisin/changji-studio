import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  identify,
  isEnglish,
  linkEnglish,
  projectCode,
  empty,
  rename,
  importFiles,
  move,
  weekTotal,
  add,
  monthDays,
  monday,
  csv,
  due,
} from '../src/model'
const file = (name: string, id: string) => ({ name, id, hash: 'hash' + id })
test('文件命名、别名、跨年、误判与元数据', () => {
  const d = empty()
  rename(d, 'd0', '林澈')
  rename(d, 'd0', '新导演')
  assert.throws(() => rename(d, 'd1', '林澈'))
  const r = identify('AIGC_1234 林澈12.25接小满《回声》全60集-编剧陈雨-翻译版.docx', d, '2026-01-03')
  assert.deepEqual(r, {
    code: 'AIGC1234',
    title: '回声',
    english: false,
    dir: 'd0',
    date: '2025-12-25',
    episodes: 60,
    chief: '小满',
    writer: '陈雨',
    translation: true,
  })
  assert.equal(identify('《林澈》2026-02-30.pdf', d).dir, '')
  assert.equal(identify('《林澈》2026-02-30.pdf', d).date, '')
})
test('合并、去重、翻译日期优先、手动锁定与展示排期隔离', () => {
  const d = empty()
  const a = file('AIGC-001《雪山》2026-05-04.pdf', 'a'),
    b = file('AIGC001_导演一组_翻译版_2026-04-30《雪山》.docx', 'b')
  assert.deepEqual(importFiles(d, [a, b, a]), { count: 2, merged: 1, assigned: 1 })
  const [p] = d.projects
  assert.equal(p.start, '2026-04-30')
  assert.equal(p.stage, 'active')
  p.locked = true
  p.start = '2026-01-31'
  p.schedule = '2026-03-01'
  importFiles(d, [file('AIGC001_翻译版_2026-05-10.pdf', 'c')])
  assert.equal(due(p), '2026-03-02')
  assert.equal(p.schedule, '2026-03-01')
})
test('交片、结项、恢复、周统计', () => {
  const d = empty()
  importFiles(d, [file('《落日》12集.txt', '1')])
  const p = d.projects[0]
  assert.equal(p.stage, 'pool')
  move(p, 'active', 'd0')
  move(p, 'film', 'd0', '2026-01-04')
  move(p, 'done')
  assert.equal(weekTotal(d, '2025-12-29'), 12)
  assert.equal(weekTotal(d, '2026-01-05'), 0)
  move(p, 'film')
  assert.equal(p.film, '2026-01-04')
  move(p, 'active')
  assert.equal(weekTotal(d, '2026-01-04'), 0)
  move(p, 'pool')
  assert.equal(p.dir, '')
})
test('闰日和跨年排期', () => {
  assert.equal(add('2024-02-28', 1), '2024-02-29')
  assert.equal(monday('2026-01-01'), '2025-12-29')
  assert.equal(monthDays('2026-03-29').length, 42)
})
test('CSV 转义和公式前缀', () => {
  const d = empty()
  importFiles(d, [file('《=42》.pdf', 'a')])
  d.projects[0].notes = 'a,"b"'
  assert.ok(csv(d).includes("'=42"))
  assert.ok(csv(d).includes('"a,""b"""'))
})

test('海外、国内与普通编号保留前导零，同区合并、跨区隔离', () => {
  const d = empty()
  assert.equal(projectCode(' 海外_aigc-001 '), '海外AIGC001')
  assert.equal(projectCode('国内 AIGC_001'), '国内AIGC001')
  assert.equal(identify('国内AIGC-001_春江_全12集.pdf', d).title, '春江')
  assert.equal(identify('编号：0123《春江》.pdf', d).code, 'AIGC0123')
  assert.equal(identify('《海外AIGC001》.docx', d).code, '')
  assert.equal(identify('海外AIGC1234567《春江》.txt', d).code, '')
  const files = [
    '海外AIGC001',
    '国内AIGC001',
    'AIGC-001',
    '海外 AIGC_001',
    '国内-AIGC-001',
    'AIGC001',
  ].map((n, i) => file(n + '_《春江》.docx', String(i)))
  assert.deepEqual(importFiles(d, files), { count: 6, merged: 3, assigned: 0 })
  assert.deepEqual(
    d.projects.map((p) => [p.code, p.files.length]),
    [
      ['AIGC001', 2],
      ['国内AIGC001', 2],
      ['海外AIGC001', 2],
    ],
  )
})
test('海外英文版按完整编号合并、原稿优先，支持无编号关联和历史稿件纠正', () => {
  const d = empty()
  rename(d, 'd0', '林澈')
  importFiles(d, [
    file('海外AIGC-018_EN《Echo》林澈12.31.docx', 'en'),
    file('海外AIGC018《回声》2026.02.03全32集.docx', 'cn'),
    file('国内AIGC018《回声》.docx', 'dom'),
  ])
  assert.equal(d.projects.length, 2)
  const p = d.projects[1]
  assert.equal(p.code, '海外AIGC018')
  assert.equal(p.title, '回声')
  assert.equal(p.episodes, 32)
  assert.equal(p.stage, 'pool')
  assert.equal(p.start, '2026-02-03')
  importFiles(d, [file('海外AIGC018英文版林澈2026.08.08.docx', 'en2')])
  assert.equal(p.start, '2026-02-03')
  assert.equal(p.files.filter(isEnglish).length, 2)
  assert.equal(identify('Ben《EN》.docx', d).english, false)
  assert.equal(identify('海外AIGC018_English_Echo.docx', d).title, 'Echo')
  assert.equal(isEnglish({ ...p.files[0], english: false }), false)
  assert.equal(isEnglish({ ...p.files[0], english: undefined }), true)
  const extra = file('Echo v3.pdf', 'extra')
  assert.equal(linkEnglish(d, p, [extra]).filter(isEnglish).length, 3)
  assert.throws(() => linkEnglish(d, p, [extra, extra]))
  assert.throws(() => linkEnglish(d, p, [file('国内AIGC018英文稿.docx', 'wrong')]))
  assert.throws(() => linkEnglish(d, p, [p.files[0]]))
})
