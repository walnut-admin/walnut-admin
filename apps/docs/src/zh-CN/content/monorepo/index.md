# Monorepo 架构与设计

> 先看 [**Monorepo 架构地图**](./architecture.md)：仓库全景、共享包依赖图与「我要加 X，该放哪」判据表。本页是本节目录。

## 从这里开始

| 你想知道 | 去哪 |
|---------|------|
| 仓库形态、包分组、**新东西该放哪**、新增门禁怎么接线 | [Monorepo 架构地图](./architecture.md) |
| 还剩哪些架构 / 工程债没还 | [架构待办事项](./architecture-todo.md)（P2 / P3 / 搁置 / 未裁决） |
| 还剩哪些**产品 / 功能**没做 | 仓库根的 [`TODO.md`](https://github.com/walnut-admin/walnut-admin/blob/main/TODO.md) |
| 某条设计**为什么**是这样 | [ADR 索引](../adr/index.md)（含已否决的决策） |

> 两本账**刻意分开**：本节的待办记**工程债**（每条都有机械判据），根 `TODO.md` 记**产品取舍**。

## 专题文档

| 文档 | 主题 |
|------|------|
| [Monorepo 架构地图](./architecture.md) | 仓库全景、双层级 monorepo、共享包依赖、新增东西放哪 |
| [术语表](./glossary.md) | 常用术语与缩写 |
| [TypeScript 配置](./typescript.md) | 三预设、server 不继承预设、无 Project References |
| [ESLint 配置](./eslint.md) | Flat config、三预设、pre-commit / pre-push 门禁 |
| [注释规范](./comment-conventions.md) | 注释约定与 `// LINK` / `// TODO` |
| [文档规范（写之前先看这一页）](./doc-conventions.md) | 写文档的判据与门禁 |
| [package.json & Scripts](./package-scripts.md) | 标准 script 约定、根只做委托 |
| [pnpm Catalog](./pnpm-catalog.md) | `catalogMode: strict`、`workspace:*` vs `catalog:` |
| [pnpm-workspace.yaml 配置详解](./pnpm-workspace-config.md) | workspace、`versioning`、hoisting 与供应链防护 |
| [Turbo](./turbo.md) | 任务编排、缓存策略、环境变量感知、Tag 边界 |
| [Turborepo 缓存边界（实测判据表）](./turbo-cache-boundary.md) | 缓存命中边界实测判据 |
| [Syncpack 依赖版本一致性](./syncpack.md) | 依赖版本一致性检测 |
| [依赖安全治理：三档处置、门禁与对账](./dependency-security.md) | 漏洞三档处置、audit 门禁与快照 |
| [发布 & 发版指南](./release.md) | fixed 版本、`pnpm change`、git-cliff、发版实操 |
| [CI/CD 与容器构建](./ci-cd.md) | 触发矩阵、薄镜像、buildx 缓存 |
| [Knip：死代码与无用依赖检测](./knip.md) | 死代码检测、配置、已知局限 |
| [环境变量加密管理](./env-management.md) | dotenvx、多环境密钥、入职流程 |
| [Worktree 环境初始化](./worktree.md) | 新 worktree 补齐依赖 / 环境 |
| [与参考仓 Z 的基建交叉对比](./reference-repo-comparison.md) | 与参考仓的基建差异 |
| [架构待办事项](./architecture-todo.md) | 未完成的架构 / 工程债 |

## 相关

- [ADR 索引](../adr/index.md) ｜ [归档：设计 / 计划 / 评审](../archive/index.md) ｜ [行业调研](../industry-research/)
