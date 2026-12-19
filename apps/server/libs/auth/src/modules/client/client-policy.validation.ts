import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import {
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  isBrowserClientType,
  isChannelAllowedForRealm,
  isChannelAllowedOnCarrier,
  isValidAllowedLoginChannels,
  Realm,
  REALM_POLICY,
} from '@walnut/contract'

/**
 * 策略候选值的跨字段校验（纯函数，DTO 校验之后的第二道）。
 * 返回空数组 = 合法；否则每项点名 `field`，由 service 合成 40099 的 `_devMsg`。
 */
export interface IClientPolicyValidationIssue {
  field: keyof IWalnutAdminClientPolicy
  message: string
}

function isIntegerInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max
}

/**
 * 校验的是**生效值**（PATCH 里 `null` 会先解析成 env / 默认值再进来），
 * 因此允许 `absoluteTtlSeconds: null`（表示继承）。
 */
export function validateClientPolicyCandidate(
  candidate: IWalnutAdminClientPolicy,
): IClientPolicyValidationIssue[] {
  const issues: IClientPolicyValidationIssue[] = []

  if (
    !isIntegerInRange(
      candidate.maxSessions,
      CLIENT_POLICY_MAX_SESSIONS_MIN,
      CLIENT_POLICY_MAX_SESSIONS_MAX,
    )
  ) {
    issues.push({
      field: 'maxSessions',
      message: `maxSessions 必须是 ${CLIENT_POLICY_MAX_SESSIONS_MIN}..${CLIENT_POLICY_MAX_SESSIONS_MAX} 的整数`,
    })
  }

  if (
    candidate.absoluteTtlSeconds !== null &&
    !isIntegerInRange(
      candidate.absoluteTtlSeconds,
      CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
      CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
    )
  ) {
    issues.push({
      field: 'absoluteTtlSeconds',
      message:
        `absoluteTtlSeconds 必须是 ${CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS}..` +
        `${CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS} 的整数，或 null（继承）`,
    })
  }

  if (
    !Object.values(ClientPolicyOnNewLogin).includes(candidate.onNewLogin) ||
    !Object.values(ClientPolicyReplaceScope).includes(candidate.replaceScope)
  ) {
    issues.push({
      field: 'onNewLogin',
      message: 'onNewLogin / replaceScope 必须是 contract 枚举值',
    })
  }

  // allow = 允许并存，必须有多会话空间；单会话上限下只能 reject / replace
  if (candidate.onNewLogin === ClientPolicyOnNewLogin.ALLOW && candidate.maxSessions <= 1) {
    issues.push({
      field: 'onNewLogin',
      message: 'onNewLogin=allow 时 maxSessions 必须大于 1',
    })
  }

  // 在线端不允许降级为无设备 / 无签名（停用端可豁免：status=false 时无流量）。
  // 分别点名各自字段：requireSign=false 不能只报 requireDevice。
  if (candidate.status && !candidate.requireDevice) {
    issues.push({
      field: 'requireDevice',
      message: 'status=true 的端必须 requireDevice=true（停用端可豁免）',
    })
  }
  if (candidate.status && !candidate.requireSign) {
    issues.push({
      field: 'requireSign',
      message: 'status=true 的端必须 requireSign=true（停用端可豁免）',
    })
  }

  // admin realm 的**原生载体**在启用状态下不允许关闭 MFA（K7b realm floor；
  // 停用端可豁免）。浏览器端保留既有档位，不受此条影响。
  if (
    candidate.status &&
    candidate.realm === Realm.ADMIN &&
    !isBrowserClientType(candidate.clientType) &&
    !candidate.requireMfa
  ) {
    issues.push({
      field: 'requireMfa',
      message: 'admin realm 的原生载体在 status=true 时必须 requireMfa=true（停用端可豁免）',
    })
  }

  // allowed_login_channels：合法通道枚举数组且无重复；白名单元素必须是该
  // (realm, clientType) 静态允许的通道（策略行只能收窄，不能声明不存在的组合）
  if (!isValidAllowedLoginChannels(candidate.allowedLoginChannels)) {
    issues.push({
      field: 'allowedLoginChannels',
      message: 'allowedLoginChannels 必须是去重的 LoginChannel 枚举数组',
    })
  } else if (
    candidate.allowedLoginChannels.some(
      (channel) =>
        !isChannelAllowedForRealm(candidate.realm, channel) ||
        !isChannelAllowedOnCarrier(candidate.clientType, channel),
    )
  ) {
    issues.push({
      field: 'allowedLoginChannels',
      message: 'allowedLoginChannels 只能包含该 realm / clientType 静态允许的登录通道',
    })
  }

  // admin 域默认要求 MFA setup（REALM_POLICY 下限）；启用端不允许降为 false
  if (
    candidate.status &&
    REALM_POLICY[candidate.realm]?.mfaSetupRequired === true &&
    !candidate.requireMfaSetup
  ) {
    issues.push({
      field: 'requireMfaSetup',
      message: 'admin realm 在 status=true 时必须 requireMfaSetup=true（停用端可豁免）',
    })
  }

  return issues
}
