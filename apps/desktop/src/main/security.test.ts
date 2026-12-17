import type { Session, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  applyNavigationSecurity,
  applySessionSecurity,
  isAllowedClipboardOrigin,
  isAllowedNavigation,
  isAllowedSessionPermission,
  isSafeExternalUrl,
  isTrustedSender,
  originOf,
} from './security'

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

describe('session permission：clipboard-sanitized-write 仅实际 loopback HTTP(S) origin', () => {
  const LOOPBACK = 'http://127.0.0.1:47821'
  const FALLBACK = 'walnut://bundle'
  const DEV = 'http://localhost:3100'

  function createSession() {
    let requestHandler:
      | ((
          webContents: unknown,
          permission: string,
          callback: (allowed: boolean) => void,
          details: { requestingUrl?: string },
        ) => void)
      | null = null
    let checkHandler:
      | ((webContents: unknown, permission: string, requestingOrigin: string) => boolean)
      | null = null
    const session = {
      setPermissionRequestHandler: vi.fn((handler) => {
        requestHandler = handler
      }),
      setPermissionCheckHandler: vi.fn((handler) => {
        checkHandler = handler
      }),
    }
    const request = (permission: string, requestingUrl: string): { allowed: boolean } => {
      let allowed = false
      requestHandler?.(
        { getURL: () => requestingUrl },
        permission,
        (value: boolean) => {
          allowed = value
        },
        { requestingUrl },
      )
      return { allowed }
    }
    const check = (permission: string, requestingOrigin: string): boolean | undefined =>
      checkHandler?.(null, permission, requestingOrigin)

    return { session: session as unknown as Session, request, check, sessionRaw: session }
  }

  it('isAllowedClipboardOrigin 只认 127.0.0.1 / localhost 且端口等于实际 loopback 服务', () => {
    expect(isAllowedClipboardOrigin(LOOPBACK, LOOPBACK)).toBe(true)
    expect(isAllowedClipboardOrigin('http://localhost:47821', LOOPBACK)).toBe(true)
    expect(isAllowedClipboardOrigin('https://127.0.0.1:47821', LOOPBACK)).toBe(true)

    // 兜底自定义协议 / dev URL 不是实际 loopback 服务 origin
    expect(isAllowedClipboardOrigin(FALLBACK, '')).toBe(false)
    expect(isAllowedClipboardOrigin(DEV, '')).toBe(false)
    expect(isAllowedClipboardOrigin('walnut://bundle', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin(DEV, LOOPBACK)).toBe(false)

    // 同 loopback 但端口不同 / 非 loopback host / 带路径 / 非法 URL 一律拒绝
    expect(isAllowedClipboardOrigin('http://127.0.0.1:47822', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin('http://localhost:47822', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin('http://192.168.1.5:47821', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin('https://evil.example:47821', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin(`${LOOPBACK}/me`, LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin('http://127.0.0.1', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin('not a url', LOOPBACK)).toBe(false)
    expect(isAllowedClipboardOrigin(LOOPBACK, 'not a url')).toBe(false)
  })

  it('isAllowedSessionPermission：通知按壳 origin，剪贴板写仅实际 loopback origin，其余拒绝', () => {
    expect(isAllowedSessionPermission('notifications', LOOPBACK, LOOPBACK)).toBe(true)
    expect(
      isAllowedSessionPermission('clipboard-sanitized-write', LOOPBACK, LOOPBACK, LOOPBACK),
    ).toBe(true)
    expect(isAllowedSessionPermission('clipboard-read', LOOPBACK, LOOPBACK)).toBe(false)
    expect(isAllowedSessionPermission('media', LOOPBACK, LOOPBACK)).toBe(false)
    expect(isAllowedSessionPermission('notifications', 'https://evil.example', LOOPBACK)).toBe(
      false,
    )
    expect(
      isAllowedSessionPermission('clipboard-sanitized-write', 'walnut://bundle', LOOPBACK),
    ).toBe(false)
    expect(isAllowedSessionPermission('notifications', '', '')).toBe(false)
    expect(isAllowedSessionPermission('clipboard-sanitized-write', LOOPBACK, LOOPBACK, '')).toBe(
      false,
    )

    // 兜底自定义协议 / dev URL：通知仍按壳 origin 放行，但剪贴板写被拒
    expect(isAllowedSessionPermission('notifications', FALLBACK, FALLBACK)).toBe(true)
    expect(isAllowedSessionPermission('clipboard-sanitized-write', FALLBACK, FALLBACK, '')).toBe(
      false,
    )
    expect(isAllowedSessionPermission('notifications', DEV, DEV)).toBe(true)
    expect(isAllowedSessionPermission('clipboard-sanitized-write', DEV, DEV, '')).toBe(false)
  })

  it('request / check 两条通道：兜底页 / dev origin 拒绝剪贴板写，loopback 服务 origin 放行', () => {
    // 兜底自定义协议壳页（loopback 服务未启动）
    const fallbackSession = createSession()
    applySessionSecurity(fallbackSession.session, {
      loopbackOrigin: FALLBACK,
      log: () => {},
    })
    expect(fallbackSession.request('notifications', `${FALLBACK}/index.html`).allowed).toBe(true)
    expect(
      fallbackSession.request('clipboard-sanitized-write', `${FALLBACK}/index.html`).allowed,
    ).toBe(false)
    expect(fallbackSession.check('clipboard-sanitized-write', FALLBACK)).toBe(false)

    // dev URL（loopback 服务启动失败、回退 ELECTRON_RENDERER_URL）
    const devSession = createSession()
    applySessionSecurity(devSession.session, {
      loopbackOrigin: DEV,
      log: () => {},
    })
    expect(devSession.request('notifications', `${DEV}/home`).allowed).toBe(true)
    expect(devSession.request('clipboard-sanitized-write', `${DEV}/home`).allowed).toBe(false)
    expect(devSession.check('clipboard-sanitized-write', DEV)).toBe(false)

    // 实际 loopback 服务：通知与剪贴板写都放行（localhost 别名同端口也放行）
    const { session, request, check, sessionRaw } = createSession()
    const logs: string[] = []
    applySessionSecurity(session, {
      loopbackOrigin: LOOPBACK,
      loopbackServerOrigin: LOOPBACK,
      log: (line) => logs.push(line),
    })

    expect(sessionRaw.setPermissionRequestHandler).toHaveBeenCalledOnce()
    expect(sessionRaw.setPermissionCheckHandler).toHaveBeenCalledOnce()

    expect(request('clipboard-sanitized-write', `${LOOPBACK}/me`).allowed).toBe(true)
    expect(request('clipboard-sanitized-write', 'http://localhost:47821/me').allowed).toBe(true)
    expect(request('notifications', `${LOOPBACK}/home`).allowed).toBe(true)
    expect(request('clipboard-sanitized-write', 'http://127.0.0.1:47822/steal').allowed).toBe(false)
    expect(request('clipboard-sanitized-write', 'https://evil.example/steal').allowed).toBe(false)
    expect(request('clipboard-read', `${LOOPBACK}/home`).allowed).toBe(false)
    expect(
      logs.some((line) => line.includes('clipboard-sanitized-write') && line.includes('evil')),
    ).toBe(true)

    expect(check('clipboard-sanitized-write', LOOPBACK)).toBe(true)
    expect(check('clipboard-sanitized-write', 'http://localhost:47821')).toBe(true)
    expect(check('notifications', LOOPBACK)).toBe(true)
    expect(check('clipboard-sanitized-write', 'https://evil.example')).toBe(false)
    expect(check('clipboard-sanitized-write', DEV)).toBe(false)
    expect(check('clipboard-read', LOOPBACK)).toBe(false)
  })
})

describe('navigation security：内部深链导航交由主进程接管', () => {
  const LOOPBACK = 'http://127.0.0.1:47821'

  function createWebContents() {
    type WillNavigateListener = (event: { preventDefault: () => void }, url: string) => void
    let willNavigate: WillNavigateListener | null = null
    const setWindowOpenHandler = vi.fn()
    const webContents = {
      on: vi.fn((event: string, listener: WillNavigateListener) => {
        if (event === 'will-navigate') willNavigate = listener
      }),
      setWindowOpenHandler,
    }
    const navigate = (url: string) => {
      const preventDefault = vi.fn()
      willNavigate?.({ preventDefault }, url)
      return preventDefault
    }

    return { webContents: webContents as unknown as WebContents, navigate }
  }

  it('loopback origin 内导航直接放行，不调用接管回调', () => {
    const handleInternalDeepLink = vi.fn(() => true)
    const logs: string[] = []
    const { webContents, navigate } = createWebContents()
    applyNavigationSecurity(webContents, {
      loopbackOrigin: LOOPBACK,
      handleInternalDeepLink,
      log: (line) => logs.push(line),
    })

    const preventDefault = navigate(`${LOOPBACK}/me`)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(handleInternalDeepLink).not.toHaveBeenCalled()
    expect(logs).toEqual([])
  })

  it('接管回调返回 true：阻止真实导航并按内部深链处理（日志不打 URL）', () => {
    const deepLink = 'walnut-admin://auth/device?intent=intent-1&challenge=challenge-1'
    const handleInternalDeepLink = vi.fn(() => true)
    const logs: string[] = []
    const { webContents, navigate } = createWebContents()
    applyNavigationSecurity(webContents, {
      loopbackOrigin: LOOPBACK,
      handleInternalDeepLink,
      log: (line) => logs.push(line),
    })

    const preventDefault = navigate(deepLink)
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(handleInternalDeepLink).toHaveBeenCalledExactlyOnceWith(deepLink)
    expect(logs).toEqual(['[desktop/security] 内部深链导航由主进程接管'])
  })

  it('接管回调返回 false / 抛错：仍按外链拦截', () => {
    const logs: string[] = []
    const { webContents, navigate } = createWebContents()
    applyNavigationSecurity(webContents, {
      loopbackOrigin: LOOPBACK,
      handleInternalDeepLink: (url) => {
        if (url.includes('throw')) throw new Error('boom')
        return false
      },
      log: (line) => logs.push(line),
    })

    const rejected = navigate('https://evil.example/steal')
    expect(rejected).toHaveBeenCalledOnce()
    expect(logs[0]).toContain('[desktop/security] 拦截导航：https://evil.example/steal')

    const thrown = navigate('walnut-admin://throw')
    expect(thrown).toHaveBeenCalledOnce()
    expect(logs.some((line) => line.includes('内部深链处理失败'))).toBe(true)
    expect(logs.at(-1)).toContain('[desktop/security] 拦截导航：walnut-admin://throw')
  })
})
