import type { EntityManager } from 'typeorm'
import { Buffer } from 'node:buffer'
import {
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionDuplicateSignIn,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthSharedService } from '../shared.service'

/**
 * P0-4（2026-12-10）：同设备重复登录 40109 不留孤儿 session。
 *
 * `generateAuthTokens` 的顺序是「先建 Redis 会话 → 再抢 RT 行」；RT 冲突时 PG 事务
 * 回滚，但 Redis 会话键不是事务的一部分。旧实现留下一个无人引用、TTL 与 RT 同长的
 * 会话键（AUTHZ-27）。这里钉：40109 路径必须补偿删除**本次新建的** session。
 *
 * 顺带钉 P0-2：登录签发的 AT 带 `av`，并写实时授权快照。
 */

const EM = { marker: 'entity-manager' } as unknown as EntityManager
const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'session-1'

const PAYLOAD = {
  userId: USER_ID,
  userName: 'alice',
  roleIds: ['role-a'],
  roleNames: ['admin'],
  currentRole: 'role-a',
  roleMode: 'combinable',
  currentRoleName: 'admin',
  mfaSetup: false,
  mfaVerified: false,
}

function makeService(
  options: {
    duplicateSignIn?: boolean
    realmEnforced?: boolean
    absoluteTtlSeconds?: number
    version?: number
  } = {},
) {
  const createAuthSession = vi.fn(async (..._args: unknown[]) => ({
    sessionId: SESSION_ID,
    authSessionKey: Buffer.from('session-key'),
  }))
  const revokeSession = vi.fn(async () => undefined)
  const generateJwtAccessToken = vi.fn(async () => 'access-token')
  const generateRefreshToken = vi.fn(async () => {
    if (options.duplicateSignIn === true) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }
    return 'jti-1'
  })
  const bindDeviceForUser = vi.fn(async () => ({ deviceId: DEVICE_ID }))
  const unlockOnLoginSuccess = vi.fn(async () => undefined)
  const getVersion = vi.fn(async () => options.version ?? 7)
  const setLiveSnapshot = vi.fn(async () => undefined)
  const applyNewLoginPolicy = vi.fn(async () => undefined)
  const clientPolicyService = {
    resolve: vi.fn(async () => ({
      realm: 'admin',
      clientType: options.absoluteTtlSeconds === undefined ? 'admin-web' : 'miniapp',
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 5,
      onNewLogin: 'reject',
      replaceScope: 'same_client',
      absoluteTtlSeconds: options.absoluteTtlSeconds ?? null,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      status: true,
    })),
    resolveAbsoluteTtlSeconds: vi.fn(async () => options.absoluteTtlSeconds ?? 7 * 24 * 60 * 60),
    isRealmEnforced: vi.fn(() => options.realmEnforced === true),
  }

  const service = new AuthSharedService(
    { generateJwtAccessToken } as never,
    { generateRefreshToken, applyNewLoginPolicy } as never,
    { bindDeviceForUser } as never,
    { createAuthSession, revokeSession } as never,
    { unlockOnLoginSuccess } as never,
    { getVersion, setLiveSnapshot } as never,
    clientPolicyService as never,
    { emit: vi.fn() } as never,
  )

  return {
    service,
    createAuthSession,
    revokeSession,
    generateJwtAccessToken,
    generateRefreshToken,
    applyNewLoginPolicy,
    clientPolicyService,
    setLiveSnapshot,
  }
}

describe('authSharedService.generateAuthTokens：P0-4 40109 补偿', () => {
  it('duplicateSignIn → 删除刚建的 session 并原样抛出（no-orphan-session-on-40109）', async () => {
    const mocks = makeService({ duplicateSignIn: true })

    await expect(
      mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)

    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
    expect(mocks.revokeSession).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, SESSION_ID)
    // 失败路径不写实时快照（没有成功登录）
    expect(mocks.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('成功登录 → AT 带 av + sid，并写实时授权快照', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)

    expect(result.refreshTokenJti).toBe('jti-1')
    expect(mocks.generateJwtAccessToken).toHaveBeenCalledWith({
      ...PAYLOAD,
      realm: 'admin',
      ct: 'admin-web',
      sid: SESSION_ID,
      av: 7,
    })
    expect(mocks.setLiveSnapshot).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ av: 7, roleIds: ['role-a'], roleMode: 'combinable' }),
    )
  })
})

/**
 * P1-1 / P1-2 / P1-3（2026-12-11）：登录入口的 realm 绑定与端级策略。
 *
 * - `AUTH_REALM_ENFORCE` 开启：入口 realm 与用户实体 realm 不一致 → 40121，
 *   且不得创建会话（不能留半条链）；
 * - 关闭（观察模式）：只告警并继续，AT 的 realm 仍取用户实体（权威值）；
 * - 策略读取与绝对上限进入会话记录 / RT 行。
 */
describe('authSharedService.generateAuthTokens：P1 多端内核', () => {
  const nativeContext = {
    clientType: 'miniapp',
    realm: 'app',
    isBrowser: false,
    declared: true,
  } as const

  it('aUTH_REALM_ENFORCE 开启：入口 realm 与用户 realm 不一致 → 40121 且不建会话', async () => {
    const mocks = makeService({ realmEnforced: true })

    await expect(
      mocks.service.generateAuthTokens(
        { ...PAYLOAD, realm: 'admin' } as never,
        DEVICE_ID,
        EM,
        undefined,
        nativeContext as never,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientMismatch)

    expect(mocks.createAuthSession).not.toHaveBeenCalled()
    expect(mocks.applyNewLoginPolicy).not.toHaveBeenCalled()
  })

  it('观察模式（默认）：跨 realm 登录放行，AT/RT/会话仍按用户实体 realm 与入口 clientType 落库', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(
      { ...PAYLOAD, realm: 'admin' } as never,
      DEVICE_ID,
      EM,
      undefined,
      nativeContext,
    )

    expect(result.refreshTokenJti).toBe('jti-1')

    // 会话记录带 realm/clientType/绝对上限
    expect(mocks.createAuthSession).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      undefined,
      expect.objectContaining({
        realm: 'admin',
        clientType: 'miniapp',
        absoluteExpiresAt: expect.any(Number),
      }),
    )

    // AT claims：realm 取用户实体，ct 取入口
    expect(mocks.generateJwtAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ realm: 'admin', ct: 'miniapp' }),
    )

    // RT 行：clientType + realm（绝对上限由策略解析，秒级）
    expect(mocks.generateRefreshToken).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      EM,
      expect.objectContaining({
        clientType: 'miniapp',
        realm: 'admin',
        absoluteExpiresAt: expect.any(Date),
      }),
    )
  })

  it('策略行指定的 absoluteTtlSeconds 生效（替换默认 D5）', async () => {
    const mocks = makeService({ absoluteTtlSeconds: 120 })

    await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)

    expect(mocks.clientPolicyService.resolveAbsoluteTtlSeconds).toHaveBeenCalledWith(
      expect.objectContaining({ absoluteTtlSeconds: 120 }),
    )

    const sessionMeta = mocks.createAuthSession.mock.calls[0]?.[3] as
      | { absoluteExpiresAt?: number }
      | undefined
    const ttlMs = (sessionMeta?.absoluteExpiresAt ?? 0) - Date.now()
    // 120s 允许 ±5s 时钟抖动
    expect(ttlMs).toBeGreaterThan(115_000)
    expect(ttlMs).toBeLessThanOrEqual(120_000)
  })
})

/**
 * P0（第二轮架构复审）：登录 av 竞态。
 *
 * 时序：payload 组装时读 av=1（旧角色），T1~T2 之间角色变更 bump 到 2，签发点读
 * av=2。若直接用 2 签 AT，就得到「新 av + 旧 root 角色」。正确行为：payload 携带
 * 组装前的 av，签发点复读发现不一致 → 40120 + 删除刚建的会话。
 */
describe('authSharedService.generateAuthTokens：P0 av 竞态', () => {
  it('payload.av（组装前）≠ 签发点复读值 → 40120，不签 AT 并删会话', async () => {
    const mocks = makeService({ version: 2 })

    await expect(
      mocks.service.generateAuthTokens(
        { ...PAYLOAD, realm: 'admin', av: 1 } as never,
        DEVICE_ID,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAuthzVersionStale)

    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
    expect(mocks.revokeSession).toHaveBeenCalledWith(USER_ID, DEVICE_ID, SESSION_ID)
    expect(mocks.generateJwtAccessToken).not.toHaveBeenCalled()
  })

  it('payload.av 与复读值一致 → 正常签发', async () => {
    const mocks = makeService({ version: 7 })

    await expect(
      mocks.service.generateAuthTokens(
        { ...PAYLOAD, realm: 'admin', av: 7 } as never,
        DEVICE_ID,
        EM,
      ),
    ).resolves.toMatchObject({ refreshTokenJti: 'jti-1' })

    expect(mocks.generateJwtAccessToken).toHaveBeenCalledWith(expect.objectContaining({ av: 7 }))
  })
})
