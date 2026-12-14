import { JwtService } from '@nestjs/jwt'
import { JwtKeyRingService } from '@walnut-server/token'
import { describe, expect, it, vi } from 'vitest'
import { JwtRefreshTokenStrategy } from '../refresh.strategy'

/**
 * 179346（去重）：RT JWT 只认行级标识 `sid` / `jti`。
 * 历史 RT（签发，payload 里带 `realm` / `ct`）必须继续可验签 —— 升级窗口里
 * 存量会话不能因为删 claim 而集体 40101。strategy.validate 只取 sid/jti，多余
 * claim 忽略；端与域以 `auth_refresh_token` 行为权威。
 *
 * 2A：验签从单 secret 换成 key ring 的 `secretOrKeyProvider`，按 header `kid` 选 key。
 */

const REFRESH_SECRET = 'refresh-strategy-spec-secret-0123456789'
const REFRESH_PREVIOUS_SECRET = 'refresh-strategy-spec-previous-secret-0123'

function createKeyRing(previousKeys = `r1:${REFRESH_PREVIOUS_SECRET}`): JwtKeyRingService {
  const values: Record<string, unknown> = {
    // JwtKeyRingService 在构造期同时构建 AT / RT 两套 ring（应用恒有两者）
    'jwt.access.secret': 'refresh-strategy-spec-access-secret-0123456',
    'jwt.access.expire': 3600,
    'jwt.access.kid': 'a1',
    'jwt.refresh.secret': REFRESH_SECRET,
    'jwt.refresh.expire': 3600,
    'jwt.refresh.kid': 'r2',
    'jwt.refresh.previousKeys': previousKeys,
  }

  return new JwtKeyRingService(new JwtService({}), {
    get: (key: string) => values[key],
  } as never)
}

function createStrategy(previousKeys?: string) {
  return new JwtRefreshTokenStrategy(createKeyRing(previousKeys))
}

describe('jwtRefreshTokenStrategy：旧 RT 多 claim 兼容', () => {
  it('旧 RT（带 realm / ct）仍可验签，validate 只返回 sid / jti', async () => {
    const legacyToken = await new JwtService({}).signAsync(
      { jti: 'legacy-jti', sid: 'legacy-sid', realm: 'admin', ct: 'admin-web' },
      { secret: REFRESH_SECRET, expiresIn: '1h' },
    )

    const payload = await new JwtService({}).verifyAsync<{
      jti: string
      sid: string
      realm?: string
      ct?: string
    }>(legacyToken, { secret: REFRESH_SECRET, ignoreExpiration: true })

    expect(payload.realm).toBe('admin')
    expect(payload.ct).toBe('admin-web')

    const validated = await createStrategy().validate(payload)
    expect(validated).toEqual({ sid: 'legacy-sid', jti: 'legacy-jti' })
    expect(validated).not.toHaveProperty('realm')
    expect(validated).not.toHaveProperty('ct')
  })

  it('新 RT（只有 jti / sid）原样通过', async () => {
    const validated = await createStrategy().validate({
      jti: 'new-jti',
      sid: 'new-sid',
    })

    expect(validated).toEqual({ sid: 'new-sid', jti: 'new-jti' })
  })
})

describe('jwtRefreshTokenStrategy：2A 按 kid 选 RT key', () => {
  function providerOf(strategy: JwtRefreshTokenStrategy) {
    return (
      strategy as unknown as {
        _secretOrKeyProvider: (
          request: unknown,
          rawJwtToken: string,
          done: (error: unknown, secret?: string) => void,
        ) => void
      }
    )._secretOrKeyProvider
  }

  it('previous kid → previous secret（旧 RT 行在保留期内可刷新）', async () => {
    const token = await new JwtService({}).signAsync(
      { jti: 'j', sid: 's' },
      { secret: REFRESH_PREVIOUS_SECRET, keyid: 'r1' },
    )
    const done = vi.fn()

    providerOf(createStrategy())({}, token, done)

    expect(done).toHaveBeenCalledWith(null, REFRESH_PREVIOUS_SECRET)
  })

  it('缺 kid 的旧 RT → current secret（阶段一兼容）', async () => {
    const token = await new JwtService({}).signAsync(
      { jti: 'j', sid: 's' },
      { secret: REFRESH_SECRET },
    )
    const done = vi.fn()

    providerOf(createStrategy())({}, token, done)

    expect(done).toHaveBeenCalledWith(null, REFRESH_SECRET)
  })

  it('未知 kid → done(Error)，由 JwtRefreshGuard 收敛为 40102（不新增契约码）', async () => {
    const token = await new JwtService({}).signAsync(
      { jti: 'j', sid: 's' },
      { secret: REFRESH_SECRET, keyid: 'r404' },
    )
    const done = vi.fn()

    providerOf(createStrategy())({}, token, done)

    expect(done.mock.calls[0]?.[0]).toBeInstanceOf(Error)
    expect(done.mock.calls[0]?.[0]?.message).toMatch(/unknown kid/i)
  })

  it('无 kid 的 pre-ring RT + 已切 current → 只拿 current secret，验签失败（轮换必须等切换前闸）', async () => {
    const preRingToken = await new JwtService({}).signAsync(
      { jti: 'j', sid: 's' },
      { secret: REFRESH_PREVIOUS_SECRET },
    )
    const done = vi.fn()

    providerOf(createStrategy())({}, preRingToken, done)

    // 无 kid 只回落 current（previous 保护不到它）—— 这正是 RT current 切换前
    // 必须等 `jwt_kid_missing{kind=refresh}` 归零的原因。
    expect(done).toHaveBeenCalledWith(null, REFRESH_SECRET)
    await expect(
      new JwtService({}).verifyAsync(preRingToken, { secret: REFRESH_SECRET }),
    ).rejects.toThrow()
  })
})
