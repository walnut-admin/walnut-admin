import type { IpcRendererEvent } from 'electron'
import type { DesktopDeepLink } from '../shared/desktop-api'
import type { DesktopIpcRenderer } from './api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_DEEP_LINK_EVENT, IPC_DEEP_LINK_READY, IPC_GET_LOOPBACK_STATUS } from '../shared/ipc'
import { createDesktopApi } from './api'

/**
 * preload API 单测（不依赖 Electron 运行时）。
 *
 * 覆盖：深链 IPC 载荷二次校验 / ticket 透传 / 非法载荷丢弃且不打印原文 /
 * ready 握手只在首个订阅者发一次 / 取消订阅清理监听。
 */

const REF = '0123456789abcdef'
const TICKET = 'ticket_CANARY_do_not_log_1234567890'

type Listener = (event: IpcRendererEvent, payload: unknown) => void

interface FakeIpc {
  ipc: DesktopIpcRenderer
  invoke: ReturnType<typeof vi.fn>
  emit: (channel: string, payload: unknown) => void
  listenerCount: (channel: string) => number
}

function createFakeIpc(): FakeIpc {
  const listeners = new Map<string, Listener[]>()
  const invoke = vi.fn(async () => undefined)

  const ipc = {
    invoke,
    on: (channel: string, listener: Listener) => {
      const current = listeners.get(channel) ?? []
      current.push(listener)
      listeners.set(channel, current)
    },
    removeListener: (channel: string, listener: Listener) => {
      const current = listeners.get(channel) ?? []
      listeners.set(
        channel,
        current.filter((item) => item !== listener),
      )
    },
  } as unknown as DesktopIpcRenderer

  return {
    ipc,
    invoke,
    emit: (channel, payload) => {
      for (const listener of [...(listeners.get(channel) ?? [])]) {
        listener({} as IpcRendererEvent, payload)
      }
    },
    listenerCount: (channel) => listeners.get(channel)?.length ?? 0,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('preload desktop.onDeepLink', () => {
  it('转发合法 QR 事件（ticket + ref）；首个订阅者触发一次 ready 握手；取消订阅移除监听', () => {
    const fake = createFakeIpc()
    const api = createDesktopApi(fake.ipc)
    const received: DesktopDeepLink[] = []

    const unsubscribeA = api.onDeepLink((link) => received.push(link))
    const unsubscribeB = api.onDeepLink((link) => received.push(link))

    expect(fake.invoke).toHaveBeenCalledTimes(1)
    expect(fake.invoke).toHaveBeenCalledWith(IPC_DEEP_LINK_READY)
    expect(fake.listenerCount(IPC_DEEP_LINK_EVENT)).toBe(2)

    fake.emit(IPC_DEEP_LINK_EVENT, {
      route: 'auth/qr',
      ticket: TICKET,
      ref: REF,
      rawUrl: 'walnut-admin://auth/qr#t=evil',
    })
    expect(received).toEqual([
      { route: 'auth/qr', ticket: TICKET, ref: REF },
      { route: 'auth/qr', ticket: TICKET, ref: REF },
    ])

    unsubscribeA()
    unsubscribeB()
    expect(fake.listenerCount(IPC_DEEP_LINK_EVENT)).toBe(0)
  })

  it('非法 / 篡改载荷直接丢弃：不调用监听器、不打印 ticket 原文', () => {
    const fake = createFakeIpc()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const api = createDesktopApi(fake.ipc)
    const listener = vi.fn()

    api.onDeepLink(listener)

    for (const payload of [
      null,
      { route: 'auth/qr', ticket: 'bad ticket', ref: REF },
      { route: 'auth/qr', ticket: TICKET, ref: 'bad-ref' },
      { route: 'auth/qr', ticket: 'x'.repeat(257), ref: REF },
      { route: 'evil', ticket: TICKET, ref: REF },
      { route: 'qr/confirm', ref: REF },
    ]) {
      fake.emit(IPC_DEEP_LINK_EVENT, payload)
    }

    expect(listener).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledTimes(6)
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain(TICKET)
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('bad ticket')
  })

  it('auth/device 事件正常透传', () => {
    const fake = createFakeIpc()
    const api = createDesktopApi(fake.ipc)
    const received: DesktopDeepLink[] = []

    api.onDeepLink((link) => received.push(link))
    fake.emit(IPC_DEEP_LINK_EVENT, {
      route: 'auth/device',
      intent: 'intent_abc-123',
      challenge: 'challenge_xyz-789',
      ref: REF,
    })

    expect(received).toEqual([
      {
        route: 'auth/device',
        intent: 'intent_abc-123',
        challenge: 'challenge_xyz-789',
        ref: REF,
      },
    ])
  })

  it('ready 握手失败：复位标志，下一个订阅者重试', async () => {
    const fake = createFakeIpc()
    fake.invoke.mockRejectedValueOnce(new Error('untrusted sender'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const api = createDesktopApi(fake.ipc)

    const unsubscribeA = api.onDeepLink(() => {})
    await Promise.resolve()
    await Promise.resolve()

    const unsubscribeB = api.onDeepLink(() => {})
    expect(fake.invoke).toHaveBeenCalledTimes(2)
    expect(fake.invoke).toHaveBeenLastCalledWith(IPC_DEEP_LINK_READY)

    unsubscribeA()
    unsubscribeB()
  })

  it('listener 非函数直接抛 TypeError', () => {
    const fake = createFakeIpc()
    const api = createDesktopApi(fake.ipc)

    expect(() => api.onDeepLink(null as unknown as (link: DesktopDeepLink) => void)).toThrow(
      TypeError,
    )
  })
})

describe('preload desktop.getLoopbackStatus', () => {
  it('经只读 IPC 读取 loopback 状态快照并原样返回', async () => {
    const fake = createFakeIpc()
    const status = {
      schemaVersion: 1 as const,
      mode: 'degraded' as const,
      host: '127.0.0.1' as const,
      port: 51234,
      origin: 'http://127.0.0.1:51234',
      localApiEnabled: false,
      discovery: {
        available: false,
        port: null,
        helloPath: '/v1/desktop/hello' as const,
        helloUrl: null,
        protocol: 'walnut-desktop-local-v1' as const,
      },
      ports: {
        configured: [47821, 47822, 47823],
        attempted: [{ port: 47821, outcome: 'in-use' as const }],
        bound: null,
      },
      degraded: true,
      degradedReason: 'ports-unavailable' as const,
      hints: {
        loopbackOnly: true as const,
        lnaRequired: false as const,
        browserProbeMayRequireLna: true as const,
      },
    }
    fake.invoke.mockResolvedValueOnce(status)
    const api = createDesktopApi(fake.ipc)

    await expect(api.getLoopbackStatus()).resolves.toEqual(status)
    expect(fake.invoke).toHaveBeenCalledWith(IPC_GET_LOOPBACK_STATUS)
  })
})
