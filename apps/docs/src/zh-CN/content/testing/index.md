---
docType: testing
owner: testing
---

# 测试总览

> **定位**：测试策略、三套端分工、一推一测试、真机验证与证据的入口。
> **读者**：贡献者、评审、发版者。
> **权威边界**：门禁清单以 `tooling/scripts/src/ci/prepush.ts` 与 `.github/workflows/` 为准；本页写判据与解释。

## 结论（三套端）

- **Web+Desktop**：一套业务测试（Playwright 驱动 admin UI）；Desktop 壳只留壳层单测与最小 Electron smoke。
- **小程序**：一套运行时测试 + 微信开发者工具 / automator 验证。
- **APP**：一套单元 / 集成 + Android AVD 真机验证。
- 服务端、共享包、工具链是**共享底座**，不称第 4 套端。

## 金字塔与职责

| 层          | 负责什么                                               | 跑在哪                       | 入口                                                 |
| ----------- | ------------------------------------------------------ | ---------------------------- | ---------------------------------------------------- |
| 功能 / 单测 | 纯函数、组件、store、SDK 机制                          | 各包 `vitest`                | 包内 `src/**/*.test.ts`                              |
| 集成 / API  | 服务端接口、契约、守卫、数据库与 Redis                 | 隔离库 + Redis 前缀          | 服务端 `test/`；`test:integration` / `test:security` |
| 端到端      | 登录、签名、会话、关键页面与错误码表现                 | Web / Desktop / 小程序 / AVD | `apps/e2e`、各端测试目录                             |
| 真机 / 手工 | 真机兼容、系统键盘、Keystore、通知等自动化覆盖不到的面 | 真机 / 模拟器 / DevTools     | 真机验证页                                           |

## 一推一测试

「一推一测试」= **pre-push 门禁 + PR CI 每次推送都跑**（含 runtime / security / server-e2e 等），不是只靠某一次夜间全量。门禁表真源是 `tooling/scripts/src/ci/prepush.ts`；这里只写判据，不复述整表。

- 本地：`pnpm prepush`（并行跑，每段报耗时；失败时整段回放输出）。
- CI：quality / test 等 job 按 `.github/workflows/ci.yml` 触发。
- 文档门禁：`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `lint:doc-norm` / `build:docs`。

## 当前可读的过渡入口

测试章节由测试线落位；下列现行页覆盖对应主题：

| 主题             | 现行入口                                                                    |
| ---------------- | --------------------------------------------------------------------------- |
| 后端测试与夹具   | [测试与夹具](/content/backend/testing)                                      |
| 认证故障排查     | [测试与故障排查](/content/backend/permissions/testing-troubleshooting)      |
| 三端闭环手工验证 | [三端闭环验证手册](/content/monorepo/three-end-closed-loop-verification)    |
| 四端截图证据     | [四端基线截图与关键节点图库](/content/monorepo/four-end-screenshot-gallery) |
| 四端演示视频     | [四端演示视频](/content/monorepo/four-end-video-demos)                      |
| 流程与错误码     | [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/)               |

## 本章将包含

| 页面                         | 回答什么                                            |
| ---------------------------- | --------------------------------------------------- |
| `strategy`                   | 测试金字塔、分层职责、目录与命名                    |
| `surfaces`                   | 三套端测试架构：Web+Desktop / 小程序 / APP 各跑什么 |
| `functional` / `integration` | 功能测试与集成测试怎么组织、怎么跑                  |
| `gates`                      | 一推一测试：pre-push / PR CI / nightly 各跑什么     |
| `real-device`                | 真机验证：DevTools / AVD / Playwright / 桌面壳      |
| `evidence`                   | 证据与视频归档、脱敏、索引                          |
| `troubleshooting`            | 常见失败与排障                                      |
| `adding`                     | 如何新增测试、夹具与隔离约定                        |

## 相关

[流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) ｜ [文档怎么更新](/content/start/contributing) ｜ [报告](/content/reports/)
