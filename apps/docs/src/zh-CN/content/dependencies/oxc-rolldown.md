---
docType: reference
owner: monorepo
---

# Oxc 与 Rolldown 工具链

> **定位**：全仓 Oxc / Rolldown 的使用地图与版本联动规则。版本真相仍以 `pnpm-workspace.yaml` 与 `pnpm-lock.yaml` 为准；本页的「当前快照」只用于解释耦合与残余副本，下一次升级时同步更新。
>
> **快照口径**：基于 `origin/main` 的 `170c1262b`（完整验收读数见 [升级报告](/content/reports/oxc-rolldown-upgrade-2026-12-24)）；维护方法是 [依赖升级与验证](./upgrade)，下一次升级时同步更新本页。
>
> **角色更新**：本页版本快照仍对应上述升级批；Oxlint 的类型感知与 typeCheck 分工按 [ADR 0031](/content/adr/0031-rust-toolchain-migration) 与当前根 `oxlint.config.ts` 更新（Oxlint 启用了 `options.typeAware`，`typeCheck` 只在 `apps/server` 的 `types:check` 打开；类型感知 / typeCheck 使用 `tsrs-lint` 后端）。

## 工具链地图

| 直接入口               | 在哪消费                                                                                                                     | 它带进来的核心                                                                                                                          | 同批/同版规则                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `oxlint`               | 根 `devDependencies`；`pnpm walnut lint:oxlint` 直接根跑；`@walnut/eslint-config` 经 `eslint-plugin-oxlint` 读取同一配置去重 | Oxc linter：`correctness` 兜底 + 根级 / `apps/server` 类型感知规则；`apps/server` 的 `types:check` 合跑 `typeCheck`（`tsrs-lint` 后端） | 与 `eslint-plugin-oxlint` **同版**；规则以根 `oxlint.config.ts` 为唯一真源（ADR 0031）         |
| `eslint-plugin-oxlint` | `@walnut/eslint-config`                                                                                                      | oxlint → ESLint 的规则去重段                                                                                                            | 与 `oxlint` 同版                                                                               |
| `oxfmt`                | 根 `devDependencies`；pre-commit 的 lint-staged 与 `format:check`                                                            | Oxc formatter（唯一格式真源）                                                                                                           | 独立精确锁；配置 key 跨版本可能改名，升级时逐 key 核对 `.oxfmtrc.json`                         |
| `vite`                 | admin / desktop / miniapp / mobile-app / `@walnut/vite-config` / Vitest                                                      | Vite 8 的 Rolldown 打包器 + Oxc transform / minify                                                                                      | Vite 的版本决定它声明的 Rolldown 范围；不要直接写另一份 Rolldown                               |
| `tsdown`               | `@walnut/contract`、`@walnut/utils` 与 SDK 构建                                                                              | Rolldown + `rolldown-plugin-dts`                                                                                                        | 与 Vite 一起升到同一个 Rolldown 范围，避免共享包与前端构建分叉                                 |
| `tsrs`                 | 非 Vue TS 包的 `types:check` 与根 `types:check:root`；Oxlint 的 `tsrs-lint` 后端（类型感知 / typeCheck）                     | Rust 版 TypeScript 诊断 CLI（`tsc` 的 Rust 移植；自带编译器，不读 `typescript` 包）                                                     | 独立精确锁，当前快照仍为 `7.1.0`（registry 无更新）；与 TNB / `typescript` 包面分工见 ADR 0031 |

`rolldown` 本身不在 catalog：没有任何 workspace 包直接 import 它，它是 Vite 与 tsdown 的传递依赖。因此「升级 Rolldown」的直接控制面是**升级声明它的入口包**（Vite、tsdown），而不是单写一行 `rolldown`。

> **类型检查分工**：`pnpm types:check` 中，Vue 包走 `vue-tsc`；`apps/server` 走 `oxlint --type-check --quiet`（与类型感知 lint 同一次 tsrs 分析）；其余 TS 包走 `tsrs --noEmit --pretty`。根 `oxlint.config.ts` 的 `options.typeCheck` 为 `false`，`pnpm walnut lint:oxlint` 不能替代全仓类型检查（ADR 0031 Decision 2.1）。

## 当前版本快照

| 包                     | 升级前    | 升级后    | 说明                                                                     |
| ---------------------- | --------- | --------- | ------------------------------------------------------------------------ |
| `oxlint`               | `1.98.0`  | `1.99.0`  | Oxc linter；性能优化与 correctness 修复                                  |
| `eslint-plugin-oxlint` | `1.98.0`  | `1.99.0`  | 与 oxlint 锁步                                                           |
| `oxfmt`                | `0.83.0`  | `0.84.0`  | 唯一的 breaking 是原生格式化 `.svelte`；本仓没有 `.svelte` 源文件        |
| `vite`                 | `8.4.4`   | `8.4.6`   | 依赖范围从 `rolldown ~1.5.0` 抬到 `~1.6.0`；8.4.5 + 8.4.6 的修复一起带上 |
| `tsdown`               | `0.23.11` | `0.23.12` | 依赖范围变为 `rolldown ~1.6.0`，与 Vite 对齐                             |

这次不是「Oxc / Rolldown major 大版本」：npm 上的最新稳定版是 oxlint `1.99.0`、oxfmt `0.84.0`、Rolldown `1.6.0`，都仍是 1.x / 0.x 的同一条线（oxfmt 0.x 本就每次都要按可能 breaking 处理）。Rolldown 1.6.0 是一次**功能与内存优化为主的 minor**，上游基准的自报是构建耗时基本持平、峰值内存低 9%–27%；它还有一条影响 CJS / IIFE / UMD 输出的 breaking：入口若有 `export * from '<external>'`，现在会真实导出这些名字，并可能要求从 `.default` 读默认导出（[release note](https://github.com/rolldown/rolldown/releases/tag/v1.6.0)）。

上游资料：[oxlint v1.99.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.99.0)｜[oxfmt v0.84.0](https://github.com/oxc-project/oxc/releases/tag/oxfmt_v0.84.0)｜[Rolldown v1.6.0](https://github.com/rolldown/rolldown/releases/tag/v1.6.0)｜[Vite v8.4.6](https://github.com/vitejs/vite/releases/tag/v8.4.6)。

## 仍由上游钉住的 Rolldown 副本

`pnpm why rolldown -r` 在快照时给出三条版本线；本批只把可控制的 Vite / tsdown 链升到 `1.6.0`，不强行 override 上游的精确钉版：

| 版本     | 谁带进来（快照）                                               | 处置                                                                                                                                   |
| -------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `1.6.0`  | `vite@8.4.6`、`tsdown@0.23.12`                                 | 本批升级；admin / desktop / miniapp / mobile-app 的 Vite 与共享包 tsdown 使用这一份                                                    |
| `1.3.4`  | `weapp-vite@7.14.0`；部分 `@unocss/*` 的 peer 语境随之落在这里 | 上游精确钉版。registry 最新 `weapp-vite@7.16.0` 在快照时钉 `rolldown@1.5.1`（其 Vite 为 `8.4.5`），仍不是 1.6.0，不能靠改 catalog 消掉 |
| `1.2.19` | `electron-vite@6.0.0`（`rolldown ~1.2.10`）                    | registry 最新就是 6.0.0；跨多个 major 硬 override 需单独验证内部 API 兼容，不在本批                                                    |

这是「全仓」升级的真实边界：**直接控制面全部升级并验证**，上游未兼容的传递副本保留并登记，而不是把 `rolldown` 全局 override 成 1.6.0 后把未知风险藏进锁文件。等 `electron-vite` / `weapp-vite` 跟上，再从 `pnpm why rolldown -r` 的残余项收敛。

## 性能与验证

本仓的实测（交错 A/B、同一台 Windows 机、同配置）与完整验证记录见 [Oxc 与 Rolldown 全仓升级验证报告](/content/reports/oxc-rolldown-upgrade-2026-12-24)。一句话结论：

- **Oxc 的 lint / format 明显更快**：oxlint 中位约 `410 → 260 ms`，oxfmt `--check` 约 `664 → 430 ms`（各 7 轮）。
- **Rolldown 核心构建耗时基本持平**（去掉 checker / compression 的 Vite 包体构建：`10.27 → 10.18 s` 中位），峰值内存约低 `6%`（`1.51 → 1.42 GB`）；但默认 admin 构建（仅去掉 checker、保留 compression）比基线慢约 `2.3 s`，增量落在 `vite-plugin-compression` 的 `generateBundle` 阶段，**不能宣称是全面提速**。
- 上游的 9%–27% 是上游硬件与项目的结果，不能直接当作本仓收益；本仓收益以本地数据为准。

## 升级时按这个顺序

1. 看上游 release notes（链接见上方「当前版本快照」后）里本仓真正消费的部分（lint/format 规则、Vite 配置、Rolldown 输出语义），不照抄 changelog 全表。
2. 改 `pnpm-workspace.yaml` 的 `catalog:`：`oxlint` + `eslint-plugin-oxlint` 一起；`oxfmt` 单独核配置；`vite` + `tsdown` 一起确认它们声明的 Rolldown 范围。
3. `pnpm install` 后先看 `pnpm why rolldown -r` 与 `pnpm why oxlint -r`，确认升级真的落到解析树，残余副本有解释。
4. 按 [依赖升级与验证](./upgrade) 跑全链路；重点补 `vite-plugin-checker` 之外的 Rolldown 纯构建对照（checker 的 ESLint / vue-tsc 耗时会把小差异放大几十秒）。
5. 性能有收益或取舍就回写本页快照与报告；不要把上游数字写成自己的结论。
