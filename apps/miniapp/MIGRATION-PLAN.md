# Mini App 迁移大纲：Taro 4.3 → weapp-vite 7 + wevu

> 状态：**已实施 / 已验收（L0）**（2026-12-10；L1 待微信开发者工具）
> 分支：`feat/weapp-vite-migration`
> 目标包：`apps/miniapp`（`@walnut/miniapp`，**不改名**）
> 配套记录：[`MIGRATION-DECISIONS.md`](./MIGRATION-DECISIONS.md)（D1–D21 决策与理由）、
> [`dependency-security-longterm-plan.md`](../docs/src/zh-CN/content/plans/dependency-security-longterm-plan.md)
> §4.3（Taro 退场清理清单）
>
> 本文是大纲，不是逐行实施脚本。每个 Batch 开工前由实施 Agent 按本大纲再写一份批次级明细；
> 批次级明细可以调整文件清单，但**不得绕过本文的验收判据与决策边界**。

## 0. 目标、边界与不变量

### 0.1 目标

1. 用 **weapp-vite 7.13.0 + wevu 7.13.0**（同版本钉死）重建 `apps/miniapp`：
   Vue SFC 为主、原生模式兜底；tabBar 多 tab、首页请求真实后端、组件库演示。
2. 保住旧骨架里唯一值得保留的架构资产：**「纯逻辑可测、传输可换」的 HTTP 接缝**
   （`http-client.ts` 的信封解包 + 注入式 `request`），而不是保住 Taro 实现。
3. 把 Taro 从依赖、catalog、overrides、安装策略、audit 登记、knip、类型声明、文档里
   **完整退场**；投影文件按 `security:reconcile` / `audit:baseline` 再生，不手改。
4. 迁移全程仓库门禁可过：任何 Batch 结束时，`pnpm prepush` 必需项不得因 miniapp 变红。

### 0.2 非目标

- 不做 H5 / Web 端构建（`wv build -p web` 不接）；不做支付宝 / 抖音等多平台。
- 不引入 Pinia、UnoCSS、`unplugin-auto-import` 或任何新的隐式全局。
- 不接 CI 上传、不用 `wv upload --bump`、不改仓库 fixed versioning。
- 不迁移旧页面（旧骨架只有自证页，没有业务）。
- 不在本迁移里把 `@walnut/client` / `@walnut/http` 搬到 `platform-any`；评估结论见 §1.4。

### 0.3 已定决策摘要（正文不复述理由）

| 决策             | 结论                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 路线          | weapp-vite + wevu，Vue SFC 主路径；原生模式仅作个别逃生舱                                                                                                                    |
| D2 旧代码        | 直接移除重建；新骨架 = tabBar 多 tab + 首页真实请求 + 组件库演示                                                                                                             |
| D3 Taro 移除     | 新链路验证通过后，独立 Batch 统一移除；期间门禁始终可过                                                                                                                      |
| D4 UI 库         | Wot UI `@wot-ui/ui@2.3.2`，`WotUiResolver` + `weapp.uniApp.include`（实验性）；降级 TDesign                                                                                  |
| D5 CSS           | Tailwind CSS 4（weapp-vite 内置），`weapp.tailwindcss` + rem2rpx；不用 UnoCSS                                                                                                |
| D6 请求层        | 本期**不引入** `@walnut/http`：`axios` + `@wevu/web-apis` + `weapp.appPrelude.webRuntime`，保纯逻辑接缝；改判理由见 §1.4（`platform-tag-matches-dir` 使改 tag 等价于搬目录） |
| D7 Node/pnpm     | 已满足，无动作                                                                                                                                                               |
| D8 automator     | 保留 `@weapp-vite/miniprogram-automator`，迁移后回归                                                                                                                         |
| D9 Rust 工具链   | 现有 oxlint + oxfmt + ESLint 链不动；`@weapp-vite/eslint` 因 lint 门禁必须 Batch 1 就位（不在 P2）；`@weapp-vite/oxlint` / `@weapp-vite/oxfmt` 补齐包 P2 试点                |
| D10 验证         | 今晚 L0（无 DevTools）；明天 L1（automator e2e）                                                                                                                             |
| D11 发版         | 不用 `--bump`；本期不配 CI 上传                                                                                                                                              |
| D12 工作流       | 主对话调度；每批详细计划 → 实施 → review → 细粒度 commit                                                                                                                     |
| D13 包名         | 不改名：保持 `apps/miniapp` / `@walnut/miniapp`                                                                                                                              |
| D14 共享包接入   | 删 Taro 的 `compile.include` + webpack alias 双层 hack，改用 Vite 原生 `resolve.conditions: ['source']`                                                                      |
| D15 CI           | CI 继续不构建 miniapp；`wv build` 只作本地 prepush / 批次验收判据                                                                                                            |
| D16 大纲评审修订 | 含 http 层改判（本期不引入 `@walnut/http`）、Babel override 分域、ESLint 宏预设、本地组件注册、`minimumReleaseAge` 闭包等，详见 `MIGRATION-DECISIONS.md` D16                 |

### 0.4 迁移期不变量

1. **包名与目录不变**：`@walnut/miniapp` / `apps/miniapp`；commit scope 始终 `miniapp`。
2. **平台边界不变**：`apps/miniapp/turbo.json` 仍是 `kind-app + platform-mini`；
   只消费 `platform-mini` / `platform-any`。任何“顺手复用 platform-web 包”的改动必须先过
   本大纲 §1.4 的决策门。
3. **显式导入纪律不变**：vue / wevu / 路由 / hooks / 工具函数一律显式 import；
   `autoImportComponents` 只允许用于**组件注册**（与 admin 的 `unplugin-vue-components` 同性质），
   不得开启 API 自动导入。组件注册例外：Wot UI 走 resolver、本地组件走
   `definePageJson` 的 `usingComponents`——注册是构建期 JSON 行为，与“显式 import JS 代码”不冲突。
4. **纯函数必须带测试**：新增/改动的 URL 拼接、信封解包、env 解析等纯逻辑进 vitest。
5. **不用 `.mjs` / `.cjs`**：配置、脚本、测试一律 `.ts`，由 Node 24 原生类型剥离执行。
6. **不手改投影**：`osv-scanner.toml` / `dependabot-triage-rule.txt` 只经
   `pnpm walnut security:reconcile`（`--emit-osv-config` / `--emit-triage-rule`）再生；
   `audit-baseline.json` 只经 `pnpm walnut audit:baseline` 再生。
7. **不写会腐烂的计数**：本文与后续文档用判据与命令，不写“包数 / 条目数 / 行号”作为验收。

### 0.5 批次总览

| Batch | 一句话目标                                       | 关键产物                                                    |
| ----- | ------------------------------------------------ | ----------------------------------------------------------- |
| 0     | 依赖接入 + Babel override 分域 + P0 spike 出结论 | catalog / package.json / overrides / spike 记录             |
| 1     | weapp-vite 骨架可构建、可类型检查                | 新 `src/`、`weapp-vite.config.ts`、tsconfig、project.config |
| 2     | 共享契约与请求层跑通                             | `resolve.conditions`、env、axios 传输、纯逻辑测试           |
| 3     | UI 与 demo 页面成型                              | Wot UI、Tailwind 4、tabBar 三页                             |
| 4     | 测试与门禁收口                                   | headless/automator、体积门禁、knip、turbo                   |
| 5     | Taro 完整退场                                    | workspace / catalog / overrides / audit 清理                |
| 6     | 文档与决策记录收官                               | README、AGENTS、docs、MIGRATION-DECISIONS                   |

---

## 1. 现状与关键结论

### 1.1 旧骨架的事实

- `apps/miniapp` 是 Taro 4.3 + Webpack5 + Vue 3 的**零业务骨架**：一个自证页、
  `config/{index,dev,prod}.ts`、`babel.config.json`、`scripts/check-main-package-size.ts`、
  `test/weapp.e2e.spec.ts`（automator）。
- HTTP 层已经按接缝拆开：`src/http/http-client.ts` 是纯逻辑（注入 `request`、解信封、
  非 2xx / 非成功码抛错），`src/http/taro-client.ts` 是唯一接触 Taro 运行时的传输层。
- 共享包接入靠两层 hack：Taro `compile.include` 放行源码 + webpack alias 绕开
  `exports.source`。**weapp-vite 基于 Vite 8，预期用 `resolve.conditions: ['source']` 原生解决，
  这是本次迁移最大的简化点，但必须实测主入口与子路径。**
- `apps/miniapp/turbo.json` 的 tags 是 `kind-app + platform-mini`；根 `turbo.json` 的
  `platform-mini` allow 表只放 `platform-mini` / `platform-any`。

### 1.2 新骨架的目标形态

- 入口：`src/app.vue`（`defineAppJson` 声明 pages / tabBar / window）+ `src/app.css`。
- tabBar 三页：`pages/home`（首页，真实后端请求）、`pages/components`（Wot UI 演示）、
  `pages/profile`（共享契约 / 构建信息 / 后续设置位）。
- 组件：`src/components/**`（`index.ts` 导出 + `index.vue` 实现，按仓库纪律 8）；
  本地组件显式 import + 页面级 `definePageJson({ usingComponents: {...} })` 注册
  （小程序组件注册走 JSON 宏，import 本身不生成 `usingComponents`），Wot UI 的 `wd-*`
  由 `WotUiResolver` 在构建期登记 `usingComponents`。
- 请求：`src/http/{http-client,axios-client,url}.ts` + `src/api/locale.ts`；
  `http-client.ts` 保持纯逻辑与单测，`axios-client.ts` 只做传输适配。
- 配置：`weapp-vite.config.ts`、`project.config.json`、`tsconfig.json` +
  `tsconfig.node.json`、`.env*`、`types/vite-env.d.ts`。
- 产物：`wv build` 默认输出 `dist/`；`project.config.json` 的 `miniprogramRoot` 指向 `dist/`；
  主包体积门禁继续读 `dist/app.json`。

### 1.3 共享包接入结论

| 包                 | 消费方式                                                                     | 结论                                                                                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/contract` | `import { Locale, WalnutAdminConstAppResponseCode } from '@walnut/contract'` | 保持；exports 有 `source` 条件，Vite 配 `resolve.conditions` 后应直接吃 `src`，**不再 alias**                                                                              |
| `@walnut/types`    | `import type { Fn } from '@walnut/types'`                                    | 保持；纯 `.d.ts`，构建期擦除                                                                                                                                               |
| `@walnut/utils`    | `import { stripApiPrefix } from '@walnut/utils/sign-raw'`                    | 保持；**子路径 export 必须实测**（`./*` → `./src/*.ts` + `source` 条件）                                                                                                   |
| `@walnut/client`   | 不引入                                                                       | `platform-web` tag + 包级依赖含 `idb` / `vueuse` / 浏览器 crypto；即使 `api/base.ts` 本身 DOM-free，包边界也不允许。miniapp 已有结构相同的本地 `HttpClient` 接口，无需引入 |
| `@walnut/http`     | 不引入（本期）                                                               | 见 §1.4                                                                                                                                                                    |

### 1.4 HTTP 层最终方案（关键决策）

**结论：本期 miniapp 直接使用 `axios` + `@wevu/web-apis`，不把 `@walnut/http` 作为依赖。**

调研事实：

- `@walnut/http` 的非测试源码确实没有未加保护的 DOM 全局（`cancel.ts` 的 `location` 有
  `typeof` 守卫；`instance.ts` 只 import axios），依赖 `axios` / `lru-cache` / `nanoid`
  也都是平台无关的。**但它的 tag 是 `platform-web`**。
- 根 `turbo.json` 的 `platform-mini` allow 表只放 `platform-mini` / `platform-any`；
  直接加依赖会被 `pnpm walnut boundaries` 判红。
- 只把 tag 改成 `platform-any` 不可行：`tooling/scripts/src/ci/check-turbo-cache.ts` 的
  `platform-tag-matches-dir` 规则要求 `packages/platform-web/*` 必须声明 `platform-web`。
  改 tag 等价于**把整个包搬到 `packages/platform-any/http`**，还会牵动 ADR 0017、
  `check-cycles.ts` 的路径映射、knip 注释、docs 链接、release ledger 路径 —— 这是独立的
  架构批次，不应塞进 miniapp 迁移。
- `@walnut/http` 的 `Axios` 类只是 `axios.create` + 拦截器挂载点，**不包含** miniapp 需要的
  信封解包；旧 `http-client.ts` 已经把这段逻辑做成纯函数。复用它节省的代码量很小，
  换来的却是平台边界手术。

**落点**：

1. `src/http/http-client.ts` 保留：`HttpRequestOptions` / `HttpResponseLike` /
   `HttpRequestFn` / `HttpClient` / `createMiniAppHttpClient` + 信封解包与错误类型。
2. 新增 `src/http/axios-client.ts`：创建 axios 实例，把 `HttpRequestOptions` 适配成
   axios 请求，返回 `HttpResponseLike`；`httpClient = createMiniAppHttpClient({ request })`。
3. `weapp.appPrelude.webRuntime` 用 `mode: 'usage'`，让 axios 在构建期拿到 fetch / XHR 等
   注入，不写全局。
4. 单测只 import `http-client.ts` / `url.ts`，不加载 axios 与微信全局。
5. **P2 可选评估**：若未来多个小程序端需要共享拦截器 / adapter 链，再立项把
   `@walnut/http` 迁到 `platform-any`（或拆 `http-core`），走 ADR + 独立批次；本期不阻塞。

**执行前置（Batch 0 开工前）**：实施 Agent 先按本节结论更新 `MIGRATION-DECISIONS.md` 的 D6——
改为：**本期不引入 `@walnut/http`**，理由 = `platform-tag-matches-dir` 规则使改 tag 等价于搬目录；
长期方向另立 ADR 评估 `platform-any/http` 搬迁，触发条件 = 产品侧坚持统一请求层或多端共享
拦截器需求出现。D6 未改判前不进入 Batch 0。

> 上面三条判据就是 D6 的改判理由。若日后评审坚持复用，必须先完成“把 `@walnut/http` 搬到
> `packages/platform-any/http`”的独立 PR，再回来改 miniapp 依赖；不允许用放宽
> `platform-mini` allow 表的方式换取复用。

---

## 2. P0 spike 清单（Batch 0 内完成，结论写回 `MIGRATION-DECISIONS.md`）

> spike 工程放 `apps/miniapp/spike/`（临时、gitignored，Batch 1 删除），不碰旧 `src/` 与
> `config/`。`wv` 以 `--config spike/weapp-vite.config.ts` 指定配置（或 `cd spike` 后执行，
> 以 S7 实测 CLI 行为为准）。如果 `wv` 对独立 config 文件的支持不如预期，允许把该 spike
> 并入 Batch 1 的最小骨架，但**结论必须在 Batch 1 结束前落盘**。

| #   | 技术点                                      | 验证方法（命令级）                                                                                                                                                                                                                                                                                  | 失败降级                                                                                                 |
| --- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| S1  | workspace 包 `source` 条件：主入口 + 子路径 | 最小页 import `@walnut/contract` 与 `@walnut/utils/sign-raw`；`wv build` 后确认产物不含 `require('@walnut/contract')` 之类的外部引用，且 TS 源码被编译                                                                                                                                              | 在 `weapp-vite.config.ts` 一处把 `@walnut/contract` / `@walnut/utils` alias 到包内 `src`；记录为已知折衷 |
| S2  | wevu + `vue-tsc` / TNB 类型检查             | `wv prepare` 后跑 `vue-tsc --noEmit -p tsconfig.json`；检查 `.vue` 宏与 `wevu` 类型不退化                                                                                                                                                                                                           | 改用 weapp-vite 生成的 `.weapp-vite/tsconfig.app.json` 作为类型入口；仍失败则升级为阻塞项                |
| S3  | Wot UI 实验兼容层                           | 单页放一个 `wd-button`，配置 `WotUiResolver` + `weapp.uniApp.include`；`wv build` 成功且产物 `usingComponents` 有映射                                                                                                                                                                               | 降级 TDesign（`TDesignResolver`，原生组件库）；更新 D4 记录                                              |
| S4  | Tailwind 4 + rem2rpx                        | 页面写 `class="p-4 text-sm"`；`wv build` 后检查 WXSS 有对应规则且 rem 转 rpx                                                                                                                                                                                                                        | 关 `rem2rpx` 或退回纯 WXSS；Tailwind 仍可用则保留                                                        |
| S5  | `.weapp-vite` 生成物与仓库 tsconfig 预设    | 对比生成的 `tsconfig.app.json` / `tsconfig.node.json` 与 `@walnut/tsconfig/ts.json`；确认 `types` / `lib` / `erasableSyntaxOnly` 不冲突                                                                                                                                                             | 保留仓库手写 tsconfig，只 `include` `.weapp-vite/**/*.d.ts`；不 adopt 生成 solution                      |
| S6  | axios + `@wevu/web-apis`                    | 构建一个 import axios 的页面；`weapp.appPrelude.webRuntime` 用 `mode: 'usage'`；构建通过；L1 时用 DevTools 实测请求                                                                                                                                                                                 | 退回 `wx.request` 薄 adapter（保持 `HttpRequestFn` 接缝），axios 不进入产物                              |
| S7  | CLI 与产物路径                              | `wv prepare` / `wv build` / `wv analyze --budget-check` 全部 exit 0；确认 `dist/app.json`、`dist/pages/**`；并确认 `wv build` 是否透传 Vite `--mode`（`--help` + 实测，结论写进 spike 记录）                                                                                                        | 体积门禁退回现有 `check-main-package-size.ts`；analyze 作为信息性命令                                    |
| S8  | `autoImportComponents` 与显式导入纪律       | 只让 Wot UI 走 resolver；项目组件显式 import；确认没有 API 自动导入                                                                                                                                                                                                                                 | 关闭 `autoImportComponents`，Wot UI 组件改为页面内显式 import（若兼容层支持）                            |
| S9  | headless 运行时测试                         | 试 `weapp-vite/test` 的 `buildTestArtifact` + `createTestProject` 渲染首页                                                                                                                                                                                                                          | 放弃 headless，保留纯逻辑单测 + L1 automator e2e                                                         |
| S10 | automator 打开路径                          | 新 e2e 打开 `apps/miniapp`（project.config 的 `miniprogramRoot` 指向 `dist`），不打开 `dist`                                                                                                                                                                                                        | 若必须打开产物目录，确认 weapp-vite 是否在 `dist` 复制 project.config；否则保留根目录打开                |
| S11 | Babel override 与 weapp-vite 共存           | 把根 `pnpm-workspace.yaml` 的 `'@babel/core': 7.29.17` 改成 scoped 写法（候选 `'@babel/core@^7': 7.29.17`，或只钉 compodoc 链的 selector）；`pnpm install` 后 `pnpm -C apps/server why @babel/core` 唯一 7.29.17、`pnpm -C apps/miniapp why @babel/core` 出现 8.x（weapp-vite 链）；`wv build` 成功 | 若 selector 不能按消费者分域，停止并报告（不把 weapp-vite 的 Babel 8 钉回 7.x，也不回退全局 override）   |

---

## 3. 批次计划

### Batch 0 · 依赖接入与 P0 spike

**目标**：新工具链可安装、可构建最小页；旧 Taro 构建仍能跑；spike 结论落盘。

**关键动作**

1. `pnpm-workspace.yaml` 的 `catalog` 新增（**精确版本、不带 `^`**）：
   - `weapp-vite: 7.13.0`、`wevu: 7.13.0`
   - `@wot-ui/ui: 2.3.2`、`@wevu/web-apis: 1.6.0`
   - `tailwindcss: 4.3.5`、`sass: 1.108.2`（与锁内现有副本同版，不引入重复副本）
   - `miniprogram-api-typings: 5.3.1`
   - `rimraf: 6.1.4`（`clean:build` / `clean` 用）
   - `@weapp-vite/eslint: 0.3.8`（安装时核对是否仍是满足 `minimumReleaseAge` 的最新版）；
     D9 的 P2 定位只针对 `@weapp-vite/oxlint` / `@weapp-vite/oxfmt`，不含它
   - P2 才用：`@weapp-vite/oxlint`、`@weapp-vite/oxfmt`（本期可不进 catalog）
2. `apps/miniapp/package.json` 增加上述依赖（`rimraf` / `@weapp-vite/eslint` 进 devDependencies），
   **暂时保留全部 Taro 依赖**；scripts 暂不改，保证旧 `taro build` 仍可跑。
3. `pnpm-workspace.yaml` 的 `overrides` 把 `'@babel/core': 7.29.17` 改为 scoped 写法
   （以 S11 实测 selector 为准，例如 `'@babel/core@^7': 7.29.17`）：compodoc 链保持
   7.29.17、weapp-vite 链解析 Babel 8.x。这是仓库级配置改动，本批必须完成，不能拖到 Batch 5。
4. 建 `apps/miniapp/spike/` 最小工程（gitignored）：`weapp-vite.config.ts` + 一个 `.vue` 页，
   按 §2 的 S1–S11 逐项验证；每项记录命令、输出、结论、降级选择。
5. 不修改 `turbo.json` tags、不改 knip 的 Taro 段、不动 catalog 里 Taro 键。

**涉及文件**

- `pnpm-workspace.yaml`
- `apps/miniapp/package.json`
- `apps/miniapp/spike/**`（临时）
- `apps/miniapp/MIGRATION-DECISIONS.md`（追加 spike 结论）

**验收标准**

```bash
pnpm install
pnpm -C apps/miniapp why weapp-vite          # 解析到 7.13.0
pnpm -C apps/server why @babel/core          # compodoc 链保持 7.29.17（唯一副本）
pnpm -C apps/miniapp why @babel/core         # weapp-vite 链出现 8.x（Taro 直连 7.29.17 到 Batch 5 才删）
pnpm --filter @walnut/miniapp exec wv build --config spike/weapp-vite.config.ts   # spike 构建
pnpm --filter @walnut/miniapp build:weapp    # 旧 Taro 链路仍绿
pnpm walnut boundaries                       # 新依赖不引入 workspace 边，仍绿
pnpm walnut dedupe:check                     # 锁预算仍绿
pnpm walnut audit:check
pnpm walnut format:check
pnpm prepush
```

> **D17 更正（2026-12-10）**：上面 `pnpm -C apps/server why @babel/core` 的注释是迁移前读数，
> 已过时——compodoc 2.0.0 已不依赖 Babel，server 闭包 `@babel/core` 可达 0；7.29.17 实际来自
> `@walnut/vite-config` 的 Babel 7 链。验收命令按历史大纲保留，不改写。

- §2 的 S1–S11 每项都有结论（通过 / 降级 / 阻塞）并附证据命令；S11 未证实 override
  已按消费者分域前，不得进入 Batch 1。
- `pnpm-lock.yaml` 的 diff 只包含新依赖与必要的 peer 解析，不出现无关升级。

**风险与回退**

- `minimumReleaseAge` 拒绝解析版本：它按**每个解析版本**判断，除直接依赖外，传递闭包
  （Babel 8 系、`weapp-tailwindcss`、`@weapp-vite/*` 等）也可能被拦。若 `pnpm install`
  被拒，**停止并报告**，不得自行加 `minimumReleaseAgeExclude`（避免复制 Taro 时代的临时豁免）。
- 全局 `@babel/core` override 波及 weapp-vite：S11 未证实 scoped 写法前不进入 Batch 1；
  若无法按消费者分域，停止并报告，不把 weapp-vite 链钉回 7.x、也不放弃 Babel 8。
- spike 工程与旧 Taro 的 `dist` 冲突：spike 用独立 `--outDir` / 独立目录；不覆盖旧产物。
- Wot UI / wevu 安装出 peer 冲突：`strictPeerDependencies` 为 false，但要在结论里记录
  实际解析版本，不用 override 掩盖。

**提交切分建议**

1. `chore(pnpm): 把 @babel/core override 收窄为 @babel/core@^7`
2. `chore(miniapp): 接入 weapp-vite 依赖并完成 P0 spike`
   （若 spike 文件需要先提交才能跑，可拆成 `chore(miniapp): 增加 weapp-vite 最小 spike` +
   `chore(miniapp): 记录 P0 spike 结论`；spike 文件最终删除，不留在主分支）

---

### Batch 1 · weapp-vite 骨架搭建

**目标**：用新骨架替换旧 Taro UI；`wv build`、`wv prepare`、类型检查、lint、纯逻辑单测全绿；
Taro 依赖仍在 package.json 里但已无代码引用。

**关键动作**

1. 删除旧 Taro 壳与页面：
   - `apps/miniapp/config/`（`index.ts` / `dev.ts` / `prod.ts`）
   - `apps/miniapp/babel.config.json`
   - `apps/miniapp/src/app.ts` / `src/app.config.ts` / `src/pages/index/**`
   - `apps/miniapp/types/global.d.ts` 的 `@tarojs/taro` reference（改由 weapp-vite 类型接管）
   - `apps/miniapp/src/http/taro-client.ts`
2. 新增：
   - `weapp-vite.config.ts`（最小版：alias、`resolve.conditions`、`weapp.srcRoot`；
     Wot UI / Tailwind 留到 Batch 3）
   - `project.config.json` 重写（`miniprogramRoot: "dist/"`、`appid: "touristappid"`、
     `setting.urlCheck: false` 仅开发期）
   - `tsconfig.json` + `tsconfig.node.json`（按 §6.2 草案；先验证再决定是否 adopt `.weapp-vite` solution）
   - `src/app.vue`（`defineAppJson`：pages + tabBar + window）+ `src/app.css`
   - `src/pages/home/index.vue`、`src/pages/components/index.vue`、`src/pages/profile/index.vue`
   - `src/components/PageShell/{index.ts,index.vue}`（统一页面容器；`index.ts` 导出、
     `index.vue` 实现，按仓库纪律 8）
   - `types/vite-env.d.ts`（`vite/client` + `weapp-vite/client` + `ImportMetaEnv`）
   - `.gitignore` 增 `apps/miniapp/.weapp-vite/`
3. `package.json` scripts 切到 `wv`（见 §5），保留 Taro 依赖；`tsconfig.node.json` 的
   `include` 改成 `weapp-vite.config.ts` / `scripts` / `test` / `vitest*.config.ts` /
   `eslint.config.ts`。
4. `knip.config.ts` 的 miniapp 段先做**可过的最小改写**：入口加 `weapp-vite.config.ts` /
   `src/app.vue` / `src/pages/**/*.vue`，project 去掉 `config/**`；Taro 的
   `ignoreDependencies` 段暂时保留（到 Batch 5 再删）。Batch 0 已加但尚未消费的新依赖
   （`@wot-ui/ui` / `@wevu/web-apis` / `tailwindcss` / `sass` / `miniprogram-api-typings`）
   先临时列入 `ignoreDependencies`，Batch 3/4 真正产生 import 边后移除；`wevu` 也临时列入
   （运行期由 weapp-vite 注入，无静态 import 边，否则 knip 会报 unused）。
5. 页面用 `definePageJson({ usingComponents })` 注册本地组件（`PageShell`）；Wot UI 的
   `wd-*` 仍由 resolver 登记。import 本身不生成 `usingComponents`，注册是构建期 JSON 行为。
6. `apps/miniapp/eslint.config.ts` 引入 `@weapp-vite/eslint` 的 wevu 预设（或在 config
   里显式声明 `defineAppJson` / `definePageJson` / `defineComponentJson` 宏与 `wx` 全局
   globals），否则宏与微信全局会被 ESLint 判 no-undef。`@weapp-vite/eslint` 因 lint 门禁
   必须本批就位；D9 的 P2 定位只针对 `@weapp-vite/oxlint` / `@weapp-vite/oxfmt`。
7. tabBar 先做**纯文字三 tab**，不引入二进制图标与 copy 配置；图标是否加在 Batch 3 决定。

**涉及文件**

- `apps/miniapp/package.json`
- `apps/miniapp/weapp-vite.config.ts`
- `apps/miniapp/project.config.json`
- `apps/miniapp/tsconfig.json`、`tsconfig.node.json`
- `apps/miniapp/src/app.vue`、`src/app.css`
- `apps/miniapp/src/pages/**`
- `apps/miniapp/src/components/**`
- `apps/miniapp/eslint.config.ts`
- `apps/miniapp/types/vite-env.d.ts`
- `apps/miniapp/src/http/http-client.ts`、`url.ts`（重命名错误类型 / 去掉 Taro 字样）
- `apps/miniapp/src/http/http-client.test.ts`、`url.test.ts`
- `knip.config.ts`
- `.gitignore`

**验收标准**

```bash
pnpm --filter @walnut/miniapp build:weapp
node -e "const a=require('./apps/miniapp/dist/app.json'); if(!a.tabBar || a.tabBar.list.length!==3) process.exit(1)"
pnpm --filter @walnut/miniapp check:size
pnpm --filter @walnut/miniapp types:check
pnpm --filter @walnut/miniapp lint
pnpm --filter @walnut/miniapp exec eslint src/app.vue src/pages --max-warnings=0
pnpm --filter @walnut/miniapp test
pnpm walnut boundaries
pnpm walnut lint:turbo-cache
pnpm walnut knip
```

- `dist/app.json` 的 `pages` 含三页，`tabBar.list` 含三项；`dist/pages/{home,components,profile}/index.*` 存在。
- Taro 零命中（源码与类型面）：
  `! grep -RIn --exclude-dir=node_modules -E '@tarojs|Taro|taro' apps/miniapp/src apps/miniapp/types`
  （`MIGRATION-*.md` / README 不在扫描面）。
- `pnpm --filter @walnut/miniapp test` 的输出只覆盖纯逻辑，不加载微信 / Taro / axios 运行时。

**风险与回退**

- `.weapp-vite` 生成的 tsconfig 与 `@walnut/tsconfig/ts.json` 冲突：按 S5 结论退回手写 tsconfig，
  只 include 生成 `.d.ts`；不要为了类型检查引入 DOM lib。
- `wv prepare` 在干净检出时未跑导致类型检查失败：把 `wv prepare` 串进 `types:check` 的前置
  （`pretypes:check` 或 `&&`），并在 README 写明。
- tabBar 文字项在开发者工具里显示异常：先不加图标，保持最小；Batch 3 再处理视觉。

**提交切分建议**

1. `feat(miniapp): 用 weapp-vite 重建应用壳与 tabBar 骨架`
2. `refactor(miniapp): HTTP 纯逻辑层去 Taro 化并保留注入接缝`
3. `chore(miniapp): 改写 miniapp 的 tsconfig 与 knip 入口`

---

### Batch 2 · 共享契约、请求层与构建期 env

**目标**：Vite 原生吃 `@walnut/contract` / `@walnut/types` / `@walnut/utils` 源码；
axios 在构建期可解析、请求基址来自 env；首页能展示真实后端数据（L1 验证）。

**关键动作**

1. `weapp-vite.config.ts`：
   - `resolve.conditions: ['source', ...defaultClientConditions]`（从 `vite` 导入默认条件，
     避免覆盖 Vite 8 的 client 默认条件）。
   - `resolve.alias` 只保留 `@` → `src`；**删除** Taro 时代的 contract/utils alias 与
     `compile.include` 等价物（若 S1 失败则按 S1 降级保留一处 alias，并在注释写明原因）。
2. env：
   - `apps/miniapp/.env`：`VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1`
   - `apps/miniapp/.env.production`：占位为 `https://<合法域名>/w/v1`，上传前必须替换；
     不要把 `127.0.0.1` 带进生产包。
   - `types/vite-env.d.ts` 声明 `ImportMetaEnv.VITE_MINIAPP_API_BASE_URL: string`。
   - `project.config.json` 的 `urlCheck: false` 只用于开发；README 写明生产改回 `true`。
3. 请求层：
   - `src/http/http-client.ts`：错误类型改为 `MiniAppHttpError`（或保留旧名但注释去 Taro 化；
     推荐改名），信封逻辑不动。
   - `src/http/axios-client.ts`：`axios.create({ baseURL: import.meta.env.VITE_MINIAPP_API_BASE_URL })`；
     把 `HttpRequestOptions` 适配为 axios 请求，返回 `{ statusCode, data, header }`。
   - `src/api/locale.ts`：`getLocaleMessages(locale)`，路径来自 contract 常量 / 现有字面量。
   - 首页 `onMounted` 调 `getLocaleMessages(Locale.zh_CN)`，展示条数 / 错误；保留
     `stripApiPrefix` 与 `Fn` 类型的共享层探针。
4. `weapp-vite.config.ts` 加 `weapp.appPrelude: { mode: 'usage', webRuntime: true }`。
5. **不引入** `@walnut/http` / `@walnut/client`；D6 已在 Batch 0 开工前按 §1.4 改判，
   本批只按结论实施。

**涉及文件**

- `apps/miniapp/weapp-vite.config.ts`
- `apps/miniapp/.env`、`.env.production`
- `apps/miniapp/types/vite-env.d.ts`
- `apps/miniapp/src/http/http-client.ts`、`http-client.test.ts`、`axios-client.ts`、`url.ts`
- `apps/miniapp/src/api/locale.ts`
- `apps/miniapp/src/pages/home/index.vue`
- `apps/miniapp/package.json`（axios / @wevu/web-apis 已在 Batch 0 加）

**验收标准**

```bash
pnpm --filter @walnut/miniapp test
pnpm --filter @walnut/miniapp types:check
# 开发基址（环境变量优先于 .env 文件）
VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1 pnpm --filter @walnut/miniapp build:weapp
grep -Rq "127.0.0.1:3300" apps/miniapp/dist
# 生产基址（占位域名；确认开发地址没有被打进产物）
VITE_MINIAPP_API_BASE_URL=https://example.invalid/w/v1 pnpm --filter @walnut/miniapp build:weapp
! grep -Rq "127.0.0.1:3300" apps/miniapp/dist
pnpm walnut boundaries
```

- `src/http/http-client.test.ts` 覆盖：GET 拼接、POST data 透传、业务码失败、非 2xx 兜底、
  字符串响应体解析（沿用旧用例，错误名同步）。
- `src/` 中零硬编码 `127.0.0.1`；只有 `.env*` 持有开发地址。
- 生产基址由环境变量注入（上面两条命令）；`--mode` 注入方式以 S7 结论为准，默认不用。
- L1（明天）：DevTools 打开首页，后端 `APP_PORT=3300 pnpm dev` 时能看到语言包条数；
  后端未起时页面显示错误态而不白屏。

**风险与回退**

- axios 在小程序构建期被 `@wevu/web-apis` 注入失败：退回 `wx.request` 薄 adapter；
  `http-client.ts` 与 `HttpRequestFn` 不变，只换 `axios-client.ts`。
- `resolve.conditions` 覆盖默认条件导致 Wot UI / Tailwind 解析异常：用
  `['source', ...defaultClientConditions]` 而不是只写 `['source']`；若 weapp-vite 自行合并条件，
  以 spike 结论为准。
- 生产 env 占位符被误用：在 README 与 `project.config.json` 描述里同时标注；可在 Batch 4
  加一个构建后 grep 检查（非必须）。
- `wv build` 是否透传 Vite `--mode` 未证实：mode 注入以 S7 结论为准，默认用
  `VITE_MINIAPP_API_BASE_URL=...` 环境变量驱动；验收命令不依赖 `--mode`。

**提交切分建议**

1. `feat(miniapp): 接入构建期 env 与 Vite source 条件`
2. `feat(miniapp): 请求层切到 axios 并保留纯逻辑接缝`
3. `feat(miniapp): 首页接入后端语言包接口`

---

### Batch 3 · Wot UI、Tailwind 4 与 demo 页面

**目标**：三页 demo 成型；Wot UI 组件可用；Tailwind 4 原子类与 rem2rpx 生效；
首页真实请求有可读的加载 / 成功 / 失败态。

**关键动作**

1. Wot UI：
   - `weapp-vite.config.ts` 加：
     - `weapp.uniApp.include: ['@wot-ui/ui']`
     - `weapp.autoImportComponents: { resolvers: [WotUiResolver()], vueComponents: true, vueComponentsModule: 'wevu' }`
   - `src/app.vue` 引入 Wot UI 主题：`@use '@wot-ui/ui/styles/theme/index.scss' as *;`
     （若该入口与 2.3.2 不符，以包内实际文件为准；spike 记录）。
   - `sass` 已在 Batch 0 接入；如遇 legacy API 警告，按官方建议在
     `css.preprocessorOptions.scss` 配 `api: 'modern-compiler'`。
2. Tailwind 4：
   - `src/app.css` 首行 `@import 'tailwindcss';`
   - `weapp.tailwindcss: { cssEntries: ['src/app.css'], rem2rpx: true }`
   - 设计 token 用 CSS 变量承接；Wot UI 的 `--wot-*` 变量通过 `@theme` 映射（只映射 demo 用到的）。
3. 页面：
   - `pages/home`：`PageShell` + 语言包请求卡片 + 一个 Wot UI `wd-button`（刷新）+
     `wd-cell` 展示共享层探针；错误态用 `wd-toast` 或页面内文本，不引入全局弹窗。
   - `pages/components`：`wd-button` / `wd-cell` / `wd-input` / `wd-switch` / `wd-tag` 等
     一组组件演示；每个演示只依赖本地状态，不发网络请求。
   - `pages/profile`：展示 `@walnut/contract` 版本常量 / 构建 env / 迁移说明；
     预留“后续设置项”占位。
   - tabBar：如加图标，使用 `src/static/tabbar/*.png` 本地资产；若 `weapp.copy` 配置不稳，
     保持纯文字 tabBar 并在 README 标注。
4. 不在页面里直接 import `wd-*` 组件（由 resolver 登记）；本地组件 `PageShell` 显式 import +
   页面级 `definePageJson({ usingComponents: { 'page-shell': ... } })` 注册（import 本身不生成
   `usingComponents`；`PageShell` 目录按纪律 8 = `index.ts` 导出 + `index.vue` 实现）。

**涉及文件**

- `apps/miniapp/weapp-vite.config.ts`
- `apps/miniapp/src/app.vue`、`src/app.css`、`src/styles/**`（如拆主题）
- `apps/miniapp/src/pages/{home,components,profile}/index.vue`
- `apps/miniapp/src/components/**`
- `apps/miniapp/src/static/tabbar/**`（可选）
- `apps/miniapp/package.json`（`@wot-ui/ui` / `tailwindcss` / `sass` 已在 Batch 0）

**验收标准**

```bash
pnpm --filter @walnut/miniapp build
pnpm --filter @walnut/miniapp check:size
pnpm --filter @walnut/miniapp check:analyze
pnpm --filter @walnut/miniapp types:check
pnpm --filter @walnut/miniapp lint
# 产物存在性与组件登记
node -e "const a=require('./apps/miniapp/dist/app.json'); if(a.tabBar.list.length!==3) process.exit(1)"
grep -R "wd-button" apps/miniapp/dist/pages apps/miniapp/dist/components >/dev/null
grep -Rq "page-shell" apps/miniapp/dist/pages
```

- `dist` 中三页的 WXML / WXSS / JS / JSON 齐全；`components` 页的 `usingComponents` 含 Wot UI 映射，
  首页 JSON 的 `usingComponents` 含 `page-shell`。
- Tailwind 类在 WXSS 中有对应规则；`rem2rpx` 生效（spike S4 的判据）。
- `wv analyze --budget-check` 通过；主包体积门禁通过。
- L1：DevTools 中三 tab 可切换，首页成功 / 失败态都可读，组件页无未注册标签警告。

**风险与回退**

- **最高风险**：Wot UI 兼容层是实验通道，2.3.2 之外不承诺；若 `wv build` 或 DevTools
  渲染出现无法在批次内解决的问题，按 D4 降级 TDesign：移除 `WotUiResolver` / `weapp.uniApp`，
  改 `TDesignResolver`，页面组件标签替换为 `t-*`；本批验收标准不变（组件页可演示即可）。
- Tailwind 4 + Wot UI 的 CSS 变量层叠冲突：先只保留 Wot UI 主题，Tailwind 只做布局类；
  必要时把 Tailwind 限定在 `pages` 层。
- `autoImportComponents` 的 `vueComponents` 与显式导入纪律冲突：只允许 Wot UI 走 resolver；
  项目组件不进 resolver、不做全局注册，本地组件按页面级 `definePageJson` 的
  `usingComponents` 登记。
- tabBar 图标资产 copy 失败：保持纯文字 tabBar，不阻塞迁移。

**提交切分建议**

1. `feat(miniapp): 接入 Wot UI 组件库与解析器`
2. `feat(miniapp): 接入 Tailwind 4 与 rem2rpx`
3. `feat(miniapp): 完成 tabBar 三页与组件演示`

---

### Batch 4 · 测试、体积门禁与仓库门禁收口

**目标**：L0 验证面完整；automator e2e 适配新产物；knip / turbo / vitest / size 脚本收口；
为 L1 回归准备好一条命令。

**关键动作**

1. 单测：
   - `vitest.config.ts` 保持只收 `src/**/*.test.ts`；覆盖 `http-client` / `url`。
   - 如 Batch 2 新增 env 解析纯函数，补测试。
2. headless（视 S9）：
   - 新增 `vitest.runtime.config.ts`（include `test/runtime/**/*.spec.ts`）+ `package.json`
     scripts 加 `test:runtime`；`test/runtime/*.spec.ts` 用 `weapp-vite/test` 的
     `buildTestArtifact` + `createTestProject` 渲染首页；网络用 mock / `HeadlessWxState`，
     不依赖真实后端。
   - 若 S9 失败：不建该配置与脚本；在 README 与 MIGRATION-DECISIONS 记录“headless 不可用，
     以纯逻辑单测 + L1 automator 覆盖”。
3. automator e2e：
   - `test/weapp.e2e.spec.ts` 的 `PROJECT_PATH` 改为**应用根目录**（`apps/miniapp`），
     通过 `project.config.json` 的 `miniprogramRoot` 找 `dist`；若 S10 结论相反则打开 `dist`。
   - 断言改为新页面：`.title` 文案、三 tab 的 `switchTab` / `reLaunch`、首页共享层文本、
     组件页至少一个 Wot UI 组件渲染。
   - 保留优雅 skip：缺 `dist/app.json` / 缺 CLI 时整组 skip 并打印缺失项。
4. 体积门禁：
   - `scripts/check-main-package-size.ts` 继续读 `dist/app.json`；确认 weapp-vite 产物中的
     `project.config.json` / sourcemap / 分包目录的排除规则仍成立。
   - `build` 脚本串 `check:size`；`bootstrap:weapp` 串 `wv prepare` + `wv build` + `check:size`。
5. 门禁：
   - `knip.config.ts` 完整改写 miniapp 段：入口 / project / `ignoreDependencies`
     （`@wot-ui/ui`、`miniprogram-api-typings`、`tailwindcss`、`@wevu/web-apis` 等按实际
     是否产生 import 边决定；`wevu` 无静态 import 边，保留并注释）；**此时仍保留** Taro 的
     ignore 段，Batch 5 再删。
   - `eslint.config.ts` 注释去 Taro 化；确认 `.vue` 模板仍被 ESLint 扫到。
   - `turbo.json`（miniapp 包级）tags 不变；根 `turbo.json` 的 `build.outputs` 已覆盖 `dist/**`，
     不新增。`clean:build`（`rimraf dist`，`rimraf` 已在 Batch 0 声明）保留；验收用
     `clean:build` 清目录后重建，确认无旧产物残留。
   - `vitest.e2e.config.ts` 注释更新为 weapp-vite 产物路径与新前置。
6. 可选：`wv analyze` 报告是否进仓？默认不进；只作为本地/CI 信息命令。

**涉及文件**

- `apps/miniapp/vitest.config.ts`、`vitest.e2e.config.ts`、`vitest.runtime.config.ts`（若 S9 通过）
- `apps/miniapp/test/weapp.e2e.spec.ts`
- `apps/miniapp/test/runtime/**`（若 S9 通过）
- `apps/miniapp/scripts/check-main-package-size.ts`
- `apps/miniapp/package.json`
- `knip.config.ts`
- `apps/miniapp/eslint.config.ts`
- `apps/miniapp/turbo.json`

**验收标准**

```bash
pnpm --filter @walnut/miniapp test
pnpm --filter @walnut/miniapp test:runtime   # 若 S9 通过；未通过则无此脚本与配置
pnpm --filter @walnut/miniapp clean:build
pnpm --filter @walnut/miniapp build
pnpm --filter @walnut/miniapp check:size
pnpm --filter @walnut/miniapp check:analyze
pnpm --filter @walnut/miniapp test:weapp   # 无 DevTools 时应优雅 skip，exit 0
pnpm walnut knip
pnpm walnut format:check
pnpm walnut lint:turbo-cache
pnpm walnut boundaries
pnpm prepush
```

- `test:weapp` 在无 DevTools 的环境打印“缺 dist / 缺 CLI”并 skip，不误判失败。
- `pnpm prepush` 全绿；`pnpm walnut knip` 对 miniapp 零新发现（或每条例外都有注释）。
- `pnpm --filter @walnut/miniapp build` 的最终一行是主包体积与上限，且 exit 0。

**风险与回退**

- headless 与 Wot UI / axios 不兼容：放弃 headless，保留纯逻辑 + L1；不为了测试引入
  额外 polyfill 或 jsdom。
- automator 打开根目录后找不到页面：确认 `project.config.json` 的 `miniprogramRoot`；
  必要时 e2e 打开 `dist` 并单独复制配置（仅测试侧，不污染构建）。
- knip 对 `@wot-ui/ui` 的 resolver 引用不可见：列入 `ignoreDependencies` 并写明
  “由 weapp-vite resolver 在构建期解析，无静态 import 边”。
- `pnpm prepush` 中 `audit:check` 因新依赖告警变红：按仓库依赖安全三档处置，先升级 /
  override，不新增 ignore；若确有真实欠账，按决策树记录，不掩盖。

**提交切分建议**

1. `test(miniapp): 适配 automator 与 headless 验证面`
2. `chore(miniapp): 收口体积门禁与 knip/turbo 配置`

---

### Batch 5 · Taro 退场清理

**目标**：Taro 及其构建链从依赖、catalog、overrides、安装策略、audit 登记、knip、类型声明、
gitignore、文档中完整消失；投影再生；全仓门禁绿。

**关键动作**

按 [`dependency-security-longterm-plan.md`](../docs/src/zh-CN/content/plans/dependency-security-longterm-plan.md)
§4.3 的 ③④⑤ 执行，顺序如下：

1. `apps/miniapp/package.json` 删除全部 `@tarojs/*`、`babel-preset-taro`、`@babel/core`、
   `@babel/runtime`、`css-loader`、`style-loader`、`tsconfig-paths-webpack-plugin`、
   `vue-loader`、`webpack`、`postcss`（仅当 miniapp 是唯一直接消费者）；`@vue/compiler-sfc`
   先 `pnpm why @vue/compiler-sfc` 判定——miniapp 是唯一直接消费者则随 Taro 一起删，
   admin/docs 等仍消费则保留。
2. `pnpm-workspace.yaml`：
   - catalog 删除 `@tarojs/*` 全族、`babel-preset-taro`、`css-loader`、`style-loader`、
     `tsconfig-paths-webpack-plugin`、`vue-loader`、`webpack`、`postcss`、`@babel/core`、
     `@babel/runtime`；`@vue/compiler-sfc` 用 `pnpm why @vue/compiler-sfc` 判定：若 miniapp
     是唯一直接消费者则随 Taro 一起删（catalog 条目同样删），若 admin/docs 等仍消费则保留；
     `vue`、`vue-tsc`、`vitest`、`@weapp-vite/miniprogram-automator` 保留。
   - overrides 删除仅 Taro 链使用的条目（`adm-zip` / `decode-uri-component` /
     `glob@10.2.6` / `html-minifier` / `serialize-javascript` / `swiper` / `postcss`；
     `postcss` 删除前先 `pnpm why postcss` 确认 docs/admin 的 Vite 链解析不受影响）；
     `launch-editor` / `shell-quote` / `websocket-driver` / `webpack` 先 `pnpm why`
     确认其他消费者，有则保留。`@babel/core` 已在 Batch 0 改为 scoped（`@babel/core@^7`），
     本批只复核 compodoc 链仍 7.29.17、weapp-vite 链仍 8.x，不收回全局写法。
   - 删除 `publicHoistPattern` 的 `@tarojs/taro-loader`；删除 `allowBuilds` 的
     `@tarojs/binding` / `@tarojs/cli`；删除 `trustPolicyExclude` 的 `detect-port@1.6.1` /
     `rollup@3.30.0`；删除 `minimumReleaseAgeExclude` 的 Babel 批次。
   - `audit.ignore` 删除 Taro 专属条目；保留仍有非 Taro 副本命中的条目，并把 reason 里的
     Taro 半边收窄（以 `pnpm why` + `security:reconcile` 输出为准，不按文件名猜）。
3. `knip.config.ts`：删除 `ignoreDependencies` 的 `@tarojs/*` / `babel-preset-taro` /
   `@babel/runtime` / loader 段；按 weapp-vite 的实际静态面重写。
4. `.gitignore`：删除 Taro 的 SWC 缓存规则，保留 `apps/miniapp/.weapp-vite/`。
5. 删除本地 `.swc/`、`node_modules/.cache` 中的 Taro 残留（工作区清理，不进提交）。
6. 重新安装并再生投影：
   - `pnpm install` 重算 `pnpm-lock.yaml`
   - 必跑（离线投影）：`pnpm walnut security:reconcile --emit-osv-config`、
     `pnpm walnut security:reconcile --emit-triage-rule`
   - 条件跑（在线核对）：裸 `pnpm walnut security:reconcile`；有 `GITHUB_TOKEN` / `GH_TOKEN`
     时跑，否则记录 skip（它需要 GitHub API 凭据）
   - `pnpm walnut audit:check` / `dedupe:check`；`osv:scan` 在本机未安装 osv-scanner 时
     exit 3 属 skip，不判失败
7. `apps/miniapp/README.md`、`MIGRATION-DECISIONS.md` 的 Taro 叙述在 Batch 6 统一改；
   本批只保证代码与配置退场。

**涉及文件**

- `apps/miniapp/package.json`
- `pnpm-workspace.yaml`、`pnpm-lock.yaml`
- `knip.config.ts`
- `.gitignore`
- `osv-scanner.toml`、`tooling/scripts/src/ci/dependabot-triage-rule.txt`（投影，由命令再生）
- `apps/docs/src/zh-CN/content/plans/dependency-security-longterm-plan.md`（状态勾选，若本批做）

**验收标准**

```bash
pnpm install
pnpm -C apps/miniapp why @tarojs/taro          # 零命中
pnpm -C apps/miniapp why webpack-dev-server    # 零命中
pnpm -C apps/miniapp why decompress            # 零命中
pnpm -C apps/miniapp why git-clone             # 零命中
pnpm -C apps/server why @babel/core            # compodoc 链仍唯一 7.29.17
pnpm -C apps/miniapp why @babel/core           # weapp-vite 链 8.x，未被打回 7.x
pnpm --filter @walnut/miniapp build
pnpm --filter @walnut/miniapp test
pnpm --filter @walnut/miniapp test:runtime     # 若 S9 通过（Taro 退场回归）
pnpm --filter @walnut/miniapp test:weapp       # 无 DevTools 时优雅 skip
pnpm walnut boundaries
pnpm walnut dedupe:check
pnpm walnut audit:check
pnpm walnut osv:scan                           # 未安装 osv-scanner 时 exit 3 属 skip，不是失败
pnpm walnut security:reconcile --emit-osv-config
pnpm walnut security:reconcile --emit-triage-rule
git diff --stat osv-scanner.toml tooling/scripts/src/ci/dependabot-triage-rule.txt
# 提交投影后重跑两条 emit，确认幂等（git diff --exit-code 只对两个投影文件）
git diff --exit-code osv-scanner.toml tooling/scripts/src/ci/dependabot-triage-rule.txt
pnpm prepush
```

> **D17 更正（2026-12-10）**：上面 `pnpm -C apps/server why @babel/core` 的「compodoc 链仍唯一
> 7.29.17」是迁移前读数，已过时——compodoc 2.0.0 已不依赖 Babel，server 闭包 `@babel/core`
> 可达 0；7.29.17 实际来自 `@walnut/vite-config` 的 Babel 7 链。验收命令按历史大纲保留。

- `git diff --stat` 的投影 diff 只包含 Taro 条目删除与 reason 收窄；确认后用
  `chore(tooling)` 提交，不手改文件内容。重跑 emit 的幂等检查（`git diff --exit-code`）
  同样只对这两个投影文件生效，不拿全仓 diff 判红。
- `pnpm-lock.yaml` 中 miniapp importer 不再引用 Taro 包；其他 importer 不受影响。

**风险与回退**

- 共享 override 误删：`launch-editor` / `shell-quote` / `websocket-driver` / `webpack` 有
  非 Taro 消费者；删除前必须 `pnpm why` 逐个核对，保留并在注释里更新理由。`@babel/core`
  已在 Batch 0 按消费者分域，不在本批删除清单里。
- `audit.ignore` 误删仍有命中的条目：先跑 `security:reconcile` 在线核对；有非 Taro 副本的
  只收窄 reason，不删条目。
- lockfile 大 diff 导致 dedupe 预算波动：按 `dedupe:check` 输出处理；若确因新链引入重复，
  优先 catalog 统一版本，不加 override 掩盖。
- `minimumReleaseAgeExclude` 删除后 Babel 补丁仍被其他消费者需要：`@babel/core` 的 override
  已按消费者分域（`@babel/core@^7` 只覆盖 7.x 链，compodoc 保持 7.29.17；weapp-vite 的
  Babel 8 不经此 override）；本批用 `pnpm -C apps/miniapp why @babel/core` 复核，不把
  weapp-vite 链纳回 7.x。

> **D17 更正（2026-12-10）**：上条中「compodoc 保持 7.29.17」是迁移前读数，已过时——
> compodoc 2.0.0 已不依赖 Babel，server 闭包 `@babel/core` 可达 0；7.29.17 实际来自
> `@walnut/vite-config` 的 Babel 7 链。

**提交切分建议**

1. `chore(miniapp): 移除 Taro 依赖与构建链`
2. `chore(pnpm): 清理 Taro 的 catalog/overrides/安装策略`
3. `chore(tooling): 再生 Taro 退场后的安全投影`
4. `test(miniapp): Taro 退场后全量回归`

---

### Batch 6 · 文档更新与决策收尾

**目标**：迁移后的使用方式、边界、验证状态写清楚；旧 Taro 文档不再误导；决策记录闭环。

**关键动作**

1. `apps/miniapp/README.md` 重写：
   - weapp-vite + wevu + Wot UI + Tailwind 4 的技术栈与目录说明；
   - `wv prepare` / `wv dev` / `wv build` / `wv analyze` 的本地流；
   - `.env` 与生产合法域名、`project.config.json` 的 `urlCheck` 开关；
   - 主包 2MB 门禁、automator e2e 的前置与 skip 语义；
   - 明确“今晚 L0 已验证 / L1 待 DevTools”的边界，不留模糊表述。
2. 新增 `apps/miniapp/AGENTS.md`（按 agents.md“最近的赢”）：
   - weapp-vite 配置的判据（`weapp.*` vs Vite 顶层）；
   - `resolve.conditions: ['source', ...defaultClientConditions]` 的原因；
   - Wot UI 2.3.2 实验钉版与降级路径；
   - `.weapp-vite` 生成物、`wv prepare` 与类型检查的关系；
   - 请求层接缝（纯逻辑 / axios 传输）与“不引 platform-web 包”的边界。
     并在根 `AGENTS.md` 的包级指引表加一行。
3. `apps/docs`：
   - `plans/dependency-security-longterm-plan.md` §4.3 标记完成 / 更新后续状态；
   - `plans/mobile-miniapp-plan.md` 更新为 weapp-vite 现状，删除 Taro/Webpack 决策；
   - `frontend/base/axios.md` 增补“小程序端直接使用 axios + @wevu/web-apis，不复用
     @walnut/http”的边界说明；
   - 如新增页面，按 `apps/docs/AGENTS.md` 改侧边栏，并跑 `pnpm walnut build:docs`。
4. `MIGRATION-DECISIONS.md`：
   - 确认 D6 已在 Batch 0 开工前改判为“本期不引入 `@walnut/http`”（见 §1.4）；本批只做
     收尾复核，D6 与 §1.4 不一致时先改 D6 再改其他文档；
   - 记录 spike 结论、Wot UI 实际表现、TS 方案、automator 路径；
   - 记录与本文的任何偏差（偏差必须是显式决策，不得静默）。
5. 本文状态改为“已实施 / 已验收”，保留为历史大纲；不要删改批次判据来“事后对齐”。

**涉及文件**

- `apps/miniapp/README.md`
- `apps/miniapp/AGENTS.md`（新建）
- `AGENTS.md`（包级指引表加一行）
- `apps/docs/src/zh-CN/content/plans/dependency-security-longterm-plan.md`
- `apps/docs/src/zh-CN/content/plans/mobile-miniapp-plan.md`
- `apps/docs/src/zh-CN/content/frontend/base/axios.md`
- `apps/miniapp/MIGRATION-DECISIONS.md`
- `apps/miniapp/MIGRATION-PLAN.md`

**验收标准**

```bash
pnpm walnut lint:docs-refs
pnpm walnut lint:adr          # 若新增/改 ADR
pnpm walnut lint:doc-ts       # 标 ts 的代码块能解析；伪代码标 @pseudo
pnpm walnut lint:doc-budget
pnpm walnut build:docs        # 死链必须为 0
pnpm walnut format:check
pnpm prepush
```

- 文档里引用的包名与仓库路径都能被 `lint:docs-refs` 解析；没有原始 Vue 插值语法；
  没有会腐烂的计数。
- README 的命令逐条可复制执行；L1 待验证项有明确标注。
- `MIGRATION-DECISIONS.md` 的 D6 在 Batch 0 前已改判，且与本文 §1.4 逐条一致。

**风险与回退**

- 文档站死链 / 侧边栏漏项：先跑 `build:docs`，按报错补；不要为了过门禁删链接。
- `lint:doc-ts` 把 JSON 示例标成 `ts`：JSON 用 `json`，伪代码标 `// @pseudo`。
- 文档预算膨胀：常驻说明优先写判据与命令，细节放 `MIGRATION-DECISIONS` 或批次记录。

**提交切分建议**

1. `docs(miniapp): 重写 README 与新增包级 AGENTS`
2. `docs(docs): 更新小程序迁移状态与请求层边界`
3. `docs(miniapp): 收尾迁移决策记录`

---

## 4. 目标目录结构草案

```text
apps/miniapp/
├─ .env                         # 开发期 API base（127.0.0.1:3300）
├─ .env.production              # 生产合法域名占位，上传前替换
├─ .gitignore 相关：.weapp-vite/ 由仓库根 .gitignore 忽略
├─ project.config.json          # miniprogramRoot: "dist/"
├─ weapp-vite.config.ts         # defineConfig from 'weapp-vite/config'
├─ tsconfig.json                # 应用侧：src + types + .weapp-vite/*.d.ts
├─ tsconfig.node.json           # 配置 / 脚本 / 测试 / eslint
├─ eslint.config.ts
├─ vitest.config.ts
├─ vitest.e2e.config.ts
├─ vitest.runtime.config.ts     # S9 通过时：test/runtime 的独立配置
├─ package.json
├─ scripts/
│  └─ check-main-package-size.ts
├─ test/
│  ├─ weapp.e2e.spec.ts         # automator，打开 apps/miniapp（或 dist，按 S10）
│  └─ runtime/                  # S9 通过时：weapp-vite/test headless
├─ types/
│  └─ vite-env.d.ts             # vite/client + weapp-vite/client + ImportMetaEnv
└─ src/
   ├─ app.vue                   # defineAppJson(pages/tabBar/window) + 全局样式入口
   ├─ app.css                   # @import 'tailwindcss'; 全局基线
   ├─ pages/
   │  ├─ home/index.vue         # 首页：真实后端请求 + 共享层探针
   │  ├─ components/index.vue   # Wot UI 组件演示
   │  └─ profile/index.vue      # 构建信息 / 后续设置位
   ├─ components/
   │  └─ PageShell/
   │     ├─ index.ts            # 导出（仓库纪律 8）
   │     └─ index.vue           # 实现：统一页面容器
   ├─ http/
   │  ├─ http-client.ts         # 纯逻辑：信封解包 / 错误 / 注入式 request
   │  ├─ http-client.test.ts
   │  ├─ axios-client.ts        # 传输层：axios 实例 + HttpRequestFn 适配
   │  ├─ url.ts                 # joinApiUrl（纯逻辑）
   │  └─ url.test.ts
   ├─ api/
   │  └─ locale.ts              # 语言包接口（contract 路径）
   ├─ store/
   │  └─ app.ts                 # 可选：wevu reactive 的跨页只读状态
   └─ static/
      └─ tabbar/                # 可选：本地 tabBar 图标（若启用）
```

说明：

- `layouts/` 不单独建：小程序没有 Web 路由布局概念，页面容器用 `components/PageShell` 即可；
  若后续出现多个 tab 共享的复杂壳，再升级为 `src/layouts/`。
- `store/` 只在需要跨页共享只读状态时保留一个最小模块；不引入 Pinia。
- `.weapp-vite/` 是生成物，不进仓；`wv prepare` 负责再生。

---

## 5. `package.json` scripts 草案

> 目标形态（Batch 1 起使用；其中 `test:runtime` 按 Batch 4 生命周期添加；Taro 依赖到 Batch 5 才删）。`wv` 是 `weapp-vite` 的等价简写。

```json
{
  "scripts": {
    "dev": "wv dev",
    "build": "wv build && node scripts/check-main-package-size.ts",
    "build:weapp": "wv build",
    "bootstrap:weapp": "wv prepare && wv build && node scripts/check-main-package-size.ts",
    "check:size": "node scripts/check-main-package-size.ts",
    "check:analyze": "wv analyze --budget-check",
    "lint": "eslint . --concurrency=4",
    "lint:fix": "eslint . --fix --concurrency=4",
    "types:check": "wv prepare && vue-tsc --noEmit -p tsconfig.json && vue-tsc --noEmit -p tsconfig.node.json",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:runtime": "vitest run --config vitest.runtime.config.ts",
    "test:weapp": "pnpm build:weapp && vitest run --config vitest.e2e.config.ts",
    "clean:build": "rimraf dist",
    "clean": "rimraf dist",
    "clean:all": "rimraf dist node_modules .weapp-vite"
  }
}
```

说明：

- `types:check` 串 `wv prepare`：干净检出 / turbo 缓存回放时 `.weapp-vite` 可能不存在，
  先生成再检查；若 `wv prepare` 在 CI 上过慢，再评估拆 `pretypes:check`。
- `build` 串体积门禁：沿用旧语义（主包 ≤ 2MB，读 `dist/app.json`）。
- `bootstrap:weapp` 保留旧脚本名，语义改为“prepare + build + 产物存在性 + 体积”。
- `test:runtime` **Batch 4 添加**（与 `vitest.runtime.config.ts` 同生命周期，脚本与配置必须
  同进同出）；Batch 1 不建脚本，避免门禁指向空配置。S9 失败则两者都不建。
- `clean:build` 为必需脚本（Batch 4 验收用它清 `dist` 后重建）；`rimraf` 在 Batch 0 声明。
- 不设置 `--open`，避免脚本在无 DevTools 的机器上拉起 GUI；需要时手动 `wv dev --open`。

---

## 6. 配置草案

### 6.1 `weapp-vite.config.ts`

```ts
import { fileURLToPath, URL } from 'node:url'
import { defaultClientConditions } from 'vite'
import { defineConfig } from 'weapp-vite/config'
import { WotUiResolver } from 'weapp-vite/resolvers'

export default defineConfig({
  resolve: {
    // 共享包 exports 的 source 条件：contract / utils 直接吃 src，删掉 Taro 的 alias hack。
    // 必须 spread 默认条件，Vite 6+ 显式设置会替换默认值。
    conditions: ['source', ...defaultClientConditions],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  weapp: {
    srcRoot: 'src',
    // axios 依赖的 fetch / XHR / AbortController 等按使用点注入，不写全局。
    appPrelude: {
      mode: 'usage',
      webRuntime: true,
    },
    // 仅给 Wot UI 开 uni-app 方言兼容层；项目源码自动参与，不需要列。
    uniApp: {
      include: ['@wot-ui/ui'],
    },
    autoImportComponents: {
      resolvers: [WotUiResolver()],
      vueComponents: true,
      vueComponentsModule: 'wevu',
    },
    tailwindcss: {
      cssEntries: ['src/app.css'],
      rem2rpx: true,
    },
  },
})
```

> `weapp.tailwindcss` 是官方内置段；若 7.13.0 的实际类型名 / 字段有差异，以 spike 后的
> 类型提示为准，不自行引入第三方 `weapp-tailwindcss/vite` 插件。

### 6.2 tsconfig 草案

优先方案（保留仓库预设与两段式检查）：

```json
{
  "extends": "@walnut/tsconfig/ts.json",
  "compilerOptions": {
    "jsx": "preserve",
    "paths": { "@/*": ["./src/*"] },
    "types": ["miniprogram-api-typings", "weapp-vite/client"]
  },
  "include": ["src/**/*.ts", "src/**/*.vue", "types/**/*.d.ts", ".weapp-vite/**/*.d.ts"],
  "exclude": ["node_modules", "dist"],
  "vueCompilerOptions": {
    "plugins": ["weapp-vite/volar"],
    "lib": "wevu"
  }
}
```

```json
{
  "extends": "@walnut/tsconfig/ts.json",
  "compilerOptions": {
    "paths": { "@/*": ["./src/*"] },
    "types": ["node"]
  },
  "include": [
    "weapp-vite.config.ts",
    "scripts/**/*.ts",
    "test/**/*.ts",
    "vitest.config.ts",
    "vitest.e2e.config.ts",
    "vitest.runtime.config.ts",
    "eslint.config.ts"
  ],
  "exclude": ["node_modules", "dist"]
}
```

- 不 extends `vue.json`：它带 `DOM` lib，会让 `src/` 误以为有浏览器全局；小程序侧要的是
  `ESNext` + 小程序全局（`miniprogram-api-typings`）+ wevu 类型。
- 若 S5 证明必须使用 weapp-vite 生成的 `.weapp-vite/tsconfig.app.json`，则保留它作为第二段，
  但必须确认它继承仓库严格性（`strict` / `noUncheckedIndexedAccess` / `erasableSyntaxOnly`）；
  不满足就回到上面的手写方案。
- `vueCompilerOptions.lib: "wevu"` 是 wevu 宏类型不退化为 `any` 的关键；缺失时 `types:check`
  可能“绿但无意义”，必须用故意类型错误探针验证（S2）。

### 6.3 `project.config.json` 草案

```json
{
  "miniprogramRoot": "dist/",
  "projectname": "walnut-miniapp",
  "description": "Walnut Mini 骨架（weapp-vite + wevu + Vue SFC）。appid 当前为 touristappid 占位；接真实小程序时替换。setting.urlCheck=false 仅限开发期直连本机后端；真机 / 体验版 / 线上必须改回 true 并在微信后台登记 https 合法域名。",
  "appid": "touristappid",
  "setting": {
    "urlCheck": false,
    "es6": true,
    "enhance": true,
    "compileHotReLoad": false,
    "postcss": false,
    "minified": false
  },
  "compileType": "miniprogram"
}
```

- 保持 `build.outDir` 与 `project.config.json` 的 `miniprogramRoot` 一致（默认均为 `dist/`）；
  不依赖 `wv` 的隐式推导；若显式设置 `build.outDir`，两处同步改。
- 开发者工具打开 `apps/miniapp`（不是 `dist`），由其读取 `miniprogramRoot`。

### 6.4 `.env` 与 `types/vite-env.d.ts`

```bash
# apps/miniapp/.env（开发期）
VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1
```

```bash
# apps/miniapp/.env.production（上传前必须替换为微信后台登记的 https 合法域名）
VITE_MINIAPP_API_BASE_URL=https://<your-domain>/w/v1
```

```ts
/// <reference types="vite/client" />
/// <reference types="weapp-vite/client" />

interface ImportMetaEnv {
  readonly VITE_MINIAPP_API_BASE_URL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
```

- 不在 `src/**` 硬编码 base URL；`joinApiUrl` 仍接受传入的 base，便于测试。
- `project.config.json` 的 `urlCheck` 与 `.env.production` 是同一件事的两面：
  README 必须把“换域名 + 改 urlCheck”写成一组发布前置。

### 6.5 `src/app.vue` 形态

```vue
<script setup lang="ts">
import { defineAppJson } from 'weapp-vite/json'

defineAppJson({
  pages: ['pages/home/index', 'pages/components/index', 'pages/profile/index'],
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#ffffff',
    navigationBarTitleText: 'Walnut Mini',
    navigationBarTextStyle: 'black',
  },
  tabBar: {
    color: '#64748b',
    selectedColor: '#0f172a',
    backgroundColor: '#ffffff',
    list: [
      { pagePath: 'pages/home/index', text: '首页' },
      { pagePath: 'pages/components/index', text: '组件' },
      { pagePath: 'pages/profile/index', text: '我的' },
    ],
  },
})
</script>
```

- `app.vue` 只放 `defineAppJson` 与全局样式，不写页面模板；页面模板归各 `pages/**`。
- 显式列 `pages`，不用 `autoRoutes`：骨架只有三页，显式列表更可读、类型检查与 knip 更稳；
  后续页面多起来再评估 `autoRoutes`。
- `tabBar` 先不给 `iconPath`（文字 tab 合法）；加图标时再引入本地 PNG 与 copy 配置。

---

## 7. 门禁矩阵

| 命令                                          | Batch 0 | 1   | 2   | 3   | 4      | 5   | 6   |
| --------------------------------------------- | ------- | --- | --- | --- | ------ | --- | --- |
| `pnpm --filter @walnut/miniapp build:weapp`   | 旧链路  | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm --filter @walnut/miniapp check:size`    |         | ✓   |     | ✓   | ✓      | ✓   |     |
| `pnpm --filter @walnut/miniapp check:analyze` | spike   |     |     | ✓   | ✓      | ✓   |     |
| `pnpm --filter @walnut/miniapp types:check`   | spike   | ✓   | ✓   | ✓   | ✓      | ✓   |     |
| `pnpm --filter @walnut/miniapp lint`          |         | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm --filter @walnut/miniapp test`          |         | ✓   | ✓   | ✓   | ✓      | ✓   |     |
| `pnpm --filter @walnut/miniapp test:runtime`  |         |     |     |     | skip/✓ | ✓   |     |
| `pnpm --filter @walnut/miniapp test:weapp`    |         |     |     |     | skip/✓ | ✓   |     |
| `pnpm walnut boundaries`                      | ✓       | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm walnut lint:turbo-cache`                |         | ✓   |     |     | ✓      | ✓   |     |
| `pnpm walnut knip`（信息性检查）              |         | ✓   |     |     | ✓      | ✓   |     |
| `pnpm walnut format:check`                    | ✓       | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm walnut syncpack:lint` / `lint:lockfile` | ✓       | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm walnut dedupe:check` / `audit:check`    | ✓       | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm walnut osv:scan`                        |         |     |     |     |        | ✓   |     |
| `pnpm prepush`                                | ✓       | ✓   | ✓   | ✓   | ✓      | ✓   | ✓   |
| `pnpm walnut build:docs`                      |         |     |     |     |        |     | ✓   |

> `pnpm prepush` 是总门禁，每个 Batch 结束都必须跑；上表只标注该批新增 / 需重点关注的项，
> 其内含命令（format / syncpack / lint:lockfile / dedupe / audit 等）即使未单独标 ✓ 也在跑。
> 任何 Batch 结束时 prepush 不得因本次改动变红；若触碰预存红项，记录红项来源与处置，不跳过。
> `knip` 是信息性检查（不进 prepush 的硬闸），对 miniapp 的新发现需逐条解释或登记例外。

---

## 8. 风险登记

| 风险                                                      | 等级     | 影响                                                                        | 缓解 / 回退                                                                                                                    |
| --------------------------------------------------------- | -------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Wot UI 实验兼容层在真实构建 / DevTools 下不稳             | **最高** | 组件页无法交付，UI 方案返工                                                 | Batch 0 S3 先做单组件 spike；失败即降级 TDesign，页面标签替换，验收判据不变                                                    |
| 全局 `@babel/core` override 把 weapp-vite 的 Babel 8 降级 | 高       | weapp-vite 构建期 preset-env / preset-typescript 版本不匹配，构建或产物异常 | Batch 0 S11 实测 scoped override（`@babel/core@^7`），compodoc 7.29.17 / weapp-vite 8.x 双链并存；无法按消费者分域则停止并报告 |
| wevu + `vue-tsc` / TNB 类型检查不兼容                     | 高       | `types:check` 无法作为门禁，类型面失控                                      | S2 先用故意类型错误探针验证；失败则改 `.weapp-vite` managed tsconfig 或升级阻塞项，不静默放过                                  |
| `@walnut/contract` 子路径 `source` 条件解析失败           | 中       | 共享 utils 需 alias，Taro hack 回潮                                         | S1 实测主入口 + `@walnut/utils/sign-raw`；失败只保留一处 alias 并注释，不恢复 `compile.include` 思路                           |
| Tailwind 4 + Wot UI CSS 变量 / rem2rpx 冲突               | 中       | 样式错乱，组件页视觉不达预期                                                | S4 先做两类样式共存 spike；必要时 Tailwind 只做布局类，主题变量归 Wot UI                                                       |
| automator 打开路径与产物结构不匹配                        | 中       | L1 无法回归                                                                 | S10 先确认 `project.config.json` 的 `miniprogramRoot`；e2e 打开应用根目录，必要时仅测试侧打开 `dist`                           |
| Taro 退场清理误删共享 override / audit 条目               | 高       | 其他包构建或安全门禁变红                                                    | 按 §4.3 ③ 的判据逐条 `pnpm why`；投影只经 `security:reconcile` 再生；保留项写理由                                              |
| headless 测试与 Wot UI / axios 不兼容                     | 中       | 测试覆盖不足                                                                | S9 失败即放弃 headless，保留纯逻辑单测 + L1 automator；不为测试引入 jsdom/polyfill                                             |
| 迁移期新旧链路并存导致 knip / turbo 误报                  | 中       | 门禁噪音，拖慢批次                                                          | Batch 1 先做最小可过改写，Batch 4/5 收口；每批结束跑 `pnpm walnut knip` + `lint:turbo-cache`                                   |
| 生产合法域名未定                                          | 低       | 无法真机 / 上传                                                             | `.env.production` 占位 + README 发布前置；不阻塞 L0/L1 开发验证                                                                |

**最高风险项：Wot UI 实验兼容层。** 它是唯一可能迫使 UI 方案整体降级的技术点；因此 Batch 0
必须先用单组件 spike 给出“可 / 不可”的结论，再决定 Batch 3 的组件面。其他风险都有明确的
缓解或降级路径，不改变“weapp-vite + wevu”的主路线。

---

## 9. 提交与评审节奏

- 每个 Batch 开始前：实施 Agent 按本大纲写批次级明细（文件级 diff 计划 + 验收命令）。
- 每个 Batch 结束：跑该批验收 + `pnpm prepush`；任何 Batch 结束时 prepush 不因本次改动变红，
  若触碰预存红项，记录红项来源与处置而非跳过。把结果贴回主对话。
- 提交粒度：一个 commit 只做一件事；跨 workspace 的清理单独成 commit（如 Batch 5 的
  `chore(pnpm)` / `chore(tooling)`）。
- commit message：`type(miniapp): ...`；workspace 配置 / 投影用 `pnpm` / `tooling` scope；
  不使用 `release` scope（本期不发版）。
- 每个 commit 后保持工作区干净：不提交 `dist/`、`.weapp-vite/`、`spike/`、`.swc/`。
- 评审关注点：
  1. 是否引入了 platform-web 依赖或放宽 `platform-mini` allow；
  2. 是否出现隐式全局 / auto-import API；
  3. 是否把 Taro 清理与功能迁移混在同一 commit；
  4. 验收命令是否真的跑过（不是“应该能过”）。

---

## 10. 开放问题（需人工早间 review）

1. **Wot UI 是否最终保留**：取决于 S3 与 Batch 3 的真实构建 / DevTools 表现；若降级
   TDesign，D4 记录与组件页需要同步改。
2. **生产 API 域名**：`.env.production` 的合法域名由谁提供？在拿到之前，生产构建只能算
   “可构建”，不算“可发布”。
3. **`@walnut/http` 是否未来上收**：本期结论是不引入；若产品侧坚持“请求层统一”，需要
   单独立项评估 `packages/platform-any/http` 搬迁，不与 miniapp 迁移捆绑。
4. **headless 测试的长期价值**：如果 S9 通过，是否把 runtime 测试纳入 `pnpm test`（会影响
   turbo 缓存与执行时间）；如果失败，是否接受“纯逻辑 + L1”的覆盖边界。
5. **tabBar 图标**：是否接受纯文字 tabBar 作为骨架默认；若要图标，资产来源与 copy 配置
   在 Batch 3 定。
6. **`@weapp-vite/oxlint` / `@weapp-vite/oxfmt`（D9 P2）**：本期不引入；是否在迁移后
   单独试点 WXML/WXSS 格式化，视 oxfmt 版本对齐情况再定。
