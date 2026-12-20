/**
 * 本地记录的校验与脱敏视图（纯函数）。
 *
 * 校验只做**一致性**检查（sid / kid / fp / SPKI 派生关系 / 时间 / material 存在）；
 * 曲线的完整 DER 合法性由 P-256 provider 与服务端负责。校验失败 = **丢钥**（`key-lost`），
 * 绝不自动生成新 key 覆盖（ADR 0055 §2.2 / §2.4）。
 */

import type {
  PendingSessionKeyRotation,
  SessionKeyLogView,
  SessionKeyPublicRecord,
  StoredSessionKey,
} from './types'
import {
  isSignV3Kid,
  isSignV3Sid,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
  SIGN_V3_ALG,
  SIGN_V3_SHA256_HEX_PATTERN,
} from '@walnut/sign-sdk/protocol'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function validateRotation(rotation: unknown, parent: Record<string, unknown>): string[] {
  if (!isRecord(rotation)) return ['not-object']
  const issues: string[] = []
  if (typeof rotation.kid !== 'string' || !isSignV3Kid(rotation.kid)) issues.push('kid')
  if (rotation.alg !== SIGN_V3_ALG) issues.push('alg')
  if (typeof rotation.spki !== 'string' || rotation.spki.length === 0) issues.push('spki')
  else {
    try {
      const expectedKid = sessionKeyKidForSpki(rotation.spki)
      const expectedFp = sessionKeyFingerprint(rotation.spki)
      if (typeof rotation.kid === 'string' && rotation.kid !== expectedKid)
        issues.push('kid-mismatch')
      if (rotation.fp !== expectedFp) issues.push('fp-mismatch')
    } catch {
      issues.push('spki-invalid')
    }
  }
  if (typeof rotation.fp !== 'string' || !SIGN_V3_SHA256_HEX_PATTERN.test(rotation.fp)) {
    issues.push('fp')
  }
  if (rotation.material === undefined || rotation.material === null) issues.push('material')
  if (!isSafeNonNegativeInteger(rotation.createdAt)) issues.push('created-at')
  if (
    !isSafeNonNegativeInteger(rotation.expiresAt) ||
    (isSafeNonNegativeInteger(rotation.createdAt) && rotation.expiresAt < rotation.createdAt)
  ) {
    issues.push('expires-at')
  }
  if (!isSafeNonNegativeInteger(rotation.startedAt)) issues.push('started-at')
  if (rotation.previousKid !== parent.kid) issues.push('previous-kid-mismatch')
  if (rotation.kid === parent.kid) issues.push('same-as-active-kid')
  return issues
}

/**
 * 校验一条本地记录；返回 issue 列表（空数组 = 合法）。`rotation:*` 前缀表示只有在途轮换候选
 * 有问题（调用方可只丢弃候选、保留旧 active key）；其它 issue = 丢钥。
 * `expectedSid` 给出时还检查记录归属（防跨 sid 误用）。
 */
export function validateStoredSessionKey(record: unknown, expectedSid?: string): string[] {
  if (!isRecord(record)) return ['not-object']
  const issues: string[] = []
  if (record.v !== 1) issues.push('version')
  if (typeof record.sid !== 'string' || !isSignV3Sid(record.sid)) {
    issues.push('sid')
  } else if (expectedSid !== undefined && record.sid !== expectedSid) {
    issues.push('sid-mismatch')
  }
  if (typeof record.kid !== 'string' || !isSignV3Kid(record.kid)) issues.push('kid')
  if (record.alg !== SIGN_V3_ALG) issues.push('alg')
  if (typeof record.spki !== 'string' || record.spki.length === 0) {
    issues.push('spki')
  } else {
    try {
      const expectedKid = sessionKeyKidForSpki(record.spki)
      const expectedFp = sessionKeyFingerprint(record.spki)
      if (typeof record.kid === 'string' && record.kid !== expectedKid) {
        issues.push('kid-mismatch')
      }
      if (record.fp !== expectedFp) issues.push('fp-mismatch')
    } catch {
      issues.push('spki-invalid')
    }
  }
  if (typeof record.fp !== 'string' || !SIGN_V3_SHA256_HEX_PATTERN.test(record.fp)) {
    issues.push('fp')
  }
  if (record.material === undefined || record.material === null) issues.push('material')
  if (!isSafeNonNegativeInteger(record.createdAt)) issues.push('created-at')
  if (
    !isSafeNonNegativeInteger(record.expiresAt) ||
    (isSafeNonNegativeInteger(record.createdAt) && record.expiresAt < record.createdAt)
  ) {
    issues.push('expires-at')
  }
  if (record.state !== undefined && record.state !== 'pending' && record.state !== 'active') {
    issues.push('state')
  }
  if (record.rotation !== undefined) {
    for (const issue of validateRotation(record.rotation, record)) issues.push(`rotation:${issue}`)
  }
  return issues
}

/** 本地记录里合法的在途轮换候选；无 / 非法时返回 null。 */
export function readPendingRotation(record: StoredSessionKey): PendingSessionKeyRotation | null {
  const issues = validateStoredSessionKey(record).filter((issue) => issue.startsWith('rotation:'))
  if (issues.length > 0) return null
  return record.rotation ?? null
}

/** 丢弃在途轮换候选后的记录（保留 active key）。 */
export function withoutPendingRotation(record: StoredSessionKey): StoredSessionKey {
  if (record.rotation === undefined) return record
  const { rotation: _discarded, ...rest } = record
  return rest
}

/** 把在途轮换候选提升为 active 的新记录（去掉 `rotation`，采用新 kid / SPKI / material）。 */
export function promotePendingRotation(record: StoredSessionKey): StoredSessionKey {
  const rotation = readPendingRotation(record)
  if (rotation === null) return record
  return {
    v: 1,
    sid: record.sid,
    kid: rotation.kid,
    alg: rotation.alg,
    spki: rotation.spki,
    fp: rotation.fp,
    createdAt: rotation.createdAt,
    expiresAt: rotation.expiresAt,
    material: rotation.material,
    state: 'active',
  }
}

/**
 * 公共脱敏视图（**不含** material / 在途候选材料；含公开 SPKI）。供 `getActive` 返回；
 * 不要用于日志（日志请用 `toSessionKeyLogView`）。
 */
export function toSessionKeyPublicRecord(record: StoredSessionKey): SessionKeyPublicRecord {
  return {
    v: 1,
    sid: record.sid,
    kid: record.kid,
    alg: record.alg,
    spki: record.spki,
    fp: record.fp,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    state: record.state ?? 'active',
    pendingRotationKid: record.rotation?.kid ?? null,
  }
}

/**
 * 可安全写日志 / 指标的视图：**不含** material、SPKI 全文、fp、sid、challenge、签名、AT / RT。
 * 只保留 kid（公钥指纹，非秘密）、时间与状态。
 */
export function toSessionKeyLogView(record: StoredSessionKey): SessionKeyLogView {
  return {
    v: 1,
    kid: record.kid,
    alg: record.alg,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    state: record.state ?? 'active',
    pendingRotationKid: record.rotation?.kid ?? null,
  }
}
