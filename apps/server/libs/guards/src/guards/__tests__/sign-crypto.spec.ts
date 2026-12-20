import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import {
  computeDualFactorSignature,
  computeSingleFactorSignature,
  getAesKey,
  secretDigest,
  timingSafeCompare,
} from '../sign-crypto'
import { getSignFailureReason } from '../sign-observability'

function fakeLogger() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
    warn: vi.fn(),
  }
}

describe('sign-crypto：纯函数原语', () => {
  it('secretDigest：sha256 前 8 hex（只用于日志摘要）', () => {
    expect(secretDigest('abc')).toBe(
      createHash('sha256').update('abc', 'utf8').digest('hex').slice(0, 8),
    )
    expect(secretDigest('abc')).toBe('ba7816bf')
    expect(secretDigest('')).toHaveLength(8)
  })

  it('timingSafeCompare：等值 hex 通过；不等 / 长度不等 / 非法 hex 不通过', () => {
    const sign = createHmac('sha256', 'k').update('raw').digest('hex')
    expect(timingSafeCompare(sign, sign)).toBe(true)
    expect(timingSafeCompare(sign, `${sign.startsWith('0') ? '1' : '0'}${sign.slice(1)}`)).toBe(
      false,
    )
    expect(timingSafeCompare('deadbeef', sign)).toBe(false)
    expect(timingSafeCompare('not-hex', 'not-hex-longer')).toBe(false)
  })

  it('computeSingleFactorSignature：HMAC-SHA256(raw, aesKey) hex', () => {
    const expected = createHmac('sha256', 'aes').update('raw', 'utf8').digest('hex')
    expect(computeSingleFactorSignature('raw', 'aes')).toBe(expected)
  })
})

describe('sign-crypto：AES key / 双因子派生', () => {
  it('getAesKey：命中返回 key，并只打长度 debug', async () => {
    const logger = fakeLogger()
    const cacheSignService = { getAesKeyCache: vi.fn(async () => 'aes-key') } as never
    await expect(getAesKey(cacheSignService, 'dev-1', logger as unknown as Logger)).resolves.toBe(
      'aes-key',
    )
    expect(logger.debug).toHaveBeenCalledWith('Sign guard: aesKey length => 7')
  })

  it('getAesKey：缺失 → 40113，且标记指标 reason=missing_signing_material', async () => {
    const logger = fakeLogger()
    const cacheSignService = { getAesKeyCache: vi.fn(async () => null) } as never
    let thrown: unknown
    try {
      await getAesKey(cacheSignService, 'dev-1', logger as unknown as Logger)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(WalnutAdminExceptionExpiredSignature)
    expect(getSignFailureReason(thrown)).toBe('missing_signing_material')
    expect(logger.error).toHaveBeenCalledWith('Sign guard: AES key not found for device=dev-1')
  })

  it('computeDualFactorSignature：用 deriveApiSignKey 的结果做 HMAC-SHA256', async () => {
    const logger = fakeLogger()
    const derived = Buffer.alloc(32, 7)
    const deriveApiSignKey = vi.fn(async () => derived)
    const authSessionService = { deriveApiSignKey } as never
    const expected = createHmac('sha256', derived).update('raw', 'utf8').digest('hex')

    await expect(
      computeDualFactorSignature(authSessionService, logger as unknown as Logger, {
        raw: 'raw',
        userId: 'u-1',
        deviceId: 'dev-1',
        sessionId: 'sid-1',
        aesKey: 'aes-key',
      }),
    ).resolves.toBe(expected)
    expect(deriveApiSignKey).toHaveBeenCalledWith('u-1', 'dev-1', 'sid-1', 'aes-key')
  })

  it('computeDualFactorSignature：派生失败直接 40112，不降级单因子', async () => {
    const logger = fakeLogger()
    const authSessionService = { deriveApiSignKey: vi.fn(async () => null) } as never
    await expect(
      computeDualFactorSignature(authSessionService, logger as unknown as Logger, {
        raw: 'raw',
        userId: 'u-1',
        deviceId: 'dev-1',
        sessionId: 'sid-1',
        aesKey: 'aes-key',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    expect(logger.error).toHaveBeenCalledWith(
      'Sign guard: session not found for authenticated request, rejecting (user=u-1, device=dev-1, session=sid-1)',
    )
  })
})
