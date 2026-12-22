---
docType: reference
owner: backend
---

# 后端文档总览

> 本目录收 `apps/server` 的规范、模块设计与权限安全专题。改后端代码前先读
> [`apps/server/AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/AGENTS.md)
> （常驻规矩）与 [后端架构与模块结构](./architecture.md)。

## 从这里开始

| 文档                                                                            | 主题                             |
| ------------------------------------------------------------------------------- | -------------------------------- |
| [介绍](./introduction.md)                                                       | 后端模块与背景                   |
| [后端架构与模块结构](./architecture.md)                                         | 目录结构、模块骨架与 Entity 注册 |
| [DTO 与装饰器](./dto.md)                                                        | DTO 两条硬规矩与装饰器约定       |
| [PostgreSQL 事务](./transactions.md)                                            | 事务边界与 `em` 透传             |
| [环境配置](./configuration.md)                                                  | 环境变量加载与配置项             |
| [代码风格](./code-style.md)                                                     | 后端编码约定                     |
| [代码文档（compodoc）](./code-doc.md)                                           | 本地生成的代码结构视图           |
| [跨域](./cors.md)                                                               | CORS 配置与白名单                |
| [数据库与初始化数据](./postgresql.md)                                           | PostgreSQL 连接与 seed           |
| [测试与夹具（集成库 / Redis / 账号矩阵）](/content/testing/integration-testing) | 测试基建、夹具与账号矩阵         |
| [数据模型与表设计（PostgreSQL）](./schema.md)                                   | 表结构与关系总览                 |

## 模块与专题

- [模块设计总览](./modules/index.md) —— 按业务域拆分的模块设计、接口表与关键流程。
- [权限与安全](./permissions/index.md) —— 按安全域重组的认证 / 授权 / 数据权限手册。
- [评审总览](/content/reports/review/) —— 后端系统性 review 与工程记录入口。

## 相关

- [Monorepo 架构](/content/monorepo/) ｜ [ADR 索引](/content/adr/) ｜ [多端与路线图](/content/roadmap/)
