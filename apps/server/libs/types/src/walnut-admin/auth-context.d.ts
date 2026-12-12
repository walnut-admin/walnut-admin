import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminClientType,
  IWalnutAdminRealm,
  RoleModeType,
} from '@walnut/contract'

/**
 * 请求级认证上下文（AuthContext）的纯类型声明（K0）。
 *
 * 口径（auth-kernel-refactor-plan §1.2）：
 * - 只放**事实**，不放判定结论：`isRoot` / `isVisitorOnly` / SWITCH 收窄后的有效角色集
 *   由 `AuthorizationProvider` 在 K1/K5 计算（失败 fail-closed），禁止由 JWT 层预算 ——
 *   JWT 拿不到 `effectiveRoleMode` 与收窄集合，预算会重新打开提权面；
 * - 公开形状可序列化、可断言、可冻结；角色快照 / 权限 / 数据权限的一次性 memo 是独立对象
 *   （`IWalnutAdminAuthContextMemo`），K0 只保留类型、不实现、不挂到请求上；
 * - 运行时唯一写入口是 `libs/auth` 的 `auth-context.writer.ts`；middleware 只创建空壳，
 *   guard 只写自己的事实，interceptor 在 handler 前冻结。
 */
declare global {
  /** 上下文构建阶段：`pre-auth` 只有请求事实；`post-auth` 才有 subject / session / realmFacts */
  type WalnutAdminAuthStage = 'pre-auth' | 'post-auth'

  /** 请求传输层事实（middleware 写，全局不查 Redis/PG） */
  interface IWalnutAdminAuthTransportFacts {
    /** Express `req.ip`（trust proxy 口径） */
    ip: string
    /** 边缘覆写后的真实 IP（`req.realIp`） */
    realIp: string
    /** 是否 dev 环境的 Postman 运行时（噪声过滤，不是安全边界） */
    isPostman: boolean
    /** 是否 dev 环境（模块求值期常量） */
    isDev: boolean
  }

  /** 客户端自报端的解析结果；**不是身份**，只在匿名入口参与白名单/策略选择 */
  interface IWalnutAdminAuthDeclarationFacts {
    /** 合法声明值；未声明或非法时为 null */
    clientType: IWalnutAdminClientType | null
    /** 原始声明串（非法值也保留供审计；未声明为 null） */
    raw: string | null
    source: 'header' | 'body' | 'query' | 'none'
    /** 显式声明了非法值时为 false；未声明（source=none）按「无声明」处理，仍为 true */
    valid: boolean
    /** 服务端推导值：声明端 → realm；未声明按 admin-web */
    derivedRealm: IWalnutAdminRealm
  }

  /** 设备事实（DeviceGuard 校验通过后写，只写不读） */
  interface IWalnutAdminAuthDeviceFacts {
    deviceId: string
    source: 'cookie' | 'header'
    /** 是否走完设备形态 / 存在性 / 封禁 / 锁定校验；Postman 等旁路为 false */
    verified: boolean
    /** 校验通过时的设备状态；未做状态校验时缺省 */
    state?: 'active' | 'banned' | 'locked'
  }

  /**
   * 已认证主体的**原始事实**（K1 由 JWT 校验内核写入）。
   *
   * 刻意不含 `isRoot` / `isVisitorOnly` / `effectiveRoleNames` / `effectiveRoleMode`：
   * 这些是授权派生结论，必须由 `AuthorizationProvider` 实时 membership 计算一次（K1/K5），
   * 不能由 JWT 层预算。`roleIds` / `roleNames` / `roleMode` 只是 AT + 会话快照的原始值。
   */
  interface IWalnutAdminAuthSubjectFacts {
    userId: string
    sessionId: string
    deviceId: string
    realm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    authzVersion: number
    roleIds: string[]
    roleNames: string[]
    roleMode: RoleModeType
    currentRoleName: string
    mfaSetup: boolean
    mfaVerified: boolean
  }

  /** 会话记录的权威子集（JWT 校验内核写） */
  interface IWalnutAdminAuthSessionFacts {
    realm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    absoluteExpiresAt?: number
  }

  /** AT / 会话 /（刷新时）RT 行三方一致性的一次性缓存；下游只读，不重查 */
  interface IWalnutAdminAuthRealmFacts {
    tokenRealm: IWalnutAdminRealm
    tokenClientType: IWalnutAdminClientType
    sessionRealm: IWalnutAdminRealm
    sessionClientType: IWalnutAdminClientType
    derivedRealm: IWalnutAdminRealm
    consistent: boolean
  }

  type IWalnutAdminAuthPolicySource = 'row' | 'env' | 'default' | 'unknown'

  /** 端级策略快照（AuthPolicyService 在 K1+ 写入；K0 仅类型） */
  interface IWalnutAdminAuthPolicyFacts {
    entry: IWalnutAdminClientPolicy | null
    subject: IWalnutAdminClientPolicy | null
    source: IWalnutAdminAuthPolicySource
    version: number
  }

  /** 义务（guard 负责落实；AuthPolicyService 决策） */
  type IWalnutAdminAuthObligation =
    | { type: 'device' }
    | { type: 'cap'; challenge: boolean }
    | { type: 'sign'; mode: 'anonymous' | 'session' }
    | { type: 'mfa' }
    | { type: 'stepUp'; level: number; operationType: string }

  type WalnutAdminAuthAdmissionCode = 40099 | 40101 | 40102 | 40121 | 40122

  type IWalnutAdminAuthDecisionStage = 'entry' | 'access' | 'refresh' | 'obligation'

  /** 每次准入的 append-only 决策记录（不落敏感值） */
  interface IWalnutAdminAuthDecision {
    allow: boolean
    /** 受控拒绝码；allow=true 时为空 */
    code?: WalnutAdminAuthAdmissionCode
    reason: string
    obligations: IWalnutAdminAuthObligation[]
    policyVersion: string
    stage: IWalnutAdminAuthDecisionStage
  }

  /**
   * 角色快照 / 权限 / 数据权限的一次性 memo 形状。
   *
   * K0 **不实现、不挂载**。K1/K5 由 `libs/guards` 通过 `AuthorizationProvider` 计算并挂在
   * 同一 request 的独立对象上（不回写公开的 `req.auth`，避免上下文变成可变垃圾场）；
   * memo 读取失败按 fail-closed 处理，禁止回退 AT 快照。
   */
  interface IWalnutAdminAuthContextMemo {
    /** SWITCH 收窄后的有效角色名（实时 membership 计算） */
    roleSnapshot?: Promise<readonly string[]>
    /** 权限串快照 */
    permissions?: Promise<readonly string[]>
    /** 数据权限描述符（端口返回值，失败即 fail-closed） */
    dataScope?: Promise<unknown>
  }

  /** 请求级认证上下文（唯一事实源；handler 前冻结） */
  interface IWalnutAdminAuthContext {
    readonly requestId: string
    readonly method: string
    readonly path: string
    readonly route: string | null
    readonly transport: IWalnutAdminAuthTransportFacts
    declaration: IWalnutAdminAuthDeclarationFacts
    device: IWalnutAdminAuthDeviceFacts | null
    subject: IWalnutAdminAuthSubjectFacts | null
    session: IWalnutAdminAuthSessionFacts | null
    realmFacts: IWalnutAdminAuthRealmFacts | null
    policy: IWalnutAdminAuthPolicyFacts | null
    obligations: IWalnutAdminAuthObligation[]
    decisions: IWalnutAdminAuthDecision[]
    /**
     * `pre-auth` / `post-auth` 由 writer 推进并在 freeze 时固定。
     * K0 恒为 `pre-auth`（尚无 JWT facts 写入者）。
     */
    stage: WalnutAdminAuthStage
  }
}

export {}
