import { describe, expect, it } from 'vitest'
import { crc32, readZipEntries, safeZipEntryPath, ZipReadError } from '../src/zip-read.ts'
import { buildZip } from './sync-fixtures.ts'

describe('zip-read', () => {
  it('读 stored 与 deflate 条目，目录条目无数据', () => {
    const zip = buildZip([
      { name: 'session.v2.jsonl', data: 'header\n{"type":"message"}\n', method: 8 },
      { name: 'media/a.png', data: Buffer.from([1, 2, 3, 4]), method: 0 },
      { name: 'files/' },
    ])
    const entries = readZipEntries(zip)
    expect(entries.map(entry => entry.path)).toEqual(['session.v2.jsonl', 'media/a.png', 'files/'])
    expect(entries[0]?.data.toString('utf8')).toBe('header\n{"type":"message"}\n')
    expect(entries[1]?.data).toEqual(Buffer.from([1, 2, 3, 4]))
    expect(entries[2]?.directory).toBe(true)
    expect(entries[2]?.data.length).toBe(0)
    expect(crc32(Buffer.from('hello'))).toBe(0x3610a686)
  })

  it('拒绝路径穿越、绝对路径、反斜杠与 NUL', () => {
    expect(safeZipEntryPath('../evil')).toBeUndefined()
    expect(safeZipEntryPath('a/../../evil')).toBeUndefined()
    expect(safeZipEntryPath('/etc/passwd')).toBeUndefined()
    expect(safeZipEntryPath('C:/windows/x')).toBeUndefined()
    expect(safeZipEntryPath('a\\b')).toBeUndefined()
    expect(safeZipEntryPath('a\u0000b')).toBeUndefined()
    expect(safeZipEntryPath('./a')).toBeUndefined()
    expect(safeZipEntryPath('ok/a.txt')).toBe('ok/a.txt')
    expect(safeZipEntryPath('dir/')).toBe('dir/')
  })

  it('拒绝恶意条目（路径穿越、加密、不支持压缩法、CRC 不符）', () => {
    expect(() => readZipEntries(buildZip([{ name: '../secret', data: 'x' }]))).toThrow(ZipReadError)
    expect(() => readZipEntries(buildZip([{ name: 'ok', data: 'x', flags: 1 }]))).toThrow(/encrypted/)
    expect(() => readZipEntries(buildZip([{ name: 'ok', data: 'x', method: 0, flags: 0 }]))).not.toThrow()
    const badCrc = buildZip([{ name: 'ok', data: 'abc', crc: 0x12345678 }])
    expect(() => readZipEntries(badCrc)).toThrow(/CRC/)
  })

  it('限额：条目数、单条大小、总量与压缩比（zip bomb）', () => {
    const many = buildZip(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })))
    expect(() => readZipEntries(many, { maxEntries: 4 })).toThrow(/too many entries/)
    const big = buildZip([{ name: 'big', data: Buffer.alloc(2048, 1) }])
    expect(() => readZipEntries(big, { maxEntryBytes: 1024 })).toThrow(/per-entry limit/)
    expect(() => readZipEntries(big, { maxTotalBytes: 1024 })).toThrow(/total/)
    const bomb = buildZip([{ name: 'bomb', data: Buffer.alloc(2 * 1024 * 1024, 0), method: 8 }])
    expect(() => readZipEntries(bomb, { maxEntryBytes: 8 * 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 })).toThrow(/compression ratio|inflate/)
  })

  it('截断/非 ZIP 输入被拒绝', () => {
    expect(() => readZipEntries(Buffer.from('not a zip'))).toThrow(/too short|end-of-central/)
    const zip = buildZip([{ name: 'a', data: 'hello world' }])
    expect(() => readZipEntries(zip.subarray(0, zip.length - 10))).toThrow(ZipReadError)
  })
})
