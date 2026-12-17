import { describe, expect, it } from 'vitest'
import { buildSessionViewFromZip, parseSessionJsonl } from '../src/session-view.ts'
import { buildZip, type ZipFixtureEntry } from './sync-fixtures.ts'

function zipOf(entries: ZipFixtureEntry[]): Buffer {
  return buildZip(entries)
}

describe('session-view', () => {
  it('解析 JSONL：首行 header，事件归一为查看器条目', () => {
    const text = [
      JSON.stringify({ version: 2, id: 's1', title: '调试会话' }),
      JSON.stringify({ seq: 1, type: 'message', time: '2026-12-17T00:00:00Z', data: { role: 'user', content: [{ type: 'text', text: '你好' }] } }),
      JSON.stringify({ seq: 2, type: 'message', data: { role: 'assistant', content: [{ type: 'text', text: '在的' }, { type: 'tool_use', name: 'read', id: 't1' }] } }),
      JSON.stringify({ seq: 3, type: 'tool_result', data: { tool_use_id: 't1', content: 'file body' } }),
      'not-json',
    ].join('\n')
    const { header, events } = parseSessionJsonl(text)
    expect(header).toEqual({ version: 2, id: 's1', title: '调试会话' })
    expect(events).toHaveLength(3)
    expect(events[0]).toMatchObject({ type: 'message', seq: 1, role: 'user', text: '你好', time: Date.parse('2026-12-17T00:00:00Z') })
    expect(events[1]).toMatchObject({ type: 'message', role: 'assistant', text: '在的' })
    expect((events[1]?.data as { role?: string }).role).toBe('assistant')
    expect(events[2]).toMatchObject({ type: 'tool_result', toolCallId: 't1', text: 'file body' })
  })

  it('从导出 ZIP 构建查看器：根日志（含 session.jsonl 与版本号取最高）、附件与子会话列表', () => {
    const logV2 = [
      JSON.stringify({ version: 2, id: 's1', title: '标题' }),
      JSON.stringify({ seq: 1, type: 'message', data: { role: 'user', content: 'hi' } }),
    ].join('\n')
    const view = buildSessionViewFromZip(zipOf([
      { name: 'session.v1.jsonl', data: '{"version":1,"id":"s1","title":"旧"}\n' },
      { name: 'session.v2.jsonl', data: logV2, method: 8 },
      { name: 'subagents/sub-1/session.v2.jsonl', data: '{"version":2,"id":"sub-1"}\n' },
      { name: 'media/img.png', data: Buffer.from([1, 2, 3]) },
      { name: 'files/aa/bb.txt', data: 'file' },
    ]))
    expect(view.title).toBe('标题')
    expect(view.total).toBe(1)
    expect(view.events[0]).toMatchObject({ type: 'message', role: 'user', text: 'hi' })
    expect(view.files).toEqual([{ path: 'files/aa/bb.txt', size: 4 }])
    expect(view.media).toEqual([{ path: 'media/img.png', size: 3 }])
    expect(view.descendants).toEqual(['sub-1'])
  })

  it('支持 session.jsonl 无版本号；没有日志时为空视图', () => {
    const view = buildSessionViewFromZip(zipOf([{ name: 'session.jsonl', data: '{"id":"s1"}\n{"type":"x"}\n' }]))
    expect(view.header).toEqual({ id: 's1' })
    expect(view.total).toBe(1)
    const empty = buildSessionViewFromZip(zipOf([{ name: 'media/a', data: 'x' }]))
    expect(empty.header).toBeUndefined()
    expect(empty.events).toEqual([])
    expect(empty.total).toBe(0)
  })
})
