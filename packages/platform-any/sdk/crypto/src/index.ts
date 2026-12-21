/**
 * `@walnut/crypto-sdk` public API — stateless cryptography mechanisms only.
 *
 * No storage, HTTP, UI, endpoints, business codes, or automatic recovery /
 * fallback policy. Callers own key lifecycle, field selection, and error policy.
 * Explicit export list (no `export *`): this is the auditable public surface.
 */

export {
  aesGcmDecrypt,
  aesGcmDecryptCombined,
  aesGcmEncrypt,
  aesGcmEncryptCombined,
  concatAesGcmParts,
  exportAesKeyToRaw,
  generateAes256Key,
  importAesGcmKey,
  splitAesGcmPayload,
} from './aes-gcm'
export type {
  AesGcmDecryptInput,
  AesGcmEncryptInput,
  AesGcmKeyInput,
  AesGcmKeyOptions,
  AesGcmParts,
  GenerateAes256KeyOptions,
} from './aes-gcm'

export {
  base64ToBytes,
  base64ToBytesFlexible,
  bytesToBase64,
  bytesToBase64Url,
  bytesToUtf8,
  concatBytes,
  utf8ToBytes,
} from './encoding'
export type { Bytes } from './encoding'

export { CryptoError, isCryptoError } from './errors'
export type { CryptoErrorCode, CryptoErrorOptions, CryptoErrorStage } from './errors'

export {
  deriveExportKeySubkey,
  EXPORT_KEY_BYTES,
  EXPORT_KEY_LENGTH,
  EXPORT_KEY_SUBKEY_BYTES,
  EXPORT_KEY_SUBKEY_LENGTH,
  generateExportKey,
  isExportKey,
} from './export-key'
export type { ExportKeyRandomSource, ExportKeySubkeyContext } from './export-key'

export { hkdfSha256 } from './hkdf'

export {
  hmacSha256Bytes,
  hmacSha256Hex,
  sha256Bytes,
  signHmacSha256Hex,
  utf8Bytes,
} from './hmac-sha256'

export { randomBytes, resolveCryptoProvider } from './provider'
export type { CryptoProvider, CryptoProviderInput } from './provider'

export {
  exportKeyToPem,
  generateRsaOaepKeyPair,
  generateRsaOaepKeyPairPem,
  importRsaKeyPairPem,
  importRsaPrivateKey,
  importRsaPublicKey,
  RSA_OAEP_HASH,
  RSA_OAEP_MAX_PLAINTEXT_LENGTH,
  RSA_OAEP_MODULUS_LENGTH,
  RSA_OAEP_SHARED_EXPONENT,
  rsaOaepDecrypt,
  rsaOaepEncrypt,
} from './rsa-oaep'
export type {
  GenerateRsaOaepKeyPairOptions,
  RsaKeyImportOptions,
  RsaOaepKeyOptions,
  RsaOaepKeyPair,
  RsaOaepKeyPairPem,
} from './rsa-oaep'

export { createRsaProvider, detectWebCryptoRsa } from './rsa-provider'
export type {
  CreateRsaProviderOptions,
  RsaGenerateKeyPairOptions,
  RsaImportPrivateKeyOptions,
  RsaKeyPair,
  RsaOaepDecryptInput,
  RsaOaepEncryptInput,
  RsaPrivateKeyHandle,
  RsaPrivateKeyInput,
  RsaProvider,
  RsaProviderCapabilities,
  RsaProviderFactory,
  RsaProviderFallback,
  RsaProviderKeyPairPem,
  RsaProviderKind,
  RsaPssSignInput,
  RsaPssVerifyInput,
  RsaPublicKeyHandle,
  RsaPublicKeyInput,
} from './rsa-provider'

export {
  decodeV1RequestEnvelope,
  decodeV1ResponseEnvelope,
  decryptResponseField,
  decryptResponseFieldWithProvider,
  encodeV1RequestEnvelope,
  encodeV1ResponseEnvelope,
  encryptRequestField,
  encryptRequestFieldWithProvider,
  openV1Envelope,
  sealV1Envelope,
  sealV1EnvelopeForKAT,
  unwrapV1KeyMaterial,
  V1_KEY_BLOB_BYTES,
  V1_REQUEST_ENC,
  wrapV1KeyMaterial,
} from './v1'
export type {
  SealV1EnvelopeInput,
  SealV1EnvelopeKatInput,
  V1AesGcmPort,
  V1CryptoOptions,
  V1KeyMaterial,
  V1ProviderCryptoOptions,
  V1RequestEnvelope,
  V1ResponseEnvelope,
  V1ResponsePrivateKey,
} from './v1'

export type { CipherEnvelope, CipherResponseEnvelope } from '@walnut/contract/crypto-wire'
