import type { ILoginIntentView } from '../login-intent.types'
import { ClientType, DESKTOP_SUMMARY_VERSION, Realm } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginIntentDeviceService } from '../login-intent.device.service'
import { buildDesktopSummaryPayload } from '../login-intent.summary.service'
import { LoginIntentKind, LoginIntentState } from '../login-intent.types'

/**
 * 匿名摘要的载荷边界（ADR 0042 Decision 5）。
 *
 * `POST /auth/device/intent/summary` 不需要身份；响应任何路径都不得出现账号（原文 /
 * 掩码）、userId、token、verifier 或 deviceId。attach 只影响状态机（approve 需要），
 * 不再改变摘要字段集合。
 */

const NOW = Date.UTC(2026, 11, 13, 0, 0, 0)
const INTENT = 'intent_summary_unit-123'
const CHALLENGE = 'challenge_summary_unit-789'

const ATTACH = {
  userId: 'u_summary_1',
  realm: Realm.ADMIN,
  deviceId: 'd1_summary_attach',
  clientType: ClientType.ADMIN_DESKTOP,
  sid: 'sid_summary_1',
  at: NOW,
} as const

const VIEW: ILoginIntentView = {
  v: 1,
  kind: LoginIntentKind.DEVICE,
  state: LoginIntentState.PENDING,
  createdAt: NOW,
  attachDeadline: NOW + 120_000,
  claimDeadline: null,
  expiresAt: NOW + 120_000,
  matchCode: '123456',
  challenge: CHALLENGE,
  targetRealm: Realm.ADMIN,
  allowedRealms: [Realm.ADMIN],
  web: {
    deviceId: 'd1_summary_web',
    clientType: ClientType.ADMIN_WEB,
    origin: 'https://www.walnut-admin.com',
    uaLabel: 'Chrome 142 / Windows 11',
    region: '上海',
    ipHash: 'a'.repeat(64),
  },
  attach: null,
  approve: null,
  version: 1,
}

function makeDeviceService(view: ILoginIntentView) {
  const signSummary = vi.fn((input: Parameters<typeof buildDesktopSummaryPayload>[0]) => ({
    ...buildDesktopSummaryPayload(input),
    sig: 'unit-signature',
  }))
  const findUserByUserId = vi.fn(async () => ({ userId: ATTACH.userId, userName: 'walnut' }))
  const service = new LoginIntentDeviceService(
    { readRecord: vi.fn(async () => view) } as never,
    { assertDeviceLoginEnabled: vi.fn(async () => undefined) } as never,
    { assertSigningAvailable: vi.fn(), signSummary } as never,
    {} as never,
    {} as never,
    { findUserByUserId } as never,
    {} as never,
    {} as never,
    {} as never,
  )

  return { service, signSummary, findUserByUserId }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('buildDesktopSummaryPayload · 被签字段', () => {
  it('固定 9 个展示字段；旧 confirmerMasked 入参不再进入载荷', () => {
    const legacyInput = {
      intentId: INTENT,
      challenge: CHALLENGE,
      view: { ...VIEW, state: LoginIntentState.ATTACHED, attach: ATTACH },
      // 旧调用方残留的入参：即使传来也不能再被签名。
      confirmerMasked: 'w***n',
    }

    const payload = buildDesktopSummaryPayload(legacyInput)

    expect(Object.keys(payload)).toEqual([
      'v',
      'intentId',
      'challenge',
      'origin',
      'uaLabel',
      'region',
      'matchCode',
      'createdAt',
      'expiresAt',
    ])
    expect(payload.v).toBe(DESKTOP_SUMMARY_VERSION)
    expect(payload).not.toHaveProperty('confirmer')
    expect(JSON.stringify(payload)).not.toContain('w***n')
  })
})

describe('loginIntentDeviceService.summary · 匿名响应', () => {
  it('attach 前后摘要字段一致，且从不查询 / 返回账号', async () => {
    const pending = makeDeviceService(VIEW)
    const before = await pending.service.summary({ intentId: INTENT, challenge: CHALLENGE })

    const attached = makeDeviceService({
      ...VIEW,
      state: LoginIntentState.ATTACHED,
      attach: { ...ATTACH },
      version: 2,
    })
    const after = await attached.service.summary({ intentId: INTENT, challenge: CHALLENGE })

    // 摘要不需要账号：既不能读用户表，也不能在响应里出现账号 / 凭据字段。
    expect(pending.findUserByUserId).not.toHaveBeenCalled()
    expect(attached.findUserByUserId).not.toHaveBeenCalled()
    expect(after).toEqual(before)
    expect(Object.keys(after)).toEqual([
      'v',
      'intentId',
      'challenge',
      'origin',
      'uaLabel',
      'region',
      'matchCode',
      'createdAt',
      'expiresAt',
      'sig',
    ])

    const serialized = JSON.stringify(after)
    for (const key of ['userName', 'userNameMasked', 'userId', 'token', 'verifier', 'deviceId']) {
      expect(serialized).not.toContain(key)
    }
  })
})
