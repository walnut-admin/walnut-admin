/**
 * OPAQUE server identifier（协议 `identifiers.server`）。
 * 必须与服务端 `app.name`（env `APP_NAME`，默认 `walnut-admin`）逐字一致。
 */
export const MINIAPP_OPAQUE_SERVER_IDENTIFIER = 'walnut-admin'

/** 服务端 OPAQUE 静态公钥（构建期 env 注入；用于 finish 的 MITM 校验）。 */
export const MINIAPP_OPAQUE_SERVER_STATIC_PUBLIC_KEY =
  import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY ?? ''
