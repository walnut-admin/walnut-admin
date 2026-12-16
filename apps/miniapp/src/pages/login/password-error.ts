import type { MiniAppOpaqueError } from '@/api/opaque'

/**
 * 密码 / 口令错误文案（纯逻辑，单测覆盖）。语言包缺 key 时回落 fallback。
 */
export interface PasswordErrorCopy {
  message: string
}

export type PasswordTranslate = (key: string, fallback: string) => string

export function describePasswordError(
  error: MiniAppOpaqueError,
  t: PasswordTranslate,
): PasswordErrorCopy {
  switch (error.code) {
    case 'INVALID_IDENTIFIER':
      return {
        message: t('miniapp.auth.password.invalidIdentifier', '请输入账号、邮箱或手机号。'),
      }
    case 'PASSWORD_REQUIRED':
      return { message: t('miniapp.auth.password.required', '请输入密码。') }
    case 'PASSWORD_POLICY':
      return {
        message: t(
          'miniapp.auth.password.policy',
          '密码需为 8-80 个字符，且不能与手机号或邮箱相同。',
        ),
      }
    case 'PASSWORD_LEAKED':
      return {
        message: t('miniapp.auth.password.leaked', '该密码已出现在泄露口令库中，请更换其他密码。'),
      }
    case 'INVALID_VERIFY_CODE':
      return {
        message: t('miniapp.auth.password.invalidVerifyCode', '验证码错误或已过期，请重新获取。'),
      }
    case 'INVALID_CREDENTIALS':
      return {
        message: t(
          'miniapp.auth.password.invalidCredentials',
          '账号、手机号、邮箱或密码错误，请重新输入。',
        ),
      }
    case 'REALM_CONFLICT':
      return {
        message: t(
          'miniapp.auth.password.realmConflict',
          '该账号属于另一账号域，请在对应客户端登录，或联系管理员。',
        ),
      }
    case 'RATE_LIMITED':
      return {
        message: t('miniapp.auth.password.rateLimited', '操作过于频繁，请稍后再试。'),
      }
    case 'CHANNEL_DISABLED':
      return {
        message: t('miniapp.auth.password.channelDisabled', '密码登录未开通，请联系管理员。'),
      }
    case 'CHANNEL_UNAVAILABLE':
      return {
        message: t('miniapp.auth.password.channelUnavailable', '服务暂不可用，请稍后再试。'),
      }
    case 'SIGNUP_BANNED':
      return {
        message: t('miniapp.auth.password.signupBanned', '当前未开放新账号注册，请联系管理员。'),
      }
    case 'ACCOUNT_BANNED':
      return {
        message: t('miniapp.auth.password.accountBanned', '账号已被禁止登录，请联系管理员。'),
      }
    case 'DUPLICATE_SIGN_IN':
      return {
        message: t('miniapp.auth.password.duplicateSignIn', '已结束本设备旧会话，请重新登录。'),
      }
    case 'SESSION_ENDED':
      return {
        message: t('miniapp.auth.password.sessionEnded', '会话已结束，请重新登录。'),
      }
    case 'SERVER_KEY_MISMATCH':
      return {
        message: t(
          'miniapp.auth.password.serverKeyMismatch',
          '服务器身份校验失败，请检查网络环境后重试。',
        ),
      }
    case 'OPAQUE_UNAVAILABLE':
      return {
        message: t(
          'miniapp.auth.password.opaqueUnavailable',
          '密码组件初始化失败，请稍后重试或使用验证码登录。',
        ),
      }
    case 'REAUTH_REQUIRED':
      return {
        message: t('miniapp.auth.password.reauthRequired', '身份验证已失效，请重新验证。'),
      }
    default:
      return { message: error.message }
  }
}
