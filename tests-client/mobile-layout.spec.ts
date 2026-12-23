/**
 * 窄屏侧栏浮层：标记、遮罩点击顺手收起、点导航后收起、桌面宽度不插手；
 * 官方抽屉模式（窄于帧的 768px 断点）下整个让位。
 *
 * DOM 形状照 DSH 壳（ui-layout AppFrame，0.3.0-rc.2）来：底部行与浮层是 frame
 * 的两个子元素（data-shell-bottom / data-shell-overlay）；侧栏列按外壳的标记
 * 认（侧栏里的折叠按钮带 data-sidebar-toggle），不按「第一个子元素」认——抽屉
 * 模式下排在最前的是官方遮罩。折叠状态只认 frame 的 data-sidebar-collapsed，
 * 测试里的假折叠按钮就改这个属性，与真实布局服务的行为一致。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it } from 'vitest'
import { MOBILE_MAX_WIDTH, startMobileLayout } from '../src/mobile-layout.ts'

const toggleClicks: string[] = []

/**
 * 造一个最小可用的 DSH 壳；expanded 时侧栏没有折叠标记。
 * @param options.drawer - 照官方抽屉模式：frame 带 data-sidebar-drawer，官方遮罩排在子元素最前。
 */
function shell(expanded: boolean, options: { drawer?: boolean } = {}): HTMLElement {
  document.body.innerHTML = ''
  const frame = document.createElement('div')
  frame.id = 'frame'
  if (!expanded) frame.setAttribute('data-sidebar-collapsed', '')
  if (options.drawer === true) frame.setAttribute('data-sidebar-drawer', '')
  const mask = document.createElement('div')
  mask.setAttribute('data-sidebar-mask', '')
  const sidebar = document.createElement('div')
  sidebar.id = 'sidebar'
  const toggle = document.createElement('button')
  toggle.setAttribute('aria-label', expanded ? '收起侧边栏' : '打开侧边栏')
  toggle.setAttribute('data-sidebar-toggle', '')
  toggle.addEventListener('click', () => {
    toggleClicks.push('toggle')
    // 真实布局服务在这一下之后把 frame 标成折叠；测试照此模拟。
    frame.setAttribute('data-sidebar-collapsed', '')
  })
  sidebar.appendChild(toggle)
  const center = document.createElement('div')
  center.id = 'center'
  const bottom = document.createElement('div')
  bottom.setAttribute('data-shell-bottom', '')
  const overlay = document.createElement('div')
  overlay.setAttribute('data-shell-overlay', '')
  frame.append(mask, sidebar, center, bottom, overlay)
  document.body.appendChild(frame)
  return frame
}

const sidebarOf = (frame: HTMLElement): HTMLElement => frame.querySelector('#sidebar') as HTMLElement

function setWidth(px: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: px })
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

const settle = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 0) })

afterEach(() => {
  toggleClicks.length = 0
  setWidth(1024)
  document.body.innerHTML = ''
})

describe('窄屏侧栏浮层', () => {
  it('装好就把 frame 与侧栏列打上标记，并注入窄屏样式', () => {
    const frame = shell(true)
    const layout = startMobileLayout({ document })
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(true)
    expect(sidebarOf(frame).hasAttribute('data-th-mobile-sidebar')).toBe(true)
    expect(document.getElementById('th-mobile-layout-style')?.textContent).toContain(String(MOBILE_MAX_WIDTH))
    layout.dispose()
  })

  it('侧栏列按外壳的标记认，不按位置认：官方遮罩排在最前也不会被当成侧栏列', () => {
    const frame = shell(true)
    // 非抽屉模式下帧也会在侧栏列前面放东西的形状：把遮罩放到最前但不进抽屉模式。
    const layout = startMobileLayout({ document })
    expect(frame.firstElementChild?.hasAttribute('data-sidebar-mask')).toBe(true)
    expect(frame.firstElementChild?.hasAttribute('data-th-mobile-sidebar')).toBe(false)
    expect(sidebarOf(frame).hasAttribute('data-th-mobile-sidebar')).toBe(true)
    layout.dispose()
  })

  it('外壳还没挂上（侧栏列是空的）：先不打标记，等它挂上再补', async () => {
    document.body.innerHTML = ''
    const layout = startMobileLayout({ document })
    const frame = document.createElement('div')
    const sidebar = document.createElement('div')
    const bottom = document.createElement('div')
    bottom.setAttribute('data-shell-bottom', '')
    frame.append(sidebar, bottom)
    document.body.appendChild(frame)
    await settle()
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(false)
    const shellRoot = document.createElement('div')
    shellRoot.setAttribute('data-threadharbor-sidebar', '')
    sidebar.appendChild(shellRoot)
    await settle()
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(true)
    expect(sidebar.hasAttribute('data-th-mobile-sidebar')).toBe(true)
    layout.dispose()
  })

  it('窄屏展开时点遮罩：这一下不透给主列，侧栏收起', () => {
    setWidth(390)
    const frame = shell(true)
    const layout = startMobileLayout({ document })
    const center = document.getElementById('center')!
    let sawCenterClick = false
    center.addEventListener('click', () => { sawCenterClick = true })
    click(center)
    expect(toggleClicks).toEqual(['toggle'])
    expect(sawCenterClick).toBe(false)
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    layout.dispose()
  })

  it('窄屏展开时点侧栏里的导航：先让导航落地，再收起', async () => {
    setWidth(390)
    shell(true)
    const layout = startMobileLayout({ document })
    const nav = document.createElement('a')
    nav.href = '#/settings'
    document.getElementById('sidebar')!.appendChild(nav)
    click(nav)
    expect(toggleClicks).toEqual([])
    await settle()
    expect(toggleClicks).toEqual(['toggle'])
    layout.dispose()
  })

  it('已经收起时点主列不动作（那是正常操作，不是遮罩）', () => {
    setWidth(390)
    shell(false)
    const layout = startMobileLayout({ document })
    click(document.getElementById('center')!)
    expect(toggleClicks).toEqual([])
    layout.dispose()
  })

  it('桌面宽度下完全不插手', () => {
    setWidth(1400)
    shell(true)
    const layout = startMobileLayout({ document })
    click(document.getElementById('center')!)
    expect(toggleClicks).toEqual([])
    layout.dispose()
  })

  it('壳晚于插件挂载：观察者补上标记', async () => {
    document.body.innerHTML = ''
    const layout = startMobileLayout({ document })
    const frame = shell(true)
    await settle()
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(true)
    expect(sidebarOf(frame).hasAttribute('data-th-mobile-sidebar')).toBe(true)
    layout.dispose()
  })

  it('dispose 撤样式、撤标记、撤监听', () => {
    setWidth(390)
    const frame = shell(true)
    const layout = startMobileLayout({ document })
    layout.dispose()
    expect(document.getElementById('th-mobile-layout-style')).toBeNull()
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(false)
    expect(sidebarOf(frame).hasAttribute('data-th-mobile-sidebar')).toBe(false)
    click(document.getElementById('center')!)
    expect(toggleClicks).toEqual([])
  })
})

describe('官方抽屉模式（视口窄于帧的 768px 断点）：整个让位', () => {
  it('不打标记：官方遮罩排在帧的最前，不能被当成侧栏列', () => {
    setWidth(600)
    const frame = shell(false, { drawer: true })
    const layout = startMobileLayout({ document })
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(false)
    expect(frame.querySelector('[data-th-mobile-sidebar]')).toBeNull()
    expect(frame.firstElementChild?.hasAttribute('data-sidebar-mask')).toBe(true)
    layout.dispose()
  })

  it('窄屏样式只落在非抽屉的帧上', () => {
    setWidth(600)
    shell(false, { drawer: true })
    const layout = startMobileLayout({ document })
    const css = document.getElementById('th-mobile-layout-style')?.textContent ?? ''
    // 三条规则每一条都带着「不在抽屉模式」的限定。
    expect(css.match(/:not\(\[data-sidebar-drawer\]\)/g)).toHaveLength(3)
    layout.dispose()
  })

  it('抽屉里的点击原样放行：点导航既不被拦、也不会被替用户按收起', async () => {
    setWidth(600)
    shell(true, { drawer: true })
    const layout = startMobileLayout({ document })
    const nav = document.createElement('a')
    nav.href = '#/settings'
    let sawNavClick = false
    nav.addEventListener('click', () => { sawNavClick = true })
    document.getElementById('sidebar')!.appendChild(nav)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    nav.dispatchEvent(event)
    expect(sawNavClick).toBe(true)
    expect(event.defaultPrevented).toBe(false)
    await settle()
    // 收起与否归官方帧自己的遮罩与布局服务。
    expect(toggleClicks).toEqual([])
    click(document.querySelector('[data-sidebar-mask]')!)
    expect(toggleClicks).toEqual([])
    layout.dispose()
  })

  it('从浮层宽度缩到抽屉宽度：已打的标记撤掉；再放宽回来：标记补回', async () => {
    setWidth(900)
    const frame = shell(true)
    const layout = startMobileLayout({ document })
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(true)
    frame.setAttribute('data-sidebar-drawer', '')
    await settle()
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(false)
    expect(sidebarOf(frame).hasAttribute('data-th-mobile-sidebar')).toBe(false)
    frame.removeAttribute('data-sidebar-drawer')
    await settle()
    expect(frame.hasAttribute('data-th-mobile-frame')).toBe(true)
    expect(sidebarOf(frame).hasAttribute('data-th-mobile-sidebar')).toBe(true)
    layout.dispose()
  })
})
