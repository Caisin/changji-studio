import { directory } from './studios'
import { invoke } from '@tauri-apps/api/core'
export type Grant = { id: string; alias: string; member: string; inbox: boolean; access: number }
export type Peer = { id: string; name?: string; ip?: string; grant?: Grant }
export type TaskAlert = {
  host: string
  studio: string
  task: string
  pid: string
  title: string
  project: string
  time: number
  detail: string
  kind: 'assigned' | 'submitted' | 'approved' | 'returned' | 'comment' | 'mention' | 'reply'
  comment?: string
  seq: number
  unread: boolean
}
export type Status = {
  taskInbox?: { seq: number; latest?: number; unread: number; last?: Omit<TaskAlert, 'seq' | 'unread'> }
  chatRevision?: number
  notice?: { seq: number; room: string; priority: number }
  unread?: number
  queued?: number
  name: string
  online: boolean
  id: string
  peers: Peer[]
  ips: string[]
  events: string[]
  changes: number
  hosts?: { id: string; name: string; ip: string }[]
  pending?: string
  progress?: { name: string; bytes: number; size: number }
}
export type Share = { name: string; access: number; inbox: boolean; tasks: boolean }
export type Entry = {
  name: string
  folder: boolean
  size: number
  time: number
  access?: number
  pinned?: boolean
}
export const command = <T = unknown>(op: string, payload: unknown = {}) =>
  invoke<T>('network', { op, payload, studio: directory.active })
export const fingerprint = (id: string) => id.slice(0, 16).toUpperCase().match(/.{4}/g)?.join(' ')
export const size = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KB'
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + ' MB'
        : (n / 1073741824).toFixed(2) + ' GB'
export const peerLabel = (p: Peer) => p.grant?.alias || p.name || '设备 ' + p.id.slice(0, 8)
