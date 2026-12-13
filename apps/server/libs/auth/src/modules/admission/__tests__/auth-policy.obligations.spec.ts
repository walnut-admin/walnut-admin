import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import { ClientType, Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * K3 · 义务决策矩阵（CAP / Sign / MFA / Device / Risk / stepUp）。
 * 判据：admin-web 永要 CAP；app native 四条件才跳过；admin-mobile 只能走显式
 * override（K3 表只列 signout）；策略读失败仍要 CAP；`@NativePreAuth` 只免
 * pre-auth 的 native 签名；MFA visitor 豁免只看 effective 集合恰为 visitor。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md §1.5.3
 */

interface IPolicyOptions {
  /** 按 `realm:clientType` 覆盖 require_cap / status / require_*/
  overrides?: Partial<
    Record<
      string,
      Partial<
        Pick<
          IWalnutAdminClientPolicy,
          'requireCap' | 'requireSign' | 'requireMfa' | 'requireDevice' | 'status'
        >
      >
    >
  >
  /** 读取失败（返回内置默认 + readFailed=true） */
  readFailed?: boolean
}

function basePolicy(realm: string, clientType: string): IWalnutAdminClientPolicy {
  const adminNative =
    realm === 'admin' && (clientType === ClientType.MINIAPP || clientType === ClientType.MOBILE_APP)
  return {
    realm: realm as IWalnutAdminClientPolicy['realm'],
    clientType: clientType as IWalnutAdminClientPolicy['clientType'],
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: null,
    requireDevice: true,
    requireSign: true,
    // K7b floor：admin native 默认 MFA=true；app 基线 false
    requireMfa: adminNative,
    // 与 contract 默认一致：只有 admin-web 要求 CAP；admin-mobile / native 默认 false
    requireCap: clientType === ClientType.ADMIN_WEB,
    status: true,
  }
}

function createPolicy(options: IPolicyOptions = {}): {
  policy: AuthPolicyService
  resolveWithMeta: ReturnType<typeof vi.fn>
} {
  const resolveWithMeta = vi.fn(async (realm: string, clientType: string) => {
    const base = basePolicy(realm, clientType)
    const override = options.overrides?.[`${realm}:${clientType}`] ?? {}
    return {
      policy: { ...base, ...override },
      readFailed: options.readFailed ?? false,
      source: 'default' as const,
      version: 0,
    }
  })

  const configService = {
    get: (key: string) => (key === 'auth.admission.mode' ? 'observe' : undefined),
  }

  const policy = new AuthPolicyService(
    configService as never,
    {
      resolveWithMeta,
      resolveByClientType: vi.fn(
        async (clientType: string) => (await resolveWithMeta('admin', clientType)).policy,
      ),
    } as never,
  )

  return { policy, resolveWithMeta }
}

const NO_ENDPOINT = {
  method: 'GET',
  path: '/system/user/me',
  capFree: false,
  signFree: false,
  deviceFree: false,
  mfaFree: false,
  nativePreAuth: false,
} as const

function declaration(clientType: string | null) {
  return {
    clientType: clientType as IWalnutAdminAuthDeclarationFacts['clientType'],
    raw: clientType,
    source: clientType === null ? ('none' as const) : ('header' as const),
    valid: true,
  }
}

describe('auth policy obligations · CAP（pre-auth native 四条件）', () => {
  it('admin-web 声明 → 要求 CAP（即使设备已验证）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_WEB),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('admin-tier')
  })

  it('app native（miniapp）+ 设备已验证 + require_cap=false + 读取成功 → 跳过 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-pre-auth')
    expect(decision.reason).toBe('native_pre_auth')
    expect(decision.obligations).toEqual([])
  })

  it('native 设备未验证 → 仍要求 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: false,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.reason).toBe('device_unverified')
  })

  it('native 策略 require_cap=true → 仍要求 CAP（策略开关优先于端形态）', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:miniapp': { requireCap: true } },
    })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
  })

  it('策略读取失败 → 仍要求 CAP（不被当成 require_cap=false）', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('policy-failure')
    expect(decision.reason).toBe('policy_read_failed')
  })

  it('admin-mobile（admin realm）不因 require_cap=false 自动跳过 → 仍要求 admin 档位', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_MOBILE),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('admin-tier')
  })

  it('@CapFree 端点跳过（admin-web 也不例外）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_WEB),
      deviceVerified: false,
      endpoint: { ...NO_ENDPOINT, capFree: true },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.reason).toBe('endpoint_free')
  })

  it('静态 override（POST /auth/signout）：native 声明 + 无设备事实（DeviceFree）→ 跳过 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: false,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/signout',
      },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-override')
  })

  it('signout 静态 override 覆盖 admin-mobile（DeviceFree 允许无设备）→ 跳过 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_MOBILE),
      deviceVerified: false,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/signout',
      },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-override')
  })

  it('m0b 登录条目：admin-mobile + 设备已验证 + 策略 ok → 跳过 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_MOBILE),
      deviceVerified: true,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/opaque/user/login/start',
      },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-override')
    expect(decision.reason).toBe('native_pre_auth_override')
  })

  it('m0b 登录条目：设备未验证 / 策略读失败 / require_cap=true → 仍要求 CAP', async () => {
    const loginEndpoint = {
      ...NO_ENDPOINT,
      method: 'POST',
      path: '/w/v1/auth/otp/verify',
    } as const

    const unverified = createPolicy()
    await expect(
      unverified.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_MOBILE),
        deviceVerified: false,
        endpoint: loginEndpoint,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true })

    const readFailed = createPolicy({ readFailed: true })
    await expect(
      readFailed.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_MOBILE),
        deviceVerified: true,
        endpoint: loginEndpoint,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true, source: 'policy-failure' })

    const requiresCap = createPolicy({
      overrides: { 'admin:admin-mobile': { requireCap: true } },
    })
    await expect(
      requiresCap.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_MOBILE),
        deviceVerified: true,
        endpoint: loginEndpoint,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true })
  })

  it('m0b 已认证请求：admin-mobile + 带 AT + 非 Public + 设备已验证 + 策略 ok → 推迟到 post-auth', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_MOBILE),
      deviceVerified: true,
      hasAccessToken: true,
      endpoint: { ...NO_ENDPOINT, isPublic: false },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-pre-auth-defer')
    expect(decision.reason).toBe('native_pre_auth_defer')
  })

  it('m0b 推迟只限「admin-mobile + 带 AT + 非 Public + 设备已验证 + 策略 ok」', async () => {
    const base = {
      stage: 'pre-auth' as const,
      subject: null,
      declaration: declaration(ClientType.ADMIN_MOBILE),
      deviceVerified: true,
      hasAccessToken: true,
      endpoint: { ...NO_ENDPOINT, isPublic: false },
      isPostman: false,
    }

    await expect(
      createPolicy().policy.evaluateCap({ ...base, hasAccessToken: false }),
    ).resolves.toMatchObject({ requireCap: true })

    await expect(
      createPolicy().policy.evaluateCap({
        ...base,
        endpoint: { ...NO_ENDPOINT, isPublic: true },
      }),
    ).resolves.toMatchObject({ requireCap: true })

    await expect(
      createPolicy().policy.evaluateCap({ ...base, deviceVerified: false }),
    ).resolves.toMatchObject({ requireCap: true })

    await expect(
      createPolicy().policy.evaluateCap({
        ...base,
        declaration: declaration(ClientType.ADMIN_WEB),
      }),
    ).resolves.toMatchObject({ requireCap: true })

    await expect(
      createPolicy({ readFailed: true }).policy.evaluateCap(base),
    ).resolves.toMatchObject({ requireCap: true, source: 'policy-failure' })

    await expect(
      createPolicy({
        overrides: { 'admin:admin-mobile': { requireCap: true } },
      }).policy.evaluateCap(base),
    ).resolves.toMatchObject({ requireCap: true })
  })

  it('m0b 登录条目：admin-web 仍有 CAP（override 只列 admin-mobile）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_WEB),
      deviceVerified: true,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/opaque/user/login/start',
      },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('admin-tier')
  })

  it('post-auth 以 AT ct 为权威：miniapp 的 require_cap=false 生效', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'post-auth',
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      declaration: null,
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('client-policy')
  })
})

describe('auth policy obligations · Sign', () => {
  it('@NativePreAuth 的 native 登录入口 pre-auth 免签', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { signFree: false, nativePreAuth: true },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(false)
    expect(decision.source).toBe('native-pre-auth')
  })

  it('native 登录入口没有 @NativePreAuth → 仍按 admin-web 档位要求签名', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { signFree: false, nativePreAuth: false },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(true)
    expect(decision.mode).toBe('anonymous')
  })

  it('登录后 native 仍要 signKey（mode=session）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'post-auth',
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { signFree: false, nativePreAuth: false },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(true)
    expect(decision.mode).toBe('session')
    expect(decision.obligations).toEqual([{ type: 'sign', mode: 'session' }])
  })

  it('m0b：admin-mobile 登录入口 pre-auth 免签；登录后仍 mode=session', async () => {
    const { policy } = createPolicy()

    await expect(
      policy.evaluateSign({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_MOBILE),
        endpoint: { signFree: false, nativePreAuth: true },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: false, source: 'native-pre-auth' })

    await expect(
      policy.evaluateSign({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.ADMIN_MOBILE },
        declaration: declaration(ClientType.ADMIN_MOBILE),
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({
      requireSign: true,
      mode: 'session',
      obligations: [{ type: 'sign', mode: 'session' }],
    })
  })

  it('m0b：@NativePreAuth 不放宽浏览器（admin-web 登录入口仍要浏览器签名）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_WEB),
      endpoint: { signFree: false, nativePreAuth: true },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(true)
    expect(decision.mode).toBe('anonymous')
  })

  it('require_sign=false 的端跳过；@SignFree 跳过', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:admin-web': { requireSign: false } },
    })

    await expect(
      policy.evaluateSign({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.ADMIN_WEB },
        declaration: null,
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: false })

    await expect(
      policy.evaluateSign({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.ADMIN_WEB },
        declaration: null,
        endpoint: { signFree: true, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: false, reason: 'endpoint_free' })
  })
})

describe('auth policy obligations · MFA（effective 集合）', () => {
  function mfaInput(effectiveRoleNames: readonly string[] | null) {
    return {
      subject: { realm: 'admin' as const, clientType: ClientType.ADMIN_WEB },
      effectiveRoleNames,
      endpoint: { mfaFree: false },
    }
  }

  it('effective 集合恰为 visitor 且 require_mfa=false → 豁免', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateMfa(mfaInput([Role.VISITOR]))

    expect(decision.visitorExempt).toBe(true)
    expect(decision.requireMfa).toBe(false)
  })

  it('effective 集合含 admin（COMBINE visitor+admin）→ 不豁免', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateMfa(mfaInput([Role.VISITOR, Role.ADMIN]))

    expect(decision.visitorExempt).toBe(false)
  })

  it('memo 失败（null）→ 不豁免（不回落 AT 快照）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateMfa(mfaInput(null))

    expect(decision.visitorExempt).toBe(false)
  })

  it('require_mfa=true → visitor 也不豁免', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:admin-web': { requireMfa: true } },
    })
    const decision = await policy.evaluateMfa(mfaInput([Role.VISITOR]))

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
  })

  it('策略读失败（readFailed=true）→ admin 浏览器端 fail-closed 要求 MFA，visitor 不豁免', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateMfa(mfaInput([Role.VISITOR]))

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
    expect(decision.obligations).toEqual([{ type: 'mfa' }])
    expect(decision.reason).toBe('allowed')
  })

  it('策略读失败 → admin realm 的 native 端（admin-mobile）同样 fail-closed', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'admin', clientType: ClientType.ADMIN_MOBILE },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
  })

  it('未装配策略解析器（meta=null）→ admin 端 fail-closed 要求 MFA', async () => {
    const policy = new AuthPolicyService()
    const decision = await policy.evaluateMfa(mfaInput([Role.VISITOR]))

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
    expect(decision.obligations).toEqual([{ type: 'mfa' }])
    expect(decision.policyVersion).toBe('n/a')
  })

  it('admin 端策略 status=false：admin-mobile 同样 fail-closed（requireMfa=true / visitor 不豁免）', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:admin-mobile': { status: false } },
    })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'admin', clientType: ClientType.ADMIN_MOBILE },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
    expect(decision.obligations).toEqual([{ type: 'mfa' }])
  })

  it('admin 浏览器端策略 status=false：与 CAP / Device / Sign 同口径，仍要求 MFA', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:admin-web': { status: false } },
    })
    const decision = await policy.evaluateMfa(mfaInput([Role.VISITOR]))

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
  })

  it('app 端策略 status=false：语义不变（不新增 MFA 义务）', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:miniapp': { status: false } },
    })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(false)
    expect(decision.visitorExempt).toBe(true)
  })

  it('策略读失败 → app realm（miniapp）保持既有基线（不因策略抖动新增 MFA）', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(false)
  })

  it('@MFAFree 与匿名两端都不受 fail-closed 影响', async () => {
    const { policy } = createPolicy({ readFailed: true })

    await expect(
      policy.evaluateMfa({ ...mfaInput([Role.VISITOR]), endpoint: { mfaFree: true } }),
    ).resolves.toMatchObject({ requireMfa: false, visitorExempt: false, reason: 'endpoint_free' })

    await expect(
      policy.evaluateMfa({
        subject: null,
        effectiveRoleNames: [Role.VISITOR],
        endpoint: { mfaFree: false },
      }),
    ).resolves.toMatchObject({ requireMfa: false, visitorExempt: false, reason: 'anonymous' })
  })
})

describe('auth policy obligations · K7b admin realm × native 载体（不按 app 档位降档）', () => {
  it('evaluateMfa 用 subject.realm=admin 读策略：app 行 require_mfa=false 不能豁免 admin×miniapp', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: {
        'app:miniapp': { requireMfa: false },
        'admin:miniapp': { requireMfa: true },
      },
    })

    const decision = await policy.evaluateMfa({
      subject: { realm: 'admin', clientType: ClientType.MINIAPP },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(true)
    expect(decision.visitorExempt).toBe(false)
    expect(resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.MINIAPP)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('evaluateMfa：admin×miniapp 行停用 → fail-closed 仍要求 MFA', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:miniapp': { status: false, requireMfa: false } },
    })

    await expect(
      policy.evaluateMfa({
        subject: { realm: 'admin', clientType: ClientType.MINIAPP },
        effectiveRoleNames: [Role.VISITOR],
        endpoint: { mfaFree: false },
      }),
    ).resolves.toMatchObject({ requireMfa: true, visitorExempt: false })
  })

  it('evaluateCap post-auth：admin×miniapp 读 admin 行，不因 app 行 require_cap=false 跳过', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: {
        'app:miniapp': { requireCap: false },
        'admin:miniapp': { requireCap: true },
      },
    })

    const decision = await policy.evaluateCap({
      stage: 'post-auth',
      subject: { realm: 'admin', clientType: ClientType.MINIAPP },
      declaration: null,
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.MINIAPP)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('evaluateCap post-auth：admin×mobile-app 行显式 require_cap=false 才跳过（admin 档位，不是 app 档位）', async () => {
    const { policy } = createPolicy({
      overrides: {
        'app:mobile-app': { requireCap: true },
        'admin:mobile-app': { requireCap: false },
      },
    })

    await expect(
      policy.evaluateCap({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.MOBILE_APP },
        declaration: null,
        deviceVerified: true,
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: false, source: 'client-policy' })
  })

  it('evaluateSign / evaluateDevice：admin×miniapp 读 admin 行，不因 app 行降档', async () => {
    const { policy } = createPolicy({
      overrides: {
        'app:miniapp': { requireSign: false, requireDevice: false },
        'admin:miniapp': { requireSign: true, requireDevice: true },
      },
    })

    await expect(
      policy.evaluateSign({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.MINIAPP },
        declaration: null,
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: true, mode: 'session' })

    await expect(
      policy.evaluateDevice({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.MINIAPP },
        declaration: null,
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: true })
  })

  it('k7b：miniapp app 用户在 OTP send 仍走 app native 预认证（占位 admin 例外不可达）', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:miniapp': { status: false } },
    })

    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/otp/send',
      },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-pre-auth')
  })

  it('app×admin-web 仍按 app realm 基线（守卫侧不回退到 admin 档位）', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:admin-web': { requireMfa: false } },
    })

    await expect(
      policy.evaluateMfa({
        subject: { realm: 'app', clientType: ClientType.ADMIN_WEB },
        effectiveRoleNames: [Role.VISITOR],
        endpoint: { mfaFree: false },
      }),
    ).resolves.toMatchObject({ requireMfa: false, visitorExempt: true })
  })
})

describe('auth policy obligations · Device / Risk / stepUp', () => {
  it('device：@DeviceFree 跳过；require_device=false 跳过；读取失败仍要求', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:admin-web': { requireDevice: false } },
    })

    await expect(
      policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: null,
        endpoint: { deviceFree: true },
      }),
    ).resolves.toMatchObject({ requireDevice: false })

    await expect(
      policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: null,
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: false })

    const failing = createPolicy({ readFailed: true })
    await expect(
      failing.policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: null,
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: true })
  })

  it('risk：无设备 + fail-close → allow=false / evaluate=false；fail-open → allow=true', () => {
    const { policy } = createPolicy()

    const failClose = policy.evaluateRisk({
      method: 'POST',
      path: '/auth/otp/verify',
      device: null,
      sensitivity: 'fail-close',
    })
    expect(failClose.allow).toBe(false)
    expect(failClose.evaluate).toBe(false)
    expect(failClose.failClose).toBe(true)

    const failOpen = policy.evaluateRisk({
      method: 'POST',
      path: '/auth/signout',
      device: null,
      sensitivity: 'fail-open',
    })
    expect(failOpen.allow).toBe(true)
    expect(failOpen.failClose).toBe(false)

    const evaluated = policy.evaluateRisk({
      method: 'GET',
      path: '/auth/permissions',
      device: { deviceId: 'd1_x', verified: true },
      sensitivity: 'fail-open',
    })
    expect(evaluated.evaluate).toBe(true)
  })

  it('stepUp：端点声明 + 已登录 → 需要 step-up（K3 只出决策）', () => {
    const { policy } = createPolicy()

    const required = policy.evaluateStepUp({
      subject: { userId: 'u1' },
      endpoint: { level: 2, operationType: 'change-password' },
    })
    expect(required.requireStepUp).toBe(true)
    expect(required.obligations).toEqual([
      { type: 'stepUp', level: 2, operationType: 'change-password' },
    ])

    expect(
      policy.evaluateStepUp({ subject: null, endpoint: { level: 2, operationType: 'x' } })
        .requireStepUp,
    ).toBe(false)
  })
})
