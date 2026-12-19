import { describe, expect, it } from 'vitest'
import {
  cloneRequestState,
  createRequestState,
  isStaleAttempt,
  spendRetry,
  totalAttempts,
  withSentSession,
} from './request-state'

describe('request-state：每类一次 + 总预算 + 不可变', () => {
  it('每个 RetryKind 默认最多扣一次，重复调用返回 null 且不改原 state', () => {
    const initial = createRequestState()
    const once = spendRetry(initial, 'refresh')
    expect(once).not.toBeNull()
    expect(once!.attempts).toEqual({ refresh: 1 })
    expect(initial.attempts).toEqual({})
    expect(totalAttempts(initial)).toBe(0)
    expect(totalAttempts(once!)).toBe(1)

    expect(spendRetry(once!, 'refresh')).toBeNull()
    // 其它 kind 仍有自己的预算（每类一次，互不挤占）
    const sign = spendRetry(once!, 'sign')
    expect(sign!.attempts).toEqual({ refresh: 1, sign: 1 })
    // 原对象未被修改
    expect(once!.attempts).toEqual({ refresh: 1 })
  })

  it('总预算默认 5：五类各扣一次后，第六类再也扣不出来（防畸形链）', () => {
    let state = createRequestState()
    for (const kind of ['refresh', 'sign', 'cap', 'stepUp', 'deviceReset'] as const) {
      const next = spendRetry(state, kind)
      expect(next).not.toBeNull()
      state = next!
    }
    expect(totalAttempts(state)).toBe(5)
    expect(spendRetry(state, 'crypto')).toBeNull()
    expect(spendRetry(state, 'duplicateAuth')).toBeNull()
  })

  it('maxTotalAttempts 可覆盖（请求级 / runtime 配置）', () => {
    const state = createRequestState({ maxTotalAttempts: 2 })
    const a = spendRetry(state, 'refresh')!
    const b = spendRetry(a, 'sign')!
    expect(b.attempts).toEqual({ refresh: 1, sign: 1 })
    expect(spendRetry(b, 'cap')).toBeNull()
  })

  it('cloneRequestState 生成独立 attempts 对象（共享 config 的两个消费者互不串预算）', () => {
    const state = createRequestState({
      attempts: { refresh: 1 },
      sentAccessToken: 'AT1',
      encrypted: true,
      plainBody: { a: 1 },
    })
    const clone = cloneRequestState(state)
    expect(clone).not.toBe(state)
    expect(clone.attempts).not.toBe(state.attempts)
    expect(clone.attempts).toEqual({ refresh: 1 })
    expect(clone.plainBody).toEqual({ a: 1 })
    const spent = spendRetry(clone, 'sign')
    expect(spent!.attempts).toEqual({ refresh: 1, sign: 1 })
    expect(state.attempts).toEqual({ refresh: 1 })
  })

  it('withSentSession 更新 sentAccessToken / sentSessionVersion（重放后按当前会话刷新）', () => {
    const state = withSentSession(createRequestState(), { accessToken: 'AT2', sessionVersion: 2 })
    expect(state.sentAccessToken).toBe('AT2')
    expect(state.sentSessionVersion).toBe(2)
    expect(createRequestState().sentAccessToken).toBeNull()
  })
})

describe('isStaleAttempt：陈旧会话守卫', () => {
  const sent = withSentSession(createRequestState(), { accessToken: 'AT1', sessionVersion: 1 })

  it('发出 AT 与当前 AT 相同 → 不 stale', () => {
    expect(isStaleAttempt(sent, { accessToken: 'AT1', version: 1 })).toBe(false)
  })

  it('发出后 AT 变了（刷新 / 换号）→ stale（不得 refresh / 重放 / 清态 / toast）', () => {
    expect(isStaleAttempt(sent, { accessToken: 'AT2', version: 2 })).toBe(true)
    expect(isStaleAttempt(sent, { accessToken: 'AT1', version: 2 })).toBe(true)
  })

  it('发出后会话已清（当前无 AT）→ stale（迟到 401 不再清一次 / 不再重复 signout）', () => {
    expect(isStaleAttempt(sent, { accessToken: '', version: 3 })).toBe(true)
    expect(isStaleAttempt(sent, { accessToken: null, version: null })).toBe(true)
  })

  it('发出时匿名、当前仍匿名 → 不 stale（40109 登录自愈 / 恢复期 40102 仍要处理）', () => {
    const anonymous = createRequestState({ sentAccessToken: null, sentSessionVersion: 1 })
    expect(isStaleAttempt(anonymous, { accessToken: '', version: 1 })).toBe(false)
    expect(isStaleAttempt(anonymous, null)).toBe(false)
  })

  it('发出时匿名、当前已登录 → stale（旧匿名请求的错误不得影响新会话）', () => {
    expect(isStaleAttempt(createRequestState(), { accessToken: 'AT9', version: 9 })).toBe(true)
  })

  it('version 缺失时只比 AT 字符串', () => {
    const noVersion = withSentSession(createRequestState(), {
      accessToken: 'AT1',
      sessionVersion: null,
    })
    expect(isStaleAttempt(noVersion, { accessToken: 'AT1', version: 42 })).toBe(false)
    expect(isStaleAttempt(noVersion, { accessToken: 'AT2' })).toBe(true)
  })
})
