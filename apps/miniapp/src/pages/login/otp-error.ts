import type { MiniAppOtpError } from '@/api/otp'

/**
 * OTP 错误的页面文案（纯逻辑，单测可覆盖）。
 *
 * 覆盖 40137 / 42901 / 50301 / 40099 / 40000 / 40108 / 40104 / 40109；
 * 未知错误透出传输层 message（不伪造文案）。语言包真源在后端 `sys_locale`，
 * 这里的 fallback 保证语言包缺 key 时仍可读。
 */
export interface OtpErrorCopy {
  message: string
}

export type OtpTranslate = (key: string, fallback: string) => string

export function describeOtpError(error: MiniAppOtpError, t: OtpTranslate): OtpErrorCopy {
  switch (error.code) {
    case 'REALM_CONFLICT':
      return {
        message: t(
          'miniapp.auth.otp.realmConflict',
          '该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。',
        ),
      }
    case 'RATE_LIMITED':
      return {
        message: t('miniapp.auth.otp.rateLimited', '操作过于频繁，请稍后再试。'),
      }
    case 'CHANNEL_DISABLED':
      return {
        message: t('miniapp.auth.otp.channelDisabled', '登录通道未开通，请联系管理员。'),
      }
    case 'CHANNEL_UNAVAILABLE':
      return {
        message: t('miniapp.auth.otp.channelUnavailable', '登录通道暂不可用，请稍后再试。'),
      }
    case 'INVALID_IDENTIFIER':
      return {
        message: t('miniapp.auth.otp.invalidIdentifier', '手机号或邮箱格式不正确。'),
      }
    case 'INVALID_VERIFY_CODE':
      return {
        message: t('miniapp.auth.otp.invalidCode', '验证码错误或已过期，请重新获取。'),
      }
    case 'INVALID_CREDENTIALS':
      return {
        message: t('miniapp.auth.otp.invalidCode', '验证码错误或已过期，请重新获取。'),
      }
    case 'SIGNUP_BANNED':
      return {
        message: t('miniapp.auth.otp.signupBanned', '当前未开放新账号注册，请联系管理员。'),
      }
    case 'ACCOUNT_BANNED':
      return {
        message: t('miniapp.auth.otp.accountBanned', '账号已被禁止登录，请联系管理员。'),
      }
    case 'DUPLICATE_SIGN_IN':
      return {
        message: t('miniapp.auth.otp.duplicateSignIn', '已结束本设备旧会话，请重新登录。'),
      }
    case 'SESSION_ENDED':
      return {
        message: t('miniapp.auth.otp.sessionEnded', '会话已结束，请重新登录。'),
      }
    default:
      return { message: error.message }
  }
}
