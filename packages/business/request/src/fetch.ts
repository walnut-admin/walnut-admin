import type { BusinessRuntime } from './runtime'
import type {
  BusinessRuntimeOptions,
  PreparedRequest,
  RequestDraft,
  RequestPolicy,
  RequestState,
  WalnutRequestOptions,
} from './types'
import { isCanceledError } from './errors'
import { readHeaderValue, readSentResponseSignContext } from './response-sign'
import { createBusinessRuntime, splitUrl } from './runtime'

/**
 * `@walnut/request/fetch` —— 业务请求层的 fetch 适配器。
 *
 * 与 `./axios` 同语义（响应码 → 动作、每类一次自愈预算、单飞 endSession、陈旧会话守卫、
 * 错误归一、notify 决策、端点策略全部由 `createBusinessRuntime` 承担）；差别只在传输：
 * 不用 axios / `@walnut/http`，不依赖 DOM 全局（`fetch` / `AbortController` 可注入），
 * 可在 WebView、Node 与单测中运行。默认 JSON body / JSON 响应解析，wire 由调用端决定。
 */

/** 最小 headers 形状：普通对象 / `Headers` 之类（forEach） / 元组数组。 */
export type FetchHeadersInput =
  | Record<string, unknown>
  | { forEach: (callback: (value: string, key: string) => void) => void }
  | readonly (readonly [string, string])[]
  | undefined

/** fetch init 的最小形状（标准 `RequestInit` 的可赋值子集）。 */
export interface FetchRequestInitLike {
  method: string
  headers: Record<string, string>
  body?: string
  credentials?: 'omit' | 'same-origin' | 'include'
  cache?: 'default' | 'no-store' | 'no-cache' | 'reload' | 'force-cache' | 'only-if-cached'
  mode?: 'cors' | 'no-cors' | 'same-origin' | 'navigate'
  redirect?: 'follow' | 'error' | 'manual'
  signal?: AbortSignal
}

/** 最小响应形状：标准 `Response` 结构兼容；只读 `status` + body 读取器。 */
export interface FetchResponseLike {
  status: number
  statusText?: string
  headers?: FetchHeadersInput
  text?: () => Promise<string>
  json?: () => Promise<unknown>
}

/** 可注入的 fetch（缺省 `globalThis.fetch`）。 */
export type FetchLike = (url: string, init: FetchRequestInitLike) => Promise<FetchResponseLike>

export type FetchResponseType = 'auto' | 'json' | 'text'

/** 一次 fetch 请求的 config（`_walnut` 与 axios 适配器同义）。 */
export interface BusinessFetchRequestConfig {
  url: string
  method?: string
  headers?: FetchHeadersInput
  /** JSON 请求体（`undefined` = 无 body / 无 Content-Type）。 */
  data?: unknown
  /** 查询参数：由 `serializeQuery` / `env.serializeQuery` 或默认 URLSearchParams 拼到 URL。 */
  params?: Record<string, unknown>
  credentials?: 'omit' | 'same-origin' | 'include'
  cache?: 'default' | 'no-store' | 'no-cache' | 'reload' | 'force-cache' | 'only-if-cached'
  mode?: 'cors' | 'no-cors' | 'same-origin' | 'navigate'
  redirect?: 'follow' | 'error' | 'manual'
  signal?: AbortSignal
  /** 超时（毫秒）：用 AbortController 中止并归一为 `timeout` 传输错误。 */
  timeoutMs?: number
  responseType?: FetchResponseType
  _walnut?: WalnutRequestOptions
}

export type FetchRequestConfigWithoutMethod = Omit<BusinessFetchRequestConfig, 'method'>

export interface BusinessFetchOptions extends BusinessRuntimeOptions {
  /** 与 axios 的 baseURL 同义；默认按「协议相对 / 绝对原样、否则 base + path」拼接。 */
  baseURL?: string
  /** 单测 / 非全局 fetch 环境注入；缺省运行时读 `globalThis.fetch`。 */
  fetch?: FetchLike
  credentials?: FetchRequestInitLike['credentials']
  cache?: FetchRequestInitLike['cache']
  mode?: FetchRequestInitLike['mode']
  redirect?: FetchRequestInitLike['redirect']
  timeoutMs?: number
  responseType?: FetchResponseType
  /** 覆盖 URL 拼接（如端已有 joinApiUrl）。 */
  resolveUrl?: (baseURL: string, url: string) => string
  /** 覆盖 query 序列化（须与签名原文一致；缺省 `env.serializeQuery` → URLSearchParams）。 */
  serializeQuery?: (params: Record<string, unknown>) => string
  /** 超时用 AbortController 工厂（缺省 `globalThis.AbortController`）。 */
  createAbortController?: () => AbortController
}

/** fetch 适配器返回的客户端：与 axios 客户端同语义，仅传输形态不同。 */
export interface BusinessFetchClient {
  readonly runtime: BusinessRuntime
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
  get: <T = unknown>(config: FetchRequestConfigWithoutMethod | string) => Promise<T>
  post: <T = unknown>(config: FetchRequestConfigWithoutMethod | string) => Promise<T>
  put: <T = unknown>(config: FetchRequestConfigWithoutMethod | string) => Promise<T>
  patch: <T = unknown>(config: FetchRequestConfigWithoutMethod | string) => Promise<T>
  delete: <T = unknown>(config: FetchRequestConfigWithoutMethod | string) => Promise<T>
}

class FetchTimeoutError extends Error {
  readonly code = 'ETIMEDOUT'

  constructor(timeoutMs: number) {
    super(`timeout of ${timeoutMs}ms exceeded`)
    this.name = 'TimeoutError'
  }
}

function isAbsoluteUrl(url: string): boolean {
  return /^[a-z][a-z\d+\-.]*:\/\//i.test(url)
}

/** 缺省 URL 拼接：与 mobile `joinApiUrl` 同形；绝对地址原样返回（端仍应在 env 层做准入校验）。 */
export function resolveFetchUrl(baseURL: string | undefined, url: string): string {
  if (isAbsoluteUrl(url)) return url
  const base = (baseURL ?? '').replace(/\/+$/, '')
  const suffix = url.replace(/^\/+/, '')
  if (!base) return `/${suffix}`
  return `${base}/${suffix}`
}

function defaultSerializeQuery(params: Record<string, unknown>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) search.append(key, String(item))
      }
    } else {
      search.append(key, String(value))
    }
  }
  return search.toString()
}

function normalizeHeaders(input: FetchHeadersInput): Record<string, string> {
  const headers: Record<string, string> = {}
  if (input === undefined) return headers

  if (Array.isArray(input)) {
    for (const pair of input as readonly (readonly [string, string])[]) {
      headers[pair[0]] = String(pair[1])
    }
    return headers
  }

  if (typeof (input as { forEach?: unknown }).forEach === 'function') {
    ;(input as { forEach: (callback: (value: string, key: string) => void) => void }).forEach(
      (value, key) => {
        headers[key] = String(value)
      },
    )
    return headers
  }

  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      headers[name] = String(value)
    }
  }
  return headers
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

function readConfigPolicy(config: BusinessFetchRequestConfig): RequestPolicy {
  return { ...(config._walnut?.policy ?? {}) }
}

function createDraft(config: BusinessFetchRequestConfig, policy: RequestPolicy): RequestDraft {
  const url = config.url
  const { path, query } = splitUrl(url)
  return {
    method: (config.method ?? 'GET').toUpperCase(),
    url,
    path,
    ...(query === undefined ? {} : { query }),
    ...(config.params === undefined ? {} : { params: { ...config.params } }),
    ...(config.data === undefined ? {} : { data: config.data }),
    headers: normalizeHeaders(config.headers),
    policy,
    source: config,
  }
}

function buildReplayConfig(
  config: BusinessFetchRequestConfig,
  state: RequestState,
): BusinessFetchRequestConfig {
  // 与 axios 适配器同语义：40011 恢复后 state.encrypted=false 且 plainBody 已恢复 → 从明文重来。
  const data =
    state.encrypted === false && state.plainBody !== undefined ? state.plainBody : config.data
  return {
    ...config,
    data,
    _walnut: {
      ...(config._walnut ?? {}),
      policy: readConfigPolicy(config),
      state: { ...state, attempts: { ...state.attempts } },
    },
  }
}

function buildUrl(options: BusinessFetchOptions, draft: RequestDraft): string {
  const resolve = options.resolveUrl ?? resolveFetchUrl
  const url = resolve(options.baseURL ?? '', draft.url)
  if (draft.params === undefined) return url
  const entries = Object.entries(draft.params)
  if (entries.length === 0) return url
  const serialize = options.serializeQuery ?? options.env?.serializeQuery ?? defaultSerializeQuery
  const query = serialize(draft.params)
  if (query === '') return url
  return url.includes('?') ? `${url}&${query}` : `${url}?${query}`
}

/**
 * 签名用的 wire query：与 `buildUrl` 追加 params 的口径逐字节一致（url 自带 query + 序列化 params）。
 * params 在 wire 上要到 send 时才拼进 URL；签名前必须先把同一份 query 交给 signer，
 * 否则带 `params` 的请求会「签的名字里没 query、线上却有 query」→ 40112。
 */
function buildSignQuery(options: BusinessFetchOptions, draft: RequestDraft): string | undefined {
  if (draft.params === undefined) return draft.query
  const entries = Object.entries(draft.params)
  if (entries.length === 0) return draft.query
  const serialize = options.serializeQuery ?? options.env?.serializeQuery ?? defaultSerializeQuery
  const paramsQuery = serialize(draft.params)
  if (paramsQuery === '') return draft.query
  return draft.query === undefined ? paramsQuery : `${draft.query}&${paramsQuery}`
}

function resolveFetchImpl(options: BusinessFetchOptions): FetchLike {
  if (options.fetch !== undefined) return options.fetch
  return (url, init) => {
    const globalFetch = (globalThis as { fetch?: unknown }).fetch
    if (typeof globalFetch !== 'function') {
      return Promise.reject(new Error('fetch is not available in this runtime'))
    }
    return (globalFetch as FetchLike)(url, init)
  }
}

async function readResponseBody(
  response: FetchResponseLike,
  responseType: FetchResponseType,
): Promise<{ body: unknown; rawText?: string }> {
  if (typeof response.text === 'function') {
    let text: string
    try {
      text = await response.text()
    } catch {
      return { body: undefined }
    }
    // 响应签名的 body hash 必须对「收到的原始文本」计算（不是重序列化后的对象）；
    // 即使 JSON.parse 失败 / 空体也保留 text，只有成功信封才会进入验签。
    if (responseType === 'text') return { body: text, rawText: text }
    if (text.trim() === '')
      return { body: responseType === 'json' ? undefined : text, rawText: text }
    try {
      return { body: JSON.parse(text) as unknown, rawText: text }
    } catch {
      return { body: responseType === 'json' ? undefined : text, rawText: text }
    }
  }

  if (typeof response.json === 'function') {
    try {
      return { body: await response.json() }
    } catch {
      return { body: undefined }
    }
  }
  return { body: undefined }
}

interface SendContext {
  prepared: PreparedRequest
  config: BusinessFetchRequestConfig
}

/**
 * 创建业务 fetch 客户端：所有策略走 `createBusinessRuntime`，fetch 只负责传输。
 * 默认携带 `env` 的请求头 / 注入的 signer / `Authorization`（由 core 根据 session 写）；
 * 重放构造新 config（带新 state），不写调用方传入的 config 对象。
 */
export function createBusinessFetchClient(options: BusinessFetchOptions): BusinessFetchClient {
  const runtime = createBusinessRuntime(options)
  const fetchImpl = resolveFetchImpl(options)
  const responseTypeFor = (config: BusinessFetchRequestConfig): FetchResponseType =>
    config.responseType ?? options.responseType ?? 'auto'
  const timeoutFor = (config: BusinessFetchRequestConfig): number | undefined =>
    config.timeoutMs ?? options.timeoutMs

  async function send(context: SendContext): Promise<FetchResponseLike> {
    const { prepared, config } = context
    const draft = prepared.draft
    const headers: Record<string, string> = { ...draft.headers }
    // Sign v2：`wireBody` 是请求层与签名同一份字节（string 原样发；null = 无 body）。
    // 未归一（未签名 / 无签名材料 / 旧路径）时沿用 JSON.stringify(data)。
    const body =
      draft.wireBody !== undefined
        ? draft.wireBody === null
          ? undefined
          : draft.wireBody
        : draft.data === undefined
          ? undefined
          : JSON.stringify(draft.data)
    if (body !== undefined && !hasHeader(headers, 'Content-Type')) {
      headers['Content-Type'] = 'application/json'
    }
    const init: FetchRequestInitLike = {
      method: draft.method,
      headers,
      ...(body === undefined ? {} : { body }),
    }
    const credentials = config.credentials ?? options.credentials
    if (credentials !== undefined) init.credentials = credentials
    const cache = config.cache ?? options.cache
    if (cache !== undefined) init.cache = cache
    const mode = config.mode ?? options.mode
    if (mode !== undefined) init.mode = mode
    const redirect = config.redirect ?? options.redirect
    if (redirect !== undefined) init.redirect = redirect

    const timeoutMs = timeoutFor(config)
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    let signal = config.signal
    if (timeoutMs !== undefined && timeoutMs > 0) {
      const makeController =
        options.createAbortController ??
        (() => {
          const Ctor = (globalThis as { AbortController?: typeof AbortController }).AbortController
          if (Ctor === undefined)
            throw new Error('AbortController is not available in this runtime')
          return new Ctor()
        })
      const controller = makeController()
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeoutMs)
      if (config.signal !== undefined) {
        if (config.signal.aborted) controller.abort()
        else config.signal.addEventListener('abort', () => controller.abort(), { once: true })
      }
      signal = controller.signal
    }
    if (signal !== undefined) init.signal = signal

    try {
      return await fetchImpl(buildUrl(options, draft), init)
    } catch (error) {
      if (timedOut && timeoutMs !== undefined) throw new FetchTimeoutError(timeoutMs)
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  function errorContext(
    config: BusinessFetchRequestConfig,
    state: RequestState | undefined,
  ): {
    method: string
    path: string
    policy: RequestPolicy
    state?: RequestState
    source: unknown
  } {
    return {
      method: (config.method ?? 'GET').toUpperCase(),
      path: splitUrl(config.url).path,
      policy: readConfigPolicy(config),
      ...(state === undefined ? {} : { state }),
      source: config,
    }
  }

  async function execute<T>(input: BusinessFetchRequestConfig): Promise<T> {
    let config: BusinessFetchRequestConfig = { ...input }
    for (;;) {
      const policy = readConfigPolicy(config)
      const initialState = config._walnut?.state
      const draft = createDraft(config, policy)
      // 先把 params 序列化进 draft.query 再签名（wire 仍由 buildUrl 按同一序列化拼接）。
      const signQuery = buildSignQuery(options, draft)
      const prepared = await runtime.prepare(
        signQuery === undefined ? draft : { ...draft, query: signQuery },
        initialState,
      )
      let response: FetchResponseLike
      try {
        response = await send({ prepared, config })
      } catch (error) {
        if (isCanceledError(error)) throw error
        const out = await runtime.handleTransportError(error, errorContext(config, prepared.state))
        if (out.type === 'throw') throw out.error
        if (out.type === 'success') return out.data as T
        config = buildReplayConfig(config, out.state)
        continue
      }

      const read = await readResponseBody(response, responseTypeFor(config))
      const sent = readSentResponseSignContext(prepared.draft.headers)
      const responseSignHeader = readHeaderValue(response.headers, 'x-response-sign')
      const out = await runtime.interpret(
        {
          status: response.status,
          body: read.body,
          ...(read.rawText === undefined ? {} : { rawBody: read.rawText }),
          ...(responseSignHeader === undefined ? {} : { responseSignHeader }),
          ...(sent.requestNonce === undefined ? {} : { requestNonce: sent.requestNonce }),
          ...(sent.requestKid === undefined ? {} : { requestKid: sent.requestKid }),
          requestSignV2: sent.requestSignV2,
          ...(sent.requestSignV3 === undefined ? {} : { requestSignV3: sent.requestSignV3 }),
          requestSignFactor: sent.requestSignFactor,
          ...(sent.responseSignAcceptVersion === undefined
            ? {}
            : { responseSignAcceptVersion: sent.responseSignAcceptVersion }),
        },
        {
          method: prepared.draft.method,
          path: prepared.draft.path,
          policy: prepared.policy,
          state: prepared.state,
          source: config,
        },
      )
      if (out.type === 'throw') throw out.error
      if (out.type === 'success') return out.data as T
      config = buildReplayConfig(config, out.state)
    }
  }

  const withMethod = (
    method: string,
    input: FetchRequestConfigWithoutMethod | string,
  ): BusinessFetchRequestConfig =>
    typeof input === 'string' ? { url: input, method } : { ...input, method }

  return {
    runtime,
    request: execute,
    get: (input) => execute(withMethod('GET', input)),
    post: (input) => execute(withMethod('POST', input)),
    put: (input) => execute(withMethod('PUT', input)),
    patch: (input) => execute(withMethod('PATCH', input)),
    delete: (input) => execute(withMethod('DELETE', input)),
  }
}
