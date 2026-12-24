---
docType: guide
owner: docs
---

# 文档类型与稳定性（docType）

> **定位**：定义每篇文档的类型、稳定性、更新频率、归属目录，以及「什么时候该删」。
> **读者**：要新建 / 修改 / 删除文档的人与 agent。
> **权威边界**：规则的可执行面是 `tooling/scripts/src/ci/check-doc-norm.ts`；本页写判据与流程。

## 一、三条原则

1. **按生命周期分型，不按主题分型**：同一个主题（如「签名」）可以同时有 `architecture`、`flow`、`reference`、`adr`、`report`。混住一页就会腐烂。
2. **一个事实只有一个家**：同一条规则 / 数字 / 状态只在一页写，别处一句结论 + 链接。
3. **现行页写现在时**：理由进 ADR，过程进 report / archive，或留在 Git 历史。

每篇文档只有一个 `docType`，共 13 类。它决定：是否现行、允不允许历史字眼、更新频率、何时删。

## 二、现行类（7 类）

| docType        | 回答什么                                   | 默认位置                                                                         | 更新时机                   | 谁维护                | 过期 / 删除                            |
| -------------- | ------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------- | --------------------- | -------------------------------------- |
| `architecture` | 系统边界、不变量、数据流、为什么不能这样改 | `monorepo/architecture`、`backend/architecture`、`shared/*` 的架构节             | 结构或不变量变化时（低频） | 区域架构 owner / lead | 被取代 → 新 ADR + 改本页；不静默删     |
| `reference`    | 当前是什么、怎么配、字段 / 接口 / 表在哪   | `monorepo/`、`backend/`、`frontend/`、`shared/`、`dependency-security/` 的参考页 | 与代码同一 PR              | 模块 / 包 owner       | 对象消失 → 同步改或删                  |
| `flow`         | 一次跨端流程怎么走、失败落哪个码           | `content/flows/`                                                                 | 流程或客户端策略变化时     | auth + client owner   | 流程废弃 → 删除或 archive 并留归宿     |
| `error-code`   | 码的语义、`meta`、可重试性、三套端表现     | `content/errors/`                                                                | 错误码或客户端策略变化时   | error-code owner      | 删码 → 同 PR 删条目与证据              |
| `testing`      | 测什么、怎么跑、什么算通过                 | `content/testing/`                                                               | 测试或门禁变化时           | testing owner         | 过时测试文档删除，证据索引保留         |
| `guide`        | 怎么读、怎么更新、怎么做                   | `content/start/`，或专题章内显式标 `guide` 的 how-to 页                          | 低–中                      | docs owner            | 入口走查时更新                         |
| `roadmap`      | 现在在哪、下一步、依赖、触发条件           | `content/roadmap/`                                                               | 阶段切换 / 月度            | lead                  | 完成阶段从当前页移除（→ report / Git） |

现行类的 `stability` 默认：`architecture` = `stable`；其余 6 类 = `iterating`。现行页不写日期、`Round N`、`追记` 这类历史叙述。

### 稳定章节与历史词硬门禁（N10）

**稳定章节** = `content/monorepo/`、`content/backend/`、`content/frontend/`、`content/shared/`。这四个目录里的 `architecture` / `reference` 页**默认按 `stable` 管理**，整页受历史词硬门禁约束：

- 禁止：`Round N`、日期串（`YYYY-MM-DD` / `YYYY-MM` / 裸年份）、`此前 / 之前 / 曾 / 后来 / 当时 / 上一轮 / 本轮 / 本次 / 现已 / 旧版 / 旧实现 / 旧口径 / 追记 / 历史上 / 已废弃 / 已下线 / 已移除`，以及 `WIP / 未提交 / 未 push / 待合并 / 未发布`。
- 硬零容忍：出现即判红（规则 `historyStable`），**不进 baseline、也不接受 `history-ok` 豁免**（在稳定页写 `history-ok` 注释本身也判红）。
- 唯一出口：页面确属高频演进 / 仍带过程记录 → frontmatter 写 `stability: iterating` + `stabilityReason`。该页退出硬门禁，历史词回到 baseline 棘轮（只减不增）。**不要为绕门禁滥用**：能改写成现行事实的就改写；决策理由进 ADR，读数进 report，过程进 archive。
- 稳定章节之外的现行页（`flow` / `error-code` / `testing` / `guide` / `roadmap`）仍按原规则：历史词由 baseline 棘轮约束，确需引用原文可写 `history-ok`（带 reason）。
- 冻结 / 过程类（`adr` / `archive` / `research` / `report` / `review` / `plan`）不受影响，可照常写 as-of 与历史叙述。

`content/dependencies/` 是**非稳定专题章节**：路径默认 `reference`，不进入 N10；章节 `index.md` 与 `security/runbook.md` 用 frontmatter 覆盖为 `guide`。

改法：只写现行事实；「以前 X、现在 Y」只保留 Y。像 `monorepo/pnpm-workspace-config` 这样的配置页要写当前规则与归属，不抄迁移批次记录。

## 三、过程与冻结类（6 类）

| docType    | 回答什么                                         | 默认位置                                                          | 更新                      | 历史字眼             |
| ---------- | ------------------------------------------------ | ----------------------------------------------------------------- | ------------------------- | -------------------- |
| `plan`     | 这一轮做什么、验收口径、风险                     | `content/plans/`（≤ 8 篇）                                        | 活跃期；完成即走          | 允许                 |
| `report`   | 某次交付 / 验证 / 审计的结论、未验边界、证据指针 | `content/reports/`                                                | 写一次，不追改            | 允许（写 as-of）     |
| `review`   | 某个时点的独立评审发现                           | `content/reports/review/`                                         | 写一次，不追改            | 允许                 |
| `adr`      | 为什么这样定、否掉了什么                         | `content/adr/NNNN-*.md`                                           | 只加新 ADR；不改 Decision | 允许（只写决策时点） |
| `research` | 外部世界 as-of 的调研、对比、证据                | `content/industry-research/`                                      | 冻结                      | 允许                 |
| `archive`  | 某个时点怎么判断、哪条被取代                     | `content/archive/`，以及 legacy `component/`、`guide/`、`record/` | 冻结                      | 允许                 |

这 6 类的 `stability` 默认是 `frozen`。其中 `plan` 是过程类：`docType` / `owner` / 可达性 / plans 索引受检，历史词与文字墙豁免。其余冻结类不参与历史词、段落墙、巨表、页长检查。

## 四、frontmatter 契约

现行页与 `plan` 必须在文件顶部写 frontmatter：

```text
---
docType: reference
owner: backend
lastVerified: 2026-12-20
---
```

| 字段            | 必填                        | 取值                                                                                                        | 语义                                                                                                                      |
| --------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `docType`       | 现行页与 plan 必填          | 13 类之一                                                                                                   | 类型唯一判据；冻结区可按路径推导                                                                                          |
| `owner`         | 新页必填                    | 小写 slug：`docs` / `monorepo` / `backend` / `frontend` / `auth` / `sdk` / `client` / `testing` / `lead` 等 | 区域 / 角色，不写个人；过期、合并、删除时找人                                                                             |
| `lastVerified`  | 可选，仅 iterating 类       | `YYYY-MM-DD`                                                                                                | 作者在某天对照代码核过本页；**只做月度报表，不做内容门禁**                                                                |
| `stability`     | 可省略                      | `stable` / `iterating` / `frozen`                                                                           | 省略时：稳定章节的 `architecture` / `reference` 推导为 `stable`，其余按 docType；与推导不一致必须同时写 `stabilityReason` |
| `sizeException` | 仅 `error-code` / `testing` | `true` + `sizeReason`                                                                                       | 页长上限放宽到 30,000 字 / 1,200 行；不得滥用                                                                             |

`stability` 默认映射：稳定章节的 `architecture` / `reference` → `stable`；其余 `reference` 与 `flow` / `error-code` / `testing` / `guide` / `roadmap` / `plan` → `iterating`；`report` / `review` / `adr` / `research` / `archive` → `frozen`。

`lastVerified` 只属于 `iterating` 页；稳定章节里默认 `stable` 的 `reference` 不写 `lastVerified`（确需它就先按 `iterating` 管理并写 `stabilityReason`）。

冻结区的存量页不需要逐页补 frontmatter（按路径推导）；写了就按同一契约校验。`lastVerified` 只写 frontmatter，不写进正文。

## 五、路径默认

| 路径                                                             | 默认 docType | 备注                                                            |
| ---------------------------------------------------------------- | ------------ | --------------------------------------------------------------- |
| `content/start/**`                                               | `guide`      | 怎么读 / 怎么更新 / 模板                                        |
| `content/flows/**`                                               | `flow`       | 跨端流程                                                        |
| `content/errors/**`                                              | `error-code` | 错误码目录 / 行为 / 证据                                        |
| `content/testing/**`                                             | `testing`    | 测试策略 / 门禁 / 真机 / 证据                                   |
| `content/roadmap/**`                                             | `roadmap`    | 当前方向                                                        |
| `content/frontend/**`                                            | `reference`  | 稳定章节；`reference` / `architecture` 默认 stable              |
| `content/backend/**`、`content/monorepo/**`、`content/shared/**` | `reference`  | 稳定章节；逐页 frontmatter 可覆盖 `architecture` 等             |
| `content/dependencies/**`                                        | `reference`  | 非稳定章节；默认 `iterating`；章节 index / runbook 显式 `guide` |
| `content/adr/**`                                                 | `adr`        | 决策记录                                                        |
| `content/archive/**`                                             | `archive`    | 冻结归档                                                        |
| `content/industry-research/**`                                   | `research`   | 冻结调研                                                        |
| `content/reports/**`                                             | `report`     | 报告与评审快照                                                  |
| `content/plans/**`                                               | `plan`       | 活跃计划                                                        |
| `component/**`、`guide/**`、`record/**`                          | `archive`    | legacy 快照 / 旧指南 / 个人笔记                                 |
| `content/introduction.md`、`content.md`、各章 `index.md`         | `guide`      | 入口与索引                                                      |
| `index.md`、`support.md`、`announcement/**`                      | 无           | 站点壳页，不参与                                                |

解析顺序：先看 frontmatter 的 `docType`，没有再看路径默认。`content/backend`、`content/dependencies` 等混合区的新页必须显式写 frontmatter（存量页由 baseline 承接）。

## 六、新建、合并、删除、归档

| 动作             | 判据                                                                                     | 做法                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **新建**         | 现有页答不了 + 能唯一归入一类 + 有 owner + 有入口（sidebar 或可达 index）                | 复制 [模板](/content/start/templates)；写 frontmatter；登记入口                    |
| **合并**         | 两页答同一问题 / 大段复制 / 同一事实多个家                                               | 选最像现行入口的一页做家；别处一句结论 + 链接；旧页删除或改指针                    |
| **删除（默认）** | 计划完成、被取代、流水日志、一次性评估                                                   | 默认删（Git 历史即归档）；先确认结论已落现行页 / ADR，且无未关闭待办；断掉所有入链 |
| **归档**         | 有「某个时点为什么」价值，且无未闭环事项                                                 | 移 `content/archive/`；顶部加归档说明；在 [归档索引](/content/archive/) 写「归宿」 |
| **升级 / 迁移**  | 计划收口 → report 或 archive；research 有定论 → ADR；reference 里的不变量 → architecture | 先写新页，再改入链，最后删旧页；一轮一个簇                                         |

## 七、禁止的三个反模式

1. 一个迭代写「计划 + 实施记录 + 总结」三页，再加一篇回顾 —— 一个迭代只允许：活跃计划（完成即走）+ 必要时一篇 report。
2. 在现行页末尾追加 `Round N 追记` / 日期状态块 —— 现状更新就直接改正文；为什么变的理由进 ADR；读数进 report。
3. 把验证日志 / 截图说明正文搬进 architecture / reference —— 证据在 report 或 `public/media` + manifest；现行页只留一句结论 + 链接。

## 八、自检

| 命令                                         | 用途                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| `pnpm walnut lint:doc-norm`                  | 硬检查：稳定页历史词（N10，无豁免）+ 非稳定页新增违规（baseline 棘轮） |
| `pnpm walnut lint:doc-norm --report`         | 只读统计：类型、历史词、墙、页长、可达性、`lastVerified`               |
| `pnpm walnut lint:doc-norm --write-baseline` | 收紧 / 重建 `doc-norm-baseline.json`（改好存量后跑）                   |

写法与门禁清单见 [文档怎么更新](/content/start/contributing)；骨架见 [文档模板](/content/start/templates)。
