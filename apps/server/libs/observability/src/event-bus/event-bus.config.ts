import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import process from 'node:process'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { AUTH_BUS_DEDUPE_MAX_ENTRIES, AUTH_BUS_DEDUPE_TTL_MS } from './event-bus.types'

/**
 * Auth 事件总线的 env 解析（纯函数）。`AUTH_EVENT_BUS_ENABLED=false` 是唯一保留的
 * 应急 env（退化进程内事件）；通道由 APP_CACHE_PREFIX 派生、实例标识自动生成、角色按
 * 进程入口派生；publish 超时与 reconcile 周期由 Policy Center auth.event-bus.tunables 提供。
 * // LINK: apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md
 */

export const AUTH_EVENT_BUS_DEFAULTS = {
  enabled: true,
  /** 默认通道名：`${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`（前缀默认 WALNUT_CACHE） */
  channelSuffix: 'AUTH_EVENTS_V1',
  publishTimeoutMs: 500,
  socketReconcileIntervalMs: 60_000,
} as const

export const AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MIN = 1
export const AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MAX = 60_000
export const AUTH_SOCKET_RECONCILE_INTERVAL_MIN = 5_000
export const AUTH_SOCKET_RECONCILE_INTERVAL_MAX = 3_600_000

export interface IAuthEventBusConfig {
  enabled: boolean
  channel: string
  publishTimeoutMs: number
  dedupeTtlMs: number
  dedupeMaxEntries: number
  instanceId: string
  /** 仅用于日志 / 指标区分（api / worker / cli，按进程入口派生） */
  role: string
}

export interface IAuthSocketReconcileConfig {
  intervalMs: number
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  const normalized = (value ?? '').trim().toLowerCase()
  if (normalized === '1' || normalized === 'true') return true
  if (normalized === '0' || normalized === 'false') return false
  return fallback
}

function readTrimmed(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim()
  return trimmed === '' ? undefined : trimmed
}

/** 默认通道名：与 `AppTechCacheService` 的键前缀同源（`APP_CACHE_PREFIX` 可覆盖） */
export function resolveAuthEventBusChannel(
  env: Record<string, string | undefined> = getProcessEnv(),
): string {
  const prefix = readTrimmed(env.APP_CACHE_PREFIX) ?? 'WALNUT_CACHE'
  return `${prefix}_${AUTH_EVENT_BUS_DEFAULTS.channelSuffix}`
}

/** 实例标识：`HOSTNAME` > os.hostname() > randomUUID()（不再接受 INSTANCE_ID 覆盖） */
export function resolveInstanceId(
  env: Record<string, string | undefined> = getProcessEnv(),
  fallbackHostname: string = hostname(),
): string {
  return readTrimmed(env.HOSTNAME) ?? readTrimmed(fallbackHostname) ?? randomUUID()
}

/**
 * 实例角色：按进程入口派生，避免为日志 / 指标再维护第二个 env。
 * worker 入口路径含 `apps/worker/`；cli 同理；默认 api。
 */
export function resolveInstanceRole(argv: readonly string[] = process.argv): string {
  const joined = argv.join(' ').replaceAll('\\', '/').toLowerCase()
  if (/(?:^|\/)apps\/worker\/|\/worker\/main\.(?:js|ts)|worker\.module/.test(joined)) {
    return 'worker'
  }
  if (/(?:^|\/)apps\/cli\/|\/cli\/src\//.test(joined)) {
    return 'cli'
  }
  return 'api'
}

export function normalizePublishTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs
  }
  if (value < AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MIN || value > AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MAX) {
    return AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs
  }
  return value
}

export function normalizeSocketReconcileIntervalMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs
  }
  if (value < AUTH_SOCKET_RECONCILE_INTERVAL_MIN || value > AUTH_SOCKET_RECONCILE_INTERVAL_MAX) {
    return AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs
  }
  return value
}

export function resolveAuthEventBusConfig(
  env: Record<string, string | undefined> = getProcessEnv(),
  options: { argv?: readonly string[] } = {},
): IAuthEventBusConfig {
  return {
    enabled: readBoolean(env.AUTH_EVENT_BUS_ENABLED, AUTH_EVENT_BUS_DEFAULTS.enabled),
    channel: resolveAuthEventBusChannel(env),
    publishTimeoutMs: AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs,
    dedupeTtlMs: AUTH_BUS_DEDUPE_TTL_MS,
    dedupeMaxEntries: AUTH_BUS_DEDUPE_MAX_ENTRIES,
    instanceId: resolveInstanceId(env),
    role: resolveInstanceRole(options.argv),
  }
}

/** socket reconcile 周期（代码默认 60s；运行期值由 Policy Center auth.event-bus.tunables 应用） */
export function resolveSocketReconcileConfig(overrides?: {
  intervalMs?: unknown
}): IAuthSocketReconcileConfig {
  return {
    intervalMs: normalizeSocketReconcileIntervalMs(overrides?.intervalMs),
  }
}
