import type {
  ResponseSignCheck,
  ResponseSignOutcome,
  ResponseSignPort,
} from '@walnut/request/types'
import { describe, expect, it } from 'vitest'
import { createV3AwareResponseSignPort } from './response-sign-v3'

/**
 * v3 请求上下文的响应签 fail-closed 适配（ADR 0055 §4.5）：响应签仍是 v2 信封（kResp HMAC），
 * 共享 verifier 在 v3 上下文（requestSignV2=false + requestNonce 存在）对白名单缺头会跳过 → 这里补
 * `failure='missing'`；非白名单 / sign-free / v2 请求 / base 已有结论时完全沿用。
 */

function check(overrides: Partial<ResponseSignCheck> = {}): ResponseSignCheck {
  return {
    method: 'GET',
    path: '/system/user/lock',
    status: 200,
    rawBody: '{"code":20000}',
    responseSignHeader: undefined,
    requestNonce: 'a'.repeat(32),
    requestSignV2: false,
    ...overrides,
  }
}

function basePort(outcome: ResponseSignOutcome): ResponseSignPort {
  return { check: () => outcome }
}

describe('createV3AwareResponseSignPort', () => {
  it('v3 上下文 + 白名单 + 缺响应签 → failure=missing（基座返回 skipped 也不放过）', async () => {
    const port = createV3AwareResponseSignPort(basePort({ verified: false, failure: null }))
    await expect(port.check(check())).resolves.toEqual({ verified: false, failure: 'missing' })
  })

  it('v2 请求上下文 / sign-free（无 nonce）/ 非白名单路径 → 沿用 base 结论（不改变既有语义）', async () => {
    const base = { verified: false, failure: null } as const
    const port = createV3AwareResponseSignPort(basePort(base))
    await expect(port.check(check({ requestSignV2: true }))).resolves.toEqual(base)
    await expect(
      port.check(check({ requestNonce: undefined, responseSignHeader: undefined })),
    ).resolves.toEqual(base)
    await expect(port.check(check({ path: '/system/user/me' }))).resolves.toEqual(base)
    await expect(port.check(check({ method: 'POST', path: '/auth/example' }))).resolves.toEqual(
      base,
    )
  })

  it('带响应签且验签通过 → 原样 verified；已失败（bad-signature / malformed）→ 原样透传', async () => {
    const verified = createV3AwareResponseSignPort(basePort({ verified: true, failure: null }))
    await expect(
      verified.check(check({ responseSignHeader: `v2.e1.${'a'.repeat(64)}` })),
    ).resolves.toEqual({ verified: true, failure: null })

    const bad = createV3AwareResponseSignPort(
      basePort({ verified: false, failure: 'bad-signature' }),
    )
    await expect(
      bad.check(check({ responseSignHeader: `v2.e1.${'a'.repeat(64)}` })),
    ).resolves.toEqual({ verified: false, failure: 'bad-signature' })
  })

  it('白名单判定按共享 contract（含大小写 / 尾斜杠归一）', async () => {
    const port = createV3AwareResponseSignPort(basePort({ verified: false, failure: null }))
    await expect(port.check(check({ path: '/System/User/Lock/' }))).resolves.toEqual({
      verified: false,
      failure: 'missing',
    })
    await expect(port.check(check({ path: '/system/policy-center' }))).resolves.toEqual({
      verified: false,
      failure: 'missing',
    })
  })
})
