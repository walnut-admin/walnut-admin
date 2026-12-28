import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import { ClientType } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * 义务决策矩阵（CAP / Sign / MFA / Device / Risk / stepUp）。
 * 判据：四端都具备标准 CAP 能力（miniapp 为 cap-wx），默认都要求 CAP；原生预认证在
 * 设备已验证 + 该端策略行显式 require_cap=false 时才跳过；策略读失败仍要 CAP；
 * `@NativePreAuth` 只免 pre-auth 的 native 签名；MFA 由端策略 + 角色 require_mfa 决定
 * （null 读取失败 fail-closed，无名字豁免）。
 */

interface IPolicyOptions {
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
  readFailed?: boolean
  readFailedByKey?: Record<string, boolean>
}

function basePolicy(clientType: string): IWalnutAdminClientPolicy {
  return {
    clientType: clientType as IWalnutAdminClientPolicy['clientType'],
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: null,
    requireDevice: true,
    requireSign: true,
    allowedLoginChannels: [],
    requireMfa: false,
    requireMfaSetup: false,
    requireCap: true,
    status: true,
  }
}

function createPolicy(options: IPolicyOptions = {}): {
  policy: AuthPolicyService
  resolveWithMeta: ReturnType<typeof vi.fn>
} {
  const resolveWithMeta = vi.fn(async (clientType: string) => {
    const base = basePolicy(clientType)
    const override = options.overrides?.[clientType] ?? {}
    return {
      policy: { ...base, ...override },
      readFailed: options.readFailedByKey?.[clientType] ?? options.readFailed ?? false,
      source: 'default' as const,
      version: 0,
    }
  })

  const configService = {
    get: (key: string) => (key === 'auth.admission.mode' ? 'observe' : undefined),
  }

  const policy = new AuthPolicyService(configService as never, { resolveWithMeta } as never)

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

describe('auth policy obligations · CAP（pre-auth / post-auth）', () => {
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
    expect(decision).toMatchObject({ requireCap: true, source: 'admin-tier', reason: 'admin_tier' })
  })

  it('miniapp 默认具备 cap-wx：声明端策略默认 requireCap=true → 要求标准 CAP', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireCap: true, source: 'client-policy' })
  })

  it('声明端显式 require_cap=false + 设备已验证 → 原生预认证跳过 CAP', async () => {
    const { policy } = createPolicy({ overrides: { miniapp: { requireCap: false } } })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireCap: false, source: 'native-pre-auth' })
  })

  it('native 设备未验证 → 仍要求 CAP', async () => {
    const { policy } = createPolicy({ overrides: { miniapp: { requireCap: false } } })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: false,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireCap: true, reason: 'device_unverified' })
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
    expect(decision).toMatchObject({ requireCap: true, reason: 'policy_read_failed' })
  })

  it('admin-desktop 声明按 admin-desktop 策略行判定（不借用 admin-web 行）', async () => {
    const { policy, resolveWithMeta } = createPolicy({
      overrides: { 'admin-desktop': { requireCap: false } },
    })
    const decision = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.ADMIN_DESKTOP),
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireCap: false, source: 'admin-tier' })
    expect(resolveWithMeta).toHaveBeenCalledWith('admin-desktop')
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
    expect(decision).toMatchObject({ requireCap: false, reason: 'endpoint_free' })
  })

  it("@CapFree('native')：仅服务端核实原生会话免 CAP；自报声明 / admin-web 仍需 CAP", async () => {
    const { policy } = createPolicy()
    const verified = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      verifiedNative: true,
      endpoint: { ...NO_ENDPOINT, capFree: 'native' },
      isPostman: false,
    })
    expect(verified).toMatchObject({ requireCap: false, reason: 'endpoint_free' })

    const unverified = await policy.evaluateCap({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      deviceVerified: true,
      endpoint: { ...NO_ENDPOINT, capFree: 'native' },
      isPostman: false,
    })
    expect(unverified).toMatchObject({ requireCap: true, reason: 'admin_tier' })
  })

  it('已认证原生请求 + 带 AT + 非 Public + 设备已验证 → 推迟到 post-auth', async () => {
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
    expect(decision).toMatchObject({ requireCap: false, source: 'native-pre-auth-defer' })
  })

  it('post-auth 以 AT 的 clientType 为权威：按该端策略判定', async () => {
    const { policy } = createPolicy({
      overrides: { miniapp: { requireCap: false } },
    })
    const decision = await policy.evaluateCap({
      stage: 'post-auth',
      subject: { clientType: ClientType.MINIAPP },
      declaration: null,
      deviceVerified: true,
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireCap: false, source: 'client-policy' })
  })
})

describe('auth policy obligations · Sign', () => {
  it('@NativePreAuth 的 native 登录入口 pre-auth 免签', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: { ...NO_ENDPOINT, nativePreAuth: true },
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireSign: false, source: 'native-pre-auth' })
  })

  it('native 登录入口没有 @NativePreAuth → 按声明端策略并仍要求 browser-style 签名', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(decision).toMatchObject({ requireSign: true, mode: 'anonymous' })
  })

  it('require_sign=false 的端跳过；@SignFree 跳过；策略读失败不跳过', async () => {
    const { policy } = createPolicy({
      overrides: { miniapp: { requireSign: false } },
    })
    expect(
      await policy.evaluateSign({
        stage: 'post-auth',
        subject: { clientType: ClientType.MINIAPP },
        declaration: null,
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).toMatchObject({ requireSign: false })

    expect(
      await policy.evaluateSign({
        stage: 'post-auth',
        subject: { clientType: ClientType.MINIAPP },
        declaration: null,
        endpoint: { ...NO_ENDPOINT, signFree: true },
        isPostman: false,
      }),
    ).toMatchObject({ requireSign: false, reason: 'endpoint_free' })

    const failed = createPolicy({ readFailed: true })
    expect(
      await failed.policy.evaluateSign({
        stage: 'post-auth',
        subject: { clientType: ClientType.MINIAPP },
        declaration: null,
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).toMatchObject({ requireSign: true, reason: 'policy_read_failed' })
  })

  it('pre-auth sign / device 按声明端读策略；未声明 / 非法声明回落最严 admin-web', async () => {
    const { policy, resolveWithMeta } = createPolicy()
    await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MINIAPP),
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(resolveWithMeta).toHaveBeenCalledWith('miniapp')

    await policy.evaluateDevice({
      stage: 'pre-auth',
      subject: null,
      declaration: declaration(ClientType.MOBILE_APP),
      endpoint: NO_ENDPOINT,
    })
    expect(resolveWithMeta).toHaveBeenCalledWith('mobile-app')

    await policy.evaluateSign({
      stage: 'pre-auth',
      subject: null,
      declaration: {
        clientType: null,
        raw: 'bogus',
        source: 'header',
        valid: false,
      },
      endpoint: NO_ENDPOINT,
      isPostman: false,
    })
    expect(resolveWithMeta).toHaveBeenCalledWith('admin-web')
  })

  it('伪造声明选到停用端 / 读取失败端 → 仍要求 Sign 与 Device（不降档）', async () => {
    const { policy } = createPolicy({
      overrides: { miniapp: { status: false } },
    })
    expect(
      await policy.evaluateSign({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MINIAPP),
        endpoint: NO_ENDPOINT,
        isPostman: false,
      }),
    ).toMatchObject({ requireSign: true })

    const failed = createPolicy({ readFailed: true })
    expect(
      await failed.policy.evaluateDevice({
        stage: 'pre-auth',
        subject: null,
        declaration: declaration(ClientType.MINIAPP),
        endpoint: NO_ENDPOINT,
      }),
    ).toMatchObject({ requireDevice: true, reason: 'policy_read_failed' })
  })
})

describe('auth policy obligations · MFA（端策略 + 角色 require_mfa）', () => {
  it('roleRequiresMfa=false 且端策略默认 → 不要求 MFA', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateMfa({
      subject: { clientType: ClientType.ADMIN_WEB },
      roleRequiresMfa: false,
      endpoint: { mfaFree: false },
    })
    expect(decision).toMatchObject({ requireMfa: false, requireMfaSetup: false })
  })

  it('roleRequiresMfa=true → requireMfa=true 且 requireMfaSetup=true（与端策略无关）', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateMfa({
      subject: { clientType: ClientType.MINIAPP },
      roleRequiresMfa: true,
      endpoint: { mfaFree: false },
    })
    expect(decision).toMatchObject({ requireMfa: true, requireMfaSetup: true })
  })

  it('memo 失败（roleRequiresMfa=null）→ fail-closed 要求 MFA + setup', async () => {
    const { policy } = createPolicy()
    const decision = await policy.evaluateMfa({
      subject: { clientType: ClientType.ADMIN_WEB },
      roleRequiresMfa: null,
      endpoint: { mfaFree: false },
    })
    expect(decision).toMatchObject({ requireMfa: true, requireMfaSetup: true })
  })

  it('端策略 require_mfa=true → 即使角色不要求也要求 MFA + setup', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin-web': { requireMfa: true } },
    })
    const decision = await policy.evaluateMfa({
      subject: { clientType: ClientType.ADMIN_WEB },
      roleRequiresMfa: false,
      endpoint: { mfaFree: false },
    })
    expect(decision).toMatchObject({ requireMfa: true, requireMfaSetup: true })
  })

  it('端策略 require_mfa_setup=true 单独生效', async () => {
    const { policy } = createPolicy({
      overrides: { miniapp: { requireMfaSetup: true } },
    })
    const decision = await policy.evaluateMfa({
      subject: { clientType: ClientType.MINIAPP },
      roleRequiresMfa: false,
      endpoint: { mfaFree: false },
    })
    expect(decision).toMatchObject({ requireMfa: false, requireMfaSetup: true })
  })

  it('策略读取失败 / 未装配 / status=false → fail-closed 要求 MFA + setup', async () => {
    for (const { policy } of [
      createPolicy({ readFailed: true }),
      createPolicy({ overrides: { 'admin-web': { status: false } } }),
    ]) {
      const decision = await policy.evaluateMfa({
        subject: { clientType: ClientType.ADMIN_WEB },
        roleRequiresMfa: false,
        endpoint: { mfaFree: false },
      })
      expect(decision).toMatchObject({ requireMfa: true, requireMfaSetup: true })
    }
  })

  it('@MFAFree 与匿名两端都不受 fail-closed 影响', async () => {
    const { policy } = createPolicy({ readFailed: true })
    expect(
      await policy.evaluateMfa({
        subject: { clientType: ClientType.ADMIN_WEB },
        roleRequiresMfa: null,
        endpoint: { mfaFree: true },
      }),
    ).toMatchObject({ requireMfa: false, requireMfaSetup: false, reason: 'endpoint_free' })

    expect(
      await policy.evaluateMfa({
        subject: null,
        roleRequiresMfa: null,
        endpoint: { mfaFree: false },
      }),
    ).toMatchObject({ requireMfa: false, requireMfaSetup: false, reason: 'anonymous' })
  })
})

describe('auth policy obligations · Device / Risk / stepUp', () => {
  it('device：@DeviceFree 跳过；require_device=false 跳过；读取失败仍要求', async () => {
    const { policy } = createPolicy({
      overrides: { 'admin-web': { requireDevice: false } },
    })
    expect(
      await policy.evaluateDevice({
        stage: 'post-auth',
        subject: { clientType: ClientType.ADMIN_WEB },
        declaration: null,
        endpoint: { ...NO_ENDPOINT, deviceFree: true },
      }),
    ).toMatchObject({ requireDevice: false, reason: 'endpoint_free' })

    expect(
      await policy.evaluateDevice({
        stage: 'post-auth',
        subject: { clientType: ClientType.ADMIN_WEB },
        declaration: null,
        endpoint: NO_ENDPOINT,
      }),
    ).toMatchObject({ requireDevice: false })

    const failed = createPolicy({ readFailed: true })
    expect(
      await failed.policy.evaluateDevice({
        stage: 'post-auth',
        subject: { clientType: ClientType.ADMIN_WEB },
        declaration: null,
        endpoint: NO_ENDPOINT,
      }),
    ).toMatchObject({ requireDevice: true, reason: 'policy_read_failed' })
  })

  it('risk：无设备 + fail-close → allow=false / evaluate=false；fail-open → allow=true', () => {
    const { policy } = createPolicy()
    expect(
      policy.evaluateRisk({
        method: 'GET',
        path: '/x',
        device: null,
        sensitivity: 'fail-close',
      }),
    ).toMatchObject({ allow: false, evaluate: false, failClose: true })

    expect(
      policy.evaluateRisk({
        method: 'GET',
        path: '/x',
        device: null,
        sensitivity: 'fail-open',
      }),
    ).toMatchObject({ allow: true, evaluate: false, failClose: false })
  })

  it('stepUp：端点声明 + 已登录 → 需要 step-up（只出决策）', () => {
    const { policy } = createPolicy()
    expect(
      policy.evaluateStepUp({
        subject: { userId: 'u-1' },
        endpoint: { level: 2, operationType: 'identity_manage' },
      }),
    ).toMatchObject({ allow: true, requireStepUp: true, level: 2 })

    expect(
      policy.evaluateStepUp({
        subject: null,
        endpoint: { level: 2, operationType: 'identity_manage' },
      }),
    ).toMatchObject({ allow: true, requireStepUp: false })
  })
})
