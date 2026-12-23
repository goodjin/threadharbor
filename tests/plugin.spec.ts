/** ThreadHarbor replaces only the stock Web surfaces and mounts its two owners. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('remote Web bundle', () => {
  it('declares a standard out-of-tree bundle and leaves the Harness runtime mounted', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    // Every @goodjin2 package the composition names must be declared here:
    // a linked install resolves the patch's rows through these dependencies,
    // and configureProfile mirrors this same scoped set into the profile —
    // an undeclared package loads nowhere and the pruning deletes its link.
    // qrcode ships with the browser bundle (pairing-panel draws its QR).
    expect(manifest.dependencies).toEqual({
      '@goodjin2/dsh-host-federation': 'workspace:^',
      'qrcode': '^1.5.4',
      // The center ships in this package (bin: threadharbor-central) and parses
      // its YAML config at runtime, so yaml is a runtime dependency of the plugin.
      'yaml': '^2.9.1',
    })

    // ui-sidebar IS disabled (2026-12-23): the left-column session-tree fork
    // registers its own `sidebar` entry, and the slot core rejects a second
    // `single` registration at the same priority — with the stock sidebar
    // active the fork silently loses and the flat official list stays on
    // screen (reproduced in a real browser; see cordis.patch.yml). The
    // rollback is the two-step §4.8: `threadharbor.sidebarFork=off` AND
    // re-enabling this row. ui-conversation must stay enabled since dsh 0.1.5:
    // the stock chat, goal, trajectory, deliverables and workflow-run panels
    // consume its `uiConversation` service and never activate when disabled.
    const patch = readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8')
    expect(patch).toContain('- id: ui-sidebar\n  disabled: true')
    expect(patch).not.toContain('- id: ui-conversation\n  disabled: true')
    for (const runtimeOwner of ['agent-loop', 'workspace', 'cordis-host-runner']) {
      expect(patch).not.toContain(`- id: ${runtimeOwner}\n  disabled: true`)
    }
    // 联邦 UI（threadharbor-client 行）已并入本包（2026-11，原 goodjin/dsh-client）。
    // 行名必须是**裸包名**：DSH 只把 name 恰好等于包名的 Loader 行认成客户端行
    // （ClientModuleRegistry.resolveMeta 经 locatePkgJson 解析），带 `/client`
    // 子路径的行会被判成「不是客户端行」，还会去 node 里 import 浏览器产物——
    // 结果是联邦 UI 整块消失且没有任何报错（2026-11-02 在 dsh-acp-agent 上
    // 刚踩过一次）。这两条断言钉住的就是那个字面量，别再改回子路径。
    expect(patch).toContain('threadharbor-client')
    expect(patch).toContain("name: '@goodjin2/dsh-threadharbor'")
    expect(patch).not.toContain("name: '@goodjin2/dsh-threadharbor/client'")
    // 中心节点取代旧网状联邦：旧宿主侧能力（Tailscale 桥、SSH 部署、主机互通
    // 同步、同源网关）的组合行已随其实现一起删除，只留 host-store、central-node
    // 与浏览器 UI 三行。下面钉住的就是「旧行不回来、新行在」。
    expect(patch).toContain('threadharbor-central-node')
    for (const retiredRow of ['threadharbor-tailscale', 'threadharbor-ssh-deploy', 'threadharbor-federation-sync', 'threadharbor-host-gateway']) {
      expect(patch).not.toContain(retiredRow)
    }
    // 手机中转已独立出仓（goodjin/dsh-mobile-relay），不再随本仓库分发。
    expect(patch).not.toContain('threadharbor-mobile-relay')
    // 手机页不再作为独立入口挂进 bundle：直连那套取消后，页面由中转自出（hub），
    // 普通机器要直连就用各自的原生 DSH web。残留的 mobile-entry 入口会让本机又
    // 去注册一个没配置的直连页——正是「1 entry did not activate」的来源。
    expect(patch).not.toContain('threadharbor-mobile-entry')

    // Phase 6 removed the hostd gateway. Agents run as in-process ACP plugins
    // on the machine serving the page, so there is no remote host to proxy to
    // and nothing for a host plugin to register. Both halves of that are
    // asserted so the old wiring cannot quietly come back.
    expect(patch).not.toContain('threadharbor-gateway')
    // Configuration, not the word: the file explains in a comment why the
    // gateway is gone, and a comment is not wiring.
    for (const hostdSetting of ['hostdRequestTimeoutMs', 'hostdRemotePort', 'sshKnownHostsPath']) {
      expect(patch).not.toContain(hostdSetting)
    }
  })
})
