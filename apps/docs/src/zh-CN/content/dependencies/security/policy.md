---
docType: reference
owner: monorepo
---

# 依赖安全规则：三档处置、账本与门禁

> **这一页回答什么**：依赖漏洞从发现到处置的判据、账本与门禁不变量。
> **读者**：要判一条告警、改例外登记或门禁规则的人。
> **权威边界**：代码与仓库文件是最终事实，本页写判据与不变量；步骤见 [操作手册](./runbook)，命令行见 [工具与命令参考](./commands)。

## 核心主线：本地可跑，不依赖 GitHub

主线只有一条：`pnpm audit` 全量命中，先扣除 `dependency-exceptions.yaml` 例外登记覆盖的 GHSA，再与审计快照 `audit-baseline.json` 做子集比较，由 `pnpm walnut audit:check` 执行。

- **新增必红**：待处理集合里出现快照外的 `(GHSA, 包)`，G1 失败。
- **存量只减不增**：快照条目只允许减少；`audit:check` 提示已无命中的条目时，删除它们就是清账。
- **独立源不替代主线**：`osv-scanner` 是另一数据源，负责跨源核对与到期复红，没有快照棘轮。
- **GitHub 只做可选适配**：Dependabot、dependency-review、Renovate 等见 [可选适配器：GitHub](./github-adapters)；关闭它们不改变上面两条。

## 账本、投影与视图

| 名称        | 位置                                         | 记什么 / 怎么维护                                                                                  |
| ----------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 例外登记    | 根目录 `dependency-exceptions.yaml`          | 已判**不可达**的 GHSA；分组带 `criteria`、`packages`、`owner`、`review-by`、`reason`、`advisories` |
| 审计快照    | `tooling/scripts/src/ci/audit-baseline.json` | 真实可达但暂未修的存量；每条带 reason 指针；只由 `audit:baseline` 更新                             |
| 版本声明    | 根目录 `pnpm-workspace.yaml`                 | catalog、overrides、`allowBuilds`、`minimumReleaseAge` 等；版本与配置的真源                        |
| OSV 投影    | 根目录 `osv-scanner.toml`                    | 由 `pnpm walnut security:sync` 从例外登记 + 快照生成；**投影不是真源，不要手改**                   |
| GitHub 看板 | Dependabot alerts                            | 可选视图；不认 pnpm 侧账本；对账只比 `(包, GHSA)` 集合，不比总数                                   |

`osv-scanner.toml` 由 `security:sync` 生成；GitHub auto-triage 规则文本是可选适配投影，由 `security:reconcile --emit-triage-rule` 单独生成，不属于核心账本。`dependency-exceptions.yaml` 与 `audit-baseline.json` 的变更都要先按判据复核，再重新生成投影。

账本与投影分工互补：例外登记让不可达项不进入快照比较；快照兜住真实可达的存量；独立探测源与可选适配器负责跨源核对和提醒。只改其中一层，其他层就会漂。

## 三档处置判据

### 档一 · 升级

semver 兼容范围内有补丁时首选。改 catalog 或直接依赖声明，并跑 `pnpm install` 让锁文件解析到新版本；只改声明不更新锁会在 frozen install 与 lockstep 门禁变红。常规操作入口是 `pnpm walnut deps upgrade <pkg>@<exact>`。

### 档二 · override 钉版

适用：消费者范围允许补丁，但锁文件仍解析到修复前版本；或需要跨 consumer 统一同一份副本。写在 `pnpm-workspace.yaml` 的 `overrides:`，**每条四件套缺一不可**：

- ① 链路上下文：谁拉的、哪条边、运行时还是构建期；
- ② GHSA 引用：命中的 advisory 与 patched 范围；
- ③ 钉版理由：为什么是这个版本、为什么不跨 major；
- ④ 验收标准：跑什么能证明没坏。

约束：

- **跨 major 的钉版必须真实构建验证**：编译通过不等于调用面没变；列出实际跑过的构建 / 测试 / 页面回归。
- **只钉命中的消费者副本**时用 selective override（`'glob@13.0.6': '14.0.7'` 形态）；不要用一个全局键改掉其他 major 线。
- **精确版本**优先，不用范围；安全补丁不宜钉成 `>=`。
- 钉版是临时脚手架：上游升级后要复核消费者声明范围，能解除就解除。

### 档三 · 例外登记

只允许满足下列判据之一、且确属不可达的条目录入 `dependency-exceptions.yaml`；每个分组用 `criteria` 写明（允许 `docs-only` / `build-only` / `not-loaded`，可多选）：

1. **仅 docs 站**：只在文档站构建 / 预览时可达，不随 admin / server 产物出包；
2. **仅构建期工具链**：只在构建期执行，不进 dist、不进运行时；
3. **装了不加载**：服务端装了但运行期不加载（未使用 adapter、bin-only 依赖等）。

**真实可达且暂不能处置的项不许进例外登记**：由 `pnpm walnut audit:baseline --reason` 写入 `audit-baseline.json` 快照并经 review，保留在 `pnpm audit` 输出中；不要另抄一份残余清单。例外分组的 `reason` 要写链路 / 判据 / 复评触发；`review-by` 与季度复核对齐。复核时先删已无命中的条目，再跑 `security:sync`。

反例：为了消警直接 ignore、把整条工具链塞进 ignore、reason 只写 `accepted` 而不写指针。三者都会让下一位处理者无法判断为什么可以留下。

## 优先级与判定因子

内部目标（单维护者按「下一次可安排修复」理解，不是对外承诺）：

| 优先级 | 判定（先完成判定流程）                                           | 目标时效           |
| ------ | ---------------------------------------------------------------- | ------------------ |
| **P0** | critical 且运行期可达；或 CVE 在 CISA KEV 且可达                 | 立即（当天）       |
| **P1** | high 且运行期可达；或 critical 仅构建 / 开发期但处于 CI / 发布链 | 24–72 小时         |
| **P2** | moderate 运行期可达；或 high 仅构建 / dev 且不触达产物           | 7–14 天            |
| **P3** | low、仅 docs 站、或已登记接受项                                  | 维护窗口或季度复核 |

| 因子       | 用法                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------- |
| 可达性     | 运行期 > 构建期 > dev > docs / 不加载；沿锁文件链路人工判定（`pnpm -C <importer> why <pkg>`） |
| EPSS       | GitHub alert 自带；只作排序 / 优先级信号，**不作豁免依据**                                    |
| KEV        | CISA 已知被利用漏洞目录，人工核对 CVE；在列且可达时至少 P1                                    |
| 修复版本   | `first_patched_version` 为空时走换包 / 升父包 / 残余三选一                                    |
| 依赖 scope | 区分 runtime / dev；用 `pnpm audit --prod` 对照                                               |
| 暴露面     | admin / server 对外运行时 > desktop 安装包 > docs 站 > 构建机                                 |

说明：已登记接受项与快照残余不走 SLA 计时，分别按 `review-by` 与 OSV 投影的 `effectiveUntil`、以及季度复核节律处理；新告警先判可达性与三档，SLA 只用于排序，不是绕过判据的捷径。

## 门禁与探测源分层

核心防线（本地可执行）：

| 闸                                          | 做什么                                                                                                                                                | 什么时候红 / 怎么读                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **G1** `pnpm walnut audit:check`            | `pnpm audit` 全量命中扣除例外登记后，与 `audit-baseline.json` 比较                                                                                    | 出现快照外的 `(GHSA, 包)` 即红；快照缺失是前置条件未满足（退出码 2）；已无命中的快照条目会提示删除   |
| **OSV** `pnpm walnut osv:scan`              | `osv-scanner` 按 `osv-scanner.toml` 投影扫描根锁，独立数据源                                                                                          | 命中投影外漏洞或投影条目过了 `effectiveUntil` 复红；本地缺工具 SKIP（退出码 3）；CI 侧缺工具视为失败 |
| **`deps:policy`** `pnpm walnut deps:policy` | 供应链配置静态护栏：`strictDepBuilds`、`minimumReleaseAge`、`trustPolicy`、`blockExoticSubdeps`、精确的 `allowBuilds` / `minimumReleaseAgeExclude` 等 | 任一不变量退化即红；与 `deps verify` 一起作为新增 / 升级依赖的本地验收                               |

`deps:policy` 的静态规则与配置字段含义由 [pnpm-workspace.yaml 配置详解](/content/monorepo/pnpm-workspace-config) 维护；本页不复制字段清单。

**GitHub 侧是可选第二层**：dependency-review（PR 增量信号）、Renovate（PR 自动化）、Dependabot alerts / auto-triage（看板与提示）、分支保护、在线对账都在 [可选适配器：GitHub](./github-adapters) 页。它们可以全部禁用；此时 G1 仍能独立拦住新增欠账，OSV 仍能独立复核。**任何 GitHub 侧 dismissal、auto-triage 或 PR 合并，都不能改账本或绕过 G1。**

## 复核与防退化

- `minimumReleaseAge` 的冷却期由 `deps:policy` 按仓库下限校验；不得为绕过等待调低。`minimumReleaseAgeExclude` 只允许带理由的精确版本，成熟后移除；不得用名称通配或范围。
- `allowBuilds` 默认拒绝；每条显式写 `true` / `false`；需要放行时必须精确到已核验的版本并写理由；不为装包放开全局构建脚本。
- 例外登记与审计快照与季度复核同节拍：例外按 `review-by`，快照按 `audit:check` 的「已无命中」提示清理；续期前重新按判据复核，不为消红改日期。
- 改 `dependency-exceptions.yaml` 或 `audit-baseline.json` 后跑 `pnpm walnut security:sync` 重新生成 `osv-scanner.toml`；GitHub auto-triage 规则文本是可选适配投影，由 `security:reconcile --emit-triage-rule` 单独生成。两者都是生成物，漂移由锁步测试 / 对账暴露，到期复红是设计信号。
- `audit:baseline` 只记录「真实可达且经评审暂存」的存量；不得作为新增欠账的静音键，也不得自动加进 `deps` 流程。

## 判例与反模式

- **父包升级成功不等于洞被修掉**：看锁文件里真正解析到的副本，不看声明行。
- **跨 major 的 override** 必须验证实际调用面；只编译过不算验收。
- **最低可行版本**优先于最新版本；先看运行时形态（CJS / ESM）与修复范围。
- 安全补丁钉精确版本；范围写法可能把未来 major 拉进来。
- 运行期 XSS / 鉴权面优先于「尊重消费者声明范围」。
- 能只钉命中的消费者副本时，不用全局键误伤其他 major 线。
- **无补丁家族**：换包、升父包、等上游三选一；确实不可达才进例外，不许含糊 ignore。
- **Dependabot 与 `pnpm audit` 计数天然不同**：对账只比 `(包, GHSA)` 集合，不比总数。

## 相关

[依赖安全总览](./) ｜ [操作手册](./runbook) ｜ [工具与命令参考](./commands) ｜ [可选适配器：GitHub](./github-adapters)
