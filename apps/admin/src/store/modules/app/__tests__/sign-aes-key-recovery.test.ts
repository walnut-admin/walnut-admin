import { describe, expect, it, vi } from 'vitest'
import { ResponseDecryptError } from '@/utils/http/interceptors/response/crypto-error'
import { fetchSignAesKeyPayload } from '../sign-aes-key-recovery'

/**
 * `/security/sign/aes-key` 的解密失败恢复语义。
 *
 * 响应解密改为 fail-closed 抛 `ResponseDecryptError` 后，只有这个端点仍依赖
 * 「拿不到 aesKey」触发既有的 force 重新登记客户端 RSA 公钥自愈；所以取数 helper
 * 只把该受控错误折算成 null，其它错误必须原样抛出（不能被误当成密钥缺失）。
 */

const PAYLOAD = {
  aesKey: 'unit-test-sign-secret-value',
  hkdfInfo: 'unit-test-hkdf-info',
}

describe('fetchSignAesKeyPayload', () => {
  it('成功 ⇒ 原样返回 payload', async () => {
    const request = vi.fn(async () => PAYLOAD)

    await expect(fetchSignAesKeyPayload(request)).resolves.toBe(PAYLOAD)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('响应解密失败（ResponseDecryptError）⇒ null，交给 getSignAesKey 的自愈分支', async () => {
    const request = vi.fn(async () => {
      throw new ResponseDecryptError('rsa')
    })

    await expect(fetchSignAesKeyPayload(request)).resolves.toBeNull()
  })

  it('其它错误（网络 / 业务码 / 取消）⇒ 原样抛出，不被吞成 null', async () => {
    const networkError = new Error('Network Error')
    const request = vi.fn(async () => {
      throw networkError
    })

    await expect(fetchSignAesKeyPayload(request)).rejects.toBe(networkError)
  })

  it('仅按受控错误类型判定：同名 Error 不会被误判为解密失败', async () => {
    const lookalike = Object.assign(new Error('Failed to decrypt response value (rsa)'), {
      name: 'ResponseDecryptError',
    })
    const request = vi.fn(async () => {
      throw lookalike
    })

    await expect(fetchSignAesKeyPayload(request)).rejects.toBe(lookalike)
  })
})
