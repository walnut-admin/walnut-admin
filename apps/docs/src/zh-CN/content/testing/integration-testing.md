---
docType: testing
owner: testing
---

# 集成测试（API / DB / 真实 server）

> **读这一页能回答**：server 的 unit / api-spec / int-spec / server-e2e 各测什么；`test:security` 与 `test:integration` 的边界；隔离库、Redis、seed、globalSetup 怎么工作；新增端点要补什么。
> **权威边界**：夹具、隔离与命令细节以 `apps/server/apps/api/test/**`、`apps/server/package.json` 与 [测试与夹具](/content/backend/testing) 为准；本页写层次、门禁与缺口。

## 四层，别混在一起

| 层                       | 位置 / 命令                                                     | 测什么                                                                | 依赖              | 频率                         |
| ------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------- | ---------------------------- |
| server unit              | `apps/server/**/*.spec.ts`；`pnpm --filter @walnut/server test` | 纯逻辑、service / guard / policy 单测、架构约束                       | 无 DB / Redis     | 每次 push（turbo test）      |
| 真实 HTTP api-spec       | `apps/server/apps/api/test/api/**/*.api-spec.ts`                | 真实 Nest HTTP 链路：权限、拒绝、校验、成功                           | 隔离 PG + Redis   | 子集进 PR（`test:security`） |
| DB / Redis 集成 int-spec | `apps/server/apps/api/test/integration/**/*.int-spec.ts`        | 事务、缓存、种子、租户 / 数据权限、策略读取等                         | 隔离 PG + Redis   | 本地全量；缺口见下           |
| 真实进程 e2e             | `apps/server/apps/api/test/server-e2e/**`；`test:server:e2e*`   | dist 产物起独立 Node 子进程 + 真实 HTTP：启动配置、准入模式、完整链路 | dist + PG + Redis | PR（需 `ENV_KEYS`）          |
| miniapp 运行时           | `apps/miniapp/test/runtime/*.spec.ts`；`test:runtime`           | 真实 weapp-vite 编译产物 + 真实页面 / 协议 / 握手                     | 仅 Node（无 DB）  | PR（`miniapp-runtime` job）  |

## `test:security`、`test:integration` 与真实进程 e2e

- `test:security` 是 `apps/server/package.json` 里声明的 **DB-backed 子集**，PR 的 `auth-api` job 在 `ENV_KEYS` 存在时执行；覆盖授权矩阵、visitor 语义、强制开关、key ring、refresh-session、QR / device / OTP app realm / mobile-app 签名 / 多实例 / 清理任务等。
- `test:integration` 是**全量** API + 集成 spec（`vitest.config.integration.ts`），范围比 `test:security` 大；两者之间仍有未纳入 PR 的模块（如部分 system / app / shared 模块与若干 integration 文件）。差额与清单以 `apps/server/package.json` 及盘点脚本对账为准，不在文档里写易腐计数。
- `test:server:e2e` 是真实子进程 e2e，五种模式：`test:server:e2e`、`:entry`、`:all`、`:default-deny`、`:admin-native`。PR 的 `server-e2e` job 在 `ENV_KEYS` 存在时逐模式执行；fork PR 无 secret 会打印显式 notice 跳过，不伪造绿灯。
- 新增 / 修改端点时：先补真实 HTTP `*.api-spec.ts`（含越权与参数校验），再按需补 `*.int-spec.ts` 与 controller coverage；`sign*` 端点还要与 SignGuard / 准入模式测试对齐。

## 隔离、种子与夹具

- 每轮生命周期、隔离库、Redis 逻辑库、仿生产账号矩阵与必须守住的不变量见 [测试与夹具](/content/backend/testing)；本页不复制命令清单。
- 测试数据用**隔离库**与每轮自建种子；Redis 只用租到的逻辑库与精确键清理，不 `FLUSHDB` / `FLUSHALL`。
- 非 root 可登录账号只经 `lib/account-fixtures.ts` 一类 fixture 走真实管理端端点造；**不要**伪造 AT / 会话去换权限断言（会把 JWT / 会话 / MFA 三层守卫一起绕掉）。
- 集成 globalSetup 需要 env-local 时才启动；缺 env 时显式失败或由 CI 按 secret 存在与否显式 notice 跳过，不静默当通过。

## Controller 覆盖与如何补端点

- 目标：每个 controller handler 都有真实 HTTP 覆盖（成功 / 拒绝 / 校验），不是只有 service 单测。
- 盘点与覆盖矩阵由 server 测试盘点脚本产出（在 gitignored 的 `verification-artifacts/` 报告中）；以脚本读数为准，不把某次快照计数写进文档。
- 新增端点步骤：路由 / 权限码 / 装饰器 → OpenAPI / contract seed → `*.api-spec.ts` 正向 + 拒绝 + 校验 → 需要持久化时 `*.int-spec.ts` → 高敏 / 签名 / 准入相关再补 server-e2e / E2E。
- 外部 provider（OAuth、短信、真实外网 IP 等）不放进 PR 集成：用 mock / 本地桩或专门的手工用例；不能覆盖的边界如实写「未验」。

## 如何跑

| 目的                   | 命令                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| 单测                   | `pnpm --filter @walnut/server test`                                                            |
| PR 同款 DB-backed 子集 | `pnpm -C apps/server test:security`                                                            |
| 全量 API / 集成        | `pnpm -C apps/server test:integration`                                                         |
| 真实进程 e2e（全模式） | `pnpm -C apps/server test:server:e2e`                                                          |
| 真实进程 e2e（单模式） | `pnpm -C apps/server test:server:e2e:entry`（另有 `:all` / `:default-deny` / `:admin-native`） |
| 定向单文件             | `pnpm --filter @walnut/server exec vitest run --config apps/api/vitest.config.ts <spec>`       |

集成测试需要本机 PG / Redis 与解密后的 env；CI 的 `auth-api` / `server-e2e` job 自带 PG / Redis service 并解密 env。具体端口、库名与 env 边界以 `apps/server/package.json`、`apps/server/apps/api/test/**/globalSetup*` 与 [测试与夹具](/content/backend/testing) 为准。

## 限制与未纳入

- 不测外部 provider 的真实网络行为；OAuth SSE / 短信等以本地桩或人工验证为准。
- `test:integration` 全量当前不在 PR 门禁；**nightly 的 `integration` job 跑全量**（DB-backed）。该 job 的命令已在本地首跑全绿：**165/165 files、1445 passed / 1 skipped**（`TEST_DATA=real` 的 1 条按设计 skip），vitest 约 **18m21s**，相对 `timeout-minutes: 60` 余量约 3.2×；隔离库 / Redis 前缀与 teardown 均正常收口。**GitHub-hosted nightly 尚未真实触发**，首次夜间时长 / artifact 待观测。PR 仍只跑 `test:security` 子集（见 [一推一测试](/content/testing/one-push-one-test)）。
- `test:security` 的固定清单仍在 `apps/server/package.json`；清单外置与机械对账是后续工作，新增关键 spec 时必须同步该脚本或在 PR 说明缺口。
- 覆盖率目标仅作方向性信号，不作为阻塞阈值；测试的价值在断言是否真的能拦住回归。

## 相关

[测试与夹具](/content/backend/testing) ｜ [测试总览](/content/testing/) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [三套端测试架构与边界](/content/testing/architecture) ｜ [如何新增 / 维护测试](/content/testing/how-to-add)
