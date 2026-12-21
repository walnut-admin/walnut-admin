import type { SystemDeviceInitialResponse } from '@walnut/api-types'
import type { DeviceIdManager } from '@walnut/device-identity-sdk'
import { SystemEndpointRoutes } from '@walnut/contract'
import { createDeviceIdManager } from '@walnut/device-identity-sdk'
import { httpClient } from '@/http/axios-client'
import { clearDeviceId, getDeviceId, setDeviceId } from './auth-token'

/**
 * 设备登记（非浏览器端 deviceId 通道）：服务端只在 `POST /system/device/initial`
 * 签发 deviceId（匿名且 Sign/JWT/Device/CAP free）。小程序没有 cookie jar，必须把响应体
 * 的 deviceId 落 storage，之后所有业务请求通过 `x-device-id` 回传。
 *
 * Device ID 的状态机（形态判据 `d1_`+32hex / 并发单飞 / 非法旧值清除重注册 / 落盘）由
 * `@walnut/device-identity-sdk` 的 `createDeviceIdManager` 拥有；本文件只做 storage + HTTP 端口。
 */

/** 小程序的窗口尺寸；`wx.getWindowInfo` 不可用时回落 0（服务端只用于设备类型与记录）。 */
function readViewportSize(): { height: number; width: number } {
  try {
    const info = wx.getWindowInfo()
    return { height: info.windowHeight ?? 0, width: info.windowWidth ?? 0 }
  } catch {
    return { height: 0, width: 0 }
  }
}

/**
 * `initial` 的请求体（与 admin 同形）。服务端 DTO 要求 `sr` / `vp` / `deviceInfo` /
 * `hardwareInfo`：只发 `{ private: false }` 会在设备登记第一步就 40099，登录链根本走不到
 * OPAQUE。小程序没有浏览器 UA 对象，`deviceInfo` / `hardwareInfo` 传空对象
 * （UA 由服务端从请求头解析）。
 */
export function buildDeviceInitialPayload(viewport: { height: number; width: number }) {
  return {
    sr: { height: viewport.height, width: viewport.width },
    vp: { height: viewport.height, width: viewport.width },
    deviceInfo: {},
    hardwareInfo: {},
    private: false,
  }
}

export function initialDeviceAPI() {
  return httpClient.post<SystemDeviceInitialResponse>({
    url: SystemEndpointRoutes.DEVICE_INITIAL,
    data: buildDeviceInitialPayload(readViewportSize()),
  })
}

/** 设备登记端口（单测注入替身；运行期是 `initialDeviceAPI`）。 */
export interface DeviceRegistrationPort {
  initial: () => Promise<Pick<SystemDeviceInitialResponse, 'deviceId'>>
}

let activePort: DeviceRegistrationPort = { initial: initialDeviceAPI }
let manager: DeviceIdManager | null = null

function getManager(): DeviceIdManager {
  manager ??= createDeviceIdManager({
    deviceId: {
      read: () => getDeviceId() || null,
      write: (deviceId) => setDeviceId(deviceId),
      clear: () => clearDeviceId(),
      register: async () => {
        const res = await activePort.initial()
        return { deviceId: typeof res?.deviceId === 'string' ? res.deviceId : '' }
      },
    },
  })
  return manager
}

/**
 * 保证本机已登记：有合法 deviceId 直接复用（跨会话 / 冷启动都只登记一次），否则调用
 * `initial` 并把签发值落 storage（SDK 校验 `d1_`+32hex；非法 / 缺失回值不落盘、不空转）。
 * 并发调用共享同一在途 Promise（SDK 单飞；失败后可重试）。登录前调用，保证 AT/RT 签发时设备身份已就绪。
 */
export async function ensureDeviceRegistered(
  port: DeviceRegistrationPort = { initial: initialDeviceAPI },
): Promise<string> {
  activePort = port
  try {
    return await getManager().ensureDeviceId()
  } catch (error) {
    // 设备登记 HTTP 的业务错误（40135 / 42900 / 网络错误…）保持旧语义原样抛给调用方；
    // SDK 只负责形态 / 单飞 / 落盘，不把业务码改写成通用 device-registration-failed。
    if (error instanceof Error && 'cause' in error && error.cause !== undefined) {
      throw error.cause
    }
    throw error
  }
}

/** 测试用：丢弃 manager（下次重建；不清 storage）。 */
export function resetDeviceManagerForTests(): void {
  manager = null
  activePort = { initial: initialDeviceAPI }
}
