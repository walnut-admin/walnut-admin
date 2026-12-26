---
docType: guide
owner: docs
---

# 内容总览

> **定位**：按「类型」和「主题」两条线找到该读的那一页。**读者**：第一次来或需要查具体事实的人。
> **权威边界**：本页只做导航；每页的 `docType` 与正文才是该页的权威说明。

## 先读这两页

| 你要做什么                   | 先看                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| 第一次来，不知道该看哪篇     | [文档怎么读](/content/start/)                                                             |
| 要新建 / 修改 / 删除文档     | [文档怎么更新](/content/start/contributing)（模板：[文档模板](/content/start/templates)） |
| 想知道一篇文档算不算现行有效 | [文档类型与稳定性](/content/start/doc-types)                                              |

## 按类型找（docType）

| 类型                | 它是什么                          | 入口                                                                                                                            |
| ------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `architecture`      | 稳定架构、边界、不变量            | [Monorepo 架构](/content/monorepo/architecture)、[后端架构](/content/backend/architecture)                                      |
| `reference`         | 当前配置 / 接口 / 模块 / 共享能力 | [后端](/content/backend/)、[前端](/content/frontend/introduction)、[Monorepo](/content/monorepo/)、[共享能力](/content/shared/) |
| `flow`              | 跨端流程与失败分支                | [流程总览](/content/flows/)                                                                                                     |
| `error-code`        | 错误码语义、三套端行为、证据      | [错误码总览](/content/errors/)                                                                                                  |
| `testing`           | 测试策略、一推一测试、真机与证据  | [测试总览](/content/testing/)                                                                                                   |
| `guide`             | 怎么读、怎么更新、怎么做          | [文档怎么读](/content/start/)、[简介](/content/introduction)                                                                    |
| `roadmap`           | 当前方向、阶段、触发条件          | [路线图总览](/content/roadmap/)                                                                                                 |
| `plan`              | 仍在执行的计划（≤8 篇）           | [计划总览](/content/plans/)                                                                                                     |
| `report` / `review` | 时点结论与评审快照                | [报告与证据](/content/reports/)                                                                                                 |
| `adr`               | 决策记录（为什么）                | [ADR 索引](/content/adr/)                                                                                                       |
| `research`          | 外部调研 as-of                    | [行业调研](/content/industry-research/)                                                                                         |
| `archive`           | 冻结的过程文档 / 退役计划登记     | [归档](/content/archive/)                                                                                                       |

## 按主题找（章节）

| 章节                                      | 内容                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| [Monorepo 架构与设计](/content/monorepo/) | 仓库全景、工具链、容器构建深潜、架构待办、文档规范入口                             |
| [依赖](/content/dependencies/)            | 全仓依赖基座、Oxc / Rolldown 工具链联动、升级验证、依赖安全与版本快照              |
| [后端](/content/backend/)                 | 架构、DTO、事务、配置、测试、模块设计、[权限与安全](/content/backend/permissions/) |
| [前端](/content/frontend/introduction)    | 基础配置、功能集成、组件索引                                                       |
| [共享能力](/content/shared/)              | 设备追踪、Cap.js、请求签名与加密体系、OPAQUE                                       |
| [流程与错误码](/content/flows/)           | 三套端认证 / 设备流程、错误码目录、行为矩阵、证据                                  |
| [测试与验证](/content/testing/)           | 测试金字塔、三套端分工、一推一测试、真机验证                                       |
| [基础设施](/content/infrastructure/)      | CI 门禁与总览、供应链扫描、nightly E2E、发布与部署、运维数据通道                   |
| [路线图](/content/roadmap/)               | Auth、admin-web、desktop、mobile-app、miniapp、client SDK 的当前方向               |
| [ADR](/content/adr/)                      | 已生效 / 已否决的关键决策                                                          |
| [报告与证据](/content/reports/)           | 交付 / 验证 / 审计报告、评审快照                                                   |
| [行业调研](/content/industry-research/)   | 冻结语料：外部世界的 as-of 调研                                                    |
| [计划](/content/plans/)                   | 仍在执行的活跃计划与退役登记                                                       |
| [归档](/content/archive/)                 | 带「归宿」列的冻结文档                                                             |
| legacy 资料                               | [组件文档（legacy）](/component/)、[旧指南](/guide/)、[个人记录](/record/)         |

## 怎么读（三条）

1. **先判类型**：页首 `docType` 告诉你它是现行事实还是历史记录；类型表见 [文档怎么读](/content/start/)。
2. **代码是最终事实**：文档与代码冲突时以代码为准，并回改现行页。
3. **新页面要登记**：进 `.vitepress/config/zh.ts` 的 sidebar，或在可达的章节索引里有一行。
