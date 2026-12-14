import { isWalnutAdminCacheKeyProtected, stripWalnutAdminCacheKey } from '@walnut-server/cache'
import { Realm } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hashLoginIntentHandle,
  LOGIN_INTENT_ATTACH_WINDOW_MS,
  LOGIN_INTENT_CLAIM_SLACK_MS,
  LOGIN_INTENT_CLAIM_WINDOW_MS,
  LOGIN_INTENT_HARD_WINDOW_MS,
  LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
  LOGIN_INTENT_WEB_INDEX_TTL_MS,
  LoginIntentFailureReason,
  LoginIntentKind,
  LoginIntentState,
} from '../login-intent.types'
import {
  attemptsKey,
  CONFIRMER,
  createDevice,
  createQr,
  deviceHandle,
  loginIntentCachePrefix,
  makeService,
  qrHandle,
  readRecord,
  stateKey,
  T0,
  verifierKey,
  WEB_CONTEXT,
  webIndexKey,
} from './helpers/login-intent.fixtures'

/**
 * 状态机：创建 / status / attach / approve / deny / cancel。
 * 时间边界以假 Date 精确覆盖 119s / 120s / 121s（计划 §2.3）。
 */
describe('loginIntentTicketService：创建与键族', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('qr 创建：ticket 只回一次；键里只有 idHash，值里没有原文', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)

    expect(created.reused).toBe(false)
    expect(created.ticket).toMatch(/^[\w-]{40,}$/)
    expect(created.intentId).toBeNull()
    expect(created.verifier).toBeNull()
    expect(created.view).toMatchObject({
      v: 1,
      kind: LoginIntentKind.QR,
      state: LoginIntentState.PENDING,
      claimDeadline: null,
      challenge: null,
      attach: null,
      approve: null,
      version: 0,
    })
    expect(created.view.matchCode).toMatch(/^\d{6}$/)
    expect(created.view.attachDeadline - created.view.createdAt).toBe(LOGIN_INTENT_ATTACH_WINDOW_MS)
    expect(created.view.expiresAt - created.view.createdAt).toBe(LOGIN_INTENT_HARD_WINDOW_MS)
    expect(created.view.web).toEqual({
      ...WEB_CONTEXT,
    })

    const keys = redis.keys()
    expect(keys).toHaveLength(2)
    const ticket = created.ticket ?? ''
    for (const key of keys) {
      expect(key.startsWith(loginIntentCachePrefix())).toBe(true)
      expect(isWalnutAdminCacheKeyProtected(stripWalnutAdminCacheKey(key))).toBe(true)
      expect(key).not.toContain(ticket)
    }

    const raw = redis.getRaw(stateKey(ticket)) ?? ''
    expect(raw).not.toContain(ticket)
    expect(raw).not.toContain(hashLoginIntentHandle(ticket))

    expect(redis.expireAt(stateKey(ticket))).toBe(T0 + LOGIN_INTENT_HARD_WINDOW_MS)
    expect(redis.expireAt(webIndexKey(WEB_CONTEXT.deviceId))).toBe(
      T0 + LOGIN_INTENT_WEB_INDEX_TTL_MS,
    )
    expect(JSON.parse(redis.getRaw(webIndexKey(WEB_CONTEXT.deviceId)) ?? '{}')).toMatchObject({
      idHash: hashLoginIntentHandle(ticket),
      kind: LoginIntentKind.QR,
      expiresAt: created.view.expiresAt,
    })
  })

  it('device 创建：verifier 只回一次，Redis 只存 sha256；challenge 公开', async () => {
    const { service, redis } = makeService()
    const created = await createDevice(service)

    expect(created.ticket).toBeNull()
    expect(created.intentId).toMatch(/^[\w-]{40,}$/)
    expect(created.verifier).toMatch(/^[\w-]{40,}$/)
    expect(created.view.challenge).toMatch(/^[\w-]{40,}$/)

    const intentId = created.intentId ?? ''
    const verifier = created.verifier ?? ''
    const stored = redis.getRaw(verifierKey(intentId))
    expect(stored).toBe(hashLoginIntentHandle(verifier))
    expect(stored).not.toBe(verifier)
    expect(redis.getRaw(stateKey(intentId))).not.toContain(verifier)
    expect(redis.getRaw(stateKey(intentId))).not.toContain(intentId)
    expect(redis.expireAt(verifierKey(intentId))).toBe(T0 + LOGIN_INTENT_HARD_WINDOW_MS)
  })

  it('同设备窗口内重复创建：幂等返回现有票，但不再返回原文', async () => {
    const { service, redis } = makeService()
    const first = await createQr(service)

    vi.setSystemTime(T0 + 5_000)
    const second = await createQr(service)

    expect(second.reused).toBe(true)
    expect(second.intentRef).toBe(first.intentRef)
    expect(second.ticket).toBeNull()
    expect(second.intentId).toBeNull()
    expect(second.verifier).toBeNull()
    expect(second.view).toEqual(first.view)
    expect(redis.keys()).toHaveLength(2)
  })

  it('replace=true：旧票 CANCELLED tombstone 120s，device 的旧 verifier 键被删', async () => {
    const { service, redis } = makeService()
    const first = await createDevice(service)
    const oldIntentId = first.intentId ?? ''
    const oldStateKey = stateKey(oldIntentId)
    const oldVerifierKey = verifierKey(oldIntentId)

    vi.setSystemTime(T0 + 5_000)
    const second = await createDevice(service, { replace: true })

    expect(second.reused).toBe(false)
    expect(second.ticket).toBeNull()
    expect(second.intentId).not.toBe(first.intentId)
    const oldRecord = readRecord(redis, oldStateKey)
    expect(oldRecord.state).toBe(LoginIntentState.CANCELLED)
    expect(oldRecord.version).toBe(first.view.version + 1)
    expect(redis.expireAt(oldStateKey)).toBe(T0 + 5_000 + LOGIN_INTENT_TERMINAL_TOMBSTONE_MS)
    expect(redis.getRaw(oldVerifierKey)).toBeNull()

    // 旧句柄立即失效；新票可正常 attach
    const attachOld = await service.attach({
      handle: deviceHandle(oldIntentId),
      confirmer: CONFIRMER,
    })
    expect(attachOld.ok).toBe(false)
    if (!attachOld.ok) expect(attachOld.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)

    const attachNew = await service.attach({
      handle: deviceHandle(second.intentId ?? ''),
      confirmer: CONFIRMER,
    })
    expect(attachNew.ok).toBe(true)
  })

  it('旧票过了 attach 窗口后重复创建：直接建新票（不要求 replace）', async () => {
    const { service, redis } = makeService()
    const first = await createQr(service)

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS + 1)
    const second = await createQr(service)

    expect(second.reused).toBe(false)
    expect(second.intentRef).not.toBe(first.intentRef)
    expect(redis.getRaw(stateKey(first.ticket ?? ''))).not.toBeNull()
    expect(redis.getRaw(stateKey(second.ticket ?? ''))).not.toBeNull()
  })

  it('同设备切换票类型：旧活跃票自动 CANCELLED（单设备只留一个活跃 intent）', async () => {
    const { service, redis } = makeService()
    const qr = await createQr(service)

    // 切到 device（不带 replace）：不能把 QR 记录当成 device 票幂等返回
    const device = await createDevice(service)
    expect(device.reused).toBe(false)
    expect(device.intentId).not.toBeNull()
    expect(device.ticket).toBeNull()
    expect(readRecord(redis, stateKey(qr.ticket ?? '')).state).toBe(LoginIntentState.CANCELLED)

    const qrAgain = await createQr(service)
    expect(qrAgain.reused).toBe(false)
    expect(qrAgain.ticket).not.toBeNull()
    expect(readRecord(redis, stateKey(device.intentId ?? '')).state).toBe(
      LoginIntentState.CANCELLED,
    )
  })
})

describe('loginIntentTicketService：status', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('发起端可轮询；版本随迁移递增', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const pending = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(pending.ok).toBe(true)
    if (pending.ok) expect(pending.value.view.version).toBe(0)

    await service.attach({ handle, confirmer: CONFIRMER })
    const attached = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(attached.ok).toBe(true)
    if (attached.ok) {
      expect(attached.value.view.state).toBe(LoginIntentState.ATTACHED)
      expect(attached.value.view.version).toBe(1)
    }
  })

  it('未知票据 / 错误 DEVICE_ID / 空句柄：统一 40050 不可见细分', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const unknown = await service.getStatus({
      handle: qrHandle('never-issued'),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error.reason).toBe(LoginIntentFailureReason.INVALID)

    const wrongDevice = await service.getStatus({ handle, webDeviceId: 'd1_other' })
    expect(wrongDevice.ok).toBe(false)
    if (!wrongDevice.ok) {
      expect(wrongDevice.error.reason).toBe(LoginIntentFailureReason.DEVICE_MISMATCH)
      expect(wrongDevice.error.state).toBeUndefined()
    }

    const empty = await service.getStatus({ handle: qrHandle(''), webDeviceId: 'd1_other' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })

  it('不匹配 DEVICE_ID 看不到过期细分：到期后仍返回 40056 且无 state', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS)
    const wrongDevice = await service.getStatus({ handle, webDeviceId: 'd1_other' })
    expect(wrongDevice.ok).toBe(false)
    if (!wrongDevice.ok) {
      expect(wrongDevice.error.reason).toBe(LoginIntentFailureReason.DEVICE_MISMATCH)
      expect(wrongDevice.error.state).toBeUndefined()
    }

    // 真正的发起端仍能看到明确的 EXPIRED
    const owner = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(owner.ok).toBe(true)
    if (owner.ok) expect(owner.value.view.state).toBe(LoginIntentState.EXPIRED)
  })

  it('device status：缺 verifier / 错 verifier 统一 40060；第三次错删票', async () => {
    const { service, redis } = makeService()
    const created = await createDevice(service)
    const intentId = created.intentId ?? ''
    const verifier = created.verifier ?? ''
    const wrong = deviceHandle(intentId, 'wrong-verifier')

    const missing = await service.getStatus({
      handle: deviceHandle(intentId),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.reason).toBe(LoginIntentFailureReason.INVALID)

    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = await service.getStatus({
        handle: wrong,
        webDeviceId: WEB_CONTEXT.deviceId,
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.reason).toBe(LoginIntentFailureReason.INVALID)
      expect(redis.getRaw(stateKey(intentId))).not.toBeNull()
    }

    const third = await service.getStatus({ handle: wrong, webDeviceId: WEB_CONTEXT.deviceId })
    expect(third.ok).toBe(false)
    if (!third.ok) expect(third.error.reason).toBe(LoginIntentFailureReason.INVALID)
    expect(redis.getRaw(stateKey(intentId))).toBeNull()
    expect(redis.getRaw(verifierKey(intentId))).toBeNull()
    expect(redis.getRaw(attemptsKey(intentId))).toBeNull()

    const correct = await service.getStatus({
      handle: deviceHandle(intentId, verifier),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(correct.ok).toBe(false)
    if (!correct.ok) expect(correct.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })

  it('119s 仍可读；120s 惰性收敛 EXPIRED（tombstone 120s）', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS - 1)
    const alive = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(alive.ok).toBe(true)
    if (alive.ok) expect(alive.value.view.state).toBe(LoginIntentState.PENDING)

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS)
    const expired = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(expired.ok).toBe(true)
    if (expired.ok) expect(expired.value.view.state).toBe(LoginIntentState.EXPIRED)
    expect(readRecord(redis, stateKey(created.ticket ?? '')).version).toBe(1)
    expect(redis.expireAt(stateKey(created.ticket ?? ''))).toBe(
      T0 + LOGIN_INTENT_ATTACH_WINDOW_MS + LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
    )
  })

  it('硬 TTL 过期后：索引仍在 → 明确 40051；索引也消失 → 40050', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    vi.setSystemTime(T0 + LOGIN_INTENT_HARD_WINDOW_MS + 1)
    const expired = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(expired.ok).toBe(false)
    if (!expired.ok) {
      expect(expired.error.reason).toBe(LoginIntentFailureReason.EXPIRED)
      expect(expired.error.state).toBe(LoginIntentState.EXPIRED)
    }

    vi.setSystemTime(T0 + LOGIN_INTENT_WEB_INDEX_TTL_MS + 1)
    const unknown = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })
})

describe('loginIntentTicketService：attach', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pending → attached；写入完整确认端绑定；同绑定幂等', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const first = await service.attach({ handle, confirmer: CONFIRMER })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.value.view.state).toBe(LoginIntentState.ATTACHED)
    expect(first.value.view.version).toBe(1)
    expect(first.value.view.attach).toEqual({ ...CONFIRMER, at: T0 })

    const second = await service.attach({ handle, confirmer: CONFIRMER })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.value.view.version).toBe(1)
    expect(second.value.view.attach).toEqual(first.value.view.attach)
  })

  it('不同确认端 40053；第三次尝试删票并返回 LIMIT', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    const other = { ...CONFIRMER, userId: 'u_other' }

    await service.attach({ handle, confirmer: CONFIRMER })

    const second = await service.attach({ handle, confirmer: other })
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.error.reason).toBe(LoginIntentFailureReason.ALREADY_ATTACHED)

    const third = await service.attach({ handle, confirmer: other })
    expect(third.ok).toBe(false)
    if (!third.ok) expect(third.error.reason).toBe(LoginIntentFailureReason.ALREADY_ATTACHED)

    const fourth = await service.attach({ handle, confirmer: other })
    expect(fourth.ok).toBe(false)
    if (!fourth.ok) {
      expect(fourth.error.reason).toBe(LoginIntentFailureReason.LIMIT)
      expect(fourth.error.state).toBeUndefined()
    }
    expect(redis.getRaw(stateKey(created.ticket ?? ''))).toBeNull()

    const status = await service.getStatus({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(status.ok).toBe(false)
    if (!status.ok) expect(status.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })

  it('attach 边界：119s 成功、120s / 121s 明确过期', async () => {
    const { service } = makeService()

    // 三张票都在 T0 创建（不同 Web 设备，避免单设备活跃票幂等互相覆盖）
    const at119 = await createQr(service, { webDeviceId: 'd1_at119' })
    const at120 = await createQr(service, { webDeviceId: 'd1_at120' })
    const at121 = await createQr(service, { webDeviceId: 'd1_at121' })

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS - 1)
    const ok119 = await service.attach({
      handle: qrHandle(at119.ticket ?? ''),
      confirmer: CONFIRMER,
    })
    expect(ok119.ok).toBe(true)

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS)
    const deny120 = await service.attach({
      handle: qrHandle(at120.ticket ?? ''),
      confirmer: CONFIRMER,
    })
    expect(deny120.ok).toBe(false)
    if (!deny120.ok) {
      expect(deny120.error.reason).toBe(LoginIntentFailureReason.EXPIRED)
      expect(deny120.error.state).toBe(LoginIntentState.EXPIRED)
    }

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS + 1_000)
    const deny121 = await service.attach({
      handle: qrHandle(at121.ticket ?? ''),
      confirmer: CONFIRMER,
    })
    expect(deny121.ok).toBe(false)
    if (!deny121.ok) expect(deny121.error.reason).toBe(LoginIntentFailureReason.EXPIRED)
  })

  it('device attach 不需要 verifier（确认端不持有 Web 秘密）', async () => {
    const { service } = makeService()
    const created = await createDevice(service)

    const result = await service.attach({
      handle: deviceHandle(created.intentId ?? ''),
      confirmer: CONFIRMER,
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.view.state).toBe(LoginIntentState.ATTACHED)
  })

  it('终态票不可 attach：CANCELLED → 40052；字段不足 → 40050', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    await service.cancel({ handle, webDeviceId: WEB_CONTEXT.deviceId })

    const cancelled = await service.attach({ handle, confirmer: CONFIRMER })
    expect(cancelled.ok).toBe(false)
    if (!cancelled.ok) {
      expect(cancelled.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(cancelled.error.state).toBe(LoginIntentState.CANCELLED)
    }

    const badConfirmer = await service.attach({
      handle: qrHandle('whatever'),
      confirmer: { ...CONFIRMER, userId: '' },
    })
    expect(badConfirmer.ok).toBe(false)
    if (!badConfirmer.ok) expect(badConfirmer.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })
})

describe('loginIntentTicketService：approve / deny', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('attached → approved；119s 批准时 expiresAt = claimDeadline + 10s', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    await service.attach({ handle, confirmer: CONFIRMER })

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS - 1_000)
    const approved = await service.approve({ handle, confirmer: CONFIRMER })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return

    const view = approved.value.view
    const claimDeadline = T0 + LOGIN_INTENT_ATTACH_WINDOW_MS - 1_000 + LOGIN_INTENT_CLAIM_WINDOW_MS
    expect(view.state).toBe(LoginIntentState.APPROVED)
    expect(view.claimDeadline).toBe(claimDeadline)
    expect(view.expiresAt).toBe(claimDeadline + LOGIN_INTENT_CLAIM_SLACK_MS)
    expect(view.expiresAt).toBeGreaterThan(T0 + LOGIN_INTENT_HARD_WINDOW_MS)
    expect(view.approve).toEqual({
      userId: CONFIRMER.userId,
      realm: Realm.ADMIN,
      method: 'confirm',
      at: claimDeadline - LOGIN_INTENT_CLAIM_WINDOW_MS,
    })
    expect(view.version).toBe(2)
  })

  it('同绑定重复 approve 幂等（版本不变）；不同绑定 40054', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    await service.attach({ handle, confirmer: CONFIRMER })

    const first = await service.approve({ handle, confirmer: CONFIRMER, method: 'totp' })
    expect(first.ok).toBe(true)

    const again = await service.approve({ handle, confirmer: CONFIRMER })
    expect(again.ok).toBe(true)
    if (first.ok && again.ok) {
      expect(again.value.view.version).toBe(first.value.view.version)
      expect(again.value.view.approve?.method).toBe('totp')
    }

    const other = await service.approve({
      handle,
      confirmer: { ...CONFIRMER, sid: 'sid_rotated' },
    })
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.error.reason).toBe(LoginIntentFailureReason.ATTACH_MISMATCH)
  })

  it('attachDeadline 到期后 approve → 40051（即使状态仍是 ATTACHED）', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')
    await service.attach({ handle, confirmer: CONFIRMER })

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS)
    const result = await service.approve({ handle, confirmer: CONFIRMER })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.reason).toBe(LoginIntentFailureReason.EXPIRED)
      expect(result.error.state).toBe(LoginIntentState.EXPIRED)
    }
  })

  it('pending 不能 approve（40052）；已拒绝再 approve（40052）', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const pending = await service.approve({ handle, confirmer: CONFIRMER })
    expect(pending.ok).toBe(false)
    if (!pending.ok) {
      expect(pending.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
      expect(pending.error.state).toBe(LoginIntentState.PENDING)
    }

    await service.attach({ handle, confirmer: CONFIRMER })
    await service.deny({ handle, confirmer: CONFIRMER })
    const denied = await service.approve({ handle, confirmer: CONFIRMER })
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)
  })

  it('device approve：延长 VERIFIER / ATTEMPTS 键 TTL 至新的 expiresAt', async () => {
    const { service, redis } = makeService()
    const created = await createDevice(service)
    const intentId = created.intentId ?? ''
    const handle = deviceHandle(intentId)
    await service.attach({ handle, confirmer: CONFIRMER })

    // 制造一次绑定失败，确保 ATTEMPTS 键已存在
    const conflict = await service.attach({
      handle,
      confirmer: { ...CONFIRMER, userId: 'u_other' },
    })
    expect(conflict.ok).toBe(false)
    expect(redis.getRaw(attemptsKey(intentId))).toBe('1')

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS - 1_000)
    const approved = await service.approve({ handle, confirmer: CONFIRMER })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return

    expect(redis.expireAt(verifierKey(intentId))).toBe(approved.value.view.expiresAt)
    expect(redis.expireAt(attemptsKey(intentId))).toBe(approved.value.view.expiresAt)
    expect(approved.value.view.expiresAt).toBeGreaterThan(T0 + LOGIN_INTENT_HARD_WINDOW_MS)
  })

  it('denied tombstone 120s；同绑定重复拒绝幂等；pending 拒绝 40052', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const pending = await service.deny({ handle, confirmer: CONFIRMER })
    expect(pending.ok).toBe(false)
    if (!pending.ok) expect(pending.error.reason).toBe(LoginIntentFailureReason.STATE_CONFLICT)

    await service.attach({ handle, confirmer: CONFIRMER })
    const denied = await service.deny({ handle, confirmer: CONFIRMER })
    expect(denied.ok).toBe(true)
    if (denied.ok) expect(denied.value.view.state).toBe(LoginIntentState.DENIED)

    const again = await service.deny({ handle, confirmer: CONFIRMER })
    expect(again.ok).toBe(true)
    if (denied.ok && again.ok) {
      expect(again.value.view.version).toBe(denied.value.view.version)
    }
    expect(redis.expireAt(stateKey(created.ticket ?? ''))).toBe(
      T0 + LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
    )

    const mismatch = await service.deny({
      handle,
      confirmer: { ...CONFIRMER, deviceId: 'd1_other' },
    })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.error.reason).toBe(LoginIntentFailureReason.ATTACH_MISMATCH)
  })
})

describe('loginIntentTicketService：cancel', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pending / approved 均可取消；重复 cancel 幂等返回当前终态', async () => {
    const { service, redis } = makeService()
    const pending = await createQr(service)
    const pendingHandle = qrHandle(pending.ticket ?? '')

    const cancelled = await service.cancel({
      handle: pendingHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(cancelled.ok).toBe(true)
    if (cancelled.ok) expect(cancelled.value.view.state).toBe(LoginIntentState.CANCELLED)

    const again = await service.cancel({
      handle: pendingHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(again.ok).toBe(true)
    if (cancelled.ok && again.ok) {
      expect(again.value.view.version).toBe(cancelled.value.view.version)
    }
    expect(redis.expireAt(stateKey(pending.ticket ?? ''))).toBe(
      T0 + LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
    )

    const approved = await createQr(service, { replace: true })
    const approvedHandle = qrHandle(approved.ticket ?? '')
    await service.attach({ handle: approvedHandle, confirmer: CONFIRMER })
    await service.approve({ handle: approvedHandle, confirmer: CONFIRMER })
    const cancelledApproved = await service.cancel({
      handle: approvedHandle,
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(cancelledApproved.ok).toBe(true)
    if (cancelledApproved.ok) {
      expect(cancelledApproved.value.view.state).toBe(LoginIntentState.CANCELLED)
    }
  })

  it('错误 DEVICE_ID → 40056；device 缺 verifier → 40060', async () => {
    const { service } = makeService()
    const created = await createQr(service)
    const handle = qrHandle(created.ticket ?? '')

    const wrongDevice = await service.cancel({ handle, webDeviceId: 'd1_other' })
    expect(wrongDevice.ok).toBe(false)
    if (!wrongDevice.ok) {
      expect(wrongDevice.error.reason).toBe(LoginIntentFailureReason.DEVICE_MISMATCH)
    }

    const device = await createDevice(service, { replace: true })
    const noVerifier = await service.cancel({
      handle: deviceHandle(device.intentId ?? ''),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(noVerifier.ok).toBe(false)
    if (!noVerifier.ok) expect(noVerifier.error.reason).toBe(LoginIntentFailureReason.INVALID)
  })

  it('过期后 cancel 返回 EXPIRED 终态（ok + tombstone），而不是「未知票据」', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)

    vi.setSystemTime(T0 + LOGIN_INTENT_ATTACH_WINDOW_MS)
    const result = await service.cancel({
      handle: qrHandle(created.ticket ?? ''),
      webDeviceId: WEB_CONTEXT.deviceId,
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.view.state).toBe(LoginIntentState.EXPIRED)
    expect(redis.expireAt(stateKey(created.ticket ?? ''))).toBe(
      T0 + LOGIN_INTENT_ATTACH_WINDOW_MS + LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
    )
  })
})

describe('loginIntentTicketService：键族与 PII', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('全流程产生的所有键都在 AUTH:INTENT: 受保护前缀内，且不含 ticket / verifier 原文', async () => {
    const { service, redis } = makeService()
    const created = await createDevice(service)
    const intentId = created.intentId ?? ''
    const verifier = created.verifier ?? ''
    const handle = deviceHandle(intentId, verifier)

    await service.attach({ handle: deviceHandle(intentId), confirmer: CONFIRMER })
    await service.approve({ handle: deviceHandle(intentId), confirmer: CONFIRMER })
    const consumed = await service.consume({ handle, webDeviceId: WEB_CONTEXT.deviceId })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return
    await service.completeConsume({
      handle,
      owner: consumed.value.owner,
    })

    const keys = redis.keys()
    expect(keys.length).toBeGreaterThanOrEqual(3)
    for (const key of keys) {
      const logical = stripWalnutAdminCacheKey(key)
      expect(logical.startsWith('AUTH:INTENT:')).toBe(true)
      expect(isWalnutAdminCacheKeyProtected(logical)).toBe(true)
      expect(logical).not.toContain(intentId)
      expect(logical).not.toContain(verifier)
      expect(redis.getRaw(key) ?? '').not.toContain(intentId)
      expect(redis.getRaw(key) ?? '').not.toContain(verifier)
    }
  })

  it('不写任何明文 ticket / verifier 到 ARGV（脚本参数仍是摘要）', async () => {
    const { service, redis } = makeService()
    const created = await createQr(service)
    const ticket = created.ticket ?? ''

    const createCall = redis.calls.find((call) => call.tag === '-- LOGIN_INTENT:CREATE')
    expect(createCall).toBeDefined()
    for (const arg of createCall?.args ?? []) {
      expect(arg).not.toBe(ticket)
    }
    for (const key of createCall?.keys ?? []) {
      expect(key).not.toContain(ticket)
    }
  })
})
