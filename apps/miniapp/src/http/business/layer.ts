import type { Axios } from '@walnut/http/instance'
import type { AxiosTransformers } from '@walnut/http/types'
import type { BusinessRuntime } from '@walnut/request/runtime'
import type {
  RequestDraft,
  RequestPolicy,
  RequestState,
  WalnutRequestOptions,
} from '@walnut/request/types'
import type { AxiosRequestConfig, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { isBusinessRequestError, isCanceledError, patchBusinessError } from '@walnut/request/errors'
import { cloneRequestState, withSentSession } from '@walnut/request/request-state'
import {
  installAxiosRawBodyCapture,
  readAxiosRawBody,
  readHeaderValue,
  readSentResponseSignContext,
} from '@walnut/request/response-sign'
import { createBusinessRuntime, splitUrl } from '@walnut/request/runtime'
import { getRefreshToken } from '@/api/auth-token'
import { configureMiniAppSignHandshake } from '@/api/sign-handshake'
import { isMiniAppSignRecoveryRequired } from '@/api/sign-recovery'
import { MiniAppHttpError } from '@/http/http-client'
import { configureMiniAppAuthClient } from './auth-client'
import { currentRequestContext, runWithRequestContext } from './context'
import { createMiniAppCapPort, createMiniAppEffectPorts, createMiniAppStepUpPort } from './effects'
import { normalizeThrownError, toMiniAppHttpError } from './errors'
import { MINIAPP_CODE_OVERRIDES, MINIAPP_ENDPOINTS } from './overrides'
import {
  getSentBearerToken,
  getSentCapToken,
  isRawResponseConfig,
  readMiniAppRequestPolicy,
  readWalnutRequestOptions,
} from './policy'
import { createMiniAppEnvPort, createMiniAppSigner } from './request'
import { createMiniAppResponseSign } from './response-sign'
import { createMiniAppSessionPort } from './session'
import { showMiniAppSignRecovery } from './sign-recovery'
import { createMiniAppTransforms, createServerRsaPubKeyLoader } from './transforms'

type MiniAppConfig = InternalAxiosRequestConfig & {
  _walnut?: WalnutRequestOptions
  __authRetried?: boolean
  __signRetried?: boolean
  __capRetried?: boolean
  __capRequest?: boolean
  __rawResponse?: boolean
}

export interface MiniAppBusinessLayer {
  runtime: BusinessRuntime
  transformers: Required<
    Pick<
      AxiosTransformers,
      'requestInterceptors' | 'responseInterceptors' | 'responseInterceptorsCatch'
    >
  >
}

/** 刷新请求自身返回 40101/40120 时旧层直接清态（不递归刷新）。 */
const REFRESH_SELF_TERMINAL_CODES: ReadonlySet<number> = new Set([
  Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
  Code.UNAUTHORIZED_AUTHZ_VERSION_STALE,
])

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

function createDraft(config: MiniAppConfig, policy: RequestPolicy): RequestDraft {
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

function applyDraft(config: MiniAppConfig, draft: RequestDraft): void {
  config.data = draft.data
  config.params = draft.params
  const target = config.headers as unknown as Record<string, unknown> | undefined
  if (target) {
    for (const [name, value] of Object.entries(draft.headers)) target[name] = value
  } else {
    config.headers = draft.headers as unknown as MiniAppConfig['headers']
  }
}

/**
 * 响应入口的 state：正常请求由 prepare 写进 `_walnut.state`（含 sent AT / version / attempts）；
 * 单测 / 回滚直接调用拦截器时没有 prepare —— 从请求头还原 sent 会话，避免把一切响应误判成 stale。
 */
function readResponseState(config: MiniAppConfig): RequestState {
  const prepared = readWalnutRequestOptions(config)?.state
  if (prepared) return cloneRequestState(prepared)
  const sentBearer = getSentBearerToken(config)
  return withSentSession(cloneRequestState(), {
    accessToken: sentBearer === '' ? null : sentBearer,
    sessionVersion: null,
  })
}

/**
 * 构造重放 config：克隆 state（attempts 由 runtime 生成），不写共享 config；同时写旧 `__*Retried`
 * 标记（旧测试 / 回滚兼容；`readMiniAppRequestPolicy` 会据此归零对应预算）。
 */
function buildReplayConfig(
  config: MiniAppConfig,
  kind: 'refresh' | 'sign' | 'cap' | 'stepUp' | 'deviceReset' | 'crypto' | 'duplicateAuth',
  state: RequestState,
): AxiosRequestConfig {
  const policy = readMiniAppRequestPolicy(config)
  const replay: Record<string, unknown> = {
    ...config,
    _walnut: {
      ...(readWalnutRequestOptions(config) ?? {}),
      policy,
      state: { ...state, attempts: { ...state.attempts } },
    },
    _cache_force_update: true,
    _throttle: 0,
  }
  if (kind === 'refresh') replay.__authRetried = true
  if (kind === 'sign') replay.__signRetried = true
  if (kind === 'cap') replay.__capRetried = true
  return replay as unknown as AxiosRequestConfig
}

/**
 * miniapp 的 `@walnut/request` 组合根 + axios 拦截器胶水：保留 `@walnut/http` 实例 / axios transport /
 * CAP raw 通道 / wx 存储与签名算法；响应码 → 动作、自愈重放、单飞、陈旧守卫、错误归一交给 runtime。
 * 端侧兼容（40102-rotate、signout 40109、旧 __*Retried 标记、CAP usedToken）见 overrides.ts / context.ts。
 */
export function createMiniAppBusinessLayer(getClient: () => Axios): MiniAppBusinessLayer {
  let runtimeRef: BusinessRuntime | null = null
  function getRuntime(): BusinessRuntime {
    if (!runtimeRef) throw new Error('[miniapp] business runtime accessed before initialization')
    return runtimeRef
  }

  /**
   * best-effort 撤服务端会话：signout 自身在途时不再递归发一次（旧 `!isSignoutRequest` 守卫）。
   * 传输带 `endSession: 'none'`（shared 契约要求）：signout 自身若返回 40102/40109/40121 不会再
   * 进入 endSession 等待自己。无 RT 时旧层不发请求（避免被 CAP 挡成 40117）。
   */
  async function revokeServerSession(): Promise<void> {
    if (!getRefreshToken()) return
    if (currentRequestContext()?.url === AuthRoutes.SIGNOUT) return
    try {
      await getClient().post({
        url: AuthRoutes.SIGNOUT,
        _walnut: { policy: { endSession: 'none', notify: 'none' } },
      } as never)
    } catch {
      // 撤会话失败不阻断「清本地 + 回登录」。
    }
  }

  // `@walnut/auth-sdk` 组合根在拿到 client / runtime 访问器后配置（懒创建单例在首次使用时组装）；
  // 登录落盘（`api/app-session.ts`）与 SessionPort 共用同一份会话状态机。
  configureMiniAppAuthClient({ getClient, getRuntime })
  // 浏览器式签名材料握手（challenge → initial → aes-key）用同一个 axios 实例；
  // 握手三端点已列入 SIGN_FREE_URLS（自身不签名），带 AT + x-device-id。
  configureMiniAppSignHandshake({
    post: (config) => getClient().post(config),
  })

  const session = createMiniAppSessionPort({
    getClient,
    getRuntime,
    revokeServerSession,
  })

  runtimeRef = createBusinessRuntime({
    profile: 'miniapp',
    session,
    env: createMiniAppEnvPort(),
    signer: createMiniAppSigner(),
    // 字段加密 / 解密（v1 信封）+ 40011 / 40012 自愈（与 admin transforms 同语义）。
    transforms: createMiniAppTransforms({
      getServerRsaPubKey: createServerRsaPubKeyLoader(getClient),
    }),
    cap: createMiniAppCapPort(),
    stepUp: createMiniAppStepUpPort(),
    effects: createMiniAppEffectPorts(),
    revokeServerSession,
    // 高价值响应签名校验（X-Response-Sign）：白名单 v2 dual-factor 成功响应缺头 / 验签失败 → fail-closed。
    responseSign: createMiniAppResponseSign(),
    codeOverrides: MINIAPP_CODE_OVERRIDES,
    endpoints: MINIAPP_ENDPOINTS,
  })
  const runtime = runtimeRef

  const replay = (
    config: MiniAppConfig,
    kind: 'refresh' | 'sign' | 'cap' | 'stepUp' | 'deviceReset' | 'crypto' | 'duplicateAuth',
    state: RequestState,
  ): Promise<unknown> => getClient().request(buildReplayConfig(config, kind, state))

  const requestInterceptors: AxiosTransformers['requestInterceptors'] = async (rawConfig) => {
    const config = rawConfig as MiniAppConfig
    const policy = readMiniAppRequestPolicy(config)
    const state = readWalnutRequestOptions(config)?.state
      ? cloneRequestState(readWalnutRequestOptions(config)?.state)
      : undefined
    const draft = createDraft(config, policy)
    try {
      const prepared = await runtime.prepare(draft, state)
      applyDraft(config, prepared.draft)
      // 原样捕获未解析的响应 JSON 文本（响应签名 body hash 的唯一输入）；仍沿用 axios 默认 JSON.parse。
      installAxiosRawBodyCapture(config as unknown as { transformResponse?: unknown })
      config._walnut = {
        ...(readWalnutRequestOptions(config) ?? {}),
        policy,
        state: prepared.state,
      }
      return config
    } catch (error) {
      const normalized = normalizeThrownError(error)
      // R2-B：丢钥 + 自动 reset 被拒 → 打开恢复页（错误仍原样抛出；恢复页内不叠页）。
      if (isMiniAppSignRecoveryRequired(normalized)) showMiniAppSignRecovery()
      throw normalized
    }
  }

  const responseInterceptors: AxiosTransformers['responseInterceptors'] = async (
    response: AxiosResponse,
  ) => {
    // 真实请求一定有 config；单测直接调用拦截器时可能省略（无状态响应），按空配置处理。
    const config = (response.config ?? {}) as MiniAppConfig

    // CAP raw 通道（challenge / redeem）：旧层原样返回 { status, data }，不解信封 / 不判业务码 /
    // 不触发任何清态（求解器自己看 status）。保留该语义，避免 raw 401 被 canonical 当终端。
    if (isRawResponseConfig(config)) {
      return { status: response.status, data: response.data } as never
    }

    const policy = readMiniAppRequestPolicy(config)
    const state = readResponseState(config)
    const method = (config.method ?? 'get').toUpperCase()
    const { path } = splitUrl(config.url ?? '')
    const context = { url: config.url ?? '', sentCapToken: getSentCapToken(config) }
    const sent = readSentResponseSignContext(config.headers)
    const rawBody = readAxiosRawBody(config)
    const responseSignHeader = readHeaderValue(response.headers, 'x-response-sign')
    const out = await runWithRequestContext(context, () =>
      runtime.interpret(
        {
          status: response.status,
          body: response.data,
          ...(rawBody === undefined ? {} : { rawBody }),
          ...(responseSignHeader === undefined ? {} : { responseSignHeader }),
          ...(sent.requestNonce === undefined ? {} : { requestNonce: sent.requestNonce }),
          ...(sent.requestKid === undefined ? {} : { requestKid: sent.requestKid }),
          requestSignV2: sent.requestSignV2,
        },
        { method, path, policy, state, source: config },
      ),
    )

    if (out.type === 'success') return out.data
    if (out.type === 'replay') return replay(config, out.kind, out.state)

    const error = out.error
    if (path === AuthRoutes.REFRESH && error.kind !== 'stale-session') {
      // 旧层对「刷新请求自身失败」的收口：40101/40120 → 清态不递归刷新；40109 → 撤 RT + 清态。
      // 这两类码在共享 canonical 里不是 terminal（40101/40120 走 refresh，40109 走 duplicateAuth，
      // 但 refresh 端点是 lifecycle：refresh / duplicateAuthHeal 均 none，runtime 不会自动结束会话）。
      if (REFRESH_SELF_TERMINAL_CODES.has(error.code) && error.kind === 'refresh') {
        const ended = await runtime.endSession({
          reason: 'refresh-expired',
          revoke: false,
          code: error.code,
          msg: error.msg,
        })
        throw toMiniAppHttpError(
          ended.ended ? patchBusinessError(error, { sessionEnded: true }) : error,
        )
      }
      if (error.code === Code.UNAUTHORIZED_DUPLICATE_AUTH) {
        const ended = await runtime.endSession({
          reason: 'duplicate-auth',
          revoke: true,
          code: error.code,
          msg: error.msg,
        })
        throw toMiniAppHttpError(
          ended.ended ? patchBusinessError(error, { sessionEnded: true }) : error,
        )
      }
    }

    throw toMiniAppHttpError(error)
  }

  const responseInterceptorsCatch: AxiosTransformers['responseInterceptorsCatch'] = async (
    error,
  ) => {
    // cancel 原样透传（旧 axios CanceledError），不做任何 effect。
    if (isCanceledError(error)) throw error
    // request 拦截器抛出的端侧错误 / 响应拦截器已归一的 MiniAppHttpError：直接透传。
    if (error instanceof MiniAppHttpError) throw error
    if (isBusinessRequestError(error)) {
      if (error.kind !== 'prepare') throw toMiniAppHttpError(error)
      throw normalizeThrownError(error)
    }

    const config = (error as { config?: MiniAppConfig } | undefined)?.config
    const context = config
      ? {
          method: (config.method ?? 'get').toUpperCase(),
          path: splitUrl(config.url ?? '').path,
          policy: readMiniAppRequestPolicy(config),
          state: readResponseState(config),
          source: config,
        }
      : undefined

    const out = await runtime.handleTransportError(error, context)
    if (out.type === 'success') return out.data
    if (out.type === 'replay') {
      if (!config) {
        throw new MiniAppHttpError(0, 'Missing request config for replay', { kind: 'prepare' })
      }
      return replay(config, out.kind, out.state)
    }
    throw toMiniAppHttpError(out.error)
  }

  return {
    runtime,
    transformers: {
      requestInterceptors,
      responseInterceptors,
      responseInterceptorsCatch,
    },
  }
}
