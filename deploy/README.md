# Walnut Admin 服务器部署手册（全容器化）

## 首次初始化（一次性）

1. **安装 Docker + Compose 插件**（Ubuntu 24.04）：

```bash
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
docker compose version   # 确认 Compose v2
```

2. **创建部署目录并放置文件**：

```bash
mkdir -p /home/ubuntu/walnut-admin/deploy
# 从本仓库拷贝 deploy/ 目录作为初始骨架（nginx/ 等；docker-compose.yml 与 nginx/conf.d
# 由 CI 每次部署自动同步，.env 与 env/ 也由 CI 自动生成）
# 目录结构：
#   /home/ubuntu/walnut-admin/deploy/
#   ├── docker-compose.yml    ← CI 每次部署同步（覆盖前备份到 compose-backup/）
#   ├── .env                  ← CI 自动生成（IMG_TAG + 数据层密码）
#   ├── env/.env.production   ← CI 自动生成（后端 env，见 deploy/env/README.md）
#   ├── nginx/
#   │   ├── conf.d/*.conf     ← 域名/证书路径已按现网填写
#   │   └── certs/            ← SSL 证书 4 个文件（命名见第 4 步）
#   ├── logs/
#   ├── backups/              ← 迁移前 PG 备份（pre-migration-<UTC>.dump + .sha256；目录 700、文件 600；
#   │                           只保留最近 5 份，仅服务器本地，不传 artifact / GitHub / git）
#   └── db-data-plane-runs/   ← 发版数据平面 run 证据（report/plan/audit + 含敏感行的 backup；
#                               仅服务器本地、保留最近 5 份，不传 artifact / GitHub / git）
```

3. **准备后端 env**：无需手动准备——`env/.env.production` 由 CI 每次部署自动生成（连接串 host 已替换为容器服务名）；仅本地验证场景才按 `deploy/env/README.md` 手动生成。

4. **放置证书**：把 4 个证书文件直接放入服务器 `/home/ubuntu/walnut-admin/deploy/nginx/certs/`（即本仓库 `deploy/nginx/certs/`）。该目录经 docker-compose 挂载为容器内 `/etc/nginx/certs/`，nginx 按 conf 中的路径读取，**无需其他操作**。

   固定 4 个文件（两个域名各一对证书 + 私钥，命名与 `nginx/conf.d/` 中 `ssl_certificate` / `ssl_certificate_key` 一一对应）：

   | 文件                       | 用途                                                          |
   | -------------------------- | ------------------------------------------------------------- |
   | `www.walnut-admin.com.pem` | 前端域名证书（含完整链，腾讯云 bundle），`frontend.conf` 引用 |
   | `www.walnut-admin.com.key` | 前端域名私钥                                                  |
   | `api.walnut-admin.com.pem` | API 域名证书（含完整链，腾讯云 bundle），`api.conf` 引用      |
   | `api.walnut-admin.com.key` | API 域名私钥                                                  |

5. **填写 deploy/.env**：无需手动填写——由 CI 每次部署自动生成（数据层密码从解密产物提取）。

6. **启动（首次会先拉数据库镜像，需国内镜像源或稍等）**：

```bash
cd /home/ubuntu/walnut-admin/deploy
docker compose up -d
docker compose ps   # 数据层应为 healthy；空库首装时 backend 可能尚未 healthy
```

后端容器的 healthcheck 探的是 `/health/ready`（W2-B 起）：PG `SELECT 1` 与 Redis `PING`
都真实可用才判 healthy；backend / worker 仍依赖 postgres / redis `service_healthy`（redis
自带带密码 PING 的 healthcheck），**nginx 对 backend 只等 `service_started`** —— 否则空库首装
会在迁移 / seed 之前卡在 backend healthy 上。`docker compose up -d` 返回只表示容器已创建，
**不代表全部 healthy**：空库首装时 backend 在首次部署工作流完成 migration / seed 之前可能
不 healthy（甚至重启）；健康以 `/health/ready` 与部署工作流的显式等待（`Wait for health after
seeding`）及 post-verify 为准。

手动操作注意：空库首次启动用不带 `--wait` 的 `docker compose up -d` 先创建容器，再触发
**Actions → Deploy** 完成迁移 / seed / readiness；`docker compose up -d --wait` 会等 backend
healthy，只适合数据库已迁移 / 已 seed 的升级或部署完成后的复核，**不能作为空库首装的唯一方式**。
探针只挂在编排网络内 —— nginx 对公网 `/health/` 返回 404，
语义见 [`backend/modules/system-data.md`](../apps/docs/src/zh-CN/content/backend/modules/system-data.md) 的「探针端点」小节。

7. **下线旧体系**（确认新栈健康后）：

```bash
pm2 delete walnut-admin-nestjs-prod        # 停旧后端
systemctl stop nginx && systemctl disable nginx   # 停宿主机 nginx
```

## 日常更新（tag 发布自动执行）

发布流程：`pnpm release` → changeset 版本号 + changelog → commit → 打 tag `vX.Y.Z` → push。
推 tag（或手动 `workflow_dispatch`，`skip_deploy` 可跳过部署）会触发 `.github/workflows/release.yml`：

```
guard（ref_type=tag、vX.Y.Z、tag == apps/admin 版本）
  ├─ verify（发版质量复核，不等于全量 CI）┐
  └─ images（构建推送三镜像）              ┴→ GitHub Release → deploy（拉镜像 + 分批强制重建 + 迁移 + seed + Demo 数据平面 + 健康检查 + 登录 readiness + post-verify）
```

`verify` 与 `images` 在 `guard` 之后并行：`release` 要两者都成功，`deploy` 还要 `release` 成功。
并行意味着 `verify` 失败时三镜像（及 `nginx:brotli`）可能已推到 registry，但不会创建 Release 或部署。

服务器侧由 CI 自动完成。下面这条手动命令**只相当于编排层的 `pull` + `up`**，不是真实部署的等价替代：

```bash
cd /home/ubuntu/walnut-admin/deploy && docker compose pull && docker compose up -d --wait
```

真实自动部署还包含：动服务器前校验目标 tag 的 Release 资产（`digests.json`、seed 资产）与镜像
digest；在配置覆盖 / 容器重建 / 迁移前执行迁移前 `pg_dump -Fc` 备份；同步 `docker-compose.yml` 与 nginx 配置（带校验 / 回滚）、`--remove-orphans` 清理孤儿
容器；分批强制重建 backend/worker 与 frontend/nginx；跑 migration；上传并注入 seed 资产
（含 Demo 数据平面）；等待健康（`Wait for health after seeding`）、登录 readiness 与 post-verify；
部署后按发布记录核对线上镜像 digest。

- 服务器上的 `docker-compose.yml` 每次部署由 CI 从仓库同步（覆盖前备份到 `compose-backup/<时间戳>/`；
  `docker compose config` 校验失败会自动回滚并中止部署）。`up -d --remove-orphans` 会移除服务集合里
  已不存在的旧容器 —— **只删容器，不删任何数据卷**
- commit / PR 只跑质量门禁（`ci.yml`，不含 Docker）；只有 tag 才构建镜像
- 构建失败的补救：在该 run 上点 **Re-run all jobs**（同一个 tag，缓存命中后会快很多）
- 镜像 tag = 发布 tag（如 `v1.2.3`）；TCR 上同时保留 `nginx:brotli` 稳定别名

### 迁移前数据库备份（自动）

每次部署进入 `Deploy on server` 后，在覆盖配置、重建容器、执行迁移或 seed **之前**，会自动对现有生产库做一次 `pg_dump -Fc`（`release.yml` 的自动发布与手动 `Deploy` 共用同一份 `deploy.yml`，均适用）：

- **位置与命名**：`/home/ubuntu/walnut-admin/deploy/backups/pre-migration-<UTC>.dump`（UTC 形如 `20261231T003000Z`），同目录生成 `.sha256` 校验文件；目录权限 `700`，备份与校验文件权限 `600`。路径与 sha256 会打印在部署日志中。
- **连接与隐私**：通过 `prod-postgres` 容器本地连接执行 `pg_dump`，只使用容器内已有的 `POSTGRES_USER` / `POSTGRES_DB`，不读取、不打印密码；备份只落在服务器本地，不进入 artifact / GitHub / git。
- **校验与失败**：检查 `pg_dump` 退出码、文件非空 / 可读、`pg_restore --list` 可读和 `sha256sum` 自检；任一失败都会**中止部署**（发生在任何迁移 / 容器重建 / 配置覆盖前，此时生产未改动）。`prod-postgres` 未运行时先启动并等待 `pg_isready`（最多 60 秒）；容器不存在但 `postgres_data` 数据卷仍在时也会中止，避免跳过备份。
- **留存策略**：只保留最近 5 份自动备份（含本次）及其 `.sha256`；清理只匹配 `pre-migration-<UTC>.dump` 严格命名且存在对应 `.sha256` 的文件，不删除目录中的其他文件。清理结果逐条打印；清理失败不会影响本次备份，但会输出 WARN。
- **空库首部署**：确认既无 `prod-postgres` 容器也无 `postgres_data` 数据卷时，跳过备份并打印 INFO（尚无现有数据库可备份）。
- **恢复提示（人工，破坏性）**：自动备份不会自动回滚；需要恢复时先核对校验和、停止写入，再人工执行 `pg_restore`：

  ```bash
  cd /home/ubuntu/walnut-admin/deploy
  sha256sum -c backups/pre-migration-<UTC>.dump.sha256
  docker compose stop backend worker
  docker cp backups/pre-migration-<UTC>.dump prod-postgres:/tmp/restore.dump
  docker exec -i prod-postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --exit-on-error /tmp/restore.dump'
  docker exec prod-postgres rm -f /tmp/restore.dump
  docker compose up -d backend worker
  ```

  `--clean --if-exists` 会删除并重建目标对象；生产恢复前先评估数据差异，必要时在隔离库演练。恢复不会回滚应用镜像、compose / nginx 配置或 Redis；完成恢复后仍需按正常门禁验证健康、readiness 与 post-verify。

### 基础镜像层预暖（仅升级 `FROM` 时需要）

`release.yml` 的镜像从 GitHub runner 跨境推送到 CCR；升级 `apps/server/Dockerfile` 的 `FROM`
（例如 `node:24.24.0-bookworm-slim`）时，新增的 base layer blob 较大，跨境上传可能超过 15 分钟
超时。日常应用发版不需要任何额外操作；换基础镜像时先手动跑
**Actions → Warm registry base image → Run workflow**（`.github/workflows/warm-registry-base.yml`）：

- 在生产服务器上拉取 `source_image`，retag 成 `ccr.ccs.tencentyun.com/tron1997/backend:<target_tag>`
  并推送 —— 借服务器到 Docker Hub / CCR 的同区网络，把基础层 blob 预置进 `backend` 仓库；
  **只预暖 backend 仓库的 node base**，不覆盖 nginx（alpine base）或 frontend（基于 nginx 镜像）；
- `target_tag` 必须属于 `base-` 专用命名空间（如 `base-node-24.24.0`），显式拒绝 `vX.Y.Z`
  发布 tag 与 `latest` / `stable` 共享别名；`source_image` 仍按字符白名单校验并禁止 `-` 开头；
  预暖 tag 只作占位，不参与部署；
- 之后正常发版的 `docker push backend:vX.Y.Z` 会命中 `Layer already exists`，只传应用层与清单；
- 默认值分别是 `node:24.24.0-bookworm-slim` 与 `base-node-24.24.0`。

### 参考数据注入（每次部署自动跑）

空库起来后界面能用，但**菜单是空的、界面显示 i18n key** —— 参考数据（菜单 / 字典 / 语言包 / 应用设置）
还没进库。它随 Release 以发版资产的形式发布，注入由部署工作流**每次部署自动执行**（没有开关 ——
挂在开关上时"打 tag 自动部署"这条路永远不注入数据，线上库一直是空的，才撤掉的）。

它做的事（`deploy.yml` 的 `Seed reference data on server` 一步）：

1. 从该 tag 的 Release 下载 `walnut-admin-seed-<版本>.tar.gz`（CI 直接 tar 仓内 `apps/server/db/seed/`
   打出；仓内存在 `apps/server/db/demo/` 时同一资产还含 `demo/`，见下一节）；
2. `scp` 到服务器，解到部署目录下的 `seed-staging/`，与 seed 工具链一起 `docker cp` 进 **backend
   容器**（容器里有 Node 24 与 pg 依赖，服务器宿主机上没有仓库和工具链）；
3. 在容器里跑 `db:seed:pg`（与开发侧同一条命令）：**按 id upsert，库收敛到仓** —— 已存在的行整行
   刷新为仓内值，junction 关联只补缺不回收，签名密钥缺 ACTIVE 才现造。幂等，重复跑安全。
4. 在 postgres 容器里用 `psql` 打印每张参考表的行数 —— 那就是可复核的证据。
5. 随后（仅当资产含 `demo/`）在同一 backend 容器里跑数据平面 `demo-to-prod`：先 dry-run、再
   `--apply`；失败阻断部署，报告/备份回拷到宿主 `db-data-plane-runs/<时间戳>/`。详见下一节。

**语义变更（明说）**：旧的"集合非空就整集跳过"通道，代价是后续版本新增的行
永远到不了已有数据的库；现在收敛到仓，仓是唯一真源。**运维在后台改过的菜单名 / 设置，必须走回灌
通道带进仓库**（`pnpm walnut db:export:pg` 出差异 → PR 审 → 随发版走），否则下次部署会被冲掉。

**在服务器上自己复核**（不用等 CI）：

```bash
cd /home/ubuntu/walnut-admin/deploy
# 参考数据是否就位（空库首跑后这些数字应当接近仓内条数）
for t in app_setting sys_dict_data sys_dict_type sys_lang sys_locale sys_menu sys_role sys_user; do
  printf '%-16s' "$t"
  docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -tA -c 'SELECT count(*) FROM $t'"
done
# 看应用是否已经能用（语言包不再返回 500）
curl -sk -o /dev/null -w '%{http_code}\n' https://www.walnut-admin.com/api/system/locale/message/zh_CN
```

**口令凭证不在这条路径上**：演示账号与第一个管理员的口令是 OPAQUE 注册记录，**绑定本环境的
`AUTH_OPAQUE_SECRET`**，不能随仓库发布。它的建立是显式的一次性操作（见
[`backend/postgresql.md`](../apps/docs/src/zh-CN/content/backend/postgresql.md) 的「哪些数据刻意不在仓库里」）。

> **2026-12-20 事故/核查（v0.3.1 生产 `sys_user_identity` 为 0 行；以下为修复前状态）**：生产 `walnut_pg` 是只有 seed+demo
> 参考数据的库，23 个账号全无口令/邮箱/手机身份、无 MFA/会话；`root` / `developer` 账号与 root 角色分配也
> 不存在，所以 visitor 登录 40103 的日志原因是 `credential-missing`（不是 OPAQUE key / Redis / 镜像）。
> 修复：从本机 dev 库补建 root/developer 档案 + 角色 + root email/phone（login+security），再用**生产
> env** 对 root/developer/admin/visitor 走真实 OPAQUE 注册（`db:seed:pg --admin` 同法）并自验握手；
> visitor 恢复为登录页公示的 `2020abcd`；root 首次登录进入 `/mfa-required` 绑定 Authenticator/WebAuthn。
> 修复后 25 users / 8 identities；该补建是 `diag/auth-state` 上的一次性运维脚本（不在本分支、不随发版自动执行；
> 运行记录见 `verification-artifacts/2026-12-20-round9/reports/production-auth-incident-round10.md`）。
> 教训（**已固化为 deploy 门禁**）：每次新库 / 恢复库 / 数据平面部署后必须核对 `sys_user_identity` 非空与
> root/developer/admin 可登录 —— 现在由下面的 `Verify login readiness on server`（`db:auth-readiness`）
> 在每次部署的 seed / 数据平面之后**自动**执行，默认严格；新库首装必须显式走 `allow_auth_bootstrap` 窗口
> （demo 数据平面故意不带 credentials；`sys_log_auth` 行是 demo 种子，不能当作真实登录史）。
> 生产运行时 `USER_ID_ENCRYPTION_KEY` / `USER_ID_HASH_SALT` 指纹可与本地 `.env.production` 不同（曾轮换 /
> 本机陈旧），恢复旧身份备份不可直接照搬旧 env 密文；补建须在生产容器内用 `/app/env-local/.env.production`。

### 登录可用性 readiness（部署自动门禁，2026-12-20 起）

`deploy.yml` 在 **seed / Demo 数据平面 / `Wait for health after seeding` 之后、post-verify 之前**新增一步
`Verify login readiness on server`（`db:auth-readiness`，**只读**，不写库、不产生登录失败计数）。
**默认 fail-closed**：任一判据不满足 → 该 step 失败 → 整个 Deploy job 失败，不会再出现
「部署成功、容器 healthy，但没人能登录」。

它检查什么（实现：`tooling/scripts/src/db/auth-readiness.ts`；输出只有计数 / 用户名 / userId / 槽位名 /
env 指纹前 10 位，**不输出口令、密文、邮箱 / 手机号原文**）：

| 判据                                                                                                                                                                                                                                                                                                                         | 失败意味着什么                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| PG 可达；`sys_user` / `sys_role` / `sys_user_role` / `sys_user_identity` 四张表存在                                                                                                                                                                                                                                          | 连错库 / migration 没跑完（前面步骤本应保证，这里再兜一道）                                                                                  |
| `sys_user_identity` 非空                                                                                                                                                                                                                                                                                                     | 0 行 = 事故形态（登录必然 40103 `credential-missing`）                                                                                       |
| 所有 `type='password'` 行复用 `db:credential-check` 口径：metadata=opaque-v1、当前 env 的 `USER_ID_ENCRYPTION_KEY` 可解、`USER_ID_HASH_SALT` 的 valueHash 自洽                                                                                                                                                               | 旧明文 / 旧格式 / 换过密钥 / valueHash 不一致的口令行（按输出「建议」用**当前 env** 重写：`db:bootstrap-auth` / `db:seed:pg --admin`）       |
| 内置角色 root / developer / admin 存在且启用（root/developer 为内置 safe role id）                                                                                                                                                                                                                                           | seed 没把内置角色播进去（不属于「缺凭证」类，bootstrap 开关也不放行）                                                                        |
| 生效角色策略：读 Policy Center `sys_policy_value` 的 `app.functional.role`（无行 → descriptor 默认 GLOBAL COMBINABLE；`scope=global` 用 `globalValue`；`scope=scope`（LOCAL）才用 `sys_user.role_mode`；**读失败 / 值非法 → fail-closed GLOBAL SWITCHABLE**，只 warn 并按最严格口径判）                                      | 策略表不可读 / 值非法：只 warn，但生效角色按 GLOBAL SWITCHABLE 判（可能因此失败）；详见下方「生效角色口径」                                  |
| root / developer / admin 账号存在、启用；绑定**且按 effectiveRoleMode 实际生效**对应角色（GLOBAL COMBINABLE → 全部启用绑定都生效、不看 `current_role_id`；GLOBAL SWITCHABLE 或 LOCAL+`role_mode=switchable` → 只看 `current_role_id`，失效回退按 role_id 排序的首个启用角色）；root/developer 的用户与角色必须是内置 safe id | 账号 / 角色缺失、当前 effectiveRoleMode 下必需角色未生效、或删除保护 / junction 审计认不出它；注意根因可能是策略而非口令，处置见输出「建议」 |
| root 的 email / phone × login / security 四条身份齐全，verified + status=true，可被当前 `USER_ID_ENCRYPTION_KEY` 解密；login 行允许 legacy 原文 hash（登录查找本来就走 canonical → legacy 兼容）                                                                                                                             | 邮箱 / 手机登录或敏感验证缺一条，或密钥不一致                                                                                                |
| **观察项（warn，不阻断）**：root/developer 角色绑到非内置账号（**`demo.*` 按 Demo 数据平面设计除外**，只作 ok 说明）；root 联系身份的 valueHash 与当前盐不一致（旧盐 / legacy 行）                                                                                                                                           | 建议只读审计：`db:audit:junctions` / `db:audit:login-identifiers` 后人工复核 / 归一（demo 绑定仍可在 audit 里看全量）                        |

此外打印 `AUTH_OPAQUE_SECRET` / `USER_ID_ENCRYPTION_KEY` / `USER_ID_HASH_SALT` 的 **sha256 前 10 位 + 长度**，
用于和「写入凭证时的 env」比对（2026-12-20 事故就是靠这组指纹发现生产与本机 `.env.production` 的
`USER_ID_*` 不一致）。没有明文口令就无法重放 OPAQUE 握手：口令登录绑定 `AUTH_OPAQUE_SECRET` 的最终证明
仍是 `db:seed:pg --admin` 的写后自验（同一份 env 走完整握手）与真实登录 / post-verify。

**生效角色口径（与服务端 `effectiveRoleMode` 同源）**：readiness 不把 `sys_user.role_mode` 当「实际生效」。
它读权威表 `sys_policy_value` 的 `app.functional.role`（与 `policy-center.registry.ts` 的 descriptor 同形状）：

- 无行 → descriptor 默认 `scope=global / globalValue=combinable`：**默认 GLOBAL COMBINABLE，全部启用绑定角色都生效**，
  `role_mode` / `current_role_id` 不参与（`root` 把 current_role 切到 admin 仍能拿到 root 权限，不再误红）；
- `scope=global` → 用 `globalValue`；`scope=scope`（LOCAL）→ 才用 `sys_user.role_mode`；
- 读 `sys_policy_value` 失败 / 行值非法（scope/globalValue/defaultRole 不合法）→ 服务端 app settings 缓存会
  fail-closed 回落 **GLOBAL SWITCHABLE**（readiness 同样按此判，并给一条 policy warn；此时只取 `current_role_id`，
  失效回退 role_id 首角色 —— 可能把「仅靠 COMBINABLE 才生效」的账号判红，符合保守方向）。
- readiness 直接读 DB 权威表；服务端运行时读 Redis 投影。若投影尚未刷新/损坏，服务端会 fail-closed 到
  GLOBAL SWITCHABLE（比 readiness 判定的 COMBINABLE 更严格）—— 以策略行与输出里的 policy 来源为准核对。
  `db:bootstrap-auth` 会把三个账号的 `role_mode`/`current_role_id` 归一到各自角色，因此两种策略下都能通过。

#### 新库首装凭证 bootstrap：默认严格，只有显式放行才过

`sys_user_identity` 0 行且 root / developer 都不存在，是 seed + Demo 数据平面之后**合法的新库首装态**
（demo 数据平面按设计永不带 credentials）。策略：

- **默认（自动 release / tag 触发的 `workflow_call` 永不启用）**：readiness 直接失败（exit 1），
  提示走下面的首装窗口。
- **首装 / 重建窗口**：Actions → **Deploy** → Run workflow，填 `image_tag`，勾选
  **`allow_auth_bootstrap`**（仅 `workflow_dispatch` 可启用；`workflow_call` 不传该输入 → 默认 false）。
  `db:auth-readiness --allow-bootstrap` **只**对「identity 0 行且 root / developer 都不存在」的**干净空库**
  把「缺凭证」类判据降级为 warning 并 exit 0；**任何中间态都不放行**：只要已有任何 identity 行、
  或 root / developer 已存在、或内置角色缺失 / 停用，仍严格失败。放行时该步输出
  `AUTH-READINESS BOOTSTRAP-WARN:` 标记，Summary 顶部有 WARNING 横幅并记录放行状态。
- **放行后必须收尾**（这是部署窗口，不是长期豁免）：
  1. **在 backend 容器内跑 `db:bootstrap-auth`**（随 `seed-tooling` 下发；幂等、单事务）：用**当前生产 env**
     补齐 root / developer（内置 safe user id）+ admin 账号、内置角色（root/developer safe role id）与角色绑定、
     root 的 email/phone × login/security 四条 verified/status=true 身份、三个账号的 OPAQUE 口令；写完先对库里的
     密文重放 OPAQUE 握手，再跑严格 readiness —— **全部通过才提交，否则整笔回滚**。`--dry-run` 只出计划；
     秘密用 `--payload-stdin`（推荐，JSON）或 `--admin-password` / `--root-password` / `--developer-password` /
     `--root-email` / `--root-phone` 提供（root/developer 口令缺省沿用 admin 口令）；输出只有用户名 / 槽位 /
     动作 / env 指纹，**不回显口令、邮箱、手机号**。
     **root/developer 档案与 root 的联系身份不在仓库 seed 里**（demo 数据平面也不带），由本命令补齐 —— 不要再用
     不在仓的一次性脚本，也不要用本地旧 env 生成后再导入（`USER_ID_*` 指纹不一致时密文不可用）。
  2. 重新跑一次**不带** `allow_auth_bootstrap`（默认 false）的 Deploy（或按下面命令跑严格 readiness），
     `Verify login readiness on server` 必须全绿。
  3. 之后每次发版都会自动跑同一门禁；若仍是空凭证库会直接阻断（不会重复自动放行）。

**首装收尾 / 手动复核的完整容器内命令**（发版窗口结束后 `seed-tooling.tar.gz` 仍在部署目录；`Seed` 步骤收尾会
清掉 `/app/seed-tooling`，这里重新拷入）：

```bash
cd /home/ubuntu/walnut-admin/deploy
# 1) 把同一 tag 的 seed-tooling 解包并拷进 backend 容器
rm -rf readiness-tooling && mkdir -p readiness-tooling && tar xzf seed-tooling.tar.gz -C readiness-tooling
BID=$(docker compose ps -q backend)
docker compose exec -T backend rm -rf /app/seed-tooling
docker cp readiness-tooling/. "$BID":/app/seed-tooling/

# 2) 准备 bootstrap payload（JSON；不要进 shell history / git / 日志；用后立即删）
#    {"rootPassword":"…","developerPassword":"…","adminPassword":"…","rootEmail":"…","rootPhone":"…"}
cat > /tmp/auth-bootstrap.json <<'JSON'
{ "rootPassword": "<root口令>", "developerPassword": "<developer口令>", "adminPassword": "<admin口令>", "rootEmail": "<root邮箱>", "rootPhone": "<root手机号>" }
JSON
chmod 600 /tmp/auth-bootstrap.json

# 3) 先 dry-run 看计划（不写库），再执行（写后 OPAQUE 握手自验 + 严格 readiness 通过才提交）
docker compose exec -T backend node /app/seed-tooling/bin/db-bootstrap-auth.ts \
  --env-file /app/env-local/.env.production --payload-stdin --dry-run < /tmp/auth-bootstrap.json
docker compose exec -T backend node /app/seed-tooling/bin/db-bootstrap-auth.ts \
  --env-file /app/env-local/.env.production --payload-stdin < /tmp/auth-bootstrap.json
rm -f /tmp/auth-bootstrap.json

# 4) 严格 readiness 复验（与部署同口径；只读）——应当 AUTH-READINESS OK
docker compose exec -T backend node /app/seed-tooling/bin/db-auth-readiness.ts \
  --env-file /app/env-local/.env.production
docker compose exec -T backend rm -rf /app/seed-tooling && rm -rf readiness-tooling
```

> `db:bootstrap-auth` 语义：会 upsert（并**覆盖**）root 的 email/phone 身份为 payload 里的值、重写三个账号口令；
> 同 payload 重复运行幂等（第二次全部 `已就绪 / 已可用（未重写）`）。不改 `mfa_setup`（已绑 MFA 的 root 不会被重置）、
> 不建 visitor、不删多余的 `sys_user_role` 绑定。若已有同名但非内置 safe id 的 root/developer，或角色 id 冲突，会
> 拒绝并交给运维人工处理。写后严格 readiness 若因**其它行**（如 visitor 旧格式口令）失败，整笔回滚 —— 先按
> readiness 输出修掉那些行再跑。也可用旗标（会短暂出现在 argv / `ps`，生产优先 stdin）：
> `--admin-password <pw> [--root-password <pw>] [--developer-password <pw>] --root-email <email> --root-phone <phone>`。

本地（连 dev 库）等价命令：`pnpm walnut db:auth-readiness`（默认读 `apps/server/env-local/.env.development`）；
指定 env / 库：`--env-file <env> --pg-db <db>`。本机演练首装收尾：`pnpm walnut db:bootstrap-auth --dry-run --admin-password … --root-email … --root-phone …`
（`--payload-stdin` 亦可；写的是环境里那份库，不要对生产/共享 dev 库随意跑）。
readiness 不替代 `db:credential-check`（后者是单点口令探针），但复用同一套口令判定并补上
账号 / 生效角色（effectiveRoleMode）/ 联系身份 / 空表检查。失败注解由 `Fetch failure verdict (annotation)` 从
`/tmp/auth-readiness.log` 取回（`AUTH-READINESS FAILED:` 行会变成 `::error::`；且只在 readiness 步骤本次真的
失败时才取，避免更早步骤失败时读到上一轮残留日志）。

### 发版数据顺序与 Demo 数据平面（Demo → Prod，每次发版自动跑）

一次发版在服务器上的数据顺序（任一步失败即阻断部署，不会带着半套数据进入健康检查）：

```
Deploy on server:
  1. migration:run                  只负责结构：缺表/缺列/索引由 migration 建
  2. db:seed:pg dry-run → apply     仓内参考数据（seed/）按 id upsert 收敛
  3. data-plane demo-to-prod        dry-run（只读）→ --apply（单事务）
  4. Wait for health after seeding  数据就位后才等健康检查
  5. db:auth-readiness              登录 readiness（只读；默认严格，新库首装须 allow_auth_bootstrap=true 显式放行）
```

数据平面只在 seed 资产含 `demo/` 时执行：`release.yml` 的 **Pack seed asset** 固定打 `seed/`，仓内
存在 `apps/server/db/demo/` 时要求有 `manifest.json` 并把整个目录打到 `staging/demo/`；资产只含
`seed/`（旧资产 / 无 demo 目录）时 deploy 打印跳过，既有发版流程不变。

- **只同步 Demo 权威/模板数据**：表级策略唯一真源是
  [`tooling/scripts/src/db/data-planes/catalog.ts`](../tooling/scripts/src/db/data-planes/catalog.ts)。
  系统参考（菜单 / 字典 / 语言包 / `app_setting`）、演示模板（`app_demo`）、共享表的 Demo 固定 ID 行
  按策略 upsert / append（日志只插缺失 id、不覆盖已有日志；junction 只补缺不回收；`sys_user` 等有
  自然键冲突保护，Prod 真实业务行不按表整表覆盖）。凭据 / 密钥 / 会话 / 环境私有表（`app_key`、
  `sys_user_identity`、`sys_user_mfa`、`auth_refresh_token`、`sys_user_lock`、`sys_policy_*` 等）
  **永不跨环境**，`--only` / `--allow-new-tables` 也打不开；v1 不做物理删除。
- **新表**：Demo bundle manifest 声明、名称未命中敏感 denylist 的新表默认允许；`--allow-new-tables`
  只覆盖「目标库已存在但 catalog 未登记」分支（当前 bundle 路径下不改变允许面），凭据 / 策略 / 审计类
  表名仍硬拒绝。**缺表时必须提供 schema 来源**：bundle 自带 `schema.json` 时 workflow 显式传
  `--schema-file /app/demo-ref/schema.json`；否则只能写目标库已有结构，bundle 含目标库不存在的表会在
  dry-run 阶段 fail-closed 阻断部署（此时先跑 `migration:run` 建表，或给 demo bundle 补 schema 快照）。
  可加性 schema 只加不删（缺表 / 缺列 / 缺索引 / 缺约束与数据同一事务提交）；既有列类型 / 可空性 / PK
  等不兼容变更拒绝。
- **CLI 实际语义（别按直觉传参）**：默认即 dry-run，**没有 `--dry-run` 参数**（传了会被当未知参数）；
  只有 `--apply` 才写。`--out-dir` 就是本次 run 的目录，不会再追加 runId 子目录，所以 workflow 用
  `/app/logs/db-data-plane/<UTC 时间戳>/dry-run` 与 `/apply` 两个子目录，避免 apply 覆盖 dry-run 报告。
  `/app/logs` 是 backend 容器 `./logs:/app/logs` 的 bind mount，`/app/logs/db-data-plane` 是其内子目录，
  **无需额外挂载**。
- **等价命令**（workflow 在 backend 容器内执行；`<ts>` 为 UTC 时间戳）：

  ```bash
  cd /home/ubuntu/walnut-admin/deploy
  BID=$(docker compose ps -q backend)
  docker compose exec -T backend rm -rf /app/demo-ref
  docker cp seed-staging/demo "$BID":/app/demo-ref
  # dry-run：不加 --apply
  docker compose exec -T backend node /app/seed-tooling/bin/db-data-plane.ts \
    --direction demo-to-prod --source-dir /app/demo-ref \
    --target-env-file /app/env-local/.env.production \
    --out-dir /app/logs/db-data-plane/<ts>/dry-run --allow-new-tables \
    [--schema-file /app/demo-ref/schema.json]
  # 确认逐表计划后真正写入（单事务）
  docker compose exec -T backend node /app/seed-tooling/bin/db-data-plane.ts \
    --direction demo-to-prod --source-dir /app/demo-ref \
    --target-env-file /app/env-local/.env.production \
    --out-dir /app/logs/db-data-plane/<ts>/apply --allow-new-tables --apply \
    [--schema-file /app/demo-ref/schema.json]
  ```

  `--help` 可看全部参数；`--apply` 会先把写前备份落到 `apply/backup.json`。每段 CLI 输出都有逐表
  `insert / update / unchanged / skip / mode` 摘要，完整明细在 `apply/report.json`。

- **失败与证据**：workflow 用 `set -e`；dry-run 失败不执行 `--apply`；`--apply` 失败由 CLI 单事务
  回滚（schema + 数据），且**部署直接失败**、不会继续等健康检查。dry-run 与 apply 的 `report.json` /
  `plan.json` / `audit.jsonl`（及 apply 的 `backup.json`）会 `docker cp` 到宿主机
  `/home/ubuntu/walnut-admin/deploy/db-data-plane-runs/<UTC 时间戳>/`（`dry-run/`、`apply/`），
  **失败也回拷**；只保留最近 5 份，成功后才清理容器侧临时目录，失败保留现场。
  `backup.json` 含 Prod 行级敏感值：**只留服务器本地，绝不上传 artifact / GitHub Release / git**；
  排查完由运维手工删（`rm -rf db-data-plane-runs/<时间戳>`，先确认不再需要恢复 / 复盘）。
- **恢复责任**：CLI 备份是本次 run 触碰行 + 可加性 DDL 的行级逆操作，**不替代** `pg_dump` / 云备份。
  发现误写时先 dry-run 预览恢复（restore 默认 dry-run；备份在宿主 `db-data-plane-runs/` 就先拷回容器）：

  ```bash
  docker cp db-data-plane-runs/<ts> "$BID":/app/logs/db-data-plane/
  docker compose exec -T backend node /app/seed-tooling/bin/db-data-plane.ts \
    --direction restore --backup /app/logs/db-data-plane/<ts>/apply \
    --target-env-file /app/env-local/.env.production
  # 计划确认后加 --apply；必要时才用 --force / --allow-different-target（慎用）
  ```

  备份只在 `db-data-plane-runs/` 的保留份数内可用；保留期内需恢复请尽快执行。每次部署的迁移前整库备份见
  「迁移前数据库备份（自动）」，但自动备份同样只留最近 5 份，不能替代云备份。

- 2026-12-18：本轮只接入 workflow / 文档并做静态验证，**未实际写线上**；首次真实发版前建议在隔离库
  或预发走一遍同一 CLI 流程。

### 线上导出（回灌）通道

线上后台改过 `sys_role` / `sys_menu` / `sys_locale` / `sys_dict_*` 等**仓内真源表**后，必须把差异
带回仓库，否则下次部署的 seed 会把它冲掉（收敛语义见上一节）。工具化入口：
**Actions → DB Export → Run workflow**（`.github/workflows/db-export.yml`，仅手动触发）。

- `anonymize`（默认 `true`）：脱敏导出，给开发/排查用。设 `false` 只是**未脱敏**：仍先套用
  seed 裁剪策略（`sys_user` 仅保留 `visitor` / `admin` 等演示账号，其余集合按 seed 清单原样），
  **不是整库 dump**；其余表仍可能含个人数据，必须按真实生产数据对待。workflow 会打醒目 WARN
  并写进 summary。
- `only`（可选）：逗号分隔的集合名（如 `sys_menu,sys_role`），留空 = 仓内 seed 目录的全部集合。
- 产物是 **workflow artifact，保留 7 天，绝不挂 GitHub Release**（未脱敏产物仍可能含个人数据；
  脱敏也是有损的，不是发行物）。
- 服务器临时产物（宿主 `db-export/out` / `seed-tooling` / `export-files` 及 backend 容器内
  `/app/seed-tooling`、`/app/db-export`）由 artifact 上传之后的独立 `if: always()` Cleanup
  步骤清理：成功或失败都会尝试；清理失败会报错并在 summary 标记，按提示手工删除残留。
- 已知残余风险：取回仍用 `scp` 搭配 `StrictHostKeyChecking=no` / `UserKnownHostsFile=/dev/null`，
  未固定主机指纹（没有 known_hosts 校验），不要把它当成已收敛的通道。

导出在服务器 **backend 容器**里执行，连接参数用容器内已挂载的 `/app/env-local/.env.production`
（不上传、不落盘任何 env）。取回后重生成仓内真源并 review：

```bash
pnpm walnut db:seed:reshape --from <下载并解压的导出目录>   # 快照 → apps/server/db/seed（行形态）
git diff apps/server/db/seed                                # 只提交确实要回灌的行
```

> 导出走管理角色（`DATABASE_PG_USER`，需 superuser / BYPASSRLS）：`SET row_security = off` 对普通角色
> 会**直接报错**而不是静默少行 —— 这是有意的 fail-loud。

### 生产数据回灌 Demo（Prod → Demo，仅手动、永不自动）

把生产真实用户 / 设备 / 运行态日志回灌到 Demo 环境（Demo 本地库或演示库），用于真实感演示与排查。
这是**手动运维动作**，不在 `deploy.yml` 里、不会被发版或 release 触发。方向永远是 **读 Prod、写 Demo**，
不回写 Prod；CLI 自带三道防反射闸：目标不能识别为 production（profile=`production` 或 env 文件名含
`production` 一律拒绝）、source 与 target 不能是同一物理库、`prod-to-demo` 只允许 catalog 登记过的
运行态表。

**连接与凭据隔离**

- source（Prod）：容器内已挂载的 `/app/env-local/.env.production`（`--source-env-file`），只读复用。
- target（Demo）：**单独准备的 Demo 连接 env / secret**，文件名不能含 `production`（例如 `.env.demo`），
  内容是该 Demo 库自己的 `DATABASE_PG_HOST/PORT/USER/PASS/NAME`。**绝不复用 Prod 的数据库账号 / 密码**；
  该文件不入 git、不进镜像、不进 Release；临时 `docker cp` 进容器，跑完即删。
- 凭据 / 密钥 / 会话 / 环境私有表（`sys_user_identity`、`sys_user_mfa`、`auth_refresh_token`、
  `app_key`、`sys_user_lock`、`sys_policy_*` 等）**永不跨环境** —— 真实用户进入 Demo 时不带口令 /
  凭据，Demo 口令需在 Demo 环境另行注册或处理。

**准备工具链**（backend 容器内 `/app/seed-tooling` 在发版结束会被清理；手工回灌需从对应 release tag 重新带入）：

```bash
# 工作站：仓库 checkout 到与线上一致的 tag
tmp=$(mktemp -d)
cp -r tooling/scripts/bin tooling/scripts/src "$tmp"/
printf '{"type":"module"}\n' > "$tmp/package.json"
tar -czf seed-tooling.tar.gz -C "$tmp" .
scp seed-tooling.tar.gz .env.demo ubuntu@<prod-host>:/home/ubuntu/walnut-admin/deploy/
```

```bash
# 生产服务器：部署目录
cd /home/ubuntu/walnut-admin/deploy
chmod 600 .env.demo
rm -rf seed-tooling && mkdir -p seed-tooling && tar xzf seed-tooling.tar.gz -C seed-tooling
BID=$(docker compose ps -q backend)
docker compose exec -T backend mkdir -p /app/seed-tooling /app/demo-target
docker cp seed-tooling/. "$BID":/app/seed-tooling/
docker cp .env.demo "$BID":/app/demo-target/.env.demo
docker compose exec -T backend chmod 600 /app/demo-target/.env.demo
```

**执行回灌**（同样先 dry-run 再 `--apply`；CLI 默认 dry-run，无 `--dry-run` 参数）：

```bash
TS=$(date -u +%Y%m%dT%H%M%SZ)
PLANE=/app/logs/db-data-plane/prod-to-demo-$TS
# dry-run：只读，输出逐表计划
docker compose exec -T backend node /app/seed-tooling/bin/db-data-plane.ts \
  --direction prod-to-demo \
  --source-env-file /app/env-local/.env.production \
  --target-env-file /app/demo-target/.env.demo \
  --out-dir "$PLANE/dry-run"
# 确认计划后写入 Demo（单事务）
docker compose exec -T backend node /app/seed-tooling/bin/db-data-plane.ts \
  --direction prod-to-demo \
  --source-env-file /app/env-local/.env.production \
  --target-env-file /app/demo-target/.env.demo \
  --out-dir "$PLANE/apply" --apply
# 证据从容器拷回宿主（含 backup.json；仅本地保留）
docker cp "$BID":"$PLANE" "db-data-plane-runs/prod-to-demo-$TS"
```

**数据口径与参数**

- 默认 `--privacy keep`（2026-12-18 拍板）：Demo 本地库保留**真实业务值**；不落 git、不反射回 Prod；
  报告 / 审计只写计数 / 哈希 / ID 摘要、不写行值；`backup.json` 含 Demo 目标写前行级值，只留本地。
  可选 `--privacy redact`：引用保持 HMAC 假名 + 邮箱 / 手机 / IP / 姓名 / 自由文本掩码；需要时设
  `DB_DATA_PLANE_PSEUDONYM_KEY`（不落报告 / 日志）。凭据永不跨环境靠 catalog 硬规则，不靠 privacy 开关。
- `--since <ISO>`（仅 prod-to-demo）：三张事件表按时间增量 —— `sys_log_auth.authenticated_at`、
  `sys_log_operate.operated_at`、`app_error.created_at`；实体表仍全量保 FK 闭包。例：
  `--since 2026-12-01T00:00:00Z`；不加则全量。可配合 `--only a,b` 只回灌指定运行态表。
- **备份与恢复责任**：`--apply` 前 CLI 会把 Demo 目标的写前备份落到 `apply/backup.json`；Demo 库若重要，操作前另行
  `pg_dump`。报告与备份从容器拷回宿主 `db-data-plane-runs/`，**不传 artifact / GitHub / git**；
  保留份数与清理由操作者负责（建议同发版口径只留最近 5 份，`rm -rf` 前确认不再需要恢复）。
  恢复：`--direction restore --backup <apply 目录或 backup.json> --target-env-file /app/demo-target/.env.demo`
  先 dry-run 预览，确认后加 `--apply`（`--force` 慎用）。
- 目标 Demo schema 落后会因缺列 / 缺表失败：先对 Demo 库跑 `migration:run`。`--allow-schema-drift`
  只抑制 migration 账本提示，不改变兼容校验。
- 完成后清理容器内临时物（含 Demo 凭据）与宿主 `.env.demo`：

  ```bash
  docker compose exec -T backend rm -rf /app/seed-tooling /app/demo-target /app/logs/db-data-plane/prod-to-demo-<ts>
  rm -f seed-tooling.tar.gz .env.demo
  rm -rf seed-tooling
  ```

### 部署后验证（post-verify）

`docker compose up -d --wait` 只证明"容器起来了 + healthcheck 过"，不证明服务真的在工作。
所以 deploy 的最后一步会在服务器上跑 `post-verify.sh`（默认 **24 次 × 5s = 2 分钟**轮询）：

| 检查项                      | 判定                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 容器状态与重启次数          | 默认检查四个容器 `walnut-backend` / `walnut-frontend` / `walnut-nginx` / `walnut-worker` 必须 `running` 且 `RestartCount=0`（`RUN_WORKER=0` 才显式跳过 worker；`restart: always` 会把崩溃重启伪装成"一直 running"）                                                                                                                                                                                                            |
| 运行中的镜像 tag            | 被检查容器的 `Config.Image` 必须以 `.env` 的 `IMG_TAG` 结尾（防"部署成功但没换镜像"）                                                                                                                                                                                                                                                                                                                                          |
| 后端日志                    | 不得出现致命错误（`Nest can't resolve` / `MODULE_NOT_FOUND` / `Cannot find module` / `EADDRINUSE` / `UnhandledPromiseRejection` / `ECONNREFUSED` / `FATAL` / `SyntaxError` / `ReferenceError` 等；空库 `app_setting` 的已知良性 `SyntaxError` 行豁免）；就绪优先取容器 `healthy`（compose healthcheck 探 `/health/ready`），无 healthcheck 时才回退日志启动标记 `APP is running in`（来自 `apps/server/apps/api/src/main.ts`） |
| 前端 / 入口 nginx 日志      | 不得出现**本应用**的 5xx：先按 quoted referer 只认 `-` 或自家域名，再排除已知外部爬虫/扫描器的 User-Agent 与明确扫描器路径（`SCAN_PATH_TOKENS`，如 `boaform` / `wp-admin` / `phpmyadmin`）；过滤失败回退未过滤 5xx（fail-closed）；真实浏览器 / 未识别 UA / `curl` 探测的 5xx 仍判失败（`BOT_UA_RE` 与取舍见下文「5xx 判据与外部爬虫噪声」；UA 可伪造，此过滤仅降噪、不是健康证明）                                            |
| 健康 / 指标探针挡板         | 经入口 nginx 访问 `/health/ready` 与 `/internal/metrics` 都必须 404——探针与指标只给编排层，公网可达 = PG/Redis 可用性侦察面泄露（W2-B 起）                                                                                                                                                                                                                                                                                     |
| 端到端                      | 经公网域名 `--resolve` 指回本机：前端 `/` = 200，API `/w/v1/static/images/demo.png` = 200                                                                                                                                                                                                                                                                                                                                      |
| 安全响应头                  | **两个域名各取一次响应头**，`Strict-Transport-Security` / `X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy` 必须都在（只比头名、不比取值）。它们写死在 `nginx/conf.d/` 里，而本机没有 Docker ⇒ 这是唯一验得到「头真的发出去了」的地方                                                                                                                                                                           |
| 行为测试本身（推送前 / CI） | `post-verify.test.sh` 用假 `docker` / `curl` 覆盖上表每条失败分支（含「只有 API 域名缺头」与安全头取值不同仍通过）；由 `pnpm walnut lint:post-verify` 在 prepush 与 CI 的 quality job 跑。本机没有 bash 时报「跳过、未验证」（退出码 3），以 ubuntu runner 为权威。本地只在相对上游改了 `post-verify.sh`、它的行为测试或入口 nginx 配置时才真跑，否则打一行「不适用」直接过；CI 上每次都真跑                                   |

任一硬条件在超时前不满足 → 该步骤失败（**部署不判成功**），并打印后端 / nginx 日志尾部便于定位。
在 Actions 里看 `deploy` job 的 **Post-deploy verification** 步骤。

#### 5xx 判据与外部爬虫噪声（2026-12-19 v0.3.0 首次 Deploy 假红）

- **现场（有证据）**：v0.3.0 首次 Deploy 在 post-verify 失败，输出里唯一命中的是 `walnut-nginx` 的访问日志
  `74.7.230.0 - - [19/Dec/2026:20:13:30 +0000] "GET /robots.txt HTTP/1.1" 500 572 "-" "Mozilla/5.0 (…; compatible; OAI-SearchBot/1.4; robots.txt; +https://openai.com/searchbot)" "-"`；
  同一窗口部署自检 `front / -> 200`、API probe 200、安全头无缺失，容器 running、后端 healthy；
  不改代码重跑 Deploy（`gh run rerun --failed`）即通过，生产探针 / 健康检查正常。
- **判据（`deploy/post-verify.sh` 的 `scan_http_logs`）**：先按 quoted referer 过滤（只认 `-` 或自家域名），
  再按 **User-Agent 字段**排除已知外部爬虫 / 扫描器（`BOT_UA_RE`：OAI-SearchBot / Googlebot / bingbot /
  AhrefsBot / masscan / Nuclei …，完整清单见脚本）。只匹配 UA 字段里的明确产品 token：不放 `bot` /
  `spider` 这类宽泛子串，也不放 Chrome / Safari / curl 等通用 token，所以真实浏览器与 post-verify
  自己探测（`curl`）的 5xx 仍然判失败，未知 UA 一律按应用流量算（fail-closed）。
  取舍：爬虫请求来自公网、我们控制不了，它的 5xx 不是「本应用对真实用户可用」的信号；而 `/`、
  API probe、健康 / 指标挡板、安全头这些硬条件照旧，不会因为放宽这一条而漏掉应用整体不可用。
- **边界（UA 可伪造；过滤只是降噪，不是健康证明）**：User-Agent 是客户端可以任意设置的请求头，爬虫可以
  把 UA 伪装成浏览器，任何人也能拿 `Googlebot` 的 UA 发请求。因此这层 UA 过滤**只用于降低外部噪声
  误报**，不能拿来证明应用健康 —— 应用是否可用仍由 `/` 200、API probe 200、`/health` 与 `/internal`
  挡板 404、安全头齐全、容器 / 镜像 / 后端日志这些硬条件把关。清单只收「只有爬虫 / 扫描器才会用」的
  token：聊天 App 的**内置 WebView** 也会带的 token 不能放 —— 例如 `WhatsApp/2.x` 既出现在 WhatsApp
  的链接预览抓取，也出现在其内置浏览器的正常移动 UA 里（`… Mobile Safari/537.36 WhatsApp/2.26.8.73`）；
  2026-12-20 独立 review 已把 `WhatsApp` 从 `BOT_UA_RE` 剔除，并加了「WhatsApp 内置浏览器 /robots.txt
  500 → 仍失败」的回归用例。拿不准是不是「只有爬虫才用」的 token 就别加（漏掉爬虫只是多一次可能的
  误报；误伤真实浏览器就是漏报）。
- **扫描器路径噪声（2026-12-20 0.3.1 首次 Deploy 实测）**：外部扫描器用通用 UA `Mozilla/5.0` 请求
  `GET /boaform/adminformLogout//boaform/admin/login.asp`，nginx 返回 500 → UA 名单认不出，仍被算成应用 5xx。
  现按**请求行路径**排除明确扫描前缀（`SCAN_PATH_TOKENS`：`boaform` / `cgi-bin` / `wp-admin` / `phpmyadmin` /
  `.env` / `.git` / `actuator` / `console` / `config` / `backup` / `manager` / `webadmin` 等，段边界匹配），
  与 UA 无关；`/`、`/auth`、`/api/*`、`/robots.txt` 等应用/正常探测路径不在其中，真实浏览器与未知 UA 在这些
  路径上的 5xx 仍 fail-closed。回归用例：`/boaform`（通用 UA）→ PASS、`/wp-admin` → PASS、与浏览器
  `/robots.txt` 5xx 共存 → 仍失败。路径过滤同样只是降噪，不是健康证明；UA 仍可伪造。
- **`/robots.txt` 不再落到 SPA 回退**：`apps/admin/public/robots.txt`（`User-agent: *` + `Disallow: /`，
  管理端不需要被索引）随 Vite 构建进 `html/robots.txt`；frontend nginx 用
  `location = /robots.txt { try_files $uri =404; }` 原样返回（`text/plain`），文件即使缺失也显式 404，
  不再回退 `/index.html`（兜底文件本身缺失时 `try_files` 会 internal redirection cycle → 500）。
- **500 根因的证据边界**：现场只留下访问日志那一行，nginx error log 没进 artifact，**不能证明**是缺
  `robots.txt` 触发了 500。用同版本 nginx + 本仓 frontend 配置实测：`index.html` 在时 `/robots.txt`
  会回退到 SPA（200）；`index.html` 也不存在时才是 internal redirection cycle（500 响应体 170 B，
  远小于现场的 572 B，且 `/` 会 403）。当前生产 `/robots.txt` 实测 200、返回 SPA 的 `index.html`
  （约 7.6 KB），说明「缺文件」本身不会 500。因此按**部署窗口的瞬态 5xx** 处理：既补真实
  `robots.txt`、收紧 nginx location，也让 post-verify 不再被外部爬虫的 5xx 带红；该 500 的准确
  来源仍未定位。
- **文档站**：`apps/docs/src/public/robots.txt`（并保持 `apps/docs/public/robots.txt` 镜像一致，与仓库
  既有约定相同）允许抓取并声明 `https://walnut-admin-doc.netlify.app/sitemap.xml`（由 VitePress
  `sitemap` 配置生成，线上实测 sitemap 200；加 robots 前 `/robots.txt` 为 404）。

手动排查时在服务器上直接跑：

```bash
cd /home/ubuntu/walnut-admin/deploy
bash post-verify.sh          # 默认 24 次 × 5s
bash post-verify.sh 6 5      # 只想快速看一眼：30 秒
```

改了脚本之后跑行为测试（用假 docker/curl，不需要 Docker）。它已接成自动门禁：**推送前（prepush）
与 CI 的 quality job 都会跑** `pnpm walnut lint:post-verify`；本机没有 bash 时报「跳过、未验证」
（退出码 3），以 ubuntu runner 为权威。手工跑：

```bash
bash deploy/post-verify.test.sh   # 覆盖各条失败分支：容器/tag/后端日志/5xx（含爬虫 UA 豁免）/端到端/安全头/超时
```

> 安全响应头那一段有**两个面**，别只记住一个：
> 推送前由 `pnpm walnut lint:nginx-headers` 静态查「`conf.d/` 里的配置写全了没有」（毫秒级、不需要 Docker），
> 部署后由 `post-verify.sh` 查「头真的发出去了没有」（环境/drift 那一面）。
> 两边的头名清单必须一致，由 `nginx-headers.test.ts` 机械核对。

> **nginx 日志为什么能通过 `docker logs` 看到**：alpine 的 nginx 包默认把 access/error log 写进
> `/var/log/nginx/*.log`（容器里 `docker logs` 是空的）。`deploy/nginx/Dockerfile` 用两个软链把它们
> 接到 stdout/stderr（与官方 nginx 镜像做法一致）；入口 nginx 与 frontend 共用同一基础镜像，因此都生效。

## 回滚

**推荐：Actions → Deploy → Run workflow**，`image_tag` 填上一个发布 tag（如 `v0.9.0`），
workflow 会在改动生产之前校验三个镜像都存在，并核对目标 tag 的 Release 资产：

- Release 必须含 `digests.json`，且 `nginx` / `backend` / `frontend` 三项都是有效的 `sha256`
  digest，并与 registry 当前 manifest digest 一致；
- Release 必须含 `walnut-admin-seed-*.tar.gz`，且**恰好一个**；
- 缺失、空文件、`n/a`、非法 JSON、registry 不匹配或多资产，都会在生成 / 上传部署文件与动服务器
  之前失败，**生产保持原样**；
- 校验通过后，自动 Deploy 会先清掉服务器 `/home/ubuntu/walnut-admin/deploy/seed-asset/` 里的
  旧归档，再上传新 seed 资产（防止按版本命名后累积多个 tar，导致通配符解包错资产）；部署后
  还会按发布记录核对线上 `nginx` / `backend` / `frontend` 容器镜像的 `RepoDigests`。

旧 tag 的 Release 若缺 `digests.json` 或 seed 资产，**不能走自动回滚**（会在动生产前失败）；
先用 `gh release view <tag> --json assets` 核对，确认资产齐全后再重试，或走下面的手动兜底。

手动兜底（服务器上直接改 tag）：

```bash
cd /home/ubuntu/walnut-admin/deploy
sed -i "s/^IMG_TAG=.*/IMG_TAG=v0.9.0/" .env
docker compose pull && docker compose up -d --wait
```

> 手动兜底只换镜像，**不经过** workflow 的镜像 / Release 资产 / digest 校验、preflight、compose / nginx
> 同步、migration / seed / Demo 数据平面、登录 readiness 与 post-verify；上面自动 Deploy 的 Release
> 资产前提（`digests.json`、唯一 seed 资产）也不适用于它。应急回退后请尽快用 Actions → Deploy 正常发一次，让 env preflight、数据收敛与登录 readiness 重新生效。

### 生产 env preflight 与受控临时回滚豁免（AUTH）

`deploy.yml` 的 `Generate server env files` 在解密生产 env 之后、任何上传之前做 preflight（与后端启动闸
`apps/server/libs/config/src/utils/auth-enforce.ts` 同源；只输出模式枚举 / 是否存在 / 布尔状态，不打印
密钥、密文或其它 env 值）。不通过即 `exit 1`，不会生成 / 上传 `deploy-files`、不会碰服务器。

- **正常路径**（自动 release / tag 触发，以及默认不勾选豁免的手动部署）：
  - `AUTH_ADMISSION_MODE` 必须是 `all` 或 `default-deny`（`observe` / `entry` / 未设置 / 非法值一律失败）；
  - `AUTH_ADMISSION_COVERAGE_MANIFEST` 必须非空（应为 `/app/auth-admission-coverage.json`，随镜像发布）；
  - `AUTH_ALLOW_OBSERVE_IN_PROD` 只允许未设置 / `0` / `false`；`1` / `true` 与脏值一律失败
    （与后端 `readAuthBooleanFlag` 同口径）。
- **受控临时回滚豁免**（仅应急）：只有**直接手动触发 Deploy workflow（`workflow_dispatch`）** 且显式
  勾选工作流输入 **`allow_auth_observe_exemption=true`** 时才可能生效；且必须同时满足：
  1. 解密后的生产 env 里 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（或 `true`）；
  2. `AUTH_ADMISSION_MODE` 为 `observe` 或 `entry`。
     只给输入但 env 未启用、或 env 已是 `all` / `default-deny` 却勾选豁免，都会让 preflight 失败。
     **自动 release / tag 触发无法启用该豁免**（`release.yml` 不传该输入 → 默认 `false`）；豁免生效时
     preflight 输出 `::warning::`，job Summary 顶部与「准入回滚豁免」行标记 `true`，并写明
     **「临时回滚窗口，到期必须撤掉」**。`AUTH_ADMISSION_COVERAGE_MANIFEST` 在 `observe` / `entry` 下不强制，
     若 env 已设则照常透传。
- **应急回滚操作示例**（仅在旧镜像需要以 `observe` / `entry` 运行时）：
  1. 在仓库 `apps/server/env-encrypted/.env.production` 临时改 `AUTH_ADMISSION_MODE=observe`（或 `entry`）
     并设 `AUTH_ALLOW_OBSERVE_IN_PROD=1`，用 dotenvx **单值加密**并提交（保留现有 `.env.keys`；不要用
     `encrypt-env` 全量轮换密钥）；
  2. Actions → **Deploy** → Run workflow：`image_tag` 填回滚目标旧 tag，`environment=prod`，勾选
     **`allow_auth_observe_exemption`**；
  3. 回滚窗口结束后**立即**把 env 改回 `AUTH_ADMISSION_MODE=all`（或 `default-deny`）、删除
     `AUTH_ALLOW_OBSERVE_IN_PROD`，单值加密提交，再正常发一次（输入保持默认 false）。
     到期检查：每次部署 Summary 的「准入回滚豁免」行若显示 `true`，即仍处于临时窗口，必须安排撤销；若只改了
     env 却忘了改回，下一次自动发版会被正常路径 preflight 直接拦下（这也是有意的兜底）。豁免只按本次手动
     run 生效，不是长期配置；不要把 `observe` / `entry` + `AUTH_ALLOW_OBSERVE_IN_PROD=1` 留在默认分支 env。
     更细的限时豁免口径见 [`backend/permissions/runbook.md`](../apps/docs/src/zh-CN/content/backend/permissions/runbook.md)。
- **生产 env 长期值修改**：必须改仓库 `apps/server/env-encrypted/.env.production` 并用 dotenvx **单值加密**
  （保留现有 `.env.keys`），随部署同步；**只改服务器上的 `env/.env.production` 会在下次部署被 CI 的
  解密产物整体覆盖**，也绕过了 preflight 审查。临时观察 / 回滚按上面受控豁免与 runbook 的限时要求处理。

## 本地构建镜像（薄镜像流程）

镜像里不再有任何 `pnpm install` / 构建 —— 重活都在本机（或 CI runner）完成，
镜像只 `COPY` 产物。所以本地构建要按同样的三步来：

```bash
# 1) 后端：构建 + 抽取生产依赖（产出 build/image/server）
pnpm exec turbo run build --filter=@walnut/server...
pnpm deploy --legacy --filter=@walnut/server --prod build/image/server

# 1.5) 裁剪 / 拆层（与 release.yml 的 Stage backend runtime 步骤同口径）：
#   - 只保留运行期文件（源码树 / env / docs 不进 context）；先跑部署面五条断言
#   - workspace 包与 package.json / dist 合并进 app-overlay/，第三方依赖分桶到 deps/
#   - apps/server/apps/api/migrations 拷进 app-overlay/apps/api/migrations（运行期 migration:run 依赖）
#   - 全部 mtime 归零（Docker COPY 层 digest 含 mtime，否则内容不变也会换 digest）
server_stage=build/image/server
node apps/server/infra/scripts/verify-deploy-stage.ts "$server_stage"

for entry in "$server_stage"/* "$server_stage"/.[!.]*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  case "${entry##*/}" in
    package.json|auth-admission-coverage.json|dist|node_modules|Dockerfile) ;;
    *) rm -rf "$entry" ;;
  esac
done
[ -f "$server_stage/auth-admission-coverage.json" ] || \
  cp apps/server/auth-admission-coverage.json "$server_stage/"
rm -f "$server_stage/node_modules/.modules.yaml" \
  "$server_stage/node_modules/.pnpm/lock.yaml"

app_overlay="$server_stage/app-overlay"
mkdir -p "$app_overlay/node_modules/.pnpm" "$app_overlay/logs"
[ -e "$server_stage/node_modules/@walnut" ] && \
  mv "$server_stage/node_modules/@walnut" "$app_overlay/node_modules/@walnut"
for entry in "$server_stage"/node_modules/.pnpm/@walnut+*; do
  [ -e "$entry" ] || continue
  mv "$entry" "$app_overlay/node_modules/.pnpm/"
done
mv "$server_stage/package.json" "$app_overlay/package.json"
mv "$server_stage/auth-admission-coverage.json" "$app_overlay/auth-admission-coverage.json"
mv "$server_stage/dist" "$app_overlay/dist"
# migrations 是运行期必需文件（data-source.cli.ts 以 /app 为 cwd 指向 ./apps/api/migrations/*.ts）：
# 裁剪会删掉 pnpm deploy 产物里的 apps/，必须从工作区补回并断言非空（与 CI 同口径）
mkdir -p "$app_overlay/apps/api/migrations"
cp -a apps/server/apps/api/migrations/. "$app_overlay/apps/api/migrations/"
migration_count=$(find "$app_overlay/apps/api/migrations" -maxdepth 1 -type f -name '*.ts' | wc -l | tr -d ' ')
[ "$migration_count" -gt 0 ] || { echo "ERROR: app-overlay 缺少 apps/api/migrations/*.ts"; exit 1; }

bucket_count=16
for i in $(seq 0 $((bucket_count - 1))); do
  bucket=$(printf '%02d' "$i")
  mkdir -p "$server_stage/deps/$bucket/node_modules/.pnpm"
done
mkdir -p "$server_stage/deps/top/node_modules"
for entry in "$server_stage"/node_modules/.pnpm/*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  name="${entry##*/}"
  bucket=$(( $(printf '%s' "$name" | cksum | cut -d' ' -f1) % bucket_count ))
  bucket=$(printf '%02d' "$bucket")
  mv "$entry" "$server_stage/deps/$bucket/node_modules/.pnpm/"
done
for entry in "$server_stage"/node_modules/* "$server_stage"/node_modules/.[!.]*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  [ "${entry##*/}" = '.pnpm' ] && continue
  mv "$entry" "$server_stage/deps/top/node_modules/"
done
rmdir "$server_stage/node_modules/.pnpm"
rmdir "$server_stage/node_modules"
find "$server_stage" -exec touch -h -d @0 {} +

# Dockerfile 必须落在 **context 根**：`docker buildx bake` 里 `dockerfile` 相对 context 解析
# （`docker build -f` 才是相对 cwd）—— 少了这行，`pnpm images:*` 会报 "failed to read dockerfile"
cp apps/server/Dockerfile build/image/server/Dockerfile

# 2) 前端：Vite 产物 + 站点配置（产出 build/image/frontend）
pnpm exec turbo run build --filter=@walnut/admin
mkdir -p build/image/frontend/html
cp -a apps/admin/dist/. build/image/frontend/html/
cp deploy/nginx/frontend-server.conf build/image/frontend/
cp apps/admin/Dockerfile build/image/frontend/Dockerfile   # 同上

# 3) 构建镜像（backend + frontend 并行；nginx 需要先有基础镜像）
docker build -f deploy/nginx/Dockerfile -t walnut-admin/nginx-brotli:local deploy/nginx
docker build --build-arg NGINX_BASE=walnut-admin/nginx-brotli:local -f apps/admin/Dockerfile build/image/frontend
docker build -f apps/server/Dockerfile build/image/server
```

> **后端 stage 是 ESM 产物（P1 起）**：`apps/server/package.json` 的 `type: "module"` 由 `pnpm deploy`
> 原样带进 stage 根（也就是镜像里的 `/app/package.json`），所以 `apps/server/Dockerfile` 的
> `CMD ["node", "dist/apps/api/src/main.js"]` 与 compose 里 worker 的
> `command: [node, dist/apps/worker/src/main.js]` **无需改动** —— Node 按最近的 `package.json`
> 把 `.js` 当 ESM 解析。deploy 之后用 `pnpm walnut deploy:verify-stage <stageDir>`
> （省略参数 = `build/image/server`）跑五条部署面断言：stage 的 package type、
> `@walnut/contract` / `@walnut/utils` 的 ESM dist 是否随包、stage 内
> `import.meta.resolve('@walnut/contract')` 是否落在 `dist/index.js`（不是 `src/index.ts`）、
> 入口 `node --check`、入口没有未改写的 `@walnut-server/*` 别名。缺 stage 退 2（deploy 还没跑），
> 探针不可执行退 3（未验证），断言不成立退 1。

对照与自查（不需要真的构建，`--print` 会把解析后的 context / dockerfile 打出来）：

```bash
pnpm images:print   # 三行里 backend/frontend 的 dockerfile 应当都是 "Dockerfile"
```

或直接用 bake（`docker-bake.hcl`，与 CI 同一份定义）：

```bash
REGISTRY=ccr.ccs.tencentyun.com NS=tron1997 TAG=local pnpm images:build   # backend + frontend
pnpm images:print                                                          # 只打印解析结果
```

> ⚠️ `pnpm deploy --prod` 会把工作区标记成"仅生产依赖"，**之后任何 pnpm 命令都会删掉 devDependencies**
> （`vite`、`cross-env` 当场消失）。所以 deploy 要放在最后；万一踩到，`pnpm install` 即可恢复。
>
> ⚠️ 产物目录曾把 `apps/server/env-local/`（解密后的明文密钥）一起拷进去 —— 镜像里绝不允许有，
> CI 与 Dockerfile 都有剔除步骤；本地手工构建时请确认 `build/image/server/env-local` 不存在。
>
> ⚠️ **Windows 本地产物不能直接用于构建 Linux 镜像**：`pnpm deploy` 产物里的 `node_modules` 是
> 符号链接，指向本机绝对路径 / pnpm store，打进 Linux 构建上下文后会全部失效。Linux 镜像的
> staging 必须在 Linux（或 WSL）内执行 `pnpm deploy` 生成。

## 证书更新（一年一次）

```bash
# 替换 deploy/nginx/certs/ 下对应文件后：
docker exec walnut-nginx nginx -s reload
```

## 数据层说明

- 卷名 `postgres_data` / `redis_prod_data` 都是**新卷**：PG 是本次迁移新建的库；redis 换官方镜像后
  卷内路径从 bitnami 的 `/bitnami/redis/data` 变成 `/data`，旧卷不兼容、内容只有缓存/会话，直接弃。
  部署链路只创建/挂载 `postgres_data` / `redis_prod_data` / `cap_data`；服务器上的其他历史卷不在
  本流程管理范围内，确认永不再用后可在服务器上手工 `docker volume rm`（先 `docker volume ls` 核对）
- 卷名 `cap_data` 挂 backend 的 `/app/.data`：CAP 人机验证的 token 文件 `tokensList.json` 在那里
  （`apps/server/libs/security/src/cap/cap.service.ts`）。不挂卷时每次重建容器都从空文件开始，
  滚动重启会让**已签发但尚未校验**的 token 全部失效，前端表现为 CAP 校验失败。单实例前提不变 ——
  多副本部署必须共享同一份存储（代码侧已声明），否则副本之间签发/校验必对不上
- Redis 内存上限写在本文件 compose 的启动参数里（`--maxmemory`，**按实例规格调整**），策略钉死
  `noeviction`。**判据：出现 write error（`OOM command not allowed when used memory > 'maxmemory'`）
  即到达上限，处置是清理无用键或扩容，不是换淘汰策略** —— 实例里有锁与会话键，P6 实证是常驻键，
  换成 `allkeys-lru` 会把它们淘汰掉，表现为进行中的请求/登录莫名失效
- PostgreSQL 与 Redis 不暴露公网端口（compose 内部网络互访；backend 经服务名 `postgres` 连接）
- 备份：每次部署自动生成迁移前备份（见「迁移前数据库备份（自动）」）；手工额外备份可用
  `docker exec prod-postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > backups/manual-<UTC>.dump`
  （账号与库名取容器内环境，避免口令进入命令行）
