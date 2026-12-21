import type { IWalnutAdminAuthAuditFactor } from '@walnut-server/auth'
import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBody, ApiTags } from '@nestjs/swagger'
import {
  AuthAuditService,
  AuthCookieService,
  AuthRefreshEntryGuard,
  AuthTokenRotationDTO,
  shouldExposeRefreshTokenInBody,
  WalnutAdminAuthAuditEvent,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  DynamicAuthorization,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardRequireSensitive,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import {
  SysUserMfaBackupCodesSettingService,
  SysUserMfaBindTotpDTO,
  SysUserMfaBindTotpResponseDTO,
  SysUserMfaDeviceVerifyTotpDTO,
  SysUserMfaGenerateTotpDTO,
  SysUserMfaGenerateTotpResponseDTO,
  SysUserMfaRegenerateBackupCodesDTO,
  SysUserMfaRegenerateBackupCodesResponseDTO,
  SysUserMfaTotpService,
  SysUserMfaUpdateStatusDTO,
} from '@walnut-server/identity'
import { AuthMetricsService } from '@walnut-server/observability'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import {
  ClientType,
  Realm,
  SystemPermissions,
  SystemRoutes,
  VERIFY_CODE_LENGTH,
} from '@walnut/contract'
import { SysUserMfaTotpStatusGuard } from './totp-status.guard'

/** TOTP 是 6 位纯数字，其余长度/字符按备用码尝试计（与服务内先 TOTP 后备用码回落同口径） */
function resolveMfaVerifyFactor(code: string | undefined): IWalnutAdminAuthAuditFactor {
  if (typeof code !== 'string' || code.length === 0) {
    return 'unknown'
  }
  return code.length === VERIFY_CODE_LENGTH && /^\d+$/.test(code) ? 'totp' : 'backup_code'
}

// updateStatus 在 admin realm 受权限门禁（app realm 是本人自助，见 SysUserMfaTotpStatusGuard）；
// 其余（generate/bind/verify/unbind/备用码重生成）是登录态自助流程（MFAFree / LockFree），
// 旧 secret/二维码永不重显（历史权限常量已随 C3 删除）。写操作统一 VisitorDeny（visitor 只读）。
@Controller(SystemRoutes.USER_MFA_TOTP)
@ApiTags('system/user/mfa/totp')
// 双域自助：admin / app 账号均可管理自己的 TOTP 因子（app MFA 策略行开启时使用）；
// 端点只按 token userId 限定自身，不承载管理面操作。
@RequireRealm(Realm.ADMIN, Realm.APP)
// K7c：miniapp / mobile-app 会话走同一条 TOTP 第二因子通道（显式收窄）。
@RequireClientType(
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
)
@WalnutAdminGuardMFAFree()
@WalnutAdminGuardLockFree()
// SignFree（v3-only）：MFA-pending 会话尚未登记 sk1（native 无 pk1）时仍需完成 TOTP 绑定 / 验证；
// 身份由 AT + MFA / Lock guard 强制，不因免签降低认证要求。
@WalnutAdminGuardSignFree()
export class SysUserMfaTotpController {
  constructor(
    private readonly userMfaTotpService: SysUserMfaTotpService,
    private readonly authCookieService: AuthCookieService,
    private readonly authAuditService: AuthAuditService,
    // @Optional：纯单测只构造前三个参数，不装观测模块时静默跳过。
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  @Post('generate')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiBody({ type: SysUserMfaGenerateTotpDTO })
  @ApiWalnutOkResponse({
    description: 'generate TOTP secret and QR code',
    DTO: SysUserMfaGenerateTotpResponseDTO,
  })
  @WalnutAdminDecoratorVisitorDeny()
  @Header('Cache-Control', 'no-store')
  async generateTotp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() body: Record<string, unknown>,
  ) {
    const reauthToken = typeof body?.reauthToken === 'string' ? body.reauthToken : ''

    // 首绑/换绑必须携带 MFA_ENROLL 再认证 ticket（缺失/无效 ⇒ 40103）
    const res = await this.userMfaTotpService.generateTotp(
      user.userId,
      deviceId,
      { reauthToken, sessionId: user.sid ?? '' },
      ctx.em,
    )
    return new SysUserMfaGenerateTotpResponseDTO(res)
  }

  @Post('bind')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'bind TOTP device',
    DTO: SysUserMfaBindTotpResponseDTO,
  })
  @WalnutAdminDecoratorVisitorDeny()
  @Header('Cache-Control', 'no-store')
  async bindTotp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: SysUserMfaBindTotpDTO,
  ) {
    // 绑定成功签发「第二因子已证明」ticket（键含 AT 的 sid）；消费 MFA_ENROLL 票
    const res = await this.userMfaTotpService.bindTotp(
      user.userId,
      deviceId,
      dto,
      { reauthToken: dto?.reauthToken ?? '', sessionId: user.sid ?? '' },
      ctx.em,
    )

    // 审计：绑定成功只记因子与标识，不记录 secret / 二维码 / 备用码。
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_CREDENTIAL_BIND,
      outcome: 'success',
      userId: user.userId,
      realm: user.realm ?? null,
      clientType: user.ct ?? null,
      deviceId: deviceId === '' ? null : deviceId,
      sessionId: user.sid ?? null,
      reason: 'totp',
      factor: 'totp',
      meta: { factor: 'totp' },
    })

    return new SysUserMfaBindTotpResponseDTO(res)
  }

  @Delete('unbind')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'unbind TOTP device',
    primitive: 'boolean',
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async unbindDevice(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    const res = await this.userMfaTotpService.unbindTotp(
      user.userId,
      deviceId,
      user.sid ?? '',
      ctx.em,
    )

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_CREDENTIAL_UNBIND,
      outcome: 'success',
      userId: user.userId,
      realm: user.realm ?? null,
      clientType: user.ct ?? null,
      deviceId: deviceId === '' ? null : deviceId,
      sessionId: user.sid ?? null,
      reason: 'totp',
      factor: 'totp',
      meta: { factor: 'totp' },
    })

    return res
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'verify TOTP',
    DTO: AuthTokenRotationDTO,
  })
  @UseGuards(AuthRefreshEntryGuard)
  async verifyTotp(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: SysUserMfaDeviceVerifyTotpDTO,
  ) {
    // 端上下文由 RealmGuard 判定；是否回 jti 只看 RT 行 client_type。

    // B7b 归一：mfa 表写腿迁 PG —— 双句柄收成单 em
    // revoke-and-insert：verify 轮换 RT —— 新 jti 回种 cookie，
    // 否则客户端旧 jti 已撤销、下次 refresh 必 40102
    const metricRealm = req.auth?.subject?.realm ?? user.realm ?? 'unknown'
    const metricClientType = req.auth?.subject?.clientType ?? user.ct ?? 'unknown'
    const factor = resolveMfaVerifyFactor(dto?.code)

    let verification: Awaited<ReturnType<SysUserMfaTotpService['verifyTotp']>>
    try {
      verification = await this.userMfaTotpService.verifyTotp(jti, deviceId, user, dto, ctx.em)
    } catch (error) {
      this.authMetrics?.recordMfaVerify({
        realm: metricRealm,
        clientType: metricClientType,
        factor,
        success: false,
      })
      // 失败备用码 / 错误 TOTP 留痕（含因子；不含验证码原文）。审计是旁路：emit 内部吞异常。
      this.authAuditService.emit({
        type: WalnutAdminAuthAuditEvent.MFA_VERIFY,
        outcome: 'failure',
        userId: user.userId,
        realm: user.realm ?? null,
        clientType: user.ct ?? null,
        deviceId: deviceId === '' ? null : deviceId,
        sessionId: user.sid ?? null,
        factor,
        reason: 'verify-failed',
        meta: { factor },
      })
      throw error
    }

    this.authMetrics?.recordMfaVerify({
      realm: metricRealm,
      clientType: metricClientType,
      factor,
      success: true,
    })

    const { accessToken, jti: newJti, clientType: rowClientType } = verification
    this.authCookieService.setRTJtiCookie(req, newJti)

    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }

  @Post('backup-codes/regenerate')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'regenerate TOTP backup codes once (requires MFA_ENROLL reauth + existing factor proof; old codes invalid immediately)',
    DTO: SysUserMfaRegenerateBackupCodesResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(SysUserMfaBackupCodesSettingService)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  @Header('Cache-Control', 'no-store')
  async regenerateBackupCodes(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: SysUserMfaRegenerateBackupCodesDTO,
  ) {
    const res = await this.userMfaTotpService.regenerateBackupCodes(
      user.userId,
      deviceId,
      user.sid ?? '',
      dto,
      ctx.em,
    )

    // 审计只记标识与因子类型，不记录备用码 / 验证码 / 再认证票据原文。
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_BACKUP_CODES_REGENERATE,
      outcome: 'success',
      userId: user.userId,
      realm: user.realm ?? null,
      clientType: user.ct ?? null,
      deviceId: deviceId === '' ? null : deviceId,
      sessionId: user.sid ?? null,
      reason: 'totp',
      meta: { factor: 'totp' },
    })

    return new SysUserMfaRegenerateBackupCodesResponseDTO(res)
  }

  // 双域分权：app realm 是本人自助（放行到服务层的因子证明判据），admin realm 仍走
  // 权限点 `system:user:mfa:totp:updateStatus`（root 短路 / visitor 40105）。
  @Put('status')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.MFA_TOTP.UPDATE_STATUS)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'update TOTP device status',
    primitive: 'boolean',
  })
  @UseGuards(SysUserMfaTotpStatusGuard)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  @DynamicAuthorization({
    owner: 'identity/mfa/totp',
    reason:
      'PUT /system/user/mfa/totp/status is self-service for app realm accounts (no admin permission point), while admin realm keeps the static updateStatus permission gate via SysUserMfaTotpStatusGuard',
    expiresAt: '2027-06-30',
  })
  async updateStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: SysUserMfaUpdateStatusDTO,
  ) {
    return this.userMfaTotpService.updateStatus(
      user.userId,
      deviceId,
      user.sid ?? '',
      dto.status,
      ctx.em,
    )
  }
}
