import type { WdInputEvent, WdSwitchEvent } from '@/types/wot-events'
import { describe, expect, it } from 'vitest'
import { readWotInputValue, readWotSwitchValue } from './wot-event'

describe('wot 事件值归一化', () => {
  it('input：真实 wevu 直接传 detail `{ value }`', () => {
    expect(readWotInputValue({ value: '123456' })).toBe('123456')
    expect(readWotInputValue({ value: '' })).toBe('')
    expect(readWotInputValue({ value: '  spaced  ' })).toBe('  spaced  ')
  })

  it('input：兼容完整事件对象 `{ detail: { value } }`', () => {
    expect(readWotInputValue({ detail: { value: 'abc' } })).toBe('abc')
    expect(readWotInputValue({ detail: { value: '' } })).toBe('')
  })

  it('input：空 / 非法载荷回落空串', () => {
    expect(readWotInputValue(undefined)).toBe('')
    expect(readWotInputValue(null)).toBe('')
    expect(readWotInputValue({})).toBe('')
    expect(readWotInputValue({ value: 123 } as unknown as WdInputEvent)).toBe('')
    expect(readWotInputValue({ detail: null })).toBe('')
    expect(readWotInputValue({ detail: { value: true } } as unknown as WdInputEvent)).toBe('')
  })

  it('switch：直接布尔值 / `{ value }` / 完整事件对象都识别 true 与 false', () => {
    expect(readWotSwitchValue({ value: true })).toBe(true)
    expect(readWotSwitchValue({ value: false })).toBe(false)
    expect(readWotSwitchValue({ detail: { value: true } })).toBe(true)
    expect(readWotSwitchValue({ detail: { value: false } })).toBe(false)
  })

  it('switch：缺失 / 非布尔返回 undefined（不把未提供值误判为 true）', () => {
    expect(readWotSwitchValue(undefined)).toBeUndefined()
    expect(readWotSwitchValue(null)).toBeUndefined()
    expect(readWotSwitchValue({})).toBeUndefined()
    expect(readWotSwitchValue({ value: 'true' } as unknown as WdSwitchEvent)).toBeUndefined()
    expect(readWotSwitchValue({ detail: null })).toBeUndefined()
  })

  it('直接值与 legacy 包装同时存在时优先直接值', () => {
    expect(readWotInputValue({ value: 'direct', detail: { value: 'legacy' } })).toBe('direct')
    expect(readWotSwitchValue({ value: false, detail: { value: true } })).toBe(false)
  })
})
