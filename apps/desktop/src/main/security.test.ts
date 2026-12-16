import { describe, expect, it } from 'vitest'
import { isAllowedNavigation, isSafeExternalUrl, isTrustedSender, originOf } from './security'

describe('originOf / trusted sender / navigation', () => {
  it('http(s) 用标准 origin，自定义协议按 protocol//host 归一化', () => {
    expect(originOf('http://127.0.0.1:47821/auth?x=1')).toBe('http://127.0.0.1:47821')
    expect(originOf('https://www.walnut-admin.com/home')).toBe('https://www.walnut-admin.com')
    expect(originOf('walnut://bundle/index.html')).toBe('walnut://bundle')
    expect(originOf('walnut://bundle')).toBe('walnut://bundle')
    expect(originOf('walnut://evil/index.html')).toBe('walnut://evil')
    expect(originOf('not a url')).toBeNull()
    expect(originOf('javascript:alert(1)')).toBeNull()
  })

  it('兜底页自定义协议 origin 可通过导航与 IPC 信任校验，但不同 host 仍拒绝', () => {
    expect(isAllowedNavigation('walnut://bundle/index.html', 'walnut://bundle')).toBe(true)
    expect(isAllowedNavigation('walnut://evil/index.html', 'walnut://bundle')).toBe(false)
    expect(isTrustedSender('walnut://bundle/index.html', 'walnut://bundle')).toBe(true)
    expect(isTrustedSender('https://evil.example', 'http://127.0.0.1:47821')).toBe(false)
    expect(isAllowedNavigation('http://127.0.0.1:47821/home', 'http://127.0.0.1:47821')).toBe(true)
    expect(isAllowedNavigation('http://127.0.0.1:47822/home', 'http://127.0.0.1:47821')).toBe(false)
  })

  it('外链只允许 https', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true)
    expect(isSafeExternalUrl('http://example.com')).toBe(false)
    expect(isSafeExternalUrl('file:///C:/secret')).toBe(false)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
  })
})
