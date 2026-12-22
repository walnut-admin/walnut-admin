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

- 以**类型与常量**为主；跨端必须**逐字同源**的少量 wire 判据 / 策略纯函数也在这里（`isUuid`、`isValidDeviceId`、`matchesWalnutAdminPermission*`、`findResponseSignRule`、`resolveSignV3Capabilities` 等），另有 1 个纯函数拒绝信号类 `WalnutAdminRealmNotAllowedError`（server 登录入口据此翻成 40137，前端不消费该错误）。它们不是通用工具，而是两端 / SDK 共享的语义裁决。`dependencies` 里仅有 `easy-fns-ts`，且全部用法都是 `import type`（实际零运行时依赖）。
- 服务端专属的东西**不进这里**：角色 ID 常量（`RootId` / `SafeUserId` 等）与 Cookie 的 `__Secure-` / `__Host-` 前缀逻辑留在 server（见 `src/cookie.ts` 的文件注释）。
- 通用纯函数工具去 `@walnut/utils`，环境无关的类型体操去 `@walnut/types`；只在一端用的 wire 形状走 OpenAPI / `@walnut/api-types` 或留在该端（双轨口径见 [ADR 0023](../../../apps/docs/src/zh-CN/content/adr/0023-contract-uplift-and-route-parity-gates.md) 与 [ADR 0035](../../../apps/docs/src/zh-CN/content/adr/0035-platform-any-purity-admission.md)）。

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

`"."` 是 `src/index.ts` 的**选择性** barrel（无 `export *`，[ADR 0013](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md)）；子路径入口与源文件一一对应。下表按 `src/*.ts` 列全（39 个主题模块 + `index.ts` barrel；测试文件不计；as of 2026-12-22，commit `32112f3e7`）——`exports['./*']`、`tsdown` entries 与 barrel 的对应关系由 `entries.drift.test.ts` 机械守住；新增模块必须同时改这三处。

| 入口                 | 内容                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.`                  | 下列全部运行时值 + 类型                                                                                                                                                                                                                                                                                                                                                  |
| `./app-auth`         | `IWalnutAdminAppAuthCapabilities` / `IWalnutAdminAuthCapabilities` / `IWalnutAdminAuthCapabilitiesOAuthProviders` / `IWalnutAdminAppAuthChannelCapability`（能力探测 wire 形状，type-only）                                                                                                                                                                              |
| `./audit`            | `WalnutAdminConstDecoratorLogAuthType`（登录认证类型 8 值）/ `WalnutAdminConstDecoratorLogOperateAction`（操作动作 10 值）/ `WalnutAdminConstDecoratorLogOperateType`（操作类型 11 值）/ `AppLoggerLogType`（application / error）                                                                                                                                       |
| `./auth-policy`      | `Realm` / `ClientType` / `LoginChannel` / `REALM_POLICY` / `LOGIN_CHANNEL_POLICY` / `REGISTRATION_POLICY` / `QR_CONFIRM_MATRIX` / `CARRIER_REALM_CEILING` / `CLIENT_CAPABILITIES` + 载体 / 通道 / 注册 / QR 确认判定纯函数 + `WalnutAdminRealmNotAllowedError`                                                                                                           |
| `./cache`            | `WalnutAdminConstAppCacheType`（缓存分类 5 值）                                                                                                                                                                                                                                                                                                                          |
| `./client`           | `CLIENT_PROFILES` / `ClientPolicyOnNewLogin` / `ClientPolicyReplaceScope` / `ClientPolicySource` / `REALM_SECURITY_FLOOR` + `getClientProfile` / `getRealmByClientType` / `getRegistrationRealm` / `createDefaultClientPolicy` 等                                                                                                                                        |
| `./cookie`           | `WalnutAdminConstCookieKeys`（`DEVICE_ID` / `CAPJS_TOKEN` / `RT_JTI` / `SIGN_TICKET`）/ `WalnutAdminConstAuthHeaderKeys` / `WalnutAdminConstRefreshTokenBodyField`                                                                                                                                                                                                       |
| `./crypto-wire`      | `AES_GCM_WIRE`（`KEY_LENGTH` / `IV_LENGTH` / `TAG_LENGTH` / `MIN_PAYLOAD_LENGTH`）/ `AppKeyTypeConst`（`RSA_PAIR` / `AES_KEY_URL` / `JWT_AT` / `JWT_RT`）/ `CipherEnvelope`（请求信封）/ `CipherResponseEnvelope`（响应信封）                                                                                                                                            |
| `./data-scope`       | `DataScope`（六档数值 `ALL` / `CUSTOM` / `DEPT` / `DEPT_AND_CHILD` / `SELF` / `DEPT_OR_SELF`）/ `DataScopeKey` / `DataScopeType`                                                                                                                                                                                                                                         |
| `./desktop`          | `DESKTOP_LOCAL_PORTS` / `WalnutAdminDesktopLocalPaths` / `DESKTOP_LOCAL_PROTOCOL` / `DESKTOP_SUMMARY_*` / `DESKTOP_DEVICE_KEY_*` + loopback intent / summary / approve 等 wire 类型                                                                                                                                                                                      |
| `./device`           | `WALNUT_DEVICE_ID_PREFIX` / `DEVICE_ID_PATTERN` / `isValidDeviceId`（设备 ID wire 判据）                                                                                                                                                                                                                                                                                 |
| `./dict`             | `DictTypeNameConst`（字典类型名）/ `DictBooleanValueConst`（布尔值 2 值；+ 派生类型）                                                                                                                                                                                                                                                                                    |
| `./domain`           | `SysDeptStatusConst`（部门状态 2 值）/ `SysPostStatusConst`（岗位状态 2 值）/ `SysEmployeeStatusConst`（职工状态 3 值）/ `SysDictDataTagTypeConst`（字典标签类型 5 值）/ `SysUserGenderConst`（用户性别，数值 0/1/2/9）/ `DeviceLinkConst`（设备关联类型 3 值）/ `DeviceTypeConst`（设备类型 4 值）/ `AppKeyStatusConst`（App key 状态 3 值）                            |
| `./http`             | `RequestHeaders`（`X-Request-ID` / `X-Language` / `X-Sign` / `X-Fingerprint` …）/ `WalnutAdminConstAppHTTPMethods`（HTTP 方法 7 值）                                                                                                                                                                                                                                     |
| `./i18n`             | `Locale` / `LocaleType`                                                                                                                                                                                                                                                                                                                                                  |
| `./id`               | `UUID_PATTERN`（8-4-4-4-12 hex，不区分版本）/ `isUuid`（守卫）/ `BATCH_ID_SEPARATOR`（批量 id 的 wire 分隔符）                                                                                                                                                                                                                                                           |
| `./identity`         | `WalnutAdminConstSysUserIdentityType`（身份 type 4 值）/ `WalnutAdminConstSysUserIdentityPurpose`（purpose 2 值）/ `OtpType`（OTP 通道 email / sms）/ `OpaqueClientError`（OPAQUE 客户端错误码 2 值）/ `WalnutAdminConstSysUserOAuthProvider`（OAuth 提供方 3 值）/ OPAQUE 登录与口令强度 wire 类型（`IWalnutAdminOpaqueLoginStart*` / `IWalnutAdminPasswordStrength*`） |
| `./menu`             | `MenuType` / `MenuTernal` / `CacheKeyStrategy` / `IWalnutAdminMenuMeta`                                                                                                                                                                                                                                                                                                  |
| `./mfa`              | `WalnutAdminConstSysUserMfaType` / `WalnutAdminConstSysUserMfaWebauthnTransport`（+ 派生类型）                                                                                                                                                                                                                                                                           |
| `./pagination`       | `SortOrder` / `SortOrderValues` / `FilterOp` / `FilterOpValues` / `FilterParam` / `BaseFilterParams` / `SortParam` / `BaseSortParams` / `BasePageParams` / `BaseListParams` / `BaseListResponse` / `IWalnutTableListState`                                                                                                                                               |
| `./permission-match` | `matchesWalnutAdminPermission` / `matchesWalnutAdminPermissionList` / `matchesWalnutAdminPermissionRequirement` / `isWalnutAdminRootActor` / `WalnutAdminConstVisitorReadOnlyPermissionSuffixes` / `isWalnutAdminVisitorReadOnlyPermission`（+ 匹配类型）                                                                                                                |
| `./permissions`      | `SystemPermissions` / `AppPermissions`（+ `SystemPermission` / `AppPermission` 派生联合；偏好写入 / OPAQUE 改密等双 realm 认证自助端点不挂权限点）                                                                                                                                                                                                                       |
| `./policy-center`    | `PolicyCenterBoundaryClass` / `PolicyCenterMode` / `PolicyCenterObserveStrategy` / `PolicyCenterValueSource` / `PolicyCenterRevisionKind` + catalog / effective / revision / exception / simulation wire 类型（`IWalnutAdminPolicyCenter*`）                                                                                                                             |
| `./preference`       | `fontSizeConst` / `fontSizeValues` / `colorModeConst` / `CVDConst` / `layoutModeConst`（+ 派生类型）                                                                                                                                                                                                                                                                     |
| `./response`         | `ResponseBase<T>`（`code` / `msg` / `data`，外加可选 `requestId` / `meta` / `_devMsg`）                                                                                                                                                                                                                                                                                  |
| `./response-code`    | `WalnutAdminConstAppResponseCode` / `IWalnutAdminConstAppResponseCode`                                                                                                                                                                                                                                                                                                   |
| `./response-sign`    | `ResponseHeaders` / `RESPONSE_SIGN_*`（版本 / HKDF / 白名单 / raw 前缀）+ `normalizeResponseSignPath` / `normalizeResponseSignMethod` / `isResponseSignRequired` / `findResponseSignRule` / `buildResponseSignRawV3` 等                                                                                                                                                  |
| `./role`             | `Role` / `RoleType` / `RoleMode`（`switchable` / `combinable`）/ `RoleModeType`                                                                                                                                                                                                                                                                                          |
| `./routes`           | `AuthRoutes` / `SystemRoutes` / `SystemEndpointRoutes` / `AppRoutes` / `SecurityRoutes` / `SharedRoutes`                                                                                                                                                                                                                                                                 |
| `./security`         | `WalnutAdminConstSecurityLevel`（安全等级 4 值）/ `WalnutAdminConstSecuritySensitiveType`（敏感操作类型 8 值）/ `WalnutAdminConstVerifyMethod`（验证方式 4 值）/ `WalnutAdminConstRiskDegradedReason`（风控降级原因 3 值）                                                                                                                                               |
| `./session-end`      | `SessionEndReason`（会话结束原因，type-only）                                                                                                                                                                                                                                                                                                                            |
| `./session-key`      | `WalnutAdminConstSessionKeyPurpose` / `WalnutAdminConstSessionKeyState` / `WalnutAdminConstSessionKeyRecordState` / `SESSION_KEY_CHALLENGE_ID_PREFIX` / `SESSION_KEY_CHALLENGE_*` 模式                                                                                                                                                                                   |
| `./setting`          | `WalnutAdminConstAppSettingForceQuitStrategy`（三档策略）/ `WalnutAdminConstAppSettingForceQuit`；App 设置类型（3 值）/ 作用域（`global` / `scope`）                                                                                                                                                                                                                     |
| `./sign-v3`          | `SIGN_V3_*`（版本 / canonical / nonce / sid / kid / signature / preauth / PoP 常量与正则）+ `resolveSignV3Capabilities` / `WalnutAdminConstSignV3Reason`                                                                                                                                                                                                                 |
| `./socket`           | `WalnutAdminSocketEvents` / `WalnutAdminSocketRooms` / `IWalnutAdminSocketEvents` / `IWalnutAdminSocketEventDataMap`                                                                                                                                                                                                                                                     |
| `./sse`              | `WalnutAdminSseEvents`（`token:gitee` / `token:github`）/ `IWalnutAdminSseEvents` / `IWalnutAdminSseClientData` / `IWalnutAdminSseOAuthPayload`                                                                                                                                                                                                                          |
| `./token`            | `IWalnutAdminAccessTokenPayload` / `IWalnutAdminRefreshTokenPayload` / `IWalnutAdminTokenUser` / `IWalnutAdminIssuedAccessTokenPayload`                                                                                                                                                                                                                                  |
| `./token-key`        | `WalnutAdminConstAppTokenKey`（`ACCESS` / `REFRESH`）                                                                                                                                                                                                                                                                                                                    |
| `./user-lock`        | `LockModeConst`（`default` / `idle` / `security`）/ `ILockModeConst`                                                                                                                                                                                                                                                                                                     |
| `./validation`       | `DEFAULT_PAGE` / `DEFAULT_PAGE_SIZE` / `MAX_PAGE_SIZE` / `LOGIN_MIN_LENGTH` / `CLIENT_POLICY_REASON_MIN_LENGTH` / `USER_NICKNAME_MAX_LENGTH` / `GEO_*` / `AREA_DEPTH_VALUES` 等跨端共享长度 / 范围常量                                                                                                                                                                   |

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

## 模块分层与消费指引

**结论（as of 2026-12-22，commit `32112f3e7`）：保留单包 + `./*` 子路径，不拆子包。** 依据：

- **跨包入口规范**：[包入口与子路径规范](../../../apps/docs/src/zh-CN/content/monorepo/package-entrypoints.md) 与 [ADR 0058](../../../apps/docs/src/zh-CN/content/adr/0058-package-entrypoints-and-barrel-boundaries.md) 给出 root barrel / subpath-only 的决策矩阵、`sideEffects` 与可摇性前提、反例、迁移手册与 lint 建议。`@walnut/contract` 属其中的「领域契约 / 纯函数」混合形态：**保留 `"."` barrel，新代码 / 热点路径优先子路径**；subpath-only 迁移的成本已量化，当前不做（触发条件见规范页）。
- 现有 `exports['./*']` + `tsdown` 40 个 entry 已经提供按模块隔离：`@walnut/contract/<module>` 今天就能用，不需要新包（[ADR 0013](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md)）。
- 根 barrel 是真实的公共 API 面：按当日实测，约 69% 的 contract import 语句仍走根 barrel；ADR 0013 的判据是「有真实消费者 → 保留桶」。拆子包若保留 facade，桶与加载面原样保留、只多一层包依赖；不保留则要改 1,178 条 import / 895 个文件 / 17 个消费包，并重做 entries / barrel / exports / turbo / knip 一整套门禁。
- 单一 fixed 版本组下所有 workspace 包恒同版本，「独立发版 / 独立版本」收益为 0；跨域依赖只有 2 条 type-only 边（`policy-center → auth-policy`、`socket → setting`），没有需要靠包边界才能切断的耦合（[ADR 0035](../../../apps/docs/src/zh-CN/content/adr/0035-platform-any-purity-admission.md)）。
- `@walnut/contract` 只上收跨端语义值；HTTP wire 形状走 OpenAPI → `@walnut/api-types`（[ADR 0023](../../../apps/docs/src/zh-CN/content/adr/0023-contract-uplift-and-route-parity-gates.md) 的双轨口径），不要为了「分层」把 DTO 镜像进 contract。
- **重新评估拆包的触发条件**（任一成立再开）：需要独立版本 / 独立发布节奏；需要独立 owner / 发布单；根 barrel 的加载成本被实测证明影响 server 启动 / 内存（先量化，通常改子路径更便宜）；需要机械阻断某个跨模块依赖方向（先用轻门禁）。

| 层 / 域                   | 模块（`@walnut/contract/<name>`）                                                                                                                                            | 消费指引                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 响应壳 / 错误码 / HTTP 头 | `response`、`response-code`、`http`                                                                                                                                          | 全端判成功 / 错误、信封与请求头常量                                                  |
| 路由                      | `routes`                                                                                                                                                                     | server controller 前缀 + 各端 API 路径的唯一真源；新路由先加常量                     |
| 认证 / realm / 策略值     | `auth-policy`、`app-auth`、`client`、`identity`、`cookie`、`token`、`token-key`、`session-end`、`session-key`、`role`、`permissions`、`permission-match`、`mfa`、`user-lock` | 登录 / 会话 / 权限 / 准入策略判定；按公开入口契约使用                                |
| 请求签名 / wire crypto    | `sign-v3`、`response-sign`、`crypto-wire`、`device`                                                                                                                          | `sign-sdk` / `crypto-sdk` / `device-identity-sdk` 与 server 签名中间件；独立公开入口 |
| 业务域枚举与共享原语      | `audit`、`cache`、`data-scope`、`domain`、`dict`、`i18n`、`id`、`menu`、`pagination`、`preference`、`security`、`setting`、`validation`                                      | 跨端枚举、长度 / 范围、分页、表单元数据                                              |
| Policy Center             | `policy-center`                                                                                                                                                              | 策略中心 wire 词汇（admin / server）                                                 |
| 桌面 loopback 协议        | `desktop`                                                                                                                                                                    | admin / desktop / server 的 loopback 契约                                            |
| 实时事件                  | `socket`、`sse`                                                                                                                                                              | 事件名与 payload 的跨端真源                                                          |

使用约定：

- **root 是默认公共入口**；`@walnut/contract/<module>` 仅用于 README 中声明为独立公开入口的模块（独立协议 / 运行时隔离需要）；入口选择由包类型与公开契约决定，**不按代码新旧决定**。跨端通用值（`ResponseBase`、`Role`、`WalnutAdminConstAppResponseCode` 等）走 `@walnut/contract` barrel。
- **不新增 `export *`**；新模块必须归入一个域，并同步 `src/index.ts` 选择性 barrel + `exports` / `tsdown` entry（`entries.drift.test.ts` 保持四处全等）。
- 改值 = 契约变更：`src/index.test.ts` 快照、`pnpm walnut contract:routes` / `contract:coverage` / `contract:lint`、`openapi:export` 零 diff 一起过。

## 依赖与边界

- **依赖**：`easy-fns-ts`（仅 `import type`）。devDependencies 是构建 / 测试链：`tsdown` + `vitest` + `@walnut/vitest-config` + `@walnut/tsconfig`（`ts.json` 预设）。
- **消费者（as of 2026-12-22，commit `32112f3e7`；按源码 import 实测 17 个 workspace 包）**：apps — `@walnut/admin`、`@walnut/server`、`@walnut/miniapp`、`@walnut/mobile-app`、`@walnut/desktop`、`@walnut/docs`；业务 / 平台包 — `@walnut/request`、`@walnut/error-presentation`、`@walnut/client`、`@walnut/utils`、`@walnut/hoc`、`@walnut/ui-composite`、`@walnut/ui-plugin`；SDK — `@walnut/crypto-sdk`、`@walnut/sign-sdk`、`@walnut/auth-sdk`、`@walnut/device-identity-sdk`。清单为快照，新增 / 退出消费方以源码 import 为准；`@walnut/http` 是机制包、不直接 import contract（不再做业务码 passthrough）。
- **边界由 turbo tags 强制**：workspace 级 `turbo.json` 声明 `shared` / `pure` / `platform-any`，根 `turbo.json` 的 `boundaries.tags` 给出两条规则 —— `shared` 不许依赖 `app`，`platform-any` 不许依赖 `platform-web` / `platform-node`（`pure` 是描述性标签，无对应规则）。由 `pnpm walnut boundaries` 拦。
- **变更由快照守护**：`src/index.test.ts` 对公开 API 面、错误码、路由、wire format 等逐项 `toMatchSnapshot()`，静默改动会在 diff 里暴露。

## 已知限制与延后工作

- **路由常量的 server 侧消费已落地（U2 批）**：59 个 controller 的类级前缀全部改用 contract 常量（实测 2026-12-22，commit `32112f3e7`；数量以 `pnpm walnut contract:routes` 输出为准）；方法级路径保留相对字面量（Nest 方法路径相对前缀，绝对常量会改变路由），由 `contract:routes`（`tooling/scripts/src/ci/contract-routes.ts`，C12 从 server spec 迁入）parity 门禁 + `openapi:export` 零 diff 双重兜底。admin 生产代码的 `url:` 运行时字面量已清零（20 处 `url: '/...'` 全在单测）；类型位面的 `EndpointQuery<'/...'>` 仍有 2 处（logger / locale message 两个端点尚无精确路由常量），属已知 P3。
- **8 个错误码标着 `// TODO not used yet`**（`REQUEST_TIMEOUT`、`TOO_MANY_REQUESTS` 及 `_RATE_LIMITED`、`INTERNAL_SERVER_ERROR_CACHE`、`INTERNAL_SERVER_ERROR_MQ`、`SERVICE_UNAVAILABLE_MAINTENANCE`、`GATEWAY_TIMEOUT`、`HTTP_VERSION_NOT_SUPPORTED`）—— 定义了但从未发出：`packages/platform-any/contract/src/response-code.ts`。
- **分页 DTO 双定义，未收敛**：server 的 `IWalnutAdminRequestList` / `IWalnutAdminResponseList`（`apps/server/libs/list/src/list.dto.ts`）与 `IListRequestParams`（`apps/server/libs/repository/src/pg-list.builder.ts`，注释写「形状对齐 `BaseListParams`」）仍与 contract 的 `BaseListParams` / `BaseListResponse` 重复定义（server 侧 0 处使用 `BaseListParams`，只复用 `FilterOp` / `SortOrderValues` / `DEFAULT_PAGE*` 等值）。ADR 0017 的「需修复的问题」表要求 server 侧改用 contract 的 `BaseListParams` / `SortParam`，至今仍在原地 —— 证据：上述两文件与 `apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md`。
- **CJS 产物面是「通配生成 + 测试钉住键集」**：`dist/index.cjs` 被 `packages/platform-any/contract/scripts/build-barrel.ts` 覆盖生成，对每个子模块做 `Object.keys(...).forEach(k => exports[k] = ...)` 的**通配**聚合（脚本只处理 `.cjs`；源面与 ESM 产物面 `dist/index.js` 是选择性 barrel，形态差异由此而来）。因为通配聚合天然是子模块并集的超集，`__tests__/dist-exports.test.ts` 额外钉住**`dist/index.cjs` / `dist/index.js` 的键集 == `src/index.ts` 的运行时导出集** —— 新增/删除公共导出必须同时改源入口，产物与公共 API 偏离会直接红。
- **缺「dist 过期」检测**：改了 `src/` 忘了 `pnpm build`，后端 `import` 到的仍是旧 ESM 产物（CJS 面同理）。D3 记为「维持双模 + 补一道检测（倾向先 (a) + 检测）」，尚未裁决 —— 证据：`apps/docs/src/zh-CN/content/monorepo/architecture-todo.md` 的 D3 条目。
- **ADR 0017 判定「进 contract」的内容已迁（C5）**：`DeviceTypeConst` 在 `./domain`；OTP 身份 type 在 `./identity`（通道 → 身份类型的映射 `OtpIdentityTypeMap` 留在 server）；`SharedUserAgentDTO` 的纯类型真源在 `./domain` 的 `IWalnutAdminSharedUserAgent`（`apps/server/libs/list/src/device-geo.dto.ts` 的 wire 装饰器类 `implements` 它，类名与校验留在 server）—— 证据：`apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md`。

## 相关

- [架构地图 · 共享包体系](../../../apps/docs/src/zh-CN/content/monorepo/architecture.md)（依赖图 / 各包职责 / 消费方式）
- [架构待办事项](../../../apps/docs/src/zh-CN/content/monorepo/architecture-todo.md)（A5 路由迁移、D3 源码面 / 产物面）
- ADR：[0002 双模式消费](../../../apps/docs/src/zh-CN/content/adr/0002-dual-mode-consumption.md) ｜ [0004 直接消费 contract](../../../apps/docs/src/zh-CN/content/adr/0004-direct-contract-consumption.md) ｜ [0005 JIT vs 构建](../../../apps/docs/src/zh-CN/content/adr/0005-jit-vs-build.md) ｜ [0013 Barrel 策略](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md) ｜ [0017 包重组](../../../apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md) ｜ [0023 契约上收与路由 parity](../../../apps/docs/src/zh-CN/content/adr/0023-contract-uplift-and-route-parity-gates.md) ｜ [0035 platform-any 纯度准入](../../../apps/docs/src/zh-CN/content/adr/0035-platform-any-purity-admission.md)
- 兄弟包：[`@walnut/utils`](../utils-core/README.md) ｜ [`@walnut/types`](../types/README.md)
