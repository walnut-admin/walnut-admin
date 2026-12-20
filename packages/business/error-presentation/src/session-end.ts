/**
 * 会话终态「原因 → 用户可读提示」映射（`describeSessionEndNotice`）。
 * 不做终态判定（归 `@walnut/request` + 端清态）；只在已判定结束后把 wire `meta.revokeReason`（或终态码）
 * 翻成登录页一次性提示。只做白名单映射，未知 / 类型不对 / 大小写变体一律回落（不模糊匹配）；
 * 不把 meta 原值拼进 key / 文案 / fallback。`rotate` / `rotation_in_progress` → `present: false`
 * （不是会话结束，端不得展示）。`40109` duplicateAuth 仍 present（一次性提示）。
 * 口径 / 文案表见 README §5。
 */

import type { ErrorSeverity } from './types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { deepFreeze } from './freeze'
import { readMetaString } from './meta'

/** 会话结束的语义大类（端可按它选图标 / 严重级别 / 是否展示）。 */
export const ALL_SESSION_END_KINDS = [
  'force-quit',
  'role-banned',
  'account-banned',
  'device-risk',
  'device-banned',
  'version-upgrade',
  'credential-changed',
  'reuse',
  'client-mismatch',
  'sign-key-revoked',
  'duplicate',
  'expired',
  'rotate-grace',
  'generic',
] as const
export type SessionEndKind = (typeof ALL_SESSION_END_KINDS)[number]

/** 稳定细分原因 id（key 的一段；**不是** wire 原值拼接，全部来自白名单）。 */
export const ALL_SESSION_END_REASON_IDS = [
  'forceQuitOnline',
  'forceQuitOffline',
  'userKickOther',
  'currentRoleBanned',
  'currentUserBanned',
  'deviceHighRisk',
  'deviceBanned',
  'versionUpgrade',
  'credentialChanged',
  'rotate',
  'duplicateAuth',
  'clientMismatch',
  'absoluteExpired',
  'rtReuse',
  'signKeyRevoked',
  'generic',
] as const
export type SessionEndReasonId = (typeof ALL_SESSION_END_REASON_IDS)[number]

/** `describeSessionEndNotice` 的返回值（冻结、纯数据）。 */
export interface SessionEndNotice {
  readonly kind: SessionEndKind
  readonly reason: SessionEndReasonId
  /** 文案 key：`errors.sessionEnd.<reason>.title`（端优先查 i18n，缺词条用 fallbackTitle）。 */
  readonly titleKey: string
  /** 文案 key：`errors.sessionEnd.<reason>.message`（端优先查 i18n，缺词条用 fallback）。 */
  readonly messageKey: string
  readonly fallbackTitle: string
  /** 中文兜底文案（登录页一次性 banner 的正文）。 */
  readonly fallback: string
  readonly severity: ErrorSeverity
  /** false = 不是真正的会话结束（rotate 并发宽限），端**不得**展示。 */
  readonly present: boolean
}

function notice(
  reason: SessionEndReasonId,
  kind: SessionEndKind,
  fallbackTitle: string,
  fallback: string,
  severity: ErrorSeverity,
  present = true,
): SessionEndNotice {
  return {
    kind,
    reason,
    titleKey: `errors.sessionEnd.${reason}.title`,
    messageKey: `errors.sessionEnd.${reason}.message`,
    fallbackTitle,
    fallback,
    severity,
    present,
  }
}

/** 16 个原因 id 的固定文案表（key + 中文 fallback）；`describeSessionEndNotice` 从它取冻结对象。 */
export const SESSION_END_NOTICES: Readonly<Record<SessionEndReasonId, SessionEndNotice>> =
  deepFreeze({
    forceQuitOnline: notice(
      'forceQuitOnline',
      'force-quit',
      '已被强制下线',
      '您已被管理员强制下线，请重新登录。',
      'warning',
    ),
    forceQuitOffline: notice(
      'forceQuitOffline',
      'force-quit',
      '已被强制下线',
      '您已被管理员强制下线，请重新登录。',
      'warning',
    ),
    userKickOther: notice(
      'userKickOther',
      'force-quit',
      '已在其他设备登录',
      '您已在其他设备登录，本会话已结束。',
      'warning',
    ),
    currentRoleBanned: notice(
      'currentRoleBanned',
      'role-banned',
      '角色已停用',
      '当前角色已被停用，请重新登录。',
      'warning',
    ),
    currentUserBanned: notice(
      'currentUserBanned',
      'account-banned',
      '账号已被禁用',
      '账号已被禁用，请联系管理员。',
      'error',
    ),
    deviceHighRisk: notice(
      'deviceHighRisk',
      'device-risk',
      '会话因安全风险结束',
      '本次会话因安全风险已结束，请重新登录。',
      'warning',
    ),
    deviceBanned: notice(
      'deviceBanned',
      'device-banned',
      '设备已被禁用',
      '本设备已被管理员禁用，请使用其他设备或联系管理员。',
      'error',
    ),
    versionUpgrade: notice(
      'versionUpgrade',
      'version-upgrade',
      '系统已升级',
      '系统已升级，请重新登录。',
      'info',
    ),
    credentialChanged: notice(
      'credentialChanged',
      'credential-changed',
      '账号安全信息已变更',
      '账号安全信息已变更，请重新登录。',
      'warning',
    ),
    rotate: notice(
      'rotate',
      'rotate-grace',
      '会话刷新中',
      '会话正在刷新，请稍后重试。',
      'info',
      false,
    ),
    duplicateAuth: notice(
      'duplicateAuth',
      'duplicate',
      '会话已结束',
      '已结束本设备旧会话，请重新登录。',
      'warning',
    ),
    clientMismatch: notice(
      'clientMismatch',
      'client-mismatch',
      '会话已结束',
      '登录端与会话不匹配，请使用正确的客户端重新登录。',
      'warning',
    ),
    absoluteExpired: notice(
      'absoluteExpired',
      'expired',
      '会话已结束',
      '会话已达到最长有效期，请重新登录。',
      'warning',
    ),
    rtReuse: notice(
      'rtReuse',
      'reuse',
      '会话已结束',
      '检测到旧令牌重放，本会话已失效，请重新登录。',
      'error',
    ),
    signKeyRevoked: notice(
      'signKeyRevoked',
      'sign-key-revoked',
      '会话已结束',
      '会话签名密钥已失效，请重新登录。',
      'warning',
    ),
    generic: notice('generic', 'generic', '会话已结束', '会话已结束，请重新登录。', 'warning'),
  })

/** `meta.revokeReason` → 细分原因 id（白名单；`updatePass` 等四个凭据变更共用一个原因）。 */
const REVOKE_REASON_TO_NOTICE: Readonly<Record<string, SessionEndReasonId>> = {
  rotate: 'rotate',
  updatePass: 'credentialChanged',
  resetPass: 'credentialChanged',
  updateEmail: 'credentialChanged',
  updatePhoneNumber: 'credentialChanged',
  forceQuitOnline: 'forceQuitOnline',
  forceQuitOffline: 'forceQuitOffline',
  currentRoleBanned: 'currentRoleBanned',
  currentUserBanned: 'currentUserBanned',
  deviceBanned: 'deviceBanned',
  deviceHighRisk: 'deviceHighRisk',
  versionUpgrade: 'versionUpgrade',
  userKickOther: 'userKickOther',
}

/** 终态码 → 细分原因 id（仅在 `meta.revokeReason` 缺失 / 不可识别时使用）。 */
const CODE_TO_NOTICE: Readonly<Record<number, SessionEndReasonId>> = {
  [Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED]: 'generic',
  [Code.UNAUTHORIZED_DUPLICATE_AUTH]: 'duplicateAuth',
  [Code.UNAUTHORIZED_CLIENT_MISMATCH]: 'clientMismatch',
  [Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'absoluteExpired',
  [Code.UNAUTHORIZED_RT_REUSE_DETECTED]: 'rtReuse',
  [Code.UNAUTHORIZED_SESSION_KEY_REVOKED]: 'signKeyRevoked',
}

/**
 * 会触发「会话终态提示」的码（**不含** 40100 —— 三端 override 为 business，不清态、不落登录页；
 * 也不含 40118 账号锁定 —— 那是临时锁定页，不是会话结束）。
 */
export const SESSION_END_CODES: readonly number[] = Object.freeze([
  Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
  Code.UNAUTHORIZED_DUPLICATE_AUTH,
  Code.UNAUTHORIZED_CLIENT_MISMATCH,
  Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  Code.UNAUTHORIZED_RT_REUSE_DETECTED,
  Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
])

/**
 * 会话结束原因 → 登录页一次性提示（纯函数；返回冻结对象）。
 * 调用：`describeSessionEndNotice(meta, code?)` —— 仅在 request 已判定终态 / 清态后调用；
 * 不判断是否结束（任何输入都给 notice，未知 → generic）。优先级：revokeReason 白名单 >
 * 40127 rotation_in_progress > code > generic；`present === false`（rotate）端不得展示。
 */
export function describeSessionEndNotice(
  meta?: Readonly<Record<string, unknown>> | null,
  code?: number,
): SessionEndNotice {
  const revokeReason = readMetaString(meta, 'revokeReason')
  if (revokeReason !== undefined && Object.hasOwn(REVOKE_REASON_TO_NOTICE, revokeReason)) {
    const mapped = REVOKE_REASON_TO_NOTICE[revokeReason]
    if (mapped !== undefined) return SESSION_END_NOTICES[mapped]
  }

  if (
    code === Code.UNAUTHORIZED_SESSION_KEY_REVOKED &&
    readMetaString(meta, 'reason') === 'rotation_in_progress'
  ) {
    return SESSION_END_NOTICES.rotate
  }

  if (code !== undefined && Object.hasOwn(CODE_TO_NOTICE, code)) {
    const mapped = CODE_TO_NOTICE[code]
    if (mapped !== undefined) return SESSION_END_NOTICES[mapped]
  }

  return SESSION_END_NOTICES.generic
}
