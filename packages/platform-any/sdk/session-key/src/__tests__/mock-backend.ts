/**
 * 测试用「真实密码学 + 内存状态」的会话 key 服务端替身（mock transport）。
 *
 * 不是“只录调用”：它用 `@walnut/crypto-sdk/p256` 的 `verifyP256Sha256` 真实验签
 * （PoP / 旧 key proof / 新 key PoP），按 ADR 0055 §3.4 维护 state / activeKid / retiring /
 * challenge 一次性与 fresh-login 窗口。管理器测试因此覆盖「SDK ↔ protocol ↔ crypto」真集成。
 */

import type {
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyRotateRequest,
  SessionKeyRotateResponse,
  SessionKeySignVersions,
  SessionKeyStatus,
  SessionKeyTransportPort,
  SignV3Mode,
} from '../types'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import {
  buildSessionKeyPopRaw,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
  SIGN_V3_ALG,
} from '@walnut/sign-sdk/protocol'

export type MockServerOp = 'challenge' | 'register' | 'rotate' | 'revoke' | 'status'

export interface MockHttpError extends Error {
  code: number
  meta: { reason?: string }
}

export function mockHttpError(code: number, reason?: string): MockHttpError {
  const error = new Error(`mock server error ${code}`) as MockHttpError
  error.code = code
  error.meta = reason === undefined ? {} : { reason }
  return error
}

export interface MockKeyEntry {
  spki: string
  state: 'active' | 'retiring'
  retireAt: number | null
}

export interface MockServerState {
  state: 'none' | 'active' | 'revoked'
  activeKid: string | null
  previousKid: string | null
  previousRetireAt: number | null
  keys: Map<string, MockKeyEntry>
  registeredAt: number | null
}

export interface MockServerOptions {
  sid: string
  userId?: string
  deviceId?: string
  now?: () => number
  /** 默认 now + 5 分钟；传 0 可模拟非 fresh-login。 */
  freshLoginUntil?: number
  mode?: SignV3Mode
  /** 已 revoked 时 revoke 是抛 40127（测试幂等分支）还是返回 true。 */
  revokedRevokeThrows?: boolean
}

export interface MockSessionKeyServer {
  transport: SessionKeyTransportPort
  server: MockServerState
  counts: Record<MockServerOp, number>
  challenges: Map<
    string,
    {
      challengeId: string
      challenge: string
      purpose: 'register' | 'rotate'
      sid: string
      userId: string
      deviceId: string
      issuedAt: number
      expiresAt: number
      used: boolean
    }
  >
  failNext: (op: MockServerOp, error: unknown) => void
  failNextCode: (op: MockServerOp, code: number, reason?: string) => void
  /** 服务端完成状态提交后再抛错：模拟“已提交但响应丢失 / 客户端 timeout”的歧义窗口。 */
  failNextAfterCommit: (op: 'register' | 'rotate', error: unknown) => void
  pushChallenge: (input: SessionKeyChallengeRequest) => SessionKeyChallengeResponse
}

export function createMockSessionKeyServer(options: MockServerOptions): MockSessionKeyServer {
  const sid = options.sid
  const userId = options.userId ?? 'user-1'
  const deviceId = options.deviceId ?? 'device-1'
  const now = options.now ?? Date.now
  const freshLoginUntil = options.freshLoginUntil ?? now() + 300_000
  const mode = options.mode ?? 'prefer'

  const server: MockServerState = {
    state: 'none',
    activeKid: null,
    previousKid: null,
    previousRetireAt: null,
    keys: new Map(),
    registeredAt: null,
  }
  const counts: Record<MockServerOp, number> = {
    challenge: 0,
    register: 0,
    rotate: 0,
    revoke: 0,
    status: 0,
  }
  const failures: Record<MockServerOp, unknown[]> = {
    challenge: [],
    register: [],
    rotate: [],
    revoke: [],
    status: [],
  }
  const postCommitFailures: Record<'register' | 'rotate', unknown[]> = {
    register: [],
    rotate: [],
  }
  const challenges: MockSessionKeyServer['challenges'] = new Map()
  let challengeSeq = 0

  function maybeFail(op: MockServerOp): void {
    const next = failures[op].shift()
    if (next !== undefined) throw next
  }

  function maybeFailAfterCommit(op: 'register' | 'rotate'): void {
    const next = postCommitFailures[op].shift()
    if (next !== undefined) throw next
  }

  function signVersions(): SessionKeySignVersions {
    const accepted: readonly (2 | 3)[] = mode === 'off' ? [2] : mode === 'required' ? [3] : [2, 3]
    return {
      mode,
      accepted,
      recommended: mode === 'prefer' || mode === 'required' ? 3 : 2,
      required: mode === 'required',
    }
  }

  function registration(): SessionKeyStatus['registration'] {
    if (server.state === 'active') return { allowed: false, reason: 'already_registered' }
    if (server.state === 'revoked') return { allowed: false, reason: 'key_state_revoked' }
    if (now() > freshLoginUntil) return { allowed: false, reason: 'register_not_fresh' }
    return { allowed: true, reason: 'fresh_login_ok' }
  }

  function nextChallengeRecord(
    purpose: 'register' | 'rotate',
    previousKid?: string,
  ): SessionKeyChallengeResponse {
    challengeSeq += 1
    const issuedAt = now()
    const record = {
      challengeId: `sc_${challengeSeq.toString(16).padStart(32, '0')}`,
      challenge: `mock-challenge-${challengeSeq}-${purpose}`,
      purpose,
      sid,
      userId,
      deviceId,
      issuedAt,
      expiresAt: issuedAt + 120_000,
      used: false,
      ...(previousKid === undefined ? {} : { previousKid }),
    }
    challenges.set(record.challengeId, record)
    return {
      challengeId: record.challengeId,
      challenge: record.challenge,
      purpose: record.purpose,
      sid: record.sid,
      userId: record.userId,
      deviceId: record.deviceId,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
    }
  }

  const transport: SessionKeyTransportPort = {
    async challenge(input: SessionKeyChallengeRequest): Promise<SessionKeyChallengeResponse> {
      counts.challenge += 1
      maybeFail('challenge')
      // 与真实 server（session-key.service.ts challenge）对齐的状态规则：
      // active 时 register challenge → 40127 already_registered；retiring 未过期时 rotate challenge →
      // 40127 rotation_in_progress；revoked → key_state_revoked。避免测试在真实会 40127 的路径上假绿。
      if (input.purpose === 'register') {
        if (server.state === 'active') throw mockHttpError(40127, 'already_registered')
        if (server.state === 'revoked') throw mockHttpError(40127, 'key_state_revoked')
      } else {
        if (server.state === 'revoked') throw mockHttpError(40127, 'key_state_revoked')
        if (server.state !== 'active' || server.activeKid === null) {
          throw mockHttpError(40127, 'rotation_old_key_mismatch')
        }
        const hasRetiring = [...server.keys.values()].some(
          (key) => key.state === 'retiring' && (key.retireAt ?? 0) > now(),
        )
        if (hasRetiring) throw mockHttpError(40127, 'rotation_in_progress')
        if (
          typeof input.previousKid === 'string' &&
          input.previousKid !== '' &&
          input.previousKid !== server.activeKid
        ) {
          throw mockHttpError(40127, 'rotation_old_key_mismatch')
        }
      }
      return nextChallengeRecord(input.purpose, input.previousKid)
    },

    async register(input: SessionKeyRegisterRequest): Promise<SessionKeyRegisterResponse> {
      counts.register += 1
      maybeFail('register')
      const challenge = challenges.get(input.challengeId)
      if (challenge === undefined) throw mockHttpError(40128, 'challenge_invalid')
      if (challenge.used) throw mockHttpError(40128, 'challenge_used')
      if (challenge.purpose !== 'register' || challenge.sid !== sid) {
        throw mockHttpError(40128, 'challenge_binding_mismatch')
      }
      if (now() > challenge.expiresAt) throw mockHttpError(40128, 'challenge_expired')
      if (input.alg !== SIGN_V3_ALG) throw mockHttpError(40128, 'alg_unsupported')
      // 绑定 / 格式通过后消费 challenge（PoP 失败也作废，ADR §3.4）。
      challenge.used = true
      let expectedKid: string
      try {
        expectedKid = sessionKeyKidForSpki(input.publicKey)
      } catch {
        throw mockHttpError(40128, 'kid_mismatch')
      }
      if (input.kid !== expectedKid) throw mockHttpError(40128, 'kid_mismatch')

      if (server.state === 'active') {
        const existing = server.keys.get(input.kid)
        if (server.activeKid === input.kid && existing?.spki === input.publicKey) {
          // 同 kid + 同 SPKI 的重复登记：幂等 20000（并发 / 响应丢失重试）。
          return {
            sid,
            kid: input.kid,
            alg: SIGN_V3_ALG,
            state: 'active',
            registeredAt: server.registeredAt ?? now(),
          }
        }
        throw mockHttpError(40127, 'already_registered')
      }
      if (server.state === 'revoked') throw mockHttpError(40127, 'key_state_revoked')
      if (now() > freshLoginUntil) throw mockHttpError(40127, 'register_not_fresh')

      const raw = buildSessionKeyPopRaw({
        purpose: 'register',
        sid,
        userId,
        deviceId,
        kid: input.kid,
        alg: SIGN_V3_ALG,
        spkiSha256Hex: sessionKeyFingerprint(input.publicKey),
        previousKid: '',
        challengeId: challenge.challengeId,
        challenge: challenge.challenge,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      })
      if (!(await verifyP256Sha256(input.publicKey, raw, input.signature))) {
        throw mockHttpError(40128, 'pop_invalid')
      }
      server.state = 'active'
      server.activeKid = input.kid
      server.registeredAt = now()
      server.keys.set(input.kid, { spki: input.publicKey, state: 'active', retireAt: null })
      maybeFailAfterCommit('register')
      return {
        sid,
        kid: input.kid,
        alg: SIGN_V3_ALG,
        state: 'active',
        registeredAt: server.registeredAt,
      }
    },

    async rotate(input: SessionKeyRotateRequest): Promise<SessionKeyRotateResponse> {
      counts.rotate += 1
      maybeFail('rotate')
      const challenge = challenges.get(input.challengeId)
      if (challenge === undefined) throw mockHttpError(40128, 'challenge_invalid')
      if (challenge.used) throw mockHttpError(40128, 'challenge_used')
      if (challenge.purpose !== 'rotate' || challenge.sid !== sid) {
        throw mockHttpError(40128, 'challenge_binding_mismatch')
      }
      if (now() > challenge.expiresAt) throw mockHttpError(40128, 'challenge_expired')
      challenge.used = true
      if (server.state !== 'active' || server.activeKid === null) {
        throw mockHttpError(40127, 'key_state_revoked')
      }
      if (input.alg !== SIGN_V3_ALG) throw mockHttpError(40128, 'alg_unsupported')
      let expectedKid: string
      try {
        expectedKid = sessionKeyKidForSpki(input.publicKey)
      } catch {
        throw mockHttpError(40128, 'kid_mismatch')
      }
      if (input.kid !== expectedKid) throw mockHttpError(40128, 'kid_mismatch')
      if (input.previousKid !== server.activeKid) {
        throw mockHttpError(40127, 'rotation_old_key_mismatch')
      }
      if (input.kid === input.previousKid) throw mockHttpError(40128, 'kid_mismatch')
      const hasRetiring = [...server.keys.values()].some(
        (key) => key.state === 'retiring' && (key.retireAt ?? 0) > now(),
      )
      if (hasRetiring) throw mockHttpError(40127, 'rotation_in_progress')
      const oldKey = server.keys.get(input.previousKid)
      if (oldKey === undefined) throw mockHttpError(40127, 'rotation_old_key_mismatch')

      const raw = buildSessionKeyPopRaw({
        purpose: 'rotate',
        sid,
        userId,
        deviceId,
        kid: input.kid,
        alg: SIGN_V3_ALG,
        spkiSha256Hex: sessionKeyFingerprint(input.publicKey),
        previousKid: input.previousKid,
        challengeId: challenge.challengeId,
        challenge: challenge.challenge,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      })
      const newOk = await verifyP256Sha256(input.publicKey, raw, input.signature)
      const oldOk = await verifyP256Sha256(oldKey.spki, raw, input.previousSignature)
      if (!newOk) throw mockHttpError(40128, 'pop_invalid')
      if (!oldOk) throw mockHttpError(40128, 'previous_proof_invalid')

      const retireAt = now() + 120_000
      oldKey.state = 'retiring'
      oldKey.retireAt = retireAt
      server.keys.set(input.kid, { spki: input.publicKey, state: 'active', retireAt: null })
      server.previousKid = input.previousKid
      server.previousRetireAt = retireAt
      server.activeKid = input.kid
      maybeFailAfterCommit('rotate')
      return { activeKid: input.kid, previousKid: input.previousKid, previousRetireAt: retireAt }
    },

    async revoke(): Promise<boolean> {
      counts.revoke += 1
      maybeFail('revoke')
      if (server.state === 'revoked' && options.revokedRevokeThrows === true) {
        throw mockHttpError(40127, 'key_state_revoked')
      }
      server.state = 'revoked'
      server.activeKid = null
      server.keys.clear()
      return true
    },

    async status(): Promise<SessionKeyStatus> {
      counts.status += 1
      maybeFail('status')
      return {
        key: {
          state: server.state,
          activeKid: server.state === 'active' ? server.activeKid : null,
          alg: server.state === 'active' ? SIGN_V3_ALG : null,
          registeredAt: server.state === 'active' ? server.registeredAt : null,
          previousKid: server.state === 'active' ? server.previousKid : null,
          previousRetireAt: server.state === 'active' ? server.previousRetireAt : null,
        },
        registration: registration(),
        signVersions: signVersions(),
      }
    },
  }

  return {
    transport,
    server,
    counts,
    challenges,
    failNext(op, error) {
      failures[op].push(error)
    },
    failNextCode(op, code, reason) {
      failures[op].push(mockHttpError(code, reason))
    },
    failNextAfterCommit(op, error) {
      postCommitFailures[op].push(error)
    },
    pushChallenge(input) {
      return nextChallengeRecord(input.purpose, input.previousKid)
    },
  }
}
