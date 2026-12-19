# `@walnut/contract`

> 前后端共享的**类型与常量契约** —— 错误码、响应信封、API 路由、分页、i18n / 菜单 / 角色枚举、数据权限档位、JWT payload、socket 事件、cookie 与 token 键名，一个事实只有一个家。

|               |                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-any/contract`                                                                                                                                                                                                                                                                                                                                                              |
| 平台 / 运行时 | `platform: any` ｜ `type: contract` ｜ `runtime: none`（`package.json` 的 `walnut` 块）                                                                                                                                                                                                                                                                                                       |
| 消费方式      | **双模**：前端 Vite 经 `source` 条件直读 `src/*.ts`（JIT）；后端（`type: module`）经 `import` 条件拿 `dist/*.js`，仍走 require 的 CJS 消费方（`apps/e2e` 的 `lib/protocol`）拿 `dist/*.cjs`（`tsdown` 双格式产出）。见 [ADR 0002](../../../apps/docs/src/zh-CN/content/adr/0002-dual-mode-consumption.md) / [ADR 0033](../../../apps/docs/src/zh-CN/content/adr/0033-server-esm-migration.md) |

## 它是什么

任何「前端也要知道」的常量与类型都放这里。消费方**直接 import，不做包装层**（[ADR 0004](../../../apps/docs/src/zh-CN/content/adr/0004-direct-contract-consumption.md)；`apps/admin/src/const/menu.ts`、`app.ts` 这类文件已退化成别名 / passthrough）。

**准入标准**（ADR 0017 原文）：**前后端都必须用到**；只有一方用的留在那一方。

边界：

- 只放**类型与常量** —— 没有类。唯一的函数例外是 wire 值判据（`isUuid`）：它不是通用工具，而是两端必须逐字节同源的 wire 判据。`dependencies` 里仅有 `easy-fns-ts`，且全部用法都是 `import type`（实际零运行时依赖）。
- 服务端专属的东西**不进这里**：角色 ID 常量（`RootId` / `SafeUserId` 等）与 Cookie 的 `__Secure-` / `__Host-` 前缀逻辑留在 server（见 `src/cookie.ts` 的文件注释）。
- 纯函数工具去 `@walnut/utils`，环境无关的类型体操去 `@walnut/types`。

## 导出面

`exports` 的 `"."` 与 `"./*"` **源 / 产物同构**：

```json
{
  "exports": {
    ".": {
      "source": "./src/index.ts",
      "types": "./src/index.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs",
      "default": "./dist/index.cjs"
    },
    "./*": {
      "source": "./src/*.ts",
      "types": "./src/*.ts",
      "import": "./dist/*.js",
      "require": "./dist/*.cjs",
      "default": "./dist/*.cjs"
    }
  }
}
```

`"."` 是 `src/index.ts` 的**选择性** barrel（无 `export *`，[ADR 0013](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md)）；子路径入口与源文件一一对应：

| 入口              | 内容                                                                                                                                                                                                                                                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.`               | 下列全部运行时值 + 类型                                                                                                                                                                                                                                                                                                                       |
| `./audit`         | `WalnutAdminConstDecoratorLogAuthType`（登录认证类型 8 值）/ `WalnutAdminConstDecoratorLogOperateAction`（操作动作 10 值）/ `WalnutAdminConstDecoratorLogOperateType`（操作类型 11 值）/ `AppLoggerLogType`（application / error）                                                                                                            |
| `./cache`         | `WalnutAdminConstAppCacheType`（缓存分类 5 值）                                                                                                                                                                                                                                                                                               |
| `./cookie`        | `WalnutAdminConstCookieKeys`（`DEVICE_ID` / `CAPJS_TOKEN` / `RT_JTI` / `SIGN_TICKET`）                                                                                                                                                                                                                                                        |
| `./crypto-wire`   | `AES_GCM_WIRE`（`KEY_LENGTH` / `IV_LENGTH` / `TAG_LENGTH` / `MIN_PAYLOAD_LENGTH`）/ `AppKeyTypeConst`（`RSA_PAIR` / `AES_KEY_URL` / `JWT_AT` / `JWT_RT`）/ `CipherEnvelope`（请求信封）/ `CipherResponseEnvelope`（响应信封）                                                                                                                 |
| `./data-scope`    | `DataScope`（六档数值 `ALL` / `CUSTOM` / `DEPT` / `DEPT_AND_CHILD` / `SELF` / `DEPT_OR_SELF`）/ `DataScopeKey` / `DataScopeType`                                                                                                                                                                                                              |
| `./domain`        | `SysDeptStatusConst`（部门状态 2 值）/ `SysPostStatusConst`（岗位状态 2 值）/ `SysEmployeeStatusConst`（职工状态 3 值）/ `SysDictDataTagTypeConst`（字典标签类型 5 值）/ `SysUserGenderConst`（用户性别，数值 0/1/2/9）/ `DeviceLinkConst`（设备关联类型 3 值）/ `DeviceTypeConst`（设备类型 4 值）/ `AppKeyStatusConst`（App key 状态 3 值） |
| `./http`          | `RequestHeaders`（`X-Request-ID` / `X-Language` / `X-Sign` / `X-Fingerprint` …）/ `WalnutAdminConstAppHTTPMethods`（HTTP 方法 7 值）                                                                                                                                                                                                          |
| `./i18n`          | `Locale` / `LocaleType`                                                                                                                                                                                                                                                                                                                       |
| `./id`            | `UUID_PATTERN`（8-4-4-4-12 hex，不区分版本）/ `isUuid`（守卫）/ `BATCH_ID_SEPARATOR`（批量 id 的 wire 分隔符）                                                                                                                                                                                                                                |
| `./identity`      | `WalnutAdminConstSysUserIdentityType`（身份 type 4 值）/ `WalnutAdminConstSysUserIdentityPurpose`（purpose 2 值）/ `OtpType`（OTP 通道 email / sms）/ `OpaqueClientError`（OPAQUE 客户端错误码 2 值）/ `WalnutAdminConstSysUserOAuthProvider`（OAuth 提供方 3 值）                                                                            |
| `./menu`          | `MenuType` / `MenuTernal` / `CacheKeyStrategy`                                                                                                                                                                                                                                                                                                |
| `./mfa`           | `WalnutAdminConstSysUserMfaType` / `WalnutAdminConstSysUserMfaWebauthnTransport`（+ 派生类型）                                                                                                                                                                                                                                                |
| `./pagination`    | `SortOrder` / `SortOrderValues` / `SortParam` / `BaseSortParams` / `BasePageParams` / `BaseListParams` / `BaseListResponse`                                                                                                                                                                                                                   |
| `./permissions`   | `SystemPermissions` / `AppPermissions`（+ `SystemPermission` / `AppPermission` 派生联合；偏好写入 / OPAQUE 改密等双 realm 认证自助端点不挂权限点）                                                                                                                                                                                            |
| `./preference`    | `fontSizeConst` / `fontSizeValues` / `colorModeConst` / `CVDConst` / `layoutModeConst`（+ 派生类型）                                                                                                                                                                                                                                          |
| `./response`      | `ResponseBase<T>`（`code` / `msg` / `data`，外加可选 `requestId` / `meta` / `_devMsg`）                                                                                                                                                                                                                                                       |
| `./response-code` | `WalnutAdminConstAppResponseCode` / `IWalnutAdminConstAppResponseCode`                                                                                                                                                                                                                                                                        |
| `./role`          | `Role` / `RoleType` / `RoleMode`（`switchable` / `combinable`）/ `RoleModeType`                                                                                                                                                                                                                                                               |
| `./routes`        | `AuthRoutes` / `SystemRoutes` / `SystemEndpointRoutes` / `AppRoutes` / `SecurityRoutes` / `SharedRoutes`                                                                                                                                                                                                                                      |
| `./security`      | `WalnutAdminConstSecurityLevel`（安全等级 4 值）/ `WalnutAdminConstSecuritySensitiveType`（敏感操作类型 8 值）/ `WalnutAdminConstVerifyMethod`（验证方式 4 值）/ `WalnutAdminConstRiskDegradedReason`（风控降级原因 3 值）                                                                                                                    |
| `./setting`       | `WalnutAdminConstAppSettingForceQuitStrategy`（三档策略）/ `WalnutAdminConstAppSettingForceQuit`；App 设置类型（3 值）/ 作用域（`global` / `scope`）                                                                                                                                                                                          |
| `./socket`        | `WalnutAdminSocketEvents` / `WalnutAdminSocketRooms` / `IWalnutAdminSocketEvents` / `IWalnutAdminSocketEventDataMap`                                                                                                                                                                                                                          |
| `./sse`           | `WalnutAdminSseEvents`（`token:gitee` / `token:github`）/ `IWalnutAdminSseClientData`                                                                                                                                                                                                                                                         |
| `./token`         | `IWalnutAdminAccessTokenPayload` / `IWalnutAdminRefreshTokenPayload` / `IWalnutAdminTokenUser`                                                                                                                                                                                                                                                |
| `./token-key`     | `WalnutAdminConstAppTokenKey`（`ACCESS` / `REFRESH`）                                                                                                                                                                                                                                                                                         |
| `./user-lock`     | `LockModeConst`（`default` / `idle` / `security`）/ `ILockModeConst`                                                                                                                                                                                                                                                                          |

> `RequestHeaders` 里的 `SIGN_MODE`（`X-Sign-Mode`）与 `SIGN_KEY_ID`（`X-Sign-Key-Id`）是 native 会话签名
> 的**旧头名**：新客户端默认只发 `X-Sign: v1.<kid>.<hmac>` / `X-Nonce` / `X-Timestamp`，不再发这两个头；
> 常量与 CORS allowHeader 保留给兼容窗口内的旧客户端（sunset 前不能删）。服务端 CORS `allowHeader`
> 由 `Object.values(RequestHeaders)` 派生 —— 新增签名头必须先加到这里；漏一个常量会让浏览器 / Android WebView
> 在 preflight 阶段拒掉该头。

## 怎么用

```ts
// ① 前端 API 层：路由常量 + 响应码判成功（apps/admin/src/api 与 axios 拦截器的用法）
import type { ResponseBase } from '@walnut/contract'
import { AuthRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'

export function isOk(res: ResponseBase<unknown>): boolean {
  return res.code === WalnutAdminConstAppResponseCode.SUCCESS
}

export const refreshUrl: string = AuthRoutes.REFRESH
```

```ts
import { Role } from '@walnut/contract'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
// ② 后端：同一个包名，走 import / types 面（apps/server 里的用法）
import { RequestHeaders } from '@walnut/contract/http'

export function isRoot(role: string): boolean {
  return role === Role.ROOT
}

export const languageHeader: string = RequestHeaders.LANGUAGE
export const ivLength: number = AES_GCM_WIRE.IV_LENGTH
```

```ts
// ③ 分页契约：server DTO 与前端表格共用同一组形状
import type { BaseListParams, BaseListResponse, SortOrder } from '@walnut/contract'

export interface UserQuery {
  userName?: string
}

export type UserListParams = BaseListParams<UserQuery>
export type UserListResponse = BaseListResponse<{ id: string }>
export const defaultOrder: SortOrder = 'descend'
```

## 依赖与边界

- **依赖**：`easy-fns-ts`（仅 `import type`）。devDependencies 是构建 / 测试链：`tsdown` + `vitest` + `@walnut/vitest-config` + `@walnut/tsconfig`（`ts.json` 预设）。
- **消费者**：`@walnut/admin`、`@walnut/server`、`@walnut/http`（业务码 passthrough）、`@walnut/utils`（`src/crypto/const.ts` 引 `AES_GCM_WIRE`）。
- **边界由 turbo tags 强制**：workspace 级 `turbo.json` 声明 `shared` / `pure` / `platform-any`，根 `turbo.json` 的 `boundaries.tags` 给出两条规则 —— `shared` 不许依赖 `app`，`platform-any` 不许依赖 `platform-web` / `platform-node`（`pure` 是描述性标签，无对应规则）。由 `pnpm walnut boundaries` 拦。
- **变更由快照守护**：`src/index.test.ts` 对公开 API 面、错误码、路由、wire format 等逐项 `toMatchSnapshot()`，静默改动会在 diff 里暴露。

## 已知限制与延后工作

- **路由常量的 server 侧消费已落地（U2 批）**：47 个 controller 的类级前缀全部改用 contract 常量；方法级路径保留相对字面量（Nest 方法路径相对前缀，绝对常量会改变路由），由 `contract:routes`（`tooling/scripts/src/ci/contract-routes.ts`，C12 从 server spec 迁入）parity 门禁 + `openapi:export` 零 diff 双重兜底。admin 侧 API 调用字面量已清零（仅剩动态拼接与 demo 页面路由）。
- **8 个错误码标着 `// TODO not used yet`**（`REQUEST_TIMEOUT`、`TOO_MANY_REQUESTS` 及 `_RATE_LIMITED`、`INTERNAL_SERVER_ERROR_CACHE`、`INTERNAL_SERVER_ERROR_MQ`、`SERVICE_UNAVAILABLE_MAINTENANCE`、`GATEWAY_TIMEOUT`、`HTTP_VERSION_NOT_SUPPORTED`）—— 定义了但从未发出：`packages/platform-any/contract/src/response-code.ts`。
- **`IListRequestParams` 与 `BaseListParams` 结构重复，未收敛**：ADR 0017 的「需修复的问题」表要求 server 侧改用 contract 的 `BaseListParams` / `SortParam`，至今仍在原地 —— 证据：`apps/server/libs/repository/src/pg-list.builder.ts`（原 server `libs/utils` 的 listAggregate 已随 B9 Mongo 双轨退役，接口随唯一消费方迁入）与 `apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md`。
- **CJS 产物面是「通配生成 + 测试钉住键集」**：`dist/index.cjs` 被 `packages/platform-any/contract/scripts/build-barrel.ts` 覆盖生成，对每个子模块做 `Object.keys(...).forEach(k => exports[k] = ...)` 的**通配**聚合（脚本只处理 `.cjs`；源面与 ESM 产物面 `dist/index.js` 是选择性 barrel，形态差异由此而来）。因为通配聚合天然是子模块并集的超集，`__tests__/dist-exports.test.ts` 额外钉住**`dist/index.cjs` / `dist/index.js` 的键集 == `src/index.ts` 的运行时导出集** —— 新增/删除公共导出必须同时改源入口，产物与公共 API 偏离会直接红。
- **缺「dist 过期」检测**：改了 `src/` 忘了 `pnpm build`，后端 `import` 到的仍是旧 ESM 产物（CJS 面同理）。D3 记为「维持双模 + 补一道检测（倾向先 (a) + 检测）」，尚未裁决 —— 证据：`apps/docs/src/zh-CN/content/monorepo/architecture-todo.md` 的 D3 条目。
- **ADR 0017 判定「进 contract」的内容大部分已迁（C5，2026-11-30）**：`DeviceTypeConst` 已上收 `./domain`、`otpType` / `OtpIdentityTypeMap` 已上收 `./identity`（键名按 contract 规范重排）；唯 `SharedUserAgentDTO` 纯类型仍在 `apps/server/libs/list/src/device-geo.dto.ts:87` 待迁 —— 证据：`apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md`。

## 相关

- [架构地图 · 共享包体系](../../../apps/docs/src/zh-CN/content/monorepo/architecture.md)（依赖图 / 各包职责 / 消费方式）
- [架构待办事项](../../../apps/docs/src/zh-CN/content/monorepo/architecture-todo.md)（A5 路由迁移、D3 源码面 / 产物面）
- ADR：[0002 双模式消费](../../../apps/docs/src/zh-CN/content/adr/0002-dual-mode-consumption.md) ｜ [0004 直接消费 contract](../../../apps/docs/src/zh-CN/content/adr/0004-direct-contract-consumption.md) ｜ [0005 JIT vs 构建](../../../apps/docs/src/zh-CN/content/adr/0005-jit-vs-build.md) ｜ [0013 Barrel 策略](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md) ｜ [0017 包重组](../../../apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md)
- 兄弟包：[`@walnut/utils`](../utils-core/README.md) ｜ [`@walnut/types`](../types/README.md)
