/**
 * 连接页给的三段文本：会话里的循环命令、systemd 单元、launchd plist。
 *
 * 纯函数、不碰网络也不读环境：连接页只在登记拿到端口、缺项补齐之后才显示
 * 它们（设计 §8.1）。主机的系统选择由调用方决定，本模块两种都提供，测试能
 * 在任一平台上同时核对两份拼装结果。
 */

import type { CentralSshFacts } from './central-keys.ts'

/** systemd 单元要落的位置（设计 §8.3）。 */
export const SYSTEMD_UNIT_PATH = '/etc/systemd/system/threadharbor-tunnel.service'

/** launchd plist 要落的位置（设计 §8.4）。 */
export const LAUNCHD_PLIST_PATH = '~/Library/LaunchAgents/com.threadharbor.tunnel.plist'

/** 一段隧道命令需要的全部事实；SSH 事实必须已经补齐。 */
export type TunnelCommandFacts = {
  /** 中心分配的端口，`-R` 左侧。 */
  readonly listenPort: number
  /** 本机 DSH 端口，`-R` 右侧。 */
  readonly dshPort: number
  readonly ssh: CentralSshFacts
}

/** 一条命令里共用的 ssh 参数（顺序固定，便于粘贴与核对）。 */
export function sshArgs(facts: TunnelCommandFacts, strictHostKey = false): string[] {
  const ssh = facts.ssh
  return [
    '-N',
    '-T',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'TCPKeepAlive=yes',
    '-o', strictHostKey ? 'StrictHostKeyChecking=yes' : 'StrictHostKeyChecking=accept-new',
    ...(ssh.proxyJump === undefined ? [] : ['-J', ssh.proxyJump]),
    ...(ssh.identityFile === undefined ? [] : ['-i', ssh.identityFile]),
    '-p', String(ssh.port ?? 22),
    '-R', `127.0.0.1:${facts.listenPort}:127.0.0.1:${facts.dshPort}`,
    `${ssh.user}@${ssh.target}`,
  ]
}

/**
 * 会话里执行的循环命令（设计 §8.2）：前台循环，会话停则隧道停。
 * 每行一个参数，粘贴后整段可读，也能直接对着改端口。
 */
export function tunnelCommand(facts: TunnelCommandFacts): string {
  const args = sshArgs(facts)
  const lines = [
    '# 节点上执行。中心端口以连接页为准，不要手改旧稿。',
    'while true; do',
    '  ssh -N -T \\',
  ]
  // -N -T 已经在上面那行写出；`-o Key=Value` 这类成对参数并在一行里，
  // 最后一个参数（user@host）不再续行。
  const grouped: string[] = []
  for (let index = 2; index < args.length; index += 1) {
    const flag = args[index] as string
    const value = args[index + 1]
    if (flag.startsWith('-') && value !== undefined && !value.startsWith('-')) {
      grouped.push(`${flag} ${value}`)
      index += 1
    } else {
      grouped.push(flag)
    }
  }
  grouped.forEach((arg, index) => {
    lines.push(index === grouped.length - 1 ? `    ${arg}` : `    ${arg} \\`)
  })
  lines.push('  echo "ssh exited ($?), retry in 5s" >&2')
  lines.push('  sleep 5')
  lines.push('done')
  return lines.join('\n')
}

/**
 * systemd 单元（设计 §8.3）。用户级与系统级都可以：`User=` 取运行 DSH 的
 * 用户，用户级时改成 `WantedBy=default.target` 并 `loginctl enable-linger`。
 */
export function systemdUnit(facts: TunnelCommandFacts, runAs: string | undefined): string {
  const args = sshArgs(facts).join(' ')
  return [
    '[Unit]',
    'Description=ThreadHarbor reverse tunnel to center',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(runAs === undefined ? [] : [`User=${runAs}`]),
    `ExecStart=/usr/bin/ssh ${args}`,
    'Restart=always',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
  ].join('\n')
}

/**
 * launchd plist（设计 §8.4）。端口变化后要改这里再 bootstrap；连接页在
 * 「中心给出的端口和命令里的端口不一致」时另给警告。
 */
export function launchdPlist(facts: TunnelCommandFacts): string {
  const args = sshArgs(facts)
  const argumentLines = args
    .map(arg => `    <string>${escapeXml(arg)}</string>`)
    .join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    '  <string>com.threadharbor.tunnel</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    '    <string>/usr/bin/ssh</string>',
    argumentLines,
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
  ].join('\n')
}

/** plist 是 XML：参数里的 `&`、`<`、`>` 必须转义，否则整份文件解析失败。 */
function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}
