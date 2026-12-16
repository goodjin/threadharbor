/**
 * Node-only machine fingerprint for "same machine" deduplication in the host
 * list. The raw platform identifier never leaves this module: only a
 * domain-separated SHA-256 digest is reported to the center / browser.
 *
 * Sources (first available wins):
 * - macOS: IOPlatformUUID from `ioreg -rd1 -c IOPlatformExpertDevice`
 * - Linux: /etc/machine-id (falling back to /var/lib/dbus/machine-id)
 * - fallback: hostname + platform
 *
 * A host-store override (`dsh.central.machineId`) lets operators distinguish
 * cloned VMs/containers; the override is hashed the same way.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { hostname, platform } from 'node:os'

const HASH_DOMAIN = 'threadharbor:machine-id:v1'

/** Domain-separated SHA-256 over one raw source string. */
export function hashMachineSource(source: string): string {
  return createHash('sha256').update(`${HASH_DOMAIN}\0${source}`, 'utf8').digest('hex')
}

function macPlatformUuid(): string | undefined {
  try {
    const output = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
      encoding: 'utf8',
      timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(output)
    const value = match?.[1]?.trim()
    return value === undefined || value === '' ? undefined : value
  } catch {
    return undefined
  }
}

function linuxMachineId(): string | undefined {
  for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try {
      const value = readFileSync(file, 'utf8').trim()
      if (value !== '') return value
    } catch { /* try the next source */ }
  }
  return undefined
}

/** Raw (unhashed) platform fingerprint source; exported for tests. */
export function machineSource(): string {
  if (platform() === 'darwin') {
    const uuid = macPlatformUuid()
    if (uuid !== undefined) return `darwin:${uuid}`
  }
  if (platform() === 'linux') {
    const id = linuxMachineId()
    if (id !== undefined) return `linux:${id}`
  }
  return `fallback:${hostname()}:${platform()}`
}

let cachedBase: string | undefined

/** Stable hashed machineId; an override string replaces the platform source. */
export function computeMachineId(override?: string): string {
  const custom = typeof override === 'string' ? override.trim() : ''
  if (custom !== '') return hashMachineSource(`override:${custom}`)
  if (cachedBase === undefined) cachedBase = hashMachineSource(machineSource())
  return cachedBase
}

/** Test hook: clear the cached platform fingerprint. */
export function resetMachineIdCache(): void {
  cachedBase = undefined
}
