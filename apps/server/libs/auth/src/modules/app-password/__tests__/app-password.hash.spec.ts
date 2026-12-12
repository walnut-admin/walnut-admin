import { Buffer } from 'node:buffer'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it } from 'vitest'
import { APP_PASSWORD_IDENTITY_FORMAT, APP_PASSWORD_KDF } from '../app-password.const'
import {
  assertAppPasswordPolicy,
  fakeVerifyAppPassword,
  hashAppPassword,
  normalizeAppPassword,
  parseAppPasswordHash,
  verifyAppPassword,
} from '../app-password.hash'

describe('app-password hash（B4，Argon2id）', () => {
  it('哈希串带版本 / 算法 / 参数 / 盐 / 原始哈希，参数与常量一致', async () => {
    const payload = await hashAppPassword('correct-horse-battery')

    expect(payload.v).toBe(1)
    expect(payload.algo).toBe('argon2id')
    expect(payload.params).toEqual({
      m: APP_PASSWORD_KDF.memoryCost,
      t: APP_PASSWORD_KDF.timeCost,
      p: APP_PASSWORD_KDF.parallelism,
    })
    expect(Buffer.from(payload.salt, 'base64')).toHaveLength(APP_PASSWORD_KDF.saltLength)
    expect(Buffer.from(payload.hash, 'base64')).toHaveLength(APP_PASSWORD_KDF.outputLen)
    expect(APP_PASSWORD_IDENTITY_FORMAT).toBe('app-password-v1')
  })

  it('正确口令通过、错误口令失败', async () => {
    const payload = await hashAppPassword('correct-horse-battery')

    await expect(verifyAppPassword(payload, 'correct-horse-battery')).resolves.toBe(true)
    await expect(verifyAppPassword(payload, 'correct-horse-battery!')).resolves.toBe(false)
  })

  it('nfkc 归一后校验（全角字符与半角等价）', async () => {
    const payload = await hashAppPassword('ｐａｓｓｗｏｒｄ１２３')

    expect(normalizeAppPassword('ｐａｓｓｗｏｒｄ１２３')).toBe('password123')
    await expect(verifyAppPassword(payload, 'password123')).resolves.toBe(true)
  })

  it('损坏 / 非法格式返回 false（并跑假校验，不抛错）', async () => {
    await expect(verifyAppPassword(null, 'any-password')).resolves.toBe(false)
    await expect(verifyAppPassword({ v: 2 }, 'any-password')).resolves.toBe(false)
    await expect(
      verifyAppPassword(
        { v: 1, algo: 'argon2i', params: { m: 65536, t: 3, p: 1 }, salt: 'AAAA', hash: 'AAAA' },
        'any-password',
      ),
    ).resolves.toBe(false)
    await expect(
      verifyAppPassword(
        { v: 1, algo: 'argon2id', params: { m: 1, t: 3, p: 1 }, salt: 'AAAA', hash: 'AAAA' },
        'any-password',
      ),
    ).resolves.toBe(false)
  })

  it('parse 只接受 v1 / 参数在合理范围', async () => {
    const payload = await hashAppPassword('correct-horse-battery')

    expect(parseAppPasswordHash(payload)).not.toBeNull()
    expect(
      parseAppPasswordHash({ ...payload, params: { ...payload.params, m: 10_000_000 } }),
    ).toBeNull()
    expect(parseAppPasswordHash({ ...payload, salt: '' })).toBeNull()
  })

  it('假校验恒 false 且不抛错', async () => {
    await expect(fakeVerifyAppPassword('whatever-password-2026')).resolves.toBe(false)
  })
})

describe('app-password policy', () => {
  it('8–128 字符；过短 / 过长 40000', () => {
    expect(assertAppPasswordPolicy('12345678')).toBe('12345678')
    expect(assertAppPasswordPolicy('a'.repeat(128))).toHaveLength(128)

    expect(() => assertAppPasswordPolicy('1234567')).toThrow(WalnutAdminExceptionBadRequest)
    expect(() => assertAppPasswordPolicy('a'.repeat(129))).toThrow(WalnutAdminExceptionBadRequest)
    expect(() => assertAppPasswordPolicy(undefined)).toThrow(WalnutAdminExceptionBadRequest)
  })

  it('不得与标识相同（大小写不敏感）', () => {
    expect(() => assertAppPasswordPolicy('user@example.com', 'User@Example.com')).toThrow(
      WalnutAdminExceptionBadRequest,
    )
  })
})
