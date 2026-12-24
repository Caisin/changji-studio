import type { DB } from './model'
import type { Rights } from './ProjectRights'

export function memberPages(db: DB, rights: Record<string, Rights>, files: boolean) {
  const allowed = new Set(['mine', 'invite', 'home'])
  if (files) allowed.add('files')
  const readable = new Set<string>()
  for (const p of db.projects) {
    const r = rights[p.id]
    if (!r || p.deletedAt || p.stage === 'discard') continue
    // Every project grant includes its summary. Operational pages depend on
    // actual work or the corresponding capability, never on the studio name.
    readable.add(p.id)
    allowed.add(p.stage)
    if (r.assign || r.team) allowed.add('work')
    if (r.assign) for (const key of ['pool', 'active', 'plan', 'a', 'e']) allowed.add(key)
    if (r.team || r.details || r.edit || r.deliver) allowed.add('plan')
    if (r.deliver || p.stage === 'done') allowed.add('film')
    if (r.deliver) allowed.add('done')
  }
  for (const t of db.tasks) {
    if (!readable.has(t.pid)) continue
    allowed.add('plan')
    if (t.group !== 's') allowed.add('work')
    if (t.group.startsWith('a')) allowed.add('a')
    if (t.group.startsWith('e')) allowed.add('e')
  }
  return allowed
}
