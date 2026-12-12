import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginIntentFailureReason, LoginIntentKind, LoginIntentState } from '../login-intent.types'
import {
  CONFIRMER,
  createQr,
  makeService,
  qrHandle,
  T0,
  WEB_CONTEXT,
} from './helpers/login-intent.fixtures'

/**
 * 计划 §2.9 幂等矩阵：重复请求的返回形状 + 版本号只增不减。
 */
describe('loginIntent 幂等矩阵', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('create：同设备重复创建返回现有票（reused），不产生第二张活跃票', async () => {
    const { service, redis } = makeService()
    const first = await createQr(service)
    const second = await createQr(service)

    expect(second.reused).toBe(true)
    expect(second.intentRef).toBe(first.intentRef)
    expect(second.view.version).toBe(first.view.version)
    expect(redis.calls.filter((call) => call.tag === '-- LOGIN_INTENT:CREATE')).toHaveLength(2)
    expect(redis.keys()).toHaveLength(2)
  })

  it('status：任意次读取版本不变；迁移后才递增', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    for (let i = 0; i < 3; i++) {
      const status = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
      expect(status.ok).toBe(true)
      if (status.ok) expect(status.value.view.version).toBe(0)
    }

    await service.attach({ handle, confirmer: CONFIRMER })
    const attached = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(attached.ok).toBe(true)
    if (attached.ok) expect(attached.value.view.version).toBe(1)
  })

  it('attach / approve：同绑定重复 → 幂等；不同确认端 → 40053 / 40054', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const attach1 = await service.attach({ handle, confirmer: CONFIRMER })
    const attach2 = await service.attach({ handle, confirmer: CONFIRMER })
    expect(attach1.ok && attach2.ok).toBe(true)
    if (attach1.ok && attach2.ok) {
      expect(attach2.value.view.version).toBe(attach1.value.view.version)
    }

    const otherAttach = await service.attach({
      handle,
      confirmer: { ...CONFIRMER, userId: 'u_other' },
    })
    expect(otherAttach.ok).toBe(false)
    if (!otherAttach.ok) {
      expect(otherAttach.error.reason).toBe(LoginIntentFailureReason.ALREADY_ATTACHED)
    }

    const approve1 = await service.approve({ handle, confirmer: CONFIRMER })
    const approve2 = await service.approve({ handle, confirmer: CONFIRMER })
    expect(approve1.ok && approve2.ok).toBe(true)
    if (approve1.ok && approve2.ok) {
      expect(approve2.value.view.version).toBe(approve1.value.view.version)
      expect(approve2.value.view.state).toBe(LoginIntentState.APPROVED)
    }

    const otherApprove = await service.approve({
      handle,
      confirmer: { ...CONFIRMER, userId: 'u_other' },
    })
    expect(otherApprove.ok).toBe(false)
    if (!otherApprove.ok) {
      expect(otherApprove.error.reason).toBe(LoginIntentFailureReason.ATTACH_MISMATCH)
    }
  })

  it('并发 approve：同绑定幂等，只发生一次迁移（版本 +1）', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    await service.attach({ handle, confirmer: CONFIRMER })

    const [first, second] = await Promise.all([
      service.approve({ handle, confirmer: CONFIRMER }),
      service.approve({ handle, confirmer: CONFIRMER }),
    ])
    expect(first.ok && second.ok).toBe(true)
    if (first.ok && second.ok) {
      expect(first.value.view.state).toBe(LoginIntentState.APPROVED)
      expect(second.value.view.state).toBe(LoginIntentState.APPROVED)
      expect(first.value.view.version).toBe(2)
      expect(second.value.view.version).toBe(2)
      expect(first.value.view.claimDeadline).toBe(second.value.view.claimDeadline)
    }
  })

  it('approve：已 CONSUMED → 40052（确认端不再拿到成功）', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    await service.attach({ handle, confirmer: CONFIRMER })
    await service.approve({ handle, confirmer: CONFIRMER })
    const consumed = await service.consume({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return
    await service.completeConsume({ handle, owner: consumed.value.owner })

    const approveAgain = await service.approve({ handle, confirmer: CONFIRMER })
    expect(approveAgain.ok).toBe(false)
    if (!approveAgain.ok) {
      expect(approveAgain.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(approveAgain.error.state).toBe(LoginIntentState.CONSUMED)
    }
  })

  it('cancel：任意次；终态返回当前终态', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const first = await service.cancel({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    const second = await service.cancel({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(first.ok && second.ok).toBe(true)
    if (first.ok && second.ok) {
      expect(first.value.view.state).toBe(LoginIntentState.CANCELLED)
      expect(second.value.view.state).toBe(LoginIntentState.CANCELLED)
      expect(second.value.view.version).toBe(first.value.view.version)
    }
  })

  it('版本号单调：每次成功迁移 +1（create 0 → attach 1 → approve 2 → consume 3 → complete 4）', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    const versions: number[] = [created.view.version]

    const attach = await service.attach({ handle, confirmer: CONFIRMER })
    if (attach.ok) versions.push(attach.value.view.version)

    const approve = await service.approve({ handle, confirmer: CONFIRMER })
    if (approve.ok) versions.push(approve.value.view.version)

    const consume = await service.consume({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    if (consume.ok) versions.push(consume.value.view.version)

    const complete = await service.completeConsume({
      handle,
      owner: consume.ok ? consume.value.owner : '',
    })
    if (complete.ok) versions.push(complete.value.view.version)

    expect(versions).toEqual([0, 1, 2, 3, 4])
  })

  it('create 入参校验：非法 clientType / 空 origin / 空 ticket 受控失败', async () => {
    const { service } = makeService()

    const badClient = await service.create({
      kind: LoginIntentKind.QR,
      web: { ...WEB_CONTEXT, clientType: 'not-a-client' as never },
    })
    expect(badClient.ok).toBe(false)
    if (!badClient.ok) expect(badClient.error.reason).toBe(LoginIntentFailureReason.INVALID)

    const badOrigin = await service.create({
      kind: LoginIntentKind.QR,
      web: { ...WEB_CONTEXT, origin: '' },
    })
    expect(badOrigin.ok).toBe(false)

    const emptyHandle = await service.getStatus({
      handle: qrHandle(''),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(emptyHandle.ok).toBe(false)
  })

  it('matchCode 恒为 6 位数字；UA 标签剥控制字符并限长', async () => {
    const { service } = makeService()
    for (let i = 0; i < 20; i++) {
      const created = await createQr(service, { replace: true })
      expect(created.view.matchCode).toMatch(/^\d{6}$/)
    }

    const created = await service.create({
      kind: LoginIntentKind.QR,
      web: {
        ...WEB_CONTEXT,
        deviceId: 'd1_ua_test',
        uaLabel: `${'a'.repeat(130)}\u0000\u001F`,
      },
    })
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.value.view.web.uaLabel).toHaveLength(120)
      expect(created.value.view.web.uaLabel).not.toContain('\u0000')
    }
  })
})
