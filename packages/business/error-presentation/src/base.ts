/**
 * `ERROR_PRESENTATION_BASE` —— contract 90 个码的默认用户侧表现（唯一真源）。
 *
 * BASE 默认 = Web + Desktop 现状；原生差异写 `overrides.ts`（原生独有码以原生现状为 BASE）。
 * 自愈类码 BASE 一律 `silent`（自愈过程不弹 UI）；只描述最终失败的表现，不写 refresh / retry 预算
 * 或 action / notify（`retry` / `refresh` 只是 UI 手动入口）。`evidence` 只描述 B3 归档口径，
 * 不改变表现；copy 只放 key + 中文 fallback，不含内部细节、不读 meta 原值。
 * 口径 / 决策表 / 扩展步骤见 README §3–§7。
 */

import type { ErrorPresentationRule } from './types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { messageCopy, pageCopy } from './copy'
import { deepFreeze } from './freeze'
import { isNonEmptyString, readMetaPositiveNumber, readMetaString } from './meta'
import { isSessionEndRevokeReason } from './vocabulary'

const DEVICE_BLOCKED_COPY = pageCopy(
  'errors.deviceBlocked',
  '设备已被禁用',
  '此设备已被管理员停用，暂时无法访问或登录。请使用其他设备或联系管理员。',
)

/** `40102 + meta.revokeReason` 的已知非 rotate / 非 deviceBanned 原因 → 登录页 + 强制下线提示。 */
function isForcedSessionEndReason(reason: string | undefined): boolean {
  return (
    reason !== undefined &&
    reason !== 'rotate' &&
    reason !== 'deviceBanned' &&
    isSessionEndRevokeReason(reason)
  )
}

/** `42900 / 42901`：服务端带正数 `retryAfterSec` 时给 adapter 一个倒计时/禁用提交的标签。 */
function hasRetryAfter(meta: Readonly<Record<string, unknown>> | undefined): boolean {
  return readMetaPositiveNumber(meta, 'retryAfterSec') !== undefined
}

/**
 * 90 条 BASE。键必须与 contract 90 个码逐名相等（`validateErrorPresentation` + 测试守护）。
 * 每条都显式给出 `actions` / `severity` / `evidence` / `group` / `copy`。
 */
export const ERROR_PRESENTATION_BASE: Readonly<Record<number, ErrorPresentationRule>> = deepFreeze({
  // ── 2xx：成功不是错误；presentation 只占位（调用方解包 data，不看本表）──────────────────
  [Code.SUCCESS]: {
    actions: ['silent'],
    severity: 'info',
    evidence: 'production',
    group: 'success',
    copy: messageCopy('errors.success.message', '成功'),
  },

  // ── 请求参数 / 数据（40000–40003 / 40099）────────────────────────────────────────────
  [Code.BAD_REQUEST]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'request-invalid',
    copy: messageCopy('errors.request.badRequest', '请求参数错误'),
  },
  [Code.BAD_REQUEST_DATA_EXISTS]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'request-invalid',
    copy: messageCopy('errors.request.dataExists', '数据已存在'),
  },
  [Code.BAD_REQUEST_INVALID_ID]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'request-invalid',
    copy: messageCopy('errors.request.invalidId', '无效的资源 ID'),
  },
  [Code.BAD_REQUEST_DATA_STALE]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'request-invalid',
    copy: messageCopy('errors.request.dataStale', '配置已被他人修改，请刷新后重试'),
  },
  [Code.BAD_REQUEST_DATA_ERROR]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'request-invalid',
    copy: messageCopy('errors.request.dataError', '通用请求参数错误'),
    variants: [
      {
        // 客户端合成：`40099 + kind='response-signature'`（响应完整性校验失败）。
        // 与普通参数错误区分文案；不当成业务参数问题提示。
        when: ({ stage }) => stage === 'response-signature',
        tags: ['response-signature'],
        severity: 'error',
        copy: pageCopy('errors.responseSignature', '响应校验失败', '响应完整性校验失败，请重试。'),
      },
    ],
  },

  // ── 加解密自愈（40011 / 40012；仅 Web 有 RSA 加密；耗尽后由 request notify / 页面 inline）──
  [Code.BAD_REQUEST_DECRYPT_FAILED]: {
    actions: ['silent'],
    severity: 'warning',
    evidence: 'production',
    group: 'crypto',
    copy: messageCopy('errors.crypto.decryptFailed', '请求数据解密失败，请重试'),
  },
  [Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND]: {
    actions: ['silent'],
    severity: 'warning',
    evidence: 'production',
    group: 'crypto',
    copy: messageCopy('errors.crypto.rsaPublicKeyNotFound', '加密公钥已更新，请重试'),
  },

  // ── 登录意图 · 扫码（40050–40057）：页面状态机内联；Web / 原生都走 inline ─────────────
  [Code.QR_TICKET_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.ticketInvalid', '登录二维码无效或已失效，请刷新后重试'),
  },
  [Code.QR_TICKET_EXPIRED]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.ticketExpired', '登录二维码已过期，请刷新后重试'),
  },
  [Code.QR_TICKET_STATE_CONFLICT]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.stateConflict', '登录请求状态已变化，请重新发起'),
  },
  [Code.QR_TICKET_ALREADY_SCANNED]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.alreadyScanned', '该登录二维码已被其他设备扫描，请取消后重新发起'),
  },
  [Code.QR_TICKET_SCANNER_MISMATCH]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.scannerMismatch', '扫码的账号或设备与当前会话不一致，请重新扫码'),
  },
  [Code.QR_EXCHANGE_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.exchangeInvalid', '登录兑换凭据无效或已使用，请重新扫码'),
  },
  [Code.QR_EXCHANGE_DEVICE_MISMATCH]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy(
      'errors.qr.exchangeDeviceMismatch',
      '兑换设备与发起登录的设备不一致，请在发起登录的设备上完成',
    ),
  },
  [Code.QR_TICKET_LIMIT]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-qr',
    tags: ['login-intent'],
    copy: messageCopy('errors.qr.ticketLimit', '登录请求过于频繁或尝试次数过多，请稍后重试'),
  },

  // ── 登录意图 · 本机一键 / 设备密钥（40060–40066；仅 Web / Desktop 产生）────────────────
  [Code.DEVICE_INTENT_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy('errors.deviceIntent.invalid', '登录请求无效或已失效，请重新发起'),
  },
  [Code.DEVICE_INTENT_EXPIRED]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy('errors.deviceIntent.expired', '登录请求已过期，请重新发起'),
  },
  [Code.DEVICE_INTENT_STATE_CONFLICT]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy('errors.deviceIntent.stateConflict', '登录请求状态已变化，请重新发起'),
  },
  [Code.DEVICE_INTENT_ALREADY_ATTACHED]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy(
      'errors.deviceIntent.alreadyAttached',
      '该登录请求已被其他桌面端绑定，请换一台设备或在原设备完成',
    ),
  },
  [Code.DEVICE_SIGNATURE_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy('errors.deviceIntent.signatureInvalid', '设备签名无效或已过期，请重新确认'),
  },
  [Code.DEVICE_KEY_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy('errors.deviceIntent.keyInvalid', '设备密钥无效或已吊销，请重新注册设备密钥'),
  },
  [Code.DEVICE_KEY_CONFLICT]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'login-intent-device',
    tags: ['login-intent'],
    copy: messageCopy('errors.deviceIntent.keyConflict', '该设备已有生效中的密钥，请走轮换流程'),
  },

  // ── 认证：未认证（40100）—— 无生产 throw；三端 request override 为 business（防新 throw 把人登出）。
  // 表现只提示、不落登录页；drill-only + locked（override 不能把它改成 route/login）。
  [Code.UNAUTHORIZED]: {
    actions: ['toast'],
    severity: 'warning',
    locked: true,
    evidence: 'drill-only',
    group: 'auth-session',
    copy: messageCopy('errors.auth.unauthenticated', '未认证，请重新登录后重试'),
  },

  // ── 认证：刷新（40101 / 40120）—— request 自愈，无 UI ─────────────────────────────────
  [Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED]: {
    actions: ['silent'],
    severity: 'info',
    evidence: 'production',
    group: 'auth-refresh',
    copy: messageCopy('errors.auth.accessTokenExpired', '访问令牌已过期'),
  },
  [Code.UNAUTHORIZED_AUTHZ_VERSION_STALE]: {
    actions: ['silent'],
    severity: 'info',
    evidence: 'production',
    group: 'auth-refresh',
    copy: messageCopy('errors.auth.authzVersionStale', '登录状态已变更，请刷新后重试'),
  },

  // ── 认证：会话终态（40102 / 40109 / 40121 / 40123 / 40124 / 40127）────────────────────
  // 落登录页 + 原因（describeSessionEndNotice）。40102 有 rotate/deviceBanned 变体与 miniapp 差异 → 不锁；
  // 其余终态码 locked：不得被端改成 toast / 别的页（只可调 copy / severity / 呈现通道）。
  [Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED]: {
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['session-ended'],
    severity: 'warning',
    once: true,
    evidence: 'production',
    group: 'auth-session',
    copy: pageCopy('errors.sessionEnd.generic', '会话已结束', '会话已结束，请重新登录。'),
    variants: [
      {
        // 并发宽限：refresh 轮换墓碑（非终态）。不展示、不跳登录页。
        when: ({ meta }) => readMetaString(meta, 'revokeReason') === 'rotate',
        actions: ['silent'],
        page: null,
        tags: [],
        severity: 'info',
        once: false,
      },
      {
        // refresh 先于 DeviceGuard 撞上 deviceBanned：优先进设备封禁页（页面自己给退出登录）。
        when: ({ meta }) => readMetaString(meta, 'revokeReason') === 'deviceBanned',
        actions: ['route', 'logout', 'clear-session'],
        page: 'device-blocked',
        tags: ['session-ended', 'device-banned'],
        severity: 'error',
        once: false,
        copy: DEVICE_BLOCKED_COPY,
      },
      {
        // 其余已知撤销原因（强制下线 / 角色停用 / 账号禁用 / 改密 / 版本升级 / 他端登录…）：
        // 登录页 + 一次性原因文案（具体原因由 describeSessionEndNotice 细化）。
        when: ({ meta }) => isForcedSessionEndReason(readMetaString(meta, 'revokeReason')),
        actions: ['route', 'terminal'],
        page: 'login',
        tags: ['session-ended', 'force-quit'],
        severity: 'warning',
        once: true,
      },
    ],
  },
  [Code.UNAUTHORIZED_DUPLICATE_AUTH]: {
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['duplicate-auth'],
    severity: 'warning',
    once: true,
    locked: true,
    evidence: 'production',
    group: 'auth-session',
    copy: pageCopy(
      'errors.sessionEnd.duplicateAuth',
      '会话已结束',
      '已结束本设备旧会话，请重新登录。',
    ),
  },
  [Code.UNAUTHORIZED_CLIENT_MISMATCH]: {
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['session-ended'],
    severity: 'warning',
    once: true,
    locked: true,
    evidence: 'production',
    group: 'auth-session',
    copy: pageCopy(
      'errors.sessionEnd.clientMismatch',
      '会话已结束',
      '登录端与会话不匹配，请使用正确的客户端重新登录。',
    ),
  },
  [Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: {
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['session-ended'],
    severity: 'warning',
    once: true,
    locked: true,
    evidence: 'production',
    group: 'auth-session',
    copy: pageCopy(
      'errors.sessionEnd.absoluteExpired',
      '会话已结束',
      '会话已达到最长有效期，请重新登录。',
    ),
  },
  [Code.UNAUTHORIZED_RT_REUSE_DETECTED]: {
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['session-ended'],
    severity: 'warning',
    once: true,
    locked: true,
    evidence: 'production',
    group: 'auth-session',
    copy: pageCopy(
      'errors.sessionEnd.rtReuse',
      '会话已结束',
      '检测到旧令牌重放，本会话已失效，请重新登录。',
    ),
  },
  [Code.UNAUTHORIZED_SESSION_KEY_REVOKED]: {
    actions: ['route', 'terminal'],
    page: 'login',
    tags: ['session-ended'],
    severity: 'warning',
    once: true,
    locked: true,
    evidence: 'production',
    group: 'auth-session',
    copy: pageCopy(
      'errors.sessionEnd.signKeyRevoked',
      '会话已结束',
      '会话签名密钥已失效，请重新登录。',
    ),
    variants: [
      {
        // `rotation_in_progress`：rotate 的可重试拒绝，不是终态；request 判 business、不清会话。
        when: ({ meta }) => readMetaString(meta, 'reason') === 'rotation_in_progress',
        actions: ['silent'],
        page: null,
        tags: [],
        severity: 'info',
        once: false,
        copy: pageCopy(
          'errors.sessionKey.rotationInProgress',
          '会话密钥轮换中',
          '会话密钥正在轮换，请稍后重试。',
        ),
      },
    ],
  },

  // ── 认证：凭据 / 登录业务（40103 / 40104 / 40107 / 40108 / 40110 / 40137）──────────────
  [Code.UNAUTHORIZED_INVALID_CREDENTIALS]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-credential',
    copy: messageCopy('errors.auth.invalidCredentials', '用户名或密码错误'),
  },
  [Code.UNAUTHORIZED_ACCOUNT_BANNED]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-credential',
    copy: messageCopy('errors.auth.accountBanned', '账号被禁止登录'),
  },
  [Code.UNAUTHORIZED_OAUTH_FAILED]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-credential',
    copy: messageCopy('errors.auth.oauthFailed', '第三方认证失败，请重试或更换登录方式'),
  },
  [Code.UNAUTHORIZED_SIGNUP_BANNED]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-credential',
    copy: messageCopy('errors.auth.signupBanned', '系统已禁止注册'),
  },
  [Code.UNAUTHORIZED_SIGNOUT_FAILED]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'drill-only',
    group: 'auth-credential',
    copy: messageCopy('errors.auth.signoutFailed', '登出失败，请稍后重试'),
  },
  [Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-credential',
    tags: ['realm-conflict'],
    copy: messageCopy(
      'errors.auth.realmConflict',
      '该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。',
    ),
  },

  // ── 认证：微信 legacy（40131–40136；仅 miniapp 产生；Web 无入口）─────────────────────
  [Code.UNAUTHORIZED_WECHAT_CODE_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-wechat',
    tags: ['wechat-legacy'],
    copy: messageCopy('errors.wechat.codeInvalid', '微信登录凭证无效或已过期，请重新登录'),
  },
  [Code.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-wechat',
    tags: ['wechat-legacy'],
    copy: messageCopy('errors.wechat.upstreamRejected', '微信拒绝了本次登录，请稍后重试或联系客服'),
  },
  [Code.UNAUTHORIZED_WECHAT_BINDING_CONFLICT]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-wechat',
    tags: ['wechat-legacy'],
    copy: messageCopy(
      'errors.wechat.bindingConflict',
      '微信或手机号绑定冲突，请按提示换绑或联系客服',
    ),
  },
  [Code.UNAUTHORIZED_WECHAT_PHONE_REQUIRED]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-wechat',
    tags: ['wechat-legacy'],
    copy: messageCopy('errors.wechat.phoneRequired', '需要先完成手机号验证'),
  },
  [Code.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-wechat',
    tags: ['wechat-legacy'],
    copy: messageCopy('errors.wechat.bindTicketInvalid', '登录票据已失效，请重新发起微信登录'),
  },
  [Code.UNAUTHORIZED_WECHAT_REALM_CONFLICT]: {
    actions: ['inline'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-wechat',
    tags: ['wechat-legacy', 'realm-conflict'],
    copy: messageCopy(
      'errors.wechat.realmConflict',
      '该手机号已用于管理端账号，请使用管理端或联系管理员',
    ),
  },

  // ── 认证：CAP / step-up / MFA / 账号锁定 ────────────────────────────────────────────
  // 40111：Web legacy → /not-allowed?type=capjsTokenInvalid；native 自动 CAP 求解（override → silent）。
  [Code.UNAUTHORIZED_BOT_VERIFY_FAILED]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'capjsTokenInvalid',
    tags: ['cap-interaction'],
    severity: 'warning',
    evidence: 'production',
    group: 'captcha',
    copy: pageCopy(
      'errors.captcha.botVerifyFailed',
      '人机验证未通过',
      '人机验证失败，请刷新页面后重试。',
    ),
  },
  // 40116：Web 交互式 CAP 弹窗；native 无界面自动求解（override → silent）。
  [Code.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED]: {
    actions: ['dialog', 'reopen-cap'],
    tags: ['cap-interaction', 'risk-challenge'],
    severity: 'info',
    evidence: 'production',
    group: 'captcha',
    copy: pageCopy('errors.captcha.interactionRequired', '人机验证', '请完成人机验证后继续。'),
  },
  // 40117：先无感刷新（silent）；Web 无感刷新失败 → 回退交互式 CAP 弹窗（variant）；
  // native 无可见弹层，刷新失败回退自动重新求解（override → silent）。
  [Code.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED]: {
    actions: ['silent'],
    tags: ['cap-refresh', 'risk-challenge'],
    severity: 'info',
    evidence: 'production',
    group: 'captcha',
    copy: pageCopy('errors.captcha.refreshRequired', '人机验证', '验证码已过期，正在刷新后重试。'),
    variants: [
      {
        when: ({ stage }) => stage === 'cap-refresh-failed',
        actions: ['dialog', 'reopen-cap'],
        tags: ['cap-refresh', 'risk-challenge', 'cap-interaction'],
        severity: 'warning',
        copy: pageCopy('errors.captcha.interactionRequired', '人机验证', '请完成人机验证后继续。'),
      },
    ],
  },
  // 40118：账号锁定 → 账号锁定页（解锁后重试 / 退出登录；不自动重试、不自动清会话）。
  [Code.UNAUTHORIZED_ACCOUNT_LOCKED]: {
    actions: ['route', 'retry', 'logout'],
    page: 'account-locked',
    tags: ['account-locked'],
    severity: 'warning',
    evidence: 'production',
    group: 'account-lock',
    copy: pageCopy(
      'errors.accountLocked',
      '账号已锁定',
      '账号已被锁定，请先解锁账号后再继续操作。',
    ),
  },
  // 40119：敏感操作二次验证。带 challengeId → 通用 step-up（Web 弹窗 / native 独立页）；
  // 无 challengeId（sign reset 专属）→ 不走通用 step-up，由 sign-recovery 流程承接（tag）。
  [Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED]: {
    actions: ['dialog', 'step-up'],
    tags: ['step-up'],
    severity: 'warning',
    evidence: 'production',
    group: 'step-up',
    copy: pageCopy('errors.stepUp', '安全验证', '该操作需要二次验证，请完成验证后继续。'),
    variants: [
      {
        when: ({ meta }) => !isNonEmptyString(meta?.challengeId),
        actions: ['silent'],
        page: null,
        tags: ['sign-recovery'],
        severity: 'warning',
        copy: pageCopy(
          'errors.stepUp.signRecovery',
          '签名密钥恢复',
          '当前操作需要通过安全验证恢复请求签名密钥。',
        ),
      },
    ],
  },
  // 40114 / 40115：Web 动态路由页；native 内联（override → inline，不跳 Web 路由）。
  [Code.UNAUTHORIZED_MFA_REQUIRED]: {
    actions: ['route'],
    page: 'mfa-required',
    tags: ['mfa-required'],
    severity: 'warning',
    evidence: 'production',
    group: 'mfa',
    copy: pageCopy('errors.mfaRequired', '需要 MFA 验证', '请完成多因素验证后继续。'),
  },
  [Code.UNAUTHORIZED_MFA_VERIFY_FAILED]: {
    actions: ['route'],
    page: 'mfa-verified',
    tags: ['mfa-verify-failed'],
    severity: 'warning',
    evidence: 'production',
    group: 'mfa',
    copy: pageCopy('errors.mfaVerifyFailed', 'MFA 验证失败', '多因素验证未通过，请重试。'),
  },

  // ── 认证：能力拒绝（40122）—— 保留会话，绝不跳登录页 ────────────────────────────────
  [Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: {
    actions: ['toast'],
    severity: 'warning',
    locked: true,
    evidence: 'production',
    group: 'capability',
    copy: messageCopy(
      'errors.capability.clientNotAllowed',
      '当前登录入口不支持该客户端类型，请使用对应客户端。',
    ),
  },

  // ── 认证：Sign v3 会话密钥（40125–40129）────────────────────────────────────────────
  // 40125 / 40126 由 request 自愈（ensure / 重签），成功无 UI；40129 保留枚举、不再产生（reserved）；
  // 40127 非 rotation 是终态（见上），rotation 是 variant silent；40128 是 business。
  [Code.UNAUTHORIZED_SESSION_KEY_REQUIRED]: {
    actions: ['silent'],
    severity: 'info',
    evidence: 'production',
    group: 'auth-signature',
    copy: messageCopy(
      'errors.sessionKey.required',
      '当前会话需要启用新的请求签名密钥，请重试或重新登录',
    ),
  },
  [Code.UNAUTHORIZED_SESSION_KEY_INVALID]: {
    actions: ['silent'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-signature',
    copy: messageCopy('errors.sessionKey.invalid', '请求签名校验失败，请重新签名后重试'),
  },
  [Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-signature',
    copy: messageCopy(
      'errors.sessionKey.challengeInvalid',
      '签名登记校验失败，请重新获取挑战后重试',
    ),
  },
  [Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED]: {
    actions: ['silent'],
    severity: 'info',
    evidence: 'reserved',
    group: 'auth-signature',
    copy: messageCopy(
      'errors.signVersion.unsupported',
      '当前服务端暂不支持该请求签名版本，请切换后重试',
    ),
  },
  [Code.UNAUTHORIZED_INVALID_SIGNATURE]: {
    actions: ['silent'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-signature',
    copy: messageCopy('errors.signature.invalid', '请求签名校验失败，请重试'),
  },
  [Code.UNAUTHORIZED_EXPIRED_SIGNATURE]: {
    actions: ['silent'],
    severity: 'warning',
    evidence: 'production',
    group: 'auth-signature',
    copy: messageCopy('errors.signature.expired', '请求签名已过期，请重试'),
  },

  // ── 权限 / 风控（40105 / 40106 / 40300 / 406xx / 429xx）──────────────────────────────
  [Code.UNAUTHORIZED_NO_PERMISSION]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: messageCopy('errors.forbidden.noPermission', '无访问权限，请联系管理员或切换角色后重试'),
  },
  [Code.UNAUTHORIZED_NO_ROLE_PERMISSION]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: messageCopy('errors.forbidden.noRole', '无角色权限，请联系管理员或切换角色后重试'),
  },
  [Code.FORBIDDEN]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: messageCopy('errors.forbidden.generic', '禁止访问'),
  },
  // 40600–40604 / 40608：Web legacy → /not-allowed?type=…；native → inline（override）。
  // 40600 无生产 throw（drill-only），但 admin 原有 not-allowed 映射保留（type=notAllowed）。
  [Code.NOT_ACCEPTABLE]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'notAllowed',
    severity: 'warning',
    evidence: 'drill-only',
    group: 'forbidden',
    copy: pageCopy('errors.notAllowed.notAllowed', '访问受限', '当前请求不可接受，请稍后重试。'),
  },
  [Code.NOT_ACCEPTABLE_OS_UNSUPPORTED]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'os',
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: pageCopy(
      'errors.notAllowed.os',
      '操作系统不受支持',
      '当前操作系统不受支持，请更换设备后重试。',
    ),
  },
  [Code.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'browser',
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: pageCopy(
      'errors.notAllowed.browser',
      '浏览器不受支持',
      '当前浏览器不受支持，请更换浏览器后重试。',
    ),
  },
  [Code.NOT_ACCEPTABLE_IP_BLOCKED]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'ip',
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: pageCopy('errors.notAllowed.ip', '网络地址被拒绝', '当前网络地址已被拒绝访问。'),
  },
  [Code.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'userAgent',
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: pageCopy(
      'errors.notAllowed.userAgent',
      '客户端标识不受支持',
      '当前客户端标识不受支持，请使用受支持的客户端。',
    ),
  },
  // 40605：deviceReset 自愈（BASE silent）；Web 自愈失败 → /not-allowed?type=device（override）；
  // native 无 deviceReset 端口 → 自愈失败由页面 inline（override）。
  [Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED]: {
    actions: ['silent'],
    tags: ['device-reset'],
    severity: 'warning',
    evidence: 'production',
    group: 'device',
    copy: pageCopy(
      'errors.device.unsupported',
      '设备不可用',
      '当前设备不受支持，请重新初始化设备后重试。',
    ),
  },
  // 40606 / 40607：设备锁定 / 封禁 —— 三套端都解析到专用页（locked：不能被 override 改成别的页）。
  [Code.NOT_ACCEPTABLE_DEVICE_LOCKED]: {
    actions: ['route', 'refresh', 'logout'],
    page: 'device-locked',
    tags: ['device-locked'],
    severity: 'warning',
    locked: true,
    evidence: 'production',
    group: 'device',
    copy: pageCopy(
      'errors.deviceLocked',
      '设备已被锁定',
      '此设备已被管理员锁定，解锁后可重新检测并继续使用。',
    ),
  },
  [Code.NOT_ACCEPTABLE_DEVICE_BANNED]: {
    actions: ['route', 'logout', 'clear-session'],
    page: 'device-blocked',
    tags: ['device-banned'],
    severity: 'error',
    locked: true,
    evidence: 'production',
    group: 'device',
    copy: DEVICE_BLOCKED_COPY,
  },
  [Code.NOT_ACCEPTABLE_BOT_DETECTED]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'notAllowed',
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: pageCopy('errors.notAllowed.botDetected', '访问受限', '检测到异常访问，请稍后重试。'),
  },
  [Code.NOT_ACCEPTABLE_SUSPICIOUS_REQUEST]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: messageCopy('errors.forbidden.suspiciousRequest', '检测到可疑请求，请稍后重试'),
  },
  [Code.NOT_ACCEPTABLE_BLACK_LIST_PATH_DETECTED]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: messageCopy('errors.forbidden.pathDenied', '当前访问路径被拒绝'),
  },
  // 40666：无生产 throw、风险只升级 CAP（40116/40117）/ 高敏操作走 40119 —— 保留 reserved，
  // 不建 UI（log-only = 仅 console/telemetry）、locked 防端上给它造「高风险二次验证」假页面。
  [Code.NOT_ACCEPTABLE_RISK_TOO_HIGH]: {
    actions: ['log-only'],
    tags: ['reserved'],
    severity: 'warning',
    locked: true,
    evidence: 'drill-only',
    group: 'forbidden',
    copy: messageCopy('errors.risk.tooHigh', '风险等级过高'),
  },
  [Code.NOT_ACCEPTABLE_RISK_UNAVAILABLE]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'forbidden',
    copy: messageCopy('errors.risk.unavailable', '风控服务暂不可用，请稍后重试'),
  },
  // 42900：Web legacy → /not-allowed?type=tooManyRequests；native → inline（override）。
  // 带 `meta.retryAfterSec` 时加 `retry-after` tag（adapter 显示倒计时 / 禁用提交；不自动重试）。
  [Code.TOO_MANY_REQUESTS]: {
    actions: ['route'],
    page: 'not-allowed',
    notAllowedType: 'tooManyRequests',
    tags: ['rate-limited'],
    severity: 'warning',
    evidence: 'production',
    group: 'rate-limit',
    copy: pageCopy('errors.rateLimit.tooMany', '请求过于频繁', '请求过于频繁，请稍后重试。'),
    variants: [
      {
        when: ({ meta }) => hasRetryAfter(meta),
        tags: ['rate-limited', 'retry-after'],
      },
    ],
  },
  [Code.TOO_MANY_REQUESTS_RATE_LIMITED]: {
    actions: ['toast'],
    tags: ['rate-limited'],
    severity: 'warning',
    evidence: 'production',
    group: 'rate-limit',
    copy: messageCopy('errors.rateLimit.rateLimited', '操作过于频繁，请稍后重试'),
    variants: [
      {
        when: ({ meta }) => hasRetryAfter(meta),
        tags: ['rate-limited', 'retry-after'],
      },
    ],
  },

  // ── 资源 / 超时 / 服务端 / 不可用（404xx / 40800 / 500xx / 503xx / 50400 / 50500）────
  [Code.NOT_FOUND]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'not-found',
    copy: messageCopy('errors.notFound.resource', '资源未找到'),
  },
  [Code.NOT_FOUND_DATA_NOT_FOUND]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'production',
    group: 'not-found',
    copy: messageCopy('errors.notFound.data', '数据未找到'),
  },
  [Code.NOT_FOUND_ROUTE_NOT_FOUND]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'drill-only',
    group: 'not-found',
    copy: messageCopy('errors.notFound.route', '请求的页面不存在'),
  },
  // 40800 无生产 throw；传输超时走 `onTransportError`（不在本表）。若出现 → 通用提示。
  [Code.REQUEST_TIMEOUT]: {
    actions: ['toast'],
    severity: 'warning',
    evidence: 'drill-only',
    group: 'timeout',
    copy: pageCopy('errors.timeout.request', '请求超时', '请求超时，请稍后重试。'),
  },
  // 5xx：只给通用文案，**不**回显数据库 / 缓存 / 队列 / 内部细节（服务端 msg 亦不用于 fallback）。
  [Code.INTERNAL_SERVER_ERROR]: {
    actions: ['toast'],
    severity: 'critical',
    evidence: 'production',
    group: 'server-error',
    copy: pageCopy('errors.server.internal', '服务异常', '服务异常，请稍后重试。'),
  },
  [Code.INTERNAL_SERVER_ERROR_DATABASE]: {
    actions: ['toast'],
    severity: 'critical',
    evidence: 'production',
    group: 'server-error',
    copy: pageCopy('errors.server.database', '服务异常', '服务异常，请稍后重试。'),
  },
  [Code.INTERNAL_SERVER_ERROR_CACHE]: {
    actions: ['toast'],
    severity: 'critical',
    evidence: 'production',
    group: 'server-error',
    copy: pageCopy('errors.server.cache', '服务异常', '服务异常，请稍后重试。'),
  },
  [Code.INTERNAL_SERVER_ERROR_MQ]: {
    actions: ['toast'],
    severity: 'critical',
    evidence: 'drill-only',
    group: 'server-error',
    copy: pageCopy('errors.server.queue', '服务异常', '服务异常，请稍后重试。'),
  },
  [Code.HTTP_VERSION_NOT_SUPPORTED]: {
    actions: ['toast'],
    severity: 'critical',
    evidence: 'drill-only',
    group: 'server-error',
    copy: pageCopy('errors.server.httpVersion', '服务异常', '服务异常，请稍后重试。'),
  },
  [Code.SERVICE_UNAVAILABLE]: {
    actions: ['toast'],
    severity: 'error',
    evidence: 'production',
    group: 'service-unavailable',
    copy: pageCopy(
      'errors.serviceUnavailable.generic',
      '服务暂不可用',
      '服务暂不可用，请稍后重试。',
    ),
  },
  [Code.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: {
    actions: ['toast'],
    severity: 'error',
    evidence: 'production',
    group: 'service-unavailable',
    copy: pageCopy(
      'errors.serviceUnavailable.endpointDown',
      '服务暂不可用',
      '当前功能暂不可用，请稍后重试。',
    ),
  },
  [Code.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: {
    actions: ['toast'],
    severity: 'error',
    evidence: 'production',
    group: 'service-unavailable',
    copy: pageCopy(
      'errors.serviceUnavailable.dependencyDown',
      '服务暂不可用',
      '依赖服务暂不可用，请稍后重试。',
    ),
  },
  [Code.SERVICE_UNAVAILABLE_MAINTENANCE]: {
    actions: ['toast'],
    severity: 'error',
    evidence: 'drill-only',
    group: 'service-unavailable',
    copy: pageCopy(
      'errors.serviceUnavailable.maintenance',
      '服务维护中',
      '服务正在维护中，请稍后重试。',
    ),
  },
  [Code.GATEWAY_TIMEOUT]: {
    actions: ['toast'],
    severity: 'error',
    evidence: 'drill-only',
    group: 'timeout',
    copy: pageCopy('errors.timeout.gateway', '请求超时', '请求超时，请稍后重试。'),
  },
} satisfies Record<number, ErrorPresentationRule>)
