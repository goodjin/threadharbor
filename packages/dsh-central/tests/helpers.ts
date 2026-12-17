/**
 * Test scaffolding for the HTTP layer: a registry-shaped config, a stand-in
 * `ServerResponse`, a request carrying one JSON body, and a driver that runs
 * `server.handle(req, res)` without opening a socket.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CentralConfig } from '../src/config.ts'
import { FakeClock, TEST_EPOCH_MS } from './fake-clock.ts'
import { EventEmitter } from 'node:events'

export { FakeClock, TEST_EPOCH_MS }

/** Deterministic per-node bearer token used by the test scaffolding. */
export function nodeToken(nodeId: string): string {
  return `node-token-${nodeId}`
}

const DEFAULT_NODE_IDS = ['mini', 'node-a', 'node-b', 'ghost', 'n1', 'alpha', 'charlie']

/** A minimal config the registry and server can share; the port window is wide and empty. */
export function testConfig(overrides: Partial<CentralConfig> = {}): CentralConfig {
  return {
    listen: '127.0.0.1:7090',
    listenHost: '127.0.0.1',
    listenPort: 7090,
    publicHost: 'center.example.com',
    sharedToken: 'test-shared-token',
    nodeTokens: Object.fromEntries(DEFAULT_NODE_IDS.map(id => [id, [nodeToken(id)]])),
    portBase: 19000,
    portSpan: 1000,
    ignoreNodeIds: [],
    switchGrantTtlSec: 60,
    markerTtlSec: 604800,
    embedFrameAncestors: [],
    cookieIsolation: false,
    webMode: 'path',
    gatewayListen: '127.0.0.1:7091',
    gatewayPortOffset: 10_000,
    assetCacheEnabled: true,
    assetCacheDir: join(tmpdir(), 'threadharbor-central-asset-cache-test'),
    assetCacheMaxBytes: 256 * 1024 * 1024,
    assetCacheMaxObjectBytes: 32 * 1024 * 1024,
    assetCacheTtlSec: 7 * 24 * 60 * 60,
    warmRateBytesPerSec: 512 * 1024,
    warmTimeoutMs: 10 * 60 * 1000,
    cacheAuthCheckTtlSec: 300,
    cacheAuthCheckNegativeSec: 10,
    ...overrides,
  }
}

/** What a handler wrote, captured instead of sent. */
export type CapturedResponse = {
  status: number
  headers: Record<string, string>
  body: string
}

/** A `ServerResponse` stand-in: records the status line, headers, and body without touching the network. */
export function fakeResponse(): { res: ServerResponse; captured: CapturedResponse } {
  const captured: CapturedResponse = { status: 0, headers: {}, body: '' }
  const res = {
    writeHead(status: number, headers?: Record<string, string>): void {
      captured.status = status
      if (headers) Object.assign(captured.headers, headers)
    },
    end(body?: string): void {
      if (body !== undefined) captured.body += body
    },
  } as unknown as ServerResponse
  return { res, captured }
}

/** A request carrying one JSON body (or none) from a loopback address. */
export function fakeRequest(bodyJson: string | undefined, remoteAddress = '127.0.0.1'): IncomingMessage {
  const emitter = new EventEmitter()
  const req = Object.assign(emitter, {
    method: 'POST',
    url: 'http://127.0.0.1/',
    headers: bodyJson === undefined ? {} : { 'content-length': String(Buffer.byteLength(bodyJson)) },
    socket: { remoteAddress },
  })
  return req as unknown as IncomingMessage
}

/** Release the queued body so `readBody`'s `.on('data')`/`.on('end')` fire. Call after `handle`. */
export function emitBody(req: IncomingMessage, bodyJson: string | undefined): void {
  if (bodyJson !== undefined) req.emit('data', Buffer.from(bodyJson, 'utf8'))
  req.emit('end')
}

/** Drive one request through the server and give back what it wrote. */
export async function dispatch(
  server: import('../src/server.ts').CentralServer,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  remoteAddress = '127.0.0.1',
): Promise<CapturedResponse> {
  const bodyJson = body === undefined ? undefined : JSON.stringify(body)
  const req = fakeRequest(bodyJson, remoteAddress)
  req.method = method
  req.url = `http://127.0.0.1${path}`
  Object.assign(req.headers, headers)
  const { res, captured } = fakeResponse()
  const handling = server.handle(req, res)
  emitBody(req, bodyJson)
  await handling
  return captured
}

/** Bearer header for a token. */
export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

/** A register body the handlers accept. */
export function registerBody(nodeId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    nodeId,
    title: `Node ${nodeId}`,
    dshPort: 52193,
    launchToken: `token-${nodeId}`,
    ssh: { target: `${nodeId}.example.com`, user: 'dsh', port: 22 },
    ...overrides,
  }
}

/** The clock tests hand to the server. */
export function clockAt(start = TEST_EPOCH_MS): FakeClock {
  return new FakeClock(start)
}

/** Parse a captured body as JSON. */
export function asJson(captured: CapturedResponse): any {
  return JSON.parse(captured.body)
}
