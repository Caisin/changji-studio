import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Building2,
  Check,
  ChevronsUpDown,
  Plus,
  UserRoundPlus,
  Search,
  Users,
  Radio,
  UserRound,
  X,
} from 'lucide-react'
import { activateStudio, directory } from './studios'
import { command, type Status } from './lanApi'
import { native } from './io'
import './studios.css'
type Controls = { status?: Status; refresh: () => Promise<void>; toast: (text: string) => void }
export function MyStatus({ status, refresh, toast, fold = false }: Controls & { fold?: boolean }) {
  const [busy, setBusy] = useState(false)
  const on = !!status?.online
  const dialog = useRef<HTMLDialogElement>(null)
  const action = on ? '下线' : '上线'
  useEffect(() => {
    dialog.current?.close()
  }, [on, status?.id])
  async function confirmStatus() {
    if (!status || busy) return
    setBusy(true)
    try {
      await command('profile', { name: status.name, online: !on })
      await refresh()
      toast(on ? '已下线，已停止局域网访问' : '已上线，局域网内可发现本机')
    } catch (e) {
      toast(String(e))
    } finally {
      dialog.current?.close()
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className="myStatus"
        title={'我的状态 · ' + (on ? '在线' : '离线') + '，点击查看切换选项'}
        aria-label={'我的状态 · ' + (on ? '在线' : '离线')}
        aria-haspopup="dialog"
        disabled={!status || busy}
        onClick={() => dialog.current?.showModal()}
      >
        <span className="statusIcon">
          <UserRound />
          <i className={'lanDot ' + (on ? 'on' : '')} />
        </span>
        {!fold && (
          <>
            <span>
              <b>{status?.name || '本机'}</b>
              <small>我的状态 · {busy ? '切换中' : on ? '在线' : '离线'}</small>
            </span>
            <Radio />
          </>
        )}
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="statusDialog"
          aria-labelledby="statusTitle"
          aria-describedby="statusImpact"
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.stopPropagation()
          }}
          onCancel={(e) => {
            if (busy) e.preventDefault()
          }}
        >
          <h2 id="statusTitle">确认让所有本机工作室{action}？</h2>
          <p id="statusImpact">
            {on
              ? '下线后，成员将暂时无法访问本机的项目和共享文件。重新上线后恢复访问。'
              : '上线后，同一局域网内的设备可以发现本机，成员可访问已获授权的项目和共享文件。'}
          </p>
          <div>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => dialog.current?.close()}
            >
              取消
            </button>
            <button
              type="button"
              className={'btn ' + (on ? 'offlineConfirm' : 'primary')}
              disabled={busy}
              onClick={confirmStatus}
            >
              {busy ? '切换中…' : '确认' + action}
            </button>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
}
export function StudioMenu({
  status,
  toast,
  example,
  fold,
  joined,
  host,
  onJoin,
  onFind,
  onShare,
  onLocal,
  disabled,
}: {
  status?: Status
  toast: (t: string) => void
  example: boolean
  fold: boolean
  joined: boolean
  host: string
  onJoin: (id: string) => void
  onFind: () => void
  onShare: () => void
  onLocal: (sample: boolean) => void
  disabled: boolean
}) {
  const [open, toggle] = useState(false),
    [creating, create] = useState(false),
    [name, rename] = useState(''),
    [busy, working] = useState(false),
    [error, fail] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const local = directory.rows.find((r) => r.id === directory.active)!
  const hosts = status?.hosts ?? []
  const current = hosts.find((h) => h.id === host) ?? hosts[0]
  const title = joined ? current?.name || '加入工作室' : example ? '示例工作室' : local.name
  const role = joined ? (current ? '协作者' : '尚未加入工作室') : example ? '示例' : '管理员'
  useEffect(() => {
    function close(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) toggle(false)
    }
    function esc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        toggle(false)
        create(false)
      }
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [])
  async function change(op: 'open' | 'create', target: string) {
    if (disabled || busy) return
    working(true)
    try {
      await activateStudio(op, target)
    } catch (e) {
      working(false)
      if (creating) fail(String(e))
      else toast(String(e))
    }
  }
  return (
    <div className="switch studioSwitch" ref={ref}>
      <button
        className="space"
        aria-label={'切换工作室 · ' + title + ' · ' + role}
        aria-expanded={open}
        disabled={disabled || busy}
        onClick={() => toggle(!open)}
      >
        <span>
          <Building2 />
        </span>
        {!fold && (
          <>
            <div className="spaceText">
              <b>{title}</b>
              <small>{role}</small>
            </div>
            <ChevronsUpDown />
          </>
        )}
      </button>
      {open && (
        <div className="popover studioPopover" onClick={() => toggle(false)}>
          <small>本机工作室</small>
          {directory.rows.map((row) => (
            <button
              key={row.id}
              onClick={() => (row.id === local.id ? onLocal(false) : change('open', row.id))}
            >
              <Building2 />
              <b>{row.name}</b>
              <small>管理员</small>
              {!joined && !example && row.id === local.id && <Check />}
            </button>
          ))}
          {native && !joined && !example && (
            <button className="addStudio" onClick={onShare}>
              <Users />
              分享工作室
            </button>
          )}
          <button
            className="addStudio"
            onClick={() => {
              rename('')
              fail('')
              create(true)
            }}
          >
            <Plus />
            新建工作室
          </button>
          {native && (
            <>
              <small>我加入的工作室</small>
              {hosts.map((h) => (
                <button
                  key={h.id}
                  title={h.name + ' · ' + h.id.slice(0, 8)}
                  onClick={() => onJoin(h.id)}
                >
                  <Users />
                  <b>{h.name}</b>
                  <small>协作者</small>
                  {joined && current?.id === h.id && <Check />}
                </button>
              ))}
              <button className="addStudio" onClick={onFind}>
                <Search />
                查找已授权项目
              </button>
              <button className="addStudio" onClick={() => onJoin('')}>
                <UserRoundPlus />
                通过邀请加入
              </button>
            </>
          )}
          <button className="studioDemo" onClick={() => onLocal(true)}>
            <Users />
            示例工作室{example && !joined && <Check />}
          </button>
          {status?.online && <p>所有本机工作室在线。切换不影响成员协作。</p>}
        </div>
      )}
      {creating &&
        createPortal(
          <div className="shade">
            <form
              role="dialog"
              aria-label="新建工作室"
              className="modal studioCreate"
              onSubmit={(e) => {
                e.preventDefault()
                change('create', name.trim())
              }}
            >
              <div className="bar">
                <h2>新建工作室</h2>
                <button className="icon" type="button" onClick={() => create(false)}>
                  <X />
                </button>
              </div>
              <div className="body">
                <label>
                  工作室名称
                  <input
                    required
                    autoFocus
                    maxLength={32}
                    placeholder="例如 海岸制作组"
                    value={name}
                    onChange={(e) => {
                      rename(e.target.value)
                      fail('')
                    }}
                  />
                </label>
                <p>
                  你将成为管理员。项目、成员、备份和共享权限独立保存。
                  {status?.online ? '新工作室随本机上线，已有协作保持在线。' : ''}
                </p>
                {error && (
                  <p role="alert" className="red">
                    {error}
                  </p>
                )}
              </div>
              <footer>
                <button type="button" className="btn" onClick={() => create(false)} disabled={busy}>
                  取消
                </button>
                <button className="btn primary" disabled={busy || !name.trim()}>
                  创建并进入
                </button>
              </footer>
            </form>
          </div>,
          document.body,
        )}
    </div>
  )
}
