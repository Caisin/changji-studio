import { Attachment } from './Attachment'
import { Paged } from './Paged'
import { useEffect, useState } from 'react'
import {
  List,
  LayoutGrid,
  Copy,
  Download,
  File,
  Folder,
  FolderOpen,
  RefreshCw,
  Check,
  HardDrive,
} from 'lucide-react'
import { type DB, groupName } from './model'
import { command, type Peer, type Entry, type Share, peerLabel, size } from './lanApi'

type Props = { db: DB; peers: Peer[]; toast: (s: string) => void }
type Rule = { access: number; members: Record<string, number> }
type Local = { rows: Entry[]; rules: Record<string, Rule> }
type Result = { total?: number; rows: Entry[]; access: number; error?: string }
const labels = ['不开放', '只读', '读写']
const order = (a: Entry, b: Entry) =>
  Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'zh-CN')
const localId = 'local'

export function useTiles() {
  const [tiles, set] = useState(localStorage.getItem('file-view') === 'tiles')
  return [
    tiles,
    (next: boolean) => {
      set(next)
      localStorage.setItem('file-view', next ? 'tiles' : 'list')
    },
  ] as const
}
export function LayoutButtons({ tiles, setTiles }: { tiles: boolean; setTiles: (v: boolean) => void }) {
  return (
    <div className="seg viewStyle">
      <button
        title="列表"
        aria-pressed={!tiles}
        className={!tiles ? 'on' : ''}
        onClick={() => setTiles(false)}
      >
        <List />
        列表
      </button>
      <button
        title="平铺"
        aria-pressed={tiles}
        className={tiles ? 'on' : ''}
        onClick={() => setTiles(true)}
      >
        <LayoutGrid />
        平铺
      </button>
    </div>
  )
}
export function SharedFiles({
  db,
  peers,
  toast,
  browse,
  online,
  remoteOnly,
}: Props & {
  remoteOnly: boolean
  online: boolean
  browse: (target: { id: string; path: string[] }) => void
}) {
  const [tiles, setTiles] = useTiles()
  const [results, setResults] = useState<Record<string, Result>>({})
  const [query, search] = useState(''),
    [revision, bump] = useState(0),
    [loading, load] = useState(true),
    [busy, work] = useState(false)
  const [offsets, offset] = useState<Record<string, number>>({})
  const names = new Map(db.members.map((m) => [m.id, m.name]))
  const peerNames = new Map(
    peers.map((p) => [
      p.id,
      [names.get(p.grant?.member ?? '') ?? '', peerLabel(p)].join(' ').toLowerCase(),
    ]),
  )
  const ids = peers
    .filter((p) => p.ip)
    .map((p) => p.id)
    .sort()
    .join(',')
  useEffect(() => {
    let stop = false,
      timer = 0
    const scan = async () => {
      const queue = ids ? ids.split(',') : []
      if (!remoteOnly) queue.unshift(localId)
      const run = async () => {
        while (queue.length && !stop) {
          const id = queue.shift()!
          const q = query.trim().toLowerCase()
          const owner = id === localId ? '我的共享' : (peerNames.get(id) ?? '')
          const request = { summary: true, offset: offsets[id] ?? 0, query: owner.includes(q) ? '' : q }
          let result: Result
          try {
            if (id === localId) {
              const v = await command<Result>('my_shares', request)
              result = { rows: v.rows, total: v.total, access: 2 }
            } else {
              const info = await command<Share>('hello', { id })
              if (stop) return
              result = info.access
                ? {
                    access: info.access,
                    ...(await command<{ rows: Entry[] }>('list', { id, path: [], ...request })),
                  }
                : { access: 0, rows: [] }
            }
            if (result.total === undefined) {
              const all = request.query
                ? result.rows.filter((r) => r.name.toLowerCase().includes(request.query))
                : result.rows
              result.total = all.length
              result.rows = all.sort(order).slice(request.offset, request.offset + 48)
            }
          } catch (e) {
            result = { access: 0, rows: [], error: String(e) }
          }
          if (!stop) setResults((old) => ({ ...old, [id]: result }))
        }
      }
      await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, run))
      if (!stop) {
        load(false)
        timer = window.setTimeout(scan, Math.max(15000, ids.split(',').length * 1000))
      }
    }
    load(true)
    timer = window.setTimeout(scan, query ? 200 : 0)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [ids, revision, remoteOnly, query, offsets])
  async function transfer(id: string, op: 'download' | 'copy' | 'preview' | 'open_own', row: Entry) {
    work(true)
    try {
      if (await command(op, { id, path: [], name: row.name, folder: row.folder }))
        toast(
          op === 'preview'
            ? '已用默认应用打开缓存副本'
            : op === 'copy'
              ? '已复制，可在本机粘贴'
              : '已保存到本地',
        )
    } catch (e) {
      toast(String(e))
    } finally {
      work(false)
    }
  }
  const owners = [
    ...peers.map((p) => {
      const m = names.get(p.grant?.member ?? '')
      const label = peerLabel(p)
      return {
        id: p.id,
        name: m && !label.startsWith(m) ? m + ' · ' + label : label,
        active: !!p.ip,
      }
    }),
    ...(remoteOnly ? [] : [{ id: localId, name: '我的共享', active: true }]),
  ]
  const needle = query.trim().toLowerCase()
  const groups = owners
    .map((owner) => {
      const result = owner.active ? results[owner.id] : undefined
      const matches = owner.name.toLowerCase().includes(needle)
      const rows = (result?.rows ?? []).filter(
        (row) => matches || row.name.toLowerCase().includes(needle),
      )
      return { ...owner, rows, result, matches }
    })
    .filter((g) => g.matches || g.rows.length)
    .sort((a, b) => Number(!!b.rows.length) - Number(!!a.rows.length))
  return (
    <section className="card lanPad sharedIndex">
      <div className="lanLine">
        <h2>全部共享文件</h2>
        <LayoutButtons tiles={tiles} setTiles={setTiles} />
        <small>{groups.reduce((n, g) => n + (g.result?.total ?? g.rows.length), 0)} 项</small>
        <div className="spacer" />
        <input
          type="search"
          placeholder="搜索成员、设备或文件"
          aria-label="搜索共享文件"
          value={query}
          onChange={(e) => {
            offset({})
            search(e.target.value)
          }}
        />
        <button className="lite" disabled={loading} onClick={() => bump((i) => i + 1)}>
          <RefreshCw />
          {loading ? '正在刷新' : '刷新文件'}
        </button>
      </div>
      <p>
        {online
          ? '按共享人和设备列出已授权的文件。进入目录可浏览子文件夹，读写权限允许上传和粘贴。'
          : '本机离线，当前只能浏览自己的共享清单。上线后自动查找成员的共享文件。'}
      </p>
      {!groups.length && <p>未找到匹配的成员或文件。</p>}
      <Paged items={groups} scope={query} size={12}>
        {({ name, id, rows, active, result }) => {
          const start = offsets[id] ?? 0
          const total = result?.total ?? rows.length
          const local = id === localId
          return (
            <div className="sharedGroup" key={id}>
              <div className="lanLine">
                <b>{name}</b>
                <small>
                  {!active
                    ? '离线'
                    : !result
                      ? '正在获取…'
                      : result.error
                        ? '暂时无法读取'
                        : local
                          ? '本机'
                          : result.access
                            ? labels[result.access]
                            : '未向本机开放'}
                </small>
                <div className="spacer" />
                {!!result?.access && (
                  <button
                    className="lite"
                    onClick={() =>
                      local
                        ? command('open', { folder: 'share' }).catch((e) => toast(String(e)))
                        : browse({ id, path: [] })
                    }
                  >
                    <FolderOpen />
                    {local ? '打开本机目录' : '进入目录'}
                  </button>
                )}
              </div>
              {result?.error && <p className="lanErr">{result.error}</p>}
              {result?.access && !rows.length ? <p>{needle ? '未找到匹配文件' : '目录为空'}</p> : null}
              <div className={'lanFiles ' + (tiles ? 'fileTiles' : '')}>
                {rows.map((row) => (
                  <div className="lanEntry" key={row.name}>
                    <button
                      title={row.name}
                      disabled={busy}
                      onClick={() =>
                        local
                          ? transfer(id, 'open_own', row)
                          : row.folder
                            ? browse({ id, path: [row.name] })
                            : transfer(id, 'preview', row)
                      }
                    >
                      {row.folder ? <Folder /> : <File />}
                      <span>{row.name}</span>
                    </button>
                    {row.folder ? (
                      <Attachment shared own={local} m={{ from: id, id: '', file: row }} toast={toast} />
                    ) : (
                      <small>{size(row.size)}</small>
                    )}
                    {!local && (
                      <>
                        <small>{labels[row.access ?? result!.access]}</small>
                        <button
                          className="icon"
                          title="复制到系统剪贴板"
                          disabled={busy}
                          onClick={() => transfer(id, 'copy', row)}
                        >
                          <Copy />
                        </button>
                        <button
                          className="icon"
                          title="下载到本地"
                          disabled={busy}
                          onClick={() => transfer(id, 'download', row)}
                        >
                          <Download />
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {(total > 48 || start > 0) && (
                <div className="pageTools">
                  <button
                    className="link"
                    disabled={!start || loading}
                    onClick={() => offset((o) => ({ ...o, [id]: Math.max(0, start - 48) }))}
                  >
                    上一页
                  </button>
                  <small>
                    {start + 1}–{Math.min(start + 48, total)} / {total}
                  </small>
                  <button
                    className="link"
                    disabled={start + 48 >= total || loading}
                    onClick={() => offset((o) => ({ ...o, [id]: start + 48 }))}
                  >
                    下一页
                  </button>
                </div>
              )}
            </div>
          )
        }}
      </Paged>
    </section>
  )
}

function AccessOptions() {
  return (
    <>
      {labels.map((text, i) => (
        <option key={i} value={i}>
          {text}
        </option>
      ))}
    </>
  )
}
function ruleFor(local: Local, name: string) {
  return Object.prototype.hasOwnProperty.call(local.rules, name) ? local.rules[name] : undefined
}
export function SharingSettings({ db, peers, toast }: Props) {
  const [local, set] = useState<Local>({ rows: [], rules: {} }),
    [name, choose] = useState(''),
    [draft, edit] = useState<Rule>(),
    [dirty, change] = useState(false)
  const [busy, work] = useState(true),
    [err, fail] = useState(''),
    [query, search] = useState('')
  function select(v: Local, key: string) {
    choose(key)
    edit(ruleFor(v, key))
    change(false)
    search('')
  }
  async function update(save: boolean) {
    work(true)
    fail('')
    try {
      const members = Object.fromEntries(
        Object.entries(draft?.members ?? {}).filter(([id]) => db.members.some((m) => m.id === id)),
      )
      const v = save
        ? await command<Local>('share_rule', { name, rule: draft ? { ...draft, members } : null })
        : await command<Local>('my_shares')
      set(v)
      select(v, name && (v.rows.some((r) => r.name === name) || ruleFor(v, name)) ? name : '')
      if (save) toast('已保存共享权限')
    } catch (e) {
      fail(String(e))
    } finally {
      work(false)
    }
  }
  useEffect(() => {
    update(false)
  }, [])
  const exists = !name || local.rows.some((r) => r.name === name)
  const names = new Set(local.rows.map((r) => r.name))
  const items = [
    { name: '', folder: true },
    ...local.rows.slice().sort(order),
    ...Object.keys(local.rules)
      .filter((n) => n && !names.has(n))
      .map((name) => ({ name, folder: false })),
  ]
  const people = db.members.filter((m) =>
    (m.name + groupName(db, m.group)).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const inherited = name ? '继承整个目录' : '沿用逐台设备授权'
  return (
    <div className="card lanPad">
      <div className="lanLine">
        <h2>我的共享权限</h2>
        <div className="spacer" />
        <button
          className="btn"
          onClick={() => command('open', { folder: 'share' }).catch((e) => toast(String(e)))}
        >
          <FolderOpen />
          打开共享目录
        </button>
        <button className="lite" disabled={dirty || busy} onClick={() => update(false)}>
          <RefreshCw />
          刷新清单
        </button>
      </div>
      <p>
        先设置整个目录的默认权限，也可以给顶层文件或文件夹单独设置。文件夹中的内容沿用该文件夹的权限。
      </p>
      {err && <p className="lanErr">{err}</p>}
      <div className="shareRules">
        <div className="ruleList">
          <Paged items={items}>
            {(item) => {
              const key = item.name,
                r = ruleFor(local, key)
              return (
                <button
                  key={key}
                  disabled={busy || (dirty && name !== key)}
                  aria-pressed={key === name}
                  onClick={() => {
                    if (key !== name) select(local, key)
                  }}
                >
                  {!key ? <HardDrive /> : item.folder ? <Folder /> : <File />}
                  <span>
                    {key || '整个共享目录'}
                    <small>
                      {key && !names.has(key)
                        ? '文件已移除'
                        : r
                          ? labels[r.access] +
                            (Object.keys(r.members).length
                              ? ' · 指定 ' + Object.keys(r.members).length + ' 人'
                              : '')
                          : key
                            ? '继承目录'
                            : '按设备授权'}
                    </small>
                  </span>
                </button>
              )
            }}
          </Paged>
        </div>
        <div className="ruleEditor">
          <h2>{name || '整个共享目录'}</h2>
          <label className="lanLine">
            默认权限
            <select
              aria-label="默认权限"
              disabled={busy}
              value={draft?.access ?? -1}
              onChange={(e) => {
                const access = +e.target.value
                edit(access < 0 ? undefined : { access, members: draft?.members ?? {} })
                change(true)
              }}
            >
              <option value={-1}>{inherited}</option>
              {exists && <AccessOptions />}
            </select>
          </label>
          <p>
            {!exists
              ? '已移除的项目仍保留同名规则。可选择继承整个目录并保存来清除。'
              : draft
                ? '默认权限适用于所有已关联的工作室成员，未关联设备无权访问。若只共享给指定人员，请把默认权限设为「不开放」。'
                : name
                  ? '当前沿用整个目录的设置。选择默认权限即可为此项单独指定成员。'
                  : '当前按「备注与授权」中的逐台设备设置开放。选择默认权限后可按成员指定。'}
          </p>
          {draft && exists && (
            <>
              <div className="lanLine">
                <b>指定成员权限</b>
                <div className="spacer" />
                <input
                  type="search"
                  aria-label="筛选指定成员"
                  placeholder="搜索成员、分组"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              <div className="memberRules">
                <Paged items={people} scope={query}>
                  {(m) => {
                    const devices = peers.filter((p) => p.grant?.member === m.id)
                    return (
                      <label key={m.id}>
                        <span>
                          {m.name}
                          <small>
                            {groupName(db, m.group)} ·{' '}
                            {devices.some((p) => p.ip) ? '在线' : devices.length ? '离线' : '待关联设备'}
                          </small>
                        </span>
                        <select
                          aria-label={m.name + '的共享权限'}
                          value={draft.members[m.id] ?? -1}
                          disabled={busy}
                          onChange={(e) => {
                            const members = { ...draft.members }
                            if (+e.target.value < 0) delete members[m.id]
                            else members[m.id] = +e.target.value
                            edit({ ...draft, members })
                            change(true)
                          }}
                        >
                          <option value={-1}>默认 · {labels[draft.access]}</option>
                          <AccessOptions />
                        </select>
                      </label>
                    )
                  }}
                </Paged>
                {!people.length && <p>{query ? '无匹配成员' : '请先在工作室设置中添加成员。'}</p>}
              </div>
            </>
          )}
          <p>
            只读允许浏览、复制和下载。读写还允许新增、改名和移到回收站。单独授权按顶层名称生效，改名请在本机操作并重新核对权限。
          </p>
          <div className="lanLine">
            <button
              className="btn primary"
              disabled={!dirty || busy || (!exists && !!draft)}
              onClick={() => update(true)}
            >
              <Check />
              保存共享权限
            </button>
            {dirty && (
              <button className="btn" disabled={busy} onClick={() => select(local, name)}>
                取消修改
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
