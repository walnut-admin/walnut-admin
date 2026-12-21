import type { WalnutLockService } from '@walnut-server/lock'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { AuthSession, IWalnutAuthSessionKeyRecord } from '../session/session.service'
import { randomBytes } from 'node:crypto'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { AppTechCacheMfaService, AppTechCacheSignService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSessionKeyChallengeInvalid,
  WalnutAdminExceptionSessionKeyInvalid,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSessionKeyRevoked,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { AuthMetricsService } from '@walnut-server/observability'
import {
  resolveSignV3Capabilities,
  SESSION_KEY_CHALLENGE_ID_PATTERN,
  SESSION_KEY_CHALLENGE_ID_PREFIX,
  SIGN_V3_ALG,
  SIGN_V3_CHALLENGE_TTL_MS,
  SIGN_V3_REGISTER_FRESH_MS,
  SIGN_V3_ROTATE_GRACE_MS,
  SIGN_V3_SID_PATTERN,
  WalnutAdminConstSessionKeyPurpose,
  WalnutAdminConstSessionKeyRecordState,
  WalnutAdminConstSessionKeyState,
  WalnutAdminConstSignV3Reason,
} from '@walnut/contract'
import { buildSessionKeyPopRaw } from '@walnut/sign-sdk/protocol'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthSessionService } from '../session/session.service'
import { parseSessionKeyPublicKey, verifySessionKeyEs256 } from './session-key.crypto'
import {
  SessionKeyChallengeResponseDTO,
  SessionKeyRegisterResponseDTO,
  SessionKeyRotateResponseDTO,
  SessionKeyStatusKeyDTO,
  SessionKeyStatusRegistrationDTO,
  SessionKeyStatusResponseDTO,
  SessionKeyStatusSignVersionsDTO,
} from './session-key.dto'

export type SessionKeyAction = 'challenge' | 'register' | 'rotate' | 'revoke'
type SessionKeyErrorKind = 'required' | 'invalid' | 'revoked' | 'challenge'

/**
 * 会话 P-256 登记 / 轮换 / 撤销的认证主体：全部来自 AT / JWT 校验后的服务端事实，
 * 不读请求体里的 userId / sid / deviceId（deviceId 由 controller 用 `resolveSignDeviceSource` 解析）。
 */
export interface ISessionKeyActor {
  userId: string
  sid: string
  deviceId: string
  realm?: IWalnutAdminRealm | null
  clientType?: IWalnutAdminClientType | null
  mfaVerified?: boolean
  mfaSetup?: boolean
}

interface ISessionKeyChallengeRecord {
  v: 1
  purpose: 'register' | 'rotate'
  userId: string
  deviceId: string
  sid: string
  realm?: IWalnutAdminRealm
  clientType?: IWalnutAdminClientType
  challenge: string
  issuedAt: number
  expiresAt: number
}

const NONE = WalnutAdminConstSessionKeyState.NONE
const ACTIVE = WalnutAdminConstSessionKeyState.ACTIVE
const REVOKED = WalnutAdminConstSessionKeyState.REVOKED
const RECORD_ACTIVE = WalnutAdminConstSessionKeyRecordState.ACTIVE
const RECORD_RETIRING = WalnutAdminConstSessionKeyRecordState.RETIRING
const R = WalnutAdminConstSignV3Reason
const SESSION_KEY_LOCK_TTL_MS = 5_000

function currentSessionKeys(session: AuthSession) {
  return session.sessionKeys
}

function findUnexpiredRetiringKey(
  session: AuthSession,
  now: number,
): IWalnutAuthSessionKeyRecord | undefined {
  return (session.sessionKeys?.keys ?? []).find(
    (key) =>
      key.state === RECORD_RETIRING && typeof key.retireAt === 'number' && key.retireAt > now,
  )
}

function pruneExpiredRetiringKeys(keys: IWalnutAuthSessionKeyRecord[], now: number) {
  return keys.filter(
    (key) =>
      !(key.state === RECORD_RETIRING && typeof key.retireAt === 'number' && key.retireAt <= now),
  )
}

function randomSessionKeyChallengeId(): string {
  return `${SESSION_KEY_CHALLENGE_ID_PREFIX}${randomBytes(16).toString('hex')}`
}

function randomSessionKeyChallenge(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * 会话 P-256（Sign v3）密钥生命周期服务（ADR 0055 §3 / §5）。
 * 状态存 `AuthSession.sessionKeys`（Redis 同条会话记录；无 DB 表 / 无迁移）：none（缺省）→
 * register（fresh-login + PoP + 无旧 key）；active → activeKid 验签、rotate 旧钥 retiring 120s；
 * revoked → 只能重登（同 sid 不可再 register / rotate，v3 40127）。challenge 一次性（120s GETDEL）；
 * register / rotate / revoke 在 per-sid 锁内读改写，失败不写半成品。审计只记 stage / kid / 原因枚举。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §3 / §5
 */
@Injectable()
export class AuthSessionKeyService {
  private readonly logger = new Logger(AuthSessionKeyService.name)

  constructor(
    private readonly authSessionService: AuthSessionService,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly authAuditService: AuthAuditService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    @Optional() private readonly cacheMfaService?: AppTechCacheMfaService,
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  /* ------------------------------------------------------------------ */
  /* 配置 / 观测 / 错误                                                   */
  /* ------------------------------------------------------------------ */

  private recordLifecycle(
    action: SessionKeyAction,
    result: 'success' | 'failure',
    reason: string,
    actor: ISessionKeyActor | null,
    meta: Record<string, unknown> = {},
  ): void {
    this.authMetrics?.recordSessionKeyEvent({ action, result, reason })

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.SESSION_KEY,
      outcome: result === 'success' ? 'success' : 'failure',
      userId: actor?.userId ?? null,
      actorId: actor?.userId ?? null,
      realm: actor?.realm ?? null,
      clientType: actor?.clientType ?? null,
      deviceId: actor?.deviceId ?? null,
      sessionId: actor?.sid ?? null,
      reason,
      meta: { stage: action, ...meta },
    })
  }

  private makeException(kind: SessionKeyErrorKind, reason: string): Error {
    const payload = { meta: { reason } }
    switch (kind) {
      case 'required':
        return new WalnutAdminExceptionSessionKeyRequired(payload)
      case 'invalid':
        return new WalnutAdminExceptionSessionKeyInvalid(payload)
      case 'revoked':
        return new WalnutAdminExceptionSessionKeyRevoked(payload)
      case 'challenge':
        return new WalnutAdminExceptionSessionKeyChallengeInvalid(payload)
    }
  }

  private reject(
    action: SessionKeyAction,
    actor: ISessionKeyActor | null,
    kind: SessionKeyErrorKind,
    reason: string,
    meta: Record<string, unknown> = {},
  ): never {
    this.recordLifecycle(action, 'failure', reason, actor, meta)
    throw this.makeException(kind, reason)
  }

  private rejectSessionMissing(action: SessionKeyAction, actor: ISessionKeyActor): never {
    this.recordLifecycle(action, 'failure', 'session_missing', actor)
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  /** 校验主体形态（sid 32hex / device 形态）；不合法直接按 40125 / 40605 拒绝。 */
  private normalizeActor(actor: ISessionKeyActor, action: SessionKeyAction): ISessionKeyActor {
    const sid = typeof actor.sid === 'string' ? actor.sid.toLowerCase() : ''
    if (typeof actor.userId !== 'string' || actor.userId === '' || !SIGN_V3_SID_PATTERN.test(sid)) {
      return this.reject(action, actor, 'required', R.SESSION_REQUIRED)
    }
    if (!isValidDeviceId(actor.deviceId)) {
      this.recordLifecycle(action, 'failure', 'session_missing', actor)
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }
    return { ...actor, sid }
  }

  private lockKey(sid: string): string {
    return `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:SESSION_KEY:${sid}`
  }

  private async runWithSidLock<T>(sid: string, task: () => Promise<T>): Promise<T> {
    return this.lockService.runWithLock(this.lockKey(sid), SESSION_KEY_LOCK_TTL_MS, task)
  }

  /**
   * R2-B fresh-login 同口径：`session.createdAt` 在 5 分钟窗口内（refresh 不续期），
   * 且 MFA-pending 不算（AT `mfaVerified=false` 但已启用 MFA 时，要求设备级 verified 缓存）。
   */
  private async isFreshLogin(
    actor: ISessionKeyActor,
    session: AuthSession,
    now: number,
  ): Promise<boolean> {
    if (typeof session.createdAt !== 'number') return false

    if (actor.mfaVerified === false && actor.mfaSetup !== false) {
      const verified =
        this.cacheMfaService === undefined
          ? false
          : await this.cacheMfaService.getVerifiedCache(actor.userId, actor.deviceId, actor.sid)
      if (!verified) return false
    }

    const age = now - session.createdAt
    return age >= 0 && age <= SIGN_V3_REGISTER_FRESH_MS
  }

  /**
   * 本会话是否处于 MFA-pending（AT 已发、MFA 未完成；此时不能登记 sk1）：
   * `state=none` + fresh-login 窗口 + 已启用 MFA + AT `mfaVerified=false` + 本会话 verified cache
   * 未命中。与 `isFreshLogin` 的 MFA 条件同源；只用于 status 给出受控 `mfa_pending` reason，
   * 让客户端在 pending 期间走 `v3-pre`（pk1）而不是尝试登记 / 发 v3。失败一律按「非 pending」。
   */
  private async isMfaPending(
    actor: ISessionKeyActor,
    session: AuthSession,
    now: number,
  ): Promise<boolean> {
    const state = session.sessionKeys?.state ?? NONE
    if (state !== NONE) return false
    if (typeof session.createdAt !== 'number') return false
    const age = now - session.createdAt
    if (!Number.isFinite(age) || age < 0 || age > SIGN_V3_REGISTER_FRESH_MS) return false
    if (actor.mfaVerified !== false || actor.mfaSetup === false) return false
    if (this.cacheMfaService === undefined) return false
    try {
      const verified = await this.cacheMfaService.getVerifiedCache(
        actor.userId,
        actor.deviceId,
        actor.sid,
      )
      return verified !== true
    } catch {
      return false
    }
  }

  /* ------------------------------------------------------------------ */
  /* challenge                                                           */
  /* ------------------------------------------------------------------ */

  async challenge(
    rawActor: ISessionKeyActor,
    payload: { purpose: string; previousKid?: string },
  ): Promise<SessionKeyChallengeResponseDTO> {
    const actor = this.normalizeActor(rawActor, 'challenge')

    const purpose = payload.purpose
    if (
      purpose !== WalnutAdminConstSessionKeyPurpose.REGISTER &&
      purpose !== WalnutAdminConstSessionKeyPurpose.ROTATE
    ) {
      return this.reject('challenge', actor, 'challenge', R.CHALLENGE_INVALID)
    }

    const session = await this.authSessionService.getAuthSessionRecord(
      actor.userId,
      actor.deviceId,
      actor.sid,
    )
    if (session === null) return this.rejectSessionMissing('challenge', actor)

    const keys = currentSessionKeys(session)
    const state = keys?.state ?? NONE

    if (purpose === WalnutAdminConstSessionKeyPurpose.REGISTER) {
      if (state === ACTIVE) {
        return this.reject('challenge', actor, 'revoked', R.ALREADY_REGISTERED)
      }
      if (state === REVOKED) {
        return this.reject('challenge', actor, 'revoked', R.KEY_STATE_REVOKED)
      }
    } else {
      if (state === REVOKED) {
        return this.reject('challenge', actor, 'revoked', R.KEY_STATE_REVOKED)
      }
      if (state !== ACTIVE || keys?.activeKid === undefined) {
        return this.reject('challenge', actor, 'revoked', R.ROTATION_OLD_KEY_MISMATCH)
      }
      if (findUnexpiredRetiringKey(session, Date.now()) !== undefined) {
        return this.reject('challenge', actor, 'revoked', R.ROTATION_IN_PROGRESS)
      }
      // 可选字段经 DTO 转换后可能是 undefined / null / '' —— 只在显式给出非空值时做提示校验
      // （缺省 = 服务端以当前 activeKid 为准；不能把 null 误判成「不匹配」）。
      if (
        typeof payload.previousKid === 'string' &&
        payload.previousKid !== '' &&
        payload.previousKid !== keys.activeKid
      ) {
        return this.reject('challenge', actor, 'revoked', R.ROTATION_OLD_KEY_MISMATCH)
      }
    }

    const now = Date.now()
    const challengeId = randomSessionKeyChallengeId()
    const challenge = randomSessionKeyChallenge()
    const issuedAt = now
    const expiresAt = now + SIGN_V3_CHALLENGE_TTL_MS

    const record: ISessionKeyChallengeRecord = {
      v: 1,
      purpose,
      userId: actor.userId,
      deviceId: actor.deviceId,
      sid: actor.sid,
      ...(actor.realm === null || actor.realm === undefined ? {} : { realm: actor.realm }),
      ...(actor.clientType === null || actor.clientType === undefined
        ? {}
        : { clientType: actor.clientType }),
      challenge,
      issuedAt,
      expiresAt,
    }

    await this.cacheSignService.setSessionKeyChallenge(
      challengeId,
      record,
      Math.ceil(SIGN_V3_CHALLENGE_TTL_MS / 1000),
    )

    this.recordLifecycle('challenge', 'success', 'ok', actor, { purpose })

    return new SessionKeyChallengeResponseDTO({
      challengeId,
      challenge,
      purpose,
      sid: actor.sid,
      userId: actor.userId,
      deviceId: actor.deviceId,
      issuedAt,
      expiresAt,
    })
  }

  /* ------------------------------------------------------------------ */
  /* challenge 消费 / 绑定校验                                             */
  /* ------------------------------------------------------------------ */

  private async consumeChallenge(
    action: 'register' | 'rotate',
    actor: ISessionKeyActor,
    challengeId: string,
    expectedPurpose: 'register' | 'rotate',
  ): Promise<ISessionKeyChallengeRecord> {
    if (!SESSION_KEY_CHALLENGE_ID_PATTERN.test(challengeId)) {
      return this.reject(action, actor, 'challenge', R.CHALLENGE_INVALID)
    }

    const record =
      await this.cacheSignService.takeSessionKeyChallenge<ISessionKeyChallengeRecord>(challengeId)

    if (record === null || record === undefined) {
      return this.reject(action, actor, 'challenge', R.CHALLENGE_INVALID)
    }

    if (
      record.purpose !== expectedPurpose ||
      record.userId !== actor.userId ||
      record.deviceId !== actor.deviceId ||
      record.sid !== actor.sid
    ) {
      return this.reject(action, actor, 'challenge', R.CHALLENGE_BINDING_MISMATCH)
    }

    if (Date.now() > record.expiresAt) {
      return this.reject(action, actor, 'challenge', R.CHALLENGE_EXPIRED)
    }

    return record
  }

  /* ------------------------------------------------------------------ */
  /* register                                                            */
  /* ------------------------------------------------------------------ */

  async register(
    rawActor: ISessionKeyActor,
    payload: {
      challengeId: string
      kid: string
      alg: string
      publicKey: string
      signature: string
    },
  ): Promise<SessionKeyRegisterResponseDTO> {
    const actor = this.normalizeActor(rawActor, 'register')

    const record = await this.consumeChallenge('register', actor, payload.challengeId, 'register')

    const parsedKey = this.validateKeyMaterial('register', actor, payload)

    const now = Date.now()

    return this.runWithSidLock(actor.sid, async () => {
      const session = await this.authSessionService.getAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sid,
      )
      if (session === null) return this.rejectSessionMissing('register', actor)

      const existing = session.sessionKeys
      const state = existing?.state ?? NONE

      if (state === ACTIVE) {
        const activeKey = existing?.keys.find((key) => key.kid === existing.activeKid)
        if (
          activeKey !== undefined &&
          activeKey.kid === payload.kid &&
          activeKey.spki === parsedKey.spki
        ) {
          // 并发 / 响应丢失重试的幂等成功：不重复写记录，也不要求仍处于 fresh-login 窗口。
          this.recordLifecycle('register', 'success', 'ok', actor, {
            kid: payload.kid,
            idempotent: true,
          })
          return new SessionKeyRegisterResponseDTO({
            sid: actor.sid,
            kid: activeKey.kid,
            alg: SIGN_V3_ALG,
            state: ACTIVE,
            registeredAt: existing?.registeredAt ?? activeKey.createdAt,
          })
        }
        return this.reject('register', actor, 'revoked', R.ALREADY_REGISTERED)
      }
      if (state === REVOKED) {
        return this.reject('register', actor, 'revoked', R.KEY_STATE_REVOKED)
      }

      const fresh = await this.isFreshLogin(actor, session, now)
      if (!fresh) {
        return this.reject('register', actor, 'revoked', R.REGISTER_NOT_FRESH)
      }

      const popRaw = buildSessionKeyPopRaw({
        purpose: 'register',
        sid: actor.sid,
        userId: actor.userId,
        deviceId: actor.deviceId,
        kid: payload.kid,
        alg: payload.alg,
        spkiSha256Hex: parsedKey.fp,
        previousKid: '',
        challengeId: payload.challengeId,
        challenge: record.challenge,
        issuedAt: record.issuedAt,
        expiresAt: record.expiresAt,
      })

      if (!(await verifySessionKeyEs256(parsedKey.spki, popRaw, payload.signature))) {
        return this.reject('register', actor, 'challenge', R.POP_INVALID, { kid: payload.kid })
      }

      const keyRecord: IWalnutAuthSessionKeyRecord = {
        kid: parsedKey.kid,
        alg: SIGN_V3_ALG,
        spki: parsedKey.spki,
        fp: parsedKey.fp,
        state: RECORD_ACTIVE,
        createdAt: now,
      }
      const nextSession: AuthSession = {
        ...session,
        sessionKeys: {
          state: ACTIVE,
          activeKid: parsedKey.kid,
          registeredAt: now,
          keys: [keyRecord],
        },
      }

      await this.authSessionService.saveAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sid,
        nextSession,
      )

      this.recordLifecycle('register', 'success', 'ok', actor, { kid: parsedKey.kid })
      this.logger.log(`Session P-256 key registered: kid=${parsedKey.kid} user=${actor.userId}`)

      return new SessionKeyRegisterResponseDTO({
        sid: actor.sid,
        kid: parsedKey.kid,
        alg: SIGN_V3_ALG,
        state: ACTIVE,
        registeredAt: now,
      })
    })
  }

  /* ------------------------------------------------------------------ */
  /* rotate                                                              */
  /* ------------------------------------------------------------------ */

  async rotate(
    rawActor: ISessionKeyActor,
    payload: {
      challengeId: string
      kid: string
      alg: string
      publicKey: string
      signature: string
      previousKid: string
      previousSignature: string
    },
  ): Promise<SessionKeyRotateResponseDTO> {
    const actor = this.normalizeActor(rawActor, 'rotate')

    const record = await this.consumeChallenge('rotate', actor, payload.challengeId, 'rotate')

    const parsedKey = this.validateKeyMaterial('rotate', actor, payload)

    if (typeof payload.previousKid !== 'string' || payload.previousKid === '') {
      return this.reject('rotate', actor, 'challenge', R.PREVIOUS_PROOF_MISSING)
    }
    if (typeof payload.previousSignature !== 'string' || payload.previousSignature === '') {
      return this.reject('rotate', actor, 'challenge', R.PREVIOUS_PROOF_MISSING)
    }

    const now = Date.now()

    return this.runWithSidLock(actor.sid, async () => {
      const session = await this.authSessionService.getAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sid,
      )
      if (session === null) return this.rejectSessionMissing('rotate', actor)

      const existing = session.sessionKeys
      const state = existing?.state ?? NONE

      if (state === REVOKED) {
        return this.reject('rotate', actor, 'revoked', R.KEY_STATE_REVOKED)
      }
      if (state !== ACTIVE || existing?.activeKid === undefined) {
        return this.reject('rotate', actor, 'revoked', R.ROTATION_OLD_KEY_MISMATCH)
      }
      if (existing.activeKid !== payload.previousKid) {
        return this.reject('rotate', actor, 'revoked', R.ROTATION_OLD_KEY_MISMATCH, {
          previousKid: payload.previousKid,
        })
      }
      if (payload.kid === existing.activeKid) {
        return this.reject('rotate', actor, 'challenge', R.KID_MISMATCH)
      }
      if (existing.keys.some((key) => key.kid === payload.kid)) {
        return this.reject('rotate', actor, 'challenge', R.KID_MISMATCH)
      }
      if (findUnexpiredRetiringKey(session, now) !== undefined) {
        return this.reject('rotate', actor, 'revoked', R.ROTATION_IN_PROGRESS)
      }

      const oldKey = existing.keys.find(
        (key) => key.kid === existing.activeKid && key.state === RECORD_ACTIVE,
      )
      if (oldKey === undefined) {
        return this.reject('rotate', actor, 'revoked', R.ROTATION_OLD_KEY_MISMATCH)
      }

      let popRaw: string
      try {
        popRaw = buildSessionKeyPopRaw({
          purpose: 'rotate',
          sid: actor.sid,
          userId: actor.userId,
          deviceId: actor.deviceId,
          kid: payload.kid,
          alg: payload.alg,
          spkiSha256Hex: parsedKey.fp,
          previousKid: payload.previousKid,
          challengeId: payload.challengeId,
          challenge: record.challenge,
          issuedAt: record.issuedAt,
          expiresAt: record.expiresAt,
        })
      } catch {
        return this.reject('rotate', actor, 'challenge', R.POP_INVALID)
      }

      if (!(await verifySessionKeyEs256(parsedKey.spki, popRaw, payload.signature))) {
        return this.reject('rotate', actor, 'challenge', R.POP_INVALID, { kid: payload.kid })
      }

      if (!(await verifySessionKeyEs256(oldKey.spki, popRaw, payload.previousSignature))) {
        return this.reject('rotate', actor, 'challenge', R.PREVIOUS_PROOF_INVALID, {
          previousKid: payload.previousKid,
        })
      }

      const retireAt = now + SIGN_V3_ROTATE_GRACE_MS
      const retained = pruneExpiredRetiringKeys(existing.keys, now).map((key) =>
        key.kid === existing.activeKid
          ? Object.assign({}, key, { state: RECORD_RETIRING, retireAt })
          : key,
      )
      const newKey: IWalnutAuthSessionKeyRecord = {
        kid: parsedKey.kid,
        alg: SIGN_V3_ALG,
        spki: parsedKey.spki,
        fp: parsedKey.fp,
        state: RECORD_ACTIVE,
        createdAt: now,
      }

      const nextSession: AuthSession = {
        ...session,
        sessionKeys: {
          state: ACTIVE,
          activeKid: parsedKey.kid,
          registeredAt: existing.registeredAt ?? now,
          keys: [...retained, newKey],
        },
      }

      await this.authSessionService.saveAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sid,
        nextSession,
      )

      this.recordLifecycle('rotate', 'success', 'ok', actor, {
        kid: parsedKey.kid,
        previousKid: payload.previousKid,
        retiredAt: retireAt,
      })
      this.logger.log(
        `Session P-256 key rotated: previousKid=${payload.previousKid} kid=${parsedKey.kid} user=${actor.userId}`,
      )

      return new SessionKeyRotateResponseDTO({
        activeKid: parsedKey.kid,
        previousKid: payload.previousKid,
        previousRetireAt: retireAt,
      })
    })
  }

  /* ------------------------------------------------------------------ */
  /* revoke                                                              */
  /* ------------------------------------------------------------------ */

  async revoke(rawActor: ISessionKeyActor): Promise<true> {
    const actor = this.normalizeActor(rawActor, 'revoke')
    const now = Date.now()

    return this.runWithSidLock(actor.sid, async () => {
      const session = await this.authSessionService.getAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sid,
      )
      if (session === null) return this.rejectSessionMissing('revoke', actor)

      const state = session.sessionKeys?.state ?? NONE
      if (state === NONE || state === REVOKED) {
        // 幂等：无 key / 已撤销都返回 true（重试不报错；不授予任何权限）。
        this.recordLifecycle('revoke', 'success', 'ok', actor, { idempotent: true })
        return true as const
      }

      const nextSession: AuthSession = {
        ...session,
        sessionKeys: {
          state: REVOKED,
          revokedAt: now,
          keys: [],
        },
      }

      await this.authSessionService.saveAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sid,
        nextSession,
      )

      this.recordLifecycle('revoke', 'success', 'ok', actor, {
        ...(session.sessionKeys?.activeKid === undefined
          ? {}
          : { kid: session.sessionKeys.activeKid }),
      })
      this.logger.log(`Session P-256 key revoked: user=${actor.userId}`)

      return true as const
    })
  }

  /* ------------------------------------------------------------------ */
  /* status                                                              */
  /* ------------------------------------------------------------------ */

  async status(rawActor: ISessionKeyActor): Promise<SessionKeyStatusResponseDTO> {
    const actor = this.normalizeActor(rawActor, 'challenge')

    const session = await this.authSessionService.getAuthSessionRecord(
      actor.userId,
      actor.deviceId,
      actor.sid,
    )
    if (session === null) return this.rejectSessionMissing('challenge', actor)

    const now = Date.now()
    const keys = session.sessionKeys
    const state = keys?.state ?? NONE
    const capabilities = resolveSignV3Capabilities()

    const activeKey =
      state === ACTIVE ? (keys?.keys.find((key) => key.kid === keys.activeKid) ?? null) : null
    const retiringKey = findUnexpiredRetiringKey(session, now) ?? null

    let registration: { allowed: boolean; reason: string }
    if (state === ACTIVE) {
      registration = { allowed: false, reason: R.ALREADY_REGISTERED }
    } else if (state === REVOKED) {
      registration = { allowed: false, reason: R.KEY_STATE_REVOKED }
    } else if (await this.isMfaPending(actor, session, now)) {
      // MFA-pending：AT 已发但 MFA 未完成，不能登记 sk1；客户端在 pending 期间用 v3-pre（pk1）。
      registration = { allowed: false, reason: 'mfa_pending' }
    } else if (await this.isFreshLogin(actor, session, now)) {
      registration = { allowed: true, reason: 'fresh_login_ok' }
    } else {
      registration = { allowed: false, reason: R.REGISTER_NOT_FRESH }
    }

    return new SessionKeyStatusResponseDTO({
      key: new SessionKeyStatusKeyDTO({
        state,
        activeKid: state === ACTIVE ? (keys?.activeKid ?? null) : null,
        alg: activeKey?.alg ?? null,
        registeredAt:
          state === ACTIVE ? (keys?.registeredAt ?? activeKey?.createdAt ?? null) : null,
        previousKid: retiringKey?.kid ?? null,
        previousRetireAt: retiringKey?.retireAt ?? null,
      }),
      registration: new SessionKeyStatusRegistrationDTO(registration),
      signVersions: new SessionKeyStatusSignVersionsDTO({
        accepted: [...capabilities.accepted],
        recommended: capabilities.recommended,
        required: capabilities.required,
      }),
    })
  }

  /* ------------------------------------------------------------------ */
  /* 公共校验                                                            */
  /* ------------------------------------------------------------------ */

  /** 校验 alg / kid / SPKI / 指纹 / kid 派生；失败 40128（换 challenge 重试）。 */
  private validateKeyMaterial(
    action: 'register' | 'rotate',
    actor: ISessionKeyActor,
    payload: { kid: string; alg: string; publicKey: string; signature: string },
  ): { spki: string; fp: string; kid: string } {
    if (payload.alg !== SIGN_V3_ALG) {
      return this.reject(action, actor, 'challenge', R.ALG_UNSUPPORTED)
    }
    if (typeof payload.kid !== 'string' || payload.kid === '') {
      return this.reject(action, actor, 'challenge', R.KID_MISMATCH)
    }
    const parsed = parseSessionKeyPublicKey(payload.publicKey)
    if (parsed === null) {
      return this.reject(action, actor, 'challenge', R.KID_MISMATCH)
    }
    if (parsed.kid !== payload.kid) {
      return this.reject(action, actor, 'challenge', R.KID_MISMATCH)
    }
    return parsed
  }
}
