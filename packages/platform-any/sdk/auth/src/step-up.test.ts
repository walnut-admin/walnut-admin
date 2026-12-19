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

  it('markVerified 闇€瑕?sid + exp锛涜褰?sid + exp*1000锛屽苟涓斾笉瀛?accessToken', () => {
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

  it('isVerified锛歴id 鍖归厤涓旀湭杩囨湡鎵?true锛涜繃鏈?/ sid 涓嶅尮閰?/ 鎹㈠彿 鈫?false', () => {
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

  it('鍧忚褰曟寜鏈獙璇佸鐞嗭紱clear 鍒犻櫎璁板綍骞跺彧鍦ㄦ湁璁板綍鏃跺彂浜嬩欢', () => {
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
