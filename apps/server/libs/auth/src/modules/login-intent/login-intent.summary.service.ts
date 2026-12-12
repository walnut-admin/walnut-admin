import type {
  IWalnutAdminDesktopSummary,
  IWalnutAdminDesktopSummaryPayload,
} from '@walnut/contract'
import type { KeyObject } from 'node:crypto'
import type { ILoginIntentView } from './login-intent.types'
import { Buffer } from 'node:buffer'
import { createPrivateKey, sign } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'
import { DESKTOP_SUMMARY_SIGN_CONTEXT, DESKTOP_SUMMARY_VERSION } from '@walnut/contract'

/**
 * 桌面主进程展示摘要的服务端签名（ADR 0042 Decision 5）。
 *
 * 签名对象是 context + '\n' + canonicalJson(payload)，payload 字段顺序与
 * `IWalnutAdminDesktopSummaryPayload` 一致（无空白、可选键省略）；sig 是 base64url。
 * 密钥只来自 env `DESKTOP_SUMMARY_PRIVATE_KEY`（base64url PKCS#8 DER），不落 contract、
 * 不写日志、不返回；缺失 / 非法时设备 intent 统一 50301（不静默降级到不签名）。
 * 摘要只含展示信息与掩码账号，不含账号原文 / token / verifier。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */
@Injectable()
export class LoginIntentSummaryService {
  private readonly logger = new Logger(LoginIntentSummaryService.name)

  /** `undefined` = 尚未尝试解析；`null` = 未配置 / 非法（缓存否定结果，避免每次请求重复解析） */
  private privateKey: KeyObject | null | undefined

  /** 非法密钥只告警一次，避免把日志刷成噪声；告警内容永不含密钥原文 */
  private warnedInvalidKey = false

  constructor(private readonly configService: ConfigService) {}

  /** 摘要签名是否可用（缺失 / 非法 = false） */
  isSigningAvailable(): boolean {
    return this.loadPrivateKey() !== null
  }

  /** 功能级开关：摘要不可签时整个设备 intent 按关闭处理 */
  assertSigningAvailable(): void {
    if (this.isSigningAvailable()) {
      return
    }

    throw new WalnutAdminExceptionEndPointUnavailable()
  }

  /**
   * 对摘要签名；调用方必须先过 `assertSigningAvailable`（缺失时这里仍 fail-closed）。
   * 返回的 `sig` 是 base64url(Ed25519(context + '\n' + canonicalJson(payload)))。
   */
  signSummary(input: IBuildDesktopSummaryInput): IWalnutAdminDesktopSummary {
    const privateKey = this.loadPrivateKey()

    if (privateKey === null) {
      throw new WalnutAdminExceptionEndPointUnavailable()
    }

    const payload = buildDesktopSummaryPayload(input)
    const signature = sign(
      null,
      Buffer.from(buildDesktopSummarySigningText(payload), 'utf8'),
      privateKey,
    ).toString('base64url')

    return { ...payload, sig: signature }
  }

  /**
   * 私钥解析（惰性 + 结果缓存）：
   * - 未配置 / 空串 → null；
   * - base64url 解出的 PKCS#8 DER 不是 Ed25519 私钥 → null + 一次告警（不打印内容）；
   * - 合法 → KeyObject（只在进程内，永不出本类）。
   */
  private loadPrivateKey(): KeyObject | null {
    if (this.privateKey !== undefined) {
      return this.privateKey
    }

    const serialized = this.configService.get<string>('auth.desktop.summaryPrivateKey')

    if (serialized === undefined || serialized.trim() === '') {
      this.privateKey = null
      return null
    }

    try {
      const der = Buffer.from(serialized.trim(), 'base64url')

      if (der.length === 0) {
        throw new Error('empty key material')
      }

      const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })

      if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') {
        throw new Error('not an ed25519 private key')
      }

      this.privateKey = key
      return key
    } catch {
      if (!this.warnedInvalidKey) {
        this.warnedInvalidKey = true
        this.logger.warn(
          'DESKTOP_SUMMARY_PRIVATE_KEY 不是合法的 Ed25519 PKCS#8（base64url）；设备一键登录按关闭处理（50301）',
        )
      }

      this.privateKey = null
      return null
    }
  }
}

export interface IBuildDesktopSummaryInput {
  intentId: string
  challenge: string
  /** 票内服务端写入的 Web 绑定事实（origin / uaLabel / region）与时间 / 短码 */
  view: ILoginIntentView
  /** 仅在票已 ATTACHED 时传入（掩码账号）；未 attach 时整个 confirmer 键省略 */
  confirmerMasked?: string
}

/**
 * 构造被签摘要载荷：字段顺序 = `IWalnutAdminDesktopSummaryPayload` 的声明顺序。
 * **不要**改字段顺序（桌面端按同一顺序重建 canonical JSON 验签）。
 */
export function buildDesktopSummaryPayload(
  input: IBuildDesktopSummaryInput,
): IWalnutAdminDesktopSummaryPayload {
  const payload: IWalnutAdminDesktopSummaryPayload = {
    v: DESKTOP_SUMMARY_VERSION,
    intentId: input.intentId,
    challenge: input.challenge,
    origin: input.view.web.origin,
    uaLabel: input.view.web.uaLabel,
    region: input.view.web.region ?? '',
    matchCode: input.view.matchCode,
    createdAt: input.view.createdAt,
    expiresAt: input.view.expiresAt,
  }

  // 可选字段必须追加在末尾；undefined 时整键省略（JSON.stringify 不会写出该键）。
  if (input.confirmerMasked !== undefined) {
    payload.confirmer = { userNameMasked: input.confirmerMasked }
  }

  return payload
}

/** `DESKTOP_SUMMARY_SIGN_CONTEXT + '\n' + canonicalJson(payload)`（UTF-8 文本） */
export function buildDesktopSummarySigningText(payload: IWalnutAdminDesktopSummaryPayload): string {
  return `${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`
}
