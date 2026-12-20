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
  /**
   * 请求签名协议版本头：显式 `2`（v2 回退版）或 `3`（v3 / v3-pre）。
   * 缺失 / 未知版本、与 `X-Sign` 信封形态不一致（如 `2` + 裸 hex / `v2.` 信封）一律 40112；
   * v1 已删除，不存在缺省回退。必须进 CORS allowHeader（由 `Object.values(RequestHeaders)` 自动派生）。
   */
  SIGN_VERSION: 'X-Sign-Version',
  /**
   * 响应签 v3 协商头（accept）：`3` = 客户端接受 `X-Response-Sign: v3.<e-epoch>.<hmac>`
   * （`resp-v3`，raw 额外绑定 method + 归一化业务路径）。缺省 = 旧端，服务端保持 v2 行为；
   * 只有 accept-v3 且服务端 Policy Center `auth.response-sign.runtime` 允许时才发 v3。
   * CORS allowHeader 自动派生。
   */
  RESPONSE_SIGN_VERSION: 'X-Response-Sign-Version',
  /**
   * 一次性高风险操作票（绑定 `method/path/bodyHash/ticketId`；v2 canonical 的 ticketId 字段
   * 取本头原值，缺席为空串）。CORS allowHeader 自动派生。
   */
  SIGN_TICKET: 'X-Sign-Ticket',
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
