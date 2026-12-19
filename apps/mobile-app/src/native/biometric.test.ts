import type { BiometricPort } from './biometric'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createFakeBiometric,
  enabledBiometricStatus,
  makeBiometricStatus,
} from '@/app-lock/test-helpers'
import {
  BIOMETRIC_PROTOCOL_VERSION,
  canEnableBiometricLock,
  createBiometricGateway,
  emptyBiometricStatus,
  isBiometricAvailable,
  isFatalVerifyReason,
  normalizeBiometricOutcome,
  normalizeBiometricStatus,
} from './biometric'

afterEach(() => {
  vi.useRealTimers()
})

describe('biometric status normalization', () => {
  it('协议不匹配 / 形状异常 → unavailable，不猜测旧格式', () => {
    for (const raw of [null, undefined, 'nope', {}, { protocolVersion: 2 }]) {
      const status = normalizeBiometricStatus(raw)
      expect(status.supported).toBe(false)
      expect(status.enabled).toBe(false)
      expect(status.reason).toBe('UNAVAILABLE')
    }
  })

  it('归一化完整 status，并保证 enabled 需同时有 vault；unlocked 只能在 enabled 时为 true', () => {
    const status = normalizeBiometricStatus(
      enabledBiometricStatus({ unlocked: true, locked: false, apiLevel: 35, hasKey: true }),
    )
    expect(status).toMatchObject({
      protocolVersion: BIOMETRIC_PROTOCOL_VERSION,
      apiLevel: 35,
      supported: true,
      enrolled: true,
      deviceSecure: true,
      enabled: true,
      hasVault: true,
      hasKey: true,
      unlocked: true,
      locked: false,
      reason: null,
    })

    const noVault = normalizeBiometricStatus(
      makeBiometricStatus({ enabled: true, hasVault: false }),
    )
    expect(noVault.enabled).toBe(false)
    expect(noVault.unlocked).toBe(false)

    const unlockedWhileDisabled = normalizeBiometricStatus(
      makeBiometricStatus({ enabled: false, unlocked: true }),
    )
    expect(unlockedWhileDisabled.unlocked).toBe(false)
    expect(unlockedWhileDisabled.locked).toBe(false)
  })

  it('未知 reason 落 UNKNOWN；缺失 reason 为 null', () => {
    const unknown = normalizeBiometricStatus(makeBiometricStatus({ reason: 'BOGUS' as never }))
    expect(unknown.reason).toBe('UNKNOWN')
    const none = normalizeBiometricStatus(makeBiometricStatus({ reason: null }))
    expect(none.reason).toBeNull()
  })

  it('可用性门槛：强生物识别 + 已录入 + 安全锁屏；已开启则不可再开启', () => {
    const ready = makeBiometricStatus()
    expect(isBiometricAvailable(ready)).toBe(true)
    expect(canEnableBiometricLock(ready)).toBe(true)
    expect(canEnableBiometricLock(enabledBiometricStatus())).toBe(false)
    expect(
      isBiometricAvailable(makeBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED' })),
    ).toBe(false)
    expect(isBiometricAvailable(makeBiometricStatus({ deviceSecure: false }))).toBe(false)
    expect(
      isBiometricAvailable(makeBiometricStatus({ supported: false, reason: 'NO_HARDWARE' })),
    ).toBe(false)
  })
})

describe('biometric outcome normalization', () => {
  it('成功结果保留已定义标志，不泄漏任意字段', () => {
    expect(
      normalizeBiometricOutcome({ ok: true, unlocked: true, alreadyEnabled: true, secret: 'x' }),
    ).toEqual({
      ok: true,
      unlocked: true,
      alreadyEnabled: true,
    })
    expect(normalizeBiometricOutcome({ ok: true, opened: true })).toEqual({
      ok: true,
      opened: true,
    })
  })

  it('失败结果只接受已知 reason 并保留 nativeCode；未知 reason → FAILED', () => {
    expect(normalizeBiometricOutcome({ ok: false, reason: 'CANCELLED', nativeCode: 10 })).toEqual({
      ok: false,
      reason: 'CANCELLED',
      nativeCode: 10,
    })
    expect(normalizeBiometricOutcome({ ok: false, reason: 'SOMETHING_NEW' })).toEqual({
      ok: false,
      reason: 'FAILED',
    })
    expect(normalizeBiometricOutcome(null)).toEqual({ ok: false, reason: 'FAILED' })
    expect(normalizeBiometricOutcome({ ok: false })).toEqual({ ok: false, reason: 'FAILED' })
  })

  it('fatal verify 原因集合只含失效 / 篡改 / 指纹或硬件不可用', () => {
    for (const reason of [
      'INVALIDATED',
      'DECRYPT_FAILED',
      'VERIFIER_MISMATCH',
      'NOT_ENROLLED',
    ] as const) {
      expect(isFatalVerifyReason(reason)).toBe(true)
    }
    for (const reason of [
      'CANCELLED',
      'NEGATIVE_BUTTON',
      'LOCKOUT',
      'LOCKOUT_PERMANENT',
      'HW_UNAVAILABLE',
      'BUSY',
    ] as const) {
      expect(isFatalVerifyReason(reason)).toBe(false)
    }
  })
})

describe('biometric gateway', () => {
  const unavailable = emptyBiometricStatus('UNAVAILABLE')

  it('非原生（无 port）：status unavailable，所有动作 UNAVAILABLE，不抛错', async () => {
    const gateway = createBiometricGateway({ port: null })
    expect(await gateway.status()).toEqual(unavailable)
    for (const method of [
      'enable',
      'verify',
      'disable',
      'reset',
      'lock',
      'openEnrollmentSettings',
    ] as const) {
      expect(await gateway[method]()).toEqual({ ok: false, reason: 'UNAVAILABLE' })
    }
  })

  it('注入 port：status / 动作都归一化', async () => {
    const fake = createFakeBiometric(enabledBiometricStatus())
    fake.pushResult('verify', { ok: false, reason: 'CANCELLED', nativeCode: 10 })
    fake.pushResult('enable', { ok: true })

    const status = await fake.gateway.status()
    expect(status.enabled).toBe(true)
    expect(await fake.gateway.verify()).toEqual({ ok: false, reason: 'CANCELLED', nativeCode: 10 })
    expect(await fake.gateway.enable()).toEqual({ ok: true })
    expect(fake.calls).toEqual(['status', 'verify', 'enable'])
  })

  it('port 抛异常 / reject → 归一成 UNAVAILABLE，不把异常文本给 UI', async () => {
    const fake = createFakeBiometric()
    fake.pushResult('verify', new Error('native exploded'))
    fake.pushStatus(new Error('binder died'))
    expect(await fake.gateway.verify()).toEqual({ ok: false, reason: 'UNAVAILABLE' })
    expect((await fake.gateway.status()).reason).toBe('UNAVAILABLE')
  })

  it('status 超时 → UNAVAILABLE（不卡住冷启动）', async () => {
    vi.useFakeTimers()
    const port = {
      status: () => new Promise<never>(() => undefined),
    } as unknown as BiometricPort
    const gateway = createBiometricGateway({ port, statusTimeoutMs: 25 })
    const pending = gateway.status()
    await vi.advanceTimersByTimeAsync(30)
    const status = await pending
    expect(status.reason).toBe('UNAVAILABLE')
    expect(status.protocolVersion).toBe(0)
  })

  it('协议版本不匹配的 status → UNAVAILABLE', async () => {
    const fake = createFakeBiometric(makeBiometricStatus({ protocolVersion: 99 }))
    expect((await fake.gateway.status()).reason).toBe('UNAVAILABLE')
  })
})
