/**
 * Real-browser probe for the session-tree fork: click a row, the main view must
 * switch to that Session.
 *
 * Why this exists (2026-12-23): the fork once constructed its own
 * `UiWorkspaceService`. The main view follows `retainedBy.mainView` reference
 * counts and the official service already holds one reference on the Session it
 * restored at startup, so with a persisted non-blank "current Session" no click
 * through the copy could switch the main view. A DOM-presence check passed the
 * whole time; only clicking catches it.
 *
 * Run against an ISOLATED instance, never the desktop app:
 *
 *   1. fresh DSH_HOME; seed `storages/workspace.json` with one workspace and a
 *      few tiny v4 sessions (copy `session.v4.jsonl.zstd` dirs), so rows exist;
 *   2. profile = base + web-app + this checkout
 *      (`dsh plugin --profile <name> add <checkout>` then add dsh-web-app to
 *      `dsh.profile.bundles`); disable `threadharbor-central-node` and
 *      `session-telemetry-otel` in its overlay;
 *   3. boot with the launcher the desktop ships (same DSH version):
 *      `ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.app>/Contents/MacOS/DeepSeek Harness" \
 *         <app.asar>/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js \
 *         --profile <name> --host 127.0.0.1 --port <port> --no-open`
 *      and copy the token out of its `dsh web: …?token=` line;
 *   4. `DSH_PROBE_BASE=http://127.0.0.1:<port> node scripts/probe-session-navigation.mjs <token>`
 *
 * Uses the system Chrome through playwright-core. Exit status is non-zero when
 * any check fails. Seed ids are the first non-blank rows in list order.
 */
import { chromium } from '/Users/good/claude/skills/content-collector/scripts/node_modules/playwright-core/index.mjs'

const TOKEN = process.argv[2]
const BASE = process.env.DSH_PROBE_BASE ?? 'http://127.0.0.1:3197'
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--no-proxy-server', '--proxy-bypass-list=127.0.0.1;localhost;<local>'],
})
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'zh-CN' })
const page = await context.newPage()
const consoleErrors = []
const logs = []
page.on('console', (m) => {
  const text = m.text()
  logs.push(`[${m.type()}] ${text.slice(0, 300)}`)
  if (m.type() === 'error') consoleErrors.push(text)
})
page.on('pageerror', (e) => consoleErrors.push(`PAGEERROR ${String(e)}`))
const failedRequests = []
page.on('response', (res) => { if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url().replace(BASE, '')}`) })
const dismissFirstRun = async () => {
  // A fresh DSH_HOME shows first-run notices ("预览版说明", then the sign-in
  // nudge); their mask blocks clicks. Acknowledge each until none is left.
  for (let i = 0; i < 4; i++) {
    const dialog = page.locator('[role="dialog"]').first()
    try { await dialog.waitFor({ state: 'visible', timeout: i === 0 ? 6000 : 1500 }) } catch { return }
    const buttons = dialog.locator('button')
    // Icon-only buttons (the sign-in nudge's "关闭") carry only an aria-label.
    const labels = await dialog.evaluate((root) =>
      [...root.querySelectorAll('button')].map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim()))
    const at = labels.findIndex((text) => text.includes('继续') || text.includes('关闭'))
    if (at === -1) { console.log('unhandled dialog:', JSON.stringify(labels), (await dialog.innerText()).replace(/\s+/g, ' ').slice(0, 160)); return }
    await buttons.nth(at).click()
    await page.waitForTimeout(600)
  }
}

const state = () => page.evaluate(() => {
  const rows = [...document.querySelectorAll('[data-threadharbor-sidebar] [role="treeitem"]')].map((row) => ({
    key: row.getAttribute('data-row-key'),
    selected: row.getAttribute('aria-selected'),
    title: (row.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50),
  }))
  const bar = document.querySelector('[data-session-id-bar]')
  return {
    forkShell: document.querySelector('[data-threadharbor-sidebar]') !== null,
    rows,
    main: bar?.getAttribute('title') ?? null,
    active: document.activeElement?.tagName ?? null,
    activeLabel: document.activeElement?.getAttribute?.('aria-label') ?? null,
  }
})
const settle = async (ms = 700) => { await page.waitForTimeout(ms) }
const selectedKey = (s) => s.rows.find((r) => r.selected === 'true')?.key ?? null
const clickRow = async (id) => { await dismissFirstRun(); await page.click(`[data-row-key="session:${id}"]`) }
const waitMain = async (id, timeout = 8000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const s = await state()
    if (s.main === id) return s
    await settle(250)
  }
  return state()
}

await page.goto(`${BASE}/?token=${TOKEN}`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-threadharbor-sidebar] [role="treeitem"]', { timeout: 30000 })
await dismissFirstRun()
await settle(1500)

// ---- 0. the fork owns the column and the tree renders the seeded sessions ----
let s = await state()
// On a fresh DSH_HOME the official service restores (creates or reuses) ONE
// blank and selects it; every other session row is a seed. Three are enough:
// A / B are clicked back and forth, C is archived.
const blankKey = selectedKey(s)
const seeded = s.rows.map((r) => r.key).filter((k) => k.startsWith('session:') && k !== blankKey)
check('fork 外壳已挂载（官方 ui-sidebar 停用、ForkSidebar 接管左栏）', s.forkShell)
check('会话树渲染出种子会话（至少 3 个）', seeded.length >= 3, JSON.stringify(seeded))
check('首次打开：官方服务恢复出一个空白会话并选中它（只有一个恢复者）', blankKey?.startsWith('session:') === true, `selected=${blankKey} main=${s.main}`)
const [A, B, C] = seeded.map((k) => k.slice('session:'.length))

// ---- 1. click switches the main view (the incident) ----
await clickRow(A)
s = await waitMain(A)
check('点击 A → A 行选中', selectedKey(s) === `session:${A}`, `selected=${selectedKey(s)}`)
check('点击 A → 主区切到 A', s.main === A, `main=${s.main}`)
await clickRow(B)
s = await waitMain(B)
check('点击 B → B 行选中', selectedKey(s) === `session:${B}`, `selected=${selectedKey(s)}`)
check('点击 B → 主区切到 B', s.main === B, `main=${s.main}`)
await clickRow(A)
s = await waitMain(A)
check('再点 A → 主区切回 A', s.main === A, `main=${s.main}`)

// ---- 2. reload: the official service restores the persisted selection ----
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-threadharbor-sidebar] [role="treeitem"]', { timeout: 30000 })
await dismissFirstRun()
s = await waitMain(A)
check('刷新后官方服务恢复上次选中的 A', s.main === A, `main=${s.main}`)
// The incident's trigger: with a persisted NON-blank current session, a second
// service instance also restores it synchronously and holds its own main-view
// reference — every later click through the copy then fails to switch.
await clickRow(B)
s = await waitMain(B)
check('刷新后（上次查看的是真实会话 A）再点 B → 主区切到 B', s.main === B, `main=${s.main}`)
await clickRow(A)
s = await waitMain(A)

// ---- 3. official New Session command, then switching still works ----
await page.keyboard.press('Alt+Meta+KeyN')
await settle(1500)
s = await state()
const newSelected = selectedKey(s)
const blanks = s.rows.map((r) => r.key).filter((k) => k.startsWith('session:') && !seeded.includes(k))
check('⌘⌥N（官方 session.new）→ 选中行变为空白会话（复用已有空白，不重复新建）', newSelected === blankKey && blanks.length === 1, `selected=${newSelected} blanks=${JSON.stringify(blanks)}`)
await clickRow(C)
s = await waitMain(C)
check('新建之后再点 C → 主区切到 C', s.main === C, `main=${s.main}`)

// ---- 4. archive the current session through the official row button ----
await dismissFirstRun()
const rowC = page.locator(`[data-row-key="session:${C}"]`)
await rowC.hover()
await settle(400)
const archiveBtn = rowC.locator('button[aria-label*="归档"]').first()
const hasArchive = await archiveBtn.count()
check('行内有官方注册的归档按钮', hasArchive > 0)
if (hasArchive > 0) {
  await archiveBtn.click()
  await settle(1500)
  s = await state()
  const toast = await page.evaluate(() => (document.body.innerText.match(/[^\n]*(已归档|撤销|显示已归档)[^\n]*/g) ?? []).slice(0, 4))
  check('归档当前会话 C → C 行从列表消失', !s.rows.some((r) => r.key === `session:${C}`), JSON.stringify(s.rows.map((r) => r.key)))
  check('归档当前会话 C → 主区离开 C（官方清掉当前选择）', s.main !== C, `main=${s.main}`)
  check('官方归档提示条出现（撤销 / 显示已归档）', toast.length > 0, JSON.stringify(toast))
  check('提示条没有重复（复制件不再镜像官方归档提示）', toast.filter((t) => /撤销/.test(t)).length <= 1, JSON.stringify(toast))
  // undo through the official toast
  const undo = page.getByRole('button', { name: /撤销/ }).first()
  if (await undo.count()) {
    await undo.click()
    await settle(1200)
    s = await state()
    check('官方提示条「撤销」→ C 行回来', s.rows.some((r) => r.key === `session:${C}`))
  }
}

// ---- 5. pin through the official row button ----
await dismissFirstRun()
const rowA = page.locator(`[data-row-key="session:${A}"]`)
await rowA.hover()
await settle(400)
const pinBtn = rowA.locator('button[aria-label*="置顶"]').first()
if (await pinBtn.count()) {
  const before = (await state()).rows.map((r) => r.key)
  await pinBtn.click()
  await settle(1200)
  const after = (await state()).rows.map((r) => r.key)
  check('官方置顶按钮 → A 行移到会话最前', after.indexOf(`session:${A}`) < before.indexOf(`session:${A}`) || after.indexOf(`session:${A}`) <= 1, `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`)
} else {
  check('行内有官方注册的置顶按钮', false)
}

// ---- 6. rename through the copy's own dialog (double-click) ----
await rowA.hover()
await settle(300)
const titleEl = rowA.locator('[class*="title"], [class*="label"], span').first()
const box = await rowA.boundingBox()
let renamed = false
if (box) {
  await page.mouse.move(box.x + 120, box.y + box.height / 2)
  await page.mouse.dblclick(box.x + 120, box.y + box.height / 2, { delay: 40 })
  await settle(800)
  const dialogInput = page.locator('[role="dialog"] input').first()
  if (await dialogInput.count()) {
    await dialogInput.fill('验证改名 OK')
    await page.keyboard.press('Enter')
    await settle(1500)
    s = await state()
    renamed = s.rows.some((r) => r.key === `session:${A}` && r.title.includes('验证改名 OK'))
    check('双击改名（复制件对话框）→ 行标题更新', renamed, JSON.stringify(s.rows.find((r) => r.key === `session:${A}`)))
  } else {
    check('双击行弹出改名对话框', false, 'no [role=dialog] input')
  }
}

// ---- 7. search shortcut (C3 compensation) ----
await page.mouse.click(900, 500)
await settle(300)
await dismissFirstRun()
await page.keyboard.press('Alt+Meta+KeyK')
await settle(900)
s = await state()
check('⌘⌥K → 搜索框获得焦点', s.active === 'INPUT', `active=${s.active} label=${s.activeLabel}`)
await page.keyboard.press('Escape')

// ---- 8. console health ----
// central-node is disabled in this profile on purpose (offline instance), so its
// four federation routes answer 404 to the host panel's polling.
const OFFLINE = /threadharbor\.central\.|threadharbor\/federation\/pair-url/
const relevant = consoleErrors.filter((e) => !/favicon|Download the React DevTools|source map/i.test(e))
const resourceErrors = relevant.filter((e) => e.startsWith('Failed to load resource')).length
const expectedOffline = [...new Set(failedRequests)].filter((r) => OFFLINE.test(r)).length
const other = relevant.filter((e) => !e.startsWith('Failed to load resource'))
check('无页面错误 / 控制台 error（离线实例的 404 资源除外）', other.length === 0 && resourceErrors <= failedRequests.length, `${other.slice(0, 6).join(' | ').slice(0, 900)} resource404=${resourceErrors} offlineRoutes=${expectedOffline}`)
const slotDup = logs.filter((l) => /already has a registration|Duplicate|duplicate root|did not activate|missed the module table/i.test(l))
check('无槽位重复注册 / 未激活 / 模块表缺失', slotDup.length === 0, slotDup.slice(0, 4).join(' | ').slice(0, 600))

const online = [...new Set(failedRequests)].filter((r) => !OFFLINE.test(r))
check('无 4xx/5xx 请求（central-node 的离线路由除外）', online.length === 0, online.slice(0, 8).join(' | ').slice(0, 700))
await browser.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
