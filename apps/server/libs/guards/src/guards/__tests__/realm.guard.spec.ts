import type { ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import {
  createAuthContext,
  setAuthContextDeclaration,
  setAuthContextRealmFacts,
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
import { WalnutAdminGuardRealm } from '../realm.guard'

/**
 * K1 · RealmGuard observe 矩阵。
 *
 * 口径（auth-kernel-refactor-plan §1.4）：
 * - 任何分支都 `return true` —— 40121 归 JWT/刷新 policy，40122 的 enforce 在 K2；
 * - `subject`/`realmFacts`/`auth` 缺失只记指标，不抛错；
 * - 判定只读 `req.auth`，`request.user` 冲突不影响结果；
 * - 认证一致 + 无元数据 → `metadata_missing` 放行（K3.5 前仍允许记录）。
 */

type Metadata = Record<symbol, unknown>

const SUBJECT: IWalnutAdminAuthSubjectFacts = {
  userId: 'user-1',
  sessionId: 'sid-1',
  deviceId: 'device-1',
  realm: 'admin',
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
  realm?: IWalnutAdminRealm
  clientType?: IWalnutAdminClientType
  sessionRealm?: IWalnutAdminRealm
  sessionClientType?: IWalnutAdminClientType
  consistent?: boolean
  withSubject?: boolean
  withRealmFacts?: boolean
  declarationValid?: boolean
  declarationClientType?: IWalnutAdminClientType | null
}) {
  const auth = createAuthContext({ requestId: 'req-1', method: 'GET', path: '/spec' })
  const realm = options.realm ?? 'admin'
  const clientType = options.clientType ?? 'admin-web'

  if (options.declarationValid === false || options.declarationClientType !== undefined) {
    setAuthContextDeclaration(auth, {
      clientType: options.declarationClientType ?? null,
      raw: options.declarationValid === false ? 'bogus' : (options.declarationClientType ?? null),
      source: 'header',
      valid: options.declarationValid !== false,
    })
  }

  if (options.withSubject !== false) {
    setAuthContextSubject(auth, { ...SUBJECT, realm, clientType })
    setAuthContextSession(auth, {
      realm: options.sessionRealm ?? realm,
      clientType: options.sessionClientType ?? clientType,
    })
    if (options.withRealmFacts !== false) {
      setAuthContextRealmFacts(auth, {
        tokenRealm: realm,
        tokenClientType: clientType,
        sessionRealm: options.sessionRealm ?? realm,
        sessionClientType: options.sessionClientType ?? clientType,
        consistent: options.consistent ?? true,
      })
    }
  }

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
    getHandler: () => function realmGuardSpecHandler() {},
    getClass: () => class RealmGuardSpecController {},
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
    resolve: async () => ({ status: options.policyStatus ?? true }),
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
    guard: new WalnutAdminGuardRealm(reflector as never, authPolicyService, options.metrics),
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

describe('realm guard（K4 修正）：非法声明是 malformed request，先于一切准入拒绝', () => {
  it('observe + 已登录 + 非法声明 → 40099（不再静默回落 admin-web）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationValid: false }),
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

  it('entry + 已登录 + 非法声明 → 40099（entry 只 enforce access 也不放行 malformed）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationValid: false }),
      mode: 'entry',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
  })

  it('all + 已登录 + 非法声明 → 40099', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationValid: false }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin'],
      },
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'declaration_invalid', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('default-deny + 已登录 + 非法声明 → 40099（不是 40122）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationValid: false }),
      mode: 'default-deny',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
  })

  it('已认证 + 合法声明：行为不变（admin 端点 allow）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ declarationClientType: 'admin-web' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin'],
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('已认证 + 无声明：行为不变（metadata 缺失按 K4 口径放行）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      mode: 'all',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})

describe('realm guard（observe）：无上下文 / 匿名 / 缺元数据都放行', () => {
  it('没有 req.auth → return true，只记 context_missing + would_deny(40101)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({ metrics: authMetrics })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'context_missing', decision: 'would_deny' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40101' }, value: 1 }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.contextMissing)).toEqual([
      expect.objectContaining({ labels: { stage: 'access' }, value: 1 }),
    ])
  })

  it('匿名 + 无元数据 → entry / metadata_missing / allow，不产生 would_deny', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false }),
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'metadata_missing', decision: 'allow' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('已登录一致 + 无元数据 → access / metadata_missing / allow（K3.5 前允许记录）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'metadata_missing', decision: 'allow' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })
})

describe('realm guard（observe）：身份一致性只记 would_deny，不抛错', () => {
  it('realmFacts.consistent=false → return true + would_deny(40121)，不抛 40121', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({
        clientType: 'admin-desktop',
        sessionClientType: 'admin-web',
        consistent: false,
      }),
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'realm_inconsistent', decision: 'would_deny' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40121' }, value: 1 }),
    ])
  })

  it('subject 存在但 realmFacts 缺失 → return true + would_deny(40101) + context_missing', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withRealmFacts: false }),
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'realm_facts_missing', decision: 'would_deny' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40101' }, value: 1 }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.contextMissing)).toEqual([
      expect.objectContaining({ labels: { stage: 'access' }, value: 1 }),
    ])
  })
})

describe('realm guard（observe）：端点声明不符只记 would_deny(40122)', () => {
  it('跨 realm 访问 app-only 端点 → return true + would_deny(40122)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['app'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40122' }, value: 1 }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'realm_not_allowed', decision: 'would_deny' },
        value: 1,
      }),
    ])
  })

  it('端点 clientType 允许集不含当前端 → return true + would_deny(40122)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ clientType: 'admin-desktop' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40122' }, value: 1 }),
    ])
  })

  it('端点声明与身份匹配 → allow', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin'],
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'allowed', decision: 'allow' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })
})

describe('realm guard（observe）：判定只读 AuthContext', () => {
  it('request.user 与 AuthContext 冲突时，以 AuthContext 为准（allow）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      user: { realm: 'app', clientType: 'miniapp' },
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin'],
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('匿名入口非法声明 → 40099（K4：observe 也不回滚既有入口校验）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationValid: false }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'login',
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'declaration_invalid', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('匿名入口声明合法且在允许集 → allow（K1 不 enforce）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({
        withSubject: false,
        declarationClientType: 'miniapp',
      }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'login',
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['miniapp'],
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['app'],
      },
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'allowed', decision: 'allow' },
        value: 1,
      }),
    ])
  })
})

describe('realm guard（K2 entry）：只对 @AuthFlow(login) 的匿名入口 enforce', () => {
  const ADMIN_LOGIN = {
    [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'login',
    [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web', 'admin-desktop'],
    [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin'],
  }
  const APP_LOGIN = {
    [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'login',
    [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['miniapp'],
    [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['app'],
  }
  const REFRESH = {
    [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'refresh',
    [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: [
      'admin-web',
      'admin-desktop',
      'miniapp',
      'mobile-app',
    ],
    [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin', 'app'],
  }

  it('admin-web 未声明 / admin-desktop 声明 → 放行（admin-web 零回归）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false }),
      metadata: ADMIN_LOGIN,
      mode: 'entry',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    const desktop = createGuard({
      auth: buildAuth({ withSubject: false, declarationClientType: 'admin-desktop' }),
      metadata: ADMIN_LOGIN,
      mode: 'entry',
    })
    await expect(desktop.guard.canActivate(desktop.context)).resolves.toBe(true)
  })

  it('miniapp 打 admin-only 登录入口 → 40122（真实拒绝，不是 would_deny）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationClientType: 'miniapp' }),
      metadata: ADMIN_LOGIN,
      mode: 'entry',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'client_not_allowed', decision: 'deny' },
        value: 1,
      }),
    ])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('消费声明的入口 + 非法声明 → 40099', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationValid: false }),
      metadata: ADMIN_LOGIN,
      mode: 'entry',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'declaration_invalid', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('app-only 登录入口：miniapp 放行；admin-web 40122', async () => {
    const mini = createGuard({
      auth: buildAuth({ withSubject: false, declarationClientType: 'miniapp' }),
      metadata: APP_LOGIN,
      mode: 'entry',
    })
    await expect(mini.guard.canActivate(mini.context)).resolves.toBe(true)

    const web = createGuard({
      auth: buildAuth({ withSubject: false, declarationClientType: 'admin-web' }),
      metadata: APP_LOGIN,
      mode: 'entry',
    })
    await expect(web.guard.canActivate(web.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('端策略 status=false → 40122(policy_disabled)', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false }),
      metadata: ADMIN_LOGIN,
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

  it('observe 模式：入口白名单仍 enforce（K4 删除 controller 断言后的唯一 owner）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationClientType: 'miniapp' }),
      metadata: ADMIN_LOGIN,
      mode: 'observe',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('@AuthFlow(refresh) 不被 RealmGuard entry 误拒', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false }),
      metadata: REFRESH,
      mode: 'entry',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'allowed', decision: 'allow' },
        value: 1,
      }),
    ])
  })

  it('非 @AuthFlow 的 Public（device/initial、cap、sign、lang）非法声明 → 40099', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationValid: false }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'entry',
      metrics: authMetrics,
    })

    // K4 修正：非法声明不再区分端点是否消费声明 —— malformed request 一律先 40099。
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'declaration_invalid', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('已登录访问在 entry 模式仍只 observe（K2 不 enforce access）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ clientType: 'admin-desktop' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['app'],
      },
      mode: 'entry',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([
      expect.objectContaining({ labels: { code: '40122' }, value: 1 }),
    ])
  })

  it('非 @AuthFlow 的 Public + @RequireClientType → 匿名 miniapp 40122（端白名单 enforce）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationClientType: 'miniapp' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'RSA handshake' },
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web', 'admin-desktop'],
      },
      mode: 'entry',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'client_not_allowed', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('非 @AuthFlow 的 Public + @RequireClientType → admin-web / 未声明（默认 admin-web）放行', async () => {
    for (const declarationClientType of ['admin-web', undefined] as const) {
      const { guard, context } = createGuard({
        auth: buildAuth({ withSubject: false, declarationClientType }),
        metadata: {
          [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'RSA handshake' },
          [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web', 'admin-desktop'],
        },
        mode: 'entry',
      })

      await expect(guard.canActivate(context)).resolves.toBe(true)
    }
  })
})

describe('realm guard（K4 all）：已认证请求 enforce evaluateAccess', () => {
  const ADMIN_METADATA = {
    [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin'],
  }
  const APP_CLIENT_METADATA = {
    [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['app'],
    [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['miniapp'],
  }

  it('缺元数据：all 只记 metadata_missing 放行（不 fail-closed）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'metadata_missing', decision: 'allow' },
        value: 1,
      }),
    ])
  })

  it('@Public 端点（无 realm/client 元数据）在 all 下放行', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'spec-public' },
      },
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('身份一致 + admin 端点 → allow', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      metadata: ADMIN_METADATA,
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('身份不一致 + all → 40121（K6：不再有 kill switch）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({
        clientType: 'admin-desktop',
        sessionClientType: 'admin-web',
        consistent: false,
      }),
      metadata: ADMIN_METADATA,
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientMismatch,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'realm_inconsistent', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('端点 clientType 不允许 → 40122（真实拒绝）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ clientType: 'admin-desktop' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'access', reason: 'client_not_allowed', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('跨 realm 访问 app-only 端点 → 40122', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      metadata: APP_CLIENT_METADATA,
      mode: 'all',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('匿名 @AuthFlow(refresh) 在 all 下不被误拒', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW]: 'refresh',
        [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['admin', 'app'],
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: [
          'admin-web',
          'admin-desktop',
          'miniapp',
          'mobile-app',
        ],
      },
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
  })

  it('匿名非 @AuthFlow Public：all 下非法声明同样 40099（单一 owner）', async () => {
    const { metrics, authMetrics } = createMetrics()
    const { guard, context } = createGuard({
      auth: buildAuth({ withSubject: false, declarationValid: false }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC]: { reason: 'spec-callback' },
      },
      mode: 'all',
      metrics: authMetrics,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionWouldDeny)).toEqual([])
    expect(await readMetric(metrics, AUTH_METRIC_NAMES.admissionObserve)).toEqual([
      expect.objectContaining({
        labels: { stage: 'entry', reason: 'declaration_invalid', decision: 'deny' },
        value: 1,
      }),
    ])
  })

  it('default-deny：缺元数据的已认证请求 → 40122（K5 语义，all 不 fail-closed）', async () => {
    const { guard, context } = createGuard({
      auth: buildAuth({}),
      mode: 'default-deny',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })

  it('default-deny：跨 realm / 跨 clientType 元数据同样 40122（与 observe 的 would_deny 对照）', async () => {
    const crossRealm = createGuard({
      auth: buildAuth({ realm: 'admin', clientType: 'admin-web' }),
      metadata: { [WalnutAdminConstDecoratorAuthMetadataKey.REALM]: ['app'] },
      mode: 'default-deny',
    })
    await expect(crossRealm.guard.canActivate(crossRealm.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )

    const crossClient = createGuard({
      auth: buildAuth({ clientType: 'admin-desktop' }),
      metadata: {
        [WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE]: ['admin-web'],
      },
      mode: 'default-deny',
    })
    await expect(crossClient.guard.canActivate(crossClient.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
  })
})
