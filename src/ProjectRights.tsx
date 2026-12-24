import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import { groupName, projectCode, stages, type DB, type Project } from './model'
import { Check, Search, X, RefreshCw, SlidersHorizontal, CircleMinus } from 'lucide-react'
import type { Status } from './lanApi'
import { command } from './lanApi'
import { memberDevices, presence, Presence } from './Members'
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
export function RoleLabel({ rights }: { rights: Rights }) {
  const role = rightsLabel(rights)
  const scope =
    keys
      .filter((k) => rights[k])
      .map((k) => labels[k])
      .join('、') || '仅查看摘要与本人任务'
  return (
    <strong className="assigned" data-role={role} title={scope}>
      {role}
    </strong>
  )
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
  count,
}: {
  count?: string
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
  const parts: { label: string; items: (keyof Rights)[] }[] = [
    { label: '项目资料', items: ['details', 'edit', 'export'] },
    { label: '任务协作', items: ['report', 'team', 'assign'] },
    { label: '交付管理', items: ['deliver'] },
  ]
  const role = rightsLabel(draft)
  return (
    <div className="rightsEditor">
      <div className="editorSubject">
        <b>{name}</b>
        <RoleLabel rights={draft} />
      </div>
      <div className="editorPresets">
        {Object.entries(presets).map(([label, r]) => (
          <button
            type="button"
            key={label}
            disabled={busy}
            aria-pressed={role === label}
            onClick={() => set(r)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="rightsOptions">
        {parts.map((part) => (
          <div key={part.label}>
            <b>{part.label}</b>
            {part.items.map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={draft[k]}
                  onChange={(e) => toggle(k, e.target.checked)}
                />
                {labels[k]}
              </label>
            ))}
          </div>
        ))}
      </div>
      <p className="rightsHint">
        {!count && '仅对当前项目生效。'}
        {!keys.some((k) => draft[k])
          ? '仅查看项目摘要和本人的任务。'
          : draft.report
            ? '可在可见任务中评论、发附件。负责人和协作成员可提交成果。'
            : '不能回报进度、提交成果或参与评论。'}
        删除、恢复、验收和授权由管理员操作。
      </p>
      <details className="rightsRules">
        <summary>权限联动与设备共享规则</summary>
        <p>
          编辑资料会同时开启查看详情。排期与派单需要查看团队任务和回报进度，并可使用工作室人员名单。取消所需权限会同步关闭依赖项。已绑定设备共用成员权限，共享目录单独授权。
        </p>
      </details>
      <div className="lanLine">
        <div className="spacer" />
        <button type="button" className="lite" disabled={busy} onClick={cancel}>
          取消修改
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => save(draft)}>
          {count ? '确认应用到 ' + count : '保存权限'}
        </button>
      </div>
    </div>
  )
}

type Snapshot = {
  rev: string
  mine: string[]
  memberId?: string
  db: DB
  rights: Record<string, Rights>
  roster?: Pick<DB, 'groups' | 'members'>
}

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
  const [files, setFiles] = useState(false)
  const [error, fail] = useState('')
  const [conflict, warn] = useState(false)
  const latest = useRef<Snapshot | undefined>(undefined)
  const editingRef = useRef(editing)
  editingRef.current = editing
  const serial = useRef(0)
  async function refresh(force = false) {
    if (!id) return
    const ticket = ++serial.current
    let hasFiles = false
    try {
      const host = await command<{ tasks: boolean; access: number }>('resume', { id })
      if (ticket !== serial.current) return
      hasFiles = host.access > 0
      setFiles(hasFiles)
      if (!host.tasks) throw Error('暂无项目授权，请联系该工作室的管理员')
      const view = await command<Snapshot>('shared_view', { id })
      if (ticket !== serial.current) return
      if (!view?.db?.projects || !view.rights || !view.rev) throw Error('请让管理员更新场记统筹后重试')
      if (
        !force &&
        editingRef.current &&
        latest.current &&
        latest.current.rev !== view.rev &&
        latest.current.memberId === view.memberId &&
        JSON.stringify(latest.current.mine) === JSON.stringify(view.mine) &&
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
        setFiles(hasFiles)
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
  return { data, files, conflict, error, refresh, save, exportDb }
}

type MemberScope = Record<string, Rights>
type BatchProps = { db: DB; projects: Project[]; status?: Status; toast: (message: string) => void }
export function BatchPermissions({
  db,
  projects,
  status,
  toast,
  initial,
}: BatchProps & { initial: { id: string; assignedOnly: boolean } }) {
  const [person, choose] = useState(initial.id)
  const pickedMember = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    pickedMember.current?.scrollIntoView({ block: 'nearest' })
  }, [person])
  const [query, search] = useState('')
  const devices = memberDevices(status)
  const member = db.members.find((m) => m.id === person) ?? db.members[0]
  const visible = db.members.filter((m) =>
    (groupName(db, m.group) + m.name).toLowerCase().includes(query.trim().toLowerCase()),
  )
  if (!member)
    return (
      <div className="card empty">点击上方「添加成员」，可搜索在线或离线设备，也可新建本地成员。</div>
    )

  return (
    <>
      <div className="batchRights">
        <section className="card">
          <div className="batchHeader">
            <h2>选择成员</h2>
            <small>{db.members.length} 人</small>
          </div>
          <label className="batchSearch">
            <Search />
            <input
              type="search"
              aria-label="搜索成员或小组"
              placeholder="搜索成员或小组"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <div className="batchPeople">
            {visible.map((m) => {
              return (
                <button
                  ref={m.id === member.id ? pickedMember : null}
                  key={m.id}
                  aria-pressed={m.id === member.id}
                  onClick={() => choose(m.id)}
                >
                  <span className="batchAvatar">{Array.from(m.name)[0]}</span>
                  <span>
                    <b>{m.name}</b>
                    <small>{groupName(db, m.group)}</small>
                  </span>
                  <Presence state={presence(devices.get(m.id), status?.online)} />
                </button>
              )
            })}
            {!visible.length && <p className="batchEmpty">没有匹配的成员</p>}
          </div>
        </section>
        <BatchProjects
          key={member.id}
          mid={member.id}
          assignedOnly={initial.assignedOnly && initial.id === member.id}
          name={groupName(db, member.group) + ' · ' + member.name}
          projects={projects}
          toast={toast}
        />
      </div>
    </>
  )
}

function BatchProjects({
  mid,
  assignedOnly,
  name,
  projects,
  toast,
}: {
  mid: string
  assignedOnly: boolean
  name: string
  projects: Project[]
  toast: BatchProps['toast']
}) {
  const [current, setCurrent] = useState<MemberScope>()
  const [automatic, setAutomatic] = useState<Rights | null>(null)
  const [every, setEvery] = useState(false)
  const [query, search] = useState('')
  const [filter, setFilter] = useState(assignedOnly ? 'assigned' : 'all')
  const [picked, select] = useState<Set<string>>(new Set())
  const [err, fail] = useState('')
  const [busy, working] = useState(false)
  const all = useRef<HTMLInputElement>(null)
  const [refresh, reload] = useState(0)
  const keyword = query.trim().toLowerCase()
  const selected = every ? projects : projects.filter((p) => picked.has(p.id))
  const visible = projects.filter(
    (p) =>
      (filter === 'all' ||
        (filter === 'assigned'
          ? !!current?.[p.id]
          : filter === 'picked'
            ? every || picked.has(p.id)
            : !current?.[p.id])) &&
      [p.title, p.code, projectCode(p.code), stages[p.stage]].some((t) =>
        t.toLowerCase().includes(keyword),
      ),
  )
  const checked = every ? visible.length : visible.filter((p) => picked.has(p.id)).length
  useEffect(() => {
    let live = true
    setCurrent(undefined)
    fail('')
    select(new Set())
    setEvery(false)
    setAutomatic(null)
    command<{ projects: MemberScope; automatic: Rights | null }>('member_rights', {
      member: mid,
      withDefault: true,
    })
      .then((rows) => {
        if (live) {
          setCurrent(rows.projects)
          setAutomatic(rows.automatic)
        }
      })
      .catch((e) => {
        if (live) fail(String(e))
      })
    return () => {
      live = false
    }
  }, [mid, refresh])
  useEffect(() => {
    if (all.current) all.current.indeterminate = checked > 0 && checked < visible.length
  }, [checked, visible.length, current])
  function toggle(items: Project[], on: boolean) {
    const next = new Set(picked)
    items.forEach((p) => (on ? next.add(p.id) : next.delete(p.id)))
    select(next)
  }
  async function stopAutomatic() {
    if (busy || !automatic) return
    working(true)
    try {
      await command('batch_rights', { member: mid, stopAutomatic: true, previousDefault: automatic })
      setAutomatic(null)
      setEvery(false)
      toast('已停止自动分享新增项目，已有授权保持不变')
    } catch (e) {
      fail(String(e))
    } finally {
      working(false)
    }
  }
  const save: BatchSave = async (items, change) => {
    if (busy || !current || (!items.length && !every)) return
    working(true)
    try {
      const rows = await command<MemberScope>('batch_rights', {
        member: mid,
        projects: items,
        ...(every ? { allProjects: true, previousDefault: automatic } : {}),
        ...change,
      })
      setCurrent(rows)
      if (every) setAutomatic('rights' in change ? change.rights : null)
      setEvery(false)
      select(new Set())
      if (filter !== 'all') setFilter('all')
      toast(
        'revoke' in change
          ? '已移除' + name + '在 ' + items.length + ' 个项目的授权'
          : '已为' + name + '设置 ' + items.length + ' 个项目的权限',
      )
    } catch (e) {
      fail(String(e))
    } finally {
      working(false)
    }
  }
  return (
    <section className="card batchScope">
      <div className="batchHeader">
        <h2>{name}</h2>
        {current && (
          <small>
            已加入 {projects.filter((p) => current[p.id]).length} / {projects.length} 个项目
          </small>
        )}
        <button
          className="icon"
          title="刷新成员权限并清空勾选"
          onClick={() => reload((n) => n + 1)}
          disabled={busy}
        >
          <RefreshCw />
        </button>
      </div>
      <div className="studioScope">
        <div role="radiogroup" aria-label="工作室共享范围">
          <b>本次操作</b>
          <label>
            <input
              type="radio"
              name="shareScope"
              checked={!every}
              disabled={busy}
              onChange={() => setEvery(false)}
            />
            仅勾选项目
          </label>
          <label>
            <input
              type="radio"
              name="shareScope"
              checked={every}
              disabled={busy || !current}
              onChange={() => {
                setEvery(true)
                setFilter('all')
                search('')
                select(new Set())
              }}
            />
            全部项目（含后续新增）
          </label>
        </div>
        {automatic && (
          <div className="autoShare">
            新增项目自动授权 · {rightsLabel(automatic)}
            <button
              type="button"
              className="link"
              disabled={busy}
              title="保留现有授权，停止自动分享以后新增的项目"
              onClick={stopAutomatic}
            >
              停止自动分享
            </button>
          </div>
        )}
        {every && (
          <small>设置权限会覆盖全部项目，包括曾单独移除的项目。批量移除会同时停止自动分享。</small>
        )}
      </div>
      <div className="batchTools">
        <label className="batchSearch">
          <Search />
          <input
            type="search"
            aria-label="搜索项目名称或编号"
            placeholder="搜索项目名称或编号"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select aria-label="筛选项目" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">全部项目</option>
          <option value="assigned">已加入</option>
          <option value="new">未加入</option>
          <option value="picked">仅看已选</option>
        </select>
      </div>
      {err && (
        <p className="batchError" role="alert">
          {err}
          <button className="lite" onClick={() => reload((n) => n + 1)}>
            刷新重选
          </button>
        </p>
      )}
      <div className="batchTable">
        <label className="batchRow batchTop">
          <input
            ref={all}
            aria-label="全选筛选结果"
            type="checkbox"
            disabled={every || !current || !visible.length}
            checked={!!visible.length && checked === visible.length}
            onChange={(e) => toggle(visible, e.target.checked)}
          />
          <span>全选当前结果（{visible.length}）</span>
          <span>阶段</span>
          <span>当前权限</span>
        </label>
        {!current ? (
          !err && <p className="batchEmpty">正在读取权限…</p>
        ) : visible.length ? (
          visible.map((p) => {
            const r = current[p.id]
            return (
              <label key={p.id} className={'batchRow' + (every || picked.has(p.id) ? ' picked' : '')}>
                <input
                  type="checkbox"
                  disabled={every}
                  checked={every || picked.has(p.id)}
                  aria-label={'选择项目 ' + p.title}
                  onChange={(e) => toggle([p], e.target.checked)}
                />
                <span>
                  <b>{p.title}</b>
                  <small>
                    {projectCode(p.code) || '未编号'} · {p.episodes} 集
                  </small>
                </span>
                <span>{stages[p.stage]}</span>
                {r ? <RoleLabel rights={r} /> : <span>未加入</span>}
              </label>
            )
          })
        ) : (
          <p className="batchEmpty">没有匹配的项目</p>
        )}
      </div>
      <div className="batchBar">
        <b>已选 {selected.length} 个项目</b>
        {selected.length > checked && <small>含筛选外 {selected.length - checked} 个</small>}
        {!!selected.length && (
          <button
            className="link"
            onClick={() => {
              setEvery(false)
              select(new Set())
            }}
          >
            清空
          </button>
        )}
        <div className="spacer" />
        <BatchRightsActions
          name={name}
          target="项目"
          every={every}
          entries={selected.map((p) => ({
            id: p.id,
            label: p.title + ' · ' + (projectCode(p.code) || '未编号'),
            before: current?.[p.id] ?? null,
          }))}
          busy={busy || !current || !!err}
          save={save}
        />
      </div>
    </section>
  )
}

type BatchEntry = { id: string; label: string; before: Rights | null }
type BatchChange = { rights: Rights } | { revoke: true }
export type BatchSave = (items: Omit<BatchEntry, 'label'>[], change: BatchChange) => Promise<void>
type BatchReview = { entries: BatchEntry[]; revoke: boolean; skipped: number; every: boolean }
type BatchPropsForActions = {
  every?: boolean
  name: string
  target: '成员' | '项目'
  entries: BatchEntry[]
  busy: boolean
  save: BatchSave
}
export function BatchRightsActions({
  name,
  target,
  entries,
  busy,
  save,
  every = false,
}: BatchPropsForActions) {
  const [review, preview] = useState<BatchReview>()
  const authorized = entries.filter((e) => e.before)
  async function submit(change: BatchChange) {
    if (busy || !review) return
    await save(
      review.entries.map(({ id, before }) => ({ id, before })),
      change,
    )
    preview(undefined)
  }
  return (
    <>
      <button
        type="button"
        className="btn batchRemove"
        disabled={busy || !authorized.length}
        title={authorized.length ? '移除所选的已有授权' : '请勾选已加入的' + target}
        onClick={() =>
          preview({
            entries: authorized,
            revoke: true,
            skipped: entries.length - authorized.length,
            every,
          })
        }
      >
        <CircleMinus />
        批量移除授权
      </button>
      <button
        type="button"
        className="btn primary"
        disabled={busy || (!every && !entries.length)}
        onClick={() => preview({ entries, revoke: false, skipped: 0, every })}
      >
        <SlidersHorizontal />
        {every ? '设置全部项目权限' : '统一设置权限'}
      </button>
      {review && (
        <BatchRightsDialog
          name={name}
          target={target}
          review={review}
          busy={busy}
          cancel={() => preview(undefined)}
          submit={submit}
        />
      )}
    </>
  )
}

function BatchRightsDialog({
  name,
  target,
  review,
  busy,
  cancel,
  submit,
}: {
  name: string
  target: '成员' | '项目'
  review: BatchReview
  busy: boolean
  cancel: () => void
  submit: (change: BatchChange) => void
}) {
  const { entries, revoke, skipped } = review
  const unit = target === '项目' ? ' 个项目' : ' 位成员'
  const count = entries.length + unit
  const added = entries.filter((e) => !e.before).length
  const updated = entries.length - added
  const first = entries[0]?.before ?? participant
  const mixed = entries.some((e) => keys.some((k) => (e.before ?? participant)[k] !== first[k]))
  const title = revoke ? '批量移除授权' : review.every ? '分享整个工作室' : '批量设置' + target + '权限'
  return (
    <PermissionDialog title={title} busy={busy} close={cancel}>
      {revoke ? (
        <p>
          将移除 <b>{name}</b>{' '}
          {target === '项目' ? '在以下 ' + count + ' 的访问权限' : '中以下 ' + count + ' 的访问权限'}。
          {skipped > 0 && '已跳过未加入的 ' + skipped + unit + '。'}
        </p>
      ) : (
        <p>
          {target === '项目'
            ? '将加入 ' + added + ' 个新项目，更新 ' + updated + ' 个已有项目的权限。'
            : '将添加 ' + added + ' 位新成员，更新 ' + updated + ' 位已有成员的权限。'}
          未勾选的{target}保持不变。
        </p>
      )}
      {review.every && (
        <p className="allScopeNote">
          {revoke
            ? '同时停止自动分享，并撤销退回箱和回收站内项目的授权。'
            : '本次权限适用于当前全部项目，也适用于以后新增的项目。请确认分享范围。'}
        </p>
      )}
      <div className="batchReview">
        {entries.map((e) => (
          <span key={e.id}>
            {revoke ? <CircleMinus /> : <Check />}
            {e.label}
            {' · ' + (e.before ? rightsLabel(e.before) : '新加入')}
          </span>
        ))}
      </div>
      {revoke ? (
        <>
          <p>
            直接授权和关联设备的项目访问权限将一并移除。被移除的成员不能通过原有链接重新加入，其他人仍可使用。原有任务和文件共享权限保留。
          </p>
          <div className="lanLine">
            <div className="spacer" />
            <button type="button" className="btn" disabled={busy} onClick={cancel}>
              取消
            </button>
            <button
              type="button"
              className="btn batchConfirmRemove"
              disabled={busy}
              onClick={() => submit({ revoke: true })}
            >
              确认移除 {count}的授权
            </button>
          </div>
        </>
      ) : (
        <>
          {mixed && <p>所选{target}当前权限不同，请核对下方将统一应用的权限。</p>}
          <RightsEditor
            name={name}
            count={review.every ? '全部项目（含后续新增）' : count}
            rights={mixed ? participant : first}
            busy={busy}
            cancel={cancel}
            save={(rights) => submit({ rights })}
          />
        </>
      )}
    </PermissionDialog>
  )
}

export function PermissionDialog({
  title,
  busy,
  close,
  children,
}: {
  title: string
  busy: boolean
  close: () => void
  children: React.ReactNode
}) {
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      className="batchModal"
      ref={modal}
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.stopPropagation()
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="batchHeader">
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="关闭" disabled={busy} onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  )
}
