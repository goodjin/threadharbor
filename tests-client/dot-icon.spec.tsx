/** @vitest-environment jsdom */
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DotIcon } from '../src/sidebar-fork/DotIcon.tsx'
import { resolveRoleIcon, type RoleIconId } from '../src/sidebar-fork/session-tree/browser/role-icons.ts'

const roles: Record<RoleIconId, string> = {
  supervisor: '任务主管', coder: '测试工程师', reviewer: 'MR审核员', finder: '找茬员',
  research: '调研员·取证', architect: '架构设计工程师', executor: '功能开发', defect: '缺陷修复',
  doc: '文档巡检员', deploy: '部署运维工程师', security: '安全检查员', perf: '数据与观测',
  model: '算法与模型', contract: '接口契约', browser: '浏览器操作员', design: '交互设计师',
  cleanup: '未审工作巡检员', default: '未知角色',
}

// Check the actual SVG, independently of the component's internal representation.
function checkDots(element: ReactElement, size = 20) {
  const container = document.createElement('div')
  container.innerHTML = renderToStaticMarkup(element)
  expect(container.children).toHaveLength(1)
  const svg = container.firstElementChild!
  expect(svg.localName).toBe('svg')
  expect(svg.getAttribute('width')).toBe(String(size))
  expect(svg.getAttribute('height')).toBe(String(size))
  expect(svg.getAttribute('viewBox')).toBe('0 0 20 20')
  expect(svg.getAttribute('aria-hidden')).toBe('true')
  expect(svg.getAttribute('fill')).toBe('currentColor')
  expect(container.querySelector('[stroke], [opacity], [transform], [tabindex], [filter]')).toBeNull()
  expect(svg.querySelector('[fill], :not(circle)')).toBeNull()

  const points = Array.from(svg.children, circle => {
    const x = Number(circle.getAttribute('cx'))
    const y = Number(circle.getAttribute('cy'))
    const r = Number(circle.getAttribute('r'))
    const opacity = Number(circle.getAttribute('fill-opacity'))
    expect([[0.84, 0.62], [1.02, 0.84], [1.2, 1], [1.56, 1]]).toContainEqual([r, opacity])
    expect(Math.min(x, y, 20 - x, 20 - y) - r).toBeGreaterThanOrEqual(1.2)
    return { x, y, r }
  })
  expect(points.length).toBeGreaterThanOrEqual(12)
  expect(points.length).toBeLessThanOrEqual(24)
  expect(points.filter(p => p.r === 1.56).length).toBeLessThanOrEqual(3)
  for (const [index, point] of points.entries()) {
    for (const other of points.slice(index + 1)) {
      const distance = Math.hypot(point.x - other.x, point.y - other.y)
      expect(distance - point.r - other.r).toBeGreaterThanOrEqual(0.35)
    }
  }
  return points
}

describe('sidebar dot icons', () => {
  it('resolves all 18 roles to distinct shapes, even ignoring depth and drawing order', () => {
    const shapes = new Set<string>()
    for (const [id, name] of Object.entries(roles)) {
      const icon = resolveRoleIcon(name)
      expect(icon.id).toBe(id)
      const points = checkDots(icon.element())
      const shape = points.map(({ x, y }) => `${x},${y}`).sort().join(' ')
      expect(shapes.has(shape), id).toBe(false)
      shapes.add(shape)
    }
    expect(shapes.size).toBe(18)
  })

  it('leaves the 5px host status dot clear', () => {
    const points = checkDots(<DotIcon preset="hostNetwork" />)
    for (const { x, y, r } of points) {
      expect(Math.hypot(x - 10, y - 10) - r).toBeGreaterThanOrEqual(2.5)
    }
  })

  it('simplifies the Bot face at 16px without the faintest depth tier', () => {
    const header = checkDots(<DotIcon preset="BotGlyph" />)
    const row = checkDots(<DotIcon preset="Bot16" size={16} />, 16)
    expect(header).toHaveLength(17)
    expect(row).toHaveLength(13)
    expect(row.some(p => p.r === 0.84)).toBe(false)
    expect(row).not.toEqual(header)
  })
})
