import type { MiniAppPasswordError } from '@/api/app-password'

/**
 * 密码错误的页面文案（纯逻辑，单测可覆盖）。
 *
 * 覆盖 40103 / 40137 / 40108 / 50301 / 42901 / 40000 / 40120；未知错误透出传输层
 * message（不伪造文案）。语言包真源在后端 `sys_locale`，这里只做缺 key 时的 fallback。
 */
export interface PasswordErrorCopy {
  message: string
}

export type PasswordTranslate = (key: string, fallback: string) => string

export function describePasswordError(
  error: MiniAppPasswordError,
  t: PasswordTranslate,
): PasswordErrorCopy {
  switch (error.code) {
    case 'INVALID_CREDENTIALS':
      return {
        message: t(
          'miniapp.auth.password.invalidCredentials',
          '手机号、邮箱或密码错误，请重新输入。',
        ),
      }
    case 'INVALID_VERIFY_CODE':
      return {
        message: t('miniapp.auth.password.invalidVerifyCode', '验证码错误或已过期，请重新获取。'),
      }
    case 'REALM_CONFLICT':
      return {
        message: t(
          'miniapp.auth.password.realmConflict',
          '该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。',
        ),
      }
    case 'SIGNUP_BANNED':
      return {
        message: t('miniapp.auth.password.signupBanned', '当前未开放新账号注册，请联系管理员。'),
      }
    case 'CHANNEL_DISABLED':
      return {
        message: t('miniapp.auth.password.channelDisabled', '密码登录未开通，请联系管理员。'),
      }
    case 'RATE_LIMITED':
      return {
        message: t('miniapp.auth.password.rateLimited', '操作过于频繁，请稍后再试。'),
      }
    case 'PASSWORD_POLICY':
      return {
        message: t(
          'miniapp.auth.password.policy',
          '密码需为 8-128 个字符，且不能与手机号或邮箱相同。',
        ),
      }
    case 'SESSION_ENDED':
      return {
        message: t('miniapp.auth.password.sessionEnded', '会话已结束，请重新登录。'),
      }
    default:
      return { message: error.message }
  }
}
