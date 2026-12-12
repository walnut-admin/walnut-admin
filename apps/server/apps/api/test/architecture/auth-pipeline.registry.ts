/**
 * K1 · 认证管线阶段登记表（guard-order.drift.spec 的唯一账本）。
 * 黄金序列只说明先后，不说明阶段与可读字段；RealmGuard 是第一个按阶段读
 * AuthContext 的 guard，drift spec 用它拦住「admission 挪进 pre-auth」。
 * 顺序真源仍是模块扫描序 × providers 数组序（见 guard-order.drift.spec 头注释）。
 */

export type WalnutAdminAuthPipelinePhase =
  | 'pre-auth'
  | 'authentication'
  | 'admission'
  | 'post-auth'
  | 'authorization'
  | 'throttling'

export interface IWalnutAdminAuthPipelineGuardEntry {
  readonly className: string
  readonly phase: WalnutAdminAuthPipelinePhase
  /**
   * 允许从 `req.auth` 读取的字段。JWT 之前的 guard 必须为空（pre-auth 只有请求
   * 事实）；JWT 之后的 guard 按需声明，禁止读 `request.user` 代替 AuthContext。
   */
  readonly allowedAuthContextReads: readonly (keyof IWalnutAdminAuthContext)[]
}

/** 与 APP_GUARD 注册顺序逐位对应（Risk / Cap 各出现两次，不是笔误） */
export const AUTH_PIPELINE_GUARD_SEQUENCE: readonly IWalnutAdminAuthPipelineGuardEntry[] = [
  { className: 'WalnutAdminGuardIP', phase: 'pre-auth', allowedAuthContextReads: [] },
  { className: 'WalnutAdminGuardSecurity', phase: 'pre-auth', allowedAuthContextReads: [] },
  // K3：Device 义务决策读声明（匿名请求没有 AT）
  {
    className: 'WalnutAdminGuardDevice',
    phase: 'pre-auth',
    allowedAuthContextReads: ['declaration'],
  },
  // risk (pre-auth)：K3 设备事实优先读 context.device
  { className: 'WalnutAdminGuardRisk', phase: 'pre-auth', allowedAuthContextReads: ['device'] },
  // cap (pre-auth)：K3 native 预认证读声明 + 设备事实
  {
    className: 'WalnutAdminGuardCap',
    phase: 'pre-auth',
    allowedAuthContextReads: ['declaration', 'device'],
  },
  { className: 'JwtAccessGuard', phase: 'authentication', allowedAuthContextReads: [] },
  // K1：唯一声明 admission 阶段的 guard
  {
    className: 'WalnutAdminGuardRealm',
    phase: 'admission',
    allowedAuthContextReads: ['subject', 'session', 'realmFacts', 'declaration'],
  },
  // risk (post-auth)
  { className: 'WalnutAdminGuardRisk', phase: 'post-auth', allowedAuthContextReads: ['device'] },
  // cap (post-auth)
  {
    className: 'WalnutAdminGuardCap',
    phase: 'post-auth',
    allowedAuthContextReads: ['declaration', 'device'],
  },
  // K3：MFA 经 AuthContextMemo 读 subject（effective 角色集）
  { className: 'WalnutAdminGuardMFA', phase: 'post-auth', allowedAuthContextReads: ['subject'] },
  // K3：Sign 读声明（@NativePreAuth 免签判定）
  {
    className: 'WalnutAdminGuardSign',
    phase: 'post-auth',
    allowedAuthContextReads: ['declaration'],
  },
  { className: 'WalnutAdminGuardLock', phase: 'post-auth', allowedAuthContextReads: [] },
  // K5：Throttler 从 tech.module.ts 迁回 app.module.ts，仍是准入链最后一个（throttling）
  { className: 'WalnutAdminGuardThrottler', phase: 'throttling', allowedAuthContextReads: [] },
  // K5：全局资源授权（Permission / Role / 动态豁免）严格在 Throttler 之后；
  // 经 AuthContextMemo 读 subject（身份回退也只读 AT payload 的身份字段）
  {
    className: 'WalnutAdminGuardAuthorization',
    phase: 'authorization',
    allowedAuthContextReads: ['subject'],
  },
]
