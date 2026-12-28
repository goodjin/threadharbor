import { publishBots } from './botSessions.ts'
import { useEffect, useState, useRef } from 'react'
import type { FormEvent } from 'react'
import css from './BotList.module.css'

type Task = { id: string; sid: string | null; state: string; title: string; result: string }
type Feishu = { appId: string; brand: string; sender: string; chat: string }
type Bot = {
  id: string
  sid: string
  name: string
  duty: string
  keep: number
  budget: number
  peers: number
  paused: number
  scope: string[] | null
  feishu?: Feishu | null
  tasks: Task[]
  channel?: string
  error?: string
}
type Snapshot = {
  bots: Bot[]
  spaces: { id: string; title: string; path: string }[]
  defaultSpaceId?: string | null
  feishuAvailable?: boolean
  error?: string
}
/** DSH 的默认工作区在界面里显示为「默认工作区」。 */
const spaceTitle = (w: { title: string; path: string }): string =>
  w.title === 'default-workspace' ? '默认工作区' : w.title || w.path
const endpoint = '/dsh-bot/manage'

/** 与服务端一致：404 表示 Bot 插件没装，其余错误在栏目里提示并继续重试。 */
async function request(input?: unknown): Promise<Snapshot> {
  const result = await fetch(endpoint, {
    cache: 'no-store',
    ...(input
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
      : {}),
  })
  if (!result.ok)
    throw new Error(result.status === 404 ? '未安装 Bot 服务' : `Bot 服务异常 (${result.status})`)
  const body = (await result.json()) as Snapshot
  if (!Array.isArray(body.bots)) throw new Error(body.error || 'Bot 服务不可用')
  return body
}

function BotGlyph({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 5.2V3.1" />
      <circle cx="10" cy="2.4" r="0.9" fill="currentColor" stroke="none" />
      <rect x="3.2" y="5.2" width="13.6" height="11.2" rx="3.4" />
      <circle cx="7.4" cy="10.6" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="12.6" cy="10.6" r="1.05" fill="currentColor" stroke="none" />
      <path d="M7.6 13.6h4.8" />
    </svg>
  )
}

function ChevronGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PlusGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  )
}

function MoreGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="12.5" cy="8" r="1.2" />
    </svg>
  )
}

function CloseGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  )
}

function channelState(status: string): 'online' | 'pending' | 'error' {
  if (status.includes('在线')) return 'online'
  if (status.includes('异常')) return 'error'
  return 'pending'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function BotList({ open }: { open: (id: string) => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(true)
  const [selected, setSelected] = useState('')
  const [edit, setEdit] = useState<Bot | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [feishuOn, setFeishuOn] = useState(false)
  const [feishuExpanded, setFeishuExpanded] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const data = await request()
        if (!disposed) {
          setSnapshot(data)
          setError(data.error ?? '')
        }
      } catch (e) {
        if (!disposed) setError(errorText(e))
      }
      if (!disposed)
        timer = setTimeout(() => {
          void read()
        }, 5000)
    }
    void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [])
  useEffect(() => {
    publishBots(snapshot?.bots.map((b) => b.sid) ?? [])
  }, [snapshot])
  useEffect(() => () => publishBots([]), [])
  const [generation, reset] = useState(0)
  // 插件没装（404）时不占位置；其余错误保留栏目并提示，后台继续重试。
  if (!snapshot && error === '未安装 Bot 服务') return null
  const bridgeReady = snapshot?.feishuAvailable !== false

  function show(b: Bot | null) {
    reset((v) => v + 1)
    setFormError('')
    setSaving(false)
    setFeishuOn(!!b?.feishu)
    setFeishuExpanded(!!b?.feishu)
    setEdit(b)
    dialog.current?.showModal()
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (saving) return
    const data = new FormData(e.currentTarget)
    const feishu = data.has('feishuEnabled')
      ? {
          appId: String(data.get('feishuAppId') ?? '').trim(),
          appSecret: String(data.get('feishuSecret') ?? '').trim(),
          brand: String(data.get('feishuBrand') ?? 'feishu'),
          sender: String(data.get('feishuSender') ?? '').trim(),
          chat: String(data.get('feishuChat') ?? '').trim(),
        }
      : null
    const input = {
      action: edit ? 'edit' : 'create',
      id: edit?.id,
      name: String(data.get('name') ?? ''),
      duty: String(data.get('duty') ?? ''),
      peers: Number(data.has('peers')),
      paused: Number(data.has('paused')),
      keep: Number(data.get('keep')),
      budget: Number(data.get('budget')),
      scope: data.has('all') ? null : data.getAll('space'),
      feishu,
    }
    setSaving(true)
    setFormError('')
    void request(input)
      .then((s) => {
        setSnapshot(s)
        if (s.error) {
          setFormError(s.error)
          if (!edit) {
            const created = s.bots.find((x) => x.name === input.name.trim())
            if (created) setEdit(created)
          }
          return
        }
        dialog.current?.close()
        const b = s.bots.find((x) => x.name === input.name.trim())
        if (!edit && b) open(b.sid)
      })
      .catch((err: unknown) => setFormError(errorText(err)))
      .finally(() => setSaving(false))
  }

  return (
    <section className={css.root} aria-label="Bot">
      <div className={css.box} data-open={expanded}>
        <div className={css.header}>
          <button
            type="button"
            className={css.headerMain}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <span className={css.headerIcon}>
              <BotGlyph />
            </span>
            <span className={css.headerName}>Bot</span>
            <span className={css.chevron} data-open={expanded}>
              <ChevronGlyph />
            </span>
          </button>
          <button
            type="button"
            className={css.addButton}
            title="创建 Bot"
            aria-label="创建 Bot"
            onClick={() => show(null)}
          >
            <PlusGlyph />
          </button>
        </div>
        {error && (
          <p className={css.alert} role="alert">
            Bot 加载失败，正在重试：{error}
          </p>
        )}
        {snapshot && expanded && snapshot.bots.length > 0 && (
          <div className={css.list} role="list">
            {snapshot.bots.map((b) => {
              const tasks = b.tasks.filter((t) => t.state !== '已归档')
              const openTasks = selected === b.id
              return (
                <div key={b.id} className={css.botItem} role="listitem">
                  <div className={css.botRow} data-open={openTasks || undefined}>
                    <button
                      type="button"
                      className={css.botMain}
                      title={b.error || b.duty || b.name}
                      onClick={() => open(b.sid)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        show(b)
                      }}
                    >
                      <span className={css.botGlyph}>
                        <BotGlyph size={16} />
                      </span>
                      <span className={css.botName}>{b.name}</span>
                      {b.paused ? <span className={css.tag}>已暂停</span> : null}
                      {b.channel ? (
                        <span
                          className={css.channelDot}
                          data-state={channelState(b.channel)}
                          title={b.channel}
                          aria-label={b.channel}
                        />
                      ) : null}
                      {b.error ? (
                        <span className={css.warn} title={b.error} aria-label={b.error}>
                          !
                        </span>
                      ) : null}
                    </button>
                    {tasks.length > 0 && (
                      <button
                        type="button"
                        className={css.countButton}
                        title="当前任务"
                        aria-expanded={openTasks}
                        onClick={() => setSelected(openTasks ? '' : b.id)}
                      >
                        {tasks.length}
                      </button>
                    )}
                    <button
                      type="button"
                      className={css.moreButton}
                      title="管理 Bot"
                      aria-label={`管理 ${b.name}`}
                      onClick={() => show(b)}
                    >
                      <MoreGlyph />
                    </button>
                  </div>
                  {openTasks && tasks.length > 0 && (
                    <div className={css.taskList}>
                      {tasks.map((t) => (
                        <button
                          className={css.taskRow}
                          type="button"
                          key={t.id}
                          disabled={!t.sid}
                          onClick={() => t.sid && open(t.sid)}
                          title={t.title}
                        >
                          <span className={css.taskState}>{t.state}</span>
                          <span className={css.taskTitle}>{t.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      <dialog
        ref={dialog}
        className={css.dialog}
        aria-label={edit ? '编辑 Bot' : '创建 Bot'}
        onClose={() => {
          setFormError('')
          setSaving(false)
        }}
      >
        <form key={generation} className={css.form} onSubmit={submit}>
          <header className={css.dialogHeader}>
            <div className={css.heading}>
              <h2 className={css.dialogTitle}>{edit ? '编辑 Bot' : '创建 Bot'}</h2>
              <p className={css.dialogSubtitle}>
                {edit ? '修改名称、职责、权限与飞书应用' : '创建一个长期运行的独立助理'}
              </p>
            </div>
            <button
              type="button"
              className={css.closeButton}
              aria-label="关闭"
              title="关闭"
              onClick={() => dialog.current?.close()}
            >
              <CloseGlyph />
            </button>
          </header>
          <div className={css.dialogBody}>
            <label className={css.field}>
              <span className={css.fieldLabel}>名称</span>
              <input
                className={css.input}
                required
                name="name"
                maxLength={40}
                defaultValue={edit?.name}
                placeholder="例如：小智"
                autoComplete="off"
                autoFocus
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>身份与职责</span>
              <textarea
                className={css.textarea}
                name="duty"
                maxLength={4000}
                rows={3}
                defaultValue={edit?.duty}
                placeholder="例如：负责管理所有工作区的开发任务。也可以创建后通过对话告诉它。"
              />
            </label>

            <div className={css.group}>
              <span className={css.groupTitle}>协作与运行</span>
              <label className={css.check}>
                <input type="checkbox" name="peers" defaultChecked={edit ? !!edit.peers : true} />
                <span>接受其他 Bot 协作</span>
              </label>
              <label className={css.check}>
                <input type="checkbox" name="paused" defaultChecked={!!edit?.paused} />
                <span>暂停后台消息和管理工具</span>
              </label>
            </div>

            <details className={css.section}>
              <summary className={css.summary}>
                <span>工作区与上下文</span>
                <span className={css.summaryHint}>
                  {edit === null || edit.scope === null
                    ? '所有本机工作区'
                    : edit.scope.length === 0
                      ? '默认工作区'
                      : `指定 ${edit.scope.length} 个`}
                </span>
              </summary>
              <div className={css.sectionBody}>
                <label className={css.check}>
                  <input type="checkbox" name="all" defaultChecked={!edit?.scope} />
                  <span>所有本机工作区（取消后仅限下方勾选项；一个都不勾时用默认工作区）</span>
                </label>
                {snapshot && snapshot.spaces.length > 0 && (
                  <div className={css.spaceList}>
                    {snapshot.spaces.map((w) => (
                      <label key={w.id} className={css.check}>
                        <input
                          type="checkbox"
                          name="space"
                          value={w.id}
                          defaultChecked={!!edit?.scope?.includes(w.id)}
                        />
                        <span className={css.spaceName} title={w.path}>
                          {spaceTitle(w)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                <p className={css.hint}>
                  没有勾选任何工作区时，会自动使用「默认工作区」；派发任务没有指定工作区时也用它。
                </p>
                <div className={css.twoCols}>
                  <label className={css.field}>
                    <span className={css.fieldLabel}>最近保留轮数</span>
                    <input
                      className={css.input}
                      name="keep"
                      type="number"
                      required
                      min={1}
                      max={200}
                      defaultValue={edit?.keep ?? 20}
                    />
                  </label>
                  <label className={css.field}>
                    <span className={css.fieldLabel}>压缩阈值（估算 Token）</span>
                    <input
                      className={css.input}
                      name="budget"
                      type="number"
                      required
                      min={2000}
                      max={2000000}
                      defaultValue={edit?.budget ?? 76000}
                    />
                  </label>
                </div>
              </div>
            </details>

            <details className={css.section} open={feishuExpanded}>
              <summary className={css.summary}>
                <span>飞书应用</span>
                <span className={css.summaryHint}>
                  {edit?.feishu ? (edit.channel ? `已配置 · ${edit.channel}` : '已配置') : '未配置'}
                </span>
              </summary>
              <div className={css.sectionBody}>
                {!bridgeReady && (
                  <p className={css.note}>
                    飞书服务尚未就绪。请确认已安装并启用飞书桥插件，并重启桌面版后再配置飞书应用。
                  </p>
                )}
                <label className={css.check}>
                  <input
                    type="checkbox"
                    name="feishuEnabled"
                    checked={feishuOn}
                    onChange={(e) => setFeishuOn(e.target.checked)}
                  />
                  <span>启用飞书接入（每个 Bot 使用独立的飞书应用）</span>
                </label>
                {feishuOn && (
                  <>
                    <div className={css.twoCols}>
                      <label className={css.field}>
                        <span className={css.fieldLabel}>App ID</span>
                        <input
                          className={css.input}
                          name="feishuAppId"
                          defaultValue={edit?.feishu?.appId}
                          placeholder="cli_xxxxxxxxxxxxxxxx"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </label>
                      <label className={css.field}>
                        <span className={css.fieldLabel}>应用区域</span>
                        <select
                          className={css.input}
                          name="feishuBrand"
                          defaultValue={edit?.feishu?.brand ?? 'feishu'}
                        >
                          <option value="feishu">飞书（中国）</option>
                          <option value="lark">Lark（国际）</option>
                        </select>
                      </label>
                    </div>
                    <label className={css.field}>
                      <span className={css.fieldLabel}>App Secret</span>
                      <input
                        className={css.input}
                        type="password"
                        name="feishuSecret"
                        placeholder={
                          edit?.feishu
                            ? '已保存，留空表示不修改'
                            : '输入 App Secret；本机已有的应用可留空沿用'
                        }
                        autoComplete="new-password"
                      />
                    </label>
                    <label className={css.field}>
                      <span className={css.fieldLabel}>允许的用户 Open ID</span>
                      <input
                        className={css.input}
                        name="feishuSender"
                        defaultValue={edit?.feishu?.sender}
                        placeholder="ou_xxxxxxxxxxxxxxxx"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    <label className={css.field}>
                      <span className={css.fieldLabel}>私聊 Chat ID（可选）</span>
                      <input
                        className={css.input}
                        name="feishuChat"
                        defaultValue={edit?.feishu?.chat}
                        placeholder="留空则在首次私聊时自动记录"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    <p className={css.hint}>
                      只接收绑定用户的私聊文本。App Secret 交给飞书 CLI 保存，不会显示在这里，也不会写进 Bot
                      数据库；本机飞书 CLI 里已有的应用可留空 Secret 直接沿用原配置。
                    </p>
                  </>
                )}
              </div>
            </details>

            {edit && (
              <details className={css.section}>
                <summary className={css.summary}>
                  <span>任务记录</span>
                  <span className={css.summaryHint}>{edit.tasks.length}</span>
                </summary>
                <div className={css.sectionBody}>
                  {edit.tasks.length === 0 ? (
                    <p className={css.note}>还没有任务记录。</p>
                  ) : (
                    edit.tasks.map((t) => (
                      <div key={t.id} className={css.record}>
                        <div className={css.recordHead}>
                          <span className={css.recordState}>{t.state}</span>
                          <span className={css.recordTitle}>{t.title}</span>
                        </div>
                        {t.result ? <p className={css.recordBody}>{t.result}</p> : null}
                      </div>
                    ))
                  )}
                </div>
              </details>
            )}

            {formError && (
              <p className={css.formError} role="alert">
                {formError}
              </p>
            )}
          </div>
          <footer className={css.dialogFooter}>
            <button type="button" className={css.button} onClick={() => dialog.current?.close()}>
              取消
            </button>
            <button type="submit" className={css.primaryButton} disabled={saving}>
              {saving ? '保存中…' : edit ? '保存修改' : '创建 Bot'}
            </button>
          </footer>
        </form>
      </dialog>
    </section>
  )
}
