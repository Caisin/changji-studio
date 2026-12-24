import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { HardDrive, FolderOpen, RefreshCw, Trash2, X, ArrowRight } from 'lucide-react'
import { size as smallSize } from './lanApi'
import './clientStorage.css'

type Info = { root: string; pending?: string; note: string }
type Usage = { bytes: number; files: number }
type SessionUsage = { studio: string; title: string; kind: string; total: Usage; eligible: Usage }
type Stats = {
  sessions: Record<string, SessionUsage>
  ticket: string
  total: Usage
  eligible: Usage
  groups: Record<string, Usage>
}
const request = <T,>(op: string, payload: unknown = null) => invoke<T>('client_data', { op, payload })
const size = (bytes: number) =>
  bytes >= 1024 ** 4
    ? (bytes / 1024 ** 4).toFixed(2) + ' TB'
    : bytes >= 1024 ** 3
      ? (bytes / 1024 ** 3).toFixed(2) + ' GB'
      : smallSize(bytes)
const describe = (usage: Usage) => usage.files.toLocaleString('zh-CN') + ' 个文件 · ' + size(usage.bytes)
const colors = [
  '#7058dc',
  '#4192e7',
  '#3abcaa',
  '#f1ac51',
  '#8e91ac',
  '#c17cc5',
  '#dd8082',
  '#83be6e',
  '#6282b3',
]
export function ClientStorage({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [info, setInfo] = useState<Info>()
  const [stats, setStats] = useState<Stats>()
  const [byRoom, setByRoom] = useState(false)
  const [query, search] = useState('')
  const [picked, pick] = useState<string[]>([])
  const [days, period] = useState(7)
  const [busy, work] = useState('')
  const [error, fail] = useState('')
  const [result, notify] = useState('')
  const [confirm, ask] = useState<{ path: string } | { clean: true } | { merge: true }>()
  async function run(label: string, fn: () => Promise<void>) {
    work(label)
    fail('')
    notify('')
    try {
      await fn()
    } catch (e) {
      fail(String(e))
      ask(undefined)
    } finally {
      work('')
    }
  }
  async function scan(age: number) {
    pick([])
    setStats(undefined)
    setStats(await request<Stats>('stats', age))
  }
  const refresh = () =>
    run('统计中…', async () => {
      setInfo(await request<Info>('info'))
      await scan(days)
    })
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    void refresh()
    return () => el.close()
  }, [])
  const rooms = Object.entries(stats?.sessions ?? {}).sort(
    (a, b) => b[1].eligible.bytes - a[1].eligible.bytes || b[1].total.bytes - a[1].total.bytes,
  )
  const visible = rooms.filter(([, room]) =>
    [room.title, room.studio, room.kind].some((t) =>
      t.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  )
  const selected = rooms.filter(([id]) => picked.includes(id))
  const amount = byRoom
    ? selected.reduce(
        (sum, [, r]) => ({ files: sum.files + r.eligible.files, bytes: sum.bytes + r.eligible.bytes }),
        { files: 0, bytes: 0 },
      )
    : stats?.eligible
  function apply() {
    if (!confirm) return
    if ('path' in confirm)
      void run('保存中…', async () => {
        setInfo(await request<Info>('schedule', confirm.path))
        ask(undefined)
      })
    else if ('merge' in confirm && stats)
      void run('正在核对旧附件内容，大文件可能需要几分钟…', async () => {
        const done = await request<{ merged: number; skipped: number }>('merge_legacy', stats.ticket)
        ask(undefined)
        notify(
          '已合并 ' +
            done.merged +
            ' 个重复文件' +
            (done.skipped ? '，跳过 ' + done.skipped + ' 项无法处理的附件' : ''),
        )
        await scan(days)
      })
    else if (stats)
      void run('清理中…', async () => {
        const done = await request<{ removed: Usage; skipped: number }>(
          'clean',
          byRoom ? { ticket: stats.ticket, sessions: picked } : stats.ticket,
        )
        ask(undefined)
        notify(
          '已清理 ' +
            describe(done.removed) +
            (done.skipped ? '，跳过 ' + done.skipped + ' 个已变化或无法移除的目录' : ''),
        )
        await scan(days)
      })
  }
  const groups = Object.entries(stats?.groups ?? {}).sort((a, b) => b[1].bytes - a[1].bytes)
  return (
    <dialog
      className="storageDialog"
      ref={dialog}
      aria-label="本机存储"
      onCancel={(e) => {
        if (confirm || busy) e.preventDefault()
        if (!busy) {
          if (confirm) ask(undefined)
          else close()
        }
      }}
    >
      <div className="diskHeading">
        <HardDrive />
        <h2>本机存储</h2>
        <small>本机所有工作室</small>
        <button className="icon" title="关闭存储管理" disabled={!!busy} onClick={close}>
          <X />
        </button>
      </div>
      <div className="diskBody">
        {error && (
          <p className="diskError" role="alert">
            {error}{' '}
            <button className="link" onClick={refresh}>
              重新统计
            </button>
          </p>
        )}
        {info && !byRoom && (
          <>
            <div className="diskLine">
              <b>客户端数据目录</b>
              <button
                className="link"
                disabled={!!busy || !!confirm}
                onClick={() =>
                  run('正在打开…', async () => {
                    await request('open')
                  })
                }
              >
                <FolderOpen />
                打开目录
              </button>
              <button
                className="btn"
                disabled={!!busy || !!confirm || !!info.pending}
                onClick={() =>
                  run('选择目录中…', async () => {
                    const path = await request<string | null>('choose')
                    if (path) ask({ path })
                  })
                }
              >
                更换目录
              </button>
            </div>
            <div className="diskPath">{info.root}</div>
            {info.note && <p className="diskNote">{info.note}</p>}
            {info.pending && (
              <div className="diskNote">
                已安排迁移至 {info.pending}。请从托盘或应用菜单完全退出，重新启动后生效。
                <button
                  className="link"
                  disabled={!!busy || !!confirm}
                  onClick={() => run('取消中…', async () => setInfo(await request<Info>('cancel')))}
                >
                  取消迁移
                </button>
              </div>
            )}
          </>
        )}
        {confirm ? (
          <div className="diskConfirm">
            {'path' in confirm ? (
              <>
                <b>确认迁移本机数据？</b>
                <div className="diskPath">{confirm.path}</div>
                <p>
                  下次启动时复制本机所有工作室的数据库、设备身份、消息、附件、缓存和备份。请使用可信的私人磁盘，预留
                  {stats ? '至少 ' + size(stats.total.bytes) + ' 的' : ''}
                  可用空间。迁移期间请保持磁盘连接。
                </p>
                <p>校验成功后切换到新目录，旧数据仍保留。目录外的剧本和另存文件位置不变。</p>
              </>
            ) : 'merge' in confirm ? (
              <>
                <b>合并本机历史重复附件？</b>
                <p>
                  逐个工作室检查聊天附件、群文件副本、任务讨论和临时缓存。相同内容共用一份只读数据，保留各自的名称、消息和访问权限。
                </p>
                <p>
                  请先保存并关闭正在编辑的附件。原始文件和手动下载不参与合并。扫描期间请保持磁盘连接，不支持硬链接的磁盘会保留独立副本。
                </p>
              </>
            ) : (
              <>
                <b>确认清理 {amount && describe(amount)}？</b>
                <p className="diskTargets">
                  {byRoom
                    ? '已选 ' +
                      selected.length +
                      ' 个会话 · ' +
                      selected.map(([, r]) => r.studio + ' / ' + r.title).join('、')
                    : '范围为本机所有工作室的全部会话和未归类缓存'}
                </p>
                <p>
                  将永久删除{days ? days + ' 天前的' : '全部符合条件的'}
                  预览和剪贴板临时副本。请先另存编辑过的预览，并完成剪贴板粘贴。
                </p>
                <p>
                  保留项目、消息、任务附件、共享文件、群文件副本、备份和另存的下载。其他会话还在使用的文件会保留。
                </p>
              </>
            )}
            <div className="diskActions">
              <button className="btn" disabled={!!busy} onClick={() => ask(undefined)}>
                取消
              </button>
              <button
                className={'btn ' + ('clean' in confirm ? 'confirmRemoval' : 'primary')}
                disabled={!!busy}
                onClick={apply}
              >
                {'path' in confirm ? '下次启动时迁移' : 'merge' in confirm ? '确认合并' : '确认清理'}
                <ArrowRight />
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="diskLine diskUsage">
              <b>空间占用</b>
              <strong>{stats ? size(stats.total.bytes) : '—'}</strong>
              {!byRoom && (
                <button
                  className="link"
                  disabled={!!busy || !stats}
                  onClick={() => ask({ merge: true })}
                >
                  合并旧附件
                </button>
              )}
              <button className="link" disabled={!!busy} onClick={refresh}>
                <RefreshCw />
                重新统计
              </button>
            </div>
            {stats && !byRoom && (
              <>
                <div className="diskBar">
                  {groups.map(([key, g], i) => (
                    <i key={key} style={{ background: colors[i % colors.length], flexGrow: g.bytes }} />
                  ))}
                </div>
                <div className="diskGrid">
                  {groups.map(([key, g], i) => (
                    <div key={key} title={describe(g)}>
                      <i style={{ background: colors[i % colors.length] }} />
                      {key}
                      <span>{size(g.bytes)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className="diskLine diskUsage">
              <b>临时文件</b>
              <button
                className="link"
                disabled={!!busy}
                onClick={() => {
                  pick([])
                  search('')
                  setByRoom(!byRoom)
                  notify('')
                }}
              >
                {byRoom ? '返回全部会话' : '按会话清理'}
              </button>
              <select
                aria-label="临时文件范围"
                value={days}
                disabled={!!busy}
                onChange={(e) => {
                  const age = Number(e.target.value)
                  period(age)
                  void run('统计中…', () => scan(age))
                }}
              >
                <option value={7}>7 天以前</option>
                <option value={30}>30 天以前</option>
                <option value={0}>全部临时文件</option>
              </select>
              <button
                className="btn"
                disabled={!!busy || !amount?.files}
                onClick={() => ask({ clean: true })}
              >
                <Trash2 />
                清理临时文件
              </button>
            </div>
            {byRoom && (
              <section className="diskRooms">
                <div className="diskLine">
                  <input
                    type="search"
                    aria-label="搜索会话"
                    placeholder="搜索会话、工作室或类型"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  <span>
                    已选 {picked.length} / {rooms.length}
                  </span>
                  <button className="link" disabled={!picked.length} onClick={() => pick([])}>
                    取消选择
                  </button>
                </div>
                <div className="diskList">
                  {visible.map(([id, r]) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        checked={picked.includes(id)}
                        disabled={!r.eligible.files || !!busy}
                        onChange={(e) =>
                          pick(e.target.checked ? [...picked, id] : picked.filter((key) => key !== id))
                        }
                      />
                      <div>
                        <strong title={r.title}>{r.title}</strong>
                        <small>
                          {r.kind} · {r.studio}
                        </small>
                      </div>
                      <div>
                        {r.eligible.files ? describe(r.eligible) : '时段内无可清理文件'}
                        <small>共 {size(r.total.bytes)}</small>
                      </div>
                    </label>
                  ))}
                  {!visible.length && <p>{query ? '没有匹配的会话' : '暂无会话缓存'}</p>}
                </div>
              </section>
            )}
            <p className="diskCaption">
              {amount ? '可清理 ' + describe(amount) + '。' : ''}
              仅清理预览和剪贴板临时副本，保留任务附件与群文件副本。
              <br />
              总占用已去重。清理大小按引用统计，共用文件在最后一个引用移除后才释放空间。
            </p>
            {result && (
              <p className="diskNote" role="status">
                {result}
              </p>
            )}
          </>
        )}
        {busy && (
          <p className="diskCaption" role="status">
            {busy}
          </p>
        )}
      </div>
    </dialog>
  )
}
