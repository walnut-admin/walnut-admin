import type { WdInputEvent, WdSwitchEvent } from '@/types/wot-events'

/**
 * Wot UI 事件值归一化：wevu 运行期把 detail 对象直接作为 handler 参数（`{ value }`），
 * 旧事件对象是 `{ detail: { value } }`；页面统一走这里，避免只读 `event.detail.value`
 * 导致输入永远为空 / 开关恒 false。
 */
function readDetailValue<T>(event: unknown, guard: (value: unknown) => value is T): T | undefined {
  if (event === null || typeof event !== 'object') return undefined

  const candidate = event as { value?: unknown; detail?: { value?: unknown } | null }
  if (guard(candidate.value)) return candidate.value
  if (candidate.detail !== null && typeof candidate.detail === 'object') {
    if (guard(candidate.detail.value)) return candidate.detail.value
  }
  return undefined
}

/** wd-input `input` → 字符串值；缺失 / 非字符串回落空串。 */
export function readWotInputValue(event: WdInputEvent | undefined | null): string {
  return readDetailValue(event, (value): value is string => typeof value === 'string') ?? ''
}

/**
 * wd-switch `change` → 布尔值；缺失 / 非布尔返回 undefined，调用方自行决定是否回落
 *（例如主题开关在无值时按当前主题取反，信任开关默认 false）。
 */
export function readWotSwitchValue(event: WdSwitchEvent | undefined | null): boolean | undefined {
  return readDetailValue(event, (value): value is boolean => typeof value === 'boolean')
}
