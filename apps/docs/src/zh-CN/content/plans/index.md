---
docType: plan
owner: lead
---

# 计划总览

> 本页只列**仍在执行、仍有下一步**的活跃计划（≤ 8 篇）；状态与验收口径以链接页为准。
> 已完成或被取代的计划默认从文档站移除（Git 历史即归档）：旧 URL 保留指针，归宿见 [已退役计划登记](/content/archive/round13-retired-plans)。
>
> 计划是**过程文档**（允许历史叙述）；完成即走 —— 结论写回现行页，读数写进 report，不新建「总结页」。

## 活跃计划

| 计划                                                                | 状态                                 | 下一步 / 备注                                                               |
| ------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------- |
| [依赖安全长期治理计划](./dependency-security-longterm-plan)         | 已批准，分批实施中                   | D1–D8 批次；判据与门禁以 `tooling/scripts/src/ci/prepush.ts` 等现有门禁为准 |
| [E2E 沙盒测试工程](./e2e-sandbox-plan)                              | Phase 3 进行中                       | 与 [测试总览](/content/testing/) 对齐；deploy 后 smoke 挂起                 |
| [测试基建 Rust 化](./testing-infrastructure-rust-plan)              | P0–P2 已执行；P3 待拍板              | 未决阶段等触发条件                                                          |
| [Auth 多实例就绪评估清单](./auth-multi-instance-readiness)          | 工程前置已实现；发布运维检查单待执行 | 多副本部署 / LB / 30 天观察属外部发布门禁                                   |
| [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist) | 待人工执行（外部发布门禁）           | 真机 / Keystore / QR / MFA / 深链证据                                       |
| [F-09 大文件清单与拆分建议](./f09-large-files-inventory)            | 部分：边界已登记；大文件未拆         | 拆分候选取舍进 [架构待办](/content/monorepo/architecture-todo)              |
| [libs 解耦终审残留事项](./libs-decoupling-residuals)                | 活跃：只保留未修条目                 | 未关闭项与 [架构待办](/content/monorepo/architecture-todo) 对账             |

## 不在本区的东西

| 你看的是                   | 去哪                                                     |
| -------------------------- | -------------------------------------------------------- |
| 当前方向 / 阶段 / 触发条件 | [路线图总览](/content/roadmap/)                          |
| 架构债 / 未关闭待办        | [架构待办](/content/monorepo/architecture-todo)          |
| 时点结论 / 验证读数        | [报告与证据](/content/reports/)                          |
| 决策理由                   | [ADR 索引](/content/adr/)                                |
| 已退役计划（旧 URL 指针）  | [已退役计划登记](/content/archive/round13-retired-plans) |
