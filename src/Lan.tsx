import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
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
  Monitor,
  HardDrive,
  ArrowUp,
} from 'lucide-react'
import { type DB, groupName } from './model'
import { native } from './io'
import './lan.css'
type Grant = { id: string; alias: string; member: string; inbox: boolean; access: number }
type Peer = { id: string; name?: string; ip?: string; grant?: Grant }
type Status = {
  name: string
  online: boolean
  id: string
  peers: Peer[]
  ips: string[]
  events: string[]
  changes: number
  progress?: { name: string; bytes: number; size: number }
}
type Share = { name: string; access: number; inbox: boolean; tasks: boolean }
type Entry = { name: string; folder: boolean; size: number; time: number }
type Job = {
  id: string
  title: string
  code: string
  day: string
  end?: string
  step?: string
  notes: string
  done: boolean
  helper: boolean
}
type Board = { member: string; rev: number; rows: Job[] }
const command = <T = unknown,>(op: string, payload: unknown = {}) =>
  invoke<T>('network', { op, payload })
const fingerprint = (id: string) => id.slice(0, 16).toUpperCase().match(/.{4}/g)?.join(' ')
const size = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KB'
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + ' MB'
        : (n / 1073741824).toFixed(2) + ' GB'
export function useLan() {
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
    if (!native) return
    refresh()
    const t = setInterval(refresh, 2000)
    return () => clearInterval(t)
  }, [])
  return { status, refresh, error }
}
type PageProps = { db: DB; lan: ReturnType<typeof useLan>; toast: (s: string) => void }
export function LanPage({ db, lan, toast }: PageProps) {
  const { status: s, refresh, error } = lan
  const [name, rename] = useState<string>(),
    [ip, host] = useState(''),
    [current, select] = useState(''),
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
  function profile(online: boolean) {
    run(async () => {
      await command('profile', { name: name ?? s?.name, online })
      rename(undefined)
      toast(online ? '已上线，同一局域网内可发现本机' : '已下线，停止发现和远程访问')
    })
  }
  return (
    <section className="lan">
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
            ? '关闭窗口后托盘保持在线。重新启动时恢复在线状态。'
            : '上线后广播本机名称和标识。收件、共享与任务权限需逐台授权。'}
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
      <div className="lanSplit">
        <div className="card lanPeers">
          <div className="lanLine">
            <h2>附近设备</h2>
            <small>{peers.filter((v) => v.ip).length} 在线</small>
          </div>
          {peers.map((p) => (
            <button className={p.id === current ? 'chosen' : ''} key={p.id} onClick={() => select(p.id)}>
              <span className={'lanDot ' + (p.ip ? 'on' : '')} />
              <span>
                <b>{p.grant?.alias || p.name || p.id.slice(0, 8)}</b>
                <small>
                  {p.ip || '离线'}
                  {p.grant?.member ? ' · 已关联' : ''}
                </small>
              </span>
              <ChevronRight />
            </button>
          ))}
          {!peers.length && <p>{s.online ? '正在自动发现设备…' : '上线后可发现同一网络的用户'}</p>}
          <form
            className="lanManual"
            onSubmit={(e) => {
              e.preventDefault()
              run(async () => {
                const r = await command<{ id: string }>('probe', { ip })
                host('')
                select(r.id)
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
            <PeerPanel key={peer.id} {...{ peer, db, toast, refresh }} />
          ) : (
            <div className="lanEmpty">
              <Network />
              <h2>{s.online ? '选择设备开始协作' : '文件留在自己的电脑上'}</h2>
              <p>
                把要共享的内容放入「我的共享」。选中对方设备，核对标识，再为对方设置权限。互传文件会单独保存在收件箱。
              </p>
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
function PeerPanel({
  peer: p,
  db,
  toast,
  refresh,
}: {
  peer: Peer
  db: DB
  toast: (s: string) => void
  refresh: () => Promise<void>
}) {
  const { id } = p
  const [grant, setGrant] = useState<Grant>(
    p.grant || { id, alias: '', inbox: false, member: '', access: 0 },
  )
  const [tab, choose] = useState('grant'),
    [rights, allow] = useState<Share>(),
    [err, error] = useState(''),
    [busy, working] = useState(false),
    [revision, bump] = useState(0)
  const [path, cd] = useState<string[]>([]),
    [files, list] = useState<Entry[]>([]),
    [selection, select] = useState(''),
    [dialog, ask] = useState<{ op: string; name: string; to: string }>()
  const [board, load] = useState<Board>(),
    [draft, edit] = useState<{ job: Job; rev: number }>()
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
        const info = await command<Share>('hello', { id })
        if (stop) return
        allow(info)
        if (tab === 'files' && info.access) {
          const v = await command<{ rows: Entry[] }>('list', { id, path })
          if (!stop)
            list(
              v.rows.sort(
                (a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'zh-CN'),
              ),
            )
        }
        if (tab === 'tasks' && info.tasks) {
          const v = await command<Board>('tasks', { id })
          if (!stop) load(v)
        }
        if (!stop) error('')
      } catch (e) {
        if (!stop) {
          error(String(e))
          allow(undefined)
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
  }, [id, active, path, tab, revision])
  function changePath(next: string[]) {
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
      <div className="lanLine">
        <span className="lanBadge">
          <UserRound />
        </span>
        <div>
          <h2>{p.grant?.alias || rights?.name || p.name || '离线设备'}</h2>
          <small>
            {rights?.name || p.name} · {fingerprint(id)}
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
          ['tasks', '我的协作任务'],
        ].map(([key, label]) => (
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
          <small>关联后可查看该成员负责或参与的制作中任务，并回报完成状态和备注。</small>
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
                act('grant', next, '已撤销全部权限')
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
                    {writable && (
                      <>
                        <button
                          className="icon"
                          title="重命名"
                          onClick={() => ask({ op: 'rename', name: row.name, to: row.name })}
                        >
                          <Pencil />
                        </button>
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
        <p>请让对方将本机关联到资产组或剪辑组成员。</p>
      ) : !board ? (
        <p>正在读取任务…</p>
      ) : (
        <>
          <p>
            {board.member} · {board.rows.length} 条制作中任务 · 每隔几秒自动刷新
          </p>
          {board.rows.map((t) => (
            <div className="lanTask" key={t.id}>
              <div className="lanLine">
                <b>
                  {t.title} · {t.step || '制作任务'}
                </b>
                <small>
                  {t.helper ? '协作' : '负责'} · {t.day}
                  {t.end && ' 至 ' + t.end}
                </small>
                <div className="spacer" />
                <button className="lite" onClick={() => edit({ job: t, rev: board.rev })}>
                  {t.done ? '已完成' : '回报进度'}
                </button>
              </div>
              {draft?.job.id === t.id ? (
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
