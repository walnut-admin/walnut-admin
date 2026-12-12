import type {
  IWalnutAdminConstDecoratorAuthFlow,
  IWalnutAdminConstDecoratorPublicOptions,
} from '@walnut-server/const/decorator/auth'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'

import { applyDecorators, SetMetadata } from '@nestjs/common'
import {
  WalnutAdminGuardJwtFree,
  WalnutAdminGuardJwtOptional,
} from '@walnut-server/auth/modules/jwt/jwt-access.guard'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { isWalnutAdminClientType, isWalnutAdminRealm } from '@walnut/contract'

/**
 * 准入元数据装饰器（K2）：只写 metadata，不挂 guard（RealmGuard 读 key 判定）。
 *
 * key 住在 `const/decorator/auth`（auth ↔ guards 无环）；`AuthPolicyService` 只 import key。
 * 约束：RequireRealm/RequireClientType 数组非空（定义期抛错）；AuthFlow 是 entry 唯一判据，
 * 登录/OAuth/微信/OTP 标 login，刷新标 refresh（消费者是 RefreshEntryGuard/policy）。
 */

function assertNonEmpty(values: readonly unknown[], decorator: string): void {
  if (values.length === 0) {
    throw new Error(
      `[auth-metadata] @${decorator} 至少需要一个取值（空数组按配置错误 fail-closed）`,
    )
  }
}

/**
 * 匿名端点声明。组合现有 JwtFree / JwtOptional，保持 JWT guard 与 OpenAPI bearer
 * 声明的既有行为；`reason` 必填，K3.5 起由覆盖门禁读取（K2 只落 metadata）。
 */
export function Public(options: IWalnutAdminConstDecoratorPublicOptions) {
  const reason = options?.reason

  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new Error('[auth-metadata] @Public 必须带非空 reason（谁允许匿名 / 为什么）')
  }

  const authDecorator =
    options.auth === 'optional' ? WalnutAdminGuardJwtOptional() : WalnutAdminGuardJwtFree()

  return applyDecorators(
    authDecorator,
    SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC, {
      reason,
      auth: options.auth ?? 'none',
    }),
  )
}

/** 端点只允许已认证主体（任意 realm；逐个登记 owner/reason，不是批量默认） */
export function AuthenticatedOnly() {
  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.AUTHENTICATED_ONLY, true)
}

/** 端点允许的账号域（隐含「已认证」；数组不得为空） */
export function RequireRealm(...realms: IWalnutAdminRealm[]) {
  assertNonEmpty(realms, 'RequireRealm')

  for (const realm of realms) {
    if (!isWalnutAdminRealm(realm)) {
      throw new Error(`[auth-metadata] @RequireRealm 收到非法 realm: ${String(realm)}`)
    }
  }

  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.REALM, realms)
}

/** 端点允许的客户端形态（收窄条件，不是准入类别；数组不得为空） */
export function RequireClientType(...clientTypes: IWalnutAdminClientType[]) {
  assertNonEmpty(clientTypes, 'RequireClientType')

  for (const clientType of clientTypes) {
    if (!isWalnutAdminClientType(clientType)) {
      throw new Error(
        `[auth-metadata] @RequireClientType 收到非法 clientType: ${String(clientType)}`,
      )
    }
  }

  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE, clientTypes)
}

/** 匿名入口流程类型（entry 模式唯一判据；只接受 login / refresh） */
export function AuthFlow(flow: IWalnutAdminConstDecoratorAuthFlow) {
  if (flow !== 'login' && flow !== 'refresh') {
    throw new Error(`[auth-metadata] @AuthFlow 只接受 'login' | 'refresh'，收到: ${String(flow)}`)
  }

  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW, flow)
}
