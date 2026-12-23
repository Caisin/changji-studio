import { memo, useState } from 'react'
import MarkdownIt from 'markdown-it'
const md = new MarkdownIt({ html: false, linkify: false, breaks: true })
// Avoid navigation, raw HTML and remote image loads from LAN messages.
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml('[图片] ' + tokens[i].content)
md.renderer.rules.link_open = (tokens, i, _, env) => {
  const url = tokens[i].attrGet('href') ?? ''
  const tag = /^mention:(?:[a-f0-9]{64}|all)$/i.test(url) ? 'mark' : 'span'
  env.tag = tag
  return tag === 'mark' ? '<mark>' : '<span class="chatLink" title="' + md.utils.escapeHtml(url) + '">'
}
md.renderer.rules.link_close = (_t, _i, _o, env) => '</' + (env.tag === 'mark' ? 'mark' : 'span') + '>'
export const ChatText = memo(function ChatText({ text }: { text: string }) {
  const [expanded, expand] = useState(false)
  const short = !expanded && text.length > 5000
  let html = ''
  try {
    html = md.render(short ? text.slice(0, 5000) : text, {})
  } catch {
    return <p>{text}</p>
  }
  return (
    <div className="chatMarkdown">
      <div dangerouslySetInnerHTML={{ __html: html }} />
      {text.length > 5000 && (
        <button className="expandMarkdown" onClick={() => expand(!expanded)}>
          {short ? '展开完整文档' : '收起长文档'}
        </button>
      )}
    </div>
  )
})
