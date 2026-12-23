import { useState, useEffect, useRef } from 'react'
import {
  MessagesSquare,
  Pin,
  PinOff,
  History,
  UsersRound,
  SquarePen,
  Folder,
  File,
  Send,
  Download,
  ChevronLeft,
  FilePlus,
  FolderPlus,
  X,
  Search,
} from 'lucide-react'
import { command, size, peerLabel, fingerprint, type Status, type Entry } from './lanApi'
import type { DB } from './model'
import { LayoutButtons, useTiles } from './Shares'
import { scoped } from './studios'
import './chat.css'

type Room = {
  id: string
  title: string
  people: Record<string, string>
  last?: string
  unread: number
  time?: number
}
type Message = {
  id: string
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
    sessionStorage.setItem(scoped('chat-drafts'), JSON.stringify(drafts))
  }, [drafts])
  function togglePin(id: string) {
    const next = pinned.includes(id) ? pinned.filter((x) => x !== id) : [id, ...pinned]
    pin(next)
    localStorage.setItem(scoped('chat-pins'), JSON.stringify(next))
  }
  const me = status?.id || ''
  const peers = (status?.peers ?? [])
    .map((p) => ({
      ...p,
      label: db.members.find((m) => m.id === p.grant?.member)?.name || peerLabel(p),
    }))
    .sort((a, b) => Number(!!b.ip) - Number(!!a.ip))
  const label = (id: string, r: Room) =>
    id === me ? '我' : peers.find((p) => p.id === id)?.label || r.people[id] || '成员'
  const caption = (r: Room) => r.title || label(Object.keys(r.people).find((k) => k !== me) ?? '', r)
  const room = rooms.find((r) => r.id === initial)
  const filteredRooms = rooms
    .filter(
      (r) =>
        (tab === '全部' ||
          (tab === '未读' ? r.unread > 0 : tab === '群聊' ? !!r.title : pinned.includes(r.id))) &&
        [caption(r), r.last, ...Object.keys(r.people).map((k) => label(k, r))]
          .join(' ')
          .toLowerCase()
          .includes(keyword.trim().toLowerCase()),
    )
    .sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)))
  const online = (r: Room) => peers.filter((p) => r.people[p.id] && p.ip).length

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
    const id = window.setInterval(read, 2300)
    return () => {
      stop = true
      clearInterval(id)
    }
  }, [revision, initial])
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
          {filteredRooms.map((r) => (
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
                <small>{drafts[r.id] ? '[草稿] ' + drafts[r.id] : r.last || '还没有消息'}</small>
              </span>
              <div className="roomMeta">
                {r.time && <small>{stamp(r.time).slice(-5)}</small>}
                {!!r.unread ? <em>{r.unread}</em> : pinned.includes(r.id) ? <Pin /> : null}
              </div>
            </button>
          ))}
          {!filteredRooms.length && (
            <p>{keyword ? '没有匹配的会话' : '暂无' + (tab === '全部' ? '' : tab) + '会话'}</p>
          )}
        </div>
        {room ? (
          <Thread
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
                {peers
                  .filter((p) =>
                    (p.label + peerLabel(p) + p.id).toLowerCase().includes(query.trim().toLowerCase()),
                  )
                  .map((p) => (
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
                  ))}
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
  }, [panel, query, room.id, revision])
  const scroll = useRef<HTMLDivElement>(null)
  const bottom = useRef(true)
  const last = useRef(0)
  const rid = room.id
  async function older() {
    try {
      const history = await command<Message[]>('chat_history', { room: rid, before: rows[0].seq })
      const el = scroll.current
      const height = el?.scrollHeight || 0
      show((old) => [...history, ...old])
      hasMore(history.length === 100)
      if (el)
        requestAnimationFrame(() => {
          el.scrollTop += el.scrollHeight - height
        })
    } catch (e) {
      toast(String(e))
    }
  }
  useEffect(() => {
    let stop = false,
      timer = 0
    async function read() {
      try {
        const next = await command<Message[]>('chat_history', { room: rid, hidden: document.hidden })
        if (stop) return
        if (!last.current) hasMore(next.length === 100)
        const seq = next.at(-1)?.seq ?? 0
        const changed = seq !== last.current
        last.current = seq
        show((old) => [...old.filter((m) => m.seq < (next[0]?.seq ?? 0)), ...next])
        if (changed && bottom.current)
          requestAnimationFrame(() => {
            const e = scroll.current
            if (e) e.scrollTop = e.scrollHeight
          })
      } catch (e) {
        if (!stop) toast(String(e))
      }
      if (!stop) timer = window.setTimeout(read, 1700)
    }
    read()
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [rid, revision])
  async function send(op: string) {
    if (busy || (op === 'chat_send' && !draft.trim())) return
    working(true)
    try {
      const result = await command(op, { room: rid, text: draft.trim() })
      if (!result) return
      void command('chat_flush').catch((e) => toast(String(e)))
      if (op === 'chat_send') change('')
      bottom.current = true
      reload((i) => i + 1)
      update()
    } catch (e) {
      toast(String(e))
    } finally {
      working(false)
    }
  }
  return (
    <div className="thread">
      <div className="threadTop">
        <b>{name}</b>
        <small>{presence}</small>
        <div className="spacer" />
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
            <b>{panel === '文件' ? '会话文件' : '聊天记录'}</b>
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
                {m.file ? <Attachment m={m} own={me === m.from} toast={toast} /> : <p>{m.text}</p>}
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
        }}
      >
        {more && (
          <button className="link" onClick={older}>
            查看更早消息
          </button>
        )}
        {rows.map((m) => (
          <article key={m.id} className={m.from === me ? 'out' : ''}>
            <i className="avatarMessage">{Array.from(label(m.from, room))[0]}</i>
            <small>
              {label(m.from, room)}　{stamp(m.time)}{' '}
              {m.from === me && (m.pending ? ' · 待送达 ' + m.pending : ' · 已送达')}
            </small>
            {m.file ? <Attachment m={m} own={me === m.from} toast={toast} /> : <p>{m.text}</p>}
          </article>
        ))}
      </div>
      <div className="compose">
        <div>
          <button disabled={busy} title="分享文件" onClick={() => send('chat_file')}>
            <FilePlus />
            文件
          </button>
          <button disabled={busy} title="分享目录" onClick={() => send('chat_folder')}>
            <FolderPlus />
            目录
          </button>
          <small>仅会话成员可读 · 打开时需发送方在线</small>
        </div>
        <textarea
          aria-label="输入消息"
          placeholder="输入消息，Shift + Enter 换行"
          maxLength={4000}
          value={draft}
          disabled={busy}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send('chat_send')
            }
          }}
        />
        <button
          className="btn primary"
          disabled={busy || !draft.trim()}
          onClick={() => send('chat_send')}
        >
          <Send />
          发送
        </button>
      </div>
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
              {rows.map((row) => item(row, path))}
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
  useEffect(() => {
    let active = true
    command<(Message & { title: string })[]>('chat_files')
      .then((rows) => {
        if (active) set(rows)
      })
      .catch((err) => toast(String(err)))
    return () => {
      active = false
    }
  }, [revision])
  const filtered = items.filter((m) =>
    (m.title + ' ' + m.file?.name).toLowerCase().includes(query.trim().toLowerCase()),
  )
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
          onChange={(e) => search(e.target.value)}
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
      {!filtered.length && <p>{query ? '未找到匹配项' : '还没有会话文件'}</p>}
    </div>
  )
}
