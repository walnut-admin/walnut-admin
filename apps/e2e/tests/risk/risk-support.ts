/**
 * risk 矩阵（U11–U16）的共用前置：已登录 root 协议客户端、设备行 uuid。
 *
 * 为什么单独成文件而不是塞进某个 spec：U11（黑名单）与 U13–U15（CAP / trust）都要 root
 * 权限与设备行，复制三份 rootClient 会让「每台设备一个 uniqueLocalIp + trackDevice」这条
 * 不变量在某个副本里悄悄漏掉。文件名不匹配 `risk/*.spec.ts`，Playwright 不会把它当用例收走。
 *
 * 风控因子等 server-only 值已集中到 `lib/server-consts.ts`（C8），本文件不再持有字面量。
 */
import { findDeviceRow, withPg } from '../../lib/pg.ts'

// rootClient 已上移到 lib/protocol/root-client.ts（模块 spec / auth 矩阵也用它）；
// 这里保留 re-export，既有 `./risk-support.ts` 的调用点零改动。
export { rootClient } from '../../lib/protocol/root-client.ts'

/** `sys_device.id`（uuid）—— admin 的 ban/lock 端点按 uuid 定位 */
export async function deviceRowUuid(deviceId: string): Promise<string> {
  return withPg(async (pg) => {
    const row = await findDeviceRow(pg, deviceId)
    if (row === null) {
      throw new Error(`[e2e] sys_device 没有 ${deviceId} 的行`)
    }
    return row.id
  })
}
