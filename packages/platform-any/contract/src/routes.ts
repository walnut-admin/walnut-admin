/**
 * Shared API route constants — single source of truth for frontend + backend.
 * Consumers should migrate incrementally from hardcoded paths to these constants.
 */

// ============ Authentication ============
export const AuthRoutes = {
  BASE: '/auth',
  SIGNOUT: '/auth/signout',
  REFRESH: '/auth/refresh',
  PERMISSIONS: '/auth/permissions',
  KEYS: '/auth/keys',
  // 会话管理：当前用户自己的会话列表 / 按 sid 踢 / 全端登出
  SESSIONS: '/auth/sessions',
  SESSIONS_REVOKE_ALL: '/auth/sessions/revoke-all',
  // 每会话 P-256 请求签名（v3）：challenge / register / status 为 SignFree（尚无 / 无法用
  // v3 key），rotate / DELETE 走正常签名链；均为已认证 + 设备绑定，不是 MFAFree。
  // LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §5.1
  SESSION_KEY: '/auth/session-key',
  SESSION_KEY_CHALLENGE: '/auth/session-key/challenge',
  SESSION_KEY_REGISTER: '/auth/session-key/register',
  SESSION_KEY_ROTATE: '/auth/session-key/rotate',
  SESSION_KEY_STATUS: '/auth/session-key/status',
  MFA_STATUS: '/auth/mfa/status',
  MFA_VERIFY: '/auth/mfa/verify',
  OTP_SEND: '/auth/otp/send',
  OTP_VERIFY: '/auth/otp/verify',
  GOOGLE: '/auth/google',
  OAUTH_GITHUB_URL: '/auth/oauth/github/url',
  OAUTH_GITEE_URL: '/auth/oauth/gitee/url',
  // OAuth 登录的 SSE 通道（server `@Sse('sse/:fp')`）：常量只到静态段，`:fp` 是
  // 浏览器指纹、由消费面拼接（admin `views/auth/src/shared/other.vue`）—— 这与
  // `USER_LOCK_RESET` 等「参数段留给调用方」的既有惯例一致。
  OAUTH_GITHUB_SSE: '/auth/oauth/github/sse',
  OAUTH_GITEE_SSE: '/auth/oauth/gitee/sse',
  // controller 前缀（@Controller('...')）—— 与 apps/server 的 AuthMfa / Otp / OAuth* /
  // Opaque* controller 一一对应；方法级命名端点按需再加
  MFA: '/auth/mfa',
  OTP: '/auth/otp',
  OAUTH_GITHUB: '/auth/oauth/github',
  OAUTH_GITEE: '/auth/oauth/gitee',
  OPAQUE_ADMIN: '/auth/opaque/admin',
  OPAQUE_USER: '/auth/opaque/user',
  // 统一 OPAQUE 登录（双 realm / 多载体）：identifier 支持 userName / 已验证邮箱 / 手机号，
  // start 返回 canonical userName；旧 `/auth/opaque/user/login/*` 是 admin-web / desktop 兼容别名。
  // LINK: apps/docs/src/zh-CN/content/plans/auth-realm-capability-unification-plan.md §4.3
  OPAQUE_LOGIN: '/auth/opaque/login',
  OPAQUE_LOGIN_START: '/auth/opaque/login/start',
  OPAQUE_LOGIN_FINISH: '/auth/opaque/login/finish',
  OPAQUE_LOGIN_CLIENT_ERROR: '/auth/opaque/login/client-error',
  // 当前登录用户的口令状态（set / usable / resetRequired）；双域自助只读。
  OPAQUE_USER_STATUS: '/auth/opaque/user/status',
  // 方法级命名端点（admin 实际调用点；server 侧方法级保留相对字面量——Nest 方法路径
  // 相对 controller 前缀，绝对常量会改变路由，由 openapi 零 diff 兜底）
  OPAQUE_ADMIN_PASSWORD_UPDATE_START: '/auth/opaque/admin/password/update/start',
  OPAQUE_ADMIN_PASSWORD_UPDATE_FINISH: '/auth/opaque/admin/password/update/finish',
  OPAQUE_ADMIN_PASSWORD_CLEAR: '/auth/opaque/admin/password/clear',
  // 旧版 admin OPAQUE 登录兼容别名（只服务 admin realm / admin-web / admin-desktop）
  OPAQUE_USER_LOGIN_START: '/auth/opaque/user/login/start',
  OPAQUE_USER_LOGIN_FINISH: '/auth/opaque/user/login/finish',
  OPAQUE_USER_LOGIN_CLIENT_ERROR: '/auth/opaque/user/login/client-error',
  //register 是「已登录用户补挂口令」，再认证后才有资格调用（旧实现的常量缺口）
  OPAQUE_USER_REGISTER_START: '/auth/opaque/user/register/start',
  OPAQUE_USER_REGISTER_FINISH: '/auth/opaque/user/register/finish',
  OPAQUE_USER_CHANGE_PASSWORD_START: '/auth/opaque/user/change-password/start',
  OPAQUE_USER_CHANGE_PASSWORD_FINISH: '/auth/opaque/user/change-password/finish',
  //敏感口令操作前的再认证（OPAQUE 旧口令 / 已验证身份的 OTP），成功后发放
  // 一次性 reauth ticket；register / change-password 四个端点都要求同一枚 ticket。
  OPAQUE_USER_REAUTH_START: '/auth/opaque/user/reauth/start',
  OPAQUE_USER_REAUTH_FINISH: '/auth/opaque/user/reauth/finish',
  OPAQUE_USER_REAUTH_OTP_SEND: '/auth/opaque/user/reauth/otp/send',
  OPAQUE_USER_REAUTH_OTP_VERIFY: '/auth/opaque/user/reauth/otp/verify',
  //忘记口令（匿名）—— 发送前校验账号存在/状态；验证码通过后进入 OPAQUE 重置流。
  OPAQUE_USER_PASSWORD_FORGET_SEND: '/auth/opaque/user/password/forget/send',
  OPAQUE_USER_PASSWORD_FORGET_START: '/auth/opaque/user/password/forget/start',
  OPAQUE_USER_PASSWORD_FORGET_FINISH: '/auth/opaque/user/password/forget/finish',
  // 小程序微信登录 / 绑定（app realm）。`/login` 未绑定 openid 时只回 phone_required
  // + bindTicket；`/phone` 用手机号 quick-verify code 完成查/绑/建。其余端点需 AT。
  WECHAT: '/auth/wechat',
  WECHAT_LOGIN: '/auth/wechat/login',
  WECHAT_PHONE: '/auth/wechat/phone',
  WECHAT_BIND: '/auth/wechat/bind',
  WECHAT_UNBIND: '/auth/wechat/unbind',
  WECHAT_PHONE_CHANGE: '/auth/wechat/phone/change',
  WECHAT_STATUS: '/auth/wechat/status',
  // 自建扫码登录 / 本机桌面端一键登录（共享 login intent 状态机）。QR 与 device
  // 两类票只在「载体、确认端、兑换凭据」三处分叉；`QR_EVENTS` 为后续 SSE 通道。
  // `QR` 是 controller 前缀常量（contract-routes 门禁只认前缀级常量）。
  QR: '/auth/qr',
  QR_TICKET: '/auth/qr/ticket',
  QR_STATUS: '/auth/qr/status',
  QR_SCAN: '/auth/qr/scan',
  QR_CONFIRM: '/auth/qr/confirm',
  QR_CANCEL: '/auth/qr/cancel',
  QR_EXCHANGE: '/auth/qr/exchange',
  QR_EVENTS: '/auth/qr/events',
  DEVICE_INTENT: '/auth/device/intent',
  DEVICE_INTENT_STATUS: '/auth/device/intent/status',
  DEVICE_INTENT_SUMMARY: '/auth/device/intent/summary',
  DEVICE_INTENT_DETAIL: '/auth/device/intent/detail',
  DEVICE_INTENT_ATTACH: '/auth/device/intent/attach',
  DEVICE_INTENT_APPROVE: '/auth/device/intent/approve',
  DEVICE_INTENT_DENY: '/auth/device/intent/deny',
  DEVICE_INTENT_CLAIM: '/auth/device/intent/claim',
  DEVICE_KEY: '/auth/device/key',
  DEVICE_KEY_ROTATE: '/auth/device/key/rotate',
  DEVICE_KEY_REVOKE: '/auth/device/key/revoke',
  DEVICE_KEY_LIST: '/auth/device/key/list',
  // app realm（miniapp / mobile-app）自助入口（旧能力探测兼容端点；统一能力探测见 CAPABILITIES）。
  APP: '/auth/app',
  APP_CAPABILITIES: '/auth/app/capabilities',
  // 统一能力探测：载体能力 + 各通道公开可用性 + 注册策略摘要
  CAPABILITIES: '/auth/capabilities',
  // 口令强度 / 泄露检查（k-anonymity：客户端只发 SHA-1 前缀，服务端只回后缀/计数）。
  PASSWORD: '/auth/password',
  PASSWORD_STRENGTH_CHECK: '/auth/password/strength/check',
} as const

// ============ System CRUD module prefixes ============
export const SystemRoutes = {
  USER: '/system/user',
  ROLE: '/system/role',
  MENU: '/system/menu',
  DICT_TYPE: '/system/dict/type',
  DICT_DATA: '/system/dict/data',
  LOCALE: '/system/locale',
  LANG: '/system/lang',
  DEVICE: '/system/device',
  DELETED: '/system/deleted',
  LOG_OPERATE: '/system/log/operate',
  LOG_AUTH: '/system/log/auth',
  // 其余 controller 前缀（与 apps/server 的 SysDept / SysEmployee / SysPost /
  // SysUser* / SysUserMfa* controller 一一对应）
  DEPT: '/system/dept',
  EMPLOYEE: '/system/employee',
  POST: '/system/post',
  USER_ME: '/system/user/me',
  USER_DEVICE: '/system/user/device',
  USER_IDENTITY: '/system/user/identity',
  USER_MFA_TOTP: '/system/user/mfa/totp',
  USER_MFA_WEBAUTHN: '/system/user/mfa/webauthn',
  // 端级认证策略管理面（列表 / 详情 / PATCH upsert / 启停）
  AUTH_POLICY: '/system/auth/policy',
  // 内部有类型策略中心（ADR 0045 Phase 0）：目录 / 有效值 / 历史 / 仿真 / 模式 / 例外
  POLICY_CENTER: '/system/policy-center',
} as const

// ============ System named endpoints ============
export const SystemEndpointRoutes = {
  USER_ME_PROFILE: '/system/user/me/profile',
  USER_ME_SWITCH_ROLE: '/system/user/me/role/switch',
  USER_ME_SWITCH_ROLE_MODE: '/system/user/me/roleMode/switch/{roleMode}',
  // 端级认证策略单条 / 启停（`{realm}` `{clientType}` 中间参数模板，与 OpenAPI paths 同源）
  AUTH_POLICY_ITEM: '/system/auth/policy/{realm}/{clientType}',
  AUTH_POLICY_STATUS: '/system/auth/policy/{realm}/{clientType}/status',
  // 当前用户的 MFA 因子总状态（totp / webauthn 两种因子的启用与绑定状态）
  USER_ME_MFA_STATUS: '/system/user/me/mfa-status',
  USER_LOCK: '/system/user/lock',
  USER_LOCK_UNLOCK: '/system/user/lock/unlock',
  // 偏好写入通道（controller 里曾是相对字面量 'preference'，前端只能硬编码）
  USER_LOCK_PREFERENCE: '/system/user/lock/preference',
  // 忘记锁屏密码兜底：复用 OPAQUE 登录交换、不签发正式 token（Q8 端点归属定案）
  USER_LOCK_VERIFY_START: '/system/user/lock/verify/start',
  USER_LOCK_VERIFY_FINISH: '/system/user/lock/verify/finish',
  // 管理员重置某用户的锁屏（Q6；真实路径带 /:userId，这里给前缀）
  USER_LOCK_RESET: '/system/user/lock/reset',
  USER_PREFERENCE: '/system/user/preference',
  USER_IDENTITY_STATUS: '/system/user/identity/status',
  USER_IDENTITY_CHECK: '/system/user/identity/check',
  USER_IDENTITY_BIND: '/system/user/identity/bind',
  USER_IDENTITY_UNBIND: '/system/user/identity/unbind',
  USER_IDENTITY_SEND_CODE: '/system/user/identity/send-code',
  USER_IDENTITY_VERIFY: '/system/user/identity/verify',
  // 当前用户已绑定的第三方 OAuth 身份（app / admin 双域自助；列表只回脱敏 provider，
  // 解绑走 account_critical 敏感守卫，不返回 providerId 原文）
  USER_IDENTITY_OAUTH_LIST: '/system/user/identity/oauth/list',
  USER_IDENTITY_OAUTH_UNBIND: '/system/user/identity/oauth/unbind',
  USER_DEVICE_LIST: '/system/user/device/list',
  USER_DEVICE_UPDATE_NAME: '/system/user/device/update-name',
  USER_DEVICE_FORCE_QUIT: '/system/user/device/force-quit',
  USER_DEVICE_LOCK: '/system/user/device/lock',
  USER_DEVICE_UNLOCK: '/system/user/device/unlock',
  USER_MFA_TOTP_GENERATE: '/system/user/mfa/totp/generate',
  USER_MFA_TOTP_VERIFY: '/system/user/mfa/totp/verify',
  USER_MFA_TOTP_BIND: '/system/user/mfa/totp/bind',
  USER_MFA_TOTP_UNBIND: '/system/user/mfa/totp/unbind',
  USER_MFA_TOTP_STATUS: '/system/user/mfa/totp/status',
  // 重新生成 TOTP 备用码（一次性展示；需 MFA_ENROLL 再认证 + 现有因子证明）
  USER_MFA_TOTP_REGENERATE_BACKUP_CODES: '/system/user/mfa/totp/backup-codes/regenerate',
  USER_MFA_WEBAUTHN_LIST: '/system/user/mfa/webauthn/list',
  USER_MFA_WEBAUTHN_UNBIND: '/system/user/mfa/webauthn/unbind',
  USER_MFA_WEBAUTHN_REGISTER_OPTIONS: '/system/user/mfa/webauthn/register/options',
  USER_MFA_WEBAUTHN_REGISTER_VERIFY: '/system/user/mfa/webauthn/register/verify',
  USER_MFA_WEBAUTHN_AUTHENTICATE_OPTIONS: '/system/user/mfa/webauthn/authenticate/options',
  USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY: '/system/user/mfa/webauthn/authenticate/verify',
  USER_LOCK_READ: '/system/user/lock/read',
  USER_PREFERENCE_READ: '/system/user/preference/read',
  USER_PREFERENCE_BASIC: '/system/user/preference/basic',
  USER_PREFERENCE_ACCESSIBILITY: '/system/user/preference/accessibility',
  USER_PREFERENCE_THEME: '/system/user/preference/theme',
  USER_PREFERENCE_LAYOUT: '/system/user/preference/layout',
  DEVICE_INITIAL: '/system/device/initial',
  // device 动作端点：`id` 是**中间路径参数**（server `@Get(':id/current-active-user')`），
  // 常量只能保留占位段（静态段不是完整路由的前缀）。占位语法与 OpenAPI paths 同源
  // （`{id}`，C9 /）：常量值因此可以**直接做 `ApiPath` 实参**，消费面用
  DEVICE_CURRENT_ACTIVE_USER: '/system/device/{id}/current-active-user',
  DEVICE_HISTORY_USERS: '/system/device/{id}/history-users',
  DEVICE_LOCK: '/system/device/{id}/lock',
  DEVICE_UNLOCK: '/system/device/{id}/unlock',
  DEVICE_BAN: '/system/device/{id}/ban',
  DEVICE_UNBAN: '/system/device/{id}/unban',
  // 操作日志的关联读（`id` 中间段，同上）
  LOG_OPERATE_SNAPSHOT: '/system/log/operate/{id}/snapshot',
  LOG_OPERATE_DEVICE: '/system/log/operate/{id}/device',
  MENU_TREE: '/system/menu/tree',
  DEPT_TREE: '/system/dept/tree',
  LANG_LIST_PUBLIC: '/system/lang/list/public',
  LOCALE_MESSAGE: '/system/locale/message',
  DICT_TYPE_S: '/system/dict/type/s',
  DELETED_RECOVER: '/system/deleted/recover',
  POLICY_CENTER_CATALOG: '/system/policy-center/catalog',
  POLICY_CENTER_EFFECTIVE: '/system/policy-center/effective',
  POLICY_CENTER_EXCEPTIONS: '/system/policy-center/exceptions',
  POLICY_CENTER_REVISIONS: '/system/policy-center/revisions',
  POLICY_CENTER_REVISION: '/system/policy-center/revisions/{id}',
  POLICY_CENTER_SIMULATE: '/system/policy-center/simulate',
  POLICY_CENTER_APP_SETTINGS: '/system/policy-center/app-settings',
  POLICY_CENTER_MODES: '/system/policy-center/modes',
  POLICY_CENTER_ROLLBACK: '/system/policy-center/rollback',
} as const

// ============ Application ============
export const AppRoutes = {
  SETTING_PUBLIC: '/app/setting/public',
  SETTING_PRIVATE: '/app/setting/private',
  SETTING_CACHE_REFRESH: '/app/setting/cache/refresh',
  KEY_CURRENT: '/app/key/current',
  DEPS: '/deps',
  MONITOR_SERVER_CPU: '/app/monitor/server/cpu',
  MONITOR_SERVER_MEM: '/app/monitor/server/mem',
  MONITOR_SERVER_OS: '/app/monitor/server/os',
  MONITOR_SERVER_SYS: '/app/monitor/server/sys',
  MONITOR_SERVER_DISK: '/app/monitor/server/disk',
  MONITOR_SERVER_BATTERY: '/app/monitor/server/battery',
  MONITOR_SERVER_TIME: '/app/monitor/server/time',
  MONITOR_SERVER_NETWORK: '/app/monitor/server/network',
  // 最小只读运维总览（Round12）：进程内指标白名单 + PG/Redis 探活 + 10s 缓存/单飞。
  // 复用 app:monitor:server:system 权限（零 seed）；只读、无查询参数。
  MONITOR_OPS_OVERVIEW: '/app/monitor/ops/overview',
  // 在线用户监控：心跳上报（匿名可达，带 AT 时关联用户）与管理员强制下线
  MONITOR_USER_STATE: '/app/monitor/user/state',
  MONITOR_USER_FORCE_QUIT: '/app/monitor/user/force-quit',
  // controller 前缀（@Controller('...')）—— 与 apps/server 的 AppRoot / AppSetting /
  // AppKey / AppLogger / AppHealth / AppDemo / AppError / AppMonitor* controller 一一对应
  ROOT: '/',
  SETTING: '/app/setting',
  KEY: '/app/key',
  LOGGER: '/app/logger',
  HEALTH: '/app/health',
  DEMO: '/app/demo',
  ERROR: '/app/error',
  MONITOR_SERVER: '/app/monitor/server',
  MONITOR_CACHE: '/app/monitor/cache',
  MONITOR_USER: '/app/monitor/user',
  MONITOR_OPS: '/app/monitor/ops',
} as const

// ============ Security ============
export const SecurityRoutes = {
  CAP_CHALLENGE: '/security/cap/challenge',
  CAP_REDEEM: '/security/cap/redeem',
  RSA_PUBLIC_KEY: '/security/rsa/public-key',
  // 请求签名握手 PoP：服务端签发一次性 challenge（新公钥 / 旧公钥各一份 RSA-OAEP 密文）
  SIGN_CHALLENGE: '/security/sign/challenge',
  SIGN_INITIAL: '/security/sign/initial',
  SIGN_AES_KEY: '/security/sign/aes-key',
  // R2-B 丢钥安全重置：已认证 + 设备绑定 + 高敏验证 → 清 RSA 公钥 / aesKey / sign ticket
  SIGN_RESET: '/security/sign/reset',
  // controller 前缀（@Controller('...')）
  CAP: '/security/cap',
  RSA: '/security/rsa',
  SENSITIVE: '/security/sensitive',
  // 敏感操作二次验证（40119 的放行入口）
  SENSITIVE_VERIFY: '/security/sensitive/verify',
  SIGN: '/security/sign',
} as const

// ============ Shared ============
export const SharedRoutes = {
  ALI_STS: '/shared/ali/sts',
  AREA_CHILDREN: '/shared/area/children',
  AREA_FEEDBACK: '/shared/area/feedback',
  // controller 前缀（@Controller('...')）
  ALI: '/shared/ali',
  AREA: '/shared/area',
} as const
