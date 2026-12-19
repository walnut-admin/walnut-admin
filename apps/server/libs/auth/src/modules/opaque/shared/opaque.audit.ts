import type { IWalnutAdminRealm } from '@walnut/contract'
import { Realm } from '@walnut/contract'
import { digestLogIdentifier } from '../../shared/log-privacy'

/**
 * 统一 OPAQUE 登录链的审计上下文（仅供 controller 失败/成功日志使用，不序列化给客户端）。
 * 放在 WeakMap 里随异常对象走：服务层知道账号 realm / userId，controller 拿到后再写
 * `sys_log_auth`，避免在匿名入口重复查库，也避免把账号信息塞进异常响应体。
 */
export interface IOpaqueAuditMeta {
  realm?: IWalnutAdminRealm
  userId?: string
  userName?: string
  /** 已按 realm 处理过的审计标识（app realm 摘要 / admin 保持既有口径） */
  identifier: string
  countTowardsIdentifierLock?: boolean
}

const auditMeta = new WeakMap<object, IOpaqueAuditMeta>()

/** 给错误对象挂审计上下文（原样返回，方便 throw attach(...)） */
export function attachOpaqueAuditMeta<T extends object>(error: T, meta: IOpaqueAuditMeta): T {
  auditMeta.set(error, meta)
  return error
}

export function readOpaqueAuditMeta(error: unknown): IOpaqueAuditMeta | undefined {
  if (error === null || typeof error !== 'object') {
    return undefined
  }
  return auditMeta.get(error)
}

function looksLikeContactIdentifier(value: string): boolean {
  return value.includes('@') || /^\+?[0-9\s-]{7,}$/.test(value)
}

/**
 * 按实际账号 realm 决定审计标识：app realm 一律摘要；admin 保持既有 userName 口径；
 * 未知 realm（登录前失败 / 账号不存在）对疑似邮箱 / 手机号的输入也摘要，绝不落原文。
 */
export function opaqueAuditIdentifier(identifier: string, realm?: IWalnutAdminRealm): string {
  if (realm === Realm.APP) {
    return digestLogIdentifier(identifier)
  }

  if (realm === Realm.ADMIN) {
    return identifier
  }

  return looksLikeContactIdentifier(identifier) ? digestLogIdentifier(identifier) : identifier
}
