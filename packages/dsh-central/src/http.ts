/**
 * The small bits of `node:http` this service leans on, in one place.
 *
 * The rules here come straight from §5.1 and are not optional: every response
 * carries `Cache-Control: no-store`, control endpoints speak JSON, the request
 * body is capped, and the bearer token is compared in fixed time. Keeping them in
 * one module means a future endpoint cannot forget one.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { constantTimeEquals } from './registry.ts'

/** Bodies over this are refused with 413 rather than buffered (§5.2). */
export const MAX_BODY_BYTES = 8 * 1024

/** The header every control endpoint checks. */
export const AUTHORIZATION_HEADER = 'authorization'

/**
 * Read a request body as UTF-8 text, capped at `maxBytes`.
 *
 * A body that runs past the cap is abandoned mid-read and the caller answers 413;
 * we never buffer an unbounded stream.
 */
export async function readBody(req: IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        req.destroy()
        fail(new BodyTooLargeError())
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', fail)
  })
}

/** Thrown by {@link readBody} when the body exceeds the cap. */
export class BodyTooLargeError extends Error {
  constructor() {
    super('body too large')
    this.name = 'BodyTooLargeError'
  }
}

/** Parse a JSON body, returning `undefined` for an empty body and throwing on malformed JSON. */
export function parseJsonBody(text: string): unknown {
  if (text.trim() === '') return undefined
  return JSON.parse(text)
}

/** The bearer token from an `Authorization: Bearer <token>` header, or undefined when absent/malformed. */
export function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers[AUTHORIZATION_HEADER]
  if (typeof header !== 'string') return undefined
  const match = /^Bearer[ \t]+(.+)$/i.exec(header.trim())
  return match ? match[1] : undefined
}

/** True when the request carries the expected bearer token, compared in fixed time. */
export function authorized(req: IncomingMessage, expected: string): boolean {
  const token = bearerToken(req)
  if (token === undefined) return false
  return constantTimeEquals(token, expected)
}

/** Whether the peer is the loopback interface — used to waive the token on the local status page. */
export function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/**
 * Write a JSON response with the headers every endpoint must carry.
 *
 * `no-store` is set on success and failure alike (§5.1) so no intermediary — and
 * no browser — ever caches a node list or a probe result.
 */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

/** The canonical error body for the auth and control endpoints. */
export function sendError(res: ServerResponse, status: number, code: string): void {
  sendJson(res, status, { error: code })
}
