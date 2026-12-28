---
docType: reference
owner: monorepo
---

# 包入口与子路径规范

> **结论先行**：root barrel 能不能留，看「有没有副作用 + 消费面是否真的在桶上」，不看它是不是库；`@walnut/api-types` 是零运行时纯类型，保持**唯一根入口**；`@walnut/contract` 是混合消费面，**保留根 barrel 作为默认公共入口**，子路径仅用于显式声明的独立入口，当前不迁移；UI / 样式 / 多入口机制包**只开子路径**。入口由包类型与公开契约决定，不看代码新旧。数据快照：commit `60940396d`（口径见文末）。

## 一页结论

- **barrel ≠ 整包拉入**：Vite 生产构建里，静态 ESM + `sideEffects: false` + 选择性具名 re-export 的 root barrel 会被 tree-shake。实测 `@walnut/contract` 根入口只取 `AppRoutes` 与走子路径的产物体积、包含模块数相同（1142 B vs 1141 B，均只含 `routes.ts`）。
- **Node 运行时没有 tree-shaking**：`@walnut/contract` 根入口在 Node ESM 下加载 36 个 dist 模块，子路径 `response-code` 只加载 1 个；但 server 进程整体已用到 36 个源模块，根 barrel 只比它多带 2 个模块。省的是**单条 import 的首次加载时延**，不是常驻整包体积。
- **类型导入零运行时**：`import type` 被擦除。`@walnut/api-types` 全部 123 条静态引用（122 条 `import` + 1 条 `export … from`，均为 type-only）零运行时，包内 0 个值导出；`@walnut/types` 同理。
- **subpath-only 不是安全边界**：同仓第一方代码、同一进程；`exports` 管的是包名解析，不是权限。它换来的是显式依赖来源与更小的单次加载面。
- **决策**：纯类型包 root-only；SDK 公共 API 允许 root barrel；契约/纯函数包 root 默认 + 显式独立子路径；UI / 机制包 subpath-only。**入口规则由包类型与公开契约决定，不按代码新旧选择**。详见 [ADR 0058](../adr/0058-package-entrypoints-and-barrel-boundaries.md)。

## 四个常被混在一起的问题

| 问题         | 真实机制                                                                         | 不等于                              |
| ------------ | -------------------------------------------------------------------------------- | ----------------------------------- |
| 构建产物大小 | 静态 ESM 才可摇；`sideEffects` 必须准确；`export *`、CJS、顶层副作用会破坏或绕过 | 「root import 就把整包打进 bundle」 |
| Node 加载面  | ESM 求值整张静态 import 图；CJS 根入口通常是全量聚合；模块缓存按进程共享         | 「像浏览器一样按需摇」              |
| 类型图       | `import type` 零运行时；TS 按 program 解析，barrel 的 re-export 全被展开         | 「type-only 就不会进类型图」        |
| 安全性       | 鉴权、授权、校验、签名、传输加密                                                 | 「subpath-only 更安全」             |

**Tree-shaking 的前提**：`package.json` 的 `sideEffects` 与真实情况一致；入口只做静态具名 `export { … } from`；被 re-export 的模块没有顶层副作用。满足时，root 与 subpath 在生产构建里等价；不满足时，子路径才能阻止无关模块被执行。`@walnut/ui` / `ui-composite` / `ui-motion` / `ui-plugin` / `hoc` 声明了 `**/*.vue` / `**/*.css` 等副作用，因此必须保持子路径。

**Node 加载面的量级**（`apps/server` 冷进程，5 次中位数，仅作量级参考）：`@walnut/contract` 根入口 48.3 ms / 36 模块；`response-code` 7.5 ms / 1 模块；`auth-policy` 11.5 ms / 2 模块；`routes` 9.7 ms / 1 模块。CJS `require` 根入口为 40 模块（`packages/platform-any/contract/scripts/build-barrel.ts` 的全量聚合），子路径 1 模块。

## 决策矩阵

| 类别              | 判定                                                                                          | 本仓例子                                                          | 判据                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 纯类型包          | **root-only / 不拆**                                                                          | `@walnut/api-types`；`@walnut/types`（root + 子路径）             | 零运行时；`import type` + `verbatimModuleSyntax` 已强制；拆开只增文件             |
| 公共 SDK API      | **允许 root barrel** + 具名子路径                                                             | sign / crypto / auth / storage / session-key / device-identity    | 选择性具名 re-export、ESM、`sideEffects:false`；root 是公开 API；平台变体走子路径 |
| 领域契约 / 纯函数 | **root 默认 + 显式独立子路径**：root 是公共 API；仅 exports/README 明确声明的独立模块走子路径 | `@walnut/contract`、`@walnut/utils`、`@walnut/error-presentation` | 根消费面真实存在；子路径是否公开由维护者决定；不按新旧临时选入口                  |
| UI / 样式 / 组件  | **subpath-only，禁止 root barrel**                                                            | `@walnut/ui`、`ui-composite`、`ui-motion`、`ui-plugin`、`hoc`     | Vue / CSS 副作用不能摇；组件级 `index.ts` 仅聚合单组件，允许                      |
| 多入口机制 / 编排 | **subpath-only**                                                                              | `@walnut/request`、`@walnut/http`、`@walnut/client`               | 没有聚合 API；层级语义就是入口名；root 会制造「上帝模块」                         |
| 工具链配置 / 脚本 | 按工具消费方式                                                                                | 见下表                                                            | `extends` / 默认导出 / bin 是入口；不是业务加载面                                 |
| apps              | 不对外暴露 `exports`，不建 barrel                                                             | admin / desktop / docs / e2e / miniapp / mobile-app / server      | 不被 workspace 包 import；入口由框架与构建器决定                                  |

**必须 subpath 的三类**：① 有 Vue / CSS / 顶层副作用的 UI 包；② 没有聚合 API 的多入口机制包（`request` / `http` / `client`）；③ 由工具按名字选取的预设（`eslint-config` / `tsconfig` / `scripts`）。其余包**允许 root barrel**，但必须同时满足：ESM、`sideEffects` 准确、入口为选择性具名 re-export、根入口不塞平台专属实现、子路径仍可单独导入。

## 全 workspace 入口审计

语句数为 `root / subpath` 导入语句（AST 口径；`0 / 0` 表示经 `extends` 字符串或 bin 消费，不走 import）。

| 包                            | exports / 入口                                                    | sideEffects             | root / subpath | 判定                                   |
| ----------------------------- | ----------------------------------------------------------------- | ----------------------- | -------------- | -------------------------------------- |
| `@walnut/api-types`           | root-only（generated）                                            | false                   | 123 / 0        | root-only，不拆                        |
| `@walnut/types`               | root + `./*`（`.d.ts`）                                           | false                   | 1 / 40         | 纯类型，允许 root                      |
| `@walnut/contract`            | root + `./*`（source-first）                                      | false                   | 811 / 369      | root 默认 + 显式独立子路径             |
| `@walnut/utils`               | root + `./*`（source-first）                                      | false                   | 5 / 89         | root 默认 + 显式独立子路径             |
| `@walnut/error-presentation`  | root + `./*`（无 source）                                         | false                   | 33 / 0         | root 默认 + 显式独立子路径；见已知例外 |
| `@walnut/request`             | `./*`                                                             | false                   | 0 / 119        | subpath-only                           |
| `@walnut/http`                | `./*`                                                             | false                   | 0 / 24         | subpath-only                           |
| `@walnut/client`              | `./*`、`./types/*`                                                | false                   | 0 / 162        | subpath-only                           |
| `@walnut/hoc`                 | 具名 + `./*`                                                      | 数组（css）             | 0 / 39         | subpath-only（副作用）                 |
| `@walnut/ui`                  | `./*`                                                             | 数组（vue / css）       | 0 / 96         | subpath-only（副作用）                 |
| `@walnut/ui-composite`        | `./*`                                                             | 数组（vue / css）       | 0 / 66         | subpath-only（副作用）                 |
| `@walnut/ui-motion`           | `./*`                                                             | 数组（vue / css）       | 0 / 14         | subpath-only（副作用）                 |
| `@walnut/ui-plugin`           | `./*`                                                             | 数组（on-demand / css） | 0 / 16         | subpath-only（副作用）                 |
| `@walnut/sign-sdk`            | root + `./protocol`、`./response`                                 | false                   | 2 / 48         | 允许 root；root 仅自测消费             |
| `@walnut/crypto-sdk`          | root + `./p256`、`./p256-purejs`、`./rsa-purejs`                  | false                   | 70 / 42        | 允许 root + 平台子路径                 |
| `@walnut/auth-sdk`            | root + `./ports`、`./singleflight`、`./step-up`、`./session-port` | false                   | 17 / 8         | 允许 root + 端口子路径                 |
| `@walnut/session-key-sdk`     | root + `./errors`                                                 | false                   | 36 / 2         | 允许 root                              |
| `@walnut/device-identity-sdk` | root + `./id`、`./key`、`./pop`、`./handshake`、`./errors`        | false                   | 20 / 1         | 允许 root                              |
| `@walnut/storage-sdk`         | root-only                                                         | false                   | 21 / 0         | 允许 root                              |
| `@walnut/vitest-config`       | root-only（默认导出）                                             | —                       | 33 / 0         | root-only（工具配置）                  |
| `@walnut/vite-config`         | root + `./utils`                                                  | —                       | 2 / 2          | root + 工具子路径                      |
| `@walnut/commitlint-config`   | root-only                                                         | —                       | 0 / 0          | root-only（`extends` 字符串）          |
| `@walnut/eslint-config`       | `./base`、`./vue`、`./nest`、`./workspace-specifiers`             | —                       | 0 / 14         | 具名子路径预设                         |
| `@walnut/tsconfig`            | `./base.json`、`./ts.json`、`./vue.json`                          | —                       | 0 / 0          | 具名 JSON 预设                         |
| `@walnut/scripts`             | `./lib/*` + bin                                                   | —                       | 0 / 59         | subpath-only                           |
| `@walnut/release`             | 无 `exports`（bin）                                               | —                       | 0 / 0          | 仅 bin                                 |

**apps**：均无 `exports` 字段，也不被任何 workspace 包 import。入口由各自构建器决定：admin 是 `index.html` → `src/main.ts`；server 是 Nest 组合根（`dist/apps/api/src/main.js`，另有 worker / cli）；desktop 的 `main` 指向 electron-vite 产物；miniapp 入口是 `src/app.vue`；mobile-app 入口是 `src/main.ts`；docs / e2e 是工具入口。app 内不建 barrel（承接 ADR-0013）。

**已知例外**：`@walnut/error-presentation` 的根入口含 `export * from './vocabulary'`，与「包入口不用 `export *`」的规则不一致；建议改为具名 re-export（独立小改动，见 lint 建议）。

## `@walnut/api-types`：纯类型，保持根入口

- **消费方（全部 type-only）**：`@walnut/admin` 102 条、`@walnut/e2e` 7 条、`@walnut/miniapp` 6 条、`@walnut/mobile-app` 6 条、`@walnut/client` 2 条；共 123 条语句 / 122 文件 / 84 个符号。`@walnut/server` 与 `@walnut/desktop` 不直接 import（desktop 承载 admin 构建）。三条「Web / 手机 / 小程序」消费面均直接成立：admin（Web）、mobile-app（手机）、miniapp（小程序）。
- **纯类型是实证**：`src` 内 0 个值导出（`schema.d.ts` 与 `index.ts` 均无 `const / function / class / enum`）；123 条静态引用 = 122 条 `import type` + 1 条 `export type`，全部 type-only。消费方 tsconfig 启用 `verbatimModuleSyntax`，非 type-only 的写法过不了类型检查。
- **不拆的理由**：schema 是 931 KB 的单个生成文件；全部 `components['schemas'][…]` 别名都从同一份 `components` / `paths` 派生，拆子路径仍引用同一 schema。运行时成本恒为 0，拆开只多出多入口维护与生成物同步。**结论：root-only 是正确形态，不是「为了省事」。**
- **约束**：只准 `import type`；新别名继续在 `src/index.ts` 生成 / 维护；`openapi:generate` 后不得手改 `schema.d.ts`。

## `@walnut/contract`：迁移成本实测与建议

**当前不迁移**——保留 `"."` barrel 与 `./*` 子路径的混合形态。依据（as-of `60940396d`）：

| 维度               | 实测                                                                                                                                                | 判断                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| root import        | 811 条 / 678 文件；14 个 workspace 包（含 docs；不含 docs 为 13）                                                                                   | 根消费面真实存在，占全部 1180 条 contract import 的 68.7%     |
| 全部 contract 消费 | 18 个包（含 `@walnut/e2e` 的 1 处 `require` 与 `@walnut/docs` 的 1 处）；不含 docs 为 17 个                                                         | 与 README「17 个包」口径的差别仅在 e2e / docs 取舍            |
| 子路径             | 369 条 / 288 文件；root+subpath 并集 897 文件                                                                                                       | 子路径已可用，混合形态已在运行                                |
| 测试 / 生产        | root：测试 260 条 / 243 文件，生产 551 条 / 435 文件；Vue SFC 内 47 条                                                                              | 迁移会同时改 243 个测试文件                                   |
| 自动 codemod       | 550 条单模块直改 + 259 条拆成多模块 + 2 条非静态（admin 测试动态 `import()`、e2e `require`）；另 1 处 e2e `typeof import()` 类型查询未计入 811      | 676 / 678 文件可全自动；**2 个文件 / 3 处手工**（含类型查询） |
| 合并与增量         | 99 个文件的 2 条 root import 落到同一子模块（110 个重复目标），需合并；生成语句 1197 条（+386，+47.6%）                                             | codemod 需要 per-file 合并 + `oxfmt` 重排 import              |
| 运行时（Node ESM） | root 36 模块 / 子路径 1–2；现有 `apps/server/dist` 已发出 188 条 root import（源码 482 条，类型被 SWC 擦除）vs 75 条子路径                          | 单条 import 首次加载面差异真实；但见下一行                    |
| 进程级加载         | server 的 root+subpath 覆盖 36 个源模块（33 运行时 + 3 type-only）；根 barrel 加载 35 个非 index 模块，只比 server 自身用量多 `device`、`dict` 2 个 | 常驻加载面几乎不变，主要是 import 入口时延                    |
| Vite 生产产物      | root 与 subpath 同模块数、同字节量级（4 组对照，见上）                                                                                              | 无 bundle 收益                                                |
| 类型图             | 39 个主题模块被 root+subpath 全部触及（并集 39/39）；barrel 13 KB / 40 条 re-export                                                                 | program 级类型图不变；每文件少解析一个 barrel                 |
| 安全性             | 同仓第一方；`./*` 仍暴露全部模块                                                                                                                    | 无安全收益                                                    |

**结论**：收益集中在「Node 单条 import 的首次加载时延 + dev 模块请求数 + import 来源可读性」，成本是 678 个文件、+386 条语句与一次全仓回归；在 server 常驻加载面几乎不变、Vite 产物不变、安全边界不变的前提下，**现在不划算**。触发迁移的条件（任一成立再评估）：根 barrel 的加载被实测为 server / miniapp 启动瓶颈；contract 要拆包或对外发布；需要机械阻断某类模块跨端引用；根入口出现无法保证可摇性的副作用。

**若迁移（手册）**：

1. 从 `src/index.ts` 的 `export … from` 建立「符号 → 模块」映射（385 个符号 / 40 条 re-export / 39 个主题模块，无未解析符号）。
2. 用 AST codemod 分类执行：单模块原地改 specifier；多模块按模块拆并**按文件合并**（99 个文件有重复目标）；保留 alias、`import type`、`export … from`；让 `oxfmt` 重排。
3. 手改 2 个文件的 3 处非静态引用（admin 测试动态 `import()`、e2e 的 `require` 与 `typeof import()` 类型查询）；核对 `apps/docs` 的 1 处代码样例。
4. 删 `exports["."]`、`src/index.ts` 与 `tsdown` 的 `index` entry；同步删除 `packages/platform-any/contract/scripts/build-barrel.ts` 的 CJS 聚合与 `entries.drift.test.ts` / `dist-exports.test.ts` 的根入口断言。
5. 跑 `types:check`、全仓相关单测、`build`、`lint:exports`、`lint:docs-refs`；对残留 root import 加 `no-restricted-imports` 精确禁令。
6. 估算：codemod 与合并 1–2 小时，手工 / 评审 / 回归另计，整体约 0.5–1 人日。

**影子改写验证**（写入 gitignored artifacts 的 `codemod-shadow/`，未落源码）：对 678 个文件套用 codemod 结果（含 99 个文件的重复目标合并），TS 语法解析 0 错；剩余根 specifier 3 处 = 上述手工项（e2e 另有 1 处注释提及）。**仅是语法验证**，不代表 `types:check` / 单测 / build 已通过。

## 反例

- **给 `@walnut/ui` 补一个 root barrel**：Vue / CSS 副作用不可摇，还会让任意页面在 dev 下沿 barrel 请求全部组件；应继续 `@walnut/ui/components/...`。
- **给 `@walnut/request` 加 root barrel**：它的语义就是按层拆开的子路径（`./axios`、`./refresh-policy` 等），没有聚合 API；root 只会把分层藏起来。
- **把 `@walnut/api-types` 拆成按领域子路径**：没有运行时收益，所有别名仍依赖同一份 `components` schema，只会增加生成物入口。
- **把 subpath-only 当安全措施**：`exports` 的 `./*` 仍可导入任意模块，且代码与调用方同处一个可信边界；安全靠鉴权 / 授权 / 校验 / 签名。
- **入口写 `export *`**：隐藏公开面、与 knip 的「谁在用」分析打架、重名时静默丢导出；包入口一律具名 re-export。

## lint 与门禁

**已有（继续依赖）**：

- `pnpm walnut lint:exports`：`exports` 目标存在、`types` 排在 JS 条件前、与 `main` 一致。
- `workspace-specifiers` 的 `no-restricted-imports`：禁止 `@walnut/**/src|dist` 深路径与相对逃逸进 `packages/`，子路径必须走 `exports`。
- `verbatimModuleSyntax`：类型包（`api-types` / `types`）的消费必须是 `import type`。
- `entries.drift.test.ts` 与 `dist-exports.test.ts`：contract 的 `exports['./*']`、tsdown entry、barrel 三处一致；CJS / ESM 键集一致。

**建议（未实现，按需启用）**：

1. **修 `export *` 例外**：`@walnut/error-presentation` 的 `export * from './vocabulary'` 改为具名 re-export；若要防回归，可在包入口用 `no-restricted-syntax` 禁 `ExportAllDeclaration`。
2. **contract 迁移后才加的禁令**：删掉 `exports["."]` 后任何 root import 会直接解析失败；再加 `no-restricted-imports` 精确禁止 `@walnut/contract`（保留 `@walnut/contract/*`）。`apps/server` 的 nest 层配置需把 pattern spread 进既有 `WORKSPACE_SPECIFIER_PATTERNS` 机制。
3. **root import 棘轮不是规范**：规范不按新旧选择入口。若未来包维护者决定把某些模块升级为独立公开入口，须先改 `exports` / README 里的公开契约并另立迁移决定；届时可用「root import 只降不升预算」分批迁移，而不是要求所有新代码一律走子路径。
4. **api-types 轻检查**：AST 统计非 `import type` 的 `@walnut/api-types` 语句必须为 0（当前 0 / 123）；与 `verbatimModuleSyntax` 互为兜底。
5. **新包准入**：新增 workspace 包时先选入口策略并写进包 README；没有聚合 API 就不加 root；加 root 必须满足上面的可摇性前提。

## 口径

- 数据快照 **as-of commit `60940396d`**（`feat/followups-verification-ops`）；原始数据与可复跑脚本在 gitignored 的 `verification-artifacts/` 包入口报告目录。
- 扫描 `git ls-files` 的全部代码文件（`.ts/.tsx/.vue/.js/.mjs/.cjs`）；用 TypeScript AST 识别 `import` / `export … from` / 动态 `import()` / `require` / `vi.mock` 等；语句数按 import 声明计（一条多符号仍算 1 条）；`import type` 与 `type` specifier 计入 type-only；测试、配置与脚本计入，`.md` 与 `pnpm-lock.yaml` 不计。
- 811 条按 import / export 声明计；e2e 的 `typeof import('@walnut/contract')` 类型查询（1 处）另计，不在这 811 内，迁移时属手工项。
- 入口形态取自各包 `package.json` 的 `exports`、`sideEffects`、`main` / `module` / `types` 与 `walnut` 元数据；apps 与非 app 双方都覆盖（`apps/*`、`packages/**`、`tooling/*`）。
- 数字会随 import 变化，仅作决策快照；要复跑以判据为准：`root` 消费站点数、`sideEffects` 真实性、`export *` 数、`exports` 形态。
