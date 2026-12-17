/**
 * Minimal read-only ZIP reader for session export snapshots: parses the
 * central directory, extracts stored/deflated entries with node:zlib, and
 * enforces strict limits (entry count, per-entry and total size, compression
 * ratio, path traversal, encryption, unsupported methods).
 */
import { inflateRawSync } from 'node:zlib'

export type ZipLimits = {
  readonly maxEntries: number
  readonly maxEntryBytes: number
  readonly maxTotalBytes: number
  /** Maximum accepted uncompressed/compressed ratio for deflated entries. */
  readonly maxRatio: number
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 2000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxRatio: 200,
}

export type ZipEntry = {
  readonly path: string
  readonly directory: boolean
  readonly method: 0 | 8
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly crc32: number
  readonly data: Buffer
}

export class ZipReadError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ZipReadError'
    this.code = code
  }
}

const EOCD_SIG = 0x06054b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ (data[i] ?? 0)) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Validate a ZIP entry path: no absolute paths, backslashes, traversal or NUL. */
export function safeZipEntryPath(raw: string): string | undefined {
  if (raw === '' || raw.length > 4096) return undefined
  if (raw.includes('\0') || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return undefined
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return undefined
  const isDir = raw.endsWith('/')
  const trimmed = isDir ? raw.slice(0, -1) : raw
  if (trimmed === '') return undefined
  const segments = trimmed.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return undefined
  }
  return isDir ? `${segments.join('/')}/` : segments.join('/')
}

type CentralEntry = {
  path: string
  directory: boolean
  flags: number
  method: number
  crc: number
  compressedSize: number
  uncompressedSize: number
  localOffset: number
}

/**
 * Read every entry of a ZIP buffer under the given limits.
 * @param buffer - complete ZIP bytes.
 * @param limits - optional size/count caps.
 * @returns entries in central-directory order (directories carry empty data).
 */
export function readZipEntries(buffer: Buffer | Uint8Array, limits: Partial<ZipLimits> = {}): ZipEntry[] {
  const caps: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...limits }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (buf.length < 22) throw new ZipReadError('zip-truncated', 'ZIP is too short')
  const eocd = findEocd(buf)
  if (eocd < 0) throw new ZipReadError('zip-eocd-missing', 'ZIP end-of-central-directory record is missing')
  const diskNumber = buf.readUInt16LE(eocd + 4)
  const cdDisk = buf.readUInt16LE(eocd + 6)
  const entriesOnDisk = buf.readUInt16LE(eocd + 8)
  const totalEntries = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipReadError('zip-multidisk', 'multi-disk ZIP is not supported')
  }
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new ZipReadError('zip64-unsupported', 'ZIP64 archives are not supported')
  }
  if (totalEntries > caps.maxEntries) throw new ZipReadError('zip-too-many-entries', 'ZIP has too many entries')
  if (cdOffset + cdSize > buf.length) throw new ZipReadError('zip-truncated', 'ZIP central directory is out of bounds')

  const central: CentralEntry[] = []
  let cursor = cdOffset
  let totalDeclared = 0
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > cdOffset + cdSize) throw new ZipReadError('zip-corrupt', 'central directory entry is truncated')
    if (buf.readUInt32LE(cursor) !== CENTRAL_SIG) throw new ZipReadError('zip-corrupt', 'bad central directory signature')
    const flags = buf.readUInt16LE(cursor + 8)
    const method = buf.readUInt16LE(cursor + 10)
    const crc = buf.readUInt32LE(cursor + 16)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localOffset = buf.readUInt32LE(cursor + 42)
    const next = cursor + 46 + nameLen + extraLen + commentLen
    if (next > cdOffset + cdSize) throw new ZipReadError('zip-corrupt', 'central directory entry exceeds its size')
    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor = next
    if ((flags & 0x0001) !== 0) throw new ZipReadError('zip-encrypted', 'encrypted ZIP entries are not supported')
    if (method !== 0 && method !== 8) throw new ZipReadError('zip-unsupported-method', `unsupported ZIP compression method ${String(method)}`)
    const path = safeZipEntryPath(rawName)
    if (path === undefined) throw new ZipReadError('zip-unsafe-path', 'ZIP contains an unsafe entry path')
    if (uncompressedSize > caps.maxEntryBytes) throw new ZipReadError('zip-entry-too-large', 'ZIP entry exceeds the per-entry limit')
    if (method === 8 && compressedSize > 0 && uncompressedSize > 1024 * 1024
      && uncompressedSize / compressedSize > caps.maxRatio) {
      throw new ZipReadError('zip-bomb-ratio', 'ZIP entry compression ratio exceeds the limit')
    }
    totalDeclared += uncompressedSize
    if (totalDeclared > caps.maxTotalBytes) throw new ZipReadError('zip-too-large', 'ZIP uncompressed total exceeds the limit')
    central.push({
      path,
      directory: path.endsWith('/'),
      flags,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localOffset,
    })
  }

  const entries: ZipEntry[] = []
  let totalExtracted = 0
  for (const item of central) {
    if (item.directory) {
      entries.push({
        path: item.path,
        directory: true,
        method: item.method as 0 | 8,
        compressedSize: item.compressedSize,
        uncompressedSize: 0,
        crc32: item.crc,
        data: Buffer.alloc(0),
      })
      continue
    }
    if (item.localOffset + 30 > buf.length) throw new ZipReadError('zip-truncated', 'local file header is out of bounds')
    if (buf.readUInt32LE(item.localOffset) !== LOCAL_SIG) throw new ZipReadError('zip-corrupt', 'bad local file header signature')
    const localFlags = buf.readUInt16LE(item.localOffset + 6)
    if ((localFlags & 0x0001) !== 0) throw new ZipReadError('zip-encrypted', 'encrypted ZIP entries are not supported')
    const nameLen = buf.readUInt16LE(item.localOffset + 26)
    const extraLen = buf.readUInt16LE(item.localOffset + 28)
    const dataStart = item.localOffset + 30 + nameLen + extraLen
    const dataEnd = dataStart + item.compressedSize
    if (dataEnd > buf.length) throw new ZipReadError('zip-truncated', 'ZIP entry data is out of bounds')
    const compressed = buf.subarray(dataStart, dataEnd)
    let data: Buffer
    if (item.method === 0) {
      if (compressed.length !== item.uncompressedSize) throw new ZipReadError('zip-corrupt', 'stored entry size mismatch')
      data = Buffer.from(compressed)
    } else {
      try {
        data = inflateRawSync(compressed, {
          maxOutputLength: Math.min(caps.maxEntryBytes, item.uncompressedSize + 1),
        })
      } catch {
        throw new ZipReadError('zip-inflate-failed', 'ZIP entry could not be inflated')
      }
      if (data.length !== item.uncompressedSize) throw new ZipReadError('zip-corrupt', 'inflated size mismatch')
    }
    totalExtracted += data.length
    if (totalExtracted > caps.maxTotalBytes) throw new ZipReadError('zip-too-large', 'ZIP extracted total exceeds the limit')
    if (crc32(data) !== item.crc) throw new ZipReadError('zip-corrupt', 'ZIP entry CRC mismatch')
    entries.push({
      path: item.path,
      directory: false,
      method: item.method as 0 | 8,
      compressedSize: item.compressedSize,
      uncompressedSize: item.uncompressedSize,
      crc32: item.crc,
      data,
    })
  }
  return entries
}

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 22 - 0xffff)
  for (let offset = buf.length - 22; offset >= min; offset -= 1) {
    if (buf.readUInt32LE(offset) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(offset + 20)
      if (offset + 22 + commentLen <= buf.length) return offset
    }
  }
  return -1
}
