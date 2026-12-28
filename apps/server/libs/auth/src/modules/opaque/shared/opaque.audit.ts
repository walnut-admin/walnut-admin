import { digestLogIdentifier } from '../../shared/log-privacy'

/**
 * 统一 OPAQUE 登录链的审计上下文（仅供 controller 失败/成功日志使用，不序列化给客户端）。
 * 放在 WeakMap 里随异常对象走：服务层知道 userId / userName，controller 拿到后再写
 * `sys_log_auth`，避免在匿名入口重复查库，也避免把账号信息塞进异常响应体。
 */
export interface IOpaqueAuditMeta {
  userId?: string
  userName?: string
  /** 审计标识一律摘要（`len=N,sha256:...`），绝不落原文 */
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

/**
 * 审计标识：所有登录标识（用户名 / 邮箱 / 手机号）统一摘要，绝不落原文。
 */
export function opaqueAuditIdentifier(identifier: string): string {
  return digestLogIdentifier(identifier)
}
