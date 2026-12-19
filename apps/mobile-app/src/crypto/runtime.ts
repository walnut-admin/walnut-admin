import type { RsaPrivateKeyHandle, RsaProvider } from '@walnut/crypto-sdk'
import type { BrowserSignMaterial } from './sign-engine'
import type { MobileCryptoMode, MobileWebCryptoProbe } from './webcrypto'
import { base64ToBytes, bytesToUtf8, createRsaProvider, CryptoError } from '@walnut/crypto-sdk'
import { computeBrowserSignature } from './sign-engine'
import { openV1ResponseField } from './v1-response'
import { probeMobileWebCrypto } from './webcrypto'

/**
 * mobile-app 的 cryptography 组合根（无状态原语 + 选定的单后端）：
 * - mode 在创建时由 `probeMobileWebCrypto` 决定（或单测显式注入）：`webcrypto` → crypto-sdk
 *   的 WebCrypto RsaProvider + subtle HKDF/HMAC/AES-GCM；`pure-js` → 动态加载
 *   `@walnut/crypto-sdk/rsa-purejs`（node-rsa；仅 fallback chunk）+ 纯 JS HKDF/HMAC/AES-GCM。
 * - **选定后不再切换**：WebCrypto 存在但任一操作失败 → 抛错（fail-closed），绝不静默改走纯 JS。
 * - `pure-js` 的 node-rsa / AES chunk 只在探测失败时动态 import，不进入主包（构建体积见报告）。
 */

export interface MobileDeviceKeyPairPem {
  publicKeyPem: string
  privateKeyPem: string
}

export interface MobileCryptoRuntime {
  readonly mode: MobileCryptoMode
  readonly probe: MobileWebCryptoProbe
  readonly provider: RsaProvider
  /** 生成 2048 / e=65537 RSA keypair（SPKI + PKCS#8 PEM；用于 Keystore 包裹落盘）。 */
  generateDeviceKeyPair: () => Promise<MobileDeviceKeyPairPem>
  /** 导入 PKCS#8 PEM 为非可导出私钥句柄（WebCrypto extractable=false；纯 JS 为内存句柄）。 */
  importDevicePrivateKey: (privateKeyPem: string) => Promise<RsaPrivateKeyHandle>
  /** 用公钥加密与私钥解密做一次自检（校验落盘记录的公私钥匹配 / 可解密）。 */
  selfTestDeviceKey: (publicKeyPem: string, privateKey: RsaPrivateKeyHandle) => Promise<void>
  /** RSA-OAEP-SHA256 解密（challenge / v1 key blob）。 */
  decryptOaep: (privateKey: RsaPrivateKeyHandle, ciphertext: Uint8Array) => Promise<Uint8Array>
  /** 解 PoP challenge：base64 → RSA-OAEP-SHA256 → UTF-8 nonce。 */
  decryptChallenge: (encodedChallenge: string, privateKey: RsaPrivateKeyHandle) => Promise<string>
  /** 浏览器式 HMAC 签名（单 / 双因子；见 sign-engine）。 */
  signRaw: (
    raw: string,
    sessionKey: string | null,
    material: BrowserSignMaterial,
  ) => Promise<string>
  /** 解 v1 响应信封字段（`/sign/aes-key` 的 aesKey）。 */
  openV1ResponseField: (encoded: string, privateKey: RsaPrivateKeyHandle) => Promise<string>
  /** 语义化诊断（不含密钥 / 明文）。 */
  describe: () => {
    mode: MobileCryptoMode
    rsaProvider: string
    isSecureContext: boolean | null
    missing: string[]
  }
}

export interface CreateMobileCryptoRuntimeOptions {
  /** 单测强制模式；缺省按 WebCrypto 探测结果。 */
  mode?: MobileCryptoMode
  /** 单测注入 RSA provider（例如固定 key 的 provider）；缺省按 mode 创建。 */
  provider?: RsaProvider
  probe?: MobileWebCryptoProbe
}

async function createProviderForMode(mode: MobileCryptoMode): Promise<RsaProvider> {
  if (mode === 'webcrypto') {
    // 已探测可用 → 固定 WebCrypto；操作失败不降级（createRsaProvider 不再回退）。
    return createRsaProvider({ prefer: 'webcrypto' })
  }
  // 纯 JS fallback 子路径：动态 import 保证 node-rsa 只在 fallback chunk。
  const { createPureJsRsaProvider } = await import('@walnut/crypto-sdk/rsa-purejs')
  return createRsaProvider({ prefer: 'pure-js', fallback: () => createPureJsRsaProvider() })
}

const SELF_TEST_PLAINTEXT = 'walnut-device-rsa-selftest-v1'

export async function createMobileCryptoRuntime(
  options: CreateMobileCryptoRuntimeOptions = {},
): Promise<MobileCryptoRuntime> {
  const probe = options.probe ?? probeMobileWebCrypto()
  const mode = options.mode ?? probe.mode
  const provider = options.provider ?? (await createProviderForMode(mode))

  async function generateDeviceKeyPair(): Promise<MobileDeviceKeyPairPem> {
    const pair = await provider.generateKeyPairPem()
    return { publicKeyPem: pair.publicKey, privateKeyPem: pair.privateKey }
  }

  async function importDevicePrivateKey(privateKeyPem: string): Promise<RsaPrivateKeyHandle> {
    return provider.importPrivateKey(privateKeyPem, { extractable: false })
  }

  async function decryptOaep(
    privateKey: RsaPrivateKeyHandle,
    ciphertext: Uint8Array,
  ): Promise<Uint8Array> {
    return new Uint8Array(await provider.decryptOaep({ privateKey, ciphertext }))
  }

  async function selfTestDeviceKey(
    publicKeyPem: string,
    privateKey: RsaPrivateKeyHandle,
  ): Promise<void> {
    const expected = new TextEncoder().encode(SELF_TEST_PLAINTEXT)
    const ciphertext = await provider.encryptOaep({ publicKey: publicKeyPem, plaintext: expected })
    const plaintext = await decryptOaep(privateKey, ciphertext)
    if (
      plaintext.length !== expected.length ||
      plaintext.some((byte, index) => byte !== expected[index])
    ) {
      throw new CryptoError('decrypt-failed', { stage: 'rsa' })
    }
  }

  async function decryptChallenge(
    encodedChallenge: string,
    privateKey: RsaPrivateKeyHandle,
  ): Promise<string> {
    const ciphertext = base64ToBytes(encodedChallenge)
    const plaintext = await decryptOaep(privateKey, ciphertext)
    const nonce = bytesToUtf8(plaintext)
    if (nonce === '' || nonce.length > 256) {
      throw new CryptoError('invalid-input', { stage: 'rsa' })
    }
    return nonce
  }

  return {
    mode,
    probe,
    provider,
    generateDeviceKeyPair,
    importDevicePrivateKey,
    selfTestDeviceKey,
    decryptOaep,
    decryptChallenge,
    signRaw: (raw, sessionKey, material) =>
      computeBrowserSignature(mode, raw, sessionKey, material),
    openV1ResponseField: (encoded, privateKey) =>
      openV1ResponseField(encoded, { mode, provider, privateKey }),
    describe: () => ({
      mode,
      rsaProvider: provider.kind,
      isSecureContext: probe.isSecureContext,
      missing: [...probe.missing],
    }),
  }
}
