import { beforeEach, describe, expect, it } from 'vitest'
import {
  getAccessTokenRef,
  getAccessTokenValue,
  hydrateAccessTokenStorage,
} from '@/store/modules/user/access-token'
import { hasSessionMarker, setSessionMarker } from '@/store/modules/user/session-marker'

/**
 * AT 只允许活在模块级内存里。
 *
 * 钉的是**存储边界**（AT 不落 localStorage / sessionStorage），不是 store 的 UI 行为；
 * 恢复流程由 `restore-auth.test.ts` 与 server 侧 arch drift spec 共同覆盖。
 */
describe('access-token（仅内存）', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setSessionMarker(false)
  })

  it('hydrate 清理遗留持久化 AT，且新 AT 不写任何持久化存储', async () => {
    localStorage.setItem('WA__ACCESS_TOKEN', '{"v":"legacy-token","_v":"0.0.0","e":null}')

    await hydrateAccessTokenStorage()

    expect(
      Object.keys(localStorage).filter((key) => key.includes('ACCESS_TOKEN')),
      '遗留 AT 必须从 localStorage 删除',
    ).toHaveLength(0)
    expect(hasSessionMarker(), '发现遗留 AT 应留下 HAS_SESSION 恢复线索').toBe(true)

    getAccessTokenRef().value = 'new-access-token'

    expect(getAccessTokenValue()).toBe('new-access-token')
    expect(JSON.stringify(localStorage), 'AT 不得落 localStorage').not.toContain('new-access-token')
    expect(JSON.stringify(sessionStorage), 'AT 不得落 sessionStorage').not.toContain(
      'new-access-token',
    )
  })
})
