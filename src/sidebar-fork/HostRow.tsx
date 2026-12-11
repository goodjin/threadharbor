/**
 * 主机行：侧栏里切换「整页正在看哪一台」的入口（设计文档 §3.2 / §5.9 /
 * §7.2 / §10）。它插在「新建会话」下面、官方面板行上面，是外壳自己的组件，
 * 不是第 8 个洞——官方外壳只多一处 `HostRow`，其余结构不动。
 *
 * 数据只走当前页面所在那台 DSH 的同源路径（§5.9）：浏览器不直连中心。
 * - `GET /api/threadharbor.central.nodes` → `{ nodes, pageNodeId }`；
 * - `POST /api/threadharbor.central.switch`，body `{ nodeId }`，
 *   应答 `{ path }`（形如 `/h/<id>/?switch=<凭据>`），拿到就整页导航过去。
 *
 * 降级（§10）：一次都没拿到就只显示当前这一台，名字未知时用「本机」占位，
 * 侧栏不空白；拿到过再失败则保留上一次的列表，并标注「名单可能过期」。
 * 当前页判定：应答里的 `pageNodeId` 优先，其次解析地址栏 `/h/<id>/`。
 *
 * 折叠态只有一行（显示名 + 在线点 + 展开箭头），展开就在原地把下面顶下去，
 * 不做浮层。离线行带「离线」，点了只提示、不发请求。当前页那行高亮并带
 * 「本机」，切到别处后这段标记跟着新的页主走（整页换掉，重新判定）。
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import clsx from 'clsx'
import type { RuntimeT } from '../locales.ts'
import css from './HostRow.module.css'

/** 当前节点插件给页面的同源路径（中心上的 `/central/v1/*` 不直连）。 */
export const CENTRAL_NODES_PATH = '/api/threadharbor.central.nodes'
export const CENTRAL_SWITCH_PATH = '/api/threadharbor.central.switch'

/** 列表里的一台主机；`online` 为 null 表示这一行是占位（状态未知）。 */
export type HostNode = {
  nodeId: string
  title: string
  online: boolean | null
  tunnelUp: boolean
  lastHeartbeatAt: number | null
}

export type HostRowProps = {
  /** 本插件词典的翻译函数（入口按本仓命名空间绑定）。 */
  t: RuntimeT
  /** 宽栏才画主机行；56px 的窄栏没有这一格的名字空间。 */
  wide: boolean
  /** 发请求的面，默认 `globalThis.fetch`；测试注入假实现。 */
  fetchImpl?: typeof fetch
  /** 切换成功的整页导航，默认 `window.location.assign`。 */
  navigate?: (url: string) => void
}

type NodesPayload = {
  nodes: HostNode[]
  pageNodeId: string | undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** 一台主机的字段归一：缺字段或类型不对的整条丢弃，不猜。 */
function parseNode(value: unknown): HostNode | undefined {
  if (!isRecord(value)) return undefined
  const nodeId = value['nodeId']
  if (typeof nodeId !== 'string' || nodeId === '') return undefined
  const title = value['title']
  const online = value['online']
  const tunnelUp = value['tunnelUp']
  const lastHeartbeatAt = value['lastHeartbeatAt']
  return {
    nodeId,
    title: typeof title === 'string' ? title : nodeId,
    online: typeof online === 'boolean' ? online : false,
    tunnelUp: typeof tunnelUp === 'boolean' ? tunnelUp : false,
    lastHeartbeatAt: typeof lastHeartbeatAt === 'number' ? lastHeartbeatAt : null,
  }
}

/**
 * 解析节点列表应答。`nodes` 必须存在且是数组；单条坏行丢掉，不让一条脏
 * 数据把整张名单变成失败。
 * @param body - 应答 JSON。
 * @returns 归一后的列表与当前页 id；形状不对时为 undefined（按「拿不到」处理）。
 */
export function parseNodesPayload(body: unknown): NodesPayload | undefined {
  if (!isRecord(body)) return undefined
  const nodes = body['nodes']
  if (!Array.isArray(nodes)) return undefined
  const parsed = nodes.map(parseNode).filter((node): node is HostNode => node !== undefined)
  const pageNodeId = body['pageNodeId']
  return { nodes: parsed, pageNodeId: typeof pageNodeId === 'string' && pageNodeId !== '' ? pageNodeId : undefined }
}

/**
 * 从地址栏路径读当前页主机 id（中心转发后是 `/h/<id>/...`）。
 * @param pathname - `window.location.pathname`。
 * @returns 节点 id，或不在主机路径下时的 undefined。
 */
export function pageNodeIdFromPath(pathname: string): string | undefined {
  const match = /^\/h\/([^/?#]+)/.exec(pathname)
  if (match === null) return undefined
  const id = match[1]
  if (id === undefined) return undefined
  try {
    return decodeURIComponent(id)
  } catch {
    return undefined
  }
}

/** 页面是否在主机转发路径下（浏览器里才有地址栏）。 */
function currentPathname(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const pathname = window.location.pathname
  return typeof pathname === 'string' ? pathname : undefined
}

/** 当前页主机 id：应答优先，地址栏兜底。 */
function resolvePageNodeId(responsePageId: string | undefined, pathname: string | undefined): string | undefined {
  if (responsePageId !== undefined) return responsePageId
  if (pathname === undefined) return undefined
  return pageNodeIdFromPath(pathname)
}

/** 没有名单时当前这一台的占位行（名字取不到就用词典里的「本机」）。 */
function placeholderNode(nodeId: string): HostNode {
  return { nodeId, title: '', online: null, tunnelUp: false, lastHeartbeatAt: null }
}

/**
 * 渲染主机行与就地展开的主机列表。
 * @param props - 词典、宽窄标志与可注入的网络/导航面。
 * @returns 主机行元素；窄栏下不渲染。
 */
export function HostRow({ t, wide, fetchImpl, navigate }: HostRowProps): ReactElement | null {
  // Pinned for the component's lifetime: a fresh default fetch would change the
  // effect's dependency every render and refetch forever.
  const fetchFace = useRef<typeof fetch>(fetchImpl ?? ((input, init) => globalThis.fetch(input, init))).current
  const go = navigate ?? ((url: string): void => { window.location.assign(url) })
  const [nodes, setNodes] = useState<readonly HostNode[] | undefined>(undefined)
  const [responsePageId, setResponsePageId] = useState<string | undefined>(undefined)
  const [stale, setStale] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [switchingId, setSwitchingId] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  // Bumped when the list opens, so the roster is re-read at the moment the
  // user is about to look at it (and a failed re-read can keep the old list).
  const [refreshSeq, setRefreshSeq] = useState(0)
  // The address bar is read once per mount: a switch navigates the whole page,
  // so a new id arrives as a new mount, never as an in-place edit.
  const pathname = useRef(currentPathname()).current
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    const controller = typeof AbortController === 'undefined' ? undefined : new AbortController()
    const signal = controller?.signal
    const load = async (): Promise<void> => {
      try {
        const init: RequestInit = { credentials: 'same-origin', headers: { accept: 'application/json' } }
        if (signal !== undefined) init.signal = signal
        const response = await fetchFace(CENTRAL_NODES_PATH, init)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const parsed = parseNodesPayload(await response.json())
        if (parsed === undefined) throw new Error('unexpected nodes payload')
        if (!alive.current) return
        setNodes(parsed.nodes)
        setResponsePageId(parsed.pageNodeId)
        setStale(false)
      } catch {
        // Aborting on unmount is not a failed fetch, and neither is a response
        // that lands after the component is gone.
        if (!alive.current || signal?.aborted === true) return
        // Keep whatever list this page already had; a first failure leaves the
        // single current-page row below in place instead of an empty column.
        setStale(true)
      }
    }
    void load()
    return () => {
      alive.current = false
      controller?.abort()
    }
    // fetchFace is pinned above; refreshSeq is the only reason to re-read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSeq])

  const currentId = resolvePageNodeId(responsePageId, pathname)
  const rows: readonly HostNode[] = nodes === undefined
    ? (currentId === undefined ? [] : [placeholderNode(currentId)])
    : (currentId !== undefined && !nodes.some(node => node.nodeId === currentId)
        ? [placeholderNode(currentId), ...nodes]
        : nodes)
  const current: HostNode | undefined = currentId === undefined ? undefined : rows.find(node => node.nodeId === currentId)
  const switching = switchingId !== undefined

  const displayName = (node: HostNode): string => {
    const title = node.title.trim()
    return title === '' ? t('hostRow.selfPlaceholder') : title
  }

  const switchTo = async (node: HostNode): Promise<void> => {
    if (node.nodeId === currentId) {
      setExpanded(false)
      return
    }
    if (node.online === false) {
      setNotice(t('hostRow.offlineNotice', { title: displayName(node) }))
      return
    }
    // A placeholder row is the page's own node with no list to verify it
    // against; nothing to switch to. A switch already in flight ignores clicks.
    if (node.online === null || switching) return
    setNotice(undefined)
    setSwitchingId(node.nodeId)
    try {
      const response = await fetchFace(CENTRAL_SWITCH_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ nodeId: node.nodeId }),
      })
      if (!response.ok) {
        setNotice(t('hostRow.switchFailed'))
        return
      }
      const payload: unknown = await response.json()
      const path = isRecord(payload) && typeof payload['path'] === 'string' && payload['path'] !== ''
        ? payload['path']
        : undefined
      if (path === undefined) {
        setNotice(t('hostRow.switchFailed'))
        return
      }
      go(path)
    } catch {
      setNotice(t('hostRow.switchFailed'))
    } finally {
      setSwitchingId(undefined)
    }
  }

  if (!wide) return null

  const triggerName = current === undefined ? t('hostRow.selfPlaceholder') : displayName(current)
  const triggerOnline = current?.online ?? null

  return (
    <div className={css.wrap}>
      <button
        type="button"
        className={css.trigger}
        aria-label={t('hostRow.label')}
        aria-expanded={expanded}
        aria-busy={switching}
        disabled={switching}
        data-phase={switching ? 'switching' : 'idle'}
        onClick={() => {
          if (!expanded) setRefreshSeq(seq => seq + 1)
          setExpanded(open => !open)
        }}
      >
        <span className={css.dot} data-online={triggerOnline === null ? 'unknown' : String(triggerOnline)} aria-hidden="true" />
        <span className={css.name}>{triggerName}</span>
        {switching && <span className={css.switchingText}>{t('hostRow.switching')}</span>}
        <span className={css.chevron} data-open={String(expanded)} aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>

      {expanded && rows.length > 0 && (
        <div className={css.list} role="group" aria-label={t('hostRow.listLabel')}>
          {rows.map((node) => {
            const isCurrent = node.nodeId === currentId
            const offline = node.online === false
            return (
              <button
                key={node.nodeId}
                type="button"
                className={css.item}
                aria-current={isCurrent ? 'true' : undefined}
                disabled={switching}
                data-current={isCurrent ? 'true' : undefined}
                data-offline={offline ? 'true' : undefined}
                onClick={() => { void switchTo(node) }}
              >
                <span
                  className={css.dot}
                  data-online={node.online === null ? 'unknown' : String(node.online)}
                  aria-hidden="true"
                />
                <span className={css.itemName}>{displayName(node)}</span>
                {offline && <span className={css.offlineText}>{t('hostRow.offline')}</span>}
                {isCurrent && <span className={css.selfTag}>{t('hostRow.selfTag')}</span>}
              </button>
            )
          })}
        </div>
      )}

      {notice !== undefined && (
        <div className={css.status} role="status" aria-live="polite">{notice}</div>
      )}
      {stale && (
        <div className={clsx(css.status, css.stale)} role="status" aria-live="polite">{t('hostRow.stale')}</div>
      )}
    </div>
  )
}
