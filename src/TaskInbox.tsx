import { useState, useEffect } from 'react'
import { CheckCheck, ChevronRight, ClipboardList, Search, X } from 'lucide-react'
import { command, type Status, type TaskAlert } from './lanApi'
import { scoped } from './studios'
import './taskInbox.css'

export const TASK_ROOM = 'task-notifications'
type Summary = NonNullable<Status['taskInbox']>
type Open = (item: TaskAlert) => void
const labels = {
  assigned: '新任务',
  submitted: '提交验收',
  approved: '验收通过',
  returned: '退回修改',
  comment: '新评论',
  mention: '有人 @ 你',
  reply: '回复了你',
}
const stamp = (time: number) =>
  new Date(time).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
export function TaskRoom({
  feed,
  active,
  select,
}: {
  feed: Summary
  active: boolean
  select: () => void
}) {
  return (
    <button aria-pressed={active} onClick={select} className="taskRoom">
      <i>
        <ClipboardList />
      </i>
      <span>
        <b>任务通知</b>
        <small>
          {feed.last ? labels[feed.last.kind] + ' · ' + feed.last.title : '派单、提交、验收与讨论提醒'}
        </small>
      </span>
      <div className="roomMeta">
        {feed.last && <small>{stamp(feed.last.time).slice(-5)}</small>}
        {!!feed.unread && <em>{feed.unread}</em>}
      </div>
    </button>
  )
}
export function TaskInbox({
  feed,
  open,
  refresh,
}: {
  feed?: Summary
  open: Open
  refresh: () => Promise<void>
}) {
  const [query, search] = useState(''),
    [unread, filter] = useState(false)
  const [pages, page] = useState<number[]>([]),
    [rows, show] = useState<TaskAlert[]>([])
  const [error, fail] = useState(''),
    [retry, load] = useState(0)
  const before = pages.at(-1)
  useEffect(() => {
    let alive = true
    const timer = setTimeout(
      () => {
        command<TaskAlert[]>('chat_task_inbox', { before, unread, query: query.trim() })
          .then((items) => {
            if (!alive) return
            fail('')
            show(items)
          })
          .catch((err) => {
            if (alive) fail(String(err))
          })
      },
      query ? 160 : 0,
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [before, unread, query, feed?.seq, feed?.unread, retry])
  async function readAll() {
    if (!feed) return
    try {
      await command('chat_task_read', { seq: feed.seq, all: true })
      page([])
      await refresh()
      load((v) => v + 1)
    } catch (err) {
      fail(String(err))
    }
  }
  return (
    <section className="taskInbox">
      <header className="threadTop">
        <b>任务通知</b>
        <small>{feed?.unread || 0} 条未读</small>
        <div className="spacer" />
        <button className="link" disabled={!feed?.unread} onClick={readAll}>
          <CheckCheck />
          全部已读
        </button>
      </header>
      <div className="taskSearch">
        <label>
          <Search />
          <input
            type="search"
            placeholder="搜索工作室、项目或任务"
            aria-label="搜索任务通知"
            value={query}
            onChange={(e) => {
              page([])
              search(e.target.value)
            }}
          />
        </label>
        <button
          className="lite"
          aria-pressed={unread}
          onClick={() => {
            page([])
            filter(!unread)
          }}
        >
          只看未读
        </button>
      </div>
      <div className="alertList" key={before}>
        {error ? (
          <button className="link" onClick={() => load((v) => v + 1)}>
            {error} · 重试
          </button>
        ) : !rows.length ? (
          <p>
            {query
              ? '未找到匹配的通知'
              : unread
                ? '没有未读任务通知'
                : '暂无任务通知，派单、提交、验收和讨论消息会显示在这里。'}
          </p>
        ) : (
          rows.slice(0, 50).map((item) => (
            <button
              className="taskAlert"
              data-kind={item.kind}
              data-unread={item.unread}
              key={item.seq}
              onClick={() => open(item)}
            >
              <span className="alertHeading">
                <strong>{labels[item.kind]}</strong>
                {item.unread && <i aria-label="未读" />}
                <small>{stamp(item.time)}</small>
              </span>
              <b>{item.title}</b>
              <small>
                {item.studio} · {item.project}
              </small>
              {item.detail && (
                <span className="alertDetail">
                  {
                    {
                      submitted: '提交人',
                      assigned: '你的分工',
                      approved: '验收意见',
                      returned: '修改意见',
                      comment: '评论',
                      mention: '评论',
                      reply: '回复',
                    }[item.kind]
                  }{' '}
                  · {item.detail}
                </span>
              )}
              <span className="alertAction">
                {item.comment ? '查看讨论' : item.kind === 'submitted' ? '查看并验收' : '查看任务'}
                <ChevronRight />
              </span>
            </button>
          ))
        )}
        {(!!pages.length || rows.length > 50) && (
          <div className="pageTools">
            <button className="link" disabled={!pages.length} onClick={() => page(pages.slice(0, -1))}>
              上一页
            </button>
            <small>第 {pages.length + 1} 页</small>
            <button
              className="link"
              disabled={rows.length <= 50}
              onClick={() => page([...pages, rows[49].seq])}
            >
              下一页
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

export function TaskPopup({ feed, open }: { feed?: Summary; open: Open }) {
  const key = scoped('dismissed-task-alert')
  const [dismissed, setDismissed] = useState(() => Number(sessionStorage.getItem(key)))
  function hide(seq: number) {
    sessionStorage.setItem(key, String(seq))
    setDismissed(seq)
  }
  const seq = feed?.latest
  useEffect(() => {
    if (!seq) return
    const timer = setTimeout(() => hide(seq), 10000)
    return () => clearTimeout(timer)
  }, [seq])
  const last = feed?.last
  if (!last || !seq || seq !== feed.seq || dismissed === seq) return null
  return (
    <section role="status" className="noticeChat taskPopup">
      <button
        onClick={() => {
          hide(seq)
          open({ ...last, seq, unread: true })
        }}
      >
        <ClipboardList />
        <span>
          <b>
            {labels[last.kind]} · {last.title}
          </b>
          <small>
            {last.studio} · {last.project}
          </small>
        </span>
      </button>
      <button title="收起任务提醒" onClick={() => hide(seq)}>
        <X />
      </button>
    </section>
  )
}
