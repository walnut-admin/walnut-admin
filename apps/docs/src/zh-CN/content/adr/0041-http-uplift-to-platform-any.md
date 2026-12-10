# ADR-0041: `@walnut/http` 上收 platform-any（三端共用 HTTP 机制层）

**Date:** 2026-12-10
**Status:** Accepted

## Context

[ADR 0017](./0017-package-reorganization.md) 把 `@walnut/http`（原 `@walnut/axios`）放进
`platform-web/`，理由是「几乎双运行时，只有 `cancel.ts` 一行 `location.pathname` 是浏览器
only」。此后它的实际消费者只有 admin；mobile-app 用 `fetch` 自己实现了
`BaseAPIHttpClient` 的结构接口，miniapp 在 2026-12-09–10 的 weapp-vite 迁移中按
`apps/miniapp/MIGRATION-DECISIONS.md` D6 选择了「本地三段式」：`http-client.ts`（纯信封逻辑）+
`axios-adapter.ts`（纯映射）+ `axios-client.ts`（axios 传输），**不依赖本包**。

当时的阻塞点不是代码，而是边界门禁：

- `platform-mini` 的 allow 表只有 `platform-mini` / `platform-any`，miniapp 直接依赖
  `@walnut/http`（含 `import type`）会被 `pnpm walnut boundaries` 判红；
- 只改 tag 同样不行 —— `tooling/scripts/src/ci/check-turbo-cache.ts` 的
  `platform-tag-matches-dir` 要求 `packages/platform-web/*` 必须声明 `platform-web`，
  改 tag 等价于把整包搬到 `packages/platform-any/http`。D6 因此把它登记为「独立架构批次，
  不阻塞 miniapp 迁移」的长期方向。

2026-12-10 用户拍板执行这一长期方向：把 `@walnut/http` 搬到 `packages/platform-any/http`，
并让 miniapp 复用它替换本地 axios 直连。触发条件是产品侧要求统一请求层、且 miniapp 的
三段式接缝已经跑通（D6 的落点与单测都是现成的迁移素材）。

## Decision 1: 目录与 tag 一起搬，包名与版本不动

- `git mv` 把 `packages/platform-web/http` → `packages/platform-any/http`，保留文件历史；
- 包名仍是 `@walnut/http`，版本仍纳入仓库唯一 `versioning.fixed` 组（搬目录不产生版本意图）；
- turbo tags 从 `["kind-lib", "platform-web"]` 改为 `["kind-lib", "platform-any"]`；
  `package.json` 的 `walnut` 元数据改为 `platform: any`，`runtime` 只留 `dom`
  （记录 `cancel.ts` 那处被 `typeof` 守卫的 `location` 读取，不再声称依赖 Vue）；
- 构建形态不变：仍是 `exports` 指向 `src/*.ts` 的纯源码直消费，`build` 维持空产物。

**纯度判据**（[ADR 0035](./0035-platform-any-purity-admission.md)）：本包没有 Vue 依赖，
没有 Node 内置模块，DOM 接触面只有三处 Web 标准 API —— `AbortController` /
`URLSearchParams`（浏览器、Node 与小程序的 Web Runtime 都原生提供）与 `cancel.ts` 的
`location.pathname`（`typeof` 守卫，缺失时退化为 `/`）。因此「platform-any」在这里的含义是
**目标运行时没有平台专有依赖**，不是「源码里不出现 DOM 类型」。为此 `tsconfig.json` 从
`@walnut/tsconfig/vue.json` 切到 `ts.json`（保住 `erasableSyntaxOnly` 与空 `types`），
并显式声明 `lib: ["DOM", "ESNext", "DOM.Iterable"]`，把这三处 API 的类型需求写在包内而不是
继承 Vue 预设。

## Decision 2: miniapp 复用实例与拦截器接缝，信封语义留在本端

`apps/miniapp` 增加 `@walnut/http: workspace:*` 依赖，并删掉本地 `axios-adapter.ts` 与
`url.ts`：

- `src/http/axios-client.ts` 改为 `new Axios({ originalConfig, transformers })` —— 实例、
  `validateStatus: () => true` 与拦截器挂载点来自 `@walnut/http`，信封解包
  （`unwrapEnvelope`）挂成 `responseInterceptors`；
- `src/http/http-client.ts` 只保留 `MiniAppHttpError` / `HttpClient` 结构接口 /
  `unwrapEnvelope` 纯逻辑，不 import axios，单测不加载微信全局；
- baseURL 仍只来自 `import.meta.env.VITE_MINIAPP_API_BASE_URL`；URL 拼接交给 axios 的
  `baseURL` + 相对路径语义，不再保留第二份 `joinApiUrl` 规则；
- `@wevu/web-apis` 的 Web Runtime 注入方式不变（`weapp.appPrelude`，`mode: 'usage'`）。

admin 的 import 全部按包名（`@walnut/http/instance` 等），搬目录后**零改动**；改的是仓库级
引用面：`check-cycles.ts` 的扫描根与 `@walnut/http` 路径映射（admin 源码直消费的包仍在扫描面
内，判据是「源码直消费」而不是目录组）、`check-doc-refs.ts` 的「规划中」豁免（已到期删除）、
`knip.config.ts` 的 workspace key 与注释、docs 的路径与第九节。

## Alternatives considered

- **维持现状：包留在 platform-web，miniapp 保留三段式**。这是 D6 在 2026-12-09 的选择，
  风险最低；但它把「实例 + 拦截器」的机制复制到第二端，第三个小程序端出现时会复制第三次，
  与用户「统一请求层」的目标相反。本次拍板明确接受迁移成本。
- **只改 tag、不搬目录**。被 `platform-tag-matches-dir` 直接判红：`packages/platform-web/*`
  的目录名就是 tag 的语义，这也是 ADR 0017 的布局判据；放开这条规则等于让目录分组失去机械
  约束。
- **拆 `http-core`（platform-any）+ web 包装层**。core 只放信封无关的实例/类型，adapter 链
  留在 web 包。多一个包、多一套注册面，而本包的 adapter 链本身没有浏览器专有依赖；单人维护
  的工具链心智不支持为想象中的平台差异预拆。若将来某个 adapter 真的需要 DOM 行为，再按
  ADR 0035 的触发制评估拆分。
- **放宽 `platform-mini` 的 allow 表**。D6 已明确禁止：那会让 miniapp 直接消费
  `@walnut/client` / UI 包这类真正依赖 DOM / Vue 的包，边界门禁失去意义。
- **把 `cancel.ts` 的 `location` 读取改成由调用方传入 pathname**。能进一步收紧 platform-any
  的 DOM 面，但 `AbortController` / `URLSearchParams` 的类型仍需 DOM lib，收益有限；且改的是
  admin 取消池的现有行为，超出「搬目录」的范围。

## Consequences

- 正面：admin / miniapp 共用同一套 axios 实例与拦截器挂载点（mobile-app 保持 `fetch` 实现，
  可按同一结构接口接入）；`platform-any` 的目录与 tag 由门禁机械对齐；miniapp 少两个本地模块
  （`axios-adapter.ts` / `url.ts`），axios 不再是它的直接依赖。
- 负面：`platform-any` 里出现了一个带 npm 依赖（axios / lru-cache / nanoid）且需要 DOM lib
  类型的包 —— 「platform-any」不再等于「零依赖纯函数」，评审时要按「无平台专有运行时依赖」
  而不是「无 DOM 类型」判断；不适配 axios 的端（如纯 Node 脚本）不应依赖它。
- 中性：包仍是源码直消费、无构建产物；版本与 release 归属不变。`.changeset/ledger.yaml`
  的历史条目保留旧目录（append-only 台账），新版本由 release 工具从 `package.json` 读取新路径。
- 中性：miniapp 的 `url.test.ts` 随 `url.ts` 删除 —— URL 拼接的语义由 axios 的 `baseURL`
  承担，`axios-client.test.ts` 用「实例带 env baseURL + 相对路径原样传递」覆盖接线，而不是
  再断言一份重复实现。

## Related

- [ADR 0017](./0017-package-reorganization.md) — 包重组与 platform-any / platform-web 的原始归属
- [ADR 0035](./0035-platform-any-purity-admission.md) — platform-any 的纯度准入判据
- [ADR 0039](./0039-multi-end-client-selection.md) — 多端客户端选型（小程序端 2026-12-10 已迁 weapp-vite）
- [ADR 0006](./0006-runtime-api-separation.md) — 按运行时 API 依赖分层
- [ADR 0004](./0004-direct-contract-consumption.md) — 契约直接消费、不加包装层
- [axios 文档 · 第九节](../frontend/base/axios.md) — miniapp 的新接缝形态
- [`apps/miniapp/MIGRATION-DECISIONS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/miniapp/MIGRATION-DECISIONS.md) D6 — 2026-12-10 上收记录
