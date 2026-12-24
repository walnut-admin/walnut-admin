---
docType: guide
owner: monorepo
---

# 依赖：全仓的设计基座

> **定位**：Walnut Admin 文档站的「依赖」章节入口。依赖既是运行时能力，也是构建、检查、类型与测试这些门禁本身；这里统一解释它如何在全仓流动，以及变更时该按什么顺序做。
>
> **权威边界**：外部包的版本清单只认 `pnpm-workspace.yaml` 的 `catalog:` 段，解析结果只认 `pnpm-lock.yaml`。本页与各专题页不抄写会腐烂的条目数；具体版本快照见 [Oxc 与 Rolldown 工具链](./oxc-rolldown)。

## 为什么把依赖单独成章

依赖在这座仓库里不是「某个 app 的 package.json 里添几个包」，而是整个工程的地基：

- **一次改动，全仓生效**：`catalogMode: strict` 把版本集中在一处，root、tooling、apps、packages 通过 `"catalog:"` 共用同一个版本。只改一个包内的清单既过不了规范，也会造成同一能力多个副本。
- **它同时是门禁的执行者**：格式化由 Oxc / oxfmt 判断，快速 lint 由 Oxc / oxlint 判断，类型检查由 tsrs 与 TNB（tsgo 引擎）判断，打包由 Vite / Rolldown 与 tsdown 判断，测试由 Vitest 驱动。升级依赖就是换掉这些门禁的引擎版本，必须重新验证，而不能只看业务代码有没有报错。
- **工具链有耦合边**：`oxlint` 与 `eslint-plugin-oxlint` 必须同版；Vite、tsdown 各自钉住一个 Rolldown 范围；上游包还会钉住各自不同的 Rolldown 版本。只追某一个版本号会造成「声明升级了，实际没统一」的假象。
- **它需要持续迭代**：依赖每周都在动，升级判断、验证矩阵与性能口径必须留下可重复读的说明，否则每批都要重新凭记忆踩坑。这也是把原本散在 Monorepo 章节里的依赖治理内容提升为独立章节的原因。

## 全仓依赖的四个面

| 面           | 权威来源                                          | 规则入口                                                                                                                |
| ------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 声明与版本   | `pnpm-workspace.yaml` 的 `catalog:`               | [pnpm Catalog](/content/monorepo/pnpm-catalog)、[pnpm-workspace.yaml 配置详解](/content/monorepo/pnpm-workspace-config) |
| 解析与安装   | `pnpm-lock.yaml`                                  | `catalogMode: strict`、`hoist: false`、`pnpm install --frozen-lockfile`                                                 |
| 供应链与审计 | `dependency-exceptions.yaml`、lockfile 与策略配置 | [依赖安全](/content/dependencies/security/)、[Syncpack](/content/monorepo/syncpack)                                     |
| 工具链与升级 | `catalog:` 中直接控制的包 + 传递依赖              | [Oxc 与 Rolldown 工具链](./oxc-rolldown)、[依赖升级与验证](./upgrade)                                                   |

依赖一致性靠 `pnpm` 的 strict catalog、syncpack、lockfile 门禁与 `audit:check` 形成闭环；清理死依赖看 [Knip](/content/monorepo/knip)，脚本入口与 `catalog:` 的引用规则看 [package.json & Scripts](/content/monorepo/package-scripts)。

## 变更时守住的原则

1. **版本写 catalog，不写进各包**：外部依赖在 `pnpm-workspace.yaml` 精确锁版；workspace 内部引用用 `workspace:*`。升级优先改 catalog，让所有消费者一起动。
2. **不把「最新」当成「该升」**：先看上游 release notes、依赖范围与本地仓库是否真的消费了变化；不是 major 的发布也可能是 breaking，major 也可能与本仓无关。
3. **耦合包同批升级，跨不过去的范围不硬 override**：同批成组的依据见 [Oxc 与 Rolldown 工具链](./oxc-rolldown)。上游仍精确钉住较早版本时，记录残余副本，不为了版本号整齐去强行覆盖内部 API。
4. **供应链闸不绕过**：24 小时发布冷却期、`trustPolicy: no-downgrade`、`blockExoticSubdeps` 都是安装门禁。少数版本要用精确豁免时，必须写明原因和 `review-by`，满龄后复核删除。详见 [依赖安全](/content/dependencies/security/policy)。
5. **先验证，后写结论**：`pnpm prepush`、全量构建、文档构建/门禁与性能对比完成前，不把「升级完成」写成现状。工具链换的是构建和门禁本身，测试通过还不够，构建产物与消费者也要过一遍。

## 章节导航

| 你想做什么                                 | 去哪                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| 看这套工具链谁绑着谁、为什么这样升级       | [Oxc 与 Rolldown 工具链](./oxc-rolldown)                                |
| 从头做一次全仓依赖升级与性能验证           | [依赖升级与验证](./upgrade)                                             |
| 查 catalog 的规则和添加依赖的流程          | [pnpm Catalog](/content/monorepo/pnpm-catalog)                          |
| 查 pnpm 的版本解析、hoist 与安装期安全设置 | [pnpm-workspace.yaml 配置详解](/content/monorepo/pnpm-workspace-config) |
| 处理漏洞告警与例外登记                     | [依赖安全](/content/dependencies/security/)                             |
| 检查各包之间的版本一致性                   | [Syncpack](/content/monorepo/syncpack)                                  |
| 找没用到的依赖与 catalog 条目              | [Knip](/content/monorepo/knip)                                          |
| 查脚本与 `catalog:` 引用规范               | [package.json & Scripts](/content/monorepo/package-scripts)             |
| 了解版本意图如何进入发版                   | [发布 & 发版指南](/content/monorepo/release)                            |

> ADR 与行业调研里的版本号只代表各自写作时点，不回改、也不作为现行值（如 [ADR 0031](/content/adr/0031-rust-toolchain-migration)）。判断「现在是什么」看本章、catalog 与 lockfile。
