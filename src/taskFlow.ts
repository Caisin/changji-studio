import { today, uid, type Task, type DB } from './model'

export type Submission = {
  text: string
  location: string
  at: string
  by: string
  feedback?: string
  reviewedAt?: string
  file?: { id: string; name: string; size: number }
}
export const defaultTypes = ['资产', '剪辑', '顺场', '配音', '字幕', '质检']
export const taskType = (t: Task) => t.taskType || (t.group.startsWith('a') ? '资产' : '剪辑')
export const taskName = (t: Task) => t.step?.trim() || taskType(t) + '任务'
export const pendingReview = (t: Task) => !!t.submission && !t.done && !t.submission.feedback
export const statusOf = (t: Task) =>
  t.done ? '已完成' : pendingReview(t) ? '待验收' : t.submission?.feedback ? '已退回' : '进行中'
export function catalog(db: DB) {
  return db.taskTypes ?? defaultTypes
}
export function checkTypes(names: string[]) {
  const clean = names.map((n) => n.trim())
  if (clean.some((n) => !n || n.length > 32 || /[\r\n]/.test(n)))
    throw Error('请填写 1–32 个字符的任务类型')
  if (new Set(clean.map((n) => n.toLowerCase())).size !== clean.length) throw Error('任务类型不能重名')
  return clean
}
export function newTask(pid: string, group: string, type: string): Task {
  return { id: uid(), pid, group, step: '', taskType: type, day: today(), done: false, notes: '' }
}
export function submitTask(t: Task, text: string, location: string, by: string) {
  if (t.done || pendingReview(t)) throw Error('任务已提交或完成')
  if (!text.trim() && !location.trim()) throw Error('请填写提交说明或成果位置')
  t.submission = { text: text.trim(), location: location.trim(), by, at: new Date().toISOString() }
}
export function reviewTask(t: Task, pass: boolean, feedback: string) {
  if (!t.submission || !pendingReview(t)) throw Error('当前任务不在待验收状态')
  if (!pass && !feedback.trim()) throw Error('退回时请填写修改意见')
  t.submission = { ...t.submission, feedback: feedback.trim(), reviewedAt: new Date().toISOString() }
  t.done = pass
}
