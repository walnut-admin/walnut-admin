import type { IWalnutAdminOpaquePasswordStatus } from '@walnut/contract/identity'
import { OPAQUE_IDENTITY_FORMAT } from '@walnut/contract/identity'
import { isLoginIdentityUsable } from './login-identifier'

export interface IOpaquePasswordIdentityRowLike {
  metadata?: Record<string, unknown> | null
  status?: boolean | null
  verified?: boolean | null
}

/**
 * 口令身份行是否可按 OPAQUE registration record 读取：
 * - 仅 `metadata.format === 'opaque-v1'` 可读；
 * - 缺失 metadata / 缺失 format / 空串 / 任何未知格式 → 不可读
 *   （绝不尝试按 OPAQUE 解析，需经 OTP 重置后覆盖为 opaque-v1）。
 */
export function isOpaquePasswordMetadataCompatible(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return metadata?.format === OPAQUE_IDENTITY_FORMAT
}

/**
 * 口令身份状态：`set` = 行存在；`usable` = opaque-v1 且 status/verified 可用；
 * `resetRequired` = 行存在但不可用（缺格式 / 未知格式 / 停用 / 未验证，需 OTP 重设）。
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
