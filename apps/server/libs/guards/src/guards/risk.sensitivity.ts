import type { IWalnutAdminConstAppHTTPMethods } from '@walnut/contract/http'
import { AuthRoutes, SecurityRoutes } from '@walnut/contract'

/**
 * 风控降级分级 —— **端点敏感度清单的唯一真源**。旧行为：风控未知异常 / 拿不到 deviceId 都 `return true` 且不写 `request.risk`，
 * 叠加 cap.guard 的 undefined 放行 = 风控一挂机器人防护完全不执行（不是降级拦截）。
 * 口径：按端点敏感度分级，不做全局 fail-close（没有风控 SLA，全关等于全站单点）。
 * - fail-close：风控不可用 / 无 deviceId ⇒ 40667，覆盖凭据面（登录、注册、重置密码、
 * OTP/MFA 校验、签发与刷新凭据、`security/sign/*` 握手）；
 * - fail-open：放行，但把 `meta.riskDegraded` 写进响应壳；清单外默认 fail-open。
 * `/auth/**` 与 `/security/**` 必须全量登记：漏登记会静默回退 fail-open，
 * `risk.sensitivity.spec.ts` 扫描对账强制新增端点显式归类。path 用 openapi 形态。
 */

/** 端点的风控降级策略 */
export type WalnutAdminRiskSensitivity = 'fail-close' | 'fail-open'

/**
 * 降级原因（写进 `request.riskDegraded` → 响应壳 `meta.riskDegraded`）。
 * 值集上收 `@walnut/contract/security`（跨端可观测协议），本文件只 re-export。
 */
export type { IWalnutAdminConstRiskDegradedReason as WalnutAdminRiskDegradedReason } from '@walnut/contract/security'

export interface IWalnutAdminRiskRouteSensitivity {
  /**
   * HTTP 谓词（大写）。Nest 的 `@Sse` 是 GET 语义的长连接，按 GET 登记。
   * 显式取 contract 方法集的业务子集：OPTIONS / HEAD 不登记端点敏感度。
   */
  method: Extract<IWalnutAdminConstAppHTTPMethods, 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>
  /** openapi.json 形态的路径（无全局前缀；`:name` 为路径参数段） */
  path: string
  sensitivity: WalnutAdminRiskSensitivity
  /** 归类理由 —— 评审时唯一需要读的字段 */
  reason: string
}

/**
 * 必须显式归类的路由家族（前缀）。清单外的前缀默认 fail-open，不需要登记。
 * 判据：这里收的是「凭据生态」的全部入口 —— 登录链 / 凭据签发 / 握手 / 加密材料。
 */
export const WALNUT_ADMIN_RISK_SENSITIVITY_FAMILIES = [AuthRoutes.BASE, '/security'] as const

/** fail-close 条目的通用理由前缀（表里逐条写更细的原因） */
export const WALNUT_ADMIN_RISK_CREDENTIAL_FACE =
  '凭据面：风控不可用时拒绝执行，避免机器人防护整体缺席'

export const WALNUT_ADMIN_RISK_ROUTE_SENSITIVITY: readonly IWalnutAdminRiskRouteSensitivity[] = [
  // ─── /auth ────────────────────────────────────────────────────────────────
  {
    method: 'GET',
    // 注意：这不是 auth controller 的路由 —— `AppController` 挂在根路径，
    // `@Get(AuthRoutes.BASE)` 让它的「已认证问候语」演示端点正好落在 `/auth`。
    // 扫描对账会把它算进 `/auth` 家族（判据是路径前缀），所以必须显式归类。
    path: AuthRoutes.BASE,
    sensitivity: 'fail-open',
    reason: '根 controller 的已认证问候语演示端点，路径恰好是 /auth；不签发也不校验凭据',
  },
  {
    method: 'POST',
    path: AuthRoutes.REFRESH,
    sensitivity: 'fail-close',
    reason: '刷新凭据：用 RT 换新 AT/RT，风控缺席等于无限续期',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_LOGIN_START,
    sensitivity: 'fail-close',
    reason: '登录链起点（OPAQUE login/start）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_LOGIN_FINISH,
    sensitivity: 'fail-close',
    reason: '登录链收口（OPAQUE login/finish）：签发 AT + RT',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_LOGIN_CLIENT_ERROR,
    sensitivity: 'fail-open',
    reason: '只写 auth 日志、恒抛 40103，不签发也不校验凭据',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_LOGIN_START,
    sensitivity: 'fail-close',
    reason: '统一 OPAQUE 登录链起点（admin + app 双域）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_LOGIN_FINISH,
    sensitivity: 'fail-close',
    reason: '统一 OPAQUE 登录收口（admin + app 双域）：签发 AT + RT',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR,
    sensitivity: 'fail-open',
    reason: '统一 OPAQUE 客户端错误上报：只写 auth 日志、恒抛 40103',
  },
  {
    method: 'GET',
    path: AuthRoutes.OPAQUE_USER_STATUS,
    sensitivity: 'fail-open',
    reason: '已认证读本人口令身份状态（set/usable/resetRequired）：不签发也不校验凭据',
  },
  {
    method: 'POST',
    path: AuthRoutes.PASSWORD_STRENGTH_CHECK,
    sensitivity: 'fail-open',
    reason: '口令强度 k-anonymity 查询：只读公开语料，无凭据/用户状态、不写库',
  },
  {
    method: 'POST',
    path: `${AuthRoutes.OPAQUE_USER}/register/start`,
    sensitivity: 'fail-close',
    reason: '注册（补挂口令）第一腿：产生口令材料',
  },
  {
    method: 'POST',
    path: `${AuthRoutes.OPAQUE_USER}/register/finish`,
    sensitivity: 'fail-close',
    reason: '注册（补挂口令）收口：写入口令身份',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_START,
    sensitivity: 'fail-close',
    reason: '重置口令第一腿',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_FINISH,
    sensitivity: 'fail-close',
    reason: '重置口令收口：换掉口令并踢下线',
  },
  // 敏感口令操作的再认证 —— 证明与票据发放都必须 fail-close
  // （start/finish 校验旧口令；OTP 的 send 有独立 throttle，verify 才是证明核）。
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_REAUTH_START,
    sensitivity: 'fail-close',
    reason: '再认证第一腿：校验当前登录口令（口令面，风控缺席即拒绝）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_REAUTH_FINISH,
    sensitivity: 'fail-close',
    reason: '再认证收口：验证旧口令并发放一次性 ticket',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_REAUTH_OTP_SEND,
    sensitivity: 'fail-open',
    reason: '再认证发码：不校验凭据，有独立 OTP throttle 兜底',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_REAUTH_OTP_VERIFY,
    sensitivity: 'fail-close',
    reason: '再认证 OTP 验证：证明核，成功后发放一次性 ticket',
  },
  // 忘记口令（匿名）—— send 只发码；start/finish 才产生/写入口令材料。
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_SEND,
    sensitivity: 'fail-open',
    reason: '忘记口令发码：不校验凭据，有独立 OTP throttle 兜底',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_START,
    sensitivity: 'fail-close',
    reason: '忘记口令第一腿：验码并生成 OPAQUE 注册材料（凭据面）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_FINISH,
    sensitivity: 'fail-close',
    reason: '忘记口令收口：写入口令身份并全端下线',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_ADMIN_PASSWORD_UPDATE_START,
    sensitivity: 'fail-close',
    reason: '管理员重置口令第一腿（改的是别人的凭据）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_ADMIN_PASSWORD_UPDATE_FINISH,
    sensitivity: 'fail-close',
    reason: '管理员重置口令收口',
  },
  {
    method: 'POST',
    path: AuthRoutes.OPAQUE_ADMIN_PASSWORD_CLEAR,
    sensitivity: 'fail-close',
    reason: '清空口令（等于把账号口令面归零）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OTP_VERIFY,
    sensitivity: 'fail-close',
    reason: 'OTP 校验：成功后签发 AT + RT',
  },
  {
    method: 'POST',
    path: AuthRoutes.MFA_VERIFY,
    sensitivity: 'fail-close',
    reason: 'MFA 校验：第二因子过了才签发 AT',
  },
  {
    method: 'POST',
    path: AuthRoutes.GOOGLE,
    sensitivity: 'fail-close',
    reason: 'Google 登录：校验 idToken 后签发凭据',
  },
  {
    method: 'GET',
    path: `${AuthRoutes.OAUTH_GITHUB}/callback`,
    sensitivity: 'fail-close',
    reason: 'OAuth 回调：换 code 后签发 AT（投递走同 controller 的 SSE 通道）',
  },
  {
    method: 'GET',
    path: `${AuthRoutes.OAUTH_GITEE}/callback`,
    sensitivity: 'fail-close',
    reason: 'OAuth 回调：换 code 后签发 AT',
  },
  {
    method: 'GET',
    path: `${AuthRoutes.OAUTH_GITHUB}/url`,
    sensitivity: 'fail-open',
    reason: '只拼授权 URL（state 服务端签名且绑定本设备），不签发凭据',
  },
  {
    method: 'GET',
    path: `${AuthRoutes.OAUTH_GITEE}/url`,
    sensitivity: 'fail-open',
    reason: '同上（gitee）',
  },
  {
    method: 'GET',
    path: `${AuthRoutes.OAUTH_GITHUB}/sse/:fp`,
    sensitivity: 'fail-open',
    reason: '登录结果投递通道：凭据由 callback 签发，本端点只转发（callback 已 fail-close）',
  },
  {
    method: 'GET',
    path: `${AuthRoutes.OAUTH_GITEE}/sse/:fp`,
    sensitivity: 'fail-open',
    reason: '同上（gitee）',
  },
  {
    method: 'POST',
    path: AuthRoutes.SIGNOUT,
    sensitivity: 'fail-open',
    reason: '登出：风控挂掉时**必须**还能登出（fail-close 会把用户锁在登录态里）',
  },
  {
    method: 'GET',
    path: AuthRoutes.PERMISSIONS,
    sensitivity: 'fail-open',
    reason: '已认证读权限菜单，不签发也不校验凭据',
  },
  {
    method: 'GET',
    path: AuthRoutes.KEYS,
    sensitivity: 'fail-open',
    reason: '已认证取会话密钥材料（需要 AT），不签发凭据',
  },
  {
    method: 'GET',
    path: AuthRoutes.SESSIONS,
    sensitivity: 'fail-open',
    reason: '已认证读本人会话列表，不签发也不校验凭据',
  },
  {
    method: 'DELETE',
    path: `${AuthRoutes.SESSIONS}/:sid`,
    sensitivity: 'fail-open',
    reason: '已认证踢掉本人会话（撤销方向）：风控挂掉时必须仍能自救下线',
  },
  {
    method: 'POST',
    path: AuthRoutes.SESSIONS_REVOKE_ALL,
    sensitivity: 'fail-open',
    reason: '全端登出（撤销方向）：风控挂掉时必须仍能自救下线',
  },
  {
    method: 'GET',
    path: AuthRoutes.MFA_STATUS,
    sensitivity: 'fail-open',
    reason: '读 MFA 方式/状态（登录页展示用）；校验在 mfa/verify（那条已 fail-close）',
  },
  {
    method: 'POST',
    path: AuthRoutes.OTP_SEND,
    sensitivity: 'fail-open',
    reason:
      '发码不是「校验」，且有独立 throttle 兜底 —— 建议改 fail-close，见报告「需要 Lead 拍板」',
  },
  {
    method: 'GET',
    path: AuthRoutes.APP_CAPABILITIES,
    sensitivity: 'fail-open',
    reason: 'app realm 登录页能力探测：只读开关 / 凭据存在性（布尔），不校验也不签发凭据',
  },
  {
    method: 'GET',
    path: AuthRoutes.CAPABILITIES,
    sensitivity: 'fail-open',
    reason:
      '统一登录能力探测：只读载体能力 / 通道可用性 / 注册策略摘要（布尔与枚举），不校验也不签发凭据',
  },
  // ─── 小程序微信（Batch A）──────────────────────────────────────────────────
  {
    method: 'POST',
    path: AuthRoutes.WECHAT_LOGIN,
    sensitivity: 'fail-close',
    reason: '微信登录：code2Session 后对已绑定 openid 签发 AT/RT/signKey',
  },
  {
    method: 'POST',
    path: AuthRoutes.WECHAT_PHONE,
    sensitivity: 'fail-close',
    reason: '手机号 quick-verify 登录/首绑：验手机号后签发 AT/RT/signKey（可建号）',
  },
  {
    method: 'POST',
    path: AuthRoutes.WECHAT_BIND,
    sensitivity: 'fail-close',
    reason: '绑定微信 openid（step-up 手机号）：改变登录身份面',
  },
  {
    method: 'POST',
    path: AuthRoutes.WECHAT_UNBIND,
    sensitivity: 'fail-close',
    reason: '解绑微信并撤销全部会话：移除登录方式；自救下线仍走 fail-open 的 /auth/signout',
  },
  {
    method: 'POST',
    path: AuthRoutes.WECHAT_PHONE_CHANGE,
    sensitivity: 'fail-close',
    reason: '换绑主凭证手机号：更新 login identity 并全端下线',
  },
  {
    method: 'GET',
    path: AuthRoutes.WECHAT_STATUS,
    sensitivity: 'fail-open',
    reason:
      '已认证读本人微信绑定状态（掩码）；不签发也不校验凭据 —— 与 GET /auth/mfa/status 同口径',
  },

  // ─── 扫码登录（QR，Q1）────────────────────────────────────────────────────
  {
    method: 'POST',
    path: AuthRoutes.QR_TICKET,
    sensitivity: 'fail-close',
    reason: '扫码登录票创建：登录链起点，风控缺席时不给匿名端开新票',
  },
  {
    method: 'POST',
    path: AuthRoutes.QR_STATUS,
    sensitivity: 'fail-open',
    reason: '发起端轮询票状态：只读 state/version/掩码账号，不签发也不校验凭据',
  },
  {
    method: 'POST',
    path: AuthRoutes.QR_SCAN,
    sensitivity: 'fail-close',
    reason: '确认端扫码绑定：把已登录管理员会话绑定到待确认票，属凭据面',
  },
  {
    method: 'POST',
    path: AuthRoutes.QR_CONFIRM,
    sensitivity: 'fail-close',
    reason: '确认端批准 / 拒绝：决定是否允许发起端兑换会话，风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: AuthRoutes.QR_CANCEL,
    sensitivity: 'fail-open',
    reason: '发起端取消自己的票（撤销方向）：风控挂掉时必须仍能自救取消',
  },
  {
    method: 'POST',
    path: AuthRoutes.QR_EXCHANGE,
    sensitivity: 'fail-close',
    reason: '兑换已批准票并签发 AT/RT：登录链收口',
  },

  // ─── 本机桌面端一键登录（device intent）──────────────────────────────────
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT,
    sensitivity: 'fail-close',
    reason: '桌面一键登录 intent 创建：登录链起点，风控缺席时不给匿名端开新票',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_STATUS,
    sensitivity: 'fail-open',
    reason: '发起端轮询 intent 状态：只读 state/version/时间，不签发也不校验凭据',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_SUMMARY,
    sensitivity: 'fail-open',
    reason:
      '桌面主进程只读服务端签名摘要：无 cookie / 无 token / 无凭据，签名域与 challenge 自校验',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_DETAIL,
    sensitivity: 'fail-open',
    reason: '确认端只读 intent 展示信息（站点 / 浏览器 / 短码）：不签发也不校验凭据',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_ATTACH,
    sensitivity: 'fail-close',
    reason: '确认端绑定已登录桌面会话到待确认 intent：属凭据面，风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_APPROVE,
    sensitivity: 'fail-close',
    reason: '确认端设备签名批准：决定是否允许发起端领取会话，风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_DENY,
    sensitivity: 'fail-close',
    reason: '确认端设备签名拒绝：与批准同一签名载荷与绑定强度，按凭据面处理',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_INTENT_CLAIM,
    sensitivity: 'fail-close',
    reason: '领取已批准 intent 并签发 AT/RT：登录链收口',
  },

  // ─── 桌面设备密钥 ─────────────────────────────────────────────────────────
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_KEY,
    sensitivity: 'fail-close',
    reason: '设备公钥注册：登记新的验签身份，属凭据面，风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_KEY_ROTATE,
    sensitivity: 'fail-close',
    reason: '设备密钥轮换：替换现役验签身份，属凭据面，风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: AuthRoutes.DEVICE_KEY_REVOKE,
    sensitivity: 'fail-open',
    reason: '设备密钥吊销：纯撤销方向，风控挂掉时必须仍能自救吊销',
  },
  {
    method: 'GET',
    path: AuthRoutes.DEVICE_KEY_LIST,
    sensitivity: 'fail-open',
    reason: '只读当前设备自己的密钥元数据：不签发也不校验凭据',
  },

  // ─── 会话 P-256 密钥（Sign v3）─────────────────────────────────────────────
  // 与 /security/sign/* 同一凭据生命周期口径：挑战 / 登记 / 轮换 fail-close；
  // 只读状态与纯撤销（DELETE）fail-open（风控挂掉时仍可读状态 / 自救吊销）。
  {
    method: 'POST',
    path: AuthRoutes.SESSION_KEY_CHALLENGE,
    sensitivity: 'fail-close',
    reason:
      '会话 P-256 密钥登记 / 轮换的一次性 PoP 挑战：密钥生命周期起点，风控缺席即拒绝（对齐 /security/sign/challenge）',
  },
  {
    method: 'POST',
    path: AuthRoutes.SESSION_KEY_REGISTER,
    sensitivity: 'fail-close',
    reason:
      '登记本会话 P-256 公钥（fresh-login + PoP）：新增 v3 请求验签身份，属凭据面，风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: AuthRoutes.SESSION_KEY_ROTATE,
    sensitivity: 'fail-close',
    reason:
      '轮换本会话 P-256 验签密钥（新钥 PoP + 旧钥 proof）：替换现役验签身份，属凭据面，风控缺席即拒绝',
  },
  {
    method: 'DELETE',
    path: AuthRoutes.SESSION_KEY,
    sensitivity: 'fail-open',
    reason:
      '撤销本会话 P-256 密钥：纯撤销方向，风控挂掉时必须仍能自救吊销（对齐设备密钥 / 会话撤销）',
  },
  {
    method: 'GET',
    path: AuthRoutes.SESSION_KEY_STATUS,
    sensitivity: 'fail-open',
    reason: '已认证读本会话 P-256 密钥状态 / 登记预检（SignFree + MFAFree）：不签发也不校验凭据',
  },

  // ─── /security ────────────────────────────────────────────────────────────
  {
    method: 'POST',
    path: SecurityRoutes.SIGN_CHALLENGE,
    sensitivity: 'fail-close',
    reason: '请求签名握手 R2 PoP：签发一次性挑战（新公钥 / 旧公钥 RSA-OAEP 密文），风控缺席即拒绝',
  },
  {
    method: 'POST',
    path: SecurityRoutes.SIGN_INITIAL,
    sensitivity: 'fail-close',
    reason: '请求签名握手：登记客户端 RSA 公钥（Lead 明示 security/sign/* 一律 fail-close）',
  },
  {
    method: 'POST',
    path: SecurityRoutes.SIGN_AES_KEY,
    sensitivity: 'fail-close',
    reason: '请求签名握手：下发被客户端公钥加密的 aesKey（签名体系的地基）',
  },
  {
    method: 'POST',
    path: SecurityRoutes.SIGN_RESET,
    sensitivity: 'fail-close',
    reason:
      'R2-B 丢钥安全重置：清设备 RSA 公钥 / aesKey / sign ticket（凭据生命周期写操作，风控缺席即拒绝）',
  },
  {
    method: 'POST',
    path: SecurityRoutes.CAP_CHALLENGE,
    sensitivity: 'fail-open',
    reason: '人机验证的解法入口：风控挂掉时更需要它可用（fail-close 会让挑战无法发起）',
  },
  {
    method: 'POST',
    path: SecurityRoutes.CAP_REDEEM,
    sensitivity: 'fail-open',
    reason: '同上（提交解）',
  },
  {
    method: 'GET',
    path: SecurityRoutes.RSA_PUBLIC_KEY,
    sensitivity: 'fail-open',
    reason: '公钥读取（公开材料），握手第一步',
  },
  {
    method: 'GET',
    path: `${SecurityRoutes.SENSITIVE}/check`,
    sensitivity: 'fail-open',
    reason: '敏感操作验证状态查询（读），不校验第二因子',
  },
  {
    method: 'POST',
    path: `${SecurityRoutes.SENSITIVE}/verify`,
    sensitivity: 'fail-open',
    reason:
      '敏感操作第二因子增强（已认证用户），不在 Lead 明示的凭据链里 —— 候选改 fail-close，见报告',
  },
]

/** 全局前缀（`/<APP_API_PREFIX>/v<APP_API_VERSION>`）—— 运行期 request.path 带它，表里不带 */
// 懒惰量词：多段前缀（`api/w/v1`）要能剥，但不能把业务段里的 `/v2` 也当版本前缀
// （`/w/v1/system/x/v2` 只剥 `/w/v1`）。
const VERSIONED_PREFIX = /^(?:\/[^/]+)*?\/v\d+(?=\/|$)/

/**
 * 去掉 URI versioning 的全局前缀：`/w/v1/auth/refresh` → `/auth/refresh`；
 * `/v1/auth/refresh` → `/auth/refresh`；无前缀原样返回。
 * 前缀来自 env（APP_API_PREFIX / APP_API_VERSION，main.ts 的 enableVersioning），不硬编码 ——
 * 部署把前缀写成 `api/w` 也不影响匹配。
 */
export function stripWalnutAdminApiVersionPrefix(path: string): string {
  const matched = VERSIONED_PREFIX.exec(path)

  if (matched === null) {
    return path
  }

  const stripped = path.slice(matched[0].length)

  return stripped === '' ? '/' : stripped
}

/** 路径段拆分；根 `/` 是空段集 */
function pathSegments(path: string): string[] {
  return path === '/' ? [] : path.split('/').filter(Boolean)
}

/** 带参路由 pattern 与具体路径是否匹配（`:name` / `:name(regex)` 都按单段通配） */
function matchesRoutePattern(concrete: string, pattern: string): boolean {
  const concreteSegments = pathSegments(concrete)
  const patternSegments = pathSegments(pattern)

  if (concreteSegments.length !== patternSegments.length) {
    return false
  }

  return patternSegments.every((segment, index) =>
    segment.startsWith(':') ? concreteSegments[index] !== '' : segment === concreteSegments[index],
  )
}

/**
 * 解析一条请求的敏感度。
 * @param method `request.method`（大小写不敏感）
 * @param path `request.path`（**可以带**全局前缀，函数内部归一化）
 * @returns 命中清单的条目；未命中返回 undefined（调用方按默认 fail-open 处理）
 */
export function resolveWalnutAdminRiskSensitivity(
  method: string,
  path: string,
): IWalnutAdminRiskRouteSensitivity | undefined {
  const normalizedMethod = method.toUpperCase()
  const normalizedPath = stripWalnutAdminApiVersionPrefix(path)

  return WALNUT_ADMIN_RISK_ROUTE_SENSITIVITY.find(
    (entry) => entry.method === normalizedMethod && matchesRoutePattern(normalizedPath, entry.path),
  )
}

/** 是否属于 fail-close 端点（未登记 = false ⇒ fail-open） */
export function isWalnutAdminRiskFailClose(method: string, path: string): boolean {
  return resolveWalnutAdminRiskSensitivity(method, path)?.sensitivity === 'fail-close'
}

/** 表里的 `METHOD path` 键（日志 / 断言的稳定形态） */
export function walnutAdminRiskRouteKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${stripWalnutAdminApiVersionPrefix(path)}`
}
