/**
 * 三套端的 surface override（只写「与 BASE 不同」的；每条必须有 `reason`）。
 *
 * `web` = Web + Desktop 共用构建；`miniapp` / `mobile` = 原生两套端（无全局 toast / 无 not-allowed 路由 / 页面栈）。
 * 排序：resolver 按 `(priority ?? 0)` 升序稳定应用（同优先级按本文件数组顺序）。
 * BASE 默认 = Web 现状 → Web override 很少；原生差异集中在「toast → inline」「Web 路由页 → 原生 inline / 独立页」。
 * 自愈类码的 override 只在 request 判定最终失败后才会被端 adapter 查询（见 README §3–§4）。
 */

import type { ErrorSurfaceOverride } from './types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { pageCopy } from './copy'
import { deepFreeze } from './freeze'
import { isNonEmptyString, readMetaString } from './meta'

/**
 * BASE 为 `toast`（Web 全局提示）的全部码：原生端没有全局 toast，统一改成 `inline`
 *（错误交调用页面 / 登录页状态机内联展示）。测试断言这张表与 BASE 的 toast 集合逐一相等，
 * 新增一个 toast 码时漏改这里会红。
 */
export const NATIVE_INLINE_CODES = [
  Code.BAD_REQUEST,
  Code.BAD_REQUEST_DATA_EXISTS,
  Code.BAD_REQUEST_INVALID_ID,
  Code.BAD_REQUEST_DATA_STALE,
  Code.BAD_REQUEST_DATA_ERROR,
  Code.UNAUTHORIZED,
  Code.UNAUTHORIZED_INVALID_CREDENTIALS,
  Code.UNAUTHORIZED_ACCOUNT_BANNED,
  Code.UNAUTHORIZED_NO_PERMISSION,
  Code.UNAUTHORIZED_NO_ROLE_PERMISSION,
  Code.UNAUTHORIZED_OAUTH_FAILED,
  Code.UNAUTHORIZED_SIGNUP_BANNED,
  Code.UNAUTHORIZED_SIGNOUT_FAILED,
  Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
  Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID,
  Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
  Code.FORBIDDEN,
  Code.NOT_FOUND,
  Code.NOT_FOUND_DATA_NOT_FOUND,
  Code.NOT_FOUND_ROUTE_NOT_FOUND,
  Code.NOT_ACCEPTABLE_SUSPICIOUS_REQUEST,
  Code.NOT_ACCEPTABLE_BLACK_LIST_PATH_DETECTED,
  Code.NOT_ACCEPTABLE_RISK_UNAVAILABLE,
  Code.REQUEST_TIMEOUT,
  Code.TOO_MANY_REQUESTS_RATE_LIMITED,
  Code.INTERNAL_SERVER_ERROR,
  Code.INTERNAL_SERVER_ERROR_DATABASE,
  Code.INTERNAL_SERVER_ERROR_CACHE,
  Code.INTERNAL_SERVER_ERROR_MQ,
  Code.SERVICE_UNAVAILABLE,
  Code.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
  Code.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN,
  Code.SERVICE_UNAVAILABLE_MAINTENANCE,
  Code.GATEWAY_TIMEOUT,
  Code.HTTP_VERSION_NOT_SUPPORTED,
] as const

const NATIVE_INLINE_REASON =
  'native 无全局 toast：业务错误交调用页面 inline 展示（Web 为全局 toast）'

/** 微信 legacy 码（仅 miniapp 产生）；Web 无微信入口，若出现按普通业务错误 toast。 */
const WECHAT_LEGACY_CODES = [
  Code.UNAUTHORIZED_WECHAT_CODE_INVALID,
  Code.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED,
  Code.UNAUTHORIZED_WECHAT_BINDING_CONFLICT,
  Code.UNAUTHORIZED_WECHAT_PHONE_REQUIRED,
  Code.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID,
  Code.UNAUTHORIZED_WECHAT_REALM_CONFLICT,
] as const

/** Web 无 not-allowed 路由页的 406xx 拒绝码（40600–40604 / 40608）；原生 override 统一改 inline。 */
const NOT_ALLOWED_ONLY_CODES = [
  Code.NOT_ACCEPTABLE,
  Code.NOT_ACCEPTABLE_OS_UNSUPPORTED,
  Code.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED,
  Code.NOT_ACCEPTABLE_IP_BLOCKED,
  Code.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED,
  Code.NOT_ACCEPTABLE_BOT_DETECTED,
] as const

function nativeInlineOverrides(surface: 'miniapp' | 'mobile'): ErrorSurfaceOverride[] {
  return NATIVE_INLINE_CODES.map((code) => ({
    code,
    surface,
    actions: ['inline'] as const,
    reason: NATIVE_INLINE_REASON,
  }))
}

/** Web + Desktop 的端差异（很少：BASE 默认就是 Web 现状，只在 BASE 取原生语义时补 Web）。 */
export const WEB_PRESENTATION_OVERRIDES: readonly ErrorSurfaceOverride[] = deepFreeze([
  // 40118：Web 复用 AppLock 解锁面板（与屏保共用 /lock；支持锁屏口令 / 登录口令兜底），
  // 补「账号已锁定」专属文案；native 是专用锁定页（主操作仅返回登录）。
  {
    code: Code.UNAUTHORIZED_ACCOUNT_LOCKED,
    surface: 'web',
    copy: pageCopy(
      'errors.accountLocked.web',
      '账号已锁定',
      '账号已被锁定。请输入解锁口令后继续操作。',
    ),
    reason: 'Web 40118 复用 AppLock 解锁面板（与屏保共用 /lock）：补账号锁定专属文案',
  },
  // 40605：deviceReset 自愈失败 → Web 回落 /not-allowed?type=device（admin 既有路由）。
  {
    code: Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
    surface: 'web',
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'device',
    tags: ['device-reset'],
    reason: 'Web deviceReset 自愈失败回落 /not-allowed?type=device（保留 admin 既有路由）',
  },
  // 40131–40136：微信 legacy 仅 miniapp 产生；Web 无微信入口，如出现按普通业务错误 toast。
  ...WECHAT_LEGACY_CODES.map((code) => ({
    code,
    surface: 'web' as const,
    actions: ['toast'] as const,
    reason: 'Web 无微信登录入口；legacy 微信码若出现按普通业务错误 toast',
  })),
])

/** miniapp 端差异：原生无全局 toast / 无 Web 路由页 / CAP 无界面自动求解 / 独立 step-up 页。 */
export const MINIAPP_PRESENTATION_OVERRIDES: readonly ErrorSurfaceOverride[] = deepFreeze([
  // 40102 + rotate：miniapp 单端单实例没有多标签宽限，request 的 MINIAPP_CODE_OVERRIDES 已判 terminal；
  // 表现随终态回登录页（**已知端差异，不跟 Web / mobile 统一**）。显式 priority 便于与其它 40102 规则排序。
  {
    code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    surface: 'miniapp',
    priority: 10,
    when: ({ meta }) => readMetaString(meta, 'revokeReason') === 'rotate',
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['session-ended'],
    severity: 'warning',
    once: true,
    reason:
      'miniapp 单端单实例无多标签宽限：40102 + rotate 由 request 判 terminal，表现回登录页（保留现状，不跟 Web/mobile 统一）',
  },
  // 40111：miniapp 走 WASM PoW 自动求解后重放；没有 not-allowed 页。
  {
    code: Code.UNAUTHORIZED_BOT_VERIFY_FAILED,
    surface: 'miniapp',
    actions: ['silent'],
    page: null,
    notAllowedType: null,
    tags: ['cap-interaction'],
    reason: 'miniapp CAP 求解（WASM PoW）自动重放；无 not-allowed 页',
  },
  // 40114 / 40115：native 不跳 Web 的 /mfa-* 路由页；登录 MFA 步骤 / 页面 inline 承接。
  {
    code: Code.UNAUTHORIZED_MFA_REQUIRED,
    surface: 'miniapp',
    actions: ['inline'],
    page: null,
    reason: 'native 无 /mfa-required 路由：非登录页 40114 由登录 MFA 步骤 / 页面 inline 承接',
  },
  {
    code: Code.UNAUTHORIZED_MFA_VERIFY_FAILED,
    surface: 'miniapp',
    actions: ['inline'],
    page: null,
    reason: 'MFA 页内联可重试，不跳 Web 的 /mfa-verified',
  },
  // 40116 / 40117：native 的 CAP 是 WASM PoW / 隐藏 cap-widget 自动求解 —— 无可见弹层；
  // 40117 刷新失败回退自动重新求解（而非 Web 的交互弹窗）。
  {
    code: Code.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
    surface: 'miniapp',
    actions: ['silent'],
    tags: ['cap-interaction', 'risk-challenge'],
    reason: 'miniapp 无界面 WASM PoW 自动求解；无可见 CAP 弹层',
  },
  {
    code: Code.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
    surface: 'miniapp',
    when: ({ stage }) => stage === 'cap-refresh-failed',
    actions: ['silent'],
    tags: ['cap-refresh', 'risk-challenge'],
    reason: 'miniapp CAP 刷新失败回退自动重新求解（无可见弹层）；仍失败由页面 inline',
  },
  // 40118：native 账号锁定页主操作只有「返回登录」（清态回登录）；无 Web 解锁面板 / 重新检测。
  {
    code: Code.UNAUTHORIZED_ACCOUNT_LOCKED,
    surface: 'miniapp',
    actions: ['route', 'logout'],
    reason: 'native 账号锁定页主操作仅「返回登录」；无 Web 解锁面板 / 重新检测',
  },
  // 40119：带 challengeId 的普通 step-up → 独立验证页（native 无全局弹窗）；
  // 无 challengeId 的 sign reset 走 BASE variant（silent + sign-recovery），不进通用 step-up 页。
  {
    code: Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    surface: 'miniapp',
    when: ({ meta }) => isNonEmptyString(meta?.challengeId),
    actions: ['route', 'step-up'],
    page: 'step-up',
    tags: ['step-up'],
    reason: 'native 无全局弹窗：40119（带 challengeId）navigateTo 独立 step-up 验证页',
  },
  // 42900：native 无 not-allowed 页 → 页面 inline（保留 retry-after 倒计时标签）。
  {
    code: Code.TOO_MANY_REQUESTS,
    surface: 'miniapp',
    actions: ['inline'],
    page: null,
    notAllowedType: null,
    reason: 'native 无 not-allowed 页：42900 按 rateLimited 页面 inline（保留 retry-after 提示）',
  },
  // 40605：native 没有 deviceReset 端口（deviceReset action 无端口可用 → 回落 forbidden/inline）。
  {
    code: Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
    surface: 'miniapp',
    actions: ['inline'],
    page: null,
    notAllowedType: null,
    tags: ['device-reset'],
    reason: 'native 无 deviceReset 端口：自愈失败由页面 inline 承接',
  },
  // 40600–40604 / 40608：native 无 not-allowed 路由页 → inline。
  ...NOT_ALLOWED_ONLY_CODES.map((code) => ({
    code,
    surface: 'miniapp' as const,
    actions: ['inline'] as const,
    page: null,
    notAllowedType: null,
    reason: 'native 无 not-allowed 路由页：406xx 拒绝原因由页面 inline 承接',
  })),
  // 其余 BASE 为 toast 的码：统一 inline。
  ...nativeInlineOverrides('miniapp'),
])

/** UI 与 miniapp 同构的 mobile 端差异（差异只在 request 层：mobile 40102-rotate 保留会话 = BASE）。 */
export const MOBILE_PRESENTATION_OVERRIDES: readonly ErrorSurfaceOverride[] = deepFreeze([
  {
    code: Code.UNAUTHORIZED_BOT_VERIFY_FAILED,
    surface: 'mobile',
    actions: ['silent'],
    page: null,
    notAllowedType: null,
    tags: ['cap-interaction'],
    reason: 'mobile 隐藏 cap-widget 自动求解；无 not-allowed 页',
  },
  {
    code: Code.UNAUTHORIZED_MFA_REQUIRED,
    surface: 'mobile',
    actions: ['inline'],
    page: null,
    reason: 'native 无 /mfa-required 路由：非登录页 40114 由登录 MFA 步骤 / 页面 inline 承接',
  },
  {
    code: Code.UNAUTHORIZED_MFA_VERIFY_FAILED,
    surface: 'mobile',
    actions: ['inline'],
    page: null,
    reason: 'MFA 步骤内联可重试，不跳 Web 的 /mfa-verified',
  },
  {
    code: Code.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
    surface: 'mobile',
    actions: ['silent'],
    tags: ['cap-interaction', 'risk-challenge'],
    reason: 'mobile 隐藏 cap-widget 自动求解；无可见 CAP 弹层',
  },
  {
    code: Code.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
    surface: 'mobile',
    when: ({ stage }) => stage === 'cap-refresh-failed',
    actions: ['silent'],
    tags: ['cap-refresh', 'risk-challenge'],
    reason: 'mobile CAP 刷新失败回退自动重新求解（无可见弹层）；仍失败由页面 inline',
  },
  {
    code: Code.UNAUTHORIZED_ACCOUNT_LOCKED,
    surface: 'mobile',
    actions: ['route', 'logout'],
    reason: 'mobile 账号锁定页主操作仅「返回登录」；无 Web 解锁面板 / 重新检测',
  },
  {
    code: Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    surface: 'mobile',
    when: ({ meta }) => isNonEmptyString(meta?.challengeId),
    actions: ['route', 'step-up'],
    page: 'step-up',
    tags: ['step-up'],
    reason: 'native 无全局弹窗：40119（带 challengeId）push 独立 step-up 验证页',
  },
  {
    code: Code.TOO_MANY_REQUESTS,
    surface: 'mobile',
    actions: ['inline'],
    page: null,
    notAllowedType: null,
    reason: 'native 无 not-allowed 页：42900 按 rateLimited 页面 inline（保留 retry-after 提示）',
  },
  {
    code: Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
    surface: 'mobile',
    actions: ['inline'],
    page: null,
    notAllowedType: null,
    tags: ['device-reset'],
    reason:
      'mobile 无 deviceReset 端口：自愈失败由页面 inline 承接（握手特例 40605→refresh 留在端侧）',
  },
  ...NOT_ALLOWED_ONLY_CODES.map((code) => ({
    code,
    surface: 'mobile' as const,
    actions: ['inline'] as const,
    page: null,
    notAllowedType: null,
    reason: 'native 无 not-allowed 路由页：406xx 拒绝原因由页面 inline 承接',
  })),
  ...nativeInlineOverrides('mobile'),
])

/** 全部 override 的扁平表（resolver 默认表用；与 `ERROR_PRESENTATION_BASE` 组成唯一组合）。 */
export const ERROR_PRESENTATION_OVERRIDES: readonly ErrorSurfaceOverride[] = deepFreeze([
  ...WEB_PRESENTATION_OVERRIDES,
  ...MINIAPP_PRESENTATION_OVERRIDES,
  ...MOBILE_PRESENTATION_OVERRIDES,
])

/**
 * 40102 的 rotate 变体在 mobile 上保持 BASE（silent，保留会话）—— 与 miniapp 相反；
 * 这里导出便于测试 / README 引用（值 = `UNAUTHORIZED_REFRESH_TOKEN_EXPIRED`）。
 * 注意：这不是 override，mobile 不写 40102 规则（BASE variant 已覆盖）。
 */
export const MOBILE_ROTATE_GRACE_CODE = Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED
