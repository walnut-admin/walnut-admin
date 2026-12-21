/**
 * 会话结束原因（跨端词表唯一真源）：`@walnut/contract` 只放无运行时代码的共享词汇，
 * 避免 `@walnut/auth-sdk`（机制层）与 `@walnut/request`（业务层）互相 import 或各自手抄超集。
 * 前半段是业务层 canonical；后半段是 SDK 本地生命周期与历史别名（`SessionPort.clearSession` 兼容）。
 * 新增 reason 只改这里；两端类型随 `@walnut/contract` 同步，不会漂移。
 */
export type SessionEndReason =
  // 业务层 canonical（request 码表 / refresh 外壳 / endSession）
  | 'refresh-expired'
  | 'client-mismatch'
  | 'client-not-allowed'
  | 'session-absolute-expired'
  | 'rt-reuse'
  | 'unauthenticated'
  | 'duplicate-auth'
  | 'signature-invalid'
  // Sign v3（40127）：会话 P-256 key 被撤销 / 登记状态不允许 → 必须重新登录（不能续用旧会话）
  | 'session-key-revoked'
  // 端 / SDK 本地生命周期
  | 'logout'
  | 'expired'
  | 'manual'
  | 'restore-failed'
  // 历史别名（旧拦截器 / 旧端回调兼容）
  | 'duplicate'
  | 'absolute-expired'
