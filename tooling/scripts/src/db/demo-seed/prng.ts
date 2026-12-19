/**
 * Demo 模板数据的确定性原语：PRNG / UUIDv5 / UUIDv7 / 摘要。
 *
 * 这里**不用** `Math.random` / `Date.now` / `crypto.randomUUID`：整份 bundle 必须同输入逐字节可复现。
 * - 业务主键：`uuidV5('<table>:<natural-key>', DEMO_NAMESPACE)`（namespace 独立于既有 seed/ETL）；
 * - 日志主键：确定性 UUIDv7（时间有序），按事件时间排序后派生；
 * - 日志标识摘要：与 `apps/server/libs/utils/src/mask.ts#digestLogIdentifier` 同格式（app realm 匿名口径）。
 */
import type { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { uuidV5, WALNUT_ADMIN_UUID_NAMESPACE } from '../uuid5.ts'

/** 独立 namespace：由既有全局 namespace 再派生一次，名字带 demo，避免与 seed/ETL 行冲突 */
export const DEMO_NAMESPACE = uuidV5('walnut-admin:demo-template:v1', WALNUT_ADMIN_UUID_NAMESPACE)

/** 稳定 sha256 hex（小写） */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** 业务表主键：RFC 4122 v5 */
export function demoId(table: string, key: string): string {
  return uuidV5(`${table}:${key}`, DEMO_NAMESPACE)
}

/** `d1_` + 32 hex，满足 `ck_device_device_id_form` */
export function demoDeviceId(deviceName: string): string {
  return `d1_${sha256Hex(`device:${deviceName}`).slice(0, 32)}`
}

/** 32 位 hex 不透明 id（在线会话 visitor_id / 请求号片段） */
export function hex32(text: string): string {
  return sha256Hex(text).slice(0, 32)
}

/** 与 server `digestLogIdentifier` 同格式：`len=N,sha256:<12hex>` */
export function digestLogIdentifier(value: string): string {
  if (value === '') return 'len=0'
  return `len=${value.length},sha256:${sha256Hex(value).slice(0, 12)}`
}

/**
 * 确定性 UUIDv7（RFC 9562 布局）：48 位毫秒时间 + 12 位 sequence + 62 位 sha256 随机位。
 * `discriminator` 让同一毫秒/序号在不同 scope 下也不撞；不依赖系统时钟。
 */
export function uuidV7At(
  timestampMs: number,
  sequence: number,
  discriminator: string,
  seed: string,
): string {
  if (!Number.isInteger(timestampMs) || timestampMs < 0) {
    throw new Error(`uuidV7At: 非法 timestampMs ${timestampMs}`)
  }
  const tsHex = timestampMs.toString(16).padStart(12, '0')
  if (tsHex.length !== 12) throw new Error(`uuidV7At: 时间超出 48 位 ${timestampMs}`)
  const randA = (sequence % 0x1000).toString(16).padStart(3, '0')
  const noise = sha256Hex(`${seed}:${discriminator}:${timestampMs}:${sequence}`)
  const variant = ((Number.parseInt(noise.slice(0, 2), 16) & 0x3f) | 0x80)
    .toString(16)
    .padStart(2, '0')
  return `${tsHex.slice(0, 8)}-${tsHex.slice(8, 12)}-7${randA}-${variant}${noise.slice(2, 4)}-${noise.slice(4, 16)}`
}

export interface Rng {
  /** [0, 1) */
  next: () => number
  /** 闭区间整数 [min, max] */
  int: (min: number, max: number) => number
  pick: <T>(items: readonly T[]) => T
  chance: (probability: number) => boolean
  shuffle: <T>(items: readonly T[]) => T[]
}

/** sha256(seed:label) 播种的 mulberry32；同 seed + label 永远同序列 */
export function createRng(label: string, seed: string): Rng {
  let state = createHash('sha256').update(`${seed}:${label}`).digest().readUInt32LE(0)
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number): number => {
    if (max < min) throw new Error(`createRng.int: max < min (${min}, ${max})`)
    return Math.floor(next() * (max - min + 1)) + min
  }
  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) throw new Error('createRng.pick: 空列表')
    return items[Math.floor(next() * items.length)] as T
  }
  const chance = (probability: number): boolean => next() < probability
  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = [...items]
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1))
      const tmp = copy[i] as T
      copy[i] = copy[j] as T
      copy[j] = tmp
    }
    return copy
  }
  return { next, int, pick, chance, shuffle }
}

/** 把 Buffer 的 16 字节输出成规范 uuid 字面量（测试/工具用） */
export function bufferToUuid(bytes: Buffer): string {
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
