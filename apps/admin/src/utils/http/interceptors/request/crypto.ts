import { encryptRequestField } from '@walnut/crypto-sdk'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

/**
 * admin 请求字段加密 adapter（v1 wire 不变）：store 取服务端 RSA 公钥 →
 * `@walnut/crypto-sdk` 的 `encryptRequestField`（一次性 AES-256-GCM key +
 * RSA-OAEP-SHA256 包裹 + `base64(JSON{enc,key,iv,ct,tag})`）。
 * 加密仍在签名之前；重试 / 40011 策略仍归 request 层。
 */
export async function encryptRequestValue(value: string) {
  const appStoreSecurity = useAppStoreSecurity()
  const serverRsaPubKey = await appStoreSecurity.getServerRsaPubKey()
  return encryptRequestField(value, serverRsaPubKey)
}
