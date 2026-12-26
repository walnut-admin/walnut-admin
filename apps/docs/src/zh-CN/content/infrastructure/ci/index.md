---
docType: guide
owner: docs
---

# CI 流程总览

> **读这一页能回答**：workflow 分几类、各自何时触发、彼此如何衔接、共享哪些约定，以及遇到某种任务先读哪一篇。
> **权威边界**：行为以 `.github/workflows/` 源文件为准，细节由同目录的单篇负责；服务器操作见 `deploy/README.md`；镜像构建与门禁设计深潜见 [CI/CD 与容器构建](/content/monorepo/ci-cd)。

## 一屏结论

- **提交与 PR 做质量门、测试与产物校验，不构建也不推送容器镜像**：`push main` 与 `pull_request` 触发 `ci.yml` 等合并前检查。
- **tag 是构建与交付的锚点**：推送 `v*.*.*` tag（或手动 dispatch 到发布 tag）触发 `release.yml`：先由 `guard` 校验 ref 类型、`vX.Y.Z` 形态与 fixed 组版本，再让整仓 lint / types / test 等发版质量复核与镜像构建并行，随后创建 GitHub Release，再调用 `deploy.yml` 自动部署。
- **部署只消费已发布产物**：`deploy.yml` 先校验镜像存在、下载发布记录里的 `digests.json` 与 seed 资产，并在改动生产前核对 registry digest；随后同步配置、迁移、注入参考数据、校验登录 readiness、执行 post-verify。`workflow_dispatch` 用于回滚或重发。
- **周期与手动任务负责长尾**：nightly `e2e.yml` 跑全链路 E2E 与全量 integration，weekly `osv-scanner.yml` 做跨源漏洞扫描；`warm-registry-base.yml`、`db-export.yml`、`diagnose-server.yml` 只在手动触发时运行。
- **未验证不等于通过**：缺 secret 的分支会显式跳过并留 notice；E2E、镜像、部署等需要密钥的链路缺 secret 直接失败。详见[统一约定](#统一约定)。

## 分类地图

| 类别       | Workflow                                                                | 负责什么                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 合并前门禁 | [ci.yml](/content/infrastructure/ci/ci)                                 | 质量门、miniapp runtime、server 与共享包构建、admin 构建与产物校验、OpenAPI 契约与迁移 / worker 冒烟、DB-backed 授权矩阵、真实 server e2e；PR 上附非阻塞 E2E affected 提示 |
| 合并前门禁 | [workflow-lint.yml](/content/infrastructure/ci/workflow-lint)           | actionlint（钉版 + checksum）校验 workflow 与本地 composite action；`lint:workflows-shell` 对 workflow 的 `run` / `script` 块逐块做 `bash -n`                              |
| 合并前门禁 | [dependency-review.yml](/content/infrastructure/ci/dependency-review)   | PR 依赖增量的 GitHub 原生审查信号，`fail-on-severity: high`                                                                                                                |
| 周期安全   | [osv-scanner.yml](/content/infrastructure/ci/osv-scanner)               | 每周用 OSV.dev 数据源扫描根锁，未忽略漏洞判红；不跑 PR                                                                                                                     |
| 周期验证   | [e2e.yml](/content/infrastructure/ci/e2e)                               | nightly 全链路 E2E（smoke / risk / network / pages / journey / mobile 并行）与全量 API / integration                                                                       |
| 发布交付   | [release.yml](/content/infrastructure/ci/release)                       | tag 类型 / 版本校验（`guard`）、发版质量复核（`verify`）、镜像构建推送（`images`）、GitHub Release、桌面安装器与 Android debug APK 资产、自动部署调用                      |
| 发布交付   | [deploy.yml](/content/infrastructure/ci/deploy)                         | 被 release 复用或手动触发的纯部署：预检、同步配置、迁移、seed / demo-to-prod、readiness、post-verify                                                                       |
| 镜像运维   | [warm-registry-base.yml](/content/infrastructure/ci/warm-registry-base) | 换基础镜像时在生产服务器侧预拉并 retag / push 到 backend 仓库（仅 backend；`target_tag` 限 `base-` 命名空间），预置 base layer blob                                        |
| 运维数据   | [db-export.yml](/content/infrastructure/ci/db-export)                   | 从生产 backend 容器导出 PG 快照为短期 artifact，用于回灌仓库 seed 后提 PR                                                                                                  |
| 线上诊断   | [diagnose-server.yml](/content/infrastructure/ci/diagnose-server)       | 只读 SSH 采集容器 / 镜像 / 日志 / PostgreSQL 表与角色 / 磁盘证据                                                                                                           |

## 触发矩阵

| Workflow                 | 触发                                                                                     | 要点                                                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                 | `push` 到 `main`；任意 `pull_request`                                                    | `quality`、`miniapp-runtime`、`build`、`openapi`、`auth-api`、`server-e2e` 并行，只有 `build` needs `quality`；`e2e-affected` 仅 PR、非阻塞                                     |
| `workflow-lint.yml`      | PR / push main 命中 `.github/**`、workflow 校验器相关文件或依赖清单；`workflow_dispatch` | 由单独的 workflow 校验 workflow 本身；actionlint 与 shell 块检查都跑                                                                                                            |
| `dependency-review.yml`  | 任意 `pull_request`                                                                      | PR 增量依赖信号；全量依赖漏洞主闸是 `ci.yml` 的 `pnpm walnut audit:check`                                                                                                       |
| `osv-scanner.yml`        | `schedule` 每周一 05:23 UTC；`workflow_dispatch`                                         | 复用钉版 OSV reusable workflow，扫描根锁 `pnpm-lock.yaml` 与 `osv-scanner.toml` 投影；未忽略漏洞判红                                                                            |
| `e2e.yml`                | `schedule` 每日 19:00 UTC（北京 03:00）；`workflow_dispatch`                             | `prepare` 构建一次，`e2e` 矩阵按 profile 并行；另有全量 `integration`；不进 PR                                                                                                  |
| `release.yml`            | push tag `v*.*.*`；`workflow_dispatch`（ref 选发布 tag）                                 | `guard` 校验 ref_type=tag、`vX.Y.Z` 与 fixed 组版本；`verify` 与 `images` 并行；随后 `release` → `desktop` / `android`；`deploy` 调 `deploy.yml`；手动 `skip_deploy` 默认 false |
| `deploy.yml`             | `workflow_call`（由 release 调用）；`workflow_dispatch`                                  | 手动需填 `image_tag` 与 `environment`（选项 `prod`）；两个应急布尔输入默认 false                                                                                                |
| `warm-registry-base.yml` | `workflow_dispatch`                                                                      | 输入 `source_image`、`target_tag`；日常发版不需要                                                                                                                               |
| `db-export.yml`          | `workflow_dispatch`                                                                      | 输入 `anonymize`（默认 true）、`only`（可留空）；产物只留 workflow artifact                                                                                                     |
| `diagnose-server.yml`    | `workflow_dispatch`                                                                      | 输入 `tail_lines`（默认 40）；只读，不改服务器状态                                                                                                                              |

补充几点关系：

- `release.yml` 的 `desktop` 与 `android` 都只 needs `release`，互不阻塞；`deploy` 只 needs `verify` / `images` / `release`，桌面或 APK 资产构建失败不会阻止服务端上线。
- `ci.yml` 里 `quality` 失败会让整个 run 失败，但其余没有 needs `quality` 的 job 仍会跑完并给出各自信号。
- `release.yml` 的 `images` 与 `verify` 并行，`images` 不等待 `verify`：`verify` 失败前镜像可能已经推到 TCR，不能把 registry 里出现 tag 当作发布成功。
- 回滚到较早 tag 时，该 tag 的 GitHub Release 必须带有 `digests.json` 与 seed 资产；`deploy.yml` 会在改动生产前完成资产下载与 registry digest 核对，缺资产、digest 为 `n/a` / 无效或不匹配都会在预检阶段失败，且迁移只向前执行、不回退数据库结构。
- `release.yml` 的 `verify` 是发版质量复核（整仓 lint / types / test / boundaries / cycles / syncpack 等），不是 `ci.yml` `quality` 的逐项镜像，也不包含文档站构建与 `auth:manifest` 等步骤；差异以两份 workflow 为准。

## 总览流程图

```mermaid
flowchart TB
  PR["PR / push main"] --> CI["ci.yml：质量、构建、契约、DB-backed、真实进程、miniapp runtime"]
  PR --> WL["workflow-lint.yml：.github/** 或校验器 / 依赖清单变更时校验 workflow 与 shell 块"]
  PR --> DR["dependency-review.yml：PR 依赖增量"]
  TAG["push tag v*.*.* 或 dispatch 到发布 tag"] --> REL["release.yml：guard 校验 tag 与版本 → verify 与 images 并行 → GitHub Release → desktop / android"]
  CRON["schedule"] --> E2E["e2e.yml：nightly 全链路 E2E 矩阵 + 全量 integration"]
  CRON --> OSV["osv-scanner.yml：weekly OSV 扫描"]
  REL -->|"workflow_call（skip_deploy=false）"| DEP["deploy.yml：预检 → 部署 → 迁移 / seed → readiness → post-verify"]
  REL -->|"Release 资产：digests.json + seed tar"| DEP
  MANUAL["workflow_dispatch"] --> REL
  MANUAL --> DEP
  MANUAL --> WARM["warm-registry-base.yml：基础镜像预暖"]
  MANUAL --> EXP["db-export.yml：生产库导出 → artifact"]
  MANUAL --> DIAG["diagnose-server.yml：只读线上诊断"]
  MANUAL --> E2E
  MANUAL --> OSV
```

## 阅读路径

- **第一次读**：本页 → [ci.yml](/content/infrastructure/ci/ci) → [release.yml](/content/infrastructure/ci/release) → [deploy.yml](/content/infrastructure/ci/deploy)。配合 [CI/CD 与容器构建](/content/monorepo/ci-cd) 理解镜像分层与 post-verify。
- **要改 workflow**：先读 [workflow-lint.yml](/content/infrastructure/ci/workflow-lint) 与下方[统一约定](#统一约定)，再按改动对象读 `ci` / `release` / `deploy` / 运维单篇；本地跑 `pnpm walnut lint:workflows`、`pnpm walnut lint:workflows-shell`，并过 `pnpm prepush`。
- **PR 被拦住**：质量门失败看 [ci.yml](/content/infrastructure/ci/ci)；PR 依赖增量看 [dependency-review.yml](/content/infrastructure/ci/dependency-review)；周期告警看 [osv-scanner.yml](/content/infrastructure/ci/osv-scanner) 并回到 [依赖安全](/content/dependencies/security/) 的三档处置。
- **准备发版或回滚**：先看 [发布 & 发版指南](/content/monorepo/release) 与 [release.yml](/content/infrastructure/ci/release)；部署 / 回滚输入与门禁见 [deploy.yml](/content/infrastructure/ci/deploy)；只有换基础镜像时才看 [warm-registry-base.yml](/content/infrastructure/ci/warm-registry-base)。
- **E2E / integration 夜跑红灯**：看 [e2e.yml](/content/infrastructure/ci/e2e) 的 prepare / matrix / integration 分层，再读 [E2E 测试](/content/testing/e2e-testing) 与 [一推一测试](/content/testing/one-push-one-test)。
- **线上数据与排障**：把后台改过的参考数据带回仓库走 [db-export.yml](/content/infrastructure/ci/db-export) → `deploy/README.md`；先采集证据用 [diagnose-server.yml](/content/infrastructure/ci/diagnose-server)。

## 统一约定

### 权限：默认只读，写权限只给需要写 Release 的 job

所有 workflow 顶层从最小权限出发：除 `osv-scanner.yml` 为扫描上报声明 `actions: read` / `contents: read` / `security-events: write` 外，顶层都是 `contents: read`。需要写 GitHub Release 的 job（`release.yml` 的 `release`、`desktop`、`android`）在 job 级显式声明 `contents: write`。不在 workflow 里申请无关写权限；跨 job 传递构建结果用 artifact，不靠共享工作区。

### 并发：该取消的取消，保护状态的不取消

| Workflow                                                                                  | 并发组                    | 在途语义                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                                                                                  | workflow + ref            | `cancel-in-progress: true`：同一 PR / 分支的新提交取消旧 run                                                                     |
| `release.yml`                                                                             | ref                       | `cancel-in-progress: false`：不取消在途；同组只保留一个 running 与一个 pending（见下）                                           |
| `deploy.yml`                                                                              | environment               | `cancel-in-progress: false`：不取消在途；同组只保留一个 running 与一个 pending（见下）                                           |
| `e2e.yml`                                                                                 | 固定 `e2e-nightly`        | `cancel-in-progress: false`：nightly 与手动 dispatch 不取消在途，保护数据栈与基线；同组只保留一个 running 与一个 pending（见下） |
| `db-export.yml`                                                                           | 固定 `db-export`          | `cancel-in-progress: false`：不取消在途；同组只保留一个 running 与一个 pending（见下）                                           |
| `warm-registry-base.yml`                                                                  | 固定 `warm-registry-base` | `cancel-in-progress: false`：不取消在途；同组只保留一个 running 与一个 pending（见下）                                           |
| `workflow-lint.yml` · `dependency-review.yml` · `osv-scanner.yml` · `diagnose-server.yml` | 未声明                    | 没有自定义并发组，由 GitHub 默认调度；它们不写共享运行状态                                                                       |

`cancel-in-progress: false` 只保证不取消正在运行的 run：GitHub 对每个并发组只保留一个 running 与一个 pending，新来的 pending 会取消旧的 pending。因此 `release.yml` / `deploy.yml` / `e2e.yml` / `db-export.yml` / `warm-registry-base.yml` 连续触发时不保证每次都执行；需要全部执行时，等前一个 run 结束后再触发。

### 密钥：先绑到 env 再用，绝不写进 if；密钥不进产物

- **禁止把 `secrets` 上下文写进 job / step 的 `if`**：GitHub 会把整个 workflow 判为非法（启动即失败、0 个 job）。需要按密钥是否存在分支时，先绑到 job 级 `env`，再用 `env.X != ''` 判断；写法示例与错误配置的后果见 [CI/CD 与容器构建 · 硬约束](/content/monorepo/ci-cd)。
- **解密统一走同一条通道**：`.github/actions/decrypt-env/action.yml` 用 `ENV_KEYS`（`.env.keys` 全文）解密 `apps/server/env-encrypted/` 下的环境文件，用后删除 `.env.keys`；`e2e.yml` 的 prepare / matrix 用同一 `pnpm setup-env` 流程并在作业内立即删除 `.env.keys`。解密出的 env-local 不随 artifact 传递。
- **secret 一览**（按用途归组，具体消费方见各单篇）：

| Secret                                                               | 用途                                                       | 消费方                                                                         |
| -------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `ENV_KEYS`                                                           | `.env.keys` 全文，换取解密后的 env-local                   | `ci.yml`（受保护 job）、`e2e.yml`、`release.yml`、`deploy.yml`                 |
| `TCR_USERNAME` / `TCR_PASSWORD`                                      | 腾讯云 TCR 登录、镜像推送与存在性 / digest 校验            | `release.yml`、`deploy.yml`、`warm-registry-base.yml`                          |
| `PROD_SERVER_HOST` / `PROD_SERVER_USERNAME` / `PROD_SERVER_PASSWORD` | 生产服务器 SSH / SCP                                       | `deploy.yml`、`warm-registry-base.yml`、`db-export.yml`、`diagnose-server.yml` |
| `GITHUB_TOKEN`                                                       | 读写 GitHub Release 资产，权限受 job 的 `permissions` 约束 | `release.yml`、`deploy.yml`                                                    |

- **Fork PR 没有 `ENV_KEYS`**：`ci.yml` 的 `build` 仍构建 server，但跳过 admin 构建 / 产物冒烟 / 产物去密并留 notice；`openapi` 仍跑不需要密钥的 schema 段与契约工具链；`auth-api`、`server-e2e` 显式跳过并留 notice。`release.yml`、`deploy.yml`、`e2e.yml` 属于受信链路：需要密钥的 job 缺 `ENV_KEYS` 直接失败（`e2e.yml` 的 integration job 也有显式 fail-closed 守卫），不伪造绿灯。

### 输入与豁免：手动输入视为不可信

- `workflow_dispatch` 的输入按不可信数据处理：`db-export.yml` 的 `only` 只允许表名与逗号；`warm-registry-base.yml` 对 `source_image` 做字符白名单并禁止以 `-` 开头，`target_tag` 必须使用 `base-` 专属预暖命名空间（拒绝发布 tag 与 `latest` / `stable`）；`diagnose-server.yml` 的 `tail_lines` 仅接受数字，越界钳制到 1..500，非纯数字回落 40。
- `release.yml` 的 `guard` 作业机械校验 `ref_type=tag`、tag 形如 `vX.Y.Z` 且等于 fixed 组真源 `apps/admin/package.json` 的版本；不满足时 `verify` / `images` 及下游全部跳过，不会构建、发行或部署。手动 dispatch 仍需把 ref 选为发布 tag；`skip_deploy=true` 只跳过 `deploy` job，`verify`、镜像、Release 与桌面 / Android 资产照常执行。
- `deploy.yml` 的 `allow_auth_observe_exemption` 与 `allow_auth_bootstrap` 默认 false，只有直接手动触发 `deploy.yml` 并显式打开才可能生效；前者要求 env 同时处于临时回滚窗口，后者只对干净空凭证库降级告警；`release.yml` 的 `workflow_call` 不传这两个输入，走默认 false。
- `deploy.yml` 每次部署都执行参考数据注入，不设跳过开关；要部署的镜像 tag 由必填输入 `image_tag` 指定，回滚就是把它指向既有发布 tag。该 tag 的 GitHub Release 需带 `digests.json` 与 seed 资产，deploy 会在动生产前下载并核对 registry digest；迁移只向前。

### 产物：构建一次，按用途分流

| 产物 / 通道                 | 生产方                                 | 去向与边界                                                                                                                                                                                                                                    |
| --------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e-stage-bundle`          | `e2e.yml` 的 `prepare`                 | artifact 保留 1 天；含 admin / server 两处 stage 与 workspace 包 dist，供 matrix 下载；不含 env-local 与密钥                                                                                                                                  |
| `e2e-diagnostics-<profile>` | `e2e.yml` 的 matrix job                | artifact 保留 7 天；只含 junit、results.json、脱敏 backend.log、stack.json、基线清单；上传要求脱敏成功，trace / 截图 / HTML 报告不上传                                                                                                        |
| `db-export-<run_id>`        | `db-export.yml` 的 `export`            | artifact 保留 7 天；默认脱敏导出；`anonymize=false` 未脱敏但仍套 seed 裁剪策略（不含整库，仍可能含个人数据，按生产数据对待）；绝不挂 GitHub Release                                                                                           |
| 三镜像 + `digests.json`     | `release.yml` 的 `images` / `release`  | nginx、backend、frontend 推 TCR（nginx 另推 `brotli` 共享 tag）；`digests` artifact 随 GitHub Release 发布为 `digests.json`（成功路径要求三镜像 digest 均为有效 `sha256`，否则 `images` job 失败），供 `deploy.yml` 发布前与上线后核对 digest |
| seed 资产包                 | `release.yml` 的 `release`             | GitHub Release 资产 `walnut-admin-seed-<version>.tar.gz`（`<version>` 取 fixed 组真源 `apps/admin/package.json`，即发布 tag 去掉 `v` 前缀），固定含 `seed/`，存在 Demo 模板时一并含 `demo/`；`deploy.yml` 下载后做 seed 与 demo-to-prod       |
| 桌面安装器与 Android APK    | `release.yml` 的 `desktop` / `android` | 挂到同一 GitHub Release：Windows 未签名 NSIS 安装器（含 blockmap、latest.yml）与 Android debug APK；同 tag 重跑覆盖旧资产                                                                                                                     |

### 跳过、失败与本地对应

- `ci.yml` 的 `e2e-affected` 是 `continue-on-error: true` 的 PR 提示，只把受影响 E2E project 写进 job summary；真正的全链路 E2E 由 nightly 的 e2e.yml 负责。
- `workflow-lint.yml` 独立存在：非法 workflow 自己不会运行（GitHub 判定 `Invalid workflow file`，启动即失败、0 个 job），必须由另一个 workflow 校验；改 `.github/**`、workflow 校验器实现 / 测试 / 入口或依赖清单 / lockfile 也会触发它，actionlint 与 workflow shell 块检查都跑。
- `diagnose-server.yml` 是只读采集器，不是门禁：单段失败 / 空结果只告警并写入采集摘要，job 绿不等于采集齐全；生产日志原文未脱敏，分享前需人工脱敏。
- 本地先对齐门禁再 push：`pnpm prepush` 覆盖静态门禁，`pnpm walnut ci:local` 复刻构建类步骤，`pnpm walnut lint:workflows` 与 `pnpm walnut lint:workflows-shell` 校验 workflow，`pnpm walnut build:docs` 与 `pnpm walnut lint:docs-refs` 校验文档站与引用。

## 维护本页

- 触发、权限、并发、密钥、产物或 job 依赖变化时，同步更新本页、对应单篇与 `zh.ts` 的 sidebar；事实以 `.github/workflows/` 源文件为准。
- 不在本页抄写会变的计数（workflow / job / 步骤数量）；用分类、名称与判据表达。

## 相关

- [基础设施分区首页](/content/infrastructure/) · [CI/CD 与容器构建](/content/monorepo/ci-cd)
- [发布 & 发版指南](/content/monorepo/release) · [环境变量加密管理](/content/monorepo/env-management)
- [依赖安全](/content/dependencies/security/) · [E2E 测试](/content/testing/e2e-testing) · [一推一测试](/content/testing/one-push-one-test)
- [ADR 0009：CI 质量门禁](/content/adr/0009-ci-quality-gates)
