import { afterEach, describe, expect, it, vi } from 'vitest'

import { withErrorBoundary } from '../error-boundary'

describe('withErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('透传参数，成功时保留 resolve 值与 promise 形态', async () => {
    const handler = vi.fn(async (first: number, second: string) => `${first}:${second}`)
    const wrapped = withErrorBoundary('onDemo', handler)

    const result = wrapped(1, 'x')

    expect(result).toBeInstanceOf(Promise)
    await expect(result).resolves.toBe('1:x')
    expect(handler).toHaveBeenCalledWith(1, 'x')
  })

  it('接住 rejection：打带处理器名的日志并返回 undefined', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('boom')
    const wrapped = withErrorBoundary('onDemo', async () => {
      throw failure
    })

    await expect(wrapped()).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalledWith('[event-handler] onDemo', failure)
  })

  it('成功时不做日志', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapped = withErrorBoundary('onDemo', async () => 'ok')

    await expect(wrapped()).resolves.toBe('ok')
    expect(errorSpy).not.toHaveBeenCalled()
  })
})
