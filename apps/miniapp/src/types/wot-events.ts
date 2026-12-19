/**
 * Wot UI 事件载荷形状：
 * - 真实 wevu 运行期：自定义组件事件的 detail 直接作为 handler 参数 `{ value }`；
 * - 完整事件对象（旧写法 / 测试）：`{ detail: { value } }`。
 */
export interface WotDetailEvent<T> {
  value?: T
  detail?: { value?: T } | null
}

export type WdInputEvent = WotDetailEvent<string>
export type WdSwitchEvent = WotDetailEvent<boolean>
