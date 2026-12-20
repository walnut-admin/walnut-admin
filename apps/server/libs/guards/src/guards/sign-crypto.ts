import type { AppTechCacheSignService } from '@walnut-server/cache'
import { Buffer } from 'node:buffer'
import { createHash, timingSafeEqual } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionExpiredSignature } from '@walnut-server/exceptions/business/auth'
import isNil from 'lodash/isNil.js'
import { tagSignFailure } from './sign-observability'

/**
 * SignGuard 家族的密码学 / 密钥原语（无协议顺序、无业务状态）：
 * - `getAesKey`：读握手协商的设备 AES key（缺失 → 40113 + 指标 reason `missing_signing_material`）；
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
