import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { ILoginIntentFailure, ILoginIntentState, ILoginIntentView } from './login-intent.types'
import { Injectable, Logger } from '@nestjs/common'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionClientMismatch } from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminExceptionQrExchangeDeviceMismatch,
  WalnutAdminExceptionQrExchangeInvalid,
  WalnutAdminExceptionQrTicketAlreadyScanned,
  WalnutAdminExceptionQrTicketExpired,
  WalnutAdminExceptionQrTicketInvalid,
  WalnutAdminExceptionQrTicketLimit,
  WalnutAdminExceptionQrTicketScannerMismatch,
  WalnutAdminExceptionQrTicketStateConflict,
} from '@walnut-server/exceptions/business/login-intent'
import { SysUserRepositoryService, SysUserSharedService } from '@walnut-server/identity'
import { getRealmByClientType, isBrowserClientType, Realm } from '@walnut/contract'
import { AuthSharedService } from '../shared/shared.service'
import { LoginIntentSettingService } from './login-intent.setting.service'
import { LoginIntentTicketService } from './login-intent.ticket.service'
import { LoginIntentKind, resolveLoginIntentFailureCode } from './login-intent.types'

/**
 * QR 服务端编排（计划 §3.1 / §3.2 / §7.3 Q1）：只做「HTTP 语义 ↔ Q0 状态机」的翻译。
 * 每操作先过 `app.auth.qrcode`（未配置 / 0 → 50301）；scan/confirm 与 exchange 均显式校验
 * `realm === 'admin'`；exchange 用票内 `web.clientType` 重建签发上下文（不固定 admin-web）；
 * 业务失败按 Q0 的唯一映射出 40050–40057（未知票据统一 40050，细分只在持有匹配 DEVICE_ID 时可见）。
 * 不返回确认端 token；审计 / 限流 / 40109 预检 / SSE 属 Q3 / Q4。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

/** 二维码 payload 固定形状：ticket 只在 fragment（不进 query / path / Referrer） */
export const QR_LOGIN_PAYLOAD_PREFIX = 'walnut-admin://auth/qr#t='

export function buildQrPayload(ticket: string): string {
  return `${QR_LOGIN_PAYLOAD_PREFIX}${ticket}`
}

/** 发起端（Web）传输事实；由 controller 从请求解析后传入 */
export interface ILoginIntentQrWebFacts {
  deviceId: string
  clientType: IWalnutAdminClientType
  origin: string
  uaLabel: string
  region?: string | null
  ipHash: string
}

/** 确认端身份；`userName` 只用于 scan 响应里的掩码账号（不是状态机绑定字段） */
export interface ILoginIntentQrConfirmer {
  userId: string
  realm: IWalnutAdminRealm
  deviceId: string
  clientType: IWalnutAdminClientType
  sid: string
  userName?: string
}

export interface ILoginIntentQrCreateResult {
  /** 新建 / replace 时为 ticket 原文；命中同设备活跃票（reused）时为 null（Q0 不存原文） */
  ticket: string | null
  expiresAt: number
  matchCode: string
  qrPayload: string | null
  reused: boolean
  version: number
}

export interface ILoginIntentQrStatusResult {
  state: ILoginIntentState
  version: number
  /** 仅在票上已有 approve 时返回（状态 / 版本之外唯一暴露的账号信息） */
  approved: { userNameMasked: string } | null
}

export interface ILoginIntentQrScanResult {
  state: ILoginIntentState
  version: number
  matchCode: string
  origin: string
  uaLabel: string
  region: string | null
  createdAt: number
  expiresAt: number
  account: { userNameMasked: string }
}

export interface ILoginIntentQrConfirmResult {
  state: ILoginIntentState
  version: number
}

export interface ILoginIntentQrCancelResult {
  state: ILoginIntentState
  version: number
}

export interface ILoginIntentQrExchangeResult {
  accessToken: string
  sessionKey: string
  refreshTokenJti: string
  clientType: IWalnutAdminClientType
  sessionId: string
}

export type ILoginIntentQrConfirmDecision = 'approve' | 'deny'

/** 用户名校验式掩码：保留首尾字符，中间逐字符打码；长度不足时只保留首字符。 */
export function maskAccountName(userName: string): string {
  // eslint-disable-next-line no-control-regex -- 与 Q0 的 UA 清洗同口径，剥掉控制字符
  const name = userName.replace(/[\u0000-\u001F\u007F]/g, '').trim()

  if (name === '') return ''
  if (name.length <= 2) return `${name[0]}*`

  return `${name[0]}${'*'.repeat(name.length - 2)}${name[name.length - 1]}`
}

@Injectable()
export class LoginIntentQrService {
  private readonly logger = new Logger(LoginIntentQrService.name)

  constructor(
    private readonly ticketService: LoginIntentTicketService,
    private readonly settingService: LoginIntentSettingService,
    private readonly authSharedService: AuthSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly sysUserSharedService: SysUserSharedService,
  ) {}

  // ── 发起端（Web）──────────────────────────────────────────────────────────────

  /** 创建 QR 票；同设备窗口内再次创建时按 Q0 幂等语义返回（ticket 为 null，调用方用 replace 重建） */
  async create(input: {
    web: ILoginIntentQrWebFacts
    replace?: boolean
  }): Promise<ILoginIntentQrCreateResult> {
    await this.settingService.assertQrEnabled()

    const result = await this.ticketService.create({
      kind: LoginIntentKind.QR,
      web: input.web,
      replace: input.replace === true,
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    const { view, ticket, reused } = result.value

    return {
      ticket,
      expiresAt: view.expiresAt,
      matchCode: view.matchCode,
      qrPayload: ticket === null ? null : buildQrPayload(ticket),
      reused,
      version: view.version,
    }
  }

  /** 发起端轮询：只回 state / version / 掩码账号；不返回 ticket / token / 原始账号 */
  async getStatus(input: {
    ticket: string
    webDeviceId: string
  }): Promise<ILoginIntentQrStatusResult> {
    await this.settingService.assertQrEnabled()

    const result = await this.ticketService.getStatus({
      handle: { kind: LoginIntentKind.QR, ticket: input.ticket },
      webDeviceId: input.webDeviceId,
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    const view = result.value.view
    const approved =
      view.approve === null
        ? null
        : { userNameMasked: await this.maskUserNameById(view.approve.userId) }

    return {
      state: view.state,
      version: view.version,
      approved,
    }
  }

  /** 发起端取消：非终态 → CANCELLED；终态幂等返回当前状态 */
  async cancel(input: {
    ticket: string
    webDeviceId: string
  }): Promise<ILoginIntentQrCancelResult> {
    await this.settingService.assertQrEnabled()

    const result = await this.ticketService.cancel({
      handle: { kind: LoginIntentKind.QR, ticket: input.ticket },
      webDeviceId: input.webDeviceId,
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    return { state: result.value.view.state, version: result.value.view.version }
  }

  /**
   * 兑换：APPROVED + Web device 匹配 → CONSUMING → 签发（票内 `web.clientType`）→ CONSUMED。
   * 签发失败（如 40109）回滚到 APPROVED（同 owner + 租约内才允许，Q0 语义）。
   */
  async exchange(input: {
    ticket: string
    webDeviceId: string
    /** 请求显式声明的端；只做一致性校验（未声明时不参与，票内值权威） */
    declaredClientType?: IWalnutAdminClientType | null
    em?: EntityManager
  }): Promise<ILoginIntentQrExchangeResult> {
    await this.settingService.assertQrEnabled()

    const handle = { kind: LoginIntentKind.QR, ticket: input.ticket } as const
    const consumed = await this.ticketService.consume({
      handle,
      webDeviceId: input.webDeviceId,
    })

    if (!consumed.ok) {
      this.throwFailure(consumed.error)
    }

    const { view, owner } = consumed.value
    let issued = false

    try {
      // 请求自报端只做一致性校验：票内 web.clientType 是服务端写入值，兑换以它为准。
      if (
        input.declaredClientType !== undefined &&
        input.declaredClientType !== null &&
        input.declaredClientType !== view.web.clientType
      ) {
        throw new WalnutAdminExceptionClientMismatch()
      }

      // 显式 realm 校验（纵深）：两个 realm 都必须来自服务端推导且为 admin。
      this.assertAdminIntent(view)
      this.assertWebDevice(view.web, input.webDeviceId)

      const approve = view.approve
      if (approve === null) {
        // consume 已保证 APPROVED，这里只是类型收窄 / 防御。
        throw new WalnutAdminExceptionQrTicketStateConflict()
      }

      // 用户 / 角色 / 设备事实必须在 **system 读腿**里取：request 事务是 anonymous RLS 作用域，
      // sys_user 对 walnut_app 不可见（OTP 的登录身份解析同样走独立 system 事务）。
      const user = await this.sysUserRepoService.findUserByUserId(approve.userId)

      if (user === null || user === undefined) {
        throw new WalnutAdminExceptionDataNotFound()
      }

      // 用票内端重建上下文：不固定写 admin-web（桌面端兑换仍是 admin-desktop）。
      const payload = await this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
        user,
        input.webDeviceId,
        undefined,
        view.web.clientType,
      )

      const tokens = await this.authSharedService.generateAuthTokens(
        payload,
        input.webDeviceId,
        input.em,
        undefined,
        {
          clientType: view.web.clientType,
          realm: getRealmByClientType(view.web.clientType),
          isBrowser: isBrowserClientType(view.web.clientType),
          declared: true,
        },
      )

      issued = true

      const completed = await this.ticketService.completeConsume({ handle, owner })

      if (!completed.ok) {
        // 已签发但租约丢失：票已按 CONSUMED 收敛（fail-closed），不返回 token。
        this.logger.warn(
          `QR exchange completed without lease: intentRef=${completed.error.intentRef ?? 'unknown'}, ` +
            `reason=${completed.error.reason}`,
        )
        throw new WalnutAdminExceptionQrTicketStateConflict()
      }

      return {
        accessToken: tokens.accessToken,
        sessionKey: tokens.authSessionKey,
        refreshTokenJti: tokens.refreshTokenJti,
        clientType: tokens.clientType,
        sessionId: tokens.sessionId,
      }
    } catch (error) {
      // 只回滚「尚未签发」的失败；签发成功后的 complete 失败由 CONSUMING 租约收敛兜底，
      // 不能再改回 APPROVED（否则同一张票可二次兑换）。
      if (!issued) {
        const aborted = await this.ticketService.abortConsume({ handle, owner })
        if (!aborted.ok) {
          this.logger.warn(
            `QR exchange abort failed: intentRef=${aborted.error.intentRef ?? 'unknown'}, ` +
              `reason=${aborted.error.reason}`,
          )
        }
      }

      throw error
    }
  }

  // ── 确认端（App）──────────────────────────────────────────────────────────────

  /** 首次扫码绑定：PENDING → ATTACHED；写 attach.realm（必须 admin） */
  async scan(input: {
    ticket: string
    confirmer: ILoginIntentQrConfirmer
  }): Promise<ILoginIntentQrScanResult> {
    await this.settingService.assertQrEnabled()

    this.assertConfirmerRealm(input.confirmer)

    const result = await this.ticketService.attach({
      handle: { kind: LoginIntentKind.QR, ticket: input.ticket },
      confirmer: {
        userId: input.confirmer.userId,
        realm: input.confirmer.realm,
        deviceId: input.confirmer.deviceId,
        clientType: input.confirmer.clientType,
        sid: input.confirmer.sid,
      },
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    const view = result.value.view

    return {
      state: view.state,
      version: view.version,
      matchCode: view.matchCode,
      origin: view.web.origin,
      uaLabel: view.web.uaLabel,
      region: view.web.region,
      createdAt: view.createdAt,
      expiresAt: view.expiresAt,
      account: { userNameMasked: maskAccountName(input.confirmer.userName ?? '') },
    }
  }

  /** 确认 / 拒绝：与 scan 绑定逐字段一致；approve 再次显式校验 realm（必须 admin） */
  async confirm(input: {
    ticket: string
    confirmer: ILoginIntentQrConfirmer
    decision: ILoginIntentQrConfirmDecision
  }): Promise<ILoginIntentQrConfirmResult> {
    await this.settingService.assertQrEnabled()

    this.assertConfirmerRealm(input.confirmer)

    const confirmer = {
      userId: input.confirmer.userId,
      realm: input.confirmer.realm,
      deviceId: input.confirmer.deviceId,
      clientType: input.confirmer.clientType,
      sid: input.confirmer.sid,
    }
    const handle = { kind: LoginIntentKind.QR, ticket: input.ticket } as const

    const result =
      input.decision === 'approve'
        ? await this.ticketService.approve({ handle, confirmer, method: 'confirm' })
        : await this.ticketService.deny({ handle, confirmer })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    return { state: result.value.view.state, version: result.value.view.version }
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────────

  /** 确认端 realm 必须是 admin（不依赖 AUTH_REALM_ENFORCE；端点 metadata 之外再拦一次） */
  private assertConfirmerRealm(confirmer: ILoginIntentQrConfirmer): void {
    if (confirmer.realm !== Realm.ADMIN) {
      throw new WalnutAdminExceptionQrTicketScannerMismatch()
    }
  }

  /** 消费前显式校验 attach / approve 两个 realm 都是 admin（计划 I15） */
  private assertAdminIntent(view: ILoginIntentView): void {
    if (view.attach?.realm !== Realm.ADMIN || view.approve?.realm !== Realm.ADMIN) {
      throw new WalnutAdminExceptionQrTicketScannerMismatch()
    }
  }

  /** Web device 绑定（Q0 的 Lua 已校验；这里给调用方一个明确的本地失败点） */
  private assertWebDevice(web: ILoginIntentView['web'], webDeviceId: string): void {
    if (web.deviceId !== webDeviceId) {
      throw new WalnutAdminExceptionQrExchangeDeviceMismatch()
    }
  }

  /** 状态机失败 → 契约错误码；QR 的细分映射沿用 Q0 的唯一真源 */
  private throwFailure(error: ILoginIntentFailure): never {
    const code = resolveLoginIntentFailureCode(LoginIntentKind.QR, error.reason)

    if (code === 40051) throw new WalnutAdminExceptionQrTicketExpired()
    if (code === 40052) throw new WalnutAdminExceptionQrTicketStateConflict()
    if (code === 40053) throw new WalnutAdminExceptionQrTicketAlreadyScanned()
    if (code === 40054) throw new WalnutAdminExceptionQrTicketScannerMismatch()
    if (code === 40055) throw new WalnutAdminExceptionQrExchangeInvalid()
    if (code === 40056) throw new WalnutAdminExceptionQrExchangeDeviceMismatch()
    if (code === 40057) throw new WalnutAdminExceptionQrTicketLimit()

    // 未知票据 / 不匹配统一 40050（不泄露「存在但过期」等枚举信号）
    throw new WalnutAdminExceptionQrTicketInvalid()
  }

  /** 掩码账号查询：只读 userId → userName；查不到时返回空串（不阻断状态展示） */
  private async maskUserNameById(userId: string): Promise<string> {
    const user = await this.sysUserRepoService.findUserByUserId(userId)

    return user === null || user === undefined ? '' : maskAccountName(user.userName ?? '')
  }
}
