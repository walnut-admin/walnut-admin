import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearSessionMarker,
  hasSessionMarker,
  setSessionMarker,
} from '@/store/modules/user/session-marker'

describe('has_session 标记（非凭据）', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('set / has / clear 只写 localStorage 的布尔标记，不写任何 token', () => {
    expect(hasSessionMarker()).toBe(false)

    setSessionMarker(true)
    expect(hasSessionMarker()).toBe(true)
    expect(JSON.stringify(localStorage)).not.toMatch(/accessToken|refreshToken|sessionKey/i)

    clearSessionMarker()
    expect(hasSessionMarker()).toBe(false)
  })
})
