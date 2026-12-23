/**
 * dsh-util-values 0.3.0-rc.2 — vendored (see ./README.md).
 * Source: @deepseek-ai/dsh-util-values src/index.ts (0.3.0-rc.2). Only the one
 * function the session-tree copy uses (`assertNever`) is copied, verbatim and
 * with its JSDoc, so the browser bundle inlines it instead of requiring a
 * package the host browser module table cannot resolve.
 */

/**
 * Mark an unreachable closed-union branch.
 * @param value - impossible value; an unhandled typed variant fails at the call site.
 * @param context - optional switch-site label included in the failure message.
 * @returns never; a runtime value that escaped its type always throws.
 */
export function assertNever(value: never, context?: string): never {
  const rendered = (JSON.stringify(value) as string | undefined) ?? String(value)
  throw new Error(`unreachable variant${context ? ` in ${context}` : ''}: ${rendered}`)
}
