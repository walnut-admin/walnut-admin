import type { SystemDeviceInitialResponse } from '@walnut/api-types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { getDeviceId, setDeviceId } from './auth-token'

/**
 * 设备登记（非浏览器端 deviceId 通道）：服务端只在 `POST /system/device/initial`
 * 签发 deviceId（匿名且 Sign/JWT/Device/CAP free）。小程序没有 cookie jar，必须把响应体
 * 的 deviceId 落 storage，之后所有业务请求通过 `x-device-id` 回传。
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

/** 模块级单飞：两个并发登录入口只发一次 `POST /system/device/initial`。 */
let pendingRegistration: Promise<string> | null = null

/**
 * 保证本机已登记：有 deviceId 直接复用（跨会话 / 冷启动都只登记一次），否则调用
 * `initial` 并把签发值落 storage。并发调用共享同一在途 Promise（失败后清空，下次可重试）。
 * 登录前调用，保证 AT/RT 签发时设备身份已就绪。
 */
export async function ensureDeviceRegistered(
  port: DeviceRegistrationPort = { initial: initialDeviceAPI },
): Promise<string> {
  const existing = getDeviceId()
  if (existing) return existing

  if (pendingRegistration !== null) return pendingRegistration

  pendingRegistration = (async () => {
    const res = await port.initial()
    const deviceId = typeof res?.deviceId === 'string' ? res.deviceId : ''
    if (!deviceId) {
      throw new Error('[miniapp] device registration returned no deviceId')
    }

    // 登记在途期间若已被其他路径写入（跨 chunk / 手动恢复），优先保留已落盘值
    const raced = getDeviceId()
    if (raced) return raced

    setDeviceId(deviceId)
    return deviceId
  })().finally(() => {
    pendingRegistration = null
  })

  return pendingRegistration
}
