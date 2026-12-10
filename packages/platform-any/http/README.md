# `@walnut/http`

> 基于 axios 的 HTTP 客户端机制层：一个薄实例包装 + 一条可组合的 adapter 链。**原名 `@walnut/axios`，2026-07 随 ADR 0017 更名为 `@walnut/http`**；2026-12-10 随 [ADR 0041](../../../apps/docs/src/zh-CN/content/adr/0041-http-uplift-to-platform-any.md) 从 platform-web 目录组上收到 `packages/platform-any/http/`（admin / miniapp 已消费；mobile-app 仍用 fetch，可按同一结构接口接入）。

|               |                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-any/http`                                                                                                                      |
| 平台 / 运行时 | `platform: any` · `type: http` · `runtime: dom`（`package.json` 的 `walnut` 块；`dom` 只记录 `cancel.ts` 那处被 `typeof` 守卫的 `location` 读取） |
| 消费方式      | 纯源码直消费（JIT）：`exports` 指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 任务显式声明空 `outputs`）                       |

## 它是什么

- `instance.ts` —— `Axios` 类：`axios.create()` + 三个拦截器挂载点（`requestInterceptors` / `responseInterceptors` / `responseInterceptorsCatch`；请求侧只挂 fulfilled —— axios 单拦截器对的 rejected 位前面没有任何可抛错节点，永不触发），对外暴露 `request` / `get` / `post` / `put` / `patch` / `delete` / `isCancel`。
- `adapters/` —— 四个 axios adapter：`id`（`nanoid(16)` 生成 `_requestId`）、`cancel`（`AbortController` 取消池）、`cache`（LRU，命中条件是 `method === 'get' && _cache`）、`throttle`（`_throttle` 毫秒内的同 URL GET 复用同一 promise）。`composeAdapters(options)` 用 `reduceRight` 把它们叠在 axios 的 `fetch` adapter 之上，装配顺序是 id → cancel → cache → throttle。
- `types.ts` —— `AxiosConfig` / `AxiosTransformers`，以及 **axios 的模块增强**：`_carryToken` / `_timestamp` / `_cache` / `_cache_force_update` / `_throttle` / `_cancelOnRouteChange` / `_autoEncryptRequestData` / `_autoDecryptResponseData` 等机制字段都挂在 `AxiosRequestConfig` 上。**业务类型不在这里再导出**：跨端契约（`ResponseBase` / `BaseListParams` / …）直接 import `@walnut/contract`（ADR 0004：无包装层）。
- `utils.ts` —— `buildSortedURL`（缓存 key 的构造）。签名 nonce 已移出本包（先迁 admin，2026-12 上收 `@walnut/utils/nonce`）—— 它不是 HTTP 机制。
- `replay.ts` —— `replayWithoutDedup(client, config)`：自愈重放的不变量收口 —— 重放时置 `_cache_force_update` / `_throttle = 0`，绕开 cache / throttle 两层按 URL 复用在途 promise 的去重（理由见文件头注释）。admin 经 `@/utils/http/replay` 的薄封装调用。

**边界**：本包只提供**机制**，不提供**策略**。加解密、签名、refresh token / cap token 刷新、错误提示、全局验证弹窗全部由 admin 的拦截器注入（`apps/admin/src/utils/http/interceptors/**`）——`Axios` 构造时只收 `originalConfig` + `transformers` 两个入参。它也不是业务 API 层，包内没有任何 API 函数，也**不认识任何业务响应码**：cache / throttle 是否命中由调用方通过 `composeAdapters({ isBusinessSuccess })` 注入的谓词决定（默认 `() => true`）。

## 导出面

| 入口  | 指向       | 内容                                                                                                                                     |
| ----- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `./*` | `src/*.ts` | 逐文件子路径 —— **这就是本包的公共面**；admin 走这里：`@walnut/http/instance`、`/types`、`/adapters/index`、`/adapters/cancel`、`/utils` |

**没有桶入口**（`.`）：2026-11 批次 4 删掉了 `src/index.ts`（决策 D8、ADR 0013 修订）——
那个 barrel 的 21 个导出在全仓的裸包名 import 站点是 **0**。原先只能从桶里取的东西，
现在都在子路径上：

| 符号                                                                    | 子路径                         |
| ----------------------------------------------------------------------- | ------------------------------ |
| `Axios`（class）                                                        | `@walnut/http/instance`        |
| `composeAdapters` / `ComposeAdaptersOptions`                            | `@walnut/http/adapters/index`  |
| `removeAllCancel` / `removeCurrentPageRequests` / `removeLatestRequest` | `@walnut/http/adapters/cancel` |
| `AxiosConfig` / `AxiosTransformers`（+ axios 模块增强）                 | `@walnut/http/types`           |
| `buildSortedURL`                                                        | `@walnut/http/utils`           |
| `replayWithoutDedup`                                                    | `@walnut/http/replay`          |

各 adapter 工厂（`createCacheAdapter` / `createThrottleAdapter` / `idAdapter` / `cancelAdapter`）一直只在子路径上（由 `composeAdapters` 内部装配）。

## 怎么用

```ts
// 1. 建实例：适配器链装在 originalConfig.adapter 上，拦截器通过 transformers 注入
import { composeAdapters } from '@walnut/http/adapters/index'
import { Axios } from '@walnut/http/instance'

export const AppAxios = new Axios({
  originalConfig: {
    baseURL: '/api',
    timeout: 10_000,
    // 业务码判据由应用注入；本包不认识 SUCCESS
    adapter: composeAdapters({
      cacheTTLSeconds: 60,
      isBusinessSuccess: (data) => (data as { code?: number } | null)?.code === 0,
    }),
    _cancelOnRouteChange: true, // 让 cancelAdapter 把请求登记进取消池
  },
  transformers: {
    requestInterceptors: async (config) => config,
  },
})
```

```ts
// 2. 发请求：私有字段直接写在 config 上，决定走哪些 adapter
const res = await AppAxios.get<{ code: number; data: string[] }>({
  url: '/user/list',
  params: { page: 1, size: 20 },
  _cache: true, // cacheAdapter：同 URL + 同 params 在 TTL 内直接复用
})
```

```ts
// 3. 路由离开时清掉本页未完成的请求（取消池由 cancelAdapter 维护）
import type { Router } from 'vue-router'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'

export function createAfterEachGuard(router: Router) {
  router.afterEach((_to, from) => {
    if (!from.meta.cache) removeCurrentPageRequests(from.path)
  })
}
```

## 依赖与边界

- **运行期依赖**：`axios`、`lru-cache`（cache / throttle 两个 adapter 各自的 LRU，容量 100）、`nanoid`（requestId）。**零 workspace 依赖** —— 业务码与契约类型都在消费方（ADR 0004）。
- **没有 peerDependencies**：`package.json` 的 `walnut.runtime` 只记 `dom`（`cancel.ts` 的 `location.pathname` 读取）；`src/` 里没有任何 `vue` 导入 —— 它连 Vue 类型都不需要。`AbortController` / `URLSearchParams` 是两端都原生提供的 Web 标准 API（小程序侧由 `@wevu/web-apis` 注入）。
- **谁依赖它**：`@walnut/admin`（实例构造点在 `apps/admin/src/utils/http/`）、`@walnut/miniapp`（`src/http/axios-client.ts` 用 `Axios` 类 + 信封 `responseInterceptors`）。**拦截器策略留在各端**：admin 的加解密 / 签名 / token 刷新 / 自愈重放在 `apps/admin/src/utils/http/interceptors/**`，miniapp 的信封解包在 `apps/miniapp/src/http/http-client.ts`。
- **turbo 标签**：`kind-lib` + `platform-any`（目录组与 tag 一致，`check-turbo-cache` 的 `platform-tag-matches-dir` 规则强制）；后端另有一道 ESLint 显式拦截 —— `@walnut/eslint-config/nest` 的 `no-restricted-imports` 把 `@walnut/http*` 列为禁止项（理由写在规则里：server 应该用 `@nestjs/axios` 或裸 axios）。

## 已知限制与延后工作

- **测试**：包级 vitest 用例与源码同目录（`src/**/*.test.ts`，`pnpm test`）；`@walnut/http` 的机制逻辑不再靠 admin 的 E2E 兜底。
- **拦截器策略全部在 app 侧**：URL 加解密（`interceptors/request/crypto.ts`、`response/crypto.ts`）、签名（`response/sign.ts`）、refresh / cap token（`response/refreshToken.ts`、`capJSToken.ts`）都还在 `apps/admin/src/utils/http/interceptors/` —— 把它们抽成 `@walnut/security` 是待办 A9（目录尚未创建），ADR 0017 §5 只完成了 `location.pathname` 的抽象。
- **旧名的残留面**：`@walnut/axios` 在 `tooling/scripts/src/ci/check-doc-refs.ts` 的 `ALLOWED_MISSING_PACKAGES` 豁免表内，所以门禁不会拦它。2026-09-23 之前这掩盖了一处**真漂移** —— 活文档 `apps/docs/src/zh-CN/content/introduction.md` 的包清单仍把它当现存包（已改正为 `@walnut/http`）。现在提它的只剩**改名决策的历史记录**（ADR 0001/0005/0010/0013/0017）与冻结语料（`industry-research/07`），那两类引用是合理的。

## 相关

- [ADR 0004：直接消费 contract、无包装层](../../../apps/docs/src/zh-CN/content/adr/0004-direct-contract-consumption.md)
- [ADR 0005：前端 only 走 JIT](../../../apps/docs/src/zh-CN/content/adr/0005-jit-vs-build.md)
- [ADR 0013：桶导出策略](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md)
- [ADR 0015：测试策略](../../../apps/docs/src/zh-CN/content/adr/0015-testing-strategy.md)
- [ADR 0017：Package 重组（§5 是本包，含改名决策）](../../../apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md)
- [Monorepo 架构总览](../../../apps/docs/src/zh-CN/content/monorepo/index.md) ｜ [架构待办（A9）](../../../apps/docs/src/zh-CN/content/monorepo/architecture-todo.md)
