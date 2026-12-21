/**
 * E2E 的 **server-only 常量** 单一真源：直连 PG / Redis 的键、`app_setting` 键、
 * 风控因子。这些值在 server 有真源（见每条注释的 file 位置），但**没有跨端消费者** ——
 * C8 口径明确它们不进 `@walnut/contract`（进了会变成「测试需要什么就往契约里加」）。
 *
 * 纪律：本文件是全仓 e2e 侧唯一允许出现这些字面量的地方；spec / lib 改为 import。
 * server 改键名 / 键形 / 设置键时，这里是唯一同步点；`lib/protocol/contract.ts` 的桥
 * 只负责跨端契约，不承接 server-only 值。
 */

/**
 * Redis 应用缓存键段 —— 来源 `apps/server/libs/const/src/app/cache.ts` 的
 * `WalnutAdminConstAppCacheKeys`（值逐字对齐）。实际 Redis 键由
 * `apps/server/libs/cache/src/cache.service.ts` 的 `getWalnutAdminCacheKey` 在前面加
 * `WALNUT_CACHE_` 前缀。
 */
export const ServerCacheKey = {
  /** `getWalnutAdminCacheKey` 的全局前缀（拼 key 时补 `_`） */
  PREFIX: 'WALNUT_CACHE',

  APP_SETTING: 'APP:SETTING',
  APP_MURLOCK: 'APP:MURLOCK',

  /** @deprecated 设备维度权限缓存已无写路径（保留常量只为清理历史残留键） */
  AUTH_PERMISSIONS: 'AUTH:PERMISSIONS',
  // 权限缓存分层（server `AppTechCachePermissionsService` / `AppTechCacheAuthzService`）：
  // 角色 / realm 派生缓存 + 带 av 的用户授权快照 + 全局世代。
  AUTH_ROLE_PERMISSIONS: 'AUTH:ROLE:PERMISSIONS',
  AUTH_REALM_PERMISSIONS: 'AUTH:REALM:PERMISSIONS',
  AUTH_USER_VERSION: 'AUTH:USER:VERSION',
  AUTH_USER_AUTHZ: 'AUTH:USER:AUTHZ',
  AUTH_USER_AUTHZ_GENERATION: 'AUTH:USER:AUTHZ_GEN',
  AUTH_SESSIONS: 'AUTH:SESSIONS',
  AUTH_OPAQUE_STATE: 'AUTH:OPAQUE_STATE',
  AUTH_MFA_VERIFIED: 'AUTH:MFA:VERIFIED',
  AUTH_MFA_TOTP: 'AUTH:MFA:TOTP',
  AUTH_MFA_WEBAUTN: 'AUTH:MFA:WEBAUTN',
  AUTH_VERIFY_CODE: 'AUTH:VERIFY_CODE',
  // 扫码登录 / 本机桌面端一键登录的 login intent 键族（QR / device 共用）。
  // `AUTH_INTENT` 是基名，`WEB` 是单 Web 设备活跃票索引、`RATE` 是跨实例限流计数；
  // 票本体按 `AUTH:INTENT:{idHash}:*` 派生（idHash = sha256(ticket | intentId)）。
  AUTH_INTENT: 'AUTH:INTENT',
  AUTH_INTENT_WEB: 'AUTH:INTENT:WEB',
  AUTH_INTENT_RATE: 'AUTH:INTENT:RATE',

  SECURITY_LOCK: 'SECURITY:LOCK',
  SECURITY_RSA_PUB_KEY: 'SECURITY:RSA:PUB_KEY',
  SECURITY_SIGN_AES_KEY: 'SECURITY:SIGN:AES_KEY',
  SECURITY_SIGN_PREAUTH_KEY: 'SECURITY:SIGN:PREAUTH_KEY',
  SECURITY_CAP_TOKEN: 'SECURITY:CAP_TOKEN',

  SYS_LANG_LIST_PUBLIC: 'SYSTEM:LANGUAGE:PUBLIC_LIST',
  SYS_DEVICE: 'SYSTEM:DEVICE',
  SYS_DEVICE_COOKIE_RENEW: 'SYSTEM:DEVICE:COOKIE_RENEW',
} as const

/**
 * 敏感操作 step-up ticket 的 Redis 键前缀（Round7，裸 Redis 键，不带 `WALNUT_CACHE_`）。
 * 来源：`apps/server/libs/security/src/sensitive/sensitive-ticket.ts`：
 * `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`（120s）、`...:TICKET:<sha256>`（45s）、
 * `...:TICKET:USED:<sha256>`（300s 墓碑）。均不以 deviceId 分槽、TTL 短，按 TTL 自然过期。
 */
export const SENSITIVE_CHALLENGE_KEY_PREFIX = 'SECURITY:SENSITIVE:CHALLENGE'
export const SENSITIVE_TICKET_KEY_PREFIX = 'SECURITY:SENSITIVE:TICKET'
export const SENSITIVE_TICKET_USED_KEY_PREFIX = 'SECURITY:SENSITIVE:TICKET:USED'
/** @deprecated Round7 前的 15 分钟设备级授权键前缀（已下线，仅留作迁移期清理 / 兼容引用）。 */
export const SENSITIVE_OP_KEY_PREFIX = 'sensitive_op'

/**
 * `app_setting` 设置键 —— 来源 `apps/server/libs/const/src/app/cache.ts` 的
 * `WalnutAdminConstAppSettingKeys`（值逐字对齐）。
 */
export const ServerSettingKey = {
  APP_GLOBAL_IP_BLACKLIST: 'app.global.ipBlackList',
  APP_GLOBAL_CAPJS_CONFIG: 'app.global.capjs.config',
  APP_GLOBAL_FORCE_QUIT_CONFIG: 'app.global.forceQuit.config',
  APP_FUNCTIONAL_FRONT_TRANSITION: 'app.functional.front.transition',
  /** effective roleMode 的来源（GLOBAL 取 globalValue / LOCAL 取用户行 roleMode） */
  APP_FUNCTIONAL_ROLE: 'app.functional.role',
  APP_AUTH_MFA: 'app.auth.mfa',
  /** 本机桌面端一键登录开关（默认 0；未开启时入口隐藏、/auth/device/* 50301） */
  APP_AUTH_DEVICE_LOGIN: 'app.auth.deviceLogin',

  /** `app.auth.*` 设置族前缀（列表过滤用；server 没有单值常量，但键族由 seed 保证） */
  APP_AUTH_PREFIX: 'app.auth.',
} as const

/**
 * 风控 Redis 键前缀 —— 来源
 * `apps/server/libs/security/src/risk/risk.config.service.ts` 的 `redis` 表
 * （`deviceInfo` / `userDeviceInfo` / `failedLoginInfo` / `ratePrefix` / `challenge`），
 * 以及 `apps/server/libs/ip/src/ip.service.ts` 的 `ipTempBlackListRedisKey`。
 */
export const ServerRiskKey = {
  DEVICE: 'risk:device',
  USER_DEVICE: 'risk:user_device',
  FAILED_LOGIN: 'risk:failed_login',
  RATE: 'risk:rate',
  CHALLENGE: 'risk:challenge',
  IP_BLACKLIST: 'risk:ip_blacklist',
} as const

/**
 * 风控因子字面量 —— 来源
 * `apps/server/libs/security/src/risk/risk.config.service.ts` 的
 * `WalnutAdminConstRiskFactor`（Redis 评估缓存 / challenge 标记里存的就是这些字符串；
 * 不是业务码，不在 contract）。
 */
export const RISK_FACTOR = {
  DEVICE_NEW: 'DEVICE_NEW',
  USER_DEVICE_UNTRUSTED: 'USER_DEVICE_UNTRUSTED',
  USER_DEVICE_TRUST_EXPIRED: 'USER_DEVICE_TRUST_EXPIRED',
} as const
