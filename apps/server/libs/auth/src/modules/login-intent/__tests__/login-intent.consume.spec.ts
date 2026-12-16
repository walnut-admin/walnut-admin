import { ClientType, Realm } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOGIN_INTENT_ATTACH_WINDOW_MS,
  LOGIN_INTENT_CLAIM_WINDOW_MS,
  LOGIN_INTENT_CONSUMED_TOMBSTONE_MS,
  LOGIN_INTENT_CONSUMING_LEASE_MS,
  LoginIntentFailureReason,
  LoginIntentState,
} from '../login-intent.types'
import {
  CONFIRMER,
  createDevice,
  createQr,
  deviceHandle,
  makeService,
  qrHandle,
  readRecord,
  stateKey,
  T0,
  verifierKey,
  WEB_CONTEXT,
} from './helpers/login-intent.fixtures'

/** 建一张已批准的 QR 票，返回句柄 / 明文 */
async function approvedQr(service: ReturnType<typeof makeService>['service']) {
  const created = await createQr(service, { replace: true })
  const handle = qrHandle(created.ticket ?? '')
  await service.attach({ handle, confirmer: CONFIRMER })
  const approved = await service.approve({ handle, confirmer: CONFIRMER })
  expect(approved.ok).toBe(true)
  return { created, handle, ticket: created.ticket ?? '' }
}

/**
 * 兑换租约：consume / complete / abort、realm 显式校验、并发单赢家、
 * CONSUMING 租约过期 fail-closed（不得回到 APPROVED）。
 */
describe('loginIntentTicketService：consume 抢占', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pending / attached / 未知 / 错误设备 / 错误 verifier 一律拒绝', async () => {
    const { service } = makeService()
    const pending = await createQr(service)
    const pendingHandle = qrHandle(pending.ticket ?? '')

    const fromPending = await service.consume({
      handle: pendingHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(fromPending.ok).toBe(false)
    if (!fromPending.ok) {
      expect(fromPending.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(fromPending.error.state).toBe(LoginIntentState.PENDING)
    }

    await service.attach({ handle: pendingHandle, confirmer: CONFIRMER })
    const fromAttached = await service.consume({
      handle: pendingHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(fromAttached.ok).toBe(false)
    if (!fromAttached.ok) {
      expect(fromAttached.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(fromAttached.error.state).toBe(LoginIntentState.ATTACHED)
    }

    const unknown = await service.consume({
      handle: qrHandle('never-issued'),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error.reason).toBe(LoginIntentFailureReason.INVALID)

    const approved = await approvedQr(service)
    const wrongDevice = await service.consume({
      handle: approved.handle,
      webDeviceId: 'd1_other',
    })
    expect(wrongDevice.ok).toBe(false)
    if (!wrongDevice.ok) {
      expect(wrongDevice.error.reason).toBe(LoginIntentFailureReason.DEVICE_MISMATCH)
    }

    const device = await createDevice(service, { replace: true })
    const intentId = device.intentId ?? ''
    const deviceHandleInput = deviceHandle(intentId, 'wrong-verifier')
    await service.attach({ handle: deviceHandle(intentId), confirmer: CONFIRMER })
    await service.approve({ handle: deviceHandle(intentId), confirmer: CONFIRMER })
    const wrongVerifier = await service.consume({
      handle: deviceHandleInput,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(wrongVerifier.ok).toBe(false)
    if (!wrongVerifier.ok) {
      expect(wrongVerifier.error.reason).toBe(LoginIntentFailureReason.INVALID)
    }
  })

  it('approved → consuming：写 owner / 租约，返回租约截止与剩余 TTL', async () => {
    const { service, redis } = makeService()
    const approved = await approvedQr(service)

    vi.setSystemTime(T0 + 5_000)
    const consumed = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return

    expect(consumed.value.view.state).toBe(LoginIntentState.CONSUMING)
    expect(consumed.value.owner).toMatch(/^[0-9a-f]{32}$/)
    expect(consumed.value.leaseUntil).toBe(T0 + 5_000 + LOGIN_INTENT_CONSUMING_LEASE_MS)
    expect(consumed.value.view.version).toBe(3)

    const raw = readRecord(redis, stateKey(approved.ticket))
    expect(raw.state).toBe(LoginIntentState.CONSUMING)
    expect(raw.consumingOwner).toBe(consumed.value.owner)
    expect(raw.consumingUntil).toBe(consumed.value.leaseUntil)
    expect(redis.expireAt(stateKey(approved.ticket))).toBe(consumed.value.view.expiresAt)
  })

  it('并发 consume：Lua 单赢家，第二个 40052', async () => {
    const { service, redis } = makeService()
    const approved = await approvedQr(service)

    const [first, second] = await Promise.all([
      service.consume({ handle: approved.handle, webDeviceId: WEB_CONTEXT.deviceId }),
      service.consume({ handle: approved.handle, webDeviceId: WEB_CONTEXT.deviceId }),
    ])

    const winners = [first, second].filter((result) => result.ok)
    const losers = [first, second].filter((result) => !result.ok)
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    const loser = losers[0]
    if (loser !== undefined && !loser.ok) {
      expect(loser.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(loser.error.state).toBe(LoginIntentState.CONSUMING)
    }

    const raw = readRecord(redis, stateKey(approved.ticket))
    expect(raw.state).toBe(LoginIntentState.CONSUMING)
    expect(raw.version).toBe(3)
  })

  it('realm 显式校验：目标 admin 票拒绝 app 确认；attach / approve 跨域拒绝', async () => {
    const { service } = makeService()
    const appConfirmer = {
      ...CONFIRMER,
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
    }

    // 显式 targetRealm=admin：app 确认端扫描/批准/消费全部 REALM_MISMATCH
    const adminTarget = await createQr(service, { targetRealm: Realm.ADMIN })
    const adminTargetHandle = qrHandle(adminTarget.ticket ?? '')
    await service.attach({ handle: adminTargetHandle, confirmer: appConfirmer })
    await service.approve({ handle: adminTargetHandle, confirmer: appConfirmer })
    const attachRealm = await service.consume({
      handle: adminTargetHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(attachRealm.ok).toBe(false)
    if (!attachRealm.ok) {
      expect(attachRealm.error.reason).toBe(LoginIntentFailureReason.REALM_MISMATCH)
      expect(attachRealm.error.state).toBe(LoginIntentState.APPROVED)
    }

    // attach=admin / approve=app：两 realm 不一致 → REALM_MISMATCH
    const appApprove = await createQr(service, { replace: true, targetRealm: Realm.ADMIN })
    const appApproveHandle = qrHandle(appApprove.ticket ?? '')
    await service.attach({ handle: appApproveHandle, confirmer: CONFIRMER })
    await service.approve({
      handle: appApproveHandle,
      confirmer: { ...CONFIRMER, realm: Realm.APP },
    })
    const approveRealm = await service.consume({
      handle: appApproveHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(approveRealm.ok).toBe(false)
    if (!approveRealm.ok) {
      expect(approveRealm.error.reason).toBe(LoginIntentFailureReason.REALM_MISMATCH)
    }
  })

  it('中立票（targetRealm=null）允许 app 确认；显式 target=app 拒绝 admin 确认', async () => {
    const { service } = makeService()
    const appConfirmer = {
      ...CONFIRMER,
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
    }

    const neutral = await createQr(service, { targetRealm: null })
    expect(neutral.view).toMatchObject({
      targetRealm: null,
      allowedRealms: [Realm.ADMIN, Realm.APP],
    })
    const neutralHandle = qrHandle(neutral.ticket ?? '')
    await service.attach({ handle: neutralHandle, confirmer: appConfirmer })
    const approved = await service.approve({ handle: neutralHandle, confirmer: appConfirmer })
    expect(approved.ok).toBe(true)
    const consumed = await service.consume({
      handle: neutralHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(consumed.ok).toBe(true)
    if (consumed.ok) {
      expect(consumed.value.view.approve?.realm).toBe(Realm.APP)
    }

    const appTarget = await createQr(service, { replace: true, targetRealm: Realm.APP })
    const appTargetHandle = qrHandle(appTarget.ticket ?? '')
    await service.attach({ handle: appTargetHandle, confirmer: CONFIRMER })
    await service.approve({ handle: appTargetHandle, confirmer: CONFIRMER })
    const denied = await service.consume({
      handle: appTargetHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.error.reason).toBe(LoginIntentFailureReason.REALM_MISMATCH)
    }
  })

  it('legacy v1 记录缺 targetRealm / allowedRealms：按 admin-only fail-safe（app 确认 → REALM_MISMATCH）', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    const appConfirmer = {
      ...CONFIRMER,
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
    }
    await service.attach({ handle, confirmer: appConfirmer })
    await service.approve({ handle, confirmer: appConfirmer })

    // 模拟旧版 v1 票：从 Redis 记录删除两个新字段
    const key = stateKey(created.ticket ?? '')
    const raw = JSON.parse(redis.getRaw(key) ?? '{}') as Record<string, unknown>
    delete raw.targetRealm
    delete raw.allowedRealms
    redis.setRaw(key, JSON.stringify(raw))

    expect(readRecord(redis, key).targetRealm).toBeUndefined()

    const consumed = await service.consume({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(consumed.ok).toBe(false)
    if (!consumed.ok) {
      expect(consumed.error.reason).toBe(LoginIntentFailureReason.REALM_MISMATCH)
    }
  })

  it('claimDeadline 到期后 consume → 40051（不回 APPROVED）', async () => {
    const { service } = makeService()
    const approved = await approvedQr(service)

    vi.setSystemTime(T0 + LOGIN_INTENT_CLAIM_WINDOW_MS)
    const result = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.reason).toBe(LoginIntentFailureReason.EXPIRED)
      expect(result.error.state).toBe(LoginIntentState.EXPIRED)
    }
  })
})

describe('loginIntentTicketService：complete / abort 租约', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('complete：CONSUMING → CONSUMED（600s tombstone）；重复兑换 40052', async () => {
    const { service, redis } = makeService()
    const approved = await approvedQr(service)
    const consumed = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return

    vi.setSystemTime(T0 + 1_000)
    const completed = await service.completeConsume({
      handle: approved.handle,
      owner: consumed.value.owner,
    })
    expect(completed.ok).toBe(true)
    if (!completed.ok) return
    expect(completed.value.view.state).toBe(LoginIntentState.CONSUMED)
    expect(completed.value.view.version).toBe(4)
    expect(redis.expireAt(stateKey(approved.ticket))).toBe(
      T0 + 1_000 + LOGIN_INTENT_CONSUMED_TOMBSTONE_MS,
    )

    const replay = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(replay.ok).toBe(false)
    if (!replay.ok) {
      expect(replay.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(replay.error.state).toBe(LoginIntentState.CONSUMED)
    }

    const status = await service.getStatus({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.value.view.state).toBe(LoginIntentState.CONSUMED)
  })

  it('device 重放：VERIFIER 随 CONSUMED tombstone 延长，过了原 TTL 仍返回 40062', async () => {
    const { service, redis } = makeService()
    const created = await createDevice(service)
    const intentId = created.intentId ?? ''
    const verifier = created.verifier ?? ''
    const handle = deviceHandle(intentId, verifier)

    await service.attach({ handle: deviceHandle(intentId), confirmer: CONFIRMER })
    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS - 1_000)
    const approved = await service.approve({
      handle: deviceHandle(intentId),
      confirmer: CONFIRMER,
    })
    expect(approved.ok).toBe(true)

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS)
    const consumed = await service.consume({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS + 1_000)
    const completed = await service.completeConsume({ handle, owner: consumed.value.owner })
    expect(completed.ok).toBe(true)
    expect(redis.expireAt(verifierKey(intentId))).toBe(
      T0 + LOGIN_INTENT_ATTACH_WINDOW_MS + 1_000 + LOGIN_INTENT_CONSUMED_TOMBSTONE_MS,
    )

    // 原 verifier TTL（claimDeadline + 10s = 189s）已过，但 CONSUMED tombstone 还在
    vi.setSystemTime(T0 + 200_000)
    const replay = await service.consume({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(replay.ok).toBe(false)
    if (!replay.ok) {
      expect(replay.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(replay.error.state).toBe(LoginIntentState.CONSUMED)
    }

    // 终态 tombstone 不被错误 verifier 的尝试计数删掉
    for (let i = 0; i < 3; i++) {
      await service.getStatus({
        handle: deviceHandle(intentId, 'wrong-verifier'),
        webDeviceId: WEB_CONTEXT.deviceId,
      })
    }
    expect(redis.getRaw(stateKey(intentId))).not.toBeNull()
    const status = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.value.view.state).toBe(LoginIntentState.CONSUMED)
  })

  it('owner 不符：complete 收敛 CONSUMED 并 LEASE_LOST；之后不可回到 APPROVED', async () => {
    const { service, redis } = makeService()
    const approved = await approvedQr(service)
    const consumed = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return

    const wrongOwner = await service.completeConsume({
      handle: approved.handle,
      owner: 'not-the-owner',
    })
    expect(wrongOwner.ok).toBe(false)
    if (!wrongOwner.ok) {
      expect(wrongOwner.error.reason).toBe(LoginIntentFailureReason.LEASE_LOST)
      expect(wrongOwner.error.state).toBe(LoginIntentState.CONSUMED)
    }
    const raw = readRecord(redis, stateKey(approved.ticket))
    expect(raw.state).toBe(LoginIntentState.CONSUMED)

    const lateAbort = await service.abortConsume({
      handle: approved.handle,
      owner: consumed.value.owner,
    })
    expect(lateAbort.ok).toBe(false)
    if (!lateAbort.ok) {
      expect(lateAbort.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(lateAbort.error.state).toBe(LoginIntentState.CONSUMED)
    }
    const after = readRecord(redis, stateKey(approved.ticket))
    expect(after.state).toBe(LoginIntentState.CONSUMED)
  })

  it('abort（同 owner + 租约内）：CONSUMING → APPROVED，可重新抢占', async () => {
    const { service, redis } = makeService()
    const approved = await approvedQr(service)
    const consumed = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return

    vi.setSystemTime(T0 + 1_000)
    const aborted = await service.abortConsume({
      handle: approved.handle,
      owner: consumed.value.owner,
    })
    expect(aborted.ok).toBe(true)
    if (!aborted.ok) return
    expect(aborted.value.view.state).toBe(LoginIntentState.APPROVED)
    expect(aborted.value.view.version).toBe(4)
    const raw = readRecord(redis, stateKey(approved.ticket))
    expect(raw.consumingOwner).toBeNull()
    expect(raw.consumingUntil).toBeNull()

    const again = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(again.ok).toBe(true)
  })

  it('租约过期：complete / abort 一律 LEASE_LOST，状态收敛 CONSUMED（fail-closed）', async () => {
    const { service, redis } = makeService()
    const approved = await approvedQr(service)
    const consumed = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
      leaseMs: 1_000,
    })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return

    vi.setSystemTime(T0 + 1_001)
    const abort = await service.abortConsume({
      handle: approved.handle,
      owner: consumed.value.owner,
    })
    expect(abort.ok).toBe(false)
    if (!abort.ok) {
      expect(abort.error.reason).toBe(LoginIntentFailureReason.LEASE_LOST)
      expect(abort.error.state).toBe(LoginIntentState.CONSUMED)
    }

    const raw = readRecord(redis, stateKey(approved.ticket))
    expect(raw.state).toBe(LoginIntentState.CONSUMED)
    expect(redis.expireAt(stateKey(approved.ticket))).toBe(
      T0 + 1_001 + LOGIN_INTENT_CONSUMED_TOMBSTONE_MS,
    )

    const lateClaim = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(lateClaim.ok).toBe(false)
    if (!lateClaim.ok) {
      expect(lateClaim.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(lateClaim.error.state).toBe(LoginIntentState.CONSUMED)
    }
  })

  it('status 看到 CONSUMING 租约过期：惰性收敛 CONSUMED（不回到可兑换）', async () => {
    const { service } = makeService()
    const approved = await approvedQr(service)
    const consumed = await service.consume({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
      leaseMs: 1_000,
    })
    expect(consumed.ok).toBe(true)

    vi.setSystemTime(T0 + 1_001)
    const status = await service.getStatus({
      handle: approved.handle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.value.view.state).toBe(LoginIntentState.CONSUMED)
  })

  it('complete / abort 入参校验：缺 owner / 未知票 → 40050 / 40060', async () => {
    const { service } = makeService()
    const approved = await approvedQr(service)

    const emptyOwner = await service.completeConsume({
      handle: approved.handle,
      owner: '',
    })
    expect(emptyOwner.ok).toBe(false)
    if (!emptyOwner.ok) expect(emptyOwner.error.reason).toBe(LoginIntentFailureReason.INVALID)

    const unknown = await service.abortConsume({
      handle: qrHandle('never-issued'),
      owner: 'owner',
    })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })
})
