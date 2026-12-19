/**
 * RSA-OAEP (Browser-side) compatibility wrapper.
 *
 * Key generation / PEM export moved to `@walnut/crypto-sdk`
 * (`generateRsaOaepKeyPairPem`). Kept for the legacy `@walnut/client` path:
 * returns the existing `{ publicKey, privateKey }` PEM shape, or `null` on
 * failure (historical contract). New admin code imports the SDK directly and
 * gets typed `CryptoError`s.
 */

import type { RsaKeyPairPEM } from '../const'
import { generateRsaOaepKeyPairPem } from '@walnut/crypto-sdk'

/**
 * Generates RSA-OAEP-SHA256 key pair (2048-bit) and exports PEM.
 * @returns Promise resolving to `{ publicKey, privateKey }` PEM, or null on failure
 */
export async function generateRsaOaepKeyPair(): Promise<RsaKeyPairPEM | null> {
  try {
    return await generateRsaOaepKeyPairPem()
  } catch (err) {
    console.error('Failed to generate key pair:', err)
    return null
  }
}
