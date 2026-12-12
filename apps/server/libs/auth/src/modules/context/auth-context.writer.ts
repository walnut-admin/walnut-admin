import { DefaultRealm } from '@walnut/contract'

/**
 * `AuthContext` 的唯一运行时写入口（K0）：无 DI 纯函数，middleware / JWT strategy /
 * DeviceGuard / finalize interceptor 直接 import，不做模块间装配。
 * 边界（由 auth-context-write.drift.spec.ts 机械拦）：只有本文件与 middleware 能创建
 * `req.auth`；setter 逐字段拷贝（不透传 isRoot / isVisitorOnly / effective* 等派生结论）；
 * freeze 后任何写入抛错。
 */

export interface IWalnutAdminAuthContextSeed {
  requestId: string
  method: string
  path: string
  route?: string | null
  stage?: WalnutAdminAuthStage
}

/** 空壳 transport（middleware 随后用 `setAuthContextTransport` 填充） */
function createEmptyTransport(): IWalnutAdminAuthTransportFacts {
  return {
    ip: '',
    realIp: '',
    isPostman: false,
    isDev: false,
  }
}

/** 无声明时的默认 declaration（与 `resolveClientContext` 的「缺省 admin-web」口径一致） */
function createEmptyDeclaration(): IWalnutAdminAuthDeclarationFacts {
  return {
    clientType: null,
    raw: null,
    source: 'none',
    valid: true,
    derivedRealm: DefaultRealm,
  }
}

function assertMutable(context: IWalnutAdminAuthContext): void {
  if (Object.isFrozen(context)) {
    throw new TypeError('AuthContext is frozen; no writes are allowed after finalize')
  }
}

function copyTransport(transport: IWalnutAdminAuthTransportFacts): IWalnutAdminAuthTransportFacts {
  return {
    ip: transport.ip,
    realIp: transport.realIp,
    isPostman: transport.isPostman,
    isDev: transport.isDev,
  }
}

function copyDeclaration(
  declaration: IWalnutAdminAuthDeclarationFacts,
): IWalnutAdminAuthDeclarationFacts {
  return {
    clientType: declaration.clientType,
    raw: declaration.raw,
    source: declaration.source,
    valid: declaration.valid,
    derivedRealm: declaration.derivedRealm,
  }
}

function copyDevice(device: IWalnutAdminAuthDeviceFacts): IWalnutAdminAuthDeviceFacts {
  const copy: IWalnutAdminAuthDeviceFacts = {
    deviceId: device.deviceId,
    source: device.source,
    verified: device.verified,
  }

  if (device.state !== undefined) {
    copy.state = device.state
  }

  return copy
}

/**
 * 逐字段拷贝 subject —— **只接受原始事实**。
 * 调用方多传 `isRoot` / `isVisitorOnly` / `effectiveRoleNames` 也不会被保存（运行时白名单），
 * 类型层同时由 `IWalnutAdminAuthSubjectFacts` 拦住。
 */
function copySubject(subject: IWalnutAdminAuthSubjectFacts): IWalnutAdminAuthSubjectFacts {
  return {
    userId: subject.userId,
    sessionId: subject.sessionId,
    deviceId: subject.deviceId,
    realm: subject.realm,
    clientType: subject.clientType,
    authzVersion: subject.authzVersion,
    roleIds: [...subject.roleIds],
    roleNames: [...subject.roleNames],
    roleMode: subject.roleMode,
    currentRoleName: subject.currentRoleName,
    mfaSetup: subject.mfaSetup,
    mfaVerified: subject.mfaVerified,
  }
}

function copySession(session: IWalnutAdminAuthSessionFacts): IWalnutAdminAuthSessionFacts {
  const copy: IWalnutAdminAuthSessionFacts = {
    realm: session.realm,
    clientType: session.clientType,
  }

  if (session.absoluteExpiresAt !== undefined) {
    copy.absoluteExpiresAt = session.absoluteExpiresAt
  }

  return copy
}

function copyRealmFacts(facts: IWalnutAdminAuthRealmFacts): IWalnutAdminAuthRealmFacts {
  return {
    tokenRealm: facts.tokenRealm,
    tokenClientType: facts.tokenClientType,
    sessionRealm: facts.sessionRealm,
    sessionClientType: facts.sessionClientType,
    derivedRealm: facts.derivedRealm,
    consistent: facts.consistent,
  }
}

function copyPolicy(policy: IWalnutAdminAuthPolicyFacts): IWalnutAdminAuthPolicyFacts {
  return {
    // 浅拷贝，避免 freeze 上下文时冻结策略服务的共享缓存对象
    entry: policy.entry === null ? null : { ...policy.entry },
    subject: policy.subject === null ? null : { ...policy.subject },
    source: policy.source,
    version: policy.version,
  }
}

/** 决策一旦 append 即不可变（append-only 语义） */
function freezeDecision(decision: IWalnutAdminAuthDecision): IWalnutAdminAuthDecision {
  const obligations = decision.obligations.map((obligation) => Object.freeze({ ...obligation }))

  return Object.freeze({
    ...decision,
    obligations: Object.freeze(obligations) as unknown as IWalnutAdminAuthObligation[],
  })
}

/** 创建请求级空壳；middleware 是唯一调用方（K0） */
export function createAuthContext(seed: IWalnutAdminAuthContextSeed): IWalnutAdminAuthContext {
  return {
    requestId: seed.requestId,
    method: seed.method,
    path: seed.path,
    route: seed.route ?? null,
    transport: createEmptyTransport(),
    declaration: createEmptyDeclaration(),
    device: null,
    subject: null,
    session: null,
    realmFacts: null,
    policy: null,
    obligations: [],
    decisions: [],
    stage: seed.stage ?? 'pre-auth',
  }
}

export function setAuthContextTransport(
  context: IWalnutAdminAuthContext,
  transport: IWalnutAdminAuthTransportFacts,
): void {
  assertMutable(context)
  Object.assign(context.transport, copyTransport(transport))
}

export function setAuthContextDeclaration(
  context: IWalnutAdminAuthContext,
  declaration: IWalnutAdminAuthDeclarationFacts,
): void {
  assertMutable(context)
  context.declaration = copyDeclaration(declaration)
}

export function setAuthContextDevice(
  context: IWalnutAdminAuthContext,
  device: IWalnutAdminAuthDeviceFacts,
): void {
  assertMutable(context)
  context.device = copyDevice(device)
}

export function setAuthContextSubject(
  context: IWalnutAdminAuthContext,
  subject: IWalnutAdminAuthSubjectFacts,
): void {
  assertMutable(context)
  context.subject = copySubject(subject)
}

export function setAuthContextSession(
  context: IWalnutAdminAuthContext,
  session: IWalnutAdminAuthSessionFacts,
): void {
  assertMutable(context)
  context.session = copySession(session)
}

export function setAuthContextRealmFacts(
  context: IWalnutAdminAuthContext,
  facts: IWalnutAdminAuthRealmFacts,
): void {
  assertMutable(context)
  context.realmFacts = copyRealmFacts(facts)
}

export function setAuthContextPolicy(
  context: IWalnutAdminAuthContext,
  policy: IWalnutAdminAuthPolicyFacts,
): void {
  assertMutable(context)
  context.policy = copyPolicy(policy)
}

/** `pre-auth` → `post-auth` 由 JWT 侧（K1）推进；K0 恒为 `pre-auth` */
export function setAuthContextStage(
  context: IWalnutAdminAuthContext,
  stage: WalnutAdminAuthStage,
): void {
  assertMutable(context)
  context.stage = stage
}

/** 追加一条准入决策（append-only；条目本身立即冻结） */
export function addAuthContextDecision(
  context: IWalnutAdminAuthContext,
  decision: IWalnutAdminAuthDecision,
): void {
  assertMutable(context)
  context.decisions.push(freezeDecision(decision))
}

/**
 * 冻结上下文及所有已存在的嵌套事实对象。
 *
 * 在 strict mode（ESM 恒严格）下，冻结后对嵌套字段的赋值会抛 TypeError；本文件的 setter
 * 额外给出更明确的错误信息。冻结是幂等的。
 */
export function freezeAuthContext(context: IWalnutAdminAuthContext): IWalnutAdminAuthContext {
  if (Object.isFrozen(context)) {
    return context
  }

  Object.freeze(context.transport)
  Object.freeze(context.declaration)

  if (context.device !== null) {
    Object.freeze(context.device)
  }
  if (context.subject !== null) {
    Object.freeze(context.subject.roleIds)
    Object.freeze(context.subject.roleNames)
    Object.freeze(context.subject)
  }
  if (context.session !== null) {
    Object.freeze(context.session)
  }
  if (context.realmFacts !== null) {
    Object.freeze(context.realmFacts)
  }
  if (context.policy !== null) {
    if (context.policy.entry !== null) {
      Object.freeze(context.policy.entry)
    }
    if (context.policy.subject !== null) {
      Object.freeze(context.policy.subject)
    }
    Object.freeze(context.policy)
  }

  context.obligations.forEach((obligation) => Object.freeze(obligation))
  Object.freeze(context.obligations)

  context.decisions.forEach((decision) => {
    decision.obligations.forEach((obligation) => Object.freeze(obligation))
    Object.freeze(decision.obligations)
    Object.freeze(decision)
  })
  Object.freeze(context.decisions)

  return Object.freeze(context)
}
