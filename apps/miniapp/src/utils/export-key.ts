import { EXPORT_KEY_BYTES, generateExportKey } from '@walnut/crypto-sdk'
import { getWxRandomSource } from './wx-random-pool'

/**
 * 小程序端「客户端加密根 `exportKey`」的唯一内存态（64B base64url / 86 字符）。
 *
 * 来源（登录完成时确定；同字段同语义，消费端不分支）：
 * - OPAQUE：复用客户端 `finishOpaqueLogin().exportKey`（client-only、账号 + 口令稳定；不经服务端）；
 * - 其他登录方式（OTP / 微信）：登录成功后本地 CSPRNG 生成（`createLocalExportKey`；不发送服务端）。
 * 只存内存（不写 storage / 日志），会话边界由 `authTokenStore.clear()` 清空；refresh / rotate 保留。
 * 不会作为持久本地存储 KEK 根自动接入 keyring（非 OPAQUE 每次登录随机；KEK 方案待后续拍板）。
 * 不 import `@/api/auth-token` / `storage-crypto`（避免循环）。LINK: apps/docs/src/zh-CN/content/roadmap/auth.md
 */

let exportKey = ''

/** 登录完成：写入客户端加密根（86 字符 base64url）；空值等价于清除。 */
export function setExportKey(value: string): void {
  exportKey = typeof value === 'string' ? value : ''
}

/** 当前会话的客户端加密根；未登录 / 已清理时为空串。 */
export function getExportKey(): string {
  return exportKey
}

/** 会话边界：清空当前 exportKey。 */
export function clearExportKey(): void {
  exportKey = ''
}

/** 测试用：清空模块态（生产代码走 `clearExportKey`）。 */
export function resetExportKeyForTests(): void {
  clearExportKey()
}

/**
 * 非 OPAQUE 登录成功后本地生成 `exportKey`（64B CSPRNG → base64url 86 字符）。
 * 优先使用 miniapp 的 `wx.getRandomValues` 随机池（CSPRNG；与 OPAQUE 同一来源）；不可用时回落
 * `globalThis.crypto.getRandomValues`；都不可用则抛错（fail-closed，绝不使用 `Math.random`）。
 */
export async function createLocalExportKey(): Promise<string> {
  try {
    const source = getWxRandomSource()
    await source.ensureCapacity(EXPORT_KEY_BYTES)
    return generateExportKey((length) => {
      const bytes = new Uint8Array(length)
      source.fillRandom(bytes)
      return bytes
    })
  } catch (error) {
    try {
      return generateExportKey()
    } catch {
      throw error
    }
  }
}
