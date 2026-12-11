/**
 * The settings section's body (设计文档 §8、§11.1、§11.5)。
 *
 * 中心不维护节点清单，旧登记簿的增删改随之删除（§11.5：那份 CRUD 已无对象）。
 * 设置节收成三块：
 *
 * 1. 连接（连接页，§8）：向本节点要连接信息——缺项、隧道探测、可复制的
 *    `ssh -R` 长命令、systemd / launchd 文本。数据面走 central-client.ts 的
 *    三条本机同源接口；三条接口 404 或形状不对时显示「本机插件尚未提供
 *    连接信息」并禁用复制，不崩、不伪装成「没有缺项」。
 * 2. 旧数据清理（§11.1）：升级前留下的旧主机登记还在这台机器上，告诉用户、
 *    等用户确认后才由本机插件删掉。旧键不在了整块不显示。
 * 3. 本机维护：本机 agent 的探测与结论（probes / verdict）。
 *
 * 连接页与旧数据清理共用 {@link ConnectPanelStore}（装配时注入，测试可塞
 * 假件）；旧键的读口（设置槽 + 浏览器）也由接线层装进 store 的 readLegacyKeys。
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { describeVerdict } from './verdict.ts'
import type { ProbeVerdict } from './verdict.ts'
import type { AgentDescriptor, GatewayResult } from './gateway.ts'
import type { ProbeOutcome } from './probe.ts'
import { ConnectPanel, LegacyCleanup } from './connect-panel.tsx'
import type { ConnectPanelStore, ConnectPanelStoreWriter } from './connect-panel.tsx'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NAMESPACE } from './locales.ts'
import styles from './panel.module.css'

/**
 * 去重：各 agent 下面的模型相同则不重复展示。
 *
 * 用户 2026-10-12 反馈：「各 Agent 下面的模型如果相同则去重，不要展示多个」。
 * 去重发生在 agent 粒度——同一个 preset 在目录里可能出现多次（一个 provider
 * 列在 groups 里、又在 failures 里因运行时解析失败被再列一次），列表只该有
 * 一个入口。按 presetId 去重，保留首次出现的那条：groups 先于 failures，所以
 * 留下的是 provider 那条，不是失败兜底那条。探针按 presetId 触发，重复的
 * presetId 指向同一个 agent，去掉重复不丢任何能力。
 * @param agents - 目录给出的 agent 列表，可能含重复 preset。
 * @returns 去掉重复 preset 后的列表，首次出现的顺序不变。
 */
export function dedupeAgents(agents: readonly AgentDescriptor[]): readonly AgentDescriptor[] {
  const seen = new Set<string>()
  const out: AgentDescriptor[] = []
  for (const agent of agents) {
    if (seen.has(agent.presetId)) continue
    seen.add(agent.presetId)
    out.push(agent)
  }
  return out
}

/** What one probe attempt is doing, as the row shows it. */
export type ProbeRunState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running' }
  | { readonly phase: 'done'; readonly verdict: ProbeVerdict; readonly archiveNote?: string }
  | { readonly phase: 'error'; readonly message: string }

/** The agent list, as the page's context reports it. */
export type AgentListPort = {
  /** A snapshot for the first paint; taken once at mount. */
  current(): readonly AgentDescriptor[]
  /** Ask the host's model catalog again; resolves with the fresh list. */
  reload(): Promise<GatewayResult<readonly AgentDescriptor[]>>
}

/** One probe run against one preset, as the panel triggers it. */
export type ProbeStarter = (presetId: string) => Promise<ProbeOutcome>

/** The `t` seat, as the framework synthesizes it for this plugin's namespace. */
export type PanelT = PropsLocale<typeof NAMESPACE>['t']

/**
 * What the panel reads from the page wiring, without the framework shares.
 * 连接页与旧数据清理的口由 connect-panel 的 store 提供（装配时注入）；
 * `agents` / `probe` 是本机 agent 区的接线（旧实现同一套）。
 */
export type AgentPanelBusinessProps = {
  /** 连接页 + 旧数据清理共用的 store（装配时注入，测试可塞假件）。 */
  readonly connect: ConnectPanelStoreWriter
  /** The agent list, owned by the wiring so the panel has no setup to do. */
  readonly agents: AgentListPort
  /** The probe, owned by the wiring. */
  readonly probe: ProbeStarter
  /** Said instead of an empty list, so "none listed" never reads as "none configured". */
  readonly agentsNote?: string | undefined
}

/**
 * What AgentPanel receives: the wiring's face plus the framework's `t` seat.
 * The seat exists because the settings-section registration declares
 * `locale: NAMESPACE` (client/index.ts) — a component that renders copy but
 * has no `t` would silently ship hardcoded text instead.
 */
export type AgentPanelProps = PropsLocale<typeof NAMESPACE> & AgentPanelBusinessProps

/**
 * Drive one probe and report each phase.
 * @param probe - the wired probe, one preset per call.
 * @param presetId - the agent to ask.
 * @param onPhase - called with the running state and then the outcome.
 * @returns when the probe settled.
 */
export async function runProbe(probe: ProbeStarter, presetId: string, onPhase: (state: ProbeRunState) => void): Promise<void> {
  onPhase({ phase: 'running' })
  try {
    const outcome = await probe(presetId)
    onPhase({
      phase: 'done',
      verdict: outcome.verdict,
      ...(outcome.archiveNote === undefined ? {} : { archiveNote: outcome.archiveNote }),
    })
  } catch (error: unknown) {
    // The wired probe promises not to throw; a wiring that breaks its promise
    // must not take the panel with it.
    onPhase({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * One agent's row: name, the probe button, the verdict.
 *
 * The verdict is the row's payload, so it leads: a colored state word and the
 * measured number, with the advice one click away instead of printed under
 * everything. @param props - the agent, the current probe state, and the handler.
 * @returns the row.
 */
export function AgentRow(props: {
  readonly presetId: string
  readonly label: string
  readonly verdict?: ProbeRunState | undefined
  readonly onProbe: (presetId: string) => void
  /** The locale seat, threaded from the panel. */
  readonly t: PanelT
}): ReactNode {
  const { presetId, label, verdict } = props
  return (
    <div data-agent={presetId} className={styles.agentRow}>
      <div className={styles.agentHead}>
        <strong data-agent-name="" className={styles.agentName}>{label}</strong>
        <span className={styles.agentId}>{presetId}</span>
        <span className={styles.spacer} />
        <button
          type="button"
          data-action="probe"
          className={styles.action}
          onClick={() => { props.onProbe(presetId) }}
        >{props.t('panel.button.probe')}</button>
      </div>
      <VerdictLine state={verdict} t={props.t} />
    </div>
  )
}

/** The verdict line under one row: state word first, evidence second, advice folded away. */
function VerdictLine(props: {
  readonly state?: ProbeRunState | undefined
  readonly t: PanelT
}): ReactNode {
  const { state } = props
  if (state?.phase === 'running') {
    return <p data-probe-state="running" className={styles.stateLine}>{props.t('panel.probe.running')}</p>
  }
  if (state?.phase === 'error') {
    return <p data-probe-state="error" className={styles.stateBad}>{props.t('panel.probe.error', { message: state.message })}</p>
  }
  if (state?.phase === 'done') {
    const display = describeVerdict(state.verdict, props.t)
    return (
      <div data-probe-state={display.tone} className={styles.verdictLine} data-verdict-tone={display.tone}>
        <span data-verdict-word="" className={styles.verdictWord} data-verdict-tone={display.tone}>{display.headline}</span>
        <span data-verdict-detail="" className={styles.verdictDetail}>{display.detail}</span>
        <details className={styles.verdictMore}>
          <summary className={styles.summary}>{props.t('panel.verdict.advice')}</summary>
          <p className={styles.verdictAdvice}>{display.advice}</p>
          {state.archiveNote === undefined ? undefined : <p data-archive-note="" className={styles.verdictAdvice}>{state.archiveNote}</p>}
        </details>
      </div>
    )
  }
  return <p data-probe-state="idle" className={styles.stateLine}>{props.t('panel.probe.idle')}</p>
}

/**
 * The panel body: 连接页 + 旧数据清理 + 本机 agent 的探测与结论。
 *
 * 中心不维护节点清单（§11.5）：旧登记簿的列表/详情/增删改、可达性检查都不再
 * 渲染；配对入口由 pairing-panel 单独注册，不在这里。连接页与旧数据清理走
 * 注入的 store，本机 agent 区与旧实现同一套接线。
 * @param props - the injected face.
 * @returns the panel.
 */
export function AgentPanel(props: AgentPanelProps): ReactNode {
  const [agents, setAgents] = useState<readonly AgentDescriptor[]>(() => props.agents.current())
  const [load, setLoad] = useState<LoadPhase>(
    () => props.agents.current().length > 0 ? { stage: 'loaded' } : { stage: 'pristine' },
  )
  const [probes, setProbes] = useState<ReadonlyMap<string, ProbeRunState>>(new Map())
  // 旧数据清理节：还留着哪些旧键。删完后 reload 重读。
  const [legacyRevision, setLegacyRevision] = useState(0)
  const [legacyKeys, setLegacyKeys] = useState<readonly string[] | undefined>(undefined)
  useEffect(() => {
    let cancelled = false
    void props.connect.legacyKeys().then((next: readonly string[]) => {
      if (!cancelled) setLegacyKeys(next)
    })
    return () => { cancelled = true }
  }, [props.connect, legacyRevision])

  // A fresh mount reads the catalog once instead of waiting for a click: the
  // agent section must not open on "没有列出任何 acp agent" for a host that is
  // serving one, purely because nobody had pressed 刷新 yet.
  useEffect(() => {
    // Runs once per mount: reloading on every phase change would cancel the
    // very read the phase change belongs to (the effect's own setLoad
    // re-triggers it), which is exactly how the frozen spinner used to be.
    let cancelled = false
    setLoad(previous => previous.stage === 'loaded' ? previous : { stage: 'loading' })
    void props.agents.reload().then(result => {
      if (cancelled) return
      if (result.ok) {
        setAgents(result.value)
        setLoad({ stage: 'loaded' })
      } else {
        setLoad({ stage: 'failed', message: result.error.message })
      }
    })
    return () => { cancelled = true }
  }, [props.agents])

  const startProbe = (presetId: string): void => {
    void runProbe(props.probe, presetId, state => {
      setProbes(previous => new Map(previous).set(presetId, state))
    })
  }
  const refreshAgents = (): void => {
    setLoad({ stage: 'loading' })
    void props.agents.reload().then(result => {
      if (result.ok) {
        setAgents(result.value)
        setLoad({ stage: 'loaded' })
      } else {
        setLoad({ stage: 'failed', message: result.error.message })
      }
    })
  }
  // 旧数据清理：删完后重读一遍（设置槽侧立刻少一项），并让清理节重渲染。
  const onLegacyCleaned = (): void => {
    setLegacyRevision(revision => revision + 1)
  }

  return (
    <div data-threadharbor-panel="" className={styles.root}>
      <div data-panel-page="connect">
        {/* 连接页（§8）：缺项、隧道探测、可复制命令、systemd/launchd。
            三条本机同源接口缺省时显示「本机插件尚未提供连接信息」并禁用。 */}
        <ConnectPanel store={props.connect} t={props.t} />
        {/* 旧数据清理（§11.1）：旧键还在才显示，确认后删，删完刷新。 */}
        {legacyKeys === undefined
          ? null
          : (
              <LegacyCleanup
                keys={legacyKeys}
                cleanup={() => props.connect.legacyCleanup()}
                onCleaned={onLegacyCleaned}
                t={props.t}
              />
            )}
        {/* 本机维护：本机 agent 的探测与结论。 */}
        <div data-agent-section="" className={styles.agentSection}>
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>{props.t('panel.title.selfAgents')}</h3>
            <span className={styles.spacer} />
            <button type="button" data-action="refresh-agents" className={styles.action} onClick={refreshAgents}>{props.t('panel.button.refresh')}</button>
          </div>
          {load.stage === 'loading'
            ? <p data-agents-loading="" className={styles.stateLine}>{props.t('panel.agents.loading')}</p>
            : load.stage === 'failed'
              ? <p data-agents-failed="" className={styles.stateBad}>{props.t('panel.agents.failed', { message: load.message })}</p>
              : agents.length === 0
                ? (
                    <p data-agents-empty="" className={styles.stateLine}>
                      {props.agentsNote ?? props.t('panel.agents.empty')}
                    </p>
                  )
                : (
                    <div data-agent-list="" className={styles.agentList}>
                      {dedupeAgents(agents).map(agent => (
                        <AgentRow
                          key={agent.presetId}
                          presetId={agent.presetId}
                          label={agent.label}
                          verdict={probes.get(agent.presetId)}
                          onProbe={startProbe}
                          t={props.t}
                        />
                      ))}
                    </div>
                  )}
          <details data-self-heal-note="" className={styles.noteDetails}>
            <summary className={styles.summary}>{props.t('panel.title.connectionCare')}</summary>
            <p className={styles.note}>
              {props.t('panel.notes.selfHeal')}
            </p>
          </details>
        </div>
      </div>
    </div>
  )
}

/**
 * Whether the agent list has been read from the host at least once.
 *
 * The first snapshot is always empty — the port fetches nothing until asked —
 * so "empty" and "not read yet" are different states, and showing the empty
 * note for the second is how this panel used to open on a false alarm.
 */
type LoadPhase =
  | { readonly stage: 'pristine' }
  | { readonly stage: 'loading' }
  | { readonly stage: 'loaded' }
  | { readonly stage: 'failed'; readonly message: string }
