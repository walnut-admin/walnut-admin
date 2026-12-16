/**
 * OPAQUE server identifier（协议 `identifiers.server`）。
 *
 * 必须与服务端 `app.name`（env `APP_NAME`，默认 `walnut-admin`）逐字一致；共享协议模块
 * `@walnut/client/auth/opaque` 不内置宿主标识，移动端在自己的配置层声明。
 */
export const MOBILE_OPAQUE_SERVER_IDENTIFIER = 'walnut-admin'

/** 服务端 OPAQUE 静态公钥（构建期 env 注入；用于登录 finish 的 MITM 校验）。 */
export const MOBILE_OPAQUE_SERVER_STATIC_PUBLIC_KEY =
  import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY ?? ''
