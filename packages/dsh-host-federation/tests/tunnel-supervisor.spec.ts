import { spawn as spawnProcess, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launchdPlist, sshArgs, systemdUnit, tunnelCommand, type TunnelCommandFacts } from '../src/central-command.ts'
import { createTunnelSupervisor, spawnTunnelWatchdog } from '../src/tunnel-supervisor.ts'

const target: TunnelCommandFacts = { listenPort: 19_519, dshPort: 50_422, ssh: { target: 'center.example', user: 'tunnel', identityFile: fileURLToPath(import.meta.url) } }
const options = ['-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ForkAfterAuthentication=no', '-o', 'ControlMaster=no', '-o', 'ControlPath=none']
const managedArgs = (facts: TunnelCommandFacts) => [...options, ...sshArgs(facts, true).toSpliced(-1, 0, '--')]

class FakeChild extends EventEmitter {
  stderr = new PassThrough()
  stdin = new PassThrough()
  stop = vi.spyOn(this.stdin, 'end')
  constructor(readonly pid: number) { super() }
  exit(code: number | null = 0, signal: NodeJS.Signals | null = null): void { this.emit('exit', code, signal) }
}

type ProcessRow = { pid: number; command: string }
const cleanups: Array<() => void> = []

function createHarness(initial: ProcessRow[] = [], inspect?: () => Promise<readonly ProcessRow[]>) {
  const rows = [...initial]
  const children: FakeChild[] = []
  const spawn = vi.fn((_file: string, _args: readonly string[]) => {
    const child = new FakeChild(10_000 + children.length)
    children.push(child)
    return child
  })
  const retry = vi.fn()
  const log = vi.fn()
  const processes = vi.fn(inspect ?? (async () => [...rows]))
  const supervisor = createTunnelSupervisor({ spawn, retry, log, processes, backoffMs: [500, 1000] })
  cleanups.push(() => { supervisor.dispose(); children.forEach(child => child.exit()) })
  return { supervisor, spawn, children, rows, retry, log, processes }
}

describe('自管 SSH 隧道', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5) })
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('只在自管模式添加 SSH 选项；相同目标不重复启动', async () => {
    const { supervisor, spawn } = createHarness()
    await supervisor.reconcile(target)
    await supervisor.reconcile({ ...target, ssh: { ...target.ssh } })
    expect(spawn).toHaveBeenCalledExactlyOnceWith('/usr/bin/ssh', managedArgs(target))
    for (const text of [tunnelCommand(target), systemdUnit(target, undefined), launchdPlist(target)]) {
      for (const option of [...options, 'StrictHostKeyChecking=yes'].filter(item => item !== '-o')) expect(text).not.toContain(option)
    }
    expect(supervisor.status()).toEqual({ state: 'running', attempts: 0 })
  })

  it('保留诊断类别，不公开地址和原始 stderr；退避后刷新目标', async () => {
    const { supervisor, spawn, children, retry, log } = createHarness()
    await supervisor.reconcile(target)
    children[0]?.stderr.write('private identity\nError: remote port forwarding failed for listen port 19519\n')
    children[0]?.exit(255)
    expect(supervisor.status()).toEqual({ state: 'backoff', attempts: 1, lastExit: expect.stringContaining('remote port forwarding refused') })
    expect(JSON.stringify(log.mock.calls)).not.toContain('private identity')
    vi.advanceTimersByTime(499)
    await supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(1)
    await supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    children[1]?.exit(255)
    expect(supervisor.status().attempts).toBe(1)
  })

  it('看门进程已退出但日志管道仍开着：先退避，重扫后只报告遗留 SSH，消失后再启动', async () => {
    const { supervisor, spawn, children, rows, retry, processes } = createHarness()
    const signal = vi.spyOn(process, 'kill')
    await supervisor.reconcile(target)
    const watchdog = children[0]!
    rows.push({ pid: 9001, command: `/usr/bin/ssh ${managedArgs(target).join(' ')}` })
    watchdog.exit(null, 'SIGKILL') // Only the watchdog died; the fake SSH still holds stderr open.
    expect(watchdog.stderr.readableEnded).toBe(false)
    expect(supervisor.status()).toEqual({ state: 'backoff', attempts: 1, lastExit: 'SSH watchdog exited (SIGKILL)' })

    vi.advanceTimersByTime(500)
    expect(retry).toHaveBeenCalledTimes(1)
    await supervisor.reconcile(target)
    expect(processes).toHaveBeenCalledTimes(2) // The pre-launch scan cache was invalidated.
    expect(supervisor.status()).toMatchObject({ state: 'conflict', conflict: { pid: 9001, port: 19_519 } })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(watchdog.stop).not.toHaveBeenCalled()
    expect(signal).not.toHaveBeenCalled()

    rows.pop()
    vi.advanceTimersByTime(30_000)
    await supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(supervisor.status()).toMatchObject({ state: 'running' })
    expect(supervisor.status().conflict).toBeUndefined()
    expect(watchdog.stderr.readableEnded).toBe(false)
  })

  it('看门进程启动失败没有 exit 事件，仍进入退避并安排重试', async () => {
    const { supervisor, children, retry } = createHarness()
    await supervisor.reconcile(target)
    children[0]?.emit('error', new Error('fake-spawn-private-data'))
    expect(supervisor.status()).toEqual({ state: 'backoff', attempts: 1, lastExit: 'SSH watchdog spawn failed' })
    vi.advanceTimersByTime(500)
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('换目标先关闭旧看门进程管道，等待退出后才启动新隧道', async () => {
    const { supervisor, children, spawn, retry } = createHarness()
    await supervisor.reconcile(target)
    const changed = { ...target, listenPort: 19_525 }
    await supervisor.reconcile(changed)
    expect(children[0]?.stop).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledTimes(1)
    children[0]?.exit()
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(1)
    await supervisor.reconcile(changed)
    expect(spawn).toHaveBeenLastCalledWith('/usr/bin/ssh', managedArgs(changed))
    supervisor.dispose()
    expect(children[1]?.stop).toHaveBeenCalledTimes(1)
    children[1]?.exit()
    vi.advanceTimersByTime(10_000)
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it.each(['-R127.0.0.1:19519:127.0.0.1:3092','-R 19519:localhost:3092','-R [::1]:19519:localhost:3092'])('只报告外部 %s，不向它发信号，停掉后接手', async forward => {
    const signal = vi.spyOn(process, 'kill')
    const { supervisor, spawn, rows, log, processes } = createHarness([
      { pid: 9001, command: `ssh -p 22 ${forward} other-user@CENTER.example` },
      { pid: 9002, command: `ssh ${forward} user@different.example` },
    ])
    await supervisor.reconcile(target)
    await supervisor.reconcile(target)
    expect(supervisor.status()).toEqual({ state: 'conflict', attempts: 0, conflict: { pid: 9001, port: 19_519 } })
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('pid=9001 listen=19519'))
    expect(processes).toHaveBeenCalledTimes(1)
    expect(spawn).not.toHaveBeenCalled()
    rows.shift()
    vi.advanceTimersByTime(30_000)
    await supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(supervisor.status().conflict).toBeUndefined()
    expect(signal).not.toHaveBeenCalled()
  })

  it('扫描不重叠，旧结果在停用后不能启动隧道', async () => {
    const scan = Promise.withResolvers<ProcessRow[]>()
    const { supervisor, spawn, processes } = createHarness([], () => scan.promise)
    const first = supervisor.reconcile(target)
    vi.advanceTimersByTime(60_000)
    const second = supervisor.reconcile(target)
    supervisor.dispose()
    scan.resolve([])
    await Promise.all([first, second])
    expect(processes).toHaveBeenCalledTimes(1)
    expect(spawn).not.toHaveBeenCalled()
    expect(supervisor.status().state).toBe('off')
  })
})

const fake = `process.on('SIGTERM', () => {}); setInterval(() => {}, 1e3); console.error('ready');`
const nodeArgs = ['-e', fake]

async function ready(child: ChildProcess): Promise<void> {
  if (!child.stderr) throw new Error('missing stderr')
  const [message] = await once(child.stderr, 'data', { signal: AbortSignal.timeout(4_000) })
  expect(String(message)).toContain('ready')
}

it('真实看门进程关管道后用 KILL 停掉不响应 TERM 的假 SSH', async () => {
  const child = spawnTunnelWatchdog(process.execPath, nodeArgs, 50)
  const done = once(child, 'close', { signal: AbortSignal.timeout(4_000) })
  try {
    await ready(child)
  } finally {
    child.stdin?.end()
    expect(await done).toEqual([137, null])
  }
})

it('看门进程启动期间收到 EOF 也不会留下假 SSH', async () => {
  const child = spawnTunnelWatchdog(process.execPath, nodeArgs, 50)
  const done = once(child, 'close', { signal: AbortSignal.timeout(4_000) })
  child.stdin?.end()
  expect([137, 143]).toContain((await done)[0])
})

it('独立宿主被 SIGKILL 时，看门进程收到 EOF 并停止假 SSH', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'th-tunnel-test-'))
  const marker = join(dir, 'terminated')
  const args = ['-e', `
    process.on('SIGTERM', () => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'terminated'); process.exit(0); });
    setInterval(() => {}, 1e3);
    console.error('ready');
  `]
  const moduleUrl = new URL('../src/tunnel-supervisor.ts', import.meta.url).href
  const child = spawnProcess(process.execPath, ['--input-type=module', '-e', `
    import { spawnTunnelWatchdog } from ${JSON.stringify(moduleUrl)};
    const child = spawnTunnelWatchdog(process.execPath, ${JSON.stringify(args)}, 1000);
    child.stderr.pipe(process.stderr, { end: false });
  `], { stdio: ['ignore', 'ignore', 'pipe'] })
  const done = once(child, 'close', { signal: AbortSignal.timeout(4_000) })
  try {
    await ready(child)
    child.kill('SIGKILL')
    expect(await done).toEqual([null, 'SIGKILL'])
    await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe('terminated'))
  } finally {
    child.kill('SIGTERM') // Only the held test host, never an external PID.
    await rm(dir, { recursive: true, force: true })
  }
})
