import { useState, type ReactNode } from 'react'

// Keep DOM cost independent of the number of matches. Filter the entire collection before paging.
export function Paged<T>({
  items,
  children,
  columns,
  size = 60,
  scope = '',
}: {
  items: T[]
  children: (item: T, i: number) => ReactNode
  columns?: number
  size?: number
  scope?: string
}) {
  const [cursor, set] = useState({ scope, page: 0 })
  const pages = Math.ceil(items.length / size)
  const page = cursor.scope === scope ? Math.max(0, Math.min(pages - 1, cursor.page)) : 0
  const controls = pages > 1 && (
    <div className="pageTools">
      <button className="link" disabled={!page} onClick={() => set({ scope, page: page - 1 })}>
        上一页
      </button>
      <small>
        {page + 1} / {pages} · 共 {items.length} 项
      </small>
      <button
        className="link"
        disabled={page + 1 >= pages}
        onClick={() => set({ scope, page: page + 1 })}
      >
        下一页
      </button>
    </div>
  )
  return (
    <>
      {items.slice(page * size, (page + 1) * size).map(children)}
      {controls &&
        (columns ? (
          <tr>
            <td colSpan={columns}>{controls}</td>
          </tr>
        ) : (
          controls
        ))}
    </>
  )
}
