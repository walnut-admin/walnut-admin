/**
 * `lib/cli.ts` 的用例 —— 钉住**错误 → 退出码**那张表。
 *
 * 为什么值得一条用例：这张表是"哪一类失败 → 哪个码"的**唯一映射点**，而它此前被抄在十几个 bin 里
 * （抄法还不一致）。用例的价值不在"跑通"，而在于它把四态**逐条钉死** —— 谁改映射，这里先红。
 *
 * 输出是拦 `fs.writeSync` 而不是 spy 模块内部的函数：`log.ts` 在非 TTY 下走 `fs.writeSync(fd, …)`，
 * 而 **ESM 模块内部调用拦不住**（`vi.spyOn(log, 'writeOut')` 对同模块内的调用无效 —— 实测）。
 * 这样顺带能断言"违规走的是 **stderr**"。
 */
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runCli } from '../cli.ts'
import { PreconditionError, SKIPPED_EXIT_CODE, SkippedError, ViolationError } from '../errors.ts'

describe('runCli —— 错误 → 退出码', () => {
  const originalExitCode = process.exitCode
  let written: { fd: number; text: string }[]

  beforeEach(() => {
    written = []
    vi.spyOn(fs, 'writeSync').mockImplementation(((
      fd: number,
      data: string | Buffer,
      offset = 0,
      length?: number,
    ) => {
      // log.ts 的管道路径经 writeAllSync 以 Buffer + (offset, length) 调用；
      // 返回实际字节数（返回 0 会被当成背压重试）。
      if (typeof data === 'string') {
        written.push({ fd, text: data })
        return Buffer.byteLength(data)
      }
      const chunk = data.subarray(offset, offset + (length ?? data.length - offset))
      written.push({ fd, text: chunk.toString('utf8') })
      return chunk.length
    }) as never)
    process.exitCode = undefined
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = originalExitCode
  })

  const stderrText = () =>
    written
      .filter((w) => w.fd === 2)
      .map((w) => w.text)
      .join('')
  const stdoutText = () =>
    written
      .filter((w) => w.fd !== 2)
      .map((w) => w.text)
      .join('')

  it('正常返回 → 0，且什么都不打', async () => {
    await runCli(() => {})
    expect(process.exitCode).toBe(0)
    expect(written).toEqual([])
  })

  it('显式返回 0 → 0（兼容老写法）', async () => {
    await runCli(() => 0)
    expect(process.exitCode).toBe(0)
  })

  it('抛 ViolationError → 1，统一打「✖ <结语>」且走 stderr', async () => {
    await runCli(() => {
      throw new ViolationError('有 3 处问题（明细见上）')
    })
    expect(process.exitCode).toBe(1)
    expect(stderrText()).toBe('✖ 有 3 处问题（明细见上）\n')
    expect(stdoutText()).toBe('')
  })

  it('抛 PreconditionError → 2，统一加「前置条件未满足：」前缀', async () => {
    await runCli(() => {
      throw new PreconditionError('产物目录不存在')
    })
    expect(process.exitCode).toBe(2)
    expect(stderrText()).toBe('✖ 前置条件未满足：产物目录不存在\n')
  })

  // 「未验证」是第四态：它既不是通过（0），也不是违规（1）或修环境（2）—— 环境里那个工具
  // 压根没有，这一步**没跑**。退出码必须独立，否则上游（prepush / 发版电池）只能把「没验过」
  // 读成「验过了」，那正是这次要修的 bug。走 **stdout**：它是正常叙述，不是出事了才看的诊断。
  it('抛 SkippedError → 3（环境缺失、未验证），打「⏭️」且走 stdout', async () => {
    await runCli(() => {
      throw new SkippedError('未检测到 actionlint：workflow **未验证**')
    })
    expect(process.exitCode).toBe(SKIPPED_EXIT_CODE)
    expect(process.exitCode).toBe(3)
    expect(stdoutText()).toBe('⏭️ 未检测到 actionlint：workflow **未验证**\n')
    expect(stderrText()).toBe('')
  })

  it('抛别的异常 → 1（是**脚本自己**出问题，不该让人去修前置条件），并带上 stack', async () => {
    await runCli(() => {
      throw new TypeError('x is not a function')
    })
    expect(process.exitCode).toBe(1)
    expect(stderrText()).toContain('脚本自己出错了')
    expect(stderrText()).toContain('x is not a function')
  })

  it('异步 main 也走同一套（await 后再映射）', async () => {
    await runCli(async () => {
      throw new ViolationError('异步失败')
    })
    expect(process.exitCode).toBe(1)
    expect(stderrText()).toContain('异步失败')
  })

  // 用 `process.exitCode` 而不是 `process.exit()` 是刻意的：后者会切断还没冲刷的异步 stdout。
  // 这条用例钉住"它不调 process.exit"—— 否则将来有人图省事改回去，管道下的输出会静默丢。
  it('不调用 process.exit（否则管道下会丢还没冲刷的输出）', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('不该被调用')
    }) as never)
    await runCli(() => 0)
    expect(exit).not.toHaveBeenCalled()
  })
})
