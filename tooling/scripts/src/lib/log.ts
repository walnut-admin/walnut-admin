/**
 * 人类输出的唯一出口：TTY 走 `stream.write`，管道走同步写（`writeAllSync`）。
 *
 * TTY 不能用 `fs.writeSync`：Windows 控制台走 `WriteConsoleW`，UTF-8 字节会被按 CP936 解成乱码。
 * 管道不能用 `stream.write`：异步缓冲会被紧随的 `process.exit()` 丢掉，`| cat` 下拒绝理由全没。
 * 管道同步写须处理背压/部分写：非阻塞管道上 `fs.writeSync` 会抛 EAGAIN（E2E 夜跑构建崩溃）
 * 或只写一部分字节，故按 offset 补齐全量、遇 EAGAIN/0 同步小睡重试并设等待上限。
 */

import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import process from 'node:process'

/** 只吞这几类：父进程提前收工（`| head`）与句柄失效 */
const SWALLOWED_WRITE_ERRORS = new Set(['EPIPE', 'EBADF', 'ERR_STREAM_DESTROYED', 'ESTALE'])

/** `EAGAIN` 的同步重试上限（毫秒）：防管道真的死掉时无限等待 */
const DEFAULT_MAX_WAIT_MS = 5_000

/** 每次背压重试的小睡时长（毫秒） */
const RETRY_SLEEP_MS = 1

/** 可注入的同步写依赖（单测用；生产走缺省实现） */
export interface WriteAllDeps {
  /** 同步写 fd；签名与 `fs.writeSync(fd, buf, offset, length)` 对齐 */
  writeSync?: (fd: number, buffer: Buffer, offset: number, length: number) => number
  /** 背压时的小睡（同步阻塞）；缺省用 `Atomics.wait` 睡 1ms */
  sleep?: (ms: number) => void
  /** EAGAIN 重试的总等待上限（毫秒）；缺省 5000 */
  maxWaitMs?: number
}

/** 同步小睡：`Atomics.wait` 不依赖计时器，管道同步写路径里也能安全阻塞 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function isSwallowedWriteError(error: unknown): boolean {
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && SWALLOWED_WRITE_ERRORS.has(code)
}

function isEagain(error: unknown): boolean {
  const code = (error as { code?: unknown }).code
  return code === 'EAGAIN' || code === 'EWOULDBLOCK'
}

/**
 * 同步把 `text` 的 UTF-8 字节全量写入 `fd`：部分写累加 offset；`EAGAIN`/返回 0 时同步小睡重试，
 * 超过 `maxWaitMs` 抛带说明的错误；`EPIPE` 等可吞句柄错误静默返回，其余错误原样抛出。
 */
export function writeAllSync(fd: number, text: string, deps: WriteAllDeps = {}): void {
  const writeSync =
    deps.writeSync ??
    ((targetFd, buffer, offset, length) => fs.writeSync(targetFd, buffer, offset, length))
  const sleep = deps.sleep ?? sleepSync
  const maxWaitMs = deps.maxWaitMs ?? DEFAULT_MAX_WAIT_MS
  const buffer = Buffer.from(text)
  let offset = 0
  let waitedMs = 0
  let lastEagain: unknown
  while (offset < buffer.length) {
    try {
      const written = writeSync(fd, buffer, offset, buffer.length - offset)
      if (written > 0) {
        offset += written
        continue
      }
      // 返回 0：与 EAGAIN 同样视为暂时写不进去，走同一套等待上限
      if (waitedMs >= maxWaitMs) {
        throw new Error(
          `writeAllSync: fd ${fd} 写入返回 0（背压），已等待 ${waitedMs}ms（上限 ${maxWaitMs}ms）后放弃（已写 ${offset}/${buffer.length} 字节）`,
          { cause: lastEagain },
        )
      }
      sleep(RETRY_SLEEP_MS)
      waitedMs += RETRY_SLEEP_MS
    } catch (error) {
      if (isSwallowedWriteError(error)) return
      if (!isEagain(error)) throw error
      lastEagain = error
      if (waitedMs >= maxWaitMs) {
        throw new Error(
          `writeAllSync: fd ${fd} 写入持续遇到 EAGAIN，已等待 ${waitedMs}ms（上限 ${maxWaitMs}ms）后放弃（已写 ${offset}/${buffer.length} 字节）`,
          { cause: error },
        )
      }
      sleep(RETRY_SLEEP_MS)
      waitedMs += RETRY_SLEEP_MS
    }
  }
}

/** 横幅边框宽度：确定值（无颜色码、无终端探测），因此测试可以逐字节断言 */
const RULE = '─'.repeat(62)

export function writeOut(text: string, toStdErr: boolean): void {
  const stream = toStdErr ? process.stderr : process.stdout
  try {
    if (stream.isTTY) {
      stream.write(text)
      return
    }
    writeAllSync(toStdErr ? 2 : 1, text)
  } catch (error) {
    if (!isSwallowedWriteError(error)) throw error
  }
}

/**
 * 横幅（总览 / 状态 / 确认用）：上下各一条边框，正文原样居中不了、也不缩进 —— 缩进是各调用点
 * 的排版选择，本函数只负责「框起来」。返回值以换行结尾，可直接交给 `writeOut`。
 */
export function frame(lines: string[]): string {
  return `${RULE}\n${lines.join('\n')}\n${RULE}\n`
}

/**
 * 结论标记的**唯一词表**（门禁与 CLI 输出文案的最小口径）。
 *
 * 为什么只有这四个：这些程序的输出都是「一行一个结论」，而这四类结论的**下一步动作完全不同** ——
 * **通过**（什么都不用做）、**违规**（改代码）、**提示**（知道就行：降级、跳过、未核实）、
 * **跳过**（这一步按设计没跑）。多一个标记就等于多一个要解释的语义。
 *
 * **`prepush` 的对齐表格是刻意的例外**：那里用对勾 / 叉这两个单宽字形，而不是上面这些 emoji ——
 * 表格靠 `padStart` 对齐，而 emoji 是**双宽**字符，混进去整列会歪。例外只有这一处。
 */
export const MARK = {
  ok: '✅',
  violation: '✖',
  warning: '⚠',
  skipped: '⏭️',
} as const

export type MarkKind = keyof typeof MARK

/** 一行结论 → **stdout**（通过 / 进度这类"正常叙述"） */
export function line(kind: MarkKind, text: string): void {
  writeOut(`${MARK[kind]} ${text}\n`, false)
}

/** 一行结论 → **stderr**（违规明细 / 诊断这类"出事了才看"的内容） */
export function lineErr(kind: MarkKind, text: string): void {
  writeOut(`${MARK[kind]} ${text}\n`, true)
}

/**
 * 无标记的**上下文字**（"这次扫了多少东西"这类叙述）→ stdout。
 *
 * 为什么单独给一个函数：判据行一律带标记，而上下文行**不该**抢标记 ——
 * 读者扫一眼标记就知道结论，标记一泛滥就失去意义。
 */
export function out(text: string): void {
  writeOut(text.endsWith('\n') ? text : `${text}\n`, false)
}

/** 无标记的**说明 / 修法** → stderr（跟着详细发现一起出现） */
export function err(text: string): void {
  writeOut(text.endsWith('\n') ? text : `${text}\n`, true)
}
