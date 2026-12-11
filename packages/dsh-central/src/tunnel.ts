/**
 * The tunnel probe (§5.3).
 *
 * After recording a heartbeat the center opens a TCP connection to
 * `127.0.0.1:<listenPort>` — the port the node's `-R` tunnel forwards to — and
 * closes it again immediately. A connection that is accepted means the node's
 * `sshd` is there and forwarding; a refusal or a timeout means it is not. A failed
 * probe never changes a node's online state: online-ness is the heartbeat's job
 * alone (§5.3), so this only fills in the `tunnelUp` field.
 */

import { connect } from 'node:net'

/** How long to wait for the tunnel port to accept a connection. §5.3 fixes 500 ms. */
export const TUNNEL_PROBE_TIMEOUT_MS = 500

/** A probe that never completes must not hold the socket open forever. */
const PROBE_HARD_TIMEOUT_MS = 5_000

/**
 * Probe one loopback port. Resolves true when the connection was accepted, false
 * on refusal, timeout, or any socket error. Never rejects.
 *
 * @param port loopback port to connect to
 * @param timeoutMs how long to wait for an acceptance before giving up
 */
export function probeLoopbackPort(port: number, timeoutMs: number = TUNNEL_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const finish = (up: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.end()
      socket.destroy()
      resolve(up)
    }

    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))

    const timer = setTimeout(() => finish(false), timeoutMs)
    // A half-open socket (accept never arrives) would otherwise linger in the
    // registry's probe chain.
    setTimeout(() => finish(false), PROBE_HARD_TIMEOUT_MS).unref()
  })
}
