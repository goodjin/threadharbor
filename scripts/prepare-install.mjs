/**
 * pnpm install 钩子：让 `github:goodjin/threadharbor#<ref>` 这种 git 安装开箱即用。
 *
 * git 依赖落成一份纯 checkout：没有 node_modules。宿主侧插件是 TS 源码
 * （dsh 直接装载，无需构建）；bundle 的宿主组合层（lib/index.js）由 tsc 从
 * TS 源产出，同样无需打包。浏览器半边（src/client → lib/client.js）与本仓
 * 同仓，由 `npm run build` 产出。
 *
 * 职责（仅在需要时）：workspace 里没有 node_modules 时补跑 `pnpm install`
 * （git 依赖的 prepare 阶段先于依赖安装，这正是 prepare 存在的意义——自己
 * 引导自己）。开发仓里本钩子是空操作，日常 `pnpm install` 不被拖累。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
// 守卫分两层，缺一不可（2026-12-23 现场：第一层写成了改名前的旧包名
// `@threadharbor`，全新工作树里永远不命中，于是每次 install 收尾时的 prepare
// 再拉一次 install，十分钟堆出几百个进程）：
// 1. workspace 链接已在 = 依赖装过了，没事可做；
// 2. 本钩子自己拉起的那次 install 带着标记进来，直接退出——第一层再写错也递归不起来。
const NESTED_INSTALL = 'THREADHARBOR_PREPARE_INSTALL'
if (process.env[NESTED_INSTALL] === '1') {
  process.exit(0)
}

const workspaceLink = `${root}node_modules/@goodjin2/dsh-host-federation`

if (existsSync(workspaceLink)) {
  process.exit(0)
}

const env = { ...process.env, [NESTED_INSTALL]: '1' }

function pnpm(args) {
  // git 依赖的 prepare 里 PATH 未必有 pnpm；corepack 按 packageManager 字段补位。
  const direct = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit', env, shell: process.platform === 'win32' })
  if (direct.status === 0) return
  if (direct.error === undefined && direct.status !== null && direct.status !== 127) {
    process.exit(direct.status ?? 1)
  }
  const corepack = spawnSync('corepack', ['pnpm', ...args], { cwd: root, stdio: 'inherit', env, shell: process.platform === 'win32' })
  if (corepack.status !== 0) {
    console.error(`prepare-install: pnpm ${args.join(' ')} failed (exit ${String(corepack.status ?? 'signal')})`)
    process.exit(corepack.status ?? 1)
  }
}

pnpm(['install'])
console.log('prepare-install: workspace installed.')
