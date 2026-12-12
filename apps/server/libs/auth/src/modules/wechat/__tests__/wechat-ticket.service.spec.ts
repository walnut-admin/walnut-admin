import { createHash } from 'node:crypto'
import { WalnutAdminExceptionWechatBindTicketInvalid } from '@walnut-server/exceptions/business/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WechatTicketService } from '../wechat-ticket.service'

/**
 * bindTicket：Redis 键是 SHA-256(ticket)，值绑定 appId/openid/unionid/deviceId/clientType；
 * GETDEL 一次性（第二次消费失败）；设备不符同 40135。
 */

const PAYLOAD = {
  appId: 'wx-test',
  openid: 'openid-1',
  unionid: 'union-1',
  deviceId: 'd1_0123456789abcdef0123456789abcdef',
  clientType: ClientType.MINIAPP,
}

function makeService() {
  const store = new Map<string, unknown>()
  const cache = {
    store,
    set: vi.fn(async (key: string, value: unknown, _options: { ttl: number }) => {
      store.set(key, value)
    }),
    take: vi.fn(async (key: string) => {
      const value = store.get(key) ?? null
      store.delete(key)
      return value
    }),
  }
  return { service: new WechatTicketService(cache as never), cache, store }
}

describe('wechatTicketService', () => {
  it('签发：原文只回一次，Redis 键是 SHA-256、TTL 300', async () => {
    const { service, cache, store } = makeService()
    const ticket = await service.issue(PAYLOAD)

    expect(ticket.length).toBeGreaterThan(20)
    const expectedKey = `AUTH:WECHAT:BIND_TICKET:${createHash('sha256')
      .update(ticket, 'utf8')
      .digest('hex')}`
    expect(store.get(expectedKey)).toEqual(PAYLOAD)
    expect([...store.keys()]).toEqual([expectedKey])
    expect(JSON.stringify([...store.entries()])).not.toContain(`"${ticket}"`)

    const setCall = cache.set.mock.calls[0]
    expect((setCall?.[2] as { ttl: number }).ttl).toBe(300)
  })

  it('消费一次成功；第二次（重放）→ 40135', async () => {
    const { service } = makeService()
    const ticket = await service.issue(PAYLOAD)

    await expect(
      service.consume(ticket, { deviceId: PAYLOAD.deviceId, clientType: ClientType.MINIAPP }),
    ).resolves.toEqual(PAYLOAD)

    await expect(
      service.consume(ticket, { deviceId: PAYLOAD.deviceId, clientType: ClientType.MINIAPP }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatBindTicketInvalid)
  })

  it('设备不符 / 端不符 → 40135（票据已被消费，不能二次使用）', async () => {
    const { service } = makeService()
    const first = await service.issue(PAYLOAD)

    await expect(
      service.consume(first, { deviceId: 'd1_other', clientType: ClientType.MINIAPP }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatBindTicketInvalid)

    const second = await service.issue(PAYLOAD)
    await expect(
      service.consume(second, { deviceId: PAYLOAD.deviceId, clientType: ClientType.ADMIN_WEB }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatBindTicketInvalid)
  })

  it('空票据 / 不存在票据 → 40135', async () => {
    const { service } = makeService()
    await expect(
      service.consume('', { deviceId: PAYLOAD.deviceId, clientType: ClientType.MINIAPP }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatBindTicketInvalid)
    await expect(
      service.consume('never-issued', {
        deviceId: PAYLOAD.deviceId,
        clientType: ClientType.MINIAPP,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatBindTicketInvalid)
  })
})
