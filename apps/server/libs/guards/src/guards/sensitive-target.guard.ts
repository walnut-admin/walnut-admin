import type { ExecutionContext } from '@nestjs/common'
import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security/sensitive/sensitive.const'
import { applyDecorators, CanActivate, Injectable, SetMetadata, UseGuards } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import { getOperationStrategy } from '@walnut-server/security/sensitive/sensitive.config'
import { SecuritySensitiveService } from '@walnut-server/security/sensitive/sensitive.service'
import { DataScopeService } from '@walnut-server/system'
import isNil from 'lodash/isNil.js'

const WALNUT_ADMIN_REQUIRE_SENSITIVE_TARGET_KEY = Symbol(
  'WALNUT_ADMIN_CONST_DECORATOR_REQUIRE_SENSITIVE_TARGET',
)

export interface IWalnutAdminGuardSensitiveTargetOptions {
  level: IWalnutAdminConstSecurityLevel
  type: IWalnutAdminConstSecuritySensitiveType
  /**
   * 仅当请求体 `status === false`（禁用）时触发。
   * 用于 `PUT /system/user/:id`：普通字段更新保持现状，不要求 step-up。
   */
  onlyWhenDisabling?: boolean
}

/**
 * 2B：按目标是否为高角色用户条件触发的 step-up 守卫。
 * 非 root 操作受保护目标仍由数据权限硬闸 40105；root 操作受保护目标（非本人）要求
 * 同 level + 同 operationType 的 sensitive 授权，否则 40119；无目标 / 普通目标 / 自操作放行。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md
 */
export function WalnutAdminGuardRequireSensitiveForTarget(
  options: IWalnutAdminGuardSensitiveTargetOptions,
) {
  return applyDecorators(
    SetMetadata(WALNUT_ADMIN_REQUIRE_SENSITIVE_TARGET_KEY, options),
    UseGuards(WalnutAdminGuardSensitiveTarget),
  )
}

@Injectable()
export class WalnutAdminGuardSensitiveTarget implements CanActivate {
  constructor(
    private readonly sensitiveService: SecuritySensitiveService,
    private readonly dataScopeService: DataScopeService,
    private readonly authAuditService: AuthAuditService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get<IWalnutAdminGuardSensitiveTargetOptions>(
      WALNUT_ADMIN_REQUIRE_SENSITIVE_TARGET_KEY,
      context.getHandler(),
    )

    if (isNil(options)) {
      return true
    }

    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const user = request.user

    if (isNil(user)) {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // guard 先于 ValidationPipe：body 是原始 JSON，布尔 false 与字符串 'false' 都要认
    // （只认布尔会让 "false" 绕过 step-up）；status: true / 未带 status 保持现状。
    if (options.onlyWhenDisabling === true && !isDisablingStatus(request.body?.status)) {
      return true
    }

    const targetUserId = resolveTargetUserId(request)
    if (targetUserId === null) {
      // 批量 / 列表 / 无目标的端点：不误伤
      return true
    }

    if (normalizeUuid(user.userId) === normalizeUuid(targetUserId)) {
      return true
    }

    // 只有 root 操作者需要 step-up；非 root 继续走服务层 40105 硬闸。
    // 顺序有讲究：先判 actor（普通管理员对普通目标的请求只多一次 root 判定），
    // 再判目标（root 操作的请求才多一次受保护目标查询）。
    if (!(await this.dataScopeService.isRootActor(user.userId))) {
      return true
    }

    if (!(await this.dataScopeService.isProtectedTargetUser(targetUserId))) {
      return true
    }

    const deviceId = getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)

    const allowed = await this.sensitiveService.hasPermissionForOperation(
      user.userId,
      deviceId,
      options.level,
      options.type,
    )

    if (allowed) {
      this.emitAudit('success', options, user.userId, targetUserId, 'step-up-passed')
      return true
    }

    // 先留痕再构造挑战：即使下面 `checkVerificationStatus` 因「无可用验证方式」
    // 抛 40000，拒绝本身也已经在审计里。
    this.emitAudit('failure', options, user.userId, targetUserId, 'step-up-required')

    const strategy = getOperationStrategy(options.level, options.type)
    const meta = await this.sensitiveService.checkVerificationStatus(
      user.userId,
      deviceId,
      options.level,
      strategy.supportedMethods,
      options.type,
    )

    throw new WalnutAdminExceptionSensitiveVerificationFailed({
      meta: { ...meta, level: options.level, operationType: options.type },
    })
  }

  /**
   * 审计：actor / target / reason / operation，不含 secret。
   * 成功与拒绝都记录（step-up 的拒绝本身是安全信号，不能只在业务成功时留痕）。
   */
  private emitAudit(
    outcome: 'success' | 'failure',
    options: IWalnutAdminGuardSensitiveTargetOptions,
    actorId: string,
    targetUserId: string,
    reason: string,
  ): void {
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
      outcome,
      actorId,
      targetUserId,
      reason,
      meta: { operation: options.type, level: options.level },
    })
  }
}

/** UUID 归一口径与 data-scope / user.crud 一致（去连字符 + 小写） */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

/** guard 早于 ValidationPipe：布尔 `false` 与字符串 `'false'` 都算禁用 */
function isDisablingStatus(value: unknown): boolean {
  return value === false || value === 'false'
}

/** 目标 id 解析：`params.userId`（锁屏重置）→ `params.id`（user update/delete）→ `body.id`（opaque admin） */
function resolveTargetUserId(request: IWalnutAdminExpressRequest): string | null {
  const candidates = [request.params?.userId, request.params?.id, request.body?.id]

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim()
    }
  }

  return null
}
