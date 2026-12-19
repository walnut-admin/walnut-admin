import type { EntityManager } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { AppTechCryptoService } from '@walnut-server/crypto'
import { registerAfterCommitHook } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions'

import type { IIdentityMfaEnrollProof, IIdentityMfaPostVerification } from '../../identity.ports'
import type { IIdentityMfaEnrollInput } from '../mfa.policy.service'
import { WalnutAdminExceptionDataExists } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import isNil from 'lodash/isNil.js'
import { generateSecret, generateURI, verify } from 'otplib'
import * as QRCode from 'qrcode'
import {
  WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF,
  WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION,
} from '../../identity.ports'
import { SysUserRepositoryService } from '../../user/repo/user.repo.service'
import { SysUserMfaEntity } from '../entity/user-mfa.entity'
import { SysUserMfaPolicyService } from '../mfa.policy.service'
import { SysUserMfaHelperService } from '../mfa.shared.service'
import { SysUserMfaRepositoryService } from '../repo/user_mfa.repo.service'
import {
  SysUserMfaBindTotpDTO,
  SysUserMfaDeviceVerifyTotpDTO,
  SysUserMfaRegenerateBackupCodesDTO,
} from './totp.dto'

/** TOTP 时间容差：±30 秒（otplib epochTolerance 口径，保留既有登录体验） */
const TOTP_EPOCH_TOLERANCE_SECONDS = 30
/**
 * 防重放时间步键 TTL：180 秒。一个时间步的码在 ±30s 容差下最长约 90 秒内仍可能通过
 * otplib 校验；TTL 取 6 个周期留足时钟抖动余量，过期后旧码本身已越窗。
 */
export const TOTP_REPLAY_TTL_SECONDS = 180

/** PG 唯一冲突（23505）：驱动 / TypeORM 包装层下 code 可能在 driverError 上 */
function isPgUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; driverError?: { code?: string } } | null | undefined

  return candidate?.code === '23505' || candidate?.driverError?.code === '23505'
}

/**
 * 迁移：Mongo model 直持 → SysUserMfaRepositoryService（PG）。
 * - 9 处 `new Types.ObjectId(userId)` 全部摘除，uuid 直传（phase3-plan §4 项）；
 * - 事务句柄 `dbSession: ClientSession` → `em?: EntityManager`（verify 双句柄
 * 归一为单 em —— mfa 表写腿与 user 读腿同为 PG）；
 * - **备用码并入 totp 行**（phase2 4.12 ）：不再创建独立 `type: 'backup_codes'` 行
 * （PG CHECK 只放行 totp/webauthn），绑定时把 hash 后的备用码写进 totp 行的
 * backup_codes_ciphertext 列；verifyBackupCode / unbindTotp 同步按 totp 行读写。
 */
@Injectable()
export class SysUserMfaTotpService {
  private readonly MFA_ENCRYPTION_KEY = 'crypto.mfaKey'
  private readonly logger = new Logger(SysUserMfaTotpService.name)

  private issuer: string

  constructor(
    private readonly sysUserMfaRepo: SysUserMfaRepositoryService,

    private readonly configService: ConfigService,

    private readonly cacheMfaService: AppTechCacheMfaService,

    private readonly sysUserMfaDeviceHelperService: SysUserMfaHelperService,
    private readonly cryptoService: AppTechCryptoService,
    @Inject(WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION)
    private readonly mfaPostVerification: IIdentityMfaPostVerification,
    private readonly userRepo: SysUserRepositoryService,
    private readonly mfaPolicyService: SysUserMfaPolicyService,
    @Inject(WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF)
    private readonly mfaEnrollProof: IIdentityMfaEnrollProof,
  ) {
    this.issuer = this.configService.get('app.name')!
  }

  /**
   * generate TOTP secret and QR code
   */
  async generateTotp(
    userId: string,
    deviceId: string,
    enroll: IIdentityMfaEnrollInput,
    em?: EntityManager,
  ) {
    // 首绑/换绑统一先验一次性再认证 ticket（旧口令或 OTP）——
    // 只有第一因子 AT 不能自绑第二因子；已配置账号继续走 verified/trusted 判据。
    await this.mfaPolicyService.assertCanEnrollFactors(
      userId,
      deviceId,
      enroll.sessionId,
      enroll.reauthToken,
      'assert',
      em,
    )

    const user = await this.userRepo.findUserByUserId(userId, em)

    if (!user) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    const existingDevice = await this.sysUserMfaRepo.findActiveTotpByUserId(userId, em)

    if (existingDevice) {
      throw new WalnutAdminExceptionDataExists()
    }

    // generate TOTP secret using v13 API
    const secret = generateSecret()

    // generate otpauth URI using v13 API
    const otpauthUrl = generateURI({
      strategy: 'totp',
      issuer: this.issuer,
      label: user.userName!,
      secret,
    })

    // generate QR code
    const qrCode = await QRCode.toDataURL(otpauthUrl, {
      width: 300,
      margin: 2,
      errorCorrectionLevel: 'H',
    })

    // encrypt TOTP secret using crypto service
    const encryptedSecret = this.cryptoService.encrypt(secret, this.MFA_ENCRYPTION_KEY)

    // cache TOTP secret using cache service
    await this.cacheMfaService.setTotpCache(userId, deviceId, encryptedSecret)

    return {
      totpId: `${userId},${deviceId}`,
      secret,
      qrCode,
      account: user.userName!,
    }
  }

  /**
   * verify and bind TOTP device
   * / -A：失败路径不签发 ticket；只有**首次开启**（账号此前无 MFA）成功绑定
   * 才签发一次性 ticket 供 `/auth/mfa/verify` 收尾。已配置账号的换绑/重绑必须先有
   * 既有因子证明（policy），且不产生新 ticket。
   */
  async bindTotp(
    userId: string,
    deviceId: string,
    dto: SysUserMfaBindTotpDTO,
    enroll: IIdentityMfaEnrollInput,
    em?: EntityManager,
  ) {
    // 先只验票不消费：用户输错一次 6 位码不应把整条再认证证明烧掉（票仍可在 TTL 内重试）。
    // 票在**写因子之前**才原子消费 —— 失败路径不产生副作用。
    await this.mfaPolicyService.assertCanEnrollFactors(
      userId,
      deviceId,
      enroll.sessionId,
      enroll.reauthToken,
      'assert',
      em,
    )

    const [cachedUserId, cachedDeviceId] = dto.tempTotpId.split(',')

    if (cachedUserId !== userId || cachedDeviceId !== deviceId) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 同一 user+device 绑定串行化：后到者持锁后重读看到已存在行 → 受控 alreadyBound，
    // 不消费自己的票 / 不认领时间步 / 不落重复行；无事务调用由部分唯一索引兜底。
    await this.lockTotpBind(userId, deviceId, em)

    // check if TOTP device already bound（持锁后重读，READ COMMITTED 下看到先提交行）
    const existingTotp = await this.sysUserMfaRepo.findTotpByUserIdAndDeviceId(userId, deviceId, em)

    if (existingTotp) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.mfa.totp.alreadyBound' })
    }

    // cache service get TOTP secret
    const encryptedSecret = await this.cacheMfaService.getTotpCache(userId, deviceId)

    if (isNil(encryptedSecret)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // decrypt TOTP secret using crypto service
    const secret = this.cryptoService.decrypt(encryptedSecret, this.MFA_ENCRYPTION_KEY)

    // verify TOTP code using v13 async API
    const result = await verify({
      strategy: 'totp',
      secret,
      token: dto.code,
      // v13 uses epochTolerance instead of window
      // epochTolerance: 30 means ±30 seconds (equivalent to window: 1 with 30s step)
      epochTolerance: TOTP_EPOCH_TOLERANCE_SECONDS,
    })

    if (!result.valid || !('timeStep' in result)) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    // 绑定前先原子认领时间步（与登录 verify 共用同一 factorId = 预生成行 id）：
    // 绑定用过的码不能紧接着被登录链重放；重放 / Redis 故障都在消费再认证票之前失败
    // （不烧票；Redis 不可用 fail-closed 50302）。
    const mfaRowId = randomUUID()
    const claimed = await this.claimTotpTimeStep(userId, mfaRowId, result.timeStep)
    if (!claimed) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    // 验证码已通过：finish 腿原子消费 MFA_ENROLL ticket（无票/票已用 ⇒ 40103）
    const { firstSetup } = await this.mfaPolicyService.assertCanEnrollFactors(
      userId,
      deviceId,
      enroll.sessionId,
      enroll.reauthToken,
      'consume',
      em,
    )

    // generate backup codes
    const backupCodes = this.sysUserMfaDeviceHelperService.generateBackupCodes(10)

    // create totp record：密文 + 备用码同段落库（备用码先用确定性哈希
    // sha256(domain:userId:code) 再逐项 AES-GCM 加密；旧随机盐 hash 校验必然 miss）。
    // id 预生成：与上方时间步认领的 factorId 同键，绑定码在登录 verify 侧也视为已用过。
    try {
      await this.sysUserMfaRepo.createMfa(
        {
          id: mfaRowId,
          userId,
          type: 'totp',
          deviceId,
          name: dto.name,
          totpSecretCiphertext: encryptedSecret,
          backupCodesCiphertext: backupCodes.map((code) =>
            this.cryptoService.encrypt(
              this.sysUserMfaDeviceHelperService.hashBackupCode(userId, code),
              this.MFA_ENCRYPTION_KEY,
            ),
          ),
          status: true,
          lastUsedAt: new Date(),
        },
        em,
      )
    } catch (error) {
      // 部分唯一索引 uq_user_mfa_totp_device 兜底：并发 / 无事务直调仍撞 23505 时
      // 翻译为受控 40000 alreadyBound（事务回滚，不留重复行），不暴露 50000。
      if (isPgUniqueViolation(error)) {
        throw new WalnutAdminExceptionBadRequest({
          errMsg: 'business.auth.mfa.totp.alreadyBound',
        })
      }
      throw error
    }

    // / -A：ticket 只服务于**首次开启**的收尾；已配置账号换绑不签发
    if (firstSetup && !isNil(enroll.sessionId) && enroll.sessionId !== '') {
      registerAfterCommitHook(async () => {
        await this.cacheMfaService.setVerificationTicket(userId, deviceId, enroll.sessionId, 'totp')
      })
    }

    // after commit, delete cache
    registerAfterCommitHook(async () => {
      await this.cacheMfaService.delTotpCache(userId, deviceId)
    })

    return {
      backupCodes,
    }
  }

  /**
   * 校验 TOTP / 备用码（登录链与敏感操作共用的唯一实现）：6 位码走 otplib
   * （epochTolerance=30）+ 原子时间步防重放，否则回落一次性备用码。
   * 失败：未绑定 40401；码错/重放 40000 verifyCodeError；Redis 不可用 50302（fail-closed）。
   * `em` 非空时读走悲观写锁（并发同一备用码只消费一次）。
   */
  async verifyTotpOrBackupCode(
    userId: string,
    code: string,
    em?: EntityManager,
  ): Promise<'totp' | 'backup'> {
    // 同一事务内读 secret + 备用码列表并加行锁：并发用同一枚备用码时只有一路能消费
    const totpDevice = await this.sysUserMfaRepo.findTotpWithSecretAndBackupCodesByUserId(
      userId,
      em,
      !isNil(em),
    )

    if (!totpDevice || totpDevice.totpSecretCiphertext === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    const factor = await this.assertTotpOrBackupCodeProof(totpDevice, userId, code)

    // update last used time（TOTP 与备用码两条成功路径共用）
    totpDevice.lastUsedAt = new Date()
    await this.sysUserMfaRepo.saveMfa(totpDevice, em)

    // 最后一枚备用码被消费会把 totp 行停用 —— 账号级 mfa_setup 必须在
    // 同一事务立即回落，不能等到日 cron（否则出现「mfa_setup=true + 零启用因子」）。
    if (!totpDevice.status) {
      await this.syncMfaSetupIfNoEnabledFactor(userId, em)
    }

    return factor
  }

  /**
   * 重新生成 TOTP 备用码：事务内整组原子替换旧码（立即失效），旧 secret/二维码永不重显。
   * 门槛：`MFA_ENROLL` 再认证 ticket（成功写前才消费）+ 现有因子证明（TOTP / 未用备用码）。
   * 不记录 secret / 码；并发由行锁 + TOTP 时间步 CAS 串行化。
   */
  async regenerateBackupCodes(
    userId: string,
    deviceId: string,
    sessionId: string,
    dto: SysUserMfaRegenerateBackupCodesDTO,
    em?: EntityManager,
  ): Promise<{ backupCodes: string[] }> {
    const reauthToken = dto?.reauthToken ?? ''

    // start 腿：只验不消费（码输错 / 网络重试不烧掉再认证证明）；错误由端口统一抛 40103。
    await this.mfaEnrollProof.assertEnrollTicket(userId, deviceId, sessionId, reauthToken)

    const totpDevice = await this.sysUserMfaRepo.findTotpWithSecretAndBackupCodesByUserId(
      userId,
      em,
      !isNil(em),
    )

    if (!totpDevice || totpDevice.totpSecretCiphertext === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    await this.assertTotpOrBackupCodeProof(totpDevice, userId, dto?.code ?? '')

    // 写因子前才原子消费票据（并发同票只有一方成功；失败事务回滚不写新码）。
    await this.mfaEnrollProof.consumeEnrollTicket(userId, deviceId, sessionId, reauthToken)

    const backupCodes = this.sysUserMfaDeviceHelperService.generateBackupCodes(10)
    totpDevice.backupCodesCiphertext = backupCodes.map((code) =>
      this.cryptoService.encrypt(
        this.sysUserMfaDeviceHelperService.hashBackupCode(userId, code),
        this.MFA_ENCRYPTION_KEY,
      ),
    )
    totpDevice.status = true
    totpDevice.lastUsedAt = new Date()
    await this.sysUserMfaRepo.saveMfa(totpDevice, em)

    return { backupCodes }
  }

  /**
   * 因子证明核心：TOTP 走时间步防重放 CAS；否则走一次性备用码。
   * 只在内存中修改行（消费备用码），落盘由调用方决定（verify 保存原行；regenerate 替换整组码）。
   */
  private async assertTotpOrBackupCodeProof(
    totpDevice: SysUserMfaEntity,
    userId: string,
    code: string,
  ): Promise<'totp' | 'backup'> {
    // 6 位数字串才可能是 TOTP；备用码是 12 位字母数字（3x4），无需交给 otplib
    if (/^\d{6}$/.test(code)) {
      const secret = this.cryptoService.decrypt(
        totpDevice.totpSecretCiphertext!,
        this.MFA_ENCRYPTION_KEY,
      )

      const result = await verify({
        strategy: 'totp',
        secret,
        token: code,
        epochTolerance: TOTP_EPOCH_TOLERANCE_SECONDS,
      })

      if (result.valid && 'timeStep' in result) {
        if (await this.claimTotpTimeStep(userId, totpDevice.id, result.timeStep)) {
          return 'totp'
        }
      }
    }

    // TOTP 未命中（或时间步重放）→ 回落备用码；命中即从列表删除（一次性）
    if (this.consumeBackupCode(totpDevice, userId, code)) {
      return 'backup'
    }

    throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
  }

  /**
   * 同一 user+device 的 TOTP 绑定串行化（事务级 advisory xact lock，随事务提交/回滚释放）。
   * 与身份写路径同一套 `hashtextextended(key, 0)` 取锁方式；只有真实事务的 em 才加锁。
   */
  private async lockTotpBind(userId: string, deviceId: string, em?: EntityManager): Promise<void> {
    if (em?.queryRunner?.isTransactionActive !== true) return

    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `mfa.totp.bind:${userId}:${deviceId}`,
    ])
  }

  /**
   * 原子认领 TOTP 时间步：按 `userId + sys_user_mfa.id` 单调递增，并发提交同一时间步的
   * 码只有一个请求能成功。Redis 故障 → 50302（fail-closed）；日志只记录标识与异常名，
   * 不记录 secret / 验证码 / 备用码。
   */
  private async claimTotpTimeStep(
    userId: string,
    factorId: string,
    timeStep: number,
  ): Promise<boolean> {
    try {
      return await this.cacheMfaService.claimTotpTimeStep(
        userId,
        factorId,
        timeStep,
        TOTP_REPLAY_TTL_SECONDS,
      )
    } catch (error) {
      this.logger.warn(
        `TOTP replay guard unavailable: userId=${userId}, factorId=${factorId}, error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      )
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
  }

  /**
   * 账号级 `mfa_setup` 跟随因子状态收敛：没有启用中的因子时立即置 false。
   * 与 cron 的 `COUNT(DISTINCT type)` 判据同源；`em` 为空时也走同一（连接级）manager，
   * 事务路径由调用方透传，保证「因子停用 + 账号标志」同提交/回滚。
   */
  private async syncMfaSetupIfNoEnabledFactor(userId: string, em?: EntityManager) {
    const enabledTypeCount = await this.sysUserMfaRepo.countEnabledMfaTypesByUserId(userId, em)

    if (enabledTypeCount === 0) {
      await this.userRepo.findUserByIdAndUpdate(userId, { mfaSetup: false }, em)
    }
  }

  /**
   * 用户是否已绑定**启用中且 secret 非空**的 TOTP（：敏感操作 40119 的下发判据）。
   * 与登录 verify 的读取口径同源：只认 `status=true` 的 totp 行（备用码耗尽停用的行在登录链也不可用），webauthn-only 用户不算 —— 敏感操作侧目前只有 TOTP 校验实现。
   * （微修复）：必须带 secret 读（`findTotpWithSecretByUserId`）。只判
   * `status=true` 时，secret 为空的坏行会让 40119 下发 mfa，而校验核心读不到 secret （40401 / 解密失败），用户永远验不过。secret 为空 = 未启用。
   */
  async isTotpEnabled(userId: string, em?: EntityManager): Promise<boolean> {
    const totpDevice = await this.sysUserMfaRepo.findTotpWithSecretByUserId(userId, em)

    return (
      !isNil(totpDevice) &&
      !isNil(totpDevice.totpSecretCiphertext) &&
      totpDevice.totpSecretCiphertext !== ''
    )
  }

  /**
   * verify TOTP mfa 表写腿迁 PG —— 的双句柄（em + dbSession）收成单 em）
   * 复用本端点作为备用码校验通道 —— 校验核心已抽到
   * `verifyTotpOrBackupCode`（敏感操作侧共用），本方法只保留登录链后置动作：
   * 命中备用码后的响应与 TOTP 成功同形态（同一 post-verification，RT 轮换 + 新 AT）。
   */
  async verifyTotp(
    jti: string,
    deviceId: string,
    user: IWalnutAdminAccessTokenPayload,
    dto: SysUserMfaDeviceVerifyTotpDTO,
    em?: EntityManager,
  ) {
    const factor = await this.verifyTotpOrBackupCode(user.userId, dto.code, em)

    // 备用码是一次性恢复凭据，不授予长期设备信任：即使客户端声明 trusted=true 也按
    // trusted=false 处理（仍写本次会话的 verified 缓存，响应契约不变）。
    const trusted = factor === 'totp' && dto.trusted === true

    // post verification
    // post verification 全链 PG —— 单 em 透传
    return this.mfaPostVerification.handlePostVerification(
      trusted,
      jti,
      user.sid!,
      user.userId,
      deviceId,
      em,
      // 审计归因：verifyTotpOrBackupCode 的实际命中因子（备用码不授予设备信任，见上）
      factor === 'backup' ? 'backup_code' : 'totp',
    )
  }

  /**
   * 校验并消费一枚备用码。存储侧每项是 `AES-GCM(sha256(domain:userId:formattedCode))`；校验时逐项解密得到
   * 确定性哈希再做常量时间比对。存量绑定（随机盐 HMAC，无法解密）会跳过 —— 它们是
   * 坏数据，只能 unbind 后重新 bind 生成可用备用码（DESIGN-ISSUES 已登记）。
   * @returns 是否命中并消费（命中时已从列表删除；列表清空则停用该 totp 行）
   */
  private consumeBackupCode(totpDevice: SysUserMfaEntity, userId: string, code: string): boolean {
    const formattedCode = this.sysUserMfaDeviceHelperService.formatBackupCode(code)

    if (!this.sysUserMfaDeviceHelperService.validateBackupCodeFormat(formattedCode)) {
      return false
    }

    const encryptedCodes = totpDevice.backupCodesCiphertext ?? []

    for (const [index, encryptedCode] of encryptedCodes.entries()) {
      let storedHash: string

      try {
        storedHash = this.cryptoService.decrypt(encryptedCode, this.MFA_ENCRYPTION_KEY)
      } catch {
        // 旧随机盐 HMAC（64 hex）不是本方案密文 —— 不可迁移，跳过
        continue
      }

      if (
        !this.sysUserMfaDeviceHelperService.verifyBackupCodeHash(userId, formattedCode, storedHash)
      ) {
        continue
      }

      encryptedCodes.splice(index, 1)
      totpDevice.backupCodesCiphertext = encryptedCodes

      // 全部用完 → 停用 totp 行（原实现的语义保留）
      if (encryptedCodes.length === 0) {
        totpDevice.status = false
      }

      return true
    }

    return false
  }

  /**
   * 解绑 TOTP（删 totp 行，备用码随行同删）：`bindTotp` 对既有行会拒绝，因此解绑是
   * 换绑的前置；禁用（`updateStatus(false)`）只临时关闭因子。只有显式解绑才在同一
   * 事务里把账号级 `mfa_setup` 立即回落 false（cron 只做最终收敛）。
   */
  async unbindTotp(userId: string, deviceId: string, sessionId: string, em?: EntityManager) {
    // -A：已配置 MFA 的账号解绑必须先证明既有因子（会话级证明，否则第一因子 AT 可清掉第二因子）
    await this.mfaPolicyService.assertCanManageFactors(userId, deviceId, sessionId, em)

    const deletedCount = await this.sysUserMfaRepo.deleteByUserIdAndType(userId, 'totp', em)

    if (deletedCount === 0) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    // 账号级标志跟随显式解绑立即回落；cron 仍按 methodsRequiredCount 做最终收敛
    await this.userRepo.findUserByIdAndUpdate(userId, { mfaSetup: false }, em)

    return true
  }

  /**
   * 启用 / 停用 TOTP 因子。停用也是「凭据变更」—— 只拿第一因子 AT 的攻击者可以
   * 把已配置的 TOTP 置 disabled，使 `enabledTypeCount` 归零、重新进入 firstSetup，
   * 再走 generate/bind 拿 ticket 完成 MFA 绕过。因此与 unbind 同判据：已配置账号
   * 必须先有第二因子证明（`AUTH:MFA:VERIFIED` 或 trusted 设备），否则 40115。
   */
  async updateStatus(
    userId: string,
    deviceId: string,
    sessionId: string,
    status: boolean,
    em?: EntityManager,
  ) {
    await this.mfaPolicyService.assertCanManageFactors(userId, deviceId, sessionId, em)

    const result = await this.sysUserMfaRepo.updateStatusByUserIdAndType(userId, 'totp', status, em)

    if (!result) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    // 停用方向：若这是最后一个启用因子，账号级标志同事务回落（启用方向由 cron/verify 收口）
    if (!status) {
      await this.syncMfaSetupIfNoEnabledFactor(userId, em)
    }

    return true
  }
}
