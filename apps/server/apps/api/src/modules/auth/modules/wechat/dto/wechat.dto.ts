import type { IWalnutAdminClientType } from '@walnut/contract'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { ClientType } from '@walnut/contract'

const RESPONSE_STRING_TRANSFORM = { res: { booleanString: false } }
const REQUEST_STRING_TRANSFORM = { req: { booleanString: false } }

/** `/auth/wechat/login` 的两态 */
export const WechatLoginStatus = {
  BOUND: 'bound',
  PHONE_REQUIRED: 'phone_required',
} as const

/**
 * `POST /auth/wechat/login` 请求体。
 * `code` 是 `wx.login()` 的临时登录凭证（5 分钟、一次性）。
 */
export class AuthWechatLoginDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1 },
    swaggerOptions: {
      title: 'wx.login code',
      description: 'Temporary login code from wx.login(); valid for 5 minutes and single-use.',
    },
  })
  code: string
}

/**
 * `POST /auth/wechat/phone` 请求体。
 * `bindTicket` 与 `loginCode` 二选一（运行时校验；两者都给时以 bindTicket 为准并校验
 * openid 一致）。
 */
export class AuthWechatPhoneDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1 },
    swaggerOptions: {
      title: 'phone quick-verify code',
      description: 'The e.detail.code from the getPhoneNumber button (5 minutes, single-use).',
    },
  })
  phoneCode: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: REQUEST_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'bind ticket',
      description: 'Opaque one-time ticket returned by /auth/wechat/login (TTL 300s).',
    },
  })
  bindTicket?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: REQUEST_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'wx.login code',
      description:
        'Alternative to bindTicket when the user taps the phone button immediately after login.',
    },
  })
  loginCode?: string
}

/** `POST /auth/wechat/bind`：已登录 + 当前手机号 step-up + 要绑的微信 loginCode */
export class AuthWechatBindDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1 },
    swaggerOptions: { title: 'wx.login code to bind' },
  })
  loginCode: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1 },
    swaggerOptions: { title: 'current phone quick-verify code (step-up)' },
  })
  phoneCode: string
}

/** `POST /auth/wechat/unbind`：当前手机号 quick-verify（step-up） */
export class AuthWechatUnbindDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1 },
    swaggerOptions: { title: 'current phone quick-verify code (step-up)' },
  })
  phoneCode: string
}

/**
 * `POST /auth/wechat/phone/change`：新手机号 quick-verify + 已绑定 openid 的 loginCode
 * （或旧手机号 code）。
 */
export class AuthWechatPhoneChangeDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1 },
    swaggerOptions: { title: 'new phone quick-verify code' },
  })
  newPhoneCode: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: REQUEST_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'bound openid login code',
      description: 'wx.login code whose openid is already bound to the current user (step-up).',
    },
  })
  loginCode?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: REQUEST_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'old phone quick-verify code',
      description: 'Alternative step-up when the user has no bound openid to prove.',
    },
  })
  oldPhoneCode?: string
}

/**
 * `/auth/wechat/login` 响应（两态 union；字段按 `status` 出现）。
 *
 * `sessionKey` 是**应用会话密钥**（`authSessionKey`，用于后续派生签名），
 * **不是微信 session_key** —— 微信会话密钥永远不会出现在任何响应里。
 */
export class AuthWechatLoginResponseDTO {
  constructor(partial: Partial<AuthWechatLoginResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => WechatLoginStatus, {
    swaggerOptions: { title: 'login status' },
  })
  status: (typeof WechatLoginStatus)[keyof typeof WechatLoginStatus]

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'bind ticket',
      description: 'Only for status=phone_required; pass it to /auth/wechat/phone.',
    },
  })
  bindTicket?: string

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { required: false, title: 'bind ticket TTL (seconds)' },
  })
  bindTicketExpiresIn?: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: { required: false, title: 'access token' },
  })
  accessToken?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'app session key (authSessionKey, never the WeChat session_key)',
    },
  })
  sessionKey?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'per-session export key for client-side encryption',
      description:
        'Independent 32-byte base64url per-session encryption key, separate from the signing sessionKey. Returned for every login method (including OPAQUE); server-visible (not end-to-end to the server); never reissued on refresh/MFA/rotate.',
    },
  })
  sessionExportKey?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'refresh token jti',
      description: 'Non-browser clients store it locally and send X-Refresh-Token on refresh.',
    },
  })
  refreshToken?: string

  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    validateOptions: { optional: true },
    swaggerOptions: { required: false, title: 'client type' },
  })
  clientType?: IWalnutAdminClientType

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: {
      required: false,
      title: 'miniapp sign key',
      description:
        'Per-session HMAC key for X-Sign. Server stores no plaintext key (derived from the session key hash).',
    },
  })
  signKey?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: { required: false, title: 'sign key id (X-Sign-Key-Id)' },
  })
  signKeyId?: string

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { required: false, title: 'sign key expiry (epoch ms)' },
  })
  signKeyExpiresAt?: number
}

/** `/auth/wechat/status` 与 bind 的响应（只回掩码） */
export class AuthWechatStatusResponseDTO {
  constructor(partial: Partial<AuthWechatStatusResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'whether a WeChat openid is bound' },
  })
  bound: boolean

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'current miniapp AppID' },
  })
  appId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: { required: false, title: 'masked openid', nullable: true },
  })
  openidMasked: string | null

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'whether unionid is present on any binding' },
  })
  unionidBound: boolean

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: { required: false, title: 'masked phone number', nullable: true },
  })
  phoneMasked: string | null

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    transformOptions: RESPONSE_STRING_TRANSFORM,
    swaggerOptions: { required: false, title: 'first binding time (ISO string)', nullable: true },
  })
  boundAt: string | null
}

/** `POST /security/sign/miniapp/key` 响应 */
export class AuthMiniAppSignKeyResponseDTO {
  constructor(partial: Partial<AuthMiniAppSignKeyResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'miniapp sign key (HMAC key, store it with the session)' },
  })
  signKey: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'sign key id (X-Sign-Key-Id)' },
  })
  signKeyId: string

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: { title: 'expiry (epoch ms)' },
  })
  expiresAt: number
}
