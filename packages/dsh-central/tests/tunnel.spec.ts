/**
 * Real loopback probes: tunnelUp requires an HTTP response (not a bare TCP
 * accept), and port allocation checks OS bindability.
 */

import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer, type Server } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { probeLoopbackPort, probePortFree } from '../src/tunnel.ts'

const closers: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closers.reverse()) await close(); closers.length = 0 })

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })
}

function close(server: Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()))
}

describe('probeLoopbackPort（HTTP 真请求）', () => {
  it('端口上的服务回任何 HTTP 状态（401/303/404）都算通', async () => {
    for (const status of [401, 303, 404]) {
      const server = createHttpServer((_req, res) => {
        res.writeHead(status)
        res.end('x')
      })
      const port = await listen(server)
      closers.push(() => close(server))
      expect(await probeLoopbackPort(port, 500)).toBe(true)
    }
  })

  it('只 accept 但从不回 HTTP 的端口不算通（修假阳性）', async () => {
    const sockets: Array<import('node:net').Socket> = []
    const server = createNetServer(socket => { sockets.push(socket) })
    const port = await listen(server)
    closers.push(async () => {
      for (const socket of sockets) socket.destroy()
      await close(server)
    })
    expect(await probeLoopbackPort(port, 150)).toBe(false)
  })

  it('端口回 SSH banner 等非 HTTP 数据也不算通', async () => {
    const sockets: Array<import('node:net').Socket> = []
    const server = createNetServer(socket => {
      sockets.push(socket)
      socket.write('SSH-2.0-OpenSSH_9.6\r\n')
    })
    const port = await listen(server)
    closers.push(async () => {
      for (const socket of sockets) socket.destroy()
      await close(server)
    })
    expect(await probeLoopbackPort(port, 300)).toBe(false)
  })

  it('无人监听的端口不算通', async () => {
    const server = createNetServer()
    const port = await listen(server)
    await close(server)
    expect(await probeLoopbackPort(port, 200)).toBe(false)
  })
})

describe('probePortFree', () => {
  it('被占用的端口不算空闲，空闲端口算空闲', async () => {
    const occupied = createNetServer()
    const occupiedPort = await listen(occupied)
    closers.push(() => close(occupied))
    expect(await probePortFree(occupiedPort)).toBe(false)

    const probe = createNetServer()
    const freePort = await listen(probe)
    await close(probe)
    expect(await probePortFree(freePort)).toBe(true)
  })
})
