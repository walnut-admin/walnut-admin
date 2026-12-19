import { CryptoError } from './errors'

/**
 * Minimal structural WebCrypto provider.
 *
 * Browser `globalThis.crypto`, Node's `crypto.webcrypto`, or a test double can
 * be injected as the `crypto` option of every operation. No Node or DOM-only
 * globals are required beyond `SubtleCrypto` / `CryptoKey` (available in both).
 */
export interface CryptoProvider {
  readonly subtle: SubtleCrypto
  getRandomValues: (array: Uint8Array) => Uint8Array
}

/**
 * Accepted injection shape: either the minimal structural provider or any
 * platform `Crypto` object (`globalThis.crypto`, Node's `crypto.webcrypto`).
 */
export type CryptoProviderInput = CryptoProvider | Crypto

/** Resolve an injected provider or fall back to `globalThis.crypto` (secure contexts / Node 24). */
export function resolveCryptoProvider(provider?: CryptoProviderInput): CryptoProvider {
  const candidate =
    (provider as unknown as CryptoProvider | undefined) ??
    (globalThis.crypto as unknown as CryptoProvider | undefined)

  if (
    candidate === undefined ||
    candidate === null ||
    candidate.subtle === undefined ||
    typeof candidate.getRandomValues !== 'function'
  ) {
    throw new CryptoError('unsupported')
  }

  return candidate
}

/** CSPRNG bytes. Throws `unsupported` when no WebCrypto provider is available. */
export function randomBytes(
  length: number,
  options: { crypto?: CryptoProviderInput } = {},
): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(length) || length < 0 || length > 65_536) {
    throw new CryptoError('invalid-input')
  }

  const provider = resolveCryptoProvider(options.crypto)
  const bytes = new Uint8Array(length)
  if (length > 0) provider.getRandomValues(bytes)
  return bytes
}
