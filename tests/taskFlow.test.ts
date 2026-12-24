import { test } from 'node:test'
import assert from 'node:assert/strict'
import { empty, blank, move, dispatch } from '../src/model'
import {
  catalog,
  checkTypes,
  newTask,
  statusOf,
  reviewTask,
  submitTask,
  taskType,
} from '../src/taskFlow'
import { excelBytes } from '../src/excel'
import { readLedger } from '../src/interchange'
test('自定义任务与验收状态互斥，旧任务有默认类型，快速分配不改顺场或待验收任务', () => {
  const db = empty()
  assert.deepEqual(catalog(db).slice(0, 3), ['资产', '剪辑', '顺场'])
  assert.throws(() => checkTypes([' A ', 'a']))
  assert.throws(() => checkTypes([' ']))
  dispatch(db, 'p', 'a', 'a0')
  const t = db.tasks[0]
  assert.equal(taskType(t), '资产')
  const extra = newTask('p', 'a0', '顺场')
  db.tasks.push(extra)
  assert.throws(() => submitTask(t, ' ', '', '甲'))
  submitTask(t, '初稿', '', '甲')
  assert.equal(statusOf(t), '待验收')
  dispatch(db, 'p', 'a', '')
  assert.equal(t.group, 'a0')
  assert.equal(extra.group, 'a0')
  assert.throws(() => submitTask(t, '覆盖', '', '乙'))
  assert.throws(() => reviewTask(t, false, '  '))
  reviewTask(t, false, '修改')
  assert.equal(statusOf(t), '已退回')
  submitTask(t, '', '共享/成片', '乙')
  reviewTask(t, true, '通过')
  assert.equal(statusOf(t), '已完成')
  assert.throws(() => submitTask(t, '覆盖', '', '乙'))
})
test('Excel 往返保留任务类型、名称、提交及验收信息', async () => {
  const db = empty(),
    p = { ...blank(), title: '星河', code: '海外AIGC22', episodes: 12 }
  move(p, 'active', 'd0')
  db.projects.push(p)
  const t = newTask(p.id, 'e0', '混音')
  t.step = '片尾'
  submitTask(t, '第一版', '共享目录/混音', '夏雨')
  reviewTask(t, false, '补齐对白')
  db.tasks.push(t)
  const result = await readLedger(empty(), new File([await excelBytes(db)], '清单.xlsx'))
  assert.equal(result.db.tasks[0].taskType, '混音')
  assert.equal(result.db.tasks[0].step, '片尾')
  assert.deepEqual(result.db.tasks[0].submission, t.submission)
  assert.ok(catalog(result.db).includes('混音'))
})
