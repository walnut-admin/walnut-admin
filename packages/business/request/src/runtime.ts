import type { SessionEndCoordinator } from './end-session'
import type {
  BusinessEvent,
  BusinessRuntimeOptions,
  CodePolicyOverride,
  EffectPorts,
  EndpointPolicy,
  ErrorKind,
  Interpretation,
  InterpretContext,
  NotifyInput,
  PreparedRequest,
  RequestDraft,
  RequestPolicy,
  RequestState,
  ResolvedCodePolicy,
  ResponseSignOutcome,
  RetryKind,
  SessionEndInput,
  SessionEndResult,
  TransportResponse,
} from './types'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  RequestHeaders,
} from '@walnut/contract'
import { RESPONSE_SIGN_ACCEPT_HEADER_VERSION } from '@walnut/contract/response-sign'
import { resolveSignV2WireBody } from '@walnut/utils/sign-raw'
import { classifyHttpStatus, errorKindForPolicy, resolveCodePolicy } from './code-policy'
import { createSessionEndCoordinator } from './end-session'
import { createEndpointResolver, isRetryAllowed } from './endpoints'
import { decodeEnvelope } from './envelope'
import {
  BusinessRequestError,
  isBusinessRequestError,
  isCanceledError,
  patchBusinessError,
} from './errors'
import { createNotifyDeduper } from './notify-dedupe'
import {
  cloneRequestState,
  createRequestState,
  isStaleAttempt,
  spendRetry,
  withSentSession,
  withSentSignVersion,
} from './request-state'
import { generateResponseSignNonce } from './response-sign'

export interface RuntimeRequestContext {
  method?: string
  path?: string
  policy?: RequestPolicy
  state?: RequestState
  source?: unknown
}

export interface BusinessRuntime {
  readonly options: BusinessRuntimeOptions
  /** 组装一次尝试：env headers → auth → 加密(beforeSign) → 签材料 + 签名 → afterSign → 记录 sent 会话。 */
  prepare: (draft: RequestDraft, state?: RequestState) => Promise<PreparedRequest>
  /** 解读一次传输响应：成功解密 / 码策略 / 预算 / 单飞 / 陈旧守卫 / 通知决策。 */
  interpret: (response: TransportResponse, context: InterpretContext) => Promise<Interpretation>
  /** 网络 / 超时 / 取消 / 请求准备错误的归一（不重试；admin 的 `/500`、502 toast 由端口实现）。 */
  handleTransportError: (error: unknown, context?: RuntimeRequestContext) => Promise<Interpretation>
  /** 当前 state 是否已陈旧（sent AT/version ≠ 当前会话）。 */
  isStale: (state: RequestState) => boolean
  /** 单飞结束会话（供适配器 / 端复用同一个协调器）。 */
  endSession: (input: SessionEndInput) => Promise<SessionEndResult>
}

export function splitUrl(url: string): { path: string; query?: string } {
  const index = url.indexOf('?')
  if (index < 0) return { path: url }
  return { path: url.slice(0, index), query: url.slice(index + 1) }
}

function toHeaderString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

function safeCall(fn: (() => void | Promise<void>) | undefined): Promise<void> {
  if (!fn) return Promise.resolve()
  return Promise.resolve()
    .then(fn)
    .catch(() => undefined)
}

/** 大小写不敏感读请求头（admin 的 header 键大小写混杂：X-* / x-* 都有）。 */
function readHeaderIgnoreCase(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

/** 大小写不敏感写请求头：已有同义键时改原键，避免出现 `Content-Type` + `content-type` 两份。 */
function setHeaderIgnoreCase(headers: Record<string, string>, name: string, value: string): void {
  const lower = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      headers[key] = value
      return
    }
  }
  headers[name] = value
}

/**
 * 本次 signer 返回的签名协议版本：`'3'` = v3（`sk1-`）或 v3-pre（`pk1-`，同样
 * `X-Sign-Version: 3` + `X-Sign: v3.…`）；`'2'` = v2。优先读版本头，缺省按信封前缀判定；
 * 未签名 / 无密钥空签（无版本头且空 X-Sign）→ `undefined`。只读**本次返回**的 headers
 * （不读重放前的旧头，避免降级回 v2 后仍被误判为 v3）。
 */
function sentSignVersionOf(headers: Record<string, string>): '2' | '3' | undefined {
  const version = readHeaderIgnoreCase(headers, 'x-sign-version')?.trim()
  if (version === '3') return '3'
  if (version === '2') return '2'
  const sign = readHeaderIgnoreCase(headers, 'x-sign')?.trim() ?? ''
  if (sign.startsWith('v3.')) return '3'
  if (sign.startsWith('v2.')) return '2'
  return undefined
}

function sessionIsStale(state: RequestState, session: BusinessRuntimeOptions['session']): boolean {
  if (!session) return false
  try {
    const credentials = session.getCredentials()
    const snapshot = session.getSnapshot()
    return isStaleAttempt(state, {
      accessToken: credentials.accessToken,
      version: credentials.version ?? snapshot.version,
    })
  } catch {
    return false
  }
}

/**
 * 传输无关的业务编排器：axios / fetch 适配器共用；不 import axios / DOM / UI。
 *
 * 它拥有：请求组装顺序、响应码 → 动作、每类一次重试预算、单飞 endSession、陈旧会话守卫、
 * 错误归一、是否 notify 的决策、telemetry。会话/签名/加密/UI 的具体实现全部经 typed ports。
 */
export function createBusinessRuntime(options: BusinessRuntimeOptions): BusinessRuntime {
  const endpointResolver = createEndpointResolver(options.endpoints ?? [])
  const overrides: readonly CodePolicyOverride[] = options.codeOverrides ?? []
  const effects: EffectPorts = options.effects ?? {}
  const env = options.env
  const session = options.session
  const transforms = options.transforms
  const telemetry = (event: BusinessEvent) => {
    try {
      effects.telemetry?.(event)
    } catch {
      // telemetry 永不改变业务结论
    }
  }

  // notify 短窗口去重：同一 method+path+code 窗口内只提示一次；文案变化 / 窗口过期 /
  // 强制操作类码（40122 等）不抑制。单 runtime 内存级，不跨标签。
  const notifyDeduper = createNotifyDeduper({
    ...(options.notifyDedupeMs === undefined ? {} : { windowMs: options.notifyDedupeMs }),
    ...(options.notifyDedupeExemptCodes === undefined
      ? {}
      : { exemptCodes: options.notifyDedupeExemptCodes }),
  })

  const endCoordinator: SessionEndCoordinator = createSessionEndCoordinator({
    ...(session ? { session } : {}),
    ...(options.revokeServerSession ? { revoke: options.revokeServerSession } : {}),
    ...(effects.onSessionExpired ? { onSessionExpired: effects.onSessionExpired } : {}),
    telemetry,
  })

  async function notifyIfAllowed(
    error: BusinessRequestError,
    policy: ResolvedCodePolicy,
    requestPolicy: RequestPolicy,
    endpoint: EndpointPolicy,
  ): Promise<void> {
    if (policy.notify === 'never') return
    if (requestPolicy.notify === 'none') return
    if (endpoint.silent === true) return
    const message = error.msg || policy.message || error.message
    if (
      !notifyDeduper.shouldNotify({
        code: error.code,
        ...(error.method === undefined ? {} : { method: error.method }),
        ...(error.path === undefined ? {} : { path: error.path }),
        message,
      })
    ) {
      return
    }
    const input: NotifyInput = {
      level: 'error',
      message,
      code: error.code,
      msg: error.msg,
      ...(error.meta === undefined ? {} : { meta: error.meta }),
      ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
      kind: error.kind,
      ...(error.method === undefined ? {} : { method: error.method }),
      ...(error.path === undefined ? {} : { path: error.path }),
      ...(error.status === undefined ? {} : { status: error.status }),
    }
    await safeCall(effects.notify ? () => effects.notify!(input) : undefined)
  }

  function buildError(
    seed: {
      code: number
      msg: string
      message: string
      meta?: Record<string, unknown>
      requestId?: string
      status?: number
      kind?: ErrorKind
    },
    policy: ResolvedCodePolicy,
    method: string,
    path: string,
  ): BusinessRequestError {
    return new BusinessRequestError({
      code: seed.code,
      msg: seed.msg,
      message: policy.message ?? seed.message,
      ...(seed.meta === undefined ? {} : { meta: seed.meta }),
      ...(seed.requestId === undefined ? {} : { requestId: seed.requestId }),
      ...(seed.status === undefined ? {} : { status: seed.status }),
      kind: seed.kind ?? errorKindForPolicy(policy),
      method,
      path,
    })
  }

  const runtime: BusinessRuntime = {
    options,

    isStale(state) {
      return sessionIsStale(state, session)
    },

    endSession(input) {
      return endCoordinator.end(input)
    },

    async prepare(draft, inputState): Promise<PreparedRequest> {
      const method = (draft.method || 'GET').toUpperCase()
      const { path, query } = splitUrl(draft.path || draft.url || '')
      const endpoint = endpointResolver(method, path)
      const requestPolicy: RequestPolicy = draft.policy ?? {}
      const state = cloneRequestState(inputState ?? createRequestState())

      const nextDraft: RequestDraft = {
        ...draft,
        method,
        path,
        ...(query === undefined ? {} : { query: draft.query ?? query }),
        headers: { ...draft.headers },
        ...(draft.params === undefined ? {} : { params: { ...draft.params } }),
      }

      // 会话凭据快照：prepare 内 beforeSign / ensureSignMaterial 可能通过嵌套请求触发
      // refresh（admin RSA 公钥、miniapp signKey 等），必须在这些步骤之后重新读取。
      const readSessionState = () => {
        let nextCredentials: { accessToken: string; version: number } | undefined
        let nextSnapshotVersion: number | undefined
        if (session) {
          try {
            const creds = session.getCredentials()
            nextCredentials = { accessToken: creds.accessToken ?? '', version: creds.version }
          } catch {
            nextCredentials = undefined
          }
          try {
            nextSnapshotVersion = session.getSnapshot().version
          } catch {
            nextSnapshotVersion = undefined
          }
        }
        return { credentials: nextCredentials, snapshotVersion: nextSnapshotVersion }
      }

      try {
        if (env) {
          env.assertRequestAllowed?.({ method, path })
          if (env.requestHeaders) {
            const headers = await env.requestHeaders(nextDraft)
            for (const [name, value] of Object.entries(headers)) {
              const headerValue = toHeaderString(value)
              if (headerValue !== undefined) nextDraft.headers[name] = headerValue
            }
          }
        }

        // 40119 step-up 重放：把一次性 ticket 写进 `X-Sign-Ticket`（必须在签名之前 —— Sign v2
        // canonical 的 ticketId 来自这个头；v1 不覆盖 header，无冲突）。只来自本次请求 state，
        // 不读全局、不落盘、不写日志。
        if (
          typeof state.sensitiveTicket === 'string' &&
          state.sensitiveTicket !== '' &&
          nextDraft.headers[RequestHeaders.SIGN_TICKET] === undefined
        ) {
          nextDraft.headers[RequestHeaders.SIGN_TICKET] = state.sensitiveTicket
        }

        // 读取会话凭据：只在这里与 stale/refresh 守卫处读；禁止日志/遥测/错误。
        let { credentials, snapshotVersion } = readSessionState()

        const authAllowed =
          requestPolicy.auth !== 'none' &&
          endpoint.auth !== 'none' &&
          env?.authTransport !== 'cookie'
        if (authAllowed && credentials && credentials.accessToken !== '') {
          nextDraft.headers.Authorization = `Bearer ${credentials.accessToken}`
        }

        // 1) 加密必须早于签名（admin：签的是加密后的 wire body）
        if (transforms?.beforeSign) await transforms.beforeSign(nextDraft, state)

        // 2) 签名：材料由 SessionPort 提供；signer 只产头（算法在端 / sign-sdk）
        const signAllowed = requestPolicy.sign !== 'none' && endpoint.sign !== 'none'
        let signMaterial: unknown
        if (signAllowed && options.signer && session) {
          // ensureSignMaterial 可能经 signKey 端点 40101 → refresh（miniapp 实际路径）；
          // 必须在读取 sent 凭据 / 写 Authorization 之前完成，且与 beforeSign 之后统一复核。
          signMaterial = await session.ensureSignMaterial(false)
        }

        // beforeSign / ensureSignMaterial 都可能通过嵌套请求触发 refresh（admin RSA 公钥、
        // miniapp signKey 等）。若会话在 prepare 期间已变化：重新取凭据 / 版本、更新
        // Authorization 与会话相关 env 头，避免带着旧 AT 发出且 sent 立即 stale。
        const preparedSession = readSessionState()
        const sessionChanged =
          preparedSession.credentials?.accessToken !== credentials?.accessToken ||
          preparedSession.credentials?.version !== credentials?.version ||
          preparedSession.snapshotVersion !== snapshotVersion
        if (sessionChanged) {
          credentials = preparedSession.credentials
          snapshotVersion = preparedSession.snapshotVersion
          if (env?.requestHeaders) {
            const headers = await env.requestHeaders(nextDraft)
            for (const [name, value] of Object.entries(headers)) {
              const headerValue = toHeaderString(value)
              if (headerValue !== undefined) nextDraft.headers[name] = headerValue
            }
          }
          if (authAllowed) {
            if (credentials && credentials.accessToken !== '') {
              nextDraft.headers.Authorization = `Bearer ${credentials.accessToken}`
            } else {
              delete nextDraft.headers.Authorization
            }
          }
        }

        // 响应签 v3 协商（R1/R4）：开启 accept 的请求总是带 X-Nonce（sign-free 无签名器可产 nonce；
        // 已签名请求的 signer 会用签名 nonce 覆盖它）。必须在 signer 之前补，且不覆盖调用方给定值。
        const responseSignAccept = options.responseSignAccept ?? 'off'
        if (
          responseSignAccept !== 'off' &&
          readHeaderIgnoreCase(nextDraft.headers, RequestHeaders.NONCE) === undefined
        ) {
          nextDraft.headers[RequestHeaders.NONCE] = generateResponseSignNonce()
        }

        let sentSignVersion: '2' | '3' | undefined
        if (signAllowed && options.signer) {
          // Sign v2：签名前把 body 归一到实际 wire 文本（axios/fetch 都读 draft.wireBody），
          // 只有拿到签名材料的请求才归一；FormData / 二进制 / 非 JSON → 明确 prepare 失败。
          if (signMaterial !== undefined && signMaterial !== null && signMaterial !== '') {
            const headerContentType = readHeaderIgnoreCase(nextDraft.headers, 'content-type')
            const resolved = resolveSignV2WireBody(nextDraft.data, headerContentType)
            if (!resolved.ok) throw new Error(`[request] ${resolved.reason}`)
            nextDraft.wireBody = resolved.body.text
            if (resolved.body.contentType !== '') {
              setHeaderIgnoreCase(nextDraft.headers, 'Content-Type', resolved.body.contentType)
            }
          }

          const headers = await options.signer.sign({
            method,
            url: nextDraft.url,
            path,
            ...(nextDraft.query === undefined ? {} : { query: nextDraft.query }),
            ...(nextDraft.params === undefined ? {} : { params: nextDraft.params }),
            ...(nextDraft.data === undefined ? {} : { body: nextDraft.data }),
            ...(nextDraft.wireBody === undefined ? {} : { wireBody: nextDraft.wireBody }),
            headers: { ...nextDraft.headers },
            material: signMaterial,
            now: Date.now(),
          })
          if (headers) {
            sentSignVersion = sentSignVersionOf(headers)
            for (const [name, value] of Object.entries(headers)) {
              const headerValue = toHeaderString(value)
              if (headerValue !== undefined) nextDraft.headers[name] = headerValue
            }
          }
        }

        // accept 头在签名之后补（不在任何请求 canonical 内；v2/v3 raw 都不含它）。
        // 与 `responseSignAccept` 同一开关：off 时绝不发送（旧端零变化）。
        if (responseSignAccept !== 'off') {
          nextDraft.headers[RequestHeaders.RESPONSE_SIGN_VERSION] =
            RESPONSE_SIGN_ACCEPT_HEADER_VERSION
        }

        // 3) 签名之后的遗留后处理：admin `_timestamp` 的 `t` 必须在这里补（不能进签名原文）
        if (transforms?.afterSign) await transforms.afterSign(nextDraft, state)

        const sentAccessToken =
          credentials && credentials.accessToken !== '' ? credentials.accessToken : null
        const sentSessionVersion = credentials?.version ?? snapshotVersion ?? null
        const nextState = withSentSignVersion(
          withSentSession(state, {
            accessToken: sentAccessToken,
            sessionVersion: sentSessionVersion,
          }),
          sentSignVersion,
        )

        const tags: string[] = []
        for (const tag of [...(env?.tags ?? []), ...(requestPolicy.tags ?? [])]) {
          if (!tags.includes(tag)) tags.push(tag)
        }

        telemetry({ type: 'request', phase: 'start', method, path })

        return { draft: nextDraft, state: nextState, policy: requestPolicy, endpoint, tags }
      } catch (error) {
        if (isBusinessRequestError(error)) throw error
        const message =
          error instanceof Error && error.message ? error.message : 'Request preparation failed'
        throw new BusinessRequestError({
          code: 0,
          msg: message,
          message,
          kind: 'prepare',
          method,
          path,
          cause: error,
        })
      }
    },

    async interpret(response, context): Promise<Interpretation> {
      const method = (context.method || 'GET').toUpperCase()
      const { path } = splitUrl(context.path || '')
      const requestPolicy: RequestPolicy = context.policy ?? {}
      const endpoint = endpointResolver(method, path)
      const state = cloneRequestState(context.state)
      const responseMode = requestPolicy.response ?? endpoint.response ?? 'envelope'

      let error: BusinessRequestError
      let policy: ResolvedCodePolicy
      let rawEnvelopeMessage: string | undefined

      /**
       * 响应签校验：`success` 在成功信封解包后、字段解密前；`error` 仅带头才验（缺头放行原错误流程）。
       * 失败 → 40099 + kind `response-signature`：不 refresh / 不重签 / 不清态 / 不重试。
       */
      const verifyResponseSign = async (
        scope: 'success' | 'error',
      ): Promise<Interpretation | null> => {
        const responseSign = options.responseSign
        if (!responseSign) return null
        // 错误壳缺头不校验（best-effort）：保留 40112 重签 / 40119 step-up / 40102 refresh 等原流程。
        if (scope === 'error') {
          const header = response.responseSignHeader
          if (header === undefined || header === null || header.trim() === '') return null
        }

        let outcome: ResponseSignOutcome
        try {
          outcome = await responseSign.check({
            method,
            path,
            status: response.status,
            ...(response.rawBody === undefined ? {} : { rawBody: response.rawBody }),
            ...(response.responseSignHeader === undefined
              ? {}
              : { responseSignHeader: response.responseSignHeader }),
            ...(response.requestNonce === undefined ? {} : { requestNonce: response.requestNonce }),
            ...(response.requestKid === undefined ? {} : { requestKid: response.requestKid }),
            requestSignV2: response.requestSignV2 === true,
            requestSignV3: response.requestSignV3 === true,
            ...(response.requestSignFactor === undefined
              ? {}
              : { requestSignFactor: response.requestSignFactor }),
            ...(response.responseSignAcceptVersion === undefined
              ? {}
              : { responseSignAcceptVersion: response.responseSignAcceptVersion }),
          })
        } catch {
          outcome = { verified: false, failure: 'verifier-error' }
        }

        if (outcome.failure === null) {
          if (outcome.verified) {
            telemetry(
              scope === 'error'
                ? { type: 'response-sign', phase: 'verified', scope: 'error', method, path }
                : { type: 'response-sign', phase: 'verified', method, path },
            )
          }
          return null
        }

        const signError = new BusinessRequestError({
          code: 40099,
          msg: '响应完整性校验失败，请重试',
          message: '响应完整性校验失败，请重试',
          kind: 'response-signature',
          method,
          path,
          status: response.status,
        })
        telemetry(
          scope === 'error'
            ? {
                type: 'response-sign',
                phase: 'failed',
                reason: outcome.failure,
                scope: 'error',
                method,
                path,
              }
            : {
                type: 'response-sign',
                phase: 'failed',
                reason: outcome.failure,
                method,
                path,
              },
        )
        telemetry({
          type: 'request',
          phase: 'failure',
          method,
          path,
          code: signError.code,
          status: response.status,
          kind: 'response-signature',
        })
        await notifyIfAllowed(
          signError,
          resolveCodePolicy(signError.code, options.profile, overrides),
          requestPolicy,
          endpoint,
        )
        return { type: 'throw', error: signError }
      }

      if (responseMode === 'raw') {
        if (response.status >= 200 && response.status < 300) {
          const rawData = response.body
          const data = transforms?.afterSuccess
            ? await transforms.afterSuccess(rawData, {
                method,
                path,
                state,
                ...(context.source === undefined ? {} : { source: context.source }),
              })
            : rawData
          telemetry({ type: 'request', phase: 'success', method, path, status: response.status })
          return { type: 'success', data }
        }
        policy = classifyHttpStatus(response.status)
        rawEnvelopeMessage = `[${response.status}] HTTP ${response.status}`
        error = buildError(
          {
            code: response.status,
            msg: `HTTP ${response.status}`,
            message: rawEnvelopeMessage,
            status: response.status,
          },
          policy,
          method,
          path,
        )
      } else {
        const decoded = decodeEnvelope(response.status, response.body)
        if (decoded.ok) {
          const failed = await verifyResponseSign('success')
          if (failed !== null) return failed

          const decodedData = decoded.data
          const data = transforms?.afterSuccess
            ? await transforms.afterSuccess(decodedData, {
                method,
                path,
                state,
                ...(context.source === undefined ? {} : { source: context.source }),
              })
            : decodedData
          telemetry({ type: 'request', phase: 'success', method, path, status: response.status })
          return { type: 'success', data }
        }

        // R2：错误壳头若存在则必须在 resolveCodePolicy / replay / stale 守卫之前验；验不过 40099，
        // 不给篡改的 40112/40119/40102 触发重签 / step-up / refresh / 清态的机会。缺头走原流程。
        // 注意：缺头分支**不 await**，保持旧错误流程首轮同步触发（40101 单飞等既有测试依赖）。
        const errorSignHeader = response.responseSignHeader
        if (
          errorSignHeader !== undefined &&
          errorSignHeader !== null &&
          errorSignHeader.trim() !== ''
        ) {
          const errorSignFailed = await verifyResponseSign('error')
          if (errorSignFailed !== null) return errorSignFailed
        }

        rawEnvelopeMessage = decoded.message
        policy = decoded.hasEnvelope
          ? resolveCodePolicy(decoded.code, options.profile, overrides, decoded.meta)
          : classifyHttpStatus(response.status)

        // V3R-06：v3 请求 40112 = 旧服务端不认 v3 → signVersionFallback（不先走 v2 invalidate/重发材料）。
        // status 端点除外：各端 fallbackToV2 用它做探针，旧服务端对 v3 status 也回 40112 → 防递归。
        if (
          decoded.hasEnvelope &&
          decoded.code === Code.UNAUTHORIZED_INVALID_SIGNATURE &&
          state.sentSignVersion === '3' &&
          path !== AuthRoutes.SESSION_KEY_STATUS
        ) {
          policy = {
            code: decoded.code,
            class: 'auth-signature',
            action: 'signVersionFallback',
            notify: 'auto',
            source: 'builtin',
          }
        }

        error = buildError(
          {
            code: policy.code,
            msg: decoded.msg,
            message: decoded.message,
            ...(decoded.meta === undefined ? {} : { meta: decoded.meta }),
            ...(decoded.requestId === undefined ? {} : { requestId: decoded.requestId }),
            status: response.status,
            kind: decoded.hasEnvelope ? undefined : 'http',
          },
          policy,
          method,
          path,
        )
      }

      const stale = sessionIsStale(state, session)
      const throwResult = (target: BusinessRequestError): Interpretation => {
        telemetry({
          type: 'request',
          phase: 'failure',
          method,
          path,
          code: target.code,
          status: response.status,
          kind: target.kind,
        })
        return { type: 'throw', error: target }
      }
      const replayResult = (kind: RetryKind, nextState: RequestState): Interpretation => {
        telemetry({
          type: 'retry',
          kind,
          code: error.code,
          attempt: nextState.attempts[kind] ?? 1,
          method,
          path,
        })
        return { type: 'replay', kind, state: nextState }
      }
      const allowed = (kind: RetryKind) => isRetryAllowed(kind, endpoint, requestPolicy)
      const spend = (kind: RetryKind): RequestState | null =>
        spendRetry(state, kind, {
          ...(options.maxTotalRetries === undefined
            ? {}
            : { maxTotalAttempts: options.maxTotalRetries }),
        })

      // 陈旧会话守卫：任何副作用（refresh / 重放 / cap / step-up / device / crypto / 清态 / notify）之前。
      // 迟到响应不做任何事，直接以原 code/meta 的 stale-session 错误 reject（不 toast）。
      if (stale) {
        const staleError = new BusinessRequestError({
          code: error.code,
          msg: error.msg,
          message: policy.message ?? rawEnvelopeMessage ?? error.message,
          ...(error.meta === undefined ? {} : { meta: error.meta }),
          ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
          ...(error.status === undefined ? {} : { status: error.status }),
          kind: 'stale-session',
          method,
          path,
        })
        telemetry({
          type: 'request',
          phase: 'failure',
          method,
          path,
          code: error.code,
          kind: 'stale-session',
        })
        return { type: 'throw', error: staleError }
      }

      const fail = async (): Promise<Interpretation> => {
        await notifyIfAllowed(error, policy, requestPolicy, endpoint)
        return throwResult(error)
      }

      const endSessionFor = async (
        reason: SessionEndInput['reason'],
        revoke: boolean,
        extra: { message?: string; kind?: ErrorKind } = {},
      ): Promise<BusinessRequestError> => {
        const result = await endCoordinator.end({
          reason,
          revoke,
          code: error.code,
          msg: error.msg,
          ...(error.meta === undefined ? {} : { meta: error.meta }),
          stale: false,
        })
        let next = error
        if (extra.message !== undefined) next = patchBusinessError(next, { message: extra.message })
        if (extra.kind !== undefined) next = patchBusinessError(next, { kind: extra.kind })
        if (result.ended) next = patchBusinessError(next, { sessionEnded: true })
        return next
      }

      const forbiddenFallback = async (
        reason: NonNullable<ResolvedCodePolicy['reason']>,
      ): Promise<Interpretation> => {
        let handled = false
        if (effects.onForbidden) {
          try {
            handled =
              (await effects.onForbidden({
                reason,
                code: error.code,
                msg: error.msg,
                ...(error.meta === undefined ? {} : { meta: error.meta }),
              })) === true
          } catch {
            handled = false
          }
        }
        if (!handled) await notifyIfAllowed(error, policy, requestPolicy, endpoint)
        return throwResult(error)
      }

      switch (policy.action) {
        case 'refresh': {
          if (!session || !allowed('refresh')) break
          const next = spend('refresh')
          if (!next) break
          try {
            await session.refresh()
            telemetry({ type: 'session', phase: 'refresh', code: error.code })
            return replayResult('refresh', next)
          } catch (refreshError) {
            return handleRefreshFailure(refreshError, error)
          }
        }

        case 'sign': {
          if (!session) break
          if (allowed('sign')) {
            const next = spend('sign')
            if (next) {
              try {
                if (policy.invalidateSignMaterial === true) {
                  await session.invalidateSignMaterial()
                  telemetry({ type: 'session', phase: 'sign-invalidated', code: error.code })
                }
                await session.ensureSignMaterial(policy.invalidateSignMaterial === true)
                return replayResult('sign', next)
              } catch (signError) {
                return throwResult(
                  isBusinessRequestError(signError)
                    ? signError
                    : patchBusinessError(error, {
                        kind: 'prepare',
                        message:
                          signError instanceof Error && signError.message
                            ? signError.message
                            : error.message,
                      }),
                )
              }
            }
          }
          if (options.signRetryExhausted !== 'business') {
            // canonical：签名重放耗尽（或端点禁止重签）→ 终态清态，避免「假登录」。
            // admin 首版传 signRetryExhausted:'business' 保留 legacy（只提示 + 抛错，不主动清态）。
            const ended = await endSessionFor('signature-invalid', false, {
              ...(policy.message === undefined ? {} : { message: policy.message }),
            })
            return throwResult(patchBusinessError(ended, { retryExhausted: 'sign' }))
          }
          break
        }

        case 'sessionKey': {
          // 40125：先 ensure 会话 P-256 key（challenge + PoP 登记，已 active 则幂等），再重放重签。
          // 不失效 v2 签名材料、不重取设备材料；无端口 / 失败 / 预算耗尽 → 落错（notify + 抛错）。
          if (!options.sessionKeyHeal || !allowed('sessionKey')) break
          const next = spend('sessionKey')
          if (!next) break
          try {
            await options.sessionKeyHeal.ensure()
            return replayResult('sessionKey', next)
          } catch (healError) {
            return throwResult(
              isBusinessRequestError(healError)
                ? healError
                : patchBusinessError(error, {
                    kind: 'session-key',
                    message:
                      healError instanceof Error && healError.message
                        ? healError.message
                        : error.message,
                  }),
            )
          }
        }

        case 'resign': {
          // 40126：同一 key / 同一份会话用新 timestamp + 新 nonce 重签一次；不换 key、不失效材料、
          // 不重取设备材料、不降级 v2、不清会话（耗尽也只 notify + 抛错；每次调用重新走 prepare/sign）。
          if (!allowed('resign')) break
          const next = spend('resign')
          if (!next) break
          return replayResult('resign', next)
        }

        case 'signVersionFallback': {
          // 40129（服务端明确 v3 不可用）或 v3/v3-pre 40112（旧服务端，V3R-06）。仅 auto 时由端口
          // 确认后切回 v2 并重放一次；force=3 / required 下端口应返回 false（不自动回退）。
          if (!options.signVersionFallback || !allowed('signVersionFallback')) break
          const next = spend('signVersionFallback')
          if (!next) break
          let switched = false
          try {
            switched =
              (await options.signVersionFallback.fallbackToV2({
                code: error.code,
                ...(error.meta === undefined ? {} : { meta: error.meta }),
              })) === true
          } catch {
            switched = false
          }
          if (switched) return replayResult('signVersionFallback', next)
          break
        }

        case 'refreshRace':
          // 40102 + revokeReason='rotate'：宽限期并发轮换，不终态、不清、不 revoke、不 notify。
          return throwResult(error)

        case 'cap': {
          if (!options.cap || !allowed('cap')) break
          const next = spend('cap')
          if (!next) break
          let solved = false
          try {
            solved = await options.cap.solve({
              code: error.code,
              ...(error.meta === undefined ? {} : { meta: error.meta }),
              usedToken: options.cap.getToken(),
            })
          } catch {
            solved = false
          }
          if (solved) return replayResult('cap', next)
          break
        }

        case 'stepUp': {
          if (!options.stepUp || !allowed('stepUp')) break
          const next = spend('stepUp')
          if (!next) break
          let verified: boolean | { ticket: string } = false
          try {
            const outcome = await options.stepUp.verify({
              ...(error.meta === undefined ? {} : { meta: error.meta }),
              code: error.code,
            })
            if (outcome === true) {
              verified = true
            } else if (
              typeof outcome === 'object' &&
              outcome !== null &&
              typeof outcome.ticket === 'string' &&
              outcome.ticket !== ''
            ) {
              verified = { ticket: outcome.ticket }
            } else {
              verified = false
            }
          } catch {
            verified = false
          }
          if (verified === true) return replayResult('stepUp', next)
          if (verified !== false) {
            // 一次性 ticket 仅附加到本次重放的 state；下一次重放（若仍 40119）预算已耗尽。
            return replayResult('stepUp', { ...next, sensitiveTicket: verified.ticket })
          }
          break
        }

        case 'deviceReset': {
          if (!options.deviceReset || !allowed('deviceReset')) break
          const next = spend('deviceReset')
          if (!next) break
          let reset = false
          try {
            await options.deviceReset.reset()
            reset = true
          } catch {
            reset = false
          }
          if (reset) return replayResult('deviceReset', next)
          // 自愈失败 → 回落 forbidden('device')（admin：/not-allowed?type=device）
          return forbiddenFallback('device')
        }

        case 'crypto': {
          if (!transforms?.recoverCrypto || !allowed('crypto')) break
          const next = spend('crypto')
          if (!next) break
          let recovered = false
          try {
            recovered = await transforms.recoverCrypto({ state: next, error, method, path })
          } catch {
            recovered = false
          }
          if (recovered) {
            telemetry({ type: 'crypto', phase: 'recovered', code: error.code })
            return replayResult('crypto', next)
          }
          break
        }

        case 'duplicateAuth': {
          const endAllowed = requestPolicy.endSession !== 'none' && endpoint.endSession !== 'none'
          if (!endAllowed) break
          if (!allowed('duplicateAuth')) break
          const next = spend('duplicateAuth')
          if (!next) break
          const ended = await endSessionFor(
            policy.endReason ?? 'duplicate-auth',
            policy.revoke !== false,
            {
              ...(policy.message === undefined ? {} : { message: policy.message }),
              kind: 'duplicate-auth',
            },
          )
          // 已自愈：文案由 onSessionExpired/端口负责（admin：warning），这里不再 notify。
          return throwResult(ended)
        }

        case 'terminal': {
          const endAllowed = requestPolicy.endSession !== 'none' && endpoint.endSession !== 'none'
          if (!endAllowed) return throwResult(error)
          const ended = await endSessionFor(
            policy.endReason ?? 'unauthenticated',
            policy.revoke === true,
            { ...(policy.message === undefined ? {} : { message: policy.message }) },
          )
          return throwResult(ended)
        }

        case 'mfaRequired':
          await safeCall(
            effects.onMfaRequired
              ? () =>
                  effects.onMfaRequired!({
                    code: error.code,
                    msg: error.msg,
                    ...(error.meta === undefined ? {} : { meta: error.meta }),
                  })
              : undefined,
          )
          return throwResult(error)

        case 'mfaVerifyFailed':
          await safeCall(
            effects.onMfaVerifyFailed
              ? () =>
                  effects.onMfaVerifyFailed!({
                    code: error.code,
                    msg: error.msg,
                    ...(error.meta === undefined ? {} : { meta: error.meta }),
                  })
              : undefined,
          )
          return throwResult(error)

        case 'accountLocked':
          await safeCall(
            effects.onAccountLocked
              ? () =>
                  effects.onAccountLocked!({
                    code: error.code,
                    msg: error.msg,
                    ...(error.meta === undefined ? {} : { meta: error.meta }),
                  })
              : undefined,
          )
          return throwResult(error)

        case 'forbidden':
          return forbiddenFallback(policy.reason ?? 'forbidden')

        case 'capability': {
          await safeCall(
            effects.onCapabilityDenied
              ? () =>
                  effects.onCapabilityDenied!({
                    code: error.code,
                    msg: error.msg,
                    ...(error.meta === undefined ? {} : { meta: error.meta }),
                  })
              : undefined,
          )
          return throwResult(error)
        }

        case 'rateLimited':
          return fail()

        case 'success':
          return { type: 'success', data: undefined }

        case 'business':
        default:
          return fail()
      }

      // 落空（预算耗尽 / 端口缺省 / 端点禁止 / 自愈失败）：统一 notify + 抛原错误。
      async function handleRefreshFailure(
        refreshError: unknown,
        originalError: BusinessRequestError,
      ): Promise<Interpretation> {
        const info = extractErrorInfo(refreshError)
        const refreshCode = info?.code
        const refreshMeta = info?.meta
        const effective =
          refreshCode !== undefined && refreshCode > 0
            ? resolveCodePolicy(refreshCode, options.profile, overrides, refreshMeta)
            : undefined

        // 40102-rotate：refresh 原语内部已重试一次；仍抛出则原样抛（不终态、不清、不 revoke、不 notify）。
        if (refreshCode === 40102 && refreshMeta?.revokeReason === 'rotate') {
          return throwResult(toRefreshError(refreshError, info, originalError, effective, true))
        }

        if (effective?.action === 'terminal' || effective?.action === 'duplicateAuth') {
          const alreadyEnded =
            isBusinessRequestError(refreshError) && refreshError.sessionEnded === true
          if (alreadyEnded) {
            return throwResult(refreshError)
          }
          const reason =
            effective.action === 'duplicateAuth'
              ? 'duplicate-auth'
              : (effective.endReason ?? 'unauthenticated')
          const revoke = effective.revoke === true
          const endedResult = await endCoordinator.end({
            reason,
            revoke,
            ...(refreshCode === undefined ? {} : { code: refreshCode }),
            ...(info?.msg === undefined ? {} : { msg: info.msg }),
            ...(refreshMeta === undefined ? {} : { meta: refreshMeta }),
            stale: false,
          })
          const rebuilt = toRefreshError(refreshError, info, originalError, effective, false)
          return throwResult(
            endedResult.ended ? patchBusinessError(rebuilt, { sessionEnded: true }) : rebuilt,
          )
        }

        // 其它（40101/40120 刷新接口自身、40122/CAP、网络/5xx）：保留会话，不 notify（嵌套请求已处理/静默）。
        return throwResult(toRefreshError(refreshError, info, originalError, effective, false))
      }

      function toRefreshError(
        refreshError: unknown,
        info: ReturnType<typeof extractErrorInfo>,
        originalError: BusinessRequestError,
        effective: ResolvedCodePolicy | undefined,
        _rotate: boolean,
      ): BusinessRequestError {
        if (isBusinessRequestError(refreshError)) {
          // 嵌套 refresh 请求已被同一套 override 解析过；若外层 refresh 失败矩阵的 policy 另有文案
          // （如 40102 的 Refresh Token Expired），以 policy 为准。
          return effective?.message !== undefined
            ? patchBusinessError(refreshError, { message: effective.message })
            : refreshError
        }
        const code = info?.code ?? 0
        return new BusinessRequestError({
          code,
          msg: info?.msg ?? originalError.msg,
          ...(effective?.message !== undefined
            ? { message: effective.message }
            : info?.message !== undefined
              ? { message: info.message }
              : {}),
          ...(info?.meta === undefined ? {} : { meta: info.meta }),
          ...(info?.requestId === undefined ? {} : { requestId: info.requestId }),
          kind: effective ? errorKindForPolicy(effective) : 'refresh',
          method,
          path,
          cause: refreshError,
        })
      }

      return fail()
    },

    async handleTransportError(error, context): Promise<Interpretation> {
      const method = context?.method ? context.method.toUpperCase() : undefined
      const path = context?.path ? splitUrl(context.path).path : undefined

      if (isCanceledError(error)) {
        return {
          type: 'throw',
          error: new BusinessRequestError({
            code: 0,
            msg: 'Canceled',
            message: 'Canceled',
            kind: 'canceled',
            ...(method === undefined ? {} : { method }),
            ...(path === undefined ? {} : { path }),
            cause: error,
          }),
        }
      }

      if (isBusinessRequestError(error)) {
        if (error.kind === 'prepare' && context?.policy?.notify !== 'none') {
          // admin 旧行为：请求准备失败走 catch 兜底提示（不主动清态）。
          const input: NotifyInput = {
            level: 'error',
            message: error.msg || error.message,
            code: 0,
            msg: error.msg || error.message,
            kind: 'prepare',
            ...(error.method === undefined ? {} : { method: error.method }),
            ...(error.path === undefined ? {} : { path: error.path }),
          }
          await safeCall(effects.notify ? () => effects.notify!(input) : undefined)
        }
        return { type: 'throw', error }
      }

      const candidate = error as {
        response?: { status?: unknown; data?: unknown }
        code?: unknown
        message?: unknown
      }
      if (
        candidate &&
        candidate.response &&
        typeof candidate.response.status === 'number' &&
        context?.state
      ) {
        return runtime.interpret(
          { status: candidate.response.status, body: candidate.response.data },
          {
            method: method ?? 'GET',
            path: path ?? '',
            ...(context.policy === undefined ? {} : { policy: context.policy }),
            ...(context.source === undefined ? {} : { source: context.source }),
            state: context.state,
          },
        )
      }

      const message =
        typeof candidate?.message === 'string' && candidate.message !== ''
          ? candidate.message
          : 'Network Error'
      const timeout =
        candidate?.code === 'ECONNABORTED' ||
        candidate?.code === 'ETIMEDOUT' ||
        /timeout/i.test(message)
      const network = message === 'Network Error' || candidate?.code === 'ERR_NETWORK'
      const kind: 'network' | 'timeout' | 'unknown' = timeout
        ? 'timeout'
        : network
          ? 'network'
          : 'unknown'

      await safeCall(
        effects.onTransportError
          ? () =>
              effects.onTransportError!({
                kind,
                error,
                message,
                ...(method === undefined ? {} : { method }),
                ...(path === undefined ? {} : { path }),
              })
          : undefined,
      )
      telemetry({
        type: 'request',
        phase: 'failure',
        kind: 'transport',
        ...(method === undefined ? {} : { method }),
        ...(path === undefined ? {} : { path }),
      })
      return {
        type: 'throw',
        error: new BusinessRequestError({
          code: 0,
          msg: message,
          message,
          kind: 'transport',
          ...(method === undefined ? {} : { method }),
          ...(path === undefined ? {} : { path }),
          cause: error,
        }),
      }
    },
  }

  return runtime
}

interface ExtractedErrorInfo {
  code?: number
  msg?: string
  message?: string
  meta?: Record<string, unknown>
  requestId?: string
  sessionEnded?: boolean
}

function extractErrorInfo(error: unknown): ExtractedErrorInfo | undefined {
  if (isBusinessRequestError(error)) {
    return {
      code: error.code,
      msg: error.msg,
      message: error.message,
      ...(error.meta === undefined ? {} : { meta: error.meta }),
      ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
      ...(error.sessionEnded === undefined ? {} : { sessionEnded: error.sessionEnded }),
    }
  }
  if (typeof error === 'object' && error !== null) {
    const candidate = error as {
      code?: unknown
      msg?: unknown
      message?: unknown
      meta?: unknown
    }
    const code = typeof candidate.code === 'number' ? candidate.code : undefined
    const msg = typeof candidate.msg === 'string' ? candidate.msg : undefined
    const message = typeof candidate.message === 'string' ? candidate.message : undefined
    const meta =
      typeof candidate.meta === 'object' && candidate.meta !== null
        ? (candidate.meta as Record<string, unknown>)
        : undefined
    if (code !== undefined || msg !== undefined || message !== undefined) {
      return {
        ...(code === undefined ? {} : { code }),
        ...(msg === undefined ? {} : { msg }),
        ...(message === undefined ? {} : { message }),
        ...(meta === undefined ? {} : { meta }),
      }
    }
  }
  return undefined
}
