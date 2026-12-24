---
docType: guide
owner: monorepo
---

# Monorepo 架构与设计

> 先看 [**Monorepo 架构地图**](./architecture.md)：仓库全景、包依赖与「新增放哪」判据表。
> 第一次来先看 [文档怎么读](/content/start/)；要写文档看 [文档怎么更新](/content/start/contributing)。

## 从这里开始

| 你想知道 | 去哪 |
| --- | --- |
| 仓库形态、包分组、**新东西该放哪**、门禁接线 | [Monorepo 架构地图](./architecture.md) |
| 还剩哪些架构 / 工程债没还 | [架构待办事项](./architecture-todo.md) |
| 还剩哪些**产品功能**没做 | 根 [`TODO.md`](https://github.com/walnut-admin/walnut-admin/blob/main/TODO.md) |
| 某条设计**为什么**是这样 | [ADR 索引](../adr/index.md) |

> 两本账**分开**：本节记**工程债**，根 `TODO.md` 记**产品取舍**。

## 专题文档

| 文档 | 主题 |
| --- | --- |
| [Monorepo 架构地图](./architecture.md) | 仓库全景、包依赖 |
| [术语表](./glossary.md) | 术语与缩写 |
| [TypeScript 配置](./typescript.md) · [ESLint 配置](./eslint.md) | 工具链配置 |
| [注释规范](./comment-conventions.md) · [文档规范](/content/start/contributing) | 写法约定 |
| [package.json & Scripts](./package-scripts.md) · [pnpm Catalog](./pnpm-catalog.md) | 包与依赖 |
| [pnpm-workspace.yaml](./pnpm-workspace-config.md) · [Turbo](./turbo.md) · [缓存边界](./turbo-cache-boundary.md) | workspace 与任务 |
| [Syncpack](./syncpack.md) | 依赖一致性 |
| [包入口与子路径规范](./package-entrypoints.md) | root barrel / subpath / 纯类型入口的取舍 |
| [发布指南](./release.md) · [CI/CD 与容器](./ci-cd.md) | 发布与流水线 |
| [Knip：死代码](./knip.md) · [环境变量加密](./env-management.md) · [Worktree](./worktree.md) | 工具与实践 |
| [参考仓 Z 对比](./reference-repo-comparison.md) · [架构待办事项](./architecture-todo.md) | 对比与待办 |
| [测试总览](/content/testing/) · [四端截图图库](./four-end-screenshot-gallery.md) · [四端演示视频](./four-end-video-demos.md) | 测试与证据 |
| [跨端 / 跨账号分栏录屏手册](./cross-end-video-playbook.md) | 同屏录制与同步规范 |
| [Markdown 单一真源](./markdown-source-of-truth.md) | 文档之家：豁免类别、待迁移清单与 `lint:docs-home` |
| [V3 / pre-auth 交付与验证快照](/content/reports/round12-v3-validation) | 时点报告（非现行） |

## 相关

- [ADR 索引](../adr/index.md) ｜ [归档：设计 / 计划 / 评审](../archive/index.md) ｜ [行业调研](../industry-research/) ｜ [文档怎么读](/content/start/)
- 依赖安全独立成章：[依赖安全总览](/content/dependencies/security/)
