import type {
  SystemUserDeviceListItem,
  SystemUserDeviceUpdateNameRequest,
  SystemUserLockUnLockRequest,
} from '@walnut/api-types'
import type { BaseListResponse } from '@walnut/contract'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/*
 * `deviceId` 是**路径参数**（server `user_device.controller.ts` 的 `@Param('deviceId')`），
 * 因此签名显式前置 `deviceId`，body 用生成 DTO —— body 里不再混路径字段。
 */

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
export function updateUserDeviceNameAPI(deviceId: string, data: SystemUserDeviceUpdateNameRequest) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_UPDATE_NAME}/${deviceId}`,
    data,
  })
}

/**
 * @description force quit user device
 */
export function forceQuitUserDeviceAPI(deviceId: string) {
  return getAppAxios().delete<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_FORCE_QUIT}/${deviceId}`,
  })
}

/**
 * @description lock user device
 */
export function lockUserDeviceAPI(deviceId: string) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_LOCK}/${deviceId}`,
  })
}

/**
 * @description unlock user device
 *
 * security 模式必须带 `lockPwdHash`；与 `lock/unlock` 同一套请求信封（Q10），
 * 服务端 `@WalnutAdminDecoratorDecryptRequest(['lockPwdHash'])` 负责还原。
 */
export function unlockUserDeviceAPI(deviceId: string, data: SystemUserLockUnLockRequest) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_DEVICE_UNLOCK}/${deviceId}`,
    // 与 `unlockAPI`（user_lock.ts）同款：缺省密码时不带该键（拦截器对空串也不加密，
    // 这里保持 body 形状与旧实现一致）
    data: data.lockPwdHash ? { lockPwdHash: data.lockPwdHash } : {},
    _autoEncryptRequestData: ['lockPwdHash'],
  })
}
