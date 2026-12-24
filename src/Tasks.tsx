import { useState } from 'react'
import { Plus, Settings2, Search, ClipboardList, FolderOpen, RotateCcw, Trash2 } from 'lucide-react'
import { type Task, type DB, groupName, ownerName, stages, helperNames } from './model'
import { catalog, defaultTypes, pendingReview, statusOf, taskName, taskType } from './taskFlow'
import { Paged } from './Paged'
import { command, size } from './lanApi'
import './tasks.css'

export function TaskCenter({
  db,
  admin,
  discussion,
  create,
  manage,
  inspect,
  deliver,
  canSubmit,
}: {
  db: DB
  admin: boolean
  discussion: boolean
  create?: (pid: string) => void
  manage: () => void
  inspect: (t: Task) => void
  deliver: (t: Task) => void
  canSubmit: (t: Task) => boolean
}) {
  const [query, search] = useState(''),
    [kind, type] = useState(''),
    [pid, project] = useState(''),
    [status, filter] = useState('')
  const projects = new Map(
    db.projects.filter((p) => !p.deletedAt && p.stage !== 'discard').map((p) => [p.id, p]),
  )
  const all = db.tasks.filter((t) => projects.has(t.pid) && t.group !== 's')
  const owners = new Map(db.members.map((m) => [m.id, m.name]))
  const kinds = [...new Set([...catalog(db), ...all.map(taskType)])]
  const filtered = all.filter((t) => {
    if ((pid && pid !== t.pid) || (kind && taskType(t) !== kind)) return false
    if (!query.trim()) return true
    const p = projects.get(t.pid)!
    return [
      p.title,
      p.code,
      taskType(t),
      taskName(t),
      groupName(db, t.group),
      owners.get(t.assignee || ''),
      helperNames(db, t),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  })
  const rows = filtered
    .filter((t) => !status || statusOf(t) === status)
    .sort(
      (a, b) =>
        Number(pendingReview(b)) - Number(pendingReview(a)) ||
        Number(a.done) - Number(b.done) ||
        (a.end || a.day).localeCompare(b.end || b.day),
    )
  return (
    <>
      <div className="heading">
        <h1>任务中心</h1>
        <span className="spacer" />
        {admin && (
          <button className="btn" onClick={manage}>
            <Settings2 />
            管理任务类型
          </button>
        )}
        {create && (
          <button className="btn primary" onClick={() => create(pid)}>
            <Plus />
            分配任务
          </button>
        )}
      </div>
      <section className="card taskCenter">
        <div className="workFilters">
          <label>
            <Search />
            <input
              type="search"
              aria-label="搜索任务"
              placeholder="搜索任务、剧名、负责人"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select aria-label="筛选项目" value={pid} onChange={(e) => project(e.target.value)}>
            <option value="">全部项目</option>
            {[...projects.values()].map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <select aria-label="筛选任务类型" value={kind} onChange={(e) => type(e.target.value)}>
            <option value="">全部类型</option>
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </div>
        <div className="workTabs">
          {['', '进行中', '待验收', '已退回', '已完成'].map((s) => (
            <button key={s} aria-pressed={s === status} onClick={() => filter(s)}>
              {s || '全部'}
              <b>{s ? filtered.filter((t) => statusOf(t) === s).length : filtered.length}</b>
            </button>
          ))}
        </div>
        {rows.length ? (
          <div className="taskScroll">
            <table>
              <thead>
                <tr>
                  {['任务 / 项目', '类型', '小组 / 负责人', '截止日期', '状态', '操作'].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <Paged
                  columns={6}
                  size={40}
                  scope={JSON.stringify([query, kind, pid, status])}
                  items={rows}
                >
                  {(t) => {
                    const p = projects.get(t.pid)!
                    return (
                      <tr key={t.id}>
                        <td>
                          <button className="taskTitle" onClick={() => inspect(t)}>
                            {taskName(t)}
                          </button>
                          <small>
                            {p.title}
                            {t.fromEp ? ' · 第' + t.fromEp + '–' + t.toEp + '集' : ''}
                          </small>
                        </td>
                        <td>
                          <span className="typePill">{taskType(t)}</span>
                        </td>
                        <td>
                          {ownerName(db, t)}
                          <small>{groupName(db, t.group)}</small>
                        </td>
                        <td>{t.end || t.day}</td>
                        <td>
                          <span className="workState" data-state={statusOf(t)}>
                            {statusOf(t)}
                          </span>
                          {p.stage !== 'active' && <small>{stages[p.stage]}</small>}
                        </td>
                        <td>
                          <div className="workActions">
                            <button className="link" onClick={() => inspect(t)}>
                              {admin && pendingReview(t)
                                ? '验收任务'
                                : discussion
                                  ? '详情与讨论'
                                  : '详情'}
                            </button>
                            {canSubmit(t) && (
                              <button className="lite" onClick={() => deliver(t)}>
                                {t.submission ? '重新提交' : '提交任务'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  }}
                </Paged>
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <ClipboardList />
            <p>
              {all.length
                ? '当前筛选下没有任务'
                : admin
                  ? '先为项目分配导演，进入制作中后即可分配任务。'
                  : '暂无可见任务，请联系管理员确认项目授权和负责人。'}
            </p>
          </div>
        )}
      </section>
    </>
  )
}
export function TypeEditor({ names, update }: { names: string[]; update: (v: string[]) => void }) {
  return (
    <>
      <p>可修改、新增或移除常用类型。修改仅影响之后的选择，已派发任务保留原类型。</p>
      <div className="typeEditor">
        {names.map((n, i) => (
          <div key={i}>
            <input
              aria-label={'类型名称 ' + (i + 1)}
              autoFocus={!n}
              maxLength={32}
              value={n}
              placeholder="填写类型名称"
              onChange={(e) => update(names.map((s, k) => (i === k ? e.target.value : s)))}
            />
            <button
              type="button"
              className="icon"
              title={'移除类型 ' + n}
              onClick={() => update(names.filter((_, k) => k !== i))}
            >
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
      <div className="row">
        <button className="lite" type="button" onClick={() => update([...names, ''])}>
          <Plus />
          添加类型
        </button>
        <button
          type="button"
          className="link"
          onClick={() => update([...new Set([...names, ...defaultTypes])])}
        >
          <RotateCcw />
          补回内置类型
        </button>
      </div>
    </>
  )
}
export function TypeField({
  db,
  t,
  change,
}: {
  db: DB
  t: Task
  change: (data: Partial<Task>) => void
}) {
  const [custom, setCustom] = useState(t.taskType === '')
  const types = catalog(db)
  const chosen = t.taskType ?? taskType(t)
  const values = chosen && !types.includes(chosen) ? [chosen, ...types] : types
  return (
    <div className="formgrid two">
      <label>
        任务类型
        <select
          value={custom ? '' : chosen}
          onChange={(e) => {
            setCustom(!e.target.value)
            change({ taskType: e.target.value })
          }}
        >
          {values.map((n) => (
            <option key={n}>{n}</option>
          ))}
          <option value="">＋ 自定义类型</option>
        </select>
      </label>
      {custom && (
        <label>
          自定义类型
          <input
            autoFocus
            required
            value={t.taskType ?? ''}
            placeholder="如 音效设计"
            maxLength={32}
            onChange={(e) => change({ taskType: e.target.value })}
          />
        </label>
      )}
      <label>
        任务名称（工序）
        <input
          value={t.step || ''}
          maxLength={60}
          placeholder={chosen ? chosen + '任务' : '如 第 1 集音效设计'}
          onChange={(e) => change({ step: e.target.value })}
        />
      </label>
    </div>
  )
}
export function ResultView({
  task,
  admin,
  toast,
}: {
  task: Task
  admin: boolean
  toast: (s: string) => void
}) {
  const s = task.submission
  if (!s) return null
  return (
    <section className="resultView">
      <strong>
        {statusOf(task)} · {s.by}
      </strong>
      <small>提交于 {new Date(s.at).toLocaleString('zh-CN')}</small>
      {s.text && <p>{s.text}</p>}
      {s.location && (
        <label>
          成果位置
          <input readOnly value={s.location} onFocus={(e) => e.target.select()} />
        </label>
      )}
      {s.file && (
        <div className="row">
          <b>
            {s.file.name} · {size(s.file.size)}
          </b>
          {admin && (
            <button
              type="button"
              className="link"
              onClick={() => command('task_reveal', { task: task.id }).catch((e) => toast(String(e)))}
            >
              <FolderOpen />
              查看交付文件
            </button>
          )}
        </div>
      )}
      {s.reviewedAt && <small>验收于 {new Date(s.reviewedAt).toLocaleString('zh-CN')}</small>}
      {s.feedback && <p>验收意见 · {s.feedback}</p>}
    </section>
  )
}
