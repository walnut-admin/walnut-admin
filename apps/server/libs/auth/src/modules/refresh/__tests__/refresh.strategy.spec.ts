import { JwtService } from '@nestjs/jwt'
import { describe, expect, it } from 'vitest'
import { JwtRefreshTokenStrategy } from '../refresh.strategy'

/**
 * 179346（2026-12-11 去重）：RT JWT 只认行级标识 `sid` / `jti`。
 *
 * 历史 RT（P1-2 签发，payload 里带 `realm` / `ct`）必须继续可验签 —— 升级窗口里
 * 存量会话不能因为删 claim 而集体 40101。strategy.validate 只取 sid/jti，多余
 * claim 忽略；端与域以 `auth_refresh_token` 行为权威。
 */

const REFRESH_SECRET = 'refresh-strategy-spec-secret-0123456789'

function createStrategy() {
  const configService = {
    get: (key: string) => (key === 'jwt.refresh.secret' ? REFRESH_SECRET : undefined),
  }

  return new JwtRefreshTokenStrategy(configService as never)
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
