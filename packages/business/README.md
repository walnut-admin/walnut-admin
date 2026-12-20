# `packages/business` —— 业务封装层目录组

> 本目录是**业务封装层的目录组容器**：自身没有 `package.json`，不是 workspace 包；
> 它装的是「跨端共享的**业务编排/运行时**封装」，子包在各自下一级（`packages/business/<pkg>/`）。
> 分层模型、准入判据与边界以本文件为准；机制层/ SDK / UI 的既有规则仍在各自目录。

## 1. 为什么和 `platform-any` / `platform-web` 同级

三层架构（2026-12-19 用户纠正后的口径）：

```
UI 层（apps/admin · apps/miniapp · apps/mobile-app · apps/desktop 渲染层）
        ▲  路由 / 通知 / 弹窗 / store / i18n / 登录协议 / 业务 API 函数
        │
业务层  packages/business/*        ← 本目录组：跨端业务编排（请求生命周期、响应码策略、重试/单飞/陈旧守卫）
        ▲  typed ports（Session / Signer / Cap / StepUp / DeviceReset / Transforms / Effects）
        │
平台机制层  packages/platform-any/http（axios 机制）· utils / contract / types
            packages/platform-web/*（浏览器/Vue 能力）
```

- **`platform-any` 是「平台无关的机制/工具/契约/SDK」**：`@walnut/http` 不认识任何业务码，`@walnut/utils` 是纯函数，
  `@walnut/contract` 是共享契约，SDK 目录组（`platform-any/sdk/*`）是独立分发的协议 SDK。
- **业务层是「跨端一致、但不属于机制层」的业务策略与编排**：它认识 `20000` / `40122` / `40102-rotate` 这些业务码，
  拥有重试预算、单飞 endSession、陈旧会话守卫、端点策略，并把这些编排成各端可直接消费的运行时。
  它既不是平台机制（不该放进 `platform-any`），也不是 UI（不该放进 `platform-web`），更不是独立打包的 SDK。
- 因此单列 **`packages/business/`**，与 `platform-any` / `platform-web` 同级；目录组只做**分层归属**，
  不改变「同属一个 workspace、单一 fixed 版本组、源码直消费」的既有形态。

## 2. 准入判据（按顺序问，命中即止）

1. **是否跨端共享的请求/业务编排（不含 UI）？** 是 → 进本目录组。
   典型：请求/响应拦截策略、响应码 → 动作、重试预算、单飞清态、陈旧守卫、端点策略、业务错误归一。
2. **是否只服务某个端且依赖该端 UI / store？** 是 → 留在 `apps/<end>/`（例如 admin 的 `utils/http/business/` 适配器）。
3. **是否只是机制、纯函数或契约？** 是 → `platform-any/{http,utils-core,contract}` 或 `platform-web/*`。
4. **是否要独立公共 API 面 + 协议/版本语义 + 独立分发产物？** 是 → `platform-any/sdk/*`（SDK 目录组，见其 README）。
5. **只是「为了归层」而挪？** 不要放进来；业务封装层只收**真实的跨端业务编排**。

## 3. 硬边界（业务层不得违反）

- **不含 UI 框架 / 路由 / store / i18n / 弹窗 / 平台 API**：不 import `vue`、`vue-router`、`pinia`、`naive-ui`、
  `vue-i18n`、`wx`、`@/` 别名、`apps/*` 源码；core 不读 DOM 全局（`./axios` / `./fetch` 入口仅在缺省传输时
  读标准全局，且 `FetchLike` / `AbortController` 可注入；`lib: DOM` 仅类型面）。
- **不依赖认证/会话 SDK**；`@walnut/sign-sdk` 仅允许 `request/src/response-sign.ts` 消费 `/response` 子路径的**纯协议**函数（kResp / raw / envelope / HMAC 比对；C2 收敛，不 import 编排 / session / transport / 状态）：业务层定义 `SessionPort` / `SignerPort` 等端口，
  由端适配器桥接；`@walnut/auth-sdk` 已落地并三端接入，结构实现 `SessionPort`，但不被 request 反向依赖。依赖方向见 `request/README.md`。
- **不做接口/协议/算法实现**：登录协议（OPAQUE/MFA/QR）、签名算法、加密实现、存储、CAP 求解、VerifyAuth 弹窗、
  权限/菜单投影、socket、业务 API 函数（`*API`）全部留在端或 SDK。
- **不做通用事件总线 / 不传 UI 对象**：只允许 typed effect ports（纯数据 / 回调 / 回执）。
- **包形态**：源码直消费（`exports: { "./*": "./src/*.ts" }`、`sideEffects: false`、无 build 产物、无 tsdown/IIFE），
  版本随全仓 fixed 组；**不进 SDK 目录组、不单独打包发布**。
- **无模块级可变状态**：单飞 / 状态机都在 client 实例内（`createBusinessRuntime` / `createSessionEndCoordinator`）。

## 4. 当前子包

| 子包                         | 目录                                                    | 说明                                                                                                                                                                                                              |
| ---------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/request`            | [`request/`](./request/README.md)                       | 业务请求层：响应码策略、重试预算、单飞 endSession、陈旧守卫、typed ports；admin（`./axios`）、mobile-app（`./fetch`）、miniapp（`createBusinessRuntime` + axios 胶水）三端默认接入                                |
| `@walnut/error-presentation` | [`error-presentation/`](./error-presentation/README.md) | 错误表现策略：90 码 BASE + 三端 surface override + `describeSessionEndNotice` + 纯函数 resolver；纯数据 + 纯函数，只依赖 `@walnut/contract`（**不写** action / 预算 / UI；B2 起三端按表翻译成路由 / 弹层 / 文案） |

后续若出现真正跨端共享的业务编排包，再在本目录组下新增子包；不要预建空包。
`@walnut/error-presentation` 是「码 → 用户侧表现」的唯一真源，与 `@walnut/request` 的「码 → 动作 / 预算 / notify」显式分工（见其 README §2）。

## 5. workspace / 门禁登记（新增子包时的检查清单）

- `pnpm-workspace.yaml`：`packages` 加 `packages/business/*`；`versioning.fixed` 加包名（成员数 == 有 version 的包数）。
- `turbo.json`（子包）：三轴 tags = `kind-lib` + `platform-any` + `layer-infra`。
  **本目录组不在 `packages/platform-*` 前缀下**，不触发 `platform-tag-matches-dir` 断言；但 `kind-lib` / `platform-any`
  两个轴必须显式声明，boundaries 的 `kind-lib → 只能依赖库` 与 `platform-any → 只能依赖 platform-any` 才会生效。
- `tooling/commitlint-config/index.ts` 的 `SCOPES`：加包短名（如 `request`）。
- `tooling/release/src/release/attribution.ts` 的 `SCOPE_TO_PACKAGE`：加 `'request': '@walnut/request'`（值必须是真实包名；路径归属仍按最长前缀）。
- `knip.config.ts`：加 `'packages/business/<pkg>': { project: ['src/**/*.ts'] }`。
- `tooling/scripts/src/ci/check-cycles.ts`：`SCAN_ROOTS` + `WORKSPACE_SOURCES` 加本目录组的源码树（白名单式，漏了就不进循环门禁）。
- 文档：根 `AGENTS.md` 仓库结构行、根 `README.md` 目录树、docs 包表/架构图、ADR（业务层已由 [ADR 0052](../../apps/docs/src/zh-CN/content/adr/0052-client-business-request-layer-and-business-group.md) `Accepted` 固化）、`packages/platform-any/sdk/README.md` 的「不要放进来」清单。

> **2026-12-20 Round13 状态**：本组有两个子包 —— `@walnut/request`（三端默认接入：admin `./axios`、mobile-app `./fetch`、
> miniapp `createBusinessRuntime` + axios 胶水）与 `@walnut/error-presentation`（90 码表现表 / 三端 override / 会话终态文案；
> 纯数据 + 纯函数，只依赖 `@walnut/contract`，本轮只建表不接三端，接线由后续 B2 任务完成）。
> 认证 / 加密 / 存储 SDK 均已落地在 `packages/platform-any/sdk/{auth,crypto,storage,sign,session-key,device}`（不在本组）；三套端消费矩阵与「不接的包」豁免见 [SDK 与业务包消费矩阵](../../apps/docs/src/zh-CN/content/shared/sdk-consumption.md)；`knip:packages` 是非阻塞定期复审项（不是门禁）。`@walnut/auth-sdk`
> 三端接入并实现 request 的 `SessionPort`，业务层不反向依赖它。业务层不因 SDK 落地改变准入——只收真实跨端业务编排。

## 6. 与其他目录组的对照

| 目录组                    | 关心什么                                              | 是否业务码                          | 是否 UI      | 产物                       |
| ------------------------- | ----------------------------------------------------- | ----------------------------------- | ------------ | -------------------------- |
| `packages/platform-any/*` | 跨端机制 / 纯函数 / 契约                              | 否（`contract` 只定义码常量与类型） | 否           | 双模或源码；SDK 子组有产物 |
| `packages/platform-web/*` | 浏览器 / Vue 能力                                     | 否                                  | 部分（ui/*） | 源码直消费                 |
| **`packages/business/*`** | **跨端业务编排（请求生命周期、错误策略、单飞/守卫）** | **是**                              | **否**       | **源码直消费、无 build**   |
| `apps/*`                  | 各端 UI、路由、store、登录协议、业务 API              | 消费方                              | 是           | app 产物                   |
