# 内容总览

Walnut Admin 文档站的主入口。全站按「**工程与架构 → 端与模块 → 决策与计划 → 历史与记录**」
分层：现行设计看前三类，带日期的过程产物只作证据与考古。

## 从这里开始

| 你想知道                             | 去哪                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| 项目是什么、包含哪些端               | [项目介绍](/content/introduction)                                                           |
| 仓库怎么组织、新代码该放哪、常用命令 | [Monorepo 架构与设计](/content/monorepo/)（先看[架构地图](/content/monorepo/architecture)） |
| 前端怎么配、组件与 hooks 在哪        | [前端介绍](/content/frontend/introduction)                                                  |
| 后端怎么分层、模块与规范             | [后端介绍](/content/backend/introduction)                                                   |
| 当前版本做到了哪、下一步做什么       | [路线图总览](/content/roadmap/)                                                             |
| 某个设计为什么是这样                 | [ADR 索引](/content/adr/)                                                                   |

## 章节地图

### 工程与架构

| 章节                                      | 内容                                                     |
| ----------------------------------------- | -------------------------------------------------------- |
| [Monorepo 架构与设计](/content/monorepo/) | 仓库全景、共享包、工具链、CI/CD、依赖安全、架构待办      |
| [ADR（架构决策记录）](/content/adr/)      | 已生效 / 已否决的关键决策，含「为什么不」                |
| [路线图](/content/roadmap/)               | Auth、admin-web、desktop、mobile-app、miniapp 的当前方向 |

### 端与模块

| 章节                                   | 内容                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [前端](/content/frontend/introduction) | [基础配置](/content/frontend/base/)、[功能集成](/content/frontend/features/)、[组件索引](/content/frontend/component/) |
| [后端](/content/backend/introduction)  | 架构、DTO、事务、配置、测试、[模块设计](/content/backend/modules/)、[权限与安全](/content/backend/permissions/)        |
| [共享能力](/content/shared/)           | 设备追踪、Cap.js、接口签名、OPAQUE 等跨端链路                                                                          |
| [组件文档（legacy 快照）](/component/) | `apps/admin` 旧版组件文档，按 Advanced / App / Extra / UI / Vendor 分组                                                |

### 决策、计划与评审

| 章节                                    | 内容                                                     |
| --------------------------------------- | -------------------------------------------------------- |
| [计划总览](/content/plans/)             | 活跃 / 已完结 / 归档候选三组，按时点状态索引             |
| [评审总览](/content/review/)            | 后端系统性 review（FINDINGS + 明细）与工程记录入口       |
| [行业调研](/content/industry-research/) | 冻结语料：当时的调研与对比（不追改）                     |
| [归档](/content/archive/)               | 带日期的设计 / 计划 / 评审，含「现在还算不算数」的归宿列 |
| [工程记录](/content/reports/)           | 架构收尾的结论索引、待拍板与批次执行记录                 |

### 记录与旧版指南

| 章节                        | 内容                                                       |
| --------------------------- | ---------------------------------------------------------- |
| [记录总览](/record/)        | 环境、部署、Docker / Redis / Nginx 等工作笔记              |
| [旧版指南（归档）](/guide/) | 多仓合并前的入门与深入说明；部分仍可参考，命令与版本已过时 |

## 怎么读

- **先判「现行」还是「快照」**：`content/{monorepo,frontend,backend,shared,roadmap}` 与 ADR 是现行文档；
  `archive/`、`industry-research/`、`review/`、`plans/` 中的多数页面是带时点的过程产物。
- **以代码为准**：设计文档与代码冲突时，以仓库代码为准，并回改文档。
- **新增页面必须登记**：新页面要进 `.vitepress/config/zh.ts` 的 sidebar（或 nav），否则页面不可达。
