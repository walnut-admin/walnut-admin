import type { CryptoError } from '@walnut/crypto-sdk'
import type { ResponseDecryptStage } from './crypto-error'
import { decryptResponseField, isCryptoError } from '@walnut/crypto-sdk'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { ResponseDecryptError } from './crypto-error'

export { isResponseDecryptError, ResponseDecryptError } from './crypto-error'
export type { ResponseDecryptStage } from './crypto-error'

const STAGE_RANK: Record<ResponseDecryptStage, number> = { parse: 1, rsa: 2, aes: 3 }

type SecurityStoreWithRsaKey = ReturnType<typeof useAppStoreSecurity> & {
  getClientResponsePrivateKey?: CryptoKey | null
  refreshDeviceRsaKeyPairFromStorage?: () => Promise<unknown>
}

function toResponseStage(error: CryptoError): ResponseDecryptStage {
  if (error.stage === 'parse' || error.stage === 'rsa' || error.stage === 'aes') {
    return error.stage
  }
  return 'parse'
}

interface DecryptFailure {
  stage: ResponseDecryptStage
}

/**
 * 只用 v2 槽位的 non-extractable `CryptoKey` 解密；不再接受 PEM 字符串 / 双读兜底。
 * v1 响应信封没有 kid，无法从 wire 判断服务端用哪把公钥加密——所以「读时 refresh + 换 key
 * 后重试一次」仍保留，用于多标签新建 / 重建密钥后的收敛。
 */
async function tryDecrypt(
  encryptedBase64: string,
  key: CryptoKey,
): Promise<{ ok: true; value: string } | { ok: false; failure: DecryptFailure }> {
  try {
    return { ok: true, value: await decryptResponseField(encryptedBase64, key) }
  } catch (error) {
    return {
      ok: false,
      failure: { stage: isCryptoError(error) ? toResponseStage(error) : 'parse' },
    }
  }
}

async function resolvePrivateKey(
  appStoreSecurity: SecurityStoreWithRsaKey,
  refresh: boolean,
): Promise<CryptoKey | null> {
  if (refresh && typeof appStoreSecurity.refreshDeviceRsaKeyPairFromStorage === 'function') {
    try {
      await appStoreSecurity.refreshDeviceRsaKeyPairFromStorage()
    } catch {
      // 读 IDB 失败不覆盖原始解密错误；继续用当前内存里的 key。
    }
  }
  return appStoreSecurity.getClientResponsePrivateKey ?? null
}

/**
 * 解密响应受保护字段；失败一律抛 `ResponseDecryptError`（fail-closed）。
 * 唯一候选是设备 RSA v2 槽位的 `CryptoKey`（`extractable:false`）。首轮失败时读一次 IDB
 * 新槽位（另一标签可能已生成新 key），key 变化才重试一轮；不改 40011/40012 自愈。
 */
export async function decryptResponseValue(encryptedBase64: string): Promise<string> {
  const appStoreSecurity = useAppStoreSecurity() as SecurityStoreWithRsaKey

  let key = await resolvePrivateKey(appStoreSecurity, false)
  if (!key) {
    // 启动时 IDB 读失败 / 另一标签刚建好 key：读一次持久槽位再判无 key。
    key = await resolvePrivateKey(appStoreSecurity, true)
  }
  if (!key) {
    // 无可用 non-extractable 私钥按 rsa 阶段失败（不返回 null，也不退回任何字符串私钥）。
    throw new ResponseDecryptError('rsa')
  }

  const first = await tryDecrypt(encryptedBase64, key)
  if (first.ok) return first.value

  let finalStage = first.failure.stage

  // 首轮失败：读一次持久槽位（多标签读时收敛），只有换到不同的 CryptoKey 才重试。
  const refreshed = await resolvePrivateKey(appStoreSecurity, true)
  if (refreshed && refreshed !== key) {
    const second = await tryDecrypt(encryptedBase64, refreshed)
    if (second.ok) return second.value
    if (STAGE_RANK[second.failure.stage] > STAGE_RANK[finalStage]) {
      finalStage = second.failure.stage
    }
  }

  throw new ResponseDecryptError(finalStage)
}
