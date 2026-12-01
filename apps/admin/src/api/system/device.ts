import type {
  ApiPath,
  SystemDevice,
  SystemDeviceHistoryUser,
  SystemDeviceInitialResponse,
  SystemUser,
} from '@walnut/api-types'
import type { IRequestPayload } from '../request'
import {
  getCPUCoreCount,
  getGPUArchitecture,
  getIsInIncognitoMode,
  getMemoryGB,
} from '@walnut/client/browser/shared'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'
import { fillRoute } from '../path'

export const deviceAPI = new BaseAPI<SystemDevice>({
  baseAPI: SystemRoutes.DEVICE,
})

// 契约里 device 动作端点是 `{id}` 模板（id 是中间路径段，语法与 openapi paths 同源）；
// 消费面用 fillRoute 填值。
export function getDeviceCurrentActiveUserAPI(id: string) {
  return getAppAxios().get<SystemUser>({
    url: fillRoute(SystemEndpointRoutes.DEVICE_CURRENT_ACTIVE_USER, { id }),
  })
}

export function getDeviceHistoryUsersAPI(id: string) {
  return getAppAxios().get<SystemDeviceHistoryUser[]>({
    url: fillRoute(SystemEndpointRoutes.DEVICE_HISTORY_USERS, { id }),
  })
}

export function lockDeviceAPI(id: string) {
  return getAppAxios().patch<boolean>({
    url: fillRoute(SystemEndpointRoutes.DEVICE_LOCK, { id }),
  })
}

export function unlockDeviceAPI(id: string) {
  return getAppAxios().patch<boolean>({
    url: fillRoute(SystemEndpointRoutes.DEVICE_UNLOCK, { id }),
  })
}

export function banDeviceAPI(id: string) {
  return getAppAxios().patch<boolean>({
    url: fillRoute(SystemEndpointRoutes.DEVICE_BAN, { id }),
  })
}

export function unbanDeviceAPI(id: string) {
  return getAppAxios().patch<boolean>({
    url: fillRoute(SystemEndpointRoutes.DEVICE_UNBAN, { id }),
  })
}

/**
 * @description initial device
 */
export async function initialDeviceAPI() {
  const isPrivate = await getIsInIncognitoMode()

  return getAppAxios().post<SystemDeviceInitialResponse>({
    url: SystemEndpointRoutes.DEVICE_INITIAL satisfies ApiPath,
    data: {
      // 批次 11 / P4：不再发 `deviceName` —— B5 起设备名由服务端生成（`<类型>_<8hex>`），
      // 这里再发只会被 wire 白名单判成 40099。
      private: isPrivate,
      sr: {
        width: window.screen.width,
        height: window.screen.height,
      },
      vp: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      hardwareInfo: {
        cpuCores: getCPUCoreCount(),
        memory: getMemoryGB(),
        gpu: await getGPUArchitecture(),
      },
      deviceInfo: {
        // @ts-expect-error https://developer.mozilla.org/zh-CN/docs/Web/API/NetworkInformation/effectiveType
        netType: navigator.connection?.effectiveType,
        platform: navigator.platform,
        // 不发 `type`：服务端一定用 UA 算出的类型覆盖客户端传的值（device.service.ts:112-113、133-138），
        // 值域与「为什么在类型上是可选」的依据是 openapi.json 的 SharedUserAgentDTOPartial
        // （没有 required 数组，生成物按 --default-non-nullable=false 如实给出可选）。
      },
      // 这里必须是 `satisfies` 而不是 `as`：`as` 会短路整份请求面契约
      // （request.d.ts 的 Deivce.Initial，对齐 server 的 SysDeviceDTOInitialRequest），多带一个
      // `deviceName` 时 tsc 也照样零报错；`satisfies` 保留字段级 excess property 检查，
      // 前端再发 deviceName 立刻红，不必等服务端 whitelist 判 40099。
    } satisfies IRequestPayload.System.Deivce.Initial,
  })
}
