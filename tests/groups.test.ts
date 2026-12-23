import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addGroup,
  blank,
  calendarGroups,
  csv,
  demo,
  empty,
  groupName,
  groups,
  identify,
  move,
  removeGroup,
  rename,
} from '../src/model'
test('三类均可清空并独立扩容，兼容旧编号和导演识别', () => {
  const db = empty()
  for (const g of [...db.groups]) removeGroup(db, g.id)
  assert.equal(db.groups.length, 0)
  for (const k of ['d', 'a', 'e'] as const) {
    for (let i = 0; i < 125; i++) addGroup(db, k, '团队' + i)
    assert.equal(groups(db, k).length, 125)
  }
  assert.equal(new Set(db.groups.map((g) => g.id)).size, 375)
  const last = groups(db, 'd').at(-1)!
  rename(db, last.id, '沈导')
  assert.equal(identify('团队124《归来》.pdf', db).dir, last.id)
  assert.throws(() => addGroup(db, 'd', ' 团队124 '))
  assert.throws(() => addGroup(db, 'e', '   '))
  removeGroup(db, last.id)
  assert.notEqual(addGroup(db, 'd', '沈导').id, last.id)
})
test('导演转交保留起算、已交片署名和同日标注，未转交时退回剧本池', () => {
  const db = demo(),
    p = db.projects[0],
    start = p.start
  const original = groupName(db, p.dir)
  db.marks['sd0:2026-01-01'] = { text: '甲', color: '#ccc' }
  db.marks['sd1:2026-01-01'] = { text: '乙', color: '#aaa' }
  const film = db.projects.find((p) => p.stage === 'film' && p.dir === 'd0')!
  removeGroup(db, 'd0', 'd1')
  assert.equal(p.dir, 'd1')
  assert.equal(p.start, start)
  assert.equal(film.formerDirector, original)
  assert.ok(csv(db).includes(original))
  assert.match(db.marks['sd1:2026-01-01'].text, /乙.*甲/)
  removeGroup(db, 'd1')
  assert.equal(p.stage, 'pool')
  assert.equal(p.dir, '')
  assert.ok(db.marks['s:2026-01-01'])
  move(film, 'pool')
  assert.equal(film.formerDirector, undefined)
})
test('删除最后一个组时保留任务和标注，可重新转交且不跨部门', () => {
  const db = empty(),
    p = blank()
  db.projects.push(p)
  db.tasks = [{ id: 't', pid: p.id, group: 'a0', day: '2026-10-11', done: true, notes: '对色' }]
  const prev = structuredClone(db.tasks[0])
  db.marks['a0:2026-10-11'] = { text: '蓝色', color: '#00f' }
  assert.throws(() => removeGroup(db, 'a0', 'e0'))
  assert.throws(() => removeGroup(db, 'a0', 'a0'))
  removeGroup(db, 'a0', 'a1')
  removeGroup(db, 'a1')
  assert.deepEqual(
    calendarGroups(db, 'a').map((g) => g.id),
    ['a-pending'],
  )
  const target = addGroup(db, 'a', '美术')
  removeGroup(db, 'a-pending', target.id)
  assert.deepEqual(db.tasks, [{ ...prev, group: target.id }])
  assert.equal(db.marks[target.id + ':2026-10-11'].text, '蓝色')
  assert.deepEqual(calendarGroups(db, 'a'), [target])
})
