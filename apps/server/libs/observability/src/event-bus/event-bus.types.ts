import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'

/**
 * 跨实例 Auth 事件总线信封 / 载荷（R3-B1，Redis pub/sub）。
 *
 * 总线不是状态真源：会话键 / av / 策略行在 Redis / PG；丢失由 reconcile 兜底。
 * 约束：信封带 v + id + instanceId；载荷无凭据 / PII；4KB 上限。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r3-multi-instance-observability-plan.md
 */

export const AUTH_BUS_ENVELOPE_VERSION = 1

/** 单通道多类型：消息内 `type` 分发（Auth 事件低频，单通道便于排障） */
export const AUTH_BUS_EVENT_TYPES = [
  'auth.session.revoked',
  'auth.authz.version.bumped',
  'auth.client_policy.changed',
  'app.setting.changed',
  'auth.policy.changed',
  'auth.oauth.sse.ready',
] as const

export type AuthBusEventType = (typeof AUTH_BUS_EVENT_TYPES)[number]

/** 发布侧单条消息上限（字节）；超限拒绝发布并记 `publish_total{result="failure"}` */
export const AUTH_BUS_MAX_MESSAGE_BYTES = 4096

/** 订阅端去重窗口：重复 id 在 60s 内只处理一次 */
export const AUTH_BUS_DEDUPE_TTL_MS = 60_000

/** 订阅端去重容量上限（超过后先清过期项，再按插入顺序淘汰最旧） */
export const AUTH_BUS_DEDUPE_MAX_ENTRIES = 10_000

export interface IAuthBusEnvelope<T = unknown> {
  /** 信封版本：字段语义破坏性变更时 +1，并切换 channel 后缀 */
  v: typeof AUTH_BUS_ENVELOPE_VERSION
  /** 消息 id（uuid），用于订阅端去重与日志关联 */
  id: string
  type: AuthBusEventType
  /** 发布时刻 ISO；订阅端只用于 lag 指标，不用于业务判定 */
  at: string
  /** 实例标识：自动生成（HOSTNAME / os.hostname() / randomUUID()） */
  instanceId: string
  payload: T
}

export interface IAuthSessionRevokedPayload {
  userId: string
  deviceId?: string
  sessionId?: string
}

export interface IAuthAuthzVersionBumpedPayload {
  userId: string
  version: number
}

export interface IAuthClientPolicyChangedPayload {
  /** 账号域；缺省 = 全部域。只给 realm 时清该域全部端 */
  realm?: string
  /** 端类型；给了就只清 `(realm, clientType)` 这一格 */
  clientType?: string
}

export interface IAppSettingChangedPayload {
  /** 变化 key 列表；空数组表示整表失效 */
  keys: string[]
}

export interface IAuthPolicyChangedPayload {
  /** 变化的策略族 key；缺省 = 全部失效 */
  key?: string
}

export interface IAuthOAuthSseReadyPayload {
  /** sha256(sseClientId) 的前 32 hex；不把 deviceId 放进总线 */
  channelHash: string
}

/** 类型 → 载荷映射（发布端与监听端共用；不做过度校验，非法载荷由消费者忽略） */
export interface IAuthBusPayloadMap {
  'auth.session.revoked': IAuthSessionRevokedPayload
  'auth.authz.version.bumped': IAuthAuthzVersionBumpedPayload
  'auth.client_policy.changed': IAuthClientPolicyChangedPayload
  'app.setting.changed': IAppSettingChangedPayload
  'auth.policy.changed': IAuthPolicyChangedPayload
  'auth.oauth.sse.ready': IAuthOAuthSseReadyPayload
}

export type AuthBusParseFailure = 'invalid' | 'unknown_version' | 'unknown_type'

export type AuthBusParseResult =
  | { ok: true; envelope: IAuthBusEnvelope }
  | { ok: false; reason: AuthBusParseFailure }

const KNOWN_EVENT_TYPES = new Set<string>(AUTH_BUS_EVENT_TYPES)

export function isAuthBusEventType(value: string): value is AuthBusEventType {
  return KNOWN_EVENT_TYPES.has(value)
}

/** 构造信封（发布 / 单测共用）；`id` 可注入以便测试重复消息 */
export function createAuthBusEnvelope<T>(
  type: AuthBusEventType,
  payload: T,
  options: { instanceId: string; id?: string; at?: string } = {
    instanceId: 'unknown',
  },
): IAuthBusEnvelope<T> {
  return {
    v: AUTH_BUS_ENVELOPE_VERSION,
    id: options.id ?? randomUUID(),
    type,
    at: options.at ?? new Date().toISOString(),
    instanceId: options.instanceId,
    payload,
  }
}

/**
 * 解析订阅消息：非法 JSON / 非对象 / 缺字段 → `invalid`；版本不认识 → `unknown_version`；
 * 类型不认识 → `unknown_type`。**从不抛出** —— 异常消息只计数 + 限频 warn。
 */
export function parseAuthBusEnvelope(raw: string | Buffer): AuthBusParseResult {
  let parsed: unknown

  try {
    parsed = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'))
  } catch {
    return { ok: false, reason: 'invalid' }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid' }
  }

  const candidate = parsed as Record<string, unknown>
  const { v, id, type, at, instanceId, payload } = candidate

  if (v !== AUTH_BUS_ENVELOPE_VERSION) {
    return { ok: false, reason: 'unknown_version' }
  }

  if (
    typeof id !== 'string' ||
    id === '' ||
    typeof at !== 'string' ||
    typeof instanceId !== 'string'
  ) {
    return { ok: false, reason: 'invalid' }
  }

  if (typeof type !== 'string' || !isAuthBusEventType(type)) {
    return { ok: false, reason: 'unknown_type' }
  }

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid' }
  }

  return {
    ok: true,
    envelope: {
      v: AUTH_BUS_ENVELOPE_VERSION,
      id,
      type,
      at,
      instanceId,
      payload,
    },
  }
}
