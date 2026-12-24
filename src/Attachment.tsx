import { useEffect, useState, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  Folder,
  FolderOpen,
  File,
  FileText,
  FileImage,
  FileVideo,
  FileSpreadsheet,
  ChevronRight,
  ChevronDown,
  Download,
  X,
  Search,
  RefreshCw,
  FolderSearch,
} from 'lucide-react'
import { command, size, type Entry } from './lanApi'
import { Paged } from './Paged'
import './attachment.css'

type Props = {
  shared?: boolean
  discussion?: { pid: string; task: string; caption: string }
  m: { from: string; id: string; file?: Entry }
  own: boolean
  toast: (s: string) => void
}
type Listing = { rows: Entry[]; source?: string }
const key = (path: string[]) => JSON.stringify(path)
const sort = new Intl.Collator('zh-CN', { numeric: true })
function icon(row: Entry) {
  if (row.folder) return <Folder className="fcFolder" />
  if (/\.(png|jpe?g|psd|webp|gif|tiff?)$/i.test(row.name)) return <FileImage color="#25a28c" />
  if (/\.(mov|mkv|mp4|avi|webm)$/i.test(row.name)) return <FileVideo color="#985ad5" />
  if (/\.(csv|xlsx?)$/i.test(row.name)) return <FileSpreadsheet color="#27a165" />
  if (/\.(md|txt|pdf|docx?|srt)$/i.test(row.name)) return <FileText color="#4982eb" />
  return <File />
}
export function Attachment({ m, own, toast, shared, discussion }: Props) {
  const [busy, work] = useState(false)
  const [open, display] = useState(false)
  const file = m.file!
  const [status, note] = useState('')
  function feedback(msg: string) {
    if (open) note(msg)
    else toast(msg)
  }
  const preview =
    open &&
    createPortal(
      <Directory
        {...{ m, own, toast, busy, transfer, shared, discussion, status }}
        close={() => {
          display(false)
          note('')
        }}
      />,
      document.body,
    )

  async function transfer(row: Entry, base: string[], download: boolean) {
    work(true)
    note('')
    try {
      const ok = await command<{ source?: string } | null>(
        discussion
          ? download
            ? 'task_comment_download'
            : 'task_comment_preview'
          : own
            ? 'open_own'
            : download
              ? 'download'
              : 'preview',
        {
          id: m.from,
          ...(discussion && {
            pid: discussion.pid,
            task: discussion.task,
            ...(!download && { caption: discussion.caption }),
            comment: m.id,
          }),
          path: shared || discussion ? base : ['.chat', m.id, ...base],
          name: row.name,
          folder: row.folder,
        },
      )
      if (ok && (download || ok.source === '群成员副本'))
        feedback((download ? '已保存到本地' : '已打开') + (ok.source ? ' · ' + ok.source : ''))
    } catch (e) {
      feedback(String(e))
    } finally {
      work(false)
    }
  }
  if (shared)
    return (
      <>
        <button
          className="link directoryLink"
          title={'预览目录 ' + file.name}
          onClick={() => display(true)}
        >
          预览目录
        </button>
        {preview}
      </>
    )
  return (
    <div className="attachment">
      <div className="attachmentRow">
        <button
          disabled={busy}
          title={'打开 ' + file.name}
          onClick={() => (file.folder ? display(true) : transfer(file, [], false))}
        >
          {icon(file)}
          <span>
            <b>{file.name}</b>
            <small>
              {busy
                ? '正在获取…'
                : file.folder
                  ? '目录 · ' + size(file.size) + ' · 查看内容'
                  : size(file.size)}
            </small>
          </span>
        </button>
        {!own && (
          <button
            disabled={busy}
            className="icon"
            title={'下载到本地 ' + file.name}
            onClick={() => transfer(file, [], true)}
          >
            <Download />
          </button>
        )}
      </div>
      {preview}
    </div>
  )
}
function Directory({
  m,
  own,
  busy,
  transfer,
  close,
  shared,
  discussion,
  status,
}: Props & {
  status: string
  busy: boolean
  transfer: (entry: Entry, path: string[], download: boolean) => Promise<void>
  close: () => void
}) {
  const root = m.file!
  const [path, go] = useState([root.name])
  const [query, search] = useState('')
  const [expanded, expand] = useState(new Set([key([root.name])]))
  const [cache, store] = useState<Record<string, Listing>>({})
  const [error, fail] = useState('')
  const [version, reload] = useState(0)
  const loc = key(path)
  const here = cache[loc]
  const trail = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let stale = false
    const el = trail.current
    if (el) el.scrollLeft = el.scrollWidth
    fail('')
    if (here) return
    command<Listing>(discussion ? 'task_comment_files' : shared && own ? 'list_own' : 'list', {
      id: m.from,
      ...(discussion && { pid: discussion.pid, task: discussion.task, comment: m.id }),
      path: shared || discussion ? path : ['.chat', m.id, ...path],
    })
      .then((result) => {
        if (stale) return
        const rows = result.rows.sort(
          (a, b) => Number(b.folder) - Number(a.folder) || sort.compare(a.name, b.name),
        )
        store((prev) => {
          const next = { ...prev, [loc]: { rows, source: result.source } }
          // Keep directory names in visited branches, release large file lists.
          for (const k of Object.keys(next))
            if (k !== loc && next[k].rows.some((r) => !r.folder)) delete next[k]
          return next
        })
      })
      .catch((e) => {
        if (!stale) fail(String(e))
      })
    return () => {
      stale = true
    }
  }, [loc, version, here])
  const [branches, setBranches] = useState<Record<string, Entry[]>>({})
  useEffect(() => {
    if (here) setBranches((prev) => ({ ...prev, [loc]: here.rows.filter((r) => r.folder) }))
  }, [here, loc])
  function enter(p: string[]) {
    if (loc !== key(p)) {
      search('')
      go(p)
      fail('')
    }
    expand((prev) => new Set([...prev, ...p.map((_, i) => key(p.slice(0, i + 1)))]))
  }
  function branch(p: string[]): ReactNode {
    const k = key(p),
      name = p.at(-1)!,
      active = k === loc,
      opened = expanded.has(k)
    const children = branches[k]
    return (
      <div key={k}>
        <div
          className="fcNode"
          style={{ paddingLeft: Math.min(90, (p.length - 1) * 14) + 4 }}
          data-active={active}
        >
          <button
            title={(opened ? '收起 ' : '展开 ') + name}
            aria-expanded={opened}
            onClick={() => {
              if (!opened) {
                enter(p)
                return
              }
              expand((prev) => {
                const next = new Set(prev)
                next.delete(k)
                return next
              })
            }}
          >
            {opened ? <ChevronDown /> : <ChevronRight />}
          </button>
          <button title={'进入 ' + name} onClick={() => enter(p)}>
            {active ? <FolderOpen /> : <Folder />}
            <span>{name}</span>
          </button>
        </div>
        {opened && children?.length ? (
          <Paged items={children} size={50} scope={k}>
            {(child) => branch([...p, child.name])}
          </Paged>
        ) : null}
      </div>
    )
  }
  const needle = query.trim().toLowerCase()
  const matches = here?.rows.filter((r) => r.name.toLowerCase().includes(needle)) || []
  const current = { ...root, name: path.at(-1)! }
  function refresh() {
    store({})
    setBranches({})
    fail('')
    reload((v) => v + 1)
  }
  return (
    <dialog
      className="folderDialog"
      aria-label="共享目录内容"
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="fcFrame">
        <header>
          <FolderOpen className="fcMark" />
          <div>
            <b title={root.name}>{root.name}</b>
            <small>
              {discussion
                ? '任务附件 · ' + size(root.size)
                : shared
                  ? own
                    ? '我的共享'
                    : '共享目录'
                  : '会话目录 · ' + size(root.size)}
              {here?.source ? ' · ' + here.source : ''}
            </small>
          </div>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => transfer(current, path.slice(0, -1), true)}
          >
            {own ? <FolderOpen /> : <Download />}
            {own ? '本机打开' : busy ? '正在获取…' : '下载当前目录'}
          </button>
          <button className="icon" title="关闭目录" onClick={close}>
            <X />
          </button>
        </header>
        <div className="fcBody">
          <nav aria-label="目录树">
            <strong>目录</strong>
            {branch([root.name])}
          </nav>
          <section>
            <div className="fcTools">
              <button
                className="icon"
                disabled={path.length === 1}
                title="返回上一级"
                onClick={() => enter(path.slice(0, -1))}
              >
                <ArrowLeft />
              </button>
              <div className="fcTrail" ref={trail}>
                {path.map((n, i) => (
                  <button key={i} title={n} onClick={() => enter(path.slice(0, i + 1))}>
                    {i > 0 && <ChevronRight />}
                    <span>{n}</span>
                  </button>
                ))}
              </div>
              <button className="icon" title="重新读取目录" onClick={refresh}>
                <RefreshCw />
              </button>
              <label>
                <Search />
                <input
                  type="search"
                  aria-label="搜索当前目录"
                  placeholder="搜索当前目录"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
            </div>
            <div className="fcColumns">
              <span>名称</span>
              <span>大小</span>
              <span>修改时间</span>
              <span />
            </div>
            <div className="fcItems" key={loc + query}>
              {error ? (
                <div className="fcEmpty">
                  <p>{error}</p>
                  <button className="link" onClick={refresh}>
                    重试
                  </button>
                </div>
              ) : !here ? (
                <div className="fcEmpty">正在读取目录…</div>
              ) : !matches.length ? (
                <div className="fcEmpty">
                  <FolderSearch />
                  {needle ? '未找到匹配项' : '目录为空'}
                </div>
              ) : (
                <Paged items={matches} scope={loc + query}>
                  {(row) => (
                    <div className="fcColumns" key={row.name}>
                      <button
                        disabled={busy && !row.folder}
                        title={'打开 ' + row.name}
                        onClick={() =>
                          row.folder ? enter([...path, row.name]) : transfer(row, path, false)
                        }
                      >
                        {icon(row)}
                        <span>{row.name}</span>
                      </button>
                      <span>{row.folder ? '—' : size(row.size)}</span>
                      <span>
                        {row.time
                          ? new Date(row.time * 1000).toLocaleString('zh-CN', {
                              year: 'numeric',
                              month: '2-digit',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '—'}
                      </span>
                      {!own ? (
                        <button
                          className="icon"
                          disabled={busy}
                          title={'下载到本地 ' + row.name}
                          onClick={() => transfer(row, path, true)}
                        >
                          <Download />
                        </button>
                      ) : row.folder ? (
                        <ChevronRight />
                      ) : null}
                    </div>
                  )}
                </Paged>
              )}
            </div>
            <footer>
              {here ? (needle ? '找到 ' : '共 ') + matches.length + ' 项' : ''}
              <span role="status">{busy ? '正在获取文件…' : status || '点击文件夹进入下一级'}</span>
            </footer>
          </section>
        </div>
      </div>
    </dialog>
  )
}
