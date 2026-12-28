/**
 * 主机行常驻外层。名单和一次性切换授权都取自原页面；只有 iframe
 * 加载目标节点。返回原页面直接卸载 iframe，不重载本地会话。
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import clsx from 'clsx'
import type { RuntimeT } from '../locales.ts'
import { HostFrame } from './HostFrame.tsx'
import { SyncPanel } from './SyncPanel.tsx'
import { SnapshotViewer, type ViewerRequest } from './SnapshotViewer.tsx'
import { createSyncApi } from './sync-api.ts'
import {
  isLocalPage, needsGate, p1Applicable, syncButtonView,
  type SyncOverview,
} from './sync-state.ts'
import css from './HostRow.module.css'

/** 当前节点插件给页面的同源路径（中心上的 `/central/v1/*` 不直连）。 */
export const CENTRAL_NODES_PATH = '/api/threadharbor.central.nodes'
export const CENTRAL_SWITCH_PATH = '/api/threadharbor.central.switch'
export const CENTRAL_TITLE_PATH = '/api/threadharbor.central.title'

/** 名称规则：1–64 个 Unicode 码位，不含控制字符（与宿主路由校验一致）。 */
export function isValidHostTitle(value: string): boolean {
  const length = [...value].length
  return length >= 1 && length <= 64 && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}

/** 列表里的一台主机；`online` 为 null 表示这一行是占位（状态未知）。 */
export type HostNode = {
  nodeId: string
  title: string
  online: boolean | null
  tunnelUp: boolean
  lastHeartbeatAt: number | null
  /** Hashed machine fingerprint; absent for older nodes/centers. */
  machineId?: string
  /** Public port for the multi-port gateway; absent in path mode or from older centers. */
  webPort?: number
}

export type HostRowProps = {
  /** 本插件词典的翻译函数（入口按本仓命名空间绑定）。 */
  t: RuntimeT
  /** 宽栏才画主机行；56px 的窄栏没有这一格的名字空间。 */
  wide: boolean
  /** 发请求的面，默认 `globalThis.fetch`；测试注入假实现。 */
  fetchImpl?: typeof fetch
  onViewingChange?: (viewing: boolean) => void
  /** Trailing shell control (the non-macOS sidebar toggle), outside the trigger button. */
  trailing?: ReactNode
  /** 是否本机页面（同步按钮只在机页面显示）；缺省按当前地址判定。测试注入。 */
  localPage?: boolean
}

type NodesPayload = {
  nodes: HostNode[]
  pageNodeId: string | undefined
  centralBaseUrl: string | undefined
  webMode: 'path' | 'port' | undefined
  selfMachineId: string | undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Older nodes omit the center origin. Never resolve grants against a non-HTTP URL. */
function centralOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin
  } catch { /* missing or invalid: use the original relative path */ }
  return undefined
}

/** 一台主机的字段归一：缺字段或类型不对的整条丢弃，不猜。 */
function parseNode(value: unknown): HostNode | undefined {
  if (!isRecord(value)) return undefined
  const nodeId = value['nodeId']
  if (typeof nodeId !== 'string' || nodeId === '') return undefined
  const title = value['title']
  const online = value['online']
  const tunnelUp = value['tunnelUp']
  const lastHeartbeatAt = value['lastHeartbeatAt']
  const machineId = typeof value['machineId'] === 'string' && value['machineId'].trim() !== ''
    ? value['machineId'].trim() : undefined
  const rawWebPort = value['webPort']
  const webPort = typeof rawWebPort === 'number' && Number.isInteger(rawWebPort)
    && rawWebPort >= 1 && rawWebPort <= 65_535 ? rawWebPort : undefined
  return {
    nodeId,
    title: typeof title === 'string' ? title : nodeId,
    online: typeof online === 'boolean' ? online : false,
    tunnelUp: typeof tunnelUp === 'boolean' ? tunnelUp : false,
    lastHeartbeatAt: typeof lastHeartbeatAt === 'number' ? lastHeartbeatAt : null,
    ...(machineId === undefined ? {} : { machineId }),
    ...(webPort === undefined ? {} : { webPort }),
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
  const selfMachineId = typeof body['selfMachineId'] === 'string' && body['selfMachineId'].trim() !== ''
    ? body['selfMachineId'].trim() : undefined
  const rawWebMode = body['webMode']
  const webMode = rawWebMode === 'port' ? 'port' : rawWebMode === 'path' ? 'path' : undefined
  return {
    nodes: parsed,
    pageNodeId: typeof pageNodeId === 'string' && pageNodeId !== '' ? pageNodeId : undefined,
    centralBaseUrl: centralOrigin(body['centralBaseUrl']),
    webMode,
    selfMachineId,
  }
}

/**
 * Validate a port-mode switch answer before using it as the iframe source:
 * same hostname as the center, port equal to the target row's `webPort`,
 * root path, and a query carrying only `switch` (plus an optional `embed=1`).
 */
function portSwitchSrc(
  raw: string,
  webPort: number | undefined,
  centralBaseUrl: string | undefined,
): { src: string; origin: string } | undefined {
  if (webPort === undefined || centralBaseUrl === undefined) return undefined
  let url: URL
  let center: URL
  try {
    url = new URL(raw)
    center = new URL(centralBaseUrl)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.protocol !== center.protocol) return undefined
  if (url.username !== '' || url.password !== '') return undefined
  if (url.hostname !== center.hostname) return undefined
  const effectivePort = url.port !== '' ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80)
  if (effectivePort !== webPort) return undefined
  if (url.pathname !== '/' || url.hash !== '') return undefined
  if ([...url.searchParams.keys()].some(key => key !== 'switch' && key !== 'embed')) return undefined
  if (url.searchParams.getAll('switch').length !== 1) return undefined
  const grant = url.searchParams.get('switch')
  if (grant === null || grant === '') return undefined
  if (url.searchParams.getAll('embed').length > 1) return undefined
  const embed = url.searchParams.get('embed')
  if (embed !== null && embed !== '1') return undefined
  const src = embed === '1' ? raw : `${raw}${raw.includes('?') ? '&' : '?'}embed=1`
  return { src, origin: url.origin }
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

const SWITCH_TIMEOUT_MS = 15_000
export const PREVIOUS_HOST_KEY = 'threadharbor.previousHost'

function readPrevious(): string | undefined {
  try { return sessionStorage.getItem(PREVIOUS_HOST_KEY) ?? undefined } catch { return undefined }
}

type GateState = {
  nodeId: string
  targetId: string
  waiting: boolean
  /** 点行时 overview 还没返回：先弹 loading 门禁，等 overview 落地再决定打开或门禁。 */
  checking?: boolean | undefined
  starting?: boolean | undefined
  error?: string | undefined
}

type OverviewLoad = {
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  data?: SyncOverview
}

export function HostRow({ t, wide, fetchImpl, onViewingChange, localPage, trailing }: HostRowProps): ReactElement | null {
  // Pinned for the component's lifetime: a fresh default fetch would change the
  // effect's dependency every render and refetch forever.
  const fetchFace = useRef<typeof fetch>(fetchImpl ?? ((input, init) => globalThis.fetch(input, init))).current
  const syncApi = useRef(createSyncApi(fetchFace)).current
  const isLocal = localPage ?? isLocalPage()
  const [frame, setFrame] = useState<{ nodeId: string; src: string; origin?: string; missingCenter: boolean }>()
  const [previous, setPrevious] = useState(readPrevious)
  const readyHost = useRef<string | undefined>(undefined)
  const failed = useRef(false)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { request.current?.abort() }, [])
  const [list, setList] = useState<NodesPayload>()
  const { nodes, pageNodeId: responsePageId, centralBaseUrl, webMode, selfMachineId } = list ?? {}
  const [stale, setStale] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [localTitle, setLocalTitle] = useState('')
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [titleSaving, setTitleSaving] = useState(false)
  const [titleError, setTitleError] = useState<string | undefined>(undefined)
  const [titleNotice, setTitleNotice] = useState<string | undefined>(undefined)
  const [overviewLoad, setOverviewLoad] = useState<OverviewLoad>({ status: 'idle' })
  const overview = overviewLoad.data
  const [panelNode, setPanelNode] = useState<string | undefined>(undefined)
  const [viewer, setViewer] = useState<ViewerRequest | undefined>(undefined)
  const [gate, setGate] = useState<GateState | undefined>(undefined)
  const [syncTick, setSyncTick] = useState(0)
  const titleTouched = useRef(false)
  const titleRequest = useRef(0)
  // Bumped when the list opens, so the roster is re-read at the moment the
  // user is about to look at it (and a failed re-read can keep the old list).
  const [refreshSeq, setRefreshSeq] = useState(0)
  // The outer page stays put, even as the viewed host changes.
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
        if (!alive.current || signal?.aborted === true) return
        setList(parsed)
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

  // 同步概览：只在展开名单/门禁/面板打开且是本机页面时拉取；1s 轮询恢复后台任务进度。
  const syncPolling = isLocal && (expanded || panelNode !== undefined || gate !== undefined)
  useEffect(() => {
    if (!syncPolling) return
    let alive = true
    const controller = typeof AbortController === 'undefined' ? undefined : new AbortController()
    const load = async (): Promise<void> => {
      setOverviewLoad(current => current.status === 'idle' ? { status: 'loading' } : current)
      const next = await syncApi.overview(controller?.signal)
      if (!alive || controller?.signal.aborted === true) return
      if (next !== undefined) setOverviewLoad({ status: 'ready', data: next })
      else setOverviewLoad(current => current.status === 'ready' ? current : { status: 'unavailable' })
    }
    void load()
    const timer = window.setInterval(() => { void load() }, 1000)
    return () => {
      alive = false
      controller?.abort()
      window.clearInterval(timer)
    }
  }, [syncPolling, syncApi, syncTick])

  const localId = resolvePageNodeId(responsePageId, pathname)
  const localListed = localId !== undefined && nodes !== undefined && nodes.some(node => node.nodeId === localId)
  useEffect(() => {
    if (localId === undefined || localListed) return
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const response = await fetchFace(CENTRAL_TITLE_PATH, {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
        if (!response.ok) return
        const payload: unknown = await response.json()
        const stored = isRecord(payload) && typeof payload['title'] === 'string' ? payload['title'].trim() : ''
        if (!cancelled) setLocalTitle(stored)
      } catch { /* 取不到就用 nodeId 回退显示 */ }
    }
    void load()
    return () => { cancelled = true }
  }, [localId, localListed, fetchFace])
  const currentId = frame?.nodeId ?? localId
  const sameMachineNodes = selfMachineId !== undefined && nodes !== undefined
    ? nodes.filter(node => node.machineId === selfMachineId)
    : []
  // Observer page: hide same-machine registered nodes and let the local row open
  // the same-machine node page (prefer an online one, then list order).
  const localTarget = localId !== undefined && !localListed
    ? (sameMachineNodes.find(node => node.online) ?? sameMachineNodes[0])
    : undefined
  // 本机占位行（online === null 的那行）点行实际打开同机节点；同步按钮/面板
  // 也按这个目标节点的状态算，没有同机目标才降级为不适用。
  const syncTargetOf = (node: HostNode): HostNode =>
    node.online === null && localTarget !== undefined ? localTarget : node
  const visibleNodes: readonly HostNode[] | undefined = nodes === undefined
    ? undefined
    : nodes.filter(node => !(
      selfMachineId !== undefined && node.machineId === selfMachineId && node.nodeId !== localId
    ))
  const rows: readonly HostNode[] = visibleNodes === undefined
    ? (localId === undefined ? [] : [placeholderNode(localId)])
    : (localId !== undefined && !localListed
        ? [placeholderNode(localId), ...visibleNodes]
        : visibleNodes)
  const current: HostNode | undefined = currentId === undefined
    ? undefined
    : (nodes?.find(node => node.nodeId === currentId) ?? rows.find(node => node.nodeId === currentId))

  const displayName = (node: HostNode): string => {
    if (node.online === null) {
      const name = localTitle.trim() !== '' ? localTitle.trim() : node.nodeId
      return t('hostRow.selfWithName', { name })
    }
    const title = node.title.trim()
    return title === '' ? t('hostRow.selfPlaceholder') : title
  }

  const remember = (id: string): void => {
    setPrevious(id)
    // Store the node id only, never a grant. In-memory back still works if denied.
    try { sessionStorage.setItem(PREVIOUS_HOST_KEY, id) } catch { /* optional */ }
  }

  const switchTo = async (nodeId: string): Promise<void> => {
    request.current?.abort()
    setSwitching(false)
    setNotice(undefined)
    setGate(undefined)
    setPanelNode(undefined)
    if (nodeId === localId || nodeId === '') {
      if (frame) {
        remember(frame.nodeId)
        readyHost.current = undefined
        setFrame(undefined)
        onViewingChange?.(false)
      }
      setExpanded(false)
      return
    }
    if (nodeId === currentId && !failed.current) { setExpanded(false); return }
    const node = nodes?.find(row => row.nodeId === nodeId) ?? rows.find(row => row.nodeId === nodeId)
    if (node?.online === false) {
      setNotice(t('hostRow.offlineNotice', { title: displayName(node) }))
      return
    }
    if (node !== undefined && node.online === true && !node.tunnelUp) {
      setNotice(t('hostRow.tunnelDownNotice', { title: displayName(node) }))
      return
    }
    const controller = new AbortController()
    request.current = controller
    const timeout = window.setTimeout(() => {
      controller.abort()
      setSwitching(false)
      setNotice(t('hostRow.switchFailed'))
    }, SWITCH_TIMEOUT_MS)
    controller.signal.addEventListener('abort', () => { window.clearTimeout(timeout) }, { once: true })
    setSwitching(true)
    try {
      const response = await fetchFace(CENTRAL_SWITCH_PATH, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ nodeId }),
      })
      if (!response.ok) throw new Error('switch failed')
      const payload: unknown = await response.json()
      if (controller.signal.aborted) return
      const record = isRecord(payload) ? payload : undefined
      const urlValue = record?.['url']
      const pathValue = record?.['path']
      let src: string
      let origin: string | undefined
      let missingCenter: boolean
      if (typeof urlValue === 'string') {
        const target = portSwitchSrc(urlValue, node?.webPort, centralBaseUrl)
        if (target === undefined) throw new Error('unexpected switch url')
        src = target.src
        origin = target.origin
        missingCenter = false
      } else {
        if (webMode === 'port') throw new Error('unexpected switch path')
        const prefix = `/h/${encodeURIComponent(nodeId)}/?switch=`
        if (typeof pathValue !== 'string' || !pathValue.startsWith(prefix) || !/^[^&#]+$/.test(pathValue.slice(prefix.length))) {
          throw new Error('unexpected switch path')
        }
        const relative = `${pathValue}&embed=1`
        src = centralBaseUrl && centralBaseUrl !== window.location.origin
          ? new URL(relative, centralBaseUrl).href : relative
        missingCenter = !centralBaseUrl && !pageNodeIdFromPath(pathname ?? '')
      }
      // Skip failed or superseded loads: back should lead to a usable host.
      if (readyHost.current === nodeId) readyHost.current = undefined
      remember(readyHost.current ?? localId ?? '')
      failed.current = false
      setFrame({ nodeId, src, missingCenter, ...(origin === undefined ? {} : { origin }) })
      onViewingChange?.(true)
      setExpanded(false)
    } catch {
      if (!controller.signal.aborted) setNotice(t('hostRow.switchFailed'))
    } finally {
      window.clearTimeout(timeout)
      if (!controller.signal.aborted) setSwitching(false)
    }
  }

  function requestOpen(targetId: string): void {
    if (targetId === localId || targetId === '') { void switchTo(targetId); return }
    const node = nodes?.find(row => row.nodeId === targetId) ?? rows.find(row => row.nodeId === targetId)
    if (!isLocal || node === undefined || node.online !== true || !node.tunnelUp || webMode !== 'port') {
      void switchTo(targetId)
      return
    }
    // overview 还没回来：不能当成「不适用」直接打开，先进 loading 门禁并立刻拉取。
    if (overviewLoad.status === 'idle' || overviewLoad.status === 'loading') {
      setPanelNode(undefined)
      setGate({ nodeId: node.nodeId, targetId, waiting: false, checking: true })
      setSyncTick(tick => tick + 1)
      return
    }
    if (overviewLoad.status === 'unavailable' || overviewLoad.data === undefined) {
      void switchTo(targetId)
      return
    }
    const data = overviewLoad.data
    const nodeState = data.nodes[node.nodeId]
    const applicable = p1Applicable(webMode, node.online, node.tunnelUp, data, nodeState)
    if (needsGate(applicable, nodeState?.frontend)) {
      setPanelNode(undefined)
      setGate({ nodeId: node.nodeId, targetId, waiting: false })
      return
    }
    void switchTo(targetId)
  }

  async function startGateWarmup(): Promise<void> {
    if (gate === undefined || gate.checking === true) return
    const nodeId = gate.nodeId
    setGate(current => current !== undefined && current.nodeId === nodeId
      ? { ...current, starting: true, error: undefined } : current)
    const result = await syncApi.start(nodeId, ['frontend'])
    if (!result.ok) {
      setGate(current => current !== undefined && current.nodeId === nodeId
        ? {
            ...current,
            starting: false,
            error: result.error !== undefined
              ? t('sync.gate.failed', { error: result.error }) : t('sync.gate.startFailed'),
          }
        : current)
      return
    }
    setGate(current => current !== undefined && current.nodeId === nodeId
      ? { ...current, starting: false, waiting: true } : current)
    setSyncTick(tick => tick + 1)
  }

  const gateFrontend = gate === undefined ? undefined : overviewLoad.data?.nodes[gate.nodeId]?.frontend
  useEffect(() => {
    if (gate === undefined) return
    if (gate.checking === true) {
      if (overviewLoad.status === 'idle' || overviewLoad.status === 'loading') return
      const target = gate.targetId
      if (overviewLoad.status === 'unavailable' || overviewLoad.data === undefined) {
        setGate(undefined)
        void switchTo(target)
        return
      }
      const nodeState = overviewLoad.data.nodes[gate.nodeId]
      const applicable = overviewLoad.data.enabled && nodeState?.frontend.state !== 'unsupported'
      if (needsGate(applicable, nodeState?.frontend)) {
        setGate({ nodeId: gate.nodeId, targetId: target, waiting: false })
      } else {
        setGate(undefined)
        void switchTo(target)
      }
      return
    }
    if (!gate.waiting || gateFrontend === undefined) return
    if (gateFrontend.state === 'ready' || gateFrontend.state === 'partial') {
      const target = gate.targetId
      setGate(undefined)
      void switchTo(target)
    } else if (gateFrontend.state === 'failed' || gateFrontend.state === 'cancelled') {
      setGate({ ...gate, waiting: false })
    }
    // switchTo is recreated every render; the effect only fires on gate/overview changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate, overviewLoad, gateFrontend])

  async function saveTitle(): Promise<void> {
    const title = titleDraft.trim()
    if (!isValidHostTitle(title)) {
      setTitleError(t('hostRow.rename.invalid'))
      return
    }
    setTitleSaving(true)
    setTitleError(undefined)
    try {
      const response = await fetchFace(CENTRAL_TITLE_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ title }),
      })
      if (!response.ok) {
        setTitleError(response.status === 400 ? t('hostRow.rename.invalid') : t('hostRow.rename.failed'))
        return
      }
      let synced = false
      let savedTitle = title
      try {
        const payload: unknown = await response.json()
        synced = isRecord(payload) && payload['synced'] === true
        if (isRecord(payload) && typeof payload['title'] === 'string' && payload['title'].trim() !== '') {
          savedTitle = payload['title'].trim()
        }
      } catch { /* 200 但应答不成形：按未同步提示，不让用户以为已经进列表 */ }
      setLocalTitle(savedTitle)
      setEditingTitle(false)
      setTitleDraft('')
      setTitleNotice(t(synced ? 'hostRow.rename.savedSynced' : 'hostRow.rename.savedPending'))
      setRefreshSeq(seq => seq + 1)
    } catch {
      setTitleError(t('hostRow.rename.failed'))
    } finally {
      setTitleSaving(false)
    }
  }

  async function loadStoredTitle(seq: number): Promise<void> {
    try {
      const response = await fetchFace(CENTRAL_TITLE_PATH, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })
      if (!response.ok) return
      const payload: unknown = await response.json()
      const stored = isRecord(payload) && typeof payload['title'] === 'string' ? payload['title'].trim() : ''
      if (stored !== '' && seq === titleRequest.current && !titleTouched.current) setTitleDraft(stored)
    } catch { /* 取不到就用当前行/节点 id 的回退预填 */ }
  }

  function openRename(): void {
    const seq = ++titleRequest.current
    const local = localId === undefined ? undefined : rows.find(node => node.nodeId === localId)
    const localTitle = local === undefined ? '' : local.title.trim()
    setTitleDraft(localTitle !== '' ? localTitle : (localId ?? ''))
    setTitleError(undefined)
    setTitleNotice(undefined)
    setEditingTitle(true)
    titleTouched.current = false
    void loadStoredTitle(seq)
  }

  if (!wide && !frame) return null

  const triggerName = t('hostRow.triggerLabel')
  const triggerOnline = current?.online ?? null

  return (
    <div className={css.wrap}>
      <div className={css.box} data-open={expanded}>
      <div className={css.triggerRow}>
        <button
          type="button"
          className={css.trigger}
          aria-label={t('hostRow.label')}
          aria-expanded={expanded}
          aria-busy={switching}
          data-phase={switching ? 'switching' : 'idle'}
          onClick={() => {
            titleRequest.current += 1
            setEditingTitle(false)
            setTitleError(undefined)
            setTitleNotice(undefined)
            if (!expanded) setRefreshSeq(seq => seq + 1)
            setExpanded(open => !open)
          }}
        >
          <span className={css.hostNetwork} aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="6" y="1" width="8" height="5" rx="1.25" />
              <path d="M10 6v2M4.5 14v-3a1 1 0 0 1 1-1H8m4 0h2.5a1 1 0 0 1 1 1v3" />
              <rect x="1" y="14" width="7" height="5" rx="1.25" />
              <rect x="12" y="14" width="7" height="5" rx="1.25" />
            </svg>
            <span className={css.dot} data-online={triggerOnline === null ? 'unknown' : String(triggerOnline)} aria-hidden="true" />
          </span>
          <span className={css.name}>{triggerName}</span>
          {switching && <span className={css.switchingText}>{t('hostRow.switching')}</span>}
          <span className={css.chevron} data-open={String(expanded)} aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </button>
        {trailing}
      </div>

      {expanded && rows.length > 0 && (
        <div className={css.list} role="group" aria-label={t('hostRow.listLabel')}>
          {rows.map((node) => {
            const isCurrent = node.nodeId === currentId
            const offline = node.online === false
            const tunnelDown = node.online === true && !node.tunnelUp
            const syncNode = syncTargetOf(node)
            const nodeSync = overview?.nodes[syncNode.nodeId]
            const applicable = isLocal && syncNode.online === true && syncNode.tunnelUp
              && p1Applicable(webMode, syncNode.online, syncNode.tunnelUp, overview, nodeSync)
            const syncView = syncButtonView(applicable, nodeSync)
            const syncLabel = t(syncView.labelKey, { percent: syncView.percent })
            return (
              <div key={node.nodeId} className={css.rowWrap} data-host-row-wrap={node.nodeId}>
                <button
                  type="button"
                  className={css.item}
                  data-host-row={node.nodeId}
                  aria-current={isCurrent ? 'true' : undefined}
                  data-current={isCurrent ? 'true' : undefined}
                  data-offline={offline ? 'true' : undefined}
                  data-tunnel-down={tunnelDown ? 'true' : undefined}
                  onClick={() => {
                    // While a remote frame is open or its switch is in flight, the
                    // local row returns home immediately instead of opening the
                    // same-machine node page again.
                    const inFrame = frame !== undefined || switching
                    const targetId = !inFrame && node.online === null && localTarget !== undefined
                      ? localTarget.nodeId : node.nodeId
                    requestOpen(targetId)
                  }}
                >
                  <span
                    className={css.dot}
                    data-online={node.online === null ? 'unknown' : String(node.online)}
                    aria-hidden="true"
                  />
                  <span className={css.itemName}>{displayName(node)}</span>
                  {offline && <span className={css.offlineText}>{t('hostRow.offline')}</span>}
                  {tunnelDown && <span className={css.tunnelDownText}>{t('hostRow.tunnelDown')}</span>}
                  {node.nodeId === localId && node.online !== null && <span className={css.selfTag}>{t('hostRow.selfTag')}</span>}
                </button>
                {isLocal && wide && (
                  <button
                    type="button"
                    className={css.syncButton}
                    data-sync-button={node.nodeId}
                    data-sync-target={syncNode.nodeId}
                    data-sync-state={syncView.kind}
                    aria-label={t('sync.state.aria', { state: syncLabel })}
                    aria-pressed={panelNode === node.nodeId}
                    title={syncView.time === undefined
                      ? undefined : t('sync.lastSync', { time: new Date(syncView.time).toLocaleString() })}
                    disabled={overview === undefined}
                    onClick={(event) => {
                      event.stopPropagation()
                      setGate(undefined)
                      setPanelNode(previousNode => previousNode === node.nodeId ? undefined : node.nodeId)
                    }}
                  >
                    <span className={css.syncGlyph} aria-hidden="true">{syncGlyph(syncView.kind)}</span>
                    <span className={css.syncLabel}>{syncLabel}</span>
                  </button>
                )}
              </div>
            )
          })}
          {previous !== undefined && previous !== currentId && (
            <div key="__previous__" className={css.rowWrap} data-host-row-wrap="__previous__">
              <button
                type="button"
                className={css.item}
                data-host-row="__previous__"
                onClick={() => { void switchTo(previous) }}
              >
                {t('hostRow.previous')}
              </button>
            </div>
          )}
        </div>
      )}

      {panelNode !== undefined && (() => {
        const rowNode = nodes?.find(row => row.nodeId === panelNode) ?? rows.find(row => row.nodeId === panelNode)
        if (rowNode === undefined) return null
        const node = syncTargetOf(rowNode)
        return (
          <SyncPanel
            key={panelNode}
            t={t}
            fetchImpl={fetchFace}
            node={node}
            nodeTitle={displayName(node)}
            sync={overview?.nodes[node.nodeId]}
            overview={overview}
            onClose={() => { setPanelNode(undefined) }}
            onOpenViewer={setViewer}
            onRefresh={() => { setSyncTick(tick => tick + 1) }}
          />
        )
      })()}

      {gate !== undefined && (() => {
        const node = nodes?.find(row => row.nodeId === gate.nodeId) ?? rows.find(row => row.nodeId === gate.nodeId)
        const title = node === undefined ? gate.nodeId : displayName(node)
        const frontend = overviewLoad.data?.nodes[gate.nodeId]?.frontend
        const checking = gate.checking === true
        const active = frontend?.state === 'running' || frontend?.state === 'queued'
        const failed = frontend?.state === 'failed' || frontend?.state === 'cancelled'
        const percent = frontend?.percent ?? 0
        return (
          <div
            className={css.gate}
            role="dialog"
            aria-label={t(checking ? 'sync.gate.checkingTitle' : 'sync.gate.title')}
            data-sync-gate={gate.nodeId}
            data-sync-gate-loading={checking ? 'true' : undefined}
          >
            <div className={css.gateTitle}>
              {t(checking ? 'sync.gate.checkingTitle' : 'sync.gate.title')}
            </div>
            {checking
              ? <div className={css.gateText} aria-live="polite">{t('sync.gate.checking', { title })}</div>
              : (
                  <>
                    <div className={css.gateText}>{t('sync.gate.message', { title })}</div>
                    {active && <div className={css.gateText}>{t('sync.gate.progress', { percent })}</div>}
                    {frontend?.error !== undefined && frontend.error !== '' && (
                      <div className={css.panelError} role="alert">{t('sync.gate.failed', { error: frontend.error })}</div>
                    )}
                    {gate.error !== undefined && <div className={css.panelError} role="alert">{gate.error}</div>}
                  </>
                )}
            <div className={css.gateActions}>
              {!checking && (
                <button
                  type="button"
                  className={css.primaryButton}
                  disabled={gate.starting === true || active || (gate.waiting && !failed)}
                  onClick={() => { void startGateWarmup() }}
                >
                  {failed ? t('sync.gate.retry') : t('sync.gate.start')}
                </button>
              )}
              <button
                type="button"
                className={css.panelButton}
                onClick={() => {
                  const target = gate.targetId
                  setGate(undefined)
                  void switchTo(target)
                }}
              >
                {t('sync.gate.stillOpen')}
              </button>
              <button type="button" className={css.panelButton} onClick={() => { setGate(undefined) }}>
                {t('sync.gate.cancel')}
              </button>
            </div>
          </div>
        )
      })()}

      {expanded && localId !== undefined && (
        <div className={css.titleEditor}>
          {editingTitle
            ? (
                <form
                  className={css.titleForm}
                  onSubmit={event => { event.preventDefault(); void saveTitle() }}
                >
                  <input
                    className={css.titleInput}
                    type="text"
                    value={titleDraft}
                    aria-label={t('hostRow.rename.label')}
                    placeholder={t('hostRow.rename.placeholder')}
                    disabled={titleSaving}
                    onChange={event => {
                      titleTouched.current = true
                      setTitleDraft(event.target.value)
                      if (titleError !== undefined) setTitleError(undefined)
                    }}
                  />
                  <div className={css.titleActions}>
                    <button type="submit" className={css.titleButton} disabled={titleSaving}>
                      {titleSaving ? t('hostRow.rename.saving') : t('hostRow.rename.save')}
                    </button>
                    <button
                      type="button"
                      className={css.titleButton}
                      disabled={titleSaving}
                      onClick={() => { setEditingTitle(false); setTitleError(undefined) }}
                    >
                      {t('hostRow.rename.cancel')}
                    </button>
                  </div>
                  {titleError !== undefined && <div className={css.titleError} role="alert">{titleError}</div>}
                </form>
              )
            : (
                <button type="button" className={css.renameOpen} onClick={openRename}>
                  {t('hostRow.rename.open')}
                </button>
              )}
          {titleNotice !== undefined && (
            <div className={css.titleNotice} role="status" aria-live="polite">{titleNotice}</div>
          )}
        </div>
      )}
      </div>

      {frame && (
        <HostFrame
          key={frame.src}
          t={t}
          {...frame}
          origin={frame.origin ?? centralBaseUrl ?? window.location.origin}
          previous={previous || t('hostRow.selfPlaceholder')}
          onBack={() => { void switchTo(previous ?? '') }}
          onReady={() => { readyHost.current = frame.nodeId }}
          onFailed={() => { failed.current = true }}
        />
      )}
      {notice !== undefined && (
        <div className={css.status} role="status" aria-live="polite">{notice}</div>
      )}
      {stale && (
        <div className={clsx(css.status, css.stale)} role="status" aria-live="polite">{t('hostRow.stale')}</div>
      )}
      {viewer !== undefined && (
        <SnapshotViewer
          t={t}
          fetchImpl={fetchFace}
          request={viewer}
          onClose={() => { setViewer(undefined) }}
        />
      )}
    </div>
  )
}

function syncGlyph(kind: ReturnType<typeof syncButtonView>['kind']): string {
  switch (kind) {
    case 'synced': return '✓'
    case 'failed':
    case 'partial': return '!'
    case 'unsupported': return '–'
    default: return '↻'
  }
}
