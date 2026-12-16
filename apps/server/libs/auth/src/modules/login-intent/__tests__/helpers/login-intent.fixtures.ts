import type { AppTechCacheService } from '@walnut-server/cache'
import type { ILoginIntentRecord } from '../../login-intent.types'
import { getWalnutAdminCacheKey } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { ClientType, Realm } from '@walnut/contract'
import { LoginIntentTicketService } from '../../login-intent.ticket.service'
import { hashLoginIntentHandle, LoginIntentKind } from '../../login-intent.types'
import { FakeLoginIntentRedis } from './login-intent.fake-redis'

/** 固定时钟起点（假 Date）；边界测试只改系统时间，不改服务实现 */
export const T0 = Date.UTC(2026, 0, 1, 0, 0, 0)

export function readRecord(redis: FakeLoginIntentRedis, key: string): ILoginIntentRecord {
  return JSON.parse(redis.getRaw(key) ?? '{}') as ILoginIntentRecord
}

export const WEB_CONTEXT = {
  deviceId: 'd1_0123456789abcdef0123456789abcdef',
  clientType: ClientType.ADMIN_WEB,
  origin: 'https://admin.example.com',
  uaLabel: 'Chrome 142 / macOS',
  region: '中国 上海',
  ipHash: 'a'.repeat(64),
}

export const CONFIRMER = {
  userId: 'u_1',
  realm: Realm.ADMIN,
  deviceId: 'd1_fedcba9876543210fedcba9876543210',
  clientType: ClientType.MOBILE_APP,
  sid: 'sid_1',
}

export function makeService() {
  const redis = new FakeLoginIntentRedis()
  const cacheService = { redis } as unknown as AppTechCacheService
  return {
    redis,
    service: new LoginIntentTicketService(cacheService),
  }
}

export function stateKey(handle: string): string {
  return getWalnutAdminCacheKey(
    WalnutAdminConstAppCacheKeys.AUTH_INTENT_STATE.replace(
      '{idHash}',
      hashLoginIntentHandle(handle),
    ),
  )
}

export function verifierKey(handle: string): string {
  return getWalnutAdminCacheKey(
    WalnutAdminConstAppCacheKeys.AUTH_INTENT_VERIFIER.replace(
      '{idHash}',
      hashLoginIntentHandle(handle),
    ),
  )
}

export function attemptsKey(handle: string): string {
  return getWalnutAdminCacheKey(
    WalnutAdminConstAppCacheKeys.AUTH_INTENT_ATTEMPTS.replace(
      '{idHash}',
      hashLoginIntentHandle(handle),
    ),
  )
}

export function webIndexKey(webDeviceId: string): string {
  return getWalnutAdminCacheKey(`${WalnutAdminConstAppCacheKeys.AUTH_INTENT_WEB}:${webDeviceId}`)
}

/** 所有票键都必须落在 H0 的受保护前缀 `AUTH:INTENT:` 内 */
export function loginIntentCachePrefix(): string {
  return getWalnutAdminCacheKey(`${WalnutAdminConstAppCacheKeys.AUTH_INTENT}:`)
}

export async function createQr(
  service: LoginIntentTicketService,
  options: {
    replace?: boolean
    webDeviceId?: string
    targetRealm?: 'admin' | 'app' | null
  } = {},
) {
  const result = await service.create({
    kind: LoginIntentKind.QR,
    web: {
      ...WEB_CONTEXT,
      deviceId: options.webDeviceId ?? WEB_CONTEXT.deviceId,
    },
    replace: options.replace,
    targetRealm: options.targetRealm,
  })
  if (!result.ok) {
    throw new Error(`createQr failed: ${result.error.reason}`)
  }
  return result.value
}

export async function createDevice(
  service: LoginIntentTicketService,
  options: { replace?: boolean; webDeviceId?: string } = {},
) {
  const result = await service.create({
    kind: LoginIntentKind.DEVICE,
    web: {
      ...WEB_CONTEXT,
      deviceId: options.webDeviceId ?? WEB_CONTEXT.deviceId,
    },
    replace: options.replace,
  })
  if (!result.ok) {
    throw new Error(`createDevice failed: ${result.error.reason}`)
  }
  return result.value
}

export function qrHandle(ticket: string) {
  return { kind: LoginIntentKind.QR, ticket } as const
}

export function deviceHandle(intentId: string, verifier?: string) {
  return { kind: LoginIntentKind.DEVICE, intentId, verifier } as const
}
