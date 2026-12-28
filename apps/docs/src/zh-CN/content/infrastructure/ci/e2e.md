---
docType: reference
owner: monorepo
---

# E2E 与全量集成测试（本地运行）

> **读这一页能回答**：为什么全链路 E2E 与全量 API / 集成 spec 不在 GitHub Actions 跑；本地怎么起数据栈、怎么跑 E2E 与 `test:integration`；证据放在哪、怎么脱敏。
> **权威边界**：E2E 编排与安全不变量在 [`apps/e2e/AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md) 与 `apps/e2e/scripts/run.ts`；本地操作手册见 [E2E 测试](/content/testing/e2e-testing) 与 [`apps/e2e/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/README.md)；集成测试见 [集成测试](/content/testing/integration-testing)。本页只说明重链路的运行边界与入口，不重复操作手册。

## 定位：重链路本地跑，GitHub CI 只留轻量门禁

GitHub Actions 不再运行需要真实后端 / 测试数据库 / 浏览器 / 独立服务进程的重链路套件：

- `ci.yml` 删除 DB-backed 的 `auth-api`（`pnpm -C apps/server test:security`）与 `server-e2e`（`pnpm -C apps/server test:server:e2e*`）两个 job；PR 门禁只保留静态质量门、受影响包单测、构建、OpenAPI / 契约与 miniapp headless runtime。
- 原 `E2E (nightly)` 工作流（`e2e.yml`：`prepare` + 按 profile 的 `e2e` 矩阵 + `integration` job）不在仓库 workflow 中。它承担的 Web E2E 各 profile 与全量 `test:integration` 全部在本地按需运行。

原因：这些套件单次运行分钟到小时级，依赖一次性 PG / Redis service 与解密后的 env，并会随数据 / 环境口径漂移而出现「CI 红但本地复现不了 / 本地绿而 CI 数据不同」的噪声；PR 门禁只保留能在普通 runner 上稳定、快速给出信号的检查。重链路仍保留完整命令、隔离与断言，只是触发面改为本地（以及发版前 checklist）。

## 本地运行 Web E2E

前置（详见 [E2E 测试](/content/testing/e2e-testing) 与 [`apps/e2e/AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md)）：

- default E2E 数据栈（独立 PG `5433` / Redis `6380`，由 `pnpm walnut e2e:stack:up` 或 compose 起；本机 WSL 常驻栈需保持一个隐藏会话）；
- `pnpm setup-env` 生成的 `apps/server/env-local/.env.stage`；
- 构建产物：workspace 包 dist、`pnpm walnut build:stage`（admin `dist-staging`）、`pnpm --filter @walnut/server build:stage`（server `dist-stage`）；
- Playwright Chromium（`pnpm --filter @walnut/e2e exec playwright install chromium`）。

常用入口：

| 目的                                                    | 命令                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 全量 E2E（default + pages + journey 等 project）        | `pnpm walnut e2e`                                                                        |
| 日常验收（default 面：smoke + risk + network + mobile） | `pnpm walnut e2e:default`                                                                |
| 单个 project                                            | `pnpm walnut e2e --project=journey`（smoke / risk / network / pages / journey / mobile） |
| 命名 stack profile                                      | `E2E_STACK_PROFILE=journey pnpm walnut e2e --project=journey`                            |
| 强制重建基线                                            | `pnpm --filter @walnut/e2e e2e -- --rebuild-baseline`                                    |

命名 stack profile 的库名 / 端口 / 基线目录 / IP 段由 [`apps/e2e/scripts/stack-profiles.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/stack-profiles.ts) 拥有（`smoke` / `risk` / `network` / `pages` / `journey`）；`mobile` 是 device profile（Pixel 7 视口 / UA），共用 `default` 栈。一轮 run 的硬顺序是：全局锁 → profile 锁 → preflight → 基线决策（restore 或 prepare + seal）→ Redis 设备键对账 → `stack-info` → Playwright。`E2E_SKIP_BASELINE=1` 只是本地排查基线问题的逃生口，不写进任何 workflow。

## 本地运行全量集成与真实进程 e2e

前置：本机 PG（`127.0.0.1:5432` / Redis `6379`，如 dev 栈）+ 解密后的 `env-local`；集成测试自行创建隔离库并租用 Redis 逻辑库，清理只用 `SCAN` / `UNLINK`，**不执行 `FLUSHDB` / `FLUSHALL`**。

| 套件                                                 | 本地命令                                                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| DB-backed 授权安全子集（原 `auth-api`）              | `pnpm -C apps/server test:security`                                                                        |
| 全量 API + 集成 spec（原 nightly `integration` job） | `pnpm -C apps/server test:integration`                                                                     |
| 真实进程 e2e（dist 子进程 + 真实 HTTP）              | `pnpm -C apps/server test:server:e2e`；另有 `:entry` / `:all` / `:default-deny` / `:admin-native` 专用脚本 |

真实进程 e2e 需要先构建出 dist（`pnpm exec turbo run build --filter=@walnut/server...`）；每轮自建 `walnut_admin_e2e_*` 库并租用 Redis 逻辑库，不碰开发库。隔离库 / Redis 租约 / seed 与 teardown 见 [集成测试](/content/testing/integration-testing)。

## 证据与脱敏

- 本地运行产物在 `apps/e2e/test-results/`（`junit.xml`、`results.json`、脱敏 `backend.log`）、`apps/e2e/playwright-report/` 与各 profile 目录 `.e2e/<profile>/`；这些目录 gitignored，**只留本机**，不得上传公开位置（trace / 截图 / HTML 报告含请求头与响应体）。
- E2E 的 `backend.log` 在落盘前经 `apps/e2e/lib/redact.ts` 逐行脱敏；`redact-log.ts` 可对既有日志整份原子重写。诊断文件按 `apps/e2e/AGENTS.md` 的严格 allow-list 取用。
- GitHub Actions 不再上传 `e2e-stage-bundle` 或 `e2e-diagnostics-<profile>` artifact；原先的 artifact 契约随 `e2e.yml` 一并移除。录屏 / 验收证据仍按 [证据与视频归档](/content/testing/evidence) 与各端录制脚本落本地 `verification-artifacts/`。

## 与 CI 的分工

- PR CI 只跑 `ci.yml` 的轻量门禁（`quality` / `miniapp-runtime` / `build` / `openapi` / `e2e-affected`），详见 [ci.yml：质量门、构建与契约](/content/infrastructure/ci/ci)。
- 改动面涉及真实后端、数据库、会话 / 授权、端到端链路时，**合并前在本地补跑**对应重链路并在 PR 说明里附命令与结果；PR 绿灯不代表这些套件跑过。
- 本地先对齐轻门禁：`pnpm prepush`（静态 + 全包单测）、`pnpm walnut ci:local`（构建类步骤）；再按需跑 `test:security` / `test:integration` / `test:server:e2e*` / `pnpm walnut e2e`。

## 失败排查

| 现象                                                     | 优先检查                                                                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Web E2E 起不来 / preflight 失败                          | 数据栈（5433 / 6380）是否健康、env-local 是否解密、stage 产物是否已构建、4173 / 3001 是否被旧进程占用。                        |
| 基线 restore 退出码 2                                    | 看 `[e2e/baseline]` 日志：manifest 的 profile / database / dataKey / sha 校验失败会直接说明原因；按提示 `--rebuild-baseline`。 |
| `test:integration` / `test:security` 报缺 env 或连不上库 | 是否在本机 PG(5432) / Redis(6379) 已起且 `env-local` 已解密；隔离库与 Redis 逻辑库租约由 globalSetup 管理，不要手工重用库名。  |
| 真实进程 e2e dist 新鲜度守卫失败                         | 先重新 `pnpm exec turbo run build --filter=@walnut/server...`，确认 dist 在源码之后写盘。                                      |
| 全量 E2E 超时 / flaky                                    | 按 `apps/e2e/AGENTS.md`：先看隔离、时序、协议，再考虑 `quarantine.json`（owner + reviewAt + issue）；不要用 `retries` 洗绿。   |

## 依据

- nightly E2E 工作流（`e2e.yml`：prepare / 按 profile 的矩阵 / integration）与 `ci.yml` 的 `auth-api` / `server-e2e` job 不在仓库 workflow 中（重链路移出 GitHub Actions）；`e2e-workflow-hardening.test.ts` 同步删除。
- `apps/server/package.json` 的 `test:security` / `test:integration` / `test:server:e2e*` 脚本、`apps/e2e` 的 profile / 基线 / 脱敏实现全部保留。
- 关键文件：[`apps/e2e/scripts/run.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/run.ts)、[`apps/e2e/scripts/stack-profiles.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/stack-profiles.ts)、[`apps/e2e/scripts/baseline.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/baseline.ts)、[`apps/e2e/playwright.config.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/playwright.config.ts)、[`apps/server/package.json`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/package.json)。

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [ci.yml](/content/infrastructure/ci/ci) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [集成测试](/content/testing/integration-testing) ｜ [证据与视频归档](/content/testing/evidence) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [环境管理](/content/monorepo/env-management) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd)
