---
docType: testing
owner: testing
---

# 集成测试（API / DB / 真实 server）

> **读这一页能回答**：server 的 unit / api-spec / int-spec / server-e2e 各测什么；`test:security` 与 `test:integration` 的边界；隔离库、Redis、seed、globalSetup、仿生产账号矩阵怎么工作；真实进程 e2e 的 sentinel 与不变量；新增端点要补什么。
> **权威边界**：夹具实现以 `apps/server/apps/api/test/**` 与 `apps/server/package.json` 为准；本页是后端测试夹具与隔离的现行说明。

## 四层，别混在一起

| 层                       | 位置 / 命令                                                     | 测什么                                                                | 依赖              | 频率                         |
| ------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------- | ---------------------------- |
| server unit              | `apps/server/**/*.spec.ts`；`pnpm --filter @walnut/server test` | 纯逻辑、service / guard / policy 单测、架构约束                       | 无 DB / Redis     | 每次 push（turbo test）      |
| 真实 HTTP api-spec       | `apps/server/apps/api/test/api/**/*.api-spec.ts`                | 真实 Nest HTTP 链路：权限、拒绝、校验、成功                           | 隔离 PG + Redis   | 子集进 PR（`test:security`） |
| DB / Redis 集成 int-spec | `apps/server/apps/api/test/integration/**/*.int-spec.ts`        | 事务、缓存、种子、租户 / 数据权限、策略读取等                         | 隔离 PG + Redis   | 本地全量；缺口见下           |
| 真实进程 e2e             | `apps/server/apps/api/test/server-e2e/**`；`test:server:e2e*`   | dist 产物起独立 Node 子进程 + 真实 HTTP：启动配置、准入模式、完整链路 | dist + PG + Redis | PR（需 `ENV_KEYS`）          |
| miniapp 运行时           | `apps/miniapp/test/runtime/*.spec.ts`；`test:runtime`           | 真实 weapp-vite 编译产物 + 真实页面 / 协议 / 握手                     | 仅 Node（无 DB）  | PR（`miniapp-runtime` job）  |

## 测试目录约定（判据 = 被测对象）

| 目录 / 后缀                                      | 放什么                                                        | 为什么                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src/**/__tests__/*.spec.ts`（与源码同目录）     | 纯函数 / 单个 service、guard、DTO 的单测                      | 离被测文件最近，改实现时测试跟着走；`vitest.config.ts` 只收 `apps/api/src/**` 与 `libs/*/src/**`                     |
| `apps/api/test/architecture/*.drift.spec.ts`     | 架构 drift / 结构不变量（guard 顺序、模块闭包、@Global 判据） | 被测对象是**整个 server 的结构**，不是某个模块的行为；放源码目录会让「这个测试属于谁」失真                           |
| `apps/api/test/api/<模块>/*.api-spec.ts`         | 真实 HTTP 全链（守卫链 + 签名 + PG/Redis）                    | 需要真实 Nest 应用与 supertest 客户端，走 `test:integration` 配置                                                    |
| `apps/api/test/integration/<领域>/*.int-spec.ts` | service / repository 层基线（characterization）               | 只用真实 PG/Redis，不装 HTTP 管线                                                                                    |
| `apps/api/test/e2e/*`                            | 冒烟 / 跨端全链路                                             | 独立配置与端口，见 [`apps/e2e/AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md) |

新增测试先按上表选目录，不要按「哪个文件在用」选。更早的「测试目录约定」条目在
`apps/docs/src/zh-CN/content/monorepo/architecture-todo.md`。

## `test:security`、`test:integration` 与真实进程 e2e

- `test:security` 是 `apps/server/package.json` 里声明的 **DB-backed 子集**，本地运行（GitHub Actions 的 PR CI 不跑 DB-backed 测试）；覆盖授权矩阵、visitor 语义、强制开关、key ring、refresh-session、QR / device / OTP / mobile-app 签名 / 多实例 / 清理任务等。
- `test:integration` 是**全量** API + 集成 spec（`vitest.config.integration.ts`），范围比 `test:security` 大；两者之间仍有未纳入该子集的模块（如部分 system / app / shared 模块与若干 integration 文件）。差额与清单以 `apps/server/package.json` 及盘点脚本对账为准，不在文档里写易腐计数。
- `test:server:e2e` 是真实子进程 e2e，五种脚本：`test:server:e2e`（observe，通用 spec）、`:entry`、`:all`、`:default-deny`（三个准入模式）与 `:admin-native`（`all` 模式下的专用 suite）。全部在本地按需运行（GitHub Actions 不跑）；缺 env 时脚本会按前置条件失败，不伪造绿灯。
- 新增 / 修改端点时：先补真实 HTTP `*.api-spec.ts`（含越权与参数校验），再按需补 `*.int-spec.ts` 与 controller coverage；`sign*` 端点还要与 SignGuard / 准入模式测试对齐。

## 前置：PG 与 Redis

集成测试连的是后端 env（`apps/server/env-local/.env.development`）里的 `DATABASE_PG_*` 与 `APP_REDIS_*`。本地可用仓库自带的 compose 文件起依赖：

```bash
# 在仓库根执行；已有本地 PG/Redis 时跳过这一步
docker compose -f apps/server/docker/docker-compose.dev.yml up -d
pnpm setup-env   # 解密 env-encrypted/ → env-local/（需要根 .env.keys）
```

测试**不会**自动起 PG / Redis，也不会读 dev 库（`DATABASE_PG_NAME`，默认 `walnut_pg`）的业务数据；唯一例外是 `TEST_DATA=real` 的只读 real-data suite（显式从 dev 库 dump 到测试库）。

## 隔离、种子与夹具

### 每轮生命周期

每次 `test:integration` / `test:e2e` 都是一轮独立 run，身份由 globalSetup 生成：

- **run id**：`<UTC 14 位时间戳>_<pid>_<6 位随机 hex>`；
- **PG 库名**：`walnut_admin_it_<run id>`（带引号创建，长度 ≤ 63；`integration.const.ts` 里有断言）；
- **Redis**：在 1~15 里租一个空闲逻辑库（优先 15；租约是 PG session 级 advisory lock）+ 键前缀 `WALNUT_CACHE_IT_<run id>`。

globalSetup（`apps/server/apps/api/test/integration/helpers/global-setup.ts`）依次做：

1. 读 env-local，生成 run 身份并写回 `process.env`（worker 的 setupFiles 只读同一套身份）；
2. **回收孤儿库**：在独立 PG advisory lock 下，只 drop「名字符合本套规则 + 启动超过 6 小时 + 当前无活动连接」的测试库 —— 崩溃 run 的残留不会无限堆积，长跑轮次也不会被误收；
3. 建该 run 的库 → 跑 migration → **undo 全部 migration 验证可逆** → 重建 → 再跑 migration；
4. 灌数据：默认 seed 层（参考数据集合以 `apps/server/db/seed/` 为准，复用 `db:seed:pg` 的 CLI 并做幂等重放）；`TEST_DATA=real` 时改走 dev 库全量 dump/restore；
5. 租 Redis 逻辑库（优先 15）。租约保证**新版 run** 不共用同一 index（murlock / risk / Bull 这些不经过缓存前缀的键也随之隔离）；清理只动 `WALNUT_CACHE_IT_*` 前缀 —— 检测到其他测试 run 仍有活动连接（共享库 `walnut-admin-integration`、另一轮新版 run、seed verify 等）时：**候选库排除 15，只允许 1~14**，并保留 risk / murlock / Bull 等共享键，绝不做 `*` 全库清除。dev 库（DB 0）只记录键数（只读探针）。

teardown 只做两件事：drop **该 run 的库名**（防呆断言：必须等于 run 身份反推的库名，且不能等于 `DATABASE_PG_NAME`）+ 按 `*<run id>*` SCAN 清理该 run 的 Redis 键。**没有任何路径会 drop 共享库**：一次中断 run 的延迟 teardown 即使晚到，也只能删自己那一轮已经废弃的库。

因此 `test:integration` 与 `test:e2e` 可以串行跑，也可以并发跑（各自独立库）；同一轮内仍建议串行（两个 vitest 配置都保持 `fileParallelism: false`，避免多个 spec 同时清同一批 reference 数据）。

### 中断与排障

| 现象                                          | 原因 / 处理                                                                                                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database "walnut_admin_it_…" does not exist` | 常见于手工 kill 掉 vitest 后又复用了 `WALNUT_IT_RUN_ID`。删掉该 env 重跑即可（每轮默认新生成）。                                                            |
| PG 里残留 `walnut_admin_it_*`                 | 预期行为：崩溃 run 的库留给下一轮回收（6 小时 + 无连接）。急着清可手工 `DROP DATABASE … WITH (FORCE)`。                                                     |
| `close timed out after 30000ms`               | 某个 fixture 自己开了外部连接（Redis / PG）没关。globalSetup 的 Redis 连接在 teardown 里 `quit()`；spec 内的连接请挂到 `afterAll`。                         |
| 卡在 `Another test:integration is running`    | 本套不使用全程排他锁；出现它说明还在共用 `walnut-admin-integration` 共享库，按本页的隔离口径排查。                                                          |
| 40116 / 40117（CAP）或 40110（限流）          | 该 run 租到的 Redis 逻辑库里的风控 / CAP 键还在 TTL 内。等 TTL，或结束该 run 等下一个 run 租到该库时清残留；不要 `FLUSHDB`（同库同 index 可能有其他进程）。 |

### Redis 隔离

生产默认行为不变：`app.redis.db` 缺省 0、`app.cache.prefix` 缺省 `WALNUT_CACHE`。集成测试由 globalSetup 显式设置：

```bash
# 1~15 里租到的空闲逻辑库（优先 15；并发 run 自动落到 14 / 13 …）
APP_REDIS_DB=15
APP_CACHE_PREFIX=WALNUT_CACHE_IT_RUN_ID
```

- `APP_REDIS_DB` 同时作用于 node-redis 客户端、`@keyv/redis`、Bull 队列与 murlock 锁；每个 run 通过 PG advisory lock 独占一个 index，所以 murlock / risk / Bull 的键也跨 run 隔离；
- `APP_CACHE_PREFIX` 作用于 `AppTechCacheService` 的全部键（会话 / 签名 / 设备 / 权限 / 验证码…）。测试 helper（`WalnutApiClient.cleanupWalnutCacheKeys` / `hasWalnutCacheKey` / `cleanupFixedCacheKeys`）都从 `APP_CACHE_PREFIX` 取前缀，不写死 `WALNUT_CACHE_`；
- 清理一律 `SCAN` + `UNLINK`，**绝不 `FLUSHDB` / `FLUSHALL`**；dev 库（DB 0）只做 `DBSIZE` + `*<runId>*` 只读计数，日志打印前后键数，并在开头/结束断言「DB 0 里本 run 键数 = 0」。
- **绝不做 `*` 全库清除**。只清本 run / 死亡 run 的 `WALNUT_CACHE_IT_*` 前缀；没有任何其他测试 run 活动时，才额外清 `risk:*` / `APP:MURLOCK:*` / `WALNUT_CACHE_BULL*` / `AUTH:DATA_SCOPE:*` 这些已知测试前缀。检测到其他测试 run（该 run 前缀 / 共享库 / seed verify 等）时：避开 15 号库，并保留上述共享键（由 TTL 回收）。

风险缓存（`risk:user:*` / `risk:failed_login:*` 等）不经过缓存前缀；矩阵账号的用户名带 run id 后缀，逻辑库租约本身也会把并发 run 分到不同 index。

### 仿生产账号矩阵

夹具在 `apps/server/apps/api/test/api/helpers/account-matrix.ts`：固定 UUID、固定口令、真实 OPAQUE 注册链、可重复调用、`afterAll` 可清理。它**不进** globalSetup —— 参考数据由 seed 提供，账号由用例显式创建，避免每轮都多一批与用例无关的行。

| key               | 固定 UUID                              | 角色 / 状态                   | 预期                                                                                                   |
| ----------------- | -------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `root`            | `10000000-0000-4000-8000-000000000001` | seed `root`（COMBINE）        | 全权限短路                                                                                             |
| `developer`       | `10000000-0000-4000-8000-000000000002` | seed `developer`              | seed 授予的 app / ops 权限 + 策略 `list`/`read`/`update`（授权矩阵见 `apps/server/db/seed/README.md`） |
| `delegatedAdmin`  | `10000000-0000-4000-8000-000000000003` | 受限委派管理员                | 有 `system:user:update`，无 `system:role:update`（不能授安全角色）                                     |
| `admin`           | `10000000-0000-4000-8000-000000000004` | 普通管理员                    | 用户增删改查 + 角色只读 + setting 读                                                                   |
| `visitorOnly`     | `10000000-0000-4000-8000-000000000005` | seed `visitor`（SWITCH）      | 仅 visitor 白名单（`:list` / `:read`）                                                                 |
| `visitorBusiness` | `10000000-0000-4000-8000-000000000006` | visitor + 业务角色（COMBINE） | 业务权限按角色合并                                                                                     |
| `multiRole`       | `10000000-0000-4000-8000-000000000007` | 两个业务角色（COMBINE）       | `roleNames` 按 `role_id ASC` 稳定排序                                                                  |
| `disabled`        | `10000000-0000-4000-8000-000000000008` | `sys_user.status=false`       | 登录被拒（40103 / 40104，取决于拒绝发生在口令还是状态检查）                                            |
| `totp`            | `10000000-0000-4000-8000-000000000009` | 已启用 TOTP                   | 登录后受保护端点 40114 / 40115；用 `secret` 现算码可完成 verify                                        |
| `webauthn`        | `10000000-0000-4000-8000-000000000010` | 已启用 WebAuthn（注册态）     | 登录后 40114；真实断言验签需浏览器凭证                                                                 |
| `locked`          | `10000000-0000-4000-8000-000000000011` | 锁屏密码退避锁定              | `sys_user_lock.lock_pwd_locked_until = now()+1h`；unlock/verify 进入退避                               |

口令见 `account-matrix.ts` 的 `MATRIX_PASSWORD` 常量（仅测试库使用，不在文档里复述）；用户名是 `it-matrix-<key>-<run id>`（run 内唯一、跨 run 也可并发）。

### 用法骨架

```ts
import {
  cleanupAccountMatrix,
  loginMatrixAccount,
  seedAccountMatrix,
} from '../../api/helpers/account-matrix'
import { WalnutApiClient } from '../../api/helpers/api-client'
import { createIntegrationApp } from '../helpers/create-integration-app'

const app = await createIntegrationApp()
const matrix = await seedAccountMatrix(app)

const api = await WalnutApiClient.create(app)
await loginMatrixAccount(app, api, matrix.accounts.delegatedAdmin)

// 受保护端点按角色权限断言
const res = await api.root('GET', api.apiPath('/auth/permissions'))

// afterAll
await cleanupAccountMatrix(app, matrix, { deviceIds: [api.deviceId] })
await app.close()
```

说明：

- `loginMatrixAccount` 默认给非 MFA 账号种设备级 MFA verified 缓存；`totp` / `webauthn` 账号默认不种，留给用例验证 MFA 链路。需要绕过时显式传 `{ seedMfaVerified: true }`；
- `setMatrixDeviceLocked(app, account, api.deviceId, true)` 可把某账号在某设备上置锁（写 `sys_user_device.locked` 并清设备缓存），用于 40118 / 设备守卫用例；
- `cleanupAccountMatrix` 删账号（CASCADE 身份 / MFA / 锁 / 设备绑定）、矩阵角色 / 菜单，并按**当前 run 前缀**清 Redis；`deviceIds` 里传登录过的设备可顺带清 `sys_device`。

### 造 MFA / OTP / 设备

- **MFA**：优先用矩阵的 `totp` 账号（`matrix.accounts.totp.mfa.secret` 可直接喂给 `generate({ strategy: 'totp', secret })`）。需要走真实绑定流程时，参考 `apps/server/apps/api/test/api/system/user/user-mfa.api-spec.ts` 的 generate → bind → verify 序列。WebAuthn 的注册 / 验签必须由浏览器完成，测试只做 options 形状与负路径。
- **OTP**：发码端点在邮件 / 短信通道未启用时会受 functional 开关限制；测试里直接种缓存更稳：

```ts
const verifyCode = app.get(AppTechCacheVerifyCodeService)
await verifyCode.setVerifyCodeForVisitorCache(identifier, 654321, 300, 'login')
```

- **设备**：`WalnutApiClient.create(app)` 已经完成 `POST /system/device/initial` 真实登记，`api.deviceId` 就是该 run 的设备；多次 `create` 会得到多台设备，清理时把 deviceId 一起传给 `cleanupAccountMatrix`。

## 真实 server e2e（外部进程 + 真实 HTTP）

`test:integration` 把 AppModule 装在 vitest 进程里（supertest），快、适合矩阵；但它验证不了「真实进程启动配置 / 端口 / 健康探针 / 进程生命周期」。这一层由 `test:server:e2e` 补齐：

```bash
# 前置：workspace 产物（@walnut/contract / @walnut/utils 的 dist）与 server 产物
pnpm build
# 或只构建 server + 其 workspace 依赖（本地迭代更快）
pnpm exec turbo run build --filter=@walnut/server...

# 真实进程 smoke（每轮自建隔离库 / 租 Redis 逻辑库 / 随机高位端口）
pnpm --filter @walnut/server test:server:e2e
SERVER_E2E_VERBOSE=1 pnpm --filter @walnut/server test:server:e2e   # 子进程日志实时打印（已脱敏）

# 专用准入模式 / 专用套件（各自注入 SERVER_E2E_EXPECT_MODE，见下）
pnpm --filter @walnut/server test:server:e2e:entry
pnpm --filter @walnut/server test:server:e2e:all
pnpm --filter @walnut/server test:server:e2e:default-deny
pnpm --filter @walnut/server test:server:e2e:admin-native   # all + admin native（OTP + MFA）专用 run
```

五种脚本口径：默认 `test:server:e2e` 是 **observe**（通用 spec），`entry` / `all` / `default-deny` 是三个准入模式，`admin-native` 是**专用 suite**（`all` 模式，再按 `SERVER_E2E_EXPECT_SUITE` 收窄到对应 spec）。`admin-native` 覆盖 miniapp / mobile-app 的管理员 OTP + MFA 登录与 admin 会话。旧的 admin-mobile 与 app-password suite 已随统一 OPAQUE 移除，不再有 `/auth/app/password/*` 或 `test:server:e2e:app-password` 命令。

启动前有一道 **dist 新鲜度守卫**：`dist/apps/api/src/main.js` 的 mtime 必须不早于 `apps/api/src`、`libs`、`apps/api/migrations` 下最新的运行时 `.ts`（`*.spec.ts` / `*.test.ts` / `__tests__/` 不参与，改测试不需要重建）。产物过期时直接 fail 并提示 `pnpm --filter @walnut/server build`，不会静默对着旧产物跑出假绿；只有诊断才允许 `SERVER_E2E_SKIP_FRESHNESS=1`（会打印明确的跳过提示，不能作为结论证据）。

判据是**被测对象**：`apps/server/apps/api/test/server-e2e/**/*.server-e2e.spec.ts` 里的用例**不 import AppModule**，只通过 `helpers/client.ts` 的 fetch 客户端访问 `http://127.0.0.1:<随机端口>`。客户端复用 `test/api/helpers/sign-handshake.ts` 的纯函数完成设备登记 / CAP / 签名握手，不做进程内装配。

### 每轮做了什么

`apps/server/apps/api/test/server-e2e/helpers/setup.ts` 的 `setupServerE2E`：

1. 读 `env-local/.env.development`（**只在内存里**，不写 env 副本）；
2. 租一个 1~15 的 Redis 逻辑库（与集成套共用 PG advisory-lock 租约键，两套同时跑不会撞库），记录 DB 0 只读键数；
3. 回收超过 6 小时且无活动连接的孤儿测试库（前缀 `walnut_admin_e2e_`）；
4. 创建 `walnut_admin_e2e_<runId>` → 跑 migration → 走与部署同一条 `db:seed:pg --admin` CLI 播参考集合并生成 admin 的 OPAQUE 口令身份（CLI 会做登录握手自验）；
5. 用 `DATABASE_PG_APP_USER/PASS` 真连一次新库（运行时角色不可用就不要启动子进程）；
6. 分配两个随机高位端口（HTTP / socket.io），以 `NODE_ENV=test` + 覆盖后的 `DATABASE_PG_NAME` / `APP_REDIS_DB` / `APP_CACHE_PREFIX`（`WALNUT_CACHE_SE2E_<runId>`）启动 `dist/apps/api/src/main.js`；
7. 轮询 `/health/ready` 直到 200（响应里的 `checks.pg/redis` 都是 `up`）。

teardown 停子进程后按 `*<runId>*` **SCAN + UNLINK** 清理本 run 键、drop 该 run 的库（防呆断言：库名必须等于 run 身份反推值且不能等于 `DATABASE_PG_NAME`）、释放租约，并断言 DB 0 里没有本 run 键。任何一步失败都会让整轮判红 —— 这就是「清理后无残留」的机械守卫。

### 必须守住的不变量

- 只能用 `test:server:e2e` 入口跑：run 身份由 globalSetup 写入 `process.env`，直接跑 spec 会 fail-fast（不会猜库名连 dev 库）；
- **禁止**对在用的 `env-local/` 重跑 `setup-env`；本套只读它；
- **禁止**碰 dev 数据库（`DATABASE_PG_NAME`）与 Redis DB 0：库名有前缀 + teardown 双重防呆，Redis 只租 1~15 且只按本 run 键清理；
- **绝不 `FLUSHDB` / `FLUSHALL`**：租到的逻辑库里可能有其他 run 的键；清理只用 SCAN + UNLINK；
- 一台机器同一时间只跑一个全量 run（与 `apps/e2e/AGENTS.md` 的不变量 6 同口径；本地并发会抢 Redis 逻辑库租约，但端口 / 库名仍各自独立）；
- 失败日志只打印脱敏后的子进程输出摘要：env-local 的密钥值、该 run 的随机口令、Bearer / Cookie / PG URL / JWT 统一替换为 `<redacted>`，不要贴原始 token。

### 扩面方式

新增 `apps/server/apps/api/test/server-e2e/<场景>.server-e2e.spec.ts`，用 `serverE2eIdentity()` 取 `baseUrl` / 账号口令，用 `ServerE2eApiClient` 走真实登录链；需要核对库内状态时用 `createHarnessPgClient()`（管理通道）或 `createHarnessRedisClient()`（租到的逻辑库），并在 `afterAll` 关闭连接。**不要**把 AppModule 或 supertest 引进来：那会让这一层退化成第二个 `test:integration`。

### 专用准入模式与 sentinel（防「全 skip 假绿」）

默认 `test:server:e2e` 是 observe，轮内只有 smoke / obligations / matrix 这些通用 spec 真正执行；`entry` / `all` / `default-deny` 的专用 spec 与 `admin-native` 的专用用例都有 `skipIf`。脚本漏注入模式时，它们会**整组跳过**，vitest 仍报绿 —— 这是 Review 抓到的假绿。现在的机械守卫：

- 每个专用脚本都同时注入 `SERVER_E2E_AUTH_ADMISSION_MODE=<mode>` 与 `SERVER_E2E_EXPECT_MODE=<mode>`；spec 顶层（`describe.skipIf` 前）调用 `assertServerE2eExpectedMode`。期望的正是本 spec 的模式、而 `identity.authAdmissionMode` 不匹配时**直接抛错**；期望的是别的模式时保持正常 skip。
- `globalSetup` 在创建任何 PG/Redis 资源前先核对这两个 env 是否成对：只写 `EXPECT_MODE` 漏写真实模式会立即 fail，不会先建库再跑到某个 spec 才发现。
- `admin-native` 另注入 `SERVER_E2E_EXPECT_SUITE=<suite>`：配套开关 `SERVER_E2E_ADMIN_NATIVE_OTP=1` 缺失时 `assertServerE2eSuiteFlag` 直接抛错，而不是让 `it.skipIf` / `describe.skipIf` 静默跳过。
- 单测在 `apps/server/apps/api/test/server-e2e/helpers/{freshness,sentinels}.spec.ts`（普通 `pnpm -C apps/server test` 会跑；不启动子进程、不碰 PG/Redis）。

> `pnpm prepush` 的 `test` 段只跑 turbo 的**包级单测**（`vitest.config.ts`），不跑 `test:integration` / `test:security` / `test:server:e2e`。prepush 绿**不能**当作 T2 或合并前的矩阵证据；T2 必须额外跑这三类命令（见计划文档 §4.6 门禁）。

另有一条独立于 sentinel 的清单门禁：`pnpm test` 里的 `auth-manifest.committed.spec` 会比对已提交清单（`apps/server/auth-admission-coverage.json`）的 `sourceDigest` 与当前源码，过期即红；CI quality job 另有 `pnpm walnut auth:manifest` + `git diff --exit-code`，两条门禁互相独立。

## Controller 覆盖与如何补端点

- 目标：每个 controller handler 都有真实 HTTP 覆盖（成功 / 拒绝 / 校验），不是只有 service 单测。
- 盘点与覆盖矩阵由 server 测试盘点脚本产出（在 gitignored 的 `verification-artifacts/` 报告中）；以脚本读数为准，不把某次快照计数写进文档。
- 新增端点步骤：路由 / 权限码 / 装饰器 → OpenAPI / contract seed → `*.api-spec.ts` 正向 + 拒绝 + 校验 → 需要持久化时 `*.int-spec.ts` → 高敏 / 签名 / 准入相关再补 server-e2e / E2E。
- 外部 provider（OAuth、短信、真实外网 IP 等）不放进 PR 集成：用 mock / 本地桩或专门的手工用例；不能覆盖的边界如实写「未验」。

## 如何跑

| 目的                                       | 命令                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| 单测                                       | `pnpm --filter @walnut/server test`                                                            |
| DB-backed 授权安全子集（原 PR `auth-api`） | `pnpm -C apps/server test:security`                                                            |
| 全量 API / 集成                            | `pnpm -C apps/server test:integration`                                                         |
| 真实进程 e2e（全模式）                     | `pnpm -C apps/server test:server:e2e`                                                          |
| 真实进程 e2e（单模式）                     | `pnpm -C apps/server test:server:e2e:entry`（另有 `:all` / `:default-deny` / `:admin-native`） |
| 定向单文件                                 | `pnpm --filter @walnut/server exec vitest run --config apps/api/vitest.config.ts <spec>`       |

集成测试需要本机 PG / Redis 与解密后的 env；GitHub Actions 的 PR CI 不再运行这些 DB-backed 套件（原 `auth-api` / `server-e2e` job 不在 CI 中），全部在本地按需运行。具体端口、库名与 env 边界以 `apps/server/package.json`、`apps/server/apps/api/test/**/globalSetup*` 为准。

## 限制与未纳入

- 不测外部 provider 的真实网络行为；OAuth SSE / 短信等以本地桩或人工验证为准。
- `test:integration` 全量不在 GitHub CI（PR 与 nightly 都不跑，原 nightly `integration` job 不在 CI 中）；在本地按需运行。本地读数（早期快照，非当前提交）：**165/165 files、1445 passed / 1 skipped**（`TEST_DATA=real` 的 1 条按设计 skip），vitest 约 **18m21s**；隔离库 / Redis 前缀与 teardown 均正常收口。合并前按改动面在本地补跑 `test:security` / `test:integration` / `test:server:e2e*` 并在 PR 说明里附命令与结果（见 [一推一测试](/content/testing/one-push-one-test)）。
- `test:security` 的固定清单仍在 `apps/server/package.json`；清单外置与机械对账是后续工作，新增关键 spec 时必须同步该脚本或在 PR 说明缺口。
- 覆盖率目标仅作方向性信号，不作为阻塞阈值；测试的价值在断言是否真的能拦住回归。

## 相关文件

- `apps/server/apps/api/test/integration/helpers/global-setup.ts`：run 生命周期 / 孤儿回收 / Redis 清理；
- `apps/server/apps/api/test/integration/helpers/integration.const.ts`：run id、库名、前缀、Redis 库 index；
- `apps/server/apps/api/test/integration/helpers/redis-isolation.ts`：逻辑库连接、按前缀 SCAN、dev 只读探针；
- `apps/server/apps/api/test/integration/helpers/setup-env.ts`：把 run 身份注入 worker 的 `process.env`；
- `apps/server/apps/api/test/api/helpers/account-matrix.ts`：账号矩阵；
- `apps/server/apps/api/test/integration/auth/account-matrix.int-spec.ts`：夹具自检；
- `apps/server/apps/api/test/server-e2e/helpers/freshness.ts`：dist 新鲜度守卫（入口 mtime vs 源码树）；
- `apps/server/apps/api/test/server-e2e/helpers/sentinels.ts`：专用 run 的 EXPECT_MODE / EXPECT_SUITE sentinel。

## 相关

[测试总览](/content/testing/) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [三套端测试架构与边界](/content/testing/architecture) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [验证证据地图与复现手册](/content/testing/verification-evidence) ｜ [如何新增 / 维护测试](/content/testing/how-to-add)
