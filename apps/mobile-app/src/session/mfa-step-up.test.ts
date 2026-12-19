import type { MfaStepUpRecord } from './mfa-step-up'
import type { StoredAuthSession } from './session'
import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { createMfaStepUpTracker, MFA_STEP_UP_STORAGE_KEY } from './mfa-step-up'
import { createMemoryStorage } from './storage'

const NOW_SEC = Math.floor(Date.now() / 1000)

function makeToken(payload: Record<string, unknown> = {}): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    userName: 'admin',
    userId: 'u1',
    realm: 'admin',
    sid: 'sid-1',
    mfaSetup: true,
    mfaVerified: false,
    exp: NOW_SEC + 3600,
    ...payload,
  })}.sig`
}

function makeSession(payload: Record<string, unknown> = {}): StoredAuthSession {
  return {
    accessToken: makeToken(payload),
    refreshToken: 'rt-1',
    sessionKey: 'sk-1',
    userName: 'admin',
  }
}

describe('mfaStepUpTracker · F3-R 会话级 step-up 标记', () => {
  it('verify 成功后标记当前 sid：同 sid 命中（含 refresh 换 AT），不同 sid 不命中', () => {
    const storage = createMemoryStorage()
    const tracker = createMfaStepUpTracker(storage)
    const session = makeSession({ sid: 'sid-1' })

    expect(tracker.isVerified(session)).toBe(false)
    expect(tracker.markVerified(session)).toBe(true)
    expect(tracker.isVerified(session)).toBe(true)

    const stored = JSON.parse(storage.getItem(MFA_STEP_UP_STORAGE_KEY) ?? '{}') as MfaStepUpRecord
    expect(stored.sid).toBe('sid-1')
    expect(stored.expiresAt).toBe((NOW_SEC + 3600) * 1000)

    // refresh 后仍是同一 sid、AT 仍 mfaVerified=false（trusted=false 轮换）：不能误伤
    const refreshed = makeSession({ sid: 'sid-1', exp: NOW_SEC + 7200, iat: NOW_SEC })
    expect(tracker.isVerified(refreshed)).toBe(true)

    // 另一个会话（新 sid）不能沿用旧标记
    expect(tracker.isVerified(makeSession({ sid: 'sid-other' }))).toBe(false)
  })

  it('标记随 AT exp 过期：过期后 fail-closed（服务端 verified 缓存同 TTL 语义）', () => {
    const storage = createMemoryStorage()
    const tracker = createMfaStepUpTracker(storage)
    const session = makeSession({ exp: NOW_SEC + 60 })

    tracker.markVerified(session)
    expect(tracker.isVerified(session, NOW_SEC * 1000)).toBe(true)
    expect(tracker.isVerified(session, (NOW_SEC + 60) * 1000 - 1)).toBe(true)
    expect(tracker.isVerified(session, (NOW_SEC + 60) * 1000)).toBe(false)
  })

  it('clear / 登出 / 新登录后不再命中；损坏记录与缺 sid/exp 的 AT 一律 fail-closed', () => {
    const storage = createMemoryStorage()
    const tracker = createMfaStepUpTracker(storage)
    const session = makeSession({ sid: 'sid-1' })

    tracker.markVerified(session)
    tracker.clear()
    expect(tracker.isVerified(session)).toBe(false)

    storage.setItem(MFA_STEP_UP_STORAGE_KEY, '{not-json')
    expect(tracker.isVerified(session)).toBe(false)

    storage.setItem(MFA_STEP_UP_STORAGE_KEY, JSON.stringify({ sid: '', expiresAt: NOW_SEC + 9999 }))
    expect(tracker.isVerified(session)).toBe(false)

    // AT 无 sid / 无 exp：不写标记（不把无法识别的会话误当已验证）
    expect(tracker.markVerified(makeSession({ sid: undefined }))).toBe(false)
    expect(tracker.markVerified(makeSession({ exp: undefined }))).toBe(false)
    expect(tracker.isVerified(null)).toBe(false)
    expect(tracker.isVerified(undefined)).toBe(false)
  })
})
