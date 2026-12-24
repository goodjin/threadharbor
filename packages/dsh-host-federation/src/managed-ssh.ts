import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { validPort, type CentralSshFacts } from './central-keys.ts'

const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*(?![\s\S])/
const USER = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?![\s\S])/
// OpenSSH may launch a ProxyCommand for -J. Allow a single literal hop, not
// shell metacharacters, percent expansions, command flags or URI syntax.
const JUMP = /^(?:([A-Za-z0-9_][A-Za-z0-9_.-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]*)(?::([0-9]+))?(?![\s\S])/

type ManagedSsh = { ok: true; ssh: CentralSshFacts } | { ok: false; error: string }

export async function validateManagedSsh(value: unknown): Promise<ManagedSsh> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return { ok: false, error: 'managed SSH requires macOS or Linux' }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, error: 'set managedTunnelSsh in the host profile' }
  const { target, user, port, identityFile, proxyJump } = value as Record<string, unknown>
  if (typeof target !== 'string' || !HOST.test(target)) return { ok: false, error: 'managedTunnelSsh.target must be a literal hostname or IPv4 address' }
  if (typeof user !== 'string' || !USER.test(user)) return { ok: false, error: 'managedTunnelSsh.user contains invalid characters' }
  const parsedPort = validPort(port)
  if (port !== undefined && parsedPort === undefined) return { ok: false, error: 'managedTunnelSsh.port must be an integer in 1–65535' }
  if (typeof identityFile !== 'string' || !isAbsolute(identityFile) || /[\u0000-\u001f\u007f%$]/.test(identityFile)) {
    return { ok: false, error: 'managedTunnelSsh.identityFile must be an absolute literal path' }
  }
  if (proxyJump !== undefined) {
    const match = typeof proxyJump === 'string' ? JUMP.exec(proxyJump) : null
    if (match === null || (match[3] !== undefined && validPort(Number(match[3])) === undefined)) {
      return { ok: false, error: 'managedTunnelSsh.proxyJump must be one literal [user@]host[:port]' }
    }
  }
  try {
    if (!(await stat(identityFile)).isFile()) throw new Error('not a file')
    await access(identityFile, constants.R_OK)
  } catch {
    return { ok: false, error: 'managedTunnelSsh.identityFile is missing, unreadable or not a regular file' }
  }
  return { ok: true, ssh: { target, user, identityFile, ...(parsedPort === undefined ? {} : { port: parsedPort }), ...(typeof proxyJump === 'string' ? { proxyJump } : {}) } }
}
