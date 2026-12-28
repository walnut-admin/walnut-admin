---
docType: reference
owner: monorepo
---

# ci.yml：质量门、构建与契约

> **读这一页能回答**：`ci.yml` 何时触发；哪些 job 独立运行、谁 `needs` 谁；静态门禁、构建、OpenAPI 与契约工具链各查什么；为什么真实后端 / 测试数据库的集成测试与 E2E 不在 GitHub CI；密钥与 fork PR 的边界在哪；红灯先看哪一段。
> **权威边界**：触发、权限、job 依赖与步骤以 [`.github/workflows/ci.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/ci.yml) 为准；本地命令实现以 `tooling/scripts/src/lib/commands.ts` 与 `tooling/scripts/src/ci/` 为准。本页解释编排，不复制 workflow YAML；总览与统一约定见 [CI 流程总览](/content/infrastructure/ci/)。

## 定位与边界

`ci.yml` 是合并前门禁：`push` 到 `main` 与所有 `pull_request` 都触发。它承担静态质量门、受影响包的 lint / 类型 / 测试、文档站死链与文档门禁、miniapp 真实编译 headless runtime、server 与共享包构建、有密钥时的 admin 构建 / 冒烟 / 产物去密、OpenAPI schema 漂移与契约工具链，以及只在 PR 上出现的非阻塞 E2E affected 提示。所有 job 都不声明 services、不连接 PG / Redis、不跑迁移。

**测试边界**：`ci.yml` 只跑「静态 + 单测 + 构建 + 契约 / 生成物漂移」，不触碰数据库。需要真实后端、PG / Redis 测试库、独立子进程或真浏览器的集成测试与全链路 E2E **不进 GitHub Actions**，由本地按需运行（见下一节）。`ci.yml` 不包含 DB-backed 的 `auth-api` / `server-e2e` job，仓库中也没有 nightly E2E 工作流。

它**不负责**容器镜像构建与推送、GitHub Release、部署；这些分别归 [release.yml](/content/infrastructure/ci/release) 与 [deploy.yml](/content/infrastructure/ci/deploy)。镜像分层、staging 与 post-verify 的设计深潜见 [CI/CD 与容器构建](/content/monorepo/ci-cd)。

依赖关系上只有 `build` 声明 `needs: quality`；其余 job 都没有 `needs`，彼此并行。`quality` 失败不会阻止其他独立 job 继续给出信号，但会让 `build` 整体跳过。除 `e2e-affected` 的 job 级 `if` 外，job 没有自定义条件；`ENV_KEYS` 相关的分支全部落在 step 级 `if` 与 shell 里。

## 本地运行的重链路（不在 GitHub CI）

以下套件依赖真实后端 / 测试数据库 / 子进程 / 浏览器，耗时分钟级且对数据与环境口径敏感；GitHub-hosted 的 PR CI 不再执行它们，本地按需运行并把读数写入证据：

| 套件                   | 本地命令                                                                                          | 说明                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| DB-backed 授权安全子集 | `pnpm -C apps/server test:security`                                                               | `apps/server/package.json` 的固定 spec 清单（授权矩阵 / visitor / key ring / refresh / QR / device / OTP / 多实例 / 清理等） |
| 全量 API + 集成 spec   | `pnpm -C apps/server test:integration`                                                            | 全部 `*.api-spec.ts` + `*.int-spec.ts`（隔离库 / Redis 逻辑库逐轮租用）                                                      |
| 真实 server 进程 e2e   | `pnpm -C apps/server test:server:e2e`（及 `:entry` / `:all` / `:default-deny` / `:admin-native`） | dist 起独立 Node 子进程 + 真实 HTTP + 真实 PG / Redis                                                                        |
| 全链路 Playwright E2E  | `pnpm walnut e2e`（或 `pnpm walnut e2e --project=<profile>`）                                     | 真实 Chromium × stage 前端 × 真实后端 × 隔离 PG(5433) / Redis(6380)；profile 见 [E2E 测试](/content/testing/e2e-testing)     |

这些命令、脚本与隔离机制保持不变；只是触发面从「GitHub PR / nightly」改为「本地（以及 release 前 checklist）」。详见 [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e) 与 [集成测试](/content/testing/integration-testing)。

## 触发、权限与并发

| 项   | 行为                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 触发 | `push` 到 `main`；任意 `pull_request`。没有 `schedule`、`workflow_dispatch` 或 tag 触发。                                                                           |
| 权限 | workflow 顶层 `contents: read`，没有 job 级覆盖；不申请写权限。                                                                                                     |
| 并发 | 并发组由 workflow 名与 `github.ref` 拼成，`cancel-in-progress: true`：同一 PR / 分支的新提交会取消在途 run，`main` 的 push 同样如此。                               |
| 超时 | 每个 job 各自声明 `timeout-minutes`（见下表）；没有 workflow 级超时。                                                                                               |
| 密钥 | 唯一显式消费的仓库 Secret 是 `ENV_KEYS`，只在 `build` 中绑定到 job 级 env `DOTENVX_KEYS`；`openapi`、`quality`、`miniapp-runtime` 与 `e2e-affected` 都不读 secret。 |

## 流程图

```mermaid
flowchart TB
  T["push main 或 pull_request"] --> Q["quality：静态门禁、循环依赖与 affected 检查"]
  T --> M["miniapp-runtime：真实编译与 headless runtime"]
  T --> B["build：server 与共享包构建"]
  T --> O["openapi：schema 漂移、契约与静态 parity（无 DB / 无 secret）"]
  T --> E["e2e-affected：仅 PR、非阻塞提示"]

  Q -->|needs 成功| B

  B --> B1["始终：server 与共享包构建"]
  B --> B2["有 ENV_KEYS：解密后忽略 admin 构建缓存并冒烟、去密"]
  B --> B3["无 ENV_KEYS：跳过 admin 相关步骤并留 notice"]

  O --> O1["始终：openapi:check:schema、契约 lint、源码 parity、oasdiff 校验、contract:diff"]
```

## 全部 job：needs 与条件

| job               | needs     | 运行条件                                              | 职责                                                                        |
| ----------------- | --------- | ----------------------------------------------------- | --------------------------------------------------------------------------- |
| `quality`         | 无        | 总是运行                                              | 静态质量门：安装、affected lint / 类型 / 测试、边界、文档、供应链与仓库卫生 |
| `miniapp-runtime` | 无        | 总是运行                                              | 构建 miniapp 上游依赖，跑真实 weapp-vite 编译与 headless runtime            |
| `build`           | `quality` | `quality` 成功；admin 相关步骤另看 `env.DOTENVX_KEYS` | 始终构建 server 与共享包；有密钥时构建 admin 并做冒烟与产物去密             |
| `openapi`         | 无        | 总是运行（无 DB / 无 secret / 无 step 条件）          | OpenAPI schema 漂移检查、契约工具链与静态 parity                            |
| `e2e-affected`    | 无        | 仅 `pull_request`；`continue-on-error: true`          | 把该 PR 的 E2E 受影响计划贴到 job summary，仅作提示                         |

### quality：静态门禁

- **准备**：`actions/checkout` 用 `fetch-depth: 0` 取完整历史（affected 需要）；`pnpm/action-setup` 取根 `packageManager`；`actions/setup-node` 用 Node 24.24.0 并开 pnpm store 缓存；`pnpm install --frozen-lockfile`；随后跑 `pnpm walnut dedupe:check` 做锁文件去重卫生检查（只读、不写锁文件）。Node 24.24.0 与 `.nvmrc`、`apps/server/Dockerfile` 及所有 workflow 的 setup-node 由 `node-version-policy.test.ts` 机械锁步。
- **affected 基准**：base 取 PR 的 base sha 或 push 的 `before`；为空或全零时回退 `git rev-parse HEAD^`，仍取不到就输出 warning 并按全量执行。base 与当前 sha 分别写入 `TURBO_SCM_BASE` / `TURBO_SCM_HEAD`，供后续 turbo affected 使用。
- **affected 自检**：`Affected set sanity check` 只在 base 非空时运行；统计 base..head 的变更文件数，并用 `turbo run lint --affected --dry=json` 取受影响包数写进 job summary；有文件变更但受影响包数为 0 时失败，防止基准失效造成静默空跑。
- **缓存**：恢复 `.turbo/cache` 的 `actions/cache` 用带 `runner.os` 与 `github.sha` 的滚动 key，并以 `runner.os` + 固定前缀作为 `restore-keys`；key 不存在时才保存新条目。`Docs build (dead-link check)` 显式加 `--cache-dir=.turbo/cache-docs`，放进独立目录、不进这份持久化缓存，所以每轮都真构建。
- **affected 任务**：`pnpm exec turbo run lint --affected`、`types:check --affected`、`test --affected`；不进 turbo 图的根级配置额外跑 `pnpm walnut lint:root`、`types:check:root`、`lint:oxlint --format=github` 与 `format:check`。
- **架构与生成物**：`boundaries`、`madge:check`、`lint:cycles`、`auth:manifest` 后对 `apps/server/auth-admission-coverage.json` 做 `git diff --exit-code`、`lint:dynamic-imports`、`lint:dts`、`lint:exports`、`lint:pre-hooks`、`lint:turbo-cache`、`lint:ui-layers`。
- **循环依赖**：后端由 `madge:check` 检查；前端由独立 step `Circular dependency check (frontend, check-cycles)` 执行 `pnpm walnut lint:cycles`，用 TS 解析器单独建图，只对运行时 value 静态边判红（type-only / lazy 不判红）。两个检查都在 `quality` 内；`gate-wiring.test.ts` 要求 `ci.yml` 由 `pull_request` 触发且 `quality` 有独立执行 `pnpm walnut lint:cycles` 的 step，tag-only 的 `release.yml` 不能算 PR 覆盖。
- **文档门禁**：`build:docs`（VitePress 死链校验本身就是构建）、`lint:docs-refs`、`lint:docs-home`、`lint:adr`、`lint:doc-ts`、`lint:doc-budget`、`lint:doc-norm`。
- **供应链与仓库卫生**：`lint:lockfile`、`deps:policy`、`syncpack:lint`、`audit:check`（G1 快照闸：新增 `(GHSA, pkg)` 即红，存量按 `tooling/scripts/src/ci/audit-baseline.json` 棘轮）、`pnpm change check`、`lint:emoji`、`lint:encoding`、`lint:evidence`、`lint:no-npx`、`lint:seed`、`lint:nginx-headers`、`lint:post-verify`、`lint:secrets`。

### miniapp-runtime：真实编译 runtime

无 `needs`、不使用密钥 / 数据库 / Redis，fork PR 也能跑。步骤是默认浅克隆的 checkout、pnpm / Node setup、`pnpm install --frozen-lockfile`，然后 `pnpm exec turbo run build --filter=@walnut/miniapp^...` 只构建 miniapp 的上游依赖，最后在 `apps/miniapp` 下执行 `pnpm test:runtime`。runtime 由 `apps/miniapp/test/runtime/harness.ts` 在 globalSetup 里真实编译一次，再跑 headless 模拟器用例；失败即红、不 retry。它不需要真实后端或测试数据库，因此保留在 PR CI。

### build：构建与 admin 产物

`needs: quality`，`quality` 未成功时按默认 `success()` 条件整体跳过。job 级 env 把仓库 Secret `ENV_KEYS` 绑到 `DOTENVX_KEYS`，后续 step 用 `env.DOTENVX_KEYS != ''` / `== ''` 分支，不把 secret 写进 `if`。

- **始终执行**：checkout（`fetch-depth: 0`）、pnpm / Node setup、`pnpm install --frozen-lockfile`、`pnpm exec turbo run build --filter=@walnut/server...`。构建 server 与共享包不依赖解密后的 env。
- **有密钥时**：先走 `.github/actions/decrypt-env` composite action（写入 `.env.keys` → `pnpm setup-env` → `rm -f .env.keys`），再执行 `pnpm exec turbo run build --filter=@walnut/admin --force`、`pnpm walnut smoke:dist`、`pnpm walnut lint:dist`。
- **无密钥时**：只打印 `Note skipped admin build` notice；admin 构建、产物冒烟与产物去密全部跳过，server 构建仍已完成。

`--force` 是刻意的：admin 构建不吃 turbo 缓存，避免缓存命中掩盖真实构建才暴露的问题。`smoke:dist` 用真实浏览器打开构建产物，确认 `#app` 的 splash 消失；runner 没有浏览器时脚本明确 SKIP，CI 的 `ubuntu-latest` 自带 Chrome。`lint:dist` 紧跟构建，扫描公开前端产物中的密钥形状与后端 env 机密值，finding 只报键名与文件；缺产物时会显式提示未验证或按前置条件退出 2，不算通过。

### openapi：schema 漂移检查与契约工具链（无数据库 / 无密钥）

不 `needs` 其他 job，不声明 services，不绑定 `ENV_KEYS`，也没有 step 级 `if` 分支：fork PR 与受信 PR 跑同一套静态检查，全程不连 PG / Redis、不读环境文件、不引导 AppModule。

- **准备**：checkout（浅克隆即可，基线由后面的 fetch 步骤单独拉）、pnpm / Node setup、`pnpm install --frozen-lockfile`。
- **生成物漂移**：在 `apps/server` 下执行 `pnpm openapi:check:schema`（段②，`openapi.json` → `schema.d.ts`）。这是纯文件变换，读仓库里已提交的 `apps/server/openapi.json`，不需要数据库、env 或 secret，也不引导 AppModule。
- **契约工具链**：`contract:lint`（Spectral）、`contract:routes`、`contract:coverage`、`contract:permissions`、`contract:i18n`；只读源码 / 生成物，不 import server 运行时。
- **e2e 常量 parity**：`pnpm --filter @walnut/e2e exec vitest run lib/server-consts.test.ts`，源码解析 server-only 常量真源，不需要数据库。
- **基线对比**：先 `git fetch --no-tags --depth=1 origin +refs/heads/main:refs/remotes/origin/main` 拉 main 基线，再安装并校验钉版 `oasdiff`（版本、资产名与 sha256 校验和同源），最后跑 `contract:diff`。

OpenAPI 一致性分两段：段②（`openapi:check:schema`，`openapi.json` → `schema.d.ts`）在 CI 无条件运行；段①（重导出 `openapi.json`）必须引导 AppModule，需要本地解密后的 env 与 PG / Redis 在线，只在本地 `pnpm prepush` 的 openapi 段与 `pnpm walnut openapi:check` 里跑。CI 不跑段①、迁移与 worker 冒烟；本地要一并验证时用 `pnpm walnut ci:local`（其中 `migration-run` 与 `worker-smoke` 需要本地 PG / Redis 与解密后的 env）。`contract:diff` 的基线优先 `origin/main`，checkout 默认浅克隆取不到，所以先 fetch 一次 main 基线；oasdiff 在 CI（`GITHUB_ACTIONS=true`）缺失或失败按前置条件不满足处理，不跳过。

### e2e-affected：仅提示

job 级 `if: github.event_name == 'pull_request'` 且 `continue-on-error: true`，没有 `needs`。只做 `actions/checkout`（`fetch-depth: 0`）与 `actions/setup-node`，不装 pnpm、不 install、不构建——`affected.ts` 的 JSON 路径只做 git diff 与纯映射，直接由 Node 原生跑 TS。在 `apps/e2e` 目录执行 `node scripts/affected.ts --base <PR base sha> --json > affected-plan.json`，再把计划贴进 `GITHUB_STEP_SUMMARY`。

它不执行 Playwright、不抢锁、不碰 DB、也不上传 artifact；红灯不阻塞合并，绿灯也不构成 E2E 证据。全链路 E2E 与全量集成测试只在本地按需运行（见 [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e)）。

## 密钥、fork PR 与不变量

- **secret 先绑 env 再判断**：`build` 先声明 job 级 `DOTENVX_KEYS`（值来自 `secrets.ENV_KEYS`），step 的 `if` 只读 `env.DOTENVX_KEYS`。workflow 的 job / step `if` 里出现 secrets 上下文会让整个文件被判非法、启动即 0 个 job；具体写法与教训见 [环境管理](/content/monorepo/env-management)。
- **env 的作用域**：`DOTENVX_KEYS` 是 job 级 env，对该 job 内的所有步骤可见（含 `pnpm install` 等）；只有解密步骤真正需要它。评审时应把 job 级 env 视为该 job 全步可见的边界，不在此类 job 内运行不可信脚本。
- **解密即用即删**：composite action 在 shell 内判空、写 `.env.keys`、跑 `pnpm setup-env`、成功后立即 `rm -f .env.keys`；解密失败则该步骤红、后续步骤按默认条件不再执行。
- **fork PR 的降级是显式 notice，不是假绿灯**：无 `ENV_KEYS` 时，`build` 仍构建 server，但 admin 构建 / 冒烟 / 去密跳过并留 notice；`openapi`、`quality`、`miniapp-runtime` 不依赖 secret，照常执行全部检查。受保护 job 的绿色不等于被跳过的 admin 检查真的跑过。
- **重链路本地跑，CI 不伪造覆盖**：`test:security`、`test:integration`、`test:server:e2e*` 与全链路 E2E 不在 GitHub CI 出现；PR 绿灯只代表静态门禁、单测、构建与契约检查通过，合并前需按改动面在本地补跑对应重链路并留证据（见 [一推一测试](/content/testing/one-push-one-test)）。
- **只读权限、无产物发布**：workflow 只有 `contents: read`，不推镜像、不建 Release、不上传 artifact；构建产物只在 runner 本地，由后续步骤消费。
- **缓存的信任边界**：turbo 缓存按 task hash 校验，只存「这条 job 里 turbo 跑过的任务」；docs 构建被 `--cache-dir` 挡在持久化缓存外，`lint:turbo-cache` 守产物 outputs 与哈希覆盖；admin 构建强制忽略缓存。setup-node 的 pnpm cache 只是包存储加速，不是构建产物来源。
- **不连数据库**：`ci.yml` 没有 service container、没有迁移、没有 worker 冒烟；需要 PG / Redis 的验证在本地按需运行（见「本地运行的重链路」）。镜像构建与部署链路的数据库连接只发生在受信的 release / deploy 流程里。
- **供应链边界**：`actions/checkout`、`pnpm/action-setup`、`actions/setup-node`、`actions/cache` 按主版本 tag 引用而非 commit SHA；oasdiff 二进制按固定版本 + SHA256 校验。升级 action 主版本、Node 版本或 oasdiff 版本都属于供应链变更，需要同步文档与测试。
- **机械守卫**：`ci-workflow.test.ts` 钉住 admin 构建 `--force`、smoke 在 build 之后、构建类步骤与 `LOCAL_CI_STEPS` 同 argv、docs 独立 cache 目录，以及 `openapi` job 的检查名、无 services、无 secret 分支、无条件跑 schema 段；`gate-wiring.test.ts` 要求每段 prepush 门禁在 CI 有触发面（显式豁免表除外）。

## 失败排查与重跑

| 现象                                         | 优先排查                                                                                                                                                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quality` 失败                               | 看具体失败 step；涉及 affected 时先看 `Resolve affected base` 的输出与 `Affected set sanity check` 的 job summary。                                                                                                                             |
| 循环依赖失败                                 | 后端看 `madge:check`，前端看 `Circular dependency check (frontend, check-cycles)`（`pnpm walnut lint:cycles`）输出的 SCC；两种检查针对不同图，不能互相替代。                                                                                    |
| affected 全为空或报基准失效                  | 确认 PR base sha / push `before` 是否可用；空或全零会回退 `HEAD^`，仍为空会告警并按全量执行。                                                                                                                                                   |
| 本地通过、CI 失败                            | 是否依赖缓存或环境差异；按日志里的同一命令本地复现，必要时跑 `pnpm prepush` 与 `pnpm walnut ci:local` 做全量对齐。                                                                                                                              |
| `build` 整体 skipped                         | `quality` 未成功或 run 被取消；修好后重新推提交或重跑完整 run。                                                                                                                                                                                 |
| admin 构建 / `smoke:dist` / `lint:dist` 没跑 | 看是否有 `Note skipped admin build`；fork PR 或 `ENV_KEYS` 未配置时这是预期降级，需要在受信环境补验。                                                                                                                                           |
| `Decrypt environment files` 失败             | Secret 内容、`env-encrypted/` 或 `pnpm setup-env` 解密失败；该 step 红会阻断其后的受保护步骤。                                                                                                                                                  |
| `OpenAPI schema drift check` 失败            | `apps/server/openapi.json` 与 `packages/generated/api-types/src/schema.d.ts` 漂移；本地跑 `pnpm walnut openapi:check:schema` 重新生成并提交；要重导 `openapi.json`（段①）再跑 `pnpm walnut openapi:check`（需本地 PG / Redis 与解密后的 env）。 |
| `contract:diff` 失败                         | 读 oasdiff 的 ERR / WARN 明细与相关账本；确认 `origin/main` 基线已 fetch；确认下载的 oasdiff 版本与 sha256 校验通过。                                                                                                                           |
| 想跑迁移或 worker 冒烟                       | 二者不在 GitHub CI；本地跑 `pnpm walnut ci:local --only=migration-run,worker-smoke`（需本地 PG / Redis 与解密后的 env）；失败时看日志里 `cron jobs` 是否至少为 1、`.data/tokensList.json` 是否被改动。                                          |
| 想跑集成 / 全量 E2E 却发现 CI 里没有该 job   | 预期行为（重链路不在 GitHub Actions 运行）；按上方「本地运行的重链路」在本机跑 `test:security` / `test:integration` / `test:server:e2e*` / `pnpm walnut e2e` 并留证据。                                                                         |
| `e2e-affected` 红                            | 非阻塞提示；看 job summary 与 `apps/e2e/scripts/affected.ts` 输出，它不代表 E2E 用例结果。                                                                                                                                                      |
| run 被取消                                   | 同一并发组的更新提交取消了旧 run；改看最新一次 run。                                                                                                                                                                                            |
| 网络或 runner 瞬时故障                       | 同 SHA 重跑失败 job；有 `needs` 关系时用 Re-run all jobs 更稳妥，避免漏掉被跳过的下游。                                                                                                                                                         |

## 证据与源码

- [`.github/workflows/ci.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/ci.yml) — 触发、权限、并发、job 依赖、步骤与缓存 / 密钥条件。
- [`.github/actions/decrypt-env/action.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actions/decrypt-env/action.yml) — 解密 composite action 与 `.env.keys` 清理。
- [`tooling/scripts/src/ci/local-ci.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/local-ci.ts) — 构建类步骤与本地专属 `migration-run` / `worker-smoke` 的唯一实现。
- [`tooling/scripts/src/ci/check-cycles.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/check-cycles.ts) — 前端运行时循环依赖检查（`lint:cycles`）的实现。
- [`tooling/scripts/src/ci/__tests__/node-version-policy.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/node-version-policy.test.ts) — `.nvmrc` / Dockerfile / 所有 workflow setup-node 的 Node 版本锁步断言。
- [`tooling/scripts/src/lib/commands.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/lib/commands.ts) — `pnpm walnut` 命令表；`gate-wiring.test.ts` 用它对账 workflow 里的入口名。
- [`tooling/scripts/src/ci/prepush.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/prepush.ts) — 本地 pre-push 门禁表及与 CI 的对应关系。
- [`tooling/scripts/src/ci/__tests__/ci-workflow.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/ci-workflow.test.ts) — 钉住构建 `--force`、冒烟顺序、步骤镜像、docs cache 目录与 CI 无数据库 / 无 secret 的约束。
- [`tooling/scripts/src/ci/__tests__/gate-wiring.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/gate-wiring.test.ts) — 检查每段 prepush 门禁在 PR 触发的 workflow 里的触发面、cycles 的 quality 覆盖与豁免理由。
- [`tooling/scripts/src/ci/audit-gate.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/audit-gate.ts) — `audit:check` 快照闸的集合比较实现。
- [`tooling/scripts/src/ci/check-dist-secrets.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/check-dist-secrets.ts) — 产物去密规则与不回显值的约束。
- [`tooling/scripts/contract/spectral.yaml`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/contract/spectral.yaml) — `contract:lint` 规则集。
- [`apps/server/package.json`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/package.json) — `openapi:check`、`migration:run` 与本地重链路脚本（`test:security` / `test:integration` / `test:server:e2e*`）。
- [`apps/miniapp/test/runtime/harness.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/miniapp/test/runtime/harness.ts) — miniapp runtime 的真实编译 harness。
- [`apps/e2e/scripts/affected.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/scripts/affected.ts) — E2E affected 计划的 JSON 入口。

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e) ｜ [workflow-lint.yml](/content/infrastructure/ci/workflow-lint) ｜ [dependency-review.yml](/content/infrastructure/ci/dependency-review) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd) ｜ [环境管理](/content/monorepo/env-management) ｜ [Turbo 缓存边界](/content/monorepo/turbo-cache-boundary) ｜ [依赖安全](/content/dependencies/security/)
