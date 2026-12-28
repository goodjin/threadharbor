import { BotList } from './BotList.tsx'
/**
 * Fork of DSH's sidebar shell: column geometry and global panel navigation.
 *
 * Source: `@deepseek-ai/dsh-client-ui-sidebar` 0.3.0-rc.2,
 * `src/client/SidebarRoot.tsx` (the published package ships its sources).
 * Copied so this plugin can own the `sidebar` column without forking the
 * package: the component name and the stylesheet moved to `ForkSidebar`, and
 * the prop/locale block below was retyped against this repo's own surfaces.
 *
 * Local changes, each marked `threadharbor:` where it stands in the body:
 * - no brand row and no New Session row (user decision 2026-12-18): the brand
 *   seats, the version-copy toast and the `session/create` access check that
 *   served only those two are not rendered here;
 * - the multi-host row (`HostRow`, its own module) sits between the window
 *   controls and the scrolling region and carries the toggle while expanded
 *   on non-macOS; the settled rail keeps the expand toggle only;
 * - the browsing region is this fork's own `threadharbor.sidebar.sessionTree`
 *   hole instead of the official `sidebar.workspaces`;
 * - two reveal states: viewing a remote host renders only the host row, and
 *   the embedded frame renders only the browsing region and settings.
 * The four full-page panel entries are filtered out in `register.ts` before
 * they reach this shell. Everything else — drawer mode, panel pins, the More
 * menu, the icon/trailing factories, focus management, the scroll hand-off —
 * is the official shell's.
 *
 * Rules for edits in the fork directory (design doc §7.3 / §14.5):
 * - only `import type` from the sidecar package, never its runtime symbols;
 * - no host row or other product logic sewn into this file — that belongs in
 *   its own module, inserted between the window controls and the panel rows;
 * - when DSH moves, re-copy from the path named above and re-apply the rename.
 *
 * Collapse is a slide plus crossfade:
 * content freezes at its expanded width (inline style) and fades out in place
 * while the sliding column (AppFrame grid tracks) clips it — nothing reflows
 * mid-slide. At settle the wide-only content unmounts and the upper
 * controls enter the 56px rail from the same horizontal offset (one icon each,
 * same top-down order) on one fade that ends with the slide. The bottom-pinned
 * settings control only fades. The workspace/session browsing region between
 * global panel rows and the foot is the `sidebar.workspaces` registrant's,
 * and the foot holds `sidebar.settings` plus `sidebar.footer.action`; the shell
 * hands them the wide flag (plus an expand request callback for the browser).
 * Through the browser's hookContext, the shell also hands it the scroller hook
 * that continues wheel scrolling over the sidebar viewport into its list.
 *
 * The column also owns whether the scroll regions nested in it draw a
 * scrollbar at all: the shell tracks the pointer and rebinds ui-theme's
 * scrollbar indirection away while it is elsewhere, so a list the user is not
 * pointing at carries no bar.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconAppsAddOutlineRegular, IconPanelLeftOutlineRegular, IconPinFillRegular, focusWithoutRing, isBehindModal,
  isDarwinDesktop, Menu, Tooltip, useModalLayer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SidebarPanelActionsOwnerProps, SidebarPanelMetadata, SidebarRootComponentProps, SidebarRootInjected,
  SidebarSectionHookContext, SidebarSectionOwnerProps,
} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { RuntimeT } from '../locales.ts'
import { useEmbeddedSidebar } from './embed.ts'
import { HostRow } from './HostRow.tsx'
import { FIXED_PANEL_ID } from './panel-pins.ts'
import { createScrollHandoff } from './scroll-handoff.ts'
import css from './ForkSidebar.module.css'

/**
 * Upstream's composed props, with one substitution: `t` reads this plugin's
 * own dictionary (`threadharborClient`, registered by the entry) instead of the
 * sidecar's `sidebar` namespace, so the copy the shell still draws — panels,
 * More, drawer — is translated by this repo's locale table (design doc §7.3).
 */
type ForkSidebarProps = Omit<SidebarRootComponentProps, 't'> & { t: RuntimeT; openBot?: (id: string) => void }

/** Wide-content unmount delay; matches the 150ms wide-content fade-out. */
const COLLAPSE_SETTLE_MS = 150

/**
 * threadharbor: the one `renderSlot` call this fork adds. The official prop
 * contract narrows `renderSlot` to the official holes, and the browsing region
 * is this fork's own (`threadharbor.sidebar.sessionTree`, declared in
 * `register.ts`); this is the same runtime function seen without that
 * narrowing.
 */
type RenderHole = (name: string, props: unknown, options?: { hookContext?: unknown }) => ReactNode

type PanelRowProps =
  Pick<SidebarPanelMetadata, 'id' | 'label'>
  & Pick<SidebarSectionOwnerProps, 'wide'>
  & Pick<PropsRuntime<'sidebar'>, 'usePanelInfo'>
  & Pick<InjectFace<SidebarRootInjected>, 'selectPanel' | 'trackEntryClick' | 'setPinned'>
  & { readonly unpinLabel: string; readonly unpinTooltip: string; readonly canUnpin: boolean }
  & PropsRenderFactories

/** Analytics category of an official panel; other panels are never reported. */
function officialEntry(id: string): 'plugin' | 'cron' | undefined {
  if (id === 'plugins') return 'plugin'
  return id === 'schedules' ? 'cron' : undefined
}

/** Each panel row subscribes only to its own selection state. */
function PanelRow({
  id, label, wide, unpinLabel, unpinTooltip, canUnpin, usePanelInfo, selectPanel, setPinned, trackEntryClick, renderFactorySlot,
}: PanelRowProps) {
  const active = usePanelInfo(info => info.activePanelId === id)
  const trailing = useId()
  return (
    <div className={clsx(css.panelEntry, wide && css.panelEntryWide, active && css.panelEntryActive)}>
      <Tooltip label={label} delayMs={500} disabled={wide}>
        <button
          type="button"
          className={css.panelRow}
          aria-label={label}
          aria-describedby={trailing}
          aria-current={active ? 'page' : undefined}
          onClick={() => {
            const entry = officialEntry(id)
            if (entry !== undefined) trackEntryClick({ menu_name: entry, position: 'sidebar' })
            selectPanel(id)
          }}
        >
          <span className={css.panelGlyph} aria-hidden="true">
            {renderFactorySlot('sidebar.panel.icon', { id, size: wide ? 16 : 18, active })}
          </span>
          {wide && (
            <span className={clsx(css.panelTitle, css.wide)}>
              {label}
            </span>
          )}
          <span id={trailing} className={css.panelTrailing}>{renderFactorySlot('sidebar.panel.trailing', { id, wide, active })}</span>
        </button>
      </Tooltip>
      {wide && canUnpin && <Tooltip label={unpinTooltip} side="bottom" align="end" delayMs={500} portal>
        <button type="button" className={css.panelUnpin} aria-label={unpinLabel} onClick={(event) => {
          // Unpin is rendered only while this navigation also renders More.
          const navigation = event.currentTarget.closest('nav') as HTMLElement
          const more = navigation.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement
          focusWithoutRing(more)
          setPinned(id, false)
        }}>
          <IconPinFillRegular size={14} />
        </button>
      </Tooltip>}
    </div>
  )
}

type PanelMoreMenuProps =
  Pick<SidebarSectionOwnerProps, 'wide'>
  & Omit<SidebarPanelActionsOwnerProps, 'onDismiss'>
  & PropsRenderSlots<'sidebar.panellist.actions'>
  & Pick<InjectFace<SidebarRootInjected>, 'trackEntryClick'>
  & { readonly label: string }

/** The panel list's More launcher: a panel-row button whose menu rows come from `sidebar.panellist.actions`. */
function PanelMoreMenu({ wide, label, entries, onOpen, onPinnedChange, trackEntryClick, renderSlot }: PanelMoreMenuProps) {
  const [open, setOpen] = useState(false)
  const onDismiss = useCallback((): void => { setOpen(false) }, [])
  return (
    <Menu open={open} onClose={onDismiss} portal autoFocus className={css.moreAnchor} listClassName={css.moreMenu}
      anchor={(
        <Tooltip label={label} delayMs={500} disabled={wide}>
          <button type="button" className={css.panelRow} aria-label={label} aria-haspopup="menu" aria-expanded={open}
            onClick={() => {
              trackEntryClick({ menu_name: 'more', position: 'sidebar' })
              setOpen(value => !value)
            }}>
            <span className={css.panelGlyph} aria-hidden="true"><IconAppsAddOutlineRegular size={wide ? 16 : 18} /></span>
            {wide && <span className={clsx(css.panelTitle, css.wide)}>{label}</span>}
          </button>
        </Tooltip>
      )}>
      {renderSlot('sidebar.panellist.actions', { entries, onOpen, onPinnedChange, onDismiss })}
    </Menu>
  )
}

/**
 * Render the sidebar column shell (forked; see the file header).
 * @param props - composed slot props (runtime share + injected callbacks, contract/slots.ts).
 * @returns the sidebar element tree.
 */
export function ForkSidebar({
  openBot,
  collapsed,
  width,
  drawer,
  animating,
  toggleSidebar,
  selectPanel,
  setPinned,
  trackEntryClick,
  usePanels,
  useEntryPins,
  useEntryActions,
  useShortcuts,
  usePanelInfo,
  t,
  renderSlot,
  renderFactorySlot,
}: ForkSidebarProps) {
  // threadharbor: the embedded frame reveals only the browsing region and
  // settings (no window controls, host row, panel rows or footer actions).
  const headerHeight = useEmbeddedSidebar()
  const embedded = headerHeight !== undefined
  // threadharbor: while a remote host is being viewed the shell is the host
  // row alone; `HostRow` reports the transition.
  const [viewing, setViewing] = useState(false)
  const panels = usePanels(snapshot => snapshot)
  const unpinned = useEntryPins(ids => ids)
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const hasEntryActions = useEntryActions(registered => registered)
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')
  // Wide content stays mounted while the collapse animates (fading via
  // .collapsed .wide), unmounts at settle, and remounts right away on expand.
  // A closed drawer retains its content with the rail phase already settled.
  const [settled, setSettled] = useState(collapsed)
  useEffect(() => {
    if (drawer || !collapsed) { setSettled(collapsed); return }
    const timer = window.setTimeout(() => { setSettled(true) }, COLLAPSE_SETTLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [collapsed, drawer])
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  // threadharbor: viewing keeps the column at its expanded width, since the
  // host row belongs to the expanded state.
  const wide = viewing || drawer || (windowsTitlebar ? !collapsed : !collapsed || !settled)
  const [scrollHandoff] = useState(createScrollHandoff)
  const sectionHookContext = useMemo<SidebarSectionHookContext>(
    () => ({ useSectionScroller: scrollHandoff.useSectionScroller }), [scrollHandoff],
  )
  // threadharbor: the browsing region is this fork's own hole (see RenderHole).
  const renderHole = renderSlot as unknown as RenderHole
  // The Windows caption menus occupy the strip to the right of these controls
  // (that is what --dsh-windows-menu-start reserves), so a right-side bubble
  // lands under their text. Below the caption is the only clear side.
  const captionTooltipSide = windowsTitlebar ? 'bottom' : 'right'
  // Freeze the content at its expanded width while it fades out (collapsed
  // && wide): the sliding column then clips it instead of reflowing it. The
  // rail layout (.collapsed styles) only applies once the fade settles.
  const lastWideWidth = useRef(width)
  if (drawer || !collapsed) lastWideWidth.current = width

  // A closed drawer returns to the static rail; only a live collapse fades it in.
  const animateRail = useRef(!collapsed)
  if (drawer || !collapsed) animateRail.current = !collapsed

  // Scrollbars in the column follow the pointer: .quietBars rebinds them away
  // whenever the pointer is outside, and its stylesheet owns the delay and
  // fade, so a pointer that returns before the fade starts sees no change.
  const column = useRef<HTMLDivElement>(null)
  const sidebarFocus = useRef<Element | null>(null)
  useModalLayer(column, drawer && !collapsed, toggleSidebar)
  useLayoutEffect(() => {
    if (!collapsed) return
    const controlled = sidebarFocus.current?.getAttribute('aria-controls')?.split(/\s+/) ?? []
    const ownsMenuFocus = controlled.some(id => document.getElementById(id)?.contains(document.activeElement))
    if (sidebarFocus.current !== document.activeElement && !ownsMenuFocus) return
    const opener = drawer
      ? column.current?.ownerDocument.querySelector<HTMLElement>('[data-sidebar-opener]')
      : column.current?.querySelector<HTMLElement>('[data-sidebar-toggle]')
    if (opener != null && !isBehindModal(opener)) focusWithoutRing(opener, { preventScroll: true })
  }, [drawer, collapsed])
  const [pointerInside, setPointerInside] = useState(false)
  // Inside is decided by the column's BOX, not by DOM containment, for every
  // pointer move that reaches the column. ui-settings renders its
  // full-viewport panel as a fixed-position DESCENDANT of this column, and the
  // column's menus and tooltips are React portals, so a pointer over them
  // fires no `pointerleave` here while their moves still bubble to it. The
  // element's own leave stays as the one signal geometry cannot give: a
  // pointer that leaves the window emits no further moves.
  const trackPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    setPointerInside(event.clientX >= rect.left && event.clientX < rect.right
      && event.clientY >= rect.top && event.clientY < rect.bottom)
  }

  const openPanel = useCallback((id: string): void => {
    const entry = officialEntry(id)
    if (entry !== undefined) trackEntryClick({ menu_name: entry, position: 'sidebar_more' })
    const panel = panels.find(candidate => candidate.id === id)
    if (panel !== undefined) selectPanel(panel.id)
  }, [panels, selectPanel, trackEntryClick])

  const darwinDesktop = isDarwinDesktop()
  // Rail resting state is a plain panel icon in this fork (it renders no
  // brand mark to rest on); expanded it is the same icon either way.
  const toggle = (
    <Tooltip label={toggleLabel} shortcutKeys={shortcut?.keys} delayMs={500} side={captionTooltipSide} portal={drawer}>
      <button
        data-sidebar-toggle
        data-modal-autofocus={drawer || undefined}
        type="button"
        className={clsx(css.iconButton, css.toggle)}
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut?.aria}
        onClick={() => { toggleSidebar() }}
      >
        {/* Rail icons render at 18 (figma rail spec); expanded keeps the glyph-native sizes. */}
        <IconPanelLeftOutlineRegular className={css.panelIcon} size={wide || windowsTitlebar ? 16 : 18} />
        {!wide && renderSlot('sidebar.toggle.badge', {})}
      </button>
    </Tooltip>
  )

  return (
    <div
      ref={column}
      data-threadharbor-sidebar=""
      data-threadharbor-shell={viewing ? '' : undefined}
      onFocusCapture={(event) => { sidebarFocus.current = event.target }}
      role={drawer ? 'dialog' : undefined}
      data-shortcut-modal={drawer ? 'sidebar' : undefined}
      aria-modal={drawer && !collapsed ? true : undefined}
      aria-label={drawer ? t('navigation.label') : undefined}
      tabIndex={drawer ? -1 : undefined}
      className={clsx(
        css.root, !wide && css.collapsed, !wide && animateRail.current && css.railIn,
        !drawer && collapsed && wide && css.fading, !pointerInside && css.quietBars,
        viewing && css.shell,
      )}
      style={{
        ...(wide ? { width: !drawer && collapsed ? lastWideWidth.current : width } : {}),
        paddingTop: headerHeight,
      }}
      data-sidebar-animating={animating || undefined}
      onPointerEnter={trackPointer}
      onPointerMove={trackPointer}
      onPointerLeave={() => { setPointerInside(false) }}
    >
      {/* threadharbor: the window controls, then the multi-host row. macOS
          keeps the toggle in the titlebar strip; elsewhere the settled rail
          centres it in its own row and the expanded host row carries it at
          its trailing end. Viewing renders the strip empty: leaving the
          remote view is the host row's own action. */}
      {!embedded && <>
        {/* macOS hiddenInset titlebar: the strip shares the row with the
            traffic lights and keeps the toggle at the sidebar's top-right. */}
        {darwinDesktop && <div className={css.topStrip} data-window-drag>{!viewing && toggle}</div>}
        {!darwinDesktop && !viewing && !wide && <div className={css.toggleRow} data-window-drag>{toggle}</div>}
        {wide && <HostRow
          t={t}
          wide={wide}
          onViewingChange={setViewing}
          trailing={!darwinDesktop && !viewing ? toggle : undefined}
        />}
      </>}

      {!embedded && !viewing && wide && openBot && <BotList open={openBot} />}

      {/* threadharbor: the scrolling region (panel rows, then the browsing
          region) and the foot are expanded-state content; the settled rail
          keeps just the expand toggle. The panel rows are not drawn for the
          embedded frame. */}
      {!viewing && wide && (
        <div className={css.scrollRegion}>
          <div
            ref={scrollHandoff.bindViewportRef}
            className={css.scrollArea}
            data-sidebar-scrollport={wide ? '' : undefined}
          >
            {!embedded && panels.length > 0 && (
              <nav className={css.panelList} aria-label={t('panels.label')}>
                {panels.filter(({ id }) => id === FIXED_PANEL_ID || !hasEntryActions || !unpinned.includes(id)).map(({ id, label }) => (
                  <PanelRow
                    key={id}
                    id={id}
                    label={label}
                    wide={wide}
                    unpinLabel={t('panels.unpin', { name: label })}
                    unpinTooltip={t('panels.unpinTooltip')}
                    canUnpin={hasEntryActions && id !== FIXED_PANEL_ID}
                    setPinned={setPinned}
                    usePanelInfo={usePanelInfo}
                    selectPanel={selectPanel}
                    trackEntryClick={trackEntryClick}
                    renderFactorySlot={renderFactorySlot}
                  />
                ))}
                {hasEntryActions && (
                  <PanelMoreMenu
                    wide={wide}
                    label={t('panels.more')}
                    entries={panels.filter(({ id }) => id !== FIXED_PANEL_ID)
                      .map(({ id, label }) => ({ id, label, pinned: !unpinned.includes(id), active: id === activePanelId }))}
                    onOpen={openPanel}
                    onPinnedChange={setPinned}
                    trackEntryClick={trackEntryClick}
                    renderSlot={renderSlot}
                  />
                )}
              </nav>
            )}
            <div className={css.regionArea}>
              {renderHole('threadharbor.sidebar.sessionTree', {
                wide,
                expandSidebar: () => { if (collapsed) toggleSidebar() },
              }, { hookContext: sectionHookContext })}
            </div>
          </div>
          <span className={css.scrollFade} aria-hidden="true" />
        </div>
      )}

      {/* Footer actions stack above Settings in both sidebar widths. */}
      {!viewing && wide && (
        <div className={css.footArea}>
          {!embedded && <div className={css.footerActions}>
            {renderSlot('sidebar.footer.action', { wide })}
          </div>}
          <div className={css.settingsArea}>
            {renderSlot('sidebar.settings', { wide })}
          </div>
        </div>
      )}
    </div>
  )
}
