import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  type Grant,
  type Peer,
  type Status,
  type Share,
  type Entry,
  command,
  fingerprint,
  size,
  peerLabel,
} from './lanApi'
import { SharedFiles, SharingSettings } from './Shares'
import {
  Clapperboard,
  Plus,
  Network,
  Radio,
  Folder,
  FolderOpen,
  FolderPlus,
  File,
  Upload,
  Download,
  Copy,
  Pencil,
  Trash2,
  ClipboardPaste,
  Send,
  Check,
  ChevronRight,
  Inbox,
  RefreshCw,
  UserRound,
  SlidersHorizontal,
  Monitor,
  HardDrive,
  ArrowUp,
} from 'lucide-react'
import { type DB, projectCode, groupName, stages, type Stage, empty } from './model'
import { native } from './io'
import './lan.css'
import {
  BatchPermissions,
  BatchRightsDialog,
  type BatchEntry,
  RightsEditor,
  type Rights,
  rightsLabel,
  participant,
} from './ProjectRights'
type Job = {
  report?: boolean
  id: string
  title: string
  code: string
  day: string
  end?: string
  step?: string
  notes: string
  done: boolean
  helper: boolean
  name: string
  pid: string
}
type Board = {
  rev: string
  rows: Job[]
  projects: {
    id: string
    title: string
    code: string
    stage: Stage
    start: string
    film: string
    episodes: number
  }[]
  stats: { projects: number; episodes: number; tasks: number; completed: number }
}
export function useLan(enabled = true) {
  const [status, set] = useState<Status>(),
    [error, fail] = useState('')
  async function refresh() {
    if (!native) return
    try {
      set(await command<Status>('status'))
      fail('')
    } catch (e) {
      fail(String(e))
    }
  }
  useEffect(() => {
    if (!native || !enabled) return
    refresh()
    const t = setInterval(refresh, 2000)
    return () => clearInterval(t)
  }, [])
  return { status, refresh, error }
}
type PageProps = { db: DB; lan: ReturnType<typeof useLan>; toast: (s: string) => void }
function DiscoverButton({
  lan,
  toast,
  disabled,
  goOnline,
}: Pick<PageProps, 'lan' | 'toast'> & { disabled: boolean; goOnline?: () => Promise<void> }) {
  const [searching, setSearching] = useState(false)
  async function discover() {
    setSearching(true)
    try {
      if (!lan.status?.online && goOnline) await goOnline()
      await command('discover')
      await new Promise((resolve) => setTimeout(resolve, 950))
      toast('已发送发现请求，成员列表会自动更新')
    } catch (e) {
      toast(String(e))
    } finally {
      await lan.refresh()
      setSearching(false)
    }
  }
  return (
    <button
      className="lite lanDiscover"
      disabled={disabled || searching}
      aria-busy={searching}
      onClick={discover}
      title="重新发现同一局域网的成员和设备"
    >
      <RefreshCw />
      {searching ? '发现中…' : lan.status?.online ? '刷新成员' : '上线并刷新'}
    </button>
  )
}
function memberDirectory(db: DB, peers: Peer[]) {
  const byMember = new Map(db.members.map((m) => [m.id, [] as Peer[]]))
  const devices: Peer[] = []
  for (const p of peers) (byMember.get(p.grant?.member ?? '') ?? devices).push(p)
  const people = db.members
    .map((m) => {
      const linked = byMember.get(m.id)!
      return { ...m, groupLabel: groupName(db, m.group), linked, online: linked.some((p) => !!p.ip) }
    })
    .sort((a, b) => Number(b.online) - Number(a.online))
  return { people, devices }
}
export function LanPage({ db, lan, toast }: PageProps) {
  const { status: s, refresh, error } = lan
  const [name, rename] = useState<string>(),
    [ip, host] = useState(''),
    [current, setDevice] = useState(''),
    [section, setSection] = useState('成员与设备'),
    [pendingMember, setPendingMember] = useState(''),
    [query, search] = useState(''),
    [busy, working] = useState(false)
  if (!native || !s)
    return (
      <section className="card lanPad">
        <h1>局域网协作</h1>
        <p>
          {error || (!native ? '请打开桌面版使用局域网发现、文件互传和共享目录。' : '正在读取本机设备…')}
        </p>
      </section>
    )
  const peers = s.peers.slice().sort((a, b) => Number(!!b.ip) - Number(!!a.ip))
  const peer = peers.find((p) => p.id === current)
  const { people, devices } = memberDirectory(db, peers)
  const online = people.filter((m) => m.online).length
  const pending = people.find((m) => m.id === pendingMember && !m.linked.length && !peer?.grant?.member)
  const selected = people.find((m) => m.id === peer?.grant?.member)
  async function refreshDevice() {
    setPendingMember('')
    await refresh()
  }
  const needle = query.trim().toLowerCase()
  const matches = (p: Peer) =>
    [p.name, p.grant?.alias, p.ip, p.id].some((value) => value?.toLowerCase().includes(needle))
  const visible = people.filter(
    (m) => (m.name + ' ' + m.groupLabel).toLowerCase().includes(needle) || m.linked.some(matches),
  )
  const nearby = devices.filter(matches)
  function select(id: string, member = '') {
    setDevice(id)
    setPendingMember(member)
  }
  async function run(fn: () => Promise<unknown>) {
    if (busy) return
    working(true)
    try {
      await fn()
      await refresh()
    } catch (e) {
      toast(String(e))
    } finally {
      working(false)
    }
  }
  async function goOnline() {
    await command('profile', { name: name ?? s?.name, online: true })
    rename(undefined)
    await refresh()
  }
  function profile(online: boolean) {
    run(async () => {
      await command('profile', { name: name ?? s?.name, online })
      rename(undefined)
      toast(online ? '已上线，同一局域网内可发现本机' : '已下线，停止发现和远程访问')
    })
  }
  const header = (
    <>
      <div className="lanLine">
        <h1>局域网协作</h1>
        <span className={'lanState ' + (s.online ? 'on' : '')}>
          <i />
          {s.online ? '在线' : '离线'}
        </span>
        <div className="spacer" />
        {(
          [
            ['share', '我的共享', FolderOpen],
            ['inbox', '收件箱', Inbox],
            ['trash', '回收站', Trash2],
          ] as const
        ).map(([folder, label, Icon]) => (
          <button key={folder} className="btn" onClick={() => run(() => command('open', { folder }))}>
            <Icon />
            {label}
          </button>
        ))}
      </div>
      <div className="card lanPad lanProfile">
        <div className="lanLine">
          <span className="lanBadge">
            <Monitor />
          </span>
          <b>本机</b>
          <input
            aria-label="本机名称"
            maxLength={40}
            value={name ?? s.name}
            onChange={(e) => rename(e.target.value)}
          />
          {name !== undefined && (
            <button className="lite" onClick={() => profile(s.online)}>
              保存名称
            </button>
          )}
          <div className="spacer" />
          <small>{s.ips.join(' · ') || '未发现局域网地址'}</small>
          <button
            disabled={busy}
            className={'btn ' + (!s.online ? 'primary' : '')}
            onClick={() => profile(!s.online)}
          >
            <Radio />
            {s.online ? '下线' : '上线'}
          </button>
        </div>
        <p>
          本机标识 <strong>{fingerprint(s.id)}</strong>　
          {s.online
            ? '所有本机工作室在线。切换工作室或关闭窗口不影响协作，手动下线会同时停止所有工作室的访问。'
            : '上线后所有本机工作室都可被发现。请核对设备并关联成员后再开放权限。'}
        </p>
      </div>
      {s.progress && (
        <div className="card lanPad lanLine">
          <b>正在传输</b>
          {s.progress.name}
          <progress value={s.progress.bytes} max={s.progress.size || 1} />
          <small>
            {size(s.progress.bytes)} / {size(s.progress.size)}
          </small>
        </div>
      )}
      <nav className="lanViews" aria-label="局域网视图">
        {['成员与设备', '共享文件', '共享权限'].map((label) => (
          <button key={label} aria-pressed={section === label} onClick={() => setSection(label)}>
            {label}
          </button>
        ))}
      </nav>
    </>
  )
  if (section !== '成员与设备')
    return (
      <section className="lan">
        {header}
        {section === '共享权限' ? (
          <SharingSettings {...{ db, toast, peers }} />
        ) : (
          <ShareBrowser {...{ db, lan, toast }} />
        )}
      </section>
    )
  return (
    <section className="lan">
      {header}
      <div className="lanSplit">
        <div className="card lanPeers">
          <div className="lanLine">
            <h2>成员列表</h2>
            <DiscoverButton {...{ lan, toast, goOnline }} disabled={busy} />
          </div>
          <div className="lanCounts" aria-live="polite">
            <span className="lanDot on" />
            {online} 在线
            <span className="lanDot" />
            {people.length - online} 离线
          </div>
          <input
            type="search"
            aria-label="搜索成员、分组或设备"
            placeholder="搜索成员、分组或设备"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="lanRoster" aria-label="工作室成员">
            {visible.map((m) => (
              <button
                key={m.id}
                className={(selected || pending)?.id === m.id ? 'chosen' : ''}
                onClick={() => (m.linked.length ? select(m.linked[0].id) : select('', m.id))}
              >
                <span className={'lanDot ' + (m.online ? 'on' : '')} />
                <span>
                  <b>{m.name}</b>
                  <small>
                    {m.groupLabel}
                    {!m.linked.length
                      ? ' · 未关联设备'
                      : m.linked.length > 1
                        ? ' · ' + m.linked.length + ' 台设备'
                        : ''}
                  </small>
                </span>
                <span className={'lanPresence ' + (m.online ? 'on' : '')}>
                  {m.online ? '在线' : '离线'}
                </span>
              </button>
            ))}
            {!visible.length && (
              <p>{people.length ? '没有匹配的成员' : '请在工作室设置中添加分组成员。'}</p>
            )}
          </div>
          <div className="lanLine lanOthers">
            <h2>其他设备</h2>
            <small>{devices.length} 台</small>
          </div>
          <div className="lanRoster lanDevices">
            {nearby.map((p) => (
              <button
                className={p.id === current ? 'chosen' : ''}
                key={p.id}
                onClick={() => select(p.id)}
              >
                <span className={'lanDot ' + (p.ip ? 'on' : '')} />
                <span>
                  <b>{peerLabel(p)}</b>
                  <small>{p.ip ? '在线 · ' + p.ip : '离线'}</small>
                </span>
                <ChevronRight />
              </button>
            ))}
            {!nearby.length && (
              <p>
                {needle ? '没有匹配的设备' : s.online ? '暂无其他设备' : '上线后可发现同一网络的设备'}
              </p>
            )}
          </div>
          <form
            className="lanManual"
            onSubmit={(e) => {
              e.preventDefault()
              run(async () => {
                const r = await command<{ id: string }>('probe', { ip })
                host('')
                select(r.id, pending?.id)
              })
            }}
          >
            <small>未发现设备？手动连接</small>
            <div className="lanLine">
              <input
                aria-label="对方 IP"
                placeholder="对方 IPv4 地址"
                value={ip}
                onChange={(e) => host(e.target.value)}
              />
              <button className="lite" disabled={!s.online || !ip || busy}>
                连接
              </button>
            </div>
          </form>
        </div>
        <div className="card lanPad lanDetail">
          {peer ? (
            <>
              {selected && selected.linked.length > 1 && (
                <div className="lanLine lanSwitcher">
                  <b>{selected.name}的设备</b>
                  {selected.linked.map((p) => (
                    <button
                      key={p.id}
                      className={'lite ' + (peer.id === p.id ? 'chosen' : '')}
                      onClick={() => select(p.id)}
                    >
                      {peerLabel(p)} · {p.ip ? '在线' : '离线'}
                    </button>
                  ))}
                </div>
              )}
              <PeerPanel
                key={peer.id}
                {...{ peer, db, toast }}
                refresh={refreshDevice}
                suggest={pending?.id}
              />
            </>
          ) : pending ? (
            <div className="lanEmpty">
              <UserRound />
              <h2>
                {pending.name} · {pending.groupLabel}
              </h2>
              <p>
                尚未关联设备。
                {s.online
                  ? '选择在线设备，核对标识后保存设置。若未找到设备，请点击「刷新成员」或手动连接。'
                  : '请先上线，再发现并关联成员的设备。'}
              </p>
              {devices
                .filter((p) => p.ip && !p.grant?.member)
                .map((p) => (
                  <button className="btn" key={p.id} onClick={() => select(p.id, pending.id)}>
                    <Monitor />
                    {peerLabel(p)} · {p.ip}
                  </button>
                ))}
            </div>
          ) : (
            <div className="lanEmpty">
              <Network />
              <h2>{s.online ? '选择成员或设备开始协作' : '上线后可发现成员设备'}</h2>
              <p>选择成员可关联设备、设置权限或互传文件。成员有多台设备时，任意一台在线就会显示在线。</p>
            </div>
          )}
        </div>
      </div>
      {!!s.events.length && (
        <div className="card lanPad">
          <h2>本次运行记录</h2>
          {s.events.slice(0, 10).map((line, i) => (
            <p className="lanLog" key={i}>
              {line}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}
function ShareBrowser({ db, lan, toast, remoteOnly = false }: PageProps & { remoteOnly?: boolean }) {
  const [folder, browse] = useState<{ id: string; path: string[] }>()
  const peers = lan.status?.peers ?? []
  const target = peers.find((p) => p.id === folder?.id)
  if (!folder)
    return <SharedFiles {...{ db, toast, peers, browse, remoteOnly }} online={!!lan.status?.online} />
  return (
    <div className="card lanPad lanDetail">
      <button className="lite shareBack" onClick={() => browse(undefined)}>
        返回全部共享文件
      </button>
      {target ? (
        <PeerPanel
          key={target.id}
          peer={target}
          {...{ db, toast }}
          refresh={lan.refresh}
          startPath={folder.path}
        />
      ) : (
        <p>设备已离线，请返回共享列表。</p>
      )}
    </div>
  )
}
function PeerPanel({
  peer: p,
  memberOnly = false,
  startPath,
  suggest = '',
  db,
  toast,
  refresh,
}: {
  peer: Peer
  memberOnly?: boolean
  startPath?: string[]
  suggest?: string
  db: DB
  toast: (s: string) => void
  refresh: () => Promise<void>
}) {
  const { id } = p
  const [grant, setGrant] = useState<Grant>({
    id,
    alias: '',
    inbox: false,
    access: 0,
    ...p.grant,
    member: p.grant?.member || suggest,
  })
  const [tab, choose] = useState(startPath ? 'files' : memberOnly ? 'tasks' : 'grant'),
    [rights, allow] = useState<Share>(),
    [err, error] = useState(''),
    [busy, working] = useState(false),
    [revision, bump] = useState(0)
  const [path, cd] = useState<string[]>(startPath ?? []),
    [files, list] = useState<Entry[]>([]),
    [selection, select] = useState(''),
    [dialog, ask] = useState<{ op: string; name: string; to: string }>()
  const [focus, focusProject] = useState('')
  const [board, load] = useState<Board>(),
    [draft, edit] = useState<{ job: Job; rev: string }>()
  const locked = useRef(false)
  const writable = rights?.access === 2,
    selected = files.find((x) => x.name === selection)
  const active = !!p.ip
  useEffect(() => {
    if (!active) {
      allow(undefined)
      list([])
      load(undefined)
      return
    }
    let stop = false,
      reading = false
    const tick = async () => {
      if (reading || locked.current) return
      reading = true
      try {
        const info = await command<Share>(memberOnly ? 'resume' : 'hello', { id })
        if (stop) return
        if (!info.tasks) {
          load(undefined)
          edit(undefined)
        }
        if (tab === 'files' && info.access) {
          const v = await command<{ rows: Entry[]; access?: number }>('list', { id, path })
          if (stop) return
          info.access = v.access ?? info.access
          list(
            v.rows.sort(
              (a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'zh-CN'),
            ),
          )
        }
        allow(info)
        if (tab === 'files' && !info.access) list([])
        if (tab === 'tasks' && info.tasks) {
          const v = await command<Board>('tasks', { id })
          if (!stop) load(v)
        }
        if (!stop) error('')
      } catch (e) {
        if (!stop) {
          error(String(e))
          allow(undefined)
          load(undefined)
          list([])
          if (tab === 'files' && path.length) changePath([])
        }
      } finally {
        reading = false
      }
    }
    tick()
    const t = setInterval(tick, 4500)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [id, active, path, tab, revision, memberOnly])
  function changePath(next: string[]) {
    allow(undefined)
    cd(next)
    select('')
    list([])
    ask(undefined)
  }
  async function act(op: string, extra: object = {}, label = '') {
    if (locked.current) return
    locked.current = true
    working(true)
    try {
      const result = await command<{ count?: number; warning?: string } | null>(op, {
        id,
        path,
        ...extra,
      })
      if (result === null && op !== 'grant') return
      ask(undefined)
      edit(undefined)
      select('')
      toast(result?.warning || label || (result?.count ? '已传输 ' + result.count + ' 项' : '操作完成'))
      await refresh()
    } catch (e) {
      toast(String(e))
    } finally {
      locked.current = false
      working(false)
      bump((x) => x + 1)
    }
  }
  useEffect(() => {
    if (tab !== 'files' || !rights?.access || !active || dialog) return
    const key = (e: KeyboardEvent) => {
      if (
        (e.target as Element)?.closest('input,textarea,select,[contenteditable]') ||
        !(e.metaKey || e.ctrlKey)
      )
        return
      if (e.key.toLowerCase() === 'v' && writable) {
        e.preventDefault()
        act('paste')
      }
      if (e.key.toLowerCase() === 'c' && selected && !window.getSelection()?.toString()) {
        e.preventDefault()
        act('copy', selected, '已复制，可在本机粘贴')
      }
    }
    const drop = (e: Event) => {
      if (writable) act('drop', { paths: (e as CustomEvent).detail })
      else toast('当前目录为只读')
    }
    window.addEventListener('keydown', key)
    window.addEventListener('lan-drop', drop)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('lan-drop', drop)
    }
  })
  return (
    <>
      {memberOnly ? (
        <div className="lanLine projectToolbar">
          <h2>我的项目</h2>
          <div className="spacer" />
          <button className="lite" disabled={busy} onClick={() => bump((v) => v + 1)}>
            <RefreshCw />
            刷新项目
          </button>
        </div>
      ) : (
        <>
          <div className="lanLine">
            <span className="lanBadge">
              <UserRound />
            </span>
            <div>
              <h2>{p.grant?.alias || rights?.name || p.name || peerLabel(p)}</h2>
              <small>
                {active ? (rights?.name || p.name) + ' · ' + p.ip : '离线'} · {fingerprint(id)}
              </small>
            </div>
            <div className="spacer" />
            {active && (
              <button
                className="btn primary"
                disabled={busy || !rights?.inbox}
                title={rights?.inbox ? '直接发送至对方收件箱' : '请对方开启收件权限'}
                onClick={() => act('send')}
              >
                <Send />
                {rights?.inbox ? '发送文件' : '对方未开启收件'}
              </button>
            )}
          </div>
          <div className="lanTabs">
            {[
              ['grant', '备注与授权'],
              ['files', '对方的共享'],
            ]
              .filter(([key]) => !startPath || key === 'files')
              .map(([key, label]) => (
                <button
                  key={key}
                  className={tab === key ? 'selected' : ''}
                  disabled={busy}
                  onClick={() => {
                    choose(key)
                    ask(undefined)
                  }}
                >
                  {label}
                </button>
              ))}
            <div className="spacer" />
            <button className="icon" title="刷新" onClick={() => bump((x) => x + 1)}>
              <RefreshCw />
            </button>
          </div>
        </>
      )}
      {err && <p className="lanErr">{err}</p>}
      {tab === 'grant' ? (
        <div className="lanGrant">
          <p>请与对方核对设备标识。以下权限只授予这台设备，对方需要另行为你授权。</p>
          <label>
            本地备注
            <input
              maxLength={40}
              placeholder="如 张宁 · 后期工作站"
              value={grant.alias}
              onChange={(e) => setGrant({ ...grant, alias: e.target.value })}
            />
          </label>
          <label>
            关联成员
            <select
              value={grant.member}
              onChange={(e) => setGrant({ ...grant, member: e.target.value })}
            >
              <option value="">不关联任务</option>
              {grant.member && !db.members.some((m) => m.id === grant.member) && (
                <option value={grant.member}>成员已删除，请重新选择</option>
              )}
              {db.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {groupName(db, m.group)} · {m.name}
                </option>
              ))}
            </select>
          </label>
          <small>关联后可使用该成员的项目和共享权限。请先核对设备标识。</small>
          <label>
            共享目录
            <select
              value={grant.access}
              onChange={(e) => setGrant({ ...grant, access: +e.target.value })}
            >
              <option value={0}>不开放</option>
              <option value={1}>只读 · 浏览、下载和复制</option>
              <option value={2}>读写 · 允许增添、改名和移到回收站</option>
            </select>
          </label>
          <small>「共享权限」中设置的成员或文件规则优先于这台设备的共享权限。</small>
          <label>
            文件互传
            <span>
              <input
                type="checkbox"
                checked={grant.inbox}
                onChange={(e) => setGrant({ ...grant, inbox: e.target.checked })}
              />{' '}
              允许对方向我的收件箱发送文件
            </span>
          </label>
          <div className="lanLine">
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => act('grant', grant, '已保存设备设置')}
            >
              <Check />
              保存设置
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                const next = { ...grant, member: '', access: 0, inbox: false }
                setGrant(next)
                act('grant', { ...next, revokeAll: true }, '已撤销项目和文件权限')
              }}
            >
              撤销全部权限
            </button>
          </div>
        </div>
      ) : !active ? (
        <p>设备已离线，重新上线后可继续操作。</p>
      ) : !rights ? (
        <p>{err ? '请检查网络或刷新。' : '正在连接…'}</p>
      ) : tab === 'files' ? (
        <>
          {!rights.access ? (
            <p>请让对方在「备注与授权」中为本机开放共享目录。</p>
          ) : (
            <>
              <div className="lanLine lanPath">
                <button disabled={!path.length} onClick={() => changePath(path.slice(0, -1))}>
                  <ArrowUp />
                </button>
                <button onClick={() => changePath([])}>
                  <HardDrive />
                  共享目录
                </button>
                {path.map((n, i) => (
                  <button key={i} onClick={() => changePath(path.slice(0, i + 1))}>
                    <ChevronRight />
                    {n}
                  </button>
                ))}
                <small>{writable ? '可读写' : '只读'}</small>
              </div>
              {writable && (
                <div className="lanLine lanTools">
                  <button className="btn" onClick={() => ask({ op: 'mkdir', name: '', to: '' })}>
                    <FolderPlus />
                    新建文件夹
                  </button>
                  <button className="btn" onClick={() => act('put')}>
                    <Upload />
                    上传
                  </button>
                  <button className="btn" onClick={() => act('paste')}>
                    <ClipboardPaste />
                    粘贴
                  </button>
                </div>
              )}
              {dialog && (
                <form
                  className="lanLine lanPrompt"
                  onSubmit={(e) => {
                    e.preventDefault()
                    act(dialog.op, { ...dialog, name: dialog.op === 'mkdir' ? dialog.to : dialog.name })
                  }}
                >
                  {dialog.op === 'trash' ? (
                    <b>将「{dialog.name}」移至对方回收站？</b>
                  ) : (
                    <input
                      autoFocus
                      required
                      placeholder="输入名称"
                      aria-label="名称"
                      value={dialog.to}
                      onChange={(e) => ask({ ...dialog, to: e.target.value })}
                    />
                  )}
                  <button className="btn primary" disabled={busy}>
                    确认
                  </button>
                  <button type="button" onClick={() => ask(undefined)}>
                    取消
                  </button>
                </form>
              )}
              <div className="lanFiles">
                {files.map((row) => (
                  <div
                    className={'lanEntry ' + (row.name === selection ? 'chosen' : '')}
                    key={row.name}
                    onClick={() => select(row.name)}
                  >
                    <button
                      title={row.name}
                      onClick={() => {
                        if (row.folder) changePath([...path, row.name])
                      }}
                    >
                      {row.folder ? <Folder /> : <File />}
                      <span>{row.name}</span>
                    </button>
                    {row.access !== undefined && <small>{row.access === 2 ? '读写' : '只读'}</small>}
                    <small title={new Date(row.time * 1000).toLocaleString()}>
                      {row.folder ? '文件夹' : size(row.size)}
                    </small>
                    <button
                      className="icon"
                      title="复制到系统剪贴板"
                      onClick={() => act('copy', row, '已复制，可在本机粘贴')}
                    >
                      <Copy />
                    </button>
                    <button
                      className="icon"
                      title="下载到本地"
                      onClick={() => act('download', row, '已保存到本地')}
                    >
                      <Download />
                    </button>
                    {(row.access ?? rights.access) === 2 && (
                      <>
                        {!row.pinned && (
                          <button
                            className="icon"
                            title="重命名"
                            onClick={() => ask({ op: 'rename', name: row.name, to: row.name })}
                          >
                            <Pencil />
                          </button>
                        )}
                        <button
                          className="icon"
                          title="移到回收站"
                          onClick={() => ask({ op: 'trash', name: row.name, to: '' })}
                        >
                          <Trash2 />
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {!files.length && <p className="lanBlank">此目录暂无文件</p>}
              <p>
                {writable ? '可拖入文件或目录，也可从访达或资源管理器复制后按 ⌘/Ctrl + V 粘贴。' : ''}
                选中文件后按 ⌘/Ctrl + C 复制到本机。单文件最大 32 GB。
              </p>
            </>
          )}
        </>
      ) : !rights.tasks ? (
        <p>暂无可访问的项目，请联系创建人发送项目邀请。</p>
      ) : !board ? (
        <p>正在读取任务…</p>
      ) : (
        <>
          <div className="memberStats">
            {[
              ['已加入项目', board.stats.projects],
              ['项目总集数', board.stats.episodes],
              ['我的制作任务', board.stats.tasks],
              ['已完成任务', board.stats.completed],
            ].map(([name, n]) => (
              <div key={name}>
                <small>{name}</small>
                <b>{n}</b>
              </div>
            ))}
          </div>
          <div className="collabProjects">
            {board.projects.map((project) => (
              <button
                type="button"
                key={project.id}
                className="sharedProject"
                aria-pressed={focus === project.id}
                onClick={() => {
                  focusProject(focus === project.id ? '' : project.id)
                  edit(undefined)
                }}
              >
                <span className="projectCode">{projectCode(project.code || '') || '未编号'}</span>
                <span className="lanState">{stages[project.stage]}</span>
                <b>{project.title}</b>
                <small>
                  {project.episodes} 集 · {project.film || project.start}
                </small>
              </button>
            ))}
          </div>
          <div className="lanLine memberJobs">
            <h2>我的任务</h2>
            <div className="spacer" />
            {focus ? (
              <button className="lite" onClick={() => focusProject('')}>
                显示全部任务
              </button>
            ) : (
              <small>点击项目筛选任务</small>
            )}
          </div>
          {!board.rows.some((t) => !focus || t.pid === focus) && <p>暂时没有分给你的制作任务。</p>}
          {board.rows
            .filter((t) => !focus || t.pid === focus)
            .map((t) => (
              <div className="lanTask" key={t.id}>
                <div className="lanLine">
                  <b>
                    {t.title} · {t.step || '制作任务'}
                  </b>
                  <small>
                    {t.name} · {t.helper ? '协作' : '负责'} · {t.day}
                    {t.end && ' 至 ' + t.end}
                  </small>
                  <div className="spacer" />
                  {t.report === false ? (
                    <small>只读</small>
                  ) : (
                    <button className="lite" onClick={() => edit({ job: t, rev: board.rev })}>
                      {t.done ? '已完成' : '回报进度'}
                    </button>
                  )}
                </div>
                {t.report !== false && draft?.job.id === t.id ? (
                  <>
                    <textarea
                      rows={3}
                      maxLength={2000}
                      value={draft.job.notes}
                      onChange={(e) => edit({ ...draft, job: { ...draft.job, notes: e.target.value } })}
                    />
                    <div className="lanLine">
                      <label>
                        <input
                          type="checkbox"
                          checked={draft.job.done}
                          onChange={(e) =>
                            edit({ ...draft, job: { ...draft.job, done: e.target.checked } })
                          }
                        />{' '}
                        已完成
                      </label>
                      <div className="spacer" />
                      <button onClick={() => edit(undefined)}>取消</button>
                      <button
                        className="btn primary"
                        disabled={busy || draft.rev !== board.rev}
                        onClick={() =>
                          act(
                            'report',
                            { task: t.id, rev: draft.rev, done: draft.job.done, notes: draft.job.notes },
                            '已同步给对方',
                          )
                        }
                      >
                        同步进度
                      </button>
                    </div>
                    {draft.rev !== board.rev && (
                      <p className="lanErr">工作室已更新，请保留备注，取消后重新编辑。</p>
                    )}
                  </>
                ) : (
                  <p>{t.notes}</p>
                )}
              </div>
            ))}
        </>
      )}
      {busy && <p className="lanBusy">正在处理，请等待完成…</p>}
    </>
  )
}
type InviteRow = {
  rights?: Rights
  key: string
  kind: 'member' | 'link' | 'device'
  device: string
  member: string
  name: string
  expires: number
}
export function PermissionPage(props: PageProps) {
  const projects = props.db.projects.filter((p) => !p.deletedAt && p.stage !== 'discard')
  const [choice, select] = useState('')
  const [batch, switchBatch] = useState(false)
  const pid = projects.find((p) => p.id === choice)?.id || projects[0]?.id
  return (
    <div className="rightsPage">
      <div className="heading">
        <h1>成员权限</h1>
        <div className="seg">
          <button
            className={!batch ? 'on' : ''}
            aria-pressed={!batch}
            onClick={() => switchBatch(false)}
          >
            按项目设置
          </button>
          <button className={batch ? 'on' : ''} aria-pressed={batch} onClick={() => switchBatch(true)}>
            按成员批量设置
          </button>
        </div>
      </div>
      {batch ? (
        <BatchPermissions
          db={props.db}
          projects={projects}
          status={props.lan.status}
          toast={props.toast}
        />
      ) : (
        <>
          <div className="projectPick">
            <p className="intro">选择项目，勾选成员后统一设置权限。文件共享单独授权。</p>
            {pid && (
              <select aria-label="权限项目" value={pid} onChange={(e) => select(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectCode(p.code)}　{p.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          {pid ? (
            <ProjectInvite key={pid} pid={pid} {...props} always />
          ) : (
            <div className="card empty">请先创建项目，再分配成员权限。</div>
          )}
        </>
      )}
    </div>
  )
}
export function ProjectInvite({
  pid,
  db,
  lan,
  toast,
  always = false,
}: PageProps & { pid: string; always?: boolean }) {
  const [custom, configure] = useState('')
  const [opened, open] = useState(always),
    [members, pick] = useState<string[]>([]),
    [rows, list] = useState<InviteRow[]>(),
    [link, show] = useState(''),
    [ip, address] = useState(''),
    [busy, working] = useState(false),
    [query, search] = useState('')
  const info = lan.status
  const addr = ip || info?.ips[0] || ''
  const [review, preview] = useState<BatchEntry[]>()
  const all = useRef<HTMLInputElement>(null)
  const project = db.projects.find((p) => p.id === pid)
  const assigned = new Map(
    (rows ?? [])
      .filter((r) => r.kind !== 'link' && r.member)
      .map((r) => [r.member, r.rights ?? participant]),
  )
  const picked = new Set(members)
  const selected = db.members.filter((m) => picked.has(m.id))
  const canAdd = selected.length > 0 && selected.every((m) => !assigned.has(m.id))
  const visible = db.members.filter((m) =>
    (groupName(db, m.group) + m.name).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const checked = visible.filter((m) => picked.has(m.id)).length
  useEffect(() => {
    if (all.current) all.current.indeterminate = checked > 0 && checked < visible.length
  }, [checked, visible.length, opened])
  function toggle(items: DB['members'], on: boolean) {
    const next = new Set(members)
    items.forEach((m) => (on ? next.add(m.id) : next.delete(m.id)))
    pick([...next])
  }
  async function saveBatch(rights: Rights) {
    if (!review || busy) return
    await run(async () => {
      await command('batch_members', {
        pid,
        members: review.map(({ id, before }) => ({ id, before })),
        rights,
      })
      pick([])
      search('')
      toast('已为 ' + review.length + ' 位成员设置项目权限')
    })
    preview(undefined)
  }
  const memberLabel = (id: string) => {
    const m = db.members.find((x) => x.id === id)
    return m ? groupName(db, m.group) + ' · ' + m.name : '成员已删除'
  }
  function connection(id: string) {
    const contacts = info?.peers.filter((p) => p.grant?.member === id) ?? []
    return contacts.some((p) => p.ip) ? '在线' : contacts.length ? '离线' : '待关联设备'
  }
  const refresh = async () => list(await command<InviteRow[]>('invites', { pid }))
  useEffect(() => {
    if (!opened) return
    let done = false
    const tick = () =>
      refresh().catch((e) => {
        if (!done) toast(String(e))
      })
    tick()
    const timer = setInterval(tick, 4500)
    return () => {
      done = true
      clearInterval(timer)
    }
  }, [pid, opened])
  async function run(fn: () => Promise<void>) {
    if (busy) return
    working(true)
    try {
      await fn()
      await refresh()
    } catch (e) {
      toast(String(e))
    } finally {
      working(false)
    }
  }
  function issue() {
    if (!info) return
    run(async () => {
      if (!info.online) {
        await command('profile', { name: info.name, online: true })
        await lan.refresh()
      }
      const result = await command<{ copied: boolean; link: string }>('issue', { pid, ip: addr })
      show(result.link)
      toast(result.copied ? '多人分享链接已复制' : '请选中链接，手动复制')
    })
  }
  if (!native) return null
  return (
    <section className="projectInvite">
      <div className="lanLine">
        <b>项目成员</b>
        <small>仅分享这个项目</small>
        <div className="spacer" />
        {!always && (
          <button type="button" className="lite" onClick={() => open(!opened)}>
            <UserRound />
            {opened ? '收起邀请' : '邀请成员'}
          </button>
        )}
      </div>
      {opened && (
        <>
          <div className="lanLine">
            <label className="memberSelectAll">
              <input
                ref={all}
                type="checkbox"
                aria-label="全选筛选结果"
                disabled={busy || !rows || !visible.length}
                checked={visible.length > 0 && checked === visible.length}
                onChange={(e) => toggle(visible, e.target.checked)}
              />
              {query.trim() ? '全选搜索结果' : '全选成员'} · {visible.length}
            </label>
            <input
              aria-label="搜索分组或成员"
              placeholder="搜索分组或成员"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
            />
          </div>
          <div className="inviteRoster">
            {visible.map((m) => {
              const rights = assigned.get(m.id)
              const label = groupName(db, m.group) + ' · ' + m.name
              return (
                <label key={m.id} className={picked.has(m.id) ? 'picked' : ''} title={label}>
                  <input
                    type="checkbox"
                    aria-label={'选择成员 ' + label}
                    disabled={!rows || busy}
                    checked={picked.has(m.id)}
                    onChange={(e) => toggle([m], e.target.checked)}
                  />
                  <span>{label}</span>
                  <small>{connection(m.id)}</small>
                  {rights ? (
                    <strong>{rightsLabel(rights)}</strong>
                  ) : (
                    <em>{rows ? '未加入' : '读取中'}</em>
                  )}
                </label>
              )
            })}
            {!visible.length && (
              <p>
                {db.members.length ? '未找到匹配的成员' : '可先在工作室设置中添加资产组或剪辑组成员。'}
              </p>
            )}
          </div>
          <div className="batchBar memberActions">
            <b>已选 {selected.length} 位成员</b>
            {selected.length > checked && <small>含筛选外 {selected.length - checked} 位</small>}
            {!!selected.length && (
              <button type="button" className="link" disabled={busy} onClick={() => pick([])}>
                清空
              </button>
            )}
            <div className="spacer" />
            {canAdd && (
              <button
                type="button"
                className="btn"
                disabled={busy || !rows}
                onClick={() =>
                  run(async () => {
                    await command('add_members', { pid, members: selected.map((m) => m.id) })
                    toast('已添加 ' + selected.length + ' 位项目成员')
                    pick([])
                    search('')
                  })
                }
              >
                添加所选 · {selected.length}
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={busy || !rows || !selected.length}
              onClick={() => {
                configure('')
                preview(
                  selected.map((m) => ({
                    id: m.id,
                    label: groupName(db, m.group) + ' · ' + m.name,
                    before: assigned.get(m.id) ?? null,
                  })),
                )
              }}
            >
              <SlidersHorizontal />
              统一设置权限
            </button>
          </div>
          {review && (
            <BatchRightsDialog
              target="成员"
              entries={review}
              busy={busy}
              name={project ? project.title + ' · ' + projectCode(project.code) : '当前项目'}
              cancel={() => preview(undefined)}
              save={saveBatch}
            />
          )}
          <p>可勾选离线成员。保存权限时自动加入项目，未关联设备的成员可在「局域网协作」中绑定。</p>
          <div className="lanLine passRow">
            <b>多人邀请链接</b>
            <div className="spacer" />
            {(info?.ips.length ?? 0) > 1 && (
              <select aria-label="本机局域网地址" value={addr} onChange={(e) => address(e.target.value)}>
                {info?.ips.map((i) => (
                  <option key={i}>{i}</option>
                ))}
              </select>
            )}
            <button type="button" className="btn" disabled={!addr || busy} onClick={issue}>
              <Copy />
              {info?.online ? '复制分享链接' : '上线并复制分享链接'}
            </button>
          </div>
          <p>
            {lan.error ||
              (!addr
                ? '连接局域网后可以生成链接。'
                : '同一条链接 24 小时内可供多人加入。停用链接不影响已加入成员。文件权限需另行设置。')}
          </p>
          {link && (
            <input
              className="inviteLink"
              aria-label="项目分享链接"
              readOnly
              onFocus={(e) => e.currentTarget.select()}
              value={link}
            />
          )}
          {rows?.map((r) => (
            <div key={r.key}>
              <div className="lanLine passRow">
                <b>
                  {r.kind === 'member'
                    ? memberLabel(r.member)
                    : r.kind === 'device'
                      ? r.name
                      : '多人链接'}
                </b>
                <small>
                  {r.kind === 'member'
                    ? connection(r.member)
                    : r.kind === 'device'
                      ? (r.member ? memberLabel(r.member) : '未关联成员') + ' · ' + fingerprint(r.device)
                      : new Date(r.expires * 1000).toLocaleString() + ' 截止'}
                </small>
                <div className="spacer" />
                {r.kind !== 'link' && (
                  <>
                    <small>{rightsLabel(r.rights ?? participant)}</small>
                    <button
                      className="lite"
                      type="button"
                      disabled={busy}
                      onClick={() => configure(custom === r.key ? '' : r.key)}
                    >
                      设置权限
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  className="lite"
                  onClick={() =>
                    run(async () => {
                      await command('revoke', { pid, key: r.key })
                      if (r.kind === 'link') show('')
                      toast(r.kind === 'link' ? '已停用链接，已加入成员保留' : '已移除此项授权')
                    })
                  }
                >
                  {r.kind === 'link' ? '停用链接' : r.kind === 'device' ? '移除设备' : '移除成员'}
                </button>
              </div>
              {custom === r.key && r.kind !== 'link' && (
                <RightsEditor
                  key={r.member + JSON.stringify(r.rights)}
                  name={r.member ? memberLabel(r.member) : r.name}
                  rights={r.rights ?? participant}
                  busy={busy}
                  cancel={() => configure('')}
                  save={(rights) =>
                    run(async () => {
                      await command('set_rights', { pid, key: r.key, member: r.member || '', rights })
                      configure('')
                      toast('项目权限已更新')
                    })
                  }
                />
              )}
            </div>
          ))}
        </>
      )}
    </section>
  )
}
export function MemberHome({
  workspaceNav,
  lan,
  toast,
  exit,
  current,
  select,
  switcher,
  myStatus,
  memberView,
  setMemberView,
}: {
  workspaceNav: ReactNode
  current: string
  select: (id: string) => void
  switcher: ReactNode
  myStatus: ReactNode
  memberView: 'projects' | 'invite' | 'files'
  setMemberView: (value: 'projects' | 'invite' | 'files') => void
  lan: ReturnType<typeof useLan>
  toast: (s: string) => void
  exit: () => void
}) {
  const s = lan.status
  const showFiles = memberView === 'files'
  const [link, paste] = useState(''),
    [busy, working] = useState(false),
    [name, rename] = useState<string>(),
    [err, fail] = useState('')
  const hosts = s?.hosts ?? []
  const host = hosts.find((h) => h.id === current) ?? hosts[0]
  useEffect(() => {
    if (s?.pending) {
      setMemberView('invite')
      paste(s.pending)
      fail('')
    }
  }, [s?.pending])
  // Check only devices already announced by the local discovery service.
  const candidates = s?.online
    ? s.peers
        .filter((p) => p.ip && !hosts.some((h) => h.id === p.id))
        .map((p) => p.id)
        .sort()
        .join(',')
    : ''
  useEffect(() => {
    if (!candidates) return
    const peers = candidates.split(',')
    let stopped = false
    let timer = 0
    const poll = async () => {
      for (const id of peers) {
        if (stopped) return
        try {
          const permissions = await command<Share>('hello', { id })
          if (permissions.tasks && !stopped) await lan.refresh()
        } catch {
          /* An announcement can expire before the authenticated handshake. */
        }
      }
      if (!stopped) timer = window.setTimeout(poll, 6500)
    }
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [candidates])
  const active = s?.online && host
  async function connect(join: boolean) {
    if (!s || busy) return
    working(true)
    fail('')
    try {
      if (join && !/^changji:\/\/join\/[a-f0-9]{64}\/[0-9.]+\/[a-f0-9]{32}$/.test(link.trim()))
        throw Error('链接格式不正确，请重新复制')
      if (name !== undefined || !s.online)
        await command('profile', { name: name ?? s.name, online: true })
      if (join) {
        const result = await command<{ id: string; title: string }>('join', { link: link.trim() })
        await lan.refresh()
        setMemberView('projects')
        select(result.id)
        paste('')
        toast('已加入「' + result.title + '」')
      }
      rename(undefined)
      await lan.refresh()
    } catch (e) {
      fail(String(e))
      await lan.refresh()
    } finally {
      working(false)
    }
  }
  return (
    <div className="app collabApp">
      <aside>
        <div className="brand">
          <div>
            <Clapperboard />
          </div>
          场记统筹
        </div>
        {switcher}
        <nav>
          {workspaceNav}
          <label>我加入的工作室</label>
          {hosts.map((h) => (
            <button
              key={h.id}
              title={h.name + ' · ' + fingerprint(h.id)}
              className={'nav hostNav ' + (host?.id === h.id ? 'selectedHost' : '')}
              onClick={() => {
                select(h.id)
                setMemberView('projects')
              }}
            >
              <span
                className={
                  'lanDot ' + (s?.online && s.peers.some((p) => p.id === h.id && p.ip) ? 'on' : '')
                }
              />
              <span>
                {h.name}
                <small>协作者</small>
              </span>
            </button>
          ))}
          <button
            className="nav"
            onClick={() => {
              setMemberView('invite')
            }}
          >
            <Plus />
            加入项目
          </button>
        </nav>
        <div className="bottom">
          <button className="nav" onClick={exit}>
            <Monitor />
            返回本机工作室
          </button>
          {myStatus}
        </div>
      </aside>
      <main>
        <header>
          <span className="crumb">
            工作台 <ChevronRight />
            <b>{showFiles ? '共享文件' : '协作项目'}</b>
          </span>
          <div className="spacer" />
          <span className="myIdentity">
            <UserRound />
            {s?.name}{' '}
            <span className={'lanState ' + (s?.online ? 'on' : '')}>
              <i />
              {s?.online ? '在线' : '离线'}
            </span>
          </span>
        </header>
        <div className="scroll">
          <div className="content memberWrap lan">
            {showFiles ? (
              <ShareBrowser db={empty()} {...{ lan, toast }} remoteOnly />
            ) : (
              <>
                <div className="lanLine">
                  <h1>{host?.name || '协作项目'}</h1>
                  {host && <span className="studioRole">协作者</span>}
                  <div className="spacer" />
                  {s?.online && <DiscoverButton lan={lan} toast={toast} disabled={busy} />}
                  <button className="btn primary" onClick={() => setMemberView('invite')}>
                    <Plus />
                    通过邀请加入
                  </button>
                </div>
                {(memberView === 'invite' || s?.pending || !host) && (
                  <div className="card lanPad joinBox">
                    <div className="lanLine">
                      <b>加入项目</b>
                      <input
                        aria-label="成员设备名称"
                        value={name ?? s?.name ?? ''}
                        onChange={(e) => rename(e.target.value)}
                        maxLength={40}
                      />
                      <input
                        className="joinInput"
                        type="text"
                        aria-label="邀请链接"
                        placeholder="粘贴创建人分享的 changji:// 邀请链接"
                        value={link}
                        onChange={(e) => {
                          paste(e.target.value)
                          fail('')
                        }}
                      />
                      <button
                        className="btn primary"
                        disabled={!s || busy || !link.trim()}
                        onClick={() => connect(true)}
                      >
                        {s?.online ? '确认加入' : '上线并加入'}
                      </button>
                    </div>
                    <p>
                      {s?.pending
                        ? '你收到了一份项目邀请。确认加入后，创建人会看到你的设备名称和标识。'
                        : '请与创建人连接同一局域网。只显示你已加入的项目及个人任务，统计按创建人分别计算。'}
                    </p>
                    {host && !s?.pending && (
                      <button className="lite" onClick={() => setMemberView('projects')}>
                        收起
                      </button>
                    )}
                  </div>
                )}
                {(err || lan.error) && <p className="lanErr">{err || lan.error}</p>}
                <div className="card lanPad lanDetail">
                  {active ? (
                    <PeerPanel
                      key={host.id}
                      memberOnly
                      peer={{ id: host.id, name: host.name, ip: host.ip }}
                      db={empty()}
                      toast={toast}
                      refresh={lan.refresh}
                    />
                  ) : (
                    <div className="lanEmpty">
                      <Network />
                      <h2>{!s?.online ? '上线后查看项目' : '等待创建人添加或发送邀请'}</h2>
                      {!s?.online ? (
                        <button className="btn primary" onClick={() => connect(false)}>
                          上线并查看
                        </button>
                      ) : (
                        <p>
                          创建人可直接把你加入项目，或发送多人分享链接。已关联的设备上线后会自动查找项目。
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
