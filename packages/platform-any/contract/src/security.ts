/**
 * 安全 / 敏感操作 wire 枚举契约（C5：wire 枚举上收）。
 *
 * 值集来源：`apps/server/libs/security/src/sensitive/sensitive.const.ts`（安全等级 /
 * 敏感操作类型 / 验证方式）与 `libs/guards/src/guards/risk.sensitivity.ts`（风控降级原因）。
 *
 * 这组值是 **40119 跨端协议**：server 守卫把挑战描述符写进 `meta`（level /
 * operationType / availableMethods），admin 的拦截器与 VerifyAuth 弹窗按同一组词表
 * 解析并回传 `POST /security/sensitive/verify`。词表漂移 = 二次验证链路静默失效。
 */

import type { ValueOf } from 'easy-fns-ts'

/** 安全等级（`sensitive_op:<userId>:<deviceId>:<level>` 的授权键后缀） */
export const WalnutAdminConstSecurityLevel = {
  BASIC: 'basic',
  ACCOUNT_CRITICAL: 'account_critical',
  FINANCIAL: 'financial',
  ADMIN_CRITICAL: 'admin_critical',
} as const

export type IWalnutAdminConstSecurityLevel = ValueOf<typeof WalnutAdminConstSecurityLevel>

/**
 * 敏感操作类型（verify 端点的 `operationType`；同 level 下决定可用验证方式策略）。
 *
 * 前 7 个是账号 / 联系方式操作；`IDENTITY_MANAGE` 是身份 rebind / unbind 的单列口径
 * （身份类型是路由参数，验证方式需覆盖 phone + email 两种安全身份）。
 */
export const WalnutAdminConstSecuritySensitiveType = {
  PASSWORD_CHANGE: 'password_change',
  EMAIL_CHANGE: 'email_change',
  EMAIL_BIND: 'email_bind',
  EMAIL_STATUS_TOGGLE: 'email_status_toggle',
  PHONE_CHANGE: 'phone_change',
  PHONE_BIND: 'phone_bind',
  PHONE_STATUS_TOGGLE: 'phone_status_toggle',
  IDENTITY_MANAGE: 'identity_manage',
  /**
   * 2B：管理端对高角色目标（root / developer / safe user）的敏感管理操作
   * （改密 / 清密 / 锁屏重置 / 禁用 / 删除）。root 操作者必须先完成同 level 的
   * step-up；非 root 操作者仍由数据权限硬闸 40105 拒绝（step-up 不豁免）。
   */
  USER_ADMIN_MANAGE: 'user_admin_manage',
} as const

export type IWalnutAdminConstSecuritySensitiveType = ValueOf<
  typeof WalnutAdminConstSecuritySensitiveType
>

/**
 * 验证方式（40119 `availableMethods` 与 verify 端点 `method` 的 server 词表）。
 *
 * admin 组件词表刻意不同（`totp` 对应 `mfa`，`password` 不进组件）—— 映射函数在
 * admin 侧做穷尽断言，本模块只提供 server 词表真源。
 */
export const WalnutAdminConstVerifyMethod = {
  PASSWORD: 'password',
  SMS: 'sms',
  MFA: 'mfa',
  EMAIL: 'email',
} as const

export type IWalnutAdminConstVerifyMethod = ValueOf<typeof WalnutAdminConstVerifyMethod>

/**
 * 风控降级原因（写进响应壳 `meta.riskDegraded`，跨端可观测协议）。
 *
 * 只有原因值上收；风控等级 / 类型 / 因子与端点敏感度清单仍是 server 策略（附录 A §2
 * 「不迁」清单）。
 */
export const WalnutAdminConstRiskDegradedReason = {
  NO_DEVICE_ID: 'no-device-id',
  RISK_EVALUATION_FAILED: 'risk-evaluation-failed',
  RISK_RECOMMENDATION_MISSING: 'risk-recommendation-missing',
} as const

export type IWalnutAdminConstRiskDegradedReason = ValueOf<typeof WalnutAdminConstRiskDegradedReason>
