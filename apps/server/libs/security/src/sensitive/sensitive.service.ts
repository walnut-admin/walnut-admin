import type { EntityManager } from 'typeorm'

import type {
  ISensitiveChallengeInput,
  ISensitiveChallengeRecord,
  ISensitiveRequestBinding,
  ISensitiveTicketIssue,
  ISensitiveTicketRecord,
  ISensitiveTicketResult,
  SensitiveTicketConsumeResult,
  SensitiveTicketFailureReason,
} from './sensitive-ticket'
import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
} from './sensitive.const'
import { Injectable, Logger, Optional } from '@nestjs/common'
import {
  AuthAuditService,
  OtpSharedService,
  otpType,
  WalnutAdminAuthAuditEvent,
} from '@walnut-server/auth'

import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  SysUserIdentitySharedService,
  SysUserMfaTotpService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { AppDayjs } from '@walnut-server/utils/dayjs'

import {
  generateSensitiveChallengeId,
  generateSensitiveTicket,
  hashSensitiveTicket,
  isSensitiveChallengeId,
  isSensitiveTicketFormat,
  readSensitiveTicketEmbeddedExpiry,
  SENSITIVE_CHALLENGE_TTL_SECONDS,
  SENSITIVE_TICKET_CONSUME_LUA,
  SENSITIVE_TICKET_TTL_SECONDS,
  SENSITIVE_TICKET_USED_TTL_SECONDS,
  sensitiveChallengeKey,
  sensitiveTicketKey,
  sensitiveTicketRef,
  sensitiveTicketUsedKey,
} from './sensitive-ticket'
import { WalnutAdminConstVerifyMethod } from './sensitive.const'

/** 验证成功后签发的 ticket 信息（对外 wire = `ticket` + `expiresAt`）。 */
export interface IVerifyAndIssueTicketInput {
  userId: string
  deviceId: string
  sid: string
  realm: string
  level: IWalnutAdminConstSecurityLevel
  operationType: IWalnutAdminConstSecuritySensitiveType
  challengeId: string
  method: IWalnutAdminConstVerifyMethod
  credential: string
  supportedMethods: IWalnutAdminConstVerifyMethod[]
  em?: EntityManager
}

export interface ISensitiveChallengeMeta {
  needsVerification: true
  level: IWalnutAdminConstSecurityLevel
  operationType: IWalnutAdminConstSecuritySensitiveType
  availableMethods: IWalnutAdminConstVerifyMethod[]
  preferredMethod?: IWalnutAdminConstVerifyMethod
  challengeId: string
  challengeExpiresAt: number
  /** 本次 40119 的触发原因（缺失 / 过期 / 重放 / 绑定不符），仅帮助客户端区分提示。 */
  reason: SensitiveTicketFailureReason
}

@Injectable()
export class SecuritySensitiveService {
  constructor(
    private readonly redisService: AppTechRedisService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly otpSharedService: OtpSharedService,
    private readonly userMfaTotpService: SysUserMfaTotpService,
    // AuthAuditModule 是 @Global；纯单测可直接省略（audit 为旁路，不改变安全结论）。
    @Optional() private readonly authAudit?: AuthAuditService,
  ) {}

  private readonly logger = new Logger(SecuritySensitiveService.name)

  private get redis() {
    return this.redisService.getClient()
  }

  /** 审计旁路：只记录 id / 枚举 / hash 前缀，不记录 ticket 原文、凭据、body 或 PII。 */
  private emitTicketAudit(
    outcome: 'success' | 'failure',
    input: {
      stage: 'challenge' | 'issue' | 'consume'
      reason: string
      level?: string
      operationType?: string
      binding?: Partial<ISensitiveRequestBinding>
      challengeRef?: string
      ticketRef?: string
      verifyMethod?: string
    },
  ): void {
    const realm = input.binding?.realm === 'app' ? 'app' : 'admin'
    try {
      this.authAudit?.emit({
        type: WalnutAdminAuthAuditEvent.SENSITIVE_TICKET,
        outcome,
        userId: input.binding?.userId ?? null,
        deviceId: input.binding?.deviceId ?? null,
        sessionId: input.binding?.sid ?? null,
        realm,
        reason: input.reason,
        meta: {
          stage: input.stage,
          level: input.level,
          operationType: input.operationType,
          action: input.binding?.action,
          resourceHash: input.binding?.resourceHash,
          bodyHash: input.binding?.bodyHash,
          challengeRef: input.challengeRef,
          ticketRef: input.ticketRef,
          verifyMethod: input.verifyMethod,
        },
      })
    } catch {
      // 审计永不改变主流程结论
    }
  }

  /**
   * 签发 40119 challenge：绑定本次目标请求的 user/device/sid/realm/action/resource/body。
   * 只有 challengeId 回给客户端（meta）；绑定事实留在服务端 Redis（TTL 120s），
   * 客户端无法在 verify 时改写 action / resource / body。
   */
  async issueChallenge(input: ISensitiveChallengeInput): Promise<ISensitiveTicketIssue> {
    const challengeId = generateSensitiveChallengeId()
    const now = AppDayjs().valueOf()
    const expiresAt = now + SENSITIVE_CHALLENGE_TTL_SECONDS * 1000
    const record: ISensitiveChallengeRecord = {
      ...input,
      challengeId,
      issuedAt: now,
      expiresAt,
    }

    await this.redis.setEx(
      sensitiveChallengeKey(challengeId),
      SENSITIVE_CHALLENGE_TTL_SECONDS,
      JSON.stringify(record),
    )

    this.emitTicketAudit('success', {
      stage: 'challenge',
      reason: 'challenge_issued',
      level: input.level,
      operationType: input.operationType,
      binding: input,
    })

    return { challengeId, expiresAt, ttlSeconds: SENSITIVE_CHALLENGE_TTL_SECONDS }
  }

  private async readChallenge(challengeId: string): Promise<ISensitiveChallengeRecord | null> {
    const raw = await this.redis.get(sensitiveChallengeKey(challengeId))
    if (raw === null || raw === undefined) return null
    try {
      return JSON.parse(raw) as ISensitiveChallengeRecord
    } catch {
      return null
    }
  }

  /**
   * 原子消费一次性 ticket（Lua GET+DEL+写 USED 墓碑）并核对绑定。
   * 缺失→ticket_missing；格式/Redis 异常→ticket_invalid；过期→ticket_expired；未知→ticket_unknown；
   * 已消费→ticket_replayed；绑定不符→ticket_binding_mismatch（票均已焚）。
   */
  async consumeTicket(
    ticketInput: string | undefined,
    binding: ISensitiveRequestBinding,
    options: {
      level: IWalnutAdminConstSecurityLevel
      operationType: IWalnutAdminConstSecuritySensitiveType
    },
  ): Promise<SensitiveTicketConsumeResult> {
    const ticket = typeof ticketInput === 'string' ? ticketInput.trim() : ''

    if (ticket === '') return { ok: false, reason: 'ticket_missing' }

    const auditFailure = (reason: SensitiveTicketFailureReason): SensitiveTicketConsumeResult => {
      this.emitTicketAudit('failure', {
        stage: 'consume',
        reason,
        level: options.level,
        operationType: options.operationType,
        binding,
        ...(isSensitiveTicketFormat(ticket) ? { ticketRef: sensitiveTicketRef(ticket) } : {}),
      })
      return { ok: false, reason }
    }

    if (!isSensitiveTicketFormat(ticket)) return auditFailure('ticket_invalid')

    const now = AppDayjs().valueOf()
    let raw: unknown
    try {
      raw = await this.redis.eval(SENSITIVE_TICKET_CONSUME_LUA, {
        keys: [sensitiveTicketKey(ticket), sensitiveTicketUsedKey(ticket)],
        arguments: [String(SENSITIVE_TICKET_USED_TTL_SECONDS)],
      })
    } catch (error) {
      this.logger.warn(
        `sensitive ticket consume failed (fail-closed): ${
          error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        }`,
      )
      return auditFailure('ticket_invalid')
    }

    const result = Array.isArray(raw) ? raw.map((item) => String(item)) : []
    const tag = result[0]

    if (tag === 'replayed') return auditFailure('ticket_replayed')

    if (tag !== 'consumed') {
      const embeddedExpiry = readSensitiveTicketEmbeddedExpiry(ticket)
      if (embeddedExpiry !== null && embeddedExpiry <= now) return auditFailure('ticket_expired')
      return auditFailure('ticket_unknown')
    }

    let record: ISensitiveTicketRecord
    try {
      record = JSON.parse(result[1] ?? '') as ISensitiveTicketRecord
    } catch {
      return auditFailure('ticket_invalid')
    }

    if (record === null || typeof record !== 'object') return auditFailure('ticket_invalid')

    // key 仍在但记录已过期（时钟 / TTL 边界）：按过期处理（票已焚）。
    if (typeof record.expiresAt !== 'number' || record.expiresAt <= now) {
      return auditFailure('ticket_expired')
    }

    const mismatch =
      record.userId !== binding.userId ||
      record.deviceId !== binding.deviceId ||
      record.sid !== binding.sid ||
      record.realm !== binding.realm ||
      record.action !== binding.action ||
      record.resourceHash !== binding.resourceHash ||
      record.bodyHash !== binding.bodyHash ||
      record.level !== options.level ||
      record.operationType !== options.operationType

    if (mismatch) return auditFailure('ticket_binding_mismatch')

    this.emitTicketAudit('success', {
      stage: 'consume',
      reason: 'ticket_consumed',
      level: options.level,
      operationType: options.operationType,
      binding,
      ticketRef: sensitiveTicketRef(ticket),
      verifyMethod: record.verifyMethod,
    })

    return { ok: true, record }
  }

  /**
   * 校验 challenge + 凭据 → 原子消费 challenge → 签发一次性 ticket。
   *
   * challenge 在验证成功**之后**才消费：输错验证码可原地重试（同一 40119 挑战可用），
   * 但成功只能成功一次（并发 verify 只有一个 getDel 命中）。
   */
  async verifyAndIssueTicket(input: IVerifyAndIssueTicketInput): Promise<ISensitiveTicketResult> {
    const { userId, deviceId, sid, realm, level, operationType, challengeId } = input
    const binding: ISensitiveRequestBinding = {
      userId,
      deviceId,
      sid,
      realm,
      action: '',
      resourceHash: '',
      bodyHash: '',
    }

    const invalid = (reason: string): never => {
      this.emitTicketAudit('failure', {
        stage: 'issue',
        reason,
        level,
        operationType,
        binding,
        ...(typeof challengeId === 'string' && challengeId !== ''
          ? { challengeRef: challengeId.slice(0, 16) }
          : {}),
      })
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.sensitiveChallengeInvalid',
      })
    }

    if (!isSensitiveChallengeId(challengeId)) {
      invalid('challenge_invalid')
    }

    const challenge = await this.readChallenge(challengeId)
    if (challenge === null) invalid('challenge_invalid')

    const activeChallenge = challenge as ISensitiveChallengeRecord

    if (
      activeChallenge.userId !== userId ||
      activeChallenge.deviceId !== deviceId ||
      activeChallenge.sid !== sid ||
      activeChallenge.realm !== realm ||
      activeChallenge.level !== level ||
      activeChallenge.operationType !== operationType
    ) {
      this.emitTicketAudit('failure', {
        stage: 'issue',
        reason: 'challenge_mismatch',
        level,
        operationType,
        binding: { ...binding, userId, deviceId, sid, realm },
        challengeRef: challengeId.slice(0, 16),
      })
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.sensitiveChallengeMismatch',
      })
    }

    // 验证方式 / 凭据（与旧 grant 流程同一套校验核心；失败时 challenge 不消费，可重试）
    const availableMethods = await this.getUserAvailableMethods(
      userId,
      input.supportedMethods,
      input.em,
    )
    if (!availableMethods.includes(input.method)) {
      this.emitTicketAudit('failure', {
        stage: 'issue',
        reason: 'verify_method_not_allowed',
        level,
        operationType,
        binding: activeChallenge,
        challengeRef: challengeId.slice(0, 16),
      })
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.verifyMethodNotAllowed',
      })
    }

    const isValid = await this.performVerification(userId, input.method, input.credential, input.em)
    if (!isValid) {
      this.emitTicketAudit('failure', {
        stage: 'issue',
        reason: 'verification_failed',
        level,
        operationType,
        binding: activeChallenge,
        challengeRef: challengeId.slice(0, 16),
        verifyMethod: input.method,
      })
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verificationFailed' })
    }

    // 原子消费 challenge（GETDEL）：两个并发成功 verify 只有一个能继续签发。
    const consumed = await this.redis.getDel(sensitiveChallengeKey(challengeId))
    if (consumed === null || consumed === undefined) {
      this.emitTicketAudit('failure', {
        stage: 'issue',
        reason: 'challenge_replayed',
        level,
        operationType,
        binding: activeChallenge,
        challengeRef: challengeId.slice(0, 16),
      })
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.sensitiveChallengeInvalid',
      })
    }

    const now = AppDayjs().valueOf()
    const expiresAt = now + SENSITIVE_TICKET_TTL_SECONDS * 1000
    const ticket = generateSensitiveTicket(expiresAt)
    const record: ISensitiveTicketRecord = {
      userId: activeChallenge.userId,
      deviceId: activeChallenge.deviceId,
      sid: activeChallenge.sid,
      realm: activeChallenge.realm,
      action: activeChallenge.action,
      resourceHash: activeChallenge.resourceHash,
      bodyHash: activeChallenge.bodyHash,
      level: activeChallenge.level,
      operationType: activeChallenge.operationType,
      verifyMethod: input.method,
      issuedAt: now,
      expiresAt,
    }

    await this.redis.setEx(
      sensitiveTicketKey(ticket),
      SENSITIVE_TICKET_TTL_SECONDS,
      JSON.stringify(record),
    )

    this.emitTicketAudit('success', {
      stage: 'issue',
      reason: 'ticket_issued',
      level,
      operationType,
      binding: record,
      challengeRef: challengeId.slice(0, 16),
      ticketRef: sensitiveTicketRef(ticket),
      verifyMethod: input.method,
    })

    return { ticket, expiresAt, ttlSeconds: SENSITIVE_TICKET_TTL_SECONDS }
  }

  /** 供测试 / 诊断读取 ticket hash（不返回原文）。 */
  static hashTicket(ticket: string): string {
    return hashSensitiveTicket(ticket)
  }

  /**
   * Get user's available verification methods based on security identity Queries security purpose identities, not login purpose
   * 修复：
   * **摘除 password 通道** —— identity 的 value 是 opaque registration record，无法按明文口令比对还原（修复前该方式恒 verify 失败却仍出现在可用列表里）；探测腿改容错：缺失某类 security 身份时**跳过该方式**（不用 getIdentityOrThrow），有其余可用方式即可正常进入 40119 验证流程，不会整条探测腿 40401。
   * C10-1：按用户**已绑定启用中 TOTP** 的状态追加 mfa 方式（未绑定不下发）。顺序沿用框架既有语义：sms → email → mfa 依次 push，`preferredMethod` 仍是数组首项（既有用户的默认方式不变，mfa 只作为可选项出现）；是否下发仍由调用方传入的 `supportedMethods`（level / operation 策略）裁决。
   */
  async getUserAvailableMethods(
    userId: string,
    supportedMethods: IWalnutAdminConstVerifyMethod[],
    em?: EntityManager,
  ): Promise<IWalnutAdminConstVerifyMethod[]> {
    const methods: IWalnutAdminConstVerifyMethod[] = []
    const securityPurpose = WalnutAdminConstSysUserIdentityPurpose.SECURITY

    // Check phone (security purpose)
    const phoneIdentity = await this.userIdentitySharedService.findIdentity(
      userId,
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      securityPurpose,
      em,
    )
    if (
      phoneIdentity?.verified &&
      phoneIdentity.status &&
      supportedMethods.includes(WalnutAdminConstVerifyMethod.SMS)
    ) {
      methods.push(WalnutAdminConstVerifyMethod.SMS)
    }

    // Check email (security purpose)
    const emailIdentity = await this.userIdentitySharedService.findIdentity(
      userId,
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      securityPurpose,
      em,
    )
    if (
      emailIdentity?.verified &&
      emailIdentity.status &&
      supportedMethods.includes(WalnutAdminConstVerifyMethod.EMAIL)
    ) {
      methods.push(WalnutAdminConstVerifyMethod.EMAIL)
    }

    // Check TOTP / MFA（C10-1：只认已绑定且启用中的 TOTP；webauthn-only 不算 ——
    // 敏感操作侧目前只有 TOTP 校验实现）
    if (
      supportedMethods.includes(WalnutAdminConstVerifyMethod.MFA) &&
      (await this.userMfaTotpService.isTotpEnabled(userId, em))
    ) {
      methods.push(WalnutAdminConstVerifyMethod.MFA)
    }

    return methods
  }

  /**
   * Perform verification based on method
   * C10-1：MFA 分支复用登录链的 `verifyTotpOrBackupCode`（TOTP 窗口 / 归一化 / 备用码消费语义同源）；事务句柄随 `verifyAndIssueTicket` 的 `em` 透传，备用码消费走与登录链相同的行锁通道。
   */
  async performVerification(
    userId: string,
    method: IWalnutAdminConstVerifyMethod,
    credential: string,
    em?: EntityManager,
  ): Promise<boolean> {
    switch (method) {
      case WalnutAdminConstVerifyMethod.PASSWORD:
        return this.verifyPassword(userId, credential)

      case WalnutAdminConstVerifyMethod.SMS:
        return this.verifySmsCode(userId, credential, em)

      case WalnutAdminConstVerifyMethod.EMAIL:
        return this.verifyEmailCode(userId, credential, em)

      case WalnutAdminConstVerifyMethod.MFA:
        return this.verifyMfaCode(userId, credential, em)

      default:
        return false
    }
  }

  /**
   * Verify password
   * password 方式已从可用列表摘除（value 是 opaque record，无法明文比对）——分支保留以维持 switch 穷举形态，但恒返回 false（正常路径在 verifyAndIssueTicket 的 availableMethods 闸就已被 40000 拦下）。
   */
  private async verifyPassword(_userId: string, _password: string): Promise<boolean> {
    return false
  }

  /**
   * Verify SMS code
   */
  private async verifySmsCode(userId: string, code: string, em?: EntityManager): Promise<boolean> {
    try {
      // Get phone identity (security purpose)
      const identifier = await this.userIdentitySharedService.getDecryptedIdentifier(
        userId,
        WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
        WalnutAdminConstSysUserIdentityPurpose.SECURITY,
        em,
      )

      // Verify code via OTP service（与 identity/send-code 的 security 用途同键）
      return await this.otpSharedService.verifyCode(
        otpType.SMS,
        identifier,
        code,
        userId,
        'identity:security',
      )
    } catch {
      return false
    }
  }

  /**
   * Verify Email code
   */
  private async verifyEmailCode(
    userId: string,
    code: string,
    em?: EntityManager,
  ): Promise<boolean> {
    try {
      // Get email identity (security purpose)
      const identifier = await this.userIdentitySharedService.getDecryptedIdentifier(
        userId,
        WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
        WalnutAdminConstSysUserIdentityPurpose.SECURITY,
        em,
      )

      // Verify code via OTP service（与 identity/send-code 的 security 用途同键）
      return await this.otpSharedService.verifyCode(
        otpType.EMAIL,
        identifier,
        code,
        userId,
        'identity:security',
      )
    } catch {
      return false
    }
  }

  /**
   * Verify MFA code（C10-1：终结「禁用且烂尾」状态）
   * 复用登录链的 TOTP 校验核心（`SysUserMfaTotpService.verifyTotpOrBackupCode`）：同一个 6 位窗口（epochTolerance=30）、同一套备用码归一化与一次性消费语义。
   * 失败（未绑定 / 错码 / 备用码不中）统一收成 false —— 不把内部异常形态泄漏成 500，由 `verifyAndIssueTicket` 抛既有的 `business.auth.verificationFailed`（40000），前端 VerifyAuth 停在验证步可重试（40119 重试语义）。
   */
  private async verifyMfaCode(userId: string, code: string, em?: EntityManager): Promise<boolean> {
    try {
      await this.userMfaTotpService.verifyTotpOrBackupCode(userId, code, em)
      return true
    } catch (error) {
      // （C10-1 微修复）：安全上 fail-closed —— 基础设施错误（DB / 解密 / otplib
      // 异常）与「码不对」同收成 false，由 verifyAndIssueTicket 统一抛既有 40000，
      // 不把内部异常形态泄漏给调用方。但失败要留痕，否则基础设施故障会被伪装成用户输错码、只表现为「怎么都验不过」。**credential（TOTP / 备用码）绝不进日志**：只记 userId 与异常摘要。
      this.logger.warn(
        `verifyMfaCode failed for user ${userId}: ${
          error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        }`,
      )
      return false
    }
  }

  /**
   * `GET /security/sensitive/check`：ticket 是一次一证、与单个请求绑定，不存在「本设备已授权」
   * 的持久状态；因此这里恒返回 `needsVerification: true` + 当前可用验证方式（仅作能力探测）。
   */
  async checkVerificationStatus(
    userId: string,
    _deviceId: string,
    _level: IWalnutAdminConstSecurityLevel,
    supportedMethods: IWalnutAdminConstVerifyMethod[],
  ): Promise<{
    needsVerification: boolean
    remainingSeconds?: number
    availableMethods?: IWalnutAdminConstVerifyMethod[]
    preferredMethod?: IWalnutAdminConstVerifyMethod
  }> {
    const availableMethods = await this.getUserAvailableMethods(userId, supportedMethods)

    if (availableMethods.length === 0) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.noVerifyMethodAvailable',
      })
    }

    return {
      needsVerification: true,
      availableMethods,
      preferredMethod: availableMethods[0],
    }
  }
}
