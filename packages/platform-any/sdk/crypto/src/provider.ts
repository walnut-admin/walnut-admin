import { CryptoError } from './errors'
import { isUint8Array } from './encoding'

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
    candidate.subtle === null ||
    typeof candidate.subtle !== 'object' ||
    typeof candidate.getRandomValues !== 'function'
  ) {
    throw new CryptoError('unsupported')
  }

  return candidate
}

/**
 * Internal guard: a provider may expose only the `subtle` operations it can
 * actually perform (e.g. a pure-JS test provider that only implements
 * `importKey` / `encrypt` / `decrypt`). An operation that needs a missing
 * method is `unsupported`, never a raw TypeError or `invalid-input`.
 */
export function assertSubtleMethod(
  provider: CryptoProvider,
  method: 'encrypt' | 'decrypt' | 'generateKey' | 'importKey' | 'exportKey',
): void {
  const subtle = provider.subtle as unknown as Record<string, unknown>
  if (typeof subtle[method] !== 'function') {
    throw new CryptoError('unsupported')
  }
}

/**
 * CSPRNG bytes. Throws `unsupported` when no WebCrypto provider is available,
 * when the provider's `getRandomValues` throws, or when it does not yield a
 * correctly sized random buffer (a provider must either fill `array` in place
 * and return it, or return a fresh `Uint8Array` of the requested length).
 */
export function randomBytes(
  length: number,
  options: { crypto?: CryptoProviderInput } = {},
): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(length) || length < 0 || length > 65_536) {
    throw new CryptoError('invalid-input')
  }

  const provider = resolveCryptoProvider(options.crypto)
  const bytes = new Uint8Array(length)
  if (length === 0) return bytes

  let filled: unknown
  try {
    filled = provider.getRandomValues(bytes)
  } catch {
    throw new CryptoError('unsupported')
  }

  // WebCrypto fills the supplied buffer in place and returns it. Accept a
  // non-mutating provider only when it returns a correct-length fresh buffer;
  // never silently return `bytes` when it may still be all zeros.
  if (filled === bytes) return bytes
  if (!(isUint8Array(filled)) || filled.length !== length) {
    throw new CryptoError('unsupported')
  }
  return new Uint8Array(filled)
}
