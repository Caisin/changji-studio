import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  blank,
  recycleProject,
  csv,
  importFiles,
  empty,
  move,
  saveMember,
  dispatch,
  splitTask,
  taskChanges,
  canUndo,
  undoDispatch,
  removeMember,
  workload,
  conflicts,
  relocate,
  assertAssignments,
} from '../src/model'
import { readLedger, legacyPreview, preview } from '../src/interchange'
import { excelBytes } from '../src/excel'
function setup() {
  const db = empty(),
    p = { ...blank(), title: '新月', code: 'AIGC-801', episodes: 10 }
  db.projects.push(p)
  move(p, 'active', 'd0')
  const x = saveMember(db, 'a0', '一'),
    y = saveMember(db, 'a0', '二'),
    z = saveMember(db, 'a0', '三')
  x.capacity = 3
  dispatch(db, p.id, 'a', 'a0', x.id)
  const t = db.tasks[0]
  Object.assign(t, { day: '2026-01-04', end: '2026-01-05', hours: 8, step: '设计', helpers: [y.id] })
  return { db, p, x, y, z, t }
}
test('跨周工时、协作、改期、超量、暂停隔离与成员退出', () => {
  const { db, p, x, y, z, t } = setup()
  assert.equal(workload(db, x, t.day).used, 4)
  assert.equal(workload(db, y, t.end!).used, 4)
  assert.match(conflicts(db, t).join(''), /超过/)
  assert.equal(relocate(t, '2026-02-01').end, '2026-02-02')
  move(p, 'pool')
  assert.equal(workload(db, y, t.end!).paused, 1)
  assert.equal(workload(db, y, t.day).used, 0)
  move(p, 'active', 'd0')
  removeMember(db, y.id, z.id)
  assert.deepEqual(t.helpers, [z.id])
  removeMember(db, x.id, z.id)
  assert.equal(t.assignee, z.id)
  assert.deepEqual(t.helpers, [])
  assertAssignments(db)
})
test('按集拆分，部分改派后整批撤销，后续编辑阻止历史覆盖', () => {
  const { db, p, z, t } = setup()
  assert.throws(() => splitTask(db, t, 10))
  splitTask(db, t, 3)
  assert.deepEqual(
    db.tasks.map((v) => [v.fromEp, v.toEp, v.hours]),
    [
      [1, 3, 2.4],
      [4, 10, 5.6],
    ],
  )
  assert.match(conflicts(db, db.tasks[0]).join(''), /同期/)
  const before = structuredClone(db)
  dispatch(db, p.id, 'a', 'a0', z.id)
  db.logs.push({ time: 'now', text: '改派', changes: taskChanges(before, db) })
  assert.equal(db.logs[0].changes?.length, 2)
  const current = JSON.parse(JSON.stringify(db))
  current.tasks[1].done = true
  assert.equal(canUndo(current, current.logs[0]), false)
  assert.throws(() => undoDispatch(current, 0))
  undoDispatch(db, 0)
  assert.deepEqual(db.tasks, before.tasks)
  assert.equal(canUndo(db, db.logs[0]), false)
})
test('工作簿跨工作室导入，保留集数区间、协作成员、工时与周统计，重导不覆盖', async () => {
  const { db, t } = setup()
  splitTask(db, t, 4)
  db.actual['2026-01-04'] = 0
  const bytes = await excelBytes(db)
  const file = new File([bytes], '工作簿.xlsx')
  const a = await readLedger(empty(), file)
  assert.equal(a.db.actual['2026-01-04'], 0)
  assert.equal(a.db.tasks[0].toEp, 4)
  assert.equal(a.db.tasks[0].step, '设计')
  assert.equal(a.db.members[0].capacity, 3)
  assert.equal(a.db.tasks[1].helpers?.[0], a.db.members[1].id)
  assert.equal(a.db.tasks[1].end, '2026-01-05')
  const b = await readLedger(a.db, file)
  assert.ok(!b.changed)
  assert.equal(b.db.tasks.length, 2)
  assert.ok(b.warnings.some((w) => w.includes('已存在编号')))
})
test('原版字段映射保留项目、导演、组别、交片、备注、任务、标注和配对副本', () => {
  const p = legacyPreview(empty(), {
    projects: [
      {
        id: 'AIGC-300',
        name: '秋日',
        ep: 20,
        g: 'x',
        stage: 'done',
        start: '2026-01-01',
        filmDate: '2026-02-01',
        calDate: '2026-01-15',
        noteTags: [{ text: '甲' }],
      },
    ],
    dirs: { x: '林导' },
    teamNames: { a1: '设计部' },
    teamItems: [{ scope: 'a1', sourceId: 'AIGC-300', date: '2026-01-02', state: '资产已完成' }],
    calPastes: ['all', 'x'].map((scope) => ({
      pairId: '1',
      scope,
      sourceId: 'AIGC-300',
      date: '2026-01-20',
    })),
    filmWeekActuals: { '2026-01-26': '20' },
    teamCalNotes: { a1: { '2026-01-04': [{ text: '校对' }] } },
  })
  assert.equal(p.db.projects[0].notes, '甲')
  assert.equal(p.db.projects[0].schedule, '2026-01-15')
  assert.equal(p.db.projects[0].film, '2026-02-01')
  assert.equal(p.db.tasks.length, 2)
  assert.equal(p.db.tasks[0].done, true)
  assert.equal(p.db.actual['2026-02-01'], 20)
  assert.equal(Object.values(p.db.marks)[0].text, '校对')
  assert.ok(p.db.groups.some((g) => g.name === '林导' && g.id === p.db.projects[0].dir))
})
test('导入预览显示缺编号、重名及日期冲突，原库无副作用', () => {
  const db = empty()
  const result = preview(db, {
    projects: [{ 剧名: '相同', 起算日: '2026-03-01', 排期展示日: '2026-02-28' }, { 剧名: '相同' }],
    members: [],
    tasks: [],
    weeks: [],
  })
  for (const s of ['缺少编号', '重名', '早于']) assert.ok(result.warnings.some((w) => w.includes(s)))
  assert.equal(db.projects.length, 0)
  assert.equal(result.db.projects.length, 1)
})
test('旧版无连字符的 AIGC 编号与剧本导入匹配，不重复建项', async () => {
  const { importFiles } = await import('../src/model')
  const { db } = legacyPreview(empty(), {
    projects: [{ name: '初雪', id: 'AIGC0873', g: '', ep: 12, stage: 'pool' }],
  })
  importFiles(db, [{ name: 'AIGC-0873_《初雪》.docx', id: 'file1', hash: 'hash1' }])
  assert.equal(db.projects.length, 1)
  assert.equal(db.projects[0].files.length, 1)
})

test('Excel 导出回读时保留地区前缀和前导零，旧式分隔符不影响匹配', async () => {
  const db = empty()
  for (const code of ['海外AIGC-001', '国内AIGC_001', 'AIGC 001'])
    db.projects.push({ ...blank(), title: '江月', code })
  const file = new File([await excelBytes(db)], '清单.xlsx')
  const result = await readLedger(empty(), file)
  assert.deepEqual(result.db.projects.map((p) => p.code).sort(), [
    'AIGC001',
    '国内AIGC001',
    '海外AIGC001',
  ])
  assert.equal((await readLedger(db, file)).db.projects.length, 3)
})

test('剧本可恢复删除：编号、任务和文件保留，统计、导出和自动导入排除已删除项', async () => {
  const { db, p, x, t } = setup()
  assert.throws(() => recycleProject(db, p.id))
  move(p, 'pool')
  t.done = true
  const doc = { name: 'AIGC801《新月》.docx', id: 'doc1', hash: 'doc1' }
  importFiles(db, [doc])
  db.projects.push({ ...blank(), code: '海外AIGC801', title: '另一个项目' })
  const original = structuredClone(db)
  recycleProject(db, p.id)
  assert.throws(() => recycleProject(db, p.id))
  assert.equal(workload(db, x, t.day).done, 0)
  assert.equal(
    importFiles(db, [doc, { ...doc, id: 'doc2', hash: 'doc2', name: 'AIGC801导演一组《新月》.pdf' }])
      .count,
    0,
  )
  assert.ok(!csv(db).includes('新月'))
  const result = await readLedger(empty(), new File([await excelBytes(db)], '清单.xlsx'))
  assert.deepEqual(
    result.db.projects.map((p) => p.title),
    ['另一个项目'],
  )
  assert.equal(result.db.tasks.length, 0)
  recycleProject(db, p.id, true)
  assert.deepEqual(db, original)
  assert.equal(workload(db, x, t.day).done, 1)
  move(p, 'discard')
  const returned = structuredClone(db)
  recycleProject(db, p.id)
  recycleProject(db, p.id, true)
  assert.deepEqual(db, returned)
})
