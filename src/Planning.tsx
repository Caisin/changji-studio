import { TypeField } from './Tasks'
import { statusOf } from './taskFlow'
import { useState, useEffect } from 'react'
import { AlertCircle, ArchiveRestore } from 'lucide-react'
import {
  type DB,
  type Task,
  type Member,
  add,
  today,
  monday,
  roster,
  relocate,
  workload,
  participants,
  conflicts,
  scopeLabel,
  ownerName,
  isPending,
} from './model'
import { io, native, type View } from './io'

export function Recovery({ done, failed = false }: { done: (v: View) => void; failed?: boolean }) {
  const [list, setList] = useState<string[]>([]),
    [selected, choose] = useState(''),
    [err, error] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    if (native)
      io<string[]>('snapshots')
        .then(setList)
        .catch((e) => error(String(e)))
  }, [])
  if (!native) return null
  async function restore() {
    setBusy(true)
    error('')
    try {
      const out = await io<View | null>(selected === 'manual' ? 'restore' : 'restore_auto', selected)
      if (out) done(out)
    } catch (e) {
      error(String(e))
    } finally {
      setBusy(false)
      choose('')
    }
  }
  return (
    <section className="card recover">
      <div className="bar">
        <h2>
          <ArchiveRestore /> 备份与恢复
        </h2>
        <small>{list.length} / 7 个自动快照</small>
      </div>
      <p>首次保存、删除前，以及距上次快照满 10 分钟后的下一次启动或保存时，自动备份工作室和关联文件。</p>
      <div className="row">
        <select
          aria-label="选择自动快照"
          disabled={busy}
          value={selected === 'manual' ? '' : selected}
          onChange={(v) => choose(v.target.value)}
        >
          <option value="">{list.length ? '选择自动快照' : '暂无自动快照'}</option>
          {list.map((n) => (
            <option value={n} key={n}>
              {n.slice(3, 18).replace(/(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/, '$1-$2-$3 $4:$5:$6')} ·{' '}
              {n.slice(-5)}
            </option>
          ))}
        </select>
        <button className="btn" disabled={busy} onClick={() => choose('manual')}>
          恢复备份
        </button>
      </div>
      {selected && (
        <div className="notice">
          {selected === 'manual' ? '请选择完整备份中的「场记备份.json」。' : '将使用所选快照。'}
          校验成功后切换工作室，保留{failed ? '故障库' : '当前数据库'}和原文件目录。
          <div className="row">
            <button className="btn" disabled={busy} onClick={() => choose('')}>
              取消
            </button>
            <button className="btn primary" disabled={busy} onClick={restore}>
              {busy ? '正在校验…' : selected === 'manual' ? '选择备份文件' : '确认恢复快照'}
            </button>
          </div>
        </div>
      )}
      {err && <p className="warning">{err}</p>}
    </section>
  )
}
export function Weekly({
  db,
  group,
  day,
  onDay,
  onMember,
  onEdit,
}: {
  db: DB
  group: string
  day: string
  onDay: (s: string) => void
  onMember?: (m: Member) => void
  onEdit: (t: Task) => void
}) {
  const week = monday(day)
  return (
    <>
      <div className="row">
        <button className="btn" type="button" onClick={() => onDay(add(week, -7))}>
          上周
        </button>
        <b>
          {week} 至 {add(week, 6)}
        </b>
        <button className="btn" type="button" onClick={() => onDay(add(week, 7))}>
          下周
        </button>
        <button className="link" type="button" onClick={() => onDay(today())}>
          本周
        </button>
      </div>
      <p className="hint">
        按每人预计工时均摊到日历日。仅统计执行中的任务。
        {onMember ? '可为每位成员调整每周可用工时。' : '仅包含当前授权范围。'}展开查看任务及同期安排。
      </p>
      {roster(db, group).map((m) => {
        const w = workload(db, m, week)
        const overlap = w.busy.some((t, i) =>
          w.busy.slice(i + 1).some((v) => v.day <= (t.end || t.day) && (v.end || v.day) >= t.day),
        )
        return (
          <details className="weekly-person" key={m.id}>
            <summary>
              <b>{m.name}</b>　{w.used} / {w.cap} 小时　
              {w.used > w.cap ? (
                <strong className="warning">超出 {+(w.used - w.cap).toFixed(2)} 小时</strong>
              ) : (
                '剩余 ' + +(w.cap - w.used).toFixed(2) + ' 小时'
              )}{' '}
              {overlap && <strong className="warning"> · 排期重叠</strong>}
              <div className="meter">
                <div
                  style={{
                    width: Math.min(100, (w.used / (w.cap || 1)) * 100) + '%',
                    background: w.used > w.cap ? '#d97706' : undefined,
                  }}
                />
              </div>
              <small>
                本周 {w.busy.length} 条 · 全部执行中 {w.open} · 暂停 {w.paused} · 已完成 {w.done}
              </small>
            </summary>
            {w.busy.map((t) => (
              <button type="button" className="link work-link" key={t.id} onClick={() => onEdit(t)}>
                {t.day} 至 {t.end || t.day}　{db.projects.find((p) => p.id === t.pid)?.title}{' '}
                {scopeLabel(t)} · {t.assignee === m.id ? '负责' : '协作'}
              </button>
            ))}
            {onMember && (
              <button type="button" className="btn" onClick={() => onMember(m)}>
                调整可用工时
              </button>
            )}
          </details>
        )
      })}
    </>
  )
}

export function TaskFields({
  db,
  t,
  change,
  split,
  creating,
  admin,
}: {
  creating: boolean
  admin: boolean
  db: DB
  t: Task
  change: (patch: Partial<Task>) => void
  split?: (n: number) => void
}) {
  const p = db.projects.find((p) => p.id === t.pid)!
  const [manualGroup, setManualGroup] = useState(false)
  const [cut, setCut] = useState('')
  const people = roster(db, t.group)
  const alerts = conflicts(db, t)
  const count = (t.toEp || p.episodes) - (t.fromEp || 1)
  return (
    <>
      <TypeField
        db={db}
        t={t}
        change={(patch) => {
          if (creating && !manualGroup && !t.assignee && !t.helpers?.length) {
            const kind =
              patch.taskType === '资产'
                ? 'a'
                : ['剪辑', '顺场'].includes(patch.taskType || '')
                  ? 'e'
                  : null
            const preferred = kind && db.groups.find((g) => g.id.startsWith(kind))
            if (preferred && !t.group.startsWith(kind)) return change({ ...patch, group: preferred.id })
          }
          change(patch)
        }}
      />
      <label>
        执行小组
        <select
          value={t.group}
          onChange={(e) => {
            setManualGroup(true)
            const group = e.target.value
            change({
              group,
              assignee: undefined,
              helpers: [],
              formerAssignee: undefined,
              formerHelpers: undefined,
            })
          }}
        >
          {isPending(t.group) && <option value={t.group}>待分配</option>}
          {db.groups
            .filter((g) => (creating ? /^[ae]/.test(g.id) : g.id.startsWith(t.group[0])))
            .map((g) => (
              <option value={g.id} key={g.id}>
                {g.name}
              </option>
            ))}
        </select>
      </label>
      <div className="formgrid">
        <label>
          起始集
          <input
            type="number"
            min={1}
            max={p.episodes}
            value={t.fromEp ?? ''}
            placeholder="全剧"
            onChange={(e) => change({ fromEp: +e.target.value || undefined })}
          />
        </label>
        <label>
          结束集
          <input
            type="number"
            min={1}
            max={p.episodes}
            value={t.toEp ?? ''}
            placeholder={'共 ' + p.episodes + ' 集'}
            onChange={(e) => change({ toEp: +e.target.value || undefined })}
          />
        </label>
        <label>
          任务日期（开始）
          <input
            type="date"
            required
            value={t.day}
            onChange={(e) =>
              change(
                e.target.value && t.day
                  ? relocate(t, e.target.value)
                  : { day: e.target.value, end: undefined },
              )
            }
          />
        </label>
        <label>
          结束日期
          <input
            type="date"
            min={t.day}
            value={t.end || t.day}
            onChange={(e) => change({ end: e.target.value || undefined })}
          />
        </label>
        <label>
          预计工时（小时 / 人）
          <input
            type="number"
            min={0.01}
            step={0.01}
            required
            value={t.hours ?? 1}
            onChange={(e) => change({ hours: e.target.value === '' ? undefined : +e.target.value })}
          />
        </label>
      </div>
      <div className="formgrid two">
        <label>
          任务负责人
          <select
            value={t.assignee || ''}
            disabled={isPending(t.group)}
            onChange={(e) =>
              change({
                assignee: e.target.value || undefined,
                formerAssignee: undefined,
                helpers: t.helpers?.filter((id) => id !== e.target.value),
              })
            }
          >
            <option value="">
              {t.formerAssignee
                ? ownerName(db, t)
                : isPending(t.group)
                  ? '请先转交至具体分组'
                  : '待指派'}
            </option>
            {people.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          任务状态
          {admin && !t.submission ? (
            <select value={+t.done} onChange={(e) => change({ done: !!+e.target.value })}>
              <option value="0">{t.group[0] === 'a' ? '制作中' : '剪辑中'}</option>
              <option value="1">已完成</option>
            </select>
          ) : (
            <strong>{statusOf(t)}</strong>
          )}
        </label>
      </div>
      {people.some((m) => m.id !== t.assignee) && (
        <div className="helpers">
          <small>协作成员（可多选）</small>
          {people
            .filter((m) => m.id !== t.assignee)
            .map((m) => (
              <label key={m.id}>
                <input
                  type="checkbox"
                  checked={participants(t).includes(m.id)}
                  onChange={(e) =>
                    change({
                      helpers: e.target.checked
                        ? [...(t.helpers || []), m.id]
                        : t.helpers?.filter((id) => id !== m.id),
                    })
                  }
                />
                {m.name}
              </label>
            ))}
        </div>
      )}
      {!!t.formerHelpers?.length && <small>原协作成员 · {t.formerHelpers.join('、')}</small>}
      {!!alerts.length && (
        <div className="warning">
          <AlertCircle /> {alerts.join('。')}
        </div>
      )}
      <label>
        任务备注
        <textarea value={t.notes} onChange={(e) => change({ notes: e.target.value })} />
      </label>
      {!!split && !t.done && !t.submission && count > 0 && (
        <div className="splitter">
          <label>
            在第
            <input
              aria-label="拆分集数"
              type="number"
              min={t.fromEp || 1}
              max={(t.toEp || p.episodes) - 1}
              value={cut}
              onChange={(e) => setCut(e.target.value)}
            />
            集后拆分
          </label>
          <button type="button" className="btn" disabled={!cut} onClick={() => split(+cut)}>
            保存并拆分
          </button>
          <small>按集数分摊工时，拆分后可分别改派。</small>
        </div>
      )}
    </>
  )
}
