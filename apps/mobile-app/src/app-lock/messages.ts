import type { AppLockBlock, AppLockBlockReason } from './state'
import type { BiometricReason, BiometricStatus } from '@/native/biometric'

/** 文案集中一处：锁屏 / 设置页 / 登录页提示都从这里取，避免各页面各写一套错误码。 */

export const APP_LOCK_GRACE_TEXT = '30 秒'

export function describeEnableFailure(reason: BiometricReason): string {
  switch (reason) {
    case 'NO_HARDWARE':
      return '本机没有可用的强生物识别硬件，暂不能开启指纹解锁。仍可使用验证码或密码登录。'
    case 'NONE_ENROLLED':
    case 'NOT_ENROLLED':
      return '系统尚未录入指纹。请先在系统设置中录入指纹，再回来开启。'
    case 'HW_UNAVAILABLE':
      return '生物识别硬件暂时不可用，请稍后再试。'
    case 'SECURITY_UPDATE_REQUIRED':
      return '系统需要先完成安全更新，才能使用指纹解锁。'
    case 'DEVICE_NOT_SECURE':
      return '请先为手机设置 PIN / 图案 / 密码等安全锁屏，再开启指纹解锁。'
    case 'UNSUPPORTED_API':
    case 'UNSUPPORTED':
      return '当前系统版本不支持强生物识别指纹解锁（需 Android 9+）。'
    case 'CANCELLED':
      return '已取消指纹验证，指纹解锁未开启。'
    case 'NEGATIVE_BUTTON':
      return '已选择其他方式，指纹解锁未开启。'
    case 'LOCKOUT':
      return '系统暂时锁定了指纹验证，请稍后再试。'
    case 'LOCKOUT_PERMANENT':
      return '指纹验证已被系统停用，请先用锁屏密码解锁手机后再试。'
    case 'ACTIVITY_UNAVAILABLE':
      return '当前页面不可用，请回到 App 后重试。'
    case 'BUSY':
      return '上一次验证尚未结束，请稍候。'
    case 'NOT_UNLOCKED':
      return '系统尚未确认指纹验证，请重试。'
    case 'UNAVAILABLE':
      return '指纹能力当前不可用（仅 Android App 内支持）。'
    default:
      return '开启指纹解锁失败，请重试；仍可使用验证码或密码登录。'
  }
}

export function describeVerifyFailure(reason: BiometricReason | null): string {
  switch (reason) {
    case 'CANCELLED':
      return '已取消指纹验证，仍处于锁定状态。可再次点击「指纹解锁」或选择「使用其他方式登录」。'
    case 'HW_UNAVAILABLE':
      return '生物识别硬件暂时不可用，请稍后再试或使用其他方式登录。'
    case 'SECURITY_UPDATE_REQUIRED':
      return '系统需要先完成安全更新，请使用其他方式登录。'
    case 'TIMEOUT':
      return '指纹验证超时，请重试或使用其他方式登录。'
    case 'NOT_UNLOCKED':
      return '系统尚未确认指纹验证，请重试。'
    case 'BUSY':
      return '上一次验证尚未结束，请稍候。'
    case 'ACTIVITY_UNAVAILABLE':
      return '当前页面不可用，请重试或使用其他方式登录。'
    case 'LOCKOUT':
      return '指纹尝试次数过多，系统已暂时锁定。请稍后再试，或使用其他方式登录。'
    case 'LOCKOUT_PERMANENT':
      return '指纹验证已被系统停用。请使用其他方式登录，或先用锁屏密码解锁手机。'
    case 'FAILED':
      return '指纹验证未通过，请重试或使用其他方式登录。'
    default:
      return ''
  }
}

export interface BlockCopy {
  title: string
  detail: string
}

export function describeBlock(reason: AppLockBlockReason): BlockCopy {
  switch (reason) {
    case 'lockout':
      return {
        title: '指纹暂时被锁定',
        detail: '连续验证失败次数过多，系统暂时限制了指纹验证。请稍后再试，或使用其他方式登录。',
      }
    case 'lockout_permanent':
      return {
        title: '指纹验证已停用',
        detail: '系统已停用指纹验证。请使用其他方式登录；解锁手机后可在系统设置中恢复指纹。',
      }
    case 'invalidated':
      return {
        title: '指纹已变更，需要重新登录',
        detail:
          '录入/移除了指纹或关闭了安全锁屏，原有指纹锁密钥已永久失效。请使用其他方式登录，登录后可重新开启。',
      }
    case 'not_enrolled':
      return {
        title: '系统指纹已不可用',
        detail: '当前没有已录入的指纹。请重新录入指纹，或使用其他方式登录后再开启指纹解锁。',
      }
    case 'device_not_secure':
      return {
        title: '设备安全锁屏已关闭',
        detail: '指纹锁需要设备已设置 PIN / 图案 / 密码。请先恢复安全锁屏，或使用其他方式登录。',
      }
    case 'unavailable':
      return {
        title: '生物识别暂不可用',
        detail: '当前无法使用强生物识别。请稍后重试，或使用其他方式登录。',
      }
    case 'corrupt':
      return {
        title: '指纹锁数据异常，需要重新登录',
        detail:
          '本机指纹锁密文校验失败，已清除本机锁定状态。请使用其他方式登录，登录后可重新开启。',
      }
    default:
      return {
        title: '指纹解锁暂不可用',
        detail: '请使用其他方式登录，登录后可重新开启指纹解锁。',
      }
  }
}

export function describeVerifyMessage(
  block: AppLockBlock | null,
  lastReason: BiometricReason | null,
): string {
  if (block !== null) {
    const copy = describeBlock(block.reason)
    return copy.detail
  }
  return describeVerifyFailure(lastReason)
}

/** 锁屏因不可用 / lockout 走「其他方式登录」时写到登录页顶部的说明。 */
export function noticeForBlock(block: AppLockBlock): string {
  switch (block.reason) {
    case 'lockout':
    case 'lockout_permanent':
      return '指纹验证暂时不可用，已切换为其他方式登录。'
    case 'invalidated':
      return '指纹已变更，原指纹锁已失效，请重新登录。'
    case 'corrupt':
      return '指纹锁数据校验失败，已清除指纹锁，请重新登录。'
    case 'not_enrolled':
      return '系统指纹已不可用，原指纹锁已失效，请重新登录。'
    case 'device_not_secure':
      return '设备安全锁屏已关闭，原指纹锁已失效，请重新登录。'
    case 'unavailable':
      return '生物识别当前不可用，原指纹锁已失效，请重新登录。'
    default:
      return '指纹解锁不可用，请重新登录。'
  }
}

/** `verify()` 返回 fatal 原因时的登录页提示（controller 已清本机锁 + 清会话）。 */
export function noticeForFatalVerify(reason: BiometricReason): string {
  switch (reason) {
    case 'INVALIDATED':
      return '指纹已变更或安全锁屏已关闭，原指纹锁已失效，请重新登录。'
    case 'DECRYPT_FAILED':
    case 'VERIFIER_MISMATCH':
      return '指纹锁数据校验失败，已清除本机指纹锁，请重新登录。'
    case 'NOT_ENROLLED':
    case 'NONE_ENROLLED':
      return '系统指纹已被移除，原指纹锁已失效，请重新登录。'
    case 'NO_HARDWARE':
    case 'UNSUPPORTED':
    case 'UNSUPPORTED_API':
      return '当前设备无法使用指纹解锁，请使用其他方式登录。'
    case 'DEVICE_NOT_SECURE':
      return '设备安全锁屏已关闭，原指纹锁已失效，请重新登录。'
    default:
      return '指纹解锁不可用，请重新登录。'
  }
}

/** 设置页在不可用 / 已开启状态下的说明文字。 */
export function describeAvailability(status: BiometricStatus): string {
  if (status.enabled) {
    return `已开启：冷启动或离开 App 超过 ${APP_LOCK_GRACE_TEXT}后，需要指纹解锁才能查看会话。`
  }
  if (!status.supported) {
    if (status.reason === 'UNSUPPORTED_API') return '当前系统版本不支持指纹解锁（需 Android 9+）。'
    return '本机没有可用的强生物识别硬件，无法开启指纹解锁。仍可使用验证码或密码登录。'
  }
  if (!status.deviceSecure) return '请先设置 PIN / 图案 / 密码等安全锁屏，再开启指纹解锁。'
  if (!status.enrolled) return '系统尚未录入指纹。请先在系统设置中录入指纹。'
  if (status.reason === 'HW_UNAVAILABLE') return '生物识别硬件暂时不可用，请稍后再试。'
  if (status.reason === 'SECURITY_UPDATE_REQUIRED')
    return '系统需要先完成安全更新，才能使用指纹解锁。'
  return '开启后，每次冷启动或后台超时都会调用系统指纹验证。'
}
