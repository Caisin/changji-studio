import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import {
  empty,
  blank,
  saveMember,
  removeMember,
  dispatch,
  removeGroup,
  assertAssignments,
  ownerName,
  csv,
  move,
  weekTotal,
} from '../src/model'
import { excelBytes } from '../src/excel'
function fixture() {
  const db = empty()
  const p = blank()
  db.projects.push(p)
  move(p, 'active', 'd1')
  const a = saveMember(db, 'a0', '小林')
  const b = saveMember(db, 'a0', '小方')
  const e = saveMember(db, 'e0', '小林')
  dispatch(db, p.id, 'a', 'a0', a.id)
  dispatch(db, p.id, 'e', 'e0', e.id)
  return { db, p, a, b, e }
}
test('两部门可独立扩容和清空，限制组内重名和跨组指派', () => {
  const { db, p, a, e } = fixture()
  assert.throws(() => saveMember(db, 'd0', '组员'))
  assert.throws(() => saveMember(db, 'a0', ' 小林 '))
  assert.throws(() => dispatch(db, p.id, 'a', 'a0', e.id))
  assert.throws(() => removeMember(db, a.id, e.id))
  for (const group of ['a0', 'e0']) for (let i = 0; i < 60; i++) saveMember(db, group, '成员' + i)
  assert.equal(db.members.length, 123)
  saveMember(db, 'e0', '阿良', e.id)
  assert.equal(ownerName(db, db.tasks[1]), '阿良')
  for (const m of db.members) removeMember(db, m.id)
  assert.equal(db.members.length, 0)
  assert.equal(ownerName(db, db.tasks[1]), '待指派（原 阿良）')
  assertAssignments(db)
})
test('项目改派只作用于未完成任务，删除成员保留完成署名，取消派单保留副本', () => {
  const { db, p, a, b } = fixture()
  const done = { ...db.tasks[0], id: 'done', done: true, notes: '归档' }
  db.tasks.push(done)
  removeMember(db, a.id, b.id)
  assert.equal(ownerName(db, done), '小林（原成员）')
  assert.equal(db.tasks[0].assignee, b.id)
  dispatch(db, p.id, 'a', 'a1', '')
  assert.equal(done.group, 'a0')
  assert.equal(db.tasks[0].assignee, undefined)
  dispatch(db, p.id, 'a', '', '')
  assert.equal(db.tasks[0].group, 'a-pending')
  assert.equal(db.tasks.length, 3)
  assert.ok(csv(db).includes('小林（原成员）'))
  assertAssignments(db)
})
test('整组转交同步迁移成员，重名消歧，移至待分配释放名额', () => {
  const { db, a } = fixture()
  saveMember(db, 'a1', '小林')
  removeGroup(db, 'a0', 'a1')
  assert.equal(a.group, 'a1')
  assert.equal(ownerName(db, db.tasks[0]), '小林（2）')
  assertAssignments(db)
  removeGroup(db, 'a1')
  assert.equal(db.members.length, 1)
  assert.equal(db.tasks[0].formerAssignee, '小林（2）')
  assertAssignments(db)
})
test('Excel 重读核对日期、字面文本、人员和任务统计，隐藏日历不扣减交片量', async () => {
  const { db, p, a } = fixture()
  p.title = '=1+1'
  p.code = '0001'
  p.files.push({
    name: 'Echo v2.docx',
    hash: 'h2',
    id: 'id2',
    english: true,
    date: '',
    translation: false,
  })
  p.hidden = true
  p.stage = 'done'
  p.film = '2026-01-02'
  db.tasks[0].done = true
  removeMember(db, a.id)
  db.actual['2026-01-11'] = 0
  assert.equal(weekTotal(db, '2026-01-04'), 1)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(await excelBytes(db)))
  const [projects, tasks, members, weeks] = wb.worksheets
  assert.deepEqual(
    wb.worksheets.map((s) => s.name),
    ['项目清单', '任务明细', '成员分工', '周交片'],
  )
  assert.equal(projects.getCell('A2').value, '0001')
  assert.equal(projects.getCell('P2').value, '【英文版】Echo v2.docx')
  assert.equal(projects.getCell('B2').value, '=1+1')
  assert.ok(projects.getCell('N2').value instanceof Date)
  assert.equal(tasks.getCell('E2').value, '小林（原成员）')
  assert.equal(members.getCell('D3').value, 1)
  assert.equal(weeks.getCell('C2').value, 1)
  assert.equal(weeks.getCell('D2').value, null)
  assert.equal(weeks.getCell('D3').value, 0)
  await wb.xlsx.load(Buffer.from(await excelBytes(empty())))
  assert.ok(wb.worksheets.every((s) => s.rowCount === 1))
})
