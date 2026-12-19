import {
  generateSensitiveTicket,
  SENSITIVE_TICKET_TTL_SECONDS,
  sensitiveChallengeKey,
  sensitiveTicketKey,
} from '@walnut-server/security/sensitive/sensitive-ticket'
import { createHarnessRedisClient } from './setup'

/**
 * server-e2e 的测试夹具：从真实 40119 的 `meta.challengeId` 读取服务端 challenge 记录，
 * 按「验证成功分支」同构写入一次性 ticket（不测试验证因子的既有用例用）。
 *
 * 与 `apps/api/test/api/helpers/sensitive-ticket.ts` 同语义，但 server-e2e 跑在真实子进程外，
 * 只能经 Redis 读写；**不用于测试验证流程**（`sensitive-ticket` API spec 走真实 verify）。
 * 生产路径的 verify 由 `SecuritySensitiveService.verifyAndIssueTicket` 强制绑定；
 * 这里只是替代「替身验证」，不会放宽 guard 的绑定/原子消费校验。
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

/**
 * server-e2e 测试夹具：为 root 操作者挂一条 verified security email 锚点（仅 availability 用，
 * 不参与登录）。P0 ticket 之后没有可用验证方式的账号会直接 40000 noVerifyMethodAvailable，
 * 无法进入 40119 challenge；既有 server-e2e 用例并不测试安全身份绑定，故用最小锚点让
 * `sensitiveAutoStepUp` 测试夹具可以经 Redis 补票。真实验证流程仍由 API spec 覆盖。
 */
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
