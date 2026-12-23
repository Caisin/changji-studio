import { invoke, isTauri } from '@tauri-apps/api/core'
type Directory = { active: string; rows: { id: string; name: string }[] }
export let directory: Directory = { active: 'main', rows: [{ id: 'main', name: '我的工作室' }] }
export function scoped(key: string) {
  return directory.active === 'main' ? key : key + ':' + directory.active
}
export async function loadDirectory() {
  if (isTauri()) {
    directory = await invoke<Directory>('studios', { op: 'list', studio: '', target: '' })
  } else {
    const data = localStorage.getItem('studio-directory')
    if (data) directory = JSON.parse(data)
  }
  if (!directory?.rows?.some((s) => s.id === directory.active)) throw Error('工作室清单无效')
}
export async function activateStudio(op: 'create' | 'open', target: string) {
  let id: string
  if (isTauri()) {
    id = await invoke<string>('studios', { op, target, studio: directory.active })
  } else {
    const name = target.trim()
    if (
      op === 'create' &&
      (!name ||
        name.length > 32 ||
        name === '示例工作室' ||
        directory.rows.some((s) => s.name.toLowerCase() === name.toLowerCase()))
    )
      throw Error('请使用未占用的工作室名称')
    if (op === 'open' && !directory.rows.some((s) => s.id === target)) throw Error('工作室不存在')
    id = op === 'create' ? crypto.randomUUID() : target
    const rows = op === 'create' ? [...directory.rows, { id, name }] : directory.rows
    localStorage.setItem('studio-directory', JSON.stringify({ active: id, rows }))
  }
  localStorage.setItem('mode', 'real')
  localStorage.setItem('joined-mode', 'off')
  window.location.reload()
}
