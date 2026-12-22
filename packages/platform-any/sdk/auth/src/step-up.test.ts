import { describe, expect, it } from 'vitest'
import { createMemoryKv, makeJwt } from './__tests__/fakes'
import { createStepUpTracker } from './index'

describe('createStepUpTracker', () => {
  function setup() {
    const { storage, data } = createMemoryKv()
    const events: string[] = []
    const tracker = createStepUpTracker({
      storage,
      key: 'STEP_UP',
      clock: { now: () => 1_000_000 },
      onEvent: (event) => events.push(event.type),
    })
    return { tracker, data, events }
  }

  it('markVerified 需要 sid + exp；记录 sid + exp*1000，并且不存 accessToken', () => {
    const { tracker, data, events } = setup()
    expect(tracker.markVerified(null)).toBe(false)
    expect(tracker.markVerified({ accessToken: makeJwt({ userName: 'a' }) })).toBe(false)
    expect(data.size).toBe(0)

    const token = makeJwt({ sid: 'sid-1', exp: 2_000 })
    expect(tracker.markVerified({ accessToken: token })).toBe(true)
    expect(JSON.parse(data.get('STEP_UP') ?? '{}')).toEqual({ sid: 'sid-1', expiresAt: 2_000_000 })
    expect(events).toEqual(['step-up:verified'])
    expect(data.get('STEP_UP')).not.toContain(token)
  })

  it('isVerified：sid 匹配且未过期才 true；过期 / sid 不匹配 / 换号 → false', () => {
    const { tracker } = setup()
    const token = makeJwt({ sid: 'sid-1', exp: 2_000 })
    tracker.markVerified({ accessToken: token })

    expect(tracker.isVerified({ accessToken: token }, 1_999_999)).toBe(true)
    expect(tracker.isVerified({ accessToken: token }, 2_000_000)).toBe(false)
    expect(
      tracker.isVerified({ accessToken: makeJwt({ sid: 'sid-2', exp: 3_000 }) }, 1_000_000),
    ).toBe(false)
    expect(tracker.isVerified({ accessToken: 'opaque' }, 1_000_000)).toBe(false)
    expect(tracker.isVerified(null)).toBe(false)
  })

  it('坏记录按未验证处理；clear 删除记录并只在有记录时发事件', () => {
    const { tracker, data, events } = setup()
    data.set('STEP_UP', '{bad')
    expect(tracker.read()).toBeNull()
    expect(
      tracker.isVerified({ accessToken: makeJwt({ sid: 'sid-1', exp: 2_000 }) }, 1_000_000),
    ).toBe(false)
    expect(events).toEqual([])

    tracker.markVerified({ accessToken: makeJwt({ sid: 'sid-1', exp: 2_000 }) })
    tracker.clear()
    expect(tracker.read()).toBeNull()
    tracker.clear()
    expect(events).toEqual(['step-up:verified', 'step-up:cleared'])
  })
})
