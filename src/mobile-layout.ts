/**
 * 手机/窄屏布局：DSH 壳在宽度 <1024 时本来就会自动收起侧栏，但**展开**时
 * 它仍然把 280px 侧栏当作网格的第一列，390px 的手机上主列只剩 110px。
 *
 * 这个模块只补这一处：
 * - 给壳的 frame 与侧栏列打上标记；窄屏展开时让侧栏变成浮层（带遮罩），
 *   主列占满整宽；
 * - 点遮罩、或点侧栏里的导航之后，替用户按一下 DSH 自己的「收起侧边栏」
 *   按钮——折叠状态只归 DSH 的布局服务管，这里不复制它、不直接改 DOM；
 * - 收起时什么都不做，保持 DSH 原有的 56px 轨道（或 iOS 上的 0 轨道）。
 *
 * 标记从壳自己的属性读（frame 的 data-sidebar-collapsed、bottom/overlay 的
 * 座位），不依赖 DSH 的压缩类名；DSH 换皮肤不会把这里悄悄弄坏。
 *
 * 官方抽屉模式（0.3.0-rc.2 起，视口窄于帧的 768px 断点）下**整个让位**：
 * 那里官方帧已经把侧栏列浮在自己的遮罩上，并管好了收起、焦点与过渡，这里
 * 不加样式、不拦点击。2026-12-24 现场：抽屉模式里帧的第一个子元素是官方
 * 遮罩，本模块曾把「帧的第一个子元素」当成侧栏列打标记——于是抽屉里点会话
 * 行、点收起按钮都被当成「点在侧栏外」，在捕获阶段被拦掉，再去找收起按钮
 * 又找不到（它在下一个兄弟里），窄屏下抽屉里点什么都不响应；官方遮罩还被
 * 改成了 320px 宽的浮层。侧栏列现在按壳自己的标记找（见 sidebarColumnOf）。
 */

/** 与 DSH 的 SIDEBAR_AUTO_COLLAPSE 对齐：到这个宽度以下侧栏才浮起来。 */
export const MOBILE_MAX_WIDTH = 1023

/** frame 与侧栏列上的标记，样式只认这两个属性。 */
const FRAME_ATTR = 'data-th-mobile-frame'
const SIDEBAR_ATTR = 'data-th-mobile-sidebar'
/** 官方帧进入抽屉模式时自带的标记；有它就让位。 */
const DRAWER_ATTR = 'data-sidebar-drawer'
const STYLE_ID = 'th-mobile-layout-style'

const MOBILE_CSS = `
@media (max-width: ${MOBILE_MAX_WIDTH}px) {
  [${FRAME_ATTR}]:not([data-sidebar-collapsed]):not([${DRAWER_ATTR}]) {
    grid-template-columns: 0 minmax(0, 1fr) 0 !important;
  }
  [${FRAME_ATTR}]:not([data-sidebar-collapsed]):not([${DRAWER_ATTR}]) > [${SIDEBAR_ATTR}] {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 40;
    width: min(86vw, 320px);
    height: 100%;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.35);
  }
  [${FRAME_ATTR}]:not([data-sidebar-collapsed]):not([${DRAWER_ATTR}])::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 35;
    background: rgba(0, 0, 0, 0.42);
  }
}
`

/** 侧栏外壳落在自己根节点 / 控件上的标记：本 fork 的与官方 0.3.0 外壳的各一半。 */
const SHELL_MARKS = '[data-threadharbor-sidebar], [data-sidebar-toggle], [data-sidebar-scrollport]'

/**
 * 帧的侧栏列：装着侧栏外壳的那个子元素。它不一定是第一个子元素（抽屉模式
 * 下官方遮罩排在最前），所以按外壳自己的标记认，不按位置认。
 * @param frame - DSH 壳的 frame 元素。
 * @returns 侧栏列；外壳还没挂上时返回 null。
 */
function sidebarColumnOf(frame: HTMLElement): HTMLElement | null {
  for (const child of frame.children) {
    if (child.querySelector(SHELL_MARKS) !== null) return child as HTMLElement
  }
  return null
}

/** 这个模块要的页面面：缺省用真实 document/window，测试塞假件。 */
export type MobileLayoutDeps = {
  document?: Document
  window?: Window
  /** 找不到壳、或收不起侧栏时说一句；缺省吞掉。 */
  log?(message: string): void
}

export type MobileLayout = {
  /** 当下是否处在窄屏（测试与诊断读）。 */
  readonly narrow: boolean
  dispose(): void
}

/**
 * 装上窄屏布局。
 * @param deps - 页面面；SSR/没有 document 时返回一个空壳。
 * @returns dispose 撤样式、监听与观察者。
 */
export function startMobileLayout(deps: MobileLayoutDeps = {}): MobileLayout {
  const doc = deps.document ?? (typeof document === 'undefined' ? undefined : document)
  const win = deps.window ?? doc?.defaultView ?? (typeof window === 'undefined' ? undefined : window)
  if (doc === undefined || win === undefined) {
    return { narrow: false, dispose: () => {} }
  }
  const log = deps.log ?? (() => {})
  let frame: HTMLElement | undefined
  let sidebar: HTMLElement | undefined
  let disposed = false

  const isNarrow = (): boolean => win.innerWidth <= MOBILE_MAX_WIDTH

  if (doc.getElementById(STYLE_ID) === null) {
    const style = doc.createElement('style')
    style.id = STYLE_ID
    style.textContent = MOBILE_CSS
    doc.head.appendChild(style)
  }

  const untag = (): void => {
    frame?.removeAttribute(FRAME_ATTR)
    sidebar?.removeAttribute(SIDEBAR_ATTR)
    frame = undefined
    sidebar = undefined
  }

  /** 找到壳并打好标记；返回当下的 frame（没有、或官方在管抽屉时为 undefined）。 */
  const ensureTagged = (): HTMLElement | undefined => {
    // Fast path: the frame tagged last time is still the one on the page and the
    // official drawer has not taken over meanwhile.
    if (frame !== undefined && frame.isConnected) {
      if (frame.hasAttribute(DRAWER_ATTR)) { untag(); return undefined }
      if (sidebar?.isConnected === true && sidebar.hasAttribute(SIDEBAR_ATTR)) return frame
    }
    // Frame 的锚点是它自己的两个座位：底部行与浮层都挂在同一个父元素下。
    const candidate = doc.querySelector('[data-shell-bottom]')?.parentElement
      ?? doc.querySelector('[data-shell-overlay]')?.parentElement
      ?? null
    if (candidate === null || !(candidate instanceof HTMLElement)) { untag(); return undefined }
    // 官方抽屉在管：这里什么都不做。
    if (candidate.hasAttribute(DRAWER_ATTR)) { untag(); return undefined }
    const column = sidebarColumnOf(candidate)
    if (column === null) { untag(); return undefined }
    frame = candidate
    sidebar = column
    frame.setAttribute(FRAME_ATTR, '')
    sidebar.setAttribute(SIDEBAR_ATTR, '')
    return frame
  }

  /** 按一下 DSH 的折叠按钮；按钮标签跟随语言，认「侧边栏 / sidebar」。 */
  const collapse = (): void => {
    const current = ensureTagged()
    if (current === undefined || current.hasAttribute('data-sidebar-collapsed') || sidebar === undefined) return
    const toggles = [...sidebar.querySelectorAll('button[aria-label]')]
    const toggle = toggles.find(button => /sidebar|侧边栏/i.test(button.getAttribute('aria-label') ?? ''))
    if (toggle === undefined) {
      log('mobile layout: sidebar is expanded but its collapse button was not found')
      return
    }
    // 走它自己的点击：布局服务收到的是和用户点按钮完全相同的一次动作。
    ;(toggle as HTMLButtonElement).click()
  }

  const onClick = (event: MouseEvent): void => {
    if (!isNarrow()) return
    const current = ensureTagged()
    if (current === undefined || current.hasAttribute('data-sidebar-collapsed') || sidebar === undefined) return
    const target = event.target as Node | null
    if (target !== null && sidebar.contains(target)) {
      // 侧栏里的导航：让这次点击先落到应用上，再收起抽屉，否则详情页
      // 会被遮罩挡住。
      win.setTimeout(() => { if (!disposed) collapse() }, 0)
      return
    }
    // 遮罩点击：不把这一下透给被盖住的主列，只收起抽屉。
    event.preventDefault()
    event.stopPropagation()
    collapse()
  }

  doc.addEventListener('click', onClick, true)

  // 壳可能晚于本插件挂载；只在 frame 丢失时重新找，流式输出不会触发
  // 每帧一次 querySelector。帧进出官方抽屉模式只改自己的一个属性，没有
  // 子树变动，所以这一个属性单独盯着：一进来就把标记撤掉。
  const observer = new MutationObserver((records) => {
    if (records.some(record => record.type === 'attributes') || frame === undefined || !frame.isConnected) ensureTagged()
  })
  if (doc.body !== null) {
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: [DRAWER_ATTR] })
  }
  ensureTagged()

  return {
    get narrow() { return isNarrow() },
    dispose: () => {
      disposed = true
      doc.removeEventListener('click', onClick, true)
      observer.disconnect()
      doc.getElementById(STYLE_ID)?.remove()
      untag()
    },
  }
}
