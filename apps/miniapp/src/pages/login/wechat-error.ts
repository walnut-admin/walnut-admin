import type { MiniAppWechatError } from '@/api/wechat'

/**
 * 微信登录错误的页面文案与动作（纯逻辑，单测可覆盖）。
 *
 * 40131-40136 是计划 §3.7 的权威映射：40131 / 40135 要重新取码（清 bindTicket），
 * 40134 要拉起手机号按钮；40133 / 40136 是绑定冲突，不自动重试。
 */
export interface WechatErrorCopy {
  message: string
  /** 清掉页面里的 bindTicket（重新走 wx.login） */
  clearBindTicket: boolean
  /** 提示用户点击手机号快速验证按钮 */
  suggestPhoneStep: boolean
}

export type WechatTranslate = (key: string, fallback: string) => string

export function describeWechatError(
  error: MiniAppWechatError,
  t: WechatTranslate,
): WechatErrorCopy {
  switch (error.code) {
    case 'WECHAT_CODE_INVALID':
      return {
        message: t(
          'miniapp.auth.wechatCodeInvalid',
          '微信登录凭证已失效，请重新点击「微信一键登录」。',
        ),
        clearBindTicket: true,
        suggestPhoneStep: false,
      }
    case 'WECHAT_UPSTREAM_REJECTED':
      return {
        message: t(
          'miniapp.auth.wechatUpstreamRejected',
          '微信拒绝了本次登录（风控拦截），请稍后重试或联系客服。',
        ),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WECHAT_BINDING_CONFLICT':
      return {
        message: t(
          'miniapp.auth.wechatBindingConflict',
          '该微信或手机号已绑定其他账号，请使用对应账号登录或联系客服换绑。',
        ),
        clearBindTicket: true,
        suggestPhoneStep: false,
      }
    case 'WECHAT_PHONE_REQUIRED':
      return {
        message: t(
          'miniapp.auth.wechatPhoneRequired',
          '该微信尚未绑定账号，请使用手机号或邮箱验证码登录。',
        ),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WECHAT_BIND_TICKET_INVALID':
      return {
        message: t(
          'miniapp.auth.wechatBindTicketInvalid',
          '手机号验证已过期，请重新点击「微信一键登录」。',
        ),
        clearBindTicket: true,
        suggestPhoneStep: false,
      }
    case 'WECHAT_REALM_CONFLICT':
      return {
        message: t(
          'miniapp.auth.wechatRealmConflict',
          '该手机号已用于管理端账号，请使用管理端登录或联系管理员。',
        ),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WECHAT_SIGNUP_BANNED':
      return {
        message: t('miniapp.auth.wechatSignupBanned', '当前未开放新账号注册，请联系管理员。'),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WECHAT_ACCOUNT_BANNED':
      return {
        message: t('miniapp.auth.wechatAccountBanned', '账号已被禁止登录，请联系管理员。'),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WECHAT_RATE_LIMITED':
      return {
        message: t('miniapp.auth.wechatRateLimited', '操作过于频繁，请稍后再试。'),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'DUPLICATE_SIGN_IN':
      return {
        message: t('miniapp.auth.duplicateSignIn', '已结束本设备旧会话，请重新登录。'),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WX_LOGIN_FAILED':
      return {
        message: t('miniapp.auth.wechatWxLoginFailed', '微信登录失败，请重试。'),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WX_PHONE_DENIED':
      return {
        message: t('miniapp.auth.wechatPhoneDenied', '你取消了手机号授权，可重新点击按钮再试。'),
        clearBindTicket: false,
        suggestPhoneStep: true,
      }
    case 'WX_PHONE_QUOTA_EXHAUSTED':
      return {
        message: t(
          'miniapp.auth.wechatPhoneQuota',
          '手机号快速验证额度已用尽，请联系管理员或稍后再试。',
        ),
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
    case 'WX_PHONE_FAILED':
      return {
        message: t('miniapp.auth.wechatPhoneFailed', '手机号验证失败，请重试。'),
        clearBindTicket: false,
        suggestPhoneStep: true,
      }
    default:
      return {
        message: error.message,
        clearBindTicket: false,
        suggestPhoneStep: false,
      }
  }
}
