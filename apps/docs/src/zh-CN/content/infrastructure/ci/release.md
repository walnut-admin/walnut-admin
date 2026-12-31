---
docType: reference
owner: release
stability: iterating
lastVerified: 2026-12-26
---

# Release 发布流水线

> 本篇只描述 [`.github/workflows/release.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/release.yml) 这个 workflow：tag 推送后如何门禁、构建镜像、创建 Release、构建桌面与 Android 资产并自动部署。版本号如何确定、changelog 如何生成、tag 如何从本机打出，见 [发布 & 发版指南](/content/monorepo/release)；部署在服务器上做什么、如何回滚，见 [Deploy 部署流水线](./deploy.md)；镜像分层与缓存策略见 [CI/CD 与容器构建](/content/monorepo/ci-cd)。

## 定位与边界

- **发布交付链**：只在发布 tag 上运行；commit 与 PR 的质量门禁在 `ci.yml`，不在本篇。
- **构建并推送镜像**：把 `nginx`、`backend`、`frontend` 三个应用镜像推到腾讯云 TCR，并生成 `digests.json`。
- **创建 GitHub Release**：正文来自 tag 内的 `changelog-latest.md`，挂上 seed 资产与 `digests.json`；桌面安装器与 Android APK 随后挂到同一个 Release。
- **自动部署**：复用 `deploy.yml` 把该 tag 部署到生产；手动触发时可勾选 `skip_deploy` 只做前半段。
- **不负责**：版本计算与打 tag（`pnpm release`）、服务器上的迁移 / seed / 健康判据（见 [Deploy](./deploy.md)）、基础镜像层预暖（见 [warm-registry-base](./warm-registry-base.md)）、小程序上传与 iOS / macOS 桌面产物。

## 触发与输入

| 触发                | 条件或输入                             | 行为                                                     |
| ------------------- | -------------------------------------- | -------------------------------------------------------- |
| `push` tag          | tag 名匹配 `v*.*.*`                    | 运行全链；`TAG` 为 tag 名；部署默认执行                  |
| `workflow_dispatch` | 输入 `skip_deploy`，布尔，默认 `false` | 手动补跑或验证；**ref 必须选发布 tag**；默认仍会自动部署 |

手动触发的 `skip_deploy=true` 才是“只跑门禁 + 推镜像 + 建 Release，不部署生产”。它是布尔输入，可安全用于 job 级条件判断；secret 仍不可写进 `if`。

> **手动触发与 tag 校验：** `guard` job 先校验 `github.ref_type` 为 `tag`、`github.ref_name` 严格匹配 `vX.Y.Z`（不允许 prerelease 或 build 后缀），再读取 `apps/admin/package.json` 的版本，要求 `v<version>` 等于该 tag。任一不满足即失败，所有下游 job 被跳过，不会推镜像、建 Release 或部署。因此手动补跑必须选与 fixed 组版本一致的发布 tag；形制不合法或与版本不一致的 tag 推送也会被拦在 `guard`。

## 全链流程图

```mermaid
flowchart TD
  T["触发：push 发布 tag 或 workflow_dispatch"] --> G0["guard<br/>Release tag guard<br/>ref_type=tag、形如 vX.Y.Z 且版本匹配"]
  G0 --> V["verify<br/>Quality gates"]
  G0 --> I["images<br/>构建并推送镜像"]
  V --> R["release<br/>创建 GitHub Release"]
  I --> R
  R --> D["desktop<br/>Windows 安装器"]
  R --> A["android<br/>debug APK"]
  V --> G{"deploy 条件<br/>verify、images、release 成功<br/>且 skip_deploy 不为 true"}
  I --> G
  R --> G
  G -- "满足" --> P["deploy<br/>调用 deploy.yml"]
  G -- "不满足" --> S["deploy 跳过"]
```

`desktop` 与 `android` 只依赖 `release`，两者互不阻塞，也不阻塞 `deploy`。它们任一失败会让整个 run 标红，但服务器部署可能已经成功。

## 权限、并发与密钥

- 顶层 `permissions: contents: read`；只有 `release`、`desktop`、`android` 在 job 级提升为 `contents: write`（创建 Release / 上传资产）。`verify`、`images` 与 `deploy` 保持只读。
- `concurrency.group` 按 `github.ref` 分组的 `release-<ref>`，`cancel-in-progress: false`：不取消在途发布；但 GitHub 同组只保留一个 running 与一个 pending，更新的 pending 会取消旧的 pending，不保证每次排队请求都执行。
- 没有声明 `environment:`，因此没有 GitHub Environment 的审批或保护规则；使用的是仓库级 secrets。

| 名称                            | 使用位置                                                       | 用途                                                                    |
| ------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `ENV_KEYS`                      | `images`、`desktop`（以及经 `secrets: inherit` 传给 `deploy`） | 交给 `decrypt-env` 解密 env-local                                       |
| `TCR_USERNAME` / `TCR_PASSWORD` | `images`                                                       | 登录腾讯云 TCR 并推送镜像                                               |
| `GITHUB_TOKEN`                  | `release`、`desktop`、`android`、`deploy`                      | 创建 Release、上传或下载 Release 资产；权限由 job 级 `permissions` 约束 |

## Job 一览

| job       | needs                         | runner / 超时          | 职责与主要产物                                                            |
| --------- | ----------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `guard`   | 无                            | `ubuntu-latest` / 5m   | 校验 `ref_type=tag`、`vX.Y.Z` 形制与 fixed 组版本一致；失败则跳过全部下游 |
| `verify`  | `guard`                       | `ubuntu-latest` / 30m  | 质量门禁，不产出发布物                                                    |
| `images`  | `guard`（与 verify 并行）     | `ubuntu-latest` / 60m  | 构建并推送镜像；上传 `digests` 工件                                       |
| `release` | `verify`, `images`            | `ubuntu-latest` / 10m  | 创建 GitHub Release；上传 seed 资产与 `digests.json`                      |
| `desktop` | `release`                     | `windows-latest` / 45m | 构建未签名 NSIS 安装器并上传更新三件套                                    |
| `android` | `release`                     | `ubuntu-latest` / 30m  | 构建 debug APK 并上传                                                     |
| `deploy`  | `verify`, `images`, `release` | 复用 `deploy.yml`      | 条件满足时部署该 tag 到生产                                               |

## guard：发布 tag 守卫

唯一没有 `needs` 的 job（`Release tag guard`，`ubuntu-latest`，`timeout-minutes: 5`，无额外权限）。先 `actions/checkout`，再把 `github.ref_type` 与 `github.ref_name` 绑到环境变量后校验：

1. ref 必须是 `tag`；
2. tag 必须匹配 `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`（不接受 prerelease 或 build 后缀）；
3. `node -p "require('./apps/admin/package.json').version"` 得到的 fixed 组版本，必须满足 `v<version> == RELEASE_TAG`。

任一不满足即输出 `::error::` 并退出 1。`verify` 与 `images` 都声明 `needs: guard`；`release`、`desktop`、`android`、`deploy` 经 needs 链传递依赖，所以 guard 失败时它们全部被跳过，不会产生 registry 或 Release 副作用。`desktop` 与 `android` 打包前仍各自复核 `apps/desktop`、`apps/mobile-app` 的版本，作为纵深。

## verify：质量门禁

1. 检出完整历史（`fetch-depth: 0`），用 `pnpm/action-setup` 与 `actions/setup-node`（Node `24.24.0`，pnpm 缓存）安装依赖：`pnpm install --frozen-lockfile`。
2. 在 `pnpm test` 前调用共享 composite action `./.github/actions/install-playwright-headless-shell`：从 `apps/admin/node_modules/playwright/package.json` 解析 Playwright 版本，按版本恢复 / 保存 `~/.cache/ms-playwright`（key 带 `headless-shell`），并执行 `pnpm --filter @walnut/admin exec playwright install --with-deps --only-shell chromium`。`pnpm test` 是全量测试，包含 admin 的 Browser Mode 用例，所以 `verify` **无条件**安装，不能按 affected 跳过；`ci.yml` 的 `quality` 按需调用同一个 action。
3. 依次运行：`pnpm walnut boundaries`、`pnpm walnut lint:cycles`、`pnpm lint`、`pnpm walnut lint:oxlint`、`pnpm walnut format:check`、`pnpm types:check`、`pnpm test`、`pnpm walnut syncpack:lint`。
4. 它不构建镜像，也不解密 env；与 `images` 并行，因此 `images` 可能在它结束前就把镜像推上 TCR。Release 与 deploy 仍必须等两者都成功。

## images：构建并推送镜像

环境变量：`REGISTRY=ccr.ccs.tencentyun.com`、`IMAGE_NS=tron1997`、`TAG=github.ref_name`、`IMAGE_STAGE=build/image`、`DOTENVX_KEYS` 来自 `ENV_KEYS`、`PUSH_TIMEOUT=15m`、`PUSH_ATTEMPTS=2`、`DIGEST_ATTEMPTS=3`、`DIGEST_RETRY_SECONDS=5`。

### 构建、解密与产物闸

- `pnpm install --frozen-lockfile`，然后 `decrypt-env`：写 `.env.keys`、执行 `pnpm setup-env`、删除 `.env.keys`。
- `pnpm exec turbo run build --filter=@walnut/server...` 构建后端与共享包；`pnpm exec turbo run build --filter=@walnut/admin` 构建管理端。
- 在 `pnpm deploy --prod` **前**依次运行产物闸：`pnpm walnut smoke:dist`、`pnpm walnut lint:dist`、`pnpm walnut check:bundle-budget`。它们校验刚构建的 `apps/admin/dist`；`smoke:dist` 在没有浏览器时按工具约定跳过。

### 后端 runtime staging：`Stage backend runtime`

1. `rm -rf build/image/server` 后执行 `pnpm deploy --legacy --filter=@walnut/server --prod build/image/server`。这是该 job **最后一条 pnpm 命令**：它会把工作区标记为仅生产依赖，之后任何 pnpm 命令都可能触发 prune 并删掉 devDependencies；后续只用 node、shell 与 docker。
2. `node apps/server/infra/scripts/verify-deploy-stage.ts <stage>` 验证部署面：stage 的 `package.json` 为 ESM、workspace 包 ESM dist 随包、`@walnut/contract` 解析到 `dist/index.js`、入口 `node --check`、入口无未改写别名。
3. 白名单裁剪：stage 根只保留 `package.json`、`auth-admission-coverage.json`、`dist`、`node_modules`、`Dockerfile`；其余（含 `pnpm deploy` 拷来的 `env-local` / `env-encrypted` 明文）一律删。缺覆盖清单时从 `apps/server/auth-admission-coverage.json` 补入。
4. 删除 `node_modules/.modules.yaml` 与 `.pnpm/lock.yaml`（含 store 路径与时间戳，留着会让依赖层 digest 漂移）。
5. 拆层：把 `node_modules/@walnut` 与 `.pnpm/@walnut+*`、`package.json`、覆盖清单、`dist` 移入 `app-overlay/`；补回 `apps/server/apps/api/migrations/*.ts` 并断言非空（`migration:run` 的运行期必需文件）；建立空 `logs/`。第三方依赖按包名 `cksum` 哈希分桶到 `deps/<两位桶号>/`，其余顶层依赖移入 `deps/top/`。
6. 把 staging 全部文件 `touch -h -d @0` 归零 mtime，使内容未变时 Docker COPY 层 digest 稳定；把 `apps/server/Dockerfile` 复制到 context 根并输出体积。`docker-bake.hcl` 的 `backend` target 只 `COPY deps/*` 与 `app-overlay/`，不拷源码与环境文件。

### 前端 runtime staging：`Stage frontend runtime`

- 把 `apps/admin/dist` 复制到 `build/image/frontend/html`；把 `deploy/nginx/frontend-server.conf` 与 `apps/admin/Dockerfile` 复制到 `build/image/frontend/`。前端镜像 `FROM` 由 bake 的 `NGINX_BASE` 参数传入（指向 `${REGISTRY}/${NS}/nginx:${TAG}`），镜像内只 `COPY html/` 与前端站点配置。

### bake、推送与 digest

1. `docker/setup-buildx-action` 后登录 TCR：`docker login "$REGISTRY" -u "$TCR_USERNAME" --password-stdin`（密码来自 secret，经 stdin 传入）。
2. 用 `docker/bake-action` 构建 `nginx` target（`load: true`、`provenance: false`、`docker-bake.hcl`，上下文 `deploy/nginx`），然后用带 `timeout --foreground --kill-after=30s` 的 `docker push` 循环推送 `nginx:<TAG>` 与稳定别名 `nginx:brotli`；失败间隔 5 秒重试，最多 `PUSH_ATTEMPTS` 次，每次 15 分钟。
3. 用同一份 bake 定义构建默认组 `backend` 与 `frontend`（`source: .` 使用工作区 path context，`SERVER_CONTEXT`、`FRONTEND_CONTEXT` 与 Dockerfile 绝对路径来自环境），再按同样的超时加重试推送 `backend:<TAG>` 与 `frontend:<TAG>`。`nginx` 必须先推，因为 `frontend` 的 `FROM` 指向 `nginx:<TAG>`，buildx 会从 registry 拉基础镜像。
4. `Image digests` 与 `Upload digests (artifact)` 都带 `if: always()`：写 run summary 的 bake / push 耗时和构建上下文体积；对 `nginx`、`backend`、`frontend` 执行 `imagetools inspect` 读取 manifest digest。只有完整匹配 `sha256:<64 hex>` 才算取得；每个镜像最多尝试 `DIGEST_ATTEMPTS` 次、间隔 `DIGEST_RETRY_SECONDS` 秒，仍拿不到就写 `n/a` 并 warning。bake / push 等前序步骤失败时，该步骤仍生成 `digests.json` 与摘要供诊断，不覆盖原始错误；上传的工件名是 `digests`。
5. `Verify image digests` **没有** `if: always()`，只在前面各步都成功时运行：读取 `digests.json`，要求 `nginx`、`backend`、`frontend` 都是合法的 `sha256:<64 hex>` 摘要；缺失、空、`n/a` 或格式非法都会 `::error::` 并使 `images` job 失败，`release` 与 `deploy` 不会启动。`Build context sizes` 仍始终输出。

> **缓存与重试：** 每个镜像的 GHA 缓存 scope 独立（`nginx`、`backend`、`frontend`）；`backend` 与 `frontend` 不写 `mode=max`。推送超时被杀时已完成的分层 blob 留在 registry，下一次 attempt 续传未完成的分片；升级基础镜像时新增的大层可用 [warm-registry-base](./warm-registry-base.md) 在生产服务器侧预暖。

## release：创建 GitHub Release

- `needs: [verify, images]`，检出该 tag 的代码；从 `images` 下载 `digests` 工件到当前目录（必须指定 `name`，避免把 bake-action 的 `docker-build-*` 诊断工件一并下载）。
- `Pack seed asset`：`pnpm install --frozen-lockfile --ignore-scripts`；资产名 `walnut-admin-seed-${VERSION}.tar.gz` 的 `VERSION` 取 `apps/admin/package.json` 的 `version`（fixed 组真源），并在打包前再次断言 `v${VERSION}` 等于 `TAG`，不一致即 `::error::` 退出。把 `apps/server/db/seed/` 复制为 `seed/`；若 `apps/server/db/demo/` 存在，则要求其中有 `manifest.json` 并把整个目录复制为 `demo/`。打出 `apps/server/db/.pack/walnut-admin-seed-<version>.tar.gz`，再以 `tar -tzf` 自检 `seed/` 与（存在 demo 时）`demo/manifest.json` 是否入包，最后清理 staging。
- `Neutralize at-mentions in release notes`：用 perl 在每个 `@` 后插入零宽空格，打断 GitHub 提及解析，避免 changelog 里的账号名挂上陌生 Contributors；没有 `@` 时计数为 0 仍通过。
- `softprops/action-gh-release`：`tag_name` 与 `name` 都是 `github.ref_name`，`body_path: changelog-latest.md`，`generate_release_notes: false`，`files` 为 `apps/server/db/.pack/*.tar.gz` 与 `digests.json`，使用 `GITHUB_TOKEN`。默认创建非 draft、非 prerelease 的正式 Release（electron-updater 只查正式 latest）。

本 job 负责的 Release 资产是 `digests.json` 与 `walnut-admin-seed-<version>.tar.gz`；桌面与 Android 资产由后续 job 追加到同一个 Release。

## desktop：Windows 安装器

- `needs: [release]`，`windows-latest`，`timeout-minutes: 45`，job 级 `contents: write`；`DOTENVX_KEYS` 来自 `ENV_KEYS`。
- 安装依赖 → `decrypt-env` → `Assert tag matches desktop version`：读取 `apps/desktop/package.json` 版本，要求 `v<version>` 等于 `github.ref_name`，不匹配即失败。
- `pnpm exec turbo run build --filter=@walnut/admin` 构建桌面壳静态资源（桌面包本身不是 admin 的 workspace 依赖，必须显式构建；`electron-builder` 的 `extraResources` 读取 `../admin/dist`）。
- `pnpm --filter @walnut/desktop dist:pack` 执行 `electron-vite build && electron-builder --win --publish never --config build/electron-builder.yml`：产出 x64 NSIS assisted 安装器（未签名），`afterPack` 烧入并回读校验 Electron Fuses，且校验 admin dist 已进入 `resources/admin/dist`。产物文件名由 `artifactName: WalnutAdmin-${version}.${ext}` 决定。
- `Upload update assets to GitHub Release`：`GH_TOKEN` 只在这一步可见；逐项断言存在后用 `gh release upload` 加 `--clobber` 上传 `WalnutAdmin-*.exe`、`WalnutAdmin-*.exe.blockmap`、`latest.yml`。`--clobber` 让同一 tag 重跑覆盖旧资产。
- `Desktop artifact summary`（`if: always()`）把安装器体积与 `latest.yml` 摘要写入 run summary。

## android：debug APK

- `needs: [release]`，`ubuntu-latest`，`timeout-minutes: 30`，job 级 `contents: write`；`actions/setup-java` 安装 Temurin JDK 21（Capacitor 9 的 Android 模板按 source/target 21 编译）。
- 安装依赖 → `Assert tag matches mobile-app version`（`v<apps/mobile-app/package.json version>` 必须等于 tag）。
- `pnpm exec turbo run build --filter=@walnut/mobile-app` 走普通 `build`（https、无明文豁免），不使用本机联调口径的 `build:android`；随后在 `apps/mobile-app` 执行 `pnpm exec cap sync android`，由 `sync` 同时写出 gitignore 的插件清单 `assets/capacitor.plugins.json`。
- `pnpm --filter @walnut/mobile-app android:version` 调 `sync-android-version.ts`：`versionName` 取包版本，`versionCode = major * 1_000_000 + minor * 1_000 + patch`；要求 `app/build.gradle` 中 `versionCode` 与 `versionName` 各恰好命中一处。
- `actions/cache` 缓存 `~/.gradle/caches` 与 `~/.gradle/wrapper`，key 含 wrapper 配置与所有 `infra/native/android/**/*.gradle`；然后在 `infra/native/android` 执行 `./gradlew assembleDebug --no-daemon`。
- 复制 `app/build/outputs/apk/debug/app-debug.apk` 为 `dist-android/WalnutMobile-<version>-debug.apk`，用 `GH_TOKEN` 执行 `gh release upload` 加 `--clobber`；`Android artifact summary` 始终记录 APK 体积与 `versionName`。
- APK 是 debug 自签名（Gradle 使用 runner 上自动生成的 debug keystore），用于侧载与测试，不是应用商店签名包；iOS、macOS 与小程序不在本 workflow 发布。

## deploy：自动部署

- `needs: [verify, images, release]`，条件为 `skip_deploy` 不为真；以 `uses: ./.github/workflows/deploy.yml` 调用可复用工作流，传入 `image_tag = github.ref_name`、`secrets: inherit`。
- 自动部署与手动 `Deploy` 共用同一份 `deploy.yml`：在配置覆盖 / 容器重建 / 迁移 / seed 前，通过 `prod-postgres` 容器本地连接执行 `pg_dump -Fc`，备份到服务器 `deploy/backups/pre-migration-<UTC>.dump`（目录 700、文件 600、附 `.sha256`，只保留最近 5 份）；任一校验失败都会中止部署，生产未改动。
- 备份恢复是人工步骤（先停写、核对 sha256，再 `pg_restore`；不自动回滚）；位置、校验命令与恢复提示见 [Deploy 部署流水线](./deploy.md) 与 [服务器部署手册]。
- 触发、部署步骤、密钥与回滚边界详见 [Deploy 部署流水线](./deploy.md)。
- 自动部署的跳过条件：`guard` 失败（下游全部跳过），或 `verify`、`images`、`release` 任一失败或跳过；或手动触发时 `skip_deploy=true`。`desktop` 与 `android` 的状态**不在** `deploy.needs` 中。

## 产物与证据索引

| 载体           | 产物                                                                                | 产出位置  |
| -------------- | ----------------------------------------------------------------------------------- | --------- |
| TCR            | `nginx:<TAG>`、`nginx:brotli`、`backend:<TAG>`、`frontend:<TAG>`                    | `images`  |
| GitHub Release | `digests.json`、`walnut-admin-seed-<version>.tar.gz`（与发布 tag 同版本）           | `release` |
| GitHub Release | `WalnutAdmin-<version>.exe`、`.exe.blockmap`、`latest.yml`                          | `desktop` |
| GitHub Release | `WalnutMobile-<version>-debug.apk`                                                  | `android` |
| workflow 工件  | `digests`（传给 `release`）；bake-action 产生的 `docker-build-*` 构建记录（若产生） | `images`  |
| run summary    | 镜像 digest 与 bake / push 耗时、上下文体积、桌面 / Android 产物摘要                | 对应 job  |

## 关键不变量与安全约束

- **tag 是唯一锚点**：镜像 tag、GitHub Release 的 `tag_name`、部署 `image_tag` 都取 `github.ref_name`；`guard` 要求 ref 是 tag、形如 `vX.Y.Z` 且等于 `v<apps/admin version>`；`desktop` 与 `android` 额外断言各自包版本与 tag 一致。手动触发必须选 tag。
- **门禁与发布次序**：Release 要等 `verify` 与 `images`；`deploy` 要等 `verify`、`images`、`release`。`images` 与 `verify` 并行，镜像可能在门禁结束前已推送到 registry。
- **浏览器安装与 `ci.yml` 同源**：`verify` 在 `pnpm test` 前无条件调用 `.github/actions/install-playwright-headless-shell`，与 `ci.yml` 共用 Playwright 版本解析、`headless-shell` 缓存 key 与 `--only-shell` 安装；全量测试必含 admin Browser Mode，漏装会让发版质量门禁失败。
- **pnpm deploy 次序**：`images` 里 `pnpm deploy --prod` 之后不再执行任何 pnpm 命令；staging 在 `build/image` 工作区内；`docker/bake-action` 必须显式 `source: .` 才能看到 staging；Dockerfile 落在 context 根。
- **镜像最小面**：staging 白名单剔除 `env-local`、`env-encrypted` 与源码树；后端镜像只 COPY `deps/` 与 `app-overlay/`，migrations 必须随 app-overlay 进入且非空；明文 env 只由 compose bind mount 注入。
- **凭据暴露面**：`ENV_KEYS` 由 `images`、`desktop` 的 job 级 env 绑定、由解密 action 消费；job 级 env 对该 job 内所有 step 与第三方 action 可见，属于已知的供应链暴露面，后续加固方向是收敛作用域并钉住 action 版本。`TCR_PASSWORD` 只经 stdin 给 `docker login`；写 Release 的 `GH_TOKEN` 只在上传步骤以 step env 出现，但 `release`、`desktop`、`android` 的 job 级 `contents: write` 权限作用于该 job 内所有 step；不把 secret 写进 `if`。
- **digest 记录**：成功路径上 `Image digests` 会重试并采集 `sha256:<64 hex>` 摘要，`Verify image digests` 要求三个镜像都拿到合法摘要，否则 `images` 失败、Release 与 deploy 不启动；失败路径允许把 `n/a` 写进摘要与 `digests.json` 仅作诊断，不覆盖原始错误。部署侧也要求合法 digest 并核对 registry 与线上实际镜像，见 [Deploy](./deploy.md)。
- **Release 正文来源**：正文取 tag 内随 release commit 提交的 `changelog-latest.md`；创建后重跑会更新同一 Release（资产 `--clobber`），但不会从当前分支重新生成正文。
- **未签名交付**：Windows 安装器无签名、Android 为 debug 签名；产物面向可信渠道或侧载。桌面更新只认同一 Release 中非 draft、非 prerelease 的 `latest.yml`、exe 与 blockmap。

## 已知边界与实现观察

- **版本真源**：`guard` 与 seed 打包都以 `apps/admin/package.json` 为 fixed 组版本真源，并要求 `v<version>` 等于发布 tag；根 `package.json` 的 `0.0.1` 不是发布版本，不用于 tag 或资产名。
- **verify 的覆盖范围**：`verify` 只执行上面列出的步骤，不等于本地 `prepush` 或 `pnpm release` 发版电池的超集，也不代替 `ci.yml` 的 PR 门禁。
- **verify 失败前镜像可能已推送**：`images` 与 `verify` 并行且不等待对方；verify 失败时 `release`、`deploy` 会跳过，但 TCR 上可能已存在该 tag 的镜像并覆盖 `nginx:brotli`。手动 `deploy.yml` 会做镜像存在、Release 资产与 registry digest 预检，但不校验 `verify` 是否通过，不能把“registry 有该 tag”当成发布成功。
- **成功路径必须拿到真实 digest**：`Image digests` 取不到摘要时会写 `n/a` 供诊断，但随后的 `Verify image digests` 只在成功路径运行并拒绝任何缺失 / `n/a` / 非 `sha256` 值；失败路径的 `n/a` 只存在于一个已经失败、不会进入 Release 或部署的 run 中。`deploy.yml` 也会在动生产前重新核对 `digests.json` 与 registry 当前 digest。

## 失败排查与重跑

| 失败位置                           | 典型症状                                                                            | 处置                                                                                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `guard`                            | ref 不是 tag、tag 不是严格 `vX.Y.Z`、或 tag 与 `apps/admin/package.json` 版本不一致 | 在正确的发布 tag 上重新运行；prerelease / build 后缀与分支名都不被接受                                                                          |
| `verify`                           | 任一质量命令非零退出（含 Browser Mode 缺少 Chromium headless shell）                | 修代码后重新发版（新 commit 与新 tag）；仅因 runner 偶发失败可在该 run 重跑                                                                     |
| `images` 构建或 stage              | install、build、产物闸、`verify-deploy-stage`、bake 失败                            | 查看对应步骤日志；修复后在该 run 选择 Re-run all jobs（同 tag 与 SHA），分层缓存与前次已推 blob 可复用                                          |
| `images` 推送                      | `docker push` 超时或重试耗尽                                                        | 日志带镜像名、attempt、timeout；先用 run summary 区分 build 与 push 慢；基础层大 blob 先跑 [warm-registry-base](./warm-registry-base.md) 再重跑 |
| `images` 的 `Verify image digests` | `imagetools inspect` 重试后仍拿不到合法 `sha256` digest，或 `digests.json` 损坏     | 看 `Image digests` 步骤 warning 中的 attempt / got 值与 registry 状态；修复后重跑 images，成功路径必须三个镜像 digest 齐全                      |
| `release`                          | seed 打包自检失败、`demo/manifest.json` 缺失、正文 `@` 处理失败                     | 修正 tag 内源文件后重跑；若 Release 已创建，同 tag 重跑会更新该 Release 并覆盖同名资产                                                          |
| `desktop`                          | 版本断言失败、打包或资产缺失                                                        | 断言失败说明 tag 与包版本不一致，先核对 tag；其余看 Windows job 日志，修复后重跑失败 job，`--clobber` 覆盖上传                                  |
| `android`                          | 版本断言、Gradle / SDK、插件清单或资产缺失                                          | 同上；Gradle 缓存 key 变化会冷启动；确认 `cap sync android` 与 `gradlew` 步骤的日志                                                             |
| `deploy`                           | 镜像 / 发布资产 / digest 预检、preflight、迁移 / seed、readiness、post-verify 失败  | 转 [Deploy 部署流水线](./deploy.md) 的失败排查表；可直接手动触发 `deploy.yml` 重发同一 tag，不会重建镜像                                        |

**重跑语义**：**Re-run all jobs**（或重跑失败 job）使用同一 tag 与提交；只重跑 `release` 及之后的 job 不会重建镜像。单独重跑 `release` 复用现有 `digests` artifact，不重建/推送镜像，digest 不变；仅重跑 `images` 或 Re-run all jobs 才重建推送并刷新 `digests.json`。旧容器需 `deploy` 重新部署才换新 digest。

**回滚边界**：本 workflow 只向当前 tag 发布，不提供自动回滚。回滚是把上一个可用发布 tag 交给 `deploy.yml` 手动部署（见 [Deploy 的回滚与重发](./deploy.md#回滚与重发)）；不要通过移动或删除 tag 来“回滚”，那会让同 tag 的镜像、Release 与记录失配。回滚只换应用镜像并让数据向目标 tag 收敛，不逆序撤销数据库迁移。

## 源码与配置

- workflow：[`.github/workflows/release.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/release.yml)
- 复用部署：[`.github/workflows/deploy.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/deploy.yml)
- 解密环境：[`.github/actions/decrypt-env/action.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actions/decrypt-env/action.yml)
- 镜像定义：[`docker-bake.hcl`](https://github.com/walnut-admin/walnut-admin/blob/main/docker-bake.hcl)、[`apps/server/Dockerfile`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/Dockerfile)、[`apps/admin/Dockerfile`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/admin/Dockerfile)、[`deploy/nginx/Dockerfile`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/nginx/Dockerfile)
- staging 校验：[`apps/server/infra/scripts/verify-deploy-stage.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/infra/scripts/verify-deploy-stage.ts)
- 桌面打包：[`apps/desktop/build/electron-builder.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/desktop/build/electron-builder.yml)、[`apps/desktop/build/after-pack.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/desktop/build/after-pack.ts)
- Android 版本：[`apps/mobile-app/scripts/sync-android-version.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/mobile-app/scripts/sync-android-version.ts)、[`apps/mobile-app/build/android-version.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/mobile-app/build/android-version.ts)
- 相关文档：[发布 & 发版指南](/content/monorepo/release)、[CI/CD 与容器构建](/content/monorepo/ci-cd)、[Deploy 部署流水线](./deploy.md)、[warm-registry-base 基础镜像预暖](./warm-registry-base.md)、[CI 流程总览](/content/infrastructure/ci/)、[服务器部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)
