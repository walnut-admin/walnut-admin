import type { ValueOf } from 'easy-fns-ts'

// global cache keys
export const WalnutAdminConstAppCacheKeys = {
  SHARED_AREA_PROVINCE: 'SHARED:AREA:PROVINCE',
  SHARED_AREA_CITY: 'SHARED:AREA:CITY',
  SHARED_AREA_DISTRICT: 'SHARED:AREA:DISTRICT',
  SHARED_AREA_STREET: 'SHARED:AREA:STREET',
  SHARED_AREA_VILLAGE: 'SHARED:AREA:VILLAGE',

  APP_SETTING: 'APP:SETTING',
  APP_MURLOCK: 'APP:MURLOCK',

  /**
   * @deprecated 收口：设备维度权限缓存已无读写方（Guard 改读
   * `AuthorizationProvider`）。保留常量只为历史 API 用例的迁移期引用，生产代码不得再写入。
   */
  AUTH_PERMISSIONS: 'AUTH:PERMISSIONS',
  // 权限缓存分层 —— 角色维度（跨用户共享，派生）+ 用户授权快照（按 av）
  AUTH_ROLE_PERMISSIONS: 'AUTH:ROLE:PERMISSIONS',
  AUTH_REALM_PERMISSIONS: 'AUTH:REALM:PERMISSIONS',
  AUTH_DATA_SCOPE: 'AUTH:DATA_SCOPE',
  AUTH_SESSIONS: 'AUTH:SESSIONS',
  AUTH_OPAQUE_STATE: 'AUTH:OPAQUE_STATE',
  // 敏感口令操作（register / change-password）的再认证票据与忘记口令重置票据。
  // 两者都是**一次性**：值里只放 SHA-256(token)，消费即删。
  AUTH_REAUTH_TICKET: 'AUTH:REAUTH_TICKET',
  AUTH_PASSWORD_RESET: 'AUTH:PASSWORD_RESET',
  AUTH_OAUTH_STATE: 'AUTH:OAUTH_STATE',
  AUTH_MFA_VERIFIED: 'AUTH:MFA:VERIFIED',
  AUTH_MFA_TICKET: 'AUTH:MFA:TICKET',
  AUTH_MFA_TOTP: 'AUTH:MFA:TOTP',
  // TOTP 时间步防重放（per userId + mfa 行 id 的单调递增 timeStep，TTL 覆盖容差窗口）
  AUTH_MFA_TOTP_STEP: 'AUTH:MFA:TOTP_STEP',
  AUTH_MFA_WEBAUTN: 'AUTH:MFA:WEBAUTN',
  AUTH_VERIFY_CODE: 'AUTH:VERIFY_CODE',
  // 微信小程序绑定票据（Redis 只存 SHA-256；TTL 300s；一次性 GETDEL）
  AUTH_WECHAT_BIND_TICKET: 'AUTH:WECHAT:BIND_TICKET',
  // 微信 stable access_token（原文缓存，TTL = expires_in - 300）
  AUTH_WECHAT_ACCESS_TOKEN: 'AUTH:WECHAT:ACCESS_TOKEN',
  // 扫码登录 / 本机桌面端一键登录共用的 login intent 状态机（QR / device 两类票）。
  // 键里只有 SHA-256（`{idHash}` = sha256(ticket | intentId) 的十六进制），
  // 不出现 ticket / verifier 原文；所有键都有 TTL，禁止滑动 TTL。
  AUTH_INTENT: 'AUTH:INTENT',
  /** 票主状态（JSON）：TTL 随状态为硬上限或 tombstone */
  AUTH_INTENT_STATE: 'AUTH:INTENT:{idHash}:STATE',
  /** device 流专用：`sha256(verifier)` 的十六进制（Lua 内等长 hex 比较） */
  AUTH_INTENT_VERIFIER: 'AUTH:INTENT:{idHash}:VERIFIER',
  /** 确认端绑定失败 / verifier 猜测计数（整数；达上限直接删票） */
  AUTH_INTENT_ATTEMPTS: 'AUTH:INTENT:{idHash}:ATTEMPTS',
  /** 预留：独立 exchange code 的 `sha256(code)`；当前流程不建该键 */
  AUTH_INTENT_EXCHANGE: 'AUTH:INTENT:{idHash}:EXCHANGE',
  /** 单 Web 设备活跃票索引（值 `{ idHash, kind, expiresAt }`） */
  AUTH_INTENT_WEB: 'AUTH:INTENT:WEB',
  /** 跨实例限流计数（`AUTH:INTENT:RATE:<scope>:<id>`） */
  AUTH_INTENT_RATE: 'AUTH:INTENT:RATE',
  // 授权版本号（每用户一个整数；角色/状态/改密/全端登出 INCR）
  AUTH_USER_VERSION: 'AUTH:USER:VERSION',
  // 授权实时快照（每 av 一个键；JWT strategy 与 AuthorizationProvider 共读）
  AUTH_USER_AUTHZ: 'AUTH:USER:AUTHZ',
  // 授权快照的全局世代（菜单/权限内容变更时 INCR；快照读写比对，堵住全清后并发回写旧值）
  AUTH_USER_AUTHZ_GENERATION: 'AUTH:USER:AUTHZ_GEN',

  SECURITY_LOCK: 'SECURITY:LOCK',
  SECURITY_RSA_PUB_KEY: 'SECURITY:RSA:PUB_KEY',
  SECURITY_SIGN_TICKET: 'SECURITY:SIGN:TICKET',
  SECURITY_SIGN_AES_KEY: 'SECURITY:SIGN:AES_KEY',
  SECURITY_SIGN_NONCE: 'SECURITY:SIGN:NONCE',
  // v3（每会话 P-256）登记 / 轮换的一次性 PoP challenge（value 绑定 purpose/sid/用户/设备/挑战原文；
  // 短 TTL 120s，GETDEL 消费）。与 R2-B 设备 RSA 的 SIGN:INITIAL_CHALLENGE 完全隔离，不共用缓存。
  SECURITY_SESSION_KEY_CHALLENGE: 'SECURITY:SESSION_KEY:CHALLENGE',
  // 请求签名握手 PoP 的一次性挑战记录（value 绑定 deviceId / 公钥指纹 / nonce；短 TTL，GETDEL 消费）
  SECURITY_SIGN_INITIAL_CHALLENGE: 'SECURITY:SIGN:INITIAL_CHALLENGE',
  // 设备级 pre-auth P-256 公钥（`pk1-`）：`...:PREAUTH_KEY:<deviceId>`，TTL 30d；随设备 RSA 换钥 /
  // R2-B reset 清除；登出不清。仅用于未登录 v3-pre 请求验签，与会话 `sk1-` 存储隔离。
  SECURITY_SIGN_PREAUTH_KEY: 'SECURITY:SIGN:PREAUTH_KEY',
  // 旧钥丢失重置的限流计数（`SECURITY:SIGN:RESET:ATTEMPTS:<userId>:<deviceId>`；只存整数计数）
  SECURITY_SIGN_RESET_ATTEMPTS: 'SECURITY:SIGN:RESET:ATTEMPTS',
  // 原生载体（miniapp / mobile-app）per-session 签名密钥（Redis 只存 SHA-256 与归属元数据）
  SECURITY_CAP_TOKEN: 'SECURITY:CAP_TOKEN',
  // CAP 共享存储（cap.js storage hooks，AUTH_CAP_TOKEN_STORE=redis 时启用；Redis TTL 自清理）
  SECURITY_CAP_CHALLENGE: 'SECURITY:CAP:CHALLENGE',
  SECURITY_CAP_TOKEN_STORE: 'SECURITY:CAP:TOKEN',

  SYS_LOCALE_MESSAGES: 'SYSTEM:LOCALE',
  SYS_LANG_LIST_PUBLIC: 'SYSTEM:LANGUAGE:PUBLIC_LIST',
  SYS_LANG_ID_LIST: 'SYSTEM:LANGUAGE:ID_LIST',
  SYS_DEVICE: 'SYSTEM:DEVICE',
  // 设备 cookie 滑动续期的时间闸（值 = 上次续期时刻，TTL = 续期间隔）
  SYS_DEVICE_COOKIE_RENEW: 'SYSTEM:DEVICE:COOKIE_RENEW',
} as const

export type IWalnutAdminConstAppCacheKeys = ValueOf<typeof WalnutAdminConstAppCacheKeys>

// global cache type
// C5：缓存分类值集上收 @walnut/contract/cache（字典 app_cache_type 的 seed 对齐归 C7）；
// 缓存 key 字面量仍是 server 实现细节，留在本文件。
export {
  type IWalnutAdminConstAppCacheType,
  WalnutAdminConstAppCacheType,
} from '@walnut/contract/cache'

// system setting keys
export const WalnutAdminConstAppSettingKeys = {
  APP_GLOBAL_IP_BLACKLIST: 'app.global.ipBlackList',
  APP_GLOBAL_OS_WHITELIST: 'app.global.osWhiteList',
  APP_GLOBAL_BROWSER_WHITELIST: 'app.global.browserWhiteList',
  APP_GLOBAL_CAPJS_CONFIG: 'app.global.capjs.config',
  APP_GLOBAL_FORCE_QUIT_CONFIG: 'app.global.forceQuit.config',

  APP_FUNCTIONAL_ROLE: 'app.functional.role',
  APP_FUNCTIONAL_FRONT: 'app.functional.front',

  APP_FUNCTIONAL_FRONT_MASK_URL: 'app.functional.front.maskUrl',
  APP_FUNCTIONAL_FRONT_HIJACK_REFRESH: 'app.functional.front.hijackRefresh',
  APP_FUNCTIONAL_FRONT_WATERMARK: 'app.functional.front.watermark',
  APP_FUNCTIONAL_FRONT_TRANSITION: 'app.functional.front.transition',

  APP_AUTH_MFA: 'app.auth.mfa',

  APP_AUTH_WECHAT: 'app.auth.wechat',

  APP_AUTH_EMAIL: 'app.auth.email',
  APP_AUTH_PHONE: 'app.auth.phone',

  APP_AUTH_OPAQUE: 'app.auth.opaque',
  APP_AUTH_QR: 'app.auth.qrcode',
  // 本机桌面端一键登录（device intent）入口开关；默认 0，未开启时所有 /auth/device/* 50301
  APP_AUTH_DEVICE_LOGIN: 'app.auth.deviceLogin',
  APP_AUTH_GITEE: 'app.auth.gitee',
  APP_AUTH_GITHUB: 'app.auth.github',
  APP_AUTH_GOOGLE: 'app.auth.google',
} as const

export type IWalnutAdminConstAppSettingKeys = ValueOf<typeof WalnutAdminConstAppSettingKeys>
