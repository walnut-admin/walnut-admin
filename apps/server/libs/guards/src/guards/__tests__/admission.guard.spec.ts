import type { ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import {
  createAuthContext,
  setAuthContextDeclaration,
  setAuthContextSession,
  setAuthContextSubject,
} from '@walnut-server/auth/modules/context/auth-context.writer'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { describe, expect, it } from 'vitest'
import { WalnutAdminGuardAdmission } from '../admission.guard'

/**
 * 准入守卫生效矩阵（全局账号模型）：非法声明 40099；匿名入口 / 已认证访问按
 * clientType 声明约束与 admission mode 判定；只读 AuthContext，不回落 request.user。
 * 不再有账号维度事实，因此本 spec 只验证 clientType / AuthFlow / Public / mode。
 */

type Metadata = Record<symbol, unknown>

const SUBJECT: IWalnutAdminAuthSubjectFacts = {
  userId: 'user-1',
  sessionId: 'sid-1',
  deviceId: 'device-1',
  clientType: 'admin-web',
  authzVersion: 1,
  roleIds: ['role-a'],
  roleNames: ['admin'],
  roleMode: 'combinable',
  currentRoleName: 'admin',
  mfaSetup: false,
  mfaVerified: false,
}

function buildAuth(options: {
  clientType?: IWalnutAdminClientType
  sessionClientType?: IWalnutAdminClientType
  declarationValid?: boolean
  declarationClientType?: IWalnutAdminClientType | null
}) {
  const auth = createAuthContext({ requestId: 'req-1', method: 'GET', path: '/spec' })
  if (options.declarationValid === false || options.declarationClientType !== undefined) {
    setAuthContextDeclaration(auth, {
      clientType: options.declarationClientType ?? null,
      raw: options.declarationValid === false ? 'bogus' : (options.declarationClientType ?? null),
      source: 'header',
      valid: options.declarationValid !== false,
    })
  }

  if (options.sessionClientType !== undefined) {
    setAuthContextSession(auth, { clientType: options.sessionClientType })
  }

  return auth
}

function buildAuthenticatedAuth(options: {
  clientType?: IWalnutAdminClientType
  declarationValid?: boolean
  declarationClientType?: IWalnutAdminClientType | null
}) {
  const auth = buildAuth(options)
  setAuthContextSubject(auth, { ...SUBJECT, clientType: options.clientType ?? 'admin-web' })
  setAuthContextSession(auth, { clientType: options.clientType ?? 'admin-web' })
  return auth
}

function createGuard(options: {
  auth?: IWalnutAdminAuthContext
  user?: unknown
  metadata?: Metadata
  metrics?: AuthMetricsService
  /** 准入模式（observe / entry / all / default-deny；默认 observe） */
  mode?: string
  /** 端策略 status（默认 true；false 走 policy_disabled） */
  policyStatus?: boolean
}) {
  const reflector = {
    getAllAndOverride: (key: symbol) => options.metadata?.[key],
  }
  const request: Record<string, unknown> = {}
  if (options.auth !== undefined) {
    request.auth = options.auth
  }
  if ('user' in options) {
    request.user = options.user
  }

  const context = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function admissionGuardSpecHandler() {},
    getClass: () => class AdmissionGuardSpecController {},
  } as unknown as ExecutionContext

  const configService = {
    get: (key: string) => {
      if (key === 'auth.admission.mode') {
        return options.mode ?? 'observe'
      }
      return undefined
    },
  }
  const clientPolicyService = {
    resolveWithMeta: async () => ({
      policy: { status: options.policyStatus ?? true },
      readFailed: false,
      source: 'default',
      version: 0,
    }),
  }
  const authPolicyService = new AuthPolicyService(
    configService as never,
    clientPolicyService as never,
  )

  return {
    guard: new WalnutAdminGuardAdmission(reflector as never, authPolicyService, options.metrics),
    context,
  }
}

async function readMetric(
  metrics: MetricsService,
  name: string,
): Promise<Array<{ labels: Record<string, string>; value: number }>> {
  const values = (await metrics.getRegistry().getSingleMetric(name)?.get()) as {
    values?: Array<{ labels: Record<string, string>; value: number }>
  }
  return values.values ?? []
}

function createMetrics() {
  const metrics = new MetricsService()
  return { metrics, authMetrics: new AuthMetricsService(metrics) }
}

describe('admission guard：非法声明是 malformed request，先于一切准入拒绝', () => {
  it('observe + 已登录 + 非法声明 → 40099', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ declarationValid: false }),
      mode: 'observe',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'declaration_invalid', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('entry + 已登录 + 非法声明 → 40099', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ declarationValid: false }),
      mode: 'entry',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
  })

  it('default-deny + 已登录 + 非法声明 → 40099（不是 40122）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ declarationValid: false }),
      mode: 'default-deny',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
  })

  it('已认证 + 合法声明：allow', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ declarationClientType: 'admin-web' }),
      metadata: { [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true },
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})

describe('admission guard（observe）：无上下文 / 匿名 / 缺元数据都放行', () => {
  it('没有 req.auth → return true，只记 context_missing + would_deny(40101)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({ metrics: authMetrics })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40101' }, value: 1 }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'context_missing', decision: 'would_deny' },
        value: 1,
      }),
    ])
  })

  it('匿名 + 无元数据 → entry / metadata_missing / allow', async () => {
    const { guard, context } = createGuard({ auth: buildAuth({}) })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('已登录 + 无元数据 → access / metadata_missing / allow', async () => {
    const { guard, context } = createGuard({ auth: buildAuthenticatedAuth({}) })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})

describe('admission guard（observe）：clientType 声明不符只记 would_deny(40122)', () => {
  it('端点 clientType 允许集不含当前端 → return true + would_deny(40122)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-desktop'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40122' }, value: 1 }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'client_not_allowed', decision: 'would_deny' },
        value: 1,
      }),
    ])
  })

  it('端点声明与身份匹配 → allow', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'admin-desktop' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-desktop'],
      },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})

describe('admission guard：判定只读 AuthContext（不回落 request.user）', () => {
  it('request.user 与 AuthContext 冲突时，以 AuthContext 为准（allow）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'admin-web' }),
      user: { clientType: 'admin-desktop' },
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})

describe('admission guard（entry）：只对 @AuthFlow(login) 的匿名入口 enforce', () => {
  const loginMetadata = (clientTypes: IWalnutAdminClientType[]): Metadata => ({
    [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'login', auth: 'none' },
    [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'login',
    [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: clientTypes,
  })

  it('admin-web 未声明 / admin-desktop 声明 → 放行', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: null }),
      metadata: loginMetadata(['admin-web', 'admin-desktop']),
      mode: 'entry',
    })
    await expect(guard.canActivate(context)).resolves.toBe(true)

    const second = createGuard({
      auth: buildAuth({ declarationClientType: 'admin-desktop' }),
      metadata: loginMetadata(['admin-web', 'admin-desktop']),
      mode: 'entry',
    })
    await expect(second.guard.canActivate(second.context)).resolves.toBe(true)
  })

  it('miniapp 打 admin-web-only 登录入口 → 40122（真实拒绝，不是 would_deny）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: 'miniapp' }),
      metadata: loginMetadata(['admin-web']),
      mode: 'entry',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('消费声明的入口 + 非法声明 → 40099', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationValid: false }),
      metadata: loginMetadata(['admin-web']),
      mode: 'entry',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
  })

  it('端策略 status=false → 40122(policy_disabled)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: 'admin-web' }),
      metadata: loginMetadata(['admin-web']),
      mode: 'entry',
      policyStatus: false,
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'policy_disabled', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('observe 模式：入口白名单仍 enforce', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: 'miniapp' }),
      metadata: loginMetadata(['admin-web']),
      mode: 'observe',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('@AuthFlow(refresh) 不被 entry 误拒', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'refresh', auth: 'none' },
        [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'refresh',
      },
      mode: 'entry',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('非 @AuthFlow 的 Public + @RequireClientType：匿名 miniapp 40122，admin-web 放行', async () => {
    const metadata: Metadata = {
      [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'public', auth: 'none' },
      [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
    }

    const denied = createGuard({
      auth: buildAuth({ declarationClientType: 'miniapp' }),
      metadata,
      mode: 'observe',
    })
    await expect(denied.guard.canActivate(denied.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )

    const allowed = createGuard({
      auth: buildAuth({ declarationClientType: 'admin-web' }),
      metadata,
      mode: 'entry',
    })
    await expect(allowed.guard.canActivate(allowed.context)).resolves.toBe(true)
  })

  it('已登录访问在 entry 模式仍只 observe（不 enforce access）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-desktop'],
      },
      mode: 'entry',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40122' }, value: 1 }),
    ])
  })
})

describe('admission guard（all / default-deny）：已认证请求 enforce evaluateAccess', () => {
  it('缺元数据：all 只记 metadata_missing 放行', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({}),
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('@Public 端点在 all 下放行', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({}),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'public', auth: 'none' },
      },
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('身份一致 + 端点 clientType 匹配 → allow', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('端点 clientType 不允许 → 40122（真实拒绝）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-desktop'],
      },
      mode: 'all',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('evaluateAccess 不再产出 40121（JWT 层 owner）：40121 映射保留但无策略来源', async () => {
    // 守卫层的 40121 映射只用于历史兼容；新 policy 的 evaluateAccess 不会返回 40121。
    const authPolicyService = new AuthPolicyService()
    const decision = authPolicyService.evaluateAccess({
      subject: { clientType: 'admin-web' },
      metadata: {
        clientTypes: ['admin-web'],
        authenticatedOnly: false,
        authFlow: null,
        isPublic: false,
        access: true,
      },
    })
    expect(decision).toMatchObject({ allow: true })
    expect(WalnutAdminExceptionClientMismatch).toBeTypeOf('function')
  })

  it('匿名 @AuthFlow(refresh) 在 all 下不被误拒', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'refresh', auth: 'none' },
        [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'refresh',
      },
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('default-deny：缺元数据的已认证请求 → 40122（all 不 fail-closed）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({}),
      mode: 'default-deny',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('default-deny：clientType 不匹配 → 40122', async () => {
    const { guard, context } = createGuard({
      auth: buildAuthenticatedAuth({ clientType: 'miniapp' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.ACCESS]: true,
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'default-deny',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })
})
