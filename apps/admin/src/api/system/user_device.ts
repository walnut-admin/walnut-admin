import type {
  ApiPath,
  SystemUserDeviceListItem,
  SystemUserDeviceUpdateNameRequest,
  SystemUserLockUnLockRequest,
} from '@walnut/api-types'
import type { BaseListResponse } from '@walnut/contract'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from '../path'

/*
 * `deviceId` 是**路径参数**（server `user_device.controller.ts` 的 `@Param('deviceId')`），
 * 因此签名显式前置 `deviceId`，body 用生成 DTO —— body 里不再混路径字段。
 *
 * body 是**整包透传**（`data` 原样进请求体），依赖调用点传**对象字面量**：server 全局
 * ValidationPipe 开了 `forbidNonWhitelisted: true`，body 里多一个 DTO 白名单外的键就是
 * 40099。未来若把带额外运行时键的变量直接传进来，会在运行时变成 400 —— 那时请先在调用点
 * 显式挑出 DTO 字段，别放宽这里的签名。
 */

/**
 * @description list user's devices
 */
export function listUserDevicesAPI() {
  return getAppAxios().get<BaseListResponse<SystemUserDeviceListItem>>({
    url: SystemEndpointRoutes.USER_DEVICE_LIST satisfies ApiPath,
  })
}

/**
 * @description update user device name
 */
export function updateUserDeviceNameAPI(deviceId: string, data: SystemUserDeviceUpdateNameRequest) {
  return getAppAxios().put<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_DEVICE_UPDATE_NAME, deviceId),
    data,
  })
}

/**
 * @description force quit user device
 */
export function forceQuitUserDeviceAPI(deviceId: string) {
  return getAppAxios().delete<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_DEVICE_FORCE_QUIT, deviceId),
  })
}

/**
 * @description lock user device
 */
export function lockUserDeviceAPI(deviceId: string) {
  return getAppAxios().put<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_DEVICE_LOCK, deviceId),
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
    url: appendRoute(SystemEndpointRoutes.USER_DEVICE_UNLOCK, deviceId),
    // 与 `unlockAPI`（user_lock.ts）同款：缺省密码时不带该键（拦截器对空串也不加密，
    // 这里保持 body 形状与旧实现一致）
    data: data.lockPwdHash ? { lockPwdHash: data.lockPwdHash } : {},
    _autoEncryptRequestData: ['lockPwdHash'],
  })
}
