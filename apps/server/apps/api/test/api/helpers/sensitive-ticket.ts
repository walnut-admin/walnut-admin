import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppTechRedisService } from '@walnut-server/cache'
import {
  generateSensitiveTicket,
  SENSITIVE_TICKET_TTL_SECONDS,
  sensitiveChallengeKey,
  sensitiveTicketKey,
} from '@walnut-server/security/sensitive/sensitive-ticket'

/**
 * 测试夹具：从真实 40119 响应的 `meta.challengeId` 直接读取服务端 challenge 记录，并按
 * 「验证成功分支」相同的结构写入一次性 ticket（只给**不测试验证流程**的既有用例用，
 * 例如 user-identity / policy-center 等 spec 的其它断言）。
 *
 * 安全流程本身的用例（`sensitive-ticket.api-spec.ts`）走真实
 * `POST /security/sensitive/verify`，不使用本夹具。
 */
export interface TestSensitiveChallengeRecord {
  challengeId?: string
  userId: string
  deviceId: string
  sid: string
  realm: string
  action: string
  resourceHash: string
  bodyHash: string
  level: string
  operationType: string
  expiresAt?: number
}

export async function readSensitiveChallengeForTest(
  app: NestExpressApplication,
  challengeId: string,
): Promise<TestSensitiveChallengeRecord | null> {
  const redis = app.get(AppTechRedisService).getClient()
  const raw = await redis.get(sensitiveChallengeKey(challengeId))
  if (raw === null || raw === undefined) return null
  try {
    return JSON.parse(raw) as TestSensitiveChallengeRecord
  } catch {
    return null
  }
}

/** 按服务端 ticket 存储格式写入一张与 challenge 绑定完全一致的一次性票（TTL 45s）。 */
export async function issueSensitiveTicketFromChallenge(
  app: NestExpressApplication,
  challengeId: string,
  options: { expiresAt?: number } = {},
): Promise<string | null> {
  const challenge = await readSensitiveChallengeForTest(app, challengeId)
  if (challenge === null) return null

  const now = Date.now()
  const expiresAt = options.expiresAt ?? now + SENSITIVE_TICKET_TTL_SECONDS * 1000
  const ticket = generateSensitiveTicket(expiresAt)
  const record = {
    userId: challenge.userId,
    deviceId: challenge.deviceId,
    sid: challenge.sid,
    realm: challenge.realm,
    action: challenge.action,
    resourceHash: challenge.resourceHash,
    bodyHash: challenge.bodyHash,
    level: challenge.level,
    operationType: challenge.operationType,
    verifyMethod: 'test-fixture',
    issuedAt: now,
    expiresAt,
  }

  const redis = app.get(AppTechRedisService).getClient()
  const ttlSeconds = Math.max(
    1,
    Math.min(SENSITIVE_TICKET_TTL_SECONDS, Math.ceil((expiresAt - now) / 1000)),
  )
  await redis.setEx(sensitiveTicketKey(ticket), ttlSeconds, JSON.stringify(record))
  return ticket
}

/** 测试夹具：从 40119 响应 body 的 meta 里取 challengeId（缺省返回 null）。 */
export function challengeIdOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const meta = (body as { meta?: unknown }).meta
  if (typeof meta !== 'object' || meta === null) return null
  const challengeId = (meta as { challengeId?: unknown }).challengeId
  return typeof challengeId === 'string' && challengeId !== '' ? challengeId : null
}
