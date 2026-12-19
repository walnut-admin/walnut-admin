import type { CryptoError } from '@walnut/crypto-sdk'
import type { ResponseDecryptStage } from './crypto-error'
import type { ResponseDecryptKey } from './decrypt-key-override'
import { decryptResponseField, isCryptoError } from '@walnut/crypto-sdk'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { ResponseDecryptError } from './crypto-error'
import { getResponseDecryptKeyOverride } from './decrypt-key-override'

export { isResponseDecryptError, ResponseDecryptError } from './crypto-error'
export type { ResponseDecryptStage } from './crypto-error'

const STAGE_RANK: Record<ResponseDecryptStage, number> = { parse: 1, rsa: 2, aes: 3 }

type SecurityStoreWithRsaCandidates = ReturnType<typeof useAppStoreSecurity> & {
  getClientResponsePrivateKeys?: readonly ResponseDecryptKey[]
  refreshDeviceRsaKeyPairFromStorage?: () => Promise<unknown>
}

function toResponseStage(error: CryptoError): ResponseDecryptStage {
  if (error.stage === 'parse' || error.stage === 'rsa' || error.stage === 'aes') {
    return error.stage
  }
  return 'parse'
}

function pickCandidates(
  list: readonly ResponseDecryptKey[] | null | undefined,
): ResponseDecryptKey[] {
  return (list ?? []).filter((key) =>
    typeof key === 'string' ? key.trim() !== '' : key !== null && key !== undefined,
  )
}

function sameCandidates(
  a: readonly ResponseDecryptKey[],
  b: readonly ResponseDecryptKey[],
): boolean {
  if (a.length !== b.length) return false
  return a.every((key, index) => key === b[index])
}

interface DecryptFailure {
  stage: ResponseDecryptStage
  error?: unknown
}

/**
 * 按顺序尝试候选私钥：v2 non-extractable `CryptoKey` 优先，旧 PEM 兜底。
 * v1 响应信封没有 kid/版本，无法从 wire 判断服务端用哪把公钥加密；只能「先新后旧」
 * 逐个试，任一成功即返回。
 */
async function tryCandidates(
  encryptedBase64: string,
  candidates: readonly ResponseDecryptKey[],
): Promise<{ ok: true; value: string } | { ok: false; failure: DecryptFailure | null }> {
  let best: DecryptFailure | null = null

  for (const candidate of candidates) {
    try {
      return { ok: true, value: await decryptResponseField(encryptedBase64, candidate) }
    } catch (error) {
      const stage = isCryptoError(error) ? toResponseStage(error) : 'parse'
      if (!best || STAGE_RANK[stage] > STAGE_RANK[best.stage]) {
        best = { stage, error }
      }
    }
  }

  return { ok: false, failure: best }
}

/**
 * 解密响应受保护字段；失败一律抛 `ResponseDecryptError`（fail-closed）。
 * 候选：`withResponseDecryptKeys` 显式限制 → store 的 v2 CryptoKey + 旧 PEM 双读 → 旧 `getClientPrivKey`。
 * 全失败时读一次 IDB 新槽位（多标签迁移读时收敛），候选变化则重试一轮；不改 40011/40012 自愈。
 */
export async function decryptResponseValue(encryptedBase64: string): Promise<string> {
  const appStoreSecurity = useAppStoreSecurity() as SecurityStoreWithRsaCandidates

  const override = getResponseDecryptKeyOverride()
  const resolveCandidates = (): ResponseDecryptKey[] => {
    if (override) return pickCandidates(override)
    const responseKeys = pickCandidates(appStoreSecurity.getClientResponsePrivateKeys)
    if (responseKeys.length > 0) return responseKeys
    return pickCandidates([appStoreSecurity.getClientPrivKey])
  }

  let candidates = resolveCandidates()

  if (candidates.length === 0) {
    // 与旧实现一致：无可用私钥按 rsa 阶段失败（不返回 null）。
    throw new ResponseDecryptError('rsa')
  }

  const first = await tryCandidates(encryptedBase64, candidates)
  if (first.ok) return first.value

  let finalStage: ResponseDecryptStage = first.failure?.stage ?? 'rsa'

  // 双读都失败：老标签可能还拿着迁移前的内存状态；读一次持久槽位再试（不加网络请求）。
  if (!override && typeof appStoreSecurity.refreshDeviceRsaKeyPairFromStorage === 'function') {
    try {
      await appStoreSecurity.refreshDeviceRsaKeyPairFromStorage()
    } catch {
      // 读 IDB 失败不覆盖原始解密错误。
    }
    const refreshed = resolveCandidates()
    if (!sameCandidates(candidates, refreshed)) {
      candidates = refreshed
      if (candidates.length === 0) throw new ResponseDecryptError(finalStage)
      const second = await tryCandidates(encryptedBase64, candidates)
      if (second.ok) return second.value
      if (second.failure && STAGE_RANK[second.failure.stage] > STAGE_RANK[finalStage]) {
        finalStage = second.failure.stage
      }
    }
  }

  throw new ResponseDecryptError(finalStage)
}
