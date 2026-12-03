import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'

// TODO 000
export interface ICompUIButtonRetryProps extends /* @vue-ignore */ ICompUIButtonProps {
  retryKey?: string
  retrySeconds?: number
  onRetryClick?: (startCountdown: Fn) => void
}

/**
 * 展示层契约：倒计时状态由包装层传入（`countdownText`），展示件自己不读持久化 / i18n。
 *
 * `index.vue`（有状态包装）负责 persistKey / 倒计时恢复；`presentational.vue` 只负责
 * 「有倒计时文案时禁用按钮」。VerifyCode 直接消费展示件（它自己管理倒计时时序）。
 */
export interface ICompUIButtonRetryPresentationalProps {
  countdownText?: string
}
