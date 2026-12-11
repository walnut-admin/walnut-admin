import { Buffer } from 'node:buffer'
import { Logger } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
} from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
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
}

interface IAuthzStub {
  versionCurrent: boolean
  snapshot: Record<string, unknown> | null
}

function createStrategy(
  options: {
    sessionHash?: boolean
    session?: { realm?: string; clientType?: string }
    realmEnforced?: boolean
    authz?: Partial<IAuthzStub>
  } = {},
) {
  const configService = { get: () => ACCESS_SECRET }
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

  return {
    strategy: new JwtAccessTokenStrategy(
      configService as never,
      sessionService as never,
      authzService as never,
      {
        isClientEnforced: () => false,
        isShareTokenAllowed: async () => false,
        isRealmEnforced: () => options.realmEnforced === true,
      } as never,
    ),
    versionChecks,
  }
}

interface IAuthenticateRequestOptions {
  /** 默认带签名 DEVICE_ID cookie；传 {} 表示浏览器端没有 cookie */
  signedCookies?: Record<string, string>
  /** 额外请求头（如非浏览器端 `x-device-id`） */
  headers?: Record<string, string>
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
    }

    Object.assign(strategy, {
      success: (user: unknown) => resolve({ kind: 'success', payload: user }),
      fail: (challenge: unknown) => resolve({ kind: 'fail', payload: challenge }),
      error: (error: unknown) => resolve({ kind: 'error', payload: error }),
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

describe('jwt-access.strategy：验签算法钉死 HS256（F-42）', () => {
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

describe('jwt-access.strategy：P0-2 授权版本（撤销窗口）', () => {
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

  it('会话键缺失 → 40101，且不进入版本检查（P0-4 仍先于 P0-2）', async () => {
    const { strategy, versionChecks } = createStrategy({ sessionHash: false })

    const outcome = await authenticate(strategy, { ...BASE_PAYLOAD, av: 1 })

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(versionChecks).toEqual([])
  })
})

describe('jwt-access.strategy：AUTH_REALM_ENFORCE（P1-4）', () => {
  // 观察期可能落下的跨域会话：入口 admin、声明 miniapp（two 列不一致）
  const crossRealmSession = { realm: 'admin', clientType: 'miniapp' }
  const crossRealmPayload = { ...BASE_PAYLOAD, realm: 'admin', ct: 'miniapp' }

  it('观察模式（默认）：client_type 推导 realm ≠ 会话 realm → 只告警并放行', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      const { strategy } = createStrategy({ sessionHash: true, session: crossRealmSession })

      const outcome = await authenticate(strategy, crossRealmPayload)

      expect(outcome.kind).toBe('success')
      expect(warnSpy.mock.calls.flatMap((call) => call.map(String)).join('\n')).toContain(
        '[AuthRealmObserve]',
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('强制模式：跨域旧会话的 AT → 40121 CLIENT_MISMATCH', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: crossRealmSession,
      realmEnforced: true,
    })

    const outcome = await authenticate(strategy, crossRealmPayload)

    expect(outcome.kind).toBe('error')
    expect(outcome.payload).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
  })

  it('强制模式下 realm 与 client_type 一致 → 放行', async () => {
    const { strategy } = createStrategy({
      sessionHash: true,
      session: { realm: 'app', clientType: 'miniapp' },
      realmEnforced: true,
    })

    const outcome = await authenticate(strategy, {
      ...BASE_PAYLOAD,
      realm: 'app',
      ct: 'miniapp',
    })

    expect(outcome.kind).toBe('success')
  })
})

describe('jwt-access.strategy：P1-7 浏览器端只认签名 DEVICE_ID cookie', () => {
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

describe('jwt-access.strategy：P0-5 实时授权快照覆盖', () => {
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
