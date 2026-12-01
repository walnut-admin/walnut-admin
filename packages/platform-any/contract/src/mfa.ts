/**
 * User MFA module constants — shared between frontend and backend.
 */

export const WalnutAdminConstSysUserMfaType = ['totp', 'webauthn'] as const

// 数组常量取元素联合：ValueOf<T> 是 T[keyof T]，对数组会把 length / 数组方法也算进来
export type IWalnutAdminConstSysUserMfaType = (typeof WalnutAdminConstSysUserMfaType)[number]

/**
 * WebAuthn authenticator transport 值集 —— 对齐 server `webauthn.dto.ts` 的 7 值标准集
 * （`@simplewebauthn` 的 AuthenticatorTransportFuture；C0 补 `cable` / `smart-card`）。
 * 注意：server `webauthn.service.ts` 的 `allowedTransports`（4 值）是**策略**，不是值集。
 */
export const WalnutAdminConstSysUserMfaWebauthnTransport = [
  'usb',
  'ble',
  'nfc',
  'internal',
  'hybrid',
  'cable',
  'smart-card',
] as const

export type IWalnutAdminConstSysUserMfaWebauthnTransport =
  (typeof WalnutAdminConstSysUserMfaWebauthnTransport)[number]
