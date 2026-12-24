import { statusOf, taskType } from './taskFlow'
// Loaded only on export. All inputs are local, and user text is always a literal cell value.
import ExcelJS from 'exceljs'
import {
  type DB,
  fileLabel,
  projectCode,
  visibleWorkspace,
  groupName,
  ownerName,
  stages,
  due,
  today,
  weekTotal,
  monday,
  add,
  participants,
  workload,
  paused,
} from './model'

type Cell = string | number | Date | null
const day = (iso: string) => (iso ? new Date(iso + 'T00:00:00Z') : null)

export async function excelBytes(source: DB) {
  const db = visibleWorkspace(source)
  const wb = new ExcelJS.Workbook()
  wb.creator = '场记统筹'
  const makeSheet = (
    title: string,
    headers: string[],
    widths: number[],
    rows: Cell[][],
    color: string,
  ) => {
    const sheet = wb.addWorksheet(title, {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }],
      properties: { tabColor: { argb: color } },
    })
    sheet.columns = widths.map((width) => ({ width }))
    const head = sheet.addRow(headers)
    head.height = 28
    head.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11, name: 'Microsoft YaHei' }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }
      cell.alignment = { vertical: 'middle', horizontal: 'center' }
    })
    rows.forEach((values, i) => {
      if (values.some((value) => typeof value === 'string' && value.length > 32767))
        throw Error(title + '第 ' + (i + 2) + ' 行文字超过 Excel 单元格长度，请缩短备注后重试')
      const row = sheet.addRow(values)
      row.eachCell({ includeEmpty: true }, (cell, j) => {
        if (cell.value instanceof Date) cell.numFmt = 'yyyy-mm-dd'
        cell.alignment = {
          vertical: 'middle',
          wrapText: true,
          horizontal: typeof cell.value === 'number' ? 'right' : 'left',
        }
        cell.font = {
          name: 'Microsoft YaHei',
          size: 10,
          color: { argb: cell.value === '待指派' ? 'FFAC5716' : 'FF262F47' },
        }
        if (i % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F5FB' } }
      })
      row.height = Math.min(
        360,
        Math.max(
          24,
          ...values.map((v, j) =>
            typeof v === 'string'
              ? v
                  .split('\n')
                  .reduce(
                    (lines, line) => lines + Math.max(1, Math.ceil((line.length * 2) / widths[j])),
                    0,
                  ) *
                  17 +
                4
              : 24,
          ),
        ),
      )
    })
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, rows.length + 1), column: headers.length },
    }
  }
  const projects = new Map(db.projects.map((p) => [p.id, p]))
  const tasks = db.tasks.filter((t) => t.group !== 's')
  const department = (id: string) => (id.startsWith('a') ? '资产' : '剪辑')
  const byProject = new Map<string, typeof tasks>()
  const byMember = new Map<string, typeof tasks>()
  for (const t of tasks) {
    if (!byProject.has(t.pid)) byProject.set(t.pid, [])
    byProject.get(t.pid)!.push(t)
    for (const id of participants(t)) {
      if (!byMember.has(id)) byMember.set(id, [])
      byMember.get(id)!.push(t)
    }
  }
  const summary = (id: string, k: string) =>
    [
      ...new Set(
        (byProject.get(id) || [])
          .filter((t) => t.group.startsWith(k))
          .map((t) => groupName(db, t.group) + ' · ' + ownerName(db, t) + (t.done ? '（完成）' : '')),
      ),
    ].join('\n')
  makeSheet(
    '项目清单',
    [
      '编号',
      '剧名',
      '集数',
      '阶段',
      '导演',
      '资产组与负责人',
      '剪辑组与负责人',
      '主编',
      '编剧',
      '原起算日',
      '起算日',
      '截止日',
      '排期展示日',
      '交片日',
      '项目备注',
      '关联文件',
      '项目标识',
      '历史导演',
      '隐藏交片',
    ],
    [18, 28, 10, 13, 18, 30, 30, 18, 18, 16, 16, 16, 16, 16, 42, 46, 40, 18, 14],
    db.projects.map((p) => [
      projectCode(p.code),
      p.title,
      p.episodes,
      stages[p.stage],
      p.formerDirector || groupName(db, p.dir),
      summary(p.id, 'a'),
      summary(p.id, 'e'),
      p.chief,
      p.writer,
      day(p.original),
      day(p.start),
      day(due(p)),
      day(p.schedule),
      day(p.film),
      p.notes,
      p.files.map(fileLabel).join('\n'),
      p.id,
      p.formerDirector || '',
      p.hidden ? '是' : '否',
    ]),
    'FF5242A8',
  )
  makeSheet(
    '任务明细',
    [
      '编号',
      '剧名',
      '部门',
      '小组',
      '负责人',
      '任务日期',
      '状态',
      '项目阶段',
      '任务备注',
      '工序',
      '起始集',
      '结束集',
      '结束日期',
      '预计工时/人',
      '协作成员',
      '原协作成员',
      '项目标识',
      '原负责人',
      '任务类型',
      '提交说明',
      '成果位置',
      '提交人',
      '提交时间',
      '验收意见',
      '验收时间',
      '交付文件',
    ],
    [
      18, 28, 12, 22, 24, 16, 14, 15, 45, 22, 12, 12, 16, 18, 24, 24, 40, 18, 18, 44, 42, 16, 28, 40, 28,
      32,
    ],
    tasks
      .slice()
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((t) => {
        const p = projects.get(t.pid)!
        return [
          projectCode(p.code),
          p.title,
          department(t.group),
          groupName(db, t.group),
          ownerName(db, t),
          day(t.day),
          t.submission ? statusOf(t) : t.done ? '已完成' : paused(p) ? '暂停' : '未完成',
          stages[p.stage],
          t.notes,
          t.step || '',
          t.fromEp ?? null,
          t.toEp ?? null,
          day(t.end || t.day),
          t.hours ?? 1,
          (t.helpers || []).map((id) => db.members.find((m) => m.id === id)?.name).join('\n'),
          (t.formerHelpers || []).join('\n'),
          p.id,
          t.formerAssignee || '',
          taskType(t),
          t.submission?.text || '',
          t.submission?.location || '',
          t.submission?.by || '',
          t.submission?.at || '',
          t.submission?.feedback || '',
          t.submission?.reviewedAt || '',
          t.submission?.file?.name || '',
        ]
      }),
    'FF176D74',
  )
  makeSheet(
    '成员分工',
    [
      '部门',
      '小组',
      '成员',
      '执行中任务',
      '已完成任务',
      '任务总数',
      '暂停任务',
      '每周可用工时',
      '本周预计工时',
      '本周周一',
    ],
    [12, 22, 22, 16, 16, 16, 16, 18, 18, 16],
    db.members.map((m) => {
      const list = byMember.get(m.id) || [],
        w = workload({ ...db, tasks: list }, m, today())
      return [
        department(m.group),
        groupName(db, m.group),
        m.name,
        w.open,
        w.done,
        w.total,
        w.paused,
        w.cap,
        w.used,
        day(w.week),
      ]
    }),
    'FF2B528C',
  )
  const sundays = new Set([
    ...Object.keys(db.actual),
    ...db.projects
      .filter((p) => ['done', 'film'].includes(p.stage) && p.film)
      .map((p) => add(monday(p.film), 6)),
  ])
  makeSheet(
    '周交片',
    ['周一', '周日', '提交集数', '实际集数', '统计截至'],
    [18, 18, 16, 16, 18],
    [...sundays]
      .sort()
      .map((d) => [day(add(d, -6)), day(d), weekTotal(db, d), db.actual[d] ?? null, day(today())]),
    'FF66528C',
  )
  return new Uint8Array(await wb.xlsx.writeBuffer())
}
