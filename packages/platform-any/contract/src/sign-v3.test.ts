import { describe, expect, it } from 'vitest'

import { WalnutAdminConstAppResponseCode } from './response-code'
import { AuthRoutes } from './routes'
import {
  SESSION_KEY_CHALLENGE_ID_PATTERN,
  SESSION_KEY_CHALLENGE_ID_PREFIX,
  SESSION_KEY_CHALLENGE_PATTERN,
  WalnutAdminConstSessionKeyPurpose,
  WalnutAdminConstSessionKeyRecordState,
  WalnutAdminConstSessionKeyState,
} from './session-key'
import {
  isWalnutAdminSignV3Mode,
  resolveSignV3Capabilities,
  SESSION_KEY_POP_DOMAIN,
  SESSION_KEY_POP_FIELDS,
  SIGN_V3_ALG,
  SIGN_V3_BODY_SHA256_PATTERN,
  SIGN_V3_CANONICAL_FIELDS,
  SIGN_V3_CANONICAL_PREFIX,
  SIGN_V3_CHALLENGE_TTL_MS,
  SIGN_V3_ENVELOPE_PATTERN,
  SIGN_V3_ENVELOPE_PREFIX,
  SIGN_V3_FUTURE_SKEW_MS,
  SIGN_V3_KID_BYTES,
  SIGN_V3_KID_PATTERN,
  SIGN_V3_KID_PREFIX,
  SIGN_V3_NONCE_PATTERN,
  SIGN_V3_NONCE_TTL_SECONDS,
  SIGN_V3_PAST_SKEW_MS,
  SIGN_V3_PREAUTH_CANONICAL_FIELDS,
  SIGN_V3_PREAUTH_CANONICAL_PREFIX,
  SIGN_V3_PREAUTH_ENVELOPE_PATTERN,
  SIGN_V3_PREAUTH_KID_PATTERN,
  SIGN_V3_PREAUTH_KID_PREFIX,
  SIGN_V3_PREAUTH_POP_DOMAIN,
  SIGN_V3_PREAUTH_POP_FIELDS,
  SIGN_V3_REGISTER_FRESH_MS,
  SIGN_V3_ROTATE_GRACE_MS,
  SIGN_V3_SHA256_HEX_PATTERN,
  SIGN_V3_SID_PATTERN,
  SIGN_V3_SIGNATURE_BYTES,
  SIGN_V3_SIGNATURE_PATTERN,
  SIGN_V3_VERSION,
  WalnutAdminConstSignV3Mode,
  WalnutAdminConstSignV3Reason,
  WalnutAdminConstSignVersionPreference,
} from './sign-v3'

/**
 * Sign v3 契约的行为测试：错误码数值 / 路由 / 协议形态 / 模式映射。
 * 快照（index.test.ts）负责“值不能静默漂移”，这里负责“语义确实符合 ADR 0055”。
 */
describe('sign v3 contract', () => {
  it('exposes 40125–40129 with the frozen names; v2 40112/40113 unchanged', () => {
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REQUIRED).toBe(40125)
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_INVALID).toBe(40126)
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED).toBe(40127)
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID).toBe(40128)
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED).toBe(40129)
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE).toBe(40112)
    expect(WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE).toBe(40113)
  })

  it('registers the five session-key routes under /auth', () => {
    expect(AuthRoutes.SESSION_KEY).toBe('/auth/session-key')
    expect(AuthRoutes.SESSION_KEY_CHALLENGE).toBe('/auth/session-key/challenge')
    expect(AuthRoutes.SESSION_KEY_REGISTER).toBe('/auth/session-key/register')
    expect(AuthRoutes.SESSION_KEY_ROTATE).toBe('/auth/session-key/rotate')
    expect(AuthRoutes.SESSION_KEY_STATUS).toBe('/auth/session-key/status')
  })

  it('freezes the canonical field order (11 fields) and PoP field order (12 fields)', () => {
    expect(SIGN_V3_CANONICAL_PREFIX).toBe('v3')
    expect(SIGN_V3_CANONICAL_FIELDS).toEqual([
      'method',
      'path',
      'query',
      'contentType',
      'bodySha256Hex',
      'timestamp',
      'nonce',
      'kid',
      'sid',
      'ticketId',
      'ua',
    ])
    expect(SESSION_KEY_POP_DOMAIN).toBe('walnut-session-key-pop-v1')
    expect(SESSION_KEY_POP_FIELDS).toEqual([
      'purpose',
      'sid',
      'userId',
      'deviceId',
      'kid',
      'alg',
      'spkiSha256Hex',
      'previousKid',
      'challengeId',
      'challenge',
      'issuedAt',
      'expiresAt',
    ])
  })

  it('pins wire shapes: version / alg / kid / signature / envelope / nonce / sid', () => {
    expect(SIGN_V3_VERSION).toBe('3')
    expect(SIGN_V3_ALG).toBe('ES256')
    expect(SIGN_V3_KID_PREFIX).toBe('sk1-')
    expect(SIGN_V3_KID_BYTES).toBe(12)
    expect(SIGN_V3_SIGNATURE_BYTES).toBe(64)
    expect(SIGN_V3_ENVELOPE_PREFIX).toBe('v3.')
    expect(SIGN_V3_KID_PATTERN.source).toBe('^sk1-[\\w-]{16}$')
    expect(SIGN_V3_SIGNATURE_PATTERN.source).toBe('^[\\w-]{86}$')
    expect(SIGN_V3_NONCE_PATTERN.source).toBe('^[0-9a-f]{32}$')
    expect(SIGN_V3_SID_PATTERN.source).toBe('^[0-9a-f]{32}$')
    expect(SIGN_V3_SHA256_HEX_PATTERN.source).toBe('^[0-9a-f]{64}$')
    expect(SIGN_V3_BODY_SHA256_PATTERN).toBe(SIGN_V3_SHA256_HEX_PATTERN)

    const kid = 'sk1-AbCdEfGhIjKlMnOp'
    const signature = 'A'.repeat(86)
    expect(SIGN_V3_KID_PATTERN.test(kid)).toBe(true)
    expect(SIGN_V3_SIGNATURE_PATTERN.test(signature)).toBe(true)
    expect(SIGN_V3_ENVELOPE_PATTERN.exec(`v3.${kid}.${signature}`)?.slice(1)).toEqual([
      kid,
      signature,
    ])
    // 不是 v2 前缀 / padding / 多段 / 裸签名
    expect(SIGN_V3_ENVELOPE_PATTERN.test(`v2.${kid}.${signature}`)).toBe(false)
    expect(SIGN_V3_ENVELOPE_PATTERN.test(`v3.${kid}.${signature}=`)).toBe(false)
    expect(SIGN_V3_ENVELOPE_PATTERN.test(`v3.${kid}.${signature}.x`)).toBe(false)
    expect(SIGN_V3_ENVELOPE_PATTERN.test(`v3.${kid}`)).toBe(false)
  })

  it('pins pre-auth (pk1- / v3-pre) wire shapes and keeps them isolated from sk1- / v3', () => {
    const pk1Kid = 'pk1-AbCdEfGhIjKlMnOp'
    const sk1Kid = 'sk1-AbCdEfGhIjKlMnOp'
    const signature = 'A'.repeat(86)
    expect(SIGN_V3_PREAUTH_KID_PREFIX).toBe('pk1-')
    expect(SIGN_V3_PREAUTH_KID_PATTERN.source).toBe('^pk1-[\\w-]{16}$')
    expect(SIGN_V3_PREAUTH_ENVELOPE_PATTERN.source).toBe('^v3\\.(pk1-[\\w-]{16})\\.([\\w-]{86})$')
    expect(SIGN_V3_PREAUTH_CANONICAL_PREFIX).toBe('v3-pre')
    expect(SIGN_V3_PREAUTH_CANONICAL_FIELDS).toEqual([
      'method',
      'path',
      'query',
      'contentType',
      'bodySha256Hex',
      'timestamp',
      'nonce',
      'kid',
      'deviceId',
      'ticketId',
      'ua',
    ])
    expect(SIGN_V3_PREAUTH_POP_DOMAIN).toBe('walnut-preauth-key-pop-v1')
    expect(SIGN_V3_PREAUTH_POP_FIELDS).toEqual([
      'purpose',
      'deviceId',
      'kid',
      'alg',
      'spkiSha256Hex',
      'challengeId',
      'nonce',
      'issuedAt',
      'expiresAt',
    ])

    expect(SIGN_V3_PREAUTH_KID_PATTERN.test(pk1Kid)).toBe(true)
    expect(SIGN_V3_PREAUTH_KID_PATTERN.test(sk1Kid)).toBe(false)
    expect(SIGN_V3_KID_PATTERN.test(pk1Kid)).toBe(false)

    expect(SIGN_V3_PREAUTH_ENVELOPE_PATTERN.exec(`v3.${pk1Kid}.${signature}`)?.slice(1)).toEqual([
      pk1Kid,
      signature,
    ])
    // 信封前缀相同，但 kid 前缀严格分域：sk1 信封不进 preauth pattern，反之亦然
    expect(SIGN_V3_PREAUTH_ENVELOPE_PATTERN.test(`v3.${sk1Kid}.${signature}`)).toBe(false)
    expect(SIGN_V3_ENVELOPE_PATTERN.test(`v3.${pk1Kid}.${signature}`)).toBe(false)
    expect(SIGN_V3_PREAUTH_ENVELOPE_PATTERN.test(`v2.${pk1Kid}.${signature}`)).toBe(false)
    expect(SIGN_V3_PREAUTH_ENVELOPE_PATTERN.test(`v3.${pk1Kid}.${signature}=`)).toBe(false)
  })

  it('pins timing / TTL constants from ADR 0055', () => {
    expect(SIGN_V3_PAST_SKEW_MS).toBe(120_000)
    expect(SIGN_V3_FUTURE_SKEW_MS).toBe(60_000)
    expect(SIGN_V3_NONCE_TTL_SECONDS).toBe(240)
    expect(SIGN_V3_CHALLENGE_TTL_MS).toBe(120_000)
    expect(SIGN_V3_REGISTER_FRESH_MS).toBe(300_000)
    expect(SIGN_V3_ROTATE_GRACE_MS).toBe(120_000)
  })

  it('maps SIGN_V3_MODE → signVersions capability; unknown mode fails closed to off', () => {
    expect(WalnutAdminConstSignV3Mode).toEqual({
      OFF: 'off',
      OBSERVE: 'observe',
      PREFER: 'prefer',
      REQUIRED: 'required',
    })
    expect(resolveSignV3Capabilities('off')).toEqual({
      mode: 'off',
      accepted: [2],
      recommended: 2,
      required: false,
    })
    expect(resolveSignV3Capabilities('observe')).toEqual({
      mode: 'observe',
      accepted: [2, 3],
      recommended: 2,
      required: false,
    })
    expect(resolveSignV3Capabilities('prefer')).toEqual({
      mode: 'prefer',
      accepted: [2, 3],
      recommended: 3,
      required: false,
    })
    expect(resolveSignV3Capabilities('required')).toEqual({
      mode: 'required',
      accepted: [3],
      recommended: 3,
      required: true,
    })
    // 拼写错误 / 缺失 / 旧值 → fail-closed 到 off（不会意外开启 v3）
    expect(resolveSignV3Capabilities('requiredd')).toEqual(resolveSignV3Capabilities('off'))
    expect(resolveSignV3Capabilities(undefined)).toEqual(resolveSignV3Capabilities('off'))
    expect(resolveSignV3Capabilities(null)).toEqual(resolveSignV3Capabilities('off'))
    expect(isWalnutAdminSignV3Mode('prefer')).toBe(true)
    expect(isWalnutAdminSignV3Mode('2')).toBe(false)
  })

  it('keeps capability arrays fresh (callers cannot mutate shared state)', () => {
    const first = resolveSignV3Capabilities('prefer')
    ;(first.accepted as number[]).push(99)
    expect(resolveSignV3Capabilities('prefer').accepted).toEqual([2, 3])
  })

  it('pins the client sign-version preference vocabulary', () => {
    expect(WalnutAdminConstSignVersionPreference).toEqual({
      AUTO: 'auto',
      V2: '2',
      V3: '3',
    })
  })

  it('covers the ADR §4.6 meta.reason vocabulary with unique values', () => {
    const reasons = Object.values(WalnutAdminConstSignV3Reason)
    expect(new Set(reasons).size).toBe(reasons.length)
    const expected = [
      // 40125
      'v3_required',
      'no_session_key',
      'session_required',
      // 40126
      'envelope_invalid',
      'nonce_invalid',
      'unknown_kid',
      'kid_expired',
      'key_invalid',
      'signature_invalid',
      'body_invalid',
      'sid_mismatch',
      'nonce_replay',
      'timestamp_invalid',
      'timestamp_out_of_window',
      // 40127
      'key_state_revoked',
      'already_registered',
      'register_not_fresh',
      'rotation_in_progress',
      'rotation_old_key_mismatch',
      // 40128
      'previous_proof_missing',
      'previous_proof_invalid',
      'challenge_invalid',
      'challenge_expired',
      'challenge_used',
      'challenge_binding_mismatch',
      'kid_mismatch',
      'alg_unsupported',
      'pop_invalid',
      // 40129
      'v3_disabled',
      // pre-auth（复用 40125/40126/40129；reason 独立受控）
      'preauth_key_required',
      'preauth_key_unknown',
      'preauth_key_invalid',
      'preauth_key_pop_invalid',
      'preauth_signature_invalid',
      'preauth_nonce_replay',
      'preauth_device_missing',
      'preauth_device_mismatch',
      'preauth_envelope_invalid',
      'preauth_body_invalid',
    ]
    for (const reason of expected) expect(reasons).toContain(reason)
  })

  it('pins session-key lifecycle vocabulary', () => {
    expect(WalnutAdminConstSessionKeyPurpose).toEqual({ REGISTER: 'register', ROTATE: 'rotate' })
    expect(WalnutAdminConstSessionKeyState).toEqual({
      NONE: 'none',
      ACTIVE: 'active',
      REVOKED: 'revoked',
    })
    expect(WalnutAdminConstSessionKeyRecordState).toEqual({
      ACTIVE: 'active',
      RETIRING: 'retiring',
    })
    expect(SESSION_KEY_CHALLENGE_ID_PREFIX).toBe('sc_')
    expect(SESSION_KEY_CHALLENGE_ID_PATTERN.test(`sc_${'a'.repeat(32)}`)).toBe(true)
    expect(SESSION_KEY_CHALLENGE_ID_PATTERN.test(`sc_${'A'.repeat(32)}`)).toBe(false)
    expect(SESSION_KEY_CHALLENGE_PATTERN.test('A'.repeat(43))).toBe(true)
    expect(SESSION_KEY_CHALLENGE_PATTERN.test('A'.repeat(42))).toBe(false)
  })
})
