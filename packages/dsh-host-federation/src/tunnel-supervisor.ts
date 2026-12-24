import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { sshArgs, type TunnelCommandFacts } from './central-command.ts'
import { validateManagedSsh } from './managed-ssh.ts'
import type { TunnelStatus } from './central-keys.ts'

const SSH = '/usr/bin/ssh'
const MANAGED_ARGS = [
  '-F', '/dev/null',
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=10',
  '-o', 'ForkAfterAuthentication=no',
  '-o', 'ControlMaster=no',
  '-o', 'ControlPath=none',
]
const BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000]
const STABLE_MS = 60_000
const CONFLICT_POLL_MS = 5_000
const exec = promisify(execFile)

// Only the host holds the pipe's write end; neither the watchdog nor SSH inherits it.
// EOF works even if the host is killed before either child finishes starting. The watchdog
// exclusively owns the SSH handle and is never forcibly killed by the plugin.
const WATCHDOG = `
const { spawn } = require('node:child_process');
const [grace, file, ...args] = process.argv.slice(1);
const child = spawn(file, args, { stdio: ['ignore', 'ignore', 'inherit'] });
let timer;
function childAlive() { return child.exitCode === null && child.signalCode === null; }
function stop() {
  if (timer || !childAlive()) return;
  timer = setTimeout(() => { if (childAlive()) child.kill('SIGKILL'); }, Number(grace));
  child.kill('SIGTERM');
}
function finish(code) {
  clearTimeout(timer);
  process.stdin.destroy();
  process.exitCode = code;
}
process.stdin.once('end', stop);
process.stdin.once('error', stop);
process.stdin.resume();
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.once('error', () => finish(125));
child.once('exit', (code, signal) => finish(code ?? (signal === 'SIGTERM' ? 143 : 137)));
`

export function spawnTunnelWatchdog(file: string, args: readonly string[], graceMs = 5_000): ChildProcess {
  const child = spawn(process.execPath, ['--input-type=commonjs', '-e', WATCHDOG, '--', String(graceMs), file, ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LC_ALL: 'C' },
    detached: true,
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  // The watchdog can exit before dispose closes stdin.
  child.stdin?.on('error', () => {})
  return child
}

type ProcessRow = { readonly pid: number; readonly command: string }
type TunnelChild = Pick<ChildProcess, 'stdin' | 'stderr'> & {
  readonly pid?: number | undefined
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  on(event: 'error', listener: (error: Error) => void): void
}
type Running = { child: TunnelChild; key: string; since: number; stopping: boolean }

export type TunnelSupervisor = {
  reconcile(target: TunnelCommandFacts | undefined): void | Promise<void>
  status(): TunnelStatus
  dispose(): void
}

export function createTunnelSupervisor(deps: {
  log: (message: string) => void
  retry: () => void
  spawn?: (file: string, args: readonly string[]) => TunnelChild
  processes?: () => Promise<readonly ProcessRow[]>
  backoffMs?: readonly number[]
}): TunnelSupervisor {
  const launch = deps.spawn ?? spawnTunnelWatchdog
  const processes = deps.processes ?? listProcesses
  const backoffMs = deps.backoffMs ?? BACKOFF_MS
  let running: Running | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryAt = 0
  let attempts = 0
  let lastExit: string | undefined
  let conflict: TunnelStatus['conflict']
  let state: TunnelStatus['state'] = 'off'
  let desiredKey: string | undefined
  let generation = 0
  let scan: Promise<readonly ProcessRow[]> | undefined
  let scanPending = false
  let scanAt = -Infinity
  let disposed = false

  function cancelRetry(): void {
    clearTimeout(retryTimer)
    retryTimer = undefined
    retryAt = 0
  }

  function retryIn(delay: number): void {
    cancelRetry()
    retryAt = Date.now() + delay
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (!disposed) deps.retry()
    }, delay)
    retryTimer.unref()
  }

  function backoff(reason: string): void {
    attempts += 1
    lastExit = reason
    state = 'backoff'
    const base = backoffMs[Math.min(attempts - 1, backoffMs.length - 1)] ?? 5_000
    const delay = Math.min(60_000, Math.round(base * (0.9 + Math.random() * 0.2)))
    deps.log(`tunnel: ${reason}; retry in ${delay}ms`)
    retryIn(delay)
  }

  function stop(run: Running): void {
    if (run.stopping) return
    run.stopping = true
    run.child.stdin?.end()
  }

  function finished(run: Running, reason: string): void {
    if (running !== run) return
    running = undefined
    scanAt = -Infinity
    if (disposed || desiredKey === undefined) return
    if (run.stopping) {
      retryIn(0)
      return
    }
    if (Date.now() - run.since >= STABLE_MS) attempts = 0
    backoff(reason)
  }

  async function reconcile(target: TunnelCommandFacts | undefined): Promise<void> {
    if (disposed) return
    const baseArgs = target === undefined ? [] : sshArgs(target, true)
    const args = [...MANAGED_ARGS, ...baseArgs.slice(0, -1), '--', ...baseArgs.slice(-1)]
    const key = target === undefined ? undefined : JSON.stringify(args)
    if (key !== desiredKey) {
      desiredKey = key
      ++generation
      attempts = 0
      lastExit = undefined
      conflict = undefined
      cancelRetry()
    }
    if (running !== undefined) {
      if (running.key !== key) {
        state = target === undefined ? 'off' : 'backoff'
        stop(running)
      } else if (!running.stopping && Date.now() - running.since >= STABLE_MS) {
        attempts = 0
        lastExit = undefined
      }
      return
    }
    if (target === undefined || key === undefined) {
      state = 'off'
      return
    }
    if (Date.now() < retryAt) return
    cancelRetry()
    const revision = generation
    const current = (): boolean => !disposed && generation === revision && running === undefined
    try {
      if (scan === undefined || (!scanPending && Date.now() - scanAt >= CONFLICT_POLL_MS)) {
        scanAt = Date.now()
        scanPending = true
        scan = Promise.resolve().then(processes).finally(() => { scanPending = false })
      }
      const rows = await scan
      if (!current()) return
      // ps is diagnostic only, never a source of process ownership. Match ordinary
      // -R forms and a recognizable destination, not an unrelated center's same port.
      const forward = new RegExp(`(?:^|\\s)-R\\s*(?:127\\.0\\.0\\.1:|localhost:|\\[::1\\]:|0\\.0\\.0\\.0:|\\*:|:)?${target.listenPort}:`)
      const existing = rows.find(row => /^(?:\S*\/)?ssh\s/.test(row.command) && forward.test(row.command)
        && (row.command.trimEnd().split(/\s+/).at(-1) ?? '').split('@').at(-1)?.toLowerCase() === target.ssh.target.toLowerCase())
      if (existing !== undefined) {
        if (conflict?.pid !== existing.pid || state !== 'conflict') {
          deps.log(`tunnel: conflict; existing SSH pid=${existing.pid} listen=${target.listenPort} (not stopped)`)
        }
        conflict = { pid: existing.pid, port: target.listenPort }
        state = 'conflict'
        return
      }
    } catch {
      if (current() && Date.now() >= retryAt) backoff('unable to inspect existing SSH tunnels')
      return
    }
    if (!current()) return
    const validated = await validateManagedSsh(target.ssh)
    if (!current() || Date.now() < retryAt) return
    if (!validated.ok) {
      if (lastExit !== validated.error || state !== 'off') deps.log(`tunnel: ${validated.error}`)
      lastExit = validated.error
      state = 'off'
      conflict = undefined
      return
    }
    conflict = undefined
    let child: TunnelChild
    try {
      child = launch(SSH, args)
    } catch {
      backoff('SSH watchdog spawn failed')
      return
    }
    const run: Running = { child, key, since: Date.now(), stopping: false }
    running = run
    let tail = ''
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (running === run) tail = (tail + chunk).slice(-4096)
    })
    child.on('error', () => finished(run, 'SSH watchdog spawn failed'))
    // A surviving SSH can hold the stderr writer open after the watchdog dies.
    // Update ownership on exit, not close. Keep draining the stream without
    // waiting for it or signaling SSH; the retry scans for surviving forwards.
    child.on('exit', (code, signal) => {
      const detail = sshFailure(tail)
      const reason = signal !== null ? `SSH watchdog exited (${signal})`
        : code === 125 ? 'SSH watchdog or SSH spawn failed' : `SSH exited (${code ?? 'unknown'})`
      finished(run, detail === undefined ? reason : `${reason}: ${detail}`)
    })
    if (child.pid !== undefined) {
      state = 'running'
      deps.log(`tunnel: started watchdog pid=${child.pid} listen=${target.listenPort}`)
    }
  }

  return {
    reconcile,
    status: () => ({ state, attempts, ...(lastExit === undefined ? {} : { lastExit }), ...(conflict === undefined ? {} : { conflict }) }),
    dispose: () => {
      if (disposed) return
      disposed = true
      state = 'off'
      conflict = undefined
      cancelRetry()
      if (running !== undefined) stop(running)
    },
  }
}

function sshFailure(line: string): string | undefined {
  if (/remote port forwarding failed|remote forward failure/i.test(line)) return 'remote port forwarding refused (check for another tunnel)'
  if (/permission denied/i.test(line)) return 'SSH authentication or permissions failed'
  if (/host key verification failed|host identification has changed/i.test(line)) return 'SSH host key verification failed'
  if (/bad configuration option|unsupported option/i.test(line)) return 'SSH option not supported'
  if (/connection refused|connection timed out|could not resolve/i.test(line)) return 'SSH destination unreachable'
  if (/identity file|load key/i.test(line)) return 'SSH identity unavailable or invalid'
  return undefined
}

async function listProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await exec('/bin/ps', ['-axww', '-o', 'pid=,command='], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 2_000, maxBuffer: 8 * 1024 * 1024,
  })
  return stdout.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    return match?.[2] === undefined ? [] : [{ pid: Number(match[1]), command: match[2] }]
  })
}
