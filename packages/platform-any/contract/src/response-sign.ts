/**
 * 高价值响应签名（`X-Response-Sign`）共享契约：响应头名 + 服务端/客户端共用白名单。
 *
 * 协议：`v2.<kid>.<hmac>` = HMAC-SHA256(kResp, `resp-v2\n<len>:<nonce>\n<len>:<status>\n<len>:<bodySha256Hex>\n`)；
 * `kResp = HKDF-SHA256(SHA256(base64decode(sessionKey)), aesKey, "walnut-reqsign-v2:resp:"+epoch)`；只签 v2 dual-factor 成功 JSON。
 * 白名单同时服务两端：服务端据此签发；客户端据此在缺头时 fail-closed（带头端点始终验签）。
 * 因此只收录必然走 v2 dual-factor 的受保护端点（不收录 sign-free 握手 / CAP / RSA 公钥 / 登录 / 刷新 / 偏好读）；
 * 服务端额外路径用 `RESPONSE_SIGN_EXTRA_PATHS` 追加，客户端对带头响应始终验签，无需同步扩展。
 * LINK: apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md
 */

export const ResponseHeaders = {
  RESPONSE_SIGN: 'X-Response-Sign',
} as const

/** 响应签名协议版本（信封前缀）。 */
export const RESPONSE_SIGN_VERSION = 'v2'

/** 响应签名 `raw` 的域分隔前缀（与 sign-v2 对齐）。 */
export const RESPONSE_SIGN_RAW_PREFIX = 'resp-v2'

/** 响应密钥 HKDF info 前缀：`walnut-reqsign-v2:resp:<epoch>`。 */
export const RESPONSE_SIGN_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:resp:'

export interface ResponseSignWhitelistRule {
  /** 规则 id（日志 / 测试 / 评审用）。 */
  readonly id: string
  /** 业务路径正则（已去掉 `/w/v1` 前缀与 query）。 */
  readonly pattern: RegExp
  /** 限定方法（大写）；缺省 = 任意方法。 */
  readonly methods?: readonly string[]
  /** 为什么属于高价值响应。 */
  readonly note: string
}

/**
 * 高价值响应白名单。评审 + 测试钉表；新增 / 删除都要改这里并补测试。
 * 不收录：`/security/sign/*`（sign-free 握手）、`/security/cap/*`（@FreeResponse）、
 * `/security/rsa/public-key`（sign-free）、`/auth/refresh|signout`（sign-free / 生命周期）、
 * `/auth/permissions`、`/system/user/preference/*`（存在 sign-free 读）、普通业务查询。
 */
export const RESPONSE_SIGN_WHITELIST: readonly ResponseSignWhitelistRule[] = [
  {
    id: 'security-sensitive',
    pattern: /^\/security\/sensitive(?:\/|$)/,
    note: '敏感操作二次验证（/security/sensitive/check|verify）',
  },
  {
    id: 'auth-keys',
    pattern: /^\/auth\/keys$/,
    note: 'vendor secret keys（B 字段 RSA 信封加密响应）',
  },
  {
    id: 'shared-ali-sts',
    pattern: /^\/shared\/ali\/sts$/,
    note: 'Ali OSS STS 临时凭据（accessKeyId/Secret/stsToken 字段加密响应）',
  },
  {
    id: 'password-admin',
    pattern: /^\/auth\/opaque\/admin\/password\/(?:update|clear)(?:\/|$)/,
    note: 'admin 口令更新 / 清除（OPAQUE 两段式）',
  },
  {
    id: 'password-user',
    pattern: /^\/auth\/opaque\/user\/(?:register|change-password|reauth)(?:\/|$)/,
    note: '用户补挂口令 / 改密 / 敏感操作再认证（匿名 forget 流不在此）',
  },
  {
    id: 'device-key',
    pattern: /^\/auth\/device\/key(?:\/|$)/,
    note: '设备密钥登记 / 轮换 / 吊销',
  },
  {
    id: 'sessions',
    pattern: /^\/auth\/sessions(?:\/|$)/,
    note: '会话列表 / 单会话踢出 / 全端登出',
  },
  {
    id: 'mfa',
    pattern: /^\/system\/user\/mfa(?:\/|$)/,
    note: 'MFA（TOTP / WebAuthn）绑定、解绑、验证、备用码 / 状态',
  },
  {
    id: 'identity',
    pattern: /^\/system\/user\/identity(?:\/|$)/,
    note: '身份绑定 / 解绑 / 换绑（含 OAuth 解绑）',
  },
  {
    id: 'user-device',
    pattern: /^\/system\/user\/device(?:\/|$)/,
    note: '当前用户设备列表 / 改名 / 强退 / 锁定 / 解锁',
  },
  {
    id: 'user-lock',
    pattern: /^\/system\/user\/lock(?:\/|$)/,
    note: '锁屏口令设置 / 解锁 / 偏好 / 重置 / 校验',
  },
  {
    id: 'device-admin',
    pattern: /^\/system\/device\/[^/]+\/(?:lock|unlock|ban|unban)$/,
    note: '管理员设备锁定 / 解锁 / 封禁 / 解封',
  },
  {
    id: 'role-switch',
    // 路径已被 normalizeResponseSignPath 转小写，正则也必须是全小写。
    pattern: /^\/system\/user\/me\/(?:role|rolemode)\/switch(?:\/|$)/,
    note: '当前用户角色 / 角色模式切换',
  },
  {
    id: 'policy-center',
    pattern: /^\/system\/policy-center(?:\/|$)/,
    note: '策略中心（认证策略 / 模式 / 回滚 / 例外 / app-settings）',
  },
  {
    id: 'auth-policy',
    pattern: /^\/system\/auth\/policy(?:\/|$)/,
    note: '端级认证策略管理面（读 / 写 / 启停）',
  },
  {
    id: 'admin-user-write',
    // `/list` 等是 POST 查询入口，不是管理写；不得只因方法为 POST 就纳入响应签名。
    pattern: /^\/system\/user(?:\/(?!(?:list|export|import|template)$)[^/]+)?$/,
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    note: '后台用户管理写（创建 / 更新 / 删除 / 重置类）',
  },
  {
    id: 'admin-role-write',
    pattern: /^\/system\/role(?:\/(?!(?:list|export|import|template)$)[^/]+)?$/,
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    note: '后台角色管理写（创建 / 更新 / 删除 / 权限分配）',
  },
]

/**
 * 归一化业务路径：去 query、去尾斜杠（根路径保留 `/`）、转小写。
 * Express 路由默认大小写不敏感、忽略尾斜杠；不转小写会让 `/AUTH/KEYS` 等同一 handler
 * 绕过共享响应签名白名单（服务端不签/客户端不要求）。
 */
export function normalizeResponseSignPath(path: string): string {
  const noQuery = path.split('?')[0] ?? ''
  const trimmed = noQuery.replace(/\/+$/, '')
  return (trimmed === '' ? '/' : trimmed).toLowerCase()
}

/**
 * 该请求是否命中共享响应签名白名单。
 * @param method HTTP 方法（大小写不敏感；缺省按 GET）
 * @param businessPath 业务路径（已剥离 `/w/v1` API 前缀；带前缀时应先 `stripApiPrefix`）
 */
export function isResponseSignRequired(method: string | undefined, businessPath: string): boolean {
  const normalized = normalizeResponseSignPath(businessPath)
  const verb = (method ?? 'GET').toUpperCase()
  return RESPONSE_SIGN_WHITELIST.some(
    (rule) =>
      rule.pattern.test(normalized) && (rule.methods === undefined || rule.methods.includes(verb)),
  )
}

/** 白名单命中的规则 id（测试 / 日志；未命中返回 undefined）。 */
export function findResponseSignRule(
  method: string | undefined,
  businessPath: string,
): ResponseSignWhitelistRule | undefined {
  const normalized = normalizeResponseSignPath(businessPath)
  const verb = (method ?? 'GET').toUpperCase()
  return RESPONSE_SIGN_WHITELIST.find(
    (rule) =>
      rule.pattern.test(normalized) && (rule.methods === undefined || rule.methods.includes(verb)),
  )
}
