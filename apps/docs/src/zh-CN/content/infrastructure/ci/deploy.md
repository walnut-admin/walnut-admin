---
docType: reference
owner: deploy
stability: iterating
lastVerified: 2026-12-26
---

# Deploy 部署流水线

> 本篇只描述 [`.github/workflows/deploy.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/deploy.yml)：如何被发布链调用、手动触发、服务器执行顺序、门禁与回滚边界。服务器初始化、证书、登录凭证 bootstrap 完整命令以 [服务器部署手册] 为准；自动发布链见 [Release 发布流水线](./release.md)，基础镜像预暖见 [warm-registry-base](./warm-registry-base.md)，镜像分层与缓存见 [CI/CD 与容器构建](/content/monorepo/ci-cd)。

## 定位与边界

- **纯部署**：只拉取 TCR 上已有的镜像并重启服务器容器，不构建任何镜像，不创建 tag 或 GitHub Release。
- **单一 job**：job 名 `deploy`，`ubuntu-latest`，`timeout-minutes: 25`。通过 `workflow_call` 被 `release.yml` 复用，或通过 `workflow_dispatch` 手动回滚 / 重发。
- **只面向生产**：服务器目录固定为 `/home/ubuntu/walnut-admin/deploy`，使用仓库的 `PROD_SERVER_*` 与 `TCR_*` secrets；`environment` 输入只是并发组、job 名与 summary 的标签，不会切换目标主机。
- **不负责**：镜像构建与 digest 生成（见 [release](./release.md)）、数据库任意时点恢复 / 自动回滚结构（只做迁移前备份）、修改 GitHub Release。回滚是“用较早的发布 tag 重新走一遍部署”，迁移只向前执行。

## 触发与输入

| 入口                | 谁触发                                 | 必填输入                                                  | 可选输入（默认值）                                                                                    |
| ------------------- | -------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `workflow_call`     | `release.yml` 的 `deploy` job 自动调用 | `image_tag`（该 tag）                                     | `environment`（`prod`）、`allow_auth_observe_exemption`（`false`）、`allow_auth_bootstrap`（`false`） |
| `workflow_dispatch` | Actions → Deploy → Run workflow        | `image_tag`（字符串）、`environment`（choice，仅 `prod`） | `allow_auth_observe_exemption`（`false`）、`allow_auth_bootstrap`（`false`）                          |

- `image_tag` 手动输入是自由字符串，没有发布 tag 格式校验。第一个网络侧检查 `Verify images exist in TCR` 会确认 `nginx`、`backend`、`frontend` 三个镜像都存在；tag 写错会在动服务器前失败。
- 回滚或重发必须选一个带 **GitHub Release 资产**的发布 tag：`digests.json` 与 `walnut-admin-seed-*.tar.gz` 都从该 tag 的 Release 下载；缺任一项或 digest 不合法都会在动生产前的预检阶段失败，生产保持原样。
- 自动调用只传 `image_tag` 并 `secrets: inherit`，从不设置两个豁免布尔值，因此自动发布始终走严格路径。
- 手动触发选择的是 **workflow 所在的 ref**：workflow 定义与解密出的 env 来自所选 ref（通常为默认分支）；`image_tag` 只决定拉取的镜像，以及从该 tag 的 Release 下载的 `digests.json` 与 seed 资产。回滚不是把整个仓库退回旧 tag。
- `concurrency.group` 为按 `environment` 分组的 `deploy-<environment>`，`cancel-in-progress: false`：不取消在途部署；但 GitHub 同组只保留一个 running 与一个 pending，更新的排队请求会取消旧的 pending，不保证每次请求都执行。顶层 `permissions: contents: read`。

## 权限、并发与密钥

| 名称                                                                 | 使用位置                                             | 用途                                                         |
| -------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| `ENV_KEYS`                                                           | `decrypt-env`                                        | 解密 `env-encrypted/` 到 `env-local/`                        |
| `TCR_USERNAME` / `TCR_PASSWORD`                                      | runner 校验镜像；服务器 `docker compose pull` 前登录 | 登录腾讯云 TCR                                               |
| `PROD_SERVER_HOST` / `PROD_SERVER_USERNAME` / `PROD_SERVER_PASSWORD` | `scp-action`、`ssh-action`、失败注解步骤             | 上传部署文件、执行远端脚本、取回判定                         |
| `GITHUB_TOKEN`                                                       | `gh release download`                                | 从该 tag 的 Release 下载 `digests.json` 与 seed 资产（只读） |

- workflow 没有声明 job 级 `environment:`，因此**没有** GitHub Environment 的保护规则、审批或环境专属 secrets；上述都是仓库级 secrets，由 `release.yml` 通过 `secrets: inherit` 传入。
- `decrypt-env` 把密钥写到 `.env.keys`，执行 `pnpm setup-env` 后立即删除；`TCR_PASSWORD` 只经 stdin 传给 `docker login`；数据库角色口令经 `docker exec -e` 传变量名、由 psql `\getenv` 读取，不进入 `psql` 参数或日志；post-verify 与 readiness 的注解只取判定行，不回显密钥。

## 部署流程图

```mermaid
flowchart TD
  C["release.yml workflow_call"] --> J["deploy job<br/>ubuntu-latest / 25m"]
  M["手动 workflow_dispatch"] --> J
  J --> S1["checkout、install、decrypt-env"]
  S1 --> S2["Verify images exist in TCR"]
  S2 --> S3["Read digests from the release"]
  S3 --> S4["Verify registry image digests"]
  S4 --> S5["Download / Clear / Upload seed asset"]
  S5 --> S6["Generate server env files<br/>preflight 与组装 deploy-files"]
  S6 --> S7["Upload env files to server"]
  S7 --> S8["Deploy on server<br/>同步配置、拉镜像、迁移"]
  S8 --> S9["Verify image digests on server<br/>上线后复核"]
  S9 --> S10["Seed reference data on server<br/>db:seed:pg 与 demo-to-prod"]
  S10 --> S11["Wait for health after seeding"]
  S11 --> S12["Verify login readiness on server"]
  S12 --> S13["Diagnose origin<br/>仅告警"]
  S13 --> S14["Post-deploy verification<br/>post-verify.sh"]
  S14 --> S15["Fetch failure verdict<br/>仅 failure 且对应 outcome 失败"]
  S14 --> S16["Summary<br/>always"]
  S15 --> S16
```

## Runner 侧准备

### 检出、安装与解密

`actions/checkout` → `pnpm/action-setup` → `actions/setup-node`（Node `24.24.0`，pnpm 缓存）→ `pnpm install --frozen-lockfile`（只用于 `pnpm setup-env`）→ `Decrypt environment files`（composite action，输入来自 `ENV_KEYS`）。

### 校验镜像存在

`Verify images exist in TCR`：在 runner 上 `docker login` 后对 `nginx`、`backend`、`frontend` 逐个执行 `docker buildx imagetools inspect "$REGISTRY/$IMAGE_NS/$img:$TAG"`；任一不存在即 `::error::` 退出。此步只证明 tag 存在，不核对 digest。

### 发布资产与 digest 预检（动生产前）

- `Read digests from the release`：先删除残留的 `digests.json`，再 `gh release download "$TAG" --pattern digests.json --dir . --clobber`；资产缺失、文件为空或不是 JSON 对象都会 `::error::` 失败。随后用 `jq` 把 `nginx`、`backend`、`frontend` 的 digest 写入 `DIGEST_*` 环境变量。
- `Verify registry image digests`：对三个镜像逐个核对。发布记录中的 expected 必须是 `sha256:` 前缀（空、`n/a` 都失败）；用 `docker buildx imagetools inspect` 取 registry 当前 manifest digest，取不到或与 expected 不一致都失败；三个镜像全部一致才继续。
- `Download seed asset from the release`：下载 `walnut-admin-seed-*.tar.gz` 到 `seed-asset/`，必须恰好匹配一个文件；缺失或多于一个都失败。
- `Clear previous seed asset on server` 先通过 ssh 删除服务器上的 `/home/ubuntu/walnut-admin/deploy/seed-asset`（避免跨版本累积后 Seed 步骤的通配符展开成多个归档、解包错资产），随后 `Upload seed asset to server` 把本地 `seed-asset/` 通过 scp 传到同一路径，供后面的 Seed 步骤读取。
- 以上步骤都在 `Generate server env files`、`Upload env files` 与 `Deploy on server` 前；任一失败时**生产服务尚未改动**（未上传部署 env、未重启容器、未迁移）；其中 seed 的清理与上传只改部署目录里的 `seed-asset/`。

### Generate server env files：生产 preflight 与 deploy-files

`Generate server env files` 在解密后先读 `apps/server/env-local/.env.production`，只输出模式、布尔值与存在性，不打印密钥（此时只有 seed 资产已上传到部署目录，尚未上传 env，也未改动容器与数据库）：

| 正常路径条件                       | 要求                                                     |
| ---------------------------------- | -------------------------------------------------------- |
| `AUTH_ADMISSION_MODE`              | 只能是 `all` 或 `default-deny`                           |
| `AUTH_ADMISSION_COVERAGE_MANIFEST` | 必须非空，指向镜像内 `/app/auth-admission-coverage.json` |
| `AUTH_ALLOW_OBSERVE_IN_PROD`       | 只能未设置、`0` 或 `false`；`1` / `true` 与脏值都失败    |

**受控临时回滚豁免**：只有直接手动 `workflow_dispatch` 且输入 `allow_auth_observe_exemption=true`，同时 env 的 `AUTH_ALLOW_OBSERVE_IN_PROD` 为 `1`/`true` 且 `AUTH_ADMISSION_MODE` 为 `observe`/`entry` 才生效；只给输入、只改 env、或收紧模式下勾选都会失败。生效时写 `AUTH_OBSERVE_EXEMPTION_ACTIVE=true`、打 warning，summary 顶部也有警告；这是临时窗口，到期必须改回 `all`/`default-deny`、移除 observe 标志并重新加密 env。

**新库首装放行**：只有直接手动触发且 `allow_auth_bootstrap=true` 才把 `AUTH_BOOTSTRAP_ALLOWED` 置真；它对登录 readiness 的作用仅限“`sys_user_identity` 0 行且 root/developer 都不存在”的干净空库，把缺凭证降级为 warning。任何中间态仍严格失败；放行后必须立即补齐凭证，并以默认 `false` 重跑严格 readiness（命令见 [服务器部署手册]）。

preflight 通过后继续：

- 把 `apps/server/env-local/.env.production` 的 `APP_REDIS_HOST` 改写为 `prod-single-redis`、`DATABASE_PG_HOST` 改写为 `postgres`。
- 断言 `DATABASE_PG_USER`、`DATABASE_PG_PASS`、`DATABASE_PG_NAME`、`APP_REDIS_PASS`、`DATABASE_PG_APP_PASS` 非空；`DATABASE_PG_APP_PASS` 仍等于 dev 引导密码时直接失败（后端启动守卫同口径）。
- 组装 `deploy-files/`：`.env.production`、`post-verify.sh`、`nginx/conf.d/` 与 `nginx/frontend-server.conf`、`docker-compose.yml`；`.env` 含 `IMG_TAG` 与由 env 提取的 `POSTGRES_USER`、`POSTGRES_PASSWORD`、`POSTGRES_DB`、`REDIS_PASSWORD`；`seed-tooling.tar.gz` 由 `tooling/scripts/bin` 与 `tooling/scripts/src` 加上 `{"type":"module"}` 的 `package.json` 打成。

`Upload env files to server` 用 `appleboy/scp-action` 把 `deploy-files/` 上传到 `/home/ubuntu/walnut-admin/deploy/`。

## 服务器侧步骤

### Deploy on server

1. 清理 `/tmp/post-verify.log` 与 `/tmp/auth-readiness.log`，防止该流程早失败时取到前一轮判定；随后在配置覆盖 / 容器重建 / 迁移前执行迁移前 `pg_dump -Fc` 备份（失败即中止；位置 / 留存 / 恢复见 [服务器部署手册] 的「迁移前数据库备份（自动）」）。
2. 把 `deploy-files/.env`、`.env.production`、`post-verify.sh`、`seed-tooling.tar.gz` 移到部署目录，保留 `deploy-files/nginx` 与 `docker-compose.yml` 供同步。
3. **同步入口 nginx 配置**：按来源分层备份到 `nginx-backup/<时间戳>/`（`conf.d/`、`frontend-server.conf`，`.snapshot` 记录同步前是否存在）。覆盖后先 `nginx -t`，通过才 reload，再以 `curl --resolve www.walnut-admin.com:443:127.0.0.1` 探测 `/`（200/301/302）。失败且 `.snapshot` 存在时按快照精确恢复：从 `backup/conf.d/` 原地清空并拷回 `conf.d`（不重建挂载目录），`frontend-server.conf` 按存在性恢复或删除；不会混入入口 `conf.d`。`.snapshot` 缺失时保留当前配置并 WARN。回滚后 reload 并重探，打印探测值；该步骤**不因此失败**，继续部署。
4. **同步 `docker-compose.yml`**：备份到 `compose-backup/<时间戳>/`，覆盖后 `docker compose config -q`；失败则恢复备份并 `exit 1`。成功时打印服务集合与将随 `--remove-orphans` 移除的 orphan 容器（只删容器，不删数据卷）；独立 compose 项目的 mongo 只提示，不处置。
5. **同步数据库应用角色**：若 `prod-postgres` 存在，确保容器运行并等 `pg_isready`（最多 60 秒）；读 `DATABASE_PG_APP_USER`、`DATABASE_PG_APP_PASS` 与 `.env` 的 `POSTGRES_USER`；确认口令确实经 `docker exec -e APP_PASS` 传入，然后用 psql `\getenv` 与 `format` 在角色不存在时 `CREATE ROLE ... LOGIN NOSUPERUSER NOBYPASSRLS`，并无条件 `ALTER ROLE` 对齐口令。容器不存在则跳过（首部署由 `POSTGRES_PASSWORD` 初始化）。
6. 只更新 `.env` 的 `IMG_TAG=<TAG>`；打印部署前 `docker compose ps` 的容器与镜像映射；服务器端登录 TCR；只执行 `docker compose pull backend frontend nginx worker`（不重拉 postgres / redis）。
7. `docker compose up -d --remove-orphans`（不带 `--wait`）：postgres / redis 仍等 `service_healthy`，`nginx` 只等 backend `service_started`（避免迁移与 seed 前卡在 backend healthy）。随后 `docker compose up -d --no-deps --force-recreate backend worker`，最多等 120 秒让 `walnut-backend` healthy，超时只告警；再强制重建 `frontend nginx`。强制重建重置 `RestartCount` 与累计日志，避免 post-verify 误判。
8. **数据库迁移**：探测 TypeORM CLI（`node_modules/typeorm/cli.js` 或 `typeorm.js`）与 `dist/apps/cli/src/data-source.cli.js`。两者都在时 `docker compose run --rm -T backend node <cli> migration:run -d ...`；只有 data-source 时用 `docker compose exec -T -e MIGRATION_ENV=1 backend node -e` 执行 `DataSource.runMigrations({ transaction: 'each' })`；data-source 缺失报错退出。完成后写 UTC 时刻到 `.health-check-since`。
9. 打印部署后 `docker compose ps` 与 `docker inspect` 的容器与镜像映射；`docker image prune -f --filter until=72h`；确认服务器有 `curl`，经入口 nginx 本机探测前端 `/`，期望 200/301/302。

### Verify image digests on server（上线后复核）

`Deploy on server` 之后通过 ssh 复核实际运行镜像：对 `walnut-nginx`、`walnut-backend`、`walnut-frontend` 逐个检查。发布记录 digest 必须是 `sha256:` 前缀（空、`n/a` 失败）；先读容器 `.Image` 镜像 ID，再取 `docker image inspect` 的 `RepoDigests` 首行；镜像 ID 或 RepoDigests 取不到也失败，actual 未包含 expected 即 `MISMATCH`。任一失败整步退出 1。预检已确认发布记录与 registry 一致，这里失败通常表示容器没切到目标镜像、pull 异常，或预检后 tag 又被覆盖；workflow 不会自动回退生产。

### 注入参考数据与 Demo 数据平面

- `Seed reference data on server`（`ssh-action`，`command_timeout: 15m`）使用前面已上传到 `seed-asset/` 的资产与部署目录的 `seed-tooling.tar.gz` 在服务器上执行：
  1. `tar xzf seed-asset/walnut-admin-seed-*.tar.gz -C seed-staging` 并要求存在 `seed/`；解压 `seed-tooling.tar.gz`；定位 backend 容器，清空 `/app/seed-ref`、`/app/seed-tooling` 后 `docker cp` 进容器（`docker cp` 到已存在目录会多套一层）。
  2. 在 backend 容器内运行容器内的 seed 工具：先 `db-seed-pg.ts --seed-dir /app/seed-ref --env-file /app/env-local/.env.production --dry-run`，通过后再运行同一命令但不带 `--dry-run`（真实 upsert）。语义是按 id upsert、库收敛到仓；junction 只补缺；`app_key` 缺 ACTIVE 才现造。随后在 postgres 容器内用 psql 打印 `app_setting`、`sys_dict_data`、`sys_dict_type`、`sys_lang`、`sys_locale`、`sys_menu`、`sys_role`、`sys_user` 行数，非数字即失败。
  3. 若 `seed-staging/demo` 存在：清空 `/app/demo-ref` 后拷入 demo bundle，探测 `schema.json`。以 `db-data-plane.ts --direction demo-to-prod --source-dir /app/demo-ref --target-env-file /app/env-local/.env.production --allow-new-tables` 先跑只读 dry-run（输出 `/app/logs/db-data-plane/<UTC 时间戳>/dry-run`，带 schema 时加 `--schema-file /app/demo-ref/schema.json`；没有 `--dry-run` 参数），退出码 0 才加 `--apply` 写 `.../apply`（单事务）。成败都把 run 目录回拷到宿主 `db-data-plane-runs/<时间戳>`（只留最近 5 份），失败即 `exit 1` 并打印现场；成功断言 `apply/report.json` 含 `"ok": true` 并清理容器侧临时物，失败保留现场。资产无 `demo/` 则跳过。
  4. 清理容器内 `/app/seed-ref`、`/app/seed-tooling`、`/app/demo-ref` 与宿主 `seed-staging`、`seed-tooling`、`seed-asset`。

> `backup.json` 含 Prod 行级敏感值，只在服务器本地 `db-data-plane-runs/` 保留，**不得**上传为 artifact、附到 GitHub Release 或提交进 git；定期排查后由运维手工清理。完整数据口径、允许的表与恢复命令见 [服务器部署手册] 的「发版数据顺序与 Demo 数据平面」一节。

### Wait for health after seeding

`docker compose version --short` 次版本号 `>= 17` 时用 `docker compose up -d --wait --wait-timeout 180 --remove-orphans`，否则退回 `up -d --remove-orphans`；之后都显式轮询 `walnut-backend` 的 `State.Health.Status` 为 `healthy`（最多 180 秒，超时 ERROR 退出 1），再打印 `docker compose ps`。若 `.health-check-since` 非空只扫其后日志（`--since`，最多 200 行），否则 `docker compose logs --tail=40 backend`；出现 `ERROR` 或 `SyntaxError` 即失败。放在 seed / demo 之后，空库首启的后端在数据注入前可能先报错一轮。

### Verify login readiness on server

- 重新从 `seed-tooling.tar.gz` 解包并拷入 backend 容器的 `/app/seed-tooling`，运行 `node /app/seed-tooling/bin/db-auth-readiness.ts --env-file /app/env-local/.env.production`；仅当 `AUTH_BOOTSTRAP_ALLOWED=true` 时追加 `--allow-bootstrap`。日志写 `/tmp/auth-readiness.log` 并打印，脚本退出码决定该步成败；随后清理容器内工具目录。
- 默认严格（fail-closed）：DB 可达且相关表存在、`sys_user_identity` 非空、password 行符合 `opaque-v1` 且当前 env 可解、内置 root / developer / admin 账号与角色存在并生效、root 的 email / phone 身份齐全且 verified；另打印部分 env 指纹前 10 位。只读不写库；失败即 job 失败，后续 `Diagnose origin` 与 `Post-deploy verification` 被跳过，`Fetch failure verdict` 会在 `if: failure()` 下取回 `AUTH-READINESS FAILED` 行。完整判据与首装收尾见 [服务器部署手册]。

### Diagnose origin 与 Post-deploy verification

- `Diagnose origin (runner side)`：从 runner 用 `curl --resolve` 直连服务器 IP，探测前端 `/`、API 静态路由 `/w/v1/static/images/demo.png`，并在两个域名上检查 `Strict-Transport-Security`、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy` 是否出现。不满足时只打 `::warning::` 与 `ORIGIN-DIAG-NOT-OK`，**不使 job 失败**，以便把最终判定留给 post-verify。
- `Post-deploy verification`（`ssh-action`，`command_timeout: 10m`）在服务器执行 `bash post-verify.sh 24 5` 并把输出写到 `/tmp/post-verify.log`；通过则打印日志并 `::notice::`，失败则打印日志、取第一条 `POST-VERIFY FAILED` 输出 `::error::` 注解并退出 1。
- `post-verify.sh` 在 24 次 × 5 秒轮询里核对：`walnut-backend` / `walnut-frontend` / `walnut-nginx` / `walnut-worker` 为 running 且 `RestartCount=0`；镜像 tag、后端 healthy/启动标记及致命日志（只放行已知良性的空库 `app_setting` SyntaxError）；frontend 与入口 nginx 无**本应用** 5xx（按 referer、已知爬虫 UA、扫描路径降噪，未识别流量 fail-closed）；经 127.0.0.1 探测前端 `/`、API 静态图 200，经入口 nginx 的 `/health/ready` 与 `/internal/metrics` 404；两个域名都带齐安全响应头（只比头名）。任一硬条件超时即退出 1。完整判据见 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)。

### Fetch failure verdict 与 Summary

- `Fetch failure verdict (annotation)` 只在 `if: failure()` 运行：安装 `sshpass` 后，仅当 `Post-deploy verification` 的 outcome 为 `failure` 时取回并解析 `/tmp/post-verify.log`；仅当 `Verify login readiness` 的 outcome 为 `failure` 时取 `/tmp/auth-readiness.log`；把 `POST-VERIFY FAILED`、`AUTH-READINESS FAILED`、bootstrap 警告等转成注解，并附带最近一轮快照与容器 / 端口 / 磁盘状态。更早步骤失败不会带出前一轮判定；装不上 `sshpass` 只告警并退出 0，此时没有判定注解。
- `Summary` 始终运行：有生效的临时豁免或 bootstrap 放行时输出警告横幅；表格列出环境、`IMG_TAG`、两个开关状态、各门禁所在步骤与 `job.status`。

## 回滚与重发

**重发同一 tag**：Actions → Deploy → Run workflow，`image_tag` 填当前 tag，`environment=prod`，两个豁免输入保持 `false`。它只重跑纯部署，不重建镜像；适合 post-verify 瞬态失败、需要重新走一遍 preflight / 迁移 / seed / readiness 的场合。同一 run 上 Re-run 也使用同一提交与同一定义。

**回滚到较早发布 tag**：

1. 选一个 TCR 上三个镜像仍在、其 GitHub Release 含 `digests.json` 与 seed 资产的较早 tag。
2. Actions → Deploy → Run workflow：`image_tag` 填该较早 tag，`environment=prod`，两个豁免输入默认 `false`（仅当旧镜像确实要求 observe/entry 且已按受控窗口修改 env 时，才按 [服务器部署手册] 勾选 `allow_auth_observe_exemption`，到期必须撤掉）。
3. workflow 先确认镜像存在、发布资产齐全且 registry digest 与记录一致，再做 env preflight 与旧镜像部署；随后迁移（仅向前）、上线后 digest 复核、seed 收敛、demo 数据平面（若旧资产带 `demo/`）、健康与 readiness、post-verify。

**回滚边界**：

- 迁移和数据库结构**不会回退**：新版本已执行的迁移保留，旧镜像必须兼容当前库结构；seed 会把参考数据收敛到旧 tag 仓库形态，demo 数据平面会把其覆盖的表按旧 bundle 处理，失败时单事务回滚仅限该次 run。
- 不自动恢复备份：`db-data-plane` 的 `backup.json` 是 CLI 级行级逆操作物，保留份数有限，不替代 `pg_dump` 或云备份；需要恢复数据时按 [服务器部署手册] 的 `--direction restore` 或 PG 备份流程处理。
- 不删除或回滚数据卷、不重置 postgres / redis、不修改 GitHub Release 与 tag。手动在服务器上 `sed` 改 `IMG_TAG` 后 `docker compose pull && up -d --wait` 是应急兜底，会绕过 preflight、迁移 / seed / 数据平面、readiness 与 post-verify；应急后应尽快用 Actions 的 Deploy 重走正常路径。
- 手动 dispatch 的 workflow 定义与 env 来自所选 ref（通常默认分支），不是 `image_tag` 对应的旧 tag；只有复用的自动发布才从 tag 自身取 workflow 与 env。

## 关键不变量与安全约束

- 只拉取 `backend`、`frontend`、`nginx`、`worker` 四个应用镜像；postgres 与 redis 基础镜像不重拉，避免 Docker Hub 镜像源故障阻塞发布。`worker` 与 backend 共用同一镜像、只换 `command`。
- 每次部署都把仓库解密出的 `.env.production` 与 `.env` 整体覆盖到服务器；要改生产 env 必须改 `apps/server/env-encrypted/.env.production` 并用 dotenvx 单值加密提交，只改服务器文件会在下次部署被覆盖且绕过 preflight。
- 发布资产与 digest 预检（镜像存在、`digests.json` 完整且每个 digest 为 `sha256:` 前缀、与 registry 一致、seed 资产恰好一个）全部在 `Generate / Upload / Deploy on server` 前完成，任一失败停机且生产未改动；上线后再用容器 `RepoDigests` 复核一次。
- 数据顺序固定：迁移前备份 → `compose up` 与强制重建 → 迁移 → seed dry-run / apply → demo-to-prod dry-run / apply → 等待健康 → 登录 readiness → post-verify。任一硬步骤非零退出即阻断后续步骤。
- 配置同步有备份与校验：nginx 失败按 `.snapshot` 精确回滚并记录 WARN（不使 job 失败；备份缺失时保留当前配置）；compose 校验失败则恢复并让 job 失败。`--remove-orphans` 只移除本项目服务集合里不存在的容器，不删数据卷；独立 mongo compose 项目不在本流程处置。
- 数据平面先只读 dry-run，失败不执行 `--apply`；apply 为单事务，失败整笔回滚（schema 与数据）；证据回拷失败也判失败。`backup.json` 仅服务器本地，严禁出网或进入 git / artifact / Release。
- 登录 readiness 默认严格；两个豁免开关只能由手动 dispatch 显式输入，且 `allow_auth_bootstrap` 只放行干净空库；自动 release 从不传它们。
- 无 GitHub Environment 审批门；能触发 workflow 或改仓库 env 的人即具备生产发布权限。`GITHUB_TOKEN` 仅有 `contents: read`，prune 仅清 72 小时前的未用镜像。

## 已知边界与实现观察

- **environment 只是标签**：`workflow_call` 的调用方理论上可以传 `environment` 为任意字符串，但 secrets、主机与部署路径仍固定指向生产；没有按环境切换的保护。
- **豁免事件判断依赖调用方**：preflight 判断的是 `github.event_name == workflow_dispatch`；可复用工作流中的该值取自调用方事件，若未来有由 `workflow_dispatch` 触发的调用方通过 `workflow_call` 传入豁免输入，该判断不能区分“直接手动触发 deploy.yml”。当前 `release.yml` 不暴露这两个输入，所以自动链不受影响；新增调用方时不要把这两个输入透传成可配置。
- **旧 tag 缺发布资产**：回滚到缺少 `digests.json` 或 seed 资产的旧 Release 会在动生产前的预检阶段失败，生产保持原样；这类 tag 只能改用资产齐全的 tag，或按 [服务器部署手册] 走服务器侧应急兜底。可用 `gh release view <tag> --json assets` 预先确认。
- **进入 `Deploy on server` 之后的失败不会自动回退**：预检失败不会改动生产；但一旦开始同步配置、拉镜像并重启容器，后续迁移、上线后 digest 复核、seed / demo 数据平面、健康等待、readiness 或 post-verify 任一步失败，生产都可能已处于新镜像 / 新配置的部分完成状态，需要按排查表修复后重发，或回滚到上一可用 tag。

## 失败排查

| 现象 / 失败步骤                                                                      | 可能原因                                                                                                                                  | 处置                                                                                                                                                 |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Verify images exist in TCR`                                                         | tag 拼错、尚未构建、镜像被 TCR 生命周期策略清理                                                                                           | 核对三个镜像 tag；换一个仍存在的发布 tag                                                                                                             |
| `Generate server env files` preflight                                                | `AUTH_ADMISSION_MODE` / `AUTH_ALLOW_OBSERVE_IN_PROD` / 覆盖清单 / dev 引导密码不合规                                                      | 改仓库 `env-encrypted/.env.production` 并按文档单值加密；不要用豁免输入掩盖正常路径问题                                                              |
| `Read digests from the release`、`Verify registry image digests` 或 seed 下载 / 上传 | 该 tag 的 Release 缺少 `digests.json` 或 seed 资产、JSON 非法、digest 空 / `n/a`、registry digest 与发布记录不一致、seed 资产不是恰好一个 | 预检在动生产前失败，**生产服务未改动**（可能已清理/上传部署目录的 `seed-asset/`）；选具备完整资产的发布 tag，或按已知边界走服务器侧应急兜底          |
| `Verify image digests on server` 失败                                                | 上线前已核对通过，但容器切换后实际运行的镜像 ID / RepoDigests 取不到、仍非记录中的 digest，或预检之后 tag 被覆盖                          | 生产已切换且不会自动回退；排查容器的 `Config.Image` 与 registry，改用另一已知良好 tag 重部署，并记录事件                                             |
| 同步 compose 失败                                                                    | 仓库 compose 有 YAML 或变量插值错误                                                                                                       | 旧文件已恢复、job 已中止；修仓库 compose 后重新触发 Deploy                                                                                           |
| 同步数据库角色失败                                                                   | env 缺 `DATABASE_PG_APP_USER` / `DATABASE_PG_APP_PASS`、postgres 60 秒内未就绪、口令未传入                                                | 看 `Generate server env files` 与 server 日志；补齐 env 或检查 `prod-postgres` 状态                                                                  |
| 迁移失败                                                                             | data-source 编译产物不在镜像、TypeORM CLI 探测不到、迁移 SQL 失败                                                                         | 看迁移日志；若 `data-source.cli.js` 缺失需重建镜像；补丁修好后重跑 Deploy                                                                            |
| seed / demo 数据平面失败                                                             | seed 表 / 列不匹配、schema 缺失、dry-run 发现冲突、apply 事务回滚                                                                         | 看 job 日志与服务器 `db-data-plane-runs/<ts>/{dry-run,apply}` 的 report / plan / audit；先修数据或 schema 再重跑；`backup.json` 本地人工排查且勿外传 |
| `Wait for health after seeding` 或 `Verify login readiness`                          | 后端启动报错、依赖缺失、空凭证库、口令密钥指纹不一致、角色未生效                                                                          | `Fetch failure verdict` 注解已给判定行；按 [服务器部署手册] 修复凭证 / 数据后重新触发 Deploy；首装只能用 bootstrap 窗口并须立即收尾                  |
| `Post-deploy verification` 失败                                                      | 容器重启、镜像 tag 不符、后端日志致命错误、本应用 5xx、探针挡板失效、安全头缺失、端到端非 200 或超时                                      | 注解里的 `POST-VERIFY FAILED` 已给原因；在服务器上 `bash post-verify.sh 6 5` 复跑并看它打印的日志；修环境或配置后用同一 `image_tag` 重发 Deploy      |
| `Diagnose origin` 只出现 warning                                                     | runner 到源站的公网可达性 / 安全头观察未通过                                                                                              | 这是告警不是失败；继续看后续 post-verify 判定，并联系基础设施侧排查安全组 / 防火墙 / CDN                                                             |
| nginx 同步 WARN 或回滚后异常                                                         | 新 `conf.d` 校验或探测失败；备份完整时已按 `.snapshot` 精确回滚；`.snapshot` 缺失时 workflow 保留当前配置并 WARN                          | 看日志中的 WARN 与回滚后探测值；核对 `nginx-backup/<ts>`、`nginx/conf.d/` 与 `nginx/frontend-server.conf`；修复仓库 nginx 配置后重新触发 Deploy      |

**重跑建议**：先由注解定位是 preflight、迁移、seed、readiness 还是 post-verify；修好输入 / env / 仓库配置后重新触发 **Deploy** workflow（同 tag 或目标回滚 tag），不要去重跑 `release.yml` 的 `images` 来“修”部署失败，那会重建并覆盖同 tag 镜像。

## 源码与配置

- workflow：[`.github/workflows/deploy.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/deploy.yml)
- 调用链：[`.github/workflows/release.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/release.yml)
- 环境解密：[`.github/actions/decrypt-env/action.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actions/decrypt-env/action.yml)
- 部署编排：[`deploy/docker-compose.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/docker-compose.yml)、[`deploy/nginx/conf.d/`](https://github.com/walnut-admin/walnut-admin/tree/main/deploy/nginx/conf.d)、[`deploy/nginx/frontend-server.conf`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/nginx/frontend-server.conf)
- 部署后验证：[`deploy/post-verify.sh`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/post-verify.sh) 与 [`deploy/post-verify.test.sh`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/post-verify.test.sh)
- 首装 / 回滚 / 登录 readiness 操作手册：[`deploy/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)
- 数据平面：[`tooling/scripts/src/db/data-planes/catalog.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/data-planes/catalog.ts)
- 登录 readiness：[`tooling/scripts/src/db/auth-readiness.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/auth-readiness.ts)
- 后端启动准入：[`apps/server/libs/config/src/utils/auth-enforce.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/libs/config/src/utils/auth-enforce.ts)
- 相关文档：[Release 发布流水线](./release.md)、[warm-registry-base 基础镜像预暖](./warm-registry-base.md)、[CI/CD 与容器构建](/content/monorepo/ci-cd)、[发布 & 发版指南](/content/monorepo/release)、[CI 流程总览](/content/infrastructure/ci/)

[服务器部署手册]: https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md
