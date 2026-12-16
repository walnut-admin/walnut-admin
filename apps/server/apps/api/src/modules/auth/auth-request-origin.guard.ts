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
 *
 * loopback 例外：反代核实「Origin 就是 loopback 页面自身」后注入信号头，本守卫只认
 * Origin 为 loopback 且与信号值相等；细节与安全边界见 // LINK apps/desktop/src/main/loopback.ts
 */
export interface IWalnutAdminRequestOriginInput {
  origin?: string
  referer?: string
  host?: string
  protocol?: string
  /** 声明端（x-client-type）；原生载体无 cookie jar，不走浏览器 CSRF 威胁模型 */
  clientType?: string
  allowOrigins?: readonly string[]
  /**
   * 桌面壳 loopback 反代注入的页面 origin（必须与 Origin/Referer 归一值完全相等）。
   * 反代只在浏览器声明的 origin 恰好是本 loopback 页面（`http://<Host>`）时注入；
   * 本机其他端口的页面与远端站点都拿不到信号。非浏览器客户端可以伪造该头，但 CSRF
   * 的前提是浏览器自动带 cookie，这类客户端不在威胁模型内；该头也不在 CORS
   * allowHeader 里，跨站脚本的预检会被拒。
   */
  loopbackOrigin?: string
}

/** 桌面壳 loopback 反代注入的信任信号头（与 apps/desktop/src/main/loopback.ts 同名常量对齐）。 */
const LOOPBACK_ORIGIN_HEADER = 'x-walnut-loopback-origin'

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

/** loopback origin：`127.0.0.1` / `localhost` / `[::1]`（桌面壳 loopback 服务的页面 origin）。 */
function isLoopbackOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
  } catch {
    return false
  }
}

/** 纯函数：请求是否来自同源 / 白名单源（无 Origin/Referer 视为非浏览器请求，放行）。 */
export function isAllowedAuthRequestOrigin(input: IWalnutAdminRequestOriginInput): boolean {
  // 原生载体（miniapp / mobile-app）没有 cookie jar：refresh/signout 凭据走 body RT +
  // 设备/CAP 头，微信客户端自动带 servicewechat.com Referer/Origin 属正常流量；
  // CSRF 的「浏览器自动带 cookie」前提不成立，不在本闸拦截范围。
  if (input.clientType === 'miniapp' || input.clientType === 'mobile-app') {
    return true
  }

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

  // 桌面壳 loopback：反代已核对「浏览器 Origin 就是 loopback 页面自身」才注入信号。
  // 信号必须与归一后的 Origin 完全相等，且 Origin 本身是 loopback —— 远端跨站 Origin
  // 即使头被伪造也不命中（`https://evil.example.com` 不是 loopback）。
  if (isLoopbackOrigin(claimedOrigin) && normalizeOrigin(input.loopbackOrigin) === claimedOrigin) {
    return true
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
      clientType: readHeaderValue(req, 'x-client-type'),
      allowOrigins,
      loopbackOrigin: readHeaderValue(req, LOOPBACK_ORIGIN_HEADER),
    })

    if (!allowed) {
      throw new WalnutAdminExceptionBadRequest({
        _devMsg: 'cross-site request rejected: Origin/Referer is not same-origin or allowlisted',
      })
    }

    return true
  }
}
