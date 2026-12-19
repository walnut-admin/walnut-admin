/**
 * `@walnut/storage-sdk` public API.
 *
 * Local encrypted storage mechanisms: v2 records + AAD, keyring generation
 * rotation / dual read, and namespaced encrypted KV. Platform adapters live in
 * the consuming app / platform package: the Web adapter (localStorage records,
 * IDB keyring, legacy extractable-key migration) is in `@walnut/client`
 * (`persistent/storage-vault`). No DOM / wx / Capacitor / HTTP / UI / business
 * codes; platform primitives are injected ports. Explicit export list.
 */

export { isStorageError, StorageError } from './errors'
export type { StorageErrorCode, StorageErrorOperation, StorageErrorOptions } from './errors'

export { assertKeyringState, Keyring, zeroizeBytes } from './keyring'
export type {
  KeyringKeyInfo,
  KeyringKeyRecord,
  KeyringOptions,
  KeyringPort,
  KeyringState,
  RotateResult,
  StorageKey,
} from './keyring'

export {
  assertKid,
  assertNamespace,
  assertRecordKey,
  buildRecordAad,
  encodeRecord,
  isEncodedRecord,
  MAX_PLAINTEXT_BYTES,
  MAX_RECORD_CHARS,
  normalizeExpiration,
  openRecord,
  openRecordSync,
  parseRecord,
  sealRecord,
  sealRecordSync,
  STORAGE_IV_BYTES,
  STORAGE_KEY_BYTES,
  STORAGE_RECORD_AAD_DOMAIN,
  STORAGE_RECORD_ALG,
  STORAGE_RECORD_PREFIX,
  STORAGE_RECORD_VERSION,
  STORAGE_TAG_BYTES,
} from './record'
export type {
  BuildRecordAadInput,
  OpenRecordInput,
  OpenRecordSyncInput,
  SealRecordInput,
  SealRecordSyncInput,
  StorageRecordV2,
  SyncRecordCipher,
} from './record'

export { SecureVault } from './vault'
export type {
  ReencryptSummary,
  SecureVaultOptions,
  VaultSetOptions,
  VaultStoragePort,
} from './vault'
