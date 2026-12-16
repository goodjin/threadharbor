/**
 * Public-port arithmetic for the multi-port web gateway.
 *
 * A node's tunnel port stays loopback-only (`listenPort`); the browser reaches it
 * through nginx on `listenPort + gatewayPortOffset`. These helpers are pure so
 * config validation, `/nodes`, `/switch`, `/status` and the gateway all agree.
 */

export const DEFAULT_GATEWAY_PORT_OFFSET = 10_000

/** Public port for one node, from its tunnel port and the configured offset. */
export function publicPortOf(listenPort: number, offset: number): number {
  return listenPort + offset
}

/** True when a port number can be handed to a browser (1..65535). */
export function isPublicPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65_535
}

export type GatewayOffsetCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

/**
 * Validate the whole configured window: every node port gets a public port in
 * 1..65535, and the public window must not overlap the tunnel window.
 */
export function checkGatewayPortOffset(portBase: number, portSpan: number, offset: number): GatewayOffsetCheck {
  if (!Number.isInteger(offset) || offset < 1 || offset > 65_535) {
    return { ok: false, message: `${offset} 不在 1～65535` }
  }
  if (!Number.isInteger(portBase) || !Number.isInteger(portSpan) || portSpan < 1) {
    return { ok: false, message: `端口窗口不合法（portBase=${portBase}, portSpan=${portSpan}）` }
  }
  const tunnelEnd = portBase + portSpan - 1
  const publicStart = portBase + offset
  const publicEnd = tunnelEnd + offset
  if (publicEnd > 65_535) {
    return { ok: false, message: `公开端口 ${publicStart}～${publicEnd} 超出 65535` }
  }
  if (publicStart <= tunnelEnd && publicEnd >= portBase) {
    return { ok: false, message: `公开端口窗口 ${publicStart}～${publicEnd} 与隧道端口窗口 ${portBase}～${tunnelEnd} 重叠` }
  }
  return { ok: true }
}
