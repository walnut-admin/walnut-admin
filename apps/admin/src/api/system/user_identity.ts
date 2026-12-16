import type {
  MeSecurityTab1Status,
  SystemUserIdentityBindRequest,
  SystemUserIdentityCheckRequest,
  SystemUserIdentityPurpose,
  SystemUserIdentityStatusRequest,
  SystemUserIdentityType,
  SystemUserIdentityVerifyRequest,
} from '@walnut/api-types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from '../path'

/*
 * `type` / `purpose` 是**路径参数**（server `user_identity.controller.ts` 用
 * `@Param('type')` / `@Param('purpose')` 取值，body 只剩 DTO 字段）—— 因此这里的函数签名
 * 把路径参数显式前置、body 用生成 DTO，不再把路径字段混进请求体对象。
 *
 * body 是**整包透传**（`data` 原样进请求体），依赖调用点传**对象字面量**：server 全局
 * ValidationPipe 开了 `forbidNonWhitelisted: true`，body 里多一个 DTO 白名单外的键就是
 * 40099。未来若把带额外运行时键的变量（表单模型 / store 快照等）直接传进来，会在运行时
 * 变成 400 —— 那时请先在调用点显式挑出 DTO 字段，别放宽这里的签名。
 */

/**
 * @description get user center security tab 1 status
 */
export function getSecurityTab1StatusAPI2(purpose: SystemUserIdentityPurpose) {
  return getAppAxios().get<MeSecurityTab1Status>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_STATUS, purpose),
  })
}

/**
 * @description check user identity
 */
export function checkUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityCheckRequest,
) {
  return getAppAxios().post<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_CHECK, type, purpose),
    data,
  })
}

/**
 * @description bind user identity
 */
export function bindUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityBindRequest,
) {
  return getAppAxios().post<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_BIND, type, purpose),
    data,
  })
}

/**
 * @description unbind user identity
 */
export function unBindUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
) {
  return getAppAxios().delete<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_UNBIND, type, purpose),
  })
}

/**
  @description send code with otp
 */
export function sendCodeForVerifyAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
) {
  return getAppAxios().post<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_SEND_CODE, type, purpose),
  })
}

/**
 * @description update user identity status
 */
export function updateUserIdentityStatusAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityStatusRequest,
) {
  return getAppAxios().put<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_STATUS, type, purpose),
    data,
  })
}

/**
 * @description verify user identity
 */
export function verifyUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityVerifyRequest,
) {
  return getAppAxios().post<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_VERIFY, type, purpose),
    data,
  })
}

/** 当前用户已绑定的第三方 OAuth 身份行（providerId 仅脱敏形态，不回原文） */
export interface SystemUserIdentityOAuthItem {
  id: string
  provider: 'google-one-tap' | 'gitee' | 'github'
  providerIdMasked: string
  status: boolean
  createdAt: string
  updatedAt: string
}

export interface SystemUserIdentityOAuthList {
  data: SystemUserIdentityOAuthItem[]
  total: number
}

/**
 * 列出当前用户已绑定的第三方 OAuth 身份（双域自助；只回脱敏 providerId）。
 */
export function listUserOAuthIdentitiesAPI() {
  return getAppAxios().get<SystemUserIdentityOAuthList>({
    url: SystemEndpointRoutes.USER_IDENTITY_OAUTH_LIST,
  })
}

/**
 * 解绑当前用户的一个第三方 OAuth 身份（服务端 account_critical 敏感守卫）。
 */
export function unbindUserOAuthIdentityAPI(provider: SystemUserIdentityOAuthItem['provider']) {
  return getAppAxios().delete<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_IDENTITY_OAUTH_UNBIND, provider),
  })
}
