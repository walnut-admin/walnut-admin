import type { ILoginIntentQrConfirmer, ILoginIntentQrWebFacts } from '@walnut-server/auth'
import type { WalnutTxContext } from '@walnut-server/db'
import { createHash } from 'node:crypto'
import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthSuccessDTO,
  LoginIntentQrService,
  resolveClientTransportFacts,
} from '@walnut-server/auth'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardCapFree,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType, DefaultClientType, DefaultRealm, Realm } from '@walnut/contract'
import { AuthRequestOriginGuard } from '../../auth-request-origin.guard'
import {
  QrCancelResponseDTO,
  QrConfirmRequestDTO,
  QrConfirmResponseDTO,
  QrExchangeRequestDTO,
  QrScanRequestDTO,
  QrScanResponseDTO,
  QrStatusApprovedDTO,
  QrStatusResponseDTO,
  QrTicketRefRequestDTO,
  QrTicketRequestDTO,
  QrTicketResponseDTO,
} from './qr.dto'

/**
 * 自建扫码登录 · 服务端端点（计划 §3.1 / §7.3 Q1）。
 *
 * 路由 = contract `AuthRoutes.QR` 前缀 + 相对段；身份语义只由内核 metadata 表达
 * （ticket/status/cancel/exchange 匿名 + Web 双域；scan/confirm 双域 + 四端；目标域 /
 * 同域矩阵由 LoginIntentQrService 按票快照裁决）。controller 不手写 realm/clientType
 * 比较，只把传输事实交给 LoginIntentQrService；step-up 装饰器仓内暂无。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
@Controller(AuthRoutes.QR)
@ApiTags('auth/qr')
export class QrController {
  constructor(
    private readonly qrService: LoginIntentQrService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post('ticket')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Create a QR login ticket for the current web device',
    DTO: QrTicketResponseDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({
    reason:
      'QR login: web creates a pending ticket; no session or token is issued by this endpoint',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async createTicket(@Req() req: IWalnutAdminExpressRequest, @Body() payload: QrTicketRequestDTO) {
    const result = await this.qrService.create({
      web: this.resolveWebFacts(req),
      replace: payload.replace === true,
      targetRealm: payload.targetRealm ?? null,
    })

    return new QrTicketResponseDTO(result)
  }

  @Post('status')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Poll QR ticket state (state / version / masked account only; no token)',
    DTO: QrStatusResponseDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({
    reason:
      'QR login: web device polls its own ticket; state/version/masked account only, no token',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async getStatus(@Req() req: IWalnutAdminExpressRequest, @Body() payload: QrTicketRefRequestDTO) {
    const result = await this.qrService.getStatus({
      ticket: payload.ticket,
      webDeviceId: this.webDeviceId(req),
    })

    return new QrStatusResponseDTO({
      state: result.state,
      version: result.version,
      targetRealm: result.targetRealm,
      approved: result.approved === null ? null : new QrStatusApprovedDTO(result.approved),
    })
  }

  @Post('scan')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Bind the QR ticket to the confirming app account (scan step; no token)',
    DTO: QrScanResponseDTO,
  })
  @RequireRealm(Realm.ADMIN, Realm.APP)
  // Q2 admin-web 确认页 + miniapp / mobile-app（admin / app 双域会话均可确认）；
  // 具体目标域 / 同域矩阵由 LoginIntentQrService 按票快照裁决（跨域 40054）。
  // ticket / status / cancel / exchange 仍只允许 Web 载体。
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MOBILE_APP,
    ClientType.MINIAPP,
  )
  async scan(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: QrScanRequestDTO,
  ) {
    const result = await this.qrService.scan({
      ticket: payload.ticket,
      confirmer: this.resolveConfirmer(req, user),
    })

    return new QrScanResponseDTO(result)
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Approve or deny the QR ticket (confirm step; no token)',
    DTO: QrConfirmResponseDTO,
  })
  // Q3：按策略追加 step-up（40119）；仓内暂无 @RequireStepUp，本轮不手写第二套判定。
  @RequireRealm(Realm.ADMIN, Realm.APP)
  // Q2 确认页（admin-web）与 scan 同一静态允许集；同域矩阵由 QR service 裁决。
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MOBILE_APP,
    ClientType.MINIAPP,
  )
  async confirm(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: QrConfirmRequestDTO,
  ) {
    const result = await this.qrService.confirm({
      ticket: payload.ticket,
      confirmer: this.resolveConfirmer(req, user),
      decision: payload.decision,
    })

    return new QrConfirmResponseDTO(result)
  }

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Cancel own QR ticket (idempotent for terminal states)',
    DTO: QrCancelResponseDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({ reason: 'QR login: web cancels its own ticket; only the bound web device can cancel' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async cancel(@Req() req: IWalnutAdminExpressRequest, @Body() payload: QrTicketRefRequestDTO) {
    const result = await this.qrService.cancel({
      ticket: payload.ticket,
      webDeviceId: this.webDeviceId(req),
    })

    return new QrCancelResponseDTO(result)
  }

  @Post('exchange')
  @HttpCode(HttpStatus.OK)
  // CAP 意图 `login-intent`（K0–K4 的等价表达）：OWNER=auth/qr，REASON=login-intent-exchange，
  // 判据是「票 APPROVED + Web device 匹配 + 确认端已登录并显式确认」，不是匿名端点一律免 CAP。
  // 过期时间：Q3 接入 LoginIntentRateService / 审计后由 K6 sugar 统一（`@Auth({cap:'login-intent'})`）。
  @WalnutAdminGuardCapFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Exchange an approved QR ticket for the web session (AT + RT cookie)',
    DTO: AuthSuccessDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({
    reason:
      'QR login exchange: approved ticket + bound web device + confirming admin account prove the flow; CAP intent is endpoint-free here',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async exchange(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: QrExchangeRequestDTO,
  ) {
    const facts = resolveClientTransportFacts(req)
    const result = await this.qrService.exchange({
      ticket: payload.ticket,
      webDeviceId: this.webDeviceId(req),
      // 请求显式声明只做一致性校验；未声明时票内 web.clientType 权威。
      declaredClientType: facts.declared ? facts.clientType : null,
      em: ctx.em,
      // 只给 sys_log_auth 的审计列；ticket / token / 账号不进这条事实。
      audit: {
        ip: req.realIp ?? null,
        os: req.os ?? null,
        browser: req.browser ?? null,
      },
    })

    // 浏览器 / 桌面壳走 HttpOnly RT cookie；响应体不回 jti（与其它登录端点同一条 helper 口径）。
    this.authCookieService.setRTJtiCookie(req, result.refreshTokenJti)

    return new AuthSuccessDTO({
      accessToken: result.accessToken,
      sessionKey: result.sessionKey,
      ...(result.sessionExportKey === undefined
        ? {}
        : { sessionExportKey: result.sessionExportKey }),
      clientType: result.clientType,
    })
  }

  // ── 请求事实解析（不在这里做准入判定）────────────────────────────────────────

  private webDeviceId(req: IWalnutAdminExpressRequest): string {
    return getWalnutAdminDeviceId(req) ?? ''
  }

  /** Web 票的传输事实：端来自内核声明，Origin / UA / IP 只是绑定与展示输入 */
  private resolveWebFacts(req: IWalnutAdminExpressRequest): ILoginIntentQrWebFacts {
    const facts = resolveClientTransportFacts(req)
    const ip = req.realIp ?? req.ip ?? ''

    return {
      deviceId: this.webDeviceId(req),
      clientType: facts.clientType,
      origin: resolveRequestOrigin(req),
      uaLabel: readHeader(req, 'user-agent') ?? '',
      region: null,
      ipHash: createHash('sha256').update(ip, 'utf8').digest('hex'),
    }
  }

  /** 确认端绑定：realm / clientType / sid 优先取内核写入的会话事实，AT payload 只做兜底 */
  private resolveConfirmer(
    req: IWalnutAdminExpressRequest,
    user: IWalnutAdminAccessTokenPayload,
  ): ILoginIntentQrConfirmer {
    const subject = req.auth?.subject
    const facts = resolveClientTransportFacts(req)

    return {
      userId: subject?.userId ?? user.userId,
      realm: subject?.realm ?? user.realm ?? DefaultRealm,
      deviceId: this.webDeviceId(req),
      clientType: subject?.clientType ?? user.ct ?? facts.clientType ?? DefaultClientType,
      sid: subject?.sessionId ?? user.sid ?? '',
      userName: user.userName,
    }
  }
}

/** 单个请求头的字符串值（数组取首项；空串视同缺失） */
function readHeader(req: IWalnutAdminExpressRequest, name: string): string | undefined {
  const value = req.headers?.[name]

  if (typeof value === 'string' && value !== '') {
    return value
  }

  if (Array.isArray(value)) {
    const first = value[0]
    return typeof first === 'string' && first !== '' ? first : undefined
  }

  return undefined
}

/**
 * 票内 web.origin 的取法：Origin → Referer（归一成 origin）→ 同源 Host。
 * 这不是 CSRF 判定（判定由 AuthRequestOriginGuard 负责），只是给确认页展示
 * 「哪个站点发起的」；非 http(s) 值不会被采用。
 */
function resolveRequestOrigin(req: IWalnutAdminExpressRequest): string {
  const claimed = readHeader(req, 'origin') ?? readHeader(req, 'referer')

  if (claimed !== undefined) {
    try {
      const url = new URL(claimed)
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return url.origin
      }
    } catch {
      // 非法值走下面的同源兜底
    }
  }

  const host = readHeader(req, 'host')
  return host === undefined ? '' : `${req.protocol}://${host}`
}
