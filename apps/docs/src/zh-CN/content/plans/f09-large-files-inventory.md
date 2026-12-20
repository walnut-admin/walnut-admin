---
docType: plan
owner: lead
---

# F-09 大文件清单：逐文件、`@Optional` 边界与拆分建议

> **状态（2026-12-19）**：**F-09 仍为「部分」**——Round3 只落 `@Optional` 边界登记 + drift 守卫；**5 个点名文件一个都没有拆**，Round4 也未做拆分。
> **本文**是 `architecture-todo.md` 的 F-09 条目所链接的 tracked 精简版；逐行证据（Top 20 全表、字节数、逐文件拆法）在 gitignored 的
> `verification-artifacts/2026-12-19-round3/reports/f09-file-list.md` 与 `f09-file-stats.tsv`（不随仓库发布，报告名仅作本地证据索引）。
> **快照口径**：行 / 字节为 `HEAD 4b3693d6`（2026-12-19）的 **UTF-8 物理行**计数（Node 读取）；**不是**当前行的实时值——Round4 又改过 auth / request 相关文件。
> Round3 旧读数（2452 / 1486 / 1214 / 847 / 553）是 PowerShell 5.1 默认编码的错数，**不要再引用**；引用行数请带「UTF-8 物理行」口径。
> **关联**：[架构待办](../monorepo/architecture-todo.md) · [台账 §13](./auth-module-audit-2026-12-15-ledger.md) · [最终收口计划 §11](./auth-permission-audit-final-closure-plan.md) · [Auth 路线图](../roadmap/auth.md)。

## 0. 先看结论

1. **F-09 是 P3「低 ROI 的可维护性债务」，不是安全问题**。Round3 仅实现「4 文件 / 12 依赖的 `@Optional` 登记 + drift 守卫」；那些大文件的实际拆分、去重、依赖收敛仍未做，不应写成已关闭。
2. **只盯原 5 个文件会漏一半**：在 152 文件的审计池（35,307 行 / 1,335,028 B）里，Top 20 共 19,577 行；原 5 件只占 6,838 行（34.9%）。当前行数最大的 5 件里还有 `login-intent.ticket.service.ts`（1,445）等未点名的大文件。
3. **`@Optional` 登记只覆盖 4 个 F-09 点名文件（12 处）**；auth + guards 实际有 26 文件 / 40 处 `@Optional`，**22 文件 / 28 处未登记**。多数缺失回退是收紧方向，但**没有机械守卫**；`failClosed: true` 只是评审标记，不是行为证明。
4. **最值得先拆 3 项（若另开结构批）**：`auth-policy.service.ts` → `sign.guard.ts` → `refresh.shared.service.ts`。`policy-center.service.ts` 最大但**不应先拆**（作为独立 2–4 人日专项）；`registry` 是声明式数据，不建议为行数拆。
5. **本轮（Round4 收口）不建议动源码**：F-09 只做登记与文档；不与安全修复 / 新 SDK 合批。若批准独立结构批，先 0.5–1 人日做「边界登记扩面 + client-policy 字段去重」，再按 3 个小 PR 拆前三项。

### 关键读数（`4b3693d6`，2026-12-19）

| 指标                             |                                                     读数 | 说明                                         |
| -------------------------------- | -------------------------------------------------------: | -------------------------------------------- |
| F-09 点名文件                    |                            5 文件 / 6,838 行 / 257,649 B | 全部仍在，未拆                               |
| Top 20（按行）                   |                          20 文件 / 19,577 行 / 736,674 B | 占审计池行数 55.5%                           |
| 宽口径审计池                     |                       152 文件 / 35,307 行 / 1,335,028 B | 151 生产 TS + 1 个 drift spec                |
| `@Optional` 已登记               | 4 文件 / 12 依赖（5 个 `failClosed:true`、7 个 `false`） | `optional-dependency-boundary.drift.spec.ts` |
| auth + guards `@Optional` 实际量 |                                          26 文件 / 40 处 | 扣已登记 → **22 文件 / 28 处未登记**         |
| F-09 守卫实测                    |                       2 files / 8 tests passed（Round3） | 边界 drift 4 + 179363 drift 4                |

## 1. F-09 点名 5 个文件（全部未拆）

路径相对仓库根；行 / 字节为 `4b3693d6` 的 UTF-8 物理口径。

| 文件（行 / 字节）                                                                                | 职责（为什么大）                                                                                                                                                                                   | 建议拆法                                                                                                                                                                                             | 风险 / 优先级                                                                                 |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `apps/server/libs/auth/src/modules/policy-center/policy-center.service.ts`（**2481 / 92,292**）  | effective 合并、修订 diff、family 写入 / CAS、mode observe/enforce + 到期、rollback、限时例外、simulate（约 603 行）、审计 / 校验；约 6 职责挤一个类；6 个 `@Optional`；直接 import system + cache | 先纯函数 / 校验 / diff / capabilities 映射 → 抽 `policy-center.simulation.service.ts` → 再拆 effective / projection / mutation / revision-rollback 协作者，`PolicyCenterService` 保留公开方法 facade | **中高**：10+ specs、事务 / after-commit / 投影锁；**专项 C，不先拆**（2–4 人日）             |
| `apps/server/libs/auth/src/modules/policy-center/policy-center.registry.ts`（**1509 / 57,839**） | 34 个策略族的 descriptor / schema / default / failClosed / owner / consumers；catalog hash / 校验 / env-only；client-policy 字段清单                                                               | 若拆按领域切片 `policy-center.families/*.ts`，必须保持数组顺序（`POLICY_CATALOG_HASH` 不变）；**不建议拆**                                                                                           | **低 ROI**：声明式数据，drift / registry 单测已覆盖；`179363` 与它是故意冻结的副本            |
| `apps/server/libs/auth/src/modules/admission/auth-policy.service.ts`（**1303 / 47,661**）        | admission mode、登录入口静态 / 策略闸、AT×会话身份一致性、六类义务（CAP / Sign / MFA / Device / Risk / StepUp）；`readPolicyMeta` / `resolveEntryPolicyStatus` 两条读取；2 个 `@Optional`          | `auth-policy.types.ts` + `auth-policy.policy-reader.ts` + `auth-policy.obligations.ts`，`AuthPolicyService` 留 facade；保留 `auth-policy.resolver.ts` 纯决策层                                       | **低–中**：已有 service / obligations / resolver 三套 spec；**B2-① 第一优先**（1.5–2.5 人日） |
| `apps/server/libs/auth/src/modules/client/client-policy.service.ts`（**916 / 35,091**）          | 60s 缓存、按 (realm, clientType) 读行、字段默认 / fail-closed 归一、安全 floor / realm floor、sources / version、启动诊断、失效 / 重连 / 跨实例事件；2 个旁路 `@Optional`                          | `client-policy.cache.ts` + `client-policy.resolve.ts` + `client-policy.floor.ts`，原 service facade；floor 不改行为                                                                                  | **中低**：纯读路径、单测多；**B2 次选 / B2-④**（0.75–1.5 人日）                               |
| `apps/server/libs/guards/src/guards/sign.guard.ts`（**629 / 24,766**）                           | browser 分支（cookie / RSA 握手 / AES / timestamp / nonce / ticket / 单双因子 HMAC）与 native 分支（v1 / legacy `X-Sign` / kid / channel / signKey）；日志摘要 / 时序安全比较；2 个 `@Optional`    | `sign.guard.native.ts` + `sign.guard.ticket.ts` + `sign.crypto.ts`（复用 native-sign 常量时间比较），guard 只留编排 / 日志；40112 / 40113 顺序不变                                                   | **中高（安全）**：有 `sign.guard.spec.ts` + 真实抓包；**B2-②**（0.5–1.5 人日）                |

## 2. Top 20（按 `4b3693d6` 的 UTF-8 物理行）

图例：★ = F-09 点名；邻 = 同链邻域；R3 = Round3 新引入 / 新改；DP = 数据面。

|   # | 文件                                                                            |   行 |   字节 | 归类 | 主要职责 / 一眼判断                                                                       |
| --: | ------------------------------------------------------------------------------- | ---: | -----: | :--: | ----------------------------------------------------------------------------------------- |
|   1 | `apps/server/libs/auth/src/modules/policy-center/policy-center.service.ts`      | 2481 | 92,292 |  ★   | 多职责最大单体；专项 C，不先拆                                                            |
|   2 | `apps/server/libs/auth/src/modules/policy-center/policy-center.registry.ts`     | 1509 | 57,839 |  ★   | 34 策略族定义 + 校验 / catalog hash；表数据为主，不拆                                     |
|   3 | `apps/server/libs/auth/src/modules/login-intent/login-intent.ticket.service.ts` | 1445 | 52,467 |  邻  | 9 段 Lua 状态机 + 映射；可先抽 scripts，非首批                                            |
|   4 | `apps/server/libs/auth/src/modules/admission/auth-policy.service.ts`            | 1303 | 47,661 |  ★   | 准入 / 身份一致性 / 六类义务；**首拆**                                                    |
|   5 | `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts`    | 1293 | 53,626 |  邻  | RT 读取 / 撤销 / 轮换 / 新登录策略；**第三优先**                                          |
|   6 | `tooling/scripts/src/db/data-planes/run.ts`                                     | 1253 | 51,259 |  DP  | 数据平面多子命令编排；不作为 F-09 批次                                                    |
|   7 | `apps/server/libs/auth/src/modules/login-intent/login-intent.qr.service.ts`     | 1128 | 40,982 |  邻  | QR 创建 / 扫描 / 确认 / 取消 / 兑换编排；后置                                             |
|   8 | `tooling/scripts/src/db/data-planes/schema.ts`                                  | 1083 | 43,144 |  DP  | PG schema snapshot / 归一 / 可加性 DDL；后置                                              |
|   9 | `packages/business/request/src/runtime.ts`                                      |  935 | 33,653 |  R3  | 请求 prepare / interpret / 重试状态机；新代码先稳定，后置                                 |
|  10 | `apps/server/libs/auth/src/modules/client/client-policy.service.ts`             |  916 | 35,091 |  ★   | 端策略缓存 / 行解析 / floor / 来源；B2 次选                                               |
|  11 | `apps/server/libs/auth/src/modules/login-intent/login-intent.device.service.ts` |  807 | 27,585 |  邻  | 桌面 device intent 编排；后置                                                             |
|  12 | `apps/server/libs/auth/src/modules/admission/auth-policy.resolver.ts`           |  716 | 25,531 |  邻  | 已抽出的纯决策层；保留，**不要再拆**                                                      |
|  13 | `tooling/scripts/src/db/data-planes/apply.ts`                                   |  696 | 26,464 |  DP  | 数据写入 / 备份 / restore；后置、风险高                                                   |
|  14 | `apps/server/libs/auth/src/modules/client/client-policy-admin.service.ts`       |  632 | 22,496 |  邻  | 端策略管理写路径；字段校验重复，先抽共享 schema                                           |
|  15 | `apps/server/libs/guards/src/guards/sign.guard.ts`                              |  629 | 24,766 |  ★   | browser + native 两套签名验证；**第二优先**                                               |
|  16 | `apps/server/libs/guards/src/guards/risk.sensitivity.ts`                        |  589 | 21,510 |  邻  | 风控降级敏感度路由表；单表单源，不拆                                                      |
|  17 | `apps/mobile-app/src/http/fetch-client.ts`                                      |  579 | 21,183 |  R3  | mobile fetch 请求 / 刷新 / 签名 / CAP；旧文件，Round3 仅 +1 行（Round4 已重写为薄组合根） |
|  18 | `apps/miniapp/src/http/axios-client.ts`                                         |  567 | 23,031 |  R3  | miniapp axios 请求 / 刷新 / 签名 / CAP；旧文件，Round3 仅 +6 行（Round4 旧拦截器保留）    |
|  19 | `tooling/scripts/src/db/data-planes/manifest.ts`                                |  510 | 20,380 |  DP  | demo bundle manifest / 校验 / 读取；后置                                                  |
|  20 | `packages/business/request/src/types.ts`                                        |  506 | 15,714 |  R3  | request 端口 / 类型契约；不单独拆                                                         |

> Top 20 共 19,577 行 / 736,674 B；其中 F-09 点名 5 件 6,838 行、邻域 7 件 6,610 行、Round3 4 件 2,587 行、数据面 4 件 3,542 行。
> Top 20 之外紧邻的重点：`data-planes/types.ts` 498、`rbac-authorization.provider.ts` 492、`cap.guard.ts` 427、`179363` 410、`code-policy.ts` 393、`refresh.repo.service.ts` 380、`login-intent.types.ts` 368、`device-key.service.ts` 359、`app-security.ts` 335、`data-planes/planner.ts` 331、旧 `response/interceptor.ts` 315。

## 3. `@Optional`：已登记 4 文件 / 12 处 vs 实际 26 文件 / 40 处

### 3.1 已登记（`optional-dependency-boundary.drift.spec.ts`，4 文件 / 12 依赖）

| 文件（均相对 `apps/server/`）                                  | 依赖                  | 缺失时行为（登记摘要）                                                              |     `failClosed`     |
| -------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------- | :------------------: |
| `libs/auth/src/modules/admission/auth-policy.service.ts`       | `configService`       | admission mode 读不到 → `'observe'`（K2 硬默认）                                    |        false         |
| 同上                                                           | `clientPolicyService` | 读策略 meta 为 null → 入口 `{status:false, readFailed:true}` 拒绝；义务 fail-closed |         true         |
| `libs/auth/src/modules/client/client-policy.service.ts`        | `authMetrics`         | 不记指标（旁路）                                                                    |        false         |
| 同上                                                           | `eventBus`            | 不发布策略变更事件（旁路）                                                          |        false         |
| `libs/auth/src/modules/policy-center/policy-center.service.ts` | `configService`       | OTP 配置判未配置 / admission mode 默认值兜底                                        |         true         |
| 同上                                                           | `cacheAuthzService`   | 写成功后不失效授权快照（旁路；实时版本校验仍在）                                    |        false         |
| 同上                                                           | `dataScopeService`    | 不 bump 数据范围 epoch（旁路）                                                      |        false         |
| 同上                                                           | `roleRepoService`     | `defaultRole` **仅做 safe-role 检查**，角色存在性 / 启用完整校验跳过                | true（语义提醒见下） |
| 同上                                                           | `runtimeCache`        | 不读写运行期缓存（回源 DB）                                                         |        false         |
| 同上                                                           | `eventBus`            | 不发布策略变更事件（旁路）                                                          |        false         |
| `libs/guards/src/guards/sign.guard.ts`                         | `authPolicyService`   | 按最严 fallback：`requireSign` 非 SignFree / Postman；读失败不跳过                  |         true         |
| 同上                                                           | `miniAppSignService`  | native signKey 缺失 → 40112 fail-closed                                             |         true         |

**标记统计**：5 个 `true`、7 个 `false`。**`failClosed: true` 不是行为证明**：`policy-center.roleRepoService` 缺失时随机 UUID 也能通过 safe-role 检查，不会校验角色是否存在 / 启用；要么缺失直接拒绝写入，要么改标 `degraded`。`auth-policy.configService` 缺失 → `observe` 是明确登记的非 fail-closed 入口。

### 3.2 未登记：auth + guards 22 文件 / 28 处

> 按生产源码 `@Optional()` 计数（排除测试）：auth 17 文件 27 处 + guards 9 文件 13 处 = 26 / 40；扣已登记 4 / 12 → **22 / 28 未登记**。全 server 范围 49 文件 / 72 处（其余 32 处在 cache / app-domain / system / identity / observability / app 层，不属本边界登记范围）。

| 文件（`apps/server/libs/...`）                                    | 未登记依赖                                                    | 缺失时行为 / 风险                                                                                                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth/src/modules/refresh/shared/refresh.shared.service.ts`       | `authMetrics`、`policyRuntime`                                | metrics 旁路；**policyRuntime 缺失回落 `getReuseGraceSeconds()` 旧配置**，与 Policy Center 生效值可能不同 → 行为漂移（中）                          |
| `auth/src/modules/client/client-policy-admin.service.ts`          | `policyCenterRepo`                                            | revision 历史不落但审计仍发；生产缺装配是审计缺口（中）                                                                                             |
| `auth/src/modules/client/client-policy.audit.service.ts`          | `policyRuntime`                                               | cleanup 配置回落代码默认；低                                                                                                                        |
| `auth/src/modules/jwt/jwt-access.strategy.ts`                     | `authMetrics`                                                 | metrics 旁路；低                                                                                                                                    |
| `auth/src/modules/login-intent/login-intent.metrics.ts`           | `metrics`                                                     | 不记指标；低                                                                                                                                        |
| `auth/src/modules/password-strength/password-strength.service.ts` | `configService`                                               | 未配置远程泄露检测 → 本地强度逻辑；低、非 F-09                                                                                                      |
| `auth/src/modules/policy-center/policy-center.observation.ts`     | `policyRuntime`                                               | 阈值回落 `AUTH_OBSERVATION_THRESHOLD_DEFAULTS`；低                                                                                                  |
| `auth/src/modules/policy-center/policy-center-runtime.service.ts` | `metrics`、`runtimeCache`                                     | metrics 旁路；cache 默认 new 一个（语义仍正确）；低                                                                                                 |
| `auth/src/modules/policy-center/policy-center-runtime.cache.ts`   | `eventBus`                                                    | 无跨实例重连清空；2s TTL 兜底；低                                                                                                                   |
| `auth/src/modules/refresh/repo/refresh.legacy.report.service.ts`  | `policyRuntime`                                               | 清理 / 报告配置回落默认；低                                                                                                                         |
| `auth/src/modules/refresh/repo/refresh.pg.purge.service.ts`       | `policyRuntime`                                               | 过期清理配置回落默认；低                                                                                                                            |
| `auth/src/modules/session/session-orphan.purge.service.ts`        | `policyRuntime`                                               | 清理配置回落默认；低                                                                                                                                |
| `auth/src/modules/session/session.service.ts`                     | `eventEmitter`、`eventBus`                                    | 无 bus 回落本地 emitter；跨实例事件缺失；低–中                                                                                                      |
| `auth/src/modules/wechat/wechat-api.service.ts`                   | `logger`                                                      | 默认 Nest Logger；低                                                                                                                                |
| `guards/src/guards/cap.guard.ts`                                  | `authPolicyService`、`capService`、`authRefreshSharedService` | 缺失 policy → require CAP（含已核实 native / Postman）；缺失 capService → verify false；缺失 refresh → `verifiedNative=false`；方向收紧但未登记；中 |
| `guards/src/guards/device.guard.ts`                               | `authPolicyService`                                           | 缺失 → `requireDevice=true`（最严）；低–中                                                                                                          |
| `guards/src/guards/mfa.guard.ts`                                  | `authPolicyService`、`authorizationProvider`                  | 缺 policy → 全部 realm 要求 MFA、visitor 不豁免；缺 authz → memo null 不豁免；低–中                                                                 |
| `guards/src/guards/risk.guard.ts`                                 | `authPolicyService`                                           | 缺失 → 旧分级：无 device 且 fail-close 端点 40667，非敏感 fail-open + 留痕；中                                                                      |
| `guards/src/guards/authorization.guard.ts`                        | `authorizationProvider`                                       | 缺 provider → `isVisitorOnly=false`（跳过 visitor-only 提前检查）；中                                                                               |
| `guards/src/guards/roles.guard.ts`                                | `authorizationProvider`                                       | memo null → 40106（fail-closed）；低                                                                                                                |
| `guards/src/guards/visitor.guard.ts`                              | `authorizationProvider`                                       | 缺 provider 回落 **AT 快照**（不是 effective 集合，与 fail-closed 注不同）；中                                                                      |
| `guards/src/guards/realm.guard.ts`                                | `authMetrics`                                                 | metrics 旁路；低                                                                                                                                    |

**邻域未登记**：`libs/app-domain/src/setting/repo/setting.repo.service.ts` 的 `@Optional() policyCenterService`（缺失时迁移键显式 40099，但这条反向依赖没有登记）；`apps/api/src/modules/auth/auth-request-origin.guard.ts` 的 `@Optional() authRefreshSharedService`（缺失 → `verifiedNative=false`，更严但未登记）。

### 3.3 三个薄弱点与收敛方案

1. **硬编码 4 个文件**：`BOUNDARIES` 写死路径；给 `cap.guard` / `device.guard` / `mfa.guard` 或新文件加 `@Optional`，CI 不会红。
2. **只查文本不验行为**：`missingBehavior` 是自由文本，`failClosed` 是人工布尔 + 关键词正则；没有「依赖 undefined 时调用」的测试。
3. **安全决策 / 一致性 / 观测混用同一 `@Optional`**：metrics / eventBus 与 guard 共用机制，二元 `failClosed` 掩盖 `reject` / `tighten` / `degrade` / `noop` 差别。

**收敛步骤**：S1 扩登记（22 文件 / 28 处全纳，或「自动发现 + 显式 allowlist」；0.5–1 人日）→ S2 行为化测试（每项依赖 undefined 调用；`missingMode: reject|tighten|degrade|noop`；1–1.5 人日）→ S3 安全必需端口改 required（1–2 人日；不与拆文件同 PR）→ S4 窄端口去 auth↔system 直接依赖（1–2 人日）。

## 4. 最值得先拆的 3 项（若另开结构批）

| 排序 | 对象                                | 收益 / 风险 / 估时                 | 拆法要点                                                                                                                  |
| ---: | ----------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
|    1 | `auth-policy.service.ts`（1303）    | 高收益 / 低–中风险 / 1.5–2.5 人日  | 先抽 types + policy-reader + obligations，service 留 facade；已有 resolver 纯层与三套 spec，回归网最强                    |
|    2 | `sign.guard.ts`（629）              | 中高收益 / 中高风险 / 0.5–1.5 人日 | 拆 native / ticket / crypto，迁移 40112 / 40113 时保持检查顺序，目标纯搬迁                                                |
|    3 | `refresh.shared.service.ts`（1293） | 高收益 / 中高风险 / 2–3 人日       | 抽 token store + 可选 login policy，coordinator 保留事务 / advisory lock / after-commit 时点；先补 characterization tests |

**同批不要做**：`policy-center.service.ts` 一步拆 6 文件（单独立项 C，2–4 人日）；`registry` 切片 / 与 `179363` 去重（历史迁移必须冻结，drift 是正确解法）；`data-planes` 拆分；`login-intent` Lua 重写；当前拆 `request/runtime.ts`（Round4 刚三端接入、需先稳定）；直接删 admin 旧拦截器（legacy A/B 未跑）；未裁决前统一 40122（已裁决，但旧窗口保留）；为行数拆 `risk.sensitivity.ts` / `request/types.ts` / `auth-policy.resolver.ts`。

## 5. 不做 / 风险 / 证据

- **本轮（Round4）不做**：任何源码拆分 / 端口改 required / 去重；仅把 F-09 的唯一现行状态登记进 `architecture-todo.md` 与台账 §13。
- **风险**：拆安全敏感文件（sign / refresh / auth-policy）若与行为改动同批，无法判断回归来自搬迁还是语义；必须「纯搬迁 + re-export」小 PR + 目标单测 + 真实签名 / 登录回归。`@Optional` 缺失行为多数无测试；`roleRepoService` 的 `failClosed:true` 存在语义高估。
- **证据（gitignored）**：`verification-artifacts/2026-12-19-round3/reports/f09-file-list.md`（全文）、`f09-file-stats.tsv`（逐文件 stats）、`final-round4-summary.md`（本轮状态）；drift 单测位于 `apps/server/apps/api/test/architecture/optional-dependency-boundary.drift.spec.ts`（4 用例）。
- **复算口径**：行数用 Node `fs.readFileSync(...,'utf8')` 的 `\n` + 末尾补 1；**不要**用 PowerShell 5.1 默认 `Get-Content`（得到旧错数）。
- **限制**：只读结构审计，不是运行时回归；Top 20 是行数容量排序，不是风险排序；Round4 后的实时行数可能已变，引用时以本文快照口径为准。
