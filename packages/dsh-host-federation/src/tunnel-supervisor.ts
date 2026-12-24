import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sshArgs, type TunnelCommandFacts } from './central-command.ts'
import type { TunnelStatus } from './central-keys.ts'

const SSH = '/usr/bin/ssh'
const MANAGED_ARGS = [
  '-o', 'BatchMode=yes',
  '-o', 'ForkAfterAuthentication=no',
  '-o', 'ControlMaster=no',
  '-o', 'ControlPath=none',
]
const BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000]
const STABLE_MS = 60_000

type ProcessIdentity = { readonly pid: number; readonly started: string; readonly command: string }
type ProcessRow = ProcessIdentity & { readonly uid: number; readonly parent: number }
type TunnelChild = Pick<ChildProcess, 'stderr' | 'kill'> & {
  readonly pid?: number | undefined
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  on(event: 'error', listener: (error: Error) => void): void
}
type Running = {
  child: TunnelChild
  key: string
  since: number
  identity?: ProcessIdentity
  stopTimer?: ReturnType<typeof setTimeout>
  stopping: boolean
}

export type TunnelSupervisor = {
  reconcile(target: TunnelCommandFacts | undefined): void
  status(): TunnelStatus
  dispose(): void
}

export function createTunnelSupervisor(deps: {
  stateFile: string
  log: (message: string) => void
  /** Reread current registration and SSH facts before reconnecting. */
  retry: () => void
  spawn?: (file: string, args: readonly string[]) => TunnelChild
  processes?: () => readonly ProcessRow[]
  signal?: (pid: number, signal: NodeJS.Signals) => void
  backoffMs?: readonly number[]
  killGraceMs?: number
}): TunnelSupervisor {
  const spawnSsh = deps.spawn ?? ((file, args) => spawn(file, args, { stdio: ['ignore', 'ignore', 'pipe'] }))
  const processes = deps.processes ?? listProcesses
  const signal = deps.signal ?? process.kill.bind(process)
  const backoffMs = deps.backoffMs ?? BACKOFF_MS
  const killGraceMs = deps.killGraceMs ?? 5_000
  let running: Running | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryAt = 0
  let attempts = 0
  let lastExit: string | undefined
  let state: TunnelStatus['state'] = 'off'
  let desiredKey: string | undefined
  let orphan: { identity: ProcessIdentity; until: number } | undefined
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

  function stopChild(run: Running): void {
    if (run.stopping) return
    run.stopping = true
    run.stopTimer = setTimeout(() => { run.child.kill('SIGKILL') }, killGraceMs)
    run.stopTimer.unref()
    run.child.kill('SIGTERM')
  }

  function finished(run: Running, reason: string): void {
    if (running !== run) return
    clearTimeout(run.stopTimer)
    running = undefined
    if (run.identity !== undefined) {
      // Don't remove a different owner's record if the file was replaced.
      try {
        if (sameProcess(readIdentity(deps.stateFile), run.identity)) removeIdentity(deps.stateFile)
      } catch {
        deps.log('tunnel: unable to remove SSH ownership file')
      }
    }
    if (disposed) process.off('exit', onExit)
    if (disposed || desiredKey === undefined) return
    if (run.stopping) {
      if (retryAt <= Date.now()) retryIn(0)
      return
    }
    if (Date.now() - run.since >= STABLE_MS) attempts = 0
    backoff(reason)
  }

  function clearOrphan(rows: readonly ProcessRow[]): boolean {
    const saved = readIdentity(deps.stateFile)
    const owned = saved === undefined ? undefined : rows.find(row => sameProcess(row, saved))
    if (owned === undefined) {
      removeIdentity(deps.stateFile)
      orphan = undefined
      return true
    }
    if (owned.parent !== 1) return false // Another active host owns it.
    if (orphan === undefined || !sameProcess(orphan.identity, owned)) {
      signal(owned.pid, 'SIGTERM')
      orphan = { identity: owned, until: Date.now() + killGraceMs }
      deps.log(`tunnel: stopping orphan pid=${owned.pid}`)
    } else if (Date.now() >= orphan.until) {
      signal(owned.pid, 'SIGKILL')
    }
    state = 'backoff'
    retryIn(Math.max(100, orphan.until - Date.now()))
    return false // Wait for removal before binding the same reverse port.
  }

  function conflict(): void {
    if (state !== 'conflict') deps.log('tunnel: conflict; an existing SSH tunnel is not managed by this plugin instance')
    state = 'conflict'
  }

  function reconcile(target: TunnelCommandFacts | undefined): void {
    if (disposed) return
    const baseArgs = target === undefined ? [] : sshArgs(target)
    // Treat the settings-derived destination as positional, even if it begins with '-'.
    const args = [...MANAGED_ARGS, ...baseArgs.slice(0, -1), '--', ...baseArgs.slice(-1)]
    const key = target === undefined ? undefined : JSON.stringify(args)
    if (key !== desiredKey) {
      desiredKey = key
      attempts = 0
      lastExit = undefined
      cancelRetry()
    }
    if (running !== undefined) {
      if (running.key !== key) {
        state = target === undefined ? 'off' : 'backoff'
        stopChild(running)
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
    try {
      const rows = processes().filter(row => row.uid === process.getuid?.())
      if (!clearOrphan(rows)) {
        if (retryTimer === undefined) conflict()
        return
      }
      const forward = new RegExp(`(?:^|\\s)-R\\s*127\\.0\\.0\\.1:${target.listenPort}:127\\.0\\.0\\.1:`)
      if (rows.some(row => /^(?:\S*\/)?ssh\s/.test(row.command) && forward.test(row.command))) {
        conflict()
        return
      }
    } catch {
      backoff('unable to inspect existing SSH tunnels')
      return
    }
    let child: TunnelChild
    try {
      child = spawnSsh(SSH, args)
    } catch {
      backoff('SSH spawn failed')
      return
    }
    const run: Running = { child, key, since: Date.now(), stopping: false }
    running = run
    // Drain diagnostics without logging user/host/key data. Exit code and signal are enough for retries.
    child.stderr?.resume()
    child.on('error', () => { if (child.pid === undefined) finished(run, 'SSH spawn failed') })
    child.on('exit', (code, exitSignal) => { finished(run, `SSH exited (${exitSignal ?? code ?? 'unknown'})`) })
    if (child.pid === undefined) return
    try {
      const command = [SSH, ...args].join(' ')
      const row = processes().find(row => row.pid === child.pid && row.parent === process.pid
        && row.uid === process.getuid?.() && row.command === command)
      if (row === undefined) throw new Error('process identity unavailable')
      const identity: ProcessIdentity = { pid: row.pid, started: row.started, command }
      mkdirSync(dirname(deps.stateFile), { recursive: true, mode: 0o700 })
      writeFileSync(deps.stateFile, JSON.stringify(identity), { flag: 'wx', mode: 0o600 })
      run.identity = identity
      state = 'running'
      deps.log(`tunnel: started pid=${child.pid} listen=${target.listenPort}`)
    } catch {
      backoff('unable to record SSH ownership')
      stopChild(run)
    }
  }

  function onExit(): void {
    // Exit hooks are synchronous. Keep the marker until the child is confirmed gone.
    running?.child.kill('SIGKILL')
  }
  process.on('exit', onExit)
  return {
    reconcile,
    status: () => ({ state, attempts, ...(lastExit === undefined ? {} : { lastExit }) }),
    dispose: () => {
      if (disposed) return
      disposed = true
      state = 'off'
      cancelRetry()
      // Keep the hook until the child actually exits: the host may exit during the SIGTERM grace period.
      if (running === undefined) process.off('exit', onExit)
      else stopChild(running)
    },
  }
}

function listProcesses(): ProcessRow[] {
  const output = execFileSync('/bin/ps', ['-axww', '-o', 'uid=,pid=,ppid=,lstart=,command='], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 2_000, maxBuffer: 8 * 1024 * 1024,
  })
  return output.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.+)$/.exec(line)
    if (match === null || match[4] === undefined || match[5] === undefined) return []
    return [{ uid: Number(match[1]), pid: Number(match[2]), parent: Number(match[3]), started: match[4], command: match[5] }]
  })
}

function sameProcess(a: ProcessIdentity | undefined, b: ProcessIdentity): boolean {
  return a?.pid === b.pid && a.started === b.started && a.command === b.command
}

function readIdentity(file: string): ProcessIdentity | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof value !== 'object' || value === null) return undefined
    const { pid, started, command } = value as Partial<ProcessIdentity>
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1 || typeof started !== 'string'
      || typeof command !== 'string' || !command.startsWith(`${SSH} ${MANAGED_ARGS.join(' ')} `)) return undefined
    return { pid, started, command }
  } catch (error) {
    if (error instanceof SyntaxError || isMissing(error)) return undefined
    throw error
  }
}

function removeIdentity(file: string): void {
  try { unlinkSync(file) } catch (error) { if (!isMissing(error)) throw error }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
