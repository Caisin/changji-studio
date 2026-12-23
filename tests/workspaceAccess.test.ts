import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, empty } from '../src/model'
import { memberPages } from '../src/workspaceAccess'
const read = {
  report: false,
  details: false,
  team: false,
  edit: false,
  assign: false,
  deliver: false,
  export: false,
}
test('共享工作室按项目阶段、任务和文件权限显示菜单，隐藏管理入口', () => {
  const db = empty()
  db.projects = [
    { ...blank(), id: 'a', stage: 'active' },
    { ...blank(), id: 'p', stage: 'pool' },
    { ...blank(), id: 'd', stage: 'done' },
  ]
  const pages = memberPages(db, { a: read }, false)
  assert.ok(pages.has('active') && pages.has('home'))
  for (const page of [
    'pool',
    'a',
    'e',
    'plan',
    'film',
    'done',
    'files',
    'rights',
    'settings',
    'data',
    'logs',
    'recycled',
  ])
    assert.equal(pages.has(page), false)
  db.tasks.push({ pid: 'a', id: 't', day: '2026-02-09', group: 'e0', done: false, notes: '' })
  const own = memberPages(db, { a: { ...read, report: true } }, true)
  assert.ok(own.has('plan') && own.has('e') && !own.has('a') && own.has('files'))
  const revoked = memberPages(db, { p: read }, false)
  assert.ok(revoked.has('pool') && !revoked.has('e') && !revoked.has('files') && !revoked.has('active'))
})
test('共享项目统筹能排期派单和交片，不能管理工作室', () => {
  const db = empty()
  db.projects = [{ ...blank(), id: 'p', stage: 'pool' }]
  const rights = { ...read, report: true, assign: true, team: true, deliver: true, export: true }
  const pages = memberPages(db, { p: rights }, false)
  for (const key of ['pool', 'active', 'plan', 'a', 'e', 'film', 'done']) assert.ok(pages.has(key))
  for (const key of ['rights', 'logs', 'settings', 'data', 'recycled', 'discard', 'lan'])
    assert.ok(!pages.has(key))
  db.projects[0].deletedAt = '2026-01-01'
  assert.equal(memberPages(db, { p: rights }, false).has('pool'), false)
})
