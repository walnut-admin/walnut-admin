import type {
  GenerateAuthenticationOptionsOpts,
  GenerateRegistrationOptionsOpts,
  RegistrationResponseJSON,
  VerifyAuthenticationResponseOpts,
  VerifyRegistrationResponseOpts,
} from '@simplewebauthn/server'
import type { EntityManager } from 'typeorm'

import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { AppTechCacheMfaService } from '@walnut-server/cache'

import type { IIdentityMfaPostVerification } from '../../identity.ports'
import type { IIdentityMfaEnrollInput } from '../mfa.policy.service'
import { AppTechCryptoService } from '@walnut-server/crypto'
import {
  WalnutAdminExceptionBadRequest,
  WalnutAdminExceptionNotFound,
} from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION } from '../../identity.ports'
import { SysUserRepositoryService } from '../../user/repo/user.repo.service'
import { SysUserMfaPolicyService } from '../mfa.policy.service'
import { SysUserMfaRepositoryService } from '../repo/user_mfa.repo.service'
import { SysUserMfaWebauthnAuthenticateVerifyDTO } from './webauthn.dto'

/** 凭据 id 前缀长度：仅用于 UI 辨识，不暴露完整认证器凭据材料 */
const WEBAUTHN_CREDENTIAL_ID_PREFIX_LENGTH = 8

export function webauthnCredentialIdPrefix(credentialId: string | null | undefined): string | null {
  const value = credentialId?.trim() ?? ''
  return value === '' ? null : value.slice(0, WEBAUTHN_CREDENTIAL_ID_PREFIX_LENGTH)
}

/**
 * 迁移：Mongo model 直持 → SysUserMfaRepositoryService（PG）。
 * - 4 处 `new Types.ObjectId(userId)` 全部摘除，uuid 直传（phase3-plan §4 项）；
 * - verifyAuthentication 的双句柄（em + dbSession，签名适配）归一为单 em；
 * - counter 列挂 number transformer（bigint 列，驱动默认返 string）。
 */
@Injectable()
export class SysUserMfaWebauthnService {
  private readonly MFA_ENCRYPTION_KEY = 'crypto.mfaKey'

  /**
   * 允许集是**策略**而非值集：值集真源是 contract（`WalnutAdminConstSysUserMfaWebauthnTransport`，
   * 7 值，= server `webauthn.dto.ts` 的 AuthenticatorTransportFuture 全集）；这里只放行
   * 本仓实际支持的 4 种认证器通道。两者是两层，别把策略收窄当成值集不齐去「补齐」——
   * 也不要把值集带到这里（策略变更属产品 / 兼容性决策）。
   */
  private readonly allowedTransports = ['ble', 'nfc', 'internal', 'usb'] as AuthenticatorTransport[]

  // WebAuthn config
  private readonly rpName: string
  private readonly rpID: string
  private readonly origin: string

  constructor(
    private readonly sysUserMfaRepo: SysUserMfaRepositoryService,

    private readonly cacheMfaService: AppTechCacheMfaService,

    private readonly configService: ConfigService,
    private readonly cryptoService: AppTechCryptoService,
    @Inject(WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION)
    private readonly mfaPostVerification: IIdentityMfaPostVerification,
    private readonly mfaPolicyService: SysUserMfaPolicyService,
    private readonly userRepo: SysUserRepositoryService,
  ) {
    this.rpName = this.configService.get('app.name')!
    this.rpID = this.configService.get('auth.mfa.webauthn.rpId')!
    this.origin = this.configService.get('auth.mfa.webauthn.origin')!
  }

  /**
   * 当前用户的 WebAuthn 凭证列表（自助管理面）。
   * 只返回元数据：行 id / 名称 / 注册设备 / 凭据 id 前缀 / 状态 / 时间；
   * 公钥密文与 reserve 列默认 select:false，不进入出参。按创建时间倒序（repo 排序）。
   */
  async listCredentials(userId: string, deviceId: string, sessionId: string, em?: EntityManager) {
    // 列表只回元数据，但仍属 MFA 凭据管理面：与解绑同判据（会话级 verified / trusted）
    await this.mfaPolicyService.assertCanManageFactors(userId, deviceId, sessionId, em)

    const rows = await this.sysUserMfaRepo.findAllWebauthnByUserId(userId, em)

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      deviceId: row.deviceId,
      credentialIdPrefix: webauthnCredentialIdPrefix(row.webauthnCredentialId),
      status: row.status,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt ?? null,
    }))
  }

  /**
   * 解绑当前用户的一个 WebAuthn 凭证（按行 id，且必须属于本人）。
   * 安全语义与 TOTP unbind 同源：已配置账号必须先证明既有因子
   * （`AUTH:MFA:VERIFIED` 或 trusted 设备，否则 40115）；未配置账号允许清理残留行。
   * 删除后若账号已无任何启用中的 MFA 类型，在同一事务把 `sys_user.mfa_setup` 回落 false。
   */
  async unbindCredential(
    userId: string,
    deviceId: string,
    sessionId: string,
    credentialRowId: string,
    em?: EntityManager,
  ) {
    await this.mfaPolicyService.assertCanManageFactors(userId, deviceId, sessionId, em)

    const target = await this.sysUserMfaRepo.findWebauthnByIdAndUserId(credentialRowId, userId, em)

    if (!target) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    const deletedCount = await this.sysUserMfaRepo.deleteWebauthnByIdAndUserId(
      credentialRowId,
      userId,
      em,
    )

    if (deletedCount === 0) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    await this.syncMfaSetupIfNoEnabledFactor(userId, em)

    return true
  }

  /** 账号级 mfa_setup 跟随因子状态收敛：无启用因子时立即置 false（与 TOTP verify/updateStatus 同源） */
  private async syncMfaSetupIfNoEnabledFactor(userId: string, em?: EntityManager) {
    const enabledTypeCount = await this.sysUserMfaRepo.countEnabledMfaTypesByUserId(userId, em)

    if (enabledTypeCount === 0) {
      await this.userRepo.findUserByIdAndUpdate(userId, { mfaSetup: false }, em)
    }
  }

  /**
   * 生成注册选项
   */
  async generateRegistrationOptions(
    userId: string,
    deviceId: string,
    userName: string,
    deviceName: string,
    enroll: IIdentityMfaEnrollInput,
  ) {
    // 首绑/换绑统一先验一次性再认证 ticket；已配置账号继续证明既有因子
    await this.mfaPolicyService.assertCanEnrollFactors(
      userId,
      deviceId,
      enroll.sessionId,
      enroll.reauthToken,
      'assert',
    )

    // 获取用户已有的 WebAuthn 设备
    const existingDevices = await this.sysUserMfaRepo.findActiveWebauthnByUserId(userId)

    // 排除已注册的凭证（webauthn 行必有凭据 id —— uq_user_mfa_credential 语义）
    const excludeCredentials = existingDevices.map((device) => ({
      id: device.webauthnCredentialId!,
      transports: this.allowedTransports,
    }))

    const options: GenerateRegistrationOptionsOpts = {
      rpName: this.rpName,
      rpID: this.rpID,
      userName,
      userDisplayName: userName,
      // 不要求用户验证(PIN/生物识别), 只要求用户存在(触摸)
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
        authenticatorAttachment: 'platform',
      },
      excludeCredentials,
      // 支持的算法
      supportedAlgorithmIDs: [-7, -257], // ES256, RS256
    }

    const registrationOptions = await generateRegistrationOptions(options)

    // challenge 临时存储(Redis 或 Session),5分钟过期
    await this.cacheMfaService.setWebauthnCache(
      userId,
      deviceId,
      'registration',
      registrationOptions.challenge,
    )

    return {
      options: registrationOptions,
      deviceName,
    }
  }

  /**
   * 验证注册响应并保存
   * / -A：只有**首次开启**成功注册才签发 ticket；已配置账号新增凭证必须先有
   * 既有因子证明（policy），且不产生新 ticket。
   */
  async verifyAndSaveRegistration(
    userId: string,
    deviceId: string,
    deviceName: string,
    response: RegistrationResponseJSON,
    enroll: IIdentityMfaEnrollInput,
  ) {
    // 先只验票不消费：malformed 注册响应 / challenge 过期不应烧掉再认证证明
    await this.mfaPolicyService.assertCanEnrollFactors(
      userId,
      deviceId,
      enroll.sessionId,
      enroll.reauthToken,
      'assert',
    )

    // 从缓存获取 challenge
    const expectedChallenge = await this.cacheMfaService.getWebauthnCache(
      userId,
      deviceId,
      'registration',
    )
    if (isNil(expectedChallenge)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const opts: VerifyRegistrationResponseOpts = {
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: false,
    }

    // simplewebauthn 对 malformed response 抛未受控异常（兜底 50000）——
    // 统一包装成受控 40000（verifyFail），原始错误进 _devMsg 供排查
    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
    try {
      verification = await verifyRegistrationResponse(opts)
    } catch (err) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.mfa.verifyFail',
        _devMsg: err instanceof Error ? err.message : String(err),
      })
    }

    if (isNil(verification.verified) || isNil(verification.registrationInfo)) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.mfa.verifyFail' })
    }

    const { credential } = verification.registrationInfo
    const { publicKey, id, counter } = credential

    // 检查凭证是否已存在（凭据 id 全局唯一 —— uq_user_mfa_credential partial unique）
    const existing = await this.sysUserMfaRepo.findWebauthnByCredentialId(id)

    if (existing) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.mfa.webauthn.alreadyBound',
      })
    }

    // 验证通过：写凭据前原子消费 MFA_ENROLL ticket（无票/票已用 ⇒ 40103）
    const { firstSetup } = await this.mfaPolicyService.assertCanEnrollFactors(
      userId,
      deviceId,
      enroll.sessionId,
      enroll.reauthToken,
      'consume',
    )

    // 加密公钥存储
    const publicKeyEncrypted = this.cryptoService.encrypt(
      isoBase64URL.fromBuffer(publicKey),
      this.MFA_ENCRYPTION_KEY,
    )

    // 保存到数据库
    await this.sysUserMfaRepo.createMfa({
      userId,
      type: 'webauthn',
      deviceId,
      name: deviceName,
      webauthnCredentialId: id,
      webauthnPublicKey: publicKeyEncrypted,
      webauthnCounter: counter,
      status: true,
    })

    // 清除 challenge 缓存
    await this.cacheMfaService.delWebauthnCache(userId, deviceId, 'registration')

    // / -A：ticket 只服务于首次开启的收尾（失败已在上方抛出）
    if (firstSetup && !isNil(enroll.sessionId) && enroll.sessionId !== '') {
      await this.cacheMfaService.setVerificationTicket(
        userId,
        deviceId,
        enroll.sessionId,
        'webauthn',
      )
    }

    return true
  }

  /**
   * 生成认证选项
   */
  async generateAuthenticationOptions(userId: string, deviceId: string) {
    // 获取用户的 WebAuthn 设备
    const devices = await this.sysUserMfaRepo.findActiveWebauthnByUserId(userId)

    if (devices.length === 0) {
      throw new WalnutAdminExceptionNotFound()
    }

    // 允许的凭证列表（webauthn 行必有凭据 id —— uq_user_mfa_credential 语义）
    const allowCredentials = devices.map((device) => ({
      id: device.webauthnCredentialId!,
      transports: this.allowedTransports,
    }))

    const options: GenerateAuthenticationOptionsOpts = {
      rpID: this.rpID,
      allowCredentials,
      userVerification: 'preferred',
    }

    const authenticationOptions = await generateAuthenticationOptions(options)

    // 缓存 challenge
    await this.cacheMfaService.setWebauthnCache(
      userId,
      deviceId,
      'authentication',
      authenticationOptions.challenge,
    )

    return authenticationOptions
  }

  /**
   * 验证认证响应
   * mfa 表写腿迁 PG —— 的双句柄（em + dbSession）收成单 em）
   */
  async verifyAuthentication(
    jti: string,
    deviceId: string,
    user: IWalnutAdminAccessTokenPayload,
    dto: SysUserMfaWebauthnAuthenticateVerifyDTO,
    em?: EntityManager,
  ) {
    // 获取 challenge
    const expectedChallenge = await this.cacheMfaService.getWebauthnCache(
      user.userId,
      deviceId,
      'authentication',
    )
    if (isNil(expectedChallenge)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 根据 credentialId 查找设备
    const credentialIdBase64 = dto.response.id
    const device = await this.sysUserMfaRepo.findWebauthnWithPublicKeyByUserIdAndCredentialId(
      user.userId,
      credentialIdBase64,
      em,
    )

    if (!device || device.webauthnPublicKey === null) {
      throw new WalnutAdminExceptionNotFound()
    }

    // 解密公钥
    const decryptedKey = this.cryptoService.decrypt(
      device.webauthnPublicKey,
      this.MFA_ENCRYPTION_KEY,
    )

    const opts: VerifyAuthenticationResponseOpts = {
      response: dto.response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      credential: {
        id: device.webauthnCredentialId!, // 字符串 id
        publicKey: isoBase64URL.toBuffer(decryptedKey), // Uint8Array
        counter: device.webauthnCounter,
        transports: this.allowedTransports,
      },
      requireUserVerification: false,
    }

    // 同 register/verify —— simplewebauthn 异常包装成受控 40000
    let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
    try {
      verification = await verifyAuthenticationResponse(opts)
    } catch (err) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.mfa.verifyFail',
        _devMsg: err instanceof Error ? err.message : String(err),
      })
    }

    if (!verification.verified) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.mfa.verifyFail' })
    }

    // 更新 counter 防止重放攻击
    await this.sysUserMfaRepo.updateWebauthnCounterAndLastUsedAt(
      device.id,
      verification.authenticationInfo.newCounter,
      new Date(),
      em,
    )

    // 清除 challenge
    await this.cacheMfaService.delWebauthnCache(user.userId, deviceId, 'authentication')

    // post verification
    // post verification 全链 PG —— 单 em 透传
    return this.mfaPostVerification.handlePostVerification(
      dto.trusted,
      jti,
      user.sid!,
      user.userId,
      deviceId,
      em,
      'webauthn',
    )
  }
}
