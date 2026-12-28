/**
 * guard / decorator / interceptor 装配层 barrel。三个目录按「请求管线默认件」的同一内聚标准收在这里，不再拆小 lib：
 * - `guards/`：18 个 guard（env / functional / throttler / visitor / roles / permission /
 * authorization / auth / device / lock / mfa / capability / risk / admission / sensitive / security / ip / sign）；
 * - `decorators/`：cookie / user / crypto / response / cache / dataScope / functional /
 * hasPermission / hasRole / dynamicAuthorization / log.auth / auth（准入元数据）；
 * - `interceptors/`：ALS / success / loose / encrypt / decrypt。
 * passport mixin guard 与 14 个 APP_GUARD / 2 个 APP_INTERCEPTOR 的顺序留在 app 组合根
 * （顺序是安全语义）。依赖方向单向：本 lib → auth/security/identity/system/cache/ip。
 */
export * from './authorization/authorization.module'
export * from './authorization/authorization.port'
export * from './authorization/permission-matcher'
export * from './authorization/rbac-authorization.provider'

export * from './context/auth-context.memo'
export * from './decorators/auth.decorator'
export * from './decorators/cache.decorator'
export * from './decorators/cookie.decorator'
export * from './decorators/crypto.decorator'
export * from './decorators/dataScope.decorator'
export * from './decorators/dynamicAuthorization.decorator'
export * from './decorators/functional.decorator'
export * from './decorators/hasPermission.decorator'
export * from './decorators/hasRole.decorator'
export * from './decorators/log.auth.decorator'
export * from './decorators/nativePreAuth.decorator'
export * from './decorators/response.decorator'

export * from './decorators/user.decorator'

export * from './guards/admission.guard'
export * from './guards/auth.guard'
export * from './guards/authorization.guard'
// cap.guard.ts 的**类**走子路径 '@walnut-server/guards/guards/cap.guard'（只有组合根引它），
// barrel 只导出装饰器面 —— 否则每个只为拿 WalnutAdminGuardCapFree 的 controller 都会经
// cap.guard.ts 把 @walnut-server/security/cap/cap.service 的 `new Cap` 拖进自己的求值闭包。
export * from './guards/cap.decorator'
export * from './guards/device.guard'
export * from './guards/env.guard'
export * from './guards/functional.guard'
export * from './guards/ip.guard'
export * from './guards/lock.guard'
export * from './guards/mfa-pending'
export * from './guards/mfa.guard'
export * from './guards/permission.guard'
export * from './guards/risk.guard'
export * from './guards/risk.sensitivity'
export * from './guards/roles.guard'
export * from './guards/security.guard'
export * from './guards/sensitive-step-up'
export * from './guards/sensitive-target.guard'
export * from './guards/sensitive.guard'
export * from './guards/sign-device-source'
export * from './guards/sign-request-normalizer'
export * from './guards/sign-v3-preauth.verifier'
export * from './guards/sign-v3.verifier'
export * from './guards/sign.guard'
export * from './guards/throttler.guard'
export * from './guards/verified-native-session'
export * from './guards/visitor.guard'

export * from './interceptors/request/als.interceptor'
export * from './interceptors/request/auth-context-finalize.interceptor'
export * from './interceptors/request/decrypt.interceptor'
export * from './interceptors/response/encrypt.interceptor'
export * from './interceptors/response/loose.interceptor'
export * from './interceptors/response/response-sign'
export * from './interceptors/response/response-sign.interceptor'
export * from './interceptors/response/success.interceptor'
