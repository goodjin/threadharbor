/** Run after build: node packages/dsh-central/tests/embed-spike-evidence.mjs
 * Only loopback fake nodes and a disposable center on 7195. No SSH or deployment.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'

const exec = promisify(execFile)
const directory = await mkdtemp(join(tmpdir(), 'central-embed-evidence-'))
const name = 'dsh-auth-1KhMFoqPnRzZtgKLXXWBLOl2iHMhR0wNVcFms8ptl0g'
const base = 'http://127.0.0.1:7195'
const token = randomBytes(32).toString('hex')
const seen = []
const nodes = []
const portLabels = new Map()
let child
let transcript = ''
function print(text) {
  // Public evidence omits signed marker values and shortens the real-format name.
  const safe = text.replaceAll(name, `${name.slice(0, 12)}…`).replace(/th_slot=[^;\s]+/g, 'th_slot=<redacted>')
  transcript += safe + '\n'
  console.log(safe)
}
async function upstream(port) {
  const server = createServer((req, res) => {
    const id = portLabels.get(server.address().port) ?? 'unregistered'
    if (!req.url.startsWith('/?token=')) seen.push({ node: id, cookie: req.headers.cookie ?? '' })
    res.writeHead(req.url.startsWith('/?token=') ? 303 : 200, {
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; script-src 'self'",
      'x-frame-options': 'DENY',
      'content-type': 'text/plain',
      'set-cookie': `${name}=${id}-session; Path=/; HttpOnly; SameSite=Strict`,
    })
    res.end('fake node response\n')
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  nodes.push(server)
  return server.address().port
}
const nodeToken = id => `node-token-${id}`
async function control(path, payload, bearer = token) {
  const response = await fetch(`${base}/central/v1/${path}`, { method: 'POST', headers: {
    authorization: `Bearer ${bearer}`, 'content-type': 'application/json',
  }, body: JSON.stringify(payload) })
  assert.equal(response.status, 200)
  return response.json()
}
async function curl(args) {
  const { stdout } = await exec('curl', ['-sS', '--max-time', '5', ...args])
  return stdout
}
async function stop() {
  if (!child) return
  const stopped = once(child, 'exit')
  child.kill('SIGTERM')
  await stopped
  child = undefined
}
try {
  const port = await upstream(0)
  await upstream(port + 1)
  for (const enabled of [false, true]) {
    const config = join(directory, `config-${enabled}.yml`)
    const jar = join(directory, `cookies-${enabled}.txt`)
    const ancestors = enabled ? 'embedFrameAncestors:\n  - http://127.0.0.1:*\n' : ''
    await writeFile(config, `listen: 127.0.0.1:7195\npublicHost: center.example.com\nsharedToken: ${token}\nnodeTokens:\n  tencent03: ${nodeToken('tencent03')}\n  node-b: ${nodeToken('node-b')}\nportBase: ${port}\nportSpan: 2\n${ancestors}cookieIsolation: ${enabled}\n`, { mode: 0o600 })
    child = spawn(process.execPath, ['packages/dsh-central/dist/main.js', '--config', config], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DSH_HOME: directory },
    })
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve)
      child.stderr.once('data', data => reject(new Error(String(data))))
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`center exited: ${code}`)))
    })
    print(`\nCONFIG embed=${enabled} cookieIsolation=${enabled}; center=127.0.0.1:7195; random temporary tokens (not printed)`)
    for (const id of ['tencent03', 'node-b']) {
      const registration = await control('register', { nodeId: id, title: id, dshPort: 3080,
        launchToken: randomBytes(32).toString('hex'), ssh: { target: 'fake.invalid', user: 'test', port: 22 } }, nodeToken(id))
      portLabels.set(registration.listenPort, id)
      await control('heartbeat', { nodeId: id }, nodeToken(id))
      const grant = await control('switch', { fromNodeId: 'test', toNodeId: id })
      const headers = await curl(['-D', '-', '-o', '/dev/null', '-b', jar, '-c', jar,
        `${base}/h/${id}/?switch=${encodeURIComponent(grant.grant)}${enabled ? '&embed=1' : ''}`])
      if (enabled) {
        print(`curl -sS -D - -o /dev/null -b "$jar" -c "$jar" "$base/h/${id}/?switch=$grant"`)
        print(headers.trimEnd())
        assert.ok(headers.includes(`${name}--${id}=`))
      }
    }
    print(`curl -sS -D - -o /dev/null -b "$jar" -c "$jar" "${base}/h/tencent03/${enabled ? '?embed=1' : ''}"`)
    const headers = await curl(['-D', '-', '-o', '/dev/null', '-b', jar, '-c', jar, `${base}/h/tencent03/${enabled ? '?embed=1' : ''}`])
    print(headers.trimEnd())
    if (enabled) {
      assert.ok(headers.includes("frame-ancestors 'self' http://127.0.0.1:*"))
      assert.ok(!/x-frame-options/i.test(headers))
    } else {
      assert.ok(/frame-ancestors 'none'/i.test(headers))
      assert.ok(/x-frame-options: DENY/i.test(headers))
    }
    assert.ok(headers.includes("default-src 'self';"))
    if (enabled) {
      const observed = seen.at(-1)
      print('Fake upstream recorded Cookie: ' + observed.cookie)
      assert.equal(observed.node, 'tencent03')
      assert.ok(observed.cookie.includes(`${name}=tencent03-session`))
      assert.ok(!observed.cookie.includes('node-b'))
      assert.ok(!headers.includes(`${name}--node-b`))
      const cookies = await readFile(jar, 'utf8')
      print('Client cookie jar login entries after curl -b jar -c jar:')
      print(cookies.split('\n').filter(line => line.includes(name)).join('\n'))
      assert.ok(cookies.includes(`${name}--node-b\tnode-b-session`))
      assert.ok(cookies.includes(`${name}--tencent03\ttencent03-session`))
      const b = await curl(['-D', '-', '-o', '/dev/null', '-b', jar, '-c', jar, `${base}/h/node-b/${enabled ? '?embed=1' : ''}`])
      assert.ok(!b.includes(`${name}--tencent03`))
      assert.ok(seen.at(-1).cookie.includes(`${name}=node-b-session`))
      assert.ok(!seen.at(-1).cookie.includes('tencent03'))
      print('Reverse check: node-b receives original name with node-b-session; no tencent03 credential.')
      print('PASS: no foreign-node deletion Set-Cookie; both cookies remain in the client jar.')
    }
    await stop()
  }
  print('PASS: on/off framing headers and two-node cookie round trip verified via curl.')
} finally {
  await stop()
  for (const server of nodes) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
  await writeFile(join(directory, 'evidence.txt'), transcript, { mode: 0o600 })
  console.log(`Evidence transcript: ${join(directory, 'evidence.txt')}`)
}
