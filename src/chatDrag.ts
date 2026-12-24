import type { DragDropEvent } from '@tauri-apps/api/webview'

// The task can overlay chat, imports or a writable share. Keep the entire
// gesture on the same surface, including if its dialog closes mid-drag.
export function chatDragRouter() {
  let active: HTMLElement | null = null
  let claimed = false
  return (event: DragDropEvent, chatPage: boolean) => {
    const discussion = document.querySelector<HTMLElement>('.discussion')
    const thread =
      discussion ?? (chatPage ? document.querySelector<HTMLElement>('.thread[data-chat]') : null)
    if (event.type === 'enter') {
      active?.removeAttribute('data-dropping')
      claimed = false
      active = thread
    }
    if (!discussion && !chatPage && !claimed) return false
    claimed = true
    const origin = active
    if (event.type === 'leave' || event.type === 'drop' || thread !== origin) {
      origin?.removeAttribute('data-dropping')
      active = null
    }
    if (event.type === 'leave' || event.type === 'drop') claimed = false
    if (event.type === 'leave' || !thread || thread !== origin) return true

    // WKWebView reports points, Windows reports physical pixels.
    const scale = /Mac/i.test(navigator.platform) ? 1 : window.devicePixelRatio || 1
    const over = document.elementFromPoint(event.position.x / scale, event.position.y / scale)
    const area = over?.closest(
      discussion ? '.talkCompose, .talkList' : '.compose, .messages, .replyDraft',
    )
    const valid =
      area &&
      thread.contains(area) &&
      !document.querySelector('dialog[open],.mdCover') &&
      (discussion
        ? thread.dataset.canDrop === 'true' && !over?.closest('.talkPicker')
        : !document.querySelector('[role="dialog"],.shade'))
    if (event.type === 'drop') {
      if (valid && event.paths.length)
        thread.dispatchEvent(
          new CustomEvent(discussion ? 'discussion-drop' : 'chat-drop', { detail: event.paths }),
        )
    } else if (valid) thread.setAttribute('data-dropping', 'true')
    else thread.removeAttribute('data-dropping')
    return true
  }
}
