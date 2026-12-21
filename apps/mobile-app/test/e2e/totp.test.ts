import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  freshTotpCode,
  generateTotp,
  resetTotpTrackerForTests,
  TOTP_STEP_MARGIN_MS,
  TOTP_STEP_MS,
} from './totp'

/** RFC 6238 SHA1 测试向量：ASCII "12345678901234567890" 的 base32。 */
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const workDir = mkdtempSync(join(tmpdir(), 'mobile-e2e-totp-'))

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('generateTotp（RFC 6238 SHA1 / 6 位）', () => {
  it('官方测试向量的末 6 位一致', () => {
    // RFC 6238 Appendix B：59s → 94287082；1111111109 → 07081804；2000000000 → 69279037
    expect(generateTotp(RFC_SECRET, 59_000)).toBe('287082')
    expect(generateTotp(RFC_SECRET, 1_111_111_109_000)).toBe('081804')
    expect(generateTotp(RFC_SECRET, 2_000_000_000_000)).toBe('279037')
  })

  it('同一 30s 时间步内稳定，跨步变化', () => {
    expect(generateTotp(RFC_SECRET, 0)).toBe(generateTotp(RFC_SECRET, 29_999))
    expect(generateTotp(RFC_SECRET, 0)).not.toBe(generateTotp(RFC_SECRET, 30_000))
    expect(generateTotp(RFC_SECRET, 0)).toMatch(/^\d{6}$/)
  })

  it('空 secret / 非法 base32 字符明确报错', () => {
    expect(() => generateTotp('', 0)).toThrow('不能为空')
    expect(() => generateTotp('not-base32-0189', 0)).toThrow('非法 base32')
  })
})

describe('freshTotpCode（时间步防重放账本）', () => {
  it('同一时间步再次取码会等到下一窗口，账本跨实例生效', async () => {
    const stateFile = join(workDir, 'tracker.json')
    resetTotpTrackerForTests(stateFile)
    let now = 3_000_000 // step 100
    const slept: number[] = []
    const options = {
      stateFile,
      now: () => now,
      sleep: async (ms: number) => {
        slept.push(ms)
        now += ms
      },
    }
    const first = await freshTotpCode(RFC_SECRET, options)
    expect(first).toBe(generateTotp(RFC_SECRET, 100 * TOTP_STEP_MS))
    expect(slept).toEqual([])

    const second = await freshTotpCode(RFC_SECRET, options)
    expect(second).toBe(generateTotp(RFC_SECRET, 101 * TOTP_STEP_MS))
    // 恰在 step 100 边界：等满一个窗口 + 边界余量（与 e2e 的 freshTotpCode 同口径）
    expect(slept).toEqual([TOTP_STEP_MS + TOTP_STEP_MARGIN_MS])
  })

  it('空 secret 报错', async () => {
    await expect(freshTotpCode('', { stateFile: join(workDir, 'x.json') })).rejects.toThrow(
      '非空 secret',
    )
  })
})
