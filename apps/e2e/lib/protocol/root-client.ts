import type { ClientType } from './contract.ts'
import { readCredentials } from '../../scripts/env.ts'
/**
 * 已登录 root 协议客户端（模块 spec / auth 矩阵 / risk 用例共用）。
 *
 * 为什么单独成文件：`uniqueLocalIp()` + `trackDevice()` + OPAQUE 登录 + TOTP 设备验证是
 * 每个用例的**固定四步**，复制到各个 spec 里只要漏一步就会「第 5 台设备撞 42900」或
 * 「断言失败后设备没人清」。risk-support 与 system spec 都从这里取。
 *
 * `realIp` 每个客户端独立（不变量 4：device/initial 是 4 次 / 60 秒 per realIp）。
 */
import { trackDevice, uniqueLocalIp } from '../device-fixtures.ts'
import { WalnutProtocolClient } from './client.ts'

export type RootClientType = (typeof ClientType)[keyof typeof ClientType]

/**
 * `clientType` 缺省 admin-web；U11/U18 需与 admin-web 浏览器设备并存时传 admin-desktop：
 * 1e093606 起默认 `onNewLogin=replace(same_client)` 会替换同端旧会话（旧 AT 40101）。
 * 走真实协议已支持的端声明（不同 clientType 共用同一套签名 / CAP / MFA 守卫），不改服务端策略。
 */
export async function rootClient(
  options: { clientType?: RootClientType } = {},
): Promise<WalnutProtocolClient> {
  const credentials = readCredentials()
  const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await client.bootstrap()
  trackDevice(client.deviceId)
  await client.login(
    credentials.userName,
    credentials.password,
    options.clientType === undefined ? {} : { clientType: options.clientType },
  )
  await client.verifyTotpForDevice(credentials.totpSecret)
  return client
}
