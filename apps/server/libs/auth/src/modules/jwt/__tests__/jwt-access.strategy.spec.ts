import { Buffer } from 'node:buffer'
import { Logger } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { JwtKeyRingService } from '@walnut-server/token'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { createAuthContext } from '../../context/auth-context.writer'
import { JwtAccessGuard } from '../jwt-access.guard'
import { JwtAccessTokenStrategy } from '../jwt-access.strategy'

/**
 * JWT strategy 的三层校验（按时间顺序）：
 * 1.：验签算法钉死 HS256；
 * 2.：会话键存在性（旧批）；
 * 3. /：授权版本 `av` 比对 + 实时授权快照覆盖。
 * 本文件直接驱动 strategy.authenticate（套接 passport 的 success / fail / error
 * 三出口），把「签名层通过之后」的每条判据拆成独立用例。
 */

const ACCESS_SECRET = 'jwt-access-strategy-spec-secret-0123456789'
const USER_ID = '11111111-1111-4111-8111-111111111111'

interface IStrategyOutcome {
  kind: 'success' | 'fail' | 'error'
  payload?: unknown
  auth?: IWalnutAdminAuthContext
}

interface IAuthzStub {
  versionCurrent: boolean
  snapshot: Record<string, unknown> | null
}

function createKeyRing(): JwtKeyRingService {
  const values: Record<string, unknown> = {
    'jwt.access.secret': ACCESS_SECRET,
    'jwt.access.expire': 3600,
    'jwt.access.kid': 'spec-a1',
    'jwt.access.previousKeys': undefined,
    // JwtKeyRingService 构造期同时构建 RT ring
    'jwt.refresh.secret': ACCESS_SECRET,
    'jwt.refresh.expire': 3600,
    'jwt.refresh.kid': 'spec-r1',
  }

  return new JwtKeyRingService(new JwtService({}), {
    get: (key: string) => values[key],
  } as never)
}

function createStrategy(
  options: {
    sessionHash?: boolean
    session?: { realm?: string; clientType?: string }
    policyStatus?: boolean
    policyReadFailed?: boolean
    authz?: Partial<IAuthzStub>
    metrics?: AuthMetricsService
  } = {},
) {
  // 默认：会话键 miss → 签名层通过后表现为 validate 抛 40101
  const sessionService = {
    getAuthSessionRecord: async () =>
      options.sessionHash === true
        ? {
            authSessionKeyHash: Buffer.from('hash'),
            realm: options.session?.realm ?? 'admin',
            clientType: options.session?.clientType ?? 'admin-web',
          }
        : null,
  }
  const versionChecks: Array<{ userId: string; av: number | undefined }> = []
  const authzService = {
    isVersionCurrent: async (userId: string, av: number | undefined) => {
      versionChecks.push({ userId, av })
      return options.authz?.versionCurrent ?? true
    },
    getLiveSnapshot: async () => options.authz?.snapshot ?? null,
  }
  const policyChecks: string[] = []

  return {
    strategy: new JwtAccessTokenStrategy(
      sessionService as never,
      authzService as never,
      {
        isShareTokenAllowed: async () => false,
        resolveWithMeta: async (realm: string, clientType: string) => {
          policyChecks.push(`${realm}:${clientType}`)
          return {
            policy: { status: options.policyStatus ?? true },
            readFailed: options.policyReadFailed ?? false,
            source: 'default' as const,
            version: 0,
          }
        },
      } as never,
      new AuthPolicyService(),
      createKeyRing(),
      options.metrics,
    ),
    versionChecks,
    policyChecks,
  }
}

interface IAuthenticateRequestOptions {
  /** 默认带签名 DEVICE_ID cookie；传 {} 表示浏览器端没有 cookie */
  signedCookies?: Record<string, string>
  /** 额外请求头（如非浏览器端 `x-device-id`） */
  headers?: Record<string, string>
  /** K1：请求级 AuthContext（middleware 正常会创建；不传等价于 WS / 纯单测） */
  auth?: IWalnutAdminAuthContext
}

async function authenticate(
  strategy: JwtAccessTokenStrategy,
  payload: object,
  token?: string,
  options: IAuthenticateRequestOptions = {},
) {
  const signed =
    token ??
    (await new JwtService({}).signAsync(payload, {
      secret: ACCESS_SECRET,
    }))

  return new Promise<IStrategyOutcome>((resolve) => {
    const req = {
      headers: { authorization: `Bearer ${signed}`, ...options.headers },
      signedCookies: options.signedCookies ?? {
        [WalnutAdminConstCookieKeys.DEVICE_ID]: 'device-1',
      },
      auth: options.auth,
    }

    Object.assign(strategy, {
      success: (user: unknown) => resolve({ kind: 'success', payload: user, auth: req.auth }),
      fail: (challenge: unknown) => resolve({ kind: 'fail', payload: challenge, auth: req.auth }),
      error: (error: unknown) => resolve({ kind: 'error', payload: error, auth: req.auth }),
    })

    strategy.authenticate(req as never, {})
  })
}

async function signHs512() {
  return new JwtService({}).signAsync(
    { userId: USER_ID },
    { secret: ACCESS_SECRET, algorithm: 'HS512' },
  )
}

const BASE_PAYLOAD = {
  userId: USER_ID,
  userName: 'alice',
  sid: 'sid-1',
  roleIds: ['role-a'],
  roleNames: [Role.ADMIN],
  currentRole: 'role-a',
  currentRoleName: Role.ADMIN,
  roleMode: 'combinable',
  mfaSetup: false,
  mfaVerified: false,
}

describe('jwt-access.strategy：验签算法钉死 HS256', () => {
  it('_verifOpts：algorithms 只有 HS256，ignoreExpiration 仍为 false', () => {
    const { strategy } = createStrategy()
    const opts = strategy as unknown as { _verifOpts: Record<string, unknown> }

    expect(opts._verifOpts.algorithms).toEqual(['HS256'])
    expect(opts._verifOpts.ignoreExpiration).toBe(false)
  })

  it('hS512 签发（同一把 secret）→ fail（validate 之前被算法白名单拒掉）', async () => {
    const { strategy } = createStrategy({ sessionHash: true })

    const outcome = await authenticate(strategy, {}, await signHs512())

    expect(outcome.kind).toBe('fail')
    expect(String(outcome.payload)).toMatch(/invalid algorithm/i)
  })

  it('错误 secret 伪造的 HS256 token → fail', async () => {
    const { strategy } = createStrategy({ sessionHash: true })
    const forged = await new JwtService({}).signAsync(
      { userId: 'attacker' },
      { secret: 'attacker-secret' },
    )

    const outcome = await authenticate(strategy, {}, forged)

    expect(outcome.kind).toBe('fail')
  })
})

describe('jwt-access.strategy：授权版本（撤销窗口）', () => {
  it('会话命中但 av 落后 → 40120 AUTHZ_VERSION_STALE（rejects-stale-authz-version）', async () => {
    const { strategy, versionChecks } = createStrategy({
      sessionHash: true,
      authz: { versionCurrent: false },
    })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 1 })

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionAuthzVersionStale)
    expect(versionChecks).toEqual([{ userId: USER_ID, av: 1 }])
  })

  it('av 与当前版本一致 → 放行（accepts-current-authz-version）', async () => {
    const { strategy, versionChecks } = createStrategy({ sessionHash: true })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 3 })

    expect(outcome.kind).toBe('success')
    expect(versionChecks).toEqual([{ userId: USER_ID, av: 3 }])
  })

  it('旧 AT 无 av（滚动发布窗口）→ 按 0 比对，版本未 bump 时放行', async () => {
    const { strategy } = createStrategy({ sessionHash: true })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD })

    expect(outcome.kind).toBe('success')
  })

  it('会话键缺失 → 40101，且版本检查先于会话判定', async () => {
    const { strategy, versionChecks } = createStrategy({ sessionHash: false })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 1 })

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(versionChecks).toEqual([])
  })
})

describe('jwt-access.strategy：身份一致性（realm / ct 相等 + 载体矩阵）', () => {
  it('k7c：admin realm × miniapp / mobile-app 会话 → 放行（载体双域）', async () => {
    for (const clientType of ['miniapp', 'mobile-app'] as const) {
      const { strategy } = createStrategy({
        sessionHash: true,
        session: { realm: 'admin', clientType },
      })

      const outcome = await authenticate(strategy, {
        ...BASE_PAYLOAD,
        realm: 'admin',
        ct: clientType,
      })

      expect(outcome.kind, clientType).toBe('success')
    }
  })

  it('载体上限放开后：app realm × admin-web 会话静态放行；未知载体仍 40121', async () => {
    const allowed = createStrategy({
      sessionHash: true,
      session: { realm: 'app', clientType: 'admin-web' },
    })
    const allowedOutcome = await authenticate(allowed.strategy, {
      ...BASE_PAYLOAD,
      realm: 'app',
      ct: 'admin-web',
    })
    expect(allowedOutcome.kind).toBe('success')

    const invalid = createStrategy({
      sessionHash: true,
      session: { realm: 'app', clientType: 'bogus' },
    })
    const outcome = await authenticate(invalid.strategy, {
      ...BASE_PAYLOAD,
      realm: 'app',
      ct: 'bogus' as never,
    })
    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
  })

  it('token realm × 会话 realm 不一致 → 40121 CLIENT_MISMATCH', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'miniapp' },
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'app',
      ct: 'miniapp',
    })

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
  })

  it('realm 与 client_type 一致 → 放行', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'app', clientType: 'miniapp' },
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'app',
      ct: 'miniapp',
    })

    expect(outcome.kind).toBe('success')
  })
})

describe('jwt-access.strategy：端策略停用作用于已签发 AT', () => {
  it('policy.status=false → 旧 AT 下一次请求即 40122 CLIENT_NOT_ALLOWED（不等待 AT 过期）', async () => {
    const { strategy, policyChecks } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'admin-desktop' },
      policyStatus: false,
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'admin',
      ct: 'admin-desktop',
    })

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    // 判据按会话记录（服务端权威值）读策略，不按 AT 自报端
    expect(policyChecks).toEqual(['admin:admin-desktop'])
  })

  it('policy.status=true → 放行（回归：正常端不被误拦）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'admin-web' },
      policyStatus: true,
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'admin',
      ct: 'admin-web',
    })

    expect(outcome.kind).toBe('success')
  })

  it('端策略读失败（readFailed=true）→ 40122，不回落默认策略放行', async () => {
    const { strategy, policyChecks } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'admin-desktop' },
      policyStatus: true,
      policyReadFailed: true,
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'admin',
      ct: 'admin-desktop',
    })

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    const errCode = (
      outcome.payload as { getResponse?: () => { errCode?: number } }
    )?.getResponse?.().errCode
    expect(errCode).toBe(40122)
    // 仍按会话记录（服务端权威值）读策略
    expect(policyChecks).toEqual(['admin:admin-desktop'])
  })
})

describe('jwt-access.strategy：浏览器端只认签名 DEVICE_ID cookie', () => {
  const HEADER_DEVICE = `d1_${'a'.repeat(32)}`

  it('admin-web AT + 仅 x-device-id header（无 cookie）→ 40101', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      const { strategy } = createStrategy({
        sessionHash: true,
        session: { realm: 'admin', clientType: 'admin-web' },
      })

      const outcome = await authenticate(
        strategy,
        { ...BASE_PAYLOAD, realm: 'admin', ct: 'admin-web' },
        undefined,
        { signedCookies: {}, headers: { 'x-device-id': HEADER_DEVICE } },
      )

      expect(outcome.kind).toBe('error')
      expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
      expect(warnSpy.mock.calls.flatMap((call) => call.map(String)).join('\n')).toContain(
        'x-device-id',
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('admin-desktop AT + 仅 header（无 cookie）→ 40101（桌面壳同样必须带签名 cookie）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'admin-desktop' },
    })

    const outcome = await authenticate(
      strategy,
      { ...BASE_PAYLOAD, realm: 'admin', ct: 'admin-desktop' },
      undefined,
      { signedCookies: {}, headers: { 'x-device-id': HEADER_DEVICE } },
    )

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
  })

  it('miniapp AT + x-device-id header → 通过（非浏览器端没有 cookie jar）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'app', clientType: 'miniapp' },
    })

    const outcome = await authenticate(
      strategy,
      { ...BASE_PAYLOAD, realm: 'app', ct: 'miniapp' },
      undefined,
      { signedCookies: {}, headers: { 'x-device-id': HEADER_DEVICE } },
    )

    expect(outcome.kind).toBe('success')
  })

  it('admin-web AT + 签名 DEVICE_ID cookie → 通过（默认浏览器通道）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'admin-web' },
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'admin',
      ct: 'admin-web',
    })

    expect(outcome.kind).toBe('success')
  })
})

describe('jwt-access.strategy：实时授权快照覆盖', () => {
  it('快照存在 → request.user 的角色/角色模式/当前角色/mfaSetup 全部来自快照（live membership）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      authz: {
        versionCurrent: true,
        snapshot: {
          av: 2,
          roleIds: ['role-root'],
          roleNames: [Role.ROOT],
          roleMode: 'switchable',
          currentRole: 'role-root',
          currentRoleName: Role.ROOT,
          mfaSetup: true,
        },
      },
    })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 2 })

    expect(outcome.kind).toBe('success')
    expect(outcome.payload).toMatchObject({
      roleIds: ['role-root'],
      roleNames: [Role.ROOT],
      roleMode: 'switchable',
      currentRole: 'role-root',
      currentRoleName: Role.ROOT,
      mfaSetup: true,
      // 非授权字段仍来自 AT
      userId: USER_ID,
      sid: 'sid-1',
    })
  })

  it('快照 av 与 AT av 不一致 → 忽略快照、回退 payload（防旧快照覆盖新 AT）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      authz: {
        versionCurrent: true,
        snapshot: {
          av: 1,
          roleIds: ['role-root'],
          roleNames: [Role.ROOT],
          roleMode: 'switchable',
          currentRole: 'role-root',
          currentRoleName: Role.ROOT,
          mfaSetup: true,
        },
      },
    })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 2 })

    expect(outcome.kind).toBe('success')
    // 旧快照（av=1）必须被忽略：角色仍来自当前 AT（av=2）
    expect(outcome.payload).toMatchObject({
      roleIds: ['role-a'],
      roleNames: [Role.ADMIN],
      currentRoleName: Role.ADMIN,
    })
  })

  it('快照缺失 → 回退 AT payload（滚动发布兼容，不放大也不收窄权限）', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      authz: { versionCurrent: true, snapshot: null },
    })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 0 })

    expect(outcome.kind).toBe('success')
    expect(outcome.payload).toMatchObject({
      userId: USER_ID,
      roleIds: ['role-a'],
      roleNames: [Role.ADMIN],
      currentRoleName: Role.ADMIN,
    })
  })
})

describe('jwt-access.strategy：2A 按 kid 选 AT key', () => {
  function providerOf(strategy: JwtAccessTokenStrategy) {
    return (
      strategy as unknown as {
        _secretOrKeyProvider: (
          request: unknown,
          rawJwtToken: string,
          done: (error: unknown, secret?: string) => void,
        ) => void
      }
    )._secretOrKeyProvider
  }

  it('缺 kid 的旧 AT → current secret（阶段一兼容）', async () => {
    const token = await new JwtService({}).signAsync(BASE_PAYLOAD, { secret: ACCESS_SECRET })
    const done = vi.fn()

    providerOf(createStrategy().strategy)({}, token, done)

    expect(done).toHaveBeenCalledWith(null, ACCESS_SECRET)
  })

  it('未知 kid → done(Error)，由 JwtAccessGuard 收敛为 40101', async () => {
    const token = await new JwtService({}).signAsync(BASE_PAYLOAD, {
      secret: ACCESS_SECRET,
      keyid: 'k404',
    })
    const done = vi.fn()

    providerOf(createStrategy().strategy)({}, token, done)

    expect(done.mock.calls[0]?.[0]).toBeInstanceOf(Error)
    expect(done.mock.calls[0]?.[0]?.message).toMatch(/unknown kid/i)
  })
})

describe('jwt-access.guard：保留 40120 独立语义', () => {
  it('validate 抛 AuthzVersionStale → handleRequest 原样抛出（不被收敛成 40101）', () => {
    const guard = new JwtAccessGuard({
      getAllAndOverride: () => false,
    } as never)
    const context = {
      getHandler: () => function guardSpecHandler() {},
      getClass: () => class GuardSpecController {},
    } as never

    expect(() =>
      guard.handleRequest(new WalnutAdminExceptionAuthzVersionStale(), null, undefined, context),
    ).toThrow(WalnutAdminExceptionAuthzVersionStale)
  })

  it('其它错误仍收敛为 40101（不泄漏内部错误形态）', () => {
    const guard = new JwtAccessGuard({
      getAllAndOverride: () => false,
    } as never)
    const context = {
      getHandler: () => function guardSpecHandler() {},
      getClass: () => class GuardSpecController {},
    } as never

    expect(() => guard.handleRequest(new Error('boom'), null, undefined, context)).toThrow(
      WalnutAdminExceptionAccessTokenExpired,
    )
  })
})

describe('r3-b0：HTTP 侧 4012x 指标（scope=http）', () => {
  async function readSecurityErrors(metricsService: MetricsService) {
    const data = (await metricsService
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.securityErrors)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    return data.values
  }

  it('av 落后 → security_errors_total{code=40120,scope=http} +1', async () => {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const { strategy } = createStrategy({
      sessionHash: true,
      authz: { versionCurrent: false },
      metrics: authMetrics,
    })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 1 })

    expect(outcome.kind).toBe('error')
    expect(await readSecurityErrors(metricsService)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { code: '40120', scope: 'http' }, value: 1 }),
      ]),
    )
  })

  it('端策略停用 → 40122 计数（客户端不匹配 40121 走同一出口）', async () => {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const { strategy } = createStrategy({
      sessionHash: true,
      policyStatus: false,
      metrics: authMetrics,
    })

    const outcome = await authenticate(strategy, BASE_PAYLOAD)

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(await readSecurityErrors(metricsService)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { code: '40122', scope: 'http' }, value: 1 }),
      ]),
    )
  })
})

describe('认证事实层：JWT 成功后写 AuthContext facts', () => {
  it('成功 → subject / session / realmFacts 写入，stage=post-auth', async () => {
    const auth = createAuthContext({ requestId: 'req-1', method: 'GET', path: '/spec' })
    const { strategy } = createStrategy({
      sessionHash: true,
      authz: {
        versionCurrent: true,
        snapshot: {
          av: 2,
          roleIds: ['role-root'],
          roleNames: [Role.ROOT],
          roleMode: 'switchable',
          currentRole: 'role-root',
          currentRoleName: Role.ROOT,
          mfaSetup: true,
        },
      },
    })

    const outcome = await authenticate(
      strategy,
      { ...BASE_PAYLOAD, av: 2, realm: 'admin', ct: 'admin-web' },
      undefined,
      { auth },
    )

    expect(outcome.kind).toBe('success')
    expect(auth.stage).toBe('post-auth')
    expect(auth.subject).toEqual({
      userId: USER_ID,
      sessionId: 'sid-1',
      deviceId: 'device-1',
      realm: 'admin',
      clientType: 'admin-web',
      authzVersion: 2,
      roleIds: ['role-root'],
      roleNames: [Role.ROOT],
      roleMode: 'switchable',
      currentRoleName: Role.ROOT,
      mfaSetup: true,
      mfaVerified: false,
    })
    expect(auth.session).toEqual({ realm: 'admin', clientType: 'admin-web' })
    expect(auth.realmFacts).toEqual({
      tokenRealm: 'admin',
      tokenClientType: 'admin-web',
      sessionRealm: 'admin',
      sessionClientType: 'admin-web',
      consistent: true,
    })
  })

  it('subject 只含原始事实：不含 isRoot / isVisitorOnly / effective 角色集', async () => {
    const auth = createAuthContext({ requestId: 'req-2', method: 'GET', path: '/spec' })
    const { strategy } = createStrategy({ sessionHash: true })

    const outcome = await authenticate(
      strategy,
      { ...BASE_PAYLOAD, realm: 'admin', ct: 'admin-web' },
      undefined,
      { auth },
    )

    expect(outcome.kind).toBe('success')
    expect(Object.keys(auth.subject ?? {}).sort()).toEqual(
      [
        'authzVersion',
        'clientType',
        'currentRoleName',
        'deviceId',
        'mfaSetup',
        'mfaVerified',
        'realm',
        'roleIds',
        'roleMode',
        'roleNames',
        'sessionId',
        'userId',
      ].sort(),
    )
    expect(auth.subject).not.toHaveProperty('isRoot')
    expect(auth.subject).not.toHaveProperty('isVisitorOnly')
    expect(auth.subject).not.toHaveProperty('effectiveRoleMode')
    expect(auth.subject).not.toHaveProperty('effectiveRoleNames')
  })

  it('会话端不一致 → 40121（无条件），认证事实不写入', async () => {
    const auth = createAuthContext({ requestId: 'req-3', method: 'GET', path: '/spec' })
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'admin', clientType: 'admin-web' },
    })

    const outcome = await authenticate(
      strategy,
      { ...BASE_PAYLOAD, realm: 'admin', ct: 'admin-desktop' },
      undefined,
      { auth },
    )

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
    expect(auth.subject).toBeNull()
    expect(auth.realmFacts).toBeNull()
  })

  it('没有 req.auth（WS / 纯单测）→ 认证结果不变', async () => {
    const { strategy } = createStrategy({ sessionHash: true })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'admin',
      ct: 'admin-web',
    })

    expect(outcome.kind).toBe('success')
    expect(outcome.auth).toBeUndefined()
  })
})
