/**
 * The tunnel probe (§5.3) and the port-allocation occupancy check.
 *
 * After recording a heartbeat the center sends a real HTTP GET to
 * `127.0.0.1:<listenPort>` — the port the node's `-R` tunnel forwards to — and
 * treats any HTTP response (401, 303, 404, …) as proof that the tunnel reaches an
 * HTTP server. A bare TCP accept is not enough: an orphan sshd listener accepts
 * and then hangs or closes without ever answering HTTP. A failed probe never
 * changes a node's online state: online-ness is the heartbeat's job alone (§5.3),
 * so this only fills in `tunnelUp`.
 */

import { request } from 'node:http'
import { createServer } from 'node:net'
import { TUNNEL_PROBE_TIMEOUT_MS } from './constants.ts'

export { TUNNEL_PROBE_TIMEOUT_MS }

/**
 * Probe one loopback HTTP port. Resolves true when any HTTP response arrives,
 * false on connection refusal, timeout, or an upstream that accepts but never
 * answers. Never rejects.
 */
export function probeLoopbackPort(port: number, timeoutMs: number = TUNNEL_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (up: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      req.destroy()
      resolve(up)
    }
    const req = request({
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: '/',
      headers: { accept: '*/*', connection: 'close' },
    }, response => {
      response.resume()
      finish(true)
    })
    req.on('error', () => finish(false))
    timer = setTimeout(() => finish(false), timeoutMs)
    req.end()
  })
}

/**
 * True when `127.0.0.1:port` can be bound right now. Used before handing a port
 * to a node so the center does not allocate an OS-occupied port (another sshd,
 * a stale tunnel, or an unrelated local service).
 */
export function probePortFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const finish = (free: boolean): void => {
      if (settled) return
      settled = true
      resolve(free)
    }
    const server = createServer()
    server.once('error', () => finish(false))
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.close(() => finish(true))
    })
  })
}
