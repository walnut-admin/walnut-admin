import { createHash } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PasswordStrengthService } from '../password-strength.service'

const PASSWORD_SHA1 = createHash('sha1').update('password').digest('hex').toUpperCase()
const PASSWORD_PREFIX = PASSWORD_SHA1.slice(0, 5)
const PASSWORD_SUFFIX = PASSWORD_SHA1.slice(5)

function configWithBase(base: string | undefined) {
  return {
    get: (key: string) => (key === 'AUTH_PASSWORD_BREACH_API_BASE' ? base : undefined),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('passwordStrengthService：本地面料 + 前缀归一化', () => {
  it('已知弱口令 password 的前缀查询返回其 SHA-1 后缀与计数', async () => {
    const service = new PasswordStrengthService()

    const result = await service.check(PASSWORD_PREFIX.toLowerCase())

    expect(result.prefix).toBe(PASSWORD_PREFIX)
    expect(result.entries).toEqual(
      expect.arrayContaining([{ suffix: PASSWORD_SUFFIX, count: expect.any(Number) }]),
    )
    const matched = result.entries.find((entry) => entry.suffix === PASSWORD_SUFFIX)
    expect(matched?.count).toBeGreaterThanOrEqual(1)
  })

  it('未命中前缀返回空列表；响应只含后缀，不含明文口令 / 完整哈希', async () => {
    const service = new PasswordStrengthService()

    const result = await service.check('00000')

    expect(result).toEqual({ prefix: '00000', entries: [] })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('password')
    expect(serialized).not.toContain(PASSWORD_SHA1)
  })

  it.each(['', 'abc', 'GGGGG', '123456', '5BAA6!'])('非法前缀 %j → 40099', async (prefix) => {
    const service = new PasswordStrengthService()
    await expect(service.check(prefix)).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })
})

describe('passwordStrengthService：远端泄露库（fail-open + 缓存）', () => {
  it('远端成功：合并远端后缀/计数，请求 URL 只带 5 位前缀，结果缓存', async () => {
    const remoteSuffix = 'A'.repeat(35)
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      text: async () => ` ${remoteSuffix}:42\r\n${PASSWORD_SUFFIX}:7\ninvalid-line\n`,
    }))
    vi.stubGlobal('fetch', fetchMock)

    const service = new PasswordStrengthService(
      configWithBase('https://breach.example.test/range/') as never,
    )

    const first = await service.check(PASSWORD_PREFIX)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://breach.example.test/range/${PASSWORD_PREFIX}`,
    )
    expect(first.entries).toEqual(
      expect.arrayContaining([
        { suffix: remoteSuffix, count: 42 },
        { suffix: PASSWORD_SUFFIX, count: expect.any(Number) },
      ]),
    )

    // 同一前缀第二次命中内存缓存，不再发远端请求
    await service.check(PASSWORD_PREFIX)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('远端失败 / 超时：warn 且 fail-open 返回本地匹配，不记录前缀原文', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(`timeout ${PASSWORD_PREFIX}`)
      }),
    )

    const service = new PasswordStrengthService(
      configWithBase('https://breach.example.test/range') as never,
    )

    const result = await service.check(PASSWORD_PREFIX)
    expect(result.entries).toEqual(
      expect.arrayContaining([{ suffix: PASSWORD_SUFFIX, count: expect.any(Number) }]),
    )
    expect(warnSpy).toHaveBeenCalled()
    const logs = warnSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).not.toContain(PASSWORD_PREFIX)
  })

  it('远端非 2xx：同样 fail-open 返回本地匹配', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503, text: async () => '' })),
    )

    const service = new PasswordStrengthService(
      configWithBase('https://breach.example.test/range') as never,
    )
    const result = await service.check(PASSWORD_PREFIX)
    expect(result.entries.some((entry) => entry.suffix === PASSWORD_SUFFIX)).toBe(true)
  })

  it('未配置远端 base：不发起网络请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('AUTH_PASSWORD_BREACH_API_BASE', '')

    const service = new PasswordStrengthService({
      get: () => undefined,
    } as never)
    await service.check(PASSWORD_PREFIX)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
