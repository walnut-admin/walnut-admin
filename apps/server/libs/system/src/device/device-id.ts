import type { IWalnutAdminClientType } from '@walnut/contract'
import { randomBytes } from 'node:crypto'
import { isValidDeviceId, WALNUT_DEVICE_ID_PREFIX } from '@walnut-server/const/app/device'
import { DefaultClientType, isBrowserClientType } from '@walnut/contract'

/**
 * 设备身份的签发（B5）。
 * 形态判据 `isValidDeviceId` / 前缀常量在 `@walnut-server/const/app/device` —— 那是“一处判据”的中立落点（pipes 也要用，而 pipes 不能反过来依赖 libs/system）。本文件只留**签发**与再导出，保持 `@walnut-server/system` 的既有 import 面不变。
 * 为什么不再由指纹派生：改造前 `device_id = HMAC_SHA256(浏览器指纹, 服务端的一把历史盐)`，即「客户端自报值的确定性函数」—— 谁拿到别人的指纹，就能铸出别人的设备身份。
 * 现在改成**服务端随机签发**，指纹降级为风控特征（不参与身份派生）。那把盐只被当单向 HMAC 盐用过（从没加密过任何数据），它的 env 也已在退役。
 */

export { isValidDeviceId, WALNUT_DEVICE_ID_PREFIX } from '@walnut-server/const/app/device'

/**
 * `POST /system/device/initial` 的设备 id 判据结果。
 * `reuseExistingRow=true` 时调用方只能回显既有设备（+ 本次 IP 定位），**不得** upsert —
 * 见 {@link resolveDeviceInitialIdentity}。
 */
export interface IDeviceInitialIdentity {
  /** 可复用的设备 id；缺省 = 调用方需要调用 generateDeviceId 新签 */
  reuseDeviceId?: string
  /** true = 只复用既有行（不覆盖）；false = 走既有 upsert 语义 */
  reuseExistingRow: boolean
}

/**
 * device initial 的设备 id 判据（纯函数，不签发）。
 * 签名 cookie 优先；非浏览器端在无 cookie 时接受 `x-device-id`，但只复用**库内已存在**
 * 的合法 id，并标记 `reuseExistingRow`（只回显、不覆盖行）。其余一律不复用。
 * 不在这里调 `generateDeviceId`：签发点唯一由 `device-issuance.drift.spec.ts` 守。
 */
export function resolveDeviceInitialIdentity(input: {
  declaredClientType: IWalnutAdminClientType | undefined
  cookieDeviceId: string | undefined
  headerDeviceId: string | undefined
  headerDeviceExists: boolean
}): IDeviceInitialIdentity {
  if (isValidDeviceId(input.cookieDeviceId)) {
    return { reuseDeviceId: input.cookieDeviceId, reuseExistingRow: false }
  }

  const clientType = input.declaredClientType ?? DefaultClientType

  if (
    !isBrowserClientType(clientType) &&
    isValidDeviceId(input.headerDeviceId) &&
    input.headerDeviceExists
  ) {
    return { reuseDeviceId: input.headerDeviceId, reuseExistingRow: true }
  }

  return { reuseExistingRow: false }
}

/**
 * 签发一个新的设备 id。生产调用点**只有 1 处**：`device.service.ts` 的 initial（匿名 `POST /system/device/initial`）。
 * 登录**不**签发 —— 登录复用 initial 解析出的设备 id（`resolveDeviceInitialIdentity`）。
 * 其余命中全是单测 / 集成夹具（`device-id.spec.ts`、`device.*.pg.int-spec.ts`），不是签发路径。
 * 为什么只有一处更安全：签发点越少，「谁能决定一个设备身份」这个面就越小 —— 一处就等于「请求带不带合法 cookie」，没有第二条腿要单独审计。B5 之前恰好相反：身份是客户端自报指纹的确定性函数，签发权实际在客户端（知道指纹就能铸出同一身份）。「1 处」这件事由 `device-issuance.drift.spec.ts` 机械守（数调用点，不靠这段注释自觉）。
 */
export function generateDeviceId(): string {
  return `${WALNUT_DEVICE_ID_PREFIX}${randomBytes(16).toString('hex')}`
}
