import { describe, expect, it } from 'vitest'
import { toSettingBoolean } from '../setting'

/**
 * 设置布尔值只认 `1` / `"1"` / `true`。
 * 历史实现 `!!value` 把字符串 `"0"` 当开关打开、OAuth 的 `value === 0` 又把
 * `"0"` 当开关关闭 —— 同一份 seed 在不同链路语义相反。这里钉住统一口径。
 */
describe('toSettingBoolean', () => {
  it.each([1, '1', true])('%s 为真', (value) => {
    expect(toSettingBoolean(value)).toBe(true)
  })

  it.each([0, '0', false, 'true', 'false', '', null, undefined, 2, {}])('%s 为假', (value) => {
    expect(toSettingBoolean(value)).toBe(false)
  })
})
