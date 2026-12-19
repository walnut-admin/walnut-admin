import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '@walnut/contract/security'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStoreCompVerifyAuth } from '@/store/modules/component/comp-verify-auth'
import { parseSensitiveChallenge, SingletonPromiseSensitiveVerify } from '../sensitiveVerify'

/**
 * 40119 → 全局 VerifyAuth 弹窗 → 一次性 ticket → runtime 重放 的 admin 接线（Round7 task-53）。
 *
 * 之前只有共享 runtime 的 `stepUp.verify` 单测与 E2E；admin 自己的描述符解析 / 词表映射 /
 * 单飞队列 / “verified 但缺 ticket 不重放” 没有单测。这里用真实 `comp-verify-auth` store
 * （无组件实例 → outside pinia），不 mock 任何被测模块。
 */
const VALID_META = {
  needsVerification: true,
  level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
  operationType: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
  availableMethods: [WalnutAdminConstVerifyMethod.MFA, WalnutAdminConstVerifyMethod.EMAIL],
  preferredMethod: WalnutAdminConstVerifyMethod.MFA,
  challengeId: 'sc_challenge_1',
}

function verifyAuthStore() {
  return useStoreCompVerifyAuth()
}

beforeEach(() => {
  verifyAuthStore().$reset()
})

afterEach(() => {
  // 结清可能挂起的打开方；否则跨用例的 pending promise 会互相干扰。
  verifyAuthStore().onCloseVerifyAuthModal()
  verifyAuthStore().$reset()
  vi.restoreAllMocks()
})

describe('parseSensitiveChallenge：40119 描述符解析与词表映射', () => {
  it('合法 meta：保留 level / operationType / challengeId；mfa→totp，email/sms 同名', () => {
    expect(
      parseSensitiveChallenge({
        ...VALID_META,
        availableMethods: [
          WalnutAdminConstVerifyMethod.MFA,
          WalnutAdminConstVerifyMethod.EMAIL,
          WalnutAdminConstVerifyMethod.SMS,
          // server 词表里的 password 不进组件词表；未知值也应被丢弃而不是原样透传。
          WalnutAdminConstVerifyMethod.PASSWORD,
          'bogus',
          7,
        ],
      }),
    ).toEqual({
      level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
      operationType: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
      challengeId: 'sc_challenge_1',
      allowedMethods: ['totp', 'email', 'sms'],
    })
  })

  it('availableMethods 缺失 / 非数组 / 全不可映射 → allowedMethods 为空（不抛）', () => {
    for (const availableMethods of [undefined, null, 'mfa', {}, [], ['password', 'bogus']]) {
      const parsed = parseSensitiveChallenge({ ...VALID_META, availableMethods })
      expect(parsed?.allowedMethods, String(availableMethods)).toEqual([])
    }
  })

  it('challengeId 边界：128 字符接受，129 字符拒绝；空串 / 非字符串拒绝', () => {
    expect(parseSensitiveChallenge({ ...VALID_META, challengeId: 'c'.repeat(128) })).not.toBeNull()
    expect(parseSensitiveChallenge({ ...VALID_META, challengeId: 'c'.repeat(129) })).toBeNull()
    for (const challengeId of ['', 1, null, undefined]) {
      expect(
        parseSensitiveChallenge({ ...VALID_META, challengeId }),
        String(challengeId),
      ).toBeNull()
    }
  })

  it('level / operationType 必须是契约封闭值；非法值 / 缺 key / 非对象 → null', () => {
    expect(parseSensitiveChallenge({ ...VALID_META, level: 'super_critical' })).toBeNull()
    expect(parseSensitiveChallenge({ ...VALID_META, operationType: 'drop_database' })).toBeNull()
    const { level: _level, ...noLevel } = VALID_META
    const { operationType: _operationType, ...noOperationType } = VALID_META
    expect(parseSensitiveChallenge(noLevel)).toBeNull()
    expect(parseSensitiveChallenge(noOperationType)).toBeNull()
    for (const meta of [null, undefined, 'meta', 42, []]) {
      expect(parseSensitiveChallenge(meta), String(meta)).toBeNull()
    }
  })
})

describe('40119 接线（SingletonPromiseSensitiveVerify）：弹窗 / 单飞 / 一次性 ticket', () => {
  it('合法 meta：以 security 身份打开 verify 弹窗（带挑战上下文），验证成功回传 ticket + expiresAt', async () => {
    const store = verifyAuthStore()
    const openSpy = vi.spyOn(store, 'onOpenVerifyAuthModal')

    const pending = SingletonPromiseSensitiveVerify(VALID_META)

    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(store.getShow).toBe(true)
    expect(store.getOptions).toMatchObject({
      mode: 'verify',
      purpose: 'security',
      allowedMethods: ['totp', 'email'],
      sensitive: {
        level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
        operationType: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
        challengeId: 'sc_challenge_1',
      },
    })

    store.onVerifiedVerifyAuthModal({
      verified: true,
      method: 'totp',
      trusted: false,
      sensitiveTicket: 'st_ticket_1',
      sensitiveTicketExpiresAt: 1_700_000_045_000,
    })
    await expect(pending).resolves.toEqual({
      ticket: 'st_ticket_1',
      expiresAt: 1_700_000_045_000,
    })
    expect(store.getShow).toBe(false)
  })

  it('缺 expiresAt 时不伪造字段（只回 ticket）', async () => {
    const store = verifyAuthStore()
    const pending = SingletonPromiseSensitiveVerify(VALID_META)
    store.onVerifiedVerifyAuthModal({ verified: true, trusted: false, sensitiveTicket: 'st_only' })
    await expect(pending).resolves.toEqual({ ticket: 'st_only' })
  })

  it('verified=true 但缺 / 空 sensitiveTicket → null（宁可失败提示，不做无票重放）', async () => {
    for (const result of [
      { verified: true, trusted: false },
      { verified: true, trusted: false, sensitiveTicket: '' },
    ]) {
      const store = verifyAuthStore()
      const pending = SingletonPromiseSensitiveVerify(VALID_META)
      store.onVerifiedVerifyAuthModal(result)
      await expect(pending).resolves.toBeNull()
    }
  })

  it('用户取消（关弹窗）→ null，不重放；后续 40119 仍可重新打开弹窗', async () => {
    const store = verifyAuthStore()
    const openSpy = vi.spyOn(store, 'onOpenVerifyAuthModal')

    const cancelled = SingletonPromiseSensitiveVerify(VALID_META)
    store.onCloseVerifyAuthModal()
    await expect(cancelled).resolves.toBeNull()
    expect(store.getShow).toBe(false)

    const retry = SingletonPromiseSensitiveVerify(VALID_META)
    expect(openSpy).toHaveBeenCalledTimes(2)
    store.onVerifiedVerifyAuthModal({ verified: true, trusted: false, sensitiveTicket: 'st_retry' })
    await expect(retry).resolves.toEqual({ ticket: 'st_retry' })
  })

  it('meta 不可用 / 无可用验证方式：不弹窗、warn、resolve(null)', async () => {
    const store = verifyAuthStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const openSpy = vi.spyOn(store, 'onOpenVerifyAuthModal')

    await expect(
      SingletonPromiseSensitiveVerify({ ...VALID_META, challengeId: '' }),
    ).resolves.toBeNull()
    await expect(
      SingletonPromiseSensitiveVerify({ ...VALID_META, availableMethods: ['password'] }),
    ).resolves.toBeNull()

    expect(openSpy).not.toHaveBeenCalled()
    expect(store.getShow).toBe(false)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('并发 40119 单飞：共用一次弹窗；结清后所有等待方拿同一张 ticket，下次重新开', async () => {
    const store = verifyAuthStore()
    const openSpy = vi.spyOn(store, 'onOpenVerifyAuthModal')

    const first = SingletonPromiseSensitiveVerify(VALID_META)
    const second = SingletonPromiseSensitiveVerify({ ...VALID_META, challengeId: 'sc_other' })

    // 第二次 40119 复用挂起中的弹窗（不会叠两个 modal / 两次验证）。
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(store.getShow).toBe(true)

    store.onVerifiedVerifyAuthModal({
      verified: true,
      trusted: false,
      sensitiveTicket: 'st_shared',
      sensitiveTicketExpiresAt: 123,
    })
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ticket: 'st_shared', expiresAt: 123 },
      { ticket: 'st_shared', expiresAt: 123 },
    ])

    const next = SingletonPromiseSensitiveVerify(VALID_META)
    expect(openSpy).toHaveBeenCalledTimes(2)
    store.onVerifiedVerifyAuthModal({ verified: true, trusted: false, sensitiveTicket: 'st_next' })
    await expect(next).resolves.toEqual({ ticket: 'st_next' })
  })
})
