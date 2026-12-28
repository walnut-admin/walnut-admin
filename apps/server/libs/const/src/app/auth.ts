/**
 * 路由准入模式（`AUTH_ADMISSION_MODE`）的受控取值（K2）。
 *
 * 放中立的 `libs/const`：config 的 env 校验、auth 的准入 PDP 与 guards 的 AdmissionGuard
 * 共用同一词表，且 admission 不 import config（plan §1.1 / §3.3）。
 * - observe（默认）：只记 would_deny；entry（K2）：只 enforce @AuthFlow('login')；
 * - all / default-deny：K4 / K5 接管，K2 解析但不 enforce。
 */
export const WalnutAdminConstAppAuthAdmissionModes = [
  'observe',
  'entry',
  'all',
  'default-deny',
] as const

export type IWalnutAdminConstAppAuthAdmissionMode =
  (typeof WalnutAdminConstAppAuthAdmissionModes)[number]

/** 是否受控的准入模式（脏值不静默回落；调用方决定默认值） */
export function isWalnutAdminAuthAdmissionMode(
  value: unknown,
): value is IWalnutAdminConstAppAuthAdmissionMode {
  return (
    typeof value === 'string' &&
    (WalnutAdminConstAppAuthAdmissionModes as readonly string[]).includes(value)
  )
}

/**
 * 认证运行时默认值：曾经可由可选 env 覆盖，现按代码 / 契约默认处理，不再进入启动 schema / 模板。
 * 运行时调整由 Policy Center 有界策略覆盖（见 plans/backend-env-config-governance-plan.md）。
 */
/** 旧 jti 重放判定宽限（秒）：并发刷新 / 多标签竞争窗口 */
export const AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10
/** 已信任设备保留天数（`sys_user_device.trusted_expired_at` 的跨度） */
export const AUTH_DEVICE_TRUST_DAYS_DEFAULT = 30
