# Monorepo 架构与设计

> 先看 [**Monorepo 架构地图**](./architecture.md)：仓库全景、包依赖与「新增放哪」判据表。

## 从这里开始

| 你想知道 | 去哪 |
|---------|------|
| 仓库形态、包分组、**新东西该放哪**、门禁接线 | [Monorepo 架构地图](./architecture.md) |
| 还剩哪些架构 / 工程债没还 | [架构待办事项](./architecture-todo.md) |
| 还剩哪些**产品功能**没做 | 根 [`TODO.md`](https://github.com/walnut-admin/walnut-admin/blob/main/TODO.md) |
| 某条设计**为什么**是这样 | [ADR 索引](../adr/index.md)（含已否决的决策） |

> 两本账**分开**：本节记**工程债**，根 `TODO.md` 记**产品取舍**。

## 专题文档

| 文档 | 主题 |
|------|------|
| [Monorepo 架构地图](./architecture.md) | 仓库全景、包依赖、新增放哪 |
| [术语表](./glossary.md) | 术语与缩写 |
| [TypeScript 配置](./typescript.md) | 三预设、server 不继承 |
| [ESLint 配置](./eslint.md) | Flat config、三预设 |
| [注释规范](./comment-conventions.md) | `// LINK` / `// TODO` 约定 |
| [文档规范](./doc-conventions.md) | 写文档的判据与门禁 |
| [package.json & Scripts](./package-scripts.md) | script 约定 |
| [pnpm Catalog](./pnpm-catalog.md) | `catalogMode: strict`、`workspace:*` vs `catalog:` |
| [pnpm-workspace.yaml](./pnpm-workspace-config.md) | workspace、versioning、供应链 |
| [Turbo](./turbo.md) | 任务编排、缓存、env 感知、Tag 边界 |
| [Turbo 缓存边界](./turbo-cache-boundary.md) | 缓存命中边界实测判据 |
| [Syncpack](./syncpack.md) | 依赖版本一致性检测 |
| [依赖安全治理](./dependency-security.md) | 三档处置、audit 门禁与快照 |
| [发布指南](./release.md) | fixed 版本、`pnpm change`、git-cliff、发版 |
| [CI/CD 与容器](./ci-cd.md) | 触发矩阵、薄镜像、buildx |
| [Knip：死代码](./knip.md) | 死代码检测、配置、已知局限 |
| [环境变量加密](./env-management.md) | dotenvx、多环境密钥、入职 |
| [Worktree](./worktree.md) | 新 worktree 补齐依赖 / 环境 |
| [参考仓 Z 对比](./reference-repo-comparison.md) | 基建差异 |
| [三端闭环验证](./three-end-closed-loop-verification.md) | 三件套证据、隔离 PG/Redis |
| [四端截图图库](./four-end-screenshot-gallery.md) | 四端基线 |
| [四端演示视频](./four-end-video-demos.md) | 四端流程录屏 |
| [Round5 四 SDK 审计](./sdk-audit-round5.md) | 审计、修复、打包与未做 |
| [Round6 实现摘要](./round6-native-rsa-exportkey.md) | native RSA、exportKey 等 |
| [架构待办事项](./architecture-todo.md) | 工程债 |

## 相关

- [ADR 索引](../adr/index.md) ｜ [归档：设计 / 计划 / 评审](../archive/index.md) ｜ [行业调研](../industry-research/)
