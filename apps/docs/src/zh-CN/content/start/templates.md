---
docType: guide
owner: docs
---

# 文档模板

> **定位**：新建文档时直接复制这里的骨架，不要从零发明结构。
> **读者**：要新建 / 重写文档的人与 agent。
> **权威边界**：字段含义见 [文档类型与稳定性](/content/start/doc-types)；写法规则见 [文档怎么更新](/content/start/contributing)。

用法：把 `<尖括号占位>` 与 `…` 换成真实值；删掉用不到的小节；**外层的 `text` 围栏不要抄进正文**，只抄里面的内容。模板里的 `ts` 示例必须是能解析的 TypeScript；伪代码用 `text` 围栏或首行 `// @pseudo`。新建后跑 `pnpm walnut lint:doc-norm --report` 与 `pnpm walnut build:docs`。

## 1. architecture（低频、稳定）

```text
---
docType: architecture
owner: monorepo
---
# <主题>架构

> **定位**：这篇回答什么。**读者**：谁该读。**权威边界**：与什么冲突时以谁为准。

## 结论
一句话说清结构与边界。

## 边界与不变量
- 必须保持：…
- 明确不做：…

## 结构 / 数据流
（Mermaid 图，≤15 节点；图下写一句结论）

## 失败模式与验收
| 条件 | 表现 | 去哪看 |
| --- | --- | --- |
| … | … | … |

## 相关
- ADR：… ｜ 参考：… ｜ 流程：…
```

## 2. reference（随代码更新）

```text
---
docType: reference
owner: backend
---
# <对象>参考

> **定位**：… **读者**：… **权威边界**：与代码冲突时以代码为准。

## 速查
| 项 | 值 / 位置 | 备注 |
| --- | --- | --- |
| … | … | 真实路径用反引号 |

## 规则 / 配置
每条 ≤3 行；超过就拆表或拆小节。

## 常见任务
1. …
2. …

## 失败与排障
→ 错误码 ｜ 流程 ｜ 测试
```

稳定章节（`monorepo` / `backend` / `frontend` / `shared`）的 `reference` 默认 `stable`，**不写 `lastVerified`**，并受历史词硬门禁（N10）约束。确需按 `iterating` 管理时，写 `stability: iterating` + `stabilityReason`，才可加 `lastVerified`。

## 3. flow（三套端；失败分支必须落到错误码）

```text
---
docType: flow
owner: auth
lastVerified: 2026-12-20
---
# <流程名>（Web+Desktop / 小程序 / APP）

## 结论与范围
三套端共同点 / 差异点，各一句。

## 状态机 / 时序
（Mermaid 时序图或状态图；图下一句结论）

## 分支表
| 条件 | 三套端行为 | 错误码 / 动作 | 证据 |
| --- | --- | --- | --- |
| … | … | … | … |

## 三套端差异
| 面 | Web+Desktop | 小程序 | APP |
| --- | --- | --- | --- |
| 入口 / 弹层 / 路由 / 静默 | … | … | … |

## 未验 / 边界
只写当前仍不确定的。

## 相关
→ 错误码目录 ｜ 测试 ｜ ADR
```

## 4. error-code（目录 + 三套端行为 + 证据）

```text
---
docType: error-code
owner: auth
lastVerified: 2026-12-20
---
# 错误码目录

> 数据源：契约 / 服务端 ErrorMap / 客户端集中策略表（写清路径与生成方式）。
> 本页只写当前；历史变更看 Git 与 ADR。

## 读法
字段口径 + 三套端（Web+Desktop 共用一套 UI；小程序；APP）的表现分类。

## 全量目录
| code | 语义 / meta | 可重试 | 客户端动作 | 证据 |
| --- | --- | --- | --- | --- |
| `401xx` | … | 否 | 跳转 / 弹层 / 静默 | … |

## 三套端行为矩阵
| code | Web+Desktop | 小程序 | APP |
| --- | --- | --- | --- |
| `401xx` | toast + 路由 | toast | 静默 + 清态 |

## 未覆盖 / 未验
- 列出还没有证据的 code × 端；不要用「暂无 UI」掩盖缺口。
```

## 5. testing（策略 + 入口；读数放 report）

```text
---
docType: testing
owner: testing
lastVerified: 2026-12-20
---
# <测试主题>

## 结论（三套端）
- Web+Desktop 一套业务测试（Desktop 壳只留最小 smoke）；小程序一套；APP 一套。

## 金字塔与职责
| 层 | 负责什么 | 跑在哪 | 入口 |
| --- | --- | --- | --- |
| 功能 / 单测 | … | … | … |
| 集成 | … | … | … |
| 真机 / 端到端 | … | … | … |

## 一推一测试
门禁表真源：`tooling/scripts/src/ci/prepush.ts`（这里只写判据与解释，不复述整表）。

## 真机与证据
→ 证据索引 ｜ 流程证据

## 如何新增 / 维护
1. …
2. …
```

## 6. roadmap（当前方向，不写批次流水）

```text
---
docType: roadmap
owner: lead
lastVerified: 2026-12-20
---
# <载体>路线图

## 现在在哪
当前阶段、已验收的能力（现在时）。

## 下一步（优先级 / 依赖 / 验收）
| 项 | 状态 | 依赖 | 验收 |
| --- | --- | --- | --- |
| … | 进行中 | … | … |

## 暂缓与触发条件
| 项 | 处置 | 触发条件 |
| --- | --- | --- |
| … | … | … |

## 相关
计划（临时） ｜ ADR ｜ 报告 ｜ 流程
```

## 7. report（写一次；必须有 as-of 与未验边界）

```text
---
docType: report
owner: auth
---
# <主题>交付 / 验证报告（YYYY-MM-DD）

> **as-of**：分支 + HEAD + 时间。**范围**：…
> **证据**：`verification-artifacts/...`（gitignored）或 tracked 路径。

## 结论
## 做了什么（只写结果，不抄批次日志）
## 验证读数
| 项 | 结果 | 证据 |
| --- | --- | --- |
| … | … | … |
## 未验 / 边界
## 后续 → 现行页 / 待办
```

## 8. plan / archive 的最小写法

- **plan**：`docType: plan` + `owner`；写清目标、批次、验收、风险；放 `content/plans/` 并在 `plans/index.md` 登记（≤ 8 篇）；完成即删或压成 archive 摘要。
- **archive**：放 `content/archive/`，顶部写一行归档说明，并在 [归档索引](/content/archive/) 的「归宿」列登记；**没有未闭环事项**才允许归档。
- **ADR** 不套这里的模板：继续用 `lint:adr` 强制的五段式，见 [ADR 索引](/content/adr/)。
