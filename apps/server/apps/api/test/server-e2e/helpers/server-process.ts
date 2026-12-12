import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import process from 'node:process'
import {
  SERVER_E2E_LOG_TAIL_BYTES,
  SERVER_E2E_READY_TIMEOUT_MS,
  SERVER_E2E_SHUTDOWN_TIMEOUT_MS,
} from './const'
import { redactText } from './env'
import { assertServerDistFresh } from './freshness'

/**
 * 真实 server 子进程的启动 / 健康等待 / 停止。
 *
 * 入口优先用生产产物 `dist/apps/api/src/main.js`（与 `start:prod` 同一条路径）：
 * - 不走 `nest start`（它会再包一层 CLI 子进程，信号与退出码更难收敛）；
 * - 不走 dev watch（watch 会在测试期间重启，端口/健康状态不可预测）。
 * 产物缺失时 fail-fast 并提示构建命令，不静默回退到源码进程内装配 —— 那会让这套测试
 * 退化成第二个 `test:integration`。产物存在但早于源码时同样 fail（见 `freshness.ts`）：
 * 否则源码改动没重建，整轮会对着旧 dist 跑出假绿。
 */

export function resolveServerRoot(): string {
  // helpers → server-e2e → test → api → apps → apps/server
  return path.resolve(import.meta.dirname, '../../../../..')
}

export function resolveServerEntry(serverRoot: string): string {
  const entry = path.join(serverRoot, 'dist/apps/api/src/main.js')
  if (!existsSync(entry)) {
    throw new Error(
      `[server-e2e] 找不到构建产物 ${entry}。先跑 \`pnpm --filter @walnut/server build\`。`,
    )
  }
  // 只查存在不够：源码改了但没重建时，整轮会对着旧产物跑出假绿。
  assertServerDistFresh({ serverRoot, entryPath: entry })
  return entry
}

/** 让内核分配一个空闲高位端口（bind 0），返回后立即释放；监听方紧接着占用。 */
export async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new Error('[server-e2e] 无法从临时监听拿到端口'))
        return
      }
      const { port } = address
      server.close(() => resolve(port))
    })
  })
}

class ChildLogBuffer {
  private chunks: string[] = []
  private total = 0

  constructor(private readonly maxBytes = SERVER_E2E_LOG_TAIL_BYTES) {}

  append(chunk: string): void {
    this.chunks.push(chunk)
    this.total += chunk.length

    while (this.total > this.maxBytes && this.chunks.length > 1) {
      const removed = this.chunks.shift() ?? ''
      this.total -= removed.length
    }
  }

  tail(): string {
    return this.chunks.join('')
  }
}

export interface ServerProcessOptions {
  serverRoot: string
  env: NodeJS.ProcessEnv
  baseUrl: string
  secretValues: readonly string[]
  /** 1 = 实时打印（调试用）；默认只在失败时打印摘要 */
  verbose?: boolean
  readyTimeoutMs?: number
}

export interface ServerProcessHandle {
  child: ChildProcess
  entry: string
  logs: ChildLogBuffer
  /** 等到 /health/ready 200 后返回 */
  waitForReady: () => Promise<void>
  /** 停止进程；返回退出信息（正常退出 / 被 kill 都算成功） */
  stop: () => Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

function attachLogs(
  child: ChildProcess,
  logs: ChildLogBuffer,
  secretValues: readonly string[],
  verbose: boolean,
): void {
  const consume = (stream: NodeJS.ReadableStream | null, target: NodeJS.WriteStream): void => {
    if (stream === null) {
      return
    }
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
      logs.append(chunk)
      if (verbose) {
        target.write(redactText(chunk, secretValues))
      }
    })
    stream.on('error', () => undefined)
  }

  consume(child.stdout, process.stdout)
  consume(child.stderr, process.stderr)
}

function summarize(logs: ChildLogBuffer, secretValues: readonly string[]): string {
  const tail = redactText(logs.tail(), secretValues).trim()
  if (tail === '') {
    return '(子进程没有输出)'
  }
  const lines = tail.split(/\r?\n/)
  const maxLines = 120
  return lines.slice(Math.max(0, lines.length - maxLines)).join('\n')
}

async function waitForHttpReady(
  baseUrl: string,
  child: ChildProcess,
  logs: ChildLogBuffer,
  secretValues: readonly string[],
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastStatus = 'no response'

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `[server-e2e] server 子进程在就绪前退出（code=${String(child.exitCode)}, ` +
          `signal=${String(child.signalCode)}）\n--- server 输出摘要 ---\n${summarize(logs, secretValues)}`,
      )
    }

    try {
      const response = await fetch(`${baseUrl}/health/ready`, {
        signal: AbortSignal.timeout(1_500),
      })
      if (response.status === 200) {
        const body = (await response.json().catch(() => null)) as {
          status?: string
          checks?: { pg?: string; redis?: string }
        } | null
        if (body?.status === 'ok') {
          return
        }
        lastStatus = `HTTP 200 body=${JSON.stringify(body)}`
      } else {
        lastStatus = `HTTP ${response.status}`
      }
    } catch (error) {
      lastStatus = error instanceof Error ? error.message : String(error)
    }

    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  throw new Error(
    `[server-e2e] 等待 ${baseUrl}/health/ready 超时（${timeoutMs}ms，最后状态：${lastStatus}）\n` +
      `--- server 输出摘要 ---\n${summarize(logs, secretValues)}`,
  )
}

export function startServerProcess(options: ServerProcessOptions): ServerProcessHandle {
  const entry = resolveServerEntry(options.serverRoot)
  const logs = new ChildLogBuffer()

  const child = spawn(process.execPath, [entry], {
    cwd: options.serverRoot,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  attachLogs(child, logs, options.secretValues, options.verbose === true)

  child.on('error', (error) => {
    logs.append(`\n[server-e2e] spawn 失败：${error.message}\n`)
  })

  const waitForReady = async (): Promise<void> =>
    waitForHttpReady(
      options.baseUrl,
      child,
      logs,
      options.secretValues,
      options.readyTimeoutMs ?? SERVER_E2E_READY_TIMEOUT_MS,
    )

  const stop = async (): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return { code: child.exitCode, signal: child.signalCode }
    }

    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }))
      },
    )

    child.kill('SIGTERM')

    const timeout = new Promise<'timeout'>((resolve) => {
      setTimeout(resolve, SERVER_E2E_SHUTDOWN_TIMEOUT_MS, 'timeout').unref()
    })

    const result = await Promise.race([exited, timeout])
    if (result === 'timeout') {
      child.kill('SIGKILL')
      return exited
    }
    return result
  }

  return { child, entry, logs, waitForReady, stop }
}

export function serverLogSummary(
  handle: Pick<ServerProcessHandle, 'logs'>,
  secretValues: readonly string[],
): string {
  return summarize(handle.logs, secretValues)
}
