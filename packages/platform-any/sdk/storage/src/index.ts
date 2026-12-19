/**
 * `@walnut/storage-sdk` public API.
 *
 * Local encrypted storage mechanisms: v2 records + AAD, keyring generation
 * rotation / dual read, namespaced encrypted KV, and the Web adapter that
 * migrates legacy extractable master-key installs to a non-extractable
 * keyring. No DOM / wx / Capacitor / HTTP / UI / business codes; platform
 * primitives are injected ports. Explicit export list (no `export *`).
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

export { decryptLegacyValue } from './legacy'
export type { DecryptLegacyValueOptions } from './legacy'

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
  parseRecord,
  sealRecord,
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
  SealRecordInput,
  StorageRecordV2,
} from './record'

export { SecureVault } from './vault'
export type {
  ReencryptSummary,
  SecureVaultOptions,
  VaultSetOptions,
  VaultStoragePort,
} from './vault'

export { createNonExtractableVaultKey, openWebStorageVault, WebStorageVault } from './web'
export type {
  MigrationResult,
  MigrationStatus,
  WebLockRunner,
  WebRotateResult,
  WebStorageVaultOptions,
  WebVaultKeyringPort,
} from './web'
