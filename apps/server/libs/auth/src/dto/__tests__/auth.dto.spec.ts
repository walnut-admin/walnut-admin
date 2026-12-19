import type { AuthSuccessDTO, AuthTokenRotationDTO } from '../auth.dto'
import { instanceToPlain } from 'class-transformer'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  AuthSuccessDTO as AuthSuccessDTOValue,
  AuthTokenRotationDTO as AuthTokenRotationDTOValue,
} from '../auth.dto'

/**
 * 登录响应与令牌轮换响应是**两种 wire 形状**：
 * - 登录（OPAQUE / OTP / Google）：`accessToken` + `sessionKey`（会话签名根密钥只在登录回来一次）；
 * - 轮换（refresh / MFA / TOTP / WebAuthn）：`accessToken`（+ 非浏览器端的 `refreshToken` / `clientType`），
 *   **没有** `sessionKey` —— 会话键由服务端会话记录持有，轮换不会重新下发。
 *
 * 旧实现让轮换端点复用 `AuthSuccessDTO`，schema 把 `sessionKey` 标成 required，
 * 与四个轮换端点的真实响应形状不一致。
 */
describe('auth 响应 DTO：登录 vs 轮换', () => {
  it('类型面：只有登录 DTO 声明 sessionKey，轮换 DTO 没有该属性', () => {
    expectTypeOf<AuthSuccessDTO>().toHaveProperty('sessionKey')
    expectTypeOf<AuthSuccessDTO['sessionKey']>().toEqualTypeOf<string>()
    expectTypeOf<AuthTokenRotationDTO>().not.toHaveProperty('sessionKey')
  })

  it('authTokenRotationDTO 不携带 sessionKey', () => {
    const dto = new AuthTokenRotationDTOValue({ accessToken: 'at' })

    expect('sessionKey' in dto).toBe(false)
    expect(dto).toEqual({ accessToken: 'at' })
  })

  it('authTokenRotationDTO 仍表达非浏览器端的 refreshToken / clientType', () => {
    const dto = new AuthTokenRotationDTOValue({
      accessToken: 'at',
      refreshToken: 'jti',
      clientType: 'miniapp',
    })

    expect(dto).toMatchObject({ accessToken: 'at', refreshToken: 'jti', clientType: 'miniapp' })
  })

  it('authSuccessDTO 保留登录响应的 sessionKey', () => {
    const dto = new AuthSuccessDTOValue({ accessToken: 'at', sessionKey: 'sk' })

    expect(dto.sessionKey).toBe('sk')
    expect(dto).toMatchObject({ accessToken: 'at', sessionKey: 'sk' })
  })

  it('登录 / 轮换 DTO 都不含 exportKey / sessionDataKey（客户端本地获取，服务端不签发）', () => {
    expectTypeOf<AuthSuccessDTO>().not.toHaveProperty('exportKey')
    expectTypeOf<AuthSuccessDTO>().not.toHaveProperty('sessionDataKey')
    expectTypeOf<AuthTokenRotationDTO>().not.toHaveProperty('exportKey')
    expectTypeOf<AuthTokenRotationDTO>().not.toHaveProperty('sessionDataKey')

    const login = new AuthSuccessDTOValue({ accessToken: 'at', sessionKey: 'sk' })
    expect(login.sessionKey).toBe('sk')
    const loginWire = JSON.stringify(instanceToPlain(login))
    expect(loginWire).not.toContain('exportKey')
    expect(loginWire).not.toContain('sessionDataKey')
    const rotationWire = JSON.stringify(
      instanceToPlain(new AuthTokenRotationDTOValue({ accessToken: 'at' })),
    )
    expect(rotationWire).not.toContain('exportKey')
    expect(rotationWire).not.toContain('sessionDataKey')
  })
})
