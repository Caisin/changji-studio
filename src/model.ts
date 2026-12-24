export const stages = {
  pool: '剧本池',
  active: '制作中',
  film: '已交片',
  done: '已结项',
  discard: '退回箱',
}
export type Stage = keyof typeof stages
export type Group = { id: string; name: string; aliases: string[] }
export type FileInfo = {
  name: string
  id: string
  hash: string
  date: string
  translation: boolean
  english?: boolean
}
export type Source = { name: string; hash: string; id: string }
export type Project = {
  id: string
  code: string
  title: string
  episodes: number
  chief: string
  writer: string
  dir: string
  formerDirector?: string
  stage: Stage
  start: string
  original: string
  locked: boolean
  schedule: string
  film: string
  hidden?: boolean
  notes: string
  files: FileInfo[]
  art: number
  previous?: Stage
  deletedAt?: string
}
export type Member = { capacity?: number; id: string; name: string; group: string }
export type Task = {
  taskType?: string
  submission?: import('./taskFlow').Submission
  step?: string
  fromEp?: number
  toEp?: number
  end?: string
  hours?: number
  helpers?: string[]
  formerHelpers?: string[]
  assignee?: string
  formerAssignee?: string
  id: string
  pid: string
  group: string
  day: string
  notes: string
  done: boolean
}
export type Mark = { text: string; color: string }
export type Change = { before: Task; after: Task; description: string }
export type Journal = { time: string; text: string; changes?: Change[]; undone?: boolean }
export type DB = {
  version: 1
  rev: number
  members: Member[]
  groups: Group[]
  projects: Project[]
  tasks: Task[]
  taskTypes?: string[]
  marks: Record<string, Mark>
  actual: Record<string, number>
  logs: Journal[]
  seen: string[]
}
export const uid = () => crypto.randomUUID()
export const pad = (n: number) => String(n).padStart(2, '0')
export const iso = (d: Date) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
export const today = () => iso(new Date())
export const date = (d: string) => new Date(d + 'T12:00:00')
export function add(d: string, n: number) {
  const a = date(d)
  a.setDate(a.getDate() + n)
  return iso(a)
}
export const diff = (a: string, b: string) => Math.round((+date(a) - +date(b)) / 86400000)
export const due = (p: Project) => add(p.start, 30)
export const left = (p: Project) => diff(due(p), today())
export const monday = (d: string) => add(d, -((date(d).getDay() + 6) % 7))
export const first = (d: string) => d.slice(0, 7) + '-01'
export function jump(d: string, n: number) {
  let a = date(first(d))
  a.setMonth(a.getMonth() + n)
  return iso(a)
}
export const fmt = (d: string) => (d ? d.slice(5).replace('-', '/') : '—')
export function monthDays(d: string) {
  let a = monday(first(d))
  return Array.from({ length: Math.ceil(diff(jump(d, 1), a) / 7) * 7 }, (_, i) => add(a, i))
}
export const range = (d: string, n: number) => Array.from({ length: n }, (_, i) => add(d, i))
export const weekDays = '一二三四五六日'.split('')
export const groupLabels = { d: '导演', a: '资产组', e: '剪辑组' }
export type GroupKind = keyof typeof groupLabels
export const pendingId = (kind: string) => kind + '-pending'
export const isPending = (id: string) => id === 'a-pending' || id === 'e-pending'
export const groupName = (db: DB, id: string) =>
  isPending(id) ? '待分配' : db.groups.find((g) => g.id === id)?.name || '未分配'
export const groups = (db: DB, k: string) => db.groups.filter((g) => g.id.startsWith(k))

export const roster = (db: DB, group: string) => db.members.filter((m) => m.group === group)
export function ownerName(db: DB, t: Task) {
  const current = db.members.find((m) => m.id === t.assignee && m.group === t.group)
  if (current) return current.name
  if (t.formerAssignee)
    return t.done ? t.formerAssignee + '（原成员）' : '待指派（原 ' + t.formerAssignee + '）'
  return '待指派'
}
function assertOwner(db: DB, group: string, id?: string) {
  if (id && !db.members.some((m) => m.group === group && m.id === id))
    throw Error('负责人不在当前小组，请重新选择')
}
export function saveMember(db: DB, group: string, input: string, id?: string) {
  const name = input.trim()
  if (!group.match(/^[ae]/) || !db.groups.some((g) => g.id === group))
    throw Error('请先选择有效的资产组或剪辑组')
  if (!name || name === '待指派') throw Error('请填写有效的成员姓名')
  if (roster(db, group).some((m) => m.id !== id && m.name === name))
    throw Error('组内已有同名成员，可在姓名后添加区分信息')
  if (id) {
    const m = db.members.find((m) => m.id === id && m.group === group)
    if (!m) throw Error('找不到成员')
    m.name = name
    return m
  }
  const member: Member = { id: uid(), name, group }
  db.members.push(member)
  return member
}
export function removeMember(db: DB, id: string, replacement = '') {
  const member = db.members.find((m) => m.id === id)
  if (!member || id === replacement) throw Error('请重新选择成员')
  assertOwner(db, member.group, replacement)
  for (const t of db.tasks.filter((t) => t.assignee === id)) {
    if (t.done || !replacement) {
      delete t.assignee
      t.formerAssignee = member.name
    } else {
      t.assignee = replacement
      delete t.formerAssignee
    }
  }
  for (const t of db.tasks) {
    if (!t.helpers?.includes(id)) continue
    t.helpers = t.helpers.filter((v) => v !== id)
    if (t.done || !replacement) t.formerHelpers = [...(t.formerHelpers || []), member.name]
    else if (t.assignee !== replacement && !t.helpers.includes(replacement)) t.helpers.push(replacement)
  }
  for (const t of db.tasks)
    if (t.assignee && t.helpers?.includes(t.assignee))
      t.helpers = t.helpers.filter((v) => v !== t.assignee)
  db.members = db.members.filter((m) => m.id !== id)
}
export function quickAssignable(t: Task) {
  return (
    !t.done &&
    (!t.submission || !!t.submission.feedback) &&
    (!t.taskType || t.taskType === (t.group.startsWith('a') ? '资产' : '剪辑'))
  )
}
export function dispatch(db: DB, pid: string, kind: 'a' | 'e', choice?: string, owner?: string) {
  if (choice === undefined && owner === undefined) return
  const open = db.tasks.filter((t) => t.pid === pid && t.group.startsWith(kind) && quickAssignable(t))
  const group = choice ?? open[0]?.group
  if (
    group &&
    (!group.startsWith(kind) || (!isPending(group) && !db.groups.some((g) => g.id === group)))
  )
    throw Error('小组已失效，请重新选择')
  if (!group && !open.length) return
  const to = group || pendingId(kind)
  assertOwner(db, to, owner)
  if (!open.length) {
    if (!isPending(to))
      db.tasks.push({
        id: uid(),
        pid,
        group: to,
        day: today(),
        done: false,
        notes: '',
        assignee: owner || undefined,
      })
    return
  }
  for (const t of open) {
    if (t.group !== to) {
      if (t.assignee) t.formerAssignee = ownerName(db, t)
      if (t.helpers?.length) {
        t.formerHelpers = [
          ...(t.formerHelpers || []),
          ...t.helpers.map((id) => db.members.find((m) => m.id === id)!.name),
        ]
        delete t.helpers
      }
      t.group = to
      delete t.assignee
    }
    if (owner !== undefined) {
      if (owner) {
        t.assignee = owner
        if (t.helpers) t.helpers = t.helpers.filter((x) => x !== owner)
      } else delete t.assignee
      if (owner || group) delete t.formerAssignee
    }
  }
}
export function assertAssignments(db: DB) {
  const members = new Map(db.members.map((m) => [m.id, m.group]))
  const episodes = new Map(db.projects.map((p) => [p.id, p.episodes]))
  for (const t of db.tasks) {
    const ids = participants(t)
    if (ids.some((id) => members.get(id) !== t.group) || ids.length !== new Set(ids).size)
      throw Error('负责人和协作成员须属于当前组且不能重复')
    if (t.end && t.end < t.day) throw Error('结束日期不能早于开始日期')
    if (t.hours != null && (!Number.isFinite(t.hours) || t.hours <= 0)) throw Error('预计工时须大于零')
    if (t.fromEp != null || t.toEp != null) {
      if (
        !Number.isInteger(t.fromEp) ||
        !Number.isInteger(t.toEp) ||
        t.fromEp! < 1 ||
        t.fromEp! > t.toEp! ||
        t.toEp! > (episodes.get(t.pid) ?? 0)
      )
        throw Error('请完整填写集数区间，不能超出项目总集数')
    }
  }
}

function validName(db: DB, kind: string, input: string, except?: string) {
  const name = input.trim()
  if (!name) throw Error('请输入名称')
  if ((kind !== 'd' && name === '待分配') || (kind === 'd' && name === '全部导演'))
    throw Error('请换一个名称，避免和系统选项重复')
  if (groups(db, kind).some((x) => x.id !== except && [x.name, ...x.aliases].includes(name)))
    throw Error('同类中已有这个名称或曾用名')
  return name
}

export function addGroup(db: DB, kind: GroupKind, input: string) {
  const name = validName(db, kind, input)
  // IDs are stable across deletion, reordering and renaming, including imported legacy groups.
  const g: Group = { id: kind + '-' + uid(), name, aliases: [] }
  db.groups.push(g)
  return g
}
export function rename(db: DB, id: string, input: string) {
  const g = db.groups.find((g) => g.id === id)
  if (!g) throw Error('分组不存在，请刷新')
  const name = validName(db, id[0], input, id)
  if (g.name !== name) {
    g.aliases = [...new Set([...g.aliases, g.name])].filter((x) => x !== name)
    g.name = name
  }
}

const markPrefix = (id: string) => (id.startsWith('d') ? 's' + id : id) + ':'
export function groupUsage(db: DB, id: string) {
  const related = db.projects.filter((p) => p.dir === id)
  const history = related.filter((p) => p.stage === 'film' || p.stage === 'done').length
  const work = id[0] === 'd' ? related.length - history : db.tasks.filter((t) => t.group === id).length
  const marks = Object.keys(db.marks).filter((key) => key.startsWith(markPrefix(id))).length
  return { work, history, marks }
}
export function calendarGroups(db: DB, kind: string) {
  const options = groups(db, kind)
  if (kind === 'a' || kind === 'e') {
    const id = pendingId(kind),
      { work, marks } = groupUsage(db, id)
    if (work || marks) options.push({ id, name: '待分配', aliases: [] })
  }
  return options
}

// Empty target means return active productions to the pool, or retain department work unassigned.
export function removeGroup(db: DB, id: string, target = '') {
  const pending = isPending(id)
  const from = db.groups.find((g) => g.id === id)
  if (!from && !pending) throw Error('分组不存在，请刷新')
  if (
    (pending && !target) ||
    (target && (target === id || target[0] !== id[0] || !db.groups.some((g) => g.id === target)))
  )
    throw Error('请选择同类的接收方')
  const director = id.startsWith('d')
  const destination = target || (director ? '' : pendingId(id[0]))
  if (director) {
    for (const p of db.projects) {
      if (p.dir !== id) continue
      if (p.stage === 'film' || p.stage === 'done') {
        p.formerDirector = from!.name
        p.dir = ''
      } else {
        p.dir = target
        if (!target && p.stage === 'active') move(p, 'pool')
        if (!target && p.stage === 'discard') p.previous = 'pool'
      }
    }
  } else {
    for (const member of roster(db, id)) {
      if (target) {
        const existing = roster(db, target).map((m) => m.name)
        const base = member.name
        let n = 1
        while (existing.includes(member.name)) member.name = base + '（' + ++n + '）'
        member.group = target
      } else removeMember(db, member.id)
    }
    for (const task of db.tasks) if (task.group === id) task.group = destination
  }
  const prefix = markPrefix(id)
  for (const [key, mark] of Object.entries(db.marks)) {
    if (!key.startsWith(prefix)) continue
    const newKey = (director && !target ? 's:' : markPrefix(destination)) + key.slice(prefix.length)
    const existing = db.marks[newKey]
    db.marks[newKey] = existing
      ? {
          color: existing.color,
          text: [existing.text || '●', (from?.name ?? '待分配') + ' · ' + (mark.text || '●')].join(
            ' / ',
          ),
        }
      : mark
    delete db.marks[key]
  }
  db.groups = db.groups.filter((g) => g.id !== id)
}
export function empty(): DB {
  return {
    rev: 0,
    members: [],
    version: 1,
    groups: [
      '导演一组',
      '导演二组',
      '导演三组',
      '导演四组',
      '导演五组',
      '资产一组',
      '资产二组',
      '剪辑一组',
      '剪辑二组',
    ].map((name, i) => ({
      name,
      id: i < 5 ? 'd' + i : i < 7 ? 'a' + (i - 5) : 'e' + (i - 7),
      aliases: [],
    })),
    projects: [],
    tasks: [],
    marks: {},
    actual: {},
    logs: [],
    seen: [],
  }
}
export function blank(): Project {
  return {
    id: uid(),
    code: '',
    title: '',
    episodes: 1,
    chief: '',
    writer: '',
    dir: '',
    stage: 'pool',
    start: today(),
    original: today(),
    locked: false,
    schedule: today(),
    film: '',
    notes: '',
    files: [],
    art: Math.floor(Math.random() * 8),
  }
}
export function demo(): DB {
  const d = empty()
  ;['林知夏', '陈屿', '沈清禾', '周远', '许安'].forEach((name, i) => (d.groups[i].name = name))
  const titles = [
    '长风渡口',
    '雾隐山河',
    '落日来信',
    '星海之外',
    '春日回声',
    '雨落南城',
    '第七封信',
    '深蓝时刻',
    '夏日未眠',
    '暗夜来客',
    '向光而行',
    '山海有期',
    '暮色将至',
    '花开半夏',
    '归途',
    '云端之上',
    '北纬三十度',
    '青柠汽水',
    '回到那年夏天',
    '旧城往事',
    '流光之城',
    '山间来信',
    '月亮邮局',
    '绯色黎明',
  ]
  d.projects = titles.map((title, i) => {
    const stage: Stage =
      i < 12 ? 'active' : i < 17 ? 'pool' : i < 21 ? 'film' : i < 23 ? 'done' : 'discard'
    const delta = [-2, 1, 3, 6, 9, 11, 13, 16, 18, 22, 25, 27][i] ?? 30
    const start = add(today(), stage === 'film' || stage === 'done' ? -38 : delta - 30)
    return {
      ...blank(),
      title,
      stage,
      id: 'demo' + i,
      code: 'AIGC' + (1068 - i),
      episodes: [80, 60, 72, 48, 65, 36][i % 6],
      chief: ['孟晴', '徐云', '夏雨'][i % 3],
      writer: ['温言', '黎明', '安禾', '程一'][i % 4],
      dir: stage === 'pool' || stage === 'discard' ? '' : 'd' + (i % 5),
      art: i % 8,
      start,
      original: start,
      schedule: start,
      film: stage === 'film' || stage === 'done' ? add(today(), 17 - i * 1) : '',
      notes: i === 0 ? '等待最终调色，交片前再核对片尾字幕。' : '',
    }
  })
  d.projects.slice(0, 12).forEach((p, i) => {
    for (const k of ['a', 'e'])
      if (i < 9 || k === 'a')
        d.tasks.push({
          id: uid(),
          pid: p.id,
          group: k + (i % 2),
          day: add(today(), i - (k === 'a' ? 6 : 3)),
          done: i < (k === 'a' ? 7 : 2),
          notes: '',
        })
  })
  for (const [group, names] of Object.entries({
    a0: ['江月', '于凡'],
    a1: ['宋乔', '顾远'],
    e0: ['许青', '文森'],
    e1: ['韩星', '周以宁'],
  })) {
    const people = names.map((name) => saveMember(d, group, name))
    d.tasks
      .filter((t) => t.group === group)
      .forEach((t, i) => {
        if (i % 3 !== 2) t.assignee = people[i % 2].id
      })
  }
  return d
}
const fileCode = /(?:(?:海外|国内)[\s_－—-]*)?AIGC[\s_－—-]*\d{3,6}(?!\d)/i
export const projectCode = (raw: string) =>
  raw
    .trim()
    .toUpperCase()
    .replace(/^(?:(海外|国内)[\s_－—-]*)?AIGC[\s_－—-]*(\d+)$/, '$1AIGC$2')
const englishMark =
  /英文(?:版|稿|剧本|本)?|英语(?:版|稿|剧本)|英译(?:版|稿|本)|(^|[^a-z])(?:english|eng|en)(?![a-z])/i
function englishName(name: string) {
  return englishMark.test(name.replace(/\.[^.]+$/, '').replace(/《[^》]*》/g, ' '))
}
export function isEnglish(file: FileInfo) {
  return file.english ?? englishName(file.name)
}
export function fileLabel(file: FileInfo) {
  return (isEnglish(file) ? '【英文版】' : '') + file.name
}
export function identify(name: string, db: DB, now = today()) {
  const base = name.replace(/\.[^.]+$/, '')
  const metadata = base.replace(/《[^》]*》/g, ' ')
  const mark = metadata.match(fileCode)?.[0]
  const number = metadata.match(/(?:编号|^#)[:：\s-]*(\d+)/)?.[1]
  const code = mark ? projectCode(mark) : number ? 'AIGC' + number : ''
  const rest = metadata.replace(fileCode, ' ')
  const direct = groups(db, 'd')
    .flatMap((g) => [g.name, ...g.aliases].map((n) => ({ n, id: g.id })))
    .filter((x) => x.n && rest.includes(x.n))
    .sort((a, b) => b.n.length - a.n.length)
  const when = rest.match(/(?:^|[^\d])(?:(20\d\d)[年月.\/-]?)?(\d{1,2})[月.\/-](\d{1,2})(?!\d)/)
  let day = ''
  if (when) {
    let y = +(when[1] || now.slice(0, 4))
    const md = '-' + pad(+when[2]) + '-' + pad(+when[3])
    if (!when[1] && diff(y + md, now) > 180) y--
    if (iso(date(y + md)) === y + md) day = y + md
  }
  const fields = rest.replace(/(主编|编剧|导演|翻译|团队|全\d+集)/g, ' $1')
  const title =
    base.match(/《(.+?)》/)?.[1] ||
    base
      .replace(fileCode, '')
      .replace(englishMark, '$1')
      .replace(/翻译版?|译本|(?:全|共)?\d+集/gi, '')
      .replace(/^[-_ ]+|[-_ ]+$/g, '') ||
    base
  return {
    code,
    title,
    episodes: +(base.match(/(\d{1,4})\s*集/)?.[1] || 0),
    dir: direct[0]?.id || '',
    date: day,
    english: englishName(name),
    translation: /译本|翻译|\btrans\b/i.test(base),
    writer: fields.match(/编剧[：: ]*([\p{L}·]{1,12})/u)?.[1] || '',
    chief: fields.match(/(?:主编|接)[：: ]*([\p{L}·]{1,12})/u)?.[1] || '',
  }
}
// Retain the original stage and document paths. Recovering a project never needs
// to recreate files, task IDs, import hashes or project grants.
export function recycleProject(db: DB, id: string, restore = false) {
  const project = db.projects.find((p) => p.id === id)
  if (!project || !['pool', 'discard'].includes(project.stage))
    throw Error('只能删除剧本池或退回箱中的剧本')
  if (restore) {
    if (!project.deletedAt) throw Error('剧本不在回收站')
    delete project.deletedAt
  } else {
    if (project.deletedAt) throw Error('剧本已在回收站')
    project.deletedAt = new Date().toISOString()
  }
}
export function visibleWorkspace(db: DB): DB {
  const removed = new Set(db.projects.filter((p) => p.deletedAt).map((p) => p.id))
  if (!removed.size) return db
  return {
    ...db,
    projects: db.projects.filter((p) => !p.deletedAt),
    tasks: db.tasks.filter((t) => !removed.has(t.pid)),
  }
}
export function linkEnglish(db: DB, project: Project, files: Source[]) {
  const seen = new Set([
    ...db.seen,
    ...db.projects.flatMap((p) => p.files.map((f) => f.hash)),
    ...project.files.map((f) => f.hash),
  ])
  const added = files.map((file) => {
    const info = identify(file.name, db)
    if (seen.has(file.hash)) throw Error(file.name + ' 已关联或在回收站中，请勿重复添加')
    if (info.code && project.code.trim() && info.code !== projectCode(project.code))
      throw Error(file.name + ' 编号与当前项目不一致')
    seen.add(file.hash)
    return { ...file, date: info.date, translation: false, english: true }
  })
  return [...project.files, ...added]
}
export function importFiles(db: DB, files: Source[]) {
  let count = 0,
    assigned = 0,
    merged = 0
  for (const f of files) {
    if (db.seen.includes(f.hash)) continue
    const info = identify(f.name, db)
    let p = db.projects.find((p) => info.code && projectCode(p.code) === info.code)
    if (p?.deletedAt) continue
    if (!p) {
      p = { ...blank(), title: info.title, code: info.code, episodes: info.episodes || 1 }
      db.projects.unshift(p)
    } else merged++
    if (info.english) {
      p.files.push({ ...f, english: true, translation: false, date: info.date })
      db.seen.push(f.hash)
      count++
      continue
    }
    if (p.files.length && p.files.every(isEnglish) && p.title === identify(p.files[0].name, db).title) {
      p.title = info.title
      if (info.episodes) p.episodes = info.episodes
    }
    if (info.dir && p.stage === 'pool') {
      p.dir = info.dir
      p.stage = 'active'
      assigned++
    }
    p.writer ||= info.writer
    p.chief ||= info.chief
    if (info.episodes && p.episodes === 1) p.episodes = info.episodes
    p.files.push({ ...f, translation: info.translation, date: info.date })
    const best = p.files
      .filter((x) => x.date && !isEnglish(x))
      .sort((a, b) => Number(b.translation) - Number(a.translation) || b.date.localeCompare(a.date))[0]
    if (best && !p.locked) {
      if (p.schedule === p.start) p.schedule = best.date
      p.start = p.original = best.date
    }
    db.seen.push(f.hash)
    count++
  }
  return { count, assigned, merged }
}
export function move(p: Project, stage: Stage, dir = p.dir, day = today()) {
  if (stage === 'discard') p.previous = p.stage
  if (stage === 'pool') {
    dir = ''
    p.film = ''
    delete p.formerDirector
  }
  if (dir) delete p.formerDirector
  if (stage === 'film' && p.stage !== 'done') {
    p.film = day
    p.hidden = false
  }
  if (stage === 'active' && p.stage === 'film') p.film = ''
  p.dir = dir
  p.stage = stage
}
export function weekTotal(db: DB, day: string) {
  let mon = monday(day)
  return db.projects
    .filter((p) => ['film', 'done'].includes(p.stage) && p.film >= mon && p.film <= add(mon, 6))
    .reduce((n, p) => n + p.episodes, 0)
}
export function csv(source: DB) {
  const db = visibleWorkspace(source)
  const rows = [
    [
      '编号',
      '剧名',
      '集数',
      '阶段',
      '导演',
      '主编',
      '编剧',
      '原起算日',
      '起算日',
      '截止日',
      '排期',
      '交片日',
      '资产',
      '剪辑',
      '备注',
      '文件',
    ],
    ...db.projects.map((p) => [
      projectCode(p.code),
      p.title,
      p.episodes,
      stages[p.stage],
      p.formerDirector || groupName(db, p.dir),
      p.chief,
      p.writer,
      p.original,
      p.start,
      due(p),
      p.schedule,
      p.film,
      ...['a', 'e'].map((k) =>
        db.tasks
          .filter((t) => t.pid === p.id && t.group.startsWith(k))
          .map(
            (t) => groupName(db, t.group) + ' · ' + ownerName(db, t) + (t.done ? ' 已完成' : ' 进行中'),
          )
          .join('、'),
      ),
      p.notes,
      p.files.map(fileLabel).join('、'),
    ]),
  ]
  return (
    '\uFEFF' +
    rows
      .map((r) =>
        r
          .map(
            (v) =>
              '"' +
              String(v)
                .replace(/^[\s]*[=+@-]/, "'$&")
                .replaceAll('"', '""') +
              '"',
          )
          .join(','),
      )
      .join('\r\n')
  )
}

export const participants = (t: Task): string[] =>
  t.assignee ? [t.assignee, ...(t.helpers || [])] : t.helpers || []
export function helperNames(db: DB, t: Task) {
  return [
    ...(t.helpers || []).map((id) => db.members.find((m) => m.id === id)?.name),
    ...(t.formerHelpers || []).map((n) => n + '（原成员）'),
  ]
    .filter(Boolean)
    .join('、')
}
export const scopeLabel = (t: Task) =>
  [
    t.taskType,
    t.step !== t.taskType ? t.step : '',
    t.fromEp && '第' + t.fromEp + (t.toEp !== t.fromEp ? '–' + t.toEp : '') + '集',
  ]
    .filter(Boolean)
    .join(' · ')
export const paused = (p: Project) => p.stage === 'pool' || p.stage === 'discard'
export function relocate(t: Task, day: string) {
  const length = diff(t.end || t.day, t.day)
  return { ...t, day, end: length ? add(day, length) : undefined }
}
export function splitTask(db: DB, t: Task, cut: number) {
  if (t.submission) throw Error('已提交的任务不能拆分，请新建任务')
  const max = db.projects.find((p) => p.id === t.pid)!.episodes
  const first = t.fromEp || 1,
    last = t.toEp || max
  if (!Number.isInteger(cut) || cut < first || cut >= last || first < 1 || last > max || t.done)
    throw Error('拆分点必须在未完成的集数区间内，且小于最后一集')
  const total = t.hours ?? 1
  const left = Math.round(((total * (cut - first + 1)) / (last - first + 1)) * 100) / 100
  const right = Math.round((total - left) * 100) / 100
  if (!left || !right) throw Error('工时过小，请先调整预计工时')
  const index = db.tasks.findIndex((x) => x.id === t.id)
  if (index < 0) throw Error('任务已失效')
  db.tasks.splice(
    index,
    1,
    { ...t, fromEp: first, toEp: cut, hours: left },
    { ...t, id: uid(), fromEp: cut + 1, toEp: last, hours: right },
  )
}
export function workload(db: DB, member: Member, day: string) {
  const week = monday(day),
    end = add(week, 6)
  const stagesById = new Map(db.projects.map((p) => [p.id, p]))
  const list = db.tasks.filter(
    (t) => !stagesById.get(t.pid)?.deletedAt && participants(t).includes(member.id),
  )
  const open = list.filter((t) => !t.done && !paused(stagesById.get(t.pid)!))
  const busy = open.filter((t) => t.day <= end && (t.end || t.day) >= week)
  const used = busy.reduce((n, t) => {
    const last = t.end || t.day
    const span = diff(last, t.day) + 1
    return n + ((t.hours ?? 1) * (diff(last < end ? last : end, t.day > week ? t.day : week) + 1)) / span
  }, 0)
  const done = list.filter((t) => t.done).length
  const cap = member.capacity ?? 40
  return {
    week,
    cap,
    used: Math.round(used * 100) / 100,
    open: open.length,
    done,
    paused: list.length - open.length - done,
    total: list.length,
    busy,
  }
}
export function conflicts(db: DB, t: Task) {
  if (t.done || !t.day || (t.end && t.end < t.day)) return []
  const projects = new Map(db.projects.map((p) => [p.id, p]))
  if (projects.has(t.pid) && paused(projects.get(t.pid)!)) return []
  const out: string[] = []
  const next = { ...db, tasks: [...db.tasks.filter((v) => v.id !== t.id), t] }
  for (const id of participants(t)) {
    const m = db.members.find((m) => m.id === id)
    if (!m) continue
    const other = db.tasks.filter(
      (v) =>
        v.id !== t.id &&
        !v.done &&
        participants(v).includes(id) &&
        !paused(projects.get(v.pid)!) &&
        v.day <= (t.end || t.day) &&
        (v.end || v.day) >= t.day,
    )
    if (other.length)
      out.push(
        m.name +
          ' 同期还有 ' +
          other.length +
          ' 条任务，包括《' +
          projects.get(other[0].pid)!.title +
          '》',
      )
    // Capacity can change only at a task boundary week or in the full week following it.
    const weeks = new Set([monday(t.day), monday(t.end || t.day)])
    for (const v of [
      ...other,
      t,
      ...db.tasks.filter(
        (v) =>
          !v.done &&
          participants(v).includes(id) &&
          v.day <= add(monday(t.end || t.day), 6) &&
          (v.end || v.day) >= monday(t.day),
      ),
    ]) {
      weeks.add(monday(v.day))
      weeks.add(add(monday(v.day), 7))
      weeks.add(monday(v.end || v.day))
    }
    for (const week of [...weeks].sort()) {
      if (week < monday(t.day) || week > monday(t.end || t.day)) continue
      const w = workload(next, m, week)
      if (w.used > w.cap) {
        out.push(m.name + ' 在 ' + week + ' 当周预计 ' + w.used + ' 小时，超过可用 ' + w.cap + ' 小时')
        break
      }
    }
  }
  return out
}
const taskKey = (t: Task) =>
  JSON.stringify(
    Object.entries(t)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
export function taskChanges(old: DB, db: DB) {
  const changes: Change[] = []
  const prior = new Map(old.tasks.map((t) => [t.id, t]))
  const label = (b: DB, t: Task) =>
    [groupName(b, t.group), ownerName(b, t), helperNames(b, t)].filter(Boolean).join(' · ')
  for (const t of db.tasks) {
    const v = prior.get(t.id)
    if (
      !v ||
      v.group === 's' ||
      (v.assignee === t.assignee &&
        v.group === t.group &&
        JSON.stringify(v.helpers || []) === JSON.stringify(t.helpers || []))
    )
      continue
    const p = db.projects.find((p) => p.id === t.pid)
    changes.push({
      before: v,
      after: structuredClone(t),
      description: [p?.title, t.day, scopeLabel(t), label(old, v) + ' → ' + label(db, t)]
        .filter(Boolean)
        .join(' · '),
    })
  }
  return changes
}
export function canUndo(db: DB, l: Journal) {
  return (
    !l.undone &&
    !!l.changes?.length &&
    l.changes.every(({ before, after }) => {
      const v = db.tasks.find((t) => t.id === after.id)
      return (
        v &&
        !db.projects.some((p) => p.id === v.pid && p.deletedAt) &&
        taskKey(v) === taskKey(after) &&
        (isPending(before.group) || db.groups.some((g) => g.id === before.group)) &&
        participants(before).every((id) =>
          db.members.some((m) => m.id === id && m.group === before.group),
        )
      )
    })
  )
}
export function undoDispatch(db: DB, i: number) {
  const log = db.logs[i]
  if (!canUndo(db, log)) throw Error('相关任务或成员已变动，无法安全撤销')
  for (const { before, after } of log.changes!) {
    const t = db.tasks.find((t) => t.id === after.id)!
    for (const key of ['group', 'assignee', 'helpers', 'formerHelpers', 'formerAssignee'] as const) {
      delete t[key]
      if (before[key] != null) Object.assign(t, { [key]: before[key] })
    }
  }
  log.undone = true
  assertAssignments(db)
}
