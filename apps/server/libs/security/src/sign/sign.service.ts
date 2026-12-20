import type { WalnutLockService } from '@walnut-server/lock'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { IWalnutAdminConstVerifyMethod } from '../sensitive/sensitive.const'
import type { ISignInitialChallengeRecord } from './sign-pop'
import { randomBytes } from 'node:crypto'
import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import {
  AuthAuditService,
  AuthSessionService,
  WalnutAdminAuthAuditEvent,
} from '@walnut-server/auth'
import {
  AppTechCacheMfaService,
  AppTechCacheRsaService,
  AppTechCacheSignService,
} from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import { WalnutAdminConstCryptoHKDFInfo } from '@walnut-server/const/app/setting'
import {
  WalnutAdminExceptionBadRequest,
  WalnutAdminExceptionTooManyRequests,
} from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import isNil from 'lodash/isNil.js'
import { getOperationStrategy } from '../sensitive/sensitive.config'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '../sensitive/sensitive.const'
import { SecuritySensitiveService } from '../sensitive/sensitive.service'
import {
  encryptSignInitialChallenge,
  generateSignInitialChallengeId,
  generateSignInitialNonce,
  isSignInitialChallengeId,
  parseSignInitialRsaPubKey,
  SIGN_INITIAL_CHALLENGE_TTL_SECONDS,
  signInitialKeyFingerprint,
  signInitialNonceEquals,
} from './sign-pop'
import {
  
  
  parsePreAuthKeyMaterial,
  SIGN_PREAUTH_KEY_TTL_SECONDS,
  verifyPreAuthKeyPop
} from './preauth-key'
import type {IParsedPreAuthKeyMaterial, ISignPreAuthKeyRecord} from './preauth-key';
import {
  SecuritySignChallengeRequestDTO,
  SecuritySignChallengeResponseDTO,
  SecuritySignHandShakeRequestDTO,
  SecuritySignResetRequestDTO,
} from './sign.dto'

/**
 * R2-B：重新登录证明窗口（毫秒）。会话 `createdAt` 落在这个窗口内 = 调用方刚刚完成过登录
 * （密码 / OTP / MFA 等实际认证因子），可作为旧钥丢失重置的高敏验证替代。refresh **不会**
 * 更新 `createdAt`，所以拿旧 RT 续 AT 不算重新登录。
 */
export const SIGN_RESET_FRESH_LOGIN_WINDOW_MS = 5 * 60 * 1000

/** 旧钥丢失重置的高敏验证口径：沿用既有 sensitive 授权（ACCOUNT_CRITICAL + IDENTITY_MANAGE）。 */
export const SIGN_RESET_SENSITIVE_LEVEL = WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL
export const SIGN_RESET_SENSITIVE_OPERATION = WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE

/** 旧钥丢失重置时审计 / 挑战里标记的步骤（不包含凭据 / nonce 原文）。 */
export type SignResetStepUp = 'sensitive-grant' | 'fresh-login' | IWalnutAdminConstVerifyMethod

export interface ISignResetActor {
  userId: string
  sessionId: string
  deviceId: string
  realm?: IWalnutAdminRealm
  clientType?: IWalnutAdminClientType
  /** JWT payload 的 MFA 状态；MFA-pending（第一因子后）的新登录会话不能当作 fresh-login 证明。 */
  mfaVerified?: boolean
  mfaSetup?: boolean
}

@Injectable()
export class SecuritySignService {
  private readonly logger = new Logger(SecuritySignService.name)

  constructor(
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cacheRsaService: AppTechCacheRsaService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly sensitiveService: SecuritySensitiveService,
    private readonly authSessionService: AuthSessionService,
    private readonly authAuditService: AuthAuditService,
    @Optional() private readonly cacheMfaService?: AppTechCacheMfaService,
  ) {}

  /**
   * R2 PoP 第一步：签发一次性挑战（`challenge` = RSA-OAEP(提交公钥, nonce)；记录绑定 deviceId /
   * 新公钥指纹 / force，`GETDEL` 消费、TTL 120s）。R2-B：`force` 覆盖已登记且不同的旧公钥时，
   * 同一份记录再附旧公钥密文 `previousChallenge` —— 换钥须同时证明旧私钥；旧公钥缺失 / 损坏时
   * 无法证明旧钥，只要求新钥 PoP 并覆盖（详见 `sign-pop.ts` 文件头）。
   */
  async challenge(deviceId: string, payload: SecuritySignChallengeRequestDTO) {
    this.assertDeviceId(deviceId)

    const parsed = parseSignInitialRsaPubKey(payload.rsaPubKey)
    if (parsed === null) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: invalid rsaPubKey (expect RSA SPKI PEM, 2048-4096 bits)',
      )
    }

    // pre-auth B2：可选绑定设备级 P-256 公钥（`pk1-`）；非法 → 40099，不写 challenge / 状态。
    const preAuth = this.parseChallengePreAuthKey(payload.preAuthKey)

    const force = payload.force === true
    const cached = await this.cacheRsaService.findRsaPubKeyCache(deviceId)
    const cachedFingerprint = signInitialKeyFingerprint(cached)

    // 旧钥状态只在这里被「读取用于加密」；真正写入时必须在 initial 锁内重新核对（见 initial）。
    const previousRequired =
      force &&
      cached !== null &&
      cachedFingerprint !== null &&
      cachedFingerprint !== parsed.fingerprint

    let previous: ISignInitialChallengeRecord['previous']
    let previousChallenge: string | undefined

    if (previousRequired) {
      const previousNonce = generateSignInitialNonce()
      try {
        previousChallenge = encryptSignInitialChallenge(cached, previousNonce)
      } catch {
        // 旧公钥可解析但加密失败（理论不可达）：不退回「只证明新钥」，直接受控失败。
        throw new WalnutAdminExceptionRequestDataError(
          'sign initial PoP: unable to seal the previous-key challenge; retry or reset the device signing key',
        )
      }
      previous = { pubkeyFingerprint: cachedFingerprint, nonce: previousNonce }
    } else if (force && cached !== null && cachedFingerprint === null) {
      // 旧公钥损坏：没有可用来证明的旧私钥（服务端也无法用它加密挑战）。允许新钥 PoP 覆盖，
      // 并在覆盖时清掉旧握手态。不打印公钥内容。
      this.logger.warn(
        `sign handshake: cached RSA public key for device=${deviceId} is unparseable; force overwrite will require only the new-key proof`,
      )
    }

    const issuedAt = Date.now()
    const expiresAt = issuedAt + SIGN_INITIAL_CHALLENGE_TTL_SECONDS * 1000
    const record: ISignInitialChallengeRecord = {
      deviceId,
      pubkeyFingerprint: parsed.fingerprint,
      force,
      nonce: generateSignInitialNonce(),
      issuedAt,
      expiresAt,
      ...(preAuth === null ? {} : { preAuth }),
      ...(previous === undefined ? {} : { previous }),
    }

    const challengeId = generateSignInitialChallengeId()
    await this.cacheSignService.setSignInitialChallenge(
      challengeId,
      record,
      SIGN_INITIAL_CHALLENGE_TTL_SECONDS,
    )

    let challenge: string
    try {
      challenge = encryptSignInitialChallenge(parsed.publicKeyPem, record.nonce)
    } catch {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: unable to seal challenge with the submitted public key',
      )
    }

    return new SecuritySignChallengeResponseDTO({
      challengeId,
      challenge,
      issuedAt,
      expiresAt,
      ...(previousChallenge === undefined ? {} : { previousChallenge }),
    })
  }

  /** 解析 challenge 请求里的可选 `preAuthKey`（只校验 kid/alg/SPKI/指纹；失败 40099）。 */
  private parseChallengePreAuthKey(
    input: SecuritySignChallengeRequestDTO['preAuthKey'],
  ): NonNullable<ISignInitialChallengeRecord['preAuth']> | null {
    if (input === undefined || input === null) return null

    const material = parsePreAuthKeyMaterial(input)
    if (material === null) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: invalid preAuthKey (expect ES256 P-256 SPKI base64url with kid = pk1 fingerprint)',
      )
    }

    return {
      kid: material.kid,
      alg: material.alg,
      spki: material.spki,
      spkiSha256Hex: material.spkiSha256Hex,
    }
  }

  /**
   * pre-auth B2：在锁内、写 `initial` 任何状态之前，校验本次 preAuthKey 登记：
   * challenge 绑定一致 → 提交材料与绑定一致 → P-256 PoP（同一次 RSA challenge 的 nonce/deviceId）
   * 通过。任何失败抛 40099，调用方尚未写 RSA / pre-auth key（先验后写）。
   * 不带 `preAuthKey` 且 challenge 也未绑定 → `null`（旧客户端路径不变）。
   */
  private async validatePreAuthEnrollment(
    deviceId: string,
    challengeId: string,
    record: ISignInitialChallengeRecord,
    input: SecuritySignHandShakeRequestDTO['preAuthKey'],
  ): Promise<IParsedPreAuthKeyMaterial | null> {
    const hasInput = input !== undefined && input !== null
    const hasBinding = record.preAuth !== undefined

    if (!hasInput) {
      if (hasBinding) {
        throw new WalnutAdminExceptionRequestDataError(
          'sign initial PoP: challenge was issued for a pre-auth key; submit preAuthKey with its proof of possession',
        )
      }
      return null
    }

    if (!hasBinding) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: challenge was not bound to a pre-auth key; request a new challenge with preAuthKey',
      )
    }

    const material = parsePreAuthKeyMaterial(input)
    if (material === null) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: invalid preAuthKey (expect ES256 P-256 SPKI base64url with kid = pk1 fingerprint)',
      )
    }

    const binding = record.preAuth!
    if (
      material.kid !== binding.kid ||
      material.alg !== binding.alg ||
      material.spki !== binding.spki ||
      material.spkiSha256Hex !== binding.spkiSha256Hex
    ) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: preAuthKey does not match the challenge binding; request a new challenge',
      )
    }

    const ok = await verifyPreAuthKeyPop({
      material,
      signature: input.signature,
      deviceId,
      challengeId,
      nonce: record.nonce,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt ?? record.issuedAt + SIGN_INITIAL_CHALLENGE_TTL_SECONDS * 1000,
    })

    if (!ok) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: pre-auth key proof of possession is invalid or the challenge expired',
      )
    }
    return material
  }

  /** 写设备级 pre-auth 公钥记录（30d；仅验签通过后调用）。 */
  private async writePreAuthKey(
    deviceId: string,
    rsaFingerprint: string,
    material: IParsedPreAuthKeyMaterial,
  ): Promise<void> {
    const now = Date.now()
    const record: ISignPreAuthKeyRecord = {
      v: 1,
      state: 'active',
      activeKid: material.kid,
      alg: material.alg,
      spki: material.spki,
      spkiSha256Hex: material.spkiSha256Hex,
      rsaFingerprint,
      registeredAt: now,
      expiresAt: now + SIGN_PREAUTH_KEY_TTL_SECONDS * 1000,
    }
    await this.cacheSignService.setPreAuthKeyCache(deviceId, record)
    this.logger.log(`Device pre-auth P-256 key registered: kid=${material.kid} device=${deviceId}`)
  }

  /**
   * R2 PoP 第二步：登记 / 覆盖公钥（`!force` 已登记 → 回吐缓存；覆盖成功清旧 aesKey + ticket；
   * 同钥 force 幂等）。R2-B：覆盖不同的已登记公钥还须证明旧私钥（`previousNonce`）；「核对旧公钥
   * → 消费挑战 → 校验双 proof → 写缓存 → 清握手态」全部在设备级分布式锁内完成（并发换钥只有
   * 先到者成功；后到者旧公钥指纹已变 → 40099 需重取挑战）。
   */
  async initial(deviceId: string, payload: SecuritySignHandShakeRequestDTO) {
    this.assertDeviceId(deviceId)

    const parsed = parseSignInitialRsaPubKey(payload.rsaPubKey)
    if (parsed === null) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: invalid rsaPubKey (expect RSA SPKI PEM, 2048-4096 bits)',
      )
    }

    const force = payload.force === true
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:SIGN:INITIAL:${deviceId}`

    try {
      return await this.lockService.runWithLock(lockKey, 5000, async () => {
        const cached = await this.cacheRsaService.findRsaPubKeyCache(deviceId)
        if (!isNil(cached) && !force) {
          if (payload.preAuthKey !== undefined && payload.preAuthKey !== null) {
            throw new WalnutAdminExceptionRequestDataError(
              'sign initial PoP: preAuthKey enrollment requires force=true when the RSA public key is already registered',
            )
          }
          return cached
        }

        const cachedFingerprint = signInitialKeyFingerprint(cached)

        // force + 同一把公钥：不改变任何状态（幂等），旧客户端不带挑战也保持可用。
        if (!isNil(cached) && cachedFingerprint === parsed.fingerprint) {
          // pre-auth B2：同 RSA 的 force 幂等路径可补登记 / 替换设备 pre-auth P-256 公钥
          // （challenge 已绑定 preAuthKey；仍须验 challenge + P-256 PoP，先验后写）。
          if (payload.preAuthKey !== undefined && payload.preAuthKey !== null) {
            const record = await this.consumeChallenge(
              deviceId,
              payload,
              parsed.fingerprint,
              force,
            )
            const material = await this.validatePreAuthEnrollment(
              deviceId,
              payload.challengeId!,
              record,
              payload.preAuthKey,
            )
            if (material !== null) {
              await this.writePreAuthKey(deviceId, parsed.fingerprint, material)
            }
            return true
          }
          if (
            payload.challengeId !== undefined ||
            payload.nonce !== undefined ||
            payload.previousNonce !== undefined
          ) {
            const record = await this.consumeChallenge(
              deviceId,
              payload,
              parsed.fingerprint,
              force,
            )
            if (record.preAuth !== undefined) {
              throw new WalnutAdminExceptionRequestDataError(
                'sign initial PoP: challenge was issued for a pre-auth key; submit preAuthKey with its proof of possession',
              )
            }
          }
          return true
        }

        // 任何写路径（首次登记 / force 覆盖）都必须先通过新公钥 PoP；失败时缓存原样不动。
        // 先消费再验（`GETDEL`）：失败也不可重放同一 challenge。
        const record = await this.consumeChallenge(deviceId, payload, parsed.fingerprint, force)

        // ── R2-B 旧公钥绑定校验（锁内读取到的 cached 才是权威旧公钥）──
        const recordOldFingerprint = record.previous?.pubkeyFingerprint ?? null
        if (recordOldFingerprint !== cachedFingerprint) {
          // 挑战签发后旧公钥被并发换掉 / 被重置 / 首次登记抢跑：拒绝，让调用方重取挑战。
          throw new WalnutAdminExceptionRequestDataError(
            'sign initial PoP: the registered public key changed during rotation; request a new challenge and retry',
          )
        }

        if (
          cachedFingerprint !== null &&
          !signInitialNonceEquals(record.previous?.nonce, payload.previousNonce)
        ) {
          // 换钥必须证明旧私钥；缺失 / 错误 / 旧 challenge 里没有旧 proof → 一律拒绝，缓存不动。
          throw new WalnutAdminExceptionRequestDataError(
            'sign initial PoP: proof of possession of the previous private key is required to replace a registered public key',
          )
        }

        // pre-auth B2：先验 P-256 绑定 + PoP，再写任何状态（失败 40099 且 RSA / pre-auth 均不动）。
        const preAuthMaterial = await this.validatePreAuthEnrollment(
          deviceId,
          payload.challengeId!,
          record,
          payload.preAuthKey,
        )

        await this.cacheRsaService.setRsaPubKeyCache(deviceId, parsed.publicKeyPem)

        // 覆盖换钥：旧 aesKey / sign ticket / 旧 pre-auth P-256 公钥立即失效。
        if (!isNil(cached)) {
          await this.cacheSignService.resetSignHandshakeState(deviceId)
          await this.cacheSignService.delPreAuthKeyCache(deviceId)
        }

        // 新 pre-auth 公钥随同一次 RSA PoP 登记写入（30d；验签通过后才走到这里）。
        if (preAuthMaterial !== null) {
          await this.writePreAuthKey(deviceId, parsed.fingerprint, preAuthMaterial)
        }

        return true
      })
    } catch (error) {
      if (error instanceof HttpException) throw error
      // 锁获取失败 / 锁内基础设施异常：不收成 50000 裸错，按可重试的受控 40099 交回客户端。
      this.logger.warn(
        `sign initial PoP: rotation for device=${deviceId} could not be serialized (${error instanceof Error ? error.name : 'unknown'})`,
      )
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: concurrent update in progress; retry with a fresh challenge',
      )
    }
  }

  /**
   * 校验并消费 challenge（原子 `GETDEL`，先消费后验，失败也不可重放同一 challenge），返回记录。
   * 1. 记录必须绑定到同一 deviceId / 提交公钥指纹 / force；
   * 2. 回传 nonce 必须与密文里的随机 nonce 相等（常量时间比较）。
   * 旧公钥 proof 的比对在调用方（`initial` 锁内）按「当前权威旧公钥指纹」完成。
   */
  private async consumeChallenge(
    deviceId: string,
    payload: SecuritySignHandShakeRequestDTO,
    fingerprint: string,
    force: boolean,
  ): Promise<ISignInitialChallengeRecord> {
    const { challengeId, nonce } = payload
    const fail = (reason: string): never => {
      throw new WalnutAdminExceptionRequestDataError(`sign initial PoP: ${reason}`)
    }

    if (
      typeof challengeId !== 'string' ||
      challengeId === '' ||
      typeof nonce !== 'string' ||
      nonce === ''
    ) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: challengeId and nonce are required to register or replace a public key',
      )
    }

    if (!isSignInitialChallengeId(challengeId)) {
      throw new WalnutAdminExceptionRequestDataError('sign initial PoP: invalid challengeId')
    }

    const record =
      await this.cacheSignService.takeSignInitialChallenge<ISignInitialChallengeRecord>(challengeId)

    if (record === null || typeof record !== 'object') {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: challenge missing, expired or already consumed',
      )
    }

    if (record.deviceId !== deviceId) fail('challenge was issued to another device')
    if (record.pubkeyFingerprint !== fingerprint)
      fail('challenge was issued for another public key')
    if (record.force !== force) fail('challenge force flag mismatch')
    if (!signInitialNonceEquals(record.nonce, nonce)) fail('invalid proof of possession nonce')

    return record
  }

  /**
   * R2-B 丢钥安全重置：清设备 RSA 公钥 / aesKey / sign ticket。**已认证 + 设备绑定 + 高敏验证**才放行
   * （绝不匿名 / 只凭 cookie+AT）：三选一 —— 已有 ACCOUNT_CRITICAL + IDENTITY_MANAGE 授权；
   * **重新登录证明**（会话 createdAt 在窗口内）；内联 MFA/SMS/Email 凭据。都没有 → 40119。
   * 限流 8 次/60s；成功后撤销授权 + `sign_key_reset` 审计；旧 cookie 仍有效，重置后首次登记只需新钥 PoP。
   */
  async reset(actor: ISignResetActor, payload: SecuritySignResetRequestDTO): Promise<boolean> {
    this.assertDeviceId(actor.deviceId)
    if (typeof actor.userId !== 'string' || actor.userId === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    const level = SIGN_RESET_SENSITIVE_LEVEL
    const operationType = SIGN_RESET_SENSITIVE_OPERATION
    const strategy = getOperationStrategy(level, operationType)

    // 1) 限流（用户 + 设备维度；失败尝试也计数，避免爆破 / 反复清通道）
    const attempts = await this.cacheSignService.increaseSignResetAttempts(
      actor.userId,
      actor.deviceId,
    )
    if (attempts > 8) {
      this.emitResetAudit(actor, 'failure', 'rate-limited', { attempts })
      throw new WalnutAdminExceptionTooManyRequests()
    }

    // 2) 高敏验证
    let stepUp: SignResetStepUp | null = null

    // reset 只有两种证明：① 刚重新登录（createdAt 窗口内）；② 内联凭据单次校验。
    // 两者都不依赖旧 grant；遗留 `sensitive_op:*` 不读取/放行。
    if (await this.isFreshLogin(actor)) {
      stepUp = 'fresh-login'
    } else if (
      payload.method !== null &&
      payload.method !== undefined &&
      typeof payload.credential === 'string' &&
      payload.credential !== ''
    ) {
      const method = payload.method
      const available = await this.sensitiveService.getUserAvailableMethods(
        actor.userId,
        strategy.supportedMethods,
      )
      if (!available.includes(method)) {
        this.emitResetAudit(actor, 'failure', 'method-not-allowed', { method })
        throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyMethodNotAllowed' })
      }
      const verified = await this.sensitiveService.performVerification(
        actor.userId,
        method,
        payload.credential,
      )
      if (!verified) {
        this.emitResetAudit(actor, 'failure', 'verification-failed', { method })
        throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verificationFailed' })
      }
      stepUp = method
    } else {
      const meta = await this.sensitiveService.checkVerificationStatus(
        actor.userId,
        actor.deviceId,
        level,
        strategy.supportedMethods,
      )
      this.emitResetAudit(actor, 'failure', 'step-up-required', { level, operationType })
      throw new WalnutAdminExceptionSensitiveVerificationFailed({
        meta: { ...meta, level, operationType },
      })
    }

    // 3) 清状态：RSA 公钥 + aesKey + sign ticket（先清公钥，后续 initial 即走首次登记）
    const hadRsaKey = await this.cacheRsaService.delRsaPubKeyCache(actor.deviceId)
    await this.cacheSignService.resetSignHandshakeState(actor.deviceId)
    // pre-auth B2：R2-B reset 同时作废设备 pre-auth P-256 公钥（旧 pk1 立即不能再签未登录请求）。
    await this.cacheSignService.delPreAuthKeyCache(actor.deviceId)

    this.emitResetAudit(actor, 'success', stepUp ?? 'fresh-login', {
      stepUp,
      hadRsaKey,
    })

    return true
  }

  /** 重新登录证明：当前会话在登录后窗口内（refresh 不更新 `createdAt`，所以续 AT 不算）。 */
  private async isFreshLogin(actor: ISignResetActor): Promise<boolean> {
    if (typeof actor.sessionId !== 'string' || actor.sessionId === '') return false
    try {
      const session = await this.authSessionService.getAuthSessionRecord(
        actor.userId,
        actor.deviceId,
        actor.sessionId,
      )
      if (session === null || typeof session.createdAt !== 'number') return false
      // 刚完成第一因子但 MFA 尚未验证（mfaSetup 已开）的会话不算「重新登录证明」：
      // reset 位于 MFAFree 控制器，若只看 createdAt 会让 MFA-pending 会话无凭据 reset 签名密钥。
      // `mfaSetup=false`（未启用 MFA）允许；测试/旧 payload 缺字段时保持兼容，不额外收紧。
      if (actor.mfaVerified === false && actor.mfaSetup !== false) {
        // MFA guard 允许「设备级 verified 缓存」放行（AT payload 的 mfaVerified 仍是 false）；
        // fresh-login 判定必须同口径，否则刚验过 MFA 的会话会被 reset 误拒。
        const verified =
          this.cacheMfaService === undefined
            ? false
            : await this.cacheMfaService.getVerifiedCache(
                actor.userId,
                actor.deviceId,
                actor.sessionId,
              )
        if (!verified) return false
      }
      const age = Date.now() - session.createdAt
      return age >= 0 && age <= SIGN_RESET_FRESH_LOGIN_WINDOW_MS
    } catch {
      return false
    }
  }

  /** 审计：只记 id / 枚举 / 步骤，绝不记 credential / nonce / 公钥内容。 */
  private emitResetAudit(
    actor: ISignResetActor,
    outcome: 'success' | 'failure',
    reason: string,
    meta: Record<string, unknown>,
  ): void {
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.SIGN_KEY_RESET,
      outcome,
      userId: actor.userId,
      actorId: actor.userId,
      realm: actor.realm ?? null,
      clientType: actor.clientType ?? null,
      deviceId: actor.deviceId,
      sessionId: actor.sessionId,
      reason,
      meta,
    })
  }

  /** 设备 id 形态与 DeviceGuard 同口径（`d1_` + 32 hex）；缺 / 伪值一律 40605。 */
  private assertDeviceId(deviceId: string): void {
    if (typeof deviceId !== 'string' || !isValidDeviceId(deviceId)) {
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }
  }

  /**
   * @description get session key
   */
  async getAesKey(deviceId: string) {
    // 1. should have rsa pubkey in cache
    await this.cacheRsaService.getRsaPubKeyCache(deviceId)

    // HKDF info 属于签名 / 加密不变量（ADR 0045），由代码常量拥有，不再读 app_setting
    const API_SIGN = WalnutAdminConstCryptoHKDFInfo.API_SIGN

    const cached = await this.cacheSignService.getAesKeyCache(deviceId)
    if (!isNil(cached)) {
      return {
        aesKey: cached,
        hkdfInfo: API_SIGN,
      }
    }

    const newAesKey = randomBytes(32).toString('base64url')

    // set into cache
    await this.cacheSignService.setAesKeyCache(deviceId, newAesKey)

    return {
      aesKey: newAesKey,
      hkdfInfo: API_SIGN,
    }
  }
}
