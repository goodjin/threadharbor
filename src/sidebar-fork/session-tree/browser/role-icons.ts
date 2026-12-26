/**
 * Role-name → icon mapping for the sidebar session tree (design §4.7 v9).
 *
 * Each session row shows ONE role icon that replaces both the expand arrow
 * and the state dot: the glyph is the session's role, the icon itself is the
 * expand button when the row owns Router children, and an active (running)
 * session animates the icon (breathing body + a rotating arc, CSS-only).
 *
 * Role names in real data carry suffixes ("执行者：全链启动＋基线测量",
 * "前端程序员(首派，无产出失败)", "调研员·取证复跑", "后端服务·agent-45" …),
 * so matching first strips everything from the first separator
 * (`：:` / `(`（ / `·` / whitespace), then applies exact base-name rules
 * followed by keyword contains-matching; unmatched names fall back to keyword contains-matching, and
 * finally the default preset icon.
 */

import * as React from 'react'
import {
  IconAgentPresetOutlineRegular, IconArchiveOutlineRegular,
  IconBrowseOutlineRegular, IconCodeOutlineRegular,
  IconCompareSplitOutlineRegular, IconDataOutlineRegular, IconEyeOutlineRegular,
  IconGaugeOutlineRegular, IconInspectOutlineRegular,
  IconLayersOutlineRegular, IconLinkOutlineRegular,
  IconSearchOutlineRegular, IconShieldOutlineRegular, IconSlidersTwoOutlineRegular,
  IconSparkleRegular, IconTerminalOutlineRegular, IconUploadOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

/** The `data-role-icon` value carried on every session row. */
export type RoleIconId =
  | 'supervisor' | 'coder' | 'reviewer' | 'finder' | 'research' | 'architect'
  | 'executor' | 'defect' | 'doc' | 'deploy' | 'security' | 'perf'
  | 'model' | 'contract' | 'browser' | 'design' | 'cleanup'
  | 'default'
/** One mapping entry: icon glyph + the `data-role-icon` id (testable). */
export interface RoleIcon {
  readonly id: RoleIconId
  /** The icon component to render (already bound to the mapped glyph). */
  readonly element: () => React.ReactElement
}

/** The default (unrecognized role) icon — a neutral agent preset. */
export const DEFAULT_ROLE_ICON: RoleIcon = { id: 'default', element: () => React.createElement(IconAgentPresetOutlineRegular) }

/**
 * Base-name separators: everything from the first of these onward is suffix.
 * `｜` (full-width bar) and `-` are intentionally NOT separators because real
 * roles contain them inside the base name ("缺陷定位与修复·GLM-5.3" is one
 * concept; hyphenated ids like "后端服务·agent-45" are handled by `·`).
 */
const SEPARATORS = /[：:(（·\s]/

/** Keyword fallback rules, checked in order against the raw role name. */
const KEYWORD_RULES: ReadonlyArray<{ match: RegExp; id: RoleIconId }> = [
  { match: /代码审查|评审|复核|审核/, id: 'reviewer' },
  { match: /找茬/, id: 'finder' },
  { match: /调研|解说/, id: 'research' },
  { match: /架构|拆解|规格草案|方案/, id: 'architect' },
  { match: /测试/, id: 'coder' },
  { match: /缺陷/, id: 'defect' },
  { match: /文档|归档|巡检|发布说明|写作编辑/, id: 'doc' },
  { match: /部署|运维|发布变更/, id: 'deploy' },
  { match: /安全|检查员/, id: 'security' },
  { match: /性能|观测/, id: 'perf' },
  { match: /算法|模型/, id: 'model' },
  { match: /契约/, id: 'contract' },
  { match: /浏览器/, id: 'browser' },
  { match: /设计/, id: 'design' },
  { match: /清理|升级|就绪检查|未审工作|依赖/, id: 'cleanup' },
  { match: /程序员|前端|后端|固件|桌面端|手机|眼镜|web|全栈|开发/, id: 'coder' },
  { match: /执行者|同步/, id: 'executor' },
  { match: /主管|根会话|组织者/, id: 'supervisor' },
]

/** Exact base-name rules (checked before keyword fallback). */
const NAME_RULES: ReadonlyArray<{ match: (base: string) => boolean; id: RoleIconId }> = [
  { match: b => b === '执行者' || b === '任务处理', id: 'executor' },
  { match: b => b === '测试工程师' || b === '测试', id: 'coder' },
  { match: b => b === '代码评审员' || b === '评审员', id: 'reviewer' },
  { match: b => b === '找茬员', id: 'finder' },
  { match: b => b === '调研员' || b === '代码库解说员', id: 'research' },
  { match: b => b === '架构设计工程师' || b === '任务拆解工程师' || b === '需求与PRD工程师' || b === '规格草案撰写员', id: 'architect' },
  { match: b => b === '交互设计师' || b === '可视设计系统设计师', id: 'design' },
  { match: b => b === '缺陷定位员' || b === '缺陷修复', id: 'defect' },
  { match: b => b === '文档资料归档工程师' || b === '文档巡检员' || b === '产品写作编辑' || b === '发布说明撰写员' || b === '归档', id: 'doc' },
  { match: b => b === '部署运维工程师' || b === '部署变更播报员', id: 'deploy' },
  { match: b => b === '安全' || b === '安全检查员' || b === '内容安全审查员' || b === '环境约束审查员', id: 'security' },
  { match: b => b === '性能' || b === '数据与观测', id: 'perf' },
  { match: b => b === '算法与模型', id: 'model' },
  { match: b => b === '接口契约', id: 'contract' },
  { match: b => b === '浏览器操作员', id: 'browser' },
  { match: b => b === '工作区清理员' || b === '未审工作巡检员' || b === '依赖升级专员' || b === '发布就绪检查员', id: 'cleanup' },
  { match: b => b === '主管' || b === '任务主管' || b === '根会话' || b === '组织者', id: 'supervisor' },
  { match: b => b === 'Codex 实施工程师' || b === '功能开发' || b === '技术任务', id: 'executor' },
  { match: b => b.startsWith('MR审核') || b === 'MR审核' || b.startsWith('PR审查') || b === 'PR审查员' || b === 'PRD审核员' || b === '变更复核员' || b === 'Codex 代码审查员', id: 'reviewer' },
]

/** Base-name → icon rules for the concrete coder / executor roles. */
function supervisorIcon(): RoleIcon { return { id: 'supervisor', element: () => React.createElement(IconUsersOutlineRegular) } }
function coderIcon(): RoleIcon { return { id: 'coder', element: () => React.createElement(IconCodeOutlineRegular) } }
function executorIcon(): RoleIcon { return { id: 'executor', element: () => React.createElement(IconTerminalOutlineRegular) } }

const ICONS: Record<RoleIconId, RoleIcon> = {
  supervisor: supervisorIcon(),
  coder: coderIcon(),
  reviewer: { id: 'reviewer', element: () => React.createElement(IconCompareSplitOutlineRegular) },
  finder: { id: 'finder', element: () => React.createElement(IconEyeOutlineRegular) },
  research: { id: 'research', element: () => React.createElement(IconSearchOutlineRegular) },
  architect: { id: 'architect', element: () => React.createElement(IconLayersOutlineRegular) },
  executor: executorIcon(),
  defect: { id: 'defect', element: () => React.createElement(IconInspectOutlineRegular) },
  doc: { id: 'doc', element: () => React.createElement(IconArchiveOutlineRegular) },
  deploy: { id: 'deploy', element: () => React.createElement(IconUploadOutlineRegular) },
  security: { id: 'security', element: () => React.createElement(IconShieldOutlineRegular) },
  perf: { id: 'perf', element: () => React.createElement(IconGaugeOutlineRegular) },
  model: { id: 'model', element: () => React.createElement(IconDataOutlineRegular) },
  contract: { id: 'contract', element: () => React.createElement(IconLinkOutlineRegular) },
  browser: { id: 'browser', element: () => React.createElement(IconBrowseOutlineRegular) },
  design: { id: 'design', element: () => React.createElement(IconSparkleRegular) },
  cleanup: { id: 'cleanup', element: () => React.createElement(IconSlidersTwoOutlineRegular) },
  default: DEFAULT_ROLE_ICON,
}

/** Strip the role name's suffix (everything from the first separator). */
export function roleBaseName(roleName: string): string {
  const trimmed = roleName.trim()
  const match = SEPARATORS.exec(trimmed)
  return match === null ? trimmed : trimmed.slice(0, match.index).trim()
}

/**
 * Resolve a role name to its tree icon. Falls back through: exact base-name
 * rules → keyword rules → default preset icon. An empty name yields default.
 */
export function resolveRoleIcon(roleName: string | undefined): RoleIcon {
  if (roleName === undefined || roleName.trim() === '') return DEFAULT_ROLE_ICON
  const base = roleBaseName(roleName)
  for (const rule of NAME_RULES) {
    if (rule.match(base)) return ICONS[rule.id]
  }
  for (const rule of KEYWORD_RULES) {
    if (rule.match.test(roleName)) return ICONS[rule.id]
  }
  return DEFAULT_ROLE_ICON
}

/**
 * Parent-row icon: a session that owns Router subagents renders the
 * supervisor glyph (the row is a dispatch root); an ordinary top-level
 * session renders the default preset glyph.
 */
export function parentRoleIcon(hasChildren: boolean): RoleIcon {
  return hasChildren ? ICONS.supervisor : DEFAULT_ROLE_ICON
}

