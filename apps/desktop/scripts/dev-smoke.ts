import type { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import process from 'node:process'

/**
 * 开发态启动冒烟：`electron-vite dev` 能起 renderer dev server、能拉起 Electron 主进程并建窗口，
 * 且观察窗口内没有 error 级日志。
 *
 * **刻意不进 turbo 的 `test` / CI**：真 Electron 窗口需要显示环境（Linux runner 没有），
 * 还要求本机 Electron 二进制与 `apps/admin/dist` 就位。它和 `test:smoke` 的分工是：
 *   · 本脚本只验「开发态能启动、不报错」，不连后端、不点页面；
 *   · `test:smoke`（Playwright `_electron`）验真实后端链路，更重、更慢。
 *
 * 用法：`pnpm --filter @walnut/desktop dev:smoke`
 *
 * 判定：
 *   · 收到 renderer dev server 就绪行 **且** 主窗口创建 / renderer 加载完成日志；
 *   · 之后继续观察 `SETTLE_MS`，进程仍存活；
 *   · 全程没有命中文末的 error 模式（Electron 在部分 Windows 机器上的 GPU 噪声不在模式内）。
 * 失败（超时 / 提前退出 / 命中 error）时收掉整个进程树并非零退出。
 */
const appRoot = resolve(import.meta.dirname, '..')
const electronViteBin = resolve(appRoot, 'node_modules/electron-vite/bin/electron-vite.js')
const adminIndexHtml = resolve(appRoot, '../admin/dist/index.html')

const READY_TIMEOUT_MS = 120_000
const SETTLE_MS = 3_000
const KILL_GRACE_MS = 10_000

/**
 * error 级日志的判据。
 *
 * 只匹配**启动链路**的失败：Vite / electron-vite 的启动错误、主进程 bootstrap 的三条
 * `console.error` 路径（启动失败 / loopback 启动失败 / renderer 加载失败），以及任何
 * `Error:` 栈。**不匹配** Electron / Chromium 的 GPU / sandbox / DeprecationWarning 噪声 ——
 * 它们在部分 Windows 机器上每次启动都有，拿来判红会让这个冒烟失去可信度。
 */
const ERROR_PATTERNS: { pattern: RegExp; hint: string }[] = [
  { pattern: /error during start dev server/i, hint: 'electron-vite 启动失败' },
  { pattern: /\[desktop\] 启动失败/, hint: '主进程 bootstrap 失败' },
  {
    pattern: /\[desktop\] loopback 服务启动失败/,
    hint: 'loopback 启动失败（apps/admin/dist 是否已构建？）',
  },
  { pattern: /\[desktop\] renderer 加载失败/, hint: 'renderer 加载失败' },
  { pattern: /^\s*Error: /m, hint: '日志里出现 Error 栈' },
]

const READY_PATTERN = /dev server running for the electron renderer process/
const WINDOW_PATTERN = /\[desktop\] (主窗口创建成功|renderer 加载完成)/

/** 在 `127.0.0.1` 上要一个空闲端口（监听 0 后立刻释放，交给 Vite 用）。 */
async function findFreePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolvePromise)
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
  if (port === 0) {
    throw new Error('没有拿到空闲端口')
  }
  return port
}

/** 收掉整棵进程树：Windows 走 `taskkill /T /F`；POSIX 杀 spawn 建立的进程组。 */
function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: KILL_GRACE_MS,
      })
    } catch {
      // taskkill 不可用（权限 / 已经退出）：退回直接子进程，至少别留一个挂着的 dev server
      child.kill('SIGKILL')
    }
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  const escalate = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }, KILL_GRACE_MS)
  escalate.unref()
}

function wait(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  return code === null ? `被信号 ${signal ?? '?'} 结束` : `退出码 ${code}`
}

if (!existsSync(adminIndexHtml)) {
  console.error(
    `[desktop:dev-smoke] 找不到 ${adminIndexHtml}\n` +
      '  先跑：pnpm --filter @walnut/admin build（壳的 loopback 静态根依赖它）',
  )
  process.exit(1)
}

const rendererPort = await findFreePort()
const startedAt = Date.now()
let log = ''
let failure: string | undefined
let finished = false

const child = spawn(process.execPath, [electronViteBin, 'dev'], {
  cwd: appRoot,
  // 自动挑空闲端口：electron.vite.config.ts 的 renderer server 从该 env 取端口；
  // 若在探测与监听之间被抢占，Vite 仍会自己顺延（strictPort 未开）。
  env: { ...process.env, DESKTOP_DEV_RENDERER_PORT: String(rendererPort) },
  stdio: ['ignore', 'pipe', 'pipe'],
  // POSIX 要独立进程组才能整组收；Windows 的树杀走 taskkill，不需 detached。
  detached: process.platform !== 'win32',
  windowsHide: true,
})

function relay(stream: NodeJS.WriteStream, chunk: Buffer): void {
  const text = chunk.toString()
  log += text
  stream.write(text)

  if (failure) return
  for (const { pattern, hint } of ERROR_PATTERNS) {
    if (pattern.test(log)) {
      failure = `命中 error 级日志：${hint}`
      return
    }
  }
}

child.stdout?.on('data', (chunk: Buffer) => relay(process.stdout, chunk))
child.stderr?.on('data', (chunk: Buffer) => relay(process.stderr, chunk))

child.once('error', (error) => {
  failure = `electron-vite 没跑起来：${error.message}`
})

const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
  (resolvePromise) => {
    child.once('close', (code, signal) => resolvePromise({ code, signal }))
  },
)

function finish(code: number, message: string): void {
  if (finished) return
  finished = true
  killProcessTree(child)
  console[code === 0 ? 'log' : 'error'](message)
  // 给 taskkill / SIGTERM 一点收尾时间，但不把脚本本身挂在子进程上
  setTimeout(() => process.exit(code), 500)
}

// 必须在等待之前注册：否则等待期 Ctrl+C 只结束父进程，dev server / Electron 会留在后台。
process.on('SIGINT', () => finish(1, '[desktop:dev-smoke] 被 Ctrl+C 中止'))
process.on('SIGTERM', () => finish(1, '[desktop:dev-smoke] 被 SIGTERM 中止'))

const readyDeadline = Date.now() + READY_TIMEOUT_MS
for (;;) {
  // failure / finished 由 relay 与 finish 里的异步路径写入，ESLint 的循环条件分析看不见；
  // 显式在循环体里判，既避开假警告，也让「先收尾再退出」的顺序一目了然。
  if (finished || failure) break
  if (child.exitCode !== null || child.signalCode !== null) {
    const { code, signal } = await exitPromise
    finish(1, `[desktop:dev-smoke] 失败：electron-vite 提前退出（${describeExit(code, signal)}）`)
    break
  }
  if (READY_PATTERN.test(log) && WINDOW_PATTERN.test(log)) {
    break
  }
  if (Date.now() > readyDeadline) {
    finish(
      1,
      `[desktop:dev-smoke] 失败：${READY_TIMEOUT_MS / 1000}s 内没有等到 dev server + 主窗口就绪`,
    )
    break
  }
  await wait(100)
}

if (!finished && failure) {
  finish(1, `[desktop:dev-smoke] 失败：${failure}`)
}

if (!finished) {
  // 就绪后再观察一段：启动即崩（端口被抢 / 主进程异常）要在这里暴露，而不是刚 ready 就判过。
  await wait(SETTLE_MS)
  if (failure) {
    finish(1, `[desktop:dev-smoke] 失败：${failure}`)
  } else if (child.exitCode !== null || child.signalCode !== null) {
    const { code, signal } = await exitPromise
    finish(1, `[desktop:dev-smoke] 失败：就绪后进程退出（${describeExit(code, signal)}）`)
  } else {
    finish(
      0,
      `[desktop:dev-smoke] 通过：dev server（首选端口 ${rendererPort}）+ 主窗口就绪，观察 ${SETTLE_MS / 1000}s 无 error（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`,
    )
  }
}
