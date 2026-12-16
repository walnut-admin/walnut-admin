import type { IWalnutAdminOpaquePasswordStatus } from '@walnut/contract/identity'
import { OPAQUE_IDENTITY_FORMAT } from '@walnut/contract/identity'
import { isLoginIdentityUsable } from './login-identifier'

/**
 * 旧 app realm Argon2id 口令行的格式标记（已硬切，只作为不可用残留识别）。
 * 常量保留在 identity 层：状态查询只需要读明文 metadata JSONB，不解密 value。
 */
export const LEGACY_APP_PASSWORD_IDENTITY_FORMAT = 'app-password-v1'

export interface IOpaquePasswordIdentityRowLike {
  metadata?: Record<string, unknown> | null
  status?: boolean | null
  verified?: boolean | null
}

/**
 * 口令身份行是否可按 OPAQUE registration record 读取：
 * - 存量 admin OPAQUE 行 metadata 为 `{}` / 缺 format / 空串 → 兼容可读；
 * - 新写入 `format='opaque-v1'` → 可读；
 * - `app-password-v1` 与任何未知显式 format → 不可读（绝不尝试按 OPAQUE 解析）。
 */
export function isOpaquePasswordMetadataCompatible(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  if (metadata === null || metadata === undefined) {
    return true
  }

  const format = metadata.format

  if (format === undefined || format === null || format === '') {
    return true
  }

  return format === OPAQUE_IDENTITY_FORMAT
}

/**
 * 口令身份状态（`set` = identity 行存在；`usable` = OPAQUE 兼容且 status/verified 可用；
 * `resetRequired` = 行存在但不可用，需经 OTP 证明后重设 OPAQUE 口令）。
 */
export function resolveOpaquePasswordStatus(
  row: IOpaquePasswordIdentityRowLike | null | undefined,
): IWalnutAdminOpaquePasswordStatus {
  if (row === null || row === undefined) {
    return { set: false, usable: false, resetRequired: false }
  }

  const usable =
    isOpaquePasswordMetadataCompatible(row.metadata) &&
    isLoginIdentityUsable(row, { requireVerified: true })

  return { set: true, usable, resetRequired: !usable }
}
