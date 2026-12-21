import type { ServerE2eHttpResponse } from './client'
import {
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
} from '../../api/helpers/sign-handshake'

/**
 * server-e2e 原生载体的 browser-style 签名握手（Round6 起四端统一）：
 * 登录后带 AT + `x-device-id` 走 `challenge`（一次性 RSA-OAEP 挑战）→ 私钥解 nonce →
 * `initial` 登记公钥 → `aes-key` 取被设备公钥加密的 aesKey 信封 → 解出 aesKey。
 *
 * 旧 per-session signKey（`/security/sign/miniapp/key`）已彻底删除；`signed()` 走 v3-only：
 * 先经真实 `challenge → PoP → register` 登记会话 sk1，再签 `v3.<sk1>.<sig>`。
 */
export interface ServerE2eNativeSignMaterial {
  aesKey: string
  hkdfInfo: string
}

export interface ServerE2eNativeSignHandshakeInput {
  label: string
  call: (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<ServerE2eHttpResponse>
}

interface Envelope<T = unknown> {
  code: number
  data?: T
  msg?: string
}

/**
 * 首次登记（`force:false`）的最小 PoP 握手。每个 e2e 客户端实例只领一把新设备 RSA，
 * 设备仍是全新登记状态，不需要旧钥 proof / force 覆盖。
 */
export async function performNativeSignHandshake(
  input: ServerE2eNativeSignHandshakeInput,
): Promise<ServerE2eNativeSignMaterial> {
  const keyPair = generateClientRsaKeyPair()

  const challenge = await input.call('POST', '/security/sign/challenge', {
    rsaPubKey: keyPair.publicKeyPem,
    force: false,
  })
  const challengeBody = challenge.body as Envelope<{ challengeId?: string; challenge?: string }>
  if (
    challengeBody.code !== 20000 ||
    typeof challengeBody.data?.challengeId !== 'string' ||
    typeof challengeBody.data?.challenge !== 'string'
  ) {
    throw new Error(
      `[${input.label}] sign challenge 失败：HTTP ${challenge.status} code=${String(challengeBody.code)}`,
    )
  }

  const nonce = decryptSignInitialChallenge(keyPair.privateKeyPem, challengeBody.data.challenge)

  const initial = await input.call('POST', '/security/sign/initial', {
    rsaPubKey: keyPair.publicKeyPem,
    force: false,
    challengeId: challengeBody.data.challengeId,
    nonce,
  })
  const initialBody = initial.body as Envelope<unknown>
  if (initialBody.code !== 20000) {
    throw new Error(
      `[${input.label}] sign initial 失败：HTTP ${initial.status} code=${String(initialBody.code)}`,
    )
  }

  const aes = await input.call('POST', '/security/sign/aes-key')
  const aesBody = aes.body as Envelope<{ aesKey?: string; hkdfInfo?: string }>
  if (
    aesBody.code !== 20000 ||
    typeof aesBody.data?.aesKey !== 'string' ||
    typeof aesBody.data?.hkdfInfo !== 'string'
  ) {
    throw new Error(
      `[${input.label}] sign aes-key 失败：HTTP ${aes.status} code=${String(aesBody.code)}`,
    )
  }

  return {
    aesKey: decryptAesKeyEnvelope(keyPair.privateKeyPem, aesBody.data.aesKey),
    hkdfInfo: aesBody.data.hkdfInfo,
  }
}
