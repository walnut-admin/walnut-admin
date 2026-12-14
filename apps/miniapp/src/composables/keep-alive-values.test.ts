import { describe, expect, it } from 'vitest'
import { ref } from 'wevu'
import { applyCachedRefValues, snapshotRefValues } from './keep-alive-values'

describe('keep-alive ref 快照 / 恢复', () => {
  it('快照按 ref 名收集当前值', () => {
    const state = {
      clickCount: ref(3),
      inputValue: ref('hello'),
      switchValue: ref(false),
    }

    expect(snapshotRefValues(state)).toEqual({
      clickCount: 3,
      inputValue: 'hello',
      switchValue: false,
    })
  })

  it('恢复只覆盖缓存里存在的同名键，缺键保持默认值', () => {
    const state = {
      clickCount: ref(0),
      inputValue: ref(''),
      tagVisible: ref(true),
    }

    applyCachedRefValues(state, { clickCount: 7, inputValue: 'cached' })

    expect(state.clickCount.value).toBe(7)
    expect(state.inputValue.value).toBe('cached')
    expect(state.tagVisible.value).toBe(true)
  })

  it('缓存里的假值（0 / false / 空串）也会被写回', () => {
    const state = {
      count: ref(9),
      flag: ref(true),
      label: ref('x'),
    }

    applyCachedRefValues(state, { count: 0, flag: false, label: '' })

    expect(state.count.value).toBe(0)
    expect(state.flag.value).toBe(false)
    expect(state.label.value).toBe('')
  })
})
