import { ClipboardList } from 'lucide-react'
import { TaskCenter, TypeEditor, ResultView } from './Tasks'
import {
  checkTypes,
  catalog,
  pendingReview,
  taskType,
  taskName,
  newTask,
  statusOf,
  submitTask,
  reviewTask,
} from './taskFlow'
import { chatDragRouter } from './chatDrag'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import {
  Network,
  ShieldCheck,
  Monitor,
  Clapperboard,
  LayoutDashboard,
  Files,
  Users,
  CalendarRange,
  Boxes,
  Scissors,
  CalendarCheck,
  Archive,
  ArchiveRestore,
  Settings2,
  Database,
  History,
  ChevronsUpDown,
  ChevronRight,
  ChevronLeft,
  Search,
  RefreshCw,
  Plus,
  Upload,
  Download,
  CalendarDays,
  ArrowUpRight,
  ArrowRight,
  X,
  Check,
  FolderOpen,
  MoreHorizontal,
  FileText,
  FileSpreadsheet,
  UserRoundPlus,
  HardDrive,
  CalendarClock,
  Trash2,
  Copy,
  ClipboardPaste,
  AlertCircle,
  PenLine,
  PanelLeft,
  FolderInput,
  Clock3,
  type LucideIcon,
} from 'lucide-react'
import {
  add,
  blank,
  csv,
  date,
  demo,
  due,
  empty,
  first,
  fmt,
  groupName,
  saveMember,
  removeMember,
  roster,
  ownerName,
  quickAssignable,
  dispatch,
  assertAssignments,
  addGroup,
  removeGroup,
  groupLabels,
  groupUsage,
  isPending,
  calendarGroups,
  type GroupKind,
  groups,
  importFiles,
  recycleProject,
  jump,
  left,
  monday,
  monthDays,
  move,
  range,
  rename,
  stages,
  today,
  uid,
  weekDays,
  weekTotal,
  type DB,
  type Project,
  type Stage,
  type Task,
} from './model'
import { io, native, validate, type View, type Batch } from './io'
import { Poster, Art } from './Art'
import { Recovery, Weekly, TaskFields } from './Planning'
import {
  workload,
  participants,
  relocate,
  helperNames,
  scopeLabel,
  conflicts,
  taskChanges,
  canUndo,
  undoDispatch,
  splitTask,
  type Change,
} from './model'
import { identify, projectCode, isEnglish, linkEnglish } from './model'
import type { Preview } from './interchange'
import './style.css'
import { StudioMenu, MyStatus } from './StudioMenu'
import { loadDirectory, scoped } from './studios'
import { version } from '../package.json'
import { Chat, ChatNotice } from './Chat'
import { MessageCircle } from 'lucide-react'
import { Directory, Nearby, MemberPicker, available as availableDevices } from './Members'
import { DiscoverButton } from './Lan'
import { Discussion } from './Discussion'
import { ClientStorage } from './ClientStorage'
import { command, type TaskAlert } from './lanApi'
import { TASK_ROOM, TaskPopup } from './TaskInbox'
import { memberPages } from './workspaceAccess'
import { useSharedWorkspace, RightsSummary, type Rights } from './ProjectRights'
import { LanPage, useLan, ProjectInvite, MemberPanel, PermissionPage } from './Lan'

const pages = {
  mine: '我的任务',
  work: '任务中心',
  invite: '通过邀请加入',
  chat: '消息',
  files: '共享目录',
  lan: '共享目录',
  directory: '成员列表',
  rights: '成员权限',
  home: '制作总览',
  pool: '剧本池',
  active: '导演制作',
  plan: '制作排期',
  a: '资产组',
  e: '剪辑组',
  film: '交片日历',
  done: '完成结项',
  discard: '退回箱',
  recycled: '剧本回收站',
  logs: '操作日志',
  settings: '工作室设置',
  data: '数据管理',
}
type Page = keyof typeof pages
const icons: Record<Page, LucideIcon> = {
  mine: UserRoundPlus,
  work: ClipboardList,
  invite: UserRoundPlus,
  chat: MessageCircle,
  files: FolderOpen,
  lan: Network,
  directory: Users,
  rights: ShieldCheck,
  home: LayoutDashboard,
  pool: Files,
  active: Clapperboard,
  plan: CalendarRange,
  a: Boxes,
  e: Scissors,
  film: CalendarCheck,
  done: Archive,
  discard: ArchiveRestore,
  recycled: Trash2,
  logs: History,
  settings: Settings2,
  data: Database,
}
type Editor =
  | {
      type: 'project'
      p: Project
      isNew?: boolean
      real?: boolean
      a?: string
      e?: string
      aOwner?: string
      eOwner?: string
    }
  | { type: 'mark'; key: string; day: string; text: string; color: string; actual?: string }
  | { type: 'add'; kind: GroupKind; name: string }
  | { type: 'remove'; id: string; target: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'bind'; mid: string; device: string }
  | {
      type: 'members'
      group: string
      id?: string
      device?: string
      manual?: boolean
      chooseGroup?: boolean
      name: string
      capacity?: number
    }
  | { type: 'week'; group: string; day: string }
  | { type: 'preview'; changes: Change[]; alerts: string[]; act: () => void; previous: Editor | null }
  | { type: 'removeMember'; id: string; target: string }
  | { type: 'task'; t: Task; newStep?: boolean; create?: boolean; alert?: TaskAlert }
  | { type: 'taskTypes'; names: string[] }
  | { type: 'deliverTask'; t: Task; text: string; location: string; attach: boolean }
  | { type: 'reviewTask'; t: Task; feedback: string }
  | { type: 'import'; preview: Preview; source: string }
  | { type: 'recycle'; id: string; previous: Editor | null }
  | { type: 'confirm'; title: string; body: string; act: () => void }
type Filter = 'all' | 'soon' | 'late' | 'urgent'
const colors = ['#7356e8', '#2386ca', '#1b9b79', '#d58924', '#da5363']
const teamStatus = (t: Task) =>
  statusOf(t) === '进行中'
    ? t.taskType
      ? '进行中'
      : t.group[0] === 'a'
        ? '制作中'
        : '剪辑中'
    : statusOf(t)
const matches = (p: Project, f: Filter) =>
  f === 'all' ||
  (f === 'urgent' && p.stage === 'active' && left(p) <= 7) ||
  (p.stage === 'active' && (f === 'late' ? left(p) < 0 : left(p) >= 0 && left(p) <= 7))
function Chip({ p }: { p: Project }) {
  const n = left(p)
  return p.stage !== 'active' ? (
    <span className={'pill ' + p.stage}>{stages[p.stage]}</span>
  ) : (
    <span className={'pill ' + (n < 0 ? 'late' : n <= 7 ? 'soon' : 'normal')}>
      {n < 0 ? '超期 ' + -n + ' 天' : n === 0 ? '今日截止' : '剩余 ' + n + ' 天'}
    </span>
  )
}
function Avatar({ name, i }: { name: string; i: number }) {
  return (
    <span className="avatar" style={{ color: colors[i % 5], backgroundColor: colors[i % 5] + '19' }}>
      {Array.from(name.replace(/^导演(?=.)/, ''))[0]}
    </span>
  )
}
type Workspace = {
  joined: boolean
  hostId: string
  initial: Page
  sample?: boolean
  alert?: TaskAlert
  launch?: number
}
function WorkspaceRoot() {
  const lan = useLan()
  const [workspace, open] = useState<Workspace>(() => ({
    joined: native && localStorage.getItem('joined-mode') === 'on',
    hostId: localStorage.getItem(scoped('host-id')) || '',
    initial: localStorage.getItem('joined-mode') === 'on' && native ? 'mine' : 'home',
  }))
  const lastLocal = useRef<Page>('home')
  const host = lan.status?.hosts?.find((h) => h.id === workspace.hostId) ?? lan.status?.hosts?.[0]
  function navigate(next: Workspace) {
    localStorage.setItem('joined-mode', next.joined ? 'on' : 'off')
    if (next.hostId) localStorage.setItem(scoped('host-id'), next.hostId)
    open(next)
  }
  const remote = workspace.joined
    ? { id: host?.id || '', name: host?.name || '加入工作室', online: !!lan.status?.online }
    : undefined
  return (
    <App
      key={JSON.stringify([remote?.id, workspace.initial, remote?.online, workspace.launch])}
      target={workspace.alert}
      consume={() => open((prev) => ({ ...prev, alert: undefined }))}
      onTaskAlert={(alert) => {
        if (!workspace.joined && alert.host) lastLocal.current = 'chat'
        navigate({
          joined: !!alert.host,
          hostId: alert.host || workspace.hostId,
          initial: 'chat',
          sample: false,
          alert,
          launch: (workspace.launch || 0) + 1,
        })
      }}
      lan={lan}
      remote={remote}
      initial={workspace.initial}
      sample={workspace.sample}
      join={(hostId, page, from) => {
        if (!workspace.joined) lastLocal.current = from
        navigate({ joined: true, hostId: hostId || workspace.hostId, initial: page })
      }}
      leave={(sample) =>
        navigate({
          joined: false,
          hostId: workspace.hostId,
          initial: sample === undefined ? lastLocal.current : 'home',
          sample,
        })
      }
    />
  )
}
function App({
  target,
  consume,
  onTaskAlert,
  remote,
  lan,
  initial,
  sample,
  join,
  leave,
}: {
  target?: TaskAlert
  consume: () => void
  onTaskAlert: (alert: TaskAlert) => void
  remote?: { id: string; name: string; online: boolean }
  lan: ReturnType<typeof useLan>
  initial: Page
  sample?: boolean
  join: (hostId: string, page: Page, from: Page) => void
  leave: (sample?: boolean) => void
}) {
  const [storageOpen, showStorage] = useState(false)
  const memberMode = !!remote
  const [page, setPage] = useState<Page>(initial),
    [shareByMember, showShare] = useState(false),
    [shareTarget, selectPerson] = useState({ id: '', assignedOnly: false }),
    [chatId, setChat] = useState(target ? TASK_ROOM : ''),
    [localDb, setDb] = useState<DB>(empty),
    [example, setExample] = useState(false),
    [root, setRoot] = useState(''),
    [missing, setMissing] = useState<string[]>([]),
    [ready, setReady] = useState(false),
    [error, setError] = useState('')
  const [busy, setBusy] = useState(false),
    lock = useRef(false),
    [note, notify] = useState(''),
    timer = useRef<number>(0),
    [editor, edit] = useState<Editor | null>(null),
    [menu, setMenu] = useState(''),
    [search, setSearch] = useState(''),
    input = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState<Filter>('all'),
    [group, setGroup] = useState(''),
    [day, setDay] = useState(today),
    [scale, setScale] = useState(1),
    [clip, setClip] = useState<Task | null>(null),
    [drag, setDrag] = useState(false),
    [fold, setFold] = useState(false)
  const [memberFilter, filterMember] = useState('')
  const [clock, setClock] = useState(today)
  const [watch, setWatch] = useState(() => localStorage.getItem(scoped('watch')) === 'on')
  const scroll = useRef<HTMLDivElement>(null)
  const now = clock
  useEffect(() => {
    if (!lan.status?.pending) return
    if (remote) go('invite')
    else join('', 'invite', page)
  }, [lan.status?.pending])
  const shared = useSharedWorkspace(remote?.online ? remote.id : '', !!editor || busy)
  const db = shared.data?.db ?? localDb
  const dispatchDb = shared.data?.roster ? { ...db, ...shared.data.roster } : db
  const can = (pid: string, k: keyof Rights) => !remote || !!shared.data?.rights[pid]?.[k]
  const allowed = remote ? memberPages(db, shared.data?.rights ?? {}, shared.files) : undefined
  const visible = (key: Page) =>
    key === 'chat' || (remote && key === 'directory')
      ? native && !example
      : allowed
        ? allowed.has(key)
        : !['mine', 'invite', 'files'].includes(key) && (key !== 'rights' || native)
  const collaboration =
    native && !example && ['chat', 'directory', 'lan', 'files', 'rights'].includes(page)
  const onlineDevices = lan.status?.peers.filter((p) => p.ip) ?? []
  const personal = page === 'mine' || page === 'files' || page === 'invite'
  useEffect(() => {
    if (remote && (shared.data || shared.error) && !visible(page)) go('home')
  }, [page, shared.data, shared.files, shared.error])
  const scopeKey = JSON.stringify([shared.data?.rights, shared.data?.memberId, shared.data?.mine])
  const [editorScope, setEditorScope] = useState(scopeKey)
  useEffect(() => {
    if (remote) {
      setEditorScope(scopeKey)
      edit(null)
      setClip(null)
    }
  }, [scopeKey])

  function toast(s: string) {
    notify(s)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => notify(''), 4400)
  }
  function go(p: Page, g = '', f: Filter = 'all', d = today()) {
    if (remote && !visible(p)) return
    setPage(p)
    filterMember('')
    setGroup(g)
    setFilter(f)
    setSearch('')
    setMenu('')
    edit(null)
    setDay(d)
    setScale(1)
    scroll.current?.scrollTo(0, 0)
  }
  function apply(v: View, sample = false) {
    setDb(sample ? demo() : validate(v.db))
    setExample(sample)
    setRoot(v.root)
    setMissing(v.missing)
    setReady(true)
    setError('')
  }
  async function start(sample?: boolean) {
    try {
      const v = await io<View>(native ? 'startup' : 'load')
      if (v.warning) toast(v.warning)
      const show =
        sample ??
        (!native &&
          (localStorage.getItem('mode') === 'demo' ||
            (!v.db && localStorage.getItem('mode') !== 'real')))
      apply(v, show)
      if (sample !== undefined) localStorage.setItem('mode', show ? 'demo' : 'real')
      go(target ? 'chat' : 'home')
      setClip(null)
    } catch (e) {
      setError(String(e))
    }
  }
  async function run(fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  function recovered(v: View) {
    apply(v)
    setClip(null)
    setWatch(false)
    localStorage.setItem(scoped('watch'), 'off')
    localStorage.setItem('mode', 'real')
    go('home')
    toast('已恢复备份，原工作室文件保留')
  }
  function commit(
    label: string,
    change: (b: DB) => void,
    real = false,
    op = 'save',
    nextEditor: Editor | null = null,
    afterSave?: () => Promise<void>,
  ) {
    return run(async () => {
      const b = structuredClone(
        remote ? dispatchDb : example && real ? validate((await io<View>('load')).db) : db,
      )
      change(b)
      assertAssignments(b)
      const changes = example && real ? [] : taskChanges(db, b)
      const projectEdit = editor?.type === 'project'
      const alerts = projectEdit
        ? [
            ...new Set(
              b.tasks
                .filter(
                  (t) =>
                    t.pid === editor.p.id &&
                    (changes.some((c) => c.after.id === t.id) || !db.tasks.some((v) => v.id === t.id)),
                )
                .flatMap((t) => conflicts(b, t)),
            ),
          ]
        : []
      async function finish() {
        let warning = ''
        b.logs.unshift({
          time: new Date().toLocaleString('zh-CN', { hour12: false }),
          text: label,
          changes: changes.length && !label.startsWith('撤销改派') ? changes : undefined,
        })
        b.logs = b.logs.slice(0, 1500)
        if (remote) await shared.save(b)
        else if (example && !real) setDb(b)
        else {
          const v = await io<View | null>(op, b)
          if (!v) return
          apply(v)
          warning = v.warning || ''
          localStorage.setItem('mode', 'real')
          if (example) go('home')
          else if (editor?.type === 'import') go('home')
        }
        edit(nextEditor)
        if (afterSave && !example && !remote) {
          try {
            await afterSave()
          } catch (err) {
            warning = '成员已保存，设备未关联。请在成员列表重试。' + String(err)
          }
        }
        if (
          clip &&
          (b.projects.some((p) => p.id === clip.pid && p.deletedAt) ||
            participants(clip).some(
              (id) => !b.members.some((m) => m.id === id && m.group === clip.group),
            ))
        )
          setClip(null)
        setMenu('')
        toast(warning || label + (example && !real ? ' · 示例中暂存' : ''))
      }
      if (projectEdit && (changes.length > 1 || alerts.length)) {
        edit({ type: 'preview', previous: editor, changes, alerts, act: () => run(finish) })
      } else await finish()
    })
  }
  const picker = useRef<HTMLInputElement>(null)
  function importLedger(file?: File) {
    run(async () => {
      if (!file) {
        const data = await io<{ name: string; bytes: number[] } | null>('ledger')
        if (!data) return
        file = new File([new Uint8Array(data.bytes)], data.name)
      }
      const { readLedger } = await import('./interchange')
      edit({ type: 'import', preview: await readLedger(db, file), source: file.name })
    })
  }
  function importBatch(paths?: string[], refresh = false, auto = false) {
    return run(async () => {
      if (refresh && example) {
        toast('示例工作室没有关联磁盘文件')
        return
      }
      const v = await io<View>('load')
      const batch = await io<Batch | null>(refresh ? 'scan' : paths ? 'drop' : 'pick', paths || null)
      if (!batch) return
      const b = validate(v.db)
      const warnings: string[] = [],
        lines: string[] = []
      const codes = new Map(b.projects.filter((p) => p.code).map((p) => [projectCode(p.code), p]))
      const titles = new Set(b.projects.map((p) => p.title))
      const inTrash = new Set(
        b.projects.filter((p) => p.deletedAt).flatMap((p) => p.files.map((f) => f.hash)),
      )
      for (const file of batch.files) {
        if (inTrash.has(file.hash)) {
          warnings.push(file.name + ' 在剧本回收站，请先恢复')
          continue
        }
        if (b.seen.includes(file.hash)) continue
        const i = identify(file.name, b)
        const old = codes.get(i.code)
        if (old?.deletedAt) {
          warnings.push(i.code + ' 在剧本回收站，请先恢复后再导入')
          continue
        }
        if (!i.code) warnings.push(file.name + ' 缺少编号')
        if (!i.date && !i.english) warnings.push(file.name + ' 无有效日期，新项目暂用今天')
        if (!old && titles.has(i.title)) warnings.push(i.title + ' 与其他项目同名，将单独新增')
        if (old && old.title !== i.title)
          warnings.push(file.name + ' 编号与《' + old.title + '》相同，将合并')
        if (old && !i.english && i.date && i.date !== old.start)
          warnings.push(file.name + ' 文件日期与现有起算日不同，手动锁定优先，其次按翻译稿日期')
        lines.push(
          [i.code, i.title, i.english ? '英文版' : '', i.date, old ? '合并' : '新增']
            .filter(Boolean)
            .join(' · '),
        )
        titles.add(i.title)
        if (i.code && !old) codes.set(i.code, { ...blank(), ...i, start: i.date })
      }
      const r = importFiles(b, batch.files)
      if (!r.count) {
        if (refresh) apply(v)
        if (auto) return
        if (warnings.length) return toast(warnings[0])
        toast(
          refresh
            ? '已刷新 · 缺失文件 ' + v.missing.length + ' 个'
            : batch.files.length
              ? '文件内容已在管理库中'
              : '请选择剧本文档，支持 Word、PDF、TXT 等',
        )
        return
      }
      const summary =
        '导入 ' +
        r.count +
        ' 份 · 自动分配 ' +
        r.assigned +
        ' 部 · 合并 ' +
        r.merged +
        ' 份' +
        (batch.skipped || batch.files.length > r.count
          ? ' · 跳过 ' + (batch.skipped + batch.files.length - r.count) + ' 份'
          : '')
      if (!auto) {
        edit({
          type: 'import',
          source: '剧本文档',
          preview: { db: b, lines, warnings, summary, changed: true },
        })
        return
      }
      b.logs.unshift({ time: new Date().toLocaleString('zh-CN'), text: summary })
      b.logs = b.logs.slice(0, 1500)
      const result = await io<View>('save', b)
      apply(result)
      localStorage.setItem('mode', 'real')
      toast(result.warning || summary)
    })
  }
  const chatPage = useRef(false)
  chatPage.current = page === 'chat'
  const lanPage = useRef(false)
  lanPage.current = collaboration || memberMode
  const synced = useRef(0)
  useEffect(() => {
    const changes = lan.status?.changes
    if (!changes || synced.current === changes || !ready || example || busy || editor || lock.current)
      return
    let cancelled = false
    io<View>('load')
      .then((v) => {
        if (cancelled || lock.current) return
        synced.current = changes
        if (v.db && v.db.rev > db.rev) {
          apply(v)
          toast('协作成员已更新项目或任务')
        }
      })
      .catch((e) => {
        if (!cancelled) toast(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [lan.status?.changes, ready, example, busy, editor, db.rev])
  const importRef = useRef(importBatch)
  importRef.current = importBatch
  useEffect(() => {
    if (!remote)
      start(sample).then(() => {
        if (!target && initial !== 'home' && initial !== 'invite' && initial !== 'mine') go(initial)
      })
    const interval = window.setInterval(() => setClock(today()), 30000)
    const routeChatDrag = chatDragRouter()
    const off = native
      ? getCurrentWebview().onDragDropEvent(({ payload: e }) => {
          if (
            document.querySelector('dialog.storageDialog[open]') ||
            routeChatDrag(e, chatPage.current)
          ) {
            setDrag(false)
            return
          }
          if (e.type === 'drop') {
            setDrag(false)
            if (lanPage.current) window.dispatchEvent(new CustomEvent('lan-drop', { detail: e.paths }))
            else importRef.current(e.paths)
          } else setDrag(e.type !== 'leave')
        })
      : null
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('dialog[open]')) return
        edit(null)
        setMenu('')
        setSearch('')
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        if (input.current) input.current.focus()
        else scroll.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus()
      }
    }
    document.addEventListener('keydown', key)
    return () => {
      off?.then((fn) => fn())
      clearInterval(interval)
      document.removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => {
    if (!ready || !native || !watch || example || editor || memberMode) return
    let last = '',
      consumed = '',
      stopped = false,
      reading = false
    const check = async () => {
      if (lock.current || reading) return
      reading = true
      try {
        const token = await io<string>('inbox_token')
        if (!stopped && !lock.current && token && token === last && token !== consumed) {
          consumed = token
          await importRef.current(undefined, true, true)
        }
        last = token
      } catch {
        if (!stopped) {
          toast('收件目录暂不可用，请检查后手动刷新')
          window.clearInterval(id)
        }
      } finally {
        reading = false
      }
    }
    const id = window.setInterval(check, 5000)
    return () => {
      stopped = true
      window.clearInterval(id)
    }
  }, [ready, watch, example, root, editor, memberMode])
  const recycled = db.projects
    .filter((p) => p.deletedAt)
    .sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!))
  const all = db.projects.filter((p) => !p.deletedAt)
  const inStage = (s: Stage) => all.filter((p) => p.stage === s)
  const active = inStage('active').sort((a, b) => a.start.localeCompare(b.start)),
    pool = inStage('pool'),
    urgent = active.filter((p) => left(p) <= 7),
    late = active.filter((p) => left(p) < 0)
  const find = (id: string) => all.find((p) => p.id === id)!
  const get = (b: DB, id: string) => b.projects.find((x) => x.id === id)!
  const dirs = groups(db, 'd')
  const gn = (id: string) => groupName(db, id)
  const department = page === 'a' || page === 'e'
  const available = department ? calendarGroups(db, page) : dirs
  const selected = available.some((g) => g.id === group)
    ? group
    : department
      ? (available[0]?.id ?? '')
      : ''
  const groupColors = new Map(db.groups.map((g, i) => [g.id, i % colors.length]))
  const directorName = (p: Project) => p.formerDirector || gn(p.dir)
  const tasks = (p: Project) => db.tasks.filter((t) => t.pid === p.id)
  const assignable = active.filter((p) => can(p.id, 'assign'))
  const workGroups = dispatchDb.groups.filter((g) => /^[ae]/.test(g.id))
  const workPids = new Set(all.filter((p) => p.stage !== 'discard').map((p) => p.id))
  const pendingCount = !remote
    ? db.tasks.filter((t) => pendingReview(t) && workPids.has(t.pid)).length
    : 0
  const maySubmit = (t: Task) =>
    !t.done &&
    !pendingReview(t) &&
    find(t.pid)?.stage === 'active' &&
    (!remote || !!(shared.data?.mine.includes(t.id) && can(t.pid, 'report')))
  const deliverTask = (t: Task) =>
    edit({
      type: 'deliverTask',
      t,
      text: t.submission?.text || '',
      location: t.submission?.location || '',
      attach: false,
    })
  const inspectTask = (t: Task) => edit({ type: 'task', t: { ...t } })
  const messageCount = (lan.status?.unread || 0) + (lan.status?.taskInbox?.unread || 0)
  function openAlert(item: TaskAlert) {
    if (item.host && !lan.status?.online) return toast('请先上线，再打开协作任务')
    if (item.host && !lan.status?.hosts?.some((h) => h.id === item.host))
      return toast('未找到该工作室，请确认项目授权')
    onTaskAlert(item)
  }
  // A notification is a pointer, never a source of task data or permissions.
  // Remount into the addressed studio and wait for a fresh, scoped snapshot.
  useEffect(() => {
    if (!target) return
    const fail = (message: string) => {
      consume()
      toast(message)
    }
    if (page !== 'chat' || chatId !== TASK_ROOM) {
      consume()
      return
    }
    if (target.host !== (remote?.id || '')) return fail('工作室已变更，请重新打开通知')
    if (remote) {
      if (!remote.online || shared.error) return fail(shared.error || '主机离线，请稍后重试')
      if (!shared.data || editorScope !== scopeKey) return
    } else {
      if (error) return fail(error)
      if (!ready) return
    }
    const t = db.tasks.find((row) => row.pid === target.pid && row.id === target.task)
    const p = find(target.pid)
    if (
      !t ||
      !p ||
      p.stage === 'discard' ||
      (remote && !shared.data?.mine.includes(t.id) && !(target.comment && can(t.pid, 'team')))
    )
      return fail('任务已移除、转交或不再有访问权限')
    consume()
    edit({ type: 'task', t: { ...t }, alert: target })
    if (target.unread && !target.comment)
      void command('chat_task_read', { seq: target.seq })
        .then(lan.refresh)
        .catch(() => toast('任务已打开，未能保存已读状态'))
  }, [
    target,
    ready,
    error,
    shared.data,
    shared.error,
    editorScope,
    scopeKey,
    remote?.online,
    page,
    chatId,
  ])
  function assignTask(pid: string) {
    const p = pid ? assignable.find((x) => x.id === pid) : assignable[0]
    if (!p) return toast('请选择可派单的制作中项目，剧本池中的项目请先分配导演')
    if (!workGroups.length) return toast('请先在工作室设置中添加资产组或剪辑组')
    const group = workGroups[0].id
    edit({
      type: 'task',
      newStep: true,
      create: true,
      t: newTask(p.id, group, catalog(dispatchDb)[0] || ''),
    })
  }
  const delivered = all.filter((p) => ['film', 'done'].includes(p.stage))
  const films = delivered.filter((p) => !p.hidden)
  const query = search.toLowerCase().trim()
  const results = query
    ? (page === 'recycled' ? recycled : all).filter((p) =>
        [
          p.code,
          p.title,
          p.writer,
          p.chief,
          p.notes,
          directorName(p),
          ...tasks(p)
            .filter((t) => t.group !== 's')
            .map(
              (t) =>
                gn(t.group) + ' ' + ownerName(db, t) + ' ' + helperNames(db, t) + ' ' + scopeLabel(t),
            ),
          ...p.files.map((f) => f.name),
        ]
          .join(' ')
          .toLowerCase()
          .includes(query),
      )
    : []
  const openProject = (p: Project) => {
    setMenu('')
    edit({ type: 'project', p: structuredClone(p) })
  }
  const create = () => {
    setMenu('')
    edit({ type: 'project', p: blank(), isNew: true, real: true })
  }
  const confirm = (title: string, body: string, act: () => void) =>
    edit({ type: 'confirm', title, body, act })
  const update = (p: Project, label: string, fn: (b: DB, q: Project) => void) =>
    commit(label + ' · ' + p.title, (b) => fn(b, get(b, p.id)))

  const exportExcel = () =>
    run(async () => {
      const { excelBytes } = await import('./excel')
      const bytes = await excelBytes(remote ? await shared.exportDb() : db)
      if (await io('xlsx', Array.from(bytes))) toast('已导出 Excel 工作簿')
    })
  const exportData = () =>
    run(async () => {
      if (await io('csv', csv(db))) toast('已导出 CSV')
    })
  function nav(key: Page) {
    if (!visible(key)) return null
    const I = icons[key]
    return (
      <button
        key={key}
        className={'nav ' + (!query && page === key ? 'current' : '')}
        title={pages[key]}
        onClick={() => {
          if (key === 'rights') {
            showShare(false)
            selectPerson({ id: '', assignedOnly: false })
          }
          go(key)
        }}
      >
        <I />
        {!fold && (
          <>
            {pages[key]}
            {key === 'work' && pendingCount > 0 && <small>{pendingCount}</small>}
            {key === 'chat' && messageCount > 0 && <small>{messageCount}</small>}
            {key === 'lan' && lan.status?.online && (
              <span
                className="lanDot on"
                aria-hidden="true"
                title="在线"
                style={{ marginLeft: 'auto' }}
              />
            )}
            {key === 'pool' && pool.length > 0 ? <small>{pool.length}</small> : null}
          </>
        )}
      </button>
    )
  }
  function person(id: string) {
    return (
      <span className="person">
        {id && <Avatar name={gn(id)} i={groupColors.get(id) ?? 0} />}
        <span title={gn(id)}>{gn(id)}</span>
      </span>
    )
  }
  function seg() {
    return (
      <div className="seg">
        {filter === 'urgent' && <button className="on">临期与超期 {urgent.length}</button>}
        {(['all', 'soon', 'late'] as Filter[]).map((k, i) => (
          <button className={filter === k ? 'on' : ''} key={k} onClick={() => setFilter(k)}>
            {['全部', '临期', '超期'][i]}{' '}
            <em>{[active.length, urgent.length - late.length, late.length][i]}</em>
          </button>
        ))}
      </div>
    )
  }
  function noData(label = '暂无项目') {
    return (
      <div className="empty">
        <Files size={30} />
        <b>{label}</b>
        {!remote && !query && filter === 'all' && (
          <button className="btn" onClick={create}>
            <Plus />
            新建项目
          </button>
        )}
      </div>
    )
  }
  function table(items: Project[], compact = false) {
    const isPool = page === 'pool' && !query,
      isDone = page === 'done' && !query
    return !items.length ? (
      noData(query ? '没有找到相关项目' : '暂无符合条件的项目')
    ) : (
      <div className="tableWrap">
        <table>
          <thead>
            <tr>
              <th>剧目名称</th>
              {!compact && <th>编号</th>}
              <th>{isPool ? '主编' : '导演'}</th>
              {!compact && <th>编剧</th>}
              <th>集数</th>
              {!compact && <th>起算日</th>}
              <th>{isPool ? '文件' : isDone ? '交片日期' : '截止日期'}</th>
              <th>{compact ? '剩余时间' : '状态'}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id} onClick={() => openProject(p)}>
                <td>
                  <div className="titleCell">
                    <Poster n={p.art} />
                    <div>
                      <strong>
                        {p.title}
                        {p.files.some(isEnglish) && (
                          <span className="enBadge">英文版 {p.files.filter(isEnglish).length}</span>
                        )}
                      </strong>
                      {p.files.some((f) => missing.includes(f.id)) ? (
                        <small className="red">文件丢失</small>
                      ) : compact ? (
                        <small>{p.code || '未编号'}</small>
                      ) : (
                        <small>
                          {p.files.some((f) => !isEnglish(f) && f.translation)
                            ? '含翻译本'
                            : tasks(p)
                                .filter((t) => t.group !== 's')
                                .map(
                                  (t) =>
                                    gn(t.group) +
                                    ' ' +
                                    ownerName(db, t) +
                                    ' ' +
                                    helperNames(db, t) +
                                    ' ' +
                                    scopeLabel(t),
                                )
                                .join(' · ')}
                        </small>
                      )}
                    </div>
                  </div>
                </td>
                {!compact && <td>{p.code || '—'}</td>}
                <td>{isPool ? p.chief || '—' : p.formerDirector || person(p.dir)}</td>
                {!compact && <td>{p.writer || '—'}</td>}
                <td>{p.episodes} 集</td>
                {!compact && <td>{p.start}</td>}
                <td>
                  {isPool
                    ? remote
                      ? '未共享'
                      : p.files.length + ' 份'
                    : isDone
                      ? p.film
                      : ['pool', 'discard'].includes(p.stage)
                        ? '—'
                        : compact
                          ? fmt(due(p))
                          : due(p)}
                </td>
                <td>
                  <Chip p={p} />
                </td>
                <td>
                  {!remote && p.stage === 'pool' && !compact && (
                    <button
                      type="button"
                      className="danger poolRemove"
                      title={'删除《' + p.title + '》'}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        edit({ type: 'recycle', id: p.id, previous: null })
                      }}
                    >
                      <Trash2 />
                      删除
                    </button>
                  )}
                  <button title="项目详情" className="icon">
                    <ChevronRight />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  function dates(small = false) {
    return (
      <div className="dates">
        <button
          className="icon"
          title="上一期"
          onClick={() => setDay(scale === 0 && !small ? add(day, -7) : jump(day, -1))}
        >
          <ChevronLeft />
        </button>
        <b>
          {date(day).getFullYear()} 年 {date(day).getMonth() + 1} 月
        </b>
        <button
          className="icon"
          title="下一期"
          onClick={() => setDay(scale === 0 && !small ? add(day, 7) : jump(day, 1))}
        >
          <ChevronRight />
        </button>
      </div>
    )
  }
  function dashboard() {
    const workload = new Map<string, { count: number; episodes: number }>()
    let peak = 1
    for (const p of active) {
      const row = workload.get(p.dir) ?? { count: 0, episodes: 0 }
      row.count++
      row.episodes += p.episodes
      peak = Math.max(peak, row.count)
      workload.set(p.dir, row)
    }
    const kpis: [string, number, string, Page, Filter][] = [
      ['待分配剧本', pool.length, '部', 'pool', 'all'],
      ['正在制作', active.length, '部', 'active', 'all'],
      ['临期与超期', urgent.length, '部', 'active', 'soon'],
      [
        '本月交片',
        delivered.filter((p) => p.film.slice(0, 7) === now.slice(0, 7)).length,
        '部',
        'film',
        'all',
      ],
    ]
    const filtered = active.filter((p) => matches(p, filter))
    const upcoming = [
      ...active.map((p) => ({ p, d: due(p), label: '制作截止' })),
      ...films.map((p) => ({ p, d: p.film, label: '已交片' })),
    ].filter((x) => x.d === day)
    return (
      <>
        <div className="heading">
          <h1>制作总览</h1>
          <span>
            <CalendarDays />
            {now.replace('-', ' 年 ').replace('-', ' 月 ')} 日　星期
            {weekDays[(date(now).getDay() + 6) % 7]}
          </span>
        </div>
        <div className="kpis">
          {kpis.map(([title, n, unit, key, f], i) => (
            <button
              key={key + i}
              className={'kpi k' + i}
              disabled={!visible(key)}
              onClick={() => go(key, '', i === 2 ? 'urgent' : f)}
            >
              <span>{title}</span>
              <div>
                <b>{n}</b> {unit}
              </div>
              <Art i={i} />
            </button>
          ))}
        </div>
        <div className="cols">
          <section className="card production">
            <div className="bar">
              <h2>制作进度</h2>
              {seg()}
            </div>
            {table(filtered.slice(0, 5), true)}
            <button
              disabled={!visible('active')}
              className="more"
              onClick={() => go('active', '', filter)}
            >
              查看全部制作项目 <ArrowRight />
            </button>
          </section>
          <section className="card mini">
            <div className="bar">
              <h2>制作日历</h2>
              <button
                disabled={!visible('plan')}
                title="打开制作排期"
                className="icon"
                onClick={() => go('plan', '', 'all', day)}
              >
                <ArrowUpRight />
              </button>
            </div>
            <div className="minihead">
              {dates(true)}
              <button className="lite" onClick={() => setDay(now)}>
                今天
              </button>
            </div>
            <div className="month">
              {weekDays.map((w) => (
                <label key={w}>{w}</label>
              ))}
              {monthDays(day).map((d) => (
                <button
                  key={d}
                  onClick={() => setDay(d)}
                  className={
                    (day === d ? 'selected ' : '') +
                    (d === now ? 'today ' : '') +
                    (first(day) !== first(d) ? 'out' : '')
                  }
                >
                  <span>{+d.slice(-2)}</span>
                  <div>
                    {active.some((p) => due(p) === d) && <i />}
                    {films.some((p) => p.film === d) && <i className="green" />}
                  </div>
                </button>
              ))}
            </div>
            <div className="legend">
              <i />
              制作截止
              <i className="green" />
              已交片
            </div>
            <div className="events">
              <b>{fmt(day)} 日程</b>
              {upcoming.length ? (
                upcoming.map(({ p, label }) => (
                  <button key={p.id} onClick={() => openProject(p)}>
                    {p.title}
                    <small>{label}</small>
                  </button>
                ))
              ) : (
                <span>当天暂无日程</span>
              )}
            </div>
          </section>
        </div>
        <section className="card load">
          <div className="bar">
            <h2>导演工作量</h2>
            <button disabled={!visible('plan')} className="link" onClick={() => go('plan')}>
              查看排期 <ArrowRight />
            </button>
          </div>
          {!dirs.length && <div className="group-empty">{newGroupButton('d')}</div>}
          <div className="workload">
            {dirs.map((g) => {
              const { count, episodes } = workload.get(g.id) ?? { count: 0, episodes: 0 }
              return (
                <button key={g.id} disabled={!visible('active')} onClick={() => go('active', g.id)}>
                  {person(g.id)}
                  <b>{count} 部</b>
                  <div>
                    <div
                      style={{
                        width: (100 * count) / peak + '%',
                        background: colors[groupColors.get(g.id) ?? 0],
                      }}
                    />
                  </div>
                  <small>共 {episodes} 集</small>
                </button>
              )
            })}
          </div>
        </section>
      </>
    )
  }
  function newGroupButton(k: GroupKind) {
    if (remote) return null
    return (
      <button className="btn add-group" onClick={() => edit({ type: 'add', kind: k, name: '' })}>
        <Plus />
        添加{groupLabels[k]}
      </button>
    )
  }
  async function startChat(id: string) {
    try {
      const room = await command<string>('chat_create', { ids: [id], title: '' })
      setChat(room)
      go('chat')
    } catch (err) {
      toast(String(err))
    }
  }
  const realLan = native && !example && !remote
  const candidates = availableDevices(db, realLan ? (lan.status?.peers ?? []) : [])
  const teams = db.groups.filter((g) => /^[ae]/.test(g.id))
  function addPerson(device = '') {
    if (!teams.length) {
      go('settings')
      toast('请先添加资产组或剪辑组')
      return
    }
    edit({ type: 'members', name: '', device, group: teams[0].id, chooseGroup: true })
  }
  async function linkDevice(id: string, member: string) {
    await command('link_member', { id, member })
    await lan.refresh()
  }
  function managePeople(id: string) {
    return (
      <button
        className="btn manage-people"
        title={'管理成员 ' + gn(id)}
        onClick={() => edit({ type: 'members', group: id, name: '' })}
      >
        <UserRoundPlus />
        管理成员（{roster(db, id).length}）
      </button>
    )
  }
  function groupTabs(k: GroupKind) {
    return (
      <div className="tabs">
        {k === 'd' && (
          <button className={!selected ? 'on' : ''} onClick={() => setGroup('')}>
            全部导演
          </button>
        )}
        {calendarGroups(db, k).map((g) => (
          <button
            key={g.id}
            className={selected === g.id ? 'on' : ''}
            onClick={() => {
              setGroup(g.id)
              filterMember('')
            }}
          >
            {g.name}
          </button>
        ))}
        {newGroupButton(k)}
        {!remote && selected && !isPending(selected) && (
          <button
            className="delete-active"
            title={'删除' + gn(selected)}
            onClick={() => edit({ type: 'remove', id: selected, target: '' })}
          >
            <Trash2 />
            删除{groupLabels[k]}
          </button>
        )}
      </div>
    )
  }
  function listPage() {
    if (page === 'recycled') {
      const rows = query ? results : recycled
      return (
        <>
          <div className="heading">
            <h1>
              剧本回收站 <small>{rows.length} 部</small>
            </h1>
            <button className="btn" onClick={() => go('pool')}>
              返回剧本池
            </button>
          </div>
          <section className="card">
            <p className="recycleHint">
              剧本和任务会一直保留。恢复后回到原来的列表，已有的项目授权重新生效。
            </p>
            {rows.length ? (
              <div className="tableWrap">
                <table>
                  <thead>
                    <tr>
                      <th>剧目名称</th>
                      <th>原位置</th>
                      <th>删除时间</th>
                      <th>文件 / 任务</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <tr key={p.id} className="recycledRow">
                        <td>
                          <div className="titleCell">
                            <Poster n={p.art} />
                            <div>
                              <strong>{p.title}</strong>
                              <small>{p.code || '未编号'}</small>
                            </div>
                          </div>
                        </td>
                        <td>{stages[p.stage]}</td>
                        <td>{new Date(p.deletedAt!).toLocaleString('zh-CN', { hour12: false })}</td>
                        <td>
                          {p.files.length} 份 / {tasks(p).length} 条
                        </td>
                        <td>
                          <button
                            className="lite"
                            disabled={busy}
                            onClick={() =>
                              commit('已恢复到' + stages[p.stage] + ' · ' + p.title, (b) =>
                                recycleProject(b, p.id, true),
                              )
                            }
                          >
                            <ArchiveRestore />
                            恢复到{stages[p.stage]}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">
                <Trash2 />
                <b>{query ? '没有匹配的已删除剧本' : '剧本回收站为空'}</b>
              </div>
            )}
          </section>
        </>
      )
    }
    const items = query
      ? results
      : page === 'active'
        ? active.filter((p) => (!selected || p.dir === selected) && matches(p, filter))
        : inStage(page as Stage)
    return (
      <>
        <div className="heading">
          <h1>
            {query ? '搜索结果' : pages[page]} <small>{items.length} 部</small>
          </h1>
          {!remote && !query && page === 'pool' && (
            <button className="btn poolTrash" onClick={() => go('recycled')}>
              <Trash2 />
              剧本回收站{recycled.length ? ' · ' + recycled.length : ''}
            </button>
          )}
          {!query && page === 'active' ? (
            seg()
          ) : remote ? null : (
            <button className="btn" onClick={create}>
              <Plus />
              新建项目
            </button>
          )}
        </div>
        {!remote && !query && page === 'pool' && (
          <div className="dropzone">
            <div className="bubble">
              <FolderInput />
            </div>
            <div>
              <b>拖入剧本，或点击右侧导入</b>
              <p>按完整编号合并原稿与翻译本。海外AIGC001、国内AIGC001 和 AIGC001 分开建项。</p>
            </div>
            <button className="btn" onClick={() => importBatch()}>
              <Upload />
              选择文件
            </button>
          </div>
        )}
        {!query && page === 'active' && groupTabs('d')}
        <section className="card">{table(items)}</section>
      </>
    )
  }
  function calendar() {
    const plan = page === 'plan',
      film = page === 'film',
      scope = plan ? 's' : film ? 'film' : selected
    const people = roster(db, scope)
    const showing =
      memberFilter === 'none' || people.some((m) => m.id === memberFilter) ? memberFilter : ''
    const accepts = (t: Task) =>
      !department || !showing || (showing === 'none' ? !t.assignee : participants(t).includes(showing))
    const weeks = scale === 0 ? [range(monday(day), 7)] : null
    const grids = weeks || Array.from({ length: scale }, (_, i) => monthDays(jump(day, i)))
    const openMark = (d: string) => {
      const key = (plan ? 's' + selected : scope) + ':' + d,
        m = db.marks[key]
      edit({
        type: 'mark',
        key,
        day: d,
        text: m?.text || '',
        color: m?.color || colors[0],
        actual: film && date(d).getDay() === 0 ? String(db.actual[d] ?? '') : undefined,
      })
    }
    const display = (p: Project) =>
      plan
        ? ['active', 'film', 'done'].includes(p.stage) && (!selected || p.dir === selected)
        : film
          ? films.includes(p)
          : p.stage !== 'discard' && p.stage !== 'pool'
    const paste = (d: string) => {
      if (!clip || clip.group !== scope || !find(clip.pid) || !display(find(clip.pid)))
        return toast('请先在当前组复制项目')
      commit('已粘贴排期', (b) =>
        b.tasks.push({
          ...relocate(clip, d),
          id: uid(),
          done: !remote && !clip.submission && clip.done,
          submission: undefined,
        }),
      )
    }
    const copy = (p: Project, d: string, t?: Task) => {
      setClip(t || { id: uid(), group: scope, pid: p.id, day: d, done: false, notes: '' })
      toast('已复制，在目标日期右键或点击粘贴')
    }
    function shift(d: string, raw: string) {
      if (!raw) return
      const [id, tid] = raw.split(':')
      const p = find(id)
      if (!p || !display(p)) return
      update(p, '调整日期至 ' + d, (b, q) => {
        if (tid) {
          const t = b.tasks.find((t) => t.id === tid && t.group === scope)
          if (t) Object.assign(t, relocate(t, d))
        } else if (film) q.film = d
        else if (plan) q.schedule = d
      })
    }
    function event(p: Project, d: string, t?: Task) {
      const editable =
        can(p.id, film ? 'deliver' : 'assign') && (!remote || film || p.stage === 'active')
      const muted = plan && p.stage !== 'active'
      const del = () => {
        if (t) commit('删除排期副本', (b) => (b.tasks = b.tasks.filter((x) => x.id !== t.id)))
        else if (plan) update(p, '从排期隐藏', (_, q) => (q.schedule = ''))
        else update(p, '从交片日历隐藏', (_, q) => (q.hidden = true))
      }
      return (
        <div
          key={t?.id || p.id}
          draggable={editable}
          className={'entry ' + (muted ? 'muted' : t?.done || film ? 'complete' : '')}
          title={p.title + ' ' + (t && !plan ? ownerName(db, t) + ' · ' : '') + (t?.notes || p.notes)}
          onDragStart={(e) => {
            e.stopPropagation()
            e.dataTransfer.setData('text/plain', p.id + ':' + (t?.id || ''))
          }}
          onContextMenu={(e) => {
            if (editable && !film) {
              e.preventDefault()
              e.stopPropagation()
              copy(p, d, t)
            }
          }}
          onClick={(e) => {
            e.stopPropagation()
            if (t && !plan) edit({ type: 'task', t: { ...t } })
            else openProject(p)
          }}
        >
          <b>{p.title}</b>
          {department && t && scopeLabel(t) && <small>{scopeLabel(t)}</small>}
          <small>
            {plan
              ? directorName(p) + (t ? ' · 副本' : '')
              : film
                ? p.episodes + ' 集'
                : [ownerName(db, t!), helperNames(db, t!), teamStatus(t!)].filter(Boolean).join(' · ')}
          </small>
          {!remote && (plan || film) && (
            <button
              title="从日历移除"
              onClick={(e) => {
                e.stopPropagation()
                confirm(
                  '从日历移除？',
                  film
                    ? '仅隐藏日历条目，仍计入交片统计。可在项目详情恢复。'
                    : '项目记录会保留，可在项目详情重新设置日期。',
                  del,
                )
              }}
            >
              <X />
            </button>
          )}
        </div>
      )
    }
    return (
      <>
        <div className="heading">
          <h1>{pages[page]}</h1>
          <div className="row">
            {film && (
              <button className="btn" onClick={() => setMenu(menu === 'list' ? '' : 'list')}>
                {menu === 'list' ? '日历视图' : '待结项列表'}
              </button>
            )}
            <button className="btn" onClick={() => setDay(now)}>
              今天
            </button>
            {dates()}
            <select aria-label="排期视图" value={scale} onChange={(e) => setScale(+e.target.value)}>
              {(plan ? [0, 1, 2, 3, 6, 12] : [0, 1]).map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? '周视图' : n === 1 ? '月视图' : n + ' 个月'}
                </option>
              ))}
            </select>
          </div>
        </div>
        {!film && groupTabs(page === 'a' || page === 'e' ? page : 'd')}
        {department && selected && !isPending(selected) && (
          <div className="roster-bar">
            <Users />
            <b>{gn(selected)}</b>
            <select
              aria-label="按负责人筛选"
              value={showing}
              onChange={(v) => filterMember(v.target.value)}
            >
              <option value="">全部负责人</option>
              <option value="none">未指定成员</option>
              {people.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            {!remote && !people.length && <small>添加成员后即可派单到人</small>}
            {people.length > 0 && (
              <button
                className="btn"
                onClick={() =>
                  edit({
                    type: 'week',
                    group: selected,
                    day: first(day) === first(today()) ? today() : day,
                  })
                }
              >
                每周负荷
              </button>
            )}
            {!remote && managePeople(selected)}
          </div>
        )}
        {department && !selected ? (
          <section className="card empty">
            <Users />
            {remote ? '当前授权范围内暂无相关排期' : '尚未添加' + pages[page] + '，请先添加分组。'}
          </section>
        ) : film && menu === 'list' ? (
          <section className="card">{table(inStage('film'))}</section>
        ) : (
          <>
            <p className="hint">
              {remote
                ? '仅统计已授权的项目。获准排期或交付后可拖动对应条目。'
                : plan
                  ? '拖动调整展示日期，起算日保持不变。灰色表示已交片。右键复制或粘贴。'
                  : film
                    ? '拖动调整交片日，点击周日登记实际集数。已结项剧目也计入统计。'
                    : '点击任务可拆分集数、设置工时和协作成员。右键复制或粘贴。'}
              {!remote && ' 点击空白日期添加标注。'}
            </p>
            {grids.map((cells, i) => (
              <section key={i} className={'card calendar ' + (scale > 1 ? 'dense' : '')}>
                {scale > 1 && <h2>{jump(day, i).slice(0, 7)}</h2>}
                <div className="calgrid">
                  {weekDays.map((w) => (
                    <label key={w}>周{w}</label>
                  ))}
                  {cells.map((d) => {
                    const mark = db.marks[(plan ? 's' + selected : scope) + ':' + d],
                      out = scale > 0 && first(d) !== jump(day, i)
                    const canPaste = !film && clip?.group === scope
                    return (
                      <div
                        key={d}
                        className={'cell ' + (out ? 'out ' : '') + (now === d ? 'today' : '')}
                        onClick={() => !remote && openMark(d)}
                        onContextMenu={(e) => {
                          if (canPaste) {
                            e.preventDefault()
                            paste(d)
                          }
                        }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault()
                          shift(d, e.dataTransfer.getData('text/plain'))
                        }}
                      >
                        <div className="day">
                          <b>{scale === 0 ? fmt(d) : +d.slice(-2)}</b>
                          {canPaste && (
                            <button
                              title="粘贴"
                              onClick={(e) => {
                                e.stopPropagation()
                                paste(d)
                              }}
                            >
                              <ClipboardPaste />
                            </button>
                          )}
                        </div>
                        {mark && (
                          <div
                            className="mark"
                            style={{ color: mark.color, background: mark.color + '16' }}
                          >
                            {mark.text || '●'}
                          </div>
                        )}
                        {(plan || film) &&
                          all
                            .filter((p) => display(p) && (plan ? p.schedule : p.film) === d)
                            .map((p) => event(p, d))}
                        {!film &&
                          db.tasks
                            .filter(
                              (t) =>
                                t.group === scope &&
                                accepts(t) &&
                                t.day <= d &&
                                (t.end || t.day) >= d &&
                                find(t.pid) &&
                                display(find(t.pid)),
                            )
                            .map((t) => event(find(t.pid), d, t))}
                        {film && date(d).getDay() === 0 && (
                          <small className="weekly">
                            提交 {weekTotal(db, d)} 集{!remote && ' · 实际 ' + (db.actual[d] ?? '—')}
                          </small>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </>
        )}
      </>
    )
  }
  function tools() {
    if (page === 'logs')
      return (
        <>
          <div className="heading">
            <h1>操作日志</h1>
          </div>
          <section className="card">
            {db.logs.length
              ? db.logs.map((l, i) => (
                  <div className="setting" key={i}>
                    <Clock3 />
                    <small>{l.time}</small>
                    <div className="history-line">
                      {l.text}
                      {!!l.changes?.length && (
                        <details>
                          <summary>查看 {l.changes.length} 条改派记录</summary>
                          {l.changes.map((c) => (
                            <p key={c.after.id}>{c.description}</p>
                          ))}
                        </details>
                      )}
                    </div>
                    {l.changes?.length ? (
                      canUndo(db, l) ? (
                        <button
                          className="btn"
                          onClick={() => commit('撤销改派 · ' + l.text, (b) => undoDispatch(b, i))}
                        >
                          撤销改派
                        </button>
                      ) : (
                        <small>{l.undone ? '已撤销' : '任务或名单已变更'}</small>
                      )
                    ) : null}
                  </div>
                ))
              : noData('还没有操作记录')}
          </section>
        </>
      )
    if (page === 'settings')
      return (
        <>
          <div className="heading">
            <h1>工作室设置</h1>
          </div>
          <p className="hint">点击「管理成员」维护各组名单。派单时可直接指定组内负责人。</p>
          {(['d', 'a', 'e'] as const).map((k) => {
            const entries = calendarGroups(db, k)
            const count = groups(db, k).length
            return (
              <section className="card group-card" key={k}>
                <div className="bar">
                  <h2>
                    {groupLabels[k]} <small>{count}</small>
                  </h2>
                  {newGroupButton(k)}
                  {!remote && selected && !isPending(selected) && (
                    <button
                      className="delete-active"
                      title={'删除' + gn(selected)}
                      onClick={() => edit({ type: 'remove', id: selected, target: '' })}
                    >
                      <Trash2 />
                      删除{groupLabels[k]}
                    </button>
                  )}
                </div>
                {!count && <p className="group-empty">尚未添加{groupLabels[k]}，点击右上方按钮添加。</p>}
                {entries.map((g) => {
                  const pending = isPending(g.id)
                  return (
                    <div className="setting" key={g.id}>
                      {person(g.id)}
                      <span className="aliases">
                        {pending
                          ? '保留原任务和标注，可整体转交'
                          : g.aliases.length
                            ? '曾用名　' + g.aliases.join('、')
                            : ''}
                      </span>
                      {!pending && k !== 'd' && managePeople(g.id)}
                      {pending ? (
                        count > 0 && (
                          <button
                            className="btn"
                            onClick={() => edit({ type: 'remove', id: g.id, target: '' })}
                          >
                            转交待分配任务
                          </button>
                        )
                      ) : (
                        <>
                          <button
                            className="btn"
                            onClick={() => edit({ type: 'rename', id: g.id, name: g.name })}
                          >
                            <PenLine />
                            修改名称
                          </button>
                          <button
                            className="danger remove"
                            title={'删除' + g.name}
                            onClick={() => edit({ type: 'remove', id: g.id, target: '' })}
                          >
                            <Trash2 />
                            删除
                          </button>
                        </>
                      )}
                    </div>
                  )
                })}
              </section>
            )
          })}
        </>
      )
    function row(I: LucideIcon, title: string, desc: string, action: string, fn: () => void) {
      return (
        <div className="setting">
          <I />
          <div>
            <b>{title}</b>
            <p>{desc}</p>
          </div>
          <button className="btn" onClick={fn}>
            {action}
          </button>
        </div>
      )
    }
    return (
      <>
        <div className="heading">
          <h1>数据管理</h1>
        </div>
        {native && (
          <section className="card">
            {row(
              HardDrive,
              '本机存储',
              '更换客户端数据目录，查看所有本机工作室的空间占用和清理临时文件。',
              '管理存储',
              () => showStorage(true),
            )}
          </section>
        )}
        {example && (
          <section className="card">
            {row(
              HardDrive,
              '正在浏览示例工作室',
              '示例修改仅在本次浏览有效。切换后即可管理本地文件。',
              '进入正式工作区',
              () => start(false),
            )}
          </section>
        )}
        <section className="card">
          {row(
            FileSpreadsheet,
            '导出 Excel 工作簿',
            '包含项目清单、任务明细、成员分工和周交片，可按列筛选。',
            '导出 Excel',
            exportExcel,
          )}
          {row(
            Download,
            '导出项目清单',
            '导出当前工作室的所有剧目、分工、起算日、交片日和备注。',
            '导出 CSV',
            exportData,
          )}
          {!example && (
            <>
              <input
                ref={picker}
                type="file"
                hidden
                accept=".xlsx,.json"
                aria-label="选择导入清单"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) importLedger(f)
                }}
              />
              {row(
                Upload,
                '导入 Excel 或原版记录',
                '使用导出的 .xlsx 作为模板，或选择原版 1.17 的 state.json。预览后新增，保留现有项目。',
                '导入清单',
                () => (native ? importLedger() : picker.current?.click()),
              )}
              {native && (
                <div className="setting">
                  <Database />
                  <div>
                    <b>本地数据库 · SQLite</b>
                    <p>正式数据自动保存。交接时请使用完整备份，包含成员、任务和关联文件。</p>
                  </div>
                </div>
              )}
              {row(FolderOpen, '剧本管理目录', root, '打开目录', () =>
                run(async () => {
                  await io('open', 'root')
                }),
              )}
              {row(
                FolderInput,
                '剧本池收件目录',
                '将文档放在此目录顶层后点刷新。按文件内容去重，原件保留。',
                '打开剧本池',
                () =>
                  run(async () => {
                    await io('open', 'inbox')
                  }),
              )}
              {row(
                CalendarClock,
                '自动接收剧本',
                '每 5 秒检查剧本池顶层，文件列表连续两次稳定后自动导入。',
                watch ? '关闭自动接收' : '开启自动接收',
                () => {
                  localStorage.setItem(scoped('watch'), watch ? 'off' : 'on')
                  setWatch(!watch)
                },
              )}
              {row(
                RefreshCw,
                '更换管理目录',
                '在所选位置新建子目录，复制已关联剧本。原目录保留。',
                '选择位置',
                () => commit('更换管理目录', () => {}, false, 'root'),
              )}
              {row(
                Database,
                '完整备份',
                '包含项目、已关联文件和当前任务交付附件。自动快照不重复复制交付附件。',
                '创建备份',
                () =>
                  run(async () => {
                    const dest = await io('backup')
                    if (dest) toast('备份已保存到 ' + dest)
                  }),
              )}
            </>
          )}
        </section>
        {!example && <Recovery done={recovered} />}
      </>
    )
  }
  function dialog(e: Editor) {
    function modal(
      title: string,
      children: ReactNode,
      submit: () => void,
      button = '保存',
      wide = false,
      extra?: ReactNode,
    ) {
      const talk =
        native &&
        !example &&
        ((e.type === 'task' && !e.newStep) || e.type === 'reviewTask' || e.type === 'deliverTask') &&
        e.t.group !== 's'
          ? e.t
          : undefined
      return (
        <div
          className={talk ? 'shade withDiscussion' : 'shade'}
          onMouseDown={(ev) => {
            if (ev.target === ev.currentTarget) edit(null)
          }}
        >
          <form
            role="dialog"
            aria-label={title}
            className={'modal ' + (wide ? 'wide' : '')}
            onSubmit={(ev) => {
              ev.preventDefault()
              if (button) submit()
            }}
          >
            <div className="bar">
              <h2>{title}</h2>
              <button className="icon" type="button" onClick={() => edit(null)}>
                <X />
              </button>
            </div>
            <div className="body">
              {shared.conflict && (
                <p className="notice red">项目已更新，请保留修改内容，关闭后重新编辑。</p>
              )}
              {children}
            </div>
            <footer>
              {extra}
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn"
                onClick={() => edit(e.type === 'preview' || e.type === 'recycle' ? e.previous : null)}
              >
                {e.type === 'preview'
                  ? '返回修改'
                  : (e.type === 'members' && !e.id) || e.type === 'week'
                    ? '关闭'
                    : '取消'}
              </button>
              {button && (
                <button
                  className={e.type === 'recycle' ? 'btn confirmRemoval' : 'btn primary'}
                  disabled={busy}
                >
                  {button}
                </button>
              )}
            </footer>
          </form>
          {talk && (
            <Discussion
              key={talk.id}
              caption={find(talk.pid).title + ' · ' + taskName(talk)}
              task={talk.id}
              pid={talk.pid}
              host={remote?.id || ''}
              alert={e.type === 'task' ? e.alert : undefined}
              toast={toast}
              refresh={lan.refresh}
            />
          )}
        </div>
      )
    }
    if (e.type === 'import') {
      const { db: draft, lines, summary, warnings, changed } = e.preview
      return modal(
        '导入预览 · ' + e.source,
        <>
          <strong>{summary}</strong>
          <small>
            {e.source === '剧本文档'
              ? '确认后写入正式工作室。'
              : '只导入记录。关联文件名写入备注，剧本原件需另行导入。已有编号不会被覆盖。'}
          </small>
          {!!warnings.length && (
            <div className="warning">
              <b>{warnings.length} 条提示</b>
              {warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}
          {lines.map((l, i) => (
            <div key={i} className="change-line">
              {l}
            </div>
          ))}
        </>,
        () => {
          if (changed)
            commit(
              summary,
              (b) => {
                if (b.rev !== draft.rev) throw Error('数据已变更，请重新预览')
                Object.assign(b, structuredClone(draft))
              },
              true,
            )
        },
        changed ? '确认导入' : '',
        true,
      )
    }
    if (e.type === 'recycle') {
      const p = find(e.id)
      if (!p || memberMode) return null
      return modal(
        '删除剧本《' + p.title + '》？',
        <p>
          移到「剧本回收站」后，协作者将无法查看。保留 {p.files.length} 份文件和 {tasks(p).length}{' '}
          条任务，可随时恢复到{stages[p.stage]}。
        </p>,
        () => commit('已移入剧本回收站 · ' + p.title, (b) => recycleProject(b, p.id)),
        '确认删除',
      )
    }
    if (e.type === 'confirm') return modal(e.title, <p>{e.body}</p>, e.act, '确认')
    if (e.type === 'preview')
      return modal(
        '核对派单',
        <>
          {e.changes.length > 0 && (
            <>
              <p>将调整以下 {e.changes.length} 条任务，保存后可在「操作日志」撤销改派。</p>
              {e.changes.map((c) => (
                <div className="change-line" key={c.after.id}>
                  {c.description}
                </div>
              ))}
            </>
          )}
          {e.alerts.length > 0 && <div className="warning">排期提示 · {e.alerts.join('。')}</div>}
        </>,
        e.act,
        '确认派单',
        true,
      )
    if (e.type === 'week')
      return modal(
        gn(e.group) + ' · 每周负荷',
        <Weekly
          db={db}
          group={e.group}
          day={e.day}
          onDay={(day) => edit({ ...e, day })}
          onMember={
            remote
              ? undefined
              : (m) =>
                  edit({ type: 'members', group: e.group, id: m.id, name: m.name, capacity: m.capacity })
          }
          onEdit={(t) => edit({ type: 'task', t: { ...t } })}
        />,
        () => edit(null),
        '',
        true,
      )
    if (e.type === 'bind') {
      const m = db.members.find((m) => m.id === e.mid)!
      const device = candidates.find((o) => o.id === e.device)
      return modal(
        '关联设备 · ' + m.name,
        <div className="memberChoose">
          <MemberPicker
            label="选择设备"
            value={e.device}
            options={candidates}
            pick={(device) => edit({ ...e, device })}
            empty="暂无未关联设备，请先刷新成员"
          />
          <p>{device?.detail} 请核对设备标识。关联后可访问该成员已获授权的项目与文件。</p>
        </div>,
        () =>
          run(async () => {
            if (!device) throw Error('请选择设备')
            await linkDevice(device.id, m.id)
            edit(null)
            toast('已关联设备')
          }),
        '确认关联',
      )
    }
    if (e.type === 'members') {
      const list = roster(db, e.group)
      const clean: Editor = { type: 'members', group: e.group, name: '' }
      const member = list.find((m) => m.id === e.id)
      const device = candidates.find((o) => o.id === e.device)
      const manual = !!member || !!e.manual || !realLan
      const name = manual ? e.name : (device?.name ?? '')
      let created = ''
      return modal(
        e.chooseGroup ? '添加成员' : gn(e.group) + ' · 成员管理',
        <>
          {e.chooseGroup && (
            <label>
              所属分组
              <select value={e.group} onChange={(ev) => edit({ ...e, group: ev.target.value })}>
                {teams.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!manual ? (
            <div className="memberChoose">
              <b>从成员与设备中选择</b>
              <MemberPicker
                label="选择成员"
                value={e.device || ''}
                options={candidates}
                pick={(device) => edit({ ...e, device })}
                empty="暂无可添加的设备，请刷新或新建本地成员"
              />
              {device ? (
                <p>{device.detail} · 按设备名称加入并关联，可在成员列表改名。</p>
              ) : (
                <p>支持在线和已保存的离线设备。已关联的设备不会重复显示。</p>
              )}
              <div className="lanLine">
                <DiscoverButton lan={lan} toast={toast} disabled={busy} />
                <button
                  className="link"
                  type="button"
                  onClick={() => edit({ ...e, manual: true, device: '' })}
                >
                  新建本地成员
                </button>
              </div>
            </div>
          ) : (
            <label>
              {member ? '修改成员姓名' : '成员姓名'}
              <input
                autoFocus
                maxLength={40}
                required
                placeholder="输入组内成员姓名"
                value={e.name}
                onChange={(ev) => edit({ ...e, name: ev.target.value })}
              />
            </label>
          )}
          {manual && !member && realLan && (
            <button
              className="link"
              type="button"
              onClick={() => edit({ ...e, manual: false, name: '' })}
            >
              从列表选择
            </button>
          )}
          <label>
            每周可用工时（小时）
            <input
              type="number"
              min={0}
              max={168}
              step={0.5}
              required
              value={e.capacity ?? 40}
              onChange={(v) => edit({ ...e, capacity: +v.target.value })}
            />
          </label>
          {!e.chooseGroup && (
            <div className="people-list">
              {list.length === 0 && <p>添加成员后，可以在项目详情和任务日历中指定负责人。</p>}
              {list.map((m, i) => {
                const w = workload(db, m, today())
                return (
                  <div key={m.id} className="member-row">
                    <Avatar name={m.name} i={i} />
                    <div>
                      <b>{m.name}</b>
                      <small>
                        本周 {w.used}/{w.cap} 小时 · 执行 {w.open} · 暂停 {w.paused} · 完成 {w.done}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="icon"
                      title={'修改成员 ' + m.name}
                      onClick={() => edit({ ...e, id: m.id, name: m.name, capacity: m.capacity })}
                    >
                      <PenLine />
                    </button>
                    <button
                      type="button"
                      className="danger remove"
                      title={'删除成员 ' + m.name}
                      onClick={() => edit({ type: 'removeMember', id: m.id, target: '' })}
                    >
                      <Trash2 />
                      删除
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </>,
        () => {
          if (!manual && !device) {
            toast('请从下拉列表选择成员')
            return
          }
          return commit(
            gn(e.group) + (member ? ' · 更新成员 ' : ' · 添加成员 ') + name.trim(),
            (b) => {
              const record = saveMember(b, e.group, name, e.id)
              record.capacity = e.capacity ?? 40
              created = record.id
            },
            false,
            'save',
            e.chooseGroup || page === 'directory' ? null : clean,
            !manual && device ? () => linkDevice(device.id, created) : undefined,
          )
        },
        member ? '保存成员' : '添加成员',
        false,
        member ? (
          <button className="link" type="button" onClick={() => edit(clean)}>
            返回添加
          </button>
        ) : undefined,
      )
    }
    if (e.type === 'removeMember') {
      const member = db.members.find((m) => m.id === e.id)!
      const tasks = db.tasks.filter((t) => participants(t).includes(e.id))
      const pending = tasks.filter((t) => !t.done).length
      const people = roster(db, member.group).filter((m) => m.id !== e.id)
      return modal(
        '删除成员「' + member.name + '」',
        <>
          <p>
            从{gn(member.group)}移除该成员。{tasks.length - pending}{' '}
            条已完成任务保留原署名，任务日期和备注不变。
          </p>
          {pending > 0 && (
            <label>
              {pending} 条未完成任务
              <select value={e.target} onChange={(v) => edit({ ...e, target: v.target.value })}>
                <option value="">留在本组，改为待指派</option>
                {people.map((m) => (
                  <option key={m.id} value={m.id}>
                    转交给 {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>,
        () =>
          commit(
            '移除成员 ' +
              member.name +
              (e.target ? ' · 转交给 ' + people.find((m) => m.id === e.target)?.name : ''),
            (b) => removeMember(b, e.id, e.target),
            false,
            'save',
            page === 'directory' ? null : { type: 'members', group: member.group, name: '' },
          ),
        '确认删除',
      )
    }
    if (e.type === 'add') {
      const label = groupLabels[e.kind]
      return modal(
        '添加' + label,
        <label>
          {label}名称
          <input
            autoFocus
            maxLength={30}
            required
            placeholder={'请输入' + label + '名称'}
            value={e.name}
            onChange={(ev) => edit({ ...e, name: ev.target.value })}
          />
        </label>,
        () =>
          commit('已添加' + label + ' · ' + e.name.trim(), (b) => {
            addGroup(b, e.kind, e.name)
          }),
        '添加',
      )
    }
    if (e.type === 'remove') {
      const k = e.id[0] as GroupKind
      const pending = isPending(e.id)
      const dir = k === 'd'
      const label = groupLabels[k]
      const name = gn(e.id)
      const { work, marks, history } = groupUsage(db, e.id)
      const hasWork = !!(work || marks || roster(db, e.id).length)
      const targets = groups(db, k).filter((g) => g.id !== e.id)
      const outcome = e.target ? '转交给 ' + gn(e.target) : dir ? '退回剧本池' : '转入待分配'
      return modal(
        pending ? '转交待分配任务' : '删除' + label + '「' + name + '」',
        <>
          {!dir && roster(db, e.id).length > 0 && (
            <p>
              {roster(db, e.id).length} 名成员
              {e.target ? '随组转交，同名自动加序号' : '将从名单移除，任务保留原负责人姓名'}。
            </p>
          )}
          {!hasWork && !history && <p>删除后将从分配列表中移除「{name}」及其曾用名。</p>}
          {hasWork && (
            <>
              <p>
                关联 {work} {dir ? '部剧目' : '条任务'}、{marks} 条日期标注。
                {pending ? '' : '删除后请按以下方式处理。'}
              </p>
              <label>
                {pending ? '接收分组' : '关联记录处理方式'}
                <select
                  required={pending}
                  value={e.target}
                  onChange={(v) => edit({ ...e, target: v.target.value })}
                >
                  <option value="">
                    {pending
                      ? '请选择接收分组'
                      : dir
                        ? '制作中项目退回剧本池，标注并入总排期'
                        : '移至本部门「待分配」'}
                  </option>
                  {targets.map((g) => (
                    <option key={g.id} value={g.id}>
                      转交给 {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {dir
                  ? '保留文件、起算日和部门任务。退回中的项目仍在退回箱。'
                  : '保留任务日期、状态和备注。'}
                同日标注合并显示。
              </p>
            </>
          )}
          {!!history && <p>另有 {history} 部已交片或已结项剧目，将保留原导演署名。</p>}
        </>,
        () =>
          commit(
            (pending ? label + '待分配' : '已删除' + label + ' · ' + name) +
              (hasWork ? ' · ' + outcome : ''),
            (b) => removeGroup(b, e.id, e.target),
          ),
        pending ? '确认转交' : '确认删除',
      )
    }
    if (e.type === 'rename')
      return modal(
        '修改名称',
        <label>
          组别或负责人
          <input
            autoFocus
            required
            maxLength={30}
            value={e.name}
            onChange={(ev) => edit({ ...e, name: ev.target.value })}
          />
        </label>,
        () => commit('更新组名为 ' + e.name, (b) => rename(b, e.id, e.name.trim())),
      )
    if (e.type === 'mark')
      return modal(
        e.day + ' · 日历标注',
        <>
          <label>
            日期备注
            <textarea autoFocus value={e.text} onChange={(v) => edit({ ...e, text: v.target.value })} />
          </label>
          <div className="swatches">
            {colors.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => edit({ ...e, color: c })}
                style={{ background: c }}
              >
                {e.color === c && <Check />}
              </button>
            ))}
          </div>
          {e.actual !== undefined && (
            <label>
              本周实交集数（已登记提交 {weekTotal(db, e.day)} 集）
              <input
                type="number"
                min={0}
                value={e.actual}
                onChange={(v) => edit({ ...e, actual: v.target.value })}
              />
            </label>
          )}
        </>,
        () =>
          commit('更新日历 ' + e.day, (b) => {
            b.marks[e.key] = { text: e.text, color: e.color }
            if (e.actual !== undefined) {
              if (e.actual === '') delete b.actual[e.day]
              else b.actual[e.day] = +e.actual
            }
          }),
        '保存',
        false,
        <button
          type="button"
          className="danger"
          onClick={() => commit('清除标注', (b) => delete b.marks[e.key])}
        >
          移除标注
        </button>,
      )
    if (e.type === 'taskTypes') {
      return modal(
        '管理任务类型',
        <TypeEditor names={e.names} update={(names) => edit({ ...e, names })} />,
        () =>
          commit('更新任务类型', (b) => {
            b.taskTypes = checkTypes(e.names)
          }),
      )
    }
    if (e.type === 'deliverTask') {
      const t = e.t
      const submit = () => {
        if (!maySubmit(t)) return toast('当前任务不可提交，请刷新')
        if (!e.attach && !e.text.trim() && !e.location.trim())
          return toast('请填写提交说明、成果位置或附上文件')
        if (!remote && !e.attach)
          return commit('提交任务 · ' + taskName(t), (b) =>
            submitTask(
              b.tasks.find((v) => v.id === t.id)!,
              e.text,
              e.location,
              '管理员',
            ),
          )
        return run(async () => {
          if (remote && (!shared.data || shared.conflict)) throw Error('工作室已更新，请刷新后重试')
          const result = await command<{ ok: boolean } | null>('task_submit', {
            id: remote?.id || '',
            pid: t.pid,
            task: t.id,
            rev: remote ? shared.data!.rev : db.rev,
            text: e.text,
            location: e.location,
            attach: e.attach,
          })
          if (!result) return
          if (!result.ok) throw Error('工作室未确认提交')
          if (remote) await shared.refresh(true)
          else apply(await io<View>('load'))
          edit(null)
          toast('任务已提交，等待管理员验收')
        })
      }
      return modal(
        '提交任务',
        <>
          <b>
            {find(t.pid).title} · {taskName(t)}
          </b>
          <small>
            {taskType(t)} · {gn(t.group)} · {t.day} 至 {t.end || t.day}
          </small>
          {t.notes && <p>任务备注 · {t.notes}</p>}
          {t.submission?.feedback && <p className="notice">退回意见 · {t.submission.feedback}</p>}
          <label>
            提交说明
            <textarea
              rows={4}
              value={e.text}
              maxLength={2000}
              placeholder="本次完成的内容、集数或版本"
              onChange={(v) => edit({ ...e, text: v.target.value })}
            />
          </label>
          <label>
            成果链接或共享路径
            <input
              value={e.location}
              maxLength={2048}
              placeholder="填写管理员可访问的地址或共享文件位置"
              onChange={(v) => edit({ ...e, location: v.target.value })}
            />
          </label>
          {native && !example && (
            <label className="check">
              <input
                type="checkbox"
                checked={e.attach}
                onChange={(v) => edit({ ...e, attach: v.target.checked })}
              />
              附上一个成果文件，选择后直接提交给工作室管理员
            </label>
          )}
          <small>
            提交后进入待验收，验收通过才计为完成。
            {e.attach ? '文件将保存到管理端的「任务交付」目录。' : '可填写说明或成果位置。'}
          </small>
        </>,
        submit,
        e.attach ? '选择文件并提交' : '提交验收',
      )
    }
    if (e.type === 'reviewTask' || (e.type === 'task' && !remote && pendingReview(e.t))) {
      const t = e.t
      const feedback = e.type === 'reviewTask' ? e.feedback : ''
      const review = (ok: boolean) =>
        commit((ok ? '验收通过' : '退回修改') + ' · ' + taskName(t), (b) =>
          reviewTask(
            b.tasks.find((v) => v.id === t.id)!,
            ok,
            feedback,
          ),
        )
      return modal(
        '验收任务',
        <>
          <b>
            {find(t.pid).title} · {taskName(t)}
          </b>
          <p>
            {gn(t.group)} · {ownerName(db, t)} · {scopeLabel(t) || taskType(t)}
          </p>
          {t.notes && <p>{t.notes}</p>}
          <ResultView task={t} admin toast={toast} />
          <label>
            验收意见
            <textarea
              value={feedback}
              maxLength={2000}
              placeholder="退回时请填写需要修改的内容"
              onChange={(v) => edit({ type: 'reviewTask', t, feedback: v.target.value })}
            />
          </label>
        </>,
        () => review(true),
        '验收通过',
        false,
        <button type="button" className="danger" onClick={() => review(false)}>
          退回修改
        </button>,
      )
    }
    if (e.type === 'task') {
      const t = e.t
      const sendButton = !e.newStep && maySubmit(t) && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            const original = db.tasks.find((v) => v.id === t.id)
            if (!original || JSON.stringify(original) !== JSON.stringify(t))
              return toast('请先保存当前修改，再提交任务')
            deliverTask(original)
          }}
        >
          {t.submission ? '重新提交' : '提交任务'}
        </button>
      )
      const result = <ResultView task={t} admin={!remote} toast={toast} />
      if (
        remote &&
        !can(t.pid, 'assign') &&
        maySubmit(t) &&
        can(t.pid, 'report') &&
        shared.data?.mine?.includes(t.id) &&
        find(t.pid).stage === 'active'
      ) {
        return modal(
          '回报进度',
          <>
            <h2>
              {find(t.pid).title} · {t.step || gn(t.group)}
            </h2>
            <p>
              {t.day} {t.end && '至 ' + t.end}　{scopeLabel(t)}　{t.hours ?? 1} 小时
            </p>
            {result}
            <p>任务状态 · {statusOf(t)}</p>
            <label>
              任务备注
              <textarea
                value={t.notes}
                maxLength={2000}
                onChange={(ev) => edit({ ...e, t: { ...t, notes: ev.target.value } })}
              />
            </label>
          </>,
          () =>
            commit('已回报进度', (b) =>
              Object.assign(
                b.tasks.find((row) => row.id === t.id)!,
                { done: t.done, notes: t.notes },
              ),
            ),
          '同步进度',
          false,
          sendButton,
        )
      }
      if (
        remote &&
        (pendingReview(t) || t.done || !can(t.pid, 'assign') || find(t.pid).stage !== 'active')
      )
        return modal(
          '任务详情',
          <>
            <h2>
              {find(t.pid).title} · {t.step || gn(t.group)}
            </h2>
            <p>
              {t.day} {t.end && '至 ' + t.end}　{scopeLabel(t)}　{t.done ? '已完成' : '进行中'}
            </p>
            <p>
              {ownerName(db, t)}　{helperNames(db, t)}　{t.hours ?? 1} 小时
            </p>
            <p>{t.notes || '暂无备注'}</p>
            {result}
            <p>当前任务仅可查看。</p>
          </>,
          () => edit(null),
          '关闭',
        )
      const change = (a: Partial<Task>) => edit({ ...e, t: { ...t, ...a } })
      return modal(
        e.create
          ? '分配任务'
          : (e.newStep ? '新增工序 · ' : '') + gn(t.group) + ' · ' + find(t.pid).title,
        <>
          {!e.newStep && result}
          {e.create && (
            <label>
              所属项目
              <select
                value={t.pid}
                onChange={(ev) => change({ pid: ev.target.value, fromEp: undefined, toEp: undefined })}
              >
                {assignable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} · {p.episodes} 集
                  </option>
                ))}
              </select>
            </label>
          )}
          <TaskFields
            creating={!!e.create}
            admin={!remote}
            db={dispatchDb}
            t={t}
            change={change}
            key={t.id}
            split={
              e.newStep
                ? undefined
                : (cut) => commit('拆分任务 · ' + find(t.pid).title, (b) => splitTask(b, t, cut))
            }
          />
          {!e.newStep && (
            <div className="row">
              <button
                className="btn"
                type="button"
                onClick={() =>
                  edit({
                    type: 'task',
                    newStep: true,
                    t: {
                      ...t,
                      id: uid(),
                      step: '',
                      submission: undefined,
                      done: false,
                      notes: '',
                      formerAssignee: undefined,
                      formerHelpers: undefined,
                    },
                  })
                }
              >
                <Plus />
                新增工序
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => {
                  setClip(t)
                  toast('已复制任务')
                  edit(null)
                }}
              >
                <Copy />
                复制任务
              </button>
              {sendButton}
              <small>新工序沿用当前分工和排期，原任务保持不变。</small>
            </div>
          )}
        </>,
        () =>
          commit(
            (e.create ? '分配任务' : e.newStep ? '新增工序' : '更新任务') + ' · ' + find(t.pid).title,
            (b) => {
              const type = checkTypes([t.taskType ?? taskType(t)])[0]
              t.taskType = type
              t.step = t.step?.trim() || ''
              if (
                !remote &&
                !catalog(b).includes(type) &&
                db.tasks.find((v) => v.id === t.id)?.taskType !== type
              )
                b.taskTypes = checkTypes([...catalog(b), type])
              if (e.newStep) {
                if (!t.step && e.create) t.step = type + '任务'
                if (!t.step?.trim()) throw Error('请先填写新工序名称')
                b.tasks.push(t)
              } else
                Object.assign(
                  b.tasks.find((x) => x.id === t.id)!,
                  t,
                )
            },
          ),
        e.create ? '确认派单' : e.newStep ? '创建工序' : '保存',
        true,
        !remote && !e.newStep && (
          <button
            type="button"
            className="danger"
            onClick={() =>
              confirm('删除任务？', '仅删除这一条任务，其他任务和日期标注都将保留。', () =>
                commit('删除任务', (b) => (b.tasks = b.tasks.filter((x) => x.id !== t.id))),
              )
            }
          >
            删除任务
          </button>
        ),
      )
    }
    const p = e.p,
      patch = (a: Partial<Project>) => edit({ ...e, p: { ...p, ...a } })
    const isRealNew = example && e.real
    const mayEdit = can(p.id, 'edit'),
      mayAssign = can(p.id, 'assign'),
      mayDeliver = can(p.id, 'deliver')
    const writable = mayEdit || mayAssign || (mayDeliver && ['film', 'done'].includes(p.stage))
    const choices = mayAssign ? dispatchDb : db
    function field(
      label: string,
      k: 'title' | 'code' | 'episodes' | 'chief' | 'writer' | 'schedule' | 'start' | 'film',
      type = 'text',
      req = false,
    ) {
      return (
        <label>
          {label}
          <input
            disabled={k === 'schedule' ? !mayAssign : k === 'film' ? !mayDeliver : !mayEdit}
            value={type === 'number' && !p[k] ? '' : p[k]}
            type={type}
            required={req}
            min={type === 'number' ? 1 : undefined}
            max={type === 'number' ? 9999 : undefined}
            maxLength={120}
            onChange={(ev) => {
              const v = ev.target.value
              patch({
                [k]: type === 'number' ? +v : v,
                ...(k === 'start'
                  ? { locked: true, ...(p.start === p.schedule ? { schedule: v } : {}) }
                  : {}),
                ...(k === 'film' ? { hidden: false } : {}),
              })
            }}
          />
        </label>
      )
    }
    const currentTasks = tasks(p)
    const pendingFiles = p.files.filter(
      (f) =>
        !db.seen.includes(f.hash) && !db.projects.some((x) => x.files.some((old) => old.id === f.id)),
    )
    const attachEnglish = () =>
      run(async () => {
        const batch = await io<Batch | null>('pick')
        if (!batch) return
        if (!batch.files.length) throw Error('请选择支持的剧本文件')
        patch({ files: linkEnglish(db, p, batch.files) })
        if (batch.skipped) toast('已跳过 ' + batch.skipped + ' 个不支持的文件')
      })
    const save = (dest?: Stage) => {
      const next = structuredClone(p)
      next.title = next.title.trim()
      if (!remote || next.code !== find(p.id)?.code) next.code = projectCode(next.code)
      if (
        !next.title ||
        !next.start ||
        (['film', 'done'].includes(next.stage) && !next.film) ||
        !Number.isInteger(next.episodes) ||
        next.episodes < 1 ||
        next.episodes > 9999
      )
        return toast('请填写剧名、起算日和有效集数')
      if (dest) move(next, dest)
      else if (p.dir && p.stage === 'pool') move(next, 'active')
      if (next.stage === 'active' && !next.dir) return toast('请选择导演')
      commit(
        (e.isNew
          ? '新建项目'
          : next.stage !== find(p.id)?.stage
            ? '转入' + stages[next.stage]
            : '保存项目') +
          ' · ' +
          next.title,
        (b) => {
          const duplicate =
            next.code && b.projects.find((x) => x.id !== next.id && projectCode(x.code) === next.code)
          if (duplicate)
            throw Error(
              duplicate.deletedAt
                ? '该编号在剧本回收站中，请先恢复或更换编号'
                : '编号已被使用，请换一个编号',
            )
          if (!remote)
            for (const f of pendingFiles) {
              const code = identify(f.name, b).code
              if (code && next.code && code !== next.code) throw Error(f.name + ' 编号与当前项目不一致')
              if (b.seen.includes(f.hash)) throw Error(f.name + ' 已关联')
              b.seen.push(f.hash)
            }
          if (e.isNew) {
            next.original = next.start
            b.projects.unshift(next)
          } else Object.assign(get(b, p.id), next)
          if (next.stage === 'active' || (next.stage === 'film' && p.stage === 'active')) {
            dispatch(b, p.id, 'a', e.a, e.aOwner)
            dispatch(b, p.id, 'e', e.e, e.eOwner)
          }
        },
        e.real,
      )
    }
    function action(label: string, s: Stage) {
      return (
        <button className="btn" type="button" onClick={() => save(s)}>
          {label}
        </button>
      )
    }
    return modal(
      e.isNew ? '新建项目' : '项目详情',
      <>
        {isRealNew && <div className="notice">新项目将保存到正式工作区，保存后可分配导演。</div>}
        {!e.isNew && (
          <div className="summary">
            <Poster n={p.art} />
            <h2>{p.title}</h2>
            <Chip p={p} />
          </div>
        )}
        {remote && shared.data?.rights[p.id] && <RightsSummary rights={shared.data.rights[p.id]} />}
        {!remote && !e.isNew && !example && p.stage !== 'discard' && (
          <ProjectInvite pid={p.id} db={db} lan={lan} toast={toast} />
        )}
        <div className="formgrid">
          {field('剧目名称', 'title', 'text', true)}
          {field('编号', 'code')}
          {field('总集数', 'episodes', 'number', true)}
          {field('主编', 'chief')}
          {field('编剧', 'writer')}
          {!isRealNew && (
            <label>
              导演
              <select
                disabled={!mayAssign || !['pool', 'active'].includes(p.stage)}
                value={p.dir}
                onChange={(v) => patch({ dir: v.target.value })}
              >
                {p.stage !== 'active' && <option value="">{p.formerDirector || '未分配'}</option>}
                {groups(choices, 'd').map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {field('制作起算日', 'start', 'date', true)}
          {field('排期展示日', 'schedule', 'date')}
          <label>
            30 天截止日<div className="readonly">{p.start ? due(p) : '—'}</div>
          </label>
          {['done', 'film'].includes(p.stage) && field('交片日', 'film', 'date', true)}
        </div>
        {!e.isNew && (
          <div className="meta">
            原起算日 {p.original}
            {'　'}
            {p.locked
              ? '手动指定日期'
              : p.files.some((f) => !isEnglish(f) && f.translation && f.date)
                ? '翻译本日期优先'
                : '按接本日期起算'}
            {mayDeliver && p.hidden && (
              <button type="button" className="link" onClick={() => patch({ hidden: false })}>
                恢复交片日历显示
              </button>
            )}
          </div>
        )}
        {mayAssign && !isRealNew && p.dir && ['pool', 'active'].includes(p.stage) && (
          <div className="formgrid two">
            {(['a', 'e'] as const).map((k) => {
              const allTasks = currentTasks.filter((t) => t.group.startsWith(k))
              const ts = allTasks.filter(quickAssignable)
              const which = e[k] ?? ts[0]?.group ?? ''
              const key = k === 'a' ? 'aOwner' : 'eOwner'
              const chosen = e[key] ?? (ts[0]?.assignee || '')
              const options = roster(choices, which)
              const mixed = ts.some((t) => t.assignee !== ts[0]?.assignee)
              return (
                <div className="dispatch" key={k}>
                  <label>
                    {k === 'a' ? '资产分配' : '剪辑分配'}
                    <select
                      value={which}
                      onChange={(v) => edit({ ...e, [k]: v.target.value, [key]: '' })}
                    >
                      <option value="">{ts.length ? '移至待分配' : '未分配'}</option>
                      {ts[0] && isPending(ts[0].group) && <option value={ts[0].group}>待分配</option>}
                      {groups(choices, k).map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {k === 'a' ? '资产负责人' : '剪辑负责人'}
                    <select
                      disabled={!options.length}
                      value={e[key] === undefined && mixed ? 'multiple' : chosen}
                      onChange={(v) => edit({ ...e, [key]: v.target.value })}
                    >
                      {mixed && e[key] === undefined && (
                        <option disabled value="multiple">
                          多人负责 · 保持原分工
                        </option>
                      )}
                      <option value="">
                        {!which ? '请先选择小组' : !options.length ? '请先在组内添加成员' : '待指派'}
                      </option>
                      {options.map((m) => (
                        <option value={m.id} key={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {ts.length > 0 && <small>修改将应用到 {ts.length} 条未完成任务</small>}
                  {allTasks.some((t) => t.done) && (
                    <small>
                      已完成 ·{' '}
                      {allTasks
                        .filter((t) => t.done)
                        .map(
                          (t) =>
                            gn(t.group) +
                            ' ' +
                            ownerName(db, t) +
                            ' ' +
                            helperNames(db, t) +
                            ' ' +
                            scopeLabel(t),
                        )
                        .join('、')}
                    </small>
                  )}
                </div>
              )
            })}
          </div>
        )}
        <label>
          项目备注
          <textarea
            disabled={!mayEdit}
            placeholder={can(p.id, 'details') ? '添加制作要求、交片说明…' : '未开放项目详情'}
            value={p.notes}
            onChange={(v) => patch({ notes: v.target.value })}
          />
        </label>
        {!e.isNew && mayAssign && p.stage === 'active' && (
          <div className="row">
            <button
              type="button"
              className="lite"
              onClick={() => {
                if (
                  JSON.stringify(p) !== JSON.stringify(find(p.id)) ||
                  [e.a, e.e, e.aOwner, e.eOwner].some((v) => v !== undefined)
                )
                  return toast('请先保存项目修改，再分配任务')
                assignTask(p.id)
              }}
            >
              分配任务
            </button>
            <small>可单独分配顺场或自定义任务</small>
          </div>
        )}
        {!e.isNew && currentTasks.some((t) => t.group !== 's') && (
          <div className="projectTasks">
            <b>
              {can(p.id, 'team') ? '团队任务' : '我的任务'} · {currentTasks.length}
            </b>
            {currentTasks
              .filter((t) => t.group !== 's')
              .map((t) => (
                <button type="button" key={t.id} onClick={() => edit({ type: 'task', t: { ...t } })}>
                  {t.day}
                  <span>
                    {gn(t.group)} · {scopeLabel(t) || taskName(t)} · {ownerName(db, t)}
                  </span>
                  <small>{statusOf(t)}</small>
                  <ChevronRight />
                </button>
              ))}
          </div>
        )}
        {!remote && !example && (
          <section className="scriptVersions">
            <div className="row">
              <strong>关联剧本 · {p.files.length} 份</strong>
              {mayEdit && !pendingFiles.length && (
                <button type="button" className="btn" onClick={attachEnglish}>
                  ＋ 关联英文版
                </button>
              )}
            </div>
            <small>
              {pendingFiles.length
                ? '保存后即可打开新关联的英文版。'
                : '相同编号的英文版自动归入本项目，也可手动选择多份文件。'}
            </small>
            {[false, true].map((en) => {
              const files = p.files.filter((f) => isEnglish(f) === en)
              return (
                files.length > 0 && (
                  <div key={String(en)}>
                    <b>
                      {en ? '英文版' : '原稿及翻译稿'} · {files.length}
                    </b>
                    {files.map((f) => {
                      const pending = pendingFiles.includes(f),
                        lost = missing.includes(f.id)
                      return (
                        <div className="versionRow" key={f.id}>
                          <button
                            type="button"
                            className="file"
                            disabled={pending || lost}
                            onClick={() =>
                              run(async () => {
                                await io('open', f.id)
                              })
                            }
                          >
                            <FileText />
                            <span>
                              {f.name} {lost ? ' · 文件丢失' : pending ? ' · 待保存' : '↗'}
                              {f.date && <small>{f.date}</small>}
                            </span>
                          </button>
                          {pending ? (
                            <button
                              type="button"
                              className="btn"
                              onClick={() =>
                                patch({ files: p.files.filter((other) => other.id !== f.id) })
                              }
                            >
                              取消关联
                            </button>
                          ) : (
                            <select
                              aria-label={f.name + ' 稿件类型'}
                              disabled={!mayEdit}
                              value={en ? 'en' : f.translation ? 'translation' : 'original'}
                              onChange={(ev) =>
                                patch({
                                  files: p.files.map((other) =>
                                    other.id === f.id
                                      ? {
                                          ...f,
                                          english: ev.target.value === 'en',
                                          translation: ev.target.value === 'translation',
                                        }
                                      : other,
                                  ),
                                })
                              }
                            >
                              <option value="original">原稿</option>
                              <option value="translation">翻译稿</option>
                              <option value="en">英文版</option>
                            </select>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              )
            })}
          </section>
        )}
        {!e.isNew && (
          <div className="row actions">
            {mayDeliver && p.stage === 'active' ? (
              <>
                {action('提交成片', 'film')}
                {!remote && action('撤回剧本池', 'pool')}
              </>
            ) : mayDeliver && p.stage === 'film' ? (
              <>
                {action('完成结项', 'done')}
                {p.dir ? action('撤回制作', 'active') : !remote && action('撤回剧本池', 'pool')}
              </>
            ) : mayDeliver && p.stage === 'done' ? (
              action('撤回至已交片', 'film')
            ) : null}
            {!remote && ['active', 'pool'].includes(p.stage) && action('退回', 'discard')}
            {p.stage === 'discard' && action('恢复项目', p.previous || 'pool')}
          </div>
        )}
      </>,
      () => save(),
      !writable ? '' : p.stage === 'pool' && p.dir ? '确认分配' : '保存',
      true,
      !remote && !e.isNew && ['pool', 'discard'].includes(p.stage) && (
        <button
          type="button"
          className="danger"
          onClick={() => edit({ type: 'recycle', id: p.id, previous: e })}
        >
          <Trash2 />
          删除剧本
        </button>
      ),
    )
  }

  async function leaveJoined(sample?: boolean) {
    if (lan.status?.pending) {
      try {
        await command('dismiss')
        await lan.refresh()
      } catch (err) {
        toast(String(err))
        return
      }
    }
    if (remote) leave(sample)
    else if (sample !== undefined) await start(sample)
  }
  const switcher = (
    <StudioMenu
      status={lan.status}
      toast={toast}
      example={example}
      fold={fold}
      joined={memberMode}
      host={remote?.id ?? ''}
      disabled={busy}
      onFind={() => (remote ? go('mine') : join('', 'mine', page))}
      onShare={() => {
        showShare(true)
        selectPerson({ id: '', assignedOnly: false })
        go('rights')
      }}
      onJoin={(id) => {
        const next = id && lan.status?.online ? 'home' : id ? 'mine' : 'invite'
        if (remote && (!id || id === remote.id)) go(next)
        else join(id, next, page)
      }}
      onLocal={(sample) => leaveJoined(sample)}
    />
  )
  const myStatus = native ? (
    <MyStatus status={lan.status} refresh={lan.refresh} toast={toast} fold={fold} />
  ) : null
  if (error)
    return (
      <div className="empty failed-load">
        <AlertCircle />
        {error}
        <Recovery done={recovered} failed />
        <button className="btn" onClick={() => start()}>
          重试
        </button>
      </div>
    )
  if (!remote && !ready) return <div className="empty">正在读取工作室…</div>
  return (
    <div
      className={'app ' + (remote ? 'remoteApp ' : '') + (fold ? 'fold' : '')}
      onClick={() => {
        if (menu && menu !== 'list') setMenu('')
      }}
    >
      <aside>
        <div className="brand" title={'场记统筹 v' + version}>
          <div>
            <Clapperboard />
          </div>
          {!fold && (
            <>
              场记统筹<small className="appVersion">v{version}</small>
            </>
          )}
        </div>
        {switcher}
        <nav>
          <label>工作台</label>
          {nav('home')}
          {nav('pool')}
          {nav('active')}
          {nav('plan')}
          {nav('work')}

          {nav('a')}
          {nav('e')}
          <label>团队协作</label>
          {nav('chat')}
          {nav('directory')}
          {nav('files')}
          {nav('lan')}
          {nav('rights')}
          {(['film', 'done', 'discard', 'recycled'] as Page[]).some(visible) && <label>交付管理</label>}
          {nav('film')}
          {nav('done')}
          {nav('discard')}
          {nav('recycled')}
        </nav>
        <div className="bottom">
          {nav('logs')}
          {nav('data')}
          {nav('settings')}
          {remote && (
            <button className="nav" onClick={() => leaveJoined()}>
              <Monitor />
              {!fold && '返回本机工作室'}
            </button>
          )}
          {myStatus}
        </div>
      </aside>
      <main>
        <header>
          <button title="切换侧栏" className="icon" onClick={() => setFold(!fold)}>
            <PanelLeft />
          </button>
          <span className="divider" />
          <span className="crumb">
            {collaboration ? '团队协作' : '工作台'} <ChevronRight />{' '}
            <b>{query ? '搜索' : pages[page]}</b>
          </span>
          <div className="spacer" />
          {collaboration ? (
            <div className="teamContext">
              {onlineDevices.length > 0 && (
                <div className="peerStack">
                  {onlineDevices.slice(0, 4).map((p) => (
                    <i key={p.id} title={p.grant?.alias || p.name}>
                      {Array.from(p.grant?.alias || p.name || '设备')[0]}
                    </i>
                  ))}
                </div>
              )}
              <span>
                <i className={'lanDot ' + (lan.status?.online ? 'on' : '')} />
                {lan.status?.online ? onlineDevices.length + ' 台设备在线' : '本机离线'}
              </span>
              {!!lan.status?.queued && (
                <button className="link" onClick={() => go('chat')}>
                  {lan.status.queued} 条待送达
                </button>
              )}
              <b>{lan.status?.name}</b>
            </div>
          ) : (
            <>
              <div className="search">
                <Search />
                <input
                  ref={input}
                  value={search}
                  onChange={(v) => setSearch(v.target.value)}
                  placeholder="搜索剧名、编号、负责人"
                />
                {search ? (
                  <button onClick={() => setSearch('')}>
                    <X />
                  </button>
                ) : (
                  <kbd>⌘ K</kbd>
                )}
              </div>
              {remote ? (
                <>
                  <button
                    disabled={!remote.id || !remote.online}
                    className="icon"
                    title="刷新协作工作室"
                    onClick={() => shared.refresh(true)}
                  >
                    <RefreshCw />
                  </button>
                  {Object.values(shared.data?.rights ?? {}).some((r) => r.export) && (
                    <button className="btn" onClick={exportExcel}>
                      <FileSpreadsheet />
                      导出 Excel
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    className="icon"
                    title="刷新并扫描剧本池"
                    onClick={() => importBatch(undefined, true)}
                  >
                    <RefreshCw />
                  </button>
                  <button className="icon" title="导出 Excel" onClick={exportExcel}>
                    <FileSpreadsheet />
                  </button>
                  <div className="split">
                    <button onClick={() => importBatch()}>
                      <Upload />
                      导入剧本
                    </button>
                    <button
                      title="更多操作"
                      onClick={(e) => {
                        e.stopPropagation()
                        setMenu(menu === 'add' ? '' : 'add')
                      }}
                    >
                      <MoreHorizontal />
                    </button>
                    {menu === 'add' && (
                      <div className="popover">
                        <button onClick={exportData}>
                          <Download />
                          导出 CSV
                        </button>
                        <button onClick={create}>
                          <Plus />
                          新建项目
                        </button>
                        <button onClick={() => go('data')}>
                          <Database />
                          备份与恢复
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
          {native && (
            <button
              className="diskEntry"
              title="本机存储"
              aria-label="本机存储"
              disabled={busy}
              onClick={() => showStorage(true)}
            >
              <HardDrive />
              <span>本机存储</span>
            </button>
          )}
        </header>
        <div className="scroll" ref={scroll}>
          <div className={collaboration ? 'content teamContent' : 'content'}>
            {remote && !collaboration && !personal && shared.data && (
              <div className="scopeNote">
                <ShieldCheck />
                <b>{remote.name}</b>协作者 · 仅统计已授权的 {all.length} 个项目
                <button className="lite" onClick={() => go('mine')}>
                  我的任务 <ArrowRight />
                </button>
              </div>
            )}
            {example && (
              <div className="demo">
                <span>
                  <i />
                  示例数据，修改仅本次有效
                </span>
                <button
                  onClick={async () => {
                    await start(false)
                    if (['lan', 'rights', 'directory'].includes(page)) go(page)
                  }}
                >
                  进入我的工作室 <ArrowRight />
                </button>
              </div>
            )}
            {!example && missing.length > 0 && (
              <div className="notice red">
                有 {missing.length} 份关联文件丢失，请检查管理目录后刷新。
              </div>
            )}
            {page === 'chat' && !query && visible(page) ? (
              <Chat
                db={remote ? empty() : db}
                status={lan.status}
                openTask={openAlert}
                initial={chatId}
                onRoom={setChat}
                toast={toast}
                refresh={lan.refresh}
                discover={<DiscoverButton lan={lan} toast={toast} disabled={false} />}
              />
            ) : remote && page === 'directory' && !query && visible(page) ? (
              <Nearby
                status={lan.status}
                actions={<DiscoverButton lan={lan} toast={toast} disabled={false} />}
                message={startChat}
              />
            ) : remote && personal && !query && visible(page) ? (
              <div className="collabApp">
                <MemberPanel
                  shared={shared}
                  lan={lan}
                  toast={toast}
                  submitTask={deliverTask}
                  discuss={inspectTask}
                  memberView={page}
                  setMemberView={go}
                  current={remote.id}
                  select={(id) => join(id, 'mine', page)}
                />
              </div>
            ) : remote && (!shared.data || shared.error || !visible(page)) ? (
              <section className="card empty">
                <h2>{remote.name}</h2>
                <p>
                  {!remote.online
                    ? '上线后可以访问工作室'
                    : shared.error || (!remote.id ? '请先通过邀请加入工作室' : '正在读取已授权的项目…')}
                </p>
                {shared.error && remote.id && (
                  <button className="btn" onClick={() => shared.refresh(true)}>
                    重新连接
                  </button>
                )}
                <button className="btn" onClick={() => go('mine')}>
                  我的任务
                </button>
              </section>
            ) : query ? (
              listPage()
            ) : page === 'directory' && !remote ? (
              <Directory
                db={db}
                status={realLan ? lan.status : undefined}
                actions={realLan && <DiscoverButton lan={lan} toast={toast} disabled={busy} />}
                message={realLan ? startChat : undefined}
                add={addPerson}
                settings={() => go('settings')}
                modify={(m) =>
                  edit({ type: 'members', id: m.id, group: m.group, name: m.name, capacity: m.capacity })
                }
                remove={(id) => edit({ type: 'removeMember', id, target: '' })}
                bind={(mid) => edit({ type: 'bind', mid, device: '' })}
                rights={
                  realLan
                    ? (id, assignedOnly = false) => {
                        selectPerson({ id, assignedOnly })
                        showShare(true)
                        go('rights')
                      }
                    : undefined
                }
              />
            ) : page === 'rights' && example ? (
              <section className="card lanPad">
                <h1>成员权限</h1>
                <p>示例成员仅供演示，不能访问真实项目。点击上方「进入我的工作室」即可管理成员权限。</p>
              </section>
            ) : page === 'rights' && !remote ? (
              <PermissionPage
                key={String(shareByMember)}
                byMember={shareByMember}
                person={shareTarget}
                add={addPerson}
                db={db}
                lan={lan}
                toast={toast}
              />
            ) : page === 'lan' ? (
              example ? (
                <section className="card lanPad">
                  <h1>共享目录</h1>
                  <p>示例工作室不会对外共享。点击上方「进入我的工作室」，再打开共享目录即可上线。</p>
                </section>
              ) : (
                <LanPage db={db} lan={lan} toast={toast} />
              )
            ) : page === 'work' ? (
              <TaskCenter
                db={db}
                admin={!remote}
                manage={() => edit({ type: 'taskTypes', names: [...catalog(db)] })}
                create={!remote || assignable.length ? assignTask : undefined}
                discussion={native && !example}
                inspect={inspectTask}
                deliver={deliverTask}
                canSubmit={maySubmit}
              />
            ) : page === 'home' ? (
              dashboard()
            ) : ['plan', 'a', 'e', 'film'].includes(page) ? (
              calendar()
            ) : ['settings', 'data', 'logs'].includes(page) ? (
              tools()
            ) : (
              listPage()
            )}
          </div>
        </div>
      </main>
      {storageOpen && <ClientStorage close={() => showStorage(false)} />}
      {editor && (!remote || editorScope === scopeKey) && dialog(editor)}
      {native && !example && !editor && (
        <ChatNotice
          status={lan.status}
          current={page === 'chat' ? chatId : ''}
          open={(id) => {
            setChat(id)
            go('chat')
          }}
        />
      )}
      {native && !example && !editor && !(page === 'chat' && chatId === TASK_ROOM) && (
        <TaskPopup feed={lan.status?.taskInbox} open={openAlert} />
      )}
      {busy && <div className="working">处理中…</div>}
      {note && (
        <div role="status" className="toast" onClick={() => notify('')}>
          {note}
        </div>
      )}
      {drag && (
        <div className="drag">
          <Upload />
          {lanPage.current ? '仅已打开的可写共享目录支持拖放' : '松开以导入到我的工作室'}
        </div>
      )}
    </div>
  )
}
const root = createRoot(document.getElementById('root')!)
loadDirectory()
  .then(() => root.render(<WorkspaceRoot />))
  .catch((e) =>
    root.render(
      <div className="empty">
        工作室加载失败 · {String(e)}
        <button className="btn" onClick={() => location.reload()}>
          重新加载
        </button>
      </div>,
    ),
  )
