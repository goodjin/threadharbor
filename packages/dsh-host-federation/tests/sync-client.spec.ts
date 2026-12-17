import { afterEach, describe, expect, it } from 'vitest'
import { SyncClient, SyncClientError, SyncTooLargeError, SyncUnsupportedError } from '../src/sync-client.ts'
import { attachMuxServer, buildZip, jsonReply, startTestServer, type MuxPeer, type TestServer } from './sync-fixtures.ts'

const servers: TestServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
})

async function server(
  handler: Parameters<typeof startTestServer>[0],
): Promise<TestServer> {
  const started = await startTestServer(handler)
  servers.push(started)
  return started
}

describe('sync-client：授权与节点连接', () => {
  it('path 模式：向中心申请 grant，经 /h/<id>/?switch= 换 cookie 留在内存，后续请求带 Cookie 头', async () => {
    const central = await server((req, res, body) => {
      if (req.method === 'GET' && req.url === '/central/v1/nodes') {
        return jsonReply(res, { webMode: 'path', nodes: [{ nodeId: 'bridge1', title: 'b', online: true, tunnelUp: true }] })
      }
      if (req.method === 'POST' && req.url === '/central/v1/switch') {
        expect(JSON.parse(body.toString())).toEqual({ fromNodeId: 'desktop', toNodeId: 'bridge1' })
        expect(req.headers.authorization).toBe('Bearer shared-token')
        return jsonReply(res, { grant: 'g1', toNodeId: 'bridge1', expiresAt: 0 })
      }
      if (req.url?.startsWith('/h/bridge1/?switch=')) {
        expect(req.headers.cookie).toBeUndefined()
        res.writeHead(303, {
          location: '/h/bridge1/',
          'set-cookie': [
            'dsh-auth-abc--bridge1=cookie-value; Path=/h/bridge1; HttpOnly',
            'th_slot=slot-value; Path=/h/bridge1; HttpOnly',
          ],
        })
        res.end()
        return
      }
      if (req.url === '/h/bridge1/api/session/list') {
        expect(req.headers.cookie).toBe('dsh-auth-abc--bridge1=cookie-value; th_slot=slot-value')
        const payload = JSON.parse(body.toString()) as Record<string, unknown>
        expect(payload).toMatchObject({ type: 'client-request', method: 'session/list', payload: { args: { _request: {} } } })
        return jsonReply(res, { rpcId: 'x', result: { ok: true, value: { items: [] } } })
      }
      jsonReply(res, { error: 'not-found' }, 404)
    })
    const client = new SyncClient({ centralBaseUrl: central.origin, sharedToken: 'shared-token', selfNodeId: 'desktop' })
    const sessions = await client.listSessions('bridge1')
    expect(sessions).toEqual([])
    expect(client.cookieNames('bridge1')).toEqual(['dsh-auth-abc--bridge1', 'th_slot'])
    expect(central.requests.some(req => req.url === '/h/bridge1/api/session/list')).toBe(true)
  })

  it('port 模式：用中心返回的 toWebPort 兑换端口 URL，保留前缀 cookie 原名发送', async () => {
    const central = await server((req, res, body) => {
      if (req.method === 'GET' && req.url === '/central/v1/nodes') {
        return jsonReply(res, { webMode: 'port', nodes: [{ nodeId: 'mac', online: true, tunnelUp: true, webPort: 29_519 }] })
      }
      if (req.method === 'POST' && req.url === '/central/v1/switch') {
        return jsonReply(res, { grant: 'g2', toNodeId: 'mac', webMode: 'port', toWebPort: 29_519 })
      }
      if (req.url?.startsWith('/?switch=')) {
        res.writeHead(303, { 'set-cookie': ['thn.mac.dsh-auth-x=v; Path=/; Secure'] })
        res.end()
        return
      }
      if (req.url === '/api/session/list') {
        expect(req.headers.cookie).toBe('thn.mac.dsh-auth-x=v')
        return jsonReply(res, {
          rpcId: 'r',
          result: { ok: true, value: { items: [{ sessionId: 's1', updatedAt: 5, projections: { title: '标题' } }] } },
        })
      }
      jsonReply(res, { error: 'not-found' }, 404)
    })
    // A fixed-port fake for port mode is not needed: use the center origin as public host by
    // rewriting the client option below through a local proxy server on the toWebPort? Instead
    // assert the computed URL via a fetch wrapper that redirects the port URL to our test server.
    const observed: string[] = []
    const fetchImpl = (input: string, init?: RequestInit): Promise<Response> => {
      observed.push(input)
      const url = new URL(input)
      if (url.port === '29519') url.port = new URL(central.origin).port
      url.protocol = 'http:'
      url.hostname = '127.0.0.1'
      return fetch(url.href, init)
    }
    const client = new SyncClient({
      centralBaseUrl: central.origin, sharedToken: 'shared-token', selfNodeId: 'desktop', fetch: fetchImpl,
    })
    const sessions = await client.listSessions('mac')
    expect(sessions[0]).toMatchObject({ sessionId: 's1', title: '标题', updatedAt: 5 })
    expect(observed.some(url => url.includes(':29519/?switch='))).toBe(true)
    expect(client.cookieNames('mac')).toEqual(['thn.mac.dsh-auth-x'])
  })

  it('401 只重换一次并重试；再次 401 抛 node-unauthorized', async () => {
    let switches = 0
    let apiCalls = 0
    const central = await server((req, res, body) => {
      if (req.method === 'GET' && req.url === '/central/v1/nodes') {
        return jsonReply(res, { webMode: 'path', nodes: [{ nodeId: 'n1', online: true, tunnelUp: true }] })
      }
      if (req.method === 'POST' && req.url === '/central/v1/switch') {
        switches += 1
        return jsonReply(res, { grant: `g${String(switches)}`, toNodeId: 'n1', webMode: 'path' })
      }
      if (req.url?.startsWith('/h/n1/?switch=')) {
        res.writeHead(303, { 'set-cookie': [`dsh-auth-x--n1=val${String(switches)}; Path=/`] })
        res.end()
        return
      }
      if (req.url === '/h/n1/api/session/list') {
        apiCalls += 1
        if (apiCalls <= 1) { res.writeHead(401); res.end('no'); return }
        expect(req.headers.cookie).toBe('dsh-auth-x--n1=val2')
        return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { items: [] } } })
      }
      jsonReply(res, { error: 'not-found' }, 404)
    })
    const client = new SyncClient({ centralBaseUrl: central.origin, sharedToken: 't', selfNodeId: 'desktop' })
    await expect(client.listSessions('n1')).resolves.toEqual([])
    expect(switches).toBe(2)
    expect(apiCalls).toBe(2)
    // Now force a third 401 (server always rejects after cookie val2 count) to see the failure.
    let rejectAll = false
    const server2 = await server((req, res) => {
      if (req.url === '/central/v1/nodes') return jsonReply(res, { webMode: 'path', nodes: [{ nodeId: 'n2', online: true, tunnelUp: true }] })
      if (req.url === '/central/v1/switch') return jsonReply(res, { grant: 'g', toNodeId: 'n2', webMode: 'path' })
      if (req.url?.startsWith('/h/n2/?switch=')) { res.writeHead(303, { 'set-cookie': ['dsh-auth-x--n2=val; Path=/'] }); res.end(); return }
      if (req.url === '/h/n2/api/session/list' && rejectAll) { res.writeHead(401); res.end(); return }
      jsonReply(res, { error: 'not-found' }, 404)
    })
    const client2 = new SyncClient({ centralBaseUrl: server2.origin, sharedToken: 't', selfNodeId: 'desktop' })
    rejectAll = true
    await expect(client2.listSessions('n2')).rejects.toBeInstanceOf(SyncClientError)
  })
})

describe('sync-client：节点 API 兼容与限额', () => {
  function nodeHandler(overrides: Partial<Record<string, (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, body: Buffer) => void>> = {}) {
    return async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, body: Buffer): Promise<void> => {
      const url = req.url ?? '/'
      if (url === '/api/workspace/list' && overrides['workspaceList'] !== undefined) return overrides['workspaceList'](req, res, body)
      if (url === '/api/workspaceFiles/list') {
        expect(JSON.parse(body.toString())).toMatchObject({ method: 'workspaceFiles/list', payload: { args: { workspaceFileScopeId: 's1', path: '.' } } })
        return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { path: '.', entries: [{ name: 'src', type: 'directory' }, { name: 'a.txt', type: 'file', size: 3 }], truncated: false } } })
      }
      if (url === '/api/workspaceFiles/readBytes') {
        expect(JSON.parse(body.toString())).toMatchObject({ method: 'workspaceFiles/readBytes', payload: { args: { workspaceFileScopeId: 's1', path: 'a.txt', options: {} } } })
        const boundary = '----thboundary'
        const metadata = JSON.stringify({ rpcId: 'r', result: { ok: true, value: { data: null, bytes: 5 } }, attachments: [{ codec: 'bytes', part: 'p0', path: ['value', 'data'] }] })
        const binary = Buffer.from('hello')
        const payload = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Disposition: form-data; name="p0"; filename="a.txt"\r\nContent-Type: application/octet-stream\r\n\r\n`),
          binary,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ])
        res.writeHead(200, { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': payload.length })
        res.end(payload)
        return
      }
      if (url.startsWith('/api/session.export')) {
        const zip = buildZip([{ name: 'session.jsonl', data: '{"id":"s1"}\n' }])
        res.writeHead(200, { 'content-type': 'application/zip', 'content-length': zip.length })
        res.end(zip)
        return
      }
      if (url === '/api/session/list') return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { items: [] } } })
      jsonReply(res, { error: 'not-found' }, 404)
    }
  }

  async function makeClient(
    handler: Parameters<typeof startTestServer>[0],
    mux: {
      reject?: (req: import('node:http').IncomingMessage, url: URL) => number | undefined
      onConnect?: (req: import('node:http').IncomingMessage, url: URL, peer: MuxPeer) => void
    } = {},
  ): Promise<{ client: SyncClient; central: TestServer }> {
    const node = await server(handler)
    const central = await server(async (req, res, body) => {
      const url = req.url ?? '/'
      if (url === '/central/v1/nodes') return jsonReply(res, { webMode: 'path', nodes: [{ nodeId: 'n1', online: true, tunnelUp: true }] })
      if (url === '/central/v1/switch') return jsonReply(res, { grant: 'g', toNodeId: 'n1', webMode: 'path' })
      if (url.startsWith('/h/n1/?switch=')) { res.writeHead(303, { 'set-cookie': ['dsh-auth-x--n1=v; Path=/'] }); res.end(); return }
      if (!url.startsWith('/h/n1/')) { jsonReply(res, { error: 'not-found' }, 404); return }
      const stripped = url.slice('/h/n1'.length)
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string' && key !== 'host' && key !== 'content-length') headers[key] = value
      }
      if (req.headers.cookie !== undefined) headers.cookie = 'dsh-auth-x--n1=v'
      const upstream = await fetch(node.origin + stripped, {
        method: req.method ?? 'GET',
        headers,
        ...(body.length > 0 ? { body: body.toString('utf8') } : {}),
      })
      const data = Buffer.from(await upstream.arrayBuffer())
      const outHeaders: Record<string, string> = {}
      upstream.headers.forEach((value, key) => { outHeaders[key] = value })
      res.writeHead(upstream.status, outHeaders)
      res.end(data)
    })
    attachMuxServer(central.server, {
      ...(mux.reject === undefined ? {} : { reject: mux.reject }),
      onConnect: (req, url, peer) => {
        if (mux.onConnect !== undefined) mux.onConnect(req, url, peer)
      },
    })
    return { client: new SyncClient({ centralBaseUrl: central.origin, sharedToken: 't', selfNodeId: 'desktop' }), central }
  }

  it('workspaceFiles list/readBytes（multipart 二进制）与 export 读取', async () => {
    const { client } = await makeClient(nodeHandler())
    const listing = await client.listWorkspaceFiles('n1', 's1', '.')
    expect(listing.entries.map(entry => entry.name)).toEqual(['src', 'a.txt'])
    expect(await client.readWorkspaceFile('n1', 's1', 'a.txt')).toEqual(Buffer.from('hello'))
    const zip = await client.fetchExport('n1', 's1', { maxBytes: 1024 * 1024 })
    expect(zip.subarray(0, 2).toString()).toBe('PK')
  })

  it('export 超过 maxBytes 抛 too-large；404 端点抛 unsupported', async () => {
    const { client } = await makeClient(nodeHandler())
    await expect(client.fetchExport('n1', 's1', { maxBytes: 10 })).rejects.toBeInstanceOf(SyncTooLargeError)
    await expect(client.listWorkspaceFiles('n1', 's1', '.')).resolves.toBeDefined()
    // Unknown endpoint returns 404 → unsupported.
    const { client: c2 } = await makeClient(async (req, res) => {
      if (req.url?.startsWith('/h/n1/?switch=')) { res.writeHead(303, { 'set-cookie': ['dsh-auth-x--n1=v; Path=/'] }); res.end(); return }
      jsonReply(res, { error: 'not-found' }, 404)
    })
    await expect(c2.listSessions('n1')).rejects.toBeInstanceOf(SyncUnsupportedError)
  })

  it('workspaceBaseline：经 /api/remote.mux WebSocket stream carrier 打开 workspace/follow，读首个 baseline 帧并取消', async () => {
    const baseline = {
      items: [{ workspaceId: 'w1', path: '/p', title: 'P', sessionIds: ['s1'], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
      archivedSessionIds: ['s9'],
      pinnedSessionIds: ['s1'],
    }
    let muxPeer: MuxPeer | undefined
    const upgrades: Array<{ path: string; cookie: string | undefined }> = []
    const { client } = await makeClient(nodeHandler(), {
      onConnect: (req, url, peer) => {
        muxPeer = peer
        upgrades.push({ path: url.pathname, cookie: req.headers.cookie })
        peer.onMessage(message => {
          if (message['type'] !== 'open') return
          // Real 0.3.0 wire shape: stream frame item with a baseline frame value.
          peer.sendFragmented({
            type: 'item',
            streamId: message['streamId'],
            value: { type: 'baseline', value: baseline },
          })
        })
      },
    })
    const result = await client.workspaceBaseline('n1')
    expect(result.items[0]).toMatchObject({ workspaceId: 'w1', path: '/p', title: 'P', sessionIds: ['s1'] })
    expect(result.archivedSessionIds).toEqual(['s9'])
    expect(result.pinnedSessionIds).toEqual(['s1'])
    expect(upgrades).toEqual([{ path: '/h/n1/api/remote.mux', cookie: 'dsh-auth-x--n1=v' }])
    const open = muxPeer?.messages.find(message => message['type'] === 'open')
    expect(open).toMatchObject({ endpoint: 'workspace/follow', payload: { args: {} } })
    await new Promise(resolve => { setTimeout(resolve, 20) })
    expect(muxPeer?.messages.some(message => message['type'] === 'cancel')).toBe(true)
  })

  it('workspaceBaseline：stream carrier 握手 401 时重换 cookie 重试一次', async () => {
    const baseline = { items: [{ workspaceId: 'w2', path: '/q', title: 'Q', sessionIds: ['s1'] }], archivedSessionIds: [], pinnedSessionIds: [] }
    let attempts = 0
    const { client, central } = await makeClient(nodeHandler(), {
      reject: () => {
        attempts += 1
        return attempts === 1 ? 401 : undefined
      },
      onConnect: (_req, _url, peer) => {
        peer.onMessage(message => {
          if (message['type'] !== 'open') return
          peer.send({ type: 'item', streamId: message['streamId'], value: { type: 'baseline', value: baseline } })
        })
      },
    })
    const result = await client.workspaceBaseline('n1')
    expect(result.items[0]?.workspaceId).toBe('w2')
    expect(attempts).toBe(2)
    expect(central.requests.filter(req => req.url === '/central/v1/switch')).toHaveLength(2)
  })

  it('workspaceBaseline：stream carrier 不可用（握手 404）时回退旧 /api/workspace/list；都失败则 unsupported', async () => {
    const baseline = { items: [{ workspaceId: 'w1', path: '/p', title: 'P', sessionIds: ['s1'] }], archivedSessionIds: ['s9'], pinnedSessionIds: [] }
    const fallback = await makeClient(nodeHandler({
      workspaceList: (_req, res) => { jsonReply(res, { value: baseline }) },
    }), { reject: () => 404 })
    const viaList = await fallback.client.workspaceBaseline('n1')
    expect(viaList.items).toHaveLength(1)

    const unsupported = await makeClient(nodeHandler({
      workspaceList: (_req, res) => { jsonReply(res, { error: 'not-found' }, 404) },
    }), { reject: () => 404 })
    await expect(unsupported.client.workspaceBaseline('n1')).rejects.toBeInstanceOf(SyncUnsupportedError)
  })
})
