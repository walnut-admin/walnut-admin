import type { SignV2Purpose } from '@walnut/utils/sign-raw'
import { Buffer } from 'node:buffer'
import { createHash, hkdfSync } from 'node:crypto'
import { buildSignV2Info } from '@walnut/utils/sign-raw'

/**
 * Sign v2 服务端密钥派生；与客户端 `@walnut/sign-sdk` 的 `deriveSignV2*Key`
 * 逐字节对齐（Node crypto 对拍），不新增持久密钥，`exportKey` 不参与。
 * - 双因子请求：`HKDF-SHA256(ikm = authSessionKeyHash [= SHA256(sessionKeyBytes)],
 *   salt = UTF8(aesKey), info = "walnut-reqsign-v2:req:<epoch>", 32)`
 * - 匿名单因子请求：`HKDF-SHA256(ikm = SHA256(UTF8(aesKey)), salt = UTF8(aesKey),
 *   info = "walnut-reqsign-v2:anon:req:<epoch>", 32)`
 * - 响应签名 / ticket：同双因子 ikm/salt，info = `resp:<epoch>` / `ticket:<epoch>`
 * v2 是 v3 全量前唯一回退版本（v1 验签 / `SIGN_V2_MODE` 灰度档位 / v1 双因子派生已删除）。
 */

export interface ISignV2KeyMaterial {
  /** 会话根 hash（`AuthSessionService.getAuthSessionKeyHash`；Redis 只存这个）。 */
  authSessionKeyHash: Buffer
  /** 设备握手协商的 AES key（字符串原值，UTF-8 作为 HKDF salt）。 */
  aesKey: string
  /** 12h 时间片编号（由已校验的 kid / timestamp 得到）。 */
  epoch: number
}

/** 通用 purpose 派生（默认 32 字节）。 */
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

/** 已登录双因子请求 key（kReq）。 */
export function deriveSignV2RequestKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('request', material)
}

/** 响应签名 key（kResp）：只应在 dual-factor v2 请求成功后派生。 */
export function deriveSignV2ResponseKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('response', material)
}

/** 一次性 ticket 域 key（保留给 ticket 任务；与请求 / 响应互不可用）。 */
export function deriveSignV2TicketKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('ticket', material)
}

/** 未登录单因子匿名请求 key（anon kReq）：ikm = SHA256(UTF8(aesKey))，salt = UTF8(aesKey)。 */
export function deriveSignV2AnonymousRequestKey(aesKey: string, epoch: number): Buffer {
  const aesKeyBytes = Buffer.from(aesKey, 'utf8')
  const ikm = createHash('sha256').update(aesKeyBytes).digest()
  return Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      aesKeyBytes,
      Buffer.from(buildSignV2Info('anonymous-request', epoch), 'utf8'),
      32,
    ),
  )
}

/**
 * v2 验签成功后挂在 express request 上的无敏感上下文（供响应签名 / ticket / 审计读取）。
 * 不写日志：`aesKey` 与 `sessionKeyHash` 是密钥材料。
 * - `factor === 'dual-factor'` 时 `sessionKeyHash` 非 null；
 * - `nonce` 为原始 X-Nonce 原值（不改写命名空间）。
 */
export interface IWalnutSignV2RequestContext {
  version: 2
  kid: string
  epoch: number
  factor: 'dual-factor' | 'single-factor'
  ticketId: string
  aesKey: string
  sessionKeyHash: Buffer | null
  nonce: string
}
