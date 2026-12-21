/**
 * 会话 P-256 密钥（`/auth/session-key/*`）生命周期词表契约。
 *
 * 路由见 `AuthRoutes.SESSION_KEY*`；已登记 key 随 `AuthSession.sessionKeys` 存放，不建独立表。
 * 请求 / 响应 DTO 的最终形状以服务端 controller + `openapi.json` / `@walnut/api-types` 为准；
 * 本模块只上收跨端共享的受控枚举（challenge purpose / key 状态 / challenge id 前缀）。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

import type { ValueOf } from 'easy-fns-ts'

/** `POST /auth/session-key/challenge` 的 `purpose`（绑定进 PoP 原文，register 签名不能用于 rotate）。 */
export const WalnutAdminConstSessionKeyPurpose = {
  REGISTER: 'register',
  ROTATE: 'rotate',
} as const

export type IWalnutAdminConstSessionKeyPurpose = ValueOf<typeof WalnutAdminConstSessionKeyPurpose>

/** 服务端会话记录 `sessionKeys.state`：缺省 = none；active 可验签；revoked 只能重登。 */
export const WalnutAdminConstSessionKeyState = {
  NONE: 'none',
  ACTIVE: 'active',
  REVOKED: 'revoked',
} as const

export type IWalnutAdminConstSessionKeyState = ValueOf<typeof WalnutAdminConstSessionKeyState>

/** 单条 key 记录的状态：active 当前签名 key；retiring = 轮换宽限期内的旧 key。 */
export const WalnutAdminConstSessionKeyRecordState = {
  ACTIVE: 'active',
  RETIRING: 'retiring',
} as const

export type IWalnutAdminConstSessionKeyRecordState = ValueOf<
  typeof WalnutAdminConstSessionKeyRecordState
>

/** challengeId 的 wire 前缀：`sc_` + 16B CSPRNG → 32 位小写 hex（总长 35）。 */
export const SESSION_KEY_CHALLENGE_ID_PREFIX = 'sc_'
export const SESSION_KEY_CHALLENGE_ID_PATTERN = /^sc_[0-9a-f]{32}$/
/** challenge：32B CSPRNG → base64url 无 padding（43 字符）。 */
export const SESSION_KEY_CHALLENGE_PATTERN = /^[\w-]{43}$/
