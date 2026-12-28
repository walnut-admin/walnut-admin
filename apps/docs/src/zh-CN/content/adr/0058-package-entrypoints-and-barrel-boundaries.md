# ADR-0058: 包入口与子路径边界——barrel 由消费面与可摇性决定

**Date:** 2026-12-22
**Status:** Accepted

## Context

用户问：API types 是给 Web / 手机 / 小程序消费的纯类型；contract 如果只分 subpath、不做根 index / re-export，收益（tree-shaking？）与安全性是否更好？需要一条规范回答「哪些包保留 root barrel 没问题、哪些必须子路径引用，避免整包拉入」，并核实 `@walnut/api-types` 实际被谁、以什么方式消费。

ADR-0013 已定下「桶是否有必要由有没有真实消费者决定；`export *` 永不用；应用代码不用桶」，但没有区分三件常被混在一起的事：**打包产物是否被摇掉**、**Node 运行时加载多少模块**、**类型图多大**；也没有讨论「子路径是否等于安全边界」。这批问题需要用实测数据回答，而不是用「库都该有 barrel」或「barrel 都会拖垮打包」的印象。

对全部 workspace 包入口、`exports`、`sideEffects` 与 import 面做了盘点（as-of commit `60940396d`；方法见 [包入口与子路径规范](../monorepo/package-entrypoints.md)）：

- **Tree-shaking**：`apps/admin` 同款 Vite 8.4.4（`conditions` 含 `source`）下，`@walnut/contract` 根入口只取 `AppRoutes` 产出 1142 B、仅含 `routes.ts`；走 `@walnut/contract/routes` 为 1141 B、同样只含 `routes.ts`。取 `ClientType`（6697 vs 6696 B，2 模块）、`WalnutAdminConstAppResponseCode`（10063 vs 10062 B，1 模块）、`DESKTOP_LOCAL_PORTS`（122 vs 121 B，1 模块）结论一致。根 barrel 在满足「静态 ESM + `sideEffects:false` + 选择性具名 re-export」时**不会**把整包打进生产产物。
- **Node 运行时**：`apps/server` 下 Node ESM 首 import `@walnut/contract` 加载 36 个 dist 模块（index + 35 个运行时模块，5 次中位数约 48 ms），子路径 `response-code` 只加载 1 个（约 8 ms）、`auth-policy` 2 个（约 12 ms）；CJS `require` 根入口加载 40 个（`packages/platform-any/contract/scripts/build-barrel.ts` 全量聚合）vs 子路径 1 个。**但** server 源码的 root + subpath 合计已触及 36 个 contract 源模块（33 个运行时 + 3 个 type-only），根 barrel 加载的 35 个非 index 模块中只有 `device`、`dict` 2 个是 server 自身不用的——进程级常驻加载面差 2 个模块。`apps/server/dist` 现存构建已发出 188 条 root import（源码 482 条，仅类型的被 SWC 擦除）与 75 条子路径 import。
- **类型图**：`import type` 零运行时；`@walnut/api-types` 的 123 条静态引用（122 条 import + 1 条 export，全部 type-only）/ 122 个文件，包内 0 个值导出。`schema.d.ts` 931 KB，86 个 `export type X =` 别名全部从同一份 `components` 派生。`@walnut/contract` 的 root + subpath 并集已覆盖 39/39 个主题模块，barrel 仅 13 KB / 40 条 re-export，program 级类型图不因 subpath-only 缩小。
- **消费面**：`@walnut/api-types` 由 `@walnut/admin`（102）、`@walnut/e2e`（7）、`@walnut/miniapp`（6）、`@walnut/mobile-app`（6）、`@walnut/client`（2）消费；`@walnut/server` / `@walnut/desktop` 不直接 import（desktop 承载 admin 构建）。Web、手机、小程序三面均直接成立。`@walnut/contract` 根入口 811 条 / 678 文件 / 14 个包（含 docs；不含 docs 为 13）；root + subpath 共 1180 条 / 897 文件 / 18 个包（不含 docs 为 17）；root 占 68.7%。
- **迁移实测**：contract 的 811 条 root import 中 550 条可单模块原地改、259 条需按模块拆分、2 条非静态（admin 测试动态 `import()`、e2e `require`）；另有 1 处 e2e 的 `typeof import('@walnut/contract')` 类型查询未计入 811，与 `require` 同文件。676/678 文件可全自动，99 个文件有重复目标需合并，生成语句数 1197（+386，+47.6%）；手工项为 2 个文件 / 3 处。全仓 `export … from` 与 `export *` 均已盘点；4099 个跟踪代码文件中 0 解析失败。影子改写 678 个文件（写入 gitignored artifacts，未落源码；含 99 文件合并）后 TS 语法解析 0 错、剩余根 specifier 3 处即手工项——仅语法验证，未做 types:check / 单测 / build。

## Decision

1. **barrel 的必要性沿用 ADR-0013 的「真实消费者」判据，并补上「可摇性」前提。** 根入口是便利层，不是加载边界：Node / CJS 下 root import 会求值整张静态图；Vite 生产下是否摇得掉取决于 ESM、`sideEffects` 准确性与是否静态具名 re-export。因此「保留 root barrel」必须同时满足：ESM；`sideEffects` 与真实副作用一致；入口只有静态具名 `export { … } from`（禁 `export *`）；根入口不塞平台专属或重依赖实现。满足者允许 root，不满足者只能 subpath-only。
2. **四类包，各自规则。**
   - **纯类型包（root-only）**：`@walnut/api-types` 保持唯一根入口，不拆子路径；`@walnut/types` 保留 root + 子路径。零运行时；必须 `import type`（消费方 `verbatimModuleSyntax` 已强制）。
   - **公共 SDK API（root barrel 允许 + 具名子路径）**：`@walnut/sign-sdk`、`@walnut/crypto-sdk`、`@walnut/auth-sdk`、`@walnut/storage-sdk`、`@walnut/session-key-sdk`、`@walnut/device-identity-sdk`。root 是公开 API；平台变体 / 端口 / 纯 JS 实现走子路径；root 不得混入平台专属实现。
   - **领域契约 / 纯函数（混合）**：`@walnut/contract`、`@walnut/utils`、`@walnut/error-presentation`。root 保留；新代码仅需 1–2 个模块、或要导入运行时值（尤其 Node / 小程序主包 / 热点路径）时优先子路径；类型与跨端通用值可继续 root。
   - **UI / 样式 / 多入口机制（subpath-only，禁 root barrel）**：`@walnut/ui`、`ui-composite`、`ui-motion`、`ui-plugin`、`hoc`（Vue / CSS 副作用）；`@walnut/request`、`@walnut/http`、`@walnut/client`（无聚合 API）；`@walnut/scripts`、`eslint-config`、`tsconfig`（按名选取的 lib / 预设 / JSON）。组件级 `index.ts`（聚合单组件）允许；它是组件入口，不是包 barrel。工具链单默认导出包（`vitest-config`、`vite-config`、`commitlint-config`）与 bin 包（`release`）按其工具约定保留 root 或仅 bin。
   - **apps**：不暴露 `exports`、不被 workspace 包 import、不建 barrel；入口由框架 / 构建器决定。
3. **`@walnut/api-types` 的「纯类型」是实证事实，根入口是正确形态。** 全部 123 条静态引用 = 122 条 `import type` + 1 条 `export type`，0 个值导出；5 个直接消费包覆盖 Web（admin）、手机（mobile-app）、小程序（miniapp）及 e2e / client。不拆：schema 为单文件，全部别名都从 `components` / `paths` 派生，拆子路径仍依赖同一 schema，运行时成本恒为 0。运行时「整包拉入」对类型包不成立；类型图则是整体 schema 固有，不因拆入口变小。保留约束：只准 type-only 消费、生成物不手改。
4. **`@walnut/contract` 当前不迁移到 subpath-only；保留 `"."` barrel + `./*` 子路径。** 收益仅限 Node 单条 import 的首次加载时延、dev 模块请求数与 import 来源可读性；Vite 生产产物不变、server 进程级常驻加载面仅差 2 个模块、类型图不变、无安全收益；成本是 678 个文件 / +386 条语句 / 全仓回归。触发再评估的条件：根 barrel 加载被实测证明影响 server / miniapp 启动或包体；contract 拆包或外发；需机械阻断模块依赖方向；根入口出现破坏可摇性的副作用。迁移步骤、codemod 计数与估算写入规范页；2 个文件的 3 处手工引用与 99 个合并文件是必做项。
5. **subpath-only 不是安全边界。** 本仓全 private、同仓第一方代码同进程；`exports` 管包名解析，`./*` 仍暴露全部模块，无法阻止第一方 import 或构建产物。安全边界是鉴权 / 授权 / 校验 / 签名 / 传输加密。子路径只是**依赖显式化与加载面工程**；若包外发，`exports` 才是对外契约的声明面（仍非安全边界）。
6. **入口不变量与门禁建议。** 继续依赖：`pnpm walnut lint:exports`（目标存在、`types` 在 JS 条件前）；`workspace-specifiers`（禁 `@walnut/**/src|dist` 深路径与相对逃逸）；`verbatimModuleSyntax`；contract 的 `entries.drift.test.ts` / `dist-exports.test.ts`。建议（未实施，按需启用）：把 `@walnut/error-presentation` 根入口唯一的 `export * from './vocabulary'` 改具名 re-export（与 ADR-0013 对齐）；contract 若迁移，删 `exports["."]` 并加精确 `no-restricted-imports`；将 contract root import 语句数（as-of 811）做成只降不升的棘轮预算；api-types 增加「非 `import type` 语句 = 0」的轻检查；新增 workspace 包时先选入口策略并写进 README。私有包可继续用 `./*` 通配；对外发布时必须显式枚举子路径。
7. **规范页是现行真源**：包分类、审计表、决策矩阵、反例、迁移手册、lint 建议与口径见 [包入口与子路径规范](../monorepo/package-entrypoints.md)；本 ADR 只记录决策本身。数据与可复跑脚本落在 gitignored 的 `verification-artifacts/` 包入口报告目录。

## Alternatives considered

- **立即把 `@walnut/contract` 改成 subpath-only，删 root barrel 与 `exports["."]`。** 否。实测 Vite 产物不变、server 常驻加载只差 2 个模块、类型图与安全边界不变；换来 678 个文件与 +386 条 import 的 diff 及全仓回归。收益不足，保留为有触发条件的后续选项。
- **全仓禁止 root barrel（所有包只留子路径）。** 否。纯类型包（`api-types`）与 SDK 公共 API 的根入口是真实消费面（`api-types` 122 文件、SDK root 数十条）；tree-shaking 前提满足时 root 没有生产产物的代价；一刀切只会制造 811 条 contract 加数十条 SDK 的机械改动。
- **把 `@walnut/api-types` 拆成按领域子路径。** 否。它是零运行时；schema 单文件、别名共享 `components`，拆入口不缩小类型图，只增加生成物与入口同步成本；且 123 条 type-only 静态引用已被 `verbatimModuleSyntax` 守住。
- **把 subpath-only 当安全措施。** 否。exports 通配与同进程第一方代码让「导入面」不构成隔离；真正可控的是 API 鉴权与边界校验。按安全收益论证迁移会误导成本判断。
- **SDK 也只允许子路径。** 否。root 是 SDK 的公开 API 面（`sign-sdk` / `crypto-sdk` / `auth-sdk` 等），导入量集中在 root；平台实现走子路径即可。若未来 root 混入 Node-only / 平台专属实现再收紧。
- **保持 ADR-0013 原文不动、不单独立规范。** 否。0013 的「真实消费者」判据仍成立，但无法回答 tree-shaking、Node 加载、类型图、安全边界四个不同问题，也没有给出「必须 subpath」的类别与迁移成本；本 ADR 承接 0013 并补齐这些判据。

## Consequences

- 后续新增包 / 新入口按四类规则选择；已有包入口不改动（`contract` 811 条 root import、SDK root 消费、`api-types` root-only 全部保留）。
- 入口规则按包类型确定：从 `@walnut/ui` 等 UI 包只能走子路径；`@walnut/request` / `http` / `client` 无 root；`contract` 的默认入口仍是 root，只有被声明为独立公开入口的模块才可走子路径（不存在“新代码优先子路径”的规则）；类型包必须 `import type`。
- `@walnut/api-types` 不拆分；「Web / 手机 / 小程序纯类型消费」的结论可复核（admin / miniapp / mobile-app 直接 import，123 条全 type-only）。
- `@walnut/contract` 迁移成本已量化（811 条 / 678 文件 / 14 个 root 消费包 / 550 单改 + 259 拆 + 2 非静态 / 99 合并 / +386 条）；当前不迁移，触发条件与迁移步骤可复用。
- 规范页与 contract README 交叉链接；ADR 索引 / 侧边栏由 Lead 登记（本 ADR 文件不直接改索引）。
- 已知存量偏差：`@walnut/error-presentation` 的 `export * from './vocabulary'` 待改具名；contract 根 CJS 入口是 `build-barrel.ts` 的全量聚合（`dist/index.cjs` 加载 40 模块），与 ESM 选择性 barrel 形态不同，属已知限制。lint 建议中除已有门禁外均未落地，启用前不应写成现状。
- 数据是 as-of `60940396d` 的快照，import 变动后以规范页的判据与可复跑脚本为准。

## Related

- [ADR-0013](0013-barrel-exports-policy.md) — Barrel export 策略（本 ADR 承接并补齐可摇性 / 加载面 / 类型图 / 安全边界判据）
- [ADR-0002](0002-dual-mode-consumption.md) — 双模式消费（`source` 条件与 dist）
- [ADR-0004](0004-direct-contract-consumption.md) — 直接消费 `@walnut/contract`
- [ADR-0035](0035-platform-any-purity-admission.md) — platform-any 纯度准入
- [ADR-0053](0053-client-sdk-four-packages-and-session-key-policies.md) — 客户端 SDK 四包与根入口公共面
- [ADR-0056](0056-device-identity-sdk.md) — 设备身份 SDK 入口
- [包入口与子路径规范](../monorepo/package-entrypoints.md) — 现行指南（决策矩阵 / 审计表 / 反例 / 迁移手册 / lint 建议）
- [`@walnut/contract` README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/contract/README.md) — 本包出口表与消费指引
