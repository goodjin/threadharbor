/**
 * The read-only status page (`GET /central/`, §5.5).
 *
 * One HTML document, rendered from the registry on each request. It exists so an
 * operator who has SSH'd to the center can see the whole node inventory — ports,
 * SSH facts, launch-token presence, heartbeats — without a psql-like client or
 * the config file. It is deliberately plain: a table, a few rows, no styling to
 * speak of, because it is a diagnostic page, not a product surface.
 *
 * It is read-only and holds no state. The token that guards it (and every other
 * endpoint) is the shared bearer token; the loopback address that serves it is
 * exempt so an operator with SSH access can open it in a browser without pasting
 * a header (§5.5). nginx must not expose this path to the public internet.
 */

import type { NodeRecord } from './registry.ts'
import { publicSshFacts, type SshFacts } from './registry.ts'

/** A row in the status table: the fields §5.5 lists. */
export type StatusRow = {
  readonly nodeId: string
  readonly title: string
  readonly online: boolean
  readonly tunnelUp: boolean | null
  readonly lastHeartbeatAt: number | null
  readonly listenPort: number
  readonly dshPort: number
  readonly registeredAt: number
  readonly ssh: SshFacts
  readonly launchTokenPresent: boolean
}

/** What the page needs from the config: the port range, the ignore list, and the clock. */
export type StatusPageData = {
  readonly rows: readonly StatusRow[]
  readonly portBase: number
  readonly portSpan: number
  readonly ignoreNodeIds: readonly string[]
  readonly now: number
}

/** Escape the five characters that matter in an HTML text context. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Format a millisecond epoch as `YYYY-MM-DD HH:MM:SS UTC`. Empty when the value is unknown. */
export function formatTimestamp(ms: number | null | undefined): string {
  if (ms === undefined || ms === null) return '—'
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
}

/** Render the whole status page. */
export function renderStatusPage(data: StatusPageData): string {
  const header = '<tr><th>node</th><th>title</th><th>online</th><th>tunnel</th><th>listen</th><th>dsh</th><th>ssh</th><th>last heartbeat</th><th>registered</th><th>token</th></tr>'
  const body = data.rows.map(row => {
    const online = row.online
      ? '<span class="up">online</span>'
      : '<span class="down">offline</span>'
    const tunnel = row.tunnelUp === null
      ? '—'
      : row.tunnelUp
        ? '<span class="up">up</span>'
        : '<span class="down">down</span>'
    const ssh = `${row.ssh.sshUser}@${row.ssh.sshTarget}:${row.ssh.sshPort}`
      + (row.ssh.sshIdentityFile ? ` key=${escapeHtml(row.ssh.sshIdentityFile)}` : '')
      + (row.ssh.sshProxyJump ? ` j=${escapeHtml(row.ssh.sshProxyJump)}` : '')
    return `<tr><td>${escapeHtml(row.nodeId)}</td><td>${escapeHtml(row.title)}</td><td>${online}</td><td>${tunnel}</td><td>${row.listenPort}</td><td>${row.dshPort}</td><td>${escapeHtml(ssh)}</td><td>${escapeHtml(formatTimestamp(row.lastHeartbeatAt))}</td><td>${escapeHtml(formatTimestamp(row.registeredAt))}</td><td>${row.launchTokenPresent ? 'yes' : 'no'}</td></tr>`
  }).join('\n')

  const ignores = data.ignoreNodeIds.length === 0
    ? '<em>none</em>'
    : `<code>${escapeHtml(data.ignoreNodeIds.join(', '))}</code>`

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ThreadHarbor center — nodes</title>
<style>
body { font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; margin: 2rem; color: #1c1c1e; }
h1 { font-size: 1.2rem; margin: 0 0 .5rem; }
.meta { color: #555; margin-bottom: 1.5rem; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ccc; padding: .35rem .6rem; text-align: left; vertical-align: top; }
th { background: #f2f2f4; }
.up { color: #0a7d28; font-weight: 600; }
.down { color: #b3261e; font-weight: 600; }
</style>
</head>
<body>
<h1>ThreadHarbor center — nodes</h1>
<p class="meta">port range ${data.portBase}–${data.portBase + data.portSpan - 1} · ignored ids ${ignores} · now ${escapeHtml(formatTimestamp(data.now))}</p>
<table>
${header}
${body || '<tr><td colspan="10">No nodes registered.</td></tr>'}
</table>
</body>
</html>`
}

/** Turn one registry record into a status row. */
export function statusRow(nodeId: string, record: NodeRecord, online: boolean): StatusRow {
  return {
    nodeId,
    title: record.title,
    online,
    tunnelUp: record.tunnelUp ?? null,
    lastHeartbeatAt: record.lastHeartbeatAt ?? null,
    listenPort: record.listenPort,
    dshPort: record.dshPort,
    registeredAt: record.registeredAt,
    ssh: publicSshFacts(record),
    launchTokenPresent: record.launchToken.length > 0,
  }
}
