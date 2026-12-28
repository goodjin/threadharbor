import { publishBots } from './botSessions.ts'
import { useEffect, useState, useRef } from 'react'
import css from './BotList.module.css'

type Task = { id: string; sid: string | null; state: string; title: string; result: string }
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
  tasks: Task[]
  channel?: string
  error?: string
}
type Snapshot = { bots: Bot[]; spaces: { id: string; title: string; path: string }[] }
const endpoint = '/dsh-bot/manage'
async function request(input?: unknown): Promise<Snapshot> {
  const result = await fetch(endpoint, {
    cache: 'no-store',
    ...(input
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
      : {}),
  })
  if (!result.ok)
    throw new Error(result.status === 404 ? '未安装 Bot 服务' : `Bot 服务异常 (${result.status})`)
  const body = (await result.json()) as Snapshot & { error?: string }
  if (body.error || !Array.isArray(body.bots)) throw new Error(body.error || 'Bot 服务不可用')
  return body
}
export function BotList({ open }: { open: (id: string) => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(true)
  const [selected, setSelected] = useState('')
  const [edit, setEdit] = useState<Bot | null>(null)
  const [saving, setSaving] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let disposed = false,
      timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const data = await request()
        if (!disposed) {
          setSnapshot(data)
          setError('')
        }
      } catch (e) {
        if (!disposed) setError(String(e))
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
  if (!snapshot) {
    if (!error || error === 'Error: 未安装 Bot 服务') return null
    return <section className={css.root} aria-label="Bot"><small role="alert">Bot 加载失败，正在重试：{error}</small></section>
  }
  function show(b: Bot | null) {
    reset((v) => v + 1)
    setEdit(b)
    dialog.current?.showModal()
  }
  return (
    <section className={css.root} aria-label="Bot">
      <div className={css.row}>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '▾' : '▸'}　Bot
        </button>
        <button type="button" title="创建 Bot" onClick={() => show(null)}>
          ＋
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
      {expanded &&
        snapshot.bots.map((b) => {
          const tasks = b.tasks.filter((t) => t.state !== '已归档')
          return (
            <div key={b.id}>
              <div
                className={css.row}
                onContextMenu={(e) => {
                  e.preventDefault()
                  show(b)
                }}
              >
                <button type="button" title={b.error || b.duty || b.name} onClick={() => open(b.sid)}>
                  🤖　{b.name} {b.paused ? '暂停' : ''} {b.channel} {b.error ? '⚠' : ''}
                </button>
                {tasks.length > 0 && (
                  <button
                    type="button"
                    title="当前任务"
                    onClick={() => setSelected(selected === b.id ? '' : b.id)}
                  >
                    {tasks.length}
                  </button>
                )}
                <button type="button" title="身份、权限与任务" onClick={() => show(b)}>
                  ···
                </button>
              </div>
              {selected === b.id &&
                tasks.map((t) => (
                  <button
                    className={css.task}
                    type="button"
                    key={t.id}
                    disabled={!t.sid}
                    onClick={() => t.sid && open(t.sid)}
                    title={t.title}
                  >
                    {t.state} · {t.title}
                  </button>
                ))}
            </div>
          )
        })}
      <dialog ref={dialog} className={css.dialog}>
        <form
          key={generation}
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            setSaving(true)
            const input = {
              action: edit ? 'edit' : 'create',
              id: edit?.id,
              name: data.get('name'),
              duty: data.get('duty'),
              peers: Number(data.has('peers')),
              paused: Number(data.has('paused')),
              keep: Number(data.get('keep')),
              budget: Number(data.get('budget')),
              scope: data.has('all') ? null : data.getAll('space'),
            }
            void request(input)
              .then((s) => {
                setSnapshot(s)
                dialog.current?.close()
                const b = s.bots.find((x) => x.name === String(input.name).trim())
                if (!edit && b) open(b.sid)
              })
              .catch((e) => window.alert(String(e)))
              .finally(() => setSaving(false))
          }}
        >
          <small>{edit?.id}</small>
          <strong>{edit ? '管理 Bot' : '创建 Bot'}</strong>
          <label>
            名称
            <input required name="name" maxLength={40} defaultValue={edit?.name} />
          </label>
          <label>
            身份和职责
            <textarea
              name="duty"
              maxLength={4000}
              rows={4}
              defaultValue={edit?.duty}
              placeholder="也可以创建后通过对话告诉它"
            />
          </label>
          <label>
            <input type="checkbox" name="peers" defaultChecked={edit ? !!edit.peers : true} /> 接受其他 Bot
            协作
          </label>
          <label>
            <input type="checkbox" name="paused" defaultChecked={!!edit?.paused} /> 暂停后台消息和管理工具
          </label>
          <details>
            <summary>工作区及上下文</summary>
            <label>
              <input type="checkbox" name="all" defaultChecked={!edit?.scope} />{' '}
              所有本机工作区（取消后仅限勾选项）
            </label>
            {snapshot.spaces.map((w) => (
              <label key={w.id}>
                <input
                  type="checkbox"
                  name="space"
                  value={w.id}
                  defaultChecked={!!edit?.scope?.includes(w.id)}
                />{' '}
                {w.title || w.path}
              </label>
            ))}
            <label>
              最近保留轮数
              <input name="keep" type="number" required min={1} max={200} defaultValue={edit?.keep ?? 20} />
            </label>
            <label>
              压缩阈值（估算 token）
              <input
                name="budget"
                type="number"
                required
                min={2000}
                max={2000000}
                defaultValue={edit?.budget ?? 76000}
              />
            </label>
          </details>
          {edit && (
            <details>
              <summary>任务记录 · {edit.tasks.length}</summary>
              {edit.tasks.map((t) => (
                <p key={t.id}>
                  {t.state} · {t.title}
                  <br />
                  {t.result}
                </p>
              ))}
            </details>
          )}
          {edit?.error && <small>{edit.error}</small>}
          <div className={css.row}>
            <button type="button" onClick={() => dialog.current?.close()}>
              取消
            </button>
            <button disabled={saving} type="submit">
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  )
}
