import { directory, scoped } from './studios'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { type DB, type Source, empty, projectCode } from './model'
export const native = isTauri()
export type View = { db: DB | null; root: string; missing: string[]; warning?: string }
export type Batch = { files: Source[]; skipped: number }
export async function io<T = unknown>(op: string, payload: unknown = null): Promise<T> {
  if (native) return invoke<T>('workspace', { op, payload, studio: directory.active })
  if (op === 'save')
    localStorage.setItem(
      scoped('local-db'),
      JSON.stringify({ ...(payload as DB), rev: (payload as DB).rev + 1 }),
    )
  if (op === 'load' || op === 'save')
    return {
      db: JSON.parse(localStorage.getItem(scoped('local-db')) || 'null'),
      root: '浏览器预览',
      missing: [],
    } as T
  if (op === 'csv' || op === 'xlsx') {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([op === 'xlsx' ? new Uint8Array(payload as number[]) : String(payload)]),
    )
    a.download = '剧本统筹.' + op
    a.click()
    URL.revokeObjectURL(a.href)
    return true as T
  }
  if (op === 'scan') return { files: [], skipped: 0 } as T
  throw Error('文件管理请使用桌面版')
}
export function validate(d: DB | null) {
  if (!d) return empty()
  d.members ??= []
  if (
    d.version !== 1 ||
    !Array.isArray(d.members) ||
    !Array.isArray(d.groups) ||
    !Array.isArray(d.projects) ||
    !Array.isArray(d.tasks) ||
    !Array.isArray(d.seen) ||
    !Array.isArray(d.logs) ||
    !d.marks ||
    !d.actual
  )
    throw Error('数据格式无效')
  for (const p of d.projects) if (p.code && /AIGC/i.test(p.code)) p.code = projectCode(p.code)
  return d
}
