import type { SignV2Purpose } from '@walnut/utils/sign-raw'
import { Buffer } from 'node:buffer'
import { hkdfSync } from 'node:crypto'
import { buildSignV2Info } from '@walnut/utils/sign-raw'

/**
 * Sign v2 服务端**响应签**密钥派生（请求签 v2 已删除；仅 `response` / `ticket` 域保留）：
 * - 响应签名：`HKDF-SHA256(ikm = authSessionKeyHash [= SHA256(sessionKeyBytes)],
 *   salt = UTF8(aesKey), info = "walnut-reqsign-v2:resp:<epoch>", 32)`
 * - ticket：同 ikm/salt，info = `ticket:<epoch>`
 * 与 `@walnut/sign-sdk/response` / 响应签拦截器逐字节对齐；不参与 v3 请求验签。
 * 请求签 v3-only：`req` / `anon:req` 派生与 v2 verifier 一并删除（没有 v2 请求密钥）。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md §1.3
 */

export interface ISignV2KeyMaterial {
  /** 会话根 hash（`AuthSessionService.getAuthSessionKeyHash`；Redis 只存这个）。 */
  authSessionKeyHash: Buffer
  /** 设备握手协商的 AES key（字符串原值，UTF-8 作为 HKDF salt）。 */
  aesKey: string
  /** 12h 时间片编号（由已校验的 kid / timestamp 得到）。 */
  epoch: number
}

/** 通用 purpose 派生（默认 32 字节；仅 response / ticket 仍在使用）。 */
export function deriveSignV2Key(purpose: SignV2Purpose, material: ISignV2KeyMaterial): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(material.authSessionKeyHash),
      Buffer.from(material.aesKey, 'utf8'),
      Buffer.from(buildSignV2Info(purpose, material.epoch), 'utf8'),
      32,
    ),
  )
}

/** 响应签名 key（kResp）：只应在 dual-factor / session-key 请求成功后派生。 */
export function deriveSignV2ResponseKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('response', material)
}

/** 一次性 ticket 域 key（与请求 / 响应互不可用）。 */
export function deriveSignV2TicketKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('ticket', material)
}
