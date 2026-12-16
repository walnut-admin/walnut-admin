import { describe, expect, it, vi } from 'vitest'
import {
  assertPasswordNotLeaked,
  checkPasswordStrength,
  computeSha1Hex,
  PASSWORD_STRENGTH_PREFIX_LENGTH,
  PASSWORD_STRENGTH_SUFFIX_LENGTH,
  PasswordLeakedError,
} from '../password-strength'

const PASSWORD_SHA1 = '5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8'
const PREFIX = PASSWORD_SHA1.slice(0, PASSWORD_STRENGTH_PREFIX_LENGTH)
const SUFFIX = PASSWORD_SHA1.slice(PASSWORD_STRENGTH_PREFIX_LENGTH)

describe('computeSha1Hex（纯 JS UTF-8 SHA-1）', () => {
  it.each([
    ['', 'DA39A3EE5E6B4B0D3255BFEF95601890AFD80709'],
    ['abc', 'A9993E364706816ABA3E25717850C26C9CD0D89D'],
    ['password', PASSWORD_SHA1],
    ['你好', '440EE0853AD1E99F962B63E459EF992D7C211722'],
    ['Pässwörd', 'E7C955D7E7B732CB34B694BD5AE16A058C09AA60'],
    ['a'.repeat(56), 'C2DB330F6083854C99D4B5BFB6E8F29F201BE699'],
    ['a'.repeat(64), '0098BA824B5C16427BD7A1122A5A442A25EC644D'],
  ])('已知向量 %j', (input, expected) => {
    expect(computeSha1Hex(input)).toBe(expected)
  })
})

describe('checkPasswordStrength（k-anonymity）', () => {
  it('只发送 5 位大写前缀，并用大写后缀匹配泄露项', async () => {
    const checkPrefix = vi.fn(async () => ({
      prefix: PREFIX,
      entries: [
        { suffix: SUFFIX.toLowerCase(), count: 42 },
        { suffix: 'A'.repeat(PASSWORD_STRENGTH_SUFFIX_LENGTH), count: 1 },
      ],
    }))

    const result = await checkPasswordStrength('password', checkPrefix)

    expect(checkPrefix).toHaveBeenCalledTimes(1)
    expect(checkPrefix).toHaveBeenCalledWith(PREFIX)
    const sent = JSON.stringify(checkPrefix.mock.calls)
    expect(sent).not.toContain('password')
    expect(sent).not.toContain(PASSWORD_SHA1)
    expect(result).toMatchObject({
      checked: true,
      unavailable: false,
      leaked: true,
      count: 42,
      prefix: PREFIX,
      suffix: SUFFIX,
    })
    expect(result.entries[0]).toEqual({ suffix: SUFFIX, count: 42 })
  })

  it('未命中后缀时不算泄露', async () => {
    const checkPrefix = vi.fn(async () => ({
      entries: [{ suffix: 'B'.repeat(PASSWORD_STRENGTH_SUFFIX_LENGTH), count: 9 }],
    }))

    const result = await checkPasswordStrength('password', checkPrefix)

    expect(result).toMatchObject({ checked: true, leaked: false, count: 0 })
  })

  it('nFKC 归一化后的口令参与摘要（全角与半角同结果）', async () => {
    const checkPrefix = vi.fn(async () => ({ entries: [] }))

    const result = await checkPasswordStrength('ｐａｓｓｗｏｒｄ', checkPrefix)

    expect(checkPrefix).toHaveBeenCalledWith(PREFIX)
    expect(result.prefix).toBe(PREFIX)
  })

  it('fail-open：未注入 checker / 抛错 / 响应畸形都允许继续', async () => {
    const noChecker = await checkPasswordStrength('password')
    expect(noChecker).toMatchObject({ checked: false, unavailable: true, leaked: false })

    const failed = await checkPasswordStrength('password', async () => {
      throw new Error('network down')
    })
    expect(failed).toMatchObject({ checked: false, unavailable: true, leaked: false })
    expect(failed.error).toBeInstanceOf(Error)

    const malformed = await checkPasswordStrength('password', async () => ({}) as never)
    expect(malformed).toMatchObject({ checked: false, unavailable: true, leaked: false })
    expect(malformed.error).toBeInstanceOf(Error)
  })

  it('unavailable 时触发 onUnavailable 钩子', async () => {
    const onUnavailable = vi.fn()
    await checkPasswordStrength(
      'password',
      async () => {
        throw new Error('boom')
      },
      { onUnavailable },
    )
    expect(onUnavailable).toHaveBeenCalledTimes(1)
  })
})

describe('assertPasswordNotLeaked', () => {
  it('命中泄露时抛 PasswordLeakedError', async () => {
    const checkPrefix = async () => ({ entries: [{ suffix: SUFFIX, count: 7 }] })

    await expect(assertPasswordNotLeaked('password', checkPrefix)).rejects.toMatchObject({
      name: 'PasswordLeakedError',
      code: 'PASSWORD_LEAKED',
      prefix: PREFIX,
      suffix: SUFFIX,
      count: 7,
    })
  })

  it('未命中或检查不可用时返回结果（fail-open）', async () => {
    const clean = await assertPasswordNotLeaked('password', async () => ({ entries: [] }))
    expect(clean.leaked).toBe(false)

    const unavailable = await assertPasswordNotLeaked('password', async () => {
      throw new Error('offline')
    })
    expect(unavailable.unavailable).toBe(true)
    expect(unavailable).not.toBeInstanceOf(PasswordLeakedError)
  })
})
