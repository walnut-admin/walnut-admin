import type { SystemUserDeviceListItem } from '@walnut/api-types'
import type { BaseListResponse } from '@walnut/contract'
import type { IRequestPayload } from '../request'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description list user's devices
 */
export function listUserDevicesAPI() {
  return getAppAxios().get<BaseListResponse<SystemUserDeviceListItem>>({
    url: SystemEndpointRoutes.USER_DEVICE_LIST,
  })
}

/**
 * @description update user device name
 */
export function updateUserDeviceNameAPI(data: IRequestPayload.System.UserDevice.UpdateName) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_UPDATE_NAME}/${data.deviceId}`,
    data: {
      deviceName: data.deviceName,
    },
  })
}

/**
 * @description force quit user device
 */
export function forceQuitUserDeviceAPI(data: IRequestPayload.System.UserDevice.ForceQuit) {
  return getAppAxios().delete<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_FORCE_QUIT}/${data.deviceId}`,
  })
}

/**
 * @description lock user device
 */
export function lockUserDeviceAPI(data: IRequestPayload.System.UserDevice.Lock) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_LOCK}/${data.deviceId}`,
  })
}

/**
 * @description unlock user device
 *
 * security 模式必须带 `lockPwdHash`；与 `lock/unlock` 同一套请求信封（Q10），
 * 服务端 `@WalnutAdminDecoratorDecryptRequest(['lockPwdHash'])` 负责还原。
 */
export function unlockUserDeviceAPI(data: IRequestPayload.System.UserDevice.Unlock) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_UNLOCK}/${data.deviceId}`,
    data: data.lockPwdHash ? { lockPwdHash: data.lockPwdHash } : {},
    _autoEncryptRequestData: ['lockPwdHash'],
  })
}
