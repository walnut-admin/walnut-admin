import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearKeepAlive, readKeepAlive } from './keep-alive'
import { createKeepAliveData } from './useKeepAlive'

afterEach(() => {
  clearKeepAlive()
})

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useKeepAliveData.invalidate（W-04）', () => {
  it('invalidate 调用 AbortSignal.abort 并丢弃在途请求的迟到结果 / 缓存写入', async () => {
    const gate = deferred<{ label: string }>()
    let receivedSignal: AbortSignal | undefined
    const fetcher = vi.fn((signal?: AbortSignal) => {
      receivedSignal = signal
      return gate.promise
    })

    const state = createKeepAliveData({ key: 'home:late', fetcher })
    const pending = state.load()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(receivedSignal?.aborted).toBe(false)

    state.invalidate()

    expect(receivedSignal?.aborted).toBe(true)
    expect(state.status.value).toBe('loading')
    expect(state.data.value).toBeUndefined()
    expect(state.refreshing.value).toBe(false)

    gate.resolve({ label: 'stale' })
    await pending

    // 迟到响应被丢弃：内存 data / 缓存 / 状态均保持失效后的初始值
    expect(state.data.value).toBeUndefined()
    expect(state.status.value).toBe('loading')
    expect(readKeepAlive('home:late')).toBeUndefined()
  })

  it('忽略 AbortSignal 的 fetcher 迟到成功 / 失败也不覆盖新请求', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    let call = 0
    const fetcher = vi.fn(() => (++call === 1 ? first.promise : second.promise))

    const state = createKeepAliveData({ key: 'home:race', fetcher })
    const oldRun = state.load()
    state.invalidate()

    const freshRun = state.load()
    expect(fetcher).toHaveBeenCalledTimes(2)

    // 旧请求先于新请求返回（成功）：不能覆盖
    first.resolve('old')
    await oldRun
    expect(state.data.value).toBeUndefined()
    expect(state.refreshing.value).toBe(true)

    second.resolve('fresh')
    await freshRun
    expect(state.data.value).toBe('fresh')
    expect(state.status.value).toBe('success')
    expect(state.refreshing.value).toBe(false)
    expect(readKeepAlive('home:race')).toBe('fresh')
  })

  it('invalidate 后旧请求失败不会把新页面切回 error', async () => {
    const gate = deferred<string>()
    const fetcher = vi.fn(() => gate.promise)
    const state = createKeepAliveData({ key: 'home:error', fetcher })
    const pending = state.load()
    state.invalidate()
    gate.reject(new Error('aborted'))

    await expect(pending).resolves.toBeUndefined()
    expect(state.status.value).toBe('loading')
    expect(state.errorMessage.value).toBe('')
    expect(state.data.value).toBeUndefined()
  })

  it('clearKeepAlive（会话边界）后迟到响应被代数丢弃：fetcher 不消费 signal 也安全', async () => {
    const gate = deferred<string>()
    // 模拟 getLocaleMessages：接收方忽略 signal，只返回普通 Promise
    const fetcher = vi.fn(() => gate.promise)
    const state = createKeepAliveData({ key: 'home:session', fetcher })
    const pending = state.load()

    clearKeepAlive()
    gate.resolve('after-logout')
    await pending

    expect(state.data.value).toBeUndefined()
    expect(state.status.value).toBe('loading')
    expect(readKeepAlive('home:session')).toBeUndefined()
  })
})
