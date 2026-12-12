import { describe, expect, it } from 'vitest'
import {
  assertJwtKeyRingEnv,
  buildJwtKeyRing,
  formatJwtKeyRingSummary,
  parseJwtPreviousKeys,
  resolveJwtKey,
  WALNUT_JWT_DEFAULT_KID,
} from '../utils/jwt-key-ring'

/**
 * 2A（JWT key ring + kid）配置层单测。
 *
 * 解析口径：`JWT_*_PREVIOUS_KEYS=kid:secret;kid:secret`（base64 / hex 不含 `:` / `;`）。
 * 启动期必须拒掉：缺冒号、重复 kid、当前 kid 出现在 previous、kid 形态非法、
 * previous secret 过短。这些错误必须在启动时炸，而不是等到第一枚旧 token 验签失败。
 */

const SECRET_A = 'a'.repeat(32)
const SECRET_B = 'b'.repeat(32)

function validEnv() {
  return {
    JWT_ACCESS_TOKEN_SECRET: SECRET_A,
    JWT_ACCESS_TOKEN_KID: 'k2',
    JWT_ACCESS_TOKEN_PREVIOUS_KEYS: `k1:${SECRET_B}`,
    JWT_REFRESH_TOKEN_SECRET: SECRET_B,
    JWT_REFRESH_TOKEN_KID: 'r2',
    JWT_REFRESH_TOKEN_PREVIOUS_KEYS: `r1:${SECRET_A}`,
  }
}

describe('parseJwtPreviousKeys：kid:secret 列表', () => {
  it('合法列表 → 按顺序解析', () => {
    expect(parseJwtPreviousKeys(`k1:${SECRET_A};k2:${SECRET_B}`, 'TEST_KEYS')).toEqual([
      { kid: 'k1', secret: SECRET_A },
      { kid: 'k2', secret: SECRET_B },
    ])
  })

  it('未配置 / 空串 / 纯空白 → 空列表（阶段一单 key）', () => {
    expect(parseJwtPreviousKeys(undefined, 'TEST_KEYS')).toEqual([])
    expect(parseJwtPreviousKeys('', 'TEST_KEYS')).toEqual([])
    expect(parseJwtPreviousKeys('   ', 'TEST_KEYS')).toEqual([])
  })

  it('尾随分号（常见手写形态）→ 忽略空段', () => {
    expect(parseJwtPreviousKeys(`k1:${SECRET_A};`, 'TEST_KEYS')).toEqual([
      { kid: 'k1', secret: SECRET_A },
    ])
  })

  it('缺冒号 → 抛错且点名 env', () => {
    expect(() => parseJwtPreviousKeys(`k1-${SECRET_A}`, 'TEST_KEYS')).toThrow(/TEST_KEYS/)
  })

  it('kid 空 / 含非法字符 / 超长 → 抛错', () => {
    expect(() => parseJwtPreviousKeys(`:${SECRET_A}`, 'TEST_KEYS')).toThrow(/kid/)
    expect(() => parseJwtPreviousKeys(`bad kid:${SECRET_A}`, 'TEST_KEYS')).toThrow(/kid/)
    expect(() => parseJwtPreviousKeys(`k${'x'.repeat(16)}:${SECRET_A}`, 'TEST_KEYS')).toThrow(/kid/)
  })

  it('重复 kid → 抛错（未命中歧义）', () => {
    expect(() => parseJwtPreviousKeys(`k1:${SECRET_A};k1:${SECRET_B}`, 'TEST_KEYS')).toThrow(/重复/)
  })

  it('secret 过短 → 抛错（复用 32 字符下限口径）', () => {
    expect(() => parseJwtPreviousKeys(`k1:${'x'.repeat(31)}`, 'TEST_KEYS')).toThrow(/32/)
  })
})

describe('buildJwtKeyRing：当前 key + previous', () => {
  it('未设置 kid → 默认 default（阶段一/旧部署零配置）', () => {
    const ring = buildJwtKeyRing({
      kind: 'access',
      currentSecret: SECRET_A,
      previousKeys: undefined,
    })

    expect(ring.current).toEqual({ kid: WALNUT_JWT_DEFAULT_KID, secret: SECRET_A })
    expect(ring.previous).toEqual([])
  })

  it('当前 kid 出现在 previous → 抛错', () => {
    expect(() =>
      buildJwtKeyRing({
        kind: 'access',
        currentKid: 'k1',
        currentSecret: SECRET_A,
        previousKeys: `k1:${SECRET_B}`,
      }),
    ).toThrow(/previous/i)
  })

  it('当前 secret 缺失 → 抛错（fail-closed，不给空密钥签名）', () => {
    expect(() =>
      buildJwtKeyRing({ kind: 'access', currentKid: 'k1', currentSecret: undefined }),
    ).toThrow(/JWT_ACCESS_TOKEN_SECRET/)
  })

  it('kid 形态非法 → 抛错且点名对应 env', () => {
    expect(() =>
      buildJwtKeyRing({ kind: 'refresh', currentKid: 'bad kid', currentSecret: SECRET_A }),
    ).toThrow(/JWT_REFRESH_TOKEN_KID/)
  })
})

describe('resolveJwtKey：五态（current / previous / unknown / missing / expired 由验签层判）', () => {
  const ring = buildJwtKeyRing({
    kind: 'access',
    currentKid: 'k2',
    currentSecret: SECRET_A,
    previousKeys: `k1:${SECRET_B}`,
  })

  it('命中 current kid → current 状态', () => {
    expect(resolveJwtKey(ring, 'k2')).toMatchObject({
      state: 'current',
      key: { kid: 'k2', secret: SECRET_A },
    })
  })

  it('命中 previous kid → previous 状态（用于 jwt_old_kid_used）', () => {
    expect(resolveJwtKey(ring, 'k1')).toMatchObject({
      state: 'previous',
      key: { kid: 'k1', secret: SECRET_B },
    })
  })

  it('未知 kid → unknown 且无 key（受控拒绝）', () => {
    expect(resolveJwtKey(ring, 'nope')).toEqual({ state: 'unknown', key: null })
  })

  it('缺失 / 空 kid → current key + missing 状态（两阶段兼容）', () => {
    expect(resolveJwtKey(ring, undefined)).toMatchObject({
      state: 'missing',
      key: { kid: 'k2', secret: SECRET_A },
    })
    expect(resolveJwtKey(ring, '')).toMatchObject({ state: 'missing' })
  })
})

describe('assertJwtKeyRingEnv：启动失败面', () => {
  it('合法 env → 不抛', () => {
    expect(() => assertJwtKeyRingEnv(validEnv())).not.toThrow()
  })

  it('aT previous 与当前 kid 重复 → 启动失败', () => {
    expect(() =>
      assertJwtKeyRingEnv({ ...validEnv(), JWT_ACCESS_TOKEN_PREVIOUS_KEYS: `k2:${SECRET_B}` }),
    ).toThrow(/previous/i)
  })

  it('rT previous 含重复 kid → 启动失败', () => {
    expect(() =>
      assertJwtKeyRingEnv({
        ...validEnv(),
        JWT_REFRESH_TOKEN_PREVIOUS_KEYS: `r1:${SECRET_A};r1:${SECRET_B}`,
      }),
    ).toThrow(/重复/)
  })
})

describe('formatJwtKeyRingSummary：启动摘要只打印 kid 列表', () => {
  const summary = {
    access: { currentKid: 'k2', previousKids: ['k1'] },
    refresh: { currentKid: 'r2', previousKids: [] },
  }

  it('包含当前 / previous kid 与 TTL，不含 secret', () => {
    const line = formatJwtKeyRingSummary(summary, {
      accessTtlSeconds: 900,
      refreshTtlSeconds: 604800,
    })

    expect(line).toContain('[AuthKeys]')
    expect(line).toContain('access.currentKid=k2')
    expect(line).toContain('access.previousKids=k1')
    expect(line).toContain('refresh.currentKid=r2')
    expect(line).toContain('accessTtl=900s')
    expect(line).toContain('refreshTtl=604800s')
    expect(line).not.toContain(SECRET_A)
    expect(line).not.toContain(SECRET_B)
  })
})

/**
 * previous-keys 解析失败不得回显 secret。
 * 最常见误配是把旧 secret 整段写进 `JWT_*_PREVIOUS_KEYS`（漏 `kid:`）——
 * 错误文案只允许段序号 + 长度，不能把密钥打进 stderr / CI 日志。
 */
describe('parseJwtPreviousKeys：错误文案不泄漏 secret', () => {
  it('整段 secret（漏 kid:）→ 抛错但不回显 secret', () => {
    const secretOnly = 's'.repeat(48)

    let message = ''
    try {
      parseJwtPreviousKeys(secretOnly, 'TEST_KEYS')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }

    expect(message).toContain('TEST_KEYS')
    expect(message).toContain('第 1 段')
    expect(message).toContain(`length=${secretOnly.length}`)
    expect(message).not.toContain(secretOnly)
  })

  it('第二段误配 → 只报段序号，不把第一段的合法 secret 再带出来', () => {
    const badSegment = 'b'.repeat(40)

    expect(() => parseJwtPreviousKeys(`k1:${SECRET_A};${badSegment}`, 'TEST_KEYS')).toThrow(
      /第 2 段/,
    )

    try {
      parseJwtPreviousKeys(`k1:${SECRET_A};${badSegment}`, 'TEST_KEYS')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      expect(message).not.toContain(badSegment)
      expect(message).not.toContain(SECRET_A)
    }
  })
})
