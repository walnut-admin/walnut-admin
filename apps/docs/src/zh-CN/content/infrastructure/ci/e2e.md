---
docType: reference
owner: monorepo
---

# E2E（nightly）工作流

> **读这一页能回答**：`e2e.yml` 何时触发；`prepare`、`e2e` 矩阵与 `integration` 如何分工；stage bundle、基线缓存与诊断 artifact 各装什么；密钥与脱敏边界在哪；失败先查哪一段。
> **权威边界**：workflow 事实以 [`.github/workflows/e2e.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/e2e.yml) 为准；E2E 编排与安全不变量在 [`apps/e2e/AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md)；测试体系与本地运行方式见 [E2E 测试](/content/testing/e2e-testing)，证据口径见 [证据与视频归档](/content/testing/evidence)。本页只讲 CI 编排，不重复本地操作手册。

## 定位与边界

`E2E (nightly)` 是周期性证据工作流，负责在 GitHub-hosted runner 上跑完整跨端链路，并把全量 API / 集成 spec 纳入常态回归。它**不进 PR 门禁**：PR 的 `quality` 等阻塞项在 `ci.yml` 里（见 [CI 流程总览](/content/infrastructure/ci/)）；`e2e-affected` 只输出受影响计划，不执行用例（见 [一推一测试](/content/testing/one-push-one-test)）。

工作流按职责分为以下部分：

- `prepare`：唯一做安装、解密与构建的 job；成功后上传 `e2e-stage-bundle`。
- `e2e`：按 profile 展开的矩阵 job，`needs: prepare`，下载 bundle 后跑 `pnpm walnut e2e --project=<profile>`。
- `integration`：独立 job，自建 PG / Redis service，在 `apps/server` 下跑全量 `pnpm test:integration`；不依赖 `prepare`，也不跑 Playwright。

`prepare` 失败时矩阵按 `needs` 全体跳过；`integration` 仍独立运行。矩阵内 `fail-fast: false`，一个 profile 红不影响其余 profile。

## 触发、权限与并发

| 项                  | 行为                                                  |
| ------------------- | ----------------------------------------------------- |
| `schedule`          | cron `0 19 * * *`（UTC 19:00，约北京次日 03:00）      |
| `workflow_dispatch` | 无自定义 inputs，Actions 页手动触发                   |
| `permissions`       | 仅 `contents: read`                                   |
| `concurrency`       | 固定 group `e2e-nightly`，`cancel-in-progress: false` |

并发组覆盖 `prepare`、矩阵与 `integration`：`cancel-in-progress: false` 不取消正在运行的 run，避免半途杀掉一轮后留下设备行 / Redis 键污染下一次读数；但同组只保留一个 running 与一个 pending，新来的 pending 会取消旧的 pending，连续触发不保证每次都执行。

密钥只有仓库 Secret `ENV_KEYS`（内容为 `.env.keys` 全文）。`prepare` 与矩阵把它绑到 job 级 `env.ENV_KEYS`，在 shell 里判断非空；`integration` 绑定 job 级 `env.DOTENVX_KEYS`，再用 `env.DOTENVX_KEYS != ''` 控制 step 是否执行。**`secrets` 上下文不能出现在 step / job 的 `if` 里**，否则 workflow 会被判非法、启动即 0 个 job；写法与理由见 [环境管理](/content/monorepo/env-management) 和 [CI/CD 与容器构建](/content/monorepo/ci-cd)。

## 流程图

```mermaid
flowchart TB
  T["触发：schedule UTC 19:00 或 workflow_dispatch"] --> PREP

  subgraph PREP["prepare：构建与中转"]
    direction TB
    P1["checkout fetch-depth 0 → pnpm install"] --> P2["解密 ENV_KEYS → pnpm build"]
    P2 --> P3["walnut build:stage 与 server build:stage"]
    P3 --> P4["data-key.ts 计算 cache-key"]
    P4 --> P5["上传 e2e-stage-bundle，保留 1 天"]
  end

  PREP -->|needs 成功| MAT

  subgraph MAT["e2e 矩阵：fail-fast false"]
    direction TB
    M1["每个矩阵项独立 runner 与 services"] --> M2["install → 解密 → download bundle → verify layout"]
    M2 --> M3["安装 Chromium → 设置 Redis 口令"]
    M3 --> M4["恢复基线缓存 → pnpm walnut e2e --project=profile"]
    M4 --> M5["redact backend.log → 上传诊断 artifact"]
  end

  T --> INT["integration：独立 job，不依赖 prepare"]
  INT --> I1["services：PG 5432 与 Redis 6379"]
  I1 --> I2["install → Require ENV_KEYS secret fail closed"]
  I2 --> I3["条件解密 env → 设置 Redis 口令"]
  I3 --> I4["pnpm test:integration，working-directory 为 apps/server"]
```

## 矩阵：stack profile 与 device profile

矩阵用 `include` 显式列出每个 job 的 `profile`、`stack_profile` 与 `artifact_dir`：

| `matrix.profile` | `E2E_STACK_PROFILE` | 基线 / 运行态目录 `artifact_dir` |
| ---------------- | ------------------- | -------------------------------- |
| `smoke`          | `smoke`             | `.e2e/smoke`                     |
| `risk`           | `risk`              | `.e2e/risk`                      |
| `network`        | `network`           | `.e2e/network`                   |
| `pages`          | `pages`             | `.e2e/pages`                     |
| `journey`        | `journey`           | `.e2e/journey`                   |
| `mobile`         | `default`           | `.e2e`                           |

`smoke` / `risk` / `network` / `pages` / `journey` 是 **stack profile**，与同名 Playwright project 1:1；`mobile` 是 **device profile**（Pixel 7 视口 / UA），共用 `default` 栈，不是新的 stack profile。库名、端口、IP 段与基线目录的唯一真源是 [`apps/e2e/scripts/stack-profiles.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/stack-profiles.ts)，完整对照表见 [E2E 测试](/content/testing/e2e-testing)。

命名 profile 若收到别的 `--project`，`run.ts` 会在动锁 / 动库前按退出码 2 拒绝；CI 里每项固定 `--project=<matrix.profile>`。`mobile` 走 `default` profile，所以 `resolveProfileTestArgs` 原样放行 `--project=mobile`。

## prepare：唯一构建点

`prepare (build + stage bundle)` 的步骤顺序即依赖顺序：

1. **checkout 与安装**：`fetch-depth: 0`；`pnpm install --frozen-lockfile`；Node 版本与 pnpm 版本分别由 `setup-node`、`pnpm/action-setup` 固定。
2. **解密**：检查 job 级 `ENV_KEYS` 非空 → 写 `.env.keys` → `pnpm setup-env` → `rm -f .env.keys`。必须在构建前完成：admin 的 `VITE_*` 与后端 stage 的 OPAQUE / cookie / JWT 根密钥来自 `env-local/`。`env-local/` 不进 artifact，矩阵各自重新解密。
3. **全量构建**：`pnpm build` 先产出 workspace 包的 dist（其中 `@walnut/utils`、`@walnut/contract` 的 CJS dist 是 E2E 的硬前置，也是 dataKey 计算的隐式前置）。
4. **两处 stage**：`pnpm walnut build:stage` 构建 admin `dist-staging`；`pnpm --filter @walnut/server build:stage` 构建 server `dist-stage`。
5. **计算 cache-key**：`node apps/e2e/scripts/data-key.ts --cache-key` 的 stdout 必须只有 `v<清单格式版本>-<dataKey>`。空输出会让 job 失败，防止 matrix 拼出“不看数据”的空缓存键；结果写入 job output `cache-key`。
6. **上传 stage bundle**：artifact 名 `e2e-stage-bundle`，保留 1 天，`if-no-files-found: error`，`include-hidden-files: true`。

### stage bundle 的内容契约

上传路径是下面列出的目录；多路径上传时 artifact 保留相对最近公共祖先（仓库根）的目录结构，矩阵解到 `.` 即可落回原位：

```text
apps/admin/dist-staging/
apps/server/dist-stage/
packages/platform-any/utils-core/dist/
packages/platform-any/contract/dist/
packages/platform-any/sdk/sign/dist/
packages/platform-any/sdk/crypto/dist/
```

这些路径是运行时硬前置：admin `index.html` 是静态代理的入口；server 的 `dist-stage/apps/api/src/main.js` 是 `start:stage` 的入口；utils / contract 的 CJS dist 供 `lib/protocol` 的 `require` 消费；sign / crypto SDK 的 ESM dist 由 server runtime 直接 import。缺任何一项时，矩阵的 **Verify stage bundle layout** 会用明确路径报错，避免退化成 webServer 启动失败与 Playwright 超时。

bundle 里**没有** `env-local/`、`.env.keys` 或任何密钥。它只含公开前端包、后端编译产物与仓库内可见的 workspace dist。

### dataKey 与基线键

`cache-key` 由 [`data-key.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/data-key.ts) 计算，只取决于 `E2E_DATA_PATHS` 的 HEAD 树哈希，与 profile 无关；数据路径有未提交改动时 restore 另行拒绝。数据路径清单的唯一真源是 [`e2e-data-paths.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/e2e-data-paths.ts)：seed、migration、prepare-db，以及 seed 装载 / 口令 / app key 相关工具文件。

矩阵侧缓存键的组成是：

```text
e2e-baseline-<matrix.profile>-<prepare.outputs.cache-key>
# 其中 cache-key = v<manifestVersion>-<dataKey>
```

缓存路径只包含当前 profile 的三件套：`baseline.dump`、`baseline.manifest.json`、`baseline.credentials.json`。只做精确 key，**不用 restore-keys / 前缀兜底**。

## e2e 矩阵 job

### 服务与步骤

每个矩阵 job 都有独立的 checkout、独立 runner 与独立 services，天然隔离：

- `postgres:19-alpine`：映射 `5433:5432`，带 `pg_isready` 健康检查；`POSTGRES_DB` 只是 service 的初始库，prepare-db 会按 profile 建 `walnut_e2e_<profile>`。镜像名必须与 [`pg-container.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/pg-container.ts) 的 `CI_PG_IMAGE` 保持同步，否则 CI 里按镜像解析容器会失败。
- `redis:8-alpine`：映射 `6380:6379`，健康检查写成带口令与无口令两条 `ping` 的兜底；容器起来后由 **Set redis password** 按镜像名找到容器并 `CONFIG SET requirepass` 设上固定测试口令。

`services` 键已支持 `command:`（`ci.yml` 的 Redis service 在用）；actionlint 的内置 schema 尚未跟上，仓库在 [`.github/actionlint.yaml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actionlint.yaml) 里只对 `ci.yml` 开了窄豁免。e2e 与 integration 保留容器启动后 `CONFIG SET` 的既有实现，这是刻意保留（两种方式行为等价），不是能力限制。

这些端口与固定口令是**本机测试栈的固定明文**，不是 secret，但必须与 [`apps/e2e/scripts/env.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/env.ts) 逐字一致。

矩阵步骤依次为：checkout（`fetch-depth: 0`，产物新鲜度与基线漂移都读 git）→ pnpm / Node setup → `pnpm install --frozen-lockfile` → 解密 `ENV_KEYS` → `actions/download-artifact` 下载 `e2e-stage-bundle` 到 `.` → **Verify stage bundle layout** → `pnpm --filter @walnut/e2e exec playwright install --with-deps chromium` → 设置 Redis 口令 → 恢复基线缓存 → 跑用例 → 脱敏 → 上传诊断。

浏览器**不缓存**，每个 runner 每次安装：浏览器依赖 runner 系统库，缓存损坏造成的假红排查成本高于下载时间。

### 基线缓存与全量 prepare 兜底

**Restore baseline cache** 用 `actions/cache` 恢复当前 matrix.profile 的三件套。命中 ⇒ `ensureTestDatabase()` 校验 manifest 的 `profile` / `database` / `dataKey` / 文件 sha 与字节数后 restore；未命中（首跑、profile 不同或 dataKey 变化）⇒ 全量 prepare + seal，job 成功后由 `actions/cache` 的 post 步骤保存。缓存只是加速，不是信任来源：manifest 校验失败会按退出码 2 拒绝继续。

封板语义（快照包含迁移 + seed + 提升 root + CAP 放宽后的库内数据；运行态重置每轮重做）与 `--rebuild-baseline` 的本地用法见 [E2E 测试](/content/testing/e2e-testing) 与 [`apps/e2e/AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md)。`E2E_SKIP_BASELINE` 只作为**本地排查逃生口**保留：`run.ts` 读取它，忽略基线、全量 prepare、不封板。workflow 不设置它，CI 只走基线路径（缓存 + 未命中全量 prepare 兜底）。

`pnpm walnut e2e --project=<profile>` 的 run 级顺序是硬约束：全局 advisory lock → profile 锁 → preflight → 基线决策（restore 或 prepare + seal）→ Redis 设备键对账 → `stack-info` → Playwright。CI 每个 job 的 PG / Redis 实例独立，锁只在本 runner 内有意义；本地并发 profile 仍由全局锁串行。

### 产物脱敏与诊断 artifact

后端日志主路径在 [`start-backend.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/start-backend.ts) 落盘前逐行用 [`lib/redact.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/lib/redact.ts) 脱敏。**Redact backend log (defense in depth)** 在 `if: always()` 下再用 [`redact-log.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/redact-log.ts) 对 `apps/e2e/test-results/backend.log` 整份原子重写；文件不存在视为这一轮没有该日志并正常退出。

诊断 artifact 名为 `e2e-diagnostics-<profile>`，保留 7 天，`include-hidden-files: true`（`.e2e` 是点目录），**严格 allow-list**：

```text
apps/e2e/test-results/junit.xml
apps/e2e/test-results/results.json
apps/e2e/test-results/backend.log
apps/e2e/<artifact_dir>/stack.json
apps/e2e/<artifact_dir>/baseline.manifest.json
```

上传步骤的条件是 `always()` 且 `steps.redact.outcome == 'success'`：兜底脱敏失败时整份 artifact 不传（宁可少 artifact，不可泄露）。以下内容**绝不上传**：Playwright trace、失败截图、HTML report、视频（其中 trace / 截图 / HTML 含请求头与响应体，可能有 token、cookie）；`env-local/`、`.env.keys`、`baseline.credentials.json` 与 `baseline.dump` 也不在列表里。`e2e-stage-bundle` 是构建产物中转，不是诊断材料；两者不要混用。

## integration job

`integration (full API + int specs)` 与 E2E 矩阵完全解耦，自建 PG / Redis service：PG `postgres:19-alpine` 映射 `5432:5432`；Redis `redis:8-alpine` 映射 `6379:6379`，容器起来后用 `CONFIG SET requirepass` 设置与解密后 `APP_REDIS_PASS` 一致的固定测试口令（保留原因见上文 services 说明）。

步骤：checkout → setup / install → **Require ENV_KEYS secret (fail closed)** → 条件解密 → 设置 Redis 口令 → `working-directory: apps/server` 下运行 `pnpm test:integration`。`ENV_KEYS` 经 job 级 `env.DOTENVX_KEYS` 绑定；守卫步骤只在 `env.DOTENVX_KEYS == ''` 时执行，打印 `::error::` 并 `exit 1`。解密使用 composite action [`.github/actions/decrypt-env`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actions/decrypt-env/action.yml)，把 keys 写入 `.env.keys`、跑 `pnpm setup-env`、立即删除 `.env.keys`；`Decrypt environment files` 与 `Full integration suite (DB-backed)` 只在 `env.DOTENVX_KEYS != ''` 时执行。

**缺 Secret 的语义（fail-closed）**：`ENV_KEYS` 未配置时，守卫步骤让 integration job 直接失败；`schedule` 与 `workflow_dispatch` 同口径，不会出现“notice 后仍绿”。守卫的判据绑定在 job 级 env 上，`secrets` 上下文没有进入 `if`。`test:integration` 的隔离库、Redis 逻辑库租约、seed 与 teardown 见 [集成测试](/content/testing/integration-testing)。该 job 无 retry，失败即红。

## 关键不变量与安全约束

- **密钥不进 artifact**：bundle 只含构建产物；每个矩阵 job 自己解密 `env-local/.env.stage` 供后端运行时使用。`ENV_KEYS` 只存在于 job 级 env 与 runner 本地，解密后立即删除 `.env.keys`。
- **密钥不进 `if`**：所有条件判断都先绑定到 job 级 `env`，再在 shell 或 step `if: env.X != ''` 里判断。
- **构建只做一次**：只有 `prepare` 跑 `pnpm build` 与两处 stage；矩阵只消费 bundle。`prepare` 红 ⇒ 矩阵全体 skip。
- **bundle 布局是硬契约**：allow-list 内的目录缺一不可；矩阵先验证再安装浏览器 / 跑用例。
- **缓存键与数据绑定**：`(profile, manifestVersion, dataKey)` 唯一决定缓存；manifest 还校验 profile / database 与文件 sha，跨 profile 的 dump 即使被拷进目录也 restore 不了。
- **artifact 严格 allow-list 且脱敏 fail-closed**：只允许 allow-list 内的诊断文件；redact 不成功就不上传；trace / 截图 / HTML / 视频只留 runner 本地。
- **失败隔离**：矩阵 `fail-fast: false`；`integration` 不与 `prepare` 串联；nightly 并发组不取消在途（`cancel-in-progress: false`：同组只保留一个 running 与一个 pending，新来的 pending 取消旧的 pending）。
- **integration 缺 Secret fail-closed**：`ENV_KEYS` 未配置时 `Require ENV_KEYS secret (fail closed)` 明确 `exit 1`，schedule 与 workflow_dispatch 同口径；绿灯意味着 Secret 存在且 suite 实际执行。
- **固定测试口令不是 secret**：PG / Redis 的测试口令与端口由 `env.ts` / `stack-profiles.ts` 拥有，workflow 只做镜像同步；不要把它们当成生产凭据复用。

## 失败排查

| 现象                                                          | 优先检查                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 矩阵 job 全部 skipped                                         | `prepare` 是否失败；先看 prepare 的 install / decrypt / build / stage 日志。                                                                     |
| `缺少 ENV_KEYS secret`                                        | 仓库 Secret `ENV_KEYS` 是否配置；prepare、矩阵解密与 integration 的 fail-closed 守卫都会显式报错。                                               |
| `stage bundle 缺 <路径>`                                      | 对比 prepare 的 upload 多路径与矩阵 download 的 `path: .`；确认对应 stage 构建步骤成功。                                                         |
| webServer 180s 超时 / 模块找不到                              | 先看 **Verify stage bundle layout** 与 preflight；bundle 路径是否齐全。                                                                          |
| 基线总是 miss / 每次全量重建                                  | `dataKey` 是否随数据路径变化；`prepare` 的 `Compute baseline cache key` 输出是否为空；cache 是否被跳过或 post 保存失败。                         |
| 基线 restore 退出码 2                                         | 看 `[e2e/baseline]` 日志：manifest 的 profile / database / dataKey / sha 校验失败会直接说明原因；本地用 `--rebuild-baseline`，CI 重跑 workflow。 |
| Redis `AUTH` / 连不上                                         | **Set redis password** 是否找到 `redis:8-alpine` 容器并成功 `CONFIG SET`；口令必须与 `env.ts` 的 `E2E_REDIS_PASS` 一致。                         |
| 找不到 PG service 容器                                        | `services.postgres.image` 是否仍为 `postgres:19-alpine`；`pg-container.ts` 仅在 `CI=true` 时按该镜像解析。                                       |
| 诊断 artifact 没上传                                          | **Redact backend log** 的 outcome 是否为 success；上传条件显式要求它成功。                                                                       |
| integration 跑在 `Require ENV_KEYS secret (fail closed)` 失败 | 仓库 Secret `ENV_KEYS` 未配置或为空；schedule 与 workflow_dispatch 同样 fail-closed，配置 Secret 后重跑。                                        |
| integration 失败且无 retry                                    | 看 `test:integration` 输出与 globalSetup 的 PG / Redis 连接；隔离库与租约机制见 [集成测试](/content/testing/integration-testing)。               |

## 证据与源码

| 依据                                                                                                                                                                                                                                   | 用途                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [`.github/workflows/e2e.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/e2e.yml)                                                                                                                        | 触发、权限、并发、job 与步骤、cache / artifact 契约       |
| [`.github/actions/decrypt-env/action.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actions/decrypt-env/action.yml)                                                                                              | integration 的 composite 解密步骤                         |
| [`apps/e2e/scripts/run.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/run.ts)                                                                                                                            | 一轮 run 的锁定、preflight、基线与 Playwright 顺序        |
| [`apps/e2e/scripts/stack-profiles.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/stack-profiles.ts)                                                                                                      | profile 的库 / 端口 / 基线目录 / IP 段 / 锁 key 真源      |
| [`apps/e2e/scripts/data-key.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/data-key.ts)                                                                                                                  | dataKey 与 `--cache-key` 输出形态                         |
| [`apps/e2e/scripts/e2e-data-paths.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/e2e-data-paths.ts)                                                                                                      | 参与 dataKey 的数据路径清单                               |
| [`apps/e2e/scripts/baseline.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/baseline.ts)                                                                                                                  | restore / prepare + seal 决策与校验                       |
| [`apps/e2e/scripts/baseline-manifest.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/baseline-manifest.ts)                                                                                                | 封板清单形态与字段校验                                    |
| [`apps/e2e/scripts/pg-container.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/pg-container.ts)                                                                                                          | CI 按镜像解析 PG service；dump / restore 容器执行层       |
| [`apps/e2e/scripts/preflight.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/preflight.ts)                                                                                                                | env、产物、浏览器、容器、PG / Redis 与端口检查            |
| [`apps/e2e/scripts/env.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/env.ts)                                                                                                                            | 测试栈端口 / 口令 / 库名安全闸与产物路径常量              |
| [`apps/e2e/scripts/start-backend.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/start-backend.ts)                                                                                                        | 后端日志主路径写入前脱敏                                  |
| [`apps/e2e/scripts/redact-log.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/redact-log.ts) 与 [`apps/e2e/lib/redact.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/lib/redact.ts) | 兜底脱敏与脱敏规则                                        |
| [`apps/e2e/playwright.config.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/playwright.config.ts)                                                                                                                | project / reporter / webServer 配置；junit 与 json 的定位 |
| [`apps/server/package.json`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/package.json)                                                                                                                          | `build:stage` 与 `test:integration` 入口                  |

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [证据与视频归档](/content/testing/evidence) ｜ [集成测试](/content/testing/integration-testing) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [环境管理](/content/monorepo/env-management) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd)
