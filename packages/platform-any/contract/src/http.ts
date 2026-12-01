/**
 * HTTP 协议常量 — shared between frontend and backend.
 * Header 命名统一 Pascal（如 X-Language），HTTP 方法全大写。
 */

import type { ValueOf } from 'easy-fns-ts'

export const RequestHeaders = {
  AUTHORIZATION: 'Authorization',

  USER_AGENT: 'user-agent',

  ID: 'X-Request-ID',
  IP: 'X-Request-IP',
  LANGUAGE: 'X-Language',
  RES_TIME: 'X-Response-Time',
  TIMEZONE: 'X-Timezone',
  VERSION: 'X-Version',
  REPO_VERSION: 'X-Repo-Version',
  FINGERPRINT: 'X-Fingerprint',
  SIGN: 'X-Sign',
  SERIAL: 'X-Serial',
  TIMESTAMP: 'X-Timestamp',
  NONCE: 'X-Nonce',
} as const

/**
 * 受支持的 HTTP 方法（C5 从 server `libs/const/src/app/methods.ts` 上收）：
 * 鉴权守卫的方法白名单 / 错误演练 DTO 的 `method` 字段同源消费。
 */
export const WalnutAdminConstAppHTTPMethods = {
  GET: 'GET',
  POST: 'POST',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
  OPTIONS: 'OPTIONS',
  HEAD: 'HEAD',
} as const

export type IWalnutAdminConstAppHTTPMethods = ValueOf<typeof WalnutAdminConstAppHTTPMethods>
