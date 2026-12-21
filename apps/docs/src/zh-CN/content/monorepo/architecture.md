---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: 架构地图随多端与工具链演进，页内含轮次与日期注记，待收口后转稳定
---

# Monorepo 架构地图

> **这一页回答「这个仓长什么样、东西该放哪」。** 逐主题的细节见各专题文档（见下方索引）；
> 每条架构决策的**理由**在 [ADR](../adr/index.md) 里，本页只描述现状。

## 概述

Walnut Admin 是一个**全栈 TypeScript monorepo**，采用 **Turborepo + pnpm workspaces** 管理包，按目录分六组：`apps` / `platform-any` / `business` / `platform-web` / `generated` / `tooling`（包数以 `pnpm-workspace.yaml` 的 `packages` 字段为准；`business` 是 2026-12-19 起的业务封装层目录组、与 platform-any / platform-web 同级，当前有 `@walnut/request` 与 `@walnut/error-presentation`；`generated` 是零手写的生成物组，2026-11 批次 4 · D9 起 `@walnut/api-types` 住在那里）。项目从三个独立仓库合并而来，通过 pnpm catalog 统一依赖版本、Turborepo 编排任务、pnpm 原生 release management（`versioning.fixed` 单一组）管理版本号。

- 仓库形态与包分组：[ADR 0017](../adr/0017-package-reorganization.md)
- 版本策略：[ADR 0008](../adr/0008-unified-versioning-separate-deploy.md) / [ADR 0011](../adr/0011-dependency-governance-release.md)
- 前后端工具链分歧：[ADR 0012](../adr/0012-toolchain-divergence.md)（模块系统已于 2026-11 统一为 ESM：[ADR 0033](../adr/0033-server-esm-migration.md)）

### 技术栈速览

| 层级       | 技术                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 包管理     | pnpm 12+（workspace + catalog，`catalogMode: strict`）                                                                                                                                                                                                           |
| 任务编排   | Turborepo 2.11.2（任务拓扑 + 缓存 + 架构边界）                                                                                                                                                                                                                   |
| 类型系统   | TypeScript 双形态：包面是 TNB（classic 6.0.3 外壳 + 进程内 tsgo 7.0.2 引擎），检查器按「包内含不含 `.vue` / Vue JSX」选：有则 `vue-tsc`（admin、docs、mobile-app、hoc、四个 UI 包、miniapp），其余用 tsrs（[ADR 0031](../adr/0031-rust-toolchain-migration.md)） |
| 代码检查   | oxlint（`correctness` 兜底 + 少量显式增量）+ ESLint 10.3 flat config（`@antfu/eslint-config` + `@walnut/eslint-config`）；Vue 模板、本地规则、类型感知分层留 ESLint                                                                                              |
| 格式化     | oxfmt（`oxfmt --check` 是唯一真源，含 `sortPackageJson` / `sortImports`；ESLint 已 `stylistic: false`、`eslint-config-prettier` 兜底）                                                                                                                           |
| 版本管理   | pnpm 原生 release management（`versioning.fixed` 单一组：**全部 workspace 包**永远同版本，组成员数由 `versioning-config.test.ts` 机械拦）                                                                                                                        |
| 变更日志   | git-cliff 逐包渲染 `CHANGELOG.md`（PR 链接 + 贡献者）；`pnpm release` 另生成根 `changelog-latest.md`                                                                                                                                                             |
| 死代码检测 | Knip（当前读数与剩余 `ignoreIssues` 以 `pnpm walnut knip` 与 `knip.config.ts` 为准；仍不进硬门禁，见 [Knip](./knip.md)）                                                                                                                                         |
| Git Hooks  | lefthook（`lefthook.yml`）+ lint-staged                                                                                                                                                                                                                          |
| 前端框架   | Vue 3 + Vite 8 + Naive UI + UnoCSS                                                                                                                                                                                                                               |
| 后端框架   | NestJS 12 + SWC + PostgreSQL（TypeORM）+ Redis                                                                                                                                                                                                                   |
| 桌面壳     | Electron 45 + electron-vite 6（主进程 loopback 服务承载 admin dist，`/api` / `/socket` 反代到后端）                                                                                                                                                              |
| 移动端     | Vue 3 + Vite 8 + Capacitor 9（Android debug APK 先行；iOS 仅 CI 出包）                                                                                                                                                                                           |
| 小程序     | weapp-vite 7（Vite 8）+ wevu + Vue 3 SFC + Wot UI 2.5.1 + Tailwind 4（微信小程序；`touristappid` 占位、构建产物手动上传微信后台）                                                                                                                                |
| 文档引擎   | VitePress 1.6                                                                                                                                                                                                                                                    |
| Node 要求  | >= 24.24.0                                                                                                                                                                                                                                                       |

## 「我要加 X，该放哪」

> 这是本页最该被查的一张表。**判据写在最后一列** —— 它比位置更重要，因为它解释了为什么。
> 拿不准时先看最后一列：多数错误都来自「把只服务一个 app 的东西放进了共享包」。

| 我要加…                                                                 | 放哪                                | 具体位置                                                                                                                                                       | 判据 / 陷阱                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 跨端常量（响应码、枚举、路由）                                          | `@walnut/contract`                  | `packages/platform-any/contract/src/`                                                                                                                          | 前后端**直接消费**、不加包装层（ADR 0004）；有快照测试守护，改了会 diff                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 跨端类型（前后端都要用）                                                | `@walnut/types`                     | `packages/platform-any/types/src/<x>.d.ts`，并在 `src/index.d.ts` 补具名 re-export                                                                             | 纯类型、零运行时；子路径 `@walnut/types/<x>` 与根 `@walnut/types` 都可用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 纯函数工具（不碰 DOM、不碰 Vue）                                        | `@walnut/utils`                     | `packages/platform-any/utils-core/src/`                                                                                                                        | 准入 = **零平台专有 API + ≥1 真实消费者**（ADR 0035；只有前端消费不影响准入，密码学 / 安全类另加两端逐字节同源）；双格式 dist（ESM 主线 + CJS 兼容面）⇒ 引 Vue/DOM 就出界（ADR 0006）；必须补测试                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 浏览器工具 / Vue composable                                             | `@walnut/client`                    | `packages/platform-web/client/src/`                                                                                                                            | 仅浏览器；Vue 是 peerDependency；pinia 声明随 `createWalnutStore` 于 2026-12 退役                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| HTTP 实例 / 适配器机制                                                  | `@walnut/http`                      | `packages/platform-any/http/src/`                                                                                                                              | 只放机制：包名是 `@walnut/http`（旧名 axios），零 workspace 依赖；不认识业务码。2026-12-10 从 platform-web 上收 platform-any（[ADR 0041](../adr/0041-http-uplift-to-platform-any.md)）—— admin / miniapp 已消费同一套实例与拦截器接缝，mobile-app 仍走 fetch、可按结构接口接入                                                                                                                                                                                                                                                                                                                                          |
| 高阶组件 / 异步组件封装                                                 | `@walnut/hoc`                       | `packages/platform-web/hoc/src/`                                                                                                                               | 值语义 codec（`valueCodec`：`valueType` 的类型转换 + 分隔符序列化 `createSeparatorCodec`，纯函数，2026-12 Batch 2 取代 `WithValue` HOC）与统一乐观壳异步组件（`createOptimisticAsyncComponent`：即时 / 延迟双模式、壳守到内容就绪、`preload()`）；**peer 仅 vue、不依赖任何组件库**（自绘壳）；`@walnut/ui-composite` / `@walnut/ui-plugin` 依赖它（值语义 / 异步壳），方向单向 UI → hoc。见 [hoc-package-plan.md](../plans/hoc-package-plan.md)                                                                                                                                                                        |
| 跨端业务请求编排（响应码策略 / 重试预算 / 单飞 / 陈旧守卫）             | `@walnut/request`                   | `packages/business/request/src/`（`packages/business/` 与 platform-any / web 同级；**不是 SDK**）                                                              | 业务层拥有策略与端口（`SessionPort` / `SignerPort` / `CapPort` / `StepUpPort` 等）；`kind-lib` + `platform-any` + `layer-infra`，不新造 platform tag；不 import 认证 / 会话 SDK；仅 `response-sign.ts` import `@walnut/sign-sdk` 纯 crypto 原语（Round7 F1 修订）；源码直消费；admin（`./axios`）/ mobile（`./fetch`）/ miniapp（runtime + axios 胶水）三端已接入；见 [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md) / [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)                                                                                        |
| 平台无关的客户端协议 / 编排 SDK（签名 / 加密 / 存储 / 会话 / 日志候选） | `packages/platform-any/sdk/<主题>/` | `sdk/{sign,crypto,storage,auth}` 已落地（`@walnut/sign-sdk` / `@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk`）；`sdk/logging` 未创建        | 准入见 [SDK 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/README.md)：≥2 端真实消费或 wire 同源 + 平台无关 + 稳定公共 API / 端口 + 不接管请求生命周期 + 登记面（fixed / commitlint / attribution / knip / turbo 夹具）；四包边界与例外见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)                                                                                                                                                                                                                                                 |
| admin 专属 HTTP 适配 / 加解密 / 40119 弹窗 / 路由通知                   | `apps/admin`                        | `apps/admin/src/utils/http/business/`（ports 实现）、`apps/admin/src/utils/http/interceptors/`（旧回滚路径 + 加解密 / 40119 / 提示）                           | 跨端策略在 `@walnut/request`；通用加解密原语 / 存储 / 会话状态机已在 `sdk/{crypto,storage,auth}`，admin 只做端口与 UI 组合（加解密 / RSA 握手 / 40119 UI / 路由 / store 留端；`USE_LEGACY_INTERCEPTORS=true` 可切回旧拦截器）；缓存判据（`isBusinessSuccess`）由端注入                                                                                                                                                                                                                                                                                                                                                  |
| 可复用 UI 组件                                                          | 四层 UI 包（见右列）                | `packages/platform-web/ui/<层>/src/components/<Name>/{index.ts,index.vue,types.ts}`（多数组件三件；无自有 props 类型可省 `types.ts`，子组件放同目录或 `src/`） | 按 [UI 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md) §3.2 的判据顺序选层：`@walnut/ui`（base：naive 透传 + 零依赖展示原语 + 注入座位）、`@walnut/ui-composite`（在 naive / base 之上追加契约或能力，产出新的字段或展示契约）、`@walnut/ui-motion`（过渡 / 翻牌 / 滚动等时间维度）、`@walnut/ui-plugin`（以三方库为能力核心的封装，**轻 / 重能力库都走 optional peer**；宿主 `virtual:*` 留 admin）。包层源码直消费、`vue` / `naive-ui` 仅 peer、禁 `@/` 与模板 `$t`；Form / Table / CRUD / Tree 与 Host 业务壳留 admin（不建包，headless 拆分是长期触发项） |
| 只属于 admin 的组件 / store / 页面                                      | `apps/admin`                        | `src/components/**`、`src/store/modules/**`、`src/views/**`                                                                                                    | 组件一律 `index.ts`（导出）+ `index.vue`（实现）；API 函数以 `API` 结尾                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 桌面壳能力（托盘 / deep link / 通知 / loopback）                        | `apps/desktop`                      | 主进程 `src/main/*`；站点可见 API 在 `src/preload/index.ts`（`window.desktop`）                                                                                | 主进程零 workspace node 依赖（路线 A）；站点只经 `window.desktop` 调用、不直接碰 IPC；loopback 只绑 127.0.0.1 并反代 `/api` / `/socket`（D7）                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 桌面壳打包配置 / 原生资源（安装器、Fuses、图标、托盘图）                | `apps/desktop`                      | `build/`（`electron-builder.yml` / `after-pack.ts` / `icon.ico`）与 `resources/`（`tray.png`）；安装器产物落 `release/`（gitignored）                          | **不是**独立原生工程，只是 `@walnut/desktop` 内的打包配置与随源码资源；安装器 `cache: false`、只在 tag 的 release workflow 打；未签名分发与 macOS 分期见 [desktop-app-plan](../plans/desktop-app-plan.md) D5 / P3                                                                                                                                                                                                                                                                                                                                                                                                       |
| 移动端 App 页面 / web 内核                                              | `apps/mobile-app`                   | `src/**`（Vue 3 + Vite；HTTP 走 `src/http/fetch-client.ts` 的结构接口实现）                                                                                    | Capacitor 只消费 `webDir=dist`；Android 原生工程落 `infra/native/android`（D6，不是 workspace 包）；本批零业务内容，共享层经 `@walnut/contract` / `@walnut/utils` / `@walnut/client` 的接口接入                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 小程序页面 / 组件                                                       | `apps/miniapp`                      | `src/{pages,components}/**`（weapp-vite + wevu 的 Vue SFC；HTTP 经 `@walnut/http` 建实例，传输由 `src/http/axios-client.ts` 交给 `@wevu/web-apis`）            | UI 按端独立、不复用 web / mobile-app 的 UI（[mobile-miniapp-plan](../plans/mobile-miniapp-plan.md) D5）；只能消费 `platform-mini` / `platform-any`，误引 platform-web 包会被 boundaries 判红（D12）；主包 < 2MB 由构建后置核对                                                                                                                                                                                                                                                                                                                                                                                          |
| 后端接口                                                                | `apps/server`                       | `apps/api/src/modules/<domain>/`                                                                                                                               | 一模块一套 module / controller / service / basic.repository，规则见 `apps/server/AGENTS.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 后端内部共享能力                                                        | `apps/server/libs/<x>`              | 按分层新建 lib，或加进既有层                                                                                                                                   | 它们**不是** workspace 包，走 tsconfig `paths`，namespace `@walnut-server/*`（ADR 0007）；分层与依赖方向见 [ADR 0022](../adr/0022-backend-lib-layering-and-composition-roots.md)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 一条仓库门禁 / 脚本                                                     | `@walnut/scripts`                   | `src/ci/<name>.ts` + `bin/<name>.ts`                                                                                                                           | 新增门禁有**六步接线清单**（含命令表登记与入口形态的 CI 步骤），少一步就等于没接上 —— 见下                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 共享配置预设（ESLint / tsconfig / Vitest / commitlint）                 | 对应的 `tooling/<x>`                | 工具链包里与配置预设同族的那几个（见上面的结构树）                                                                                                             | 新增 tooling 包要同步 `pnpm-workspace.yaml` 的单一 fixed 组、`versioning-config.test.ts`、以及文档里的包清单                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Vite 插件封装 / 开发代理 / 构建期 env schema                            | `@walnut/vite-config`               | `tooling/vite-config/src/`                                                                                                                                     | 包内不 import 任何 app 文件：包信息、自定义元素、组件目录与 resolver 经 `options` 传入（[ADR 0030](../adr/0030-admin-build-config-as-tooling-package.md)）                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 一篇架构决策记录                                                        | 文档站 `content/adr/`               | `NNNN-<slug>.md`                                                                                                                                               | 形态由 `pnpm walnut lint:adr` 机械强制，形状约定见 [ADR 索引](../adr/index.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 一篇架构 / 工程文档                                                     | 文档站 `content/monorepo/`          | 新页 **+ 在 `.vitepress/config/zh.ts` 的 sidebar 里登记**                                                                                                      | 不登记 = 页面不可达（见 `apps/docs/AGENTS.md` 约定 3）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 一条**产品 / 功能**待办                                                 | 仓库根 `TODO.md`                    | 按「重要紧急」四档                                                                                                                                             | 与下面的架构待办**刻意分开**：产品取舍没有机械判据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 一条**架构 / 工程债**                                                   | [架构待办](./architecture-todo.md)  | P2 / P3 / 搁置 / 未裁决                                                                                                                                        | 每条都要能写出**一条机械判据**，否则它属于根 `TODO.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### 新增一条门禁的接线清单（六步，缺一不可）

以 `@walnut/scripts` 的某个 bin 为例 —— 本仓已有多条门禁，历史上漏接过步骤：

1. `src/ci/<name>.ts` 写**纯逻辑**（`collectFindings()` 之类）+ `bin/<name>.ts` 三行：
   ```ts
   import { main } from '../src/ci/<name>.ts'
   import { runCli } from '../src/lib/cli.ts'

   await runCli(main)
   ```
2. `tooling/scripts/package.json` 的 `bin` 里登记；
3. **登记进命令表**：`tooling/scripts/src/lib/commands.ts` 加一项（`id` 沿用 `<name>` 的脚本名、
   分组、`label`、`why`，argv 写成 `['exec', 'walnut-<name>']`）。根 `package.json` **不再加脚本**
   —— 它只留外部契约与日常主干的那几条；`commands.test.ts` 会机械校验根脚本集合与命令表的一致性。
   入口对每条命令有缺省的时长上限（15 分钟）；**自己给各部分定了预算的编排型命令**（prepush、
   ci:local）与耗时没有上界的命令（images:*）要显式写 `budgetMs: 0`，否则入口层会把「几段合法耗时
   加起来」判成卡死；
4. **接进推送前门禁表**：`tooling/scripts/src/ci/prepush.ts` 的 `PREPUSH_GATES` 里加一项
   （`{ id, label, argv, why }` —— **`why` 要写清「凭什么它在推送前必须跑」**）。执行器并行跑、
   每段报耗时，`argv` 的首词是命令表 id；`prepush.test.ts` 会机械校验**每一段的首词都落到真实
   存在的可执行名字上**（打错一个名字 = 一整段门禁静默消失）。**经 turbo 扇出的段**
   （`exec turbo run <包级任务>`）要进同一条重道（`lane: TURBO_LANE`）互斥：并发上限数的是「段」，
   数不到段里面的扇出，几路扇出同时跑会把机器抢满、让带写死超时的子进程假红（用例按这条判据机械核对，
   漏填会红；依据见 `PrepushGate.lane` 的注释）；
5. **接进 `ci.yml` 的 quality job**，步骤写成入口形态：`run: pnpm walnut <name>`；
6. 若它也属于发版前必须过的，再加进 `tooling/release/src/release/steps.ts` 的电池
   （`steps.test.ts` 会校验整表；电池与门禁表里的 argv 字面量保原样，由执行器按名解析）。

#### 门禁的**输出与退出码**口径（2026-09-23 统一，别各写各的）

**退出码不由门禁决定**，由 `lib/cli.ts` 的 `runCli` 一处映射 —— 门禁只负责「抛什么」：

| 门禁里怎么做                       | 退出码 | 含义                                               |
| ---------------------------------- | ------ | -------------------------------------------------- |
| 正常 `return`                      | **0**  | 通过                                               |
| `throw new ViolationError('…')`    | **1**  | 查出违规（改代码就能过）                           |
| `throw new PreconditionError('…')` | **2**  | 前置条件未满足（先修环境再重跑）                   |
| 别的异常（`TypeError` 等）         | **1**  | 脚本自己出问题 —— 不该让人去修一个不存在的前置条件 |

**输出走 `lib/log.ts`，不直接用 `console.*`**（它有 TTY/管道两条正确路径；`console.*` 在 POSIX 管道下
配合 `process.exit` 会**丢输出**）。四种出口，够用且不重叠：

| 出口                                      | 去哪   | 什么时候用                                   |
| ----------------------------------------- | ------ | -------------------------------------------- |
| `line('ok' \| 'warning', text)`           | stdout | **结论行**（带标记）                         |
| `lineErr('violation' \| 'warning', text)` | stderr | 违规结论 / 降级提示                          |
| `out(text)`                               | stdout | **上下文字**（"这次扫了多少东西"），不带标记 |
| `err(text)`                               | stderr | 明细与「修法：…」，不带标记                  |

**结语由 `runCli` 统一打**（`✖ <ViolationError 的消息>` / `✖ 前置条件未满足：<消息>`）：
门禁自己打**明细**，最后一行让 `runCli` 说 —— 于是所有门禁的收尾长得一样。
标记词表在 `log.ts` 的 `MARK`（`✅` / `✖` / `⚠` / `⏭️`）。

> ⚠️ **`prepush` 的对齐表格是唯一例外**：那里用 `✓` / `✗` 而不是 `✅` / `✖`，
> 因为表格靠 `padStart` 对齐、而 emoji 是**双宽**字符，混进去整列会歪。

> ⚠️ **发版 CLI（`@walnut/release`）也保留自己的顶层 catch**：它的映射多一条规则
> （子进程退出码 2 也算前置条件未满足 → 2），但**词表与出口是同一套**（`log.ts` + `errors.ts`）。
> 别为了"形式统一"把它硬塞进 `runCli` —— 那会丢掉那条规则。

> 另外两条约定：门禁**由 `pnpm install --force` 才会重新链接 bin**（`pnpm install` 有时不重链）；
> 以及**宁可漏报不可误报** —— 一个开始误报的门禁会被无视，等于没做（各门禁模块顶部都写了这条取舍）。

## 仓库全景

### 双层级 monorepo

项目存在**两层**包管理结构：

```
walnut-admin/                        ← Turborepo + pnpm workspace（外层）
├── apps/
│   ├── admin/                       ← @walnut/admin（Vue3 SPA）
│   ├── server/                      ← @walnut/server（NestJS API）
│   │   ├── apps/api/                ← NestJS 默认部署单元（HTTP + cron + Bull）
│   │   ├── apps/worker/             ← 可选第二进程（cron + Bull，默认不启动）
│   │   ├── apps/cli/                ← 工具入口（migration / openapi 导出）
│   │   └── libs/                    ← NestJS CLI monorepo（内层，内部 lib 分六层）
│   ├── docs/                        ← @walnut/docs（VitePress 文档站）
│   ├── desktop/                     ← @walnut/desktop（Electron 壳：loopback 承载 admin dist + 反代后端）
│   ├── mobile-app/                  ← @walnut/mobile-app（Vue 3 + Vite + Capacitor；原生工程在 infra/native/android）
│   └── miniapp/                     ← @walnut/miniapp（weapp-vite 7 + wevu + Vue 3 SFC；微信小程序）
├── packages/                        ← 共享库（按平台分组，ADR 0017）
│   ├── platform-any/                ← 运行时无关
│   │   ├── contract/                ← @walnut/contract（类型 + 常量）
│   │   ├── types/                   ← @walnut/types（类型声明）
│   │   ├── utils-core/              ← @walnut/utils（纯函数工具；目录名 ≠ 包名）
│   │   ├── http/                    ← @walnut/http（axios 机制层：实例 + adapter 链；原名 axios，2026-12 上收）
│   │   └── sdk/                     ← SDK 目录组（容器，无 package.json；判据见 packages/platform-any/sdk/README.md）
│   │       ├── sign/                ← @walnut/sign-sdk（签名协议：/protocol /request /response；v1 / native 已删）
│   │       ├── crypto/              ← @walnut/crypto-sdk（无状态原语：AES-GCM / RSA-OAEP / P-256 / HMAC / HKDF / 编码 / KAT / exportKey helper）
│   │       ├── storage/             ← @walnut/storage-sdk（记录 v2 + AAD / keyring / rotation / SecureVault 核心；Web adapter 在 @walnut/client）
│   │       ├── auth/                ← @walnut/auth-sdk（会话 / 刷新单飞 / 签名材料 / 清理 / step-up 事件；端口注入）
│   │       ├── session-key/         ← @walnut/session-key-sdk（每会话 P-256 生命周期 + v3 签名；三套端已接）
│   │       └── device/              ← @walnut/device-identity-sdk（Device ID / 设备 RSA / PoP / R2-B；三套端已收编）
│   ├── business/                    ← 业务封装层（与 platform-any / platform-web 同级；跨端业务编排，不含 UI；ADR 0052）
│   │   ├── request/                 ← @walnut/request（业务请求层：策略 / 重试预算 / 单飞 / 陈旧守卫 / step-up / 响应验签；不是 SDK）
│   │   └── error-presentation/      ← @walnut/error-presentation（90 码 BASE + 三端 override + 变体 + 会话终态 + resolver；三端已接入；包内 `test` 全绿）
│   ├── platform-web/                ← 浏览器 / Vue（纯源码，不构建）
│   │   ├── client/                  ← @walnut/client
│   │   ├── hoc/                     ← @walnut/hoc（值转换与乐观壳异步组件；peer 仅 vue）
│   │   └── ui/                      ← UI 目录组（容器，无 package.json；分层见下一级）
│   │       ├── base/                ← @walnut/ui（base：naive 透传 + 零依赖原语）
│   │       ├── composite/           ← @walnut/ui-composite（在 base / naive 之上追加契约）
│   │       ├── motion/              ← @walnut/ui-motion（过渡 / 翻牌 / 滚动）
│   │       └── plugin/              ← @walnut/ui-plugin（三方封装，轻 / 重能力库均走 optional peer）
│   └── generated/                   ← 零手写的生成物
│       └── api-types/               ← @walnut/api-types（openapi-typescript 从 server 的 openapi.json 产出）
├── tooling/                         ← 工具链包（与 apps、packages 同级，ADR 0028）
│   ├── tsconfig/                    ← @walnut/tsconfig（纯 JSON 预设 base / ts / vue）
│   ├── eslint-config/               ← @walnut/eslint-config（base / vue / nest）
│   ├── commitlint-config/           ← @walnut/commitlint-config
│   ├── vitest-config/               ← @walnut/vitest-config（共享 Vitest 预设）
│   ├── vite-config/                 ← @walnut/vite-config（Vite 插件表 / 开发代理 / env schema / 构建期读写）
│   ├── scripts/                     ← @walnut/scripts（仓库级脚本：lib / ci / env / docs + bin）
│   └── release/                     ← @walnut/release（发版编排，bin walnut-release）
├── turbo.json                       ← 任务定义 + 缓存 + 架构边界
├── pnpm-workspace.yaml              ← workspace 声明 + catalog + versioning
├── tsconfig.json                    ← 仓库根 TS 配置（extends @walnut/tsconfig/base.json）
├── eslint.config.ts                 ← 根 ESLint 入口
├── knip.config.ts                   ← 死代码检测配置
└── TODO.md                          ← 产品 / 功能待办（与架构待办分开的两本账）
```

**外层**（Turborepo 层面）：`apps/*` + `packages/platform-any/*`（含 SDK 目录组 `packages/platform-any/sdk/*`）+ `packages/business/*`（业务封装层；当前只有 `request`）+ `packages/platform-web/*`（含 UI 目录组 `packages/platform-web/ui/*`）+ `packages/generated/*` + `tooling/*` 的 workspace 包，通过 pnpm workspace 协议（`workspace:*`）相互引用。

**内层**（Server 内部）：`apps/server/libs/*` 下的 NestJS 内部库（按「基建 → 技术 → identity 内核 → 领域域 → 装配（guards）→ app-domain」六层，其中技术层在 `eslint.config.ts` 里拆成 tech-base（设施）/ tech-assemble（跨域装配内核）两条 `layer`；完整清单以目录为准），通过 TypeScript `paths` 映射解析，不走 pnpm workspace。命名空间为 `@walnut-server/*`，与外层 `@walnut/*` 物理分离。`apps/api` 是默认部署单元（组合根），`apps/worker` / `apps/cli` 是同一 workspace 内的可选组合入口，不是新服务 —— 见 [ADR 0022](../adr/0022-backend-lib-layering-and-composition-roots.md)。

### 关键设计决策

1. **同一模块系统、两条构建链**：前后端都是 ESM（`type: module`），前端 Vite + `moduleResolution: "bundler"`，后端 Nest CLI + SWC + 同一套 `esnext` / `bundler` 语义；差异在装饰器元数据、发射形态与内部 lib 的 `paths`（ADR 0012 / [ADR 0033](../adr/0033-server-esm-migration.md)）。Server **不继承**任何 `@walnut/tsconfig` 预设。
2. **两个命名空间**：`@walnut/*`（外层，pnpm workspace 包）和 `@walnut-server/*`（内层，NestJS internal libs）。物理分离，无命名冲突。
3. **catalog 统一版本**：依赖版本只写在 `pnpm-workspace.yaml` 的 `catalog:` 段，`catalogMode: strict` 阻止包内直接写版本号。
4. **`hoist: false`**：严格依赖隔离 —— 每个包只能解析自己 `package.json` 中声明的依赖。仅有少数**精确包名**的 `publicHoistPattern` 例外被提升到根 `node_modules/`。
5. **供应链防护**：`minimumReleaseAge`（发布冷却期）、`trustPolicy: no-downgrade`（拒绝可信度下降的版本）、`blockExoticSubdeps`（传递依赖禁止异源）三项由 pnpm 在安装时校验 lockfile。
6. **依赖构建脚本白名单只放行少数几条**：`@sentry/cli`、`electron`（postinstall 下载 Electron 二进制）与 `lefthook`（postinstall 就是 `lefthook install`，不放行则 git 钩子静默消失，见 ADR 0018）；其余原生模块通过 `optionalDependencies` 分发预编译产物，不需要构建脚本。完整清单以 `pnpm-workspace.yaml` 的 `allowBuilds` 为准。

## 共享包体系

### 依赖图

```
@walnut/contract          ← 基础层（类型 + 常量）
    ↑
@walnut/utils             ← 双端同源 + 平台无关纯函数（只依赖 contract，ADR 0035）
    ↑
@walnut/http              ← platform-any：axios 机制层（实例 + adapter 链；只依赖 npm 包，ADR 0041）
    ↑
@walnut/request           ← business：业务请求层（依赖 contract / utils / http；端口注入；源码直消费；admin / miniapp / mobile 已接入；ADR 0052 / 0053）
    ↑
@walnut/client  @walnut/hoc
    ← 浏览器/Vue 层（client 依赖 api-types + utils + contract + storage-sdk + crypto-sdk；hoc 依赖 contract/types，peer 仅 vue）
    ↑
@walnut/ui (base)  @walnut/ui-motion
    ← UI 目录组的两个底层：base 依赖 client / types / easy-fns-ts，peer 仅 vue / naive-ui；
      motion 的 peer 只有 vue（不 import naive-ui）
    ↑
@walnut/ui-composite   ← 在 base / naive 之上追加契约或能力，产出新的字段 / 展示契约
    ↑
@walnut/ui-plugin      ← 以三方库为能力核心的封装（轻 / 重能力库都进本包）；三方能力库走 optional peer
    ↑
@walnut/admin（desktop 渲染层即 admin dist）  @walnut/mobile-app
    ← web 侧消费所有共享包（desktop 主进程零 workspace node 依赖，D6）
@walnut/miniapp        ← platform-mini：只消费 platform-any（contract / types / utils / http）
```

> 四层 UI 的**逐边方向矩阵**（谁能依赖谁）以 [组级 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md) §4 为准，`pnpm walnut lint:ui-layers` 按它逐包核对。
> 请求签名 SDK 的目录组判据、子包规则与后续 SDK 登记面以 [SDK 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/README.md) 为准。
> `@walnut/auth-sdk` 不画进这条依赖链：它由各端 adapter 注入实现 `SessionPort`（结构镜像），不反向依赖 request / crypto / storage / sign；
> `@walnut/storage-sdk` 只依赖 `@walnut/crypto-sdk`，不知道 token / session 语义。四包边界见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)。
> SDK 子链：`@walnut/contract → @walnut/crypto-sdk → @walnut/storage-sdk → @walnut/client → admin`；`@walnut/sign-sdk` 依赖 contract + utils；`@walnut/auth-sdk` 为零运行时依赖的纯端口状态机。
> **当前事实（最终收尾；以下 Round 段为历史过程，冲突时以本行与 [签名与加密体系](/content/shared/sign) 为准）**：server legacy 已删（v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey`）；`X-Sign-Version` 缺失 / 未知 → 40112，**v2 是唯一回退**。`@walnut/sign-sdk` 拆 `/protocol` / `/request` / `/response`，原语与 `exportKey` 归 `@walnut/crypto-sdk`。`@walnut/device-identity-sdk` 已三端收编；`@walnut/session-key-sdk`（v3 / pre-auth）、响应签 v3（`resp-v3` / 错误壳 / 设备绑定）已落盘，开关默认 `off`。`@walnut/error-presentation` 已三端接入（adapter 机械翻译；包内 `test` 全绿）；影像覆盖与未采项见 [影像归档](/content/errors/evidence#gaps)。`v1` / `SIGN_V2_MODE=required` 等仅存在于下列过程记录。
>
> **Round5 构建 / 审计**：四包统一 tsdown 双配置（ESM + CJS + `.d.ts` + IIFE）+ 混淆单行 `.min.js` + `verify-bundle`（`ec1c561e`；version 0.2.8；VM 全局键恰为各自命名空间）；运行时 `source` 条件保留，admin / miniapp 源码直消费、mobile 未配 `source` 走 dist（turbo `^build` 先构建）。**storage Web adapter（`web.ts` / `legacy.ts` + 旧主密钥迁移）已迁 `@walnut/client/persistent/storage-vault/`**（`af240b4d`），SDK 只留核心；**auth P1-5 已落地**（`5d16f00f`：新增 `@walnut/request/refresh-policy`；错误码 / 重试 / 失败清态归 request；auth-sdk 只留一次 issue + merge + version/stale/单飞/清理/事件/signMaterial；`restore()` 留作机制无生产调用）；**RSA R1 已落地**（`2d0f8b16`：3 个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；R1b 候选 `/auth/keys`、`/shared/ali/sts`；R2–R4 保留）。逐项见 [Round5 四 SDK 独立审计与加固摘要](/content/shared/sign)。
>
> **Round6 更新（2026-12-19，最终 HEAD `fa6d86a3`；详见 [Round6 实现摘要](/content/shared/sign)）**：crypto-sdk 增 `RsaProvider`（WebCrypto 优先）+ 可选子路径 `@walnut/crypto-sdk/rsa-purejs`（`node-rsa@2.1.0` 纯 JS fallback，失败不降级）；miniapp / mobile 接入设备 RSA + PoP + `/aes-key`，**四端统一 browser-style 签名**（旧 native `signKey` 退役，40112 / `/sign/miniapp/key` 40122）；`exportKey` 统一为**客户端加密根**（服务端不签发；旧 `sessionDataKey` / `sessionExportKey` 已移除；`sessionKey` 仍是签名根）；auth-sdk `restore()` 已移出 SDK、A7 跨实例 refresh 共享、`SessionEndReason` 统一到 `@walnut/contract`；storage-sdk 增 `.bak` 自动恢复 / `.anchor` / 同步记录层（`sealRecordSync` / `openRecordSync`）与零化 best-effort。
>
> **Round7 更新（2026-12-20，已落地；收口 `b6c56772`；详见 [Round7 实现摘要](/content/shared/sign)）**：**Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 **UA** / `ticketId`；wire body SHA-256；`kid=e<epoch>` 12h；Round7 时点默认 `dual` + 高敏清单（Round8 起 `required`）；四端全量 + 匿名单因子 `anon:req`；`req.walnutSignV2`）、**一次性 step-up ticket**（40119 → `/security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 原子消费；旧 15 分钟 `sensitive_op:*` 下线）、**响应签名**（`X-Response-Sign` + 共享白名单 + `no-store` + 客户端 fail-closed 40099）、**R2-B**（旧钥 proof；reset 只认 fresh-login / 内联凭据）与**旧签名退役**（`/security/sign/miniapp/key` 40400；`MiniAppSignService` / `NativeSignService` / 旧拦截器 / `SIGN_CREDENTIALS` 删除）已合入。`@walnut/request` 增 `responseSign` 端口、wireBody 归一与 `X-Sign-Ticket` 重放；`@walnut/sign-sdk` 增 v2 信封 / 派生 / 匿名 key；`@walnut/contract` 增 `response-sign` 共享白名单与 `SIGN_VERSION` / `SIGN_TICKET` 头；**无新 SDK 包、无 DB migration**。真实回归：MFA-pending `@WalnutAdminGuardMFAFree()`、响应签 `getAuthSessionKeyHash` Buffer 回水。
> **Round8 收尾（2026-12-20；基线 `3182fc8b` + 本轮改动；详见 [Round7 实现摘要 §13](/content/shared/sign)）**：`SIGN_V2_MODE` 默认改 **`required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚），v1 解析保留；**SEC-5**（nonce 验签后记录 + `/security/sign/challenge` 20 次 / 60s / IP 限流）；**OTP-only 改密 reauth ticket 等价 proof**（仅 `change-password/finish`，且仅账号无可用 step-up 方式时）；**sign / 响应签名指标**；无新 SDK 包 / 无 DB migration / 不改 API 路径。
> 封装架构与 v2 数据流（Mermaid：四端 → SDK 机制层 → `@walnut/request` → server SignGuard）见 [四端 SDK 架构与 Sign v2 数据流](/content/shared/sign)；
> 长期路线（DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限范围）见 [P1/P2 与长期路线](/content/shared/sign)，均**未实施、不是必选**；**Round8 决策：DPoP / RFC 9421 均 A 暂不立项、条件触发**。per-session 非对称已由 Round12 的 ADR 0055 实现（见下）。
> **Round12（已提交本分支，PR #49 待合并；未发布）**：新增 `@walnut/session-key-sdk`（每会话 P-256 生命周期 + v3 签名）；`@walnut/crypto-sdk` 增 P-256（WebCrypto + noble 纯 JS）；`@walnut/sign-sdk/protocol` 落 v3 / v3-pre；server 新增 5 个 session-key 端点 + v3 / v3-pre 验签；admin / miniapp / mobile 已登录 v3 客户端；新增 40125–40129；只读运维总览 `GET /app/monitor/ops/overview`（复用 `app:monitor:server:system`，零 seed）。**`SIGN_V3_MODE` 默认 `off`、v2 仍是生产默认；未切 `required`。** 独立 review 的 7 项均已修并验证（跨层）；preauth 客户端已交报告（真实 WebCrypto + 真实 HTTP 3/3）；`@walnut/device-identity-sdk` 已三端收编；server legacy / sign-sdk 拆分 / SDK 三端迁移已落盘；非对称响应签未做。Round12 最终真运行端 E2E 已跑（Web 三模式 / Desktop 真壳 / 3 套端真 DevTools / mobile 真 AVD）；真机未验。详见 [Round12 验证快照](../reports/round12-v3-validation.md) 与 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。

### 各包职责

| 包                            | 职责                                                                                                                                                                                                                                                                                                                                                                                                         | 关键依赖                                                                                                                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/contract`            | 共享类型、DTO、枚举、API 契约                                                                                                                                                                                                                                                                                                                                                                                | 零运行时依赖                                                                                                                                                                                                                                               |
| `@walnut/utils`               | 双端同源 + 平台无关纯函数（sign-raw / object-paths / error-boundary / http-envelope / i18n-messages / list-filters / nonce / transition-names）                                                                                                                                                                                                                                                              | `@walnut/contract`                                                                                                                                                                                                                                         |
| `@walnut/types`               | 环境类型声明（universal / storage / deep-ref / object-key）                                                                                                                                                                                                                                                                                                                                                  | 零依赖                                                                                                                                                                                                                                                     |
| `@walnut/client`              | 浏览器工具 + Vue composables（store 工厂 `createWalnutStore` 已于 2026-12 退役）                                                                                                                                                                                                                                                                                                                             | Vue 3（peer）、`@walnut/api-types`、`@walnut/contract`、`@walnut/types`、`@walnut/utils`、`@vueuse/core`、`detectincognitojs`、`easy-fns-ts`、`idb`、`js-base64`、`lodash-es`、`superjson`                                                                 |
| `@walnut/hoc`                 | 值语义 codec（`valueCodec`：`valueType` 类型转换 + `createSeparatorCodec` 分隔符序列化）与统一乐观壳异步组件（`createOptimisticAsyncComponent`，即时 / 延迟双模式）                                                                                                                                                                                                                                          | Vue 3（peer）、`@walnut/contract`                                                                                                                                                                                                                          |
| `@walnut/http`                | HTTP 实例 / 适配器机制（策略在业务层）；platform-any，admin / miniapp 已消费                                                                                                                                                                                                                                                                                                                                 | axios + lru-cache + nanoid（零 workspace 依赖）                                                                                                                                                                                                            |
| `@walnut/request`             | 业务请求层（`packages/business/request`；不是 SDK）：响应码 canonical 表 + 端点策略、重试 / 重放预算、单飞 `endSession`、陈旧守卫、`40102-rotate`、端口 `SessionPort` / `SignerPort` / `CapPort` / `StepUpPort` / **`responseSign`** 等；**Round7 增 wireBody 归一、`X-Sign-Ticket` 重放编排、响应验签 fail-closed**；admin（`./axios`）/ miniapp（runtime + axios 胶水）/ mobile-app（`./fetch`）三端已接入 | `@walnut/contract`、`@walnut/utils`、`@walnut/http`（仅 `./axios`）；不 import 认证 / 会话 SDK；仅 `response-sign.ts` import `@walnut/sign-sdk` 纯 crypto 原语（Round7 F1 修订）；源码直消费、无 build                                                     |
| `@walnut/sign-sdk`            | 签名协议 SDK：`/protocol`（v2 canonical 委托 utils + v3 / v3-pre / PoP / nonce / UA）、`/request`（v2 请求签）、`/response`（kResp / kRespDevice / resp-v2 / resp-v3 / HMAC 比对）；根 barrel = 协议公共面；原语与 `exportKey` 已迁 `@walnut/crypto-sdk`；v1 / native / request-signer 已删                                                                                                                  | `@walnut/contract`、`@walnut/crypto-sdk`、`@walnut/utils`；tsdown + `javascript-obfuscator`（仅构建期）                                                                                                                                                    |
| `@walnut/crypto-sdk`          | 无状态密码学机制 SDK：AES-256-GCM / RSA-OAEP-SHA256 / P-256（WebCrypto + pure-js）/ HMAC / HKDF / 编码 / v1 字段信封 / 单步握手 / KAT；`exportKey` helper 与签名原语已归此；`RsaProvider` 句柄版 v1 入口；不读存储、不发 HTTP、不认识业务码；三套端已消费                                                                                                                                                    | `@walnut/contract`；source-first；tsdown 构建（ESM / CJS / `.d.ts` / IIFE / 混淆 `.min.js`）；`node-rsa` 仅被 `rsa-purejs` 子路径 import                                                                                                                   |
| `@walnut/storage-sdk`         | 加密存储 SDK：记录 v2 + AAD、keyring（kid / generation / rotate / retire）、SecureVault 核心、`.bak` 恢复 / `.anchor`；**三端三种有效消费深度**：miniapp 完整直接、admin 经 `@walnut/client` vault 间接、mobile 只消费 record-v2 AAD（Keystore 保根）；Web adapter 在 `@walnut/client/persistent/storage-vault/`                                                                                             | `@walnut/crypto-sdk`；source-first；tsdown 构建；平台 adapter 留端                                                                                                                                                                                         |
| `@walnut/auth-sdk`            | 认证 / 会话编排 SDK：会话记录 / version / 刷新单飞（锁）/ 一次 issue + merge + 版本 / 陈旧守卫 / 签名材料协调 / 清理顺序 / step-up 标记 / 事件；不含错误码 / 重试 / 失败清态（归 `@walnut/request/refresh-policy`）；三端接入；`restore()` 已移出 SDK，`SessionEndReason` 在 contract                                                                                                                        | 端口注入，不依赖 crypto / storage / request / sign；实现 `@walnut/request` 的 `SessionPort` 结构镜像；source-first；tsdown 构建                                                                                                                            |
| `@walnut/session-key-sdk`     | 每会话 P-256（`sk1-`）生命周期：登记 / PoP / rotate / revoke / status；v3 请求签名；不含错误码动作 / UI / 重试策略（协议级错误词表与 40128 重试为协议例外）                                                                                                                                                                                                                                                  | `@walnut/sign-sdk`（协议）、`@walnut/contract`；纯 TS 端口注入；三套端已消费                                                                                                                                                                               |
| `@walnut/device-identity-sdk` | 设备身份域：Device ID ensure / reset、设备 RSA 生成 / 安全存储 / 加载 / 清理、PoP、R2-B 旧钥 proof / reset / rotate、`aesKey` 解包；不 import `storage-sdk` / `sign-sdk`                                                                                                                                                                                                                                     | `@walnut/crypto-sdk`、`@walnut/contract`；三套端已收编（`80 tests`）；旧副本已删或降为 adapter                                                                                                                                                             |
| `@walnut/error-presentation`  | 错误码用户侧表现策略（business，不是 SDK）：90 码 BASE + 三套端 override + 变体 + `describeSessionEndNotice` + 纯函数 resolver；不 import UI / 路由 / 网络 / SDK                                                                                                                                                                                                                                             | 只依赖 `@walnut/contract`；三端已接入；包内 `test` 全绿                                                                                                                                                                                                    |
| `@walnut/ui`                  | base 层：naive-ui 透传与零依赖展示原语（DatePicker / Input / Button / Icon / Arrow …）                                                                                                                                                                                                                                                                                                                       | Vue 3 / naive-ui（peer）、`@walnut/client`、`@walnut/types`、`@iconify/vue`、`@vueuse/core`、`easy-fns-ts`                                                                                                                                                 |
| `@walnut/ui-composite`        | composite 层：在 naive / base 之上追加契约或能力，产出新的字段 / 展示契约（Select / Radio / ButtonConfirm …）                                                                                                                                                                                                                                                                                                | Vue 3 / naive-ui（peer）、`@walnut/ui`、`@walnut/ui-motion`、`@walnut/hoc`、`@walnut/client`、`@walnut/types`、`@walnut/utils`、`@vueuse/core`、`easy-fns-ts`、`lodash-es`                                                                                 |
| `@walnut/ui-motion`           | motion 层：过渡 / 翻牌 / 滚动等时间维度展示（Transition / Flipper / FlipClock / TextScroll）                                                                                                                                                                                                                                                                                                                 | Vue 3（peer，唯一 peer）、`@walnut/client`、`@vueuse/core`、`animate.css`、`easy-fns-ts`、`lodash-es`                                                                                                                                                      |
| `@walnut/ui-plugin`           | plugin 层：以三方库为能力核心的封装（Password / SignPad / Vendor 封装 …），轻 / 重能力库均走 optional peer                                                                                                                                                                                                                                                                                                   | Vue 3 / naive-ui（peer）+ 各组件的能力库（optional peer，清单以 plugin manifest 为判据）、`@walnut/ui`、`@walnut/ui-composite`、`@walnut/hoc`、`@walnut/client`、`@walnut/contract`、`@walnut/utils`、`@vueuse/core`、`easy-fns-ts`、`lodash-es`、`nanoid` |
| `@walnut/eslint-config`       | ESLint 共享预设（base / vue / nest）                                                                                                                                                                                                                                                                                                                                                                         | ESLint（peer）                                                                                                                                                                                                                                             |
| `@walnut/commitlint-config`   | commitlint 规则（scope-enum 等）                                                                                                                                                                                                                                                                                                                                                                             | commitlint                                                                                                                                                                                                                                                 |
| `@walnut/tsconfig`            | 纯 JSON tsconfig 预设，无依赖、无源码                                                                                                                                                                                                                                                                                                                                                                        | 无                                                                                                                                                                                                                                                         |
| `@walnut/vitest-config`       | 共享 Vitest 预设（发现规则 / 环境 / 覆盖率）                                                                                                                                                                                                                                                                                                                                                                 | vitest（peer）                                                                                                                                                                                                                                             |
| `@walnut/vite-config`         | Vite 插件表 / 开发代理 / 环境变量 schema / 构建期读写工具                                                                                                                                                                                                                                                                                                                                                    | vite、vue（peer）                                                                                                                                                                                                                                          |
| `@walnut/scripts`             | 仓库级脚本通用层：`lib/` 纯逻辑、`ci/` 门禁、`env/` 加解密，经 bin 被根 scripts 调用                                                                                                                                                                                                                                                                                                                         | `@dotenvx/dotenvx`、`typescript`                                                                                                                                                                                                                           |
| `@walnut/release`             | 发版编排（`src/release/`），bin `walnut-release`                                                                                                                                                                                                                                                                                                                                                             | `@walnut/scripts`、git-cliff、yaml                                                                                                                                                                                                                         |

> **每个包自己的「契约 / 配置 / 扩展点 / 已知限制」写在它自己的 `README.md` 里**，不在这里重复 ——
> 那些内容离代码越近越不容易漂。逐包入口：
> [`contract`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/contract/README.md) ·
> [`types`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/types/README.md) ·
> [`utils`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/utils-core/README.md) ·
> [`client`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/client/README.md) ·
> [`http`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/http/README.md) ·
> [`business` 目录组](https://github.com/walnut-admin/walnut-admin/blob/main/packages/business/README.md) ·
> [`request`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/business/request/README.md) ·
> [`sdk` 目录组](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/README.md) ·
> [`sign-sdk`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/sign/README.md) ·
> [`crypto-sdk`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/crypto/README.md) ·
> [`storage-sdk`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/storage/README.md) ·
> [`auth-sdk`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/auth/README.md) ·
> [`ui`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md) ·
> [`tsconfig`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/tsconfig/README.md) ·
> [`eslint-config`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/README.md) ·
> [`commitlint-config`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/commitlint-config/README.md) ·
> [`vitest-config`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/vitest-config/README.md) ·
> [`vite-config`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/vite-config/README.md) ·
> [`scripts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/README.md) ·
> [`release`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/release/README.md)；
> 后端内部 lib 的逐库说明：基建 lib 各有 `apps/server/libs/<x>/README.md`；其余领域 / 技术 lib 的说明在 `libs/<x>/src` 的文件头注释与 [ADR 0022](../adr/0022-backend-lib-layering-and-composition-roots.md)。

### 消费方式

- **前端**（Vite）：通过 `workspace:*` symlink 直接消费源码（JIT 模式，ADR 0005）
- **后端**（NestJS，`type: module`）：通过 `workspace:*` symlink 消费**ESM 构建产物**（`exports` 的 `import` 条件，ADR 0002 / 0033）；`require` 条件保留给仍走 require 的 CJS 消费方（如 `apps/e2e` 的 `lib/protocol`）
- **不发布 npm**：当前为内部 monorepo。平台包不含 `private` 字段（表示代码公开可见，**不**代表要发布到 npm）；各 app 与 `@walnut/scripts` / `@walnut/release` / `@walnut/tsconfig` 为 `private: true`。

### 多端消费（2026-12）

三端（desktop / mobile-app / miniapp）消费同一组共享包，但消费面与轴不同：

- **`@walnut/contract` / `@walnut/types` / `@walnut/utils` 是三端的公共底座**：desktop 的渲染层就是 admin（三者全用）；mobile-app 用 contract / utils；miniapp 三者都用（纯类型 `@walnut/types` 只在构建期存在）。miniapp 经 Vite 的 `resolve.conditions: ['source', ...defaultClientConditions]` 消费 contract / utils 的**源码**（共享包 exports 带 `source` 条件）：共享包源码不引入 Node API，vendor 仅有 guarded 探测；不再有旧构建链的 alias / compile.include hack。
- **HTTP 的跨端缝隙是 `@walnut/client/api/base` 的 `BaseAPIHttpClient` 结构接口**（get / post / put / delete 四方法，不绑定传输实现）。三端各自注入传输实现：desktop 不新写 adapter —— 渲染层是 admin，既有 `AppAxios` 结构上满足该接口，传输由壳内 loopback 反代承担（[ADR 0040](../adr/0040-desktop-shell-loopback-integration.md)）；mobile-app 用 `fetch` 实现并 `import type` 该接口；miniapp 按同一形状声明 `HttpClient`，**传输机制复用 `@walnut/http`**（2026-12-10 上收 platform-any 后 `platform-mini` 的 allow 表已放行，[ADR 0041](../adr/0041-http-uplift-to-platform-any.md)）：`src/http/axios-client.ts` 用 `new Axios({ originalConfig, transformers })` 建实例、把信封解包挂成 `responseInterceptors`，fetch / XHR 由 `@wevu/web-apis` 的 Web Runtime 在构建期注入（[axios](../frontend/base/axios.md) 的「小程序端」一节）。
- **2026-12-19 起三端请求编排上收业务层**：admin（含 desktop 渲染层）走 `@walnut/request` 的 `./axios`、mobile-app 走 `./fetch`、miniapp 走 `createBusinessRuntime` + axios 胶水（ADR 0052 / 0053）；
  由它拥有响应码策略 / 重试预算 / 单飞 / 陈旧守卫 / `40102-rotate`，并通过 `SessionPort` 等端口桥接 store / auth-sdk / sign-sdk / 加解密。
  `@walnut/http` 仍是三端机制层，不认识业务码；旧 admin / miniapp 拦截器保留 `USE_LEGACY_INTERCEPTORS` 回滚窗口。
- **会话 / 存储 / 加密的消费面**：三端 `SessionPort` 由 `@walnut/auth-sdk` 驱动（admin / miniapp / mobile）；`@walnut/client` 的 **`persistent/storage-vault`（Web adapter / 旧主密钥迁移，Round5 自 storage-sdk 迁入）** 与 `persistent/idb` / `enhance` 经 `@walnut/storage-sdk` 核心走 vault v2 + non-extractable 主密钥，admin 的 `app-security` 经 enhanced store 自动接入；`@walnut/crypto-sdk` 被 admin 请求 / 响应加解密与 `@walnut/client` 兼容层消费。miniapp 的 `storage-crypto.ts` 已迁到 storage-sdk 记录 v2 + keyring + AAD（v1 双读迁移）；mobile 仍由 Android Keystore 保根，仅把 AAD 升级为 storage-sdk `buildRecordAad` 规范（不重写加密）。
- **`@walnut/ui` 等 platform-web 包只服务 web 层**：desktop 的渲染层（admin dist）与 mobile-app 的 WebView 可以消费四层 UI 包；miniapp 受 `platform-mini` 轴约束（allow 只有 `platform-mini` / `platform-any`），误引 platform-web 包由 `pnpm walnut boundaries` 直接判红。UI 按端独立、逻辑层共享（[mobile-miniapp-plan](../plans/mobile-miniapp-plan.md) D5 / D12）。

## 后端内部库体系

Server 内部通过 NestJS CLI + SWC 管理内部库，命名空间 `@walnut-server/*`。内部 lib 按**依赖方向**分六层（下层不知道上层，完整清单以 `apps/server/libs/` 目录为准，分层表见 ADR 0022）：

```
apps/server/libs/
├── # 基建（8）
│   config/  const/  db/  decorators/  exceptions/  pipes/  types/  utils/
├── # 技术 · tech-base（13）
│   als/  blpath/  cookie/  crypto/  lock/  queue/  sse/
│   cache/  throttle/  mailer/  sms/  rsa/  ip/
├── # 技术 · tech-assemble（5）
│   repository/  list/  crud/  scope-resolver/  token/
├── # identity 内核（1）
│   identity/
├── # 领域域（3）
│   system/  auth/  security/
├── # 装配（1）
│   guards/
└── # app-domain（1）
    app-domain/
```

这些 lib 通过 `apps/server/tsconfig.json` 的 `paths` 映射解析，由 NestJS CLI + SWC 统一编译。它们**不参与** pnpm workspace，不通过 `package.json` `exports` 消费。为什么这样：[ADR 0007](../adr/0007-backend-libs-not-workspace.md)；分层、组合根与端口注入反转：[ADR 0022](../adr/0022-backend-lib-layering-and-composition-roots.md)。

依赖方向由三条机械守卫守住：**lib ↔ app 边界**由 `apps/server/eslint.config.ts` 的 `libs-boundary` 守（lib 内禁止 `@/*` 与逃逸进 `apps/`）；**层间方向**由同一文件按六层配置的 `no-restricted-imports` 守（未登记进任何分层的 lib 走 fail-closed 配置，反向依赖即违规）；**注册面与 DTO** 由 drift spec 对账 —— `lib-registration.drift.spec.ts`（磁盘 ↔ 3 处注册面：根 `tsconfig.json` 的 `paths`、`eslint.config.ts` 分层名单、drift spec 自身的分层矩阵；注册面已按 [ADR 0032](../adr/0032-backend-tsconfig-single-source-and-build-assertions.md) 从五处折叠）、`dto-entity.drift.spec.ts` 与 `eslint-data-scope-entities.drift.spec.ts`（DTO/实体与数据范围清单对账）。

## 现状 / 待办 / 历史 的分工

三件事各有一个家，**别互相抄**（「一个事实一个家」）：

| 想知道           | 去哪                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **现在是什么样** | 本页 + `monorepo/` 下的各专题页（`package-scripts` / `turbo-cache-boundary` / `ci-cd` / `release` / `doc-conventions` …）                             |
| **还剩什么没做** | [架构待办事项](./architecture-todo) —— 每条都写清「为什么现在不能做」与解冻条件，条目**不带编号**（用名字）                                           |
| **做过什么**     | 归档的[执行记录与核实记录](/content/archive/2026-09-24-architecture-ledger-history)（2026-09-24 从待办页搬出来冻结，待办页因此从 116 KB 降到 ~27 KB） |

> 判据：**当前状态**写成可核对的断言（或一条能重跑的判据），**待办**写成「解冻条件」，
> **历史**只在归档里叙事。三处都不要写会腐烂的计数（包数 / bin 数 / 门禁段数）——
> 那类数字没有门禁拦得住，2026-09-24 实测抓到 4 处已经不准的。

## 相关 ADR

- [ADR 0002 双模式消费](../adr/0002-dual-mode-consumption.md) ｜ [ADR 0004 直接消费 contract](../adr/0004-direct-contract-consumption.md) ｜ [ADR 0005 JIT vs 构建](../adr/0005-jit-vs-build.md)
- [ADR 0006 运行时 API 分层](../adr/0006-runtime-api-separation.md) ｜ [ADR 0007 后端 lib 不提升为包](../adr/0007-backend-libs-not-workspace.md)
- [ADR 0008 统一版本](../adr/0008-unified-versioning-separate-deploy.md) ｜ [ADR 0010 不用 Project References](../adr/0010-no-ts-project-references.md) ｜ [ADR 0011 依赖治理与发版](../adr/0011-dependency-governance-release.md)
- [ADR 0012 前后端工具链分歧](../adr/0012-toolchain-divergence.md) ｜ [ADR 0013 Barrel 策略](../adr/0013-barrel-exports-policy.md) ｜ [ADR 0017 包重组](../adr/0017-package-reorganization.md) ｜ [ADR 0019 tsconfig 预设与无 `.mjs`](../adr/0019-tsconfig-presets-and-no-mjs.md)
- [ADR 0032 后端 tsconfig 单真源与产物断言](../adr/0032-backend-tsconfig-single-source-and-build-assertions.md) ｜ [ADR 0033 server 全面 ESM 迁移](../adr/0033-server-esm-migration.md)
- [ADR 0039 多端客户端选型](../adr/0039-multi-end-client-selection.md) ｜ [ADR 0040 桌面壳 loopback 集成](../adr/0040-desktop-shell-loopback-integration.md)
- [ADR 0041 HTTP 上收 platform-any](../adr/0041-http-uplift-to-platform-any.md) ｜ [ADR 0051 客户端 SDK 下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md) ｜ [ADR 0052 业务请求层与 business 目录组](../adr/0052-client-business-request-layer-and-business-group.md)
- 全部决策（含**已否决**的）：[ADR 索引](../adr/index.md)
