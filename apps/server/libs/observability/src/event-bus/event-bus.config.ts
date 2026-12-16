import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { AUTH_BUS_DEDUPE_MAX_ENTRIES, AUTH_BUS_DEDUPE_TTL_MS } from './event-bus.types'

/**
 * Auth 事件总线的 env 解析（纯函数，测试可直接传 env）。
 *
 * 与 R3-B2 清理配置同口径：默认值 / 下限在代码里，脏值一律回落默认并**不阻塞启动**
 * （总线是 best-effort 面；Redis 本身不可用时认证已 fail-closed）。
 * `AUTH_EVENT_BUS_ENABLED=false` 是回滚开关：退化为纯进程内事件，本地撤销照常生效。
 */

export const AUTH_EVENT_BUS_DEFAULTS = {
  enabled: true,
  /** 默认通道名：`${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`（前缀默认 WALNUT_CACHE） */
  channelSuffix: 'AUTH_EVENTS_V1',
  publishTimeoutMs: 500,
  socketReconcileIntervalMs: 60_000,
} as const

export interface IAuthEventBusConfig {
  enabled: boolean
  channel: string
  publishTimeoutMs: number
  dedupeTtlMs: number
  dedupeMaxEntries: number
  instanceId: string
  /** 仅用于日志 / 指标区分（api / worker） */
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

function readIntegerAtLeast(value: string | undefined, fallback: number, minimum: number): number {
  const parsed = Number.parseInt((value ?? '').trim(), 10)
  if (!Number.isInteger(parsed) || parsed < minimum) {
    return fallback
  }
  return parsed
}

function readTrimmed(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim()
  return trimmed === '' ? undefined : trimmed
}

/** 默认通道名：与 `AppTechCacheService` 的键前缀同源（`APP_CACHE_PREFIX` 可覆盖） */
export function resolveAuthEventBusChannel(
  env: Record<string, string | undefined> = getProcessEnv(),
): string {
  const explicit = readTrimmed(env.AUTH_EVENT_BUS_CHANNEL)
  if (explicit !== undefined) return explicit

  const prefix = readTrimmed(env.APP_CACHE_PREFIX) ?? 'WALNUT_CACHE'
  return `${prefix}_${AUTH_EVENT_BUS_DEFAULTS.channelSuffix}`
}

/** 实例标识：`INSTANCE_ID` > `HOSTNAME` > os.hostname() > randomUUID() */
export function resolveInstanceId(
  env: Record<string, string | undefined> = getProcessEnv(),
  fallbackHostname: string = hostname(),
): string {
  return (
    readTrimmed(env.INSTANCE_ID) ??
    readTrimmed(env.HOSTNAME) ??
    readTrimmed(fallbackHostname) ??
    randomUUID()
  )
}

export function resolveAuthEventBusConfig(
  env: Record<string, string | undefined> = getProcessEnv(),
): IAuthEventBusConfig {
  return {
    enabled: readBoolean(env.AUTH_EVENT_BUS_ENABLED, AUTH_EVENT_BUS_DEFAULTS.enabled),
    channel: resolveAuthEventBusChannel(env),
    publishTimeoutMs: readIntegerAtLeast(
      env.AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS,
      AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs,
      1,
    ),
    dedupeTtlMs: AUTH_BUS_DEDUPE_TTL_MS,
    dedupeMaxEntries: AUTH_BUS_DEDUPE_MAX_ENTRIES,
    instanceId: resolveInstanceId(env),
    role: readTrimmed(env.APP_INSTANCE_ROLE) ?? 'api',
  }
}

/** socket reconcile 周期（默认 60s，最小 5s；0 / 非数字回落默认） */
export function resolveSocketReconcileConfig(
  env: Record<string, string | undefined> = getProcessEnv(),
): IAuthSocketReconcileConfig {
  return {
    intervalMs: readIntegerAtLeast(
      env.AUTH_SOCKET_RECONCILE_INTERVAL_MS,
      AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs,
      5_000,
    ),
  }
}
