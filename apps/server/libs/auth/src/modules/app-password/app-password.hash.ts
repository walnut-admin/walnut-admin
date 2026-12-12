import type { IAppPasswordHashPayload } from './app-password.const'
import { Buffer } from 'node:buffer'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { hashRaw } from '@node-rs/argon2'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  APP_PASSWORD_KDF,
  APP_PASSWORD_MAX_LENGTH,
  APP_PASSWORD_MIN_LENGTH,
} from './app-password.const'

/**
 * app realm 口令 KDF（B4，无 WASM）。
 * 选择 Argon2id（`@node-rs/argon2`，napi-rs 预编译）而非 scrypt：
 * - 运行期已在本机 / Node 24 验证 `hashRaw` 可用，参数 `m=64MiB,t=3,p=1,outputLen=32`；
 * - Linux x64 gnu（Docker `node:24-bookworm-slim`）与 win32 x64 都有官方预编译子包；
 * - 存储格式按计划 §9.3 落 `salt`/`hash` 两段 base64（不用 PHC 串，便于逐字段升级）。
 * 校验用 `hashRaw` + 固定盐重算再 `timingSafeEqual`（库没有 verifyRaw）——
 * 确定性、常数时间比较，长度不等直接 false。
 */

/** 口令规范化：只做 NFKC（不 trim —— 首尾空格是口令的一部分） */
export function normalizeAppPassword(password: string): string {
  return password.normalize('NFKC')
}

/**
 * 口令策略：8–128 字符、不得与登录标识相同。
 * 违规统一 40000（`business.auth.passwordPolicy`），不把哪个规则命中告诉客户端。
 */
export function assertAppPasswordPolicy(password: unknown, identifier?: string): string {
  if (typeof password !== 'string') {
    throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.passwordPolicy' })
  }

  const normalized = normalizeAppPassword(password)

  if (normalized.length < APP_PASSWORD_MIN_LENGTH || normalized.length > APP_PASSWORD_MAX_LENGTH) {
    throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.passwordPolicy' })
  }

  if (identifier !== undefined && identifier !== '') {
    if (normalized.toLowerCase() === identifier.trim().toLowerCase()) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.passwordPolicy' })
    }
  }

  return normalized
}

/** 固定的假校验盐（未知标识 / 损坏行也跑一次真实 KDF，降低时序差异） */
const FAKE_VERIFY_SALT = Buffer.from('app-password-fake-salt-v1')

/**
 * 假校验：参数与真实校验完全一致，结果恒 false。
 * 调用方在「用户不存在 / 没有 password 行 / 格式损坏 / OPAQUE 行」时都必须先 await 它，
 * 再抛 40103 —— 否则响应时间会把「账号是否存在」暴露成侧信道。
 */
export async function fakeVerifyAppPassword(password: string): Promise<false> {
  await hashRaw(normalizeAppPassword(password), {
    memoryCost: APP_PASSWORD_KDF.memoryCost,
    timeCost: APP_PASSWORD_KDF.timeCost,
    parallelism: APP_PASSWORD_KDF.parallelism,
    outputLen: APP_PASSWORD_KDF.outputLen,
    salt: FAKE_VERIFY_SALT,
  })

  return false
}

/** 生成可写入 identity.value（加密前）的 JSON 哈希串 */
export async function hashAppPassword(password: string): Promise<IAppPasswordHashPayload> {
  const normalized = normalizeAppPassword(password)
  const salt = randomBytes(APP_PASSWORD_KDF.saltLength)
  const hash = await hashRaw(normalized, {
    memoryCost: APP_PASSWORD_KDF.memoryCost,
    timeCost: APP_PASSWORD_KDF.timeCost,
    parallelism: APP_PASSWORD_KDF.parallelism,
    outputLen: APP_PASSWORD_KDF.outputLen,
    salt,
  })

  return {
    v: 1,
    algo: 'argon2id',
    params: {
      m: APP_PASSWORD_KDF.memoryCost,
      t: APP_PASSWORD_KDF.timeCost,
      p: APP_PASSWORD_KDF.parallelism,
    },
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
  }
}

function isFiniteInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)
}

/**
 * 解析存储的哈希串：只接受 v1 / argon2id / 参数在合理范围。
 * 任一字段不合法返回 null（调用方跑假校验后统一 40103，不泄露格式细节）。
 */
export function parseAppPasswordHash(value: unknown): IAppPasswordHashPayload | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const record = value as Record<string, unknown>
  const params = record.params

  if (record.v !== 1 || record.algo !== 'argon2id') {
    return null
  }

  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    return null
  }

  const { m, t, p } = params as Record<string, unknown>

  if (!isFiniteInt(m) || !isFiniteInt(t) || !isFiniteInt(p)) {
    return null
  }

  // 参数上下界：库里被篡改成天文数字时不能把进程内存打爆
  if (m < 1024 || m > 1024 * 1024 || t < 1 || t > 10 || p < 1 || p > 4) {
    return null
  }

  if (typeof record.salt !== 'string' || typeof record.hash !== 'string') {
    return null
  }

  const salt = Buffer.from(record.salt, 'base64')
  const hash = Buffer.from(record.hash, 'base64')

  if (salt.length < 8 || salt.length > 64 || hash.length < 16 || hash.length > 128) {
    return null
  }

  return {
    v: 1,
    algo: 'argon2id',
    params: { m, t, p },
    salt: record.salt,
    hash: record.hash,
  }
}

/**
 * 校验口令。任何「行不可用」都先跑一次假校验再返回 false（常数时间兜底）。
 */
export async function verifyAppPassword(stored: unknown, password: string): Promise<boolean> {
  const parsed = parseAppPasswordHash(stored)

  if (parsed === null) {
    await fakeVerifyAppPassword(password)
    return false
  }

  const salt = Buffer.from(parsed.salt, 'base64')
  const expected = Buffer.from(parsed.hash, 'base64')

  const actual = await hashRaw(normalizeAppPassword(password), {
    memoryCost: parsed.params.m,
    timeCost: parsed.params.t,
    parallelism: parsed.params.p,
    outputLen: expected.length,
    salt,
  })

  if (actual.length !== expected.length) {
    return false
  }

  return timingSafeEqual(actual, expected)
}
