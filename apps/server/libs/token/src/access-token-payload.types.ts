import type { RoleModeType } from '@walnut/contract'

/**
 * JWT access token payload 构造的窄输入（libs 解耦）。
 *
 * 原签名 `SysUserEntity & Partial<ISysUserPopulated>` 把 app 的 PG 实体与 user repo
 * 的 junction 读出形态拖进 lib；`getJwtAccessTokenPayload` 实际只读下面这几个字段，
 * 故以结构类型收窄（Tier 2 归档计划「Replace with plain interface」的落地）。
 * app 侧的 SysUserEntity（可带 roles_list junction 组装）结构上天然满足，调用点由
 * tsc 守护 —— 字段改名/增删会直接红在 app 的传参处。
 */
export interface IWalnutAdminAccessTokenPayloadInputRole {
  id: string
  roleName: string
  /** 停用角色不进 AT 快照（否则 @HasRole 仍会命中停用的 developer/root） */
  status?: boolean
  /** 角色显式属性：超级角色（只用于客户端导航提示，服务端授权仍按实时 flags） */
  isSuper?: boolean
  /** 角色显式属性：绑定即要求 MFA */
  requireMfa?: boolean
}

export interface IWalnutAdminAccessTokenPayloadInput {
  id: string
  userName: string | null
  currentRole: string | null
  /** `sys_user.role_mode`（DB CHECK `ck_user_role_mode`：switchable / combinable） */
  roleMode: RoleModeType
  mfaSetup: boolean
  roles_list?: IWalnutAdminAccessTokenPayloadInputRole[]
}

/**
 * 附在 AT payload 对象上的**内部角色 flags 元数据**（Symbol 键，不进入 JWT claims）。
 * 用于登录 / 刷新签发时计算 `isSuper` 与 `mfaSetupRequired`，不信任客户端提交值。
 */
export const WALNUT_ADMIN_AT_ROLE_FLAGS = Symbol('WALNUT_ADMIN_AT_ROLE_FLAGS')

export interface IWalnutAdminAccessTokenRoleFlags {
  /** 有效角色集合中任一 require_mfa=true（或角色缺失时由调用方按 null fail-closed） */
  requiresMfa: boolean
  /** 有效角色集合是否含 is_super */
  hasSuper: boolean
}

/** 读取 AT payload 上的角色 flags 元数据；缺失（旧 payload / 测试替身）返回 null */
export function readAccessTokenRoleFlags(payload: object): IWalnutAdminAccessTokenRoleFlags | null {
  const flags = (payload as Record<symbol, unknown>)[WALNUT_ADMIN_AT_ROLE_FLAGS]
  if (flags === null || typeof flags !== 'object') return null
  const candidate = flags as Partial<IWalnutAdminAccessTokenRoleFlags>
  if (typeof candidate.requiresMfa !== 'boolean' || typeof candidate.hasSuper !== 'boolean') {
    return null
  }
  return { requiresMfa: candidate.requiresMfa, hasSuper: candidate.hasSuper }
}
