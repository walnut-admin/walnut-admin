import type { App } from 'vue'
import WAdrRef from './WAdrRef.vue'
import WErrorCode from './WErrorCode.vue'
import WHeader from './WHeader.vue'
import WPopover from './WPopover.vue'
import WTerm from './WTerm.vue'

/**
 * popover 体系的唯一组件注册入口（theme/index.ts 的 enhanceApp 里调用一次即可）：
 *   import { registerDocInteractions } from '../components/index'
 *   import '../theme/popovers.css'
 *   enhanceApp({ app }) { ...; registerDocInteractions(app) }
 */
export const DOC_INTERACTION_COMPONENTS = {
  WPopover,
  WErrorCode,
  WHeader,
  WTerm,
  WAdrRef,
} as const

export function registerDocInteractions(app: App): void {
  app.component('WPopover', WPopover)
  app.component('WErrorCode', WErrorCode)
  app.component('WHeader', WHeader)
  app.component('WTerm', WTerm)
  app.component('WAdrRef', WAdrRef)
}

export { WAdrRef, WErrorCode, WHeader, WPopover, WTerm }
