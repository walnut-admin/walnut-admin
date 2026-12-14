import { Buffer } from 'node:buffer'
import { JwtService } from '@nestjs/jwt'
import { Role, RoleMode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { JwtKeyRingService } from '../key-ring.service'
import { AppTokenService } from '../token.service'

/**
 * F-02（socket 握手验签）配套单测：verifyAccessToken 必须走 verifyAsync
 * （验签名 + 过期），任何校验失败一律返回 null —— 与 decodeAccessToken
 * （只 Base64 解码、不验签）形成对照。伪造 token / 过期 token 在这里必须红。
 */

const ACCESS_SECRET = 'token-service-spec-access-secret'
const REFRESH_SECRET = 'token-service-spec-refresh-secret'
const ACCESS_PREVIOUS_SECRET = 'token-service-spec-access-previous-secret'
const REFRESH_PREVIOUS_SECRET = 'token-service-spec-refresh-previous-secret'
const ACCESS_KID = 'spec-a2'
const ACCESS_PREVIOUS_KID = 'spec-a1'
const REFRESH_KID = 'spec-r2'
const REFRESH_PREVIOUS_KID = 'spec-r1'

function createConfigMap(): Record<string, unknown> {
  return {
    'jwt.access.secret': ACCESS_SECRET,
    'jwt.access.expire': 3600,
    'jwt.access.kid': ACCESS_KID,
    'jwt.access.previousKeys': `${ACCESS_PREVIOUS_KID}:${ACCESS_PREVIOUS_SECRET}`,
    'jwt.refresh.secret': REFRESH_SECRET,
    'jwt.refresh.expire': 3600,
    'jwt.refresh.kid': REFRESH_KID,
    'jwt.refresh.previousKeys': `${REFRESH_PREVIOUS_KID}:${REFRESH_PREVIOUS_SECRET}`,
  }
}

function createService(overrides: Record<string, unknown> = {}): {
  service: AppTokenService
  keyRing: JwtKeyRingService
} {
  const values = { ...createConfigMap(), ...overrides }
  const configService = { get: (key: string) => values[key] }
  const jwtService = new JwtService({ secret: ACCESS_SECRET })
  const keyRing = new JwtKeyRingService(jwtService, configService as never)

  return {
    service: new AppTokenService(jwtService, configService as never, keyRing),
    keyRing,
  }
}

function makePayload() {
  return {
    userId: 'spec-user',
    userName: 'spec',
    roleIds: [],
    roleNames: [Role.ADMIN],
    currentRole: 'role-1',
    roleMode: RoleMode.SWITCH,
    currentRoleName: Role.ADMIN,
    mfaSetup: false,
    mfaVerified: false,
    sid: 'spec-sid',
  }
}

describe('appTokenService.verifyAccessToken（F-02 验签）', () => {
  it('正确 secret 签发的有效 token → 返回 payload', async () => {
    const { service } = createService()

    const payload = await service.verifyAccessToken(
      await service.generateJwtAccessToken(makePayload()),
    )

    expect(payload?.userId).toBe('spec-user')
    expect(payload?.sid).toBe('spec-sid')
  })

  it('自编 payload + 错误 secret 签名（伪造 token）→ null', async () => {
    const { service } = createService()
    const forged = await new JwtService({ secret: 'attacker-secret' }).signAsync(makePayload())

    await expect(service.verifyAccessToken(forged)).resolves.toBeNull()
  })

  it('篡改 payload 段（签名不匹配）→ null', async () => {
    const { service } = createService()
    const token = await service.generateJwtAccessToken(makePayload())
    const parts = token.split('.')
    const tail = parts[1]?.slice(-2)
    parts[1] = parts[1]?.slice(0, -2) + (tail === 'AA' ? 'BB' : 'AA')

    await expect(service.verifyAccessToken(parts.join('.'))).resolves.toBeNull()
  })

  it('过期真 token（正确 secret、exp 在过去）→ null', async () => {
    const { service } = createService()
    const expired = await new JwtService({ secret: ACCESS_SECRET }).signAsync(makePayload(), {
      expiresIn: '-10s',
    })

    await expect(service.verifyAccessToken(expired)).resolves.toBeNull()
  })

  it('非 JWT 垃圾串 → null（不抛出）', async () => {
    const { service } = createService()

    await expect(service.verifyAccessToken('garbage-not-a-jwt')).resolves.toBeNull()
  })

  it('同一 secret 但 HS512 签发的 token → null（验签算法钉死 HS256）', async () => {
    const { service } = createService()
    const hs512 = await new JwtService({}).signAsync(makePayload(), {
      secret: ACCESS_SECRET,
      algorithm: 'HS512',
    })

    await expect(service.verifyAccessToken(hs512)).resolves.toBeNull()
  })

  it('伪造 header alg=HS512（签名仍是 HS256 口径）→ null', async () => {
    const { service } = createService()
    const token = await service.generateJwtAccessToken(makePayload())
    const [header = '', payload = '', signature = ''] = token.split('.')
    const forgedHeader = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(header, 'base64url').toString()), alg: 'HS512' }),
    ).toString('base64url')

    await expect(
      service.verifyAccessToken([forgedHeader, payload, signature].join('.')),
    ).resolves.toBeNull()
  })
})

describe('appTokenService.generateJwtAccessToken：新 AT 必须带 sid', () => {
  it('缺 sid / 空 sid 的 payload 拒绝签发（否则签出的 AT 恒 40101）', async () => {
    const { service } = createService()

    await expect(
      service.generateJwtAccessToken({
        ...makePayload(),
        sid: undefined,
      } as unknown as IWalnutAdminIssuedAccessTokenPayload),
    ).rejects.toThrow(/sid/)
    await expect(service.generateJwtAccessToken({ ...makePayload(), sid: '' })).rejects.toThrow(
      /sid/,
    )
  })

  it('滚动升级窗口里的旧 AT（无 sid）仍可验签 —— 兼容性不在签发侧收紧', async () => {
    const { service } = createService()
    const legacy = await new JwtService({ secret: ACCESS_SECRET }).signAsync({
      ...makePayload(),
      sid: undefined,
    })

    const payload = await service.verifyAccessToken(legacy)

    expect(payload?.userId).toBe('spec-user')
    expect(payload?.sid).toBeUndefined()
  })
})

describe('appTokenService.generateJwtRefreshToken（179346 去重）', () => {
  it('签发的 RT JWT 只含 jti / sid，不再携带 realm / ct', async () => {
    const { service } = createService()
    const token = await service.generateJwtRefreshToken('spec-jti', 'spec-sid')

    const payload = await new JwtService({}).verifyAsync<Record<string, unknown>>(token, {
      secret: REFRESH_SECRET,
    })

    expect(payload).toMatchObject({ jti: 'spec-jti', sid: 'spec-sid' })
    expect(payload).not.toHaveProperty('realm')
    expect(payload).not.toHaveProperty('ct')
  })
})

describe('appTokenService：2A 签发带 kid（AT / RT 各自 key ring）', () => {
  it('aT header kid = 当前 access kid；payload 仍只由入参决定', async () => {
    const { service } = createService()
    const token = await service.generateJwtAccessToken(makePayload())
    const decoded = new JwtService({}).decode(token, {
      complete: true,
    }) as unknown as { header: Record<string, unknown>; payload: Record<string, unknown> }

    expect(decoded.header.kid).toBe(ACCESS_KID)
    expect(decoded.header.alg).toBe('HS256')
    expect(decoded.payload).toMatchObject({ userId: 'spec-user', sid: 'spec-sid' })
  })

  it('rT header kid = 当前 refresh kid（不与 AT 混用命名空间）', async () => {
    const { service } = createService()
    const token = await service.generateJwtRefreshToken('spec-jti', 'spec-sid')
    const decoded = new JwtService({}).decode(token, {
      complete: true,
    }) as unknown as { header: Record<string, unknown> }

    expect(decoded.header.kid).toBe(REFRESH_KID)
  })
})

describe('appTokenService.verifyAccessToken：2A 五态 kid', () => {
  it('current kid → 通过', async () => {
    const { service } = createService()
    const token = await new JwtService({}).signAsync(makePayload(), {
      secret: ACCESS_SECRET,
      keyid: ACCESS_KID,
    })

    await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
      userId: 'spec-user',
    })
  })

  it('previous kid → 通过（旧 key 保留期内）', async () => {
    const { service } = createService()
    const token = await new JwtService({}).signAsync(makePayload(), {
      secret: ACCESS_PREVIOUS_SECRET,
      keyid: ACCESS_PREVIOUS_KID,
    })

    await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
      userId: 'spec-user',
    })
  })

  it('unknown kid → null（不回落 current，不新增契约码）', async () => {
    const { service } = createService()
    const token = await new JwtService({}).signAsync(makePayload(), {
      secret: ACCESS_SECRET,
      keyid: 'k404',
    })

    await expect(service.verifyAccessToken(token)).resolves.toBeNull()
  })

  it('missing kid + current secret（阶段一/旧 token）→ 通过', async () => {
    const { service } = createService()
    const token = await new JwtService({}).signAsync(makePayload(), { secret: ACCESS_SECRET })

    await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
      userId: 'spec-user',
    })
  })

  it('previous key 签发但 token 已过期 → null（expired 态）', async () => {
    const { service } = createService()
    const token = await new JwtService({}).signAsync(makePayload(), {
      secret: ACCESS_PREVIOUS_SECRET,
      keyid: ACCESS_PREVIOUS_KID,
      expiresIn: '-10s',
    })

    await expect(service.verifyAccessToken(token)).resolves.toBeNull()
  })

  it('从 ring 退役 previous key 后，该 kid 的 token → null（轮换演练的拒绝面）', async () => {
    const { service } = createService({ 'jwt.access.previousKeys': undefined })
    const token = await new JwtService({}).signAsync(makePayload(), {
      secret: ACCESS_PREVIOUS_SECRET,
      keyid: ACCESS_PREVIOUS_KID,
    })

    await expect(service.verifyAccessToken(token)).resolves.toBeNull()
  })
})
