import type { WalnutTxContext } from '@walnut-server/db'
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Query,
  Request,
} from '@nestjs/common'
import { ApiQuery, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie } from '@walnut-server/cookie'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { RequireRealm, WalnutAdminDecoratorUser } from '@walnut-server/guards'
import { resolveGuardDeviceId } from '@walnut-server/guards/guards/device-id'
import { AuthMetricsService } from '@walnut-server/observability'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import {
  getOperationStrategy,
  SecuritySensitiveCheckResponseDTO,
  SecuritySensitiveService,
  SecuritySensitiveVerifyRequestDTO,
  SecuritySensitiveVerifyResponseDTO,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '@walnut-server/security'
import { Realm, SecurityRoutes, VERIFY_CODE_LENGTH } from '@walnut/contract'

/** TOTP 是 6 位纯数字，其余长度/字符按备用码尝试计（与服务内先 TOTP 后备用码回落同口径） */
function resolveMfaVerifyFactor(code: string | undefined): string {
  if (typeof code !== 'string' || code.length === 0) {
    return 'unknown'
  }
  return code.length === VERIFY_CODE_LENGTH && /^\d+$/.test(code) ? 'totp' : 'backup_code'
}

@Controller(SecurityRoutes.SENSITIVE)
@ApiTags('security/sensitive')
// 双域自助：app 用户的身份解绑 / 改绑同样走 account_critical step-up；敏感授权键按
// userId + deviceId 隔离，不能因 realm 不同而失去二次验证保护。
@RequireRealm(Realm.ADMIN, Realm.APP)
export class SecuritySensitiveController {
  constructor(
    private readonly sensitiveService: SecuritySensitiveService,
    // @Optional：纯单测只构造前一个参数，不装观测模块时静默跳过。
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  /**
   * Check verification status for a security level
   * Called before sensitive operation to determine if verification is needed
   */
  @Get('check')
  // F-07：level/type 是 union 字面量，经 emitDecoratorMetadata 反射成 Object —— 不是 String/Number/
  // Boolean 的 @Query 参数不会被 swagger 自动收编（此前该 op 的 parameters 为空）。显式声明枚举。
  @ApiQuery({
    name: 'level',
    required: true,
    enum: WalnutAdminConstSecurityLevel,
    description: 'security level of the operation to be performed',
  })
  @ApiQuery({
    name: 'type',
    required: false,
    enum: WalnutAdminConstSecuritySensitiveType,
    description: 'sensitive operation type, narrows the strategy (overrides per level)',
  })
  @ApiWalnutOkResponse({
    description: 'Check verification status for a security level',
    DTO: SecuritySensitiveCheckResponseDTO,
  })
  async checkVerificationStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Request() req: IWalnutAdminExpressRequest,
    // level/type 枚举闸：裸 query 直进 getOperationStrategy 时，枚举外 level 会在
    // SECURITY_LEVEL_STRATEGIES[level] 上解引用 undefined → TypeError 兜底 50000；
    // 拦成受控 40099
    @Query('level', new WalnutAdminPipeParamEnum(WalnutAdminConstSecurityLevel))
    level: IWalnutAdminConstSecurityLevel,
    @Query(
      'type',
      new WalnutAdminPipeParamEnum(WalnutAdminConstSecuritySensitiveType, { required: false }),
    )
    operationType?: IWalnutAdminConstSecuritySensitiveType,
  ) {
    // 浏览器用签名 cookie；原生端（miniapp / mobile-app）经统一 helper 从已认证
    // 非浏览器会话的 x-device-id 回落（禁止浏览器借 header 声明绕过 cookie 绑定）。
    const deviceId =
      resolveGuardDeviceId(req) ?? getWalnutAdminCookie(req, WalnutAdminConstCookieKeys.DEVICE_ID)
    const strategy = getOperationStrategy(level, operationType)

    const result = await this.sensitiveService.checkVerificationStatus(
      user.userId,
      deviceId,
      level,
      strategy.supportedMethods,
    )

    return new SecuritySensitiveCheckResponseDTO(result)
  }

  /**
   * Verify user identity and issue a one-time step-up ticket bound to the pending target request.
   * 成功返回 `{ ticket, expiresAt }`；客户端把 ticket 放进 `X-Sign-Ticket` 重放目标请求一次。
   */
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Verify identity for the pending sensitive request and issue a one-time X-Sign-Ticket',
    DTO: SecuritySensitiveVerifyResponseDTO,
  })
  async verify(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
    @Body() dto: SecuritySensitiveVerifyRequestDTO,
  ) {
    const deviceId =
      resolveGuardDeviceId(req) ?? getWalnutAdminCookie(req, WalnutAdminConstCookieKeys.DEVICE_ID)

    // F-28：显式校验替代 `dto.operationType!`。DTO 该字段可空（default: null，缺省 =
    // 按 level 整档策略），枚举校验器在管道层已把「缺省 / null / 枚举外值」拦成受控 40099（WalnutAdminExceptionRequestDataError）；这里再收敛一次是为了类型收窄
    // （权限缓存里的 operationType 不接受 null）—— 万一上游改动让 null 漏进来，也停在同一个受控 40099，而不是把 null 写进 Redis。
    const operationType = dto.operationType ?? null

    if (operationType === null) {
      throw new WalnutAdminExceptionRequestDataError(
        'operationType is required for sensitive verification',
      )
    }

    const strategy = getOperationStrategy(dto.level, operationType)
    const isMfaVerify = dto.method === WalnutAdminConstVerifyMethod.MFA
    const metricRealm = req.auth?.subject?.realm ?? user.realm ?? 'unknown'
    const metricClientType = req.auth?.subject?.clientType ?? user.ct ?? 'unknown'
    const metricFactor = resolveMfaVerifyFactor(dto.credential)

    let issued: Awaited<ReturnType<SecuritySensitiveService['verifyAndIssueTicket']>>
    try {
      issued = await this.sensitiveService.verifyAndIssueTicket({
        userId: user.userId,
        deviceId,
        sid: user.sid ?? '',
        realm: user.realm ?? req.auth?.subject?.realm ?? 'admin',
        level: dto.level,
        operationType,
        challengeId: dto.challengeId,
        method: dto.method,
        credential: dto.credential,
        supportedMethods: strategy.supportedMethods,
        // B7c 归一：security/sensitive 收口 —— 传 ctx.em（写腿全在 Redis / 已迁 PG 的
        // identity 读腿，事务句柄签名随批次迁 em；上游 em 形参未接线，见 service 注释）
        em: ctx.em,
      })
    } catch (error) {
      if (isMfaVerify) {
        this.authMetrics?.recordMfaVerify({
          realm: metricRealm,
          clientType: metricClientType,
          factor: metricFactor,
          success: false,
        })
      }
      throw error
    }

    if (isMfaVerify) {
      this.authMetrics?.recordMfaVerify({
        realm: metricRealm,
        clientType: metricClientType,
        factor: metricFactor,
        success: true,
      })
    }

    // 只回给当前客户端一次：`{ ticket, expiresAt }`；`ttlSeconds` 不进行 DTO 序列化。
    return new SecuritySensitiveVerifyResponseDTO({
      ticket: issued.ticket,
      expiresAt: issued.expiresAt,
    })
  }
}
