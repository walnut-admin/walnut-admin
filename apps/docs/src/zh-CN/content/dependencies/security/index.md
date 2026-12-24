---
docType: guide
owner: monorepo
---

# 依赖安全

> **这一页回答什么**：依赖安全治理从哪进、分几层、遇到具体任务去哪一页。
> **读者**：要新增 / 升级依赖、处置漏洞告警、查门禁与命令的人。
> **权威边界**：规则以 [规则：三档处置、账本与门禁](./policy) 为准，步骤以 [操作手册](./runbook) 为准，命令行以 [工具与命令参考](./commands) 为准；本页只做导航与分层。

## 分层：先分清核心与可选适配器

依赖安全以本地可运行、可移植的链路为核心；GitHub 提供的告警看板、PR 门禁与自动化是可选适配器，可以全部关闭。

| 层                 | 包含什么                                                                                             | 离开 GitHub 是否可用                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **核心主线**       | 三档判据、`dependency-exceptions.yaml`、`audit-baseline.json`、`pnpm audit` 全量、`audit:check` 棘轮 | 是，本地即可执行                                     |
| **核心独立探测源** | `osv-scanner` 扫描根锁，读取由账本生成的 `osv-scanner.toml` 投影                                     | 是，本地命令；定时扫描由自有 workflow 执行           |
| **可选适配器**     | Dependabot alerts / auto-triage、dependency-review、Renovate、分支保护、在线对账                     | 否；关闭后只少提示与 PR 自动化，不改变核心账本与主闸 |
| **时点证据与计划** | 调研、报告、计划                                                                                     | 只读证据，不作现状                                   |

**主闸与账本都不依赖 GitHub**：GitHub 侧任何开关、auto-triage 或 dismissal 都不能替代或改写它们。

## 按任务找

| 你要做什么                                       | 去哪一页                                         |
| ------------------------------------------------ | ------------------------------------------------ |
| 新增 / 升级依赖，按顺序跑安全检查与验收          | [操作手册：新增 / 升级依赖与告警处置](./runbook) |
| 收到漏洞告警，判可达性并选三档处置               | [操作手册 · 告警处置](./runbook#alert-triage)    |
| 查三档判据、三本账、优先级与门禁不变量           | [规则：三档处置、账本与门禁](./policy)           |
| 查命令、退出码、投影与制品                       | [工具与命令参考](./commands)                     |
| 查 GitHub 告警看板、PR 门禁、Renovate 的配合方式 | [可选适配器：GitHub](./github-adapters)          |

## 证据与历史

以下页面是时点证据或过程文档，保留各自的生命周期位置；不要把它们当现行规则引用。

- [依赖安全治理调研](/content/industry-research/dependency-security-governance-research)（`research`，冻结）
- [GitHub 安全基线首轮启用报告](/content/reports/github-security-baseline-2026-12-24)（`report`，写 as-of 与未验边界）
- [依赖安全长期治理计划](/content/plans/dependency-security-longterm-plan)（`plan`，完成后按计划规范退场）
- 兼容入口：[monorepo/dependency-security](/content/monorepo/dependency-security)（指向现行规则的指针页）

## 相关机制

- [pnpm Catalog](/content/monorepo/pnpm-catalog) — 版本声明与新增依赖的机制流程
- [pnpm-workspace.yaml 配置详解](/content/monorepo/pnpm-workspace-config) — 供应链防护设置与 `allowBuilds` 等字段
