import type { ISignInitialChallengeRecord } from './sign-pop'
import { randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AppTechCacheRsaService, AppTechCacheSignService } from '@walnut-server/cache'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import { WalnutAdminConstCryptoHKDFInfo } from '@walnut-server/const/app/setting'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import isNil from 'lodash/isNil.js'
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
  SecuritySignChallengeRequestDTO,
  SecuritySignChallengeResponseDTO,
  SecuritySignHandShakeRequestDTO,
} from './sign.dto'

@Injectable()
export class SecuritySignService {
  constructor(
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cacheRsaService: AppTechCacheRsaService,
  ) {}

  /**
   * R2 PoP 第一步：签发一次性挑战（不写公钥缓存）。`challenge` = RSA-OAEP-SHA256(提交公钥, nonce)；
   * 记录绑定 deviceId / 公钥指纹 / force，`GETDEL` 消费、TTL 120s；首次登记与 force 覆盖都必须。
   */
  async challenge(deviceId: string, payload: SecuritySignChallengeRequestDTO) {
    this.assertDeviceId(deviceId)

    const parsed = parseSignInitialRsaPubKey(payload.rsaPubKey)
    if (parsed === null) {
      throw new WalnutAdminExceptionRequestDataError(
        'sign initial PoP: invalid rsaPubKey (expect RSA SPKI PEM, 2048-4096 bits)',
      )
    }

    const record: ISignInitialChallengeRecord = {
      deviceId,
      pubkeyFingerprint: parsed.fingerprint,
      force: payload.force === true,
      nonce: generateSignInitialNonce(),
      issuedAt: Date.now(),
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
      expiresAt: Date.now() + SIGN_INITIAL_CHALLENGE_TTL_SECONDS * 1000,
    })
  }

  /**
   * R2 PoP 第二步：登记 / 覆盖公钥。`!force` 已登记 → 回吐缓存；首次 / `force` 覆盖都必须新公钥
   * PoP（否则 40099、缓存不动）；覆盖成功清旧 aesKey + sign ticket；同钥 force 幂等 no-op。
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
    const cached = await this.cacheRsaService.findRsaPubKeyCache(deviceId)
    if (!isNil(cached) && !force) return cached

    const cachedFingerprint = signInitialKeyFingerprint(cached)

    // force + 同一把公钥：不改变任何状态（幂等），旧客户端不带挑战也保持可用。
    if (!isNil(cached) && cachedFingerprint === parsed.fingerprint) {
      if (payload.challengeId !== undefined || payload.nonce !== undefined) {
        await this.consumeChallenge(deviceId, payload, parsed.fingerprint, force)
      }
      return true
    }

    // 任何写路径（首次登记 / force 覆盖）都必须先通过新公钥 PoP；失败时缓存原样不动。
    await this.consumeChallenge(deviceId, payload, parsed.fingerprint, force)

    await this.cacheRsaService.setRsaPubKeyCache(deviceId, parsed.publicKeyPem)

    // 覆盖换钥：旧 aesKey / sign ticket 立即失效（旧签名材料不能继续签「已换钥」的设备）。
    if (!isNil(cached)) {
      await this.cacheSignService.resetSignHandshakeState(deviceId)
    }

    return true
  }

  /**
   * 校验并消费 challenge：
   * 1. 原子 `GETDEL`（先消费后验，失败也不可重放同一 challenge）；
   * 2. 记录必须绑定到同一 deviceId / 提交公钥指纹 / force；
   * 3. 回传 nonce 必须与密文里的随机 nonce 相等（常量时间比较）。
   */
  private async consumeChallenge(
    deviceId: string,
    payload: SecuritySignHandShakeRequestDTO,
    fingerprint: string,
    force: boolean,
  ): Promise<void> {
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
