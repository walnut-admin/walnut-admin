import { describe, expect, it, vi } from 'vitest'
import { openOAuthWindow } from './open'

const OAUTH_FEATURES =
  'height=900, width=600, top=0, left=0, toolbar=no, menubar=no, scrollbars=no, resizable=no, location=no, status=no'

describe('openOAuthWindow', () => {
  it('features 串逐字保留（600×900 弹窗）并把 window.open 的返回值透传出去', () => {
    const fakeWindow = { name: 'oauth-window' } as unknown as Window
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWindow)

    const result = openOAuthWindow('https://example.com/oauth')

    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith('https://example.com/oauth', '_blank', OAUTH_FEATURES)
    expect(result).toBe(fakeWindow)
  })

  it('不追加 noopener / noreferrer（调用方依赖返回窗口 close()）', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)

    openOAuthWindow('https://example.com/oauth')

    expect(openSpy).toHaveBeenCalledTimes(1)
    const features = openSpy.mock.calls[0]?.[2] ?? ''
    expect(features).not.toContain('noopener')
    expect(features).not.toContain('noreferrer')
  })
})
