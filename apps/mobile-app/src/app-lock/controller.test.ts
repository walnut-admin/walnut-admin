import type { BiometricStatus } from '@/native/biometric'
import { describe, expect, it, vi } from 'vitest'
import { createAppLockController } from './controller'
import {
  createFakeBiometric,
  createFakeSession,
  enabledBiometricStatus,
  flushAsync,
  makeBiometricStatus,
} from './test-helpers'

function setup(options: { status?: BiometricStatus; hasSession?: boolean; graceMs?: number } = {}) {
  const fake = createFakeBiometric(options.status ?? enabledBiometricStatus())
  const fakeSession = createFakeSession(options.hasSession ?? true)
  const navigate = vi.fn(async () => undefined)
  let currentTime = 1_000_000
  const controller = createAppLockController({
    biometric: fake.gateway,
    session: fakeSession.session,
    navigateToLogin: navigate,
    now: () => currentTime,
    graceMs: options.graceMs ?? 30_000,
  })
  return {
    fake,
    fakeSession,
    navigate,
    controller,
    now: () => currentTime,
    setNow(value: number) {
      currentTime = value
    },
  }
}

describe('冷启动门禁', () => {
  it('已开启 + 有会话：初始化即 locked；忽略原生 unlocked marker 并清 marker', async () => {
    const { controller, fake } = setup({
      status: enabledBiometricStatus({ unlocked: true, locked: false }),
    })
    await controller.initialize()

    expect(controller.getState().gate).toBe('locked')
    expect(controller.getState().unlocked).toBe(false)
    expect(controller.getState().initialized).toBe(true)
    // 没有自动弹 prompt / 没有发起业务请求：只做 status + lock(marker)
    expect(fake.calls).toEqual(['status', 'lock'])
    await flushAsync()
  })

  it('已开启 + 无会话：不显示锁屏（disabled），verify 返回 NO_SESSION', async () => {
    const { controller, fake } = setup({ hasSession: false })
    await controller.initialize()
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().enabled).toBe(true)

    const outcome = await controller.verify()
    expect(outcome).toEqual({ ok: false, reason: 'NO_SESSION' })
    expect(fake.calls).not.toContain('verify')
  })

  it('未开启：disabled；verify 返回 NOT_ENABLED 且不弹系统 prompt', async () => {
    const { controller, fake } = setup({ status: makeBiometricStatus(), hasSession: true })
    await controller.initialize()
    expect(controller.getState().gate).toBe('disabled')

    const outcome = await controller.verify()
    expect(outcome).toEqual({ ok: false, reason: 'NOT_ENABLED' })
    expect(fake.calls).not.toContain('verify')
  })

  it('未初始化时 initialize 幂等；订阅只注册一次', async () => {
    const { controller, fake } = setup()
    await Promise.all([controller.initialize(), controller.initialize()])
    expect(fake.calls.filter((call) => call === 'status')).toHaveLength(1)
    expect(controller.getState().gate).toBe('locked')
  })
})

describe('开启 / 关闭指纹锁', () => {
  it('enable 成功：enabled + unlocked，无需再 verify', async () => {
    const { controller, fake } = setup({ status: makeBiometricStatus(), hasSession: true })
    await controller.initialize()
    const outcome = await controller.enableLock()
    expect(outcome.ok).toBe(true)
    expect(controller.getState().enabled).toBe(true)
    expect(controller.getState().unlocked).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
    expect(fake.calls.filter((call) => call === 'enable')).toHaveLength(1)
    expect(fake.calls).not.toContain('verify')
  })

  it('enable 被取消 / 无硬件：保持 disabled 并返回原因，可再次尝试', async () => {
    const { controller, fake } = setup({ status: makeBiometricStatus(), hasSession: true })
    await controller.initialize()

    fake.pushResult('enable', { ok: false, reason: 'CANCELLED' })
    const cancelled = await controller.enableLock()
    expect(cancelled).toEqual({ ok: false, reason: 'CANCELLED' })
    expect(controller.getState().enabled).toBe(false)
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().lastReason).toBe('CANCELLED')
    expect(controller.getState().phase).toBe('idle')

    fake.pushResult('enable', { ok: false, reason: 'NO_HARDWARE' })
    const noHardware = await controller.enableLock()
    expect(noHardware).toEqual({ ok: false, reason: 'NO_HARDWARE' })
    expect(controller.getState().enabled).toBe(false)
    expect(controller.getState().lastReason).toBe('NO_HARDWARE')

    const ok = await controller.enableLock()
    expect(ok.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
  })

  it('enable 无会话 → NO_SESSION（不调用原生）', async () => {
    const { controller, fake } = setup({ hasSession: false })
    await controller.initialize()
    expect(await controller.enableLock()).toEqual({ ok: false, reason: 'NO_SESSION' })
    expect(fake.calls).not.toContain('enable')
  })

  it('已开启时 enable 幂等（不再弹 prompt / 不重生成 key）', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    const outcome = await controller.enableLock()
    expect(outcome).toMatchObject({ ok: true, alreadyEnabled: true })
    expect(fake.calls).not.toContain('enable')
  })

  it('disable 成功：回到 disabled，不要求身份验证；失败保持原状并给原因', async () => {
    const { controller, fake } = setup()
    await controller.initialize()

    fake.pushResult('disable', { ok: false, reason: 'FAILED' })
    const failed = await controller.disableLock()
    expect(failed).toEqual({ ok: false, reason: 'FAILED' })
    expect(controller.getState().enabled).toBe(true)
    expect(controller.getState().gate).toBe('locked')
    expect(controller.getState().lastReason).toBe('FAILED')

    const ok = await controller.disableLock()
    expect(ok.ok).toBe(true)
    expect(controller.getState().enabled).toBe(false)
    expect(controller.getState().unlocked).toBe(false)
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().block).toBeNull()
    expect(fake.calls.filter((call) => call === 'disable')).toHaveLength(2)
  })

  it('无硬件 / 未录入（status 不可用）时 enable 失败不锁死：仍走普通登录', async () => {
    const { controller, fake } = setup({
      status: makeBiometricStatus({ supported: false, enrolled: false, reason: 'NO_HARDWARE' }),
      hasSession: true,
    })
    await controller.initialize()
    fake.pushResult('enable', { ok: false, reason: 'NO_HARDWARE' })
    const outcome = await controller.enableLock()
    expect(outcome).toEqual({ ok: false, reason: 'NO_HARDWARE' })
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().enabled).toBe(false)
  })
})

describe('verify 成功 / 取消 / lockout', () => {
  it('verify 成功 → unlocked；不触碰会话 / 不删 vault', async () => {
    const { controller, fake, fakeSession, navigate } = setup()
    await controller.initialize()

    const outcome = await controller.verify()
    expect(outcome.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
    expect(controller.getState().unlocked).toBe(true)
    expect(controller.getState().lastReason).toBeNull()
    expect(fakeSession.signOutCalls()).toBe(0)
    expect(fake.calls).not.toContain('reset')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('verify 取消 → 留 locked；不清会话 / 不导航；下一次 verify 仍可成功', async () => {
    const { controller, fake, fakeSession, navigate } = setup()
    await controller.initialize()

    fake.pushResult('verify', { ok: false, reason: 'CANCELLED' })
    const cancelled = await controller.verify()
    expect(cancelled).toEqual({ ok: false, reason: 'CANCELLED' })
    expect(controller.getState().gate).toBe('locked')
    expect(controller.getState().block).toBeNull()
    expect(controller.getState().lastReason).toBe('CANCELLED')
    expect(controller.getState().unlocked).toBe(false)
    expect(fakeSession.signOutCalls()).toBe(0)
    expect(navigate).not.toHaveBeenCalled()

    const retried = await controller.verify()
    expect(retried.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
  })

  it('lockout → blocked 且保留会话；blocked 时不再弹 prompt；重试成功后解锁', async () => {
    const { controller, fake, fakeSession, navigate } = setup()
    await controller.initialize()

    fake.pushResult('verify', { ok: false, reason: 'LOCKOUT', nativeCode: 7 })
    const locked = await controller.verify()
    expect(locked).toEqual({ ok: false, reason: 'LOCKOUT', nativeCode: 7 })
    expect(controller.getState().gate).toBe('blocked')
    expect(controller.getState().block).toEqual({ reason: 'lockout', source: 'prompt' })
    expect(fakeSession.signOutCalls()).toBe(0)
    expect(navigate).not.toHaveBeenCalled()

    const verifyCallsBefore = fake.calls.filter((call) => call === 'verify').length
    const again = await controller.verify()
    expect(again).toEqual({ ok: false, reason: 'LOCKOUT' })
    expect(fake.calls.filter((call) => call === 'verify')).toHaveLength(verifyCallsBefore)

    const retried = await controller.retryAfterBlock()
    expect(retried.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
    expect(controller.getState().block).toBeNull()
  })

  it('lockout_permanent → blocked；「其他方式登录」保留 vault、清会话并回登录页', async () => {
    const { controller, fake, fakeSession, navigate } = setup()
    await controller.initialize()

    fake.pushResult('verify', { ok: false, reason: 'LOCKOUT_PERMANENT' })
    await controller.verify()
    expect(controller.getState().gate).toBe('blocked')
    expect(controller.getState().block?.reason).toBe('lockout_permanent')

    await controller.useAnotherWay()
    expect(fakeSession.signOutCalls()).toBe(1)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(fake.calls).not.toContain('reset')
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().enabled).toBe(true)
    expect(controller.getState().hasSession).toBe(false)
    expect(controller.getState().notice).toContain('指纹')
    expect(controller.getState().recovering).toBe(false)

    // 重新完整登录：本次直接可用（不立刻弹指纹）；下次冷启动 / 后台超时仍会锁。
    fakeSession.setHasSession(true)
    expect(controller.getState().gate).toBe('unlocked')
    expect(controller.getState().notice).toBeNull()
  })

  it('系统 negative button（使用其他方式登录）→ 清会话回登录；保留可用 vault', async () => {
    const { controller, fake, fakeSession, navigate } = setup()
    await controller.initialize()

    fake.pushResult('verify', { ok: false, reason: 'NEGATIVE_BUTTON' })
    const outcome = await controller.verify()
    expect(outcome).toEqual({ ok: false, reason: 'NEGATIVE_BUTTON' })
    expect(fakeSession.signOutCalls()).toBe(1)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(fake.calls).not.toContain('reset')
    expect(controller.getState().enabled).toBe(true)
    expect(controller.getState().hasSession).toBe(false)
    expect(controller.getState().gate).toBe('disabled')
  })
})

describe('fatal verify（换指纹 / 清锁屏 / 密文被改 / 指纹清空）', () => {
  for (const reason of [
    'INVALIDATED',
    'DECRYPT_FAILED',
    'VERIFIER_MISMATCH',
    'NOT_ENROLLED',
  ] as const) {
    it(`${reason} → 清 vault + 清本地会话 + 导航登录 + notice，不锁死用户`, async () => {
      const { controller, fake, fakeSession, navigate } = setup()
      await controller.initialize()

      fake.pushResult('verify', { ok: false, reason })
      const outcome = await controller.verify()
      expect(outcome).toEqual({ ok: false, reason })

      expect(fake.calls).toContain('reset')
      expect(fakeSession.signOutCalls()).toBe(1)
      expect(navigate).toHaveBeenCalledTimes(1)
      expect(controller.getState().gate).toBe('disabled')
      expect(controller.getState().enabled).toBe(false)
      expect(controller.getState().hasSession).toBe(false)
      expect(controller.getState().recovering).toBe(false)
      expect(controller.getState().block).toBeNull()
      expect(controller.getState().notice).not.toBeNull()
      expect(controller.getState().notice).not.toBe('')

      // 用户可重新完整登录；下次开启指纹锁从干净状态开始。
      fakeSession.setHasSession(true)
      expect(controller.getState().gate).toBe('disabled')
      expect(controller.getState().notice).toBeNull()
      expect(controller.getState().enabled).toBe(false)
      // 重新登录后可在设置页重新开启（从 disabled 状态再次 enable 成功）。
      expect((await controller.enableLock()).ok).toBe(true)
      expect(controller.getState().gate).toBe('unlocked')
    })
  }

  it('notice 可由登录页关闭（dismissNotice）', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    fake.pushResult('verify', { ok: false, reason: 'INVALIDATED' })
    await controller.verify()
    expect(controller.getState().notice).not.toBeNull()
    controller.dismissNotice()
    expect(controller.getState().notice).toBeNull()
  })
})

describe('后台超时 / 手动锁定', () => {
  it('解锁后切后台立即 covered → 锁屏；grace 内回来恢复 unlocked', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    await controller.verify()
    expect(controller.getState().gate).toBe('unlocked')

    controller.handleAppHidden()
    expect(controller.getState().covered).toBe(true)
    expect(controller.getState().gate).toBe('locked')

    controller.handleAppVisible()
    expect(controller.getState().covered).toBe(false)
    expect(controller.getState().gate).toBe('unlocked')
    expect(controller.getState().unlocked).toBe(true)
    await flushAsync()
    expect(fake.calls.filter((call) => call === 'lock')).toHaveLength(0)
  })

  it('后台超过 grace → 回前台重新 locked + 清原生 marker + 刷新 status', async () => {
    const { controller, fake, setNow } = setup()
    await controller.initialize()
    await controller.verify()
    setNow(2_000_000)

    controller.handleAppHidden()
    setNow(2_000_000 + 30_001)
    controller.handleAppVisible()

    expect(controller.getState().gate).toBe('locked')
    expect(controller.getState().unlocked).toBe(false)
    expect(controller.getState().backgroundedAt).toBeNull()
    await flushAsync()

    expect(fake.calls).toContain('lock')
    const statusCalls = fake.calls.filter((call) => call === 'status').length
    expect(statusCalls).toBeGreaterThanOrEqual(2)

    // 回到锁屏后仍需 verify 才能恢复 unlocked。
    const outcome = await controller.verify()
    expect(outcome.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
  })

  it('解锁后手动 lockNow → locked + 清 marker；再次 verify 可解锁', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    await controller.verify()

    await controller.lockNow()
    expect(controller.getState().gate).toBe('locked')
    expect(fake.calls).toContain('lock')

    const outcome = await controller.verify()
    expect(outcome.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
  })

  it('未解锁时 lockNow 是 no-op（不重复调原生）', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    await flushAsync()
    const lockCalls = fake.calls.filter((call) => call === 'lock').length
    await controller.lockNow()
    expect(fake.calls.filter((call) => call === 'lock')).toHaveLength(lockCalls)
    expect(controller.getState().gate).toBe('locked')
  })
})

describe('会话失效 / 登出 / 状态刷新', () => {
  it('会话失效（401 等）：重置解锁但保留 enabled；重新登录不立刻弹指纹；后台超时再锁', async () => {
    const { controller, fakeSession, setNow } = setup()
    await controller.initialize()
    await controller.verify()
    expect(controller.getState().gate).toBe('unlocked')

    fakeSession.setHasSession(false)
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().enabled).toBe(true)
    expect(controller.getState().unlocked).toBe(false)

    fakeSession.setHasSession(true)
    expect(controller.getState().gate).toBe('unlocked')
    expect(controller.getState().enabled).toBe(true)

    setNow(3_000_000)
    controller.handleAppHidden()
    setNow(3_000_000 + 30_001)
    controller.handleAppVisible()
    expect(controller.getState().gate).toBe('locked')
  })

  it('会话失效后 verify 返回 NO_SESSION；不弹 prompt', async () => {
    const { controller, fake, fakeSession } = setup()
    await controller.initialize()
    fakeSession.setHasSession(false)
    expect(await controller.verify()).toEqual({ ok: false, reason: 'NO_SESSION' })
    expect(fake.calls).not.toContain('verify')
  })

  it('显式登出：清 vault + 撤 RT/清会话 + 回登录，enabled=false', async () => {
    const { controller, fake, fakeSession, navigate } = setup()
    await controller.initialize()
    await controller.verify()

    await controller.logout()
    expect(fake.calls).toContain('reset')
    expect(fakeSession.signOutCalls()).toBe(1)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(controller.getState().enabled).toBe(false)
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().hasSession).toBe(false)
    expect(controller.getState().notice).toBeNull()
  })

  it('signOut 抛错但未清会话：clearLocal 兜底，仍能完成恢复并导航', async () => {
    const { controller, fakeSession, navigate } = setup()
    await controller.initialize()
    await controller.verify()

    fakeSession.setFailSignOut(true)
    fakeSession.setSignOutClears(false)
    await controller.logout()

    expect(fakeSession.signOutCalls()).toBe(1)
    expect(fakeSession.clearLocalCalls()).toBe(1)
    expect(fakeSession.hasSession()).toBe(false)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(controller.getState().gate).toBe('disabled')
    expect(controller.getState().recovering).toBe(false)
  })

  it('status 刷新发现指纹被清空 → blocked；重新录入后 retry 完成解锁', async () => {
    const { controller, fake } = setup()
    await controller.initialize()

    fake.setStatus(enabledBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED' }))
    await controller.refreshStatus()
    expect(controller.getState().gate).toBe('blocked')
    expect(controller.getState().block).toEqual({ reason: 'not_enrolled', source: 'status' })
    expect(controller.getState().unlocked).toBe(false)

    // 仍不可用时 retry 不会弹 prompt。
    fake.pushResult('verify', { ok: true }) // 不应被消费
    const stillBlocked = await controller.retryAfterBlock()
    expect(stillBlocked.ok).toBe(false)
    expect(fake.calls).not.toContain('verify')

    fake.setStatus(enabledBiometricStatus())
    const retried = await controller.retryAfterBlock()
    expect(retried.ok).toBe(true)
    expect(controller.getState().gate).toBe('unlocked')
    expect(fake.calls).toContain('verify')
  })

  it('status 探针失败（超时 / 缺插件）不会把已开启的锁洗白成未开启', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    expect(controller.getState().gate).toBe('locked')

    fake.pushStatus(new Error('status probe failed'))
    const status = await controller.refreshStatus()
    expect(status.reason).toBe('UNAVAILABLE')
    expect(controller.getState().enabled).toBe(true)
    expect(controller.getState().gate).toBe('locked')
    expect(controller.getState().unlocked).toBe(false)
  })

  it('原生报告锁已关闭（可信 status）→ 同步为 disabled，不死锁', async () => {
    const { controller, fake } = setup()
    await controller.initialize()
    fake.setStatus(makeBiometricStatus({ enabled: false }))
    await controller.refreshStatus()
    expect(controller.getState().enabled).toBe(false)
    expect(controller.getState().gate).toBe('disabled')
  })

  it('后台回前台时状态的 enrolled 变化被发现（status 被刷新）', async () => {
    const { controller, fake, setNow } = setup()
    await controller.initialize()
    await controller.verify()
    setNow(4_000_000)
    controller.handleAppHidden()
    fake.setStatus(enabledBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED' }))
    setNow(4_000_000 + 1_000)
    controller.handleAppVisible()
    await flushAsync()
    expect(controller.getState().gate).toBe('blocked')
    expect(controller.getState().block?.reason).toBe('not_enrolled')
  })
})
