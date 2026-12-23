import { useEffect, useRef, useState } from 'react'
import type { DB } from './model'
import { command } from './lanApi'
import './rights.css'

const labels = {
  report: '回报本人进度',
  details: '查看项目详情',
  team: '查看团队任务',
  edit: '编辑项目资料',
  assign: '排期与派单',
  deliver: '交片与结项',
  export: '导出 Excel',
}
export type Rights = Record<keyof typeof labels, boolean>
export const participant: Rights = {
  report: true,
  details: false,
  team: false,
  edit: false,
  assign: false,
  deliver: false,
  export: false,
}
const presets: Record<string, Rights> = {
  仅查看: { ...participant, report: false },
  执行成员: participant,
  项目统筹: {
    ...participant,
    details: true,
    team: true,
    edit: true,
    assign: true,
    deliver: true,
    export: true,
  },
}
const keys = Object.keys(labels) as (keyof Rights)[]
export function rightsLabel(r: Rights) {
  return Object.entries(presets).find(([, v]) => keys.every((k) => r[k] === v[k]))?.[0] || '自定义'
}
export function RightsSummary({ rights }: { rights: Rights }) {
  return (
    <div className="rightsSummary">
      <b>我的权限</b>
      {keys
        .filter((k) => rights[k])
        .map((k) => (
          <span key={k}>{labels[k]}</span>
        ))}
      {!keys.some((k) => rights[k]) && <span>仅查看摘要与本人任务</span>}
    </div>
  )
}
export function RightsEditor({
  name,
  rights,
  busy,
  save,
  cancel,
}: {
  name: string
  rights: Rights
  busy: boolean
  save: (v: Rights) => void
  cancel: () => void
}) {
  const [draft, set] = useState(rights)
  function toggle(k: keyof Rights, checked: boolean) {
    const d = { ...draft, [k]: checked }
    if (d.assign && k === 'assign') {
      d.team = true
      d.report = true
    }
    if (d.edit && k === 'edit') d.details = true
    if (!d.team || !d.report) d.assign = false
    if (!d.details) d.edit = false
    set(d)
  }
  return (
    <div className="rightsEditor">
      <div className="lanLine">
        <b>{name} · 项目权限</b>
        <div className="spacer" />
        {Object.entries(presets).map(([label, r]) => (
          <button
            type="button"
            key={label}
            aria-pressed={rightsLabel(draft) === label}
            className="lite"
            onClick={() => set(r)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="rightsOptions">
        {keys.map((k) => (
          <label key={k}>
            <input type="checkbox" checked={draft[k]} onChange={(e) => toggle(k, e.target.checked)} />
            {labels[k]}
          </label>
        ))}
      </div>
      <p>
        仅对当前项目生效。已关联的设备共用该成员权限。派单可使用工作室人员名单，调整分工、工时和任务进度。删除、恢复和授权始终由管理员操作。
      </p>
      <div className="lanLine">
        <div className="spacer" />
        <button type="button" className="lite" onClick={cancel}>
          取消修改
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => save(draft)}>
          保存权限
        </button>
      </div>
    </div>
  )
}

type Snapshot = {
  rev: string
  mine: string[]
  db: DB
  rights: Record<string, Rights>
  roster?: Pick<DB, 'groups' | 'members'>
}
export type StudioPage = 'home' | 'pool' | 'active' | 'plan' | 'a' | 'e' | 'film' | 'done'

function delta(prev: DB, next: DB) {
  const changed = new Set<string>()
  const fields: Record<string, unknown> = {}
  const before = new Map(prev.projects.map((p) => [p.id, p]))
  for (const p of next.projects) {
    const old = before.get(p.id)
    if (!old) throw Error('仅管理员可以创建项目')
    for (const key of Object.keys(p) as (keyof typeof p)[]) {
      if (JSON.stringify(p[key]) !== JSON.stringify(old[key])) {
        changed.add(p.id)
        fields[key] = p[key]
      }
    }
  }
  const original = new Map(prev.tasks.map((t) => [t.id, JSON.stringify(t)]))
  const tasks = next.tasks.filter((t) => JSON.stringify(t) !== original.get(t.id))
  for (const t of tasks) changed.add(t.pid)
  if (changed.size !== 1) throw Error(changed.size ? '请按项目分别保存' : '没有可保存的修改')
  return { pid: [...changed][0], fields, tasks }
}
export function useSharedWorkspace(id: string, editing: boolean) {
  const [data, setData] = useState<Snapshot>()
  const [error, fail] = useState('')
  const [conflict, warn] = useState(false)
  const latest = useRef<Snapshot | undefined>(undefined)
  const editingRef = useRef(editing)
  editingRef.current = editing
  const serial = useRef(0)
  async function refresh(force = false) {
    const ticket = ++serial.current
    try {
      const host = await command<{ tasks: boolean }>('resume', { id })
      if (!host.tasks) throw Error('暂无项目授权，请联系该工作室的管理员')
      const view = await command<Snapshot>('shared_view', { id })
      if (ticket !== serial.current) return
      if (!view?.db?.projects || !view.rights || !view.rev) throw Error('请让管理员更新场记统筹后重试')
      if (
        !force &&
        editingRef.current &&
        latest.current &&
        latest.current.rev !== view.rev &&
        JSON.stringify(latest.current.rights) === JSON.stringify(view.rights)
      ) {
        warn(true)
        return
      }
      if (latest.current?.rev !== view.rev || force) {
        latest.current = view
        setData(view)
      }
      warn(false)
      fail('')
    } catch (e) {
      if (ticket === serial.current) {
        latest.current = undefined
        setData(undefined)
        fail(String(e))
      }
    }
  }
  useEffect(() => {
    if (!id) return
    let alive = true
    let timer = 0
    const tick = async () => {
      await refresh()
      if (alive) timer = window.setTimeout(tick, 4500)
    }
    tick()
    return () => {
      alive = false
      serial.current++
      clearTimeout(timer)
    }
  }, [id])
  useEffect(() => {
    if (id && conflict && !editing) refresh(true)
  }, [id, conflict, editing])
  async function save(next: DB) {
    if (!data || conflict) throw Error('项目已更新，请保留修改内容，关闭后重试')
    const change = delta(data.db, next)
    await command('shared_save', { id, rev: data.rev, ...change })
    await refresh(true)
  }
  async function exportDb() {
    const view = await command<Snapshot>('shared_export', { id })
    return view.db
  }
  return { data, conflict, error, refresh, save, exportDb }
}
