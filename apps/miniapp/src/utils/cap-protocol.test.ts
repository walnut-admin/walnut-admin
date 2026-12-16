import { describe, expect, it } from 'vitest'
import {
  capPrng,
  isCapChallengeResponse,
  isCapRedeemResponse,
  solveCapChallenge,
} from './cap-protocol'

describe('capPrng（与 @cap.js/server 同口径）', () => {
  it('定向 hex、长度截断、同 seed 稳定', () => {
    const first = capPrng('token1', 16)
    expect(first).toMatch(/^[0-9a-f]{16}$/)
    expect(capPrng('token1', 16)).toBe(first)
    expect(capPrng('token1', 8)).toBe(first.slice(0, 8))
    expect(capPrng('token2', 16)).not.toBe(first)
    expect(capPrng('x', 0)).toBe('')
  })
})

describe('solveCapChallenge', () => {
  it('按 1..c 顺序生成 salt/target 并收集 nonce（BigInt → number）', () => {
    const seen: Array<{ index: string; salt: string; target: string }> = []
    const solutions = solveCapChallenge({ c: 3, s: 8, d: 2 }, 'tok', (salt, target) => {
      seen.push({ index: String(seen.length + 1), salt, target })
      return BigInt(seen.length)
    })

    expect(solutions).toEqual([1, 2, 3])
    expect(seen).toHaveLength(3)
    for (let index = 1; index <= 3; index += 1) {
      expect(seen[index - 1]?.salt).toBe(capPrng(`tok${index}`, 8))
      expect(seen[index - 1]?.target).toBe(capPrng(`tok${index}d`, 2))
    }
  })

  it('非法 challenge 参数 / 超安全整数 nonce fail-closed', () => {
    for (const challenge of [
      { c: 0, s: 8, d: 2 },
      { c: 1, s: 0, d: 2 },
      { c: 1, s: 8, d: 0 },
      { c: 101, s: 8, d: 2 },
      { c: 1.5, s: 8, d: 2 },
    ]) {
      expect(() => solveCapChallenge(challenge, 'tok', () => 1), JSON.stringify(challenge)).toThrow(
        /invalid cap challenge/,
      )
    }
    expect(() => solveCapChallenge({ c: 1, s: 8, d: 2 }, '', () => 1)).toThrow(/invalid/)
    expect(() =>
      solveCapChallenge({ c: 1, s: 8, d: 2 }, 'tok', () => BigInt(Number.MAX_SAFE_INTEGER) + 1n),
    ).toThrow(/safe integer/)
  })

  it('challenge / redeem 响应形状守卫', () => {
    expect(isCapChallengeResponse({ challenge: { c: 10, s: 16, d: 4 }, token: 't' })).toBe(true)
    expect(isCapChallengeResponse({ challenge: { c: 10, s: 16, d: 4 }, token: '' })).toBe(false)
    expect(isCapChallengeResponse({ challenge: null, token: 't' })).toBe(false)
    expect(isCapChallengeResponse({ challenge: { c: 10, s: 16 }, token: 't' })).toBe(false)
    expect(isCapChallengeResponse(null)).toBe(false)
    expect(isCapRedeemResponse({ success: true, token: 'a:b' })).toBe(true)
    expect(isCapRedeemResponse([])).toBe(false)
  })
})
