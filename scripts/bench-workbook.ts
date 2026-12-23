// Synthetic end-to-end serializer check, independent of the local workspace.
import { blank, empty, saveMember, today, uid } from '../src/model'
import { excelBytes } from '../src/excel'
import assert from 'node:assert/strict'
const db = empty()
for (let n = 0; n < 50; n++) saveMember(db, 'a0', '测试人员' + n)
for (let n = 0; n < 1000; n++) {
  const p = {
    ...blank(),
    code: 'TEST-' + n,
    title: '合成样例 ' + n,
    dir: 'd0',
    stage: 'active' as const,
  }
  db.projects.push(p)
  for (let j = 0; j < 10; j++) {
    const m = db.members[(j + n) % db.members.length]
    db.tasks.push({
      id: uid(),
      pid: p.id,
      group: m.group,
      assignee: m.id,
      day: today(),
      done: j === 1,
      notes: '校验样例',
      hours: 1,
      step: '工序' + j,
    })
  }
}
const t = performance.now()
const bytes = await excelBytes(db)
assert.equal(String.fromCharCode(...bytes.slice(0, 2)), 'PK')
console.log(
  JSON.stringify({
    projects: db.projects.length,
    tasks: db.tasks.length,
    bytes: bytes.length,
    ms: Math.round(performance.now() - t),
  }),
)
