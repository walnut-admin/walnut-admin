import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import { ClientType, Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * K3 · 义务决策矩阵（CAP / Sign / MFA / Device / Risk / stepUp）。
 * 判据：四端都具备标准 CAP 能力（miniapp 为 cap-wx），默认都要求 CAP；原生预认证在
 * 设备已验证 + app 行显式 require_cap=false 时才跳过；策略读失败仍要 CAP；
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
          | 'requireCap'
          | 'requireSign'
          | 'requireMfa'
          | 'requireMfaSetup'
          | 'requireDevice'
          | 'status'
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
    // 与 contract 默认一致：四端都具备 capSolver（miniapp 为 cap-wx）→ 默认要求 CAP
    requireCap: true,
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

  it('miniapp 默认具备 cap-wx：app 策略默认 requireCap=true → 要求标准 CAP', async () => {
    const { policy, resolveWithMeta } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('client-policy')
    expect(decision.reason).toBe('client_policy')
    expect(resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('miniapp 显式 app require_cap=false + 设备已验证 → 原生预认证灰度回滚跳过 CAP', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:miniapp': { requireCap: false } },
    })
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

  it('miniapp 登录入口（OTP verify）按 app 档位要求标准 CAP，不读 admin 行', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: { 'admin:miniapp': { requireCap: false } },
    })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: { ...NO_ENDPOINT, method: 'POST', path: '/w/v1/auth/otp/verify' },
      isPostman: false,
    })

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('client-policy')
    expect(resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MINIAPP)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('admin', ClientType.MINIAPP)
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

  it("signout @CapFree('native')：仅服务端核实原生会话免 CAP；自报声明 / admin-web 仍需 CAP", async () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      const { policy } = createPolicy()
      const decision = await policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(clientType),
        deviceVerified: false,
        verifiedNative: true,
        endpoint: {
          ...NO_ENDPOINT,
          method: 'POST',
          path: '/w/v1/auth/signout',
          capFree: 'native',
        },
        isPostman: false,
      })

      expect(decision.requireCap, clientType).toBe(false)
      expect(decision.source, clientType).toBe('endpoint-free')
      expect(decision.reason, clientType).toBe('endpoint_free')
    }

    // 伪造 x-client-type: miniapp / admin-web / 未声明，无 verifiedNative 事实 → 一律 CAP
    for (const declarationClientType of [
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
      ClientType.ADMIN_WEB,
      null,
    ] as const) {
      const { policy } = createPolicy()
      const decision = await policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declarationClientType === null ? null : declaration(declarationClientType),
        deviceVerified: false,
        verifiedNative: false,
        endpoint: {
          ...NO_ENDPOINT,
          method: 'POST',
          path: '/w/v1/auth/signout',
          capFree: 'native',
        },
        isPostman: false,
      })

      expect(decision.requireCap, String(declarationClientType)).toBe(true)
    }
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

  it('四端均无 adminNativeOnly 例外：app 行 requireCap=true 时原生登录要求标准 CAP', async () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      const { policy } = createPolicy({
        overrides: {
          [`admin:${clientType}`]: { requireCap: false },
          [`app:${clientType}`]: { requireCap: true },
        },
      })
      const decision = await policy.evaluateCap({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(clientType),
        deviceVerified: true,
        endpoint: { ...NO_ENDPOINT, method: 'POST', path: '/w/v1/auth/otp/verify' },
        isPostman: false,
      })

      expect(decision.requireCap, clientType).toBe(true)
      expect(decision.source, clientType).toBe('client-policy')
    }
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

  it('miniapp 登录条目：设备已验证 + 默认策略 → 仍要求标准 CAP（不再有等价例外）', async () => {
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

    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('client-policy')
    expect(decision.reason).toBe('client_policy')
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

  it('post-auth 以 AT ct 为权威：miniapp 默认要求 CAP，显式 require_cap=false 才跳过', async () => {
    const defaultDecision = await createPolicy().policy.evaluateCap({
      stage: 'post-auth',
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      declaration: null,
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(defaultDecision.requireCap).toBe(true)
    expect(defaultDecision.source).toBe('client-policy')

    const rolledBack = await createPolicy({
      overrides: { 'app:miniapp': { requireCap: false } },
    }).policy.evaluateCap({
      stage: 'post-auth',
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      declaration: null,
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(rolledBack.requireCap).toBe(false)
    expect(rolledBack.source).toBe('client-policy')
  })
})

describe('auth policy obligations · 原生端标准 CAP（miniapp cap-wx / mobile-app cap-js）', () => {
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

  it('miniapp / mobile-app 预认证默认走自身 (app, clientType) 策略：默认 requireCap=true', async () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      const { decision, resolveWithMeta } = await capFor(
        {
          // admin 行即使停用 / require_cap=false 也不影响预认证的标准 CAP 判定
          overrides: {
            [`admin:${clientType}`]: { status: false, requireCap: false },
          },
        },
        clientType,
      )

      expect(decision.requireCap, clientType).toBe(true)
      expect(decision.source, clientType).toBe('client-policy')
      expect(decision.reason, clientType).toBe('client_policy')
      expect(resolveWithMeta).toHaveBeenCalledWith('app', clientType)
      expect(resolveWithMeta).not.toHaveBeenCalledWith('admin', clientType)
    }
  })

  it('app 行显式 require_cap=false 时原生预认证灰度跳过（仍要求设备已验证）', async () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      const allowed = await capFor(
        { overrides: { [`app:${clientType}`]: { requireCap: false } } },
        clientType,
      )
      expect(allowed.decision.requireCap, clientType).toBe(false)
      expect(allowed.decision.source, clientType).toBe('native-pre-auth')

      const unverified = await capFor(
        { overrides: { [`app:${clientType}`]: { requireCap: false } } },
        clientType,
        false,
      )
      expect(unverified.decision.requireCap, clientType).toBe(true)
      expect(unverified.decision.reason, clientType).toBe('device_unverified')
    }
  })

  it('app 读取失败 / 停用 → fail-closed 要求 CAP；app require_cap=true → client-policy', async () => {
    const readFailed = await capFor(
      { readFailedByKey: { 'app:miniapp': true } },
      ClientType.MINIAPP,
    )
    expect(readFailed.decision.requireCap).toBe(true)
    expect(readFailed.decision.source).toBe('policy-failure')
    expect(readFailed.decision.reason).toBe('policy_read_failed')

    const disabled = await capFor(
      { overrides: { 'app:miniapp': { status: false } } },
      ClientType.MINIAPP,
    )
    expect(disabled.decision.requireCap).toBe(true)
    expect(disabled.decision.source).toBe('admin-tier')
    expect(disabled.decision.reason).toBe('client_policy_disabled')

    const required = await capFor(
      { overrides: { 'app:miniapp': { requireCap: true } } },
      ClientType.MINIAPP,
    )
    expect(required.decision.requireCap).toBe(true)
    expect(required.decision.source).toBe('client-policy')
  })

  it('miniapp 预认证设备未验证 → 要求 CAP（device_unverified）', async () => {
    const { decision } = await capFor({}, ClientType.MINIAPP, false)
    expect(decision.requireCap).toBe(true)
    expect(decision.reason).toBe('device_unverified')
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

  it('native 登录入口没有 @NativePreAuth → 按声明端读 (app, miniapp) 并仍要求 browser-style 签名', async () => {
    const { policy, resolveWithMeta } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { signFree: false, nativePreAuth: false },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(true)
    expect(decision.mode).toBe('anonymous')
    expect(resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('登录后 native 与四端同走 browser-style 双因子签名（mode=anonymous）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'post-auth',
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { signFree: false, nativePreAuth: false },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(true)
    expect(decision.mode).toBe('anonymous')
    expect(decision.obligations).toEqual([{ type: 'sign', mode: 'anonymous' }])
  })

  it('k7c：mobile-app 登录入口 pre-auth 免签；登录后统一 mode=anonymous', async () => {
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
      mode: 'anonymous',
      obligations: [{ type: 'sign', mode: 'anonymous' }],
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

// F-05：pre-auth Sign/Device 按声明端读策略（批次编号留在注释，标题只描述行为）。
describe('auth policy obligations · pre-auth Sign/Device 按声明端读策略', () => {
  const invalidDeclaration = {
    clientType: null,
    raw: 'bogus-client',
    source: 'header' as const,
    valid: false,
  }

  it('sign pre-auth：声明 miniapp 读 (app, miniapp)，不读 admin-web 行', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: { 'admin:admin-web': { requireSign: false } },
    })

    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { signFree: false, nativePreAuth: false },
      isPostman: false,
    })

    expect(decision.requireSign).toBe(true)
    expect(decision.mode).toBe('anonymous')
    expect(resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MINIAPP)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)
  })

  it('device pre-auth：声明 mobile-app 读 (app, mobile-app)，不读 admin-web 行', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: { 'admin:admin-web': { requireDevice: false } },
    })

    const decision = await policy.evaluateDevice({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      endpoint: { deviceFree: false },
    })

    expect(decision.requireDevice).toBe(true)
    expect(resolveWithMeta).toHaveBeenCalledWith('app', ClientType.MOBILE_APP)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)
  })

  it('声明 admin-desktop → 读 (admin, admin-desktop)，不借用 admin-web 行', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: {
        'admin:admin-web': { requireSign: false, requireDevice: false },
        'admin:admin-desktop': { requireSign: true, requireDevice: true },
      },
    })

    await expect(
      policy.evaluateSign({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_DESKTOP),
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: true, mode: 'anonymous' })

    await expect(
      policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.ADMIN_DESKTOP),
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: true })

    expect(resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.ADMIN_DESKTOP)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)
  })

  it('未声明 / 声明缺失 → 回落最严 (admin, admin-web)', async () => {
    for (const missing of [null, declaration(null)]) {
      const { policy, resolveWithMeta } = createPolicy()

      await expect(
        policy.evaluateSign({
          stage: 'pre-auth',
          subject: null,
          declaration: missing,
          endpoint: { signFree: false, nativePreAuth: false },
          isPostman: false,
        }),
      ).resolves.toMatchObject({ requireSign: true, mode: 'anonymous' })
      await expect(
        policy.evaluateDevice({
          stage: 'pre-auth',
          subject: null,
          declaration: missing,
          endpoint: { deviceFree: false },
        }),
      ).resolves.toMatchObject({ requireDevice: true })

      expect(resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)
      expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
    }
  })

  it('非法声明（valid=false）→ 回落最严 (admin, admin-web)，不按 raw 串选端', async () => {
    const { policy, resolveWithMeta } = createPolicy()
    const forgedInvalid = { ...invalidDeclaration, raw: 'miniapp' }

    await expect(
      policy.evaluateSign({
        stage: 'pre-auth',
        subject: null,
        declaration: forgedInvalid,
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: true, mode: 'anonymous' })
    await expect(
      policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: forgedInvalid,
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: true })

    expect(resolveWithMeta).toHaveBeenCalledWith('admin', ClientType.ADMIN_WEB)
    expect(resolveWithMeta).not.toHaveBeenCalledWith('app', ClientType.MINIAPP)
  })

  it('伪造声明选到停用端 / 读取失败端 → 仍要求 Sign 与 Device（不降档）', async () => {
    const disabled = createPolicy({
      overrides: {
        'app:miniapp': { status: false },
        'app:mobile-app': { status: false },
      },
    })

    for (const forged of [ClientType.MINIAPP, ClientType.MOBILE_APP]) {
      await expect(
        disabled.policy.evaluateSign({
          stage: 'pre-auth',
          subject: null,
          declaration: declaration(forged),
          endpoint: { signFree: false, nativePreAuth: false },
          isPostman: false,
        }),
      ).resolves.toMatchObject({ requireSign: true })
      await expect(
        disabled.policy.evaluateDevice({
          stage: 'pre-auth',
          subject: null,
          declaration: declaration(forged),
          endpoint: { deviceFree: false },
        }),
      ).resolves.toMatchObject({ requireDevice: true })
    }

    const failing = createPolicy({ readFailedByKey: { 'app:miniapp': true } })
    await expect(
      failing.policy.evaluateSign({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MINIAPP),
        endpoint: { signFree: false, nativePreAuth: false },
        isPostman: false,
      }),
    ).resolves.toMatchObject({ requireSign: true, source: 'client-policy' })
    await expect(
      failing.policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MINIAPP),
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: true })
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

  it('策略读失败 → app realm（miniapp）fail-closed：要求 MFA + setup，visitor 不豁免', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(true)
    // 未绑 MFA 的 app 用户不能在读失败窗口穿过 MfaGuard：requireMfaSetup 必须为 true
    expect(decision.requireMfaSetup).toBe(true)
    expect(decision.visitorExempt).toBe(false)
    expect(decision.obligations).toEqual([{ type: 'mfa' }])
  })

  it('策略读失败 → app realm 非 visitor（mobile-app）同样要求 MFA + setup', async () => {
    const { policy } = createPolicy({ readFailed: true })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'app', clientType: ClientType.MOBILE_APP },
      effectiveRoleNames: [Role.ADMIN],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(true)
    expect(decision.requireMfaSetup).toBe(true)
    expect(decision.visitorExempt).toBe(false)
  })

  it('app realm 正常策略显式 require_mfa=false → 按配置不要求 MFA / setup', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:miniapp': { requireMfa: false, requireMfaSetup: false } },
    })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(false)
    expect(decision.requireMfaSetup).toBe(false)
    expect(decision.visitorExempt).toBe(true)
  })

  it('app realm 正常策略显式 require_mfa=true → 即使行内 require_mfa_setup=false 也要求 setup', async () => {
    const { policy } = createPolicy({
      overrides: { 'app:miniapp': { requireMfa: true, requireMfaSetup: false } },
    })
    const decision = await policy.evaluateMfa({
      subject: { realm: 'app', clientType: ClientType.MINIAPP },
      effectiveRoleNames: [Role.VISITOR],
      endpoint: { mfaFree: false },
    })

    expect(decision.requireMfa).toBe(true)
    expect(decision.requireMfaSetup).toBe(true)
    expect(decision.visitorExempt).toBe(false)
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

describe('auth policy obligations · admin realm × native 载体（不按 app 档位降档）', () => {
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
    ).resolves.toMatchObject({ requireSign: true, mode: 'anonymous' })

    await expect(
      policy.evaluateDevice({
        stage: 'post-auth',
        subject: { realm: 'admin', clientType: ClientType.MINIAPP },
        declaration: null,
        endpoint: { deviceFree: false },
      }),
    ).resolves.toMatchObject({ requireDevice: true })
  })

  it('admin 策略停用不影响 miniapp 预认证标准 CAP；admin 账号由签发拒绝兜底', async () => {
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

    // pre-auth 读不到账号 realm：按 app 档位继续并要求标准 CAP（无等价例外）；
    // admin 账号即使过了 CAP，也会在 generateAuthTokens 按 admin 行 status=false 被 40122 拒绝。
    expect(decision.requireCap).toBe(true)
    expect(decision.source).toBe('client-policy')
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

  it('stepUp：端点声明 + 已登录 → 需要 step-up（只出决策）', () => {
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
