---
docType: error-code
owner: auth
---

# 错误码总览

> **定位**：错误码的入口：每个码的语义、三套端表现、证据索引与未覆盖清单。
> **读者**：前后端、测试、协作方。
> **权威边界**：错误码定义以 `@walnut/contract` 为代码真源；客户端处置以集中策略表为准；本页只做索引。

## 读法

错误码分三层，语义只写一次：

| 层   | 回答什么                                              | 页面                 |
| ---- | ----------------------------------------------------- | -------------------- |
| 目录 | 码的语义、`meta`、可重试性、客户端动作                | `catalog`（接入中）  |
| 行为 | 三套端分别怎么表现：toast / 弹层 / 路由 / 静默 / 清态 | `behavior`（接入中） |
| 证据 | 每个码 × 端 的截图 / 视频 / console / 网络 / 路由证据 | `evidence`（接入中） |

**三套端** = Web+Desktop 共用一套 / 小程序 / APP。三套端共享策略与错误码，不共享 UI。无 UI 变化的码用 console、网络响应、路由变化或代码行为作证据，不伪造 UI。

## 当前可读的过渡入口

错误码全量目录与三套端行为矩阵由错误码线落位；过渡期先看下列现行页：

| 主题                       | 现行入口                                                               |
| -------------------------- | ---------------------------------------------------------------------- |
| 认证与权限错误码语义       | [认证与权限错误码目录](/content/backend/permissions/error-codes)       |
| 四端错误码决策矩阵         | [四端错误码决策矩阵](/content/backend/permissions/error-code-matrix)   |
| 守卫链、请求安全与失败模式 | [设备与请求安全](/content/backend/permissions/request-security)        |
| 认证故障排查               | [测试与故障排查](/content/backend/permissions/testing-troubleshooting) |
| 流程与分支                 | [流程总览](/content/flows/)                                            |

## 本章将包含

- `catalog`：全量码 + 语义 + `meta` + 可重试性 + 客户端动作；与契约逐条对账。
- `behavior`：三套端行为矩阵（Web+Desktop / 小程序 / APP）。
- `evidence`：由 manifest 生成的证据索引 + 未覆盖表；媒体在 `apps/docs/src/public/media/` 的 `errors/` 子目录。
- `evidence.manifest.json`：`code` / `surface` / `kind` / `scenario` / `files[]` / `covers` / `asOf` / `redacted`。

覆盖规则：需要 UI 的码 × 三套端都要有截图或视频；无 UI 的码给 console / network / route / code 证据。缺的列入「未覆盖」，不算通过。

## 相关

[流程总览](/content/flows/) ｜ [测试总览](/content/testing/) ｜ [权限与安全](/content/backend/permissions/) ｜ [ADR 索引](/content/adr/)
