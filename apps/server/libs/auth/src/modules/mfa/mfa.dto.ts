import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'

export class AuthMfaVerifyDTO {
  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: {
      description: 'is trusted device',
    },
  })
  trusted: boolean

  /**
   * refresh token jti 的 body 通道（原生端没有 cookie jar）。
   *
   * `AuthRefreshEntryGuard` 在 pipe 之前读 `body.refreshToken`；字段必须在这里声明，
   * 否则全局 `whitelist + forbidNonWhitelisted` 会把 admin-mobile / miniapp 的
   * MFA verify 请求判成 40099。浏览器仍可只用 HttpOnly cookie。
   */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      required: false,
      title: 'refresh token jti (non-browser clients only)',
      description: 'Alternative to the RT_JTI cookie / X-Refresh-Token header.',
    },
  })
  refreshToken?: string
}

// AuthMfaStatusDTO 随 MFA 状态读腿下沉 libs/identity（user_mfa 的 shared service
// 返回该形状）；本文件 re-export 保持 auth 侧 import 面与 schema 名不变。
export { AuthMfaStatusDTO } from '@walnut-server/identity'
