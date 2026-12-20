---
docType: reference
owner: frontend
---

# <WPageTitle></WPageTitle>

## 一、分层：机制在包，策略在 admin

请求层不在一个地方，**按「是不是业务策略」切开**：

| 层         | 位置                                                | 职责                                                                                                                                                                                                                                                                                                 |
| ---------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 机制层     | `packages/platform-any/http/src/`（`@walnut/http`） | `Axios` 类（`axios.create` + 拦截器挂载点）、adapter 链（id / cancel / cache / throttle）、`AxiosRequestConfig` 的机制字段增强。**不认识业务码**，也不 import 任何 workspace 包。2026-12-10 从 platform-web 上收 platform-any（[ADR 0041](../../adr/0041-http-uplift-to-platform-any.md)），三端共用 |
| 应用策略层 | `apps/admin/src/utils/http/`                        | 实例构造与注册、URL 加解密、签名、token / cap token 刷新、错误提示、自愈重放、业务成功判据                                                                                                                                                                                                           |

`@walnut/http` 的定位与导出面见 [`packages/platform-any/http/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/http/README.md)（机制包只提供「怎么发请求」，不提供「发之前签什么、失败后怎么自愈」）。

## 二、实例构造与取用

<WFrontLink path="/src/utils/http">`src/utils/http/`</WFrontLink> 目录：

| 文件             | 作用                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`       | **唯一实例构造点**：`new Axios({ originalConfig, transformers: AxiosTransform })`，随后 `bindAppAxios()` 注册到叶子 getter               |
| `instance.ts`    | `getAppAxios()` 叶子 getter：`api/**` 在**调用时**取实例，避免 `api → http → 拦截器 → store → api` 的模块求值环                          |
| `core/config.ts` | `originalConfig`：`baseURL` / `withCredentials` / `qs` 序列化 / 超时 / `composeAdapters(...)`                                            |
| `params.ts`      | `AxiosQsParamsSerializer` 叶子：签名原文与真实请求共用同一份序列化，且不会把 adapter 链拖进 store 的模块图                               |
| `interceptors/`  | `AxiosTransform`（请求 / 响应 / 两侧 catch）与全部安全策略                                                                               |
| `types.d.ts`     | 只保留 admin 自愈 flag（`_deviceResetRetried` / `_capRefreshRetried` / `_sensitiveVerifyRetried`）；机制字段由 `@walnut/http/types` 提供 |

启动序列里 `bootstrap.ts` 的 `axios` 步骤是 **blocking**：`setupAppAxios()` 显式求值 `utils/http/index.ts`，保证「实例已构造 + 已注册」不依赖某处 import 的副作用。`api/**` 只 import `getAppAxios`，取不到实例会直接抛错（接线错误不静默）。

## 三、配置层（`core/config.ts`）

- `baseURL`：由 `useAppEnvProxy()` 注入（开发期走 `/api` 代理）。
- `withCredentials: true`：默认携带 Cookie。
- `paramsSerializer`：`qs.stringify(params, { arrayFormat: 'comma' })` —— `['a', 'b'] => 'a,b'`（与签名原文序列化同一份实现）。
- `timeout`：`useAppEnvSeconds().axiosTimeout` 秒 × 1000。
- `adapter`：`composeAdapters({ cacheTTLSeconds, isBusinessSuccess })`。
- `_cancelOnRouteChange: true`：让 `cancelAdapter` 把请求登记进取消池，路由离开时按页面清理。

**业务成功判据由 admin 注入**：`isBusinessSuccess(data)` 只认 `code === WalnutAdminConstAppResponseCode.SUCCESS`；cache / throttle 适配器在判据失败时逐出缓存。包侧默认 `() => true`，所以 `@walnut/http` 不需要（也不再依赖）`@walnut/contract`。

## 四、请求拦截器（`interceptors/request/`）

`requestInterceptors` 按固定顺序做这些事（顺序是契约，不要调换）：

1. **语言头**：`AppConstRequestHeaders.LANGUAGE`。
2. **设备指纹头**：`AppConstRequestHeaders.FINGERPRINT`，由 fingerprint store 构造。
3. **请求体加密**：`_autoEncryptRequestData` 指定的字段用 AES-256-GCM 加密（RSA-OAEP 包 AES key），原明文留在 `_plainData` 供 40011 自愈重放。
4. **签名**：`axiosReqInterceptorBuildSign` 对**已加密的密文**签名 —— 服务端 `sign.guard` 签的是网络形态，加密必须早于签名（旧顺序会导致 40112 静默错位）。
5. **Token**：`_carryToken` 为真时写 `Authorization: Bearer <token>`。
6. **时间戳**：`_timestamp` 为真时在 query 追加 `t=Date.now()`。

请求侧只挂 fulfilled，没有 rejected 处理位：axios 单拦截器对的 rejected 位前面没有任何可抛错节点，永不触发；请求拦截器抛出的错误统一由响应侧 catch 接住（见下节）。

## 五、响应拦截器（`interceptors/response/`）

### 正常响应

`code === SUCCESS` 时先按 `_autoDecryptResponseData` 解密指定字段，再把 `data` 解包返回（调用方拿到的是业务 `data`，不是 `AxiosResponse`）。

### 自愈分支（每个请求最多一次，flag 挂在本次消费的 config 副本上）

| 场景                                  | 行为                                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| 40117 CAP 交互 / 无感刷新             | 弹 CAP 或静默刷新 token；拿到新 token 才重放，空 token 不重放（防 40117 死循环）    |
| 40101 access token 过期               | `SingletonPromiseRefreshToken` 刷新后重放                                           |
| 签名过期                              | 重新取会话 AES key 后重放                                                           |
| refresh token 过期                    | 直接登出，不再重放                                                                  |
| 40011 / 40013 RSA 解密失败 / 公钥缺失 | 清公钥缓存或重新握手后重放（40011 会清 `_encrypted` 让加密重新执行）                |
| 40605 设备不受支持                    | 清设备缓存重建身份后重放；重放前置 `_cache_force_update` / `_throttle = 0` 绕开去重 |
| 40119 敏感操作二次验证                | 全局验证弹窗通过后重放；失败落到统一错误路径                                        |

自愈重放必须**绕开 cache / throttle 的在途 promise 复用**（`_cache_force_update: true`、`_throttle: 0`），否则重放可能拿到自愈前发出的同 URL 请求的旧结果。

### 拦截与兜底

- 风控 / 设备 / 版本类业务码统一 `AppRouter.replace` 到 `not-allowed` 并带 `type`。
- MFA 必填 / 验证失败 / 账号锁定分别跳到对应静态路由。
- 其余非成功码：`useAppMsgError(msg)` + reject 一个 `IAppResponseError`（`code` / `msg` / `meta` 都挂回 Error，锁屏退避倒计时依赖 `meta.retryAfterSec`）。

`responseInterceptorsCatch` 处理网络错误与 HTTP 状态码（401 会触发登出），取消请求（`isCancel`）原样 reject。

## 六、适配器（`@walnut/http/adapters`）

| adapter    | 触发条件                     | 行为                                                               |
| ---------- | ---------------------------- | ------------------------------------------------------------------ |
| `id`       | 所有请求                     | `nanoid(16)` 写入 `_requestId`（取消池的 key）                     |
| `cancel`   | `_cancelOnRouteChange`       | `AbortController` 登记取消池；`removeCurrentPageRequests` 按页面清 |
| `cache`    | `method === 'get' && _cache` | LRU 复用响应 promise；`_cache_force_update` 强制新请求             |
| `throttle` | `_throttle`（毫秒）          | 窗口内同 URL GET 复用同一 promise                                  |

`composeAdapters` 用 `reduceRight` 叠在 axios 的 `fetch` adapter 上，装配顺序是 id → cancel → cache → throttle。**没有 retry / merge adapter**：两者在 2026-11 的死能力审计中删除（业务零使用，且 merge 的响应分发是占位逻辑、retry 会对非幂等请求重放）。

## 七、自定义配置字段

机制字段（由 `@walnut/http/types` 的模块增强提供）：

| 字段                                 | 作用                                     |
| ------------------------------------ | ---------------------------------------- |
| `_carryToken: boolean`               | 是否携带 `Authorization: Bearer`         |
| `_timestamp: boolean`                | query 追加时间戳                         |
| `_cache: boolean`                    | 启用 GET 缓存                            |
| `_cache_force_update: boolean`       | 跳过缓存 / 丢弃在途 promise              |
| `_throttle: number`                  | 同 URL GET 的复用窗口（毫秒；0 = 关闭）  |
| `_cancelOnRouteChange: boolean`      | 登记到页面级取消池                       |
| `_requestId: string`                 | 取消池使用的请求 ID（`idAdapter` 写入）  |
| `_autoEncryptRequestData: string[]`  | 需要 AES 加密的请求体字段                |
| `_autoDecryptResponseData: string[]` | 需要解密的响应字段                       |
| `_encrypted: boolean`                | 已加密标记（40011 自愈时清掉以重新加密） |
| `_plainData: any`                    | 加密前的明文（40011 自愈重放用）         |

admin 自愈 flag（只声明在 `apps/admin/src/utils/http/types.d.ts`）：`_deviceResetRetried` / `_capRefreshRetried` / `_sensitiveVerifyRetried` —— 每个请求最多自愈一次，防死循环 / 无限弹窗。

## 八、发一个请求

```ts
import { getAppAxios } from '@/utils/http/instance'

// API 函数以 API 结尾；实例在调用时取，避免模块求值环
export function helloAPI() {
  return getAppAxios().get<string>({
    url: '/hello',
    _cache: true,
  })
}
```

需要签名 / 加密 / 刷新 token 的接口不需要写额外参数：这些策略由拦截器按请求配置统一注入。

## 九、小程序端：经 `@walnut/http` 复用实例与拦截器接缝

微信小程序（`apps/miniapp`）**复用 `@walnut/http`**。2026-12-10 本包从 `platform-web` 上收到
`platform-any`（[ADR 0041](../../adr/0041-http-uplift-to-platform-any.md)），`platform-mini` 的
allow 表（`platform-mini` / `platform-any`）因此放行，`pnpm walnut boundaries` 绿。

小程序端的接缝只剩两段：

| 文件                                    | 职责                                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/miniapp/src/http/http-client.ts`  | 纯逻辑：`unwrapEnvelope`（统一信封解包 + 非 2xx 状态码兜底 + 字符串体解析）、`MiniAppHttpError`、`HttpClient` 结构接口（get / post / put / delete） |
| `apps/miniapp/src/http/axios-client.ts` | 传输层：`new Axios({ originalConfig, transformers })` —— 实例与拦截器挂载点来自本包，`responseInterceptors` 注入本端信封解包                        |

关键形态（`axios-client.ts`）：

```ts
const axiosInstance = new Axios({
  originalConfig: {
    baseURL: import.meta.env.VITE_MINIAPP_API_BASE_URL, // base 只来自构建期 env
    validateStatus: () => true, // 非 2xx 也走响应拦截器，由信封逻辑统一判错误码
  },
  transformers: {
    // 返回业务 data；非成功码抛 MiniAppHttpError（code / msg 来自信封）
    responseInterceptors: async (response) => unwrapEnvelope(response.status, response.data),
  },
})

export const httpClient: HttpClient = {
  get: (config) => axiosInstance.get(config),
  // post / put / delete 同理
}
```

- `baseURL` + contract 相对路径的拼接由 axios 的 `buildFullPath` 承担（绝对 URL 原样使用），
  原 `joinApiUrl` 的职责随 `axios-adapter.ts` 一起删除，不再有第二份 URL 规则。
- axios 的 fetch / XHR / `AbortController` 由 `weapp.appPrelude`（`mode: 'usage'`、
  `webRuntime: true`）在构建期按使用点注入，不写全局。
- 单测分两层：`http-client.test.ts` 只测信封纯逻辑（不加载 axios / 微信全局）；
  `axios-client.test.ts` 断言 `Axios` 的构造参数（env baseURL、`validateStatus` 全放行）
  与信封拦截器，再用 `vi.spyOn(axiosInstance, 'request')` 验证方法映射。若真机上 Web Runtime
  注入不可用，回退 `wx.request` 薄 adapter 时只换 `axios-client.ts`，信封语义与 API 模块不动。

**边界不变**：本包仍是机制层，不认识业务码与信封。admin 的策略拦截器留在
`apps/admin/src/utils/http/interceptors/**`，miniapp 的信封解包留在自己的 `http-client.ts`。

## 十、相关

- [`@walnut/http` README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/http/README.md) —— 机制包导出面与 adapter 细节
- [Monorepo 架构总览](../../monorepo/architecture.md) —— 「HTTP 实例 / 适配器机制在包，拦截器策略在 admin」的归属表
