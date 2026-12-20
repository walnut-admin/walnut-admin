import { describe, expect, it } from 'vitest'
import { shouldReplaceMfaRoute } from '../mfa-route-guard'

/**
 * MFA 登录死锁回归（admin 侧防御）：重复 40114 / 40115 触发 MFA effect 时，若已经在目标
 * MFA 路由，不得再 `replace({force:true})`（会取消新页面 onInit 的 `/auth/mfa/status` 请求）。
 */
describe('admin MFA effect 路由幂等守卫', () => {
  it('已在目标 MFA 路由 → false（不 replace）', () => {
    expect(shouldReplaceMfaRoute('MfaVerified', 'MfaVerified')).toBe(false)
    expect(shouldReplaceMfaRoute('MfaRequired', 'MfaRequired')).toBe(false)
  })

  it('不在目标路由（含空 / 其他页 / 另一 MFA 页）→ true（照常 replace）', () => {
    expect(shouldReplaceMfaRoute('Login', 'MfaVerified')).toBe(true)
    expect(shouldReplaceMfaRoute('MfaRequired', 'MfaVerified')).toBe(true)
    expect(shouldReplaceMfaRoute(undefined, 'MfaVerified')).toBe(true)
    expect(shouldReplaceMfaRoute(null, 'MfaRequired')).toBe(true)
  })
})
