import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { HardDrive, FolderOpen, RefreshCw, Trash2, X, ArrowRight } from 'lucide-react'
import { size as smallSize } from './lanApi'
import './clientStorage.css'

type Info = { root: string; pending?: string; note: string }
type Usage = { bytes: number; files: number }
type Stats = { ticket: string; total: Usage; eligible: Usage; groups: Record<string, Usage> }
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
  const [days, period] = useState(7)
  const [busy, work] = useState('')
  const [error, fail] = useState('')
  const [result, notify] = useState('')
  const [confirm, ask] = useState<{ path: string } | { clean: true }>()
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
  function apply() {
    if (!confirm) return
    if ('path' in confirm)
      void run('保存中…', async () => {
        setInfo(await request<Info>('schedule', confirm.path))
        ask(undefined)
      })
    else if (stats)
      void run('清理中…', async () => {
        const done = await request<{ removed: Usage; skipped: number }>('clean', stats.ticket)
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
        {info && (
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
            ) : (
              <>
                <b>确认清理 {stats && describe(stats.eligible)}？</b>
                <p>
                  将永久删除{days ? days + ' 天前的' : '全部符合条件的'}
                  预览和剪贴板临时副本。请先另存编辑过的预览，并完成剪贴板粘贴。
                </p>
                <p>保留项目、消息、任务附件、共享文件、群文件副本、备份和另存的下载。</p>
              </>
            )}
            <div className="diskActions">
              <button className="btn" disabled={!!busy} onClick={() => ask(undefined)}>
                取消
              </button>
              <button
                className={'btn ' + ('path' in confirm ? 'primary' : 'confirmRemoval')}
                disabled={!!busy}
                onClick={apply}
              >
                {'path' in confirm ? '下次启动时迁移' : '确认清理'}
                <ArrowRight />
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="diskLine diskUsage">
              <b>空间占用</b>
              <strong>{stats ? size(stats.total.bytes) : '—'}</strong>
              <button className="link" disabled={!!busy} onClick={refresh}>
                <RefreshCw />
                重新统计
              </button>
            </div>
            {stats && (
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
                disabled={!!busy || !stats?.eligible.files}
                onClick={() => ask({ clean: true })}
              >
                <Trash2 />
                清理临时文件
              </button>
            </div>
            <p className="diskCaption">
              {stats ? '可清理 ' + describe(stats.eligible) + '。' : ''}
              仅清理预览和剪贴板临时副本，保留任务附件与群文件副本。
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
