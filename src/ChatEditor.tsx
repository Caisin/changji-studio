import { useEffect, useRef, useState } from 'react'
import { Node } from '@tiptap/core'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { ChatText } from './ChatText'
import {
  Maximize2,
  Minimize2,
  AtSign,
  BellRing,
  Bold,
  FilePlus,
  FolderPlus,
  Send,
  FileText,
  List,
  Code2,
  X,
} from 'lucide-react'
import { command, fingerprint } from './lanApi'

type Person = { id: string; name: string }
type Send = (op: string, args?: Record<string, unknown>) => Promise<boolean>

const member = Node.create({
  name: 'chatMember',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({ id: { default: '' }, name: { default: '' } }),
  renderHTML: ({ node }) => ['mark', { 'data-peer': node.attrs.id }, '@' + node.attrs.name],
  renderText: ({ node }) => '@' + node.attrs.name,
  markdownTokenizer: {
    name: 'chatMember',
    level: 'inline',
    start: '[@',
    tokenize(src) {
      const match = /^\[@([^\]\n]{1,100})\]\(mention:([a-f0-9]{64}|all)\)/i.exec(src)
      if (match) return { type: 'chatMember', raw: match[0], name: match[1], id: match[2] }
    },
  },
  parseMarkdown: (token) => ({ type: 'chatMember', attrs: { id: token.id, name: token.name } }),
  renderMarkdown: (node) =>
    '[@' + String(node.attrs?.name).replace(/[\[\]\\<>\n]/g, '') + '](mention:' + node.attrs?.id + ')',
})
const extensions = [
  StarterKit.configure({ link: { openOnClick: false, autolink: false }, undoRedo: { depth: 50 } }),
  TableKit,
  member,
  Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
]
function safeInput(text: string) {
  let fence = ''
  return text
    .split('\n')
    .map((line) => {
      const marker = /^\s{0,3}(?:~{3,}|\x60{3,})/.exec(line)?.[0].trim()
      if (marker) {
        if (!fence) fence = marker
        else if (marker.startsWith(fence)) fence = ''
        return line
      }
      if (fence) return line
      return line.replace(/\x60+[^\x60]+\x60+|<\/?[a-zA-Z!][^>\n]*>/g, (t) =>
        t.startsWith('<') ? '&lt;' + t.slice(1, -1) + '&gt;' : t,
      )
    })
    .join('\n')
}
const maxSize = 128 * 1024
const fits = (s: string) => new TextEncoder().encode(s).length <= maxSize

async function pasteBlobs(room: string, files: File[], replyTo?: string) {
  for (const file of files) {
    const token = await command<string>('chat_upload_begin', {
      room,
      name: file.name || '粘贴图片.png',
      size: file.size,
    })
    const task = { room, token, replyTo }
    try {
      for (let offset = 0; offset < file.size; offset += 192 * 1024) {
        const bytes = new Uint8Array(await file.slice(offset, offset + 192 * 1024).arrayBuffer())
        let str = ''
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode(...bytes.subarray(i, i + 8192))
        await command('chat_upload_chunk', { ...task, offset, data: btoa(str) })
      }
      await command('chat_upload_finish', task)
    } catch (err) {
      await command('chat_upload_cancel', task).catch(() => {})
      throw err
    }
  }
}

export default function Composer({
  room,
  people,
  draft,
  change,
  busy,
  send,
  toast,
  refresh,
  replyTo,
  clearReply,
}: {
  replyTo?: string
  clearReply: () => void
  room: string
  people: Person[]
  draft: string
  change: (text: string) => void
  busy: boolean
  send: Send
  toast: (s: string) => void
  refresh: () => void
}) {
  const [initial] = useState(() => safeInput(draft))
  const [expanded, resize] = useState(false)
  const [ding, ring] = useState(false)
  const [menu, open] = useState<{ from: number; to: number; q: string } | null>(null)
  const [active, highlight] = useState(0)
  const [pasting, pasteState] = useState(false)
  const [documentMode, editDocument] = useState(false)
  const [source, updateSource] = useState('')
  const [progress, report] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const working = useRef(false)
  const alive = useRef(true)
  const pasteTimer = useRef(0)
  const handlers = useRef<{ key: (e: KeyboardEvent) => boolean; paste: (e: ClipboardEvent) => boolean }>(
    { key: () => false, paste: () => false },
  )
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearTimeout(pasteTimer.current)
    }
  }, [])
  function suggest(ed: Editor) {
    const { from, empty, $from } = ed.state.selection
    const prefix = $from.parent.textBetween(
      Math.max(0, $from.parentOffset - 60),
      $from.parentOffset,
      '\n',
      ' ',
    )
    const q = /(?:^|[^\w.])@([^@\s]*)$/.exec(prefix)
    if (empty && q && !ed.isActive('codeBlock') && !ed.isActive('code')) {
      open({ from: from - q[1].length - 1, to: from, q: q[1] })
      highlight(0)
    } else open(null)
  }
  const editor = useEditor(
    {
      extensions,
      content: initial,
      contentType: 'markdown',
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-label': '输入消息',
          'aria-multiline': 'true',
          spellcheck: 'false',
        },
        handleKeyDown: (_view, e) => handlers.current.key(e),
        handlePaste: (_view, e) => handlers.current.paste(e),
      },
      onSelectionUpdate: ({ editor }) => suggest(editor),
      onUpdate: ({ editor }) => {
        suggest(editor)
        change(editor.isEmpty ? '' : editor.getMarkdown())
      },
    },
    [room],
  )
  const options = (people.length > 1 ? [...people, { id: 'all', name: '所有人' }] : people).filter(
    (p) => !menu || [p.name, p.id].join(' ').toLowerCase().includes(menu.q.toLowerCase()),
  )
  function choose(p: Person) {
    if (!menu) return
    editor
      .chain()
      .focus()
      .insertContentAt({ from: menu.from, to: menu.to }, [
        { type: 'chatMember', attrs: p },
        { type: 'text', text: ' ' },
      ])
      .run()
    open(null)
  }
  async function submit() {
    if (busy || working.current || editor.isEmpty) return
    const text = editor.getMarkdown().trim()
    if (!text) return
    if (!fits(text)) {
      toast('消息超过 128 KB，请作为文件分享')
      return
    }
    const ids = new Set<string>()
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'chatMember')
        for (const p of people) if (node.attrs.id === 'all' || p.id === node.attrs.id) ids.add(p.id)
    })
    working.current = true
    try {
      if ((await send('chat_send', { text, mentions: [...ids], ding })) && alive.current) {
        if (editor.getMarkdown().trim() === text) editor.commands.clearContent()
        ring(false)
        open(null)
      }
    } finally {
      working.current = false
    }
  }
  async function pasteFiles(files: File[], quiet = false) {
    if (busy || working.current) return
    working.current = true
    pasteState(true)
    report('正在分享…')
    try {
      const result = await command<{ count: number }>('chat_paste', { room, replyTo })
      if (!result?.count) {
        if (!files.length) {
          if (!quiet) toast('未读取到文件，请从访达或资源管理器复制')
          return
        }
        await pasteBlobs(room, files, replyTo)
      }
      if (replyTo) clearReply()
      if (alive.current) toast('已分享到当前会话')
    } catch (e) {
      if (alive.current) toast(String(e))
    } finally {
      working.current = false
      if (alive.current) {
        pasteState(false)
        report('')
        refresh()
      }
    }
  }
  handlers.current = {
    key(e) {
      if (e.isComposing || e.keyCode === 229) return false
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        clearTimeout(pasteTimer.current)
        pasteTimer.current = window.setTimeout(() => {
          if (editor.isFocused) void pasteFiles([], true)
        }, 260)
      }
      if (menu) {
        if (e.key === 'Escape') {
          open(null)
          e.stopPropagation()
          return true
        }
        if (options.length) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            const i = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
            highlight(i)
            window.document
              .getElementById('mention-' + options[i].id)
              ?.scrollIntoView({ block: 'nearest' })
            return true
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            choose(options[active] ?? options[0])
            return true
          }
        }
      }
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        (!editor.isActive('codeBlock') || e.metaKey || e.ctrlKey)
      ) {
        void submit()
        return true
      }
      return false
    },
    paste(e) {
      clearTimeout(pasteTimer.current)
      const data = e.clipboardData
      const files = Array.from(data?.files ?? [])
      const text = data?.getData('text/plain') || ''
      if (
        files.length ||
        data?.types.includes('Files') ||
        (data?.types.includes('text/uri-list') &&
          (!text || /^file:/i.test(data.getData('text/uri-list'))))
      ) {
        e.preventDefault()
        void pasteFiles(files)
        return true
      }
      if (!text) {
        if (!data?.types.length) {
          void pasteFiles([], true)
          return true
        }
        return false
      }
      e.preventDefault()
      if (!fits(text)) {
        toast('粘贴内容超过 128 KB，请作为文件分享')
        return true
      }
      if (editor.isActive('codeBlock') || !/[\n#\x60*_\[>~]/.test(text))
        editor.commands.insertContent({ type: 'text', text })
      else editor.commands.insertContent(safeInput(text), { contentType: 'markdown' })
      return true
    },
  }
  function markdownDialog() {
    updateSource(editor.isEmpty ? '' : editor.getMarkdown())
    open(null)
    editDocument(true)
  }
  return (
    <>
      <div
        className={'compose' + (expanded ? ' expandedComposer' : '')}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && expanded && !menu) {
            e.stopPropagation()
            resize(false)
          }
        }}
      >
        <div className="chatToolbar">
          <button disabled={busy || pasting} title="分享文件" onClick={() => send('chat_file')}>
            <FilePlus />
            文件
          </button>
          <button disabled={busy || pasting} title="分享目录" onClick={() => send('chat_folder')}>
            <FolderPlus />
            目录
          </button>
          <button
            title="提及成员"
            onClick={() => {
              editor.chain().focus().insertContent(' @').run()
              suggest(editor)
            }}
          >
            <AtSign />
          </button>
          <button title="钉提醒，指定成员或全体确认" aria-pressed={ding} onClick={() => ring(!ding)}>
            <BellRing />钉
          </button>
          <i />
          <button title="加粗" onClick={() => editor.chain().focus().toggleBold().run()}>
            <Bold />
          </button>
          <button title="列表" onClick={() => editor.chain().focus().toggleBulletList().run()}>
            <List />
          </button>
          <button title="代码块" onClick={() => editor.chain().focus().toggleCodeBlock().run()}>
            <Code2 />
          </button>
          <button title="编辑 Markdown 文档" onClick={markdownDialog}>
            <FileText />
            Markdown
          </button>
          <button
            className="resizeComposer"
            title={expanded ? '还原输入框' : '放大输入框'}
            aria-expanded={expanded}
            onClick={() => {
              resize(!expanded)
              editor.commands.focus()
            }}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
            {expanded ? '还原' : '放大'}
          </button>
          <small>
            {progress || (ding ? '请被 @ 的人确认，未指定则提醒全员' : '拖放或粘贴文件即发送')}
          </small>
        </div>
        <section className="chatInput">
          {menu && (
            <div className="mentionList" role="listbox" aria-label="提及成员">
              {!options.length && <small>没有匹配成员</small>}
              {options.map((p, i) => (
                <button
                  key={p.id}
                  role="option"
                  id={'mention-' + p.id}
                  aria-selected={active === i}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(p)}
                >
                  <b>{p.name}</b>
                  <small>{p.id === 'all' ? '群内全体成员' : fingerprint(p.id)}</small>
                </button>
              ))}
            </div>
          )}
          <EditorContent editor={editor} />
        </section>
        <button className="btn primary" disabled={busy || pasting || !draft.trim()} onClick={submit}>
          <Send />
          {ding ? '发送钉' : '发送'}
        </button>
      </div>
      {documentMode && (
        <div className="mdCover">
          <section className="mdDocument" role="dialog" aria-label="Markdown 文档">
            <header>
              <b>Markdown 文档</b>
              <div className="spacer" />
              <input
                hidden
                ref={input}
                type="file"
                accept=".md,.markdown,text/markdown"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  if (file.size > maxSize) {
                    toast('文档超过 128 KB，请作为文件分享')
                    return
                  }
                  try {
                    updateSource(await file.text())
                  } catch (err) {
                    toast(String(err))
                  }
                }}
              />
              <button className="lite" onClick={() => input.current?.click()}>
                导入 .md
              </button>
              <button className="icon" title="关闭文档" onClick={() => editDocument(false)}>
                <X />
              </button>
            </header>
            <section>
              <textarea
                value={source}
                aria-label="Markdown 源码"
                placeholder="撰写或粘贴 Markdown"
                onChange={(e) => updateSource(e.target.value)}
              />
              <article>
                <ChatText text={source} />
              </article>
            </section>
            <footer>
              <small>左侧编辑，右侧预览。应用后可继续编辑再发送。</small>
              <div className="spacer" />
              <button
                className="btn primary"
                onClick={() => {
                  if (!fits(source)) {
                    toast('请将文档控制在 128 KB 以内')
                    return
                  }
                  editor.commands.setContent(safeInput(source), { contentType: 'markdown' })
                  editDocument(false)
                  editor.commands.focus('end')
                }}
              >
                应用到输入框
              </button>
            </footer>
          </section>
        </div>
      )}
    </>
  )
}
