import type { IWalnutAdminClientType } from '@walnut/contract'
import { createHash, randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionWechatBindTicketInvalid } from '@walnut-server/exceptions/business/auth'
import { ClientType } from '@walnut/contract'

/** bindTicket 的 300 秒有效期（计划 §3.2） */
export const WECHAT_BIND_TICKET_TTL_SECONDS = 300

export interface IWechatBindTicketPayload {
  appId: string
  openid: string
  unionid: string | null
  deviceId: string
  clientType: IWalnutAdminClientType
}

/**
 * 小程序绑定票据（`/auth/wechat/login` → `/auth/wechat/phone` 之间的一次性凭据）。
 *
 * 安全口径：
 * - 原文只在响应里回给客户端一次；Redis 键是 **SHA-256(ticket)**，值里也不含原文；
 * - TTL 300 秒；消费用 `GETDEL` 原子一次（并发重放只有一个赢家）；
 * - 绑定 `appId + openid + unionid + deviceId + clientType`；设备不符同 40135。
 */
@Injectable()
export class WechatTicketService {
  constructor(private readonly cacheService: AppTechCacheService) {}

  private ticketCacheKey(ticketHash: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_WECHAT_BIND_TICKET}:${ticketHash}`
  }

  private hashTicket(ticket: string): string {
    return createHash('sha256').update(ticket, 'utf8').digest('hex')
  }

  /** 签发 bindTicket：返回原文（仅此一次），Redis 只存 hash 键 + payload */
  async issue(payload: IWechatBindTicketPayload): Promise<string> {
    const ticket = randomBytes(32).toString('base64url')

    await this.cacheService.set(this.ticketCacheKey(this.hashTicket(ticket)), payload, {
      t: 'auth',
      ttl: WECHAT_BIND_TICKET_TTL_SECONDS,
    })

    return ticket
  }

  /**
   * 消费 bindTicket（GETDEL 原子一次）。
   * 缺失 / 已用 / 设备不符 / 端不符一律 40135 —— 不区分原因（防探测）。
   */
  async consume(
    ticket: string,
    expected: { deviceId: string; clientType: IWalnutAdminClientType },
  ): Promise<IWechatBindTicketPayload> {
    if (ticket === '') {
      throw new WalnutAdminExceptionWechatBindTicketInvalid()
    }

    const payload = await this.cacheService.take<IWechatBindTicketPayload>(
      this.ticketCacheKey(this.hashTicket(ticket)),
    )

    if (payload === null) {
      throw new WalnutAdminExceptionWechatBindTicketInvalid()
    }

    if (
      payload.deviceId !== expected.deviceId ||
      payload.clientType !== expected.clientType ||
      payload.clientType !== ClientType.MINIAPP
    ) {
      throw new WalnutAdminExceptionWechatBindTicketInvalid()
    }

    return payload
  }
}
