import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type {
  IWalnutAdminAuthorizationProvider,
  IWalnutAdminAuthorizationRoleSnapshot,
} from '../authorization/authorization.port'
import { Role } from '@walnut/contract'
import { isWalnutAdminRootActor } from '../authorization/permission-matcher'

/**
 * 请求级授权事实 memo（K3）：effective 角色 / isRoot / isVisitorOnly / 权限 /
 * dataScope 的单次计算容器（WeakMap 挂请求，不回写 `req.auth`）。
 * 只读 AuthorizationProvider；**失败按 fail-closed**（Promise 缓存 reject，
 * Permission 40105 / Role 40106 / MFA 不豁免），绝不回退 `request.user` 的 AT 快照。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md（K3 / §6）
 */

export interface IWalnutAdminAuthContextMemoSubject {
  userId: string
  realm?: IWalnutAdminRealm
  clientType?: IWalnutAdminClientType
}

/** memo 的一次性快照（守卫按需取子集） */
export interface IWalnutAdminAuthContextMemoSnapshot {
  roles: IWalnutAdminAuthorizationRoleSnapshot
  /** effective 角色名（SWITCH 收窄后） */
  roleNames: readonly string[]
  /** effective 角色模式（`app.functional.role` 解析结果） */
  roleMode: string
  /** 是否 root（COMBINE = 集合含 root；SWITCH = 当前角色是 root） */
  isRoot: boolean
  /** effective 集合是否**恰好** visitor（空集合不算；失败不豁免） */
  isVisitorOnly: boolean
  permissions: readonly string[]
  dataScope: IWalnutAdminDataScopeDescriptor
}

/** memo 读取失败（fail-closed 的受控错误；调用方只判类型，不透传 provider 细节） */
export class WalnutAdminAuthContextMemoError extends Error {
  readonly memoCause?: unknown

  constructor(message: string, memoCause?: unknown) {
    super(message)
    this.name = 'WalnutAdminAuthContextMemoError'
    this.memoCause = memoCause
  }
}

/** 构造失败包装：保留原始错误，但不把 provider 的堆栈拼进用户可见文案 */
function memoFailure(operation: string, error: unknown): WalnutAdminAuthContextMemoError {
  return new WalnutAdminAuthContextMemoError(
    `AuthContextMemo ${operation} failed (fail-closed)`,
    error,
  )
}

export class WalnutAdminAuthContextMemo {
  private rolesPromise: Promise<IWalnutAdminAuthorizationRoleSnapshot> | undefined
  private permissionsPromise: Promise<readonly string[]> | undefined
  private dataScopePromise: Promise<IWalnutAdminDataScopeDescriptor> | undefined

  constructor(
    private readonly provider: IWalnutAdminAuthorizationProvider,
    private readonly subject: IWalnutAdminAuthContextMemoSubject,
  ) {}

  /** effective 角色快照（单次计算；失败缓存为 reject） */
  async getRoles(): Promise<IWalnutAdminAuthorizationRoleSnapshot> {
    if (this.rolesPromise === undefined) {
      this.rolesPromise = this.provider
        .getRoles(this.subject.userId, this.subject.realm, this.subject.clientType)
        .catch((error: unknown) => {
          throw memoFailure('getRoles', error)
        })
    }

    return this.rolesPromise
  }

  /** effective 角色名（SWITCH 收窄后的集合） */
  async getEffectiveRoleNames(): Promise<readonly string[]> {
    return (await this.getRoles()).roleNames
  }

  /**
   * visitor 豁免的唯一判据：effective 集合**非空且恰好只有 visitor**。
   * 失败 / 空集合 → false（不豁免 = fail-closed）。
   */
  async isVisitorOnly(): Promise<boolean> {
    try {
      const roleNames = await this.getEffectiveRoleNames()
      return roleNames.length > 0 && roleNames.every((roleName) => roleName === Role.VISITOR)
    } catch {
      return false
    }
  }

  /** root 短路（effective 视角，与 permission / role guard 同口径） */
  async isRoot(): Promise<boolean> {
    const roles = await this.getRoles()
    return isWalnutAdminRootActor(roles.effectiveRoleMode, roles.roleNames, roles.currentRoleName)
  }

  /** 权限串（单次计算；失败缓存为 reject） */
  async getPermissions(): Promise<readonly string[]> {
    if (this.permissionsPromise === undefined) {
      this.permissionsPromise = this.provider
        .getPermissions(this.subject.userId, this.subject.realm, this.subject.clientType)
        .then((permissions) => permissions as readonly string[])
        .catch((error: unknown) => {
          throw memoFailure('getPermissions', error)
        })
    }

    return this.permissionsPromise
  }

  /** 数据权限描述符（单次计算；失败缓存为 reject） */
  async getDataScope(): Promise<IWalnutAdminDataScopeDescriptor> {
    if (this.dataScopePromise === undefined) {
      this.dataScopePromise = this.provider
        .getDataScope(this.subject.userId, this.subject.realm, this.subject.clientType)
        .catch((error: unknown) => {
          throw memoFailure('getDataScope', error)
        })
    }

    return this.dataScopePromise
  }

  /** 一次性聚合（测试 / 诊断用；guard 按需只取自己的那一项） */
  async getSnapshot(): Promise<IWalnutAdminAuthContextMemoSnapshot> {
    const [roles, permissions, dataScope] = await Promise.all([
      this.getRoles(),
      this.getPermissions(),
      this.getDataScope(),
    ])

    return {
      roles,
      roleNames: roles.roleNames,
      roleMode: roles.effectiveRoleMode,
      isRoot: isWalnutAdminRootActor(
        roles.effectiveRoleMode,
        roles.roleNames,
        roles.currentRoleName,
      ),
      isVisitorOnly:
        roles.roleNames.length > 0 &&
        roles.roleNames.every((roleName) => roleName === Role.VISITOR),
      permissions,
      dataScope,
    }
  }
}

/** 请求 → memo 的绑定（WeakMap：请求回收即释放，不污染 `req.auth`） */
const memoByRequest = new WeakMap<object, WalnutAdminAuthContextMemo>()

interface IWalnutAdminAuthContextMemoRequest {
  auth?: IWalnutAdminAuthContext | null
  user?: {
    userId?: unknown
    realm?: unknown
    ct?: unknown
  } | null
}

function resolveMemoSubject(
  request: IWalnutAdminAuthContextMemoRequest,
): IWalnutAdminAuthContextMemoSubject | null {
  const subject = request.auth?.subject ?? null

  if (subject !== null) {
    return { userId: subject.userId, realm: subject.realm, clientType: subject.clientType }
  }

  // AuthContext 缺失（回滚 / 中间件未注册）时才用 AT payload 的**身份字段**；
  // 角色 / 权限派生结论仍然只来自 provider（禁止快照回退）。
  const user = request.user

  if (user === null || user === undefined || typeof user.userId !== 'string') {
    return null
  }

  return {
    userId: user.userId,
    realm: typeof user.realm === 'string' ? (user.realm as IWalnutAdminRealm) : undefined,
    clientType: typeof user.ct === 'string' ? (user.ct as IWalnutAdminClientType) : undefined,
  }
}

/**
 * 取得当前请求的 memo（懒创建）。
 * provider / 身份缺失 → null（调用方 fail-closed：Permission/Role 拒绝、MFA 不豁免）。
 */
export function getWalnutAdminAuthContextMemo(
  request: IWalnutAdminAuthContextMemoRequest,
  provider: IWalnutAdminAuthorizationProvider | undefined,
): WalnutAdminAuthContextMemo | null {
  if (provider === undefined) {
    return null
  }

  const subject = resolveMemoSubject(request)

  if (subject === null) {
    return null
  }

  const existing = memoByRequest.get(request)
  if (existing !== undefined) {
    return existing
  }

  const memo = new WalnutAdminAuthContextMemo(provider, subject)
  memoByRequest.set(request, memo)
  return memo
}
