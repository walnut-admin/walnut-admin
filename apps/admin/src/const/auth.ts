/**
 * OPAQUE server identifier（协议 `identifiers.server`）。
 *
 * 必须与服务端 `app.name`（env `APP_NAME`，默认 `walnut-admin`）逐字一致；共享协议模块
 * `@walnut/client/auth/opaque` 不内置任何宿主标识，由各 app 在自己的配置层提供。
 */
export const OPAQUE_SERVER_IDENTIFIER = 'walnut-admin'
