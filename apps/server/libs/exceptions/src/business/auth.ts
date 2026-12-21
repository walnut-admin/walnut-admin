import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import {
  WalnutAdminExceptionForbidden,
  WalnutAdminExceptionInternalServerError,
  WalnutAdminExceptionUnauthorized,
} from '../base.exception'

export class WalnutAdminExceptionAccessTokenExpired extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    })
  }
}

export class WalnutAdminExceptionRefreshTokenExpired extends WalnutAdminExceptionUnauthorized {
  /**
   * 墓碑语义：保留 40102 作为统一错误码（端侧不需要大改新增分支），由
   * `meta.revokeReason` 区分「自然过期」（无 meta）与「被顶 / 被踢 / 改密 / 设备封禁」
   * （RT 行的 `revoke_reason`）。撤销原因只来自服务端列值，不泄露 jti 等凭据。
   */
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      meta: payload?.meta,
    })
  }
}

export class WalnutAdminExceptionInvalidCredential extends WalnutAdminExceptionUnauthorized {
  /**
   * L1：可选 `meta` —— 锁屏兜底验证失败时携带
   * `{ failCount, retryAfterSec? }`（Q7 的倒计时要能显示）。不传时与原实现逐字节一致。
   */
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      meta: payload?.meta,
    })
  }
}

export class WalnutAdminExceptionUserBannedToSignin extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED,
    })
  }
}

export class WalnutAdminExceptionNoAccessPermission extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    })
  }
}

export class WalnutAdminExceptionNoAccessRolePermission extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_ROLE_PERMISSION,
    })
  }
}

export class WalnutAdminExceptionOAuthFailed extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_OAUTH_FAILED,
    })
  }
}

export class WalnutAdminExceptionSignupBanned extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED,
    })
  }
}

export class WalnutAdminExceptionDuplicateSignIn extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
    })
  }
}

export class WalnutAdminExceptionSignoutFailed extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNOUT_FAILED,
    })
  }
}

export class WalnutAdminExceptionYouAreBot extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED,
    })
  }
}

export class WalnutAdminExceptionCapInteractionRequired extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
    })
  }
}

export class WalnutAdminExceptionCapRefreshRequired extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
    })
  }
}

export class WalnutAdminExceptionInvalidSignature extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    })
  }
}

export class WalnutAdminExceptionExpiredSignature extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
    })
  }
}

export class WalnutAdminExceptionMfaRequired extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_REQUIRED,
    })
  }
}

export class WalnutAdminExceptionMfaVerifyFailed extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
    })
  }
}

export class WalnutAdminExceptionUserLocked extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_LOCKED,
    })
  }
}

export class WalnutAdminExceptionSensitiveVerificationFailed extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      meta: payload?.meta,
    })
  }
}

/**
 * 授权版本落后 —— 与 AccessTokenExpired（40101）区分。
 *
 * 触发点：JwtAccessGuard/Strategy 与 WS 握手在「会话有效、但 AT 的 av 与 Redis 当前
 * 授权版本不一致」时抛出。客户端语义是「强制刷新」，不是「token 过期」。
 */
export class WalnutAdminExceptionAuthzVersionStale extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    })
  }
}

/**
 * token 的 realm/clientType 与会话记录 / RT 行 / 端点声明不一致。
 *
 * 触发点：JwtAccessStrategy（AT 的 `realm`/`ct` vs 会话记录）、refresh 链
 * （RT 行 `client_type` vs RT JWT `ct` / 请求声明）。K6 起身份一致性始终
 * enforce（不再有观察模式开关）。
 */
export class WalnutAdminExceptionClientMismatch extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
    })
  }
}

/** 当前登录入口 / 端点不允许该 clientType（plan §5.2） */
export class WalnutAdminExceptionClientNotAllowed extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })
  }
}

/** 会话超过绝对期限：滑动 TTL 仍有效也不能续期，必须重新登录 */
export class WalnutAdminExceptionSessionAbsoluteExpired extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
    })
  }
}

/**
 * 旧 RT jti 在轮换后被重放：按 RT 轮换的 reuse detection 语义，
 * 撤销该设备全部会话 + 审计/指标，而不是像普通过期那样只回 40102。
 */
export class WalnutAdminExceptionRefreshTokenReuseDetected extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
    })
  }
}

// ─── Sign v3（每会话 P-256）错误类别（ADR 0055 §4.6）─────────────────────────
// 行为分类不可合并：40125（升级）≠ 40126（只重签）≠ 40127（重登）≠ 40128（换 challenge）
// ≠ 40129（回退 v2）；`meta.reason` 只放受控枚举。

/** 40125：需要会话签名 key（v3 无 key / 无已认证 sid；MFA-pending 用 v3-pre，不触发本码） */
export class WalnutAdminExceptionSessionKeyRequired extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REQUIRED,
      meta: payload?.meta,
    })
  }
}

/** 40126：v3 信封 / timestamp / nonce / kid / 签名 / body / sid / nonce 重放均无效（客户端只重签一次） */
export class WalnutAdminExceptionSessionKeyInvalid extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_INVALID,
      meta: payload?.meta,
    })
  }
}

/** 40127：会话 key 状态 / 登记冲突（revoked、already_registered、register_not_fresh、rotate 冲突）→ 重登 */
export class WalnutAdminExceptionSessionKeyRevoked extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED,
      meta: payload?.meta,
    })
  }
}

/** 40128：登记 / 轮换的 challenge、公钥材料、PoP 或旧钥 proof 无效（换 challenge 重试一次） */
export class WalnutAdminExceptionSessionKeyChallengeInvalid extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID,
      meta: payload?.meta,
    })
  }
}

/** 40129：reserved / deprecated（不再 emit）；v3-only 后无「服务端 off → 回退 v2」信号 */
export class WalnutAdminExceptionSignVersionUnsupported extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED,
      meta: payload?.meta,
    })
  }
}

// ─── 微信小程序（app realm）─────────────────────────────────────────────────────

/**
 * 微信 code / 手机号 quick-verify code 无效、过期或已使用（errcode 40029 / 40163）。
 * 客户端动作：重新 `wx.login` 或重新点手机号按钮 —— **不要**重试同一个 code。
 */
export class WalnutAdminExceptionWechatCodeInvalid extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_CODE_INVALID,
    })
  }
}

/** 微信拒绝（高风险 40226 / 风控拦截）：提示走客服/人工，不自动重试 */
export class WalnutAdminExceptionWechatUpstreamRejected extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED,
    })
  }
}

/**
 * openid / 手机号绑定冲突（不自动合并）。
 *
 * `meta` 只放**枚举级**冲突原因（`openid-bound` / `phone-bound` / `unionid-ambiguous`），
 * 不放 openid / 手机号原文 —— 响应会进客户端日志与截图。
 */
export class WalnutAdminExceptionWechatBindingConflict extends WalnutAdminExceptionUnauthorized {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT,
      meta: payload?.meta,
    })
  }
}

/** 需要手机号验证（未绑定 openid / 缺 step-up）：拉起手机号按钮或补 step-up */
export class WalnutAdminExceptionWechatPhoneRequired extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_PHONE_REQUIRED,
    })
  }
}

/** bindTicket 过期、已用或设备不符：重新走 `/auth/wechat/login` */
export class WalnutAdminExceptionWechatBindTicketInvalid extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID,
    })
  }
}

/** 手机号属于 admin realm 用户：不做跨 realm 自动桥接（提示使用管理端 / 联系管理员） */
export class WalnutAdminExceptionWechatRealmConflict extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_REALM_CONFLICT,
    })
  }
}

/**
 * 登录标识（手机号 / 邮箱）属于另一个账号域（realm）。
 *
 * 触发点：OTP / 账号密码登录在**身份解析点**（自动注册之前）比较「用户行 realm ×
 * 入口声明 realm」，不一致即拒绝；发送端不泄露（恒 200 true），只有持有验证码 /
 * 口令的人才会看到本码。`meta` 不携带标识原文（响应会进客户端日志与截图）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.2
 */
export class WalnutAdminExceptionIdentityRealmConflict extends WalnutAdminExceptionUnauthorized {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
    })
  }
}

/**
 * 数据权限 fail-closed：已注册实体（含 owner 列的业务表）在没有 ALS 数据权限上下文
 * 时拒绝查询 —— 对应 apps/docs/src/zh-CN/content/plans/data-scope-design.md §7 的「fail-closed 上下文」
 * 机制（TenancyJS 同款语义：不默认 ALL，直接抛错）。
 *
 * 触发面只有两类：① 请求内但拦截器没种入描述符（装配错误）；② 非 HTTP 通道
 * （cron / 脚本 / 测试）直接走基类查询业务表 —— 后者必须显式用
 * `ALSRequestService.runAsSystem()` 进入系统通道（等价 RLS 的 BYPASSRLS 角色）。
 */
export class WalnutAdminExceptionDataScopeContextMissing extends WalnutAdminExceptionForbidden {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.FORBIDDEN,
      errMsg: 'response.40300',
    })
  }
}

/**
 * 数据权限三期（RLS）：已注册实体在**外层事务已开启**时被无 em 调用 —— 基类无法把
 * `set_config` 写进外层事务的连接（再开一个事务会拿另一条连接，既不是同一事务，也
 * 失去原子性），继续执行等于绕过 RLS 天花板。
 *
 * 语义是**服务端编程错误**（调用方拿到 `@WalnutTxSession().em` 却没往下传），映射
 * 500 而不是 403：403 表示「用户无权」，这里用户可能完全有权，错的是代码路径。
 * 修复方式是把 `em` 透传到终结层。
 */
export class WalnutAdminExceptionDataScopeTransactionRequiredError extends WalnutAdminExceptionInternalServerError {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
      errMsg: 'response.50000',
    })
    this.name = 'WalnutAdminExceptionDataScopeTransactionRequiredError'
  }
}
