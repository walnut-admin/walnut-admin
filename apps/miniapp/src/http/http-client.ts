import type { ErrorKind, RetryKind } from '@walnut/request/types'
import { BusinessRequestError } from '@walnut/request/errors'
import { parseResponseEnvelope } from '@walnut/utils/http-envelope'

/**
 * 小程序 HTTP 接缝的**纯逻辑**部分（起传输由 `@walnut/http` 承担，ADR 0041）。
 *
 * 与传输无关、因此留在这里的只有两件：
 *   · `MiniAppHttpError` —— 带后端业务码的错误类型，页面可据 `code` 做分支；
 *   · `HttpClient` —— API 模块消费的**结构接口**（get / post / put / delete），与
 *     `@walnut/client` 的 `BaseAPIHttpClient` 同形，但刻意不 import 它（那是 platform-web 包）。
 *
 * 信封判据（20000 / 非 2xx / 字符串体兜底）住在 `@walnut/utils/http-envelope`（platform-any），
 */

/** 与 mobile-app 的 FetchHttpError 同族：带后端业务码，页面可据 code 做分支。 */
export interface MiniAppHttpErrorInit {
  /** 服务端原始 `msg`（wire）；缺省同 `message`。 */
  msg?: string
  kind?: ErrorKind
  meta?: Record<string, unknown>
  requestId?: string
  status?: number
  method?: string
  path?: string
  retryExhausted?: RetryKind
  sessionEnded?: boolean
  cause?: unknown
}

/**
 * 小程序错误形状：仍是页面可 `instanceof MiniAppHttpError` 的 `code / message` 类型，但继承业务层
 * 唯一错误 `BusinessRequestError`（miniapp 接入 `@walnut/request` 后）。
 *
 * 为什么继承而不是另起炉灶：`@walnut/request` 的刷新失败矩阵 / 签名自愈会检查嵌套错误的
 * `isBusinessRequestError` + `sessionEnded`（嵌套层已清态就不再二次清态）。若这里丢掉这些字段，
 * 刷新失败会被「保留会话」分支误判；`sessionEnded` / `meta` / `kind` 必须原样过桥。
 */
export class MiniAppHttpError extends BusinessRequestError {
  // 不用构造函数参数属性：ts.json 的 `erasableSyntaxOnly` 禁止它（Node 类型剥离只支持
  // 可擦除语法，本 app 的 tsconfig 起步于 ts.json）。
  constructor(code: number, message: string, init: MiniAppHttpErrorInit = {}) {
    super({
      code,
      msg: init.msg ?? message,
      message,
      kind: init.kind ?? 'business',
      ...(init.meta === undefined ? {} : { meta: init.meta }),
      ...(init.requestId === undefined ? {} : { requestId: init.requestId }),
      ...(init.status === undefined ? {} : { status: init.status }),
      ...(init.method === undefined ? {} : { method: init.method }),
      ...(init.path === undefined ? {} : { path: init.path }),
      ...(init.retryExhausted === undefined ? {} : { retryExhausted: init.retryExhausted }),
      ...(init.sessionEnded === undefined ? {} : { sessionEnded: init.sessionEnded }),
      ...(init.cause === undefined ? {} : { cause: init.cause }),
    })
    this.name = 'MiniAppHttpError'
  }
}

/**
 * 服务端拒绝了当前端的签名通道（`POST /security/sign/miniapp/key` → 40122）。
 * 会话本身仍有效，**不能**按终态清 AT/RT/signKey；上层展示「签名通道未就绪」即可。
 */
export class MiniAppSignChannelUnavailableError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'MiniAppSignChannelUnavailableError'
    this.code = code
  }
}

/** `post` 的显式请求头：目前只有 signout 快照凭据使用（本地清态后仍要回传 RT/AT）。 */
export interface MiniAppHttpRequestHeaders {
  [header: string]: string
}

export interface HttpClient {
  get: <T = unknown>(config: { url: string }) => Promise<T>
  post: <T = unknown>(config: {
    url: string
    data?: unknown
    headers?: MiniAppHttpRequestHeaders
  }) => Promise<T>
  put: <T = unknown>(config: { url: string; data?: unknown }) => Promise<T>
  delete: <T = unknown>(config: { url: string }) => Promise<T>
}

/**
 * 统一信封解包：非 2xx 或业务码非 `SUCCESS` 时抛 `MiniAppHttpError`。
 *
 * 判据与兜底（字符串体解析、`HTTP <status>` 文案）在 `@walnut/utils/http-envelope`；
 * 这里只做「失败结果 → 本端错误类型」的映射，页面仍按 `code` 分支。
 */
export function unwrapEnvelope<T>(statusCode: number, data: unknown): T {
  const result = parseResponseEnvelope<T>(statusCode, data)

  if (!result.ok) {
    throw new MiniAppHttpError(result.code, result.message)
  }

  return result.data
}
