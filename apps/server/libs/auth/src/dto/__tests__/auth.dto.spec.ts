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

  it('sessionExportKey 是登录 DTO 的可选字段（所有登录方式统一返回；轮换 DTO 没有）', () => {
    expectTypeOf<AuthSuccessDTO>().toHaveProperty('sessionExportKey')
    expectTypeOf<NonNullable<AuthSuccessDTO['sessionExportKey']>>().toEqualTypeOf<string>()
    expectTypeOf<AuthTokenRotationDTO>().not.toHaveProperty('sessionExportKey')

    const withKey = new AuthSuccessDTOValue({
      accessToken: 'at',
      sessionKey: 'sk',
      sessionExportKey: 'ek',
    })
    expect(withKey.sessionExportKey).toBe('ek')
    expect(withKey.sessionKey).toBe('sk')

    // 旧端 / 未传该字段时：toPlain 序列化后不出现（不污染旧 wire 形状；不落成 null）
    const withoutKey = new AuthSuccessDTOValue({ accessToken: 'at', sessionKey: 'sk' })
    expect(withoutKey.sessionExportKey).toBeUndefined()
    // 走真实 wire 序列化（JSON.stringify）：undefined 字段消失、带 key 的响应出现
    expect(JSON.stringify(instanceToPlain(withoutKey))).not.toContain('sessionExportKey')
    const plainWithKey = JSON.parse(JSON.stringify(instanceToPlain(withKey))) as {
      sessionExportKey?: string
    }
    expect(plainWithKey.sessionExportKey).toBe('ek')
    expect(
      JSON.stringify(instanceToPlain(new AuthTokenRotationDTOValue({ accessToken: 'at' }))),
    ).not.toContain('sessionExportKey')
  })
})
