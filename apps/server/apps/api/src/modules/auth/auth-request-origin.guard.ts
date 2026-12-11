import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'

/**
 * 跨站请求（CSRF）的 Origin/Referer 同源校验，只挂仅凭 cookie 产生副作用的
 * `/auth/refresh`、`/auth/signout`。Origin 优先、Referer 回落；两者都缺失放行
 * （CLI / 原生）；同源或 `middleware.cors.allowOrigin` 白名单才放行；
 * `Origin: null`、非法 URL、非 http(s) 拒绝。cookie 侧 SameSite=Lax 是第一道，
 * 本守卫防浏览器差异，也为未来放宽 SameSite 留闸。
 */
export interface IWalnutAdminRequestOriginInput {
  origin?: string
  referer?: string
  host?: string
  protocol?: string
  allowOrigins?: readonly string[]
}

/** 归一化 origin；非 http(s) / 非法值返回 undefined（调用方负责区分「缺失」与「非法」）。 */
function normalizeOrigin(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined
  }

  const trimmed = value.trim()

  if (trimmed === '') {
    return undefined
  }

  try {
    const url = new URL(trimmed)

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined
    }

    return url.origin
  } catch {
    return undefined
  }
}

/** 纯函数：请求是否来自同源 / 白名单源（无 Origin/Referer 视为非浏览器请求，放行）。 */
export function isAllowedAuthRequestOrigin(input: IWalnutAdminRequestOriginInput): boolean {
  const originHeader = input.origin?.trim()
  const refererHeader = input.referer?.trim()

  // Origin 优先；缺失时用 Referer 的 origin（Referer 是完整 URL，normalizeOrigin 会取 origin）
  const claimedRaw =
    originHeader !== undefined && originHeader !== ''
      ? originHeader
      : refererHeader !== undefined && refererHeader !== ''
        ? refererHeader
        : undefined

  // 没有任何浏览器来源信息 ⇒ CLI / 原生请求，放行（它们不满足「浏览器自动带 cookie」的 CSRF 前提）
  if (claimedRaw === undefined) {
    return true
  }

  const claimedOrigin = normalizeOrigin(claimedRaw)

  // 头在但不可解析（含 `Origin: null`、file:、垃圾串）⇒ 拒绝
  if (claimedOrigin === undefined) {
    return false
  }

  const sameOrigin =
    input.protocol !== undefined && input.host !== undefined
      ? normalizeOrigin(`${input.protocol}://${input.host}`)
      : undefined

  if (sameOrigin !== undefined && claimedOrigin === sameOrigin) {
    return true
  }

  return (input.allowOrigins ?? []).some((allowed) => {
    const normalized = normalizeOrigin(allowed)
    return normalized !== undefined && normalized === claimedOrigin
  })
}

function readHeaderValue(req: IWalnutAdminExpressRequest, name: string): string | undefined {
  const value = req.headers?.[name]

  if (typeof value === 'string') {
    return value
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }

  return undefined
}

@Injectable()
export class AuthRequestOriginGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const configured = this.configService.get<string | boolean | string[]>(
      'middleware.cors.allowOrigin',
    )

    const allowOrigins = Array.isArray(configured)
      ? configured.filter((value): value is string => typeof value === 'string')
      : typeof configured === 'string'
        ? [configured]
        : []

    const allowed = isAllowedAuthRequestOrigin({
      origin: readHeaderValue(req, 'origin'),
      referer: readHeaderValue(req, 'referer'),
      host: readHeaderValue(req, 'host'),
      protocol: req.protocol,
      allowOrigins,
    })

    if (!allowed) {
      throw new WalnutAdminExceptionBadRequest({
        _devMsg: 'cross-site request rejected: Origin/Referer is not same-origin or allowlisted',
      })
    }

    return true
  }
}
