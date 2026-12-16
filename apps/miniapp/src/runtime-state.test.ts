import { describe, expect, it } from 'vitest'
import { getRuntimeStateSlot } from './runtime-state'

interface TestSlot {
  listeners: Set<unknown>
}

function isTestSlot(value: unknown): value is TestSlot {
  return typeof value === 'object' && value !== null && (value as TestSlot).listeners instanceof Set
}

describe('runtime-state（AppService 全局命名空间 slot）', () => {
  it('同一 slot 复用同一实例；不同 slot 相互隔离', () => {
    const first = getRuntimeStateSlot('sessionEvents', isTestSlot, () => ({
      listeners: new Set<unknown>(),
    }))
    const second = getRuntimeStateSlot('sessionEvents', isTestSlot, () => ({
      listeners: new Set<unknown>(),
    }))
    const other = getRuntimeStateSlot('navigationProjection', isTestSlot, () => ({
      listeners: new Set<unknown>(),
    }))

    expect(second).toBe(first)
    expect(other).not.toBe(first)
  })
})
