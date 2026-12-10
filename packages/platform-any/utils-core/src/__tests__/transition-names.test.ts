import { describe, expect, it } from 'vitest'
import { transitionNames } from '../transition-names'

/** 过渡名分组（键前缀 → 组内数量）。与 uiverse/animate.css 的既有清单对齐。 */
const GROUPS = {
  fade: 13,
  zoom: 5,
  bounce: 5,
  rotate: 5,
  slide: 4,
  back: 4,
  flip: 2,
} as const

describe('transitionNames', () => {
  it('共 38 个过渡名，且值全部唯一（同名动画会互相覆盖）', () => {
    const values = Object.values(transitionNames)

    expect(values).toHaveLength(38)
    expect(new Set(values).size).toBe(values.length)
  })

  it('每个键归属唯一分组，组内数量与既有清单一致', () => {
    const counts: Record<string, number> = {}

    for (const key of Object.keys(transitionNames)) {
      const [head] = key.split('_')
      const group = (head ?? key).toLowerCase()
      counts[group] = (counts[group] ?? 0) + 1
    }

    expect(counts).toEqual(GROUPS)
  })

  it('键的分组前缀与值的分组前缀一致（FADE_* → fade-*）', () => {
    for (const [key, value] of Object.entries(transitionNames)) {
      const [head] = key.split('_')
      const group = (head ?? key).toLowerCase()

      expect(value.startsWith(group)).toBe(true)
    }
  })
})
