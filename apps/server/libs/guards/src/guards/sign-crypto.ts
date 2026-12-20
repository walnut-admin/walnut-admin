import type { AuthSessionService } from '@walnut-server/auth'
import type { AppTechCacheSignService } from '@walnut-server/cache'
import type { IDualFactorSignatureInput } from './sign-shared-types'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import isNil from 'lodash/isNil.js'
import { tagSignFailure } from './sign-observability'

/**
 * SignGuard 家族的密码学 / 密钥原语（无协议顺序、无业务状态）：
 * - `getAesKey`：读握手协商的设备 AES key（缺失 → 40113 + 指标 reason `missing_signing_material`）；
 * - v1 单 / 双因子 HMAC（双因子失败直接拒绝，不降级单因子）；
 * - `secretDigest`：日志只打摘要（sha256 前 8 hex），签名 / 原文 / 密钥不入日志；
 * - `timingSafeCompare`：常量时间比对签名（长度不等 / 非法 hex 均 false）。
 */

/**
 * 获取 AES Key
 */
export async function getAesKey(
  cacheSignService: AppTechCacheSignService,
  deviceId: string,
  logger: Logger,
): Promise<string> {
  const aesKey = await cacheSignService.getAesKeyCache(deviceId)

  if (isNil(aesKey)) {
    logger.error(`Sign guard: AES key not found for device=${deviceId}`)
    throw tagSignFailure(new WalnutAdminExceptionExpiredSignature(), 'missing_signing_material')
  }

  // aesKey 是握手协商的会话密钥（HMAC 的 key），任何长度前缀都不该入日志；
  // 打长度即可区分「拿到了空值 / 拿到了完整密钥」。
  logger.debug(`Sign guard: aesKey length => ${aesKey.length}`)
  return aesKey
}

/**
 * 计算单因子签名（v1 未登录模式）公式：HMAC-SHA256(raw, aesKey)
 * @param raw 签名原文
 * @param aesKey 设备握手时协商的 AES 密钥
 * @returns 签名（hex 编码）
 */
export function computeSingleFactorSignature(raw: string, aesKey: string): string {
  return createHmac('sha256', aesKey).update(raw, 'utf8').digest('hex')
}

/**
 * 计算双因子签名（v1 已登录）：HMAC-SHA256(raw, HKDF(sessionKeyHash, aesKey, info))。
 * 结合用户会话与设备密钥：AES key 泄露也无法伪造其他用户签名，且支持按用户吊销。
 */
export async function computeDualFactorSignature(
  authSessionService: AuthSessionService,
  logger: Logger,
  input: IDualFactorSignatureInput,
): Promise<string> {
  const { raw, userId, deviceId, sessionId, aesKey } = input

  // 1. 派生基于 Session Key 的签名密钥
  const derivedSignKey = await authSessionService.deriveApiSignKey(
    userId,
    deviceId,
    sessionId,
    aesKey,
  )

  if (!derivedSignKey) {
    // req.user 存在时双因子派生失败**直接拒绝**，不再降级单因子。
    // 降级曾让「正确签名的伪造 AT + 设备 aesKey + 显式单因子签名」绕过会话绑定
    // （会话吊销对自选签名模式的客户端不设防）；未登录请求仍走单因子（登录/握手端点）。
    logger.error(
      `Sign guard: session not found for authenticated request, rejecting ` +
        `(user=${userId}, device=${deviceId}, session=${sessionId})`,
    )
    throw new WalnutAdminExceptionInvalidSignature()
  }

  // 2. 使用派生密钥计算 HMAC
  return createHmac('sha256', Buffer.from(new Uint8Array(derivedSignKey)))
    .update(raw, 'utf8')
    .digest('hex')
}

/**
 * 日志用摘要（sha256 前 8 个十六进制字符）
 * 签名 / 签名原文（含请求体）不得入日志。摘要足以支撑排障判断
 * （「两侧算的是不是同一份原文」「客户端送来的签名有没有变」），但无法反推原文或密钥。
 */
export function secretDigest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8)
}

/**
 * 安全比对签名（防止时序攻击）
 */
export function timingSafeCompare(clientSign: string, serverSign: string): boolean {
  if (clientSign.length !== serverSign.length) {
    return false
  }

  try {
    return timingSafeEqual(Buffer.from(clientSign, 'hex'), Buffer.from(serverSign, 'hex'))
  } catch {
    return false
  }
}
