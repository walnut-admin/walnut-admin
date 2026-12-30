import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { generateKeyPair, sign } from 'node:crypto'
import { p256Fingerprint, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { sessionKeyFingerprint, sessionKeyKidForSpki } from '@walnut/sign-sdk/protocol'
import { describe, expect, it } from 'vitest'
import { parseSessionKeyPublicKey, verifySessionKeyEs256 } from '../session-key.crypto'

/**
 * 会话 P-256（ES256）服务端验签原语单测。
 * Golden 向量与 p256-crypto / protocol 对拍（同一组 SPKI / fp / kid / RFC6979 确定性签名）：
 * server 的 `parseSessionKeyPublicKey` / `verifySessionKeyEs256` 直接消费 crypto-sdk p256。
 */
const GOLDEN_SPKI_B64U =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A19FNr46UPMY-_mlR1kCoiFQK-8NV-CMU7LMClbxfZ-TVA'
const GOLDEN_FP = 'f1d59449b727165de732bf283338122b99628a615918fedc67d878fffcf47da7'
const GOLDEN_KID = 'sk1-8dWUSbcnFl3nMr8o'
const GOLDEN_SIGNATURE_HEX =
  'ef3b4d38fb2b32394525de9f808d752f676e33bd9a2a57d2f0f36b3d1fdb9e3e29f826c7ee7f1db5a27419c15fac9180a1e4bbbeed68d7d75adedf868aaf66ea'

const goldenSignature = Buffer.from(GOLDEN_SIGNATURE_HEX, 'hex').toString('base64url')

/**
 * 异步生成 EC 密钥对：同步 `generateKeyPairSync` 的 KEYPAIRGENREQUEST async 资源永不 destroy，
 * 会被 `--detectAsyncLeaks` 误记为泄漏（Node async_hooks 盲区）；异步版完成时正常收尾。
 */
async function generateEcKeyPair(namedCurve: 'prime256v1' | 'secp384r1') {
  return new Promise<{ publicKey: KeyObject; privateKey: KeyObject }>((resolve, reject) => {
    generateKeyPair('ec', { namedCurve }, (error, publicKey, privateKey) => {
      if (error) reject(error)
      else resolve({ publicKey, privateKey })
    })
  })
}

describe('session-key crypto：SPKI 解析 / 指纹 / ES256 验签（crypto-sdk p256）', () => {
  it('golden 向量：server 解析 / crypto-sdk / protocol 的 fp 与 kid 同值', () => {
    const parsed = parseSessionKeyPublicKey(GOLDEN_SPKI_B64U)
    expect(parsed).not.toBeNull()
    expect(parsed?.fp).toBe(GOLDEN_FP)
    expect(parsed?.kid).toBe(GOLDEN_KID)

    // crypto-sdk p256 与共享 protocol 的指纹 / kid 同源同值
    expect(p256Fingerprint(GOLDEN_SPKI_B64U)).toEqual({ fp: GOLDEN_FP, kid: GOLDEN_KID })
    expect(sessionKeyFingerprint(GOLDEN_SPKI_B64U)).toBe(GOLDEN_FP)
    expect(sessionKeyKidForSpki(GOLDEN_SPKI_B64U)).toBe(GOLDEN_KID)
  })

  it('golden ES256 签名（high-S）在 "hello" 上验证通过；篡改消息 / 签名失败', async () => {
    expect(await verifySessionKeyEs256(GOLDEN_SPKI_B64U, 'hello', goldenSignature)).toBe(true)
    expect(await verifyP256Sha256(GOLDEN_SPKI_B64U, 'hello', goldenSignature)).toBe(true)
    expect(await verifySessionKeyEs256(GOLDEN_SPKI_B64U, 'hello!', goldenSignature)).toBe(false)

    const tampered = Buffer.from(goldenSignature, 'base64url')
    tampered[10] = tampered[10]! ^ 0xff
    expect(
      await verifySessionKeyEs256(GOLDEN_SPKI_B64U, 'hello', tampered.toString('base64url')),
    ).toBe(false)
  })

  it('新生成 P-256 密钥：Node 签名 ↔ 服务端验签互通；错误公钥 / 错误签名编码拒绝', async () => {
    const { publicKey, privateKey } = await generateEcKeyPair('prime256v1')
    const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')

    const message = 'v3\n12:GET\n...'
    const signature = sign('sha256', Buffer.from(message, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url')

    const parsed = parseSessionKeyPublicKey(spki)
    expect(parsed).not.toBeNull()
    expect(parsed?.kid).toBe(sessionKeyKidForSpki(spki))
    expect(await verifySessionKeyEs256(spki, message, signature)).toBe(true)

    // 畸形签名（padding / DER / 错长度）一律 false，不抛
    expect(await verifySessionKeyEs256(spki, message, `${signature}=`)).toBe(false)
    expect(await verifySessionKeyEs256(spki, message, 'not-a-signature')).toBe(false)
    expect(await verifySessionKeyEs256('', message, signature)).toBe(false)
    expect(await verifySessionKeyEs256('AAAA', message, signature)).toBe(false)
  })

  it('只接受 canonical P-256 SPKI（91B DER）：P-384 / 带 padding / 非 canonical 拒绝', async () => {
    const p384 = await generateEcKeyPair('secp384r1')
    const p384Spki = p384.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
    expect(parseSessionKeyPublicKey(p384Spki)).toBeNull()

    expect(parseSessionKeyPublicKey(`${GOLDEN_SPKI_B64U}=`)).toBeNull()
    expect(parseSessionKeyPublicKey('')).toBeNull()
    expect(parseSessionKeyPublicKey('A'.repeat(500))).toBeNull()
    expect(parseSessionKeyPublicKey(`${GOLDEN_SPKI_B64U} `)).toBeNull()
  })
})
