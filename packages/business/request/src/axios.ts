import type { Axios } from '@walnut/http/instance'
import type { AxiosTransformers } from '@walnut/http/types'
import type {
  AxiosError,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from 'axios'
import type { BusinessRuntime } from './runtime'
import type {
  BusinessRuntimeOptions,
  RequestDraft,
  RequestPolicy,
  RequestState,
  TransportResponse,
  WalnutRequestOptions,
} from './types'
import { isResponseSignRequired } from '@walnut/contract/response-sign'
import { Axios as WalnutAxios } from '@walnut/http/instance'
import { replayWithoutDedup } from '@walnut/http/replay'
import { BusinessRequestError, isBusinessRequestError, isCanceledError } from './errors'
import { cloneRequestState } from './request-state'
import {
  installAxiosRawBodyCapture,
  readAxiosRawBody,
  readHeaderValue,
  readSentResponseSignContext,
} from './response-sign'
import { createBusinessRuntime, splitUrl } from './runtime'

declare module 'axios' {
  // P 只用于「参数名与 axios 逐字一致」的声明合并，接口体里不需要引用它。
  // eslint-disable-next-line unused-imports/no-unused-vars
  interface AxiosRequestConfig<D = any, P = any> {
    /** `@walnut/request` 的请求元数据（与 `@walnut/http` 的 `_cache/_throttle/_autoEncrypt…` 并存）。 */
    _walnut?: WalnutRequestOptions
  }
}

export interface BusinessAxiosOptions extends BusinessRuntimeOptions {
  /** 必填：baseURL / timeout / adapter(composeAdapters) / paramsSerializer / withCredentials / `_cancelOnRouteChange`。 */
  originalConfig: AxiosRequestConfig
  /** 默认 true：所有 HTTP 状态交业务层（raw 端点用 request.policy.response='raw'）。 */
  acceptAllStatus?: boolean
}

interface LegacyRequestFlags {
  _carryToken?: boolean
  _duplicateAuthRetried?: boolean
  [key: string]: unknown
}

/**
 * 读取请求级策略：`_walnut.policy` 为主，兼容旧调用点 flag：
 * `_duplicateAuthRetried: true` → `heal.duplicateAuth=false`；`_carryToken: false` → 不发 Authorization。
 * 旧调用点与回滚路径无需改动；二期再迁到 `_walnut.policy`。
 */
function readConfigPolicy(config: AxiosRequestConfig): RequestPolicy {
  const base: RequestPolicy = { ...(config._walnut?.policy ?? {}) }
  const legacy = config as LegacyRequestFlags
  if (legacy._duplicateAuthRetried === true) {
    base.heal = { ...(base.heal ?? {}), duplicateAuth: false }
  }
  if (legacy._carryToken === false) base.auth = 'none'
  return base
}

function readHeaders(config: AxiosRequestConfig): Record<string, string> {
  const headers: Record<string, string> = {}
  const raw = config.headers as unknown as Record<string, unknown> | undefined
  if (!raw) return headers
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      headers[name] = String(value)
    }
  }
  return headers
}

function createDraft(config: AxiosRequestConfig, policy: RequestPolicy): RequestDraft {
  const url = config.url ?? ''
  const { path, query } = splitUrl(url)
  return {
    method: (config.method ?? 'get').toUpperCase(),
    url,
    path,
    ...(query === undefined ? {} : { query }),
    ...(config.params === undefined
      ? {}
      : { params: { ...(config.params as Record<string, unknown>) } }),
    ...(config.data === undefined ? {} : { data: config.data }),
    headers: readHeaders(config),
    policy,
    source: config,
  }
}

function applyDraft(config: InternalAxiosRequestConfig, draft: RequestDraft): void {
  // Sign v2：签名与发送必须是同一份 wire 字节 —— 请求层已归一 `wireBody` 时，
  // axios 发送它（axios 对 string data 原样发送），不再由 transformRequest 重新 JSON.stringify。
  // 未归一（未签名 / 无签名材料 / 旧路径）时保持原 data 对象，行为不变。
  if (draft.wireBody !== undefined) {
    config.data = draft.wireBody === null ? undefined : draft.wireBody
  } else {
    config.data = draft.data
  }
  config.params = draft.params
  const target = config.headers as unknown as Record<string, unknown> | undefined
  if (target) {
    for (const [name, value] of Object.entries(draft.headers)) target[name] = value
  } else {
    config.headers = draft.headers as unknown as InternalAxiosRequestConfig['headers']
  }
}

function errorContext(config: AxiosRequestConfig | undefined): {
  method?: string
  path?: string
  policy?: RequestPolicy
  state?: RequestState
  source?: unknown
} {
  if (!config) return {}
  return {
    method: (config.method ?? 'get').toUpperCase(),
    path: splitUrl(config.url ?? '').path,
    policy: readConfigPolicy(config),
    ...(config._walnut?.state ? { state: cloneRequestState(config._walnut.state) } : {}),
    source: config,
  }
}

function buildReplayConfig(
  config: InternalAxiosRequestConfig,
  kind: string,
  state: RequestState,
): AxiosRequestConfig {
  const policy = readConfigPolicy(config)
  // 40011 恢复后 state.encrypted=false 且 plainBody 已恢复：下一轮必须从**明文**重新加密
  // （修掉旧 rsaDecrypt.ts 改 res.config.data 但重放用克隆 config 的失效 bug）。
  const data =
    state.encrypted === false && state.plainBody !== undefined ? state.plainBody : config.data
  return {
    ...config,
    data,
    _walnut: {
      ...(config._walnut ?? {}),
      policy,
      state: { ...state, attempts: { ...state.attempts } },
    },
    _cache_force_update: true,
    _throttle: 0,
  }
}

function replay(client: Axios, config: AxiosRequestConfig, kind: string): Promise<unknown> {
  void kind
  return replayWithoutDedup(client, config)
}

/** 从 axios response/config 提取响应验签所需字段（原始文本 / 头 / 已发请求的 nonce+kid+v2）。 */
function readResponseSignTransport(
  res: AxiosResponse,
): Pick<
  TransportResponse,
  | 'rawBody'
  | 'responseSignHeader'
  | 'requestNonce'
  | 'requestKid'
  | 'requestSignV2'
  | 'requestSignV3'
  | 'requestSignFactor'
  | 'responseSignAcceptVersion'
> {
  const config = res.config as unknown as Record<string, unknown> | undefined
  const sent = readSentResponseSignContext(config?.headers)
  const rawBody = readAxiosRawBody(config)
  const responseSignHeader = readHeaderValue(res.headers, 'x-response-sign')
  return {
    ...(rawBody === undefined ? {} : { rawBody }),
    ...(responseSignHeader === undefined ? {} : { responseSignHeader }),
    ...(sent.requestNonce === undefined ? {} : { requestNonce: sent.requestNonce }),
    ...(sent.requestKid === undefined ? {} : { requestKid: sent.requestKid }),
    requestSignV2: sent.requestSignV2,
    ...(sent.requestSignV3 === undefined ? {} : { requestSignV3: sent.requestSignV3 }),
    requestSignFactor: sent.requestSignFactor,
    ...(sent.responseSignAcceptVersion === undefined
      ? {}
      : { responseSignAcceptVersion: sent.responseSignAcceptVersion }),
  }
}

/**
 * 创建业务 axios 客户端：返回 `@walnut/http` 的 `Axios` 实例（`AppAxios` 形状不变）。
 * 三拦截器由 runtime 驱动；重放走 `replayWithoutDedup`；默认 `validateStatus:()=>true`；
 * 响应入口克隆 state、重放构造新 config（不写 cache/throttle 共享 config）。
 */
export function createBusinessAxiosClient(options: BusinessAxiosOptions): Axios {
  const { originalConfig, acceptAllStatus = true, ...runtimeOptions } = options
  const runtime: BusinessRuntime = createBusinessRuntime(runtimeOptions)

  let client: Axios | undefined

  const getClient = (): Axios => {
    if (!client)
      throw new BusinessRequestError({ code: 0, msg: 'Client not ready', kind: 'prepare' })
    return client
  }

  const transformers: AxiosTransformers = {
    requestInterceptors: async (config) => {
      const policy = readConfigPolicy(config)
      const state = config._walnut?.state ? cloneRequestState(config._walnut.state) : undefined
      const draft = createDraft(config, policy)
      const prepared = await runtime.prepare(draft, state)
      applyDraft(config, prepared.draft)
      // 带响应签名的敏感响应不进客户端内存缓存：缓存命中会重放旧响应对象（旧 config / 旧 nonce /
      // 旧签名），破坏「响应只配这次请求」的绑定；也符合「不缓存带签敏感响应」。仅白名单路径生效。
      if (isResponseSignRequired(prepared.draft.method, prepared.draft.path)) {
        ;(config as unknown as { _cache?: boolean })._cache = false
      }
      // 响应签名需要「实际收到的未重序列化文本」：在 transformResponse 最前面捕获原始 JSON 字符串，
      // 后续仍沿用 axios 默认 JSON.parse（不改 res.data 形态）。
      installAxiosRawBodyCapture(config as unknown as { transformResponse?: unknown })
      config._walnut = { ...(config._walnut ?? {}), policy, state: prepared.state }
      return config
    },

    responseInterceptors: async (res: AxiosResponse) => {
      const config = res.config as InternalAxiosRequestConfig
      const state = cloneRequestState(config._walnut?.state)
      const policy = readConfigPolicy(config)
      const { path } = splitUrl(config.url ?? '')
      const out = await runtime.interpret(
        { status: res.status, body: res.data, ...readResponseSignTransport(res) },
        {
          method: (config.method ?? 'get').toUpperCase(),
          path,
          policy,
          state,
          source: config,
        },
      )
      if (out.type === 'throw') throw out.error
      if (out.type === 'success') return out.data
      return replay(getClient(), buildReplayConfig(config, out.kind, out.state), out.kind)
    },

    responseInterceptorsCatch: async (err) => {
      if (isCanceledError(err)) throw err
      if (isBusinessRequestError(err) && err.kind !== 'prepare') throw err
      const axiosError = err as AxiosError
      const config = axiosError?.config as InternalAxiosRequestConfig | undefined
      const out = await runtime.handleTransportError(err, errorContext(config))
      if (out.type === 'throw') throw out.error
      if (out.type === 'success') return out.data
      if (!config)
        throw new BusinessRequestError({
          code: 0,
          msg: 'Missing axios config for replay',
          kind: 'prepare',
        })
      return replay(getClient(), buildReplayConfig(config, out.kind, out.state), out.kind)
    },
  }

  client = new WalnutAxios({
    originalConfig: {
      ...(acceptAllStatus ? { validateStatus: () => true } : {}),
      ...originalConfig,
    },
    transformers,
  })

  return client
}
