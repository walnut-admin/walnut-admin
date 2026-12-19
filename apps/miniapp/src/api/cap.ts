import { SecurityRoutes } from '@walnut/contract'
import { isCapChallengeResponse, isCapRedeemResponse } from '@/utils/cap-protocol'
import { solveCurrentCapChallenge } from '@/utils/cap-solver'

/**
 * 小程序标准 CAP（cap.js）客户端（WXWebAssembly 适配 solver）。
 *
 * - raw HTTP 通道（challenge / redeem 响应是 cap.js 原生 body，**绕过统一信封解包**）；
 * - 请求带 `x-client-type=miniapp` / `x-device-id` / `X-Fingerprint`（无 auth、无签名）；
 * - token 只存内存（短时、不落盘、不打印日志）；并发求解单飞；
 * - 40111 / 40116 / 40117 由 axios 拦截器 `ensureFreshCapToken` 重放一次，CAP 端点自身不重试。
 */

export interface CapRawResponse {
  status: number
  data: unknown
}

export type CapRawRequest = (config: {
  method: 'GET' | 'POST'
  url: string
  data?: unknown
}) => Promise<CapRawResponse>

export type CapSolvePow = (
  challenge: { c: number; s: number; d: number },
  token: string,
) => Promise<number[]>

export interface CapClientDeps {
  rawRequest: CapRawRequest
  solvePow: CapSolvePow
}

export class CapSolveError extends Error {
  readonly code: 'CAP_UNAVAILABLE' | 'CAP_REJECTED' | 'CAP_MALFORMED'

  constructor(code: 'CAP_UNAVAILABLE' | 'CAP_REJECTED' | 'CAP_MALFORMED', message: string) {
    super(message)
    this.name = 'CapSolveError'
    this.code = code
  }
}

/** 生产 rawRequest 注入点：由 axios-client 注册（避免 cap ↔ axios-client 循环依赖）。 */
let configuredRawRequest: CapRawRequest | null = null

export function configureCapRawRequest(rawRequest: CapRawRequest): void {
  configuredRawRequest = rawRequest
}

function defaultRawRequest(config: {
  method: 'GET' | 'POST'
  url: string
  data?: unknown
}): Promise<CapRawResponse> {
  if (configuredRawRequest === null) {
    return Promise.reject(new CapSolveError('CAP_UNAVAILABLE', 'CAP raw request is not configured'))
  }
  return configuredRawRequest(config)
}

const defaultSolvePow: CapSolvePow = (challenge, token) =>
  solveCurrentCapChallenge(challenge, token)

export interface CapTokenClient {
  getToken: () => string | null
  /** 单飞求解并保存新 token（失败不写 token / 保留旧 token） */
  solve: () => Promise<string>
  /** 清掉当前 token（参数给出时仅当仍是该 token 才清，避免误清并发换到的新 token） */
  invalidate: (usedToken?: string | null) => void
  reset: () => void
}

export function createCapClient(deps: Partial<CapClientDeps> = {}): CapTokenClient {
  const rawRequest = deps.rawRequest ?? defaultRawRequest
  const solvePow = deps.solvePow ?? defaultSolvePow

  let token: string | null = null
  let pending: Promise<string> | null = null

  async function doSolve(): Promise<string> {
    const challengeRes = await rawRequest({
      method: 'POST',
      url: SecurityRoutes.CAP_CHALLENGE,
    })
    if (challengeRes.status < 200 || challengeRes.status >= 300) {
      throw new CapSolveError('CAP_UNAVAILABLE', `CAP challenge HTTP ${challengeRes.status}`)
    }
    if (!isCapChallengeResponse(challengeRes.data)) {
      throw new CapSolveError('CAP_MALFORMED', 'CAP challenge returned malformed body')
    }
    const challenge = challengeRes.data

    let solutions: number[]
    try {
      solutions = await solvePow(challenge.challenge, challenge.token)
    } catch (error) {
      throw new CapSolveError(
        'CAP_UNAVAILABLE',
        error instanceof Error ? error.message : 'CAP solver failed',
      )
    }

    const redeemRes = await rawRequest({
      method: 'POST',
      url: SecurityRoutes.CAP_REDEEM,
      data: { token: challenge.token, solutions },
    })
    if (redeemRes.status < 200 || redeemRes.status >= 300) {
      throw new CapSolveError('CAP_UNAVAILABLE', `CAP redeem HTTP ${redeemRes.status}`)
    }
    if (!isCapRedeemResponse(redeemRes.data)) {
      throw new CapSolveError('CAP_MALFORMED', 'CAP redeem returned malformed body')
    }
    if (redeemRes.data.success !== true) {
      throw new CapSolveError('CAP_REJECTED', redeemRes.data.message ?? 'CAP redeem rejected')
    }
    const redeemed = redeemRes.data.token
    if (typeof redeemed !== 'string' || redeemed.length === 0) {
      throw new CapSolveError('CAP_REJECTED', 'CAP redeem returned no token')
    }
    return redeemed
  }

  return {
    getToken: () => token,
    solve: () => {
      if (pending !== null) return pending
      pending = doSolve()
        .then((next) => {
          token = next
          return next
        })
        .finally(() => {
          pending = null
        })
      return pending
    },
    invalidate: (usedToken?: string | null) => {
      if (usedToken === undefined || token === usedToken) {
        token = null
      }
    },
    reset: () => {
      token = null
      pending = null
    },
  }
}

/** 生产单例（token 只存内存）。 */
export const capTokenClient: CapTokenClient = createCapClient()
