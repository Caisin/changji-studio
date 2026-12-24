import { useEffect, useRef, useState, useLayoutEffect } from 'react'
import {
  AtSign,
  Folder,
  Paperclip,
  MessageSquareText,
  Reply,
  X,
  RefreshCw,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import { Attachment } from './Attachment'
import { command, type Entry, type TaskAlert } from './lanApi'
import { scoped } from './studios'
import './discussion.css'

type Person = { id: string; name: string }
type Quote = { id: string; name: string; text: string; file?: string }
type Item = {
  id: string
  author: string
  name: string
  text: string
  time: number
  mentions: Person[]
  quote?: Quote
  file?: Entry & { sender?: string; kept?: { path: string[] }[] }
}
type Page = {
  me: string
  canPost: boolean
  people: Person[]
  items: Item[]
  count: number
  offset: number
}
type Props = {
  caption: string
  host: string
  task: string
  pid: string
  alert?: TaskAlert
  toast: (message: string) => void
  refresh: () => void
}
type Draft = { body: string; tags: Person[]; reply?: Quote }
const empty: Draft = { body: '', tags: [] }
const stamp = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const excerpt = (q: Quote) => q.name + ' · ' + (q.text || q.file || '附件')
function restore(key: string): Draft {
  try {
    return JSON.parse(sessionStorage.getItem(key) || 'null') || empty
  } catch {
    return empty
  }
}
export function Discussion({ caption, host, task, pid, alert, toast, refresh }: Props) {
  const scope = { id: host, task, pid }
  const key = scoped('discussion:' + JSON.stringify(scope))
  const [draft, edit] = useState(() => restore(key))
  const { body, tags, reply } = draft
  const [page, show] = useState<Page>()
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const [focus, highlight] = useState('')
  const [picker, search] = useState<string>()
  const list = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const retry = useRef({ json: '', tokens: [] as string[] })
  const [expanded, resize] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const dropHandler = useRef<(paths: string[]) => void>(() => {})
  const sending = useRef(false)
  dropHandler.current = (paths) => {
    void send('drop', paths)
  }
  useEffect(() => {
    const el = panel.current!
    const drop = (e: Event) => dropHandler.current((e as CustomEvent<string[]>).detail)
    el.addEventListener('discussion-drop', drop)
    return () => el.removeEventListener('discussion-drop', drop)
  }, [])
  const pending = useRef(alert)
  const request = useRef(0)
  const anchor = useRef('')
  const scroll = useRef('')
  const loading = useRef(false)
  const saved = useRef(page)
  useEffect(() => {
    if (body || tags.length || reply) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  }, [draft, key])
  async function load(offset = 0, id = '', poll = false) {
    if (poll && loading.current) return
    const n = ++request.current
    loading.current = true
    try {
      const next = await command<Page>('task_comments', { ...scope, offset, focus: id })
      if (n !== request.current) return
      if (!Array.isArray(next?.people) || !Array.isArray(next?.items))
        throw Error('未能读取讨论，请确认工作室主机已升级到 v1.4.9 或更高版本')
      const el = list.current
      const bottom = el && el.scrollHeight - el.scrollTop - el.clientHeight < 48
      if (!poll || (pending.current?.comment === id && id)) {
        highlight(id)
        scroll.current = id || 'end'
      } else if (!next.offset && bottom && next.count !== saved.current?.count) scroll.current = 'end'
      anchor.current = next.offset ? id || next.items.at(-1)?.id || '' : ''
      saved.current = next
      show(next)
      fail('')
      const notice = pending.current
      if (notice?.comment && next.items.some((item) => item.id === notice.comment)) {
        pending.current = undefined
        if (notice.unread)
          void command('chat_task_read', { seq: notice.seq })
            .then(refresh)
            .catch(() => toast('未能保存已读状态'))
      }
    } catch (e) {
      if (n === request.current) {
        fail(String(e))
        show(undefined)
      }
    } finally {
      if (n === request.current) loading.current = false
    }
  }
  useEffect(() => {
    void load(0, pending.current?.comment)
    const timer = setInterval(() => {
      if (!document.hidden) void load(0, anchor.current || pending.current?.comment, true)
    }, 5000)
    return () => {
      clearInterval(timer)
      request.current++
    }
  }, [key])
  useLayoutEffect(() => {
    const el = list.current
    if (!el || !scroll.current) return
    if (scroll.current === 'end') el.scrollTop = el.scrollHeight
    else
      Array.from(el.querySelectorAll<HTMLElement>('article'))
        .find((row) => row.dataset.id === scroll.current)
        ?.scrollIntoView({ block: 'center' })
    scroll.current = ''
  }, [page])
  async function send(attach = '', paths?: string[]) {
    if (sending.current || busy || !page?.canPost || (!body.trim() && !attach)) return
    const data = {
      ...scope,
      text: body,
      mentions: tags.map((m) => m.id),
      reply: reply?.id || '',
      attach,
    }
    const json = JSON.stringify([data, paths])
    if (retry.current.json !== json)
      retry.current = {
        json,
        tokens: Array.from({ length: paths?.length ?? 1 }, () => crypto.randomUUID()),
      }
    sending.current = true
    work(true)
    search(undefined)
    try {
      const sent = await command<{ id: string; count?: number; error?: string } | null>(
        paths ? 'task_comment_drop' : 'task_comment_post',
        paths
          ? { ...data, paths, tokens: retry.current.tokens }
          : { ...data, token: retry.current.tokens[0] },
      )
      if (!sent) return
      if (paths) toast(sent.error || '已发送 ' + sent.count + ' 项到任务讨论')
      retry.current = { json: '', tokens: [] }
      edit(empty)
      if (sessionStorage.getItem(key) === JSON.stringify(draft)) sessionStorage.removeItem(key)
      await load(0, sent.id)
    } catch (e) {
      toast('评论未发送 · ' + String(e))
    } finally {
      sending.current = false
      work(false)
    }
  }
  const choices =
    page?.people.filter(
      (p) =>
        p.id !== page.me &&
        !tags.some((t) => t.id === p.id) &&
        p.name.toLowerCase().includes(picker?.trim().toLowerCase() || ''),
    ) || []
  function mention(p: Person) {
    edit({ ...draft, tags: [...tags, p] })
    search(undefined)
    box.current?.focus()
  }
  return (
    <section
      ref={panel}
      data-can-drop={!!page?.canPost && !busy}
      className="discussion"
      aria-label="任务讨论"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && picker !== undefined) {
          e.stopPropagation()
          search(undefined)
          box.current?.focus()
        } else if (e.key === 'Escape' && expanded && !document.querySelector('dialog[open]')) {
          e.stopPropagation()
          resize(false)
          box.current?.focus()
        }
      }}
    >
      <div className="talkTitle">
        <MessageSquareText />
        <h2>任务讨论</h2>
        {page && <span>{page.count}</span>}
        <button
          className="icon"
          title="刷新讨论"
          onClick={() => load(0, anchor.current || pending.current?.comment)}
        >
          <RefreshCw />
        </button>
      </div>
      <div className="talkList" ref={list}>
        {error ? (
          <div className="talkBlank">
            {error}
            <button className="link" onClick={() => load(0, pending.current?.comment)}>
              重试
            </button>
          </div>
        ) : !page ? (
          <div className="talkBlank">读取讨论中…</div>
        ) : !page.count ? (
          <div className="talkBlank">
            <MessageSquareText />
            <b>还没有评论</b>
            {page.canPost && '在这里讨论任务要求、分享素材或反馈修改。'}
          </div>
        ) : (
          <>
            {page.offset + page.items.length < page.count && (
              <button className="talkMore" onClick={() => load(page.offset + page.items.length)}>
                查看更早的评论
              </button>
            )}
            {page.items.map((item) => (
              <article key={item.id} data-id={item.id} data-focus={focus === item.id}>
                <span className="talkAvatar" data-self={item.author === page.me}>
                  {item.name.slice(0, 1)}
                </span>
                <div className="talkContent">
                  <div className="talkMeta">
                    <b title={item.name}>{item.name}</b>
                    <time>{stamp.format(item.time)}</time>
                    {page.canPost && (
                      <button
                        disabled={busy}
                        title={'回复 ' + item.name}
                        onClick={() => {
                          edit({
                            ...draft,
                            reply: {
                              id: item.id,
                              name: item.name,
                              text: item.text.slice(0, 160),
                              file: item.file?.name,
                            },
                          })
                          box.current?.focus()
                        }}
                      >
                        <Reply />
                        回复
                      </button>
                    )}
                  </div>
                  {item.quote && (
                    <button
                      className="talkQuote"
                      title="定位原评论"
                      onClick={() => load(0, item.quote?.id)}
                    >
                      {excerpt(item.quote)}
                    </button>
                  )}
                  <p>
                    {item.mentions.map((m) => (
                      <strong key={m.id}>@{m.name} </strong>
                    ))}
                    {item.text}
                  </p>
                  {item.file && (
                    <>
                      <Attachment
                        discussion={{ pid, task, caption }}
                        m={{ id: item.id, from: host, file: item.file }}
                        own={false}
                        toast={toast}
                      />
                      <small className="attachmentOrigin">
                        {!item.file.sender || item.file.kept?.some((k) => k.path.length === 1)
                          ? '主机已保留'
                          : item.file.kept?.length
                            ? '主机已下载部分内容，其余需分享者在线'
                            : host
                              ? '分享者在线时可获取，主机尚未下载'
                              : '来自分享者设备，下载后主机才会保留'}
                      </small>
                    </>
                  )}
                </div>
              </article>
            ))}
            {!!page.offset && (
              <button className="talkMore" onClick={() => load(Math.max(0, page.offset - 40))}>
                查看更新的评论
              </button>
            )}
          </>
        )}
      </div>
      {page &&
        (page.canPost ? (
          <div className={'talkCompose' + (expanded ? ' talkExpanded' : '')}>
            {picker !== undefined && (
              <div className="talkPicker">
                <div>
                  <input
                    autoFocus
                    placeholder="搜索可提及成员"
                    aria-label="搜索可提及成员"
                    value={picker}
                    onChange={(e) => search(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && choices.length)
                        mention(choices[0])
                    }}
                  />
                  <button title="关闭成员列表" onClick={() => search(undefined)}>
                    <X />
                  </button>
                </div>
                {choices.map((p) => (
                  <button key={p.id} onClick={() => mention(p)}>
                    {p.name}
                  </button>
                ))}
                {!choices.length && <small>没有匹配的可提及成员</small>}
              </div>
            )}
            {reply && (
              <button
                className="talkCancel"
                title="取消回复"
                disabled={busy}
                onClick={() => edit({ ...draft, reply: undefined })}
              >
                <span>回复 {excerpt(reply)}</span>
                <X />
              </button>
            )}
            {!!tags.length && (
              <div className="talkTags">
                {tags.map((p) => (
                  <button
                    key={p.id}
                    disabled={busy}
                    title={'移除 ' + p.name}
                    onClick={() => edit({ ...draft, tags: tags.filter((t) => t.id !== p.id) })}
                  >
                    @{p.name}
                    <X />
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={box}
              aria-label="评论内容"
              placeholder={reply ? '写下回复…' : '写评论，输入 @ 提及成员，拖入文件或目录直接发送'}
              maxLength={4000}
              disabled={busy}
              value={body}
              onChange={(e) => {
                const value = e.target.value
                const i = e.target.selectionStart
                if (
                  value.length === body.length + 1 &&
                  value[i - 1] === '@' &&
                  (i === 1 || !/\w/.test(value[i - 2]))
                ) {
                  search('')
                  return
                }
                edit({ ...draft, body: value })
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <div className="talkTools">
              <button
                disabled={busy}
                title="提及成员"
                onClick={() => search(picker === undefined ? '' : undefined)}
              >
                <AtSign />
                提及
              </button>
              <button disabled={busy} title="选择文件并随评论发送" onClick={() => send('file')}>
                <Paperclip />
                发送文件
              </button>
              <button disabled={busy} title="选择目录并随评论发送" onClick={() => send('folder')}>
                <Folder />
                发送目录
              </button>
              <button
                className="talkResize"
                title={expanded ? '还原输入框' : '放大输入框'}
                aria-expanded={expanded}
                onClick={() => {
                  resize(!expanded)
                  box.current?.focus()
                }}
              >
                {expanded ? <Minimize2 /> : <Maximize2 />}
                <span>{expanded ? '还原' : '放大'}</span>
              </button>
              <button
                className="btn primary"
                title="发送评论 (⌘ / Ctrl + Enter)"
                disabled={busy || !body.trim()}
                onClick={() => send()}
              >
                {busy ? '发送中…' : reply ? '发送回复' : '发送评论'}
              </button>
            </div>
          </div>
        ) : (
          <div className="talkRead">只读权限，可查看讨论和下载附件</div>
        ))}
    </section>
  )
}
