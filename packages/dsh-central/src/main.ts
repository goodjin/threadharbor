/**
 * Process entry point: `node dist/main.js --config <path>` (§12.1).
 *
 * Reads the config file, validates it, opens the listening socket, and writes a
 * single line to stdout so systemd's journal (or a launchd log) shows what the
 * process is serving. Failures before the socket is open exit non-zero with the
 * config problems spelled out — a center that starts with a typo'd port range is
 * worse than one that refuses to start.
 */

import { loadConfig } from './config.ts'
import { ConfigError } from './config.ts'
import { CentralServer } from './server.ts'

/** Parse `--config <path>` (or `--config=<path>`). Returns undefined when the flag is absent. */
function configPathFrom(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--config') return argv[index + 1]
    if (argument?.startsWith('--config=')) return argument.slice('--config='.length)
  }
  return undefined
}

function main(): number {
  const configPath = configPathFrom(process.argv.slice(2))
  if (configPath === undefined) {
    process.stderr.write('usage: node dist/main.js --config <path>\n')
    return 2
  }

  let config
  try {
    config = loadConfig(configPath)
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`)
      return 1
    }
    throw error
  }

  const server = new CentralServer(config)
  // `listen` resolves once the socket is bound, so the line below means the port is open.
  // The process stays alive on the event loop until a signal arrives; it must not
  // `process.exit(0)` here or the socket is torn down before it ever accepts a peer.
  server.listen()
    .then(() => {
      const port = server.listeningPort ?? '(unknown)'
      process.stdout.write(`threadharbor-central listening on ${config.listen}:${config.listenPort} (loopback port ${port})\n`)
    })
    .catch(error => {
      process.stderr.write(`threadharbor-central failed to listen on ${config.listen}:${config.listenPort}: ${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })

  // systemd sends SIGTERM on stop; let Node exit its loop and close the socket.
  process.on('SIGTERM', () => {
    void server.close().then(() => process.exit(0))
  })
  process.on('SIGINT', () => {
    void server.close().then(() => process.exit(0))
  })

  // 0: the early-return paths above are the only synchronous exits. The listen
  // path keeps the event loop alive and exits through a signal or a listen failure.
  return 0
}

const exitCode = main()
// Only the synchronous failure/usage paths (2 and 1) exit here. A 0 means the
// server is starting (or started) and the process must keep running.
if (exitCode !== 0) process.exit(exitCode)
