import type { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import process from 'node:process'

/**
 * 开发态启动冒烟：`vite dev` 能起来且首页可访问。
 *
 * **刻意不进 turbo 的 `test` / CI**：它要真起一个 dev server、探测空闲端口、走一遍 HTTP，
 * 是「本机开发环境能跑」的检查，不是纯逻辑单测。纯逻辑（URL 映射 / 代理表）仍归 `test`。
 *
 * 判定：
 *   · Vite 进程在观察窗口内不退出；
 *   · `http://127.0.0.1:<port>/` 返回 200 且 HTML 含 `#app`（Vite 的 index.html）；
 *   · 日志里没有启动级 error（后端没起导致的 `/api` 请求失败**不算** —— 本脚本不发 API 请求）。
 *
 * 端口：5173 在本机常被占用，所以先用 `net` 要一个空闲端口再交给 `vite --port <port>`。
 */
const appRoot = resolve(import.meta.dirname, '..')
const viteBin = resolve(appRoot, 'node_modules/vite/bin/vite.js')

const READY_TIMEOUT_MS = 60_000
const SETTLE_MS = 1_000
const KILL_GRACE_MS = 10_000

/**
 * error 级日志的判据：只匹配「dev server 起不来 / 入口编译失败」这一层。
 * 不匹配 deprecation warning、浏览器侧运行时报错（本脚本不加载页面），也不匹配
 * `/api` 代理失败（后端未启动是允许状态）。
 */
const ERROR_PATTERNS: { pattern: RegExp; hint: string }[] = [
  { pattern: /error when starting dev server/i, hint: 'Vite dev server 启动失败' },
  { pattern: /\[vite\].*\berror\b/i, hint: 'Vite 运行期 error' },
  { pattern: /^\s*Error: /m, hint: '日志里出现 Error 栈' },
]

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

const port = await findFreePort()
const indexUrl = `http://127.0.0.1:${port}/`
const startedAt = Date.now()
let log = ''
let failure: string | undefined
let finished = false

const child = spawn(
  process.execPath,
  [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  {
    cwd: appRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    // POSIX 要独立进程组才能整组收；Windows 的树杀走 taskkill，不需 detached。
    detached: process.platform !== 'win32',
    windowsHide: true,
  },
)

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
  failure = `Vite 没跑起来：${error.message}`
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
  setTimeout(() => process.exit(code), 500)
}

// 必须在等待之前注册：否则等待期 Ctrl+C 只结束父进程，dev server 会留在后台。
process.on('SIGINT', () => finish(1, '[mobile-app:dev-smoke] 被 Ctrl+C 中止'))
process.on('SIGTERM', () => finish(1, '[mobile-app:dev-smoke] 被 SIGTERM 中止'))

/** 只验「dev server 能起来 + 首页可访问」：不看页面里的运行时报错，也不发 `/api` 请求。 */
async function fetchHome(): Promise<boolean> {
  try {
    const response = await fetch(indexUrl, { signal: AbortSignal.timeout(2_000) })
    if (response.status !== 200) return false
    const html = await response.text()
    // 模板里写的是 `<div id="app">`；`#app` 是选择器不是 HTML 文本，两种写法都认。
    return html.includes('id="app"') || html.includes('#app')
  } catch {
    return false
  }
}

const deadline = Date.now() + READY_TIMEOUT_MS
for (;;) {
  // failure / finished 由 relay 与 finish 里的异步路径写入，ESLint 的循环条件分析看不见；
  // 显式在循环体里判，既避开假警告，也让「先收尾再退出」的顺序一目了然。
  if (finished || failure) break
  if (child.exitCode !== null || child.signalCode !== null) {
    const { code, signal } = await exitPromise
    finish(1, `[mobile-app:dev-smoke] 失败：Vite 提前退出（${describeExit(code, signal)}）`)
    break
  }
  if (await fetchHome()) {
    break
  }
  if (Date.now() > deadline) {
    finish(
      1,
      `[mobile-app:dev-smoke] 失败：${READY_TIMEOUT_MS / 1000}s 内 ${indexUrl} 没有返回含 #app 挂载点的 200`,
    )
    break
  }
  await wait(200)
}

if (!finished && failure) {
  finish(1, `[mobile-app:dev-smoke] 失败：${failure}`)
}

if (!finished) {
  // 就绪后再观察一小段：避免「第一次请求成功、下一秒 dev server 崩掉」被误判为通过。
  await wait(SETTLE_MS)
  if (failure) {
    finish(1, `[mobile-app:dev-smoke] 失败：${failure}`)
  } else if (child.exitCode !== null || child.signalCode !== null) {
    const { code, signal } = await exitPromise
    finish(1, `[mobile-app:dev-smoke] 失败：就绪后进程退出（${describeExit(code, signal)}）`)
  } else {
    finish(
      0,
      `[mobile-app:dev-smoke] 通过：${indexUrl} 返回 200 且含 #app，观察 ${SETTLE_MS / 1000}s 无 error（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`,
    )
  }
}
