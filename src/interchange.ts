import { catalog } from './taskFlow'
import {
  add,
  addGroup,
  assertAssignments,
  blank,
  date,
  groups,
  iso,
  monday,
  pendingId,
  projectCode,
  roster,
  saveMember,
  stages,
  today,
  uid,
  type DB,
  type GroupKind,
  type Project,
  type Stage,
  type Task,
} from './model'
import type ExcelJS from 'exceljs'
type Row = Record<string, string>
export type Preview = { db: DB; lines: string[]; warnings: string[]; summary: string; changed: boolean }
const str = (v: unknown) => String(v ?? '').trim()
const valid = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d) && iso(date(d)) === d
const list = (v: string) => v?.split(/\r?\n/).map(str).filter(Boolean) || []
const notes = (tags?: { text: string }[]) =>
  Array.isArray(tags)
    ? tags
        .map((t) => str(t.text))
        .filter(Boolean)
        .join(' · ')
    : ''
type Bundle = {
  projects: Row[]
  tasks: Row[]
  members: Row[]
  weeks: Row[]
  marks?: Row[]
  groups?: Row[]
}
function rows(sheet?: ExcelJS.Worksheet) {
  const output: Row[] = []
  if (!sheet) return output
  const headers = new Map<number, string>()
  sheet.getRow(1).eachCell((cell, n) => headers.set(n, cell.text.trim()))
  sheet.eachRow((row, i) => {
    if (i === 1) return
    const result: Row = Object.create(null)
    for (const [n, h] of headers) {
      const cell = row.getCell(n)
      if (cell.formula || cell.type === 10)
        throw Error(sheet.name + ' 第 ' + i + ' 行包含公式或错误，请先粘贴为值')
      result[h] = cell.value instanceof Date ? cell.value.toISOString().slice(0, 10) : str(cell.text)
    }
    if (Object.values(result).some(Boolean)) output.push(result)
  })
  return output
}
export async function readLedger(db: DB, file: File) {
  if (file.name.toLowerCase().endsWith('.json')) return legacyPreview(db, JSON.parse(await file.text()))
  const { default: Excel } = await import('exceljs')
  const wb = new Excel.Workbook()
  await wb.xlsx.load(await file.arrayBuffer())
  const sheet = wb.getWorksheet('项目清单') || wb.worksheets[0]
  if (
    !sheet ||
    !Array.from(sheet.getRow(1).values as unknown[])
      .map(str)
      .includes('剧名')
  )
    throw Error('请选择含「剧名」表头的项目清单，建议使用本应用导出的 Excel 模板')
  return preview(db, {
    projects: rows(sheet),
    tasks: rows(wb.getWorksheet('任务明细')),
    members: rows(wb.getWorksheet('成员分工')),
    weeks: rows(wb.getWorksheet('周交片')),
  })
}
type Legacy = {
  projects: {
    id: string
    name: string
    ep: number
    g: string
    stage: string
    writer?: string
    chiefEditor?: string
    originalStart?: string
    start?: string
    calDate?: string
    filmDate?: string
    submittedAt?: string
    note?: string
    noteTags?: { text: string }[]
    filmNoteTags?: { text: string }[]
    files?: { name: string }[]
  }[]
  dirs?: Row
  teamNames?: Row
  filmWeekActuals?: Row
  teamItems?: {
    sourceId: string
    scope: string
    date: string
    state: string
    noteTags?: { text: string }[]
  }[]
  calPastes?: { sourceId: string; scope: string; date: string; pairId?: string; tag?: string }[]
  dayNotes?: Record<string, Record<string, { text: string }[]>>
  teamCalNotes?: Legacy['dayNotes']
  calMarks?: Record<string, Row>
  teamCalMarks?: Record<string, Row>
}
export function legacyPreview(db: DB, data: Legacy) {
  if (
    !data ||
    !Array.isArray(data.projects) ||
    !data.projects.every((p) => p && typeof p.name === 'string')
  )
    throw Error('需要原版 1.17 的 state.json，场记备份请走恢复入口')
  const bundle: Bundle = { projects: [], tasks: [], members: [], weeks: [], groups: [], marks: [] }
  const dirs = data.dirs || {},
    team = data.teamNames || {}
  const name = (k: string) => str(team[k]) || (k.startsWith('a') ? '资产' : '剪辑') + k.slice(1) + '组'
  for (const k of Object.keys(dirs)) bundle.groups!.push({ 类别: 'd', 名称: str(dirs[k]) })
  for (const k of Object.keys(team)) bundle.groups!.push({ 类别: k[0], 名称: name(k) })
  for (const p of data.projects) {
    bundle.projects.push({
      编号: str(p.id),
      项目标识: str(p.id),
      剧名: str(p.name),
      集数: str(p.ep),
      导演: str(dirs[p.g]),
      阶段: p.stage === 'dir' ? 'active' : p.stage,
      主编: str(p.chiefEditor),
      编剧: str(p.writer),
      原起算日: str(p.originalStart),
      起算日: str(p.start),
      排期展示日: str(p.calDate || p.start),
      交片日: str(p.filmDate || p.submittedAt?.slice(0, 10)),
      隐藏交片: p.filmDate ? '否' : '是',
      项目备注: [str(p.note), notes(p.noteTags), notes(p.filmNoteTags)].filter(Boolean).join('\n'),
      关联文件: (p.files || []).map((f) => str(f.name)).join('\n'),
    })
  }
  for (const t of data.teamItems || [])
    bundle.tasks.push({
      项目标识: str(t.sourceId),
      部门: t.scope.startsWith('a') ? '资产' : '剪辑',
      小组: name(t.scope),
      任务日期: str(t.date),
      状态: /完成/.test(t.state) ? '已完成' : '未完成',
      任务备注: notes(t.noteTags),
    })
  const seen = new Set<string>()
  for (const t of data.calPastes || []) {
    if (t.pairId && seen.has(t.pairId)) continue
    if (t.pairId) seen.add(t.pairId)
    bundle.tasks.push({
      项目标识: str(t.sourceId),
      部门: '制作排期',
      任务日期: str(t.date),
      任务备注: str(t.tag),
    })
  }
  for (const [mon, n] of Object.entries(data.filmWeekActuals || {}))
    bundle.weeks.push({ 周日: valid(mon) ? add(monday(mon), 6) : '', 实际集数: str(n) })
  for (const [marks, texts, department] of [
    [data.calMarks, data.dayNotes, false],
    [data.teamCalMarks, data.teamCalNotes, true],
  ] as const) {
    for (const k of new Set([...Object.keys(marks || {}), ...Object.keys(texts || {})])) {
      for (const day of new Set([...Object.keys(marks?.[k] || {}), ...Object.keys(texts?.[k] || {})])) {
        bundle.marks!.push({
          类别: department ? k[0] : 'd',
          名称: department ? name(k) : k === 'all' ? '' : str(dirs[k]),
          日期: day,
          颜色: str(marks?.[k]?.[day]),
          文字: notes(texts?.[k]?.[day]),
        })
      }
    }
  }
  return preview(db, bundle)
}
export function preview(db: DB, bundle: Bundle): Preview {
  const b = structuredClone(db),
    warnings: string[] = [],
    lines: string[] = []
  const lookup = new Map<string, Project>()
  const group = (k: GroupKind, n: string) => {
    if (!n || n === '未分配' || n === '待分配') return ''
    return (groups(b, k).find((g) => g.name === n || g.aliases.includes(n)) || addGroup(b, k, n)).id
  }
  const member = (g: string, n: string) => roster(b, g).find((m) => m.name === n) || saveMember(b, g, n)
  for (const r of bundle.groups || [])
    if (['d', 'a', 'e'].includes(r.类别)) group(r.类别 as GroupKind, r.名称)
  for (const r of bundle.members) {
    if (!r.成员 || !r.小组 || !['资产', '剪辑'].includes(r.部门)) {
      warnings.push('跳过缺少部门、组别或姓名的成员行')
      continue
    }
    const g = group(r.部门 === '资产' ? 'a' : 'e', r.小组)
    if (!g || roster(b, g).some((m) => m.name === r.成员)) continue
    const m = member(g, r.成员)
    if (r.每周可用工时 && +r.每周可用工时 >= 0 && +r.每周可用工时 <= 168) m.capacity = +r.每周可用工时
  }
  const keys = new Set<string>()
  for (const r of bundle.projects) {
    const title = str(r.剧名),
      code = projectCode(str(r.编号))
    if (!title) {
      warnings.push('跳过空剧名')
      continue
    }
    const current = b.projects.find((p) => code && projectCode(p.code) === code)
    if (current) {
      if (current.deletedAt) {
        warnings.push(code + ' 在剧本回收站，请先恢复后再导入')
        continue
      }
      warnings.push('跳过已存在编号 ' + code + ' · ' + title + '，保留《' + current.title + '》及其排期')
      continue
    }
    if (r.项目标识 && keys.has(r.项目标识)) {
      warnings.push('跳过重复项目标识 · ' + title)
      continue
    }
    if (!code) warnings.push(title + ' 缺少编号')
    if (b.projects.some((p) => p.title === title)) {
      if (!code) {
        warnings.push('跳过缺编号的重名项目 · ' + title)
        continue
      }
      warnings.push(title + ' 与已有项目同名，将按不同编号新增')
    }
    const p = blank()
    const start = r.起算日 || r.原起算日
    if (!valid(start)) warnings.push(title + ' 缺少有效起算日，暂用今天')
    if (!Number.isInteger(+r.集数) || +r.集数 < 1 || +r.集数 > 9999)
      warnings.push(title + ' 集数无效，暂记 1 集')
    else p.episodes = +r.集数
    p.title = title
    p.code = code
    p.start = valid(start) ? start : today()
    p.original = valid(r.原起算日) ? r.原起算日 : p.start
    p.locked = true
    if (r.排期展示日 && !valid(r.排期展示日)) warnings.push(title + ' 排期日期无效，改用起算日')
    p.schedule = valid(r.排期展示日) ? r.排期展示日 : r.排期展示日 === '' ? '' : p.start
    if (valid(r.截止日) && r.截止日 !== add(p.start, 30))
      warnings.push(title + ' 截止日期冲突，按起算日加 30 天计算')
    if (p.schedule && p.schedule < p.start) warnings.push(title + ' 排期早于起算日，请核对')
    p.writer = r.编剧 || ''
    p.chief = r.主编 || ''
    p.notes = r.项目备注 || ''
    if (r.关联文件)
      p.notes += [p.notes ? '\n' : '', '原关联文件 · ', list(r.关联文件).join('、')].join('')
    p.dir = r.历史导演 ? '' : group('d', r.导演)
    const mapped = (Object.keys(stages) as Stage[]).find((k) => k === r.阶段 || stages[k] === r.阶段)
    if (!mapped && r.阶段) warnings.push(title + ' 阶段无法识别，按导演信息推断')
    p.stage = mapped || (p.dir ? 'active' : 'pool')
    if (p.stage === 'active' && !p.dir) {
      warnings.push(title + ' 缺少导演，转入剧本池')
      p.stage = 'pool'
    }
    if (p.stage === 'done' || p.stage === 'film') {
      if (!p.dir) p.formerDirector = r.历史导演 || '原导演未记录'
      if (!valid(r.交片日)) warnings.push(title + ' 缺少交片日，暂用起算日')
      p.film = valid(r.交片日) ? r.交片日 : p.start
      p.hidden = r.隐藏交片 === '是'
      if (p.film < p.start) warnings.push(title + ' 交片日早于起算日，请核对')
    }
    if (p.stage === 'pool') p.dir = ''
    if (p.stage === 'discard') p.previous = p.dir ? 'active' : 'pool'
    if (r.项目标识) {
      keys.add(r.项目标识)
      lookup.set('id' + r.项目标识, p)
    }
    if (code) lookup.set('code' + code, p)
    lookup.set('title' + title, p)
    lines.push([code, title, stages[p.stage], p.start].filter(Boolean).join(' · '))
    b.projects.push(p)
  }
  for (const r of bundle.tasks) {
    const p = lookup.get(
      r.项目标识 ? 'id' + r.项目标识 : r.编号 ? 'code' + projectCode(r.编号) : 'title' + r.剧名,
    )
    if (!p || !valid(r.任务日期) || !['资产', '剪辑', '制作排期'].includes(r.部门)) {
      warnings.push('跳过任务，未关联新项目或日期、部门无效 · ' + (r.剧名 || r.项目标识 || r.编号 || ''))
      continue
    }
    const k = r.部门 === '资产' ? 'a' : 'e'
    const g = r.部门 === '制作排期' ? 's' : group(k, r.小组) || pendingId(k)
    const t: Task = {
      id: uid(),
      pid: p.id,
      group: g,
      day: r.任务日期,
      done: r.状态 === '已完成',
      notes: r.任务备注 || '',
    }
    if (g !== 's') {
      if (r.结束日期 && (!valid(r.结束日期) || r.结束日期 < t.day)) {
        warnings.push(p.title + ' 任务日期冲突，跳过该任务')
        continue
      }
      t.end = r.结束日期 || t.day
      t.step = r.工序 || r.任务名称 || ''
      if (r.任务类型) {
        if (r.任务类型.length > 32 || /[\r\n]/.test(r.任务类型)) {
          warnings.push('已忽略无效任务类型 · ' + p.title)
        } else {
          t.taskType = r.任务类型
          if (!catalog(b).some((n) => n.toLowerCase() === t.taskType!.toLowerCase()))
            b.taskTypes = [...catalog(b), t.taskType]
        }
      }
      if (
        r.提交时间 &&
        !Number.isNaN(Date.parse(r.提交时间)) &&
        r.提交人 &&
        (r.提交说明 || r.成果位置 || r.交付文件)
      ) {
        t.submission = {
          by: r.提交人.slice(0, 80),
          at: new Date(r.提交时间).toISOString(),
          text: r.提交说明?.slice(0, 2000) || '',
          location: r.成果位置?.slice(0, 2048) || '',
          feedback: r.验收意见?.slice(0, 2000) || undefined,
          reviewedAt: r.验收时间?.slice(0, 80) || undefined,
        }
        if (r.交付文件)
          t.submission.text = ('原附件（仅文件名） · ' + r.交付文件 + '\n' + t.submission.text).slice(
            0,
            2000,
          )
      }
      if (r.起始集 || r.结束集) {
        if (
          !Number.isInteger(+r.起始集) ||
          !Number.isInteger(+r.结束集) ||
          +r.起始集 < 1 ||
          +r.起始集 > +r.结束集 ||
          +r.结束集 > p.episodes
        ) {
          warnings.push(p.title + ' 集数越界，跳过该任务')
          continue
        }
        t.fromEp = +r.起始集
        t.toEp = +r.结束集
      }
      const hours = Number(r['预计工时/人'])
      t.hours = Number.isFinite(hours) && hours > 0 ? hours : 1
      const n = r.负责人
      if (r.原负责人) t.formerAssignee = r.原负责人
      else if (n?.endsWith('（原成员）')) t.formerAssignee = n.slice(0, -5)
      else if (n?.startsWith('待指派（原 ')) t.formerAssignee = n.slice(6, -1)
      else if (n && n !== '待指派' && g !== pendingId(k)) t.assignee = member(g, n).id
      if (g !== pendingId(k))
        t.helpers = Array.from(new Set(list(r.协作成员).map((n) => member(g, n).id))).filter(
          (id) => id !== t.assignee,
        )
      t.formerHelpers = list(r.原协作成员)
    }
    b.tasks.push(t)
  }
  let added = 0
  for (const r of bundle.weeks) {
    if (!r.实际集数) continue
    if (
      !valid(r.周日) ||
      date(r.周日).getDay() !== 0 ||
      !Number.isInteger(+r.实际集数) ||
      +r.实际集数 < 0 ||
      +r.实际集数 > 4294967295
    ) {
      warnings.push('跳过无效交片统计 · ' + r.周日)
      continue
    }
    if (b.actual[r.周日] != null) {
      if (b.actual[r.周日] !== +r.实际集数) warnings.push(r.周日 + ' 实交集数冲突，保留已有值')
      continue
    }
    b.actual[r.周日] = +r.实际集数
    added++
  }
  for (const r of bundle.marks || []) {
    if (!valid(r.日期) || !['a', 'e', 'd'].includes(r.类别)) {
      warnings.push('跳过无效标注 · ' + r.日期)
      continue
    }
    const k = r.类别 as GroupKind,
      g = group(k, r.名称)
    const key = (k === 'd' ? 's' + g : g) + ':' + r.日期
    if (b.marks[key]) {
      warnings.push(r.日期 + ' 已有标注，保留原记录')
      continue
    }
    b.marks[key] = { text: r.文字, color: /^#[0-9a-f]{6}$/i.test(r.颜色) ? r.颜色 : '#7356e8' }
    added++
  }
  assertAssignments(b)
  const count = b.projects.length - db.projects.length,
    people = b.members.length - db.members.length,
    teams = b.groups.length - db.groups.length
  const summary =
    '新增 ' +
    count +
    ' 部剧目、' +
    (b.tasks.length - db.tasks.length) +
    ' 条任务、' +
    teams +
    ' 个分组、' +
    people +
    ' 名成员、' +
    added +
    ' 条统计或标注'
  return { db: b, lines, warnings, summary, changed: !!(count + people + added + teams) }
}
