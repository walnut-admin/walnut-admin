/**
 * 标准 CAP（cap.js）客户端协议纯逻辑（与 UI / HTTP 解耦）。
 *
 * 服务端（@cap.js/server 4.0.5）校验口径：
 *   salt = prng(`${token}${i}`, challenge.s)
 *   target = prng(`${token}${i}d`, challenge.d)
 *   求最小 n 使 sha256(salt + n) 的十六进制以 target 开头。
 * prng = FNV-1a(seed) 初始化 + xorshift32，逐 8 hex 拼接截断。
 */

export interface CapChallengeParams {
  /** 挑战数量 */
  c: number
  /** salt 长度 */
  s: number
  /** 难度（目标 hex 前缀长度） */
  d: number
}

export interface CapChallengeResponse {
  challenge: CapChallengeParams
  token: string
  expires?: number
}

export interface CapRedeemRequest {
  token: string
  solutions: number[]
}

export interface CapRedeemResponse {
  success?: boolean
  token?: string
  expires?: number
  message?: string
}

/** PoW 求解器端口：输入 salt/target，返回 nonce（BigInt 或安全整数 number）。 */
export type CapPowSolver = (salt: string, target: string) => bigint | number

/** 与服务端 @cap.js/server `prng` 逐字节一致。 */
export function capPrng(seed: string, length: number): string {
  function fnv1a(value: string): number {
    let hash = 2166136261
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index)
      hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
    }
    return hash >>> 0
  }

  let state = fnv1a(seed)
  let result = ''

  function next(): number {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }

  while (result.length < length) {
    result += next().toString(16).padStart(8, '0')
  }

  return result.substring(0, length)
}

function normalizeNonce(value: bigint | number): number {
  const big = typeof value === 'bigint' ? value : BigInt(value)
  if (big < 0n || big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('[miniapp] cap solution outside safe integer range')
  }
  return Number(big)
}

/**
 * 求解整组 challenge 的 solutions（按 c 个挑战顺序）。
 * `challenge.c` / `s` / `d` 非法时 fail-closed 抛错，不发残缺答案。
 */
export function solveCapChallenge(
  challenge: CapChallengeParams,
  token: string,
  solvePow: CapPowSolver,
): number[] {
  const { c, s, d } = challenge
  if (
    !Number.isInteger(c) ||
    c <= 0 ||
    c > 100 ||
    !Number.isInteger(s) ||
    s <= 0 ||
    !Number.isInteger(d) ||
    d <= 0 ||
    token.length === 0
  ) {
    throw new Error('[miniapp] invalid cap challenge parameters')
  }

  const solutions: number[] = []
  for (let index = 1; index <= c; index += 1) {
    const salt = capPrng(`${token}${index}`, s)
    const target = capPrng(`${token}${index}d`, d)
    solutions.push(normalizeNonce(solvePow(salt, target)))
  }

  return solutions
}

/** 校验 challenge / redeem 响应形状，坏数据 fail-closed。 */
export function isCapChallengeResponse(value: unknown): value is CapChallengeResponse {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const challenge = record.challenge
  if (challenge === null || typeof challenge !== 'object' || Array.isArray(challenge)) {
    return false
  }
  const params = challenge as Record<string, unknown>
  return (
    typeof record.token === 'string' &&
    record.token.length > 0 &&
    typeof params.c === 'number' &&
    typeof params.s === 'number' &&
    typeof params.d === 'number'
  )
}

export function isCapRedeemResponse(value: unknown): value is CapRedeemResponse {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
