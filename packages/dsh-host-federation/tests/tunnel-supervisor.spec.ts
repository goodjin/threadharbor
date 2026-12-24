import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launchdPlist, sshArgs, systemdUnit, tunnelCommand, type TunnelCommandFacts } from '../src/central-command.ts'
import { createTunnelSupervisor } from '../src/tunnel-supervisor.ts'

const target: TunnelCommandFacts = { listenPort: 19_519, dshPort: 50_422, ssh: { target: 'center.example', user: 'tunnel' } }
const ssh = '/usr/bin/ssh'
const managedOptions = ['-o', 'BatchMode=yes', '-o', 'ForkAfterAuthentication=no', '-o', 'ControlMaster=no', '-o', 'ControlPath=none']
const managedArgs = (facts: TunnelCommandFacts) => [...managedOptions, ...sshArgs(facts).toSpliced(-1, 0, '--')]
const command = [ssh, ...managedArgs(target)].join(' ')
const uid = process.getuid?.() ?? 0

class FakeChild extends EventEmitter {
  stderr = null
  kill = vi.fn(() => true)
  constructor(readonly pid: number | undefined) { super() }
  exit(code: number | null = 0): void {
    this.emit('exit', code, null)
    this.emit('close', code, null)
  }
}

type ProcessRow = { uid: number; pid: number; parent: number; started: string; command: string }
const cleanups: Array<() => void> = []

function createHarness(initial: ProcessRow[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'th-tunnel-'))
  const stateFile = join(dir, 'tunnel-desktop.pid')
  const rows = new Map(initial.map(row => [row.pid, row]))
  const children: FakeChild[] = []
  const spawn = vi.fn((file: string, args: readonly string[]) => {
    const pid = 10_000 + children.length
    const child = new FakeChild(pid)
    children.push(child)
    rows.set(pid, { uid, parent: process.pid, pid, started: String(Date.now()), command: [file, ...args].join(' ') })
    child.once('exit', () => { rows.delete(pid) })
    return child
  })
  const retry = vi.fn()
  const log = vi.fn()
  const signal = vi.fn()
  const supervisor = createTunnelSupervisor({
    stateFile, spawn, retry, log, signal, processes: () => [...rows.values()], backoffMs: [500, 1000], killGraceMs: 250,
  })
  cleanups.push(() => {
    supervisor.dispose()
    children.forEach(child => child.exit())
    if (existsSync(stateFile)) unlinkSync(stateFile)
    rmdirSync(dir)
  })
  return { supervisor, stateFile, spawn, children, rows, retry, log, signal }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5) })
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('自管 SSH 隧道', () => {
  it('只在自管模式添加 SSH 选项；相同目标不重复启动', () => {
    const { supervisor, spawn, stateFile } = createHarness()
    supervisor.reconcile(target)
    supervisor.reconcile({ ...target, ssh: { ...target.ssh } })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith(ssh, managedArgs(target))
    for (const text of [tunnelCommand(target), systemdUnit(target, undefined), launchdPlist(target)]) {
      for (const option of managedOptions.filter(item => item !== '-o')) expect(text).not.toContain(option)
    }
    expect(supervisor.status()).toEqual({ state: 'running', attempts: 0 })
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ pid: 10_000, command })
  })

  it('退出按退避请求刷新目标，稳定运行后重置退避', () => {
    const { supervisor, spawn, children, retry } = createHarness()
    supervisor.reconcile(target)
    children[0]?.exit(255)
    expect(supervisor.status()).toEqual({ state: 'backoff', attempts: 1, lastExit: 'SSH exited (255)' })
    vi.advanceTimersByTime(499)
    supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledTimes(1) // The callback must supply up-to-date facts.
    supervisor.reconcile(target)
    children[1]?.exit(255)
    vi.advanceTimersByTime(999)
    supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    supervisor.reconcile(target)
    vi.advanceTimersByTime(60_000)
    children[2]?.exit(255)
    expect(supervisor.status().attempts).toBe(1)
  })

  it('换目标先停止旧子进程，超时升级到 SIGKILL，退出后才使用新目标', () => {
    const { supervisor, children, spawn, retry, stateFile } = createHarness()
    supervisor.reconcile(target)
    const changed = { ...target, listenPort: 19_525, ssh: { ...target.ssh, user: 'replacement' } }
    supervisor.reconcile(changed)
    expect(children[0]?.kill).toHaveBeenCalledWith('SIGTERM')
    expect(spawn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(250)
    expect(children[0]?.kill).toHaveBeenCalledWith('SIGKILL')
    children[0]?.exit()
    expect(existsSync(stateFile)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(1)
    supervisor.reconcile(changed)
    expect(spawn).toHaveBeenLastCalledWith(ssh, managedArgs(changed))
    supervisor.dispose()
    expect(children[1]?.kill).toHaveBeenCalledWith('SIGTERM')
    children[1]?.exit()
    expect(existsSync(stateFile)).toBe(false)
    vi.advanceTimersByTime(10_000)
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('识别并清理本插件孤儿进程，确认退出前不启动', () => {
    const row = { uid, pid: 9000, parent: 1, started: 'same-start-time', command }
    const { supervisor, stateFile, spawn, signal, rows } = createHarness([row])
    writeFileSync(stateFile, JSON.stringify(row))
    supervisor.reconcile(target)
    expect(signal).toHaveBeenCalledWith(row.pid, 'SIGTERM')
    expect(spawn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250)
    supervisor.reconcile(target)
    expect(signal).toHaveBeenCalledWith(row.pid, 'SIGKILL')
    rows.delete(row.pid)
    vi.advanceTimersByTime(100)
    supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it.each(['外部命令', 'PID 复用', '同 PID 不同命令', '其他宿主仍拥有'])('不干涉同一端口的 %s，撤掉后接手', scenario => {
    const row = { uid, pid: 9000, parent: 1, started: 'new-time', command }
    const { supervisor, stateFile, spawn, signal, rows, log } = createHarness()
    if (scenario === '外部命令') row.command = 'ssh -N -T -C -R127.0.0.1:19519:127.0.0.1:3092 tunnel@center.example'
    if (scenario === 'PID 复用') writeFileSync(stateFile, JSON.stringify({ ...row, started: 'old-time' }))
    if (scenario === '同 PID 不同命令') writeFileSync(stateFile, JSON.stringify({ ...row, command: `${command}-different` }))
    if (scenario === '其他宿主仍拥有') {
      row.parent = 8888
      writeFileSync(stateFile, JSON.stringify(row))
    }
    rows.set(row.pid, row)
    supervisor.reconcile(target)
    supervisor.reconcile(target)
    expect(supervisor.status().state).toBe('conflict')
    expect(log).toHaveBeenCalledTimes(1)
    expect(signal).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
    rows.delete(row.pid)
    supervisor.reconcile(target)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('只有不同用户的同端口进程时不向它发信号', () => {
    const row = { uid: uid + 1, pid: 9000, parent: 1, started: 'same-start-time', command }
    const { supervisor, stateFile, spawn, signal } = createHarness([row])
    writeFileSync(stateFile, JSON.stringify(row))
    supervisor.reconcile(target)
    expect(signal).not.toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})
