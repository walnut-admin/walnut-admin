---
docType: reference
owner: backend
stability: iterating
stabilityReason: 数据库与初始化数据随 schema 演进，页内含轮次与日期注记，待收口后转稳定
---

# 数据库与初始化数据

## 跑起来需要什么

PostgreSQL 与 Redis 7+。**单节点 PG 即完整 ACID**，事务不再对部署拓扑有要求（MongoDB 时代必须是
副本集，这一维已随 ADR 0021 消失）。本地开发用
[`apps/server/docker/docker-compose.dev.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/docker/docker-compose.dev.yml)
一条 `docker compose up -d` 起齐库与缓存。

> **2026-12-19 PG 版本口径（Round3 dev + Round4 E2E/CI）**：本地 dev（WSL Docker，端口 **5432**，`apps/server/docker/docker-compose.dev.yml`）已从
> PostgreSQL 18.6 切到 **PostgreSQL 19.0**（`postgres:19-alpine`，GA 2026-11-19；2026-12-19 Round3 升级）。本机 dev 实为 Docker
> 容器（`dev-single-postgres`，非 apt 安装）；17 个库备份 / 恢复并逐库对比、`walnut_pg` 经授权补到最新迁移、22/22
> node-postgres / RLS / 事务 smoke 通过。**E2E / CI（端口 5433，`apps/e2e/docker-compose*.yml`、`.github/workflows/{e2e,ci}.yml`）已在
> 2026-12-19 Round4 同步升至 `postgres:19-alpine`**（本地 E2E 验证见 gitignored
> `verification-artifacts/2026-12-19-round3/reports/pg19-ci-e2e.md`）。**生产未升级，仍用 `postgres:18-alpine`**
> （生产编排 / 部署配置本轮未动）。旧 18 镜像 / 数据卷保留作回滚（dev 回滚步骤见 gitignored
> `verification-artifacts/2026-12-19-round3/reports/pg19-upgrade.md` §7）；E2E 切回 18 需回退镜像并使用 PG18 数据卷或重建基线，PG 大版本不共享 PGDATA。

连接参数由后端那份 env 决定（`apps/server/env-local/.env.${NODE_ENV ?? development}` 里的
`DATABASE_PG_*` 一组：host / port / user / pass / name），不是一条拼出来的 URI —— 这一点决定了
下面的工具都按**同一份 env** 连接。

表结构由 **TypeORM migration** 管理（迁移文件跟 api app 走，应用启动**不**自动跑迁移），
首次初始化在 `apps/server/` 下执行：

```bash
pnpm migration:run     # 结构演进只经显式命令；回滚对应 migration:revert
```

### 回滚边界（`migration:revert`）——旧结构不可恢复

最终迁移链只描述最终结构，不再包含恢复旧账号隔离结构或旧策略列的 DOWN 路径。已部署旧库不能通过
`migration:revert` 回到旧结构，必须按 [ADR 0060](../adr/0060-unified-permission-model-migration-boundaries.md)
备份后重建导入；唯一例外是下面 v0.4.5 的 v0.4.2 realm 旧库前向收敛（ADR 0060 的受控例外记录）。
`migration:revert` 只用于最终链内已声明可逆的结构变更。

迁移 **DOWN 只动 PG、不会清 Redis 会话键**：PG 与 Redis 没有跨存储事务。若回退了影响会话行的结构变更，
旧会话键 `AUTH:SESSIONS:<userId>:<deviceId>:<sid>` 仍可能在 Redis 中，直到 RT TTL 到期；同一批用户的
旧 AT 也可能在最长会话 TTL 内继续有效。处置方式（任选，**禁止 `FLUSHDB` / `FLUSHALL`**）：在管理端对
受影响用户执行「全端登出」/ 按会话踢下线（`revokeSession`，同时删键并 `AUTH_SESSION_REVOKED` 断开
socket），或按 `AUTH:SESSIONS:<userId>:*` 前缀 `SCAN` + `UNLINK`。回滚前先备份；回滚不恢复已删除的
旧结构、迁移历史或业务数据，也不承诺恢复旧口令格式。

### v0.4.2 realm 旧库的前向收敛（v0.4.5）

v0.4.2 的生产库仍是 realm 隔离模型：旧迁移保留 `sys_user` / `sys_role` / `sys_menu` /
`sys_log_auth` / `auth_refresh_token` / `auth_client_policy` 的 `realm` 列与 realm 唯一索引；
旧 seed 在 app realm 另有 Shared 子树，并允许跨 realm 重名/重复权限码。v0.4.3 已重写历史迁移体
和 seed 但复用迁移 ID/类名，已记旧账的库不会重放这些改写，只会执行后续迁移。v0.4.5 为这类库
提供受控前向收敛（不改变通用回滚边界）：

- `20261227-UnifyAccountAuthorization` 检测到六张表的 legacy realm 列全部存在时整体 no-op，避免在
  旧 seed 的重复菜单/权限码上建全局唯一索引失败；只发现部分表带 realm 列时直接报出已有/缺失表并
  拒绝继续。由紧随其后的 `20261228-ConvergeLegacyRealm` 在单迁移事务内完成全部收敛。
- 该迁移的 DML 例外按 path + sha256 + 理由登记在
  `tooling/scripts/src/db/data-planes/reviewed-migration-exceptions.ts`；`lint:db-migrations` 只精确
  放行该条目，哈希变化即需重新评审，过期条目会失败，不进入 `LEGACY_MIGRATIONS` 历史冻结账本。
- v0.4.2 seed 已淘汰的 6 条 app realm 重复菜单先按其稳定 ID 映射到 admin 标准行，角色引用
  （`sys_role_menu`）并入标准行；仍挂在旧 Shared 根下的自定义子节点先改挂标准根，再删除这 6 条
  重复行。其他重名菜单 / 角色 / 权限码冲突以当前 seed 拥有的内置 ID（菜单全集与角色全集）最高优先，
  自定义行落败后改名、清权限或停用但保留原行。
- 其他重复权限码按 seed 内置 > 启用 > admin > 最早创建保留一行；重复行的 `sys_role_menu` 引用
  并入保留行（`ON CONFLICT DO NOTHING`），重复行清空 `permission` 并停用/隐藏，但行本身保留。
  重名角色同理只给落败行追加 `[legacy <uuid>]`，角色 ID 与授权不变。
- 重复权限 loser 若有子节点且胜者非 element：子节点改挂胜者，loser 的授权引用迁到同权限胜者，
  子节点自身 `sys_role_menu` 不复制（不扩大授权）；胜者为 element 时不改挂，按异常形态人工复核。
- `auth_client_policy` 每个 `client_type` 保留一行：候选按“启用 → 显式配置最多 → 最近更新”
  选择；同组至少一行启用时，每个可空配置列只从启用行取最近非 NULL 值，只有全组停用时才允许
  保留停用行配置；`status` 取 `bool_or`、`version` 取最大值，逐字段合并后再移除同端重复行。
- 仅在 legacy 路径为内置角色回填 `is_super` / `is_read_only` / `require_mfa` / `is_protected`
  （不覆盖最终库运维已保存的 `require_mfa`）；随后删除 realm 列、旧 CHECK/索引，建四个全局唯一
  索引。最终 schema 与全新安装路径上本迁移为 no-op，可重复执行。

该迁移在 legacy 收敛库上的 DOWN 抛明确错误并保留账本，阻止再次 revert 继续执行 #37 down；
realm 列、已淘汰的重复行与合并前的策略多行无法从最终数据可靠还原，只能恢复部署前备份。迁移前
必须完整备份并在隔离恢复副本演练，迁移成功后由部署流程执行当前 seed。真实 v0.4.2 schema/seed
回归在 `apps/server/apps/api/test/integration/db/legacy-realm-migration.int-spec.ts`（含 seed 重放、
策略/子树边界、不完整 schema 与 DOWN 行为），fixture 与运行说明见同目录的
`legacy-realm-fixture.ts`。该真实 PG 集成测试不在 CI 默认门禁内，发布前须在隔离 PostgreSQL
手动执行。

## 初始化数据（seed）

装好库、跑完 migration、再播一条命令，应用就能起来：界面有字、权限树完整、请求签名可用的密钥也就位了。

```bash
pnpm walnut db:seed:pg                    # 幂等：按 id upsert，重复跑安全
pnpm walnut db:seed:pg --dry-run          # 只看会写什么，不落库
pnpm walnut db:seed:pg --only sys_role    # 只播某几个集合
```

数据本身在 [`apps/server/db/seed/`](https://github.com/walnut-admin/walnut-admin/tree/main/apps/server/db/seed)，
格式是**每个表一个 PG 行数组**：`{ "id": "<uuid>", "created_at": "2026-…", … }`（列名就是 PG 列名，
时间列是 ISO 字符串，jsonb 列是 JSON 值），junction 表（`sys_user_role` / `sys_role_menu`）各有独立文件。
**没有中间映射层**：文件里是什么列就写什么列，列/主键/外键/jsonb 的判据全部从 PG 元数据读
（播表顺序 = FK 拓扑序、自引用 FK 按深度排序、jsonb 绑参前 stringify）。

> 2026-11 批次 5-B 之前这里存的是 Mongo Extended JSON（`{"$oid": …}` / `{"$date": …}`），
> 靠 938 行 `seed-map.ts` 在运行期映射 —— 加一列要同步改映射且**没有门禁**。重建后
> `tooling/scripts/src/db/ejson.ts` 只保留「导入历史导出」的能力，不再是真源格式
> （`pnpm walnut lint:seed` 会把残留的 `$oid` / `$date` 判红）。

**仓库是这份数据的唯一真源**，而且 seed 是幂等可重放的（已存在的行整行刷新为仓内值，junction
只补缺不回收，密钥缺了才现造）：

```bash
pnpm walnut lint:seed                                   # 形态门禁：必需/禁入表、体积、凭据形状、引用完整性、无 EJSON 残留、菜单权限 ⊆ contract 全集
pnpm walnut db:seed:pg --admin <账号> --password <口令>   # 在**本环境**给某账号建口令凭证并当场验证登录
pnpm walnut db:credential-check                         # 只读探针：库存口令行能否被当前 env 解密、valueHash 是否自洽
pnpm walnut db:auth-readiness                           # 发布门禁：账号 / 角色 / 登录身份 / 口令凭证整体是否可用
```

`db:credential-check` 是凭证绑定面（OPAQUE identifiers / ① 的 AES 信封 / `USER_ID_*` 密钥）
变更后的第一道排查：逐行列出 `ok` / `stale-format` / `missing-identity` 与修复命令，任一行
不可用即退出码 1，可直接进自动化；它只读，不触发登录失败计数与风控。

`db:auth-readiness` 是生产 Deploy 的登录可用性门禁（`deploy.yml` 在 seed / 数据平面 / 健康之后自动执行）：
不只查 password 行，还检查 `sys_user_identity` 非空、root / developer / admin 账号与生效角色、
root 邮箱 / 手机 login + security 身份，以及 `AUTH_OPAQUE_SECRET` / `USER_ID_*` 指纹。默认 fail-closed；
全新空库（identity 0 行且无 root/developer）只在手动 Deploy 勾选 `allow_auth_bootstrap=true` 时以 warning 放行，
部署后必须立即补齐凭证并以严格模式重跑。详见 [deploy/README](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md) 的「新库首装凭证 bootstrap」。

`db:audit:junctions` 是 safe role 的遗留面审计：列出 `sys_user_role` 里绑定到
`root` / `developer` 角色、但用户不是内置 safe user（root / developer 账号本身）的行。
它同样只读 —— 不生成 `DELETE`、不写库；有可疑行时退出码 1，人工复核后按权限 runbook
决定是否撤销绑定。判据是「角色名 + 非内置 user id」，不是「名字像 root 的任意角色」。

**再生成真源是两步、不手写任何一行**：

```bash
pnpm walnut db:export:pg --out apps/server/.tmp/pg-export      # ① 库 → 快照（Extended JSON，uuid 本体）
pnpm walnut db:seed:reshape --from apps/server/.tmp/pg-export  # ② 快照 → 行形态（默认写仓内 seed）
```

### `db:export:pg` 的两个行为（批次 5-B，2026-11-03 起改的，别按旧习惯写命令）

1. **默认输出目录就是 `apps/server/.tmp/pg-export`**（`DEFAULT_EXPORT_OUT`）——上面第 ① 步的
   `--out` **可以整段省略**，省了不报错、也不落进仓里；显式写出来只是让命令自解释。
   默认值指向临时目录是**有意的**：快照是中间物（消费方是 `db:seed:reshape`），不是真源。
2. **`--out` 指到 `apps/server/db/seed` 会直接失败**：命令在连库**之前**就抛
   `PreconditionError` —— 终端上是「前置条件未满足：导出结果**不能**写进 seed 目录…」，
   **退出码 2**（`0 通过 / 1 查出违规 / 2 前置条件未满足`，口径在
   `tooling/scripts/src/lib/cli.ts`），一个文件都不会写。
   理由：那里是**行形态真源**，把 Extended JSON 快照写进去等于把真源打回旧格式（`pnpm walnut lint:seed`
   也会判红）。`--anonymize` 是另一条同样的红线（脱敏有损，永远不许覆盖真源）。

> ⚠️ 拦截判据是「`--out` **等于** seed 目录」，**不**包括它的子目录 —— 别把快照放进
> `apps/server/db/seed/` 下面的任何一层，那里除了行形态真源不该有别的东西。

两步之后 `git diff` 就是「库与仓的差」，逐行可审。`db:export:pg` 的产物仍按 `_id` 排序、套同一份
裁剪规则（`policy.ts`），所以快照 diff 与仓内文件 diff 同形。

改动 seed 形态 / 映射表 / 播种器之后，跑一次**双库对拍**（旧 seed + 旧管线 与 新 seed 各灌一个空库，
逐表逐列比 + 导出文件比）：

```bash
pnpm walnut db:seed:verify                       # 对着 07dacfd6（批次 5-B 基线）
pnpm walnut db:seed:verify --baseline-ref <sha>  # 换基线
```

它会 DROP/建 `walnut_seed_a` / `walnut_seed_b` 两个库（**不碰**现有库），基线代码与数据从 git 取
（`apps/server/.tmp/seed-verify/`，gitignored）。它**不进** prepush/CI：需要真实 PG 实例。

**口令为什么不随仓库发**：OPAQUE 的服务端 `serverSetup` 就是 `AUTH_OPAQUE_SECRET`，客户端的注册
记录由 OPRF 输出派生的密钥加密 ⇒ 换一个 secret 必然登不进去。所以 seed 只发无凭证的账号档案，
口令由 `--admin` 在目标环境现生成（走与线上完全相同的协议），并在写入后跑一遍完整登录握手验证。

## 哪些数据**刻意不在**仓里

| 不在仓里的                                   | 为什么                                                                                                                                                             | 谁来补                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| 密钥表（`app_key`）                          | 里面是**真实密钥材料**（RSA 私钥 PEM、AES key）。提交进公开仓既是泄密，也会被本仓的凭据门禁判红                                                                    | `db:seed:pg` 现生成一套 ACTIVE 的 AES + RSA —— 每个安装各自一套，本来也更对                                          |
| 口令凭证（`sys_user_identity`）              | OPAQUE 的注册记录**绑定服务端的 `AUTH_OPAQUE_SECRET`**（该 secret 就是 OPAQUE 的 `serverSetup`）⇒ 换环境必然登不进去，发布它等于发布一份在别人机器上无效的凭证     | 装好后**走应用的注册流程**建立第一个管理员；演示账号用 `--admin` 现建                                                |
| MFA 密文 / OAuth 绑定                        | 密文用 env 密钥加密（跨环境解不开），且属用户隐私；OAuth 是运行时状态                                                                                              | 各自在使用中产生                                                                                                     |
| 用户设备（`sys_device` / `sys_user_device`） | 设备信息、IP 与地理位置历史 —— 运行时状态 + 个人数据。**设备指纹不落库、不参与身份派生**：B5 起 `device_id` 由服务端随机签发，客户端自报的指纹只在请求面当风控特征 | 各自在使用中产生                                                                                                     |
| 行政区划（`shared_area`）                    | 数量巨大的参考数据，不是配置，刻意不进 git 也不进发版资产                                                                                                          | 本仓的历史数据由 ETL 一次性搬入（见下节归档说明）；跨环境搬运走 `pnpm walnut db:export:pg --areas <文件>` 另存的资产 |

## 一次性历史任务：Mongo → PG 的 ETL（已归档）

本地存量数据从 MongoDB 搬进 PostgreSQL 走的是 ETL 通道（读本地 Mongo、映射写入 PG，id 由
ObjectId 经 uuid v5 派生，派生实现见 `tooling/scripts/src/db/uuid5.ts`）。它是**一次性历史
任务**（ADR 0021 Decision 6：本地为准、线上不迁），Mongo 读取端、打包入口与运行期映射层
（`seed-map.ts`）已随 2026-11 批次 5-B 全部退役 —— 现在 id 只存在于数据里（seed 文件写 uuid 本体），
运行时不再有派生步骤。要复核迁移正确性时，判据是行级的：同 id 即同源，按表对行数与抽样字段。

## 注意：这不是"清库工具"

`db:seed:pg` 只做 upsert，**不删**库里多出来的行 —— 别指望它把开发数据扫干净。
要重建一个干净环境：清掉 schema（或换一个库名）→ `pnpm migration:run` → `pnpm walnut db:seed:pg`。

## 环境之间的数据流：Demo ↔ Prod 数据平面（ADR-0050）

> **2026-12-18 新口径**：本节替代旧版「不做库对库双向同步」。现网部署的 Prod 实际是对外演示环境，真实用户会在其中登录并产生用户、设备、用户关联、日志等运行态数据；Demo 是基本封板的演示模板与默认数据权威，Dev 是随时演进的开发库。主优先级是 **Demo ↔ Prod 的受控数据迁移**，migration 只做结构且今后按日期命名。长期决策与取舍见 [ADR-0050](../adr/0050-database-data-planes-demo-prod-sync.md)。

### 三个库各自是谁

| 库                  | 定位                                                                       | 谁写                                        | 事实                                                     |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| **Dev 开发库**      | 随时改表、造数、调试的沙盒                                                 | 开发者 / 测试                               | schema 演进来源；不作为 Prod 运行态数据来源              |
| **Demo 库**         | 封板的演示基线：模板、默认初始数据；本地可额外承载从 Prod 回灌的运行态镜像 | 版本化生成器 + 受控数据平面                 | 参考/模板数据以 `apps/server/db/demo/` bundle 为发布真源 |
| **Prod 演示环境库** | 对外可访问的演示环境                                                       | 发版（参考/模板）+ 真实用户访问产生的运行态 | 真实用户、设备、用户关联、日志、错误监控的权威           |

这不是「全库实时双向复制」。同步是**离线批处理**：按表与按行划定单一权威，固定 ID 命名空间隔离，默认只增不删，显式 dry-run、事务、备份/恢复与审计。逻辑复制 / CDC 只在未来真正出现「两个环境同时写同一批数据且必须秒级可见」时再单独评估。

### 表/行权威与跨环境硬边界

- **Demo / 仓库权威**：系统参考（菜单、字典、语言包、应用设置、内置角色）与演示模板（演示组织/账号/设备/业务数据/日志/错误）。Demo → Prod 按固定 ID upsert，或只补缺/追加。
- **Prod 权威**：真实用户资料、用户偏好、设备、用户-设备关系、用户/组织运行扩展、登录/操作日志、错误监控。只走 Prod → Demo 回灌；Demo → Prod 不覆盖 Prod 未知 ID 行。
- **同一张表可同时有两类行**：例如 `sys_user` / `sys_device` 中 Demo bundle 的固定 ID 归 Demo，真实用户的随机 ID 归 Prod；任何方向都不触碰对方 ID，自然键撞名时跳过并报告，不覆盖真实行。
- **永不跨环境**：口令凭证（`sys_user_identity`）、MFA 密文/WebAuthn、OAuth/微信绑定、会话/refresh token、设备密钥、`sys_user_lock`、`app_key`、Policy Center 运行策略（`sys_policy_*`）、`auth_client_policy`、`sys_deleted`、`shared_area` 大资产。任何 `--only` / manifest / 隐私参数都不能打开这些表。
- **未知新表默认拒绝**：表级策略集中在 `tooling/scripts/src/db/data-planes/catalog.ts`；新增表要先登记策略（或走 Demo → Prod 可加性新表路径并显式声明），不能静默全库复制。

### 通道 1：Demo → Prod（发版时执行）

1. **可加性 schema**：从 Demo/Dev 的 schema 快照对比目标库，只创建缺失的新表、列、索引、约束；并为新表写入默认初始数据。类型/可空/默认值/主键变更、删表删列、同名对象定义不一致等破坏性或冲突变更**一律拒绝**，必须走显式 migration 与人工评审。schema 快照用 `--direction schema-snapshot` 生成（catalog 范围内的完整快照；`demo-to-prod` 只按 bundle manifest 声明的表 scope 比较 / 建表，不碰 auth 等非管理表）；当前 bundle 自带 `apps/server/db/demo/schema.json`，部署以 `--schema-file /app/demo-ref/schema.json` 传入（无 schema 来源且目标缺表时 CLI 在 dry-run 阶段 fail-closed，不静默建表）。数据平面不会静默改动既有列。
2. **模板与默认数据**：按 manifest 的固定 ID upsert 参考/模板行；`insert` / `append` 类表与事件只补缺；不删除 Prod 任何行。
3. **不覆盖真实运行态**：`sys_user` / `sys_device` / 用户关联表只处理 bundle 中固定 ID 的行；真实用户已占用同一自然键时跳过并报告（`--strict` 可升级为失败）。
4. **顺序**：`migration:run` → 既有 `db:seed:pg`（系统参考表、`app_key` 现造、`--admin` 口令）→ 数据平面 `demo-to-prod` dry-run → `--apply`。`app_key`、凭据与环境私有配置始终由既有 seed/环境流程各自生成，数据平面不接管。
5. **发版必须走 bundle 源**：`demo-to-prod` 固定以 `--source-dir apps/server/db/demo`（versioned bundle）为源；不要用 `--source-env` 直接把 Demo 库当源跑 `demo-to-prod`——共享表会整表 upsert，当前实现没有来源标记，可能把 Prod → Demo 回灌的真实行反射回 Prod。

### 通道 2：Prod → Demo（手动 / 运维触发，不在发版中自动执行）

- **默认保留真实业务值**：用户昵称、设备、日志、位置等业务数据进入 gitignored 的本地 Demo 库，以便演示仍能看出真实用户与设备活动；口令、身份凭据、MFA/OAuth/微信绑定、会话、密钥与策略配置永不同步。
- **不落 git、不再反射**：回灌数据只存在本地 Demo 库与 gitignored 的备份/运行产物中，不写回 `apps/server/db/demo/`，不进 Release；发版侧固定以 bundle 为 Demo → Prod 源，因此回灌行不会被带回去（**当前实现无来源标记，防回环靠「发版只走 bundle」这条操作约定**，见通道 1 第 5 条）。报告不含 DSN 密码或行值，只含计数、摘要、冲突键（skip 明细含自然键 / FK 列名与 UUID 代理键，不含姓名 / 邮箱等行值）；`backup.json` 含目标行原值、只落 gitignored 本地目录；需要可分享的脱敏副本时显式加 `--privacy redact`（引用保持的确定性假名化/掩码；**2026-12-19 Round2 已在隔离库真实 apply 并修复两处 bug，见本节下方「持久 Demo 库与 `--privacy redact` 真实 apply」**）。
- **保 FK 与关联**：保留 Prod 的 UUID 代理键；实体表全量同步，`sys_log_auth` / `sys_log_operate` / `app_error` 可按 `--since <ISO>` 做事件增量；写入顺序按目标库 FK 拓扑，缺父行的行级跳过并级联报告。
- **目标保护**：目标 profile / env 文件名被识别为 production（如 `production` / 含 `production`）时拒绝、源与目标为同一库时拒绝；`--target-dsn` 不做自动识别，用 DSN 时由操作者确保指向本地 Demo 库。写前备份受影响行，失败整笔回滚，提供 `restore`。备份含目标环境行数据，属于本地敏感文件，不提交、不上传 artifact。
- **真实数据 ≠ 模板数据**：演示模板由 `db-demo-seed` 生成（确定性、可重复、真实感但为合成数据、无真实凭据），进入 `apps/server/db/demo/` 后可审阅、可哈希；Prod 回灌的真实行只留在本地 Demo 库，不进入模板源。

#### 持久 Demo 库与 `--privacy redact` 真实 apply（2026-12-19 Round2）

2026-12-19 的 Round2 在本地 PG 上把「空库 → migration → base seed → demo bundle」与「隔离源 → 脱敏目标」
两条链路真实跑通（**未写 dev `walnut_pg`、未写生产、未 FLUSH**；逐项读数 / 边界见 gitignored 的
`verification-artifacts/2026-12-18-overnight/reports/db-demo-finalization-round2.md`）：

- **持久 Demo 库 `walnut_demo_20261219`**（本地 `127.0.0.1:5432`，建于 Round2 的 PG 18.6；Round3 已随 dev 升到 PG 19.0，库保留、34 migration 口径未重跑）：`walnut_demo` 本身不符合
  `^walnut_demo_[a-z0-9_]+$` 命名闸，故用带日期后缀名。空库执行 **34 个 migration** → `db:seed:pg`
  （10 表，**未传 `--admin`**）→ `db:demo:seed --apply` **556 行 / 校验 55/55**；重跑 `--apply` 0 写入且
  55/55，`--verify-db` 55/55。16 张 demo 表共 798 行（bundle 556 + base seed 242）；逻辑孤儿 0；约束 / 索引
  计数与同口径 fresh 库一致。库保留在本机，未提交任何 DB / 数据文件。**`--admin` 未写入**。
- **Demo 库不是开箱即用的可登录 Demo**：`sys_user_identity` / `sys_user_mfa` 等凭据与私有表为空（有意不发口令 /
  MFA / 会话 / 策略私表），没有可登录账号；`shared_area=0`（需要行政区划级联时另行导入）；`NODE_ENV=demo` 不是
  应用运行时合法 profile。适合 SQL / 报表 / 只读分析；要作为可登录演示需另建 `--admin` 凭据并处理
  `shared_area`（本轮未做）。
- **`--privacy redact` 已真实 apply**：隔离源 `walnut_admin_manual_20261218_fresh`（只读）→ 克隆目标
  `walnut_demo_redact_20261219`；15 表 / 源 445 行 → **insert 201 / update 2 / unchanged 240 / skip 2**
  （写入 203 行；`conflicts=0`；exit 0）；同源目标再跑 dry-run 0/0/443/2（幂等）。写后独立扫描：报告 / 计划 /
  审计里的源库特定值 0 命中；假名（`usr_…` / `d1_…` / `设备-…` / `vis_…`）全部 changed 且 pattern 通过；凭据 /
  私有表目标全 0；`sys_log_auth` / `sys_user_device` / `app_monitor_user` 的跨表假名可 JOIN；仅保留粗粒度
  `LOCAL` 位置与 UA 版本号假阳性，2 条 `sys_role_menu` skip 是源 / 目标 menu 版本差（缺父行），非脱敏缺陷。
- **真实 apply 发现并修复的两个 bug（`tooling/scripts/src/db/data-planes/privacy.ts`）**：① `device_id` 假名原为
  `dev_`+16hex，违反 `ck_device_device_id_form`（`^d1_[0-9a-f]{32}$`），首次真实 apply 失败并整笔回滚 → 改为
  `d1_`+32hex（确定性 HMAC 与跨表引用不变）；② `app_error.headers` 的 `x-sign` / `x-fingerprint` / `x-nonce` 以及
  `cookie` / `authorization` 兜底原样残留（其中 `x-fingerprint` 与源 `visitor_id` 同值）→ `SENSITIVE_KEY_PATTERN`
  扩充后复测通过，非敏感头（`host` / UA 等）保留。对应单测已补。**`--privacy keep` 真实 apply 未做**。
- **新日期型结构 migration**：`20261219-RefreshTokenActiveExpiredIndex.ts`（`idx_rt_active_expired`，见
  [台账](../plans/auth-module-audit-2026-12-15-ledger.md) §9.3）与 `20261219142000-MonitorVisitorIndex.ts`
  （monitor `visitor_id` 去唯一 / 可空 / `idx_monitor_visitor`，见台账 §11）已在隔离库验证（全量 migrate、
  索引 / 回滚幂等、`EXPLAIN` 命中）；`lint:db-migrations` 口径是 **历史 34 个冻结 + 2 个新增结构迁移**。
  **持久 Demo 库与 redact 目标建于这些迁移之前（34 迁移口径）**，未自动补跑；继续使用前需 `migration:run`
  （34 → 36）并复验，见 `reports/db-demo-finalization-round2.md` §7。`apps/server/db/demo/schema.json`
  已按 36 迁移的隔离库重新生成快照（37 表；PG19 的 CHECK / 部分索引 deparse 归一由数据平面比对层处理）。
- **已知边界**：`--target-dsn` 不自动识别 production（用 DSN 时由操作者自证目标非生产）；无来源标记，防回环靠
  「发版只走 bundle」；redact 自然键按脱敏后的值比较，跨 PK 冲突可能识别不到；默认 pepper 仅适合本地（真实敏感源
  务必设置并固定保存 `DB_DATA_PLANE_PSEUDONYM_KEY`）；报告仍含本地 DB host `127.0.0.1`；`backup.json` 是本地敏感
  文件不得上传；源为本地非生产快照，未覆盖真实 Prod 数据规模 / 边界值。完整清单见报告 §4。

### 通道 3：Dev → Prod 结构演进与 migration 边界

- 平时结构变更（新表、新列、新索引、约束）走显式 TypeORM migration：`pnpm migration:run`，迁移文件进 PR 审；部署流程在 seed/数据平面之前执行。Demo → Prod 数据平面的可加性 schema 用于补齐「Demo 已有新表及默认数据、而 Prod 还没有」的场景；**破坏性变更永远不在数据平面做**。
- **migration 只做结构**，不把业务数据/回填/模板塞进 migration；新增数据变更走 Demo bundle 或 seed。历史含 DML 的 migration（如 `...PolicyCenterBackfill.ts`）冻结为 legacy baseline，不改写已执行历史；迁移边界与命名由 `pnpm walnut lint:db-migrations` 守卫。
- **今后 migration 命名用日期**：`YYYYMMDD-Name.ts`（或精确到时的 `YYYYMMDDHHmmss-Name.ts`）。TypeORM 固定从类名尾部取 13 位数字作为 timestamp/revert 排序，所以类名后缀由日期前缀确定性地补零/截取为 13 位（例如 `20261218-Foo.ts` → `export class Foo2026121800000`）；**不要再用 13 位 epoch 毫秒命名**。
- 历史 `179...` 开头的 migration 与 `migrations` 账本保持原名——重命名会让已执行环境重复跑历史迁移、造成结构分叉；这是迁移优先级低于 Demo ↔ Prod 数据同步时，以稳定性为先的选择。

### 命令与安全约束

同步工具入口：`tooling/scripts/bin/db-data-plane.ts`（命令表注册为 `pnpm walnut db:data-plane` 系列），默认 **dry-run**（CLI **没有** `--dry-run` 参数），只有显式 `--apply` 才写；目标必须显式指定，没有隐含 production 默认值。

```bash
# 校验 Demo bundle（离线，不连库）
pnpm walnut db:data-plane --direction check-bundle --source-dir apps/server/db/demo

# 抓取 schema 快照，供新表可加性同步
pnpm walnut db:data-plane --direction schema-snapshot --source-env development --schema-out apps/server/db/demo/schema.json

# Demo → Prod（dry-run 默认；部署里由受控步骤加 --apply）
pnpm walnut db:data-plane --direction demo-to-prod --source-dir apps/server/db/demo --target-env production
pnpm walnut db:data-plane --direction demo-to-prod --source-dir apps/server/db/demo --target-env production --apply

# Prod → Demo（本地 Demo；默认 keep 真实业务值，凭据永不跨环境；可 --privacy redact 导出脱敏副本）
pnpm walnut db:data-plane --direction prod-to-demo --source-env production --target-dsn <local-demo-dsn> --since 2026-12-01T00:00:00Z
pnpm walnut db:data-plane --direction prod-to-demo --source-env production --target-dsn <local-demo-dsn> --privacy redact --apply

# 恢复某次 apply 的行级备份（默认 dry-run）
pnpm walnut db:data-plane --direction restore --backup <run-dir-or-backup.json> --target-env production

# 只读比较期望 schema 与实际 schema；有漂移 exit 1
pnpm walnut db:data-plane --direction schema-diff --source-env development --target-env production

# migration 只做结构 + 历史冻结 + 新文件日期命名
pnpm walnut lint:db-migrations
```

- 默认输出到 gitignored 的 `apps/server/.tmp/db-data-plane/<runId>/`：`plan.json`、`report.json`、`audit.jsonl` 与 apply 时的 `backup.json`；`--out-dir` 指定的是**本次 run 目录本身**（不会再追加 runId），所以部署里 dry-run 与 apply 分别写 `/app/logs/db-data-plane/<时间戳>/dry-run` 与 `/apply`，避免 apply 覆盖 dry-run 报告。`/app/logs` 是 `deploy/docker-compose.yml` 里 backend 的宿主机 `./logs` bind mount，子目录由 CLI 创建。
- manifest 校验：格式版本、文件 sha256、行数、列集、主键、允许表、bundle 内主键/自然键唯一；源与目标同库拒绝；无 `--apply` 的 dry-run 以只读事务运行。
- apply 单事务：校验 → 行级备份 → 分批写 → 重读校验 → 提交；任何失败回滚。`restore` 按备份逆操作，运行后被别人改过的行默认跳过并报告（`--force` 才覆盖）。
- **发版接入与验证边界**：`release.yml` 把 `apps/server/db/demo/`（含 `manifest.json` / `schema.json`）打入 seed 资产的 `staging/demo/`；`deploy.yml` 在 `db:seed:pg` 之后执行 `demo-to-prod` dry-run → `--apply`（有 `schema.json` 时带 `--schema-file`），失败阻断部署并把 report / audit / backup 回拷到宿主机 `deploy/db-data-plane-runs/<时间戳>/`（含敏感行值的 `backup.json` 只留服务器本地、不上传 artifact；只保留最近若干份）。**本轮未实跑线上 / Docker**：验证为 `tooling/scripts/src/db/__tests__` 纯单测 + 隔离 PG 手工 CLI 实测（非自动化 PG 集成测试），读数见 gitignored 的 `verification-artifacts/2026-12-18-overnight/reports/db-data-planes-and-demo-report.md`（收口综合） / `db-data-planes-report.md` / `deploy-integration-report.md`，以及 Round2 的持久 Demo 库 / redact 真实 apply 读数 `db-demo-finalization-round2.md`；破坏性 schema 变更、`--allow-new-tables` 的既有未登记表分支等只有单测 / 早期产物。线上首次应用前须确认目标、备份、发版窗口与回滚负责人。对尚未执行 `db:seed:pg` 的库 dry-run 时，演示数据引用 seed 菜单的少量 `sys_role_menu` 行可能因缺父行被跳过（非 demo 数据缺陷；发版顺序 seed 在前，父行已存在于 `apps/server/db/seed/sys_menu.json`）。`deploy` 操作步骤与 Prod → Demo 回灌命令见 [部署说明](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)。

### 与既有 `db:seed:pg` / `db:export:pg` 的关系

- `db:seed:pg` 继续负责系统参考表、`app_key` 现造、`--admin` 口令凭证，以及部署时的现有基础数据；数据平面不替代它。
- `db:export:pg` / `db:seed:reshape` 继续是「线上参考数据改动回灌仓库形态、PR 审阅」的通道；Data Plane 只管环境间模板/运行态的受控搬运，不直接写 `apps/server/db/seed` 或 `apps/server/db/demo`。
- 要重建一个干净 Dev 环境仍是：换库/清 schema → `pnpm migration:run` → `pnpm walnut db:seed:pg`；Data Plane 不是清库或删除工具。

参考：[ADR-0050](../adr/0050-database-data-planes-demo-prod-sync.md)、[部署说明](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)、[PostgreSQL 官方文档](https://www.postgresql.org/docs/current/logical-replication.html)（实时逻辑复制的冲突语义，留作未来评估）。
