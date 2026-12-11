import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { AuthGoogleStrategy } from '../google.strategy'

/**
 * P1（安全复审）：Google id_token 验签必须钉死 RS256，并拒绝
 * email_verified=false / 错 issuer / 错 audience。
 *
 * 这里用**真实 jose** 的 jwtVerify + 本地生成的 RSA 密钥。远程 JWKS 不 mock 模块，
 * 而是构造后把 strategy 的 `jwks` 字段换成公钥 JWK —— 共享测试预设是 `isolate: false`，
 * 模块级 `vi.mock('jose')` 会被其它文件的先加载打穿（全量跑时反而失效）。
 */

const CLIENT_ID = 'spec-google-client-id'
const ISSUER = 'https://accounts.google.com'

let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey']
let publicJwk: Awaited<ReturnType<typeof exportJWK>>

function createStrategy() {
  const strategy = new AuthGoogleStrategy(
    {
      get: (key: string) => (key === 'auth.google.clientId' ? CLIENT_ID : undefined),
    } as never,
    {} as never,
  )

  // 只替换 JWKS 来源；jwtVerify 与算法/claims 校验全部走真实实现
  ;(strategy as unknown as { jwks: unknown }).jwks = publicJwk
  return strategy
}

async function signToken(
  payload: Record<string, unknown>,
  options: { alg?: string; issuer?: string; audience?: string } = {},
) {
  const alg = options.alg ?? 'RS256'
  const builder = new SignJWT(payload)
    .setProtectedHeader({ alg, kid: 'spec-kid' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? CLIENT_ID)

  if (alg === 'HS256') {
    return builder.sign(new TextEncoder().encode('spec-symmetric-secret'))
  }
  return builder.sign(privateKey)
}

beforeAll(async () => {
  const keyPair = await generateKeyPair('RS256')
  privateKey = keyPair.privateKey
  publicJwk = await exportJWK(keyPair.publicKey)
})

describe('google strategy：RS256 + claims 校验（P1）', () => {
  it('合法 id_token → 返回 payload（sub/email/email_verified）', async () => {
    const strategy = createStrategy()
    const token = await signToken({
      sub: 'google-sub-1',
      email: 'a@example.com',
      email_verified: true,
    })

    const payload = await strategy.verify(token)

    expect(payload).toMatchObject({
      sub: 'google-sub-1',
      email: 'a@example.com',
      email_verified: true,
    })
  })

  it('email_verified=false → null（AUTHZ-10 不接受未验证邮箱）', async () => {
    const strategy = createStrategy()
    const token = await signToken({
      sub: 'google-sub-1',
      email: 'a@example.com',
      email_verified: false,
    })

    await expect(strategy.verify(token)).resolves.toBeNull()
  })

  it('错 issuer → null', async () => {
    const strategy = createStrategy()
    const token = await signToken(
      { sub: 'google-sub-1', email: 'a@example.com', email_verified: true },
      { issuer: 'https://evil.example.com' },
    )

    await expect(strategy.verify(token)).resolves.toBeNull()
  })

  it('错 audience → null', async () => {
    const strategy = createStrategy()
    const token = await signToken(
      { sub: 'google-sub-1', email: 'a@example.com', email_verified: true },
      { audience: 'another-client-id' },
    )

    await expect(strategy.verify(token)).resolves.toBeNull()
  })

  it('非 RS256（HS256 算法降级）→ null（algorithms 固定为 RS256）', async () => {
    const strategy = createStrategy()
    const token = await signToken(
      { sub: 'google-sub-1', email: 'a@example.com', email_verified: true },
      { alg: 'HS256' },
    )

    await expect(strategy.verify(token)).resolves.toBeNull()
  })

  it('缺 sub / 缺 email → null', async () => {
    const strategy = createStrategy()

    await expect(
      strategy.verify(await signToken({ email: 'a@example.com', email_verified: true })),
    ).resolves.toBeNull()
    await expect(
      strategy.verify(await signToken({ sub: 'google-sub-1', email_verified: true })),
    ).resolves.toBeNull()
  })
})
