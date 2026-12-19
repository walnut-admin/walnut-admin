import type { ILoginIntentDeviceConfirmer, ILoginIntentDeviceWebFacts } from '@walnut-server/auth'
import type { WalnutTxContext } from '@walnut-server/db'
import { createHash } from 'node:crypto'
import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  LoginIntentDeviceService,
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
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType, DefaultClientType, DefaultRealm, Realm } from '@walnut/contract'
import { AuthRequestOriginGuard } from '../../auth-request-origin.guard'
import {
  DeviceIntentAttachRequestDTO,
  DeviceIntentAttachResponseDTO,
  DeviceIntentClaimRequestDTO,
  DeviceIntentClaimResponseDTO,
  DeviceIntentCreateRequestDTO,
  DeviceIntentDecisionRequestDTO,
  DeviceIntentDecisionResponseDTO,
  DeviceIntentDetailRequestDTO,
  DeviceIntentDetailResponseDTO,
  DeviceIntentResponseDTO,
  DeviceIntentStatusRequestDTO,
  DeviceIntentStatusResponseDTO,
  DeviceIntentSummaryRequestDTO,
  DeviceIntentSummaryResponseDTO,
} from './device.dto'

/**
 * 本机桌面端一键登录（device intent）· 服务端端点。
 *
 * controller 前缀 = contract `AuthRoutes.DEVICE_INTENT`（`/auth/device/intent`），
 * 方法级相对段与 `AuthRoutes.DEVICE_INTENT_*` 逐字对应。身份语义只由内核 metadata
 * 表达（不手写 realm / clientType 比较）：create / status / claim 是匿名 Web；
 * summary 是匿名主进程直连（只回签名摘要）；detail / attach / approve / deny 是已登录
 * admin-desktop。开关关闭或摘要私钥缺失由 service 在每个操作入口统一 50301。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
@Controller(AuthRoutes.DEVICE_INTENT)
@ApiTags('auth/device')
export class DeviceController {
  constructor(
    private readonly deviceService: LoginIntentDeviceService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Create a device login intent for the current web device (verifier returned once)',
    DTO: DeviceIntentResponseDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({
    reason:
      'Device login: web creates a pending intent; no session or token is issued by this endpoint',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async create(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentCreateRequestDTO,
  ) {
    const result = await this.deviceService.create({
      web: this.resolveWebFacts(req),
      replace: payload.replace === true,
    })

    return new DeviceIntentResponseDTO(result)
  }

  @Post('status')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Poll device intent state (intentId + verifier + web device bound; no token)',
    DTO: DeviceIntentStatusResponseDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({
    reason: 'Device login: web device polls its own intent; state/version/times only, no token',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async getStatus(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentStatusRequestDTO,
  ) {
    const result = await this.deviceService.status({
      intentId: payload.intentId,
      verifier: payload.verifier,
      webDeviceId: this.webDeviceId(req),
    })

    return new DeviceIntentStatusResponseDTO(result)
  }

  /**
   * 服务端签名摘要 —— **只给桌面主进程**（主进程直连、验签后才展示）。
   * 无 cookie / 无 AT / 不签名 / 不需要 CAP：只回展示字段与 `sig`，不回账号（原文 / 掩码）、
   * userId、token、verifier、deviceId。主进程必须声明 `x-client-type: admin-desktop`
   * （入口元数据）。
   */
  @Post('summary')
  @HttpCode(HttpStatus.OK)
  // 主进程直连：无 cookie / 无 x-device-id / 无 AT / 不签名 / 不需要 CAP。
  // 必须方法级 DeviceFree —— 设备校验会先以 40605 拦住真正的摘要请求（也会掩盖 50301）。
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'Server-signed display summary for the desktop main process (no account/token)',
    DTO: DeviceIntentSummaryResponseDTO,
  })
  @Public({
    reason:
      'Device login summary: desktop main process fetches the server-signed display payload without cookie/AT; response contains no credentials',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_DESKTOP)
  async summary(@Body() payload: DeviceIntentSummaryRequestDTO) {
    const result = await this.deviceService.summary({
      intentId: payload.intentId,
      challenge: payload.challenge,
    })

    return new DeviceIntentSummaryResponseDTO(result)
  }

  @Post('detail')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Confirmer-side intent detail (web display facts + own masked account; no token)',
    DTO: DeviceIntentDetailResponseDTO,
  })
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_DESKTOP)
  async detail(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentDetailRequestDTO,
  ) {
    const result = await this.deviceService.detail({
      intentId: payload.intentId,
      confirmer: this.resolveConfirmer(req, user),
    })

    return new DeviceIntentDetailResponseDTO(result)
  }

  @Post('attach')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Bind the desktop session to the intent (challenge required; no token)',
    DTO: DeviceIntentAttachResponseDTO,
  })
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_DESKTOP)
  async attach(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentAttachRequestDTO,
  ) {
    const result = await this.deviceService.attach({
      intentId: payload.intentId,
      challenge: payload.challenge,
      confirmer: this.resolveConfirmer(req, user),
    })

    return new DeviceIntentAttachResponseDTO(result)
  }

  @Post('approve')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Approve the attached intent with an active device key signature (no token)',
    DTO: DeviceIntentDecisionResponseDTO,
  })
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_DESKTOP)
  async approve(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentDecisionRequestDTO,
  ) {
    const result = await this.deviceService.approve({
      intentId: payload.intentId,
      challenge: payload.challenge,
      decision: payload.decision,
      keyId: payload.keyId,
      signature: payload.signature,
      issuedAt: payload.issuedAt,
      confirmer: this.resolveConfirmer(req, user),
    })

    return new DeviceIntentDecisionResponseDTO(result)
  }

  @Post('deny')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Deny the attached intent with a device key signature (no token)',
    DTO: DeviceIntentDecisionResponseDTO,
  })
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_DESKTOP)
  async deny(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentDecisionRequestDTO,
  ) {
    const result = await this.deviceService.deny({
      intentId: payload.intentId,
      challenge: payload.challenge,
      decision: payload.decision,
      keyId: payload.keyId,
      signature: payload.signature,
      issuedAt: payload.issuedAt,
      confirmer: this.resolveConfirmer(req, user),
    })

    return new DeviceIntentDecisionResponseDTO(result)
  }

  @Post('claim')
  @HttpCode(HttpStatus.OK)
  // CAP 意图 `login-intent`（K0–K4 的等价表达）：票 APPROVED + verifier + Web device 匹配
  // 才可能走到签发；不是「匿名端点一律免 CAP」。限流 / 审计接入后由 K6 sugar 统一登记。
  @WalnutAdminGuardCapFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Claim an approved device intent for the web session (200 PENDING while waiting; AT + RT cookie on CLAIMED)',
    DTO: DeviceIntentClaimResponseDTO,
  })
  @UseGuards(AuthRequestOriginGuard)
  @Public({
    reason:
      'Device login claim: approved intent + verifier + bound web device prove the flow; CAP intent is endpoint-free here',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async claim(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceIntentClaimRequestDTO,
  ) {
    const facts = resolveClientTransportFacts(req)
    const result = await this.deviceService.claim({
      intentId: payload.intentId,
      verifier: payload.verifier,
      webDeviceId: this.webDeviceId(req),
      // 请求显式声明只做一致性校验；未声明时票内 web.clientType 权威。
      declaredClientType: facts.declared ? facts.clientType : null,
      em: ctx.em,
      // 只给 sys_log_auth 的审计列；verifier / token / 账号不进这条事实。
      audit: {
        ip: req.realIp ?? null,
        os: req.os ?? null,
        browser: req.browser ?? null,
      },
    })

    if (result.state !== 'CLAIMED') {
      return new DeviceIntentClaimResponseDTO({
        state: result.state,
        pollAfterMs: result.pollAfterMs,
        expiresAt: result.expiresAt,
      })
    }

    // 浏览器 / 桌面壳走 HttpOnly RT cookie；响应体不回 jti（与其它登录端点同一条 helper 口径）。
    this.authCookieService.setRTJtiCookie(req, result.refreshTokenJti)

    return new DeviceIntentClaimResponseDTO({
      state: 'CLAIMED',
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
  private resolveWebFacts(req: IWalnutAdminExpressRequest): ILoginIntentDeviceWebFacts {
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
  ): ILoginIntentDeviceConfirmer {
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

/** 单个请求头的字符串值（数组取首项；空串视同缺失）——与 QR controller 同口径 */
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
 * 「哪个站点发起的」；非 http(s) 值不会被采用（与 QR controller 同一纯函数口径）。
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
