import type { DragDropEvent } from '@tauri-apps/api/webview'

// Wry's WKWebView reports points within its frame. Windows reports physical pixels.
export function chatDragRouter() {
  let active: HTMLElement | null = null
  let current: HTMLElement | null = null
  return (event: DragDropEvent) => {
    const thread = document.querySelector<HTMLElement>('.thread[data-chat]')
    if (event.type === 'enter') active = thread
    if (event.type === 'leave' || event.type === 'drop' || current !== thread) {
      current?.removeAttribute('data-dropping')
      current = null
    }
    if (event.type === 'leave') {
      active = null
      return
    }
    const origin = active
    if (event.type === 'drop') active = null
    if (!thread || origin !== thread) return
    const scale = /Mac/i.test(navigator.platform) ? 1 : window.devicePixelRatio || 1
    const over = document.elementFromPoint(event.position.x / scale, event.position.y / scale)
    const area = over?.closest('.compose, .messages, .replyDraft')
    const valid =
      area && thread.contains(area) && !document.querySelector('[role="dialog"],.shade,.mdCover')
    if (event.type === 'drop') {
      if (valid && event.paths.length)
        thread.dispatchEvent(new CustomEvent('chat-drop', { detail: event.paths }))
      return
    }
    current = thread
    if (valid) thread.setAttribute('data-dropping', 'true')
    else thread.removeAttribute('data-dropping')
  }
}
