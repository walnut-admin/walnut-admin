import type { ValueOf } from 'easy-fns-ts'

export type IWalnutAdminConstAppResponseCode = ValueOf<typeof WalnutAdminConstAppResponseCode>

/**
 * 自定义错误码（遵循HTTP状态码语义）
 * 前三位对应HTTP状态码，后两位为细分类型
 */
export const WalnutAdminConstAppResponseCode = {
  // ========== 2xx Success ==========
  /** 成功 */
  SUCCESS: 20000,

  // ========== 4xx Client Errors ==========
  // ----- 400 Bad Request -----
  /** 请求参数错误 */
  BAD_REQUEST: 40000,

  /** 数据已存在 */
  BAD_REQUEST_DATA_EXISTS: 40001,
  /** 无效的资源ID */
  BAD_REQUEST_INVALID_ID: 40002,

  /**
   * 数据已过期（乐观锁版本不一致 / 并发写冲突）。
   * 与 40000 区分：客户端据此提示「配置已被他人修改，请刷新后重试」，
   * 而不是把它当普通参数错误。
   */
  BAD_REQUEST_DATA_STALE: 40003,

  /** RSA解密失败 */
  BAD_REQUEST_DECRYPT_FAILED: 40011,
  /** RSA公钥未找到 */
  BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND: 40012,

  // ----- 扫码 / 本机一键登录（login intent，QR 与 device 共用状态机）-----
  // 未知票据一律收敛到 40050 / 40060；只有持有匹配 DEVICE_ID（QR）或
  // verifier（device）的发起端才能看到 40051 / 40052 / 40061 的细分。
  /** QR 票据不存在 / 格式错 / 未知（不区分原因）：刷新二维码 */
  QR_TICKET_INVALID: 40050,
  /** QR 票据明确过期（仅绑定设备可见）：刷新二维码 */
  QR_TICKET_EXPIRED: 40051,
  /** QR 票据状态不允许（已消费 / 已拒绝 / 已取消）：重新发起 */
  QR_TICKET_STATE_CONFLICT: 40052,
  /** QR 票据已被其它确认端绑定：取消重来 */
  QR_TICKET_ALREADY_SCANNED: 40053,
  /** QR 确认端用户 / 设备 / 会话与绑定不一致：重新扫码 */
  QR_TICKET_SCANNER_MISMATCH: 40054,
  /** QR 兑换凭据无效 / 已用（独立 exchange code 场景）：重新扫码 */
  QR_EXCHANGE_INVALID: 40055,
  /** QR 兑换设备不是创建票据的 Web：不要在其他设备兑换 */
  QR_EXCHANGE_DEVICE_MISMATCH: 40056,
  /** QR 活跃票据或尝试次数超限：稍后重试 / 取消旧票 */
  QR_TICKET_LIMIT: 40057,
  /** device intent 不存在 / verifier 不匹配（统一，不区分原因）：重新发起 */
  DEVICE_INTENT_INVALID: 40060,
  /** device intent 明确过期：重新发起 */
  DEVICE_INTENT_EXPIRED: 40061,
  /** device intent 状态不允许 / 已被领取：重新发起 */
  DEVICE_INTENT_STATE_CONFLICT: 40062,
  /** device intent 已被其它桌面端绑定：换一台设备或在原设备完成 */
  DEVICE_INTENT_ALREADY_ATTACHED: 40063,
  /** 设备签名缺失 / 不匹配 / issuedAt 越窗：重新确认 */
  DEVICE_SIGNATURE_INVALID: 40064,
  /** 设备公钥未注册 / 已吊销 / 算法不支持：重新注册设备密钥 */
  DEVICE_KEY_INVALID: 40065,
  /** 同一设备已有 active key：走轮换 */
  DEVICE_KEY_CONFLICT: 40066,
  /** 40058 / 40059 预留不用：step-up 复用 40119，避免同一语义出现两个码 */

  /* 通用请求参数错误 */
  BAD_REQUEST_DATA_ERROR: 40099,
  /** 自定义错误码预留：40091-40099 */

  // ----- 401 Unauthorized -----
  /** 未认证（通用） */
  UNAUTHORIZED: 40100,
  /** 访问令牌过期 */
  UNAUTHORIZED_ACCESS_TOKEN_EXPIRED: 40101,
  /** 刷新令牌过期 */
  UNAUTHORIZED_REFRESH_TOKEN_EXPIRED: 40102,
  /** 用户名或密码错误 */
  UNAUTHORIZED_INVALID_CREDENTIALS: 40103,
  /** 账号被禁止登录 */
  UNAUTHORIZED_ACCOUNT_BANNED: 40104,
  /** 无访问权限 */
  UNAUTHORIZED_NO_PERMISSION: 40105,
  /** 无角色权限 */
  UNAUTHORIZED_NO_ROLE_PERMISSION: 40106,
  /** OAuth认证失败 */
  UNAUTHORIZED_OAUTH_FAILED: 40107,
  /** 系统已禁止注册 */
  UNAUTHORIZED_SIGNUP_BANNED: 40108,
  /** 检测到重复认证 */
  UNAUTHORIZED_DUPLICATE_AUTH: 40109,
  /** 登出失败 */
  UNAUTHORIZED_SIGNOUT_FAILED: 40110,
  /** 人机验证失败 */
  UNAUTHORIZED_BOT_VERIFY_FAILED: 40111,
  /** 签名无效 */
  UNAUTHORIZED_INVALID_SIGNATURE: 40112,
  /** 签名已过期 */
  UNAUTHORIZED_EXPIRED_SIGNATURE: 40113,
  /** 需要MFA验证 */
  UNAUTHORIZED_MFA_REQUIRED: 40114,
  /** MFA验证失败 */
  UNAUTHORIZED_MFA_VERIFY_FAILED: 40115,
  /** 需要人机交互 */
  UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED: 40116,
  /** 验证码已过期，需刷新 */
  UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED: 40117,
  /** 账号已被锁定 */
  UNAUTHORIZED_ACCOUNT_LOCKED: 40118,
  /** 敏感操作验证失败 */
  UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED: 40119,
  /**
   * 授权版本落后：角色变更 / 禁用 / 软删 / 改密 / 全端登出后，旧 AT 的 `av`
   * 与 Redis 当前版本不一致。与 40101「AT 过期」区分：客户端应强制刷新令牌。
   */
  UNAUTHORIZED_AUTHZ_VERSION_STALE: 40120,
  /**
   * token 的 realm/clientType 与会话记录 / RT 行 / 端点声明不一致。
   * 与 40101/40120 区分：客户端语义是「换正确的端重新登录」，不是刷新。
   */
  UNAUTHORIZED_CLIENT_MISMATCH: 40121,
  /** 当前登录入口 / 端点不允许该 clientType */
  UNAUTHORIZED_CLIENT_NOT_ALLOWED: 40122,
  /** 会话超过绝对期限：即使 RT 的滑动 TTL 仍有效也不能再续 */
  UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED: 40123,
  /** 旧 RT jti 在轮换后被重放：撤销该设备全部会话并告警 */
  UNAUTHORIZED_RT_REUSE_DETECTED: 40124,
  // ----- Sign v3（每会话 P-256 / ES256）-----
  // 行为分类不可合并：40125（升级/登记后重试）≠ 40126（只重签）≠ 40127（重登）≠ 40128（换 challenge 重试）≠ 40129（回退 v2）；v2 的 40112/40113 语义不变。
  // LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §4.6
  /**
   * 需要会话 P-256 签名 key（v3）：已认证 v2 但 `SIGN_V3_MODE=required`；v3 请求但会话
   * `sessionKeys` 缺省 / `none`；或缺少已认证 `sid`。客户端：`ensure()` 登记后重签 v3 重放一次
   * （不得降级 v2）；无法登记 / 仍失败则展示错误（required 下清会话重登）。
   */
  UNAUTHORIZED_SESSION_KEY_REQUIRED: 40125,
  /**
   * v3 验签失败：信封 / 版本头 / 旧头混用 / kid 未知或过期 / ECDSA 签名 / body / sid / UA /
   * nonce 重放等。客户端：同一 key 用新 timestamp + 新 nonce **只重签一次**；不换 key、
   * 不重取设备材料、不降级 v2、不清会话。
   */
  UNAUTHORIZED_SESSION_KEY_INVALID: 40126,
  /**
   * 会话 key 状态不允许：`state=revoked`、登记冲突（已有不同 active key）、非 fresh-login、
   * rotate 状态不允许等。客户端：终态清 key + 清会话回登录（不自动重试、不降级）。
   */
  UNAUTHORIZED_SESSION_KEY_REVOKED: 40127,
  /**
   * 登记 / 轮换的 challenge 或 PoP 材料无效：challenge 不存在 / 过期 / 已用 / 绑定不符；
   * kid 与 SPKI 不一致；alg 非 ES256；SPKI 非法；PoP 签名错误；rotate 旧钥 proof 缺失 / 错误。
   * 客户端：重新 challenge + 重签 PoP 重试一次；仍失败展示错误（不直接清会话）。
   */
  UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID: 40128,
  /**
   * 客户端发 v3 但服务端 `SIGN_V3_MODE=off`（含回滚后）；未知版本仍沿用既有 40112。
   * 仅 `SIGN_VERSION=auto` 时查 status 切 v2 重放一次（唯一 v3→v2 自动回退）；
   * `force=3` / required 下报错。
   */
  UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED: 40129,

  // ----- 微信小程序（app realm）-----
  /** 微信 code / 手机号 quick-verify code 无效、过期或已使用（含 errcode 40029 / 40163） */
  UNAUTHORIZED_WECHAT_CODE_INVALID: 40131,
  /** 微信拒绝（高风险 40226 / 风控拦截）：提示走客服/人工，不自动重试 */
  UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED: 40132,
  /** openid / 手机号绑定冲突：不自动合并，引导换绑或联系客服 */
  UNAUTHORIZED_WECHAT_BINDING_CONFLICT: 40133,
  /** 需要手机号验证（未绑定 openid / 缺 step-up） */
  UNAUTHORIZED_WECHAT_PHONE_REQUIRED: 40134,
  /** bindTicket 过期、已用或设备不符：重新走 /auth/wechat/login */
  UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID: 40135,
  /** 手机号属于 admin realm 用户：不做跨 realm 自动桥接 */
  UNAUTHORIZED_WECHAT_REALM_CONFLICT: 40136,

  // ----- app realm 登录（手机 / 邮箱 OTP、账号密码）-----
  /**
   * 登录标识（手机号 / 邮箱）属于另一个账号域（realm）。
   *
   * 触发点：OTP / 账号密码登录在**身份解析点**（自动注册之前）比较
   * 「用户行 realm × 入口声明 realm」，不一致即拒绝；发送端不泄露（恒 200 true），
   * 只有持有验证码 / 口令的人才会看到本码。与 40121（token/会话/端点不一致）区分：
   * 客户端动作是「去对应客户端登录或联系管理员」，不是刷新、也不是换端重登。
   */
  UNAUTHORIZED_IDENTITY_REALM_CONFLICT: 40137,
  /** 自定义错误码预留：40191-40199 */

  // ----- 403 Forbidden -----
  /** 禁止访问（通用） */
  FORBIDDEN: 40300,
  /** 自定义错误码预留：40391-40399 */

  // ----- 404 Not Found -----
  /** 资源未找到（通用） */
  NOT_FOUND: 40400,
  /** 数据未找到 */
  NOT_FOUND_DATA_NOT_FOUND: 40401,
  /** 路由未找到 */
  NOT_FOUND_ROUTE_NOT_FOUND: 40402,
  /** 自定义错误码预留：40491-40499 */

  // ----- 406 Not Acceptable -----
  /** 请求不可接受（通用） */
  NOT_ACCEPTABLE: 40600,
  /** 操作系统不支持 */
  NOT_ACCEPTABLE_OS_UNSUPPORTED: 40601,
  /** 浏览器不支持 */
  NOT_ACCEPTABLE_BROWSER_UNSUPPORTED: 40602,
  /** IP地址被拒绝 */
  NOT_ACCEPTABLE_IP_BLOCKED: 40603,
  /** User-Agent不支持 */
  NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED: 40604,
  /** 设备不支持 */
  NOT_ACCEPTABLE_DEVICE_UNSUPPORTED: 40605,
  /** 设备已锁定 */
  NOT_ACCEPTABLE_DEVICE_LOCKED: 40606,
  /** 设备已禁用 */
  NOT_ACCEPTABLE_DEVICE_BANNED: 40607,
  /** 检测到机器人 */
  NOT_ACCEPTABLE_BOT_DETECTED: 40608,
  /** 检测到可疑请求 */
  NOT_ACCEPTABLE_SUSPICIOUS_REQUEST: 40609,
  /** 路径被拒绝 */
  NOT_ACCEPTABLE_BLACK_LIST_PATH_DETECTED: 40610,
  /** 风险等级过高 */
  NOT_ACCEPTABLE_RISK_TOO_HIGH: 40666,
  /** 风控不可用（无法完成风险评估，敏感端点 fail-close 拒绝） */
  NOT_ACCEPTABLE_RISK_UNAVAILABLE: 40667,
  /** 自定义错误码预留：40691-40699 */

  // ----- 408 Request Timeout -----
  // TODO not used yet
  /** 请求超时 */
  REQUEST_TIMEOUT: 40800,
  /** 自定义错误码预留：40891-40899 */

  // ----- 429 Too Many Requests -----
  // TODO not used yet
  /** 请求过于频繁 */
  TOO_MANY_REQUESTS: 42900,
  // TODO not used yet
  /** 接口限流 */
  TOO_MANY_REQUESTS_RATE_LIMITED: 42901,
  /** 自定义错误码预留：42991-42999 */

  // ========== 5xx Server Errors ==========
  // ----- 500 Internal Server Error -----
  /** 服务器内部错误（通用） */
  INTERNAL_SERVER_ERROR: 50000,
  /** 数据库错误 */
  INTERNAL_SERVER_ERROR_DATABASE: 50001,
  // TODO not used yet
  /** 缓存错误 */
  INTERNAL_SERVER_ERROR_CACHE: 50002,
  // TODO not used yet
  /** 消息队列错误 */
  INTERNAL_SERVER_ERROR_MQ: 50003,
  /** 自定义错误码预留：50091-50099 */

  // ----- 503 Service Unavailable -----
  /** 服务不可用（通用） */
  SERVICE_UNAVAILABLE: 50300,
  /** 接口不可用 */
  SERVICE_UNAVAILABLE_ENDPOINT_DOWN: 50301,
  /** 依赖服务不可用 */
  SERVICE_UNAVAILABLE_DEPENDENCY_DOWN: 50302,
  // TODO not used yet
  /** 维护中 */
  SERVICE_UNAVAILABLE_MAINTENANCE: 50303,
  /** 自定义错误码预留：50391-50399 */

  // ----- 504 Gateway Timeout -----
  // TODO not used yet
  /** 网关超时 */
  GATEWAY_TIMEOUT: 50400,
  /** 自定义错误码预留：50491-50499 */

  // ----- 505 HTTP Version Not Supported -----
  // TODO not used yet
  /** HTTP版本不支持 */
  HTTP_VERSION_NOT_SUPPORTED: 50500,
  /** 自定义错误码预留：50591-50599 */
} as const
