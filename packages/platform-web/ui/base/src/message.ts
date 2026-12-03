/**
 * UI 层的 **消息座位契约**（`@walnut/ui/message`）。
 *
 * ## 它解决什么
 *
 * `Advanced/ApiSelect`（留 admin）滚动到底时原本直接 import 宿主的 `useAppMessage`
 * （`window.$message`）—— 那是 admin 的能力，组件本身属于 `ui-advanced` 层、**不迁包**，
 * 但「直接直连宿主 hook」会让它永远无法升级：第二个前端 app 复用它时，消息能力无处可接。
 * 改为 inject 座位后，组件只依赖契约：宿主在 bootstrap 里
 * `app.provide(UI_MESSAGE_SEAT, { info: … })`，admin 提供的实现就是现有的 `useAppMessage`。
 *
 * ## 为什么 fallback 是 no-op
 *
 * 座位没 provide 时（第二个消费方、单元测试、storybook）组件应当**照常工作**，只是没有
 * 轻提示 —— 消息本来就不是业务结果的一部分。让「缺一个宿主能力」升级成「组件崩掉」是本末倒置。
 *
 * ## 边界
 *
 * - 座位住在 base 包（最低层，上层都能 import），与 `i18n.ts` / `permission.ts` 同形；
 * - 所有方法都是**可选**：宿主可以只接其中一种；调用方一律 `useUiMessage().info?.(msg)`；
 * - 包内组件不 import 宿主的 `useAppMessage` / `window.$message`（`lint:ui-layers` 的
 *   `@/` 规则会拦；座位是唯一通道）。
 */

import type { InjectionKey } from 'vue'
import { inject } from 'vue'

/** 宿主提供的消息座位：四类轻提示，按需实现。 */
export interface UiMessageSeat {
  success?: (msg: string) => void
  error?: (msg: string) => void
  warning?: (msg: string) => void
  info?: (msg: string) => void
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_MESSAGE_SEAT: InjectionKey<UiMessageSeat> = Symbol('walnut-ui-message-seat')

/** 未 provide 时的兜底：什么都不做（理由见文件头注释）。 */
const noopSeat: UiMessageSeat = {}

/**
 * 取宿主的消息座位（**只能在 setup 里调用**）。
 *
 * 未 provide 座位时返回空座位，调用方用可选链 —— 组件在第二个消费方里也能独立运行。
 */
export function useUiMessage(): UiMessageSeat {
  return inject(UI_MESSAGE_SEAT, noopSeat)
}
