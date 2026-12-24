---
docType: guide
owner: docs
---

# 文档怎么读

> **定位**：第一次来本站、或想确认「该看哪一篇」时先看这一页。
> **读者**：新贡献者、评审、需要查一个具体事实的人。
> **权威边界**：本页只指路，不复述事实；事实以被链接页为准。

## 30 秒选路

| 你现在要做什么                         | 先看这一页                                          |
| -------------------------------------- | --------------------------------------------------- |
| 知道项目是什么、有哪些端               | [项目简介](/content/introduction)                   |
| 知道仓库怎么组织、新东西放哪、常用命令 | [Monorepo 架构地图](/content/monorepo/architecture) |
| 知道后端怎么分层、Guard 链怎么走       | [后端架构](/content/backend/architecture)           |
| 知道认证怎么走、设备被禁用会怎样       | [流程总览](/content/flows/)                         |
| 查某个错误码在三套端分别有什么表现     | [错误码 × 三套端矩阵](/content/errors/matrix)       |
| 看认证流程 / 设备禁用 / 错误码真实影像 | [错误码影像归档](/content/errors/evidence)          |
| 知道测试怎么分层、怎么跑、什么算通过   | [测试总览](/content/testing/)                       |
| 知道某个设计为什么这样定               | [ADR 索引](/content/adr/)                           |
| 知道现在做到哪、下一步是什么           | [路线图总览](/content/roadmap/)                     |
| 要新增 / 升级依赖，或收到依赖漏洞告警  | [依赖安全](/content/dependencies/security/)         |
| 知道一篇文档算不算现行有效             | [文档类型与稳定性](/content/start/doc-types)        |
| 想写或改文档                           | [文档怎么更新](/content/start/contributing)         |

## 推荐阅读顺序

1. **架构**：[Monorepo 架构地图](/content/monorepo/architecture) → [后端架构](/content/backend/architecture) → [共享能力](/content/shared/) 的机制总览。
2. **当前实现**：按你关心的模块读参考页（[后端](/content/backend/)、[前端](/content/frontend/introduction)、[Monorepo](/content/monorepo/)）。
3. **流程与错误码**：[流程总览](/content/flows/) → [错误码目录](/content/errors/)。
4. **测试与验证**：[测试总览](/content/testing/)。
5. **方向**：[路线图](/content/roadmap/)。
6. **历史与决策**：[ADR](/content/adr/)（为什么）、[行业调研](/content/industry-research/)（外部 as-of）、[报告](/content/reports/)（时点结论）、[归档](/content/archive/)（过程）。

## 先判类型

每页的 `docType` 是权威标签（侧栏分区只是导航），它决定「这篇算什么、能不能当现行事实引用」。

| docType             | 它是什么                          | 能当现行事实引用吗                                |
| ------------------- | --------------------------------- | ------------------------------------------------- |
| `architecture`      | 稳定架构、边界、不变量            | 是（以代码为准）                                  |
| `reference`         | 当前配置 / 接口 / 清单 / 模块参考 | 是                                                |
| `flow`              | 跨端流程、分支、证据索引          | 是                                                |
| `error-code`        | 错误码语义、三套端行为、证据      | 是                                                |
| `testing`           | 测试策略 / 门禁 / 真机 / 证据     | 是                                                |
| `guide`             | 怎么读、怎么更新、怎么做          | 是                                                |
| `roadmap`           | 方向、阶段、优先级、触发条件      | 方向可以参考；不是实现细节                        |
| `plan`              | 活跃计划（临时）                  | 只是计划                                          |
| `report` / `review` | 某次交付 / 验证 / 评审的时点结论  | 快照，不追改                                      |
| `adr`               | 决策记录（为什么、否掉了什么）    | 历史理由；现状看现行页                            |
| `research`          | 外部调研 as-of                    | 冻结，不是现状                                    |
| `archive`           | 归档过程文档                      | 冻结；看 [归档索引](/content/archive/) 的「归宿」 |

完整定义、更新频率、谁能写、何时删，见 [文档类型与稳定性](/content/start/doc-types)。

## 冲突时的规则

- **代码是最终事实**：现行页与代码冲突 → 以代码为准，提 PR 改现行页。
- **现行页之间冲突**：看页首「权威边界」；没有的话，以 `architecture` 的不变量 / ADR 的决策为准，并回改。
- **ADR / research / report / archive 与现行页冲突**：它们记录的是某个时点；不拿它们当现状，也不改它们（新 ADR 或新 report 表达变化）。
- **`lastVerified`**：只表示作者在某天按代码核对过，不是「永远不会错」；未核验的页面会在月度报表里列出。

## 找不到时

- 右上角搜索；或按主题看 [内容总览](/content)。
- 想看某个事实「唯一该看哪页」：[文档怎么更新 · 唯一现行入口表](/content/start/contributing#canonical-homes)。
- 想改文档：[文档怎么更新](/content/start/contributing)；要复制骨架：[文档模板](/content/start/templates)。
