import type {
  ISessionKeySyncChannel,
  ISessionKeySyncChannelFactory,
} from '@/store/modules/user/session-key-sync'
import { describe, expect, it, vi } from 'vitest'
import { createSessionKeySync } from '@/store/modules/user/session-key-sync'

type MessageListener = (event: { data: unknown }) => void

/** 同源多标签页的 BroadcastChannel 替身：postMessage 只投递给**其它**实例。 */
function createChannelBus() {
  class FakeChannel implements ISessionKeySyncChannel {
    private listeners = new Set<MessageListener>()
    closed = false

    constructor(private readonly publishToBus: (sender: FakeChannel, message: unknown) => void) {}

    addEventListener(_type: 'message', listener: MessageListener): void {
      this.listeners.add(listener)
    }

    removeEventListener(_type: 'message', listener: MessageListener): void {
      this.listeners.delete(listener)
    }

    postMessage(message: unknown): void {
      if (this.closed) return
      this.publishToBus(this, message)
    }

    close(): void {
      this.closed = true
    }

    deliver(data: unknown): void {
      for (const listener of this.listeners) listener({ data })
    }
  }

  const channels: FakeChannel[] = []

  const publish = (sender: FakeChannel, message: unknown): void => {
    const payload = structuredClone(message)
    for (const channel of channels) {
      if (channel === sender || channel.closed) continue
      setTimeout(() => channel.deliver(payload), 0)
    }
  }

  const factory: ISessionKeySyncChannelFactory = () => {
    const channel = new FakeChannel(publish)
    channels.push(channel)
    return channel
  }

  return { channels, factory }
}

function wait(ms = 5) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function createPeer(bus: ReturnType<typeof createChannelBus>, sessionKey = '') {
  const state = {
    sessionKey,
    signedOut: vi.fn(),
    applied: [] as string[],
  }

  const sync = createSessionKeySync(
    {
      getSessionKey: () => state.sessionKey,
      applySessionKey: (key) => {
        state.applied.push(key)
        state.sessionKey = key
      },
      onSignedOut: state.signedOut,
    },
    { channelFactory: bus.factory },
  )

  return { state, sync }
}

describe('session-key-sync（BroadcastChannel，只传 sessionKey）', () => {
  it('新标签页 request 能拿到已打开标签页的 sessionKey', async () => {
    const bus = createChannelBus()
    const opener = createPeer(bus, 'session-key-1')
    const newTab = createPeer(bus)

    const requested = await newTab.sync.requestSessionKey(100)

    expect(requested).toBe('session-key-1')
    expect(newTab.state.applied).toEqual(['session-key-1'])

    opener.sync.dispose()
    newTab.sync.dispose()
  })

  it('登录 / 刷新 publish 后其它标签页应用同一个 sessionKey', async () => {
    const bus = createChannelBus()
    const first = createPeer(bus, 'session-key-1')
    const second = createPeer(bus, 'session-key-1')

    first.sync.publishSessionKey('session-key-2')
    await wait()

    expect(second.state.applied).toEqual(['session-key-2'])

    first.sync.dispose()
    second.sync.dispose()
  })

  it('登出广播让其它标签页执行本地清理（不重发广播）', async () => {
    const bus = createChannelBus()
    const first = createPeer(bus, 'session-key-1')
    const second = createPeer(bus, 'session-key-1')

    first.sync.publishSignout()
    await wait()

    expect(second.state.signedOut).toHaveBeenCalledTimes(1)

    first.sync.dispose()
    second.sync.dispose()
  })

  it('无其它标签页响应时按超时返回 null（调用方回登录页）', async () => {
    const bus = createChannelBus()
    const lonely = createPeer(bus)

    const requested = await lonely.sync.requestSessionKey(10)

    expect(requested).toBeNull()
    expect(lonely.state.applied).toEqual([])

    lonely.sync.dispose()
  })

  it('dispose 后不再接收广播', async () => {
    const bus = createChannelBus()
    const first = createPeer(bus, 'session-key-1')
    const second = createPeer(bus, 'session-key-1')

    second.sync.dispose()
    first.sync.publishSessionKey('session-key-2')
    await wait()

    expect(second.state.applied).toEqual([])

    first.sync.dispose()
  })
})
