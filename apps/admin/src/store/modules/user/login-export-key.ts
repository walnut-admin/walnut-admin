import { generateExportKey } from '@walnut/crypto-sdk'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

/**
 * 登录完成后的客户端加密根 `exportKey`（64B base64url；与签名 `sessionKey` 分离）：
 * - OPAQUE：调用方传 `finishOpaqueLogin().exportKey`（client-only）→ 原样使用；
 * - 其他登录方式（未传）：本地 CSPRNG 生成（不发送服务端、不落盘）。
 * 只在登录（拿到新 sessionKey）时调用；refresh / MFA rotate 保留当前值，不重新生成。
 */
export function resolveLoginExportKey(clientExportKey?: string): string {
  return typeof clientExportKey === 'string' && clientExportKey !== ''
    ? clientExportKey
    : generateExportKey()
}

/**
 * 登录完成时把 `exportKey` 写入 admin 内存态（`app-security`；不写 storage / 日志）。
 * `sessionKeyIssued=false`（MFA / 过期刷新等 rotate）不重写 → 保留当前值；登出 / 清会话另由
 * `auth-client.clearSession` 清空。
 */
export function commitAdminLoginExportKey(
  sessionKeyIssued: boolean,
  clientExportKey?: string,
): void {
  if (!sessionKeyIssued) return
  useAppStoreSecurity().setExportKey(resolveLoginExportKey(clientExportKey))
}
