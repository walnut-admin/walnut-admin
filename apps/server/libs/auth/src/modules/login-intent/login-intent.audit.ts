import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { ILoginIntentKind, ILoginIntentState } from './login-intent.types'
import { Injectable, Logger } from '@nestjs/common'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { SysLogAuthRepoService } from '@walnut-server/system'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { I18nContext } from 'nestjs-i18n'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'

/**
 * Login intent 审计出口（计划 §2.11 / §3.7 / Q3）。
 *
 * 两条腿：`AuthAuditService` 结构化事件 `login_intent_*`（只写 kind / intentRef /
 * clientType / realm / outcome / reason 与确认端 id）；`sys_log_auth` 只在 exchange 写
 * （成功 / 失败各一条，`type='qrcode'`、`identifier='qr:<intentRef>'`）。
 * realm 来自审计调用方看到的实际账号域（确认端 / 票目标），不硬编码 admin。
 * 绝不写 ticket / verifier / AT / RT / sessionKey / 手机号 / 邮箱；中间态不落库。
 * 审计是旁路：任何写失败都吞掉 warn，不能影响登录主流程。
 */
@Injectable()
export class LoginIntentAuditService {
  private readonly logger = new Logger(LoginIntentAuditService.name)

  constructor(
    private readonly authAuditService: AuthAuditService,
    private readonly logAuthRepoService: SysLogAuthRepoService,
  ) {}

  /** 创建成功 / 失败（webDeviceId 走 deviceId） */
  create(input: {
    outcome: 'success' | 'failure'
    reason?: string | null
    intentRef?: string | null
    webDeviceId: string
    clientType: IWalnutAdminClientType
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_CREATE, {
      outcome: input.outcome,
      reason: input.reason ?? null,
      intentRef: input.intentRef ?? null,
      deviceId: input.webDeviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
    })
  }

  /** 首次 scan / attach：确认端 userId + deviceId + clientType */
  attach(input: {
    outcome: 'success' | 'failure'
    reason?: string | null
    intentRef: string
    userId: string
    deviceId: string
    clientType: IWalnutAdminClientType
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_ATTACH, {
      outcome: input.outcome,
      reason: input.reason ?? null,
      intentRef: input.intentRef,
      userId: input.userId,
      deviceId: input.deviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
    })
  }

  /** 确认通过：method 只放审计标签（confirm / gesture / totp），不是凭据 */
  approve(input: {
    outcome: 'success' | 'failure'
    reason?: string | null
    intentRef: string
    userId: string
    deviceId: string
    clientType: IWalnutAdminClientType
    method?: string | null
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_APPROVE, {
      outcome: input.outcome,
      reason: input.reason ?? null,
      intentRef: input.intentRef,
      userId: input.userId,
      deviceId: input.deviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
      meta: { method: input.method ?? 'confirm' },
    })
  }

  /** 确认端拒绝 */
  deny(input: {
    outcome: 'success' | 'failure'
    reason?: string | null
    intentRef: string
    userId: string
    deviceId: string
    clientType: IWalnutAdminClientType
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_DENY, {
      outcome: input.outcome,
      reason: input.reason ?? null,
      intentRef: input.intentRef,
      userId: input.userId,
      deviceId: input.deviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
    })
  }

  /** 兑换 / 领取：发起端 deviceId + clientType；userId 已知时一并带上 */
  consume(input: {
    outcome: 'success' | 'failure'
    reason?: string | null
    intentRef: string
    webDeviceId: string
    clientType: IWalnutAdminClientType
    userId?: string | null
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_CONSUME, {
      outcome: input.outcome,
      reason: input.reason ?? null,
      intentRef: input.intentRef,
      userId: input.userId ?? null,
      deviceId: input.webDeviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
    })
  }

  /** Web 取消 */
  cancel(input: {
    outcome?: 'success' | 'failure'
    reason?: string | null
    intentRef: string
    webDeviceId: string
    clientType: IWalnutAdminClientType
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_CANCEL, {
      outcome: input.outcome ?? 'success',
      reason: input.reason ?? null,
      intentRef: input.intentRef,
      deviceId: input.webDeviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
    })
  }

  /** 惰性发现过期（状态机返回 EXPIRED / 终态收敛时） */
  expire(input: {
    intentRef: string
    kind: ILoginIntentKind
    state?: ILoginIntentState | null
    deviceId?: string | null
    clientType?: IWalnutAdminClientType | null
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_EXPIRE, {
      outcome: 'failure',
      reason: 'expired',
      intentRef: input.intentRef,
      kind: input.kind,
      deviceId: input.deviceId ?? null,
      clientType: input.clientType ?? null,
      realm: input.realm ?? null,
      meta: { state: input.state ?? 'EXPIRED' },
    })
  }

  /** 重放 / 重复兑换（票已 CONSUMED） */
  reuse(input: {
    intentRef: string
    webDeviceId: string
    clientType: IWalnutAdminClientType
    reason?: string | null
    realm?: IWalnutAdminRealm | null
  }): void {
    this.emit(WalnutAdminAuthAuditEvent.LOGIN_INTENT_REUSE, {
      outcome: 'failure',
      reason: input.reason ?? 'consumed',
      intentRef: input.intentRef,
      deviceId: input.webDeviceId,
      clientType: input.clientType,
      realm: input.realm ?? null,
    })
  }

  /**
   * exchange 的 `sys_log_auth` 落点（计划 §3.7）：成功 / 失败各一条。
   * `msg` 只放 i18n 文案；`user_name` / `location` 留空（不写账号 / 地点原文）。
   * `realm` 是本次兑换实际账号域（成功取确认端；失败按票据 / 声明兜底）。
   */
  async recordQrExchange(input: {
    success: boolean
    /** 失败时的业务码（用于 i18n key）；成功时忽略 */
    code?: number | null
    intentRef: string | null
    clientType: IWalnutAdminClientType
    webDeviceId: string
    userId?: string | null
    realm: IWalnutAdminRealm
    ip?: string | null
    os?: string | null
    browser?: string | null
  }): Promise<void> {
    try {
      await this.logAuthRepoService.create({
        ip: input.ip ?? '',
        location: null,
        os: input.os ?? '',
        browser: input.browser ?? '',
        userId: input.userId ?? null,
        // 账号快照留空：审计行不写用户名 / 手机号 / 邮箱
        userName: null,
        identifier: `qr:${input.intentRef ?? 'unknown'}`,
        success: input.success,
        msg: this.messageOf(input.success, input.code),
        type: WalnutAdminConstDecoratorLogAuthType.QR,
        deviceId: input.webDeviceId,
        clientType: input.clientType,
        realm: input.realm,
      })
    } catch {
      // 旁路写：错误信息里也不带 SQL / 参数 / ticket；只记一条通用 warn。
      this.logger.warn('[LoginIntentAudit] sys_log_auth write failed for qr exchange')
    }
  }

  private emit(
    type: (typeof WalnutAdminAuthAuditEvent)[keyof typeof WalnutAdminAuthAuditEvent],
    fields: {
      outcome: 'success' | 'failure'
      reason: string | null
      intentRef: string | null
      userId?: string | null
      deviceId: string | null
      clientType: IWalnutAdminClientType | null
      realm: IWalnutAdminRealm | null
      kind?: ILoginIntentKind
      meta?: Record<string, unknown>
    },
  ): void {
    this.authAuditService.emit({
      type,
      outcome: fields.outcome,
      kind: fields.kind ?? 'qr',
      intentRef: fields.intentRef,
      userId: fields.userId ?? null,
      deviceId: fields.deviceId,
      clientType: fields.clientType,
      realm: fields.realm,
      reason: fields.reason,
      ...(fields.meta === undefined ? {} : { meta: fields.meta }),
    })
  }

  private messageOf(success: boolean, code?: number | null): string {
    const key = success
      ? `response.${WalnutAdminConstAppResponseCode.SUCCESS}`
      : `response.${code ?? WalnutAdminConstAppResponseCode.UNAUTHORIZED}`

    try {
      const i18n = I18nContext.current()
      return i18n === undefined ? key : String(i18n.t(key) || key)
    } catch {
      return key
    }
  }
}
