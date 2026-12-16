/**
 * Live-socket scaffolding for the §5.7 forwarding tests.
 *
 * The forwarding layer only exists end to end: a fake upstream DSH is one real
 * `node:http` server on an ephemeral port, the center is another, and the test
 * drives them with ordinary HTTP requests. No real DSH, no SSH, no nginx.
 */

import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { CentralServer } from '../src/server.ts'
import type { CentralConfig } from '../src/config.ts'
import { nodeToken, testConfig } from './helpers.ts'

/** The shared token the tests configure and send. */
export const TOKEN = 'test-shared-token'

/** The public domain the center puts in the exchange request's `Host` (§5.8). */
export const PUBLIC_HOST = 'center.example.com'

/** One HTTP response, kept as text. */
export type Reply = {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: string
}

/** One request the fake upstream saw. */
export type Seen = {
  readonly method: string
  readonly url: string
  readonly headers: IncomingHttpHeaders
  readonly body: string
}

/** Send one request to a loopback port. `agent: false` keeps closing the center fast. */
export function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string | string[]> = {},
  body?: string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers, agent: false },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      },
    )
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** A JSON POST with an explicit bearer token. */
export function controlAs(port: number, token: string, path: string, payload: unknown): Promise<Reply> {
  const body = JSON.stringify(payload)
  return call(port, 'POST', path, {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
  }, body)
}

/** A JSON POST with the observer shared token. */
export function control(port: number, path: string, payload: unknown): Promise<Reply> {
  return controlAs(port, TOKEN, path, payload)
}

/** A fake node DSH: one HTTP server that records every request and calls the handler. */
export async function startUpstream(
  handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void,
): Promise<{ readonly port: number; readonly seen: Seen[]; readonly close: () => Promise<void> }> {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const entry: Seen = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      seen.push(entry)
      handler(req, res, entry)
    })
  })
  const port = await listen(server)
  return {
    port,
    seen,
    close: () => close(server),
  }
}

/** The center on an ephemeral loopback port, handing out exactly `upstreamPort`. */
export async function startCenter(
  upstreamPort: number,
  clock?: { now(): number; advance(ms: number): void },
  overrides: Partial<CentralConfig> = {},
): Promise<{ readonly server: CentralServer; readonly port: number; readonly gatewayPort: number | undefined; readonly close: () => Promise<void> }> {
  const server = new CentralServer(testConfig({ listenPort: 0, portBase: upstreamPort, portSpan: 1, ...overrides }), {
    portFree: async () => true,
    // The fake upstream shares the node's listen port, so the real bind probe
    // would see it occupied and the real HTTP probe would appear in `seen`.
    tunnelProbe: async () => true,
  })
  if (clock !== undefined) server.now = () => clock.now()
  await server.listen()
  const port = server.listeningPort
  if (port === undefined) throw new Error('center did not bind')
  return {
    server,
    port,
    gatewayPort: server.gatewayListeningPort,
    close: () => server.close(),
  }
}

/** Register one node and (by default) send a heartbeat so the probe marks the tunnel up. */
export async function registerNode(
  centerPort: number,
  options: { nodeId?: string; launchToken?: string; heartbeat?: boolean } = {},
): Promise<number> {
  const nodeId = options.nodeId ?? 'mini'
  const launchToken = options.launchToken ?? 'launch-token-mini'
  const token = nodeToken(nodeId)
  const reply = await controlAs(centerPort, token, '/central/v1/register', {
    nodeId,
    title: '迷你',
    dshPort: 52193,
    launchToken,
    ssh: { target: 'mini.example.com', user: 'dsh', port: 22 },
  })
  if (reply.status !== 200) throw new Error(`register failed: ${reply.status} ${reply.body}`)
  const listenPort = (JSON.parse(reply.body) as { listenPort: number }).listenPort
  if (options.heartbeat !== false) {
    const beat = await controlAs(centerPort, token, '/central/v1/heartbeat', { nodeId })
    if (beat.status !== 200) throw new Error(`heartbeat failed: ${beat.status} ${beat.body}`)
  }
  return listenPort
}

/** Ask the center for a switch grant (§5.8 rule 1). */
export async function requestSwitch(centerPort: number, toNodeId: string): Promise<{ grant: string; expiresAt: number }> {
  const reply = await control(centerPort, '/central/v1/switch', { fromNodeId: 'node-a', toNodeId })
  if (reply.status !== 200) throw new Error(`switch failed: ${reply.status} ${reply.body}`)
  return JSON.parse(reply.body) as { grant: string; expiresAt: number }
}

/** The `set-cookie` lines of one response, as a flat list. */
export function setCookieLines(reply: Reply): string[] {
  const value = reply.headers['set-cookie']
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

/**
 * The `Cookie` header a browser would send after a switch: the node's own cookie
 * plus the center's marker, in the order the response set them.
 */
export function cookieHeaderFrom(reply: Reply, markerName = 'th_slot'): string {
  const pairs: string[] = []
  for (const line of setCookieLines(reply)) {
    const pair = line.split(';', 1)[0] ?? ''
    if (pair === '') continue
    if (pair.startsWith(`${markerName}=`)) pairs.unshift(pair)
    else pairs.push(pair)
  }
  return pairs.join('; ')
}

/** Run the whole first-switch flow and return the `Cookie` header it yields. */
export async function switchAndGetCookie(
  centerPort: number,
  nodeId: string,
  options: { embed?: boolean } = {},
): Promise<{ cookie: string; reply: Reply }> {
  const granted = await requestSwitch(centerPort, nodeId)
  const query = `/h/${nodeId}/?switch=${encodeURIComponent(granted.grant)}${options.embed === true ? '&embed=1' : ''}`
  const reply = await call(centerPort, 'GET', query, { host: PUBLIC_HOST })
  return { cookie: cookieHeaderFrom(reply), reply }
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo | null
      if (address === null) reject(new Error('server has no address'))
      else resolve(address.port)
    })
  })
}

function close(server: Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => resolve())
  })
}
