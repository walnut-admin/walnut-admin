/**
 * 管道同步写（writeAllSync）的健壮性：背压 EAGAIN、部分写、可吞错误与等待上限。
 *
 * 背景：GitHub Actions 的 stdout 管道非阻塞，turbo 大输出会让 `fs.writeSync` 抛 EAGAIN；
 * 单测用注入的 writeSync / sleep 精确复现，不依赖真实管道与时间。
 */

import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { writeAllSync } from '../log.ts'

function errnoError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code })
}

describe('writeAllSync —— 管道全量同步写', () => {
  it('遇到 EAGAIN 后同步小睡并重试，最终写完整段字节', () => {
    const output: Buffer[] = []
    let calls = 0
    const sleeps: number[] = []

    writeAllSync(1, 'hello', {
      writeSync: (_fd, buffer, offset, length) => {
        calls += 1
        if (calls <= 2) throw errnoError('EAGAIN')
        output.push(buffer.subarray(offset, offset + length))
        return length
      },
      sleep: (ms) => sleeps.push(ms),
    })

    expect(Buffer.concat(output).toString('utf8')).toBe('hello')
    expect(calls).toBe(3)
    expect(sleeps).toEqual([1, 1])
  })

  it('部分写按 offset 循环补齐，不在多字节 UTF-8 中间截断', () => {
    const text = '构建完成：指标迁移 ✅'
    const full = Buffer.from(text, 'utf8')
    const output: Buffer[] = []
    const observedOffsets: number[] = []

    writeAllSync(1, text, {
      writeSync: (_fd, buffer, offset, length) => {
        observedOffsets.push(offset)
        // 每次只写 2 字节：必然把 UTF-8 多字节字符切在中间
        const written = Math.min(2, length)
        output.push(Buffer.from(buffer.subarray(offset, offset + written)))
        return written
      },
    })

    expect(Buffer.concat(output).equals(full)).toBe(true)
    expect(observedOffsets[0]).toBe(0)
    expect(observedOffsets.at(-1)).toBeLessThan(full.length)
    // 每步 offset 严格递增到全长
    for (let index = 1; index < observedOffsets.length; index += 1) {
      expect(observedOffsets[index]).toBe((observedOffsets[index - 1] ?? -Infinity) + 2)
    }
  })

  it('返回 0 视为背压：小睡后重试而不是静默丢数据', () => {
    let calls = 0
    const sleeps: number[] = []
    const chunks: Buffer[] = []

    writeAllSync(1, 'abc', {
      writeSync: (_fd, buffer, offset, length) => {
        calls += 1
        if (calls === 1) return 0
        chunks.push(buffer.subarray(offset, offset + length))
        return length
      },
      sleep: (ms) => sleeps.push(ms),
    })

    expect(Buffer.concat(chunks).toString('utf8')).toBe('abc')
    expect(sleeps).toEqual([1])
  })

  it('遇到 EPIPE / EBADF 等句柄失效错误静默返回（不重试、不抛）', () => {
    for (const code of ['EPIPE', 'EBADF', 'ERR_STREAM_DESTROYED', 'ESTALE']) {
      let slept = false
      expect(() =>
        writeAllSync(1, 'text', {
          writeSync: () => {
            throw errnoError(code)
          },
          sleep: () => {
            slept = true
          },
        }),
      ).not.toThrow()
      expect(slept).toBe(false)
    }
  })

  it('其他错误原样抛出（不是背压、也不是可吞句柄错误）', () => {
    const failure = errnoError('EIO')
    expect(() =>
      writeAllSync(1, 'text', {
        writeSync: () => {
          throw failure
        },
      }),
    ).toThrow(failure)
  })

  it('持续 EAGAIN 超过等待上限时抛带说明的错误，不无限挂起', () => {
    const sleeps: number[] = []
    expect(() =>
      writeAllSync(1, 'stuck', {
        writeSync: () => {
          throw errnoError('EAGAIN')
        },
        sleep: (ms) => sleeps.push(ms),
        maxWaitMs: 3,
      }),
    ).toThrow(/EAGAIN.*上限 3ms.*已写 0\/5 字节/)
    expect(sleeps).toEqual([1, 1, 1])
  })

  it('持续返回 0 同样受等待上限约束', () => {
    let calls = 0
    expect(() =>
      writeAllSync(1, 'zero', {
        writeSync: () => {
          calls += 1
          return 0
        },
        sleep: () => {},
        maxWaitMs: 2,
      }),
    ).toThrow(/返回 0.*上限 2ms/)
    // 等待 0 -> 1 -> 2 后，第 3 次调用发现已达上限
    expect(calls).toBe(3)
  })

  it('空字符串不调用 writeSync', () => {
    let calls = 0
    writeAllSync(1, '', {
      writeSync: () => {
        calls += 1
        return 0
      },
    })
    expect(calls).toBe(0)
  })
})
