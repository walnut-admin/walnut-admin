import type { EntityManager } from 'typeorm'
import { Buffer } from 'node:buffer'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionDuplicateSignIn,
} from '@walnut-server/exceptions/business/auth'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { digestLogIdentifier } from '../log-privacy'
import { AuthSharedService } from '../shared.service'

/**
 * 同设备重复登录 40109 不留孤儿 session。
 * `generateAuthTokens` 的顺序是「先建 Redis 会话 → 再抢 RT 行」；RT 冲突时 PG 事务
 * 回滚，但 Redis 会话键不是事务的一部分。旧实现留下一个无人引用、TTL 与 RT 同长的
 * 会话键。这里钉：40109 路径必须补偿删除**本次新建的** session。
 * 顺带钉：登录签发的 AT 带 `av`，并写实时授权快照。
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
    absoluteTtlSeconds?: number
    version?: number
    jti?: string
    boundDeviceId?: string
    policyStatus?: boolean
    policyRequireCap?: boolean
    policyRequireMfa?: boolean
    policyRequireMfaSetup?: boolean
    policyClientType?: string
    policyReadFailed?: boolean
    failGenerateJwt?: boolean
    failGetVersion?: boolean
    failBindDevice?: boolean
    failUnlockOnLogin?: boolean
    failRevoke?: boolean
  } = {},
) {
  const createAuthSession = vi.fn(async (..._args: unknown[]) => ({
    sessionId: SESSION_ID,
    authSessionKey: Buffer.from('session-key'),
  }))
  const revokeSession = vi.fn(async () => {
    if (options.failRevoke === true) {
      throw new Error('revoke failed')
    }
  })
  const generateJwtAccessToken = vi.fn(async () => {
    if (options.failGenerateJwt === true) {
      throw new Error('jwt sign failed')
    }
    return 'access-token'
  })
  const generateRefreshToken = vi.fn(async () => {
    if (options.duplicateSignIn === true) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }
    return options.jti ?? 'jti-1'
  })
  const bindDeviceForUser = vi.fn(async () => {
    if (options.failBindDevice === true) {
      throw new Error('bind device failed')
    }
    return { deviceId: options.boundDeviceId ?? DEVICE_ID }
  })
  const unlockOnLoginSuccess = vi.fn(async () => {
    if (options.failUnlockOnLogin === true) {
      throw new Error('unlock failed')
    }
    return undefined
  })
  const getVersion = vi.fn(async () => {
    if (options.failGetVersion === true) {
      throw new Error('version read failed')
    }
    return options.version ?? 7
  })
  const setLiveSnapshot = vi.fn(async () => undefined)
  const applyNewLoginPolicy = vi.fn(async () => undefined)
  // 与 contract 默认一致：admin-web 要求 CAP；native 默认不要求（用例可显式覆盖）
  const policyClientType =
    options.policyClientType ?? (options.absoluteTtlSeconds === undefined ? 'admin-web' : 'miniapp')
  const policy = {
    realm: 'admin',
    clientType: policyClientType,
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: options.absoluteTtlSeconds ?? null,
    requireDevice: true,
    requireSign: true,
    requireCap: options.policyRequireCap ?? policyClientType === 'admin-web',
    requireMfa: options.policyRequireMfa ?? false,
    requireMfaSetup: options.policyRequireMfaSetup ?? false,
    status: options.policyStatus ?? true,
  }
  const clientPolicyService = {
    resolve: vi.fn(async () => policy),
    resolveWithMeta: vi.fn(async () => ({
      policy,
      readFailed: options.policyReadFailed ?? false,
      source: 'db',
      version: 1,
    })),
    resolveAbsoluteTtlSeconds: vi.fn(async () => options.absoluteTtlSeconds ?? 7 * 24 * 60 * 60),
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
    new AuthPolicyService(),
  )

  return {
    service,
    createAuthSession,
    revokeSession,
    generateJwtAccessToken,
    generateRefreshToken,
    applyNewLoginPolicy,
    bindDeviceForUser,
    unlockOnLoginSuccess,
    getVersion,
    clientPolicyService,
    setLiveSnapshot,
  }
}

describe('authSharedService.generateAuthTokens：40109 补偿', () => {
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

  it.each([
    ['AT 签发失败', { failGenerateJwt: true }],
    ['version 复读失败', { failGetVersion: true }],
    ['设备绑定失败', { failBindDevice: true }],
    ['登录即解锁失败', { failUnlockOnLogin: true }],
  ] as const)('会话创建后失败（%s）→ 补偿删除刚建 session 并原样抛出', async (_name, options) => {
    const mocks = makeService(options)

    await expect(
      mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
    ).rejects.toThrow()

    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
    expect(mocks.revokeSession).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, SESSION_ID)
    expect(mocks.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('补偿删除失败不掩盖原始错误（仍是业务错误，不是清理错误）', async () => {
    const mocks = makeService({ failBindDevice: true, failRevoke: true })
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      await expect(
        mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
      ).rejects.toThrow('bind device failed')

      expect(mocks.revokeSession).toHaveBeenCalledOnce()
      expect(warn.mock.calls.flat().map(String).join('\n')).toContain('revoke failed')
    } finally {
      warn.mockRestore()
    }
  })

  it('实时快照写失败只降级告警：不影响登录成功，也不补偿删除 session', async () => {
    const mocks = makeService()
    mocks.setLiveSnapshot.mockRejectedValueOnce(new Error('cache down'))
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      await expect(
        mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
      ).resolves.toMatchObject({ refreshTokenJti: 'jti-1' })
      expect(mocks.revokeSession).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('成功登录 → AT 带 av + sid，并写实时授权快照', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)

    expect(result.refreshTokenJti).toBe('jti-1')
    expect(mocks.generateJwtAccessToken).toHaveBeenCalledWith({
      ...PAYLOAD,
      realm: 'admin',
      ct: 'admin-web',
      mfaSetupRequired: false,
      sid: SESSION_ID,
      av: 7,
    })
    expect(mocks.setLiveSnapshot).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ av: 7, roleIds: ['role-a'], roleMode: 'combinable' }),
    )
  })

  it('策略要求 MFA（requireMfa 或 requireMfaSetup）→ AT 带 mfaSetupRequired=true', async () => {
    const byRequireMfa = makeService({ policyRequireMfa: true })
    const byRequireMfaSetup = makeService({ policyRequireMfaSetup: true })

    await byRequireMfa.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)
    await byRequireMfaSetup.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)

    expect(byRequireMfa.generateJwtAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ mfaSetupRequired: true }),
    )
    expect(byRequireMfaSetup.generateJwtAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ mfaSetupRequired: true }),
    )
  })

  it('签发时 client-policy 读失败 ⇒ 40122，且在会话/RT/设备写腿之前拒绝', async () => {
    const mocks = makeService({ policyReadFailed: true })
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      await expect(
        mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)

      expect(mocks.createAuthSession).not.toHaveBeenCalled()
      expect(mocks.applyNewLoginPolicy).not.toHaveBeenCalled()
      expect(mocks.generateJwtAccessToken).not.toHaveBeenCalled()
      expect(mocks.generateRefreshToken).not.toHaveBeenCalled()
      expect(mocks.bindDeviceForUser).not.toHaveBeenCalled()
      expect(mocks.revokeSession).not.toHaveBeenCalled()
      expect(warn.mock.calls.flat().map(String).join('\n')).toContain(
        'client policy read failed at token issuance',
      )
    } finally {
      warn.mockRestore()
    }
  })
})

/**
 * 登录入口的 realm 绑定与端级策略。
 * - 入口 realm 与用户实体 realm 不一致 → 40121（K6 起无条件），且不得创建会话；
 * - 一致时 AT/RT/会话按用户实体 realm 与入口 clientType 落库；
 * - 策略读取与绝对上限进入会话记录 / RT 行。
 */
describe('authSharedService.generateAuthTokens：多端内核', () => {
  const nativeContext = {
    clientType: 'miniapp',
    realm: 'app',
    isBrowser: false,
    declared: true,
  } as const

  it('载体不能承载用户 realm → 40121 且不建会话', async () => {
    const mocks = makeService()

    await expect(
      mocks.service.generateAuthTokens(
        { ...PAYLOAD, realm: 'app' } as never,
        DEVICE_ID,
        EM,
        undefined,
        { ...nativeContext, clientType: 'bogus' as never, isBrowser: true },
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientMismatch)

    expect(mocks.createAuthSession).not.toHaveBeenCalled()
    expect(mocks.applyNewLoginPolicy).not.toHaveBeenCalled()
  })

  it('k7c：miniapp 承载 admin 账号 → 放行并按 admin realm 落会话', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(
      { ...PAYLOAD, realm: 'admin' } as never,
      DEVICE_ID,
      EM,
      undefined,
      nativeContext,
    )

    expect(result.clientType).toBe('miniapp')
    expect(mocks.createAuthSession).toHaveBeenCalled()
  })

  it('同 realm 登录：AT/RT/会话按用户实体 realm 与入口 clientType 落库', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(
      { ...PAYLOAD, realm: 'app' } as never,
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
        realm: 'app',
        clientType: 'miniapp',
        absoluteExpiresAt: expect.any(Number),
      }),
    )

    // AT claims：realm 取用户实体，ct 取入口
    expect(mocks.generateJwtAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ realm: 'app', ct: 'miniapp' }),
    )

    // RT 行：clientType + realm（绝对上限由策略解析，秒级）
    expect(mocks.generateRefreshToken).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      EM,
      expect.objectContaining({
        clientType: 'miniapp',
        realm: 'app',
        absoluteExpiresAt: expect.any(Date),
      }),
    )
  })

  it('策略行指定的 absoluteTtlSeconds 生效（替换默认）', async () => {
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
 * 登录签发必须拒绝「不可满足」的端策略：status=false 的端签出去的会话在
 * access / refresh 都会被 40122 拦下，不能先建 session / RT；require_cap=true
 * 且载体无 capSolver 时同样在签发前拒绝。四端目前都有 CAP 通道（miniapp 经
 * WXWebAssembly 适配 cap-wx），require_cap=true 均可满足。
 */
describe('authSharedService.generateAuthTokens：端策略签发拒绝（40122）', () => {
  it('policy.status=false → 40122，且不写策略 / 不建会话 / 不签 AT/RT', async () => {
    const mocks = makeService({ policyStatus: false })

    try {
      await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect((error as { getResponse: () => { errCode: number } }).getResponse().errCode).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      )
    }

    expect(mocks.applyNewLoginPolicy).not.toHaveBeenCalled()
    expect(mocks.createAuthSession).not.toHaveBeenCalled()
    expect(mocks.generateJwtAccessToken).not.toHaveBeenCalled()
    expect(mocks.generateRefreshToken).not.toHaveBeenCalled()
  })

  it('native 端（miniapp）require_cap=true → 正常签发（WXWebAssembly cap-wx 能力可满足）', async () => {
    const mocks = makeService({
      policyClientType: 'miniapp',
      policyRequireCap: true,
      policyStatus: true,
    })

    await expect(
      mocks.service.generateAuthTokens(
        { ...PAYLOAD, realm: 'app' } as never,
        DEVICE_ID,
        EM,
        undefined,
        {
          clientType: 'miniapp',
          realm: 'app',
          isBrowser: false,
          declared: true,
        } as never,
      ),
    ).resolves.toMatchObject({ clientType: 'miniapp' })

    expect(mocks.applyNewLoginPolicy).toHaveBeenCalledOnce()
    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
  })

  it('admin-web require_cap=true → 正常签发（浏览器有 CAP 通道）', async () => {
    const mocks = makeService({
      policyClientType: 'admin-web',
      policyRequireCap: true,
      policyStatus: true,
    })

    await expect(
      mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
    ).resolves.toMatchObject({ refreshTokenJti: 'jti-1' })

    expect(mocks.applyNewLoginPolicy).toHaveBeenCalledOnce()
    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
  })

  it.each(['admin-desktop', 'mobile-app'] as const)(
    '%s require_cap=true → 正常签发（ADR 0044 标准 cap.js 能力可满足）',
    async (clientType) => {
      const mocks = makeService({
        policyClientType: clientType,
        policyRequireCap: true,
        policyStatus: true,
      })

      await expect(
        mocks.service.generateAuthTokens(
          { ...PAYLOAD, realm: 'admin' } as never,
          DEVICE_ID,
          EM,
          undefined,
          {
            clientType,
            realm: 'admin',
            isBrowser: clientType === 'admin-desktop',
            declared: true,
          } as never,
        ),
      ).resolves.toMatchObject({ clientType })

      expect(mocks.applyNewLoginPolicy).toHaveBeenCalledOnce()
      expect(mocks.createAuthSession).toHaveBeenCalledOnce()
    },
  )

  it('admin native（miniapp）status=true + require_cap=false → 正常签发', async () => {
    const mocks = makeService({
      policyClientType: 'miniapp',
      policyRequireCap: false,
      policyStatus: true,
    })

    await expect(
      mocks.service.generateAuthTokens(
        { ...PAYLOAD, realm: 'admin' } as never,
        DEVICE_ID,
        EM,
        undefined,
        {
          clientType: 'miniapp',
          realm: 'admin',
          isBrowser: false,
          declared: true,
        } as never,
      ),
    ).resolves.toMatchObject({ clientType: 'miniapp' })

    expect(mocks.applyNewLoginPolicy).toHaveBeenCalledOnce()
    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
  })
})

/**
 * 登录 av 竞态。
 * 时序：payload 组装时读 av=1（旧角色），T1~T2 之间角色变更 bump 到 2，签发点读
 * av=2。若直接用 2 签 AT，就得到「新 av + 旧 root 角色」。正确行为：payload 携带
 * 组装前的 av，签发点复读发现不一致 → 40120 + 删除刚建的会话。
 */
describe('authSharedService.generateAuthTokens：并发 av 竞态', () => {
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

/**
 * jti 就是刷新凭据、deviceId 是会话设备键 —— info 日志只允许摘要。
 * 日志落盘保留 14 天，任何能读日志的人拿到原文即可接管会话。
 */
describe('authSharedService.generateAuthTokens：日志隐私', () => {
  it('info 日志只出现 jti / deviceId 的摘要，不出现原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const RAW_JTI = 'raw-refresh-jti-secret'
    const RAW_DEVICE = 'raw-device-id-secret'

    try {
      const mocks = makeService({ jti: RAW_JTI, boundDeviceId: RAW_DEVICE })

      await mocks.service.generateAuthTokens(PAYLOAD as never, RAW_DEVICE, EM)

      const messages = logSpy.mock.calls.flatMap((call) => call.map(String)).join('\n')

      expect(messages).toContain(digestLogIdentifier(RAW_JTI))
      expect(messages).toContain(digestLogIdentifier(RAW_DEVICE))
      expect(messages).not.toContain(RAW_JTI)
      expect(messages).not.toContain(RAW_DEVICE)
    } finally {
      logSpy.mockRestore()
    }
  })
})

/**
 * 认证后「会话加密 key」（`sessionExportKey`）：
 * - **所有登录方式（含 OPAQUE）统一**：服务端签发独立随机 32B per-session key（与签名根
 *   authSessionKey 用途分离）；服务端可见（不是对服务端的 E2E 密钥）。
 * - OPAQUE 的 client-only exportKey 不参与本字段（保留未来真 E2E 扩展）。
 * 只在登录签发；refresh / MFA 轮换走 `AuthTokenRotationDTO`，不带该字段。
 */
describe('authSharedService.generateAuthTokens：sessionExportKey（会话加密 key）', () => {
  it('非 OPAQUE 登录（未传 sessionKey）→ 随机 32B base64url，独立于签名 sessionKey 且每次不同', async () => {
    const mocks = makeService()

    const first = await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)
    const second = await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)

    expect(first.sessionExportKey).toMatch(/^[\w-]{43}$/)
    expect(Buffer.from(first.sessionExportKey ?? '', 'base64url')).toHaveLength(32)
    expect(first.sessionExportKey).not.toBe(first.authSessionKey)
    expect(second.sessionExportKey).not.toBe(first.sessionExportKey)
  })

  it('opaque 登录（显式传 OPAQUE sessionKey）→ 同样返回独立随机 sessionExportKey（与会话共享 key 不同）', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(
      PAYLOAD as never,
      DEVICE_ID,
      EM,
      'opaque-shared-session-key',
    )

    // OPAQUE 的共享 sessionKey 作为签名根交给 createAuthSession（mock 固定返回，不看回显）
    expect(mocks.createAuthSession).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      'opaque-shared-session-key',
      expect.any(Object),
    )
    expect(result.sessionExportKey).toMatch(/^[\w-]{43}$/)
    expect(Buffer.from(result.sessionExportKey ?? '', 'base64url')).toHaveLength(32)
    // 独立于 OPAQUE 共享 sessionKey（后者 base64 后是 32B 字节的 base64；不同编码/不同来源）
    expect(result.sessionExportKey).not.toBe(result.authSessionKey)
  })
})
