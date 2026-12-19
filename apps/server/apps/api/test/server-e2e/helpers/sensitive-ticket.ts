import {
  generateSensitiveTicket,
  SENSITIVE_TICKET_TTL_SECONDS,
  sensitiveChallengeKey,
  sensitiveTicketKey,
} from '@walnut-server/security/sensitive/sensitive-ticket'
import { createHarnessRedisClient } from './setup'

/**
 * server-e2e 夹具：读 40119 challenge 记录并同构写入一次性 ticket；仅非验证类用例。
 * 真实 verify 由 API spec 覆盖；不改变 guard 的绑定 / 原子消费校验。
 */
export async function issueSensitiveTicketFromChallengeForServerE2E(
  challengeId: string,
): Promise<string | null> {
  const redis = await createHarnessRedisClient()
  try {
    const raw = await redis.get(sensitiveChallengeKey(challengeId))
    if (raw === null || raw === undefined || raw === '') return null
    let challenge: Record<string, unknown>
    try {
      challenge = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return null
    }

    const now = Date.now()
    const expiresAt = now + SENSITIVE_TICKET_TTL_SECONDS * 1000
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
    await redis.setEx(
      sensitiveTicketKey(ticket),
      SENSITIVE_TICKET_TTL_SECONDS,
      JSON.stringify(record),
    )
    return ticket
  } finally {
    await redis.quit().catch(() => undefined)
  }
}

export function challengeIdOfServerE2eResponse(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const meta = (body as { meta?: unknown }).meta
  if (typeof meta !== 'object' || meta === null) return null
  const challengeId = (meta as { challengeId?: unknown }).challengeId
  return typeof challengeId === 'string' && challengeId !== '' ? challengeId : null
}

/** 夹具：为 root 挂最小 verified security email 锚点（仅 availability；真实 verify 由 API spec 覆盖）。 */
export async function seedServerE2eSecurityEmailAnchor(
  pg: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  userId: string,
): Promise<void> {
  const tag = `se2e-security-${userId.slice(0, 8)}`
  await pg.query(
    `INSERT INTO sys_user_identity
       (user_id, type, purpose, value, value_hash, masked_value, verified, verified_at, is_primary, status, metadata)
     VALUES ($1, 'emailAddress', 'security', $2, $3, $4, true, now(), true, true, '{}'::jsonb)
     ON CONFLICT (user_id, type, purpose) DO NOTHING`,
    [userId, `enc:${tag}`, tag, `se2e***@walnut.local`],
  )
}
