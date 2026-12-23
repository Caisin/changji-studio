import { useMemo, useState, useEffect, useRef, lazy, Suspense } from 'react'
import {
  MessagesSquare,
  Pin,
  PinOff,
  History,
  UsersRound,
  SquarePen,
  Folder,
  File,
  BellRing,
  Download,
  ChevronLeft,
  X,
  Search,
} from 'lucide-react'
import { command, size, peerLabel, fingerprint, type Status, type Entry } from './lanApi'
import type { DB } from './model'
import { LayoutButtons, useTiles } from './Shares'
import { scoped } from './studios'
import './chat.css'
import { ChatText } from './ChatText'
import { Paged } from './Paged'
const Composer = lazy(() => import('./ChatEditor'))

type Room = {
  id: string
  title: string
  people: Record<string, string>
  last?: string
  priority?: number
  unread: number
  time?: number
}
type Message = {
  id: string
  mentions?: string[]
  ding?: boolean
  waiting?: boolean
  relay?: string
  confirmed?: number
  seq: number
  from: string
  text: string
  file?: Entry
  pending: number
  time: number
}
type Toast = (s: string) => void
const stamp = (n: number) =>
  new Date(n).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
export function Chat({
  status,
  db,
  initial,
  onRoom,
  toast,
  discover,
  refresh,
}: {
  status?: Status
  db: DB
  initial: string
  onRoom: (s: string) => void
  toast: Toast
  discover: React.ReactNode
  refresh: () => Promise<void>
}) {
  const [rooms, setRooms] = useState<Room[]>([])
  const [mode, setMode] = useState<'dm' | 'group' | ''>('')
  const [choice, choose] = useState<string[]>([])
  const [query, search] = useState('')
  const [keyword, filter] = useState('')
  const [title, name] = useState('')
  const [busy, working] = useState(false)
  const [revision, reload] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    JSON.parse(sessionStorage.getItem(scoped('chat-drafts')) || '{}'),
  )
  const [pinned, pin] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem(scoped('chat-pins')) || '[]'),
  )
  const [tab, selectTab] = useState('全部')
  useEffect(() => {
    try {
      sessionStorage.setItem(scoped('chat-drafts'), JSON.stringify(drafts))
    } catch {
      toast('草稿存储空间已满，离开页面前请先保存内容')
    }
  }, [drafts])
  function togglePin(id: string) {
    const next = pinned.includes(id) ? pinned.filter((x) => x !== id) : [id, ...pinned]
    pin(next)
    localStorage.setItem(scoped('chat-pins'), JSON.stringify(next))
  }
  const me = status?.id || ''
  const names = useMemo(() => new Map(db.members.map((m) => [m.id, m.name])), [db.members])
  const peers = useMemo(
    () =>
      (status?.peers ?? [])
        .map((p) => ({
          ...p,
          label: names.get(p.grant?.member ?? '') || peerLabel(p),
        }))
        .sort((a, b) => Number(!!b.ip) - Number(!!a.ip)),
    [names, status?.peers],
  )
  const lookup = useMemo(() => new Map(peers.map((p) => [p.id, p])), [peers])
  const label = (id: string, r: Room) =>
    id === me ? '我' : lookup.get(id)?.label || r.people[id] || '成员'
  const preview = (value: string) =>
    value
      .replace(/\[@([^\]]+)\]\(mention:[^)]+\)/g, '@$1')
      .replace(/^[#>*]+\s*/gm, '')
      .replace(/\*\*|~~|\x60{1,3}/g, '')
      .replace(/^\|[\s:|-]+\|$/gm, '')
      .replace(/\s+/g, ' ')
      .slice(0, 110)
  const caption = (r: Room) => r.title || label(Object.keys(r.people).find((k) => k !== me) ?? '', r)
  const room = rooms.find((r) => r.id === initial)
  const filteredRooms = useMemo(
    () =>
      rooms
        .filter(
          (r) =>
            (tab === '全部' ||
              (tab === '未读' ? r.unread > 0 : tab === '群聊' ? !!r.title : pinned.includes(r.id))) &&
            (!keyword ||
              [caption(r), r.last, ...Object.keys(r.people).map((k) => label(k, r))]
                .join(' ')
                .toLowerCase()
                .includes(keyword.trim().toLowerCase())),
        )
        .sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id))),
    [rooms, tab, keyword, pinned, lookup, me],
  )
  const online = (r: Room) => Object.keys(r.people).filter((id) => lookup.get(id)?.ip).length

  useEffect(() => {
    let stop = false
    const read = async () => {
      try {
        const rows = await command<Room[]>('chat_rooms')
        if (!stop) setRooms(rows)
      } catch (err) {
        if (!stop) toast(String(err))
      }
    }
    read()
    const id = status?.chatRevision === undefined ? window.setInterval(read, 2300) : 0
    return () => {
      stop = true
      clearInterval(id)
    }
  }, [revision, initial, status?.chatRevision])
  const update = () => {
    reload((i) => i + 1)
    void refresh()
  }
  function begin(kind: 'dm' | 'group') {
    setMode(kind)
    choose([])
    search('')
    name('')
  }
  async function create(ids: string[]) {
    working(true)
    try {
      const id = await command<string>('chat_create', {
        ids,
        title: mode === 'group' ? title.trim() : '',
      })
      void command('chat_flush').catch((e) => toast(String(e)))
      selectTab('全部')
      onRoom(id)
      setMode('')
      filter('')
      update()
    } catch (e) {
      toast(String(e))
    } finally {
      working(false)
    }
  }
  return (
    <div className="chatPage">
      <div className="heading">
        <h1>消息</h1>
        <small>{status?.online ? '局域网直连 · 无需群主在线' : '上线后自动发送待送达消息'}</small>
        <div className="spacer" />
        {discover}
        <button className="btn" onClick={() => begin('dm')}>
          <SquarePen />
          发起私聊
        </button>
        <button className="btn primary" onClick={() => begin('group')}>
          <UsersRound />
          发起群聊
        </button>
      </div>
      <section className="card chatGrid">
        <div className="rooms">
          <label>
            <Search />
            <input
              type="search"
              placeholder="搜索会话"
              aria-label="搜索会话"
              value={keyword}
              onChange={(e) => filter(e.target.value)}
            />
          </label>
          <div className="teamFilters">
            {['全部', '未读', '群聊', '置顶'].map((t) => (
              <button key={t} aria-pressed={t === tab} onClick={() => selectTab(t)}>
                {t}
              </button>
            ))}
          </div>
          <Paged items={filteredRooms} scope={keyword + tab}>
            {(r) => (
              <button
                key={r.id}
                aria-pressed={r.id === initial}
                onClick={() => {
                  onRoom(r.id)
                  update()
                }}
              >
                <i className={r.title ? 'roomGroup' : ''}>
                  {r.title ? <UsersRound /> : Array.from(caption(r))[0]}
                  {!r.title && online(r) > 0 && <b className="roomDot" />}
                </i>
                <span>
                  <b>{caption(r)}</b>
                  <small>
                    {!!r.priority && (
                      <strong className="mentionHint">{r.priority === 2 ? '[钉] ' : '[@我] '}</strong>
                    )}
                    {drafts[r.id] ? '[草稿] ' + preview(drafts[r.id]) : preview(r.last || '还没有消息')}
                  </small>
                </span>
                <div className="roomMeta">
                  {r.time && <small>{stamp(r.time).slice(-5)}</small>}
                  {!!r.unread ? <em>{r.unread}</em> : pinned.includes(r.id) ? <Pin /> : null}
                </div>
              </button>
            )}
          </Paged>
          {!filteredRooms.length && (
            <p>{keyword ? '没有匹配的会话' : '暂无' + (tab === '全部' ? '' : tab) + '会话'}</p>
          )}
        </div>
        {room ? (
          <Thread
            version={status?.chatRevision}
            key={room.id}
            {...{ room, me, toast, label, update }}
            name={caption(room)}
            presence={room.title ? online(room) + ' 位其他成员在线' : online(room) ? '在线' : '离线'}
            pinned={pinned.includes(room.id)}
            togglePin={() => togglePin(room.id)}
            draft={drafts[room.id] ?? ''}
            change={(text) => setDrafts((d) => ({ ...d, [room.id]: text }))}
          />
        ) : (
          <div className="chatEmpty">
            <MessagesSquare />
            <h2>选择会话或开始聊天</h2>
            <p>文字和共享文件仅发送给会话内的设备。</p>
            <button className="btn" onClick={() => begin('dm')}>
              选择成员
            </button>
          </div>
        )}
      </section>
      {mode && (
        <div className="shade">
          <div className="modal" role="dialog" aria-label={mode === 'dm' ? '发起私聊' : '发起群聊'}>
            <div className="bar">
              <h2>{mode === 'dm' ? '发起私聊' : '发起群聊'}</h2>
              <button className="icon" title="关闭" onClick={() => setMode('')}>
                <X />
              </button>
            </div>
            <div className="body">
              {mode === 'group' && (
                <label>
                  群聊名称
                  <input value={title} maxLength={40} onChange={(e) => name(e.target.value)} />
                </label>
              )}
              <label>
                选择成员和设备
                <input
                  type="search"
                  placeholder="搜索姓名或设备"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
              <div className="chatChoices">
                <Paged
                  items={peers.filter((p) =>
                    (p.label + peerLabel(p) + p.id).toLowerCase().includes(query.trim().toLowerCase()),
                  )}
                  scope={query}
                >
                  {(p) => (
                    <button
                      key={p.id}
                      disabled={busy}
                      aria-pressed={choice.includes(p.id)}
                      onClick={() =>
                        mode === 'dm'
                          ? create([p.id])
                          : choose(
                              choice.includes(p.id)
                                ? choice.filter((id) => id !== p.id)
                                : [...choice, p.id],
                            )
                      }
                    >
                      <span>
                        <b>{p.label}</b>
                        <small>
                          {peerLabel(p)} · {fingerprint(p.id)}
                        </small>
                      </span>
                      {choice.includes(p.id) ? '已选择' : p.ip ? '在线' : '离线'}
                    </button>
                  )}
                </Paged>
                {!peers.length && <p>暂无可用设备，请先刷新成员。</p>}
              </div>
            </div>
            <footer>
              <button className="btn" onClick={() => setMode('')}>
                取消
              </button>
              {mode === 'group' && (
                <button
                  className="btn primary"
                  disabled={busy || !title.trim() || choice.length < 2}
                  onClick={() => create(choice)}
                >
                  创建群聊（{choice.length}）
                </button>
              )}
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}

function Thread({
  version,
  room,
  name,
  me,
  toast,
  label,
  update,
  draft,
  change,
  presence,
  pinned,
  togglePin,
}: {
  version?: number
  presence: string
  pinned: boolean
  togglePin: () => void
  room: Room
  name: string
  me: string
  toast: Toast
  label: (id: string, r: Room) => string
  update: () => void
  draft: string
  change: (s: string) => void
}) {
  const [rows, show] = useState<Message[]>([])
  const [busy, working] = useState(false)
  const [more, hasMore] = useState(false)
  const [revision, reload] = useState(0)
  const [people, expand] = useState(false)
  const [panel, setPanel] = useState('')
  const [query, find] = useState('')
  const [hits, setHits] = useState<Message[]>([])
  useEffect(() => {
    if (!panel) return
    let stale = false
    const t = window.setTimeout(
      () =>
        command<Message[]>('chat_history', {
          room: room.id,
          query: query.trim(),
          files: panel === '文件',
          waiting: panel === '待确认',
          hidden: true,
        })
          .then((data) => {
            if (!stale) setHits(data.reverse())
          })
          .catch((e) => toast(String(e))),
      120,
    )
    return () => {
      stale = true
      clearTimeout(t)
    }
  }, [panel, query, room.id, revision, version])
  const scroll = useRef<HTMLDivElement>(null)
  const bottom = useRef(true)
  const rid = room.id
  const [pages, move] = useState<number[]>([])
  const before = pages.at(-1)
  const [focused, focus] = useState(!document.hidden && document.hasFocus())
  const [atBottom, atEnd] = useState(true)
  useEffect(() => {
    const sync = () => focus(!document.hidden && document.hasFocus())
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  useEffect(() => {
    let stop = false
    async function read() {
      try {
        const next = await command<Message[]>('chat_history', {
          room: rid,
          before,
          hidden: !!before || !focused || !atBottom,
        })
        if (stop) return
        hasMore(next.length === 100)
        show(next)
        if (bottom.current)
          requestAnimationFrame(() => {
            const el = scroll.current
            if (el) el.scrollTop = el.scrollHeight
          })
      } catch (e) {
        if (!stop) toast(String(e))
      }
    }
    read()
    const timer = version === undefined ? window.setInterval(read, 2400) : 0
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [rid, revision, version, before, focused, atBottom])
  function jump(next: number[]) {
    bottom.current = true
    atEnd(true)
    move(next)
  }
  function sent() {
    void command('chat_flush').catch((e) => toast(String(e)))
    jump([])
    reload((i) => i + 1)
    update()
  }
  async function send(op: string, args: Record<string, unknown> = {}) {
    if (busy) return false
    working(true)
    try {
      const result = await command(op, { room: rid, ...args })
      if (!result) return false
      sent()
      return true
    } catch (e) {
      toast(String(e))
      return false
    } finally {
      working(false)
    }
  }
  function message(m: Message) {
    return (
      <>
        {m.ding && (
          <div className="dingTag">
            <BellRing /> 钉提醒
            {me === m.from ? (
              <span>
                已确认 {m.confirmed ?? 0} / {m.mentions?.length || Object.keys(room.people).length - 1}
              </span>
            ) : m.waiting ? (
              <button
                className="link"
                disabled={busy}
                onClick={() => send('chat_confirm', { id: m.id })}
              >
                确认收到
              </button>
            ) : (
              (!m.mentions?.length || m.mentions.includes(me)) && <span>已确认</span>
            )}
          </div>
        )}
        {m.file ? <Attachment m={m} own={me === m.from} toast={toast} /> : <ChatText text={m.text} />}
      </>
    )
  }
  return (
    <div className="thread">
      <div className="threadTop">
        <b>{name}</b>
        <small>{presence}</small>
        <div className="spacer" />
        {room.priority === 2 && (
          <button
            className="link"
            title="查看待确认的钉"
            onClick={() => {
              find('')
              setPanel('待确认')
            }}
          >
            <BellRing />
            待确认
          </button>
        )}
        <button className="icon" title={pinned ? '取消置顶' : '置顶会话'} onClick={togglePin}>
          {pinned ? <PinOff /> : <Pin />}
        </button>
        <button
          className="icon"
          title="搜索聊天记录"
          onClick={() => {
            find('')
            setPanel('记录')
          }}
        >
          <History />
        </button>
        <button
          className="icon"
          title="查看会话文件"
          onClick={() => {
            find('')
            setPanel('文件')
          }}
        >
          <Folder />
        </button>
        <button className="link" onClick={() => expand(!people)}>
          <UsersRound />
          {Object.keys(room.people).length} 台设备
        </button>
      </div>
      {panel && (
        <div className="historyPane">
          <div className="threadTop">
            <b>{panel === '待确认' ? '待确认的钉' : panel === '文件' ? '会话文件' : '聊天记录'}</b>
            <button className="icon" title="关闭记录" onClick={() => setPanel('')}>
              <X />
            </button>
          </div>
          <input
            autoFocus
            type="search"
            aria-label="查找聊天记录"
            placeholder="搜索消息或文件名"
            value={query}
            onChange={(e) => find(e.target.value)}
          />
          <div className="chatMatches">
            <small>最近 {hits.length} 条匹配结果</small>
            {hits.map((m) => (
              <div key={m.id}>
                <small>
                  {label(m.from, room)} · {stamp(m.time)}
                </small>
                {message(m)}
              </div>
            ))}
          </div>
        </div>
      )}
      {people && (
        <div className="roomPeople">
          {Object.keys(room.people).map((id) => (
            <span key={id}>
              {label(id, room)} · {fingerprint(id)}
            </span>
          ))}
        </div>
      )}
      <div
        className="messages"
        ref={scroll}
        onScroll={(e) => {
          const s = e.currentTarget
          bottom.current = s.scrollHeight - s.scrollTop - s.clientHeight < 64
          atEnd(bottom.current)
        }}
      >
        {more && (
          <button className="link" onClick={() => jump([...pages, rows[0].seq])}>
            查看更早消息
          </button>
        )}
        {rows.map((m) => (
          <article key={m.id} className={m.from === me ? 'out' : ''}>
            <i className="avatarMessage">{Array.from(label(m.from, room))[0]}</i>
            <small>
              {label(m.from, room)}　{stamp(m.time)} {m.relay && ' · 群成员同步'}
              {m.mentions?.includes(me) && <b className="mentionHint"> · @我</b>}
              {m.from === me && (m.pending ? ' · 待送达 ' + m.pending : ' · 已送达')}
            </small>
            {message(m)}
          </article>
        ))}
        {!!before && (
          <div className="pageTools">
            <button className="link" onClick={() => jump(pages.slice(0, -1))}>
              更新的消息
            </button>
            <button className="link" onClick={() => jump([])}>
              回到最新
            </button>
          </div>
        )}
      </div>
      {!before && !atBottom && room.unread > 0 && (
        <button
          className="latestChat link"
          onClick={() => {
            const el = scroll.current
            if (el) el.scrollTop = el.scrollHeight
            atEnd(true)
          }}
        >
          {room.unread} 条新消息 ↓
        </button>
      )}
      <Suspense fallback={<p>正在准备编辑器…</p>}>
        <Composer
          room={rid}
          people={Object.keys(room.people)
            .filter((id) => id !== me)
            .map((id) => ({ id, name: label(id, room) }))}
          {...{ draft, change, busy, send, toast }}
          refresh={sent}
        />
      </Suspense>
    </div>
  )
}
function Attachment({ m, own, toast }: { m: Message; own: boolean; toast: Toast }) {
  const [busy, work] = useState(false)
  const [path, cd] = useState<string[]>([])
  const [rows, list] = useState<Entry[]>([])
  const file = m.file!
  async function act(entry: Entry, download = false, base: string[] = []) {
    work(true)
    try {
      const req = { id: m.from, path: ['.chat', m.id, ...base], name: entry.name, folder: entry.folder }
      if (!own && entry.folder && !download) {
        const next = [...base, entry.name]
        const result = await command<{ rows: Entry[] }>('list', {
          ...req,
          path: ['.chat', m.id, ...next],
        })
        list(result.rows)
        cd(next)
      } else {
        const ok = await command(own ? 'open_own' : download ? 'download' : 'preview', req)
        if (download && ok) toast('已保存到本地')
      }
    } catch (e) {
      toast(String(e))
    } finally {
      work(false)
    }
  }
  const item = (row: Entry, base: string[]) => (
    <div className="attachmentRow" key={row.name}>
      <button disabled={busy} title={'打开 ' + row.name} onClick={() => act(row, false, base)}>
        {row.folder ? <Folder /> : <File />}
        <span>
          {row.name}
          <small>{row.folder ? '共享目录' : size(row.size)}</small>
        </span>
      </button>
      {!own && (
        <button
          className="icon"
          disabled={busy}
          title={'下载到本地 ' + row.name}
          onClick={() => act(row, true, base)}
        >
          <Download />
        </button>
      )}
    </div>
  )
  return (
    <div className="attachment">
      {item(file, [])}
      {!!path.length && (
        <div className="shade">
          <section className="modal" role="dialog" aria-label="共享目录内容">
            <div className="bar">
              <button
                className="icon"
                title="返回"
                disabled={busy}
                onClick={() =>
                  path.length === 1
                    ? cd([])
                    : act({ ...file, name: path.at(-2)! }, false, path.slice(0, -2))
                }
              >
                <ChevronLeft />
              </button>
              <b>{path.join(' / ')}</b>
              <button className="icon" title="关闭" onClick={() => cd([])}>
                <X />
              </button>
            </div>
            <div className="body">
              <Paged items={rows}>{(row) => item(row, path)}</Paged>
              {!rows.length && <p>目录为空</p>}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

export function ChatFiles({ status, toast }: { status: Status; toast: Toast }) {
  const [items, set] = useState<(Message & { title: string })[]>([])
  const [query, search] = useState('')
  const [tiles, setTiles] = useTiles()
  const [revision, refresh] = useState(0)
  const [pages, move] = useState<number[]>([])
  const before = pages.at(-1)
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(
      () => {
        command<(Message & { title: string })[]>('chat_files', { before, query: query.trim() })
          .then((rows) => {
            if (active) set(rows)
          })
          .catch((err) => toast(String(err)))
      },
      query ? 180 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [revision, query, before])
  const needle = query.trim().toLowerCase()
  const filtered = needle
    ? items.filter((m) => (m.title + ' ' + m.file?.name).toLowerCase().includes(needle))
    : items
  return (
    <div className="card lanPad">
      <div className="lanLine">
        <h2>会话文件</h2>
        <LayoutButtons tiles={tiles} setTiles={setTiles} />
        <div className="spacer" />
        <input
          type="search"
          aria-label="搜索会话文件"
          placeholder="搜索会话或文件名"
          value={query}
          onChange={(e) => {
            move([])
            search(e.target.value)
          }}
        />
        <button className="lite" onClick={() => refresh((i) => i + 1)}>
          刷新文件
        </button>
      </div>
      <p>仅本机参与的私聊和群聊。接收的文件需要对方在线才能打开或下载。</p>
      <div className={'conversationFiles ' + (tiles ? 'tiles' : '')}>
        {filtered.map((m) => (
          <div key={m.id}>
            <small>
              {m.title} · {stamp(m.time)}
              {m.from === status.id ? ' · 我发出的' : ''}
            </small>
            <Attachment m={m} own={m.from === status.id} toast={toast} />
          </div>
        ))}
      </div>
      {(pages.length > 0 || items.length === 60) && (
        <div className="pageTools">
          <button className="link" disabled={!pages.length} onClick={() => move(pages.slice(0, -1))}>
            上一页
          </button>
          <small>第 {pages.length + 1} 页</small>
          <button
            className="link"
            disabled={items.length !== 60}
            onClick={() => move([...pages, items[59].seq])}
          >
            下一页
          </button>
        </div>
      )}
      {!filtered.length && <p>{query ? '未找到匹配项' : '还没有会话文件'}</p>}
    </div>
  )
}

export function ChatNotice({
  status,
  current,
  open,
}: {
  status?: Status
  current: string
  open: (id: string) => void
}) {
  const notice = status?.notice
  const [dismissed, dismiss] = useState(0)
  useEffect(() => {
    if (!notice || notice.priority === 2) return
    const timer = setTimeout(() => dismiss(notice.seq), 8500)
    return () => clearTimeout(timer)
  }, [notice?.seq, notice?.priority])
  if (!notice || !status?.unread || dismissed === notice.seq || current === notice.room) return null
  return (
    <section role="status" className={'noticeChat ' + (notice.priority ? 'priority' : '')}>
      <button
        onClick={() => {
          dismiss(notice.seq)
          open(notice.room)
        }}
      >
        <BellRing />
        <span>
          <b>{['收到新消息', '有人 @ 了你', '收到钉提醒'][notice.priority]}</b>
          <small>{status.unread} 条未读 · 查看会话</small>
        </span>
      </button>
      <button title="稍后处理" onClick={() => dismiss(notice.seq)}>
        <X />
      </button>
    </section>
  )
}
