import { describe, expect, it, vi } from 'vitest'
import {
  checkPasswordStrength,
  computePasswordSha1Prefix,
  PASSWORD_STRENGTH_SUFFIX_LENGTH,
} from './password-strength'

describe('password-strength（k-anonymity 前缀检查）', () => {
  it('只发送 5 位 SHA-1 前缀；命中同后缀 → leaked + count', async () => {
    const { prefix, suffix } = computePasswordSha1Prefix('password123')
    expect(prefix).toBe('CBFDA')
    expect(suffix).toHaveLength(PASSWORD_STRENGTH_SUFFIX_LENGTH)

    const checkPrefix = vi.fn(async (sent: string) => {
      expect(sent).toBe(prefix)
      return { prefix, entries: [{ suffix, count: 42 }] }
    })
    const result = await checkPasswordStrength('password123', checkPrefix)
    expect(result).toMatchObject({ checked: true, unavailable: false, leaked: true, count: 42 })
    expect(checkPrefix).toHaveBeenCalledWith(prefix)
  })

  it('未命中 → leaked=false；归一化后摘要一致（全角 = 半角）', async () => {
    const result = await checkPasswordStrength('ｐａｓｓｗｏｒｄ123', async () => ({
      prefix: 'CBFDA',
      entries: [{ suffix: 'X'.repeat(35), count: 2 }],
    }))
    expect(result).toMatchObject({ checked: true, leaked: false, count: 0 })
  })

  it('检查器缺失 / 抛错 / 响应畸形 → fail-open（unavailable=true，不阻断）', async () => {
    await expect(checkPasswordStrength('whatever-1', null)).resolves.toMatchObject({
      unavailable: true,
      leaked: false,
    })
    await expect(
      checkPasswordStrength('whatever-1', async () => {
        throw new Error('offline')
      }),
    ).resolves.toMatchObject({ unavailable: true, leaked: false })
    await expect(
      checkPasswordStrength('whatever-1', async () => ({ prefix: 'X', entries: null as never })),
    ).resolves.toMatchObject({ unavailable: true, leaked: false })
  })
})
