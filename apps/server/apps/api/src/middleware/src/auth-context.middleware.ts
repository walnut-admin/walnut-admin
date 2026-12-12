import type { NextFunction } from 'express'
import { Injectable, NestMiddleware } from '@nestjs/common'
import {
  createAuthContext,
  setAuthContextDeclaration,
  setAuthContextTransport,
} from '@walnut-server/auth/modules/context/auth-context.writer'
import { isDev } from '@walnut-server/config/utils/env'
import {
  ClientTypeBodyField,
  ClientTypeHeader,
  DefaultClientType,
  getRealmByClientType,
  isWalnutAdminClientType,
} from '@walnut/contract'

/**
 * 请求级 `AuthContext` 的创建点（K0）：只填请求事实（transport / declaration），
 * 不查 Redis/PG、不抛错（非法声明只记 valid=false，40099 留给 K1 的 RealmGuard）。
 * 必须是 middleware —— interceptor 在 guard 之后，拿不到匿名入口的声明时机。
 * 注册在 CookieParser / Fingerprint 之后：req.id / realIp / isPostman 已就绪。
 */
@Injectable()
export class AuthContextMiddleware implements NestMiddleware {
  use(req: IWalnutAdminExpressRequest, _res: IWalnutAdminExpressResponse, next: NextFunction) {
    // Express 的 route 是 any（只有进到路由层才有值）；这里窄化成只读 path
    const route = (req as { route?: { path?: unknown } }).route

    const context = createAuthContext({
      requestId: req.id ?? '',
      method: req.method ?? '',
      path: req.path ?? '',
      route: typeof route?.path === 'string' ? route.path : null,
    })

    setAuthContextTransport(context, {
      ip: req.ip ?? '',
      realIp: req.realIp ?? '',
      isPostman: req.isPostman === true,
      isDev,
    })

    setAuthContextDeclaration(context, resolveDeclaration(req))

    req.auth = context
    next()
  }
}

function readString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0]
  }
  return undefined
}

function readObjectField(value: unknown, field: string): string | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  return readString((value as Record<string, unknown>)[field])
}

/**
 * 声明解析（**不抛错**版本，与登录入口的 `resolveClientContext` 不同）：
 * 优先级 header `x-client-type` → body `clientType` → query `clientType`。
 * 非法值保留原始串（审计）并置 `valid=false`；未声明时 source=none、按 admin-web 推导。
 */
function resolveDeclaration(request: IWalnutAdminExpressRequest): IWalnutAdminAuthDeclarationFacts {
  const headerValue = readString(request.headers?.[ClientTypeHeader])
  const bodyValue = readObjectField(request.body, ClientTypeBodyField)
  const queryValue = readObjectField(request.query, ClientTypeBodyField)

  const source: IWalnutAdminAuthDeclarationFacts['source'] =
    headerValue !== undefined
      ? 'header'
      : bodyValue !== undefined
        ? 'body'
        : queryValue !== undefined
          ? 'query'
          : 'none'

  const raw = headerValue ?? bodyValue ?? queryValue
  const valid = raw === undefined ? true : isWalnutAdminClientType(raw)
  const clientType = raw !== undefined && isWalnutAdminClientType(raw) ? raw : null

  return {
    clientType,
    raw: raw ?? null,
    source,
    valid,
    derivedRealm: getRealmByClientType(clientType ?? DefaultClientType),
  }
}
