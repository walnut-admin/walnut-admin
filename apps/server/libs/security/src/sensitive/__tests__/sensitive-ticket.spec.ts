import { describe, expect, it } from 'vitest'
import {
  canonicalizeSensitiveBody,
  generateSensitiveChallengeId,
  generateSensitiveTicket,
  hashSensitiveRequestBody,
  hashSensitiveResource,
  hashSensitiveTicket,
  isSensitiveChallengeId,
  isSensitiveTicketFormat,
  readSensitiveTicketEmbeddedExpiry,
  readSensitiveTicketHeader,
  resolveSensitiveAction,
  SENSITIVE_TICKET_TTL_SECONDS,
  SENSITIVE_TICKET_USED_TTL_SECONDS,
  sensitiveChallengeKey,
  sensitiveTicketKey,
  sensitiveTicketRef,
  sensitiveTicketUsedKey,
} from '../sensitive-ticket'

describe('sensitive-ticket 纯函数：绑定 hash 的确定性', () => {
  it('对象 key 顺序无关：同逻辑 body 不同键序 → 同 hash（换 body 才变）', () => {
    const a = hashSensitiveRequestBody({ b: 2, a: { y: 1, x: 2 }, list: [1, { k: 'v' }] })
    const b = hashSensitiveRequestBody({ list: [1, { k: 'v' }], a: { x: 2, y: 1 }, b: 2 })
    expect(a).toBe(b)
    expect(a).not.toBe(hashSensitiveRequestBody({ b: 2, a: { x: 2, y: 1 }, list: [1] }))
  })

  it('数组保序（[1,2] ≠ [2,1]）；空 body 与 {} / null 稳定区分', () => {
    expect(hashSensitiveRequestBody([1, 2])).not.toBe(hashSensitiveRequestBody([2, 1]))
    expect(canonicalizeSensitiveBody(undefined)).toBe('null')
    expect(canonicalizeSensitiveBody(null)).toBe('null')
    expect(hashSensitiveRequestBody({})).toBe(hashSensitiveRequestBody({}))
  })

  it('字符串与数字/布尔不混淆；undefined 字段按 JSON 语义省略', () => {
    expect(hashSensitiveRequestBody({ v: '1' })).not.toBe(hashSensitiveRequestBody({ v: 1 }))
    expect(hashSensitiveRequestBody({ v: undefined, a: 1 })).toBe(
      hashSensitiveRequestBody({ a: 1 }),
    )
    expect(hashSensitiveRequestBody({ v: true })).not.toBe(hashSensitiveRequestBody({ v: 'true' }))
  })

  it('resource hash 覆盖 path 参数与 query（换资源 / 换 query 都变）', () => {
    const base = hashSensitiveResource({
      params: { type: 'emailAddress', purpose: 'security' },
      query: {},
    })
    expect(base).not.toBe(
      hashSensitiveResource({ params: { type: 'phoneNumber', purpose: 'security' }, query: {} }),
    )
    expect(base).not.toBe(
      hashSensitiveResource({ params: { type: 'emailAddress', purpose: 'login' }, query: {} }),
    )
    expect(base).not.toBe(
      hashSensitiveResource({
        params: { type: 'emailAddress', purpose: 'security' },
        query: { reason: 'x' },
      }),
    )
  })

  it('action 优先 route pattern；无 route 时回落 handler；不同端点 action 不同', () => {
    expect(
      resolveSensitiveAction({
        method: 'delete',
        path: '/api/v1/system/user/identity/unbind/emailAddress/security',
        route: { path: '/api/v1/system/user/identity/unbind/:type/:purpose' },
      }),
    ).toBe('DELETE /api/v1/system/user/identity/unbind/:type/:purpose')

    expect(
      resolveSensitiveAction(
        { method: 'POST', path: '/x' },
        'AuthOpaqueUserController.changePasswordFinish',
      ),
    ).toBe('POST AuthOpaqueUserController.changePasswordFinish')

    // 即使实际 path 不同，route pattern 相同的同 handler 重放仍匹配（初始 / 重放同一路由）。
    expect(
      resolveSensitiveAction({
        method: 'DELETE',
        path: '/api/v1/system/user/identity/unbind/emailAddress/security',
        route: { path: '/api/v1/system/user/identity/unbind/:type/:purpose' },
      }),
    ).not.toBe(
      resolveSensitiveAction({
        method: 'DELETE',
        path: '/api/v1/system/user/identity/oauth/unbind/github',
        route: { path: '/api/v1/system/user/identity/oauth/unbind/:provider' },
      }),
    )
  })
})

describe('sensitive-ticket 格式：随机性 / 过期内嵌 / hash 存储 / 头读取', () => {
  it('ticket 随机部分 256bit（43 字符 base64url）且每次不同；前缀 + 内嵌 expiresAt 可回读', () => {
    const expiresAt = Date.now() + SENSITIVE_TICKET_TTL_SECONDS * 1000
    const t1 = generateSensitiveTicket(expiresAt)
    const t2 = generateSensitiveTicket(expiresAt)

    expect(t1).not.toBe(t2)
    expect(isSensitiveTicketFormat(t1)).toBe(true)
    expect(t1.startsWith(`st_${expiresAt.toString(36)}_`)).toBe(true)
    // base64url 随机段本身可以含 `_`，不能用 `_` 分列；用完整格式正则捕获。
    expect(/^st_[0-9a-z]+_([\w-]+)$/.exec(t1)?.[1]?.length).toBe(43)
    expect(readSensitiveTicketEmbeddedExpiry(t1)).toBe(expiresAt)
  })

  it('tamper 内嵌过期时间 / 随机段 → 不再匹配原 hash、格式校验失败', () => {
    const expiresAt = Date.now() + 45_000
    const ticket = generateSensitiveTicket(expiresAt)
    const randomPart = /^st_[0-9a-z]+_([\w-]+)$/.exec(ticket)?.[1] ?? ''
    const tampered = `st_${(expiresAt + 3_600_000).toString(36)}_${randomPart}`
    expect(hashSensitiveTicket(tampered)).not.toBe(hashSensitiveTicket(ticket))
    expect(isSensitiveTicketFormat('st_bad')).toBe(false)
    expect(isSensitiveTicketFormat('')).toBe(false)
    expect(isSensitiveTicketFormat('not-a-ticket')).toBe(false)
  })

  it('redis key 用 sha256(ticket)，不包含 ticket 原文；used 墓碑 key 与 ticket key 不同', () => {
    const ticket = generateSensitiveTicket(Date.now() + 45_000)
    const hashed = hashSensitiveTicket(ticket)
    expect(hashed).toMatch(/^[0-9a-f]{64}$/)
    expect(sensitiveTicketKey(ticket)).toBe(`SECURITY:SENSITIVE:TICKET:${hashed}`)
    expect(sensitiveTicketKey(ticket)).not.toContain(ticket)
    expect(sensitiveTicketUsedKey(ticket)).toBe(`SECURITY:SENSITIVE:TICKET:USED:${hashed}`)
    expect(sensitiveTicketUsedKey(ticket)).not.toBe(sensitiveTicketKey(ticket))
    expect(sensitiveTicketRef(ticket)).toBe(hashed.slice(0, 12))
    expect(SENSITIVE_TICKET_USED_TTL_SECONDS).toBeGreaterThan(SENSITIVE_TICKET_TTL_SECONDS)
  })

  it('challengeId 格式（128bit 随机）；challenge key 不冲突', () => {
    const c1 = generateSensitiveChallengeId()
    const c2 = generateSensitiveChallengeId()
    expect(c1).not.toBe(c2)
    expect(isSensitiveChallengeId(c1)).toBe(true)
    expect(isSensitiveChallengeId('sc_short')).toBe(false)
    expect(sensitiveChallengeKey(c1)).toBe(`SECURITY:SENSITIVE:CHALLENGE:${c1}`)
  })

  it('header 读取：大小写不敏感、数组取首项、trim、超长或无值视为缺失', () => {
    expect(readSensitiveTicketHeader({ 'x-sign-ticket': ' st_a ' })).toBe('st_a')
    expect(readSensitiveTicketHeader({ 'X-Sign-Ticket': ['st_b', 'st_c'] })).toBe('st_b')
    expect(readSensitiveTicketHeader({})).toBeUndefined()
    expect(readSensitiveTicketHeader({ 'x-sign-ticket': '' })).toBeUndefined()
    expect(readSensitiveTicketHeader({ 'x-sign-ticket': 'x'.repeat(200) })).toBeUndefined()
    expect(readSensitiveTicketHeader(null)).toBeUndefined()
  })
})
