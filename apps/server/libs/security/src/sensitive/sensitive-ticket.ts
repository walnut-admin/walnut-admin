import { createHash, randomBytes } from 'node:crypto'

/**
 * 一次性高风险 step-up ticket 的纯函数层（challenge 120s / ticket 45s / 绑定 / 原子消费）。
 * 绑定 user/device/sid/realm/action/resource/body + level/operationType；Redis 只存 sha256(ticket)。
 * 消费即焚；旧 `sensitive_op:*` 设备级授权不再读写，遗留键不放行。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/request-security.md#sensitive
 */

export const SENSITIVE_CHALLENGE_TTL_SECONDS = 120
export const SENSITIVE_TICKET_TTL_SECONDS = 45
/** 已消费墓碑：用于把「重放」与「过期 / 从未签发」区分开（不是授权，仅审计语义）。 */
export const SENSITIVE_TICKET_USED_TTL_SECONDS = 300

export const SENSITIVE_CHALLENGE_KEY_PREFIX = 'SECURITY:SENSITIVE:CHALLENGE:'
export const SENSITIVE_TICKET_KEY_PREFIX = 'SECURITY:SENSITIVE:TICKET:'
export const SENSITIVE_TICKET_USED_KEY_PREFIX = 'SECURITY:SENSITIVE:TICKET:USED:'

export const SENSITIVE_TICKET_PREFIX = 'st_'
export const SENSITIVE_CHALLENGE_PREFIX = 'sc_'

const TICKET_PATTERN = /^st_([0-9a-z]{1,12})_([\w-]{43})$/
const CHALLENGE_PATTERN = /^sc_[\w-]{22}$/

export type SensitiveTicketFailureReason =
  | 'ticket_missing'
  | 'ticket_invalid'
  | 'ticket_expired'
  | 'ticket_unknown'
  | 'ticket_replayed'
  | 'ticket_binding_mismatch'

/** 结构化的请求事实（守卫 / 单测均可构造，不依赖 Express 类型）。 */
export interface ISensitiveRequestFacts {
  method?: string
  path?: string
  route?: { path?: string }
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  headers?: Record<string, unknown>
}

export interface ISensitiveRequestBinding {
  userId: string
  deviceId: string
  sid: string
  realm: string
  action: string
  resourceHash: string
  bodyHash: string
}

export interface ISensitiveChallengeInput extends ISensitiveRequestBinding {
  level: string
  operationType: string
}

export interface ISensitiveChallengeRecord extends ISensitiveChallengeInput {
  challengeId: string
  issuedAt: number
  expiresAt: number
}

export interface ISensitiveTicketRecord extends ISensitiveRequestBinding {
  level: string
  operationType: string
  verifyMethod: string
  issuedAt: number
  expiresAt: number
}

export interface ISensitiveTicketIssue {
  challengeId: string
  expiresAt: number
  ttlSeconds: number
}

export interface ISensitiveTicketResult {
  ticket: string
  expiresAt: number
  ttlSeconds: number
}

export type SensitiveTicketConsumeResult =
  | { ok: true; record: ISensitiveTicketRecord }
  | { ok: false; reason: SensitiveTicketFailureReason }

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/**
 * 稳定 JSON 序列化（对象 key 排序、数组保序、undefined 按 JSON 语义省略/置 null）。
 * 请求体来自 body-parser 的 JSON 解析结果；同一逻辑 payload 的不同键顺序得到同一 hash。
 */
export function canonicalizeSensitiveBody(value: unknown): string {
  if (value === null || value === undefined) return 'null'

  const type = typeof value
  if (type === 'string') return JSON.stringify(value)
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (type === 'boolean') return value === true ? 'true' : 'false'
  if (type === 'bigint') return JSON.stringify(String(value))

  if (Array.isArray(value)) {
    return `[${value
      .map((item) => (item === undefined ? 'null' : canonicalizeSensitiveBody(item)))
      .join(',')}]`
  }

  if (type === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalizeSensitiveBody(record[key])}`)
      .join(',')}}`
  }

  return 'null'
}

/** 请求体 hash：对稳定序列化结果取 SHA-256（空 body 与 `{}` / `null` 各有稳定值）。 */
export function hashSensitiveRequestBody(body: unknown): string {
  return sha256Hex(canonicalizeSensitiveBody(body))
}

/**
 * resource hash：路由参数（`params`）+ query 的稳定序列化。
 * 覆盖「换资源」（如 emailAddress → phoneNumber、换目标 userId）、「换 query（reason 等）」。
 */
export function hashSensitiveResource(
  facts: Pick<ISensitiveRequestFacts, 'params' | 'query'>,
): string {
  return sha256Hex(
    canonicalizeSensitiveBody({
      params: facts.params ?? {},
      query: facts.query ?? {},
    }),
  )
}

/**
 * action 解析：优先 `METHOD routePattern`（Express `req.route.path`，如
 * `DELETE /api/v1/system/user/identity/unbind/:type/:purpose`）；route 不可用时回落到
 * 调用方给的 handler 标识（`Controller.method`）。challenge 与 consume 走同一路径，
 * 两端一致即可；action 只进审计 / 绑定，不返回给客户端（challenge 元数据也不含）。
 */
export function resolveSensitiveAction(
  facts: Pick<ISensitiveRequestFacts, 'method' | 'path' | 'route'>,
  fallbackAction?: string,
): string {
  const method = (facts.method ?? 'GET').toUpperCase()
  const routePath = facts.route?.path
  if (typeof routePath === 'string' && routePath !== '') {
    return `${method} ${routePath}`
  }
  if (typeof fallbackAction === 'string' && fallbackAction !== '') {
    return `${method} ${fallbackAction}`
  }
  return `${method} ${facts.path ?? ''}`
}

/** 从 Express 风格 headers 取 ticket；大小写不敏感、数组取首项、超长直接视为无效。 */
export function readSensitiveTicketHeader(headers: unknown): string | undefined {
  if (typeof headers !== 'object' || headers === null) return undefined
  const record = headers as Record<string, unknown>
  const raw = record['x-sign-ticket'] ?? record['X-Sign-Ticket']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 128) return undefined
  return trimmed
}

export function generateSensitiveChallengeId(): string {
  return `${SENSITIVE_CHALLENGE_PREFIX}${randomBytes(16).toString('base64url')}`
}

export function isSensitiveChallengeId(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE_PATTERN.test(value)
}

/**
 * 生成一次性 ticket：`st_<expiresAt 的 base36>_<32B CSPRNG base64url>`。
 * 随机部分 256 bit；内嵌过期时间只用于在 key 已消失时区分过期 / 未知（不作为有效性依据）。
 */
export function generateSensitiveTicket(expiresAt: number): string {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new Error('generateSensitiveTicket: invalid expiresAt')
  }
  return `${SENSITIVE_TICKET_PREFIX}${expiresAt.toString(36)}_${randomBytes(32).toString(
    'base64url',
  )}`
}

export function isSensitiveTicketFormat(value: unknown): value is string {
  return typeof value === 'string' && TICKET_PATTERN.test(value)
}

/** 从 ticket 里读内嵌过期时间（仅在格式合法时）；不用于授权，只用于失败分类。 */
export function readSensitiveTicketEmbeddedExpiry(ticket: string): number | null {
  const match = TICKET_PATTERN.exec(ticket)
  if (match === null) return null
  const parsed = Number.parseInt(match[1] ?? '', 36)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function hashSensitiveTicket(ticket: string): string {
  return sha256Hex(ticket)
}

export function sensitiveChallengeKey(challengeId: string): string {
  return `${SENSITIVE_CHALLENGE_KEY_PREFIX}${challengeId}`
}

export function sensitiveTicketKey(ticket: string): string {
  return `${SENSITIVE_TICKET_KEY_PREFIX}${hashSensitiveTicket(ticket)}`
}

export function sensitiveTicketUsedKey(ticket: string): string {
  return `${SENSITIVE_TICKET_USED_KEY_PREFIX}${hashSensitiveTicket(ticket)}`
}

/** 审计用票据引用：sha256 前 12 hex（不是票据原文，不能用于消费）。 */
export function sensitiveTicketRef(ticket: string): string {
  return hashSensitiveTicket(ticket).slice(0, 12)
}

export function sensitiveChallengeRef(challengeId: string): string {
  return sha256Hex(challengeId).slice(0, 12)
}

/**
 * 消费 Lua：GET → DEL → 写已用墓碑，全部原子完成。
 * 返回 `{'consumed', value}` / `{'replayed'}` / `{'unknown'}`；同一张票并发只能一次 consumed，
 * 其余请求会看到 tombstone（或 key 已不存在 → unknown，随后按内嵌过期时间区分）。
 */
export const SENSITIVE_TICKET_CONSUME_LUA = [
  '-- SENSITIVE_TICKET:CONSUME v1',
  "local value = redis.call('GET', KEYS[1])",
  'if not value then',
  "  if redis.call('EXISTS', KEYS[2]) == 1 then return {'replayed'} end",
  "  return {'unknown'}",
  'end',
  "redis.call('DEL', KEYS[1])",
  "redis.call('SET', KEYS[2], '1', 'EX', ARGV[1])",
  "return {'consumed', value}",
].join('\n')
