import { Logger } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { describe, expect, it, vi } from 'vitest'
import { JwtKeyRingService } from '../key-ring.service'

/**
 * 2A（JWT key ring + kid）：token lib 的 key ring 服务。
 *
 * 覆盖五态：current / previous / unknown / missing（无 kid 的老 token）/ expired
 * （token 自身过期由 verifyAccessToken 判，本文件只钉 key 选择面）。
 * unknown / missing / old 三个事件必须落 `[AuthMetrics]`，且日志行不含 secret。
 */

const ACCESS_CURRENT = 'key-ring-spec-access-current-0123456789'
const ACCESS_PREVIOUS = 'key-ring-spec-access-previous-0123456789'
const REFRESH_CURRENT = 'key-ring-spec-refresh-current-0123456789'
const REFRESH_PREVIOUS = 'key-ring-spec-refresh-previous-0123456789'

function configMap(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'jwt.access.secret': ACCESS_CURRENT,
    'jwt.access.expire': 900,
    'jwt.access.kid': 'k2',
    'jwt.access.previousKeys': `k1:${ACCESS_PREVIOUS}`,
    'jwt.refresh.secret': REFRESH_CURRENT,
    'jwt.refresh.expire': 604800,
    'jwt.refresh.kid': 'r2',
    'jwt.refresh.previousKeys': `r1:${REFRESH_PREVIOUS}`,
    ...overrides,
  }
}

function createService(overrides: Record<string, unknown> = {}) {
  const values = configMap(overrides)
  const configService = { get: (key: string) => values[key] }
  return new JwtKeyRingService(new JwtService({}), configService as never)
}

async function sign(
  payload: object,
  options: { secret: string; keyid?: string; expiresIn?: string },
): Promise<string> {
  return new JwtService({}).signAsync(payload, options as never)
}

describe('jwtKeyRingService：签发 key 与摘要', () => {
  it('当前签发 key = current（AT/RT 各自独立 kid 命名空间）', () => {
    const service = createService()

    expect(service.getAccessSigningKey()).toEqual({ kid: 'k2', secret: ACCESS_CURRENT })
    expect(service.getRefreshSigningKey()).toEqual({ kid: 'r2', secret: REFRESH_CURRENT })
  })

  it('摘要只有 kid 列表与数量，不含 secret', () => {
    const service = createService()
    const summary = service.getSummary()

    expect(summary).toEqual({
      access: { currentKid: 'k2', previousKids: ['k1'] },
      refresh: { currentKid: 'r2', previousKids: ['r1'] },
    })
    expect(JSON.stringify(summary)).not.toContain(ACCESS_CURRENT)
    expect(JSON.stringify(summary)).not.toContain(ACCESS_PREVIOUS)
    expect(JSON.stringify(summary)).not.toContain(REFRESH_CURRENT)
  })
})

describe('jwtKeyRingService：按 header kid 选 key（AT）', () => {
  it('current kid → current secret', async () => {
    const service = createService()
    const token = await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT, keyid: 'k2' })

    expect(service.resolveAccessTokenKey(token)).toMatchObject({
      state: 'current',
      key: { kid: 'k2', secret: ACCESS_CURRENT },
    })
  })

  it('previous kid → previous secret', async () => {
    const service = createService()
    const token = await sign({ userId: 'u1' }, { secret: ACCESS_PREVIOUS, keyid: 'k1' })

    expect(service.resolveAccessTokenKey(token)).toMatchObject({
      state: 'previous',
      key: { kid: 'k1', secret: ACCESS_PREVIOUS },
    })
  })

  it('unknown kid → unknown + null key（不回落 current）', async () => {
    const service = createService()
    const token = await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT, keyid: 'k404' })

    expect(service.resolveAccessTokenKey(token)).toEqual({ state: 'unknown', key: null })
  })

  it('无 kid 的老 token → current key + missing（两阶段上线兼容）', async () => {
    const service = createService()
    const token = await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT })

    expect(service.resolveAccessTokenKey(token)).toMatchObject({
      state: 'missing',
      key: { kid: 'k2', secret: ACCESS_CURRENT },
    })
  })

  it('无 kid 且用 previous secret 签发 → current key 验签失败（旧 token 的兼容边界）', async () => {
    const service = createService()
    const token = await sign({ userId: 'u1' }, { secret: ACCESS_PREVIOUS })

    expect(service.resolveAccessTokenKey(token)).toMatchObject({
      state: 'missing',
      key: { kid: 'k2', secret: ACCESS_CURRENT },
    })
  })

  it('非 JWT 垃圾串 → current key + missing（交给验签层拒绝）', () => {
    const service = createService()

    expect(service.resolveAccessTokenKey('garbage-not-a-jwt')).toMatchObject({
      state: 'missing',
      key: { kid: 'k2', secret: ACCESS_CURRENT },
    })
  })
})

describe('jwtKeyRingService：按 header kid 选 key（RT，独立 ring）', () => {
  it('current / previous / unknown / missing 四态', async () => {
    const service = createService()

    expect(
      service.resolveRefreshTokenKey(
        await sign({ jti: 'j', sid: 's' }, { secret: REFRESH_CURRENT, keyid: 'r2' }),
      ).state,
    ).toBe('current')
    expect(
      service.resolveRefreshTokenKey(
        await sign({ jti: 'j', sid: 's' }, { secret: REFRESH_PREVIOUS, keyid: 'r1' }),
      ),
    ).toMatchObject({ state: 'previous', key: { secret: REFRESH_PREVIOUS } })
    expect(
      service.resolveRefreshTokenKey(
        await sign({ jti: 'j', sid: 's' }, { secret: REFRESH_CURRENT, keyid: 'k2' }),
      ),
    ).toEqual({ state: 'unknown', key: null })
    expect(
      service.resolveRefreshTokenKey(
        await sign({ jti: 'j', sid: 's' }, { secret: REFRESH_CURRENT }),
      ),
    ).toMatchObject({ state: 'missing', key: { kid: 'r2' } })
  })
})

describe('jwtKeyRingService：[AuthMetrics] 事件（不含 secret）', () => {
  async function warnLines(run: (service: JwtKeyRingService) => Promise<void> | void) {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      await run(createService())
      return warnSpy.mock.calls.flatMap((call) => call.map(String)).join('\n')
    } finally {
      warnSpy.mockRestore()
    }
  }

  it('previous 命中 → jwt_old_kid_used', async () => {
    const lines = await warnLines(async (service) => {
      service.resolveAccessTokenKey(
        await sign({ userId: 'u1' }, { secret: ACCESS_PREVIOUS, keyid: 'k1' }),
      )
    })

    expect(lines).toContain('[AuthMetrics] jwt_old_kid_used')
    expect(lines).not.toContain(ACCESS_PREVIOUS)
  })

  it('unknown kid → jwt_kid_unknown', async () => {
    const lines = await warnLines(async (service) => {
      service.resolveAccessTokenKey(
        await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT, keyid: 'k404' }),
      )
    })

    expect(lines).toContain('[AuthMetrics] jwt_kid_unknown')
    expect(lines).not.toContain(ACCESS_CURRENT)
  })

  it('无 kid → jwt_kid_missing', async () => {
    const lines = await warnLines(async (service) => {
      service.resolveAccessTokenKey(await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT }))
    })

    expect(lines).toContain('[AuthMetrics] jwt_kid_missing')
    expect(lines).not.toContain(ACCESS_CURRENT)
  })

  it('current kid 命中 → 不打任何 kid 事件（正常路径静默）', async () => {
    const lines = await warnLines(async (service) => {
      service.resolveAccessTokenKey(
        await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT, keyid: 'k2' }),
      )
    })

    expect(lines).not.toContain('[AuthMetrics] jwt_')
  })
})

describe('jwtKeyRingService：passport secretOrKeyProvider', () => {
  it('命中 kid → done(null, secret)；unknown → done(Error)', async () => {
    const service = createService()
    const provider = service.createSecretOrKeyProvider('access')

    const known = vi.fn()
    provider({}, await sign({ userId: 'u1' }, { secret: ACCESS_PREVIOUS, keyid: 'k1' }), known)
    expect(known).toHaveBeenCalledWith(null, ACCESS_PREVIOUS)

    const unknown = vi.fn()
    provider({}, await sign({ userId: 'u1' }, { secret: ACCESS_CURRENT, keyid: 'k404' }), unknown)
    const error = unknown.mock.calls[0]?.[0] as Error
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toMatch(/unknown kid/i)
  })
})
