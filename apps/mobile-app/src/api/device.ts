import type { components } from '@walnut/api-types'
import type { MobileHttpClient } from '@/http/fetch-client'
import type { SessionStore } from '@/session/session'
import { SystemEndpointRoutes } from '@walnut/contract'

/**
 * 设备登记（非浏览器端 deviceId 通道）。
 *
 * POST /system/device/initial 匿名签发 d1_...；原生端无 cookie jar，落本地后所有请求带
 * x-device-id。跨会话 / 冷启动只登记一次。CAP/Sign 预认证由服务端按「声明 native +
 * device verified」走原生策略，本端不实现 CAP 求解。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §5.1
 */

type DeviceInitialRequest = components['schemas']['SysDeviceDTOInitialRequest']
type DeviceInitialResponse = components['schemas']['SysDeviceDTOInitialResponse']

export interface DeviceViewport {
  width: number
  height: number
  screenWidth: number
  screenHeight: number
  pixelRatio: number
}

export function readWindowViewport(): DeviceViewport {
  const runtime = globalThis as {
    innerWidth?: number
    innerHeight?: number
    devicePixelRatio?: number
    screen?: { width?: number; height?: number }
  }

  const width = runtime.innerWidth ?? 0
  const height = runtime.innerHeight ?? 0

  return {
    width,
    height,
    screenWidth: runtime.screen?.width ?? width,
    screenHeight: runtime.screen?.height ?? height,
    pixelRatio: runtime.devicePixelRatio ?? 1,
  }
}

/**
 * `initial` 的请求体（与 admin / miniapp 同形）。服务端 DTO 要求 `sr` / `vp` /
 * `deviceInfo` / `hardwareInfo`：只发 `{ private: false }` 会在第一步 40099。
 * `deviceInfo` / `hardwareInfo` 传空对象（UA 由服务端从请求头解析）。
 */
export function buildDeviceInitialPayload(viewport: DeviceViewport): DeviceInitialRequest {
  return {
    sr: { height: viewport.screenHeight, width: viewport.screenWidth },
    vp: { height: viewport.height, width: viewport.width },
    deviceInfo: {},
    hardwareInfo: {},
    private: false,
  }
}

export interface DeviceRegistrationPort {
  initial: (payload: DeviceInitialRequest) => Promise<Pick<DeviceInitialResponse, 'deviceId'>>
}

export interface DeviceApi {
  /** 保证本机已登记并返回 deviceId；已有合法值时不再发请求。 */
  ensureRegistered: () => Promise<string>
}

export function createDeviceApi(deps: {
  client: Pick<MobileHttpClient, 'post'>
  store: SessionStore
  readViewport?: () => DeviceViewport
  port?: DeviceRegistrationPort
}): DeviceApi {
  const readViewport = deps.readViewport ?? readWindowViewport
  const port: DeviceRegistrationPort = deps.port ?? {
    initial: (payload) =>
      deps.client.post<DeviceInitialResponse>({
        url: SystemEndpointRoutes.DEVICE_INITIAL,
        data: payload,
      }),
  }

  return {
    async ensureRegistered(): Promise<string> {
      const existing = deps.store.getDeviceId()
      if (existing.startsWith('d1_') && existing.length > 3) {
        return existing
      }

      const response = await port.initial(buildDeviceInitialPayload(readViewport()))
      const deviceId = typeof response?.deviceId === 'string' ? response.deviceId : ''

      if (!deviceId.startsWith('d1_')) {
        throw new Error('[mobile-app] device registration returned no valid deviceId')
      }

      deps.store.setDeviceId(deviceId)
      return deviceId
    },
  }
}
