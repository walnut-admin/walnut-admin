import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { MiniAppSignService } from '../miniapp-sign.service'

/**
 * 小程序 per-session signKey：
 * - signKey = hex(会话根密钥的 SHA-256)；Redis 记录**不含明文密钥**；
 * - `X-Sign = hex(HMAC-SHA256(raw, sessionKeyHash))`；
 * - 绑定 user/device/session；过期 / 会话不存在 / 记录缺失一律 false。
 */

const USER_ID = 'user-1'
const DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
const SESSION_ID = 'abcdef0123456789abcdef0123456789'
const SESSION_HASH = createHash('sha256').update('session-root-key').digest()

function makeCache() {
  const store = new Map<string, unknown>()
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown, _options: { ttl: number }) => {
      store.set(key, value)
    }),
    del: vi.fn(async (key: string) => {
      const value = store.get(key) ?? null
      store.delete(key)
      return value
    }),
    keysByPattern: vi.fn(async (pattern: string) => {
      const prefix = pattern.replace(/\*$/, '')
      return [...store.keys()].filter((key) => key.startsWith(prefix))
    }),
  }
}

function makeService(options: { sessionHash?: Buffer | null } = {}) {
  const cache = makeCache()
  const authSessionService = {
    getAuthSessionKeyHash: vi.fn(async () =>
      options.sessionHash === undefined ? SESSION_HASH : options.sessionHash,
    ),
  }
  const service = new MiniAppSignService(cache as never, authSessionService as never)
  return { service, cache, authSessionService }
}

async function issue(service: MiniAppSignService) {
  return service.issue({
    userId: USER_ID,
    deviceId: DEVICE_ID,
    sessionId: SESSION_ID,
    ttlSeconds: 600,
  })
}

describe('miniAppSignService.issue', () => {
  it('signKey = hex(会话 hash)；Redis 记录只有 keyHash + 归属，不含明文', async () => {
    const { service, cache } = makeService()
    const issued = await issue(service)

    expect(issued.signKey).toBe(SESSION_HASH.toString('hex'))
    expect(issued.expiresAt).toBeGreaterThan(Date.now())

    const record = cache.store.get(`SECURITY:SIGN:MINIAPP:${issued.signKeyId}`) as Record<
      string,
      unknown
    >
    expect(record).toMatchObject({
      userId: USER_ID,
      deviceId: DEVICE_ID,
      sessionId: SESSION_ID,
      keyHash: createHash('sha256').update(issued.signKey, 'utf8').digest('hex'),
    })
    expect(JSON.stringify(record)).not.toContain(issued.signKey)
  })

  it('tTL 至少 1 秒（脏配置防呆）', async () => {
    const { service, cache } = makeService()
    await service.issue({
      userId: USER_ID,
      deviceId: DEVICE_ID,
      sessionId: SESSION_ID,
      ttlSeconds: 0,
    })
    const setCall = cache.set.mock.calls[0]
    expect((setCall?.[2] as { ttl: number }).ttl).toBe(1)
  })

  it('会话不存在 → 40101（不签出无法验证的密钥）', async () => {
    const { service } = makeService({ sessionHash: null })
    await expect(issue(service)).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
  })
})

describe('miniAppSignService.verify', () => {
  it('hMAC 正确且归属一致 → true', async () => {
    const { service } = makeService()
    const issued = await issue(service)
    const raw = 'GET|/auth/wechat/status||timestamp=1|nonce=abc|ua=walnut-miniapp'
    const signature = createHmac('sha256', SESSION_HASH.toString('hex'))
      .update(raw, 'utf8')
      .digest('hex')

    await expect(
      service.verify({
        signKeyId: issued.signKeyId,
        signature,
        raw,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(true)
  })

  it('签名错误 / 归属不符 / 记录缺失 → false', async () => {
    const { service } = makeService()
    const issued = await issue(service)
    const raw = 'GET|/x||timestamp=1|nonce=abc|ua=walnut-miniapp'

    await expect(
      service.verify({
        signKeyId: issued.signKeyId,
        signature: 'a'.repeat(64),
        raw,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(false)

    await expect(
      service.verify({
        signKeyId: issued.signKeyId,
        signature: createHmac('sha256', SESSION_HASH.toString('hex')).update(raw).digest('hex'),
        raw,
        userId: 'other-user',
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(false)

    await expect(
      service.verify({
        signKeyId: 'missing',
        signature: 'a'.repeat(64),
        raw,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(false)
  })

  it('过期记录 → false；会话 hash 消失 → false', async () => {
    const { service, cache, authSessionService } = makeService()
    const issued = await issue(service)
    const recordKey = `SECURITY:SIGN:MINIAPP:${issued.signKeyId}`
    const record = cache.store.get(recordKey) as Record<string, unknown>
    cache.store.set(recordKey, { ...record, expiresAt: Date.now() - 1 })

    const raw = 'GET|/x||timestamp=1|nonce=abc|ua=walnut-miniapp'
    const signature = createHmac('sha256', SESSION_HASH.toString('hex')).update(raw).digest('hex')

    await expect(
      service.verify({
        signKeyId: issued.signKeyId,
        signature,
        raw,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(false)

    // 未过期的记录 + 会话 hash 读不到（会话已撤销）→ false
    const issued2 = await issue(service)
    authSessionService.getAuthSessionKeyHash.mockResolvedValueOnce(null)
    await expect(
      service.verify({
        signKeyId: issued2.signKeyId,
        signature,
        raw,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(false)
  })

  it('kid / signature 格式非法 → false 且不查缓存（防 Redis key 拼接歧义 / 非 hex 签名）', async () => {
    const { service, cache } = makeService()
    const issued = await issue(service)
    const raw = 'GET|/x||timestamp=1|nonce=abc|ua=walnut-miniapp'
    const validSignature = createHmac('sha256', SESSION_HASH.toString('hex'))
      .update(raw, 'utf8')
      .digest('hex')
    cache.get.mockClear()

    const base = {
      raw,
      userId: USER_ID,
      deviceId: DEVICE_ID,
      sessionId: SESSION_ID,
    }

    for (const signKeyId of [
      '',
      'bad.kid',
      'bad kid',
      'kid\r\nX-Evil: 1',
      'a'.repeat(65),
      '密钥',
    ]) {
      await expect(service.verify({ ...base, signKeyId, signature: validSignature })).resolves.toBe(
        false,
      )
    }

    for (const signature of [
      '',
      'not-hex',
      'a'.repeat(63),
      'a'.repeat(65),
      `${validSignature}.extra`,
      'g'.repeat(64),
    ]) {
      await expect(
        service.verify({ ...base, signKeyId: issued.signKeyId, signature }),
      ).resolves.toBe(false)
    }

    expect(cache.get).not.toHaveBeenCalled()
  })

  it('signature 大小写 hex 均按同一字节比对（旧客户端 / 迁移容忍）', async () => {
    const { service } = makeService()
    const issued = await issue(service)
    const raw = 'GET|/x||timestamp=1|nonce=abc|ua=walnut-miniapp'
    const signature = createHmac('sha256', SESSION_HASH.toString('hex'))
      .update(raw, 'utf8')
      .digest('hex')
      .toUpperCase()

    await expect(
      service.verify({
        signKeyId: issued.signKeyId,
        signature,
        raw,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
      }),
    ).resolves.toBe(true)
  })
})

describe('miniAppSignService.revokeForSession', () => {
  it('按会话删除全部记录与索引键', async () => {
    const { service, cache } = makeService()
    const first = await issue(service)
    const second = await issue(service)

    const removed = await service.revokeForSession(SESSION_ID)

    expect(removed).toBe(2)
    expect(cache.store.has(`SECURITY:SIGN:MINIAPP:${first.signKeyId}`)).toBe(false)
    expect(cache.store.has(`SECURITY:SIGN:MINIAPP:${second.signKeyId}`)).toBe(false)
    expect([...cache.store.keys()].filter((key) => key.includes('SESSION:'))).toHaveLength(0)
  })
})
