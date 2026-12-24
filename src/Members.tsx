import { Paged } from './Paged'
import { useEffect, useRef, useState, useId } from 'react'
import {
  ChevronDown,
  Check,
  Plus,
  Search,
  Users,
  Monitor,
  Pencil,
  Trash2,
  Ellipsis,
  MessageCircle,
  ShieldCheck,
  ChevronRight,
} from 'lucide-react'
import { type DB, type Member, groupName } from './model'
import { type Peer, type Status, peerLabel, fingerprint, command } from './lanApi'
import './members.css'

type Option = { id: string; name: string; detail: string }
export function MemberPicker({
  label,
  options,
  value,
  pick,
  empty = '没有匹配的成员',
}: {
  label: string
  options: Option[]
  value: string
  pick: (id: string) => void
  empty?: string
}) {
  const [open, toggle] = useState(false)
  const [query, search] = useState('')
  const [index, highlight] = useState(0)
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const selected = options.find((m) => m.id === value)
  const rows = options.filter((m) =>
    (m.name + ' ' + m.detail).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const active = Math.max(0, Math.min(index, rows.length - 1))
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  useEffect(() => {
    if (open) document.getElementById(id + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [open, active, id])
  function choose(option?: Option) {
    if (option) pick(option.id)
    toggle(false)
    trigger.current?.focus()
  }
  return (
    <div
      ref={root}
      className="personPicker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false)
      }}
    >
      <button
        type="button"
        ref={trigger}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          search('')
          highlight(0)
          toggle(!open)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            toggle(true)
          }
        }}
      >
        <span>{selected?.name || label}</span>
        <ChevronDown />
      </button>
      {open && (
        <div className="personOptions">
          <input
            autoFocus
            type="search"
            aria-label={'搜索' + label}
            placeholder="搜索姓名、分组或设备"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              highlight(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (['Escape', 'Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault()
                e.stopPropagation()
                if (e.key === 'Escape') choose()
                else if (e.key === 'Enter') {
                  if (rows[active]) choose(rows[active])
                } else
                  highlight(
                    Math.max(0, Math.min(rows.length - 1, active + (e.key === 'ArrowUp' ? -1 : 1))),
                  )
              }
            }}
          />
          <div role="listbox" id={id} aria-label={label}>
            {rows.map((o, i) => (
              <button
                type="button"
                key={o.id}
                id={id + '-' + i}
                role="option"
                aria-selected={o.id === value}
                className={active === i ? 'highlight' : ''}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
              >
                <span>
                  <b>{o.name}</b>
                  <small>{o.detail}</small>
                </span>
                {o.id === value && <Check />}
              </button>
            ))}
            {!rows.length && <p>{query ? '没有匹配的成员' : empty}</p>}
          </div>
        </div>
      )}
    </div>
  )
}

export function available(db: DB, peers: Peer[]) {
  const ids = new Set(db.members.map((m) => m.id))
  return peers
    .filter((p) => !ids.has(p.grant?.member || ''))
    .map((p) => ({
      id: p.id,
      name: peerLabel(p),
      detail: (p.ip ? '在线' : '离线') + ' · ' + fingerprint(p.id),
    }))
}

export function memberDevices(status?: Status) {
  const result = new Map<string, Peer[]>()
  for (const p of status?.peers ?? []) {
    const id = p.grant?.member
    if (!id) continue
    if (!result.has(id)) result.set(id, [])
    result.get(id)!.push(p)
  }
  return result
}
export function presence(linked: Peer[] = [], online = false) {
  return !linked.length ? '待关联' : online && linked.some((p) => p.ip) ? '在线' : '离线'
}
export function Presence({ state }: { state: string }) {
  return (
    <span className="presenceLabel" data-state={state}>
      {state}
    </span>
  )
}

export function Directory({
  db,
  status,
  message,
  actions,
  add,
  modify,
  remove,
  rights,
  bind,
  settings,
}: {
  db: DB
  status?: Status
  message?: (id: string) => void
  actions: React.ReactNode
  add: (device?: string) => void
  modify: (m: Member) => void
  remove: (id: string) => void
  rights?: (id: string, assignedOnly?: boolean) => void
  bind: (id: string) => void
  settings: () => void
}) {
  const [query, search] = useState('')
  const [filter, select] = useState('')
  const [state, setState] = useState('全部')
  const peers = status?.peers ?? []
  const [expanded, expand] = useState('')
  const [access, setAccess] = useState<Record<string, string[]> | null>()
  const real = !!rights
  useEffect(() => {
    if (!real) return
    let live = true
    let timer = 0
    async function load() {
      try {
        const projects = await command<Record<string, string[]>>('member_projects')
        if (live) setAccess(projects)
      } catch {
        if (live) setAccess(null)
      }
      if (live) timer = window.setTimeout(load, 10000)
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [real, db.rev, status?.id])
  const titles = new Map(db.projects.map((p) => [p.id, p.title]))
  const byMember = memberDevices(status)
  const people = db.members
    .map((m) => {
      const linked = byMember.get(m.id) ?? []
      return { ...m, linked, state: presence(linked, status?.online) }
    })
    .sort((a, b) => Number(b.state === '在线') - Number(a.state === '在线'))
  const matches = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase())
  const visible = people.filter(
    (m) =>
      (state === '全部' || m.state === state) &&
      (!filter || filter === m.group) &&
      matches(
        [
          m.name,
          groupName(db, m.group),
          ...m.linked.flatMap((p) => [peerLabel(p), p.name, p.ip, fingerprint(p.id)]),
        ].join(' '),
      ),
  )
  const devices = available(db, peers).filter((o) => matches(o.name + ' ' + o.detail))
  const groups = db.groups.filter((g) => /^[ae]/.test(g.id))

  return (
    <div className="directoryPage studioDirectory">
      <div className="heading">
        <h1>成员列表</h1>
        <small>工作室共 {people.length} 人</small>
        <div className="spacer" />
        {actions}
        <button className="btn primary" onClick={() => (groups.length ? add() : settings())}>
          <Plus />
          {groups.length ? '添加成员' : '创建分组'}
        </button>
      </div>
      <section className="card">
        <div className="directoryTools">
          <div className="teamFilters">
            {(real ? ['全部', '在线', '离线', '待关联'] : ['全部']).map((k) => {
              const n = k === '全部' ? people.length : people.filter((m) => m.state === k).length
              return (
                <button key={k} aria-pressed={state === k} onClick={() => setState(String(k))}>
                  {k} <small>{n}</small>
                </button>
              )
            })}
          </div>
          <div className="spacer" />
          <label>
            <Search />
            <input
              type="search"
              aria-label="搜索工作室成员"
              placeholder="搜索姓名、分组或设备"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select aria-label="按分组筛选" value={filter} onChange={(e) => select(e.target.value)}>
            <option value="">全部分组</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
        <div className={'directoryRow directoryTitle' + (!real ? ' localOnly' : '')}>
          <span>成员 / 分组</span>
          {real && (
            <>
              <span>连接状态</span>
              <span>关联设备</span>
              <span>已授权项目</span>
            </>
          )}
          <span>操作</span>
        </div>
        <Paged items={visible} scope={query + filter + state}>
          {(m) => {
            const projects = access?.[m.id]
            const manage = expanded === m.id
            const more = (
              <>
                {!!m.linked.length && (
                  <button type="button" className="link" onClick={() => bind(m.id)}>
                    <Monitor />
                    关联其他设备
                  </button>
                )}
                <button type="button" className="link" onClick={() => modify(m)}>
                  <Pencil />
                  编辑成员
                </button>
                <button type="button" className="link removePerson" onClick={() => remove(m.id)}>
                  <Trash2 />
                  移除成员
                </button>
              </>
            )
            return (
              <div
                key={m.id}
                className={'directoryRow' + (!real ? ' localOnly' : '') + (manage ? ' expanded' : '')}
              >
                <b>
                  <i>{Array.from(m.name)[0]}</i>
                  <span>
                    {m.name}
                    <small>{groupName(db, m.group)}</small>
                  </span>
                </b>
                {rights && (
                  <>
                    <Presence state={m.state} />
                    <span
                      className="directoryDevices"
                      title={m.linked
                        .map((p) => (p.name || peerLabel(p)) + ' · ' + fingerprint(p.id))
                        .join('、')}
                    >
                      {m.linked.length ? (
                        <>
                          <Monitor />
                          {m.linked[0].name || peerLabel(m.linked[0])}
                          {m.linked.length > 1 ? ' 等 ' + m.linked.length + ' 台' : ''}
                        </>
                      ) : (
                        '—'
                      )}
                    </span>
                    <button
                      className="accessCount"
                      title={projects?.map((id) => titles.get(id)).join('、') || '查看项目权限'}
                      onClick={() => rights(m.id, !!projects?.length)}
                    >
                      {projects
                        ? projects.length
                          ? projects.length + ' 个项目'
                          : '未授权'
                        : access === null
                          ? '查看权限'
                          : '读取中'}
                      <ChevronRight />
                    </button>
                  </>
                )}
                <div className="directoryActions">
                  {rights ? (
                    <>
                      <button
                        className="link"
                        onClick={() =>
                          m.linked.length
                            ? message?.((m.linked.find((p) => p.ip) ?? m.linked[0]).id)
                            : bind(m.id)
                        }
                      >
                        {m.linked.length ? (
                          <>
                            <MessageCircle />
                            发消息
                          </>
                        ) : (
                          <>
                            <Monitor />
                            关联设备
                          </>
                        )}
                      </button>
                      <button className="lite" onClick={() => rights(m.id)}>
                        <ShieldCheck />
                        设置权限
                      </button>
                      <button
                        className="icon"
                        aria-label={'管理成员 ' + m.name}
                        title="管理成员"
                        aria-expanded={manage}
                        onClick={() => expand(manage ? '' : m.id)}
                      >
                        <Ellipsis />
                      </button>
                    </>
                  ) : (
                    more
                  )}
                </div>
                {manage && real && (
                  <div className="directoryMore">
                    <span>
                      {m.linked
                        .map((p) => (p.name || peerLabel(p)) + ' · ' + fingerprint(p.id))
                        .join('、') || '未绑定设备，关联后可访问授权项目'}
                    </span>
                    {more}
                  </div>
                )}
              </div>
            )
          }}
        </Paged>
        {!visible.length && (
          <div className="directoryBlank">
            <Users />
            <b>{people.length ? '没有匹配的成员' : '还没有工作室成员'}</b>
            {!people.length && (
              <p>
                {groups.length
                  ? '点击「添加成员」从设备列表中选择，或新建本地成员。'
                  : '请先在工作室设置中添加资产组或剪辑组。'}
              </p>
            )}
          </div>
        )}
      </section>
      {!!devices.length && (
        <section className="card">
          <div className="directoryTools">
            <Monitor />
            <b>未关联的设备 · {devices.length}</b>
            <small>添加为新成员，或在已有成员行中关联设备</small>
          </div>
          <Paged items={devices} scope={query}>
            {(o) => (
              <div className="directoryTools" key={o.id}>
                <b>{o.name}</b>
                <small>{o.detail}</small>
                <div className="spacer" />
                {message && (
                  <button className="link" onClick={() => message(o.id)}>
                    发消息
                  </button>
                )}
                <button className="lite" onClick={() => (groups.length ? add(o.id) : settings())}>
                  {groups.length ? '添加为成员' : '创建分组'}
                </button>
              </div>
            )}
          </Paged>
        </section>
      )}
    </div>
  )
}

// Joined workspaces can use this device's contacts even when their project host is offline.
export function Nearby({
  status,
  actions,
  message,
}: {
  status?: Status
  actions: React.ReactNode
  message: (id: string) => void
}) {
  const [query, search] = useState('')
  const [filter, select] = useState('全部')
  const peers = [...(status?.peers ?? [])].sort((a, b) => Number(!!b.ip) - Number(!!a.ip))
  const online = peers.filter((p) => p.ip).length
  const visible = peers.filter(
    (p) =>
      (filter === '全部' || !!p.ip === (filter === '在线')) &&
      [peerLabel(p), p.name, p.ip, p.id, fingerprint(p.id)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <div className="directoryPage">
      <div className="heading">
        <h1>成员列表</h1>
        <div className="spacer" />
        {actions}
      </div>
      <section className="card">
        <div className="directoryTools">
          <div className="teamFilters">
            {[
              ['全部', peers.length],
              ['在线', online],
              ['离线', peers.length - online],
            ].map(([k, n]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => select(String(k))}>
                {k} <small>{n}</small>
              </button>
            ))}
          </div>
          <div className="spacer" />
          <label>
            <Search />
            <input
              type="search"
              aria-label="搜索局域网成员"
              placeholder="搜索成员或设备"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </div>
        <div className="directoryRow directoryTitle">
          <span>局域网成员</span>
          <span>设备地址</span>
          <span>状态</span>
          <span>设备标识</span>
          <span>操作</span>
        </div>
        <Paged items={visible} scope={query + filter}>
          {(p) => (
            <div className="directoryRow" key={p.id}>
              <b>
                <i>{Array.from(peerLabel(p))[0]}</i>
                {peerLabel(p)}
              </b>
              <span>{p.ip || '—'}</span>
              <Presence state={p.ip ? '在线' : '离线'} />
              <span>{fingerprint(p.id)}</span>
              <div>
                <button className="link" onClick={() => message(p.id)}>
                  发消息
                </button>
              </div>
            </div>
          )}
        </Paged>
        {!visible.length && (
          <div className="empty">
            {peers.length ? '没有匹配的成员' : '暂无设备，点击「刷新成员」发现局域网成员'}
          </div>
        )}
      </section>
      <p>这里显示本机发现和保存的设备。聊天无需工作室主机在线，不会授予项目权限。</p>
    </div>
  )
}
