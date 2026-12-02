import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'

// TODO 000
export interface ICompUIButtonRetryProps extends /* @vue-ignore */ ICompUIButtonProps {
  retryKey?: string
  retrySeconds?: number
  onRetryClick?: (startCountdown: Fn) => void
}
