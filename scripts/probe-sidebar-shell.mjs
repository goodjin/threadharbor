/**
 * Real-browser probe for the forked sidebar shell (`src/sidebar-fork/`), a copy
 * of ui-sidebar 0.3.0-rc.2's `SidebarRoot`.
 *
 * Why this exists (2026-12-24): the shell was re-copied from 0.3.0-rc.2 to pick
 * up drawer mode, panel pins, the More menu, the icon/trailing factories, focus
 * management and the scroll hand-off. The unit specs pin those with stand-ins
 * for the primitives; only a real page proves the real Tooltip / Menu / modal
 * layer and the real slot factories line up — and that threadharbor's own design
 * (host row first, no brand row, no New Session button, four entries kept in the
 * right sidebar) survived the re-copy.
 *
 * Run against an ISOLATED instance (the recipe is in probe-session-navigation.mjs),
 * with one addition: a third-party panel registered into `sidebar.panellist`. The
 * fixture package is `scripts/probe-panel/` (never installed into a real profile):
 * its client entry registers `{ name: 'main', key: 'probe-panel' }`, a
 * `sidebar.panellist` entry with `id: 'probe-panel'` and `label: '验证面板'` whose
 * component renders `<svg data-probe-icon>`, and a `sidebar.panellist.trailing`
 * entry rendering `<span data-probe-trailing>3</span>`. Copy that directory out of
 * the repo (e.g. to `<isolated DSH_HOME>/plugins/probe-panel`), add the copy to the
 * isolated profile (`dsh plugin --profile <name> add <copy>`), then boot. Without it
 * every registered panel is one of the four this fork moved to the right sidebar,
 * the left column has no panel row, and the panel / More / pin checks report SKIP.
 *
 *   DSH_PROBE_BASE=http://127.0.0.1:<port> node scripts/probe-sidebar-shell.mjs <token> [--shots <dir>]
 *
 * Uses the system Chrome through playwright-core. Exit status is non-zero when
 * any check fails; SKIP does not fail the run.
 */
import { mkdirSync } from 'node:fs'
import { chromium } from '/Users/good/claude/skills/content-collector/scripts/node_modules/playwright-core/index.mjs'

const TOKEN = process.argv[2]
const BASE = process.env.DSH_PROBE_BASE ?? 'http://127.0.0.1:3197'
const shotsAt = process.argv.indexOf('--shots')
const SHOTS = shotsAt === -1 ? null : process.argv[shotsAt + 1]
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}
const skip = (name, why) => {
  results.push({ name, ok: true, skipped: true })
  console.log(`SKIP  ${name}  — ${why}`)
}
const shot = async (page, name) => {
  if (SHOTS === null || SHOTS === undefined) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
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

/**
 * Acknowledge the first-run notices of a fresh DSH_HOME ("预览版说明", then the
 * sign-in nudge); their mask blocks clicks. The sidebar column is itself a
 * `[role="dialog"]` in drawer mode, so it is left out of the search.
 */
const closeDialogs = async (target = page) => {
  for (let i = 0; i < 5; i++) {
    const dialogs = target.locator('[role="dialog"]:not([data-threadharbor-sidebar])')
    if (await dialogs.count() === 0) return
    let clicked = false
    for (const root of await dialogs.all()) {
      const byText = root.locator('button').filter({ hasText: /^(继续|关闭|知道了)$/ }).first()
      const byLabel = root.locator('button[aria-label="关闭"]').first()
      const hit = (await byText.count()) ? byText : byLabel
      if (await hit.count()) {
        await hit.click({ timeout: 2000 }).catch(() => {})
        clicked = true
        break
      }
    }
    if (!clicked) return
    await page.waitForTimeout(600)
  }
}
const settle = async (ms = 700) => { await page.waitForTimeout(ms) }
/** Click through whatever first-run notice came up in the meantime. */
const click = async (locator, options) => { await closeDialogs(); await locator.click(options) }

/** Everything the checks read off the column, in one round trip. */
const read = () => page.evaluate(() => {
  const column = document.querySelector('[data-threadharbor-sidebar]')
  if (column === null) return { forkShell: false }
  const rect = (el) => {
    if (el === null || el === undefined) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
  }
  const buttons = [...column.querySelectorAll('button')]
  const label = (b) => b.getAttribute('aria-label') ?? ''
  const style = getComputedStyle(column)
  const nav = column.querySelector('nav')
  const row = nav?.querySelector('button[aria-label="验证面板"]') ?? null
  const menu = document.querySelector('[role="menu"]')
  return {
    forkShell: true,
    officialList: document.querySelector('[data-slot="sidebar.workspaces"]') !== null,
    column: rect(column),
    // On a browser page the host row is the column's first block (the macOS
    // titlebar strip is desktop-only, the rail's toggle row is collapsed-only).
    hostRowIsFirst: column.firstElementChild?.contains(buttons.find((b) => /切换主机/.test(label(b))) ?? null) ?? false,
    toggleInHostRow: column.firstElementChild?.contains(column.querySelector('[data-sidebar-toggle]')) ?? false,
    brand: column.querySelector('[data-slot="sidebar.brand.mark"], [data-slot="sidebar.brand.name"]') !== null,
    newSessionButton: buttons.some((b) => label(b) === '新建会话'),
    sessionActionSlot: column.querySelector('[data-slot="sidebar.session.action"]') !== null,
    vars: Object.fromEntries(['--dsh-sidebar-inline-padding', '--dsh-sidebar-row-padding', '--dsh-sidebar-label-gap', '--dsh-sidebar-paint-inset']
      .map((name) => [name, style.getPropertyValue(name).trim()])),
    columnLabels: buttons.map(label).filter(Boolean),
    nav: nav === null ? null : {
      label: nav.getAttribute('aria-label'),
      rowLabels: [...nav.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')),
      more: nav.querySelector('button[aria-haspopup="menu"]')?.getAttribute('aria-label') ?? null,
      unpin: [...nav.querySelectorAll('button[aria-label^="从侧边栏取消固定"]')].map((b) => b.getAttribute('aria-label')),
      row: row === null ? null : {
        icon: row.querySelector('[data-slot-factory="sidebar.panel.icon"] [data-probe-icon]')?.getAttribute('width') ?? null,
        iconActive: row.querySelector('[data-probe-icon]')?.getAttribute('data-active') ?? null,
        trailing: row.querySelector('[data-slot-factory="sidebar.panel.trailing"] [data-probe-trailing]')?.textContent ?? null,
        current: row.getAttribute('aria-current'),
      },
    },
    menu: menu === null ? null : {
      text: (menu.textContent ?? '').replace(/\s+/g, ' ').trim(),
      pinButtons: [...menu.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')),
    },
    panelBody: document.querySelector('[data-probe-panel]') !== null,
    main: document.querySelector('[data-session-id-bar]')?.getAttribute('title') ?? null,
    rows: column.querySelectorAll('[role="treeitem"]').length,
    scrollPort: (() => {
      const port = column.querySelector('[data-sidebar-scrollport]')
      return port === null ? null : {
        wrapsTree: port.contains(column.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')),
        clientHeight: port.clientHeight, scrollHeight: port.scrollHeight,
      }
    })(),
    columnOverflow: column.scrollHeight - column.clientHeight,
    frame: {
      collapsed: document.querySelector('[data-sidebar-collapsed]') !== null,
      drawer: document.querySelector('[data-sidebar-drawer]') !== null,
    },
    role: column.getAttribute('role'),
    modal: column.getAttribute('aria-modal'),
    ariaLabel: column.getAttribute('aria-label'),
    shortcutModal: column.getAttribute('data-shortcut-modal'),
    focusInside: column.contains(document.activeElement),
    focusLabel: document.activeElement?.getAttribute?.('aria-label') ?? null,
    opener: document.querySelector('[data-shell-leading] [data-sidebar-opener]') !== null,
    focusOnOpener: document.activeElement?.hasAttribute?.('data-sidebar-opener') ?? false,
  }
})

await page.goto(`${BASE}/?token=${TOKEN}`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-threadharbor-sidebar] [role="treeitem"]', { timeout: 30000 })
await closeDialogs()
await settle(1200)

// ---- 1. threadharbor's design, as decided on 2026-12-18 ----
let s = await read()
check('fork 外壳已挂载，官方平铺列表（sidebar.workspaces 孔）不在页面上', s.forkShell && !s.officialList)
check('展开态第一块是主机行，收起/展开按钮在它这一行里',
  s.hostRowIsFirst === true && s.toggleInHostRow === true, `hostRowIsFirst=${s.hostRowIsFirst} toggleInHostRow=${s.toggleInHostRow}`)
check('没有品牌行', s.brand === false)
check('没有「新会话」按钮（外壳级的那个；工作区行自己的新建入口不算）', s.newSessionButton === false && s.sessionActionSlot === false,
  `buttons=${JSON.stringify(s.columnLabels.filter((l) => /会话/.test(l)))}`)
const RIGHT_SIDEBAR_ENTRIES = /^(插件|自动化任务|定时任务|上下文洞察|手机配对)$/
const moved = (s.nav?.rowLabels ?? []).filter((l) => RIGHT_SIDEBAR_ENTRIES.test(l ?? ''))
check('搬到右侧边栏的四个入口不在左栏面板行里', moved.length === 0, `navRows=${JSON.stringify(s.nav?.rowLabels ?? [])}`)

// ---- 2. the official geometry the browsing region is designed against ----
check('外壳提供官方的四个侧栏几何变量（会话区的行内边距 / 间距 / 描边内缩都读它们）',
  JSON.stringify(s.vars) === JSON.stringify({
    '--dsh-sidebar-inline-padding': '8px', '--dsh-sidebar-row-padding': '12px',
    '--dsh-sidebar-label-gap': '6px', '--dsh-sidebar-paint-inset': '3px',
  }), JSON.stringify(s.vars))
check('会话树在官方的滚动视口里（滚轮接力与拖拽边缘滚动绑在它上面），列自身不溢出',
  s.scrollPort?.wrapsTree === true && s.columnOverflow <= 0, `wrapsTree=${s.scrollPort?.wrapsTree} overflow=${s.columnOverflow}`)
await shot(page, 'shell-expanded-1400')

// ---- 3. panel row / More / pins: the official entry machinery ----
if (s.nav === null) {
  skip('面板行 / 「更多」 / 取消固定', '左栏没有面板行（已登记的面板都是搬到右侧边栏的那四个，或实例里没有第三方面板）')
} else {
  check('面板区有可访问名', s.nav.label === '全局面板', `label=${s.nav.label}`)
  if (s.nav.row === null) {
    skip('面板行经官方工厂渲染', '实例里没有 probe-panel')
  } else {
    check('面板行的图标经 sidebar.panel.icon 工厂渲染（16px）',
      s.nav.row.icon === '16', `icon=${JSON.stringify([s.nav.row.icon, s.nav.row.iconActive])}`)
    check('面板行的角标经 sidebar.panel.trailing 工厂渲染', s.nav.row.trailing === '3', `trailing=${s.nav.row.trailing}`)
    check('未选中的面板行不带 aria-current', s.nav.row.current === null, `current=${s.nav.row.current}`)
    await click(page.locator('[data-threadharbor-sidebar] nav button[aria-label="验证面板"]'))
    await settle(900)
    s = await read()
    check('点击面板行 → 主区打开那个面板，行标为当前页', s.panelBody === true && s.nav?.row?.current === 'page' && s.nav?.row?.iconActive === 'true',
      `body=${s.panelBody} current=${s.nav?.row?.current} iconActive=${s.nav?.row?.iconActive}`)
    // back to a Session, so the column state below is the browsing state
    await click(page.locator('[data-threadharbor-sidebar] [role="treeitem"][data-row-key^="session:"]').first())
    await settle(900)
  }
  if (s.nav.more === null) {
    check('有面板行时出现「更多」（入口定制插件注册了 sidebar.panellist.actions）', false, 'no button[aria-haspopup="menu"] in nav')
  } else {
    check('有面板行时出现「更多」', s.nav.more === '更多', `label=${s.nav.more}`)
    await click(page.locator('[data-threadharbor-sidebar] nav button[aria-haspopup="menu"]'))
    await settle(800)
    s = await read()
    // The host's entry-customization rows: browse the plugin market, create a plugin.
    check('「更多」打开的是官方入口定制菜单（浏览插件 / 创建插件）', /浏览/.test(s.menu?.text ?? '') && /创建/.test(s.menu?.text ?? ''), `menu=${s.menu?.text ?? 'none'}`)
    await shot(page, 'shell-more-open-1400')
    await page.keyboard.press('Escape')
    await settle(500)

    if (s.nav.row !== null) {
      // unpin through the row's own action
      const rowLocator = page.locator('[data-threadharbor-sidebar] nav button[aria-label="验证面板"]')
      await rowLocator.hover()
      await settle(400)
      const unpin = page.locator('[data-threadharbor-sidebar] nav button[aria-label^="从侧边栏取消固定"]').first()
      check('悬停面板行出现「取消固定」按钮', (await unpin.count()) === 1)
      await click(unpin)
      await settle(900)
      s = await read()
      check('取消固定 → 这一行从左栏消失', s.nav?.row === null, `navRows=${JSON.stringify(s.nav?.rowLabels ?? [])}`)
      await click(page.locator('[data-threadharbor-sidebar] nav button[aria-haspopup="menu"]'))
      await settle(800)
      s = await read()
      check('「更多」里列出已取消固定的那一行，并带固定按钮', /验证面板/.test(s.menu?.text ?? '') && (s.menu?.pinButtons ?? []).some((l) => /验证面板/.test(l ?? '')),
        `menu=${s.menu?.text ?? 'none'} pins=${JSON.stringify(s.menu?.pinButtons)}`)
      await shot(page, 'shell-more-unpinned-1400')
      const pin = page.locator('[role="menu"] button[aria-label*="验证面板"]').first()
      await click(pin)
      await settle(900)
      s = await read()
      check('在「更多」里固定回去 → 这一行回到左栏，菜单收起', s.nav?.row !== null && s.menu === null, `navRows=${JSON.stringify(s.nav?.rowLabels ?? [])}`)
    }
  }
}

// ---- 4. collapsed rail (a browser column, not a drawer) ----
await click(page.locator('[data-threadharbor-sidebar] [data-sidebar-toggle]').first())
await settle(900)
s = await read()
check('收起后是窄轨：列宽 56px 左右，帧标记 data-sidebar-collapsed', s.frame.collapsed === true && s.frame.drawer === false && s.column.w <= 60, `w=${s.column.w}`)
check('窄轨里只剩展开按钮：没有主机行、会话树、面板行与设置', JSON.stringify(s.columnLabels) === JSON.stringify(['打开侧边栏']) && s.rows === 0 && s.nav === null,
  `buttons=${JSON.stringify(s.columnLabels)} rows=${s.rows}`)
await shot(page, 'shell-rail-1400')
await click(page.locator('[data-sidebar-toggle]').first())
await settle(900)
s = await read()
check('再点展开 → 列恢复整宽，会话树与面板行都回来', s.frame.collapsed === false && s.column.w >= 260 && s.rows > 0 && (s.nav === null || s.nav.row !== null || s.nav.rowLabels.length > 0),
  `w=${s.column.w} rows=${s.rows} nav=${JSON.stringify(s.nav?.rowLabels ?? null)}`)

// ---- 5. drawer (a viewport under the frame's 768px breakpoint) ----
await page.setViewportSize({ width: 600, height: 800 })
await settle(1200)
await closeDialogs()
s = await read()
check('窄窗口进入抽屉模式并自动收起：内容保持挂载（整列在视口外）',
  s.frame.drawer === true && s.frame.collapsed === true && s.column.x < 0 && s.rows > 0, `x=${s.column.x} rows=${s.rows}`)
check('收起的抽屉不算打开的对话框，但窗口角上有打开按钮', s.modal === null && s.opener === true, `modal=${s.modal} opener=${s.opener}`)
await shot(page, 'shell-drawer-closed-600')
await click(page.locator('[data-shell-leading] [data-sidebar-opener]').first())
await settle(900)
await closeDialogs()
s = await read()
check('点开抽屉 → 列是对话框（role / aria-modal / 可访问名 / data-shortcut-modal 都是官方的）并贴着左边缘',
  s.frame.collapsed === false && s.role === 'dialog' && s.modal === 'true' && s.ariaLabel === '导航' && s.shortcutModal === 'sidebar' && s.column.x === 0,
  `role=${s.role} modal=${s.modal} label=${s.ariaLabel} shortcutModal=${s.shortcutModal} x=${s.column.x}`)
check('抽屉打开后焦点落在列里（官方：收起/展开按钮是首个焦点目标）', s.focusInside === true, `focus=${s.focusLabel}`)
await shot(page, 'shell-drawer-open-600')
// Inside the open drawer a Session row must be reachable. The narrow-screen
// overlay module (src/mobile-layout.ts) once took the frame's first child —
// the official drawer mask — for the sidebar column, and swallowed every click
// made in here (2026-12-24).
const otherRow = page.locator('[data-threadharbor-sidebar] [role="treeitem"][data-row-key^="session:"]:not([aria-selected="true"])').first()
const otherKey = await otherRow.getAttribute('data-row-key')
await click(otherRow)
await settle(1200)
s = await read()
check('抽屉里点会话行 → 主区切到那个会话，抽屉随后自己收起（官方抽屉行为）',
  s.main === otherKey.slice('session:'.length) && s.frame.collapsed === true, `main=${s.main} collapsed=${s.frame.collapsed}`)
await click(page.locator('[data-shell-leading] [data-sidebar-opener]').first())
await settle(900)
// Closing from inside the column (its own toggle) hands focus back to the
// opener — the official focus restore. A click on the mask is a click outside:
// it blurs the column first, so focus is not restored there (official too).
await click(page.locator('[data-threadharbor-sidebar] [data-sidebar-toggle]').first())
await settle(900)
s = await read()
check('点抽屉里的收起按钮 → 抽屉收起，焦点交还给窗口角上的打开按钮（官方焦点恢复）',
  s.frame.collapsed === true && s.focusOnOpener === true, `collapsed=${s.frame.collapsed} focusOnOpener=${s.focusOnOpener}`)
await click(page.locator('[data-shell-leading] [data-sidebar-opener]').first())
await settle(900)
const maskPoint = await page.evaluate(() => {
  const column = document.querySelector('[data-threadharbor-sidebar]').getBoundingClientRect()
  const x = Math.round(column.right + 40), y = Math.round(window.innerHeight / 2)
  return { x, y, isMask: document.elementFromPoint(x, y)?.hasAttribute('data-sidebar-mask') ?? false }
})
await page.mouse.click(maskPoint.x, maskPoint.y)
await settle(900)
s = await read()
check('点抽屉外的遮罩 → 抽屉收起', maskPoint.isMask && s.frame.collapsed === true, `pointOnMask=${maskPoint.isMask} collapsed=${s.frame.collapsed}`)
// ---- 5c. the narrow-screen overlay (the frame's drawer breakpoint .. 1023px) ----
// There the frame is not a drawer but still reserves the sidebar as a first
// grid column; src/mobile-layout.ts floats the column over the page instead
// and collapses it after a navigation or a click on its mask. The module finds
// the column by the shell's own marks and stands down entirely in drawer mode.
const tags = () => page.evaluate(() => {
  const frame = document.querySelector('[data-th-mobile-frame]')
  const sidebarColumn = frame === null ? null : frame.querySelector(':scope > [data-th-mobile-sidebar]')
  // The frame's main column: the child of the frame that holds the conversation.
  const main = frame === null ? null : [...frame.children].find((child) => child.querySelector('[data-session-id-bar]') !== null) ?? null
  const columnRect = sidebarColumn?.getBoundingClientRect() ?? null
  return {
    frameTagged: frame !== null,
    columnTagged: sidebarColumn !== null,
    columnWidth: columnRect === null ? null : Math.round(columnRect.width),
    columnRight: columnRect === null ? null : Math.round(columnRect.right),
    position: sidebarColumn === null ? null : getComputedStyle(sidebarColumn).position,
    frameColumns: frame === null ? null : getComputedStyle(frame).gridTemplateColumns,
    mainX: main === null ? null : Math.round(main.getBoundingClientRect().x),
    mainWidth: main === null ? null : Math.round(main.getBoundingClientRect().width),
  }
})
await page.setViewportSize({ width: 900, height: 800 })
await settle(1200)
await closeDialogs()
s = await read()
let o = await tags()
check('900px 宽（抽屉断点之上）：侧栏自动收起成窄轨，帧与侧栏列带浮层标记，不在抽屉模式',
  s.frame.drawer === false && s.frame.collapsed === true && s.column.w <= 60 && o.frameTagged === true && o.columnTagged === true,
  `drawer=${s.frame.drawer} collapsed=${s.frame.collapsed} w=${s.column.w} frameTagged=${o.frameTagged} columnTagged=${o.columnTagged}`)
await click(page.locator('[data-sidebar-toggle]').first())
await settle(900)
await closeDialogs()
s = await read()
o = await tags()
check('点展开 → 侧栏浮在页面上（绝对定位、320px 加边框），主列从左边缘起占满整宽；不是对话框',
  s.frame.collapsed === false && o.position === 'absolute' && o.columnWidth <= 322 && o.columnWidth >= 200
    && o.mainX !== null && o.mainX <= 1 && o.mainWidth === 900 && s.role !== 'dialog',
  `collapsed=${s.frame.collapsed} position=${o.position} colW=${o.columnWidth} mainX=${o.mainX} mainW=${o.mainWidth} cols=${o.frameColumns} role=${s.role}`)
await shot(page, 'shell-overlay-open-900')
const overlayRow = page.locator('[data-threadharbor-sidebar] [role="treeitem"][data-row-key^="session:"]:not([aria-selected="true"])').first()
const overlayKey = await overlayRow.getAttribute('data-row-key')
await click(overlayRow)
await settle(1200)
s = await read()
check('浮层里点会话行 → 主区切到那个会话，浮层随后收起',
  s.main === overlayKey.slice('session:'.length) && s.frame.collapsed === true, `main=${s.main} collapsed=${s.frame.collapsed}`)
await click(page.locator('[data-sidebar-toggle]').first())
await settle(900)
await closeDialogs()
o = await tags()
const overlayMaskPoint = { x: 800, y: 400 }
// The overlay module cancels a mask click in the capture phase on the document,
// so no click made outside the column may bubble past it to the page. (It
// then presses the column's own toggle, which is inside and does bubble.)
await page.evaluate(() => {
  window.__thProbeClicks = []
  window.addEventListener('click', (event) => { window.__thProbeClicks.push(event.clientX) })
})
await page.mouse.click(overlayMaskPoint.x, overlayMaskPoint.y)
await settle(900)
s = await read()
const bubbled = await page.evaluate(() => window.__thProbeClicks)
const passedThrough = bubbled.filter((x) => x > 40)
check('点浮层外的遮罩 → 浮层收起，那一下不透给被盖住的主列',
  o.columnRight !== null && o.columnRight + 40 < overlayMaskPoint.x && s.frame.collapsed === true && passedThrough.length === 0,
  `columnRight=${o.columnRight} collapsed=${s.frame.collapsed} bubbledX=${JSON.stringify(bubbled)}`)
await page.setViewportSize({ width: 600, height: 800 })
await settle(1200)
await closeDialogs()
s = await read()
o = await tags()
check('缩进抽屉模式 → 浮层标记撤掉（官方遮罩不会被当成侧栏列），抽屉自动收起',
  s.frame.drawer === true && o.frameTagged === false && o.columnTagged === false && s.frame.collapsed === true,
  `drawer=${s.frame.drawer} frameTagged=${o.frameTagged} columnTagged=${o.columnTagged} collapsed=${s.frame.collapsed}`)
await page.setViewportSize({ width: 900, height: 800 })
await settle(1200)
await closeDialogs()
o = await tags()
check('放宽回 900px → 浮层标记补回', o.frameTagged === true && o.columnTagged === true, `frameTagged=${o.frameTagged} columnTagged=${o.columnTagged}`)
await page.setViewportSize({ width: 1400, height: 900 })
await settle(1000)
await closeDialogs()

// ---- 5b. the macOS desktop branch, emulated ----
// The Electron preload marks <html data-platform="darwin">; both the frame and
// the shell read that mark at render time (no rail once collapsed, the toggle
// in the titlebar strip, the reopen control in the window-chrome seat). The
// mark is put on the web page after load; a viewport change makes the frame
// render again with it, and a collapse/expand round trip makes the shell do
// the same, which exercises that branch's layout logic. Window vibrancy and
// the traffic lights belong to the real shell and are not covered here.
{
  const darwin = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'zh-CN' })
  const dpage = await darwin.newPage()
  dpage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
  dpage.on('pageerror', (e) => consoleErrors.push(`PAGEERROR ${String(e)}`))
  dpage.on('response', (res) => { if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url().replace(BASE, '')}`) })
  const dread = () => dpage.evaluate(() => {
    const column = document.querySelector('[data-threadharbor-sidebar]')
    if (column === null) return { column: null }
    const first = column.firstElementChild
    const toggles = [...column.querySelectorAll('[data-sidebar-toggle]')]
    const host = [...column.querySelectorAll('button')].find((b) => /切换主机/.test(b.getAttribute('aria-label') ?? '')) ?? null
    // The frame's sidebar column: the child of the frame (anchored by its
    // bottom seat) that holds the shell. Once collapsed on macOS it is the
    // column that goes to zero; the shell root inside keeps its padding but
    // is clipped by it.
    const frame = document.querySelector('[data-shell-bottom]')?.parentElement ?? null
    const sidebarColumn = frame === null ? null : [...frame.children].find((child) => child.contains(column)) ?? null
    return {
      platform: document.documentElement.dataset.platform ?? null,
      width: Math.round(column.getBoundingClientRect().width),
      columnWidth: sidebarColumn === null ? null : Math.round(sidebarColumn.getBoundingClientRect().width),
      collapsed: document.querySelector('[data-sidebar-collapsed]') !== null,
      toggleCount: toggles.length,
      toggleInFirstBlock: toggles.length === 1 && (first?.contains(toggles[0]) ?? false),
      toggleLabel: toggles[0]?.getAttribute('aria-label') ?? null,
      hostInFirstBlock: host === null ? null : (first?.contains(host) ?? false),
      hostSecond: host === null ? null : column.children[1]?.contains(host) ?? false,
      opener: document.querySelector('[data-shell-leading] [data-sidebar-opener]')?.getAttribute('aria-label') ?? null,
      leadingSeat: document.querySelector('[data-shell-leading]') !== null,
      rows: column.querySelectorAll('[role="treeitem"]').length,
    }
  })
  await dpage.goto(`${BASE}/?token=${TOKEN}`, { waitUntil: 'domcontentloaded' })
  await dpage.waitForSelector('[data-threadharbor-sidebar] [role="treeitem"]', { timeout: 30000 })
  await closeDialogs(dpage)
  await dpage.waitForTimeout(1200)
  await dpage.evaluate(() => { document.documentElement.dataset.platform = 'darwin' })
  await dpage.setViewportSize({ width: 1399, height: 900 })
  await dpage.waitForTimeout(900)
  await closeDialogs(dpage)
  await dpage.locator('[data-threadharbor-sidebar] [data-sidebar-toggle]').first().click()
  await dpage.waitForTimeout(1200)
  await closeDialogs(dpage)
  await dpage.locator('[data-shell-leading] [data-sidebar-opener]').first().click()
  await dpage.waitForTimeout(1200)
  await closeDialogs(dpage)
  let d = await dread()
  check('macOS 桌面（模拟）：展开态的收起/展开按钮在标题栏条里（列的第一块），主机行紧随其后且不再自带按钮',
    d.platform === 'darwin' && d.toggleInFirstBlock === true && d.hostInFirstBlock === false && d.hostSecond === true && d.width >= 260,
    `platform=${d.platform} toggle=${JSON.stringify([d.toggleCount, d.toggleLabel])} hostSecond=${d.hostSecond} w=${d.width}`)
  await shot(dpage, 'shell-darwin-expanded-1400')
  await dpage.locator('[data-threadharbor-sidebar] [data-sidebar-toggle]').first().click()
  await dpage.waitForTimeout(1500)
  d = await dread()
  // The toggle stays mounted inside the (hidden) titlebar strip; what matters
  // is that the frame's sidebar column leaves no rail and the reopen control
  // is in the window-chrome seat.
  check('macOS 桌面（模拟）：收起后整列隐藏（没有窄轨），窗口角的座位里出现打开按钮',
    d.collapsed === true && d.columnWidth !== null && d.columnWidth <= 1 && d.opener === '打开侧边栏' && d.leadingSeat === true,
    `collapsed=${d.collapsed} colW=${d.columnWidth} shellW=${d.width} toggles=${d.toggleCount} opener=${d.opener}`)
  await shot(dpage, 'shell-darwin-collapsed-1400')
  await closeDialogs(dpage)
  await dpage.locator('[data-shell-leading] [data-sidebar-opener]').first().click()
  await dpage.waitForTimeout(1200)
  d = await dread()
  check('macOS 桌面（模拟）：点窗口角的打开按钮 → 列展开，窗口角的座位收起',
    d.collapsed === false && d.width >= 260 && d.rows > 0 && d.leadingSeat === false, `collapsed=${d.collapsed} w=${d.width} rows=${d.rows} leadingSeat=${d.leadingSeat}`)
  await darwin.close()
}

// ---- 6. health ----
// central-node is disabled in this profile on purpose (offline instance), so its
// federation routes answer 404 to the host panel's polling.
const OFFLINE = /threadharbor\.central\.|threadharbor\/federation\/pair-url/
const relevant = consoleErrors.filter((e) => !/favicon|Download the React DevTools|source map/i.test(e))
const resourceErrors = relevant.filter((e) => e.startsWith('Failed to load resource')).length
const other = relevant.filter((e) => !e.startsWith('Failed to load resource'))
check('无页面错误 / 控制台 error（离线实例的 404 资源除外）', other.length === 0 && resourceErrors <= failedRequests.length,
  `${other.slice(0, 6).join(' | ').slice(0, 900)} resource404=${resourceErrors}`)
const slotDup = logs.filter((l) => /already has a registration|Duplicate|duplicate root|did not activate|missed the module table/i.test(l))
check('无槽位重复注册 / 未激活 / 模块表缺失', slotDup.length === 0, slotDup.slice(0, 4).join(' | ').slice(0, 600))
const online = [...new Set(failedRequests)].filter((r) => !OFFLINE.test(r))
check('无 4xx/5xx 请求（central-node 的离线路由除外）', online.length === 0, online.slice(0, 8).join(' | ').slice(0, 700))
await browser.close()
const failed = results.filter((r) => !r.ok)
const skipped = results.filter((r) => r.skipped).length
console.log(`\n${results.length - failed.length - skipped}/${results.length - skipped} passed${skipped ? ` (${skipped} skipped)` : ''}`)
process.exit(failed.length === 0 ? 0 : 1)
