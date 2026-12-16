import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import { ClientType, Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * K3 · 义务决策矩阵（CAP / Sign / MFA / Device / Risk / stepUp）。
 * 判据：admin-web 永要 CAP；app native 四条件才跳过；admin native 的登录入口只能走
 * 显式等价门禁（adminNativeOnly + requiresSignAndMfa）；策略读失败仍要 CAP；
 * `@NativePreAuth` 只免 pre-auth 的 native 签名；MFA visitor 豁免只看 effective 集合。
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
  /** 按 `realm:clientType` 覆盖读取失败（用于双 realm 不对称故障） */
  readFailedByKey?: Record<string, boolean>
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
    allowedLoginChannels: [],
    requireMfa: adminNative,
    requireMfaSetup: realm === 'admin',
    // 与 contract 默认一致（ADR 0044）：带 capSolver 的载体默认要求 CAP；仅 miniapp 否
    requireCap:
      clientType === ClientType.ADMIN_WEB ||
      clientType === ClientType.ADMIN_DESKTOP ||
      clientType === ClientType.MOBILE_APP,
    status: true,
  }
}

function createPolicy(options: IPolicyOptions = {}): {
  policy: AuthPolicyService
  resolveWithMeta: ReturnType<typeof vi.fn>
} {
  const resolveWithMeta = vi.fn(async (realm: string, clientType: string) => {
    const key = `${realm}:${clientType}`
    const base = basePolicy(realm, clientType)
    const override = options.overrides?.[key] ?? {}
    return {
      policy: { ...base, ...override },
      readFailed: options.readFailedByKey?.[key] ?? options.readFailed ?? false,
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

  it('admin native 登录入口（miniapp）：admin 策略 require_cap=true → app 档位回退（app 账号不被误伤）', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:miniapp': { requireCap: true } },
    })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: { ...NO_ENDPOINT, method: 'POST', path: '/w/v1/auth/otp/verify' },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-override')
    expect(decision.reason).toBe('native_pre_auth_app_fallback')
  })

  it('aDR 0044：browser admin-desktop 声明按 admin-desktop 策略行判定（不再借用 admin-web 行）', async () => {
    const desktop = createPolicy({
      overrides: {
        'admin:admin-web': { requireCap: false },
        'admin:admin-desktop': { requireCap: true },
      },
    })
    await expect(
      desktop.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_DESKTOP),
        deviceVerified: true,
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true, source: 'admin-tier' })
    expect(desktop.resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.ADMIN_DESKTOP)
    expect(desktop.resolveWithMeta).not.toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)

    const desktopOff = createPolicy({
      overrides: {
        'admin:admin-web': { requireCap: true },
        'admin:admin-desktop': { requireCap: false },
      },
    })
    await expect(
      desktopOff.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_DESKTOP),
        deviceVerified: true,
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: false, source: 'admin-tier' })

    // 未声明的匿名请求仍按 admin-web 最严档位（不被自报 admin-desktop 降档）
    const anonymous = createPolicy({
      overrides: {
        'admin:admin-web': { requireCap: true },
        'admin:admin-desktop': { requireCap: false },
      },
    })
    await expect(
      anonymous.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(null),
        deviceVerified: false,
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true, source: 'admin-tier' })
    expect(anonymous.resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)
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

  it('signout 静态 override 覆盖 mobile-app（DeviceFree 允许无设备）→ 跳过 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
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

  it('aDR 0044：mobile-app 登录条目不再走 native override，默认要求标准 CAP', async () => {
    const { policy, resolveWithMeta } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      deviceVerified: true,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/otp/send',
      },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('client-policy')
    expect(resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MOBILE_APP)
  })

  it('aDR 0044：mobile-app 不再命中 adminNativeOnly 例外（仅 miniapp 例外）', async () => {
    const { policy } = createPolicy({
      overrides: {
        'admin:mobile-app': { requireCap: false },
        'app:mobile-app': { requireCap: true },
      },
    })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      deviceVerified: true,
      endpoint: { ...NO_ENDPOINT, method: 'POST', path: '/w/v1/auth/otp/verify' },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('client-policy')
  })

  it('mobile-app 策略灰度回滚 app require_cap=false + 设备已验证 → 原生预认证跳过 CAP', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:mobile-app': { requireCap: false } },
    })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      deviceVerified: true,
      endpoint: { ...NO_ENDPOINT, method: 'POST', path: '/w/v1/auth/otp/send' },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-pre-auth')
    expect(decision.reason).toBe('native_pre_auth')
  })

  it('mobile-app 登录条目：设备未验证 / 策略读失败 / app require_cap=true → 仍要求 CAP', async () => {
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
        declaration: declaration(ClientType.MOBILE_APP),
        deviceVerified: false,
        endpoint: loginEndpoint,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true, reason: 'device_unverified' })

    const readFailed = createPolicy({ readFailed: true })
    await expect(
      readFailed.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MOBILE_APP),
        deviceVerified: true,
        endpoint: loginEndpoint,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true, source: 'policy-failure' })

    const requiresCap = createPolicy({
      overrides: { 'app:mobile-app': { requireCap: true } },
    })
    await expect(
      requiresCap.policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MOBILE_APP),
        deviceVerified: true,
        endpoint: loginEndpoint,
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireCap: true, source: 'client-policy' })
  })

  it('miniapp 登录条目：仍命中 adminNativeOnly 例外（设备已验证 + 策略 ok）→ 跳过 CAP', async () => {
    const { policy } = createPolicy()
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
    expect(decision.source).toBe('native-override')
    expect(decision.reason).toBe('native_pre_auth_override')
  })

  it('k7c 已认证请求：mobile-app + 带 AT + 非 Public + 设备已验证 + 策略 ok → 推迟到 post-auth', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      deviceVerified: true,
      hasAccessToken: true,
      endpoint: { ...NO_ENDPOINT, isPublic: false },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-pre-auth-defer')
    expect(decision.reason).toBe('native_pre_auth_defer')
  })

  it('k7c 推迟只限「原生声明 + 带 AT + 非 Public + 设备已验证」', async () => {
    const base = {
      stage: 'pre-auth' as const,
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      deviceVerified: true,
      hasAccessToken: true,
      endpoint: { ...NO_ENDPOINT, isPublic: false },
      isPostman: false,
    }

    // 无 AT：仍走 pre-auth 的 native 四条件（mobile-app 默认 app 行要求标准 CAP），不是 defer
    await expect(
      createPolicy().policy.evaluateCap({ ...base, hasAccessToken: false }),
    ).resolves.toMatchObject({ requireCap: true, source: 'client-policy' })

    // Public 端点：静态 override / native 四条件判定，不 defer
    await expect(
      createPolicy().policy.evaluateCap({
        ...base,
        endpoint: { ...NO_ENDPOINT, isPublic: true },
      }),
    ).resolves.toMatchObject({ requireCap: true, source: 'client-policy' })

    // 设备未验证：不 defer，CAP 仍要求（fail-closed）
    await expect(
      createPolicy().policy.evaluateCap({ ...base, deviceVerified: false }),
    ).resolves.toMatchObject({ requireCap: true })

    // 浏览器声明不适用 native defer，按 admin-web 档位要求 CAP
    await expect(
      createPolicy().policy.evaluateCap({
        ...base,
        declaration: declaration(ClientType.ADMIN_WEB),
      }),
    ).resolves.toMatchObject({ requireCap: true })
  })

  it('k7c 登录条目：admin-web 仍有 CAP（override 只列原生端）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_WEB),
      deviceVerified: true,
      endpoint: {
        ...NO_ENDPOINT,
        method: 'POST',
        path: '/w/v1/auth/otp/send',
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

describe('auth policy obligations · K7c 双 realm CAP 窄回退', () => {
  const OTP_SEND_ENDPOINT = {
    ...NO_ENDPOINT,
    method: 'POST',
    path: '/w/v1/auth/otp/send',
  } as const

  async function capFor(
    options: IPolicyOptions,
    clientType: string,
    deviceVerified = true,
  ): Promise<{
    decision: Awaited<ReturnType<AuthPolicyService['evaluateCap']>>
    resolveWithMeta: ReturnType<typeof vi.fn>
  }> {
    const { policy, resolveWithMeta } = createPolicy(options)
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(clientType),
      deviceVerified,
      endpoint: OTP_SEND_ENDPOINT,
      isPostman: false,
    })

    return { decision, resolveWithMeta }
  }

  it('admin 行停用 + app 正常 → miniapp 回退 app 档位；mobile-app 按标准 CAP 策略判定', async () => {
    const mini = await capFor(
      { overrides: { 'admin:miniapp': { status: false } } },
      ClientType.MINIAPP,
    )
    expect(mini.decision.requireCap).toBe(false)
    expect(mini.decision.source).toBe('native-override')
    expect(mini.decision.reason).toBe('native_pre_auth_app_fallback')
    expect(mini.resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MINIAPP)

    // mobile-app 不再有 adminNativeOnly 例外：admin 行停用不影响 app 行默认 require_cap=true
    const mobile = await capFor(
      { overrides: { 'admin:mobile-app': { status: false } } },
      ClientType.MOBILE_APP,
    )
    expect(mobile.decision.requireCap).toBe(true)
    expect(mobile.decision.source).toBe('client-policy')
    expect(mobile.resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MOBILE_APP)
  })

  it('admin require_cap=true + app 正常 → miniapp 回退 app 档位；mobile-app 仍要求 CAP', async () => {
    const mini = await capFor(
      { overrides: { 'admin:miniapp': { requireCap: true } } },
      ClientType.MINIAPP,
    )
    expect(mini.decision.requireCap).toBe(false)
    expect(mini.decision.source).toBe('native-override')
    expect(mini.decision.reason).toBe('native_pre_auth_app_fallback')

    const mobile = await capFor(
      { overrides: { 'app:mobile-app': { requireCap: false } } },
      ClientType.MOBILE_APP,
    )
    expect(mobile.decision.requireCap).toBe(false)
    expect(mobile.decision.source).toBe('native-pre-auth')
  })

  it('admin 读取失败 → 不回退（保持 CAP fail-closed，也不读 app 档位）', async () => {
    const { decision, resolveWithMeta } = await capFor(
      { readFailedByKey: { 'admin:miniapp': true } },
      ClientType.MINIAPP,
    )

    expect(decision.requireCap).toBe(true)
    // admin 行读失败不回退 app 档位；最终按 admin-web 最严档位要求 CAP
    expect(decision.source).toBe('admin-tier')
    expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('app 读取失败 / app 停用 / app require_cap=true → 不回退（保持 CAP fail-closed）', async () => {
    const cases: IPolicyOptions[] = [
      { readFailedByKey: { 'admin:miniapp': false, 'app:miniapp': true } },
      { overrides: { 'app:miniapp': { status: false } } },
      { overrides: { 'app:miniapp': { requireCap: true } } },
    ]

    for (const options of cases) {
      const { decision } = await capFor(
        {
          ...options,
          overrides: {
            ...options.overrides,
            // 触发回退尝试：admin 行停用
            'admin:miniapp': { status: false },
          },
        },
        ClientType.MINIAPP,
      )

      expect(decision.requireCap).toBe(true)
      expect(decision.source).toBe('admin-tier')
    }
  })

  it('admin 正常 + app 坏 → admin 等价门禁先命中，不受 app 影响', async () => {
    const { decision, resolveWithMeta } = await capFor(
      {
        overrides: {
          'app:miniapp': { status: false, requireCap: true },
        },
      },
      ClientType.MINIAPP,
    )

    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-override')
    expect(decision.reason).toBe('native_pre_auth_override')
    expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('admin require_sign=false / require_mfa=false → 不回退（admin 安全下限不满足）', async () => {
    for (const patch of [{ requireSign: false }, { requireMfa: false }] as const) {
      const { decision } = await capFor(
        { overrides: { 'admin:miniapp': patch } },
        ClientType.MINIAPP,
      )

      expect(decision.requireCap, JSON.stringify(patch)).toBe(true)
      expect(decision.source, JSON.stringify(patch)).toBe('admin-tier')
    }
  })

  it('设备未验证 → 不回退（app 档位同样要求 deviceVerified）', async () => {
    const { decision } = await capFor(
      { overrides: { 'admin:miniapp': { status: false } } },
      ClientType.MINIAPP,
      false,
    )

    expect(decision.requireCap).toBe(true)
  })

  it('override 过期后不回退 app 档位（fail-closed；由 CI 的过期断言先红）', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2028-01-01T00:00:00Z'))
      const { decision, resolveWithMeta } = await capFor({}, ClientType.MINIAPP)

      // 过期 override 不能兑现 admin 等价门禁；`hasAdminNativeException` 仍按「条目
      // 存在」阻止 app-native 分支，最终回落到 admin-web 最严档 —— app 与 admin 都
      // 被 CAP 拦住（可用性受损，但不允许静默降档绕过）。
      expect(decision.requireCap).toBe(true)
      expect(decision.source).toBe('admin-tier')
      expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
    } finally {
      vi.useRealTimers()
    }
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

  it('k7c：mobile-app 登录入口 pre-auth 免签；登录后仍 mode=session', async () => {
    const { policy } = createPolicy()

    await expect(
      policy.evaluateSign({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MOBILE_APP),
        endpoint: { signFree: false, nativePreAuth: true },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: false, source: 'native-pre-auth' })

    await expect(
      policy.evaluateSign({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.MOBILE_APP },
        declaration: declaration(ClientType.MOBILE_APP),
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({
      requireSign: true,
      mode: 'session',
      obligations: [{ type: 'sign', mode: 'session' }],
    })
  })

  it('k7c：@NativePreAuth 不放宽浏览器（admin-web 登录入口仍要浏览器签名）', async () => {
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

  it('策略读失败 → admin realm 的 native 端（mobile-app）同样 fail-closed', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'admin', clientType: ClientType.MOBILE_APP },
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

  it('admin 端策略 status=false：mobile-app 同样 fail-closed（requireMfa=true / visitor 不豁免）', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin:mobile-app': { status: false } },
    })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'admin', clientType: ClientType.MOBILE_APP },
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

  it('k7c：admin 策略停用时 app 账号按 app 档位回退；admin 账号由签发拒绝兜底', async () => {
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

    // pre-auth 读不到账号 realm：app 账号按 app 档位继续；admin 账号即使过了
    // CAP，也会在 generateAuthTokens 按 admin 行 status=false 被 40122 拒绝。
    expect(decision.requireCap).toBe(false)
    expect(decision.source).toBe('native-override')
    expect(decision.reason).toBe('native_pre_auth_app_fallback')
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
