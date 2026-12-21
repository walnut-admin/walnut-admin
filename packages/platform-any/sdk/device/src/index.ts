/**
 * `@walnut/device-identity-sdk` 根入口：Device ID 状态机 + 设备 RSA 生命周期 + PoP / R2-B +
 * aesKey 解包 / 设备签名材料 + `createDeviceIdentity(ports)` 组合门面。
 * 子路径 `./id` `./key` `./pop` `./handshake` `./errors`；运行时仅依赖 `@walnut/crypto-sdk`。
 * 不 import sign-sdk / auth-sdk / request / storage-sdk / api-types / 平台 adapter；不读存储、
 * 不发 HTTP、不认识业务码、不导出私钥。不拥有 server guard / 设备管理 UI / 会话 / 重试 /
 * 字段信封策略 / 桌面 Ed25519 批准钥。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */

export { createDeviceIdentity } from './device-identity'
export type {
  DeviceAutoRecover,
  DeviceIdentity,
  DeviceIdentityOptions,
  EnsureSigningMaterialOptions,
  RegisterKeyOptions,
  ResetKeyOptions,
} from './device-identity'

export {
  DEVICE_IDENTITY_ERROR_CODES,
  DeviceIdentityError,
  deviceIdentityError,
  isDeviceIdentityError,
  isOldKeyProofRequiredError,
  sanitizeDeviceIdentityReason,
  toDeviceIdentityError,
} from './errors'
export type {
  DeviceIdentityErrorCode,
  DeviceIdentityErrorInit,
  DeviceIdentityErrorNormalizer,
  DeviceIdentityOperation,
} from './errors'

export {
  createSignMaterialProvider,
  DEVICE_SIGNING_MATERIAL_AES_KEY_PATTERN,
  fetchDeviceSigningMaterial,
  isValidPlainAesKey,
  parseSignAesKeyResponse,
} from './handshake'
export type {
  DeviceSigningMaterial,
  DeviceSigningMaterialSource,
  DeviceSignMaterialProvider,
  FetchDeviceSigningMaterialInput,
  ParsedSignAesKeyResponse,
} from './handshake'

export {
  createDeviceIdManager,
  DEVICE_ID_PATTERN,
  isValidDeviceId,
  WALNUT_DEVICE_ID_PREFIX,
} from './id'
export type { DeviceIdManager, DeviceIdManagerOptions } from './id'

export {
  createDeviceKeyCryptoPort,
  createDeviceKeyManager,
  createMemoryDeviceKeyStore,
  createWebCryptoDeviceKeyCryptoPort,
  DEVICE_RSA_KEY_KID_PREFIX,
  DEVICE_RSA_KEY_RECORD_VERSION,
  DEVICE_RSA_KEY_TTL_MS,
  isDeviceRsaKeyRecordExpired,
  isValidDeviceRsaKeyRecord,
  toDeviceRsaKeyInfo,
} from './key'
export type {
  CreateDeviceKeyCryptoPortOptions,
  DeviceKeyManager,
  DeviceKeyManagerOptions,
  DeviceRsaKeyInfo,
  DeviceRsaKeyInspection,
  MemoryDeviceKeyStore,
} from './key'

export {
  buildSignInitialRequest,
  decryptSignChallengeNonce,
  parseSignChallenge,
  runSignInitialPop,
  validateSignInitialResponse,
} from './pop'
export type {
  BuildSignInitialRequestInput,
  DeviceSignInitialPopInput,
  DeviceSignInitialPopResult,
  ParseSignChallengeOptions,
  SignInitialResponseStatus,
} from './pop'

export type {
  DeviceChallengeRequest,
  DeviceClockPort,
  DeviceCryptoProviderInput,
  DeviceCryptoProviderLike,
  DeviceHandshakeTransport,
  DeviceIdPort,
  DeviceInitialRequest,
  DeviceKeyCryptoPort,
  DeviceKeyStorePort,
  DevicePopExtensionContext,
  DevicePopExtensions,
  DeviceRandomPort,
  DeviceResetInput,
  DeviceRsaKeyPair,
  DeviceRsaKeyRecord,
  DeviceRsaPrivateKeyHandle,
  DeviceRsaPrivateKeyInput,
  DeviceRsaProviderPort,
  DeviceRsaPublicKeyHandle,
  DeviceRsaPublicKeyInput,
  DeviceSignChallenge,
  DeviceV1AesGcmPort,
} from './ports'
