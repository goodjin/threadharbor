/**
 * Pure conversion of an exported session ZIP (one JSONL header line plus one
 * JSON event per line) into a read-only viewer index. Text is kept as plain
 * strings; nothing is executed or rendered as HTML here.
 */
import type { ZipEntry } from './zip-read.ts'
import { readZipEntries, type ZipLimits } from './zip-read.ts'

export type ViewerEvent = {
  readonly index: number
  readonly type: string
  readonly seq?: number
  readonly time?: number
  readonly role?: string
  readonly text?: string
  readonly name?: string
  readonly toolCallId?: string
  readonly data?: unknown
}

export type ViewerFileRef = { readonly path: string; readonly size: number }

export type SessionView = {
  readonly header: Record<string, unknown> | undefined
  readonly title: string
  readonly events: readonly ViewerEvent[]
  readonly total: number
  readonly files: readonly ViewerFileRef[]
  readonly media: readonly ViewerFileRef[]
  readonly descendants: readonly string[]
}

const ROOT_LOG_PATTERN = /^session(?:\.v(\d+))?\.jsonl$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      const text = textOf(item)
      if (text !== undefined && text !== '') parts.push(text)
    }
    return parts.length === 0 ? undefined : parts.join('\n')
  }
  if (isRecord(value)) {
    if (typeof value['text'] === 'string') return value['text']
    if (value['content'] !== undefined) return textOf(value['content'])
    if (typeof value['message'] === 'string') return value['message']
  }
  return undefined
}

function normalizeEvent(raw: unknown, index: number): ViewerEvent {
  if (!isRecord(raw)) {
    return { index, type: 'raw', data: typeof raw === 'string' ? raw : String(raw) }
  }
  const type = typeof raw['type'] === 'string'
    ? raw['type']
    : typeof raw['kind'] === 'string' ? raw['kind'] : 'event'
  const data = isRecord(raw['data']) ? raw['data'] : raw
  const seq = typeof raw['seq'] === 'number' ? raw['seq'] : typeof data['seq'] === 'number' ? data['seq'] : undefined
  const rawTime = raw['time'] ?? raw['timestamp'] ?? data['time'] ?? data['timestamp']
  const time = typeof rawTime === 'number' ? rawTime : typeof rawTime === 'string' && Number.isFinite(Date.parse(rawTime))
    ? Date.parse(rawTime) : undefined
  const role = typeof data['role'] === 'string' ? data['role'] : typeof raw['role'] === 'string' ? raw['role'] : undefined
  const message = isRecord(data['message']) ? data['message'] : data
  const name = typeof message['name'] === 'string'
    ? message['name']
    : typeof data['name'] === 'string' ? data['name'] : undefined
  const toolCallId = typeof message['tool_use_id'] === 'string'
    ? message['tool_use_id']
    : typeof data['toolCallId'] === 'string' ? data['toolCallId'] : undefined
  const text = data['text'] !== undefined ? textOf(data['text'])
    : message['content'] !== undefined ? textOf(message['content'])
      : data['content'] !== undefined ? textOf(data['content']) : undefined
  return {
    index,
    type,
    ...(seq === undefined ? {} : { seq }),
    ...(time === undefined ? {} : { time }),
    ...(role === undefined ? {} : { role }),
    ...(text === undefined ? {} : { text }),
    ...(name === undefined ? {} : { name }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
    data,
  }
}

/** Parse canonical JSONL: first object is the header, the rest are events. */
export function parseSessionJsonl(text: string): { header: Record<string, unknown> | undefined; events: ViewerEvent[] } {
  let header: Record<string, unknown> | undefined
  const events: ViewerEvent[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (header === undefined) {
      if (isRecord(parsed)) header = parsed
      continue
    }
    events.push(normalizeEvent(parsed, events.length))
  }
  return { header, events }
}

function pickRootLog(entries: readonly ZipEntry[]): ZipEntry | undefined {
  let best: { version: number; entry: ZipEntry } | undefined
  for (const entry of entries) {
    if (entry.directory) continue
    const match = ROOT_LOG_PATTERN.exec(entry.path)
    if (match === null) continue
    const version = match[1] === undefined ? 0 : Number(match[1])
    if (best === undefined || version > best.version) best = { version, entry }
  }
  return best?.entry
}

function titleOf(header: Record<string, unknown> | undefined): string {
  if (header === undefined) return ''
  for (const key of ['title', 'name']) {
    const value = header[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  const meta = isRecord(header['metadata']) ? header['metadata'] : isRecord(header['projections']) ? header['projections'] : undefined
  if (meta !== undefined) {
    for (const key of ['title', 'sessionListMetadata']) {
      const value = meta[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
      if (isRecord(value) && typeof value['title'] === 'string') return value['title'].trim()
    }
  }
  return ''
}

/** Build the viewer index from extracted ZIP entries (root log + attachments). */
export function buildSessionView(entries: readonly ZipEntry[]): SessionView {
  const log = pickRootLog(entries)
  const parsed = log === undefined ? { header: undefined, events: [] } : parseSessionJsonl(log.data.toString('utf8'))
  const files: ViewerFileRef[] = []
  const media: ViewerFileRef[] = []
  const descendants: string[] = []
  for (const entry of entries) {
    if (entry.directory || entry === log) continue
    if (entry.path.startsWith('files/')) files.push({ path: entry.path, size: entry.data.length })
    else if (entry.path.startsWith('media/')) media.push({ path: entry.path, size: entry.data.length })
    else if (entry.path.startsWith('subagents/') && entry.path.endsWith('.jsonl')) {
      const sid = entry.path.split('/')[1]
      if (sid !== undefined && !descendants.includes(sid)) descendants.push(sid)
    }
  }
  const header = parsed.header
  return {
    header,
    title: titleOf(header),
    events: parsed.events,
    total: parsed.events.length,
    files,
    media,
    descendants,
  }
}

/** Parse the raw ZIP bytes of one exported session into a viewer index. */
export function buildSessionViewFromZip(buffer: Buffer | Uint8Array, limits?: Partial<ZipLimits>): SessionView {
  return buildSessionView(readZipEntries(buffer, limits))
}
