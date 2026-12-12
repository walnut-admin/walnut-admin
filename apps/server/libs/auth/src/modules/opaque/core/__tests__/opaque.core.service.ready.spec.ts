import { describe, expect, it } from 'vitest'
import { AuthOpaqueCoreService } from '../opaque.core.service'

/**
 * 冷启动首请求与 OPAQUE wasm 初始化的竞态收口。
 * 判据不是「onModuleInit 里有一行 opaque.ready」（那只是源码事实），而是**行为**：
 * 1) 就绪接缝被调用**恰好一次**；
 * 2) `onModuleInit` 返回的 Promise 在 ready 兑现**之前**不 resolve —— 证明它真的在 await，
 * 而不是发起一次即发即忘的调用。
 */

function createDeferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function createProbe() {
  const gate = createDeferred()
  let calls = 0

  /** 只覆盖就绪接缝，其余行为（配置读取）全走真实实现 */
  class ReadyProbeCoreService extends AuthOpaqueCoreService {
    protected override async opaqueReady(): Promise<void> {
      calls += 1
      await gate.promise
    }
  }

  const service = new ReadyProbeCoreService(
    {} as never,
    {
      get: (key: string) =>
        key === 'jwt.opaque.secret'
          ? 'spec-server-setup'
          : key === 'app.name'
            ? 'spec-app'
            : undefined,
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { bumpVersion: async () => 1 } as never,
    {
      assertIdentifierNotLocked: async () => undefined,
      clearIdentifierFailures: async () => undefined,
    },
  )

  return { service, readyCalls: () => calls, release: gate.resolve }
}

describe('opaque.core.onModuleInit：等待 wasm 就绪（P2 冷启动竞态）', () => {
  it('调用就绪接缝恰好一次，且 ready 兑现前 onModuleInit 不 resolve', async () => {
    const probe = createProbe()
    let settled = false
    const init = probe.service.onModuleInit().finally(() => {
      settled = true
    })

    // 同步部分已执行：接缝被调用一次
    expect(probe.readyCalls()).toBe(1)
    expect(settled).toBe(false)

    // 再放一轮微任务：gate 未兑现 ⇒ 仍未 resolve（即发即忘的写法会在这里露出）
    await Promise.resolve()
    expect(settled).toBe(false)

    probe.release()
    await init
    expect(settled).toBe(true)
  })

  it('真实实现（不覆盖接缝）的 onModuleInit 能完成 —— 真实 opaque.ready 路径可用', async () => {
    const service = new AuthOpaqueCoreService(
      {} as never,
      {
        get: (key: string) =>
          key === 'jwt.opaque.secret'
            ? 'spec-server-setup'
            : key === 'app.name'
              ? 'spec-app'
              : undefined,
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { bumpVersion: async () => 1 } as never,
      {
        assertIdentifierNotLocked: async () => undefined,
        clearIdentifierFailures: async () => undefined,
      },
    )

    await expect(service.onModuleInit()).resolves.toBeUndefined()
  })
})
