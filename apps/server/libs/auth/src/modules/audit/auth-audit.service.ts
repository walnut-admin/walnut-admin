import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { Injectable, Logger } from '@nestjs/common'

/**
 * 认证/会话领域事件。
 * 设计边界（不新增基础设施）：
 * - 结构化日志 `[AuthAudit] {...}`：可被采集器按 `event` / `outcome` 检索，天然可回放；
 * - 进程内计数器：`getMetricsSnapshot` 供单测/诊断读取，生产可观测面是日志行；
 * - **不写新表**：登录失败/成功明细仍在 `sys_log_auth`，本服务只补「会话生命周期」
 * 与「二级认证」这类此前只有零散 logger.log 的事件。
 * 隐私：只记录 id（userId / targetUserId / actorId / deviceId / sessionId）与枚举原因，
 * 不记录 token、验证码、口令或 PII。
 */
export const WalnutAdminAuthAuditEvent = {
  /** 登录成功（AT/RT/会话已签发） */
  LOGIN: 'login',
  /** 用户主动登出 */
  SIGNOUT: 'signout',
  /** 用户踢掉自己的其他设备 */
  USER_KICK: 'user_kick',
  /** 管理员踢人 */
  ADMIN_KICK: 'admin_kick',
  /** 全端登出 / 安全策略下线（改密、清密、封禁） */
  SECURITY_POLICY: 'security_policy',
  /** 设备维度踢下线 */
  DEVICE_KICK: 'device_kick',
  /** 设备封禁（device_kick 的封禁语义） */
  DEVICE_BAN: 'device_ban',
  /** 新登录替换旧会话（top / 顶号） */
  SESSION_REPLACE: 'session_replace',
  /** 用户自助按 sid 踢会话 */
  SESSION_KICK: 'session_kick',
  /** 用户自助全端登出 */
  SESSION_REVOKE_ALL: 'session_revoke_all',
  /** 第二因子验证通过（step-up） */
  MFA_VERIFY: 'mfa_verify',
  /** 用户自助绑定 MFA 凭证（TOTP / WebAuthn passkey；只记因子与标识，不记录 secret / 公钥 / 备用码） */
  MFA_CREDENTIAL_BIND: 'mfa_credential_bind',
  /** 用户自助解绑 MFA 凭证（如 WebAuthn passkey） */
  MFA_CREDENTIAL_UNBIND: 'mfa_credential_unbind',
  /**
   * 一次性高风险 step-up ticket 生命周期（Round7）：challenge 签发 / 验证成功签发 ticket /
   * 目标请求原子消费成功 / 各类拒绝（缺失、过期、重放、绑定不符、challenge 失效）。
   * 只记录 userId / deviceId / sessionId / realm / reason / action / hash 前缀，
   * **不记录 ticket 原文、验证码、口令、请求体或 PII**。
   */
  SENSITIVE_TICKET: 'sensitive_ticket',
  /** 用户自助重新生成 TOTP 备用码（旧码立即失效；只记标识，不记录备用码 / 验证码） */
  MFA_BACKUP_CODES_REGENERATE: 'mfa_backup_codes_regenerate',
  /**
   * 登录身份（邮箱 / 手机号 / OAuth）自助绑定 / 解绑 / 改绑 / 启停。
   * 只记录 userId / realm / clientType / deviceId / sessionId 与来源枚举，不记录
   * 邮箱、手机号、providerId 原文（PII 不入审计）。
   */
  IDENTITY_LINK: 'identity_link',
  IDENTITY_UNLINK: 'identity_unlink',
  IDENTITY_UPDATE: 'identity_update',
  IDENTITY_STATUS: 'identity_status',
  /** RT 重用检测 */
  RT_REUSE_DETECTED: 'rt_reuse_detected',
  /** 小程序微信绑定（step-up 通过后写入 sys_user_wechat） */
  WECHAT_BIND: 'wechat_bind',
  /** 小程序微信解绑（会话已撤销） */
  WECHAT_UNBIND: 'wechat_unbind',
  /** 小程序换绑手机号（全端下线后重签） */
  WECHAT_PHONE_CHANGE: 'wechat_phone_change',
  /** 端级策略变更（who / which clientType / why / before-after version） */
  POLICY_UPDATE: 'policy_update',
  /**
   * AUTH-SEC-04：用户自助切换当前角色（SWITCH）。字段：userId / actorId / realm /
   * clientType / sessionId；meta.fromRoleId / toRoleId / requestedRoleId（失败时只有
   * fromRoleId / requestedRoleId / errorName，不记录 token / PII）。
   */
  ROLE_SWITCH: 'role_switch',
  /**
   * AUTH-SEC-04：用户自助切换角色模式（combinable / switchable）。字段同上；
   * meta.fromRoleMode / toRoleMode / requestedRoleMode（失败时带 errorName）。
   */
  ROLE_MODE_SWITCH: 'role_mode_switch',
  /**
   * 2B：管理端对高角色目标的敏感操作（step-up 通过 / 拒绝、改密 / 清密 /
   * 锁屏重置 / 禁用 / 删除）。字段：actorId / targetUserId / reason / meta.operation。
   * 不记录 secret / 口令 / 验证码。
   */
  ADMIN_SENSITIVE: 'admin_sensitive',
  /**
   * R2-B：设备签名密钥安全重置（旧私钥丢失 / 损坏）。字段：userId / actorId / realm /
   * clientType / deviceId / sessionId / reason（step-up 来源或拒绝原因）/ meta（stepUp / hadRsaKey）。
   * 不记录 credential、nonce、公钥内容。
   */
  SIGN_KEY_RESET: 'sign_key_reset',
  /**
   * Sign v3 会话 P-256 公钥生命周期（Round12）：challenge / register / rotate / revoke。
   * 字段：userId / actorId / realm / clientType / deviceId / sessionId / reason / meta
   * （stage、kid、previousKid、retiredAt）。**不记** SPKI 全文、challenge、签名、私钥。
   */
  SESSION_KEY: 'session_key',
  /**
   * 敏感操作前的再认证（旧口令 OPAQUE / 绑定 OTP）。成功与失败都记录：
   * userId / realm / clientType / deviceId / sessionId / reason（`opaque-reauth` / `otp-reauth`）/ factor；
   * 不记录口令、OTP 验证码、再认证票据原文或错误详情。
   */
  REAUTH_VERIFY: 'reauth_verify',
  /**
   * 扫码 / 本机桌面端一键登录（login intent）生命周期（计划 §2.11）。
   * 字段：kind / intentRef / clientType / outcome / reason；`intentRef` 是
   * `sha256(handle)` 前 12 个十六进制字符，用于把 create → attach → consume 串起来，
   * **不是票据本身**。不记录 ticket / verifier / token / 手机号 / 邮箱。
   */
  LOGIN_INTENT_CREATE: 'login_intent_create',
  LOGIN_INTENT_ATTACH: 'login_intent_attach',
  LOGIN_INTENT_APPROVE: 'login_intent_approve',
  LOGIN_INTENT_DENY: 'login_intent_deny',
  LOGIN_INTENT_CONSUME: 'login_intent_consume',
  LOGIN_INTENT_CANCEL: 'login_intent_cancel',
  LOGIN_INTENT_EXPIRE: 'login_intent_expire',
  LOGIN_INTENT_REUSE: 'login_intent_reuse',
} as const

export type IWalnutAdminAuthAuditEventType =
  (typeof WalnutAdminAuthAuditEvent)[keyof typeof WalnutAdminAuthAuditEvent]

/**
 * 审计因子标签：MFA 三类（与 observability `AUTH_MFA_VERIFY_FACTORS` 同值集）+ 再认证的两条
 * 证明通道（旧口令 / OTP）+ `unknown`（旧票据 / 无法判定）。
 */
export type IWalnutAdminAuthAuditFactor =
  | 'totp'
  | 'webauthn'
  | 'backup_code'
  | 'password'
  | 'otp'
  | 'unknown'

export interface IWalnutAdminAuthAuditEvent {
  type: IWalnutAdminAuthAuditEventType
  outcome: 'success' | 'failure'
  /** 事件主体（被登出 / 被踢 / 完成二级认证的用户） */
  userId?: string | null
  /** 管理员操作者（有 actor 上下文时） */
  actorId?: string | null
  /** 目标用户（与 userId 不同语义时，例如管理员踢人） */
  targetUserId?: string | null
  /** 账号域（来源：AT payload / RT 行；CHECK 封闭为 admin / app） */
  realm?: IWalnutAdminRealm | null
  /**
   * 端类型（来源：AT payload / RT 行 / 端策略）。`'all'` 是**审计哨兵值**：
   * 全端登出（revoke-all）不是单一 clientType，需要区分「一个端」与「所有端」。
   */
  clientType?: IWalnutAdminClientType | 'all' | null
  deviceId?: string | null
  sessionId?: string | null
  /**
   * login intent 载体（`qr` / `device`）；只有 `login_intent_*` 事件会写。
   * 审计标签，不是登录会话的 clientType。
   */
  kind?: 'qr' | 'device' | null
  /**
   * 票据引用：`sha256(handle)` 前 12 个十六进制字符（计划 §2.11）。
   * 用于一轮流程串联 create → attach → consume，**不是** ticket / verifier 原文。
   */
  intentRef?: string | null
  /** 枚举原因（trigger / revokeReason / keepCurrent 等） */
  reason?: string | null
  /**
   * MFA 因子标签：`mfa_verify` 必带（TOTP / WebAuthn / 备用码）；绑定 / 解绑 / 备用码重生成
   * 等事件也写同一字段（仍保留各自 meta.factor 以兼容既有消费者）。不是敏感值。
   */
  factor?: IWalnutAdminAuthAuditFactor | null
  /** 额外结构化字段（不能含 token / 验证码 / PII） */
  meta?: Record<string, unknown>
}

export interface IWalnutAdminAuthAuditMetricsSnapshot {
  total: number
  byType: Record<string, number>
  byOutcome: Record<string, number>
}

@Injectable()
export class AuthAuditService {
  private readonly logger = new Logger('AuthAudit')
  private total = 0
  private readonly byType = new Map<string, number>()
  private readonly byOutcome = new Map<string, number>()

  /**
   * 发一条领域事件。审计是旁路：任何异常都吞掉并 warn，不能影响认证/会话主流程。
   */
  emit(event: IWalnutAdminAuthAuditEvent): void {
    this.total += 1
    this.byType.set(event.type, (this.byType.get(event.type) ?? 0) + 1)
    this.byOutcome.set(event.outcome, (this.byOutcome.get(event.outcome) ?? 0) + 1)

    try {
      this.logger.log(
        `[AuthAudit] ${JSON.stringify({
          ...event,
          at: new Date().toISOString(),
        })}`,
      )
    } catch (error) {
      this.logger.warn(
        `[AuthAudit] failed to serialize event ${event.type}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  /** 指标快照（单测 / 诊断；生产读结构化日志） */
  getMetricsSnapshot(): IWalnutAdminAuthAuditMetricsSnapshot {
    return {
      total: this.total,
      byType: Object.fromEntries(this.byType),
      byOutcome: Object.fromEntries(this.byOutcome),
    }
  }

  resetMetrics(): void {
    this.total = 0
    this.byType.clear()
    this.byOutcome.clear()
  }
}
