import type {
  IWalnutAdminAccessTokenPayload as _AccessTokenPayload,
  IWalnutAdminIssuedAccessTokenPayload as _IssuedAccessTokenPayload,
  IWalnutAdminRefreshTokenPayload as _RefreshTokenPayload,
} from '@walnut/contract'

// Re-declare as global for backward compatibility — canonical definitions in @walnut/contract/token
declare global {
  type IWalnutAdminAccessTokenPayload = _AccessTokenPayload
  type IWalnutAdminRefreshTokenPayload = _RefreshTokenPayload
  type IWalnutAdminTokenUser = Omit<IWalnutAdminAccessTokenPayload, 'key' | 'iat' | 'exp'>
  /** 新签发 AT：`sid` 必填（登录/刷新签发链） */
  type IWalnutAdminIssuedAccessTokenPayload = _IssuedAccessTokenPayload
}

export {}
