import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, setAuthSession, updateAccessToken } from './auth-token'
import { emitAuthSessionChange, subscribeAuthSessionChange } from './session-events'

const rolePayload1 =
  'eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiIxIiwicm9sZU5hbWVzIjpbImFkbWluIl0sImN1cnJlbnRSb2xlIjoicjEiLCJjdXJyZW50Um9sZU5hbWUiOiJhZG1pbiIsInJvbGVNb2RlIjoiY29tYmluZSIsImF2IjoxfQ'
const rolePayload2 =
  'eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiIxIiwicm9sZU5hbWVzIjpbImFkbWluIl0sImN1cnJlbnRSb2xlIjoicjEiLCJjdXJyZW50Um9sZU5hbWUiOiJhZG1pbiIsInJvbGVNb2RlIjoiY29tYmluZSIsImF2IjoyfQ'
const roleToken1 = `header.${rolePayload1}.signature`
const roleToken2 = `header.${rolePayload2}.signature`

afterEach(() => {
  clearAuthSession()
})

describe('会话事件（auth-token → navigation 接缝）', () => {
  it('登录 / 刷新 / 角色变化 / 登出各自发出事件', () => {
    const events: string[] = []
    const unsubscribe = subscribeAuthSessionChange((reason) => events.push(reason))

    try {
      setAuthSession({ accessToken: roleToken1, sessionKey: '', userName: 'u' })
      updateAccessToken(roleToken1)
      updateAccessToken(roleToken2)
      clearAuthSession()
    } finally {
      unsubscribe()
    }

    expect(events).toEqual(['login', 'refresh', 'role-change', 'logout'])
  })

  it('无当前会话时 updateAccessToken 不发事件（no-op）', () => {
    const events: string[] = []
    const unsubscribe = subscribeAuthSessionChange((reason) => events.push(reason))

    try {
      updateAccessToken(roleToken2)
    } finally {
      unsubscribe()
    }

    expect(events).toEqual([])
  })

  it('单个监听器抛错不影响其他监听器；退订后不再收到事件', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const received: string[] = []
    const offBad = subscribeAuthSessionChange(() => {
      throw new Error('listener boom')
    })
    const offGood = subscribeAuthSessionChange((reason) => received.push(reason))

    try {
      emitAuthSessionChange('refresh')
    } finally {
      offBad()
      offGood()
      warnSpy.mockRestore()
    }
    emitAuthSessionChange('login')

    expect(received).toEqual(['refresh'])
  })
})
