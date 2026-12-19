import type { IAccessPayloadFacts } from '../access-payload.validator'
import { Buffer } from 'node:buffer'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { ClientTypeList } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { validateAccessPayload } from '../access-payload.validator'

/**
 * K1 · AT 校验内核的 facts 回调。
 *
 * 契约：回调**不改变返回值与 401xx 语义**；consistent 的算法固定为
 * `realm 相等 && (ct 相等 || shareToken 同 realm)`（I6）。facts 只在成功返回前
 * 产出一次；所有抛错路径都不得回调。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'

const BASE_PAYLOAD: IWalnutAdminAccessTokenPayload = {
  userId: USER_ID,
  userName: 'alice',
  sid: 'sid-1',
  roleIds: ['role-a'],
  roleNames: ['admin'],
  currentRole: 'role-a',
  currentRoleName: 'admin',
  roleMode: 'combinable',
  mfaSetup: false,
  mfaVerified: false,
}

const DEVICE = { deviceId: 'device-1', source: 'cookie' as const }

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

interface IDepsOptions {
  session?: Record<string, unknown> | null
  shareToken?: boolean
  policyStatus?: boolean
  /** F-04：策略读取失败（resolveWithMeta.readFailed=true） */
  policyReadFailed?: boolean
  versionCurrent?: boolean
  snapshot?: Record<string, unknown> | null
}

function createDeps(options: IDepsOptions = {}) {
  const facts: IAccessPayloadFacts[] = []
  const calls = { share: 0, resolve: 0 }

  const deps = {
    authSessionService: {
      getAuthSessionRecord: vi.fn(async () =>
        options.session === undefined
          ? { authSessionKeyHash: Buffer.from('hash'), realm: 'admin', clientType: 'admin-web' }
          : options.session,
      ),
      revokeSession: vi.fn(async () => undefined),
    },
    cacheAuthzService: {
      isVersionCurrent: async () => options.versionCurrent ?? true,
      getLiveSnapshot: async () => options.snapshot ?? null,
    },
    clientPolicyService: {
      isShareTokenAllowed: async () => {
        calls.share += 1
        return options.shareToken ?? false
      },
      resolveWithMeta: async () => {
        calls.resolve += 1
        return {
          policy: { status: options.policyStatus ?? true },
          readFailed: options.policyReadFailed ?? false,
          source: 'default' as const,
          version: 0,
        }
      },
    },
    authPolicyService: new AuthPolicyService(),
    onFacts: (value: IAccessPayloadFacts) => facts.push(value),
  }

  return { deps: deps as never, facts, calls }
}

describe('access-payload.validator facts：一致 / 缺省兼容', () => {
  it('旧 AT 缺 realm/ct → 按 admin/admin-web 产出 facts，consistent=true，返回值原样', async () => {
    const { deps, facts, calls } = createDeps()

    const result = await validateAccessPayload(BASE_PAYLOAD, DEVICE, deps)

    expect(result).toBe(BASE_PAYLOAD)
    expect(facts).toHaveLength(1)
    expect(facts[0]?.realmFacts).toEqual({
      tokenRealm: 'admin',
      tokenClientType: 'admin-web',
      sessionRealm: 'admin',
      sessionClientType: 'admin-web',
      consistent: true,
    })
    expect(facts[0]?.realmFacts).not.toHaveProperty('derivedRealm')
    expect(facts[0]?.session).toEqual({ realm: 'admin', clientType: 'admin-web' })
    expect(facts[0]?.deviceId).toBe('device-1')
    expect(facts[0]?.sessionId).toBe('sid-1')
    // 一致时不读 shareToken 策略（保持旧实现的选择性读）
    expect(calls.share).toBe(0)
  })

  it('会话带绝对上限 → facts.session.absoluteExpiresAt 保留', async () => {
    const { deps, facts } = createDeps({
      session: {
        authSessionKeyHash: Buffer.from('hash'),
        realm: 'admin',
        clientType: 'admin-web',
        absoluteExpiresAt: Date.now() + 60_000,
      },
    })

    await validateAccessPayload(BASE_PAYLOAD, DEVICE, deps)

    expect(facts[0]?.session.absoluteExpiresAt).toBeGreaterThan(Date.now())
  })
})

describe('access-payload.validator：非法 clientType（旧 admin-mobile）一律 40121', () => {
  it('旧 admin-mobile：AT 与会话同值 → 40121，不读 shareToken / 端策略，无 facts', async () => {
    const { deps, facts, calls } = createDeps({
      shareToken: true,
      session: { realm: 'admin', clientType: 'admin-mobile' },
    })

    const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: 'admin-mobile' as never }
    const error = await validateAccessPayload(payload, DEVICE, deps).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
    expect(codeOf(error)).toBe(40121)
    expect(facts).toEqual([])
    // 早于 shareToken / 端策略 / 一致性比较：不靠画像回落判合法
    expect(calls.share).toBe(0)
    expect(calls.resolve).toBe(0)
  })

  it('仅 AT 侧 unknown ct（会话合法、shareToken=true）→ 40121，不读 shareToken 策略', async () => {
    const { deps, facts, calls } = createDeps({ shareToken: true })

    const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: 'admin-mobile' as never }
    const error = await validateAccessPayload(payload, DEVICE, deps).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
    expect(codeOf(error)).toBe(40121)
    expect(facts).toEqual([])
    expect(calls.share).toBe(0)
  })

  it('仅会话侧 unknown ct（AT 合法、shareToken=true）→ 40121，不读 shareToken 策略', async () => {
    const { deps, facts, calls } = createDeps({
      shareToken: true,
      session: { realm: 'admin', clientType: 'admin-mobile' },
    })

    const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: 'admin-web' as const }
    const error = await validateAccessPayload(payload, DEVICE, deps).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
    expect(codeOf(error)).toBe(40121)
    expect(facts).toEqual([])
    expect(calls.share).toBe(0)
  })

  it('k7c 四个合法 clientType（admin realm）→ 正常通过', async () => {
    expect(ClientTypeList).toHaveLength(4)

    for (const clientType of ClientTypeList) {
      const { deps, facts } = createDeps({ session: { realm: 'admin', clientType } })

      const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: clientType }
      const result = await validateAccessPayload(payload, DEVICE, deps)

      expect(result).toBe(payload)
      expect(facts).toHaveLength(1)
      expect(facts[0]?.realmFacts).toMatchObject({
        tokenClientType: clientType,
        sessionClientType: clientType,
        consistent: true,
      })
    }
  })

  it('旧 AT 与会话都缺省 ct → 仍按 admin-web 兼容通过', async () => {
    const { deps, facts } = createDeps({ session: { realm: 'admin' } })

    const result = await validateAccessPayload(BASE_PAYLOAD, DEVICE, deps)

    expect(result).toBe(BASE_PAYLOAD)
    expect(facts[0]?.realmFacts).toMatchObject({
      tokenRealm: 'admin',
      tokenClientType: 'admin-web',
      sessionRealm: 'admin',
      sessionClientType: 'admin-web',
      consistent: true,
    })
  })
})

describe('access-payload.validator facts：shareToken 只放宽 ct（I6）', () => {
  it('同 realm / ct 不一致 / shareToken=false → 40121，无 facts', async () => {
    const { deps, facts, calls } = createDeps()

    const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: 'admin-desktop' as const }
    await expect(validateAccessPayload(payload, DEVICE, deps)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientMismatch,
    )
    expect(facts).toEqual([])
    expect(calls.share).toBe(1)
  })

  it('同 realm / ct 不一致 / shareToken=true → consistent=true（只放宽 ct）', async () => {
    const { deps, facts } = createDeps({ shareToken: true })

    const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: 'admin-desktop' as const }
    await validateAccessPayload(payload, DEVICE, deps)

    expect(facts[0]?.realmFacts.consistent).toBe(true)
  })

  it('k7c：admin realm × miniapp / mobile-app 会话 → 放行（载体双域）', async () => {
    for (const clientType of ['miniapp', 'mobile-app'] as const) {
      const { deps, facts } = createDeps({
        session: { realm: 'admin', clientType },
      })

      const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: clientType }
      await validateAccessPayload(payload, DEVICE, deps)
      expect(facts[0]?.realmFacts.consistent).toBe(true)
    }
  })

  it('k7a：app realm × miniapp / mobile-app 会话 → 放行', async () => {
    for (const clientType of ['miniapp', 'mobile-app'] as const) {
      const { deps, facts } = createDeps({
        session: { realm: 'app', clientType },
      })

      const payload = { ...BASE_PAYLOAD, realm: 'app' as const, ct: clientType }
      const result = await validateAccessPayload(payload, DEVICE, deps)

      expect(result).toBe(payload)
      expect(facts[0]?.realmFacts).toEqual({
        tokenRealm: 'app',
        tokenClientType: clientType,
        sessionRealm: 'app',
        sessionClientType: clientType,
        consistent: true,
      })
    }
  })

  it('载体上限放开后：app realm × admin-web 会话静态放行；未知载体仍 40121', async () => {
    const allowed = createDeps({
      session: { realm: 'app', clientType: 'admin-web' },
    })
    const payload = { ...BASE_PAYLOAD, realm: 'app' as const, ct: 'admin-web' as const }
    await expect(validateAccessPayload(payload, DEVICE, allowed.deps)).resolves.toBe(payload)

    const invalid = createDeps({
      session: { realm: 'app', clientType: 'bogus' },
    })
    await expect(
      validateAccessPayload(
        { ...BASE_PAYLOAD, realm: 'app' as const, ct: 'bogus' as never },
        DEVICE,
        invalid.deps,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientMismatch)
    expect(invalid.facts).toEqual([])
  })

  it('跨 realm / shareToken=true → 40121，且不读 shareToken 策略（跨域不放宽）', async () => {
    const { deps, facts, calls } = createDeps({
      shareToken: true,
      session: { realm: 'admin', clientType: 'admin-web' },
    })

    const payload = { ...BASE_PAYLOAD, realm: 'app' as const, ct: 'miniapp' as const }
    await expect(validateAccessPayload(payload, DEVICE, deps)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientMismatch,
    )
    expect(facts).toEqual([])
    expect(calls.share).toBe(0)
  })
})

describe('access-payload.validator facts：失败路径不产出 facts，401xx 语义不变', () => {
  it('会话缺失 → 40101，无 facts', async () => {
    const { deps, facts } = createDeps({ session: null })

    await expect(validateAccessPayload(BASE_PAYLOAD, DEVICE, deps)).rejects.toBeInstanceOf(
      WalnutAdminExceptionAccessTokenExpired,
    )
    expect(facts).toEqual([])
  })

  it('av 落后 → 40120，无 facts', async () => {
    const { deps, facts } = createDeps({ versionCurrent: false })

    await expect(
      validateAccessPayload({ ...BASE_PAYLOAD, av: 1 }, DEVICE, deps),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAuthzVersionStale)
    expect(facts).toEqual([])
  })

  it('端策略停用 → 40122，无 facts', async () => {
    const { deps, facts } = createDeps({ policyStatus: false })

    await expect(validateAccessPayload(BASE_PAYLOAD, DEVICE, deps)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(facts).toEqual([])
  })

  it('端策略读失败（readFailed=true）→ 40122，不回落默认放行，无 facts', async () => {
    const { deps, facts } = createDeps({
      policyReadFailed: true,
      policyStatus: true,
      shareToken: true,
    })

    const error = await validateAccessPayload(BASE_PAYLOAD, DEVICE, deps).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(codeOf(error)).toBe(40122)
    expect(facts).toEqual([])
  })

  it('同 realm / ct 不一致 + 策略读失败 → 40122（不是 40121，share 读腿不参与放行）', async () => {
    const { deps, facts, calls } = createDeps({
      policyReadFailed: true,
      policyStatus: true,
      shareToken: true,
    })

    const payload = { ...BASE_PAYLOAD, realm: 'admin' as const, ct: 'admin-desktop' as const }
    const error = await validateAccessPayload(payload, DEVICE, deps).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(codeOf(error)).toBe(40122)
    expect(facts).toEqual([])
    // 读失败在读 shareToken 之前即拒绝：不会因共享读腿失败/默认值落到 40121 或放行
    expect(calls.share).toBe(0)
  })

  it('浏览器 AT 只带 header device → 40101，无 facts', async () => {
    const { deps, facts } = createDeps()

    await expect(
      validateAccessPayload(BASE_PAYLOAD, { deviceId: 'device-1', source: 'header' }, deps),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(facts).toEqual([])
  })
})

describe('access-payload.validator facts：payload 是快照覆盖后的最终值', () => {
  it('实时授权快照覆盖 roleNames → facts.payload 与返回值都用快照值', async () => {
    const { deps, facts } = createDeps({
      snapshot: {
        av: 0,
        roleIds: ['role-root'],
        roleNames: ['root'],
        roleMode: 'switchable',
        currentRole: 'role-root',
        currentRoleName: 'root',
        mfaSetup: true,
      },
    })

    const result = await validateAccessPayload(BASE_PAYLOAD, DEVICE, deps)

    expect(result).toMatchObject({ roleIds: ['role-root'], roleNames: ['root'], mfaSetup: true })
    expect(facts[0]?.payload).toBe(result)
  })
})
