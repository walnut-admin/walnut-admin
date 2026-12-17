# Auth 权限模块全量审计与夜间加固实施报告（2026-12-15）

> **状态**：实施、复审、真实环境验证与留痕完成（历史批次已提交到本分支 `95719150..d05fafc2`，工作区干净、未 push；所有者已确认 D-01..D-13 / O-01..O-10，后续实现、清理与文档已提交本地分支；2026-12-17 收口后共 26 个本地提交 `eb8ee611..b34d55f5`，未 push；2026-12-17 独立多轮复审与修复波次已在本地工作区完成、未提交，见 §11；见决策记录与追记）· 快照时间 2026-12-16 凌晨收口（+08:00）；执行跨 2026-12-15 夜间至 2026-12-16 凌晨。
>
> **2026-12-16 最终实现追记**：本报告记录的 2026-12-15 审计范围截至 `d05fafc2`；后续 Round 2 本地提交
> （`5bb3cba5..65936b1d`）、2026-12-16 决策对应的 P0–P3 / CAP / P2 客户端实现（`55c65056..cef6ef77`）
> 以及最终清理与文档同步均已提交本地分支（未 push；实现批次 `55c65056..cef6ef77` 其后含清理与文档
> 提交，详见 git log；2026-12-17 收口后共 26 个本地提交 `eb8ee611..b34d55f5`，未 push），见
> [决策 O-11](../plans/auth-module-audit-2026-12-15-decisions.md#o-11)、
> [realm 计划 §12](../plans/auth-realm-capability-unification-plan.md) 与
> [夜间任务留痕](../plans/overnight-worklog.md) 最终节。最终清理移除了 `LoginChannel.APP_PASSWORD`
> （历史审计 `password` 值保留）、`MePermissions` / 偏好与 OPAQUE 改密权限点并清理 seed 授权、CI
> app-password e2e step，并修正 `AuthCapabilitiesController` 精确 `/auth/capabilities` 前缀。报告中
> `app-password` 模块 / 路由 / 专属 e2e suite 的引用属于历史审计证据，均已在 P2 硬切中移除；旧身份行
> 仅作惰性残留（宽限期后清理为运营动作，尚未执行）。
>
> **2026-12-16 最终新波次追记（已随 2026-12-17 收口 26 个本地提交提交，未 push；运行期 / 配置 / 测试波次见 §9 / O-13）**：miniapp WXWebAssembly 全量上线（`cap-wx` +
> `opaqueClient:true`、密码 UI、统一端点接受 miniapp、迁移 179360、CAP 等价例外 / 2027 门禁移除、
> 例外登记表为空、auth-request-origin 原生载体豁免；DevTools 闭环通过，iOS / Android 真机待人工）；
> 严格 `opaque-v1`（仅 `opaque-v1` 可读，旧格式识别分支删除，历史迁移 / 审计保留）；Policy Center v1 后端 + Admin UI
> 后端 + `app_setting` 迁移 179361（三表、目录 / effective / revision / diff / simulate / mode /
> rollback、admin API + 权限 seed、16 键迁移、HKDF 代码不变量、通用 setting 禁写 + 缓存投影；
> observe 决策分支当时仍 enforce-only（后由 §9 运行期波次交付 preview 五族 observe/enforce 语义）；Admin UI `/system/policy-center` 已于同日后续落地）；env / config 治理 Phase 0（单一
> `env-registry`、旧开关与 `AUTH_CLIENT_*` / TTL / reuse grace / device trust env 移除、cleanup 保留
> 内部过渡 env）。详见 [决策 O-12](../plans/auth-module-audit-2026-12-15-decisions.md#o-12)、
> [realm 计划 §12.4](../plans/auth-realm-capability-unification-plan.md#implementation-status)、
> [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md)、
> [env 治理计划](../plans/backend-env-config-governance-plan.md) 与 [夜间任务留痕](../plans/overnight-worklog.md)
> 新波次节。
> **2026-12-17 最终收口追记**：`AU-01..AU-33` 全部关闭（架构收敛 / TOTP / app realm / 多实例前置 / 桌面 D4b /
> 测试与 docs 对账）；最终自动化验证（定向分批）与三端最终闭环（修复前基线）已完成（Web / Desktop 最新 0.2.8 安装态 / Miniapp DevTools，
> 证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`），外部发布运维与人工门禁单列未执行；详见 §10、
> [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)、
> [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md) 与 [决策 O-14..O-26](../plans/auth-module-audit-2026-12-15-decisions.md)。
> 前文 §9 中「未做 NSIS / 浏览器 / 人工三端闭环」的历史边界已由本次记录覆盖为「已执行三端最终取证；人工 OS /
> 真机 / 生产门禁仍未执行」，不追改前文历史事实。
> **基线**：分支 `feat/auth-module-audit`，起点 `95719150`（`main` 合并提交）；历史批次已提交到本分支（`95719150..d05fafc2`），后续实现、清理与文档已提交本地分支，未 push（提交批次见 §2.3）。
> **定位**：本轮四路只读审计、Round 1 / Round 2 实施、独立 Review 修复与并发竞态修复的批次记录、finding 处置、关键设计变更、文件规模与门禁读数；不复制 [总计划](../plans/auth-module-audit-plan.md)、[遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md)、[决策记录](../plans/auth-module-audit-2026-12-15-decisions.md) 与 [评审快照](../review/backend/auth-module-audit-2026-12-15.md) 的正文。
> **读者**：次日复核的仓库所有者、独立评审者、后续 Auth 维护者。
> **证据口径**：文中的文件数、用例数与门禁输出均为 2026-12-15/16 工作区快照；数字会随代码变化，判据与命令为准。本文不记录任何 secret、token、cookie、OTP 或身份标识原文。
> **行业对照**：[Auth 权限模块架构与加固行业调研（2026-12-15）](../industry-research/auth-module-architecture-research-2026-12-15.md) · 过程留痕：[夜间任务留痕](../plans/overnight-worklog.md) 的 `2026-12-15` 节。

## 1. 范围与基线

### 1.1 审计与执行范围

四路只读审计输入与本轮批次归属见 [总计划](../plans/auth-module-audit-plan.md) §1；本轮覆盖：

- **服务端认证内核**：`apps/server/libs/auth/src/modules/**`（OTP / OPAQUE / app-password / password / refresh / session / signout / shared / MFA / OAuth / Google / WeChat / admission）、`apps/server/libs/guards/src/guards/**`、认证上下文、JWT / 会话 / 风险标识与配置闸。
- **服务端授权与系统域**：`apps/server/libs/guards/src/authorization/**`、`apps/server/libs/system/src/**`（data-scope / role / menu / realm-write / logs）、`apps/server/db/seed/**`、seed 校验与权限契约。
- **OAuth / Google 事务**：`apps/server/libs/auth/src/modules/oauth/**`、`apps/server/libs/auth/src/modules/google/**` 与回调、身份绑定、会话签发、补偿。
- **客户端与测试文档**：`apps/admin`、`apps/miniapp`、`apps/server` 测试资产、`packages/platform-any/contract`、`tooling/scripts/src/ci/check-seed.ts` 与文档站留痕。

明确未在本轮做完整实现的产品/能力项（如小程序真机、桌面深链产品决策、mobile-app 密码 tab、WebAuthn 解绑等）登记在 [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md)，不静默遗漏。

### 1.2 基线与安全边界

- **代码基线**：`95719150`（`main` 合并提交）；历史批次已提交到本分支（`95719150..d05fafc2`），后续 Round 2 / 实现 / 清理 / 文档提交见 §2.3 与 git log；工作区干净，**未 push**，后续按所有者复核与推送流程处理。
- **真实链路边界**：静态审计 + 隔离测试 PostgreSQL / Redis + 真实 NestJS 子进程 + 真实 HTTP（`apps/server/apps/api/test/server-e2e/**`）与真实 API/集成长链路；仅第三方短信 / 邮件 / OAuth 供应商 HTTP 边界在测试中替换，认证与落库/Redis/审计链保持真实。
- **未做 / 未触碰**：未做生产部署；未使用真实微信 / OAuth 供应商凭证；未对在用 `env-local` 执行 `setup-env`；未 FLUSH 开发 Redis DB0、未触碰开发库；测试库与 Redis 按轮隔离清理。
- **文档基线**：本轮新增/更新文档均登记 sidebar 与对应 index；既有历史评审快照与冻结调研语料不改写。

## 2. 批次总览与结果

### 2.1 批次状态表

| 轮次     | 批次                          | 范围                                                                                                                   | 状态                                                              | 主要证据                                                                                                        |
| -------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Round 1  | R1-A · 服务端认证内核         | `BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17` + duplicate provider | 已完成（已提交本分支）                                            | server unit / security / server-e2e / 真实场景读数见 §6；新增与修改 spec 见 §7                                  |
| Round 1  | R1-B · 服务端授权与系统域     | `BE-04` / `BE-09` / `BE-15` / `BE-01`                                                                                  | 已完成（已提交本分支）                                            | `role-mode-matrix` / `realm-write` / `data-scope` 单测与真实 HTTP spec                                          |
| Round 1  | R1-C · OAuth/Google 事务      | `BE-08` / `BE-18`                                                                                                      | 已完成（已提交本分支）                                            | `oauth-login-transaction.ts` / `oauth-callback.api-spec.ts` / `google-account-reuse.api-spec.ts`                |
| Round 1  | R1-D · admin 客户端           | `CL-04` / `CL-05` / `CL-06` / `CL-14` + `MfaVerified` cleanup                                                          | 已完成（已提交本分支）                                            | admin 单测 / types / build；动态路由、重试、访客门禁与白名单 spec                                               |
| Round 1  | R1-E · 小程序客户端           | `CL-07` / `CL-08`                                                                                                      | 已完成（已提交本分支）                                            | `apps/miniapp/src/api/permissions.ts`、`navigation/page-access.ts`、runtime 与单测                              |
| Round 2  | R2-A · seed 权限对账          | `BE-03`                                                                                                                | 已完成（已提交本分支）                                            | `seed-permission-parity.drift.spec.ts`；`lint:seed` / `contract:permissions` / seed 重放读数                    |
| Round 2  | R2-B · admin 策略/会话/MFA UI | `CL-01` / `CL-02` / `CL-03` / `CL-11`                                                                                  | 已完成（已提交本分支）                                            | `views/system/auth-policy/**`、`views/me/tabs/security/tab3/session.vue`、MFA actions、roleMode switch          |
| Round 2  | R2-C · 边界与真实场景测试     | `TS-01` / `TS-03` / `TS-04` + 真实 HTTP 矩阵                                                                           | 已完成（已提交本分支）                                            | 4 个边界 API spec 接入 `test:security`；`auth-permission-real-scenario.server-e2e.spec.ts` 23/23 两轮           |
| Round 2  | R2-D · 文档过期清理           | docs debt                                                                                                              | 已完成（D2 清理 + 最终文档补丁）                                  | 旧活文档按最终代码清理；本报告、ledger、decisions、review、worklog 与 sidebar/index 登记；最终 docs 门禁见 §6.3 |
| Round 2  | R2-E · 独立复审与收口         | 全部批次                                                                                                               | 已完成（复审修复 + 最终门禁/真实环境复核；已提交本分支、未 push） | [评审快照](../review/backend/auth-module-audit-2026-12-15.md)；REV-* 处置见 §4.4；最终读数见 §6                 |
| Review   | Review-fix 批次               | `REV-SEC` / `REV-ARCH` / `REV-CLIENT` / `REV-TEST`                                                                     | 已修复项完成；架构类延后项入 ledger                               | 见 §4.4 与 [ledger](../plans/auth-module-audit-2026-12-15-ledger.md)                                            |
| Concur.  | 并发竞态修复                  | revoke-all / 按 sid 踢 / refresh 并发                                                                                  | 已完成（已提交本分支）                                            | `lockUserSessionScope` 用户级事务 advisory 锁；`auth.expiry-and-races.api-spec.ts` 3 轮并发通过                 |
| Docs     | D1 / D2 / 最终文档            | implementation / ledger / decisions / review / plan / worklog / index / sidebar；旧活文档清理                          | 已完成（已提交本分支）                                            | 本文与 §7 证据路径；D2 清理清单见 worklog `2026-12-15` 节                                                       |
| Real-env | 真实环境验证                  | 隔离 PG/Redis + 本机构建 server/admin 浏览器 + 小程序 DevTools                                                         | 已完成（2026-12-16 凌晨）                                         | 见 §6.4；截图 `/tmp/auth-ui-verify/`                                                                            |

### 2.2 执行摘要

- **Round 1 把 P0/P1 根因收口在服务端与两端客户端**：OTP 注册域与滥用统一、身份状态/验证不变量、Refresh 会话匹配与三态错误、登录策略校验与驱逐、WeChat 解绑/换绑全端撤销、OAuth/Google 事务边界与补偿、授权有效角色与目标保护、realm 写入门禁、seed 权限与 AuthPolicy 菜单、admin/miniapp 凭据与错误分流均已落地。
- **Round 2 补齐运营与验证闭环**：admin 策略 UI / 会话 UI / MFA 管理 / roleMode 切换，seed 权限对账，4 个边界 API spec 接入 `test:security`，真实子进程 + 真实 HTTP + 隔离 PG/Redis 的 23 项真实场景矩阵连续两次通过。
- **独立复审后追加一轮修复**：入口策略读取失败改为 fail-closed、Refresh Redis 错误三态不撤销 RT、目标保护改按绑定角色、40113 重新签发 signKey、菜单缓存失效与窄更新列、OTP 注册谓词集中、Google 风险标识一致、会话清理单一 owner、contract 上的 visitor 常量与路由、共享测试夹具与小程序刷新节流/失败保留等。
- **并发竞态收口**：用户级事务 advisory 锁 `lockUserSessionScope` 串行化 refresh 与 revoke-all / 按 sid 踢 / signout 写链，锁序固定为「advisory 用户锁 → RT 行锁」，3 轮并发测试通过。
- **未收口但已登记**：架构类延后项（事务 helper 集中、OAuth orchestrator 去重、有效角色 loader、真实场景夹具拆分）与产品/端侧能力项（小程序安全存储、桌面深链决策、mobile-app 密码 tab、Q-App、D4b、R3-B3/B4、B5 等）均进入 [ledger](../plans/auth-module-audit-2026-12-15-ledger.md)，各带 owner、原因与触发条件。
- **真实环境验证（2026-12-16 凌晨）**：在隔离 PG（`walnut_admin_overnight_ui_*`）+ Redis DB14 上跑通构建后的 server + admin dev（Playwright chromium 经 OPAQUE + 真实 TOTP MFA 登录）与 visitor 只读路径；小程序 `test:weapp` 10/10（含 8 个真实 DevTools automator 测试）通过。发现并修复 monitor 心跳幽灵行 40000、3 组缺失 seed 文案与 `profileFieldNotEditable` 生成类型缺失（见 §3.7、§6.4、决策 D-13）；启动期 settings-cache null 告警登记 AU-25。
- **历史批次已提交到本分支（`95719150..d05fafc2`），后续实现、清理与文档已分多批提交本地分支（未 push；实现批次 `55c65056..cef6ef77`，详见 git log）**；`prepush` 与 `openapi:check` 等最终门禁由 **次日 Owner 复核后**的推送/合并流程执行；全量 `test:integration` 已在收口前跑绿（§6.3），文档门禁已由最终文档补丁复跑（§6.3）。

### 2.3 提交批次（2026-12-16）

> 按依赖顺序拆分提交到 `feat/auth-module-audit` 分支：起点 `95719150`、终点 `d05fafc2`；提交时间 2026-12-16 09:33–10:05（+08:00）。工作区干净，**未 push**；后续实现、清理与文档提交见追记与 git log。

| 区域                                             | 提交（旧 → 新）                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 契约 / seed / 入口策略                           | `5e21fd4a` feat(contract) · `0ec7cf17` refactor(server) · `4385b7e7` feat(server) · `0c40a880` feat(tooling) · `ba522ebb` fix(server) |
| OTP / 身份 / 微信 / 自助资料 / OAuth             | `d1d4a183` · `0dd8d5b0` · `c61c1da4` · `8436059c` · `f6216e72` · `be484870`                                                           |
| 授权 / 端策略 / 会话刷新 / 补偿 / 风控 / monitor | `bc61e202` · `0160c8c1` · `61f718be` · `adac9d64` · `a9054141` · `d22b6158`                                                           |
| 服务端测试 / 生成物                              | `43bbd7cd` · `de95e48a` · `8f849222` · `17e6a145`（`auth:manifest` 重生成）                                                           |
| admin（6 个）                                    | `11bc1ae2` · `5067e9f5` · `69020546` · `f8bd5008` · `e0ee9b90` · `da024e4c`                                                           |
| miniapp（3 个）                                  | `6e6bd39a` · `ee8f70bf` · `a2e08d64`                                                                                                  |
| 文档（4 个）                                     | `9c3c39d6` · `a6f7d5b4` · `2c303b3c` · `d05fafc2`                                                                                     |

> 注：`17e6a145` 之后至 `d05fafc2` 无 controller/DTO 改动，`auth:manifest` 无需重跑（AU-21）；`5e21fd4a` 同步修正 `packages/platform-any/contract/src/token.ts` 注释（AU-10）。

## 3. 关键设计变更

### 3.1 认证内核与身份 / 会话

1. **OTP 注册域由可信载体决定（BE-02）**：注册目标 realm 不再信任请求自报的 `clientType` / body / query；按可信请求头优先级解析，native 恒为 app；`admin` realm 自助注册需显式 `adminSignup` 且受端策略约束。seed 的 `app.auth.email` / `app.auth.phone` 均显式写入 `adminSignup: 0`，并由 `check-seed` 机械校验；`OtpSettingService` 重复 provider 已删除。
2. **身份状态 / 验证不变量统一（BE-06）**：OTP、app-password、OPAQUE password、password reset、WeChat 登录统一按 `status=true` 与必要的 `verified=true` 判定；禁用/未验证身份不签发会话，reset 路径静默不发码并在 finish 复核。
3. **WeChat 解绑 / 换绑走账号安全撤销（BE-05）**：统一经 `AuthSignoutService.doSignout(security-policy)` 完成 RT 撤销、`authzVersion` bump、提交后清会话/权限/MFA 缓存；换绑通过 `preserveSessionIds` 保留同事务新签发会话，事务回滚时不提前删除旧会话。
4. **Refresh 会话匹配与三态错误（BE-10 / REV-SEC-02 / REV-ARCH-02）**：refresh 在预检与事务锁内两次核对 Redis 会话记录存在且 `realm/clientType` 与 RT 行一致；`missing` 撤销现役 RT 并 40101，`mismatch` 40121，`error`（Redis 读取失败）40101 且不撤销 RT / 不删会话 / 不轮换。
5. **登录新策略（BE-11）**：`applyNewLoginPolicy` 先做完所有拒绝判定再执行副作用；`allow` 驱逐时排除本设备将被替换的旧行，按创建时间取最旧行，`maxSessions < 1` 在副作用前拒绝。
6. **密码重置规范化（BE-12）**：重置流程统一标识规范化、别名与 legacy 行查找；死方法 `verifySessionKey` 删除（BE-13）。
7. **风险标识与失败登录键（BE-16 / BE-17）**：新增共享 `extractWalnutAdminRiskIdentifier`（含 Google `google:<sub>`，不落原始 credential）供 RiskGuard 与失败登录日志共用；失败登录 Redis 信息键/锁键均改用 `digestLogIdentifier` 摘要。
8. **签发补偿（BE-18）**：OTP / WeChat / Google / OAuth 在 Redis 会话创建后若后续设备绑定或 signKey 签发失败，PG 事务回滚并对已写 Redis 会话做补偿删除。
9. **自助资料字段收敛（BE-07）**：`/system/user/me/profile` 入参移除 `userName`，全局 whitelist/forbidNonWhitelisted 直接 40099；OpenAPI 与 `api-types` 同步重生成，i18n 增加 `profileFieldNotEditable`。

### 3.2 授权、系统域与 seed

1. **生产 observe 闸（BE-01）**：`NODE_ENV=production` 下 `AUTH_ADMISSION_MODE` 为 `observe`（含未设置）启动失败；唯一显式豁免 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（临时观察/回滚窗口），并在运行时摘要 warn。
2. **有效角色 vs 绑定角色（BE-04 / REV-ARCH-01）**：操作者高角色判定走有效角色（`effectiveRoleMode` + `currentRole` + realm + status，与 RBAC/数据权限同口径）；目标保护只看绑定角色（realm + status，忽略 roleMode/currentRole），防止绑定 root/developer 的目标切到低权角色后被低权管理员修改。
3. **realm 写入门禁与菜单缓存（BE-09 / REV-SEC-04 / REV-ARCH-20）**：菜单/角色更新与删除接入 realm-write 守卫；菜单 create 也使派生权限缓存失效，update 仅在权限相关列（permission/status/show/realm）变化时失效并收窄更新列（真 PATCH，不写 NULL）。
4. **客户端策略（BE-15 / REV-ARCH-08）**：停用前的「最后一个 admin 端」判定按 `allowedRealms` 过滤候选端；`readFailed` 结果不写入 60s 缓存，避免一次瞬时 DB 失败固化为默认启用。
5. **入口策略 fail-closed（REV-SEC-01 / REV-ARCH-06）**：端策略读取失败（含解析器未装配）返回 `readFailed=true` 并以 `policy_read_failed` 拒绝；新增 `evaluateRealmEntry` 供 OTP 注册等单 realm 入口复用统一谓词。
6. **seed 最小权限矩阵（BE-03）**：`sys_menu` 重建为 187 行（含可见 AuthPolicy 菜单 `/system/auth-policy`、组件 `system/auth-policy/index`）；`sys_role_menu` 230 行，按 admin / developer / app-user 最小权限授予，visitor / root 不写显式 junction；`sys_locale` 2286 行（含新增 UI 文案，以及真实环境补录的 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google` zh/en 6 行）；`seed-permission-parity.drift.spec.ts` 对账 contract / controller 装饰器 / seed。

### 3.3 OAuth / Google 事务

- OAuth/Google strategy 改为纯策略（只负责 provider 交互与 profile/credential 规范化），登录落库与会话签发归属 service 层事务。
- 回调失败处理在事务回滚之外执行，避免「回滚事务后仍写审计/补偿」或「外部调用占用事务」；入口 realm 断言先于邮箱复用/补绑，避免跨域账号合并；Redis 会话在后续失败时做补偿。
- 新增 `oauth-login-transaction.ts` / `oauth-login.types.ts` 统一事务边界；`oauth-callback.api-spec.ts` 与 `google-account-reuse.api-spec.ts` 覆盖失败注入与补偿。

### 3.4 客户端

- **admin**：动态路由 teardown/rebuild、确定性匿名路由名；刷新重试上限与 40112/40113 分流；visitor 页面级只读门禁与 `useMenuTree` 收敛；白名单收紧 `_auth`；`MfaVerified` 遗留路径清理；策略 UI（列表/详情/编辑/启停、`reason` + `expectedVersion`、40003 冲突、显式/继承开关、权限与 visitor 门控）；会话 UI（列表、按 sid 踢出、revoke-all 保留当前）；MFA 管理入口与状态；roleMode 切换及 socket 重连；i18n 参数/兜底；编辑器状态重置。
- **miniapp**：登录后调用真实 `GET /auth/permissions`（按不可信输入逐字段收敛）；导航与页面权限统一使用 `@walnut/contract` matcher；隐藏 tab / 隐藏菜单页的页面级访问守卫与回落；登录 / 刷新 / 角色或 av 变化 / 登出触发会话事件并重拉投影；40122 作为能力拒绝保留 AT/RT/signKey 并抛明确错误；刷新节流、刷新失败保留会话、`isRoot` 判定、页面复核、原生 tabbar 同步与运行态收敛。

### 3.5 契约与工具

- `@walnut/contract` 上收 visitor 只读后缀白名单与判定函数（`WalnutAdminConstVisitorReadOnlyPermissionSuffixes` / `isWalnutAdminVisitorReadOnlyPermission`），路由常量新增 `USER_ME_SWITCH_ROLE_MODE`、`AUTH_POLICY_ITEM`、`AUTH_POLICY_STATUS`；contract 快照更新。
- `tooling/scripts/src/ci/check-seed.ts` 增加 `app.auth.email` / `app.auth.phone` 的 `adminSignup` 必须显式为 `0` 的校验。
- OpenAPI 与 `packages/generated/api-types/src/schema.d.ts` 随 `userName` 移除同步重生成；`apps/server/package.json` 的 `test:security` 清单接入新增 4 个边界 API spec（另有 oauth-callback）。

### 3.6 并发竞态修复

- 在 `authRefreshRepositoryService` 增加 `lockUserSessionScope(userId, em)`：活跃事务内获取 `pg_advisory_xact_lock(hashtextextended($1, 0))`，非事务/无 em 退化为 no-op。
- refresh 预检后、事务内轮换前、`revokeRTForUser`、`revokeRTForUserDevice`、`applyNewLoginPolicy`、session revoke-all / 按 sid 踢、signout security-policy、OTP/app-password 等会话写路径统一在用户级锁内执行；锁序恒为「advisory 用户锁 → `auth_refresh_token` 行锁」。
- 修复 revoke-all / 按 sid 踢与并发 refresh 之间可能漏撤新现役行的竞态；`auth.expiry-and-races.api-spec.ts` 的并发用例连续 3 轮通过。

### 3.7 真实环境验证发现与修复（2026-12-16 凌晨）

- **monitor 心跳幽灵行导致新浏览器首启 40000**：真实浏览器路径中，匿名 pre-device 心跳先插入 `app_monitor_user`（`device_id` 空白 + `visitorId`），随后真实设备心跳因 `uq_monitor_visitor` 唯一键冲突报 40000。修复在 `AppMonitorUserService.updateState` 与 `AppMonitorUserRepositoryService`：空白 `deviceId` 心跳直接 no-op 不写库；历史幽灵行按 `visitorId` 条件收养（仅 `device_id IS NULL OR btrim(device_id) = ''`）；跨设备 `visitorId` 不匹配仍 40099。新增 10 个单测（server unit 2917 → 2927），并重生成 `auth:manifest`。
- **seed 文案与生成类型补齐**：`sys_locale` 补 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google`（zh/en，2280 → 2286）；`apps/server/libs/types/src/i18n.generated.d.ts` 补 `auth.profileFieldNotEditable`，`contract:i18n` 通过。
- 决策记录见 [D-13](../plans/auth-module-audit-2026-12-15-decisions.md)；遗留的启动期 settings-cache null 告警登记 [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-25。

## 4. Finding 处置

> 编号沿用四路审计原始编号；「已修复」表示已完成并提交到本分支，且有对应测试/复用证据；「登记」表示进入 [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) 并带 owner/触发条件，不等于已实现。

### 4.1 服务端（`BE-01..BE-18` + duplicate provider）

| ID           | 处置   | 根因与修复摘要                                                                                                                                                                                 | 主要验证 / 证据                                                                                                                               |
| ------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| BE-01        | 已修复 | 生产允许 observe 是 fail-open 缺口；`assertAuthObserveAllowedInProd` 改为拒绝 observe/未设置，`AUTH_ALLOW_OBSERVE_IN_PROD=1` 为唯一显式豁免                                                    | `apps/server/libs/config/src/__tests__/auth-enforce.spec.ts`、`auth-runtime-summary.ts`                                                       |
| BE-02        | 已修复 | OTP 注册域信任自报 clientType；改由可信载体/端策略判定，admin 需显式 `adminSignup`（seed 默认 0 + `check-seed`），send/verify 共用滥用谓词与跨 realm 冷却/日预算；删除重复 `OtpSettingService` | `otp.service.ts`、`otp-abuse.service.ts`、`identity-status-and-signup.api-spec.ts`、`otp.app-realm.api-spec.ts`                               |
| BE-03        | 已修复 | seed 与 contract/controller 权限漂移；补齐最小权限矩阵、可见 AuthPolicy 菜单与 i18n，新增 parity drift spec；`lint:seed` 与 seed 重放通过                                                      | `seed-permission-parity.drift.spec.ts`、`apps/server/db/seed/**`、`tooling/scripts/src/ci/check-seed.ts`                                      |
| BE-04        | 已修复 | 操作者高角色判定未遵循有效 roleMode/currentRole；`DataScopeService` 统一有效角色解析，root 判定走 `isWalnutAdminRootActor`                                                                     | `data-scope.service.ts`、`effective-roles.ts`、`role-mode-matrix.api-spec.ts`、`data-scope.service.spec.ts`                                   |
| BE-05        | 已修复 | WeChat 解绑/换绑仅清 Redis 会话、RT/版本未走统一撤销；改走 signout security-policy（RT 撤销 + av bump + after-commit 清理），换绑以 `preserveSessionIds` 保留新会话、回滚不误删旧会话          | `signout.service.ts`、`wechat-auth.service.ts`、`wechat-login.api-spec.ts`                                                                    |
| BE-06        | 已修复 | 各登录通道对 identity `status/verified` 判定不一致；统一 `isLoginIdentityUsable` 判据覆盖 OTP / app-password / OPAQUE / password reset / WeChat                                                | `identity-status-and-signup.api-spec.ts`、`wechat-login.api-spec.ts`、`opaque.core.service.spec.ts`、旧 app-password 规格（已随 P2 硬切移除） |
| BE-07        | 已修复 | 自助资料允许改登录标识 `userName`；从 DTO 移除并触发 40099 兜底，同步 OpenAPI / api-types / i18n                                                                                               | `user.me.dto.ts`、`user-me.api-spec.ts`、`apps/server/openapi.json`、`packages/generated/api-types/src/schema.d.ts`                           |
| BE-08        | 已修复 | OAuth/Google 外部调用占用事务、失败遗留与身份合并顺序不安全；纯策略 + service 事务、回调失败在回滚外处理、入口 realm 断言先于邮箱复用/补绑、Redis 会话补偿                                     | `oauth-login-transaction.ts`、`google.service.ts`、`oauth-callback.api-spec.ts`、`google-account-reuse.api-spec.ts`                           |
| BE-09        | 已修复 | 菜单/角色写入未做 realm 守卫、权限缓存失效不完整；补 realm-write 守卫与写后失效，停用/删除菜单 mid-session 立即生效                                                                            | `realm-write.ts`、`menu.service.ts`、`role.service.ts`、`realm-write.api-spec.ts`、`role-mode-matrix.api-spec.ts`                             |
| BE-10        | 已修复 | refresh 未核对 Redis 会话与 RT 快照一致；预检 + 锁内二次核对，缺失撤销 RT、不匹配 40121、读错误 40101 无副作用                                                                                 | `refresh.shared.service.ts`、`refresh-rotation.api-spec.ts`、`auth.expiry-and-races.api-spec.ts`                                              |
| BE-11        | 已修复 | `applyNewLoginPolicy` 先执行副作用后校验、驱逐计数含被替换行；先拒绝后副作用、排除本设备旧行并按最早创建驱逐，`maxSessions<1` 直接拒绝                                                         | `refresh.shared.service.ts`、`auth-policy-live-session.api-spec.ts`、真实场景矩阵                                                             |
| BE-12        | 已修复 | 密码重置标识规范化/别名/legacy 查找路径不一致；统一规范化与查找，覆盖别名与遗留行                                                                                                              | `auth-password.service.ts`、`reauth-forgot-password.api-spec.ts`、`identity-status-and-signup.api-spec.ts`                                    |
| BE-13        | 已修复 | 死方法 `verifySessionKey` 留存；移除并清理相关引用/测试                                                                                                                                        | `shared.service.ts`、`shared.service.spec.ts`                                                                                                 |
| BE-14        | 登记   | 共享 Redis 限流/节流存储未集中（动态限流仍进程内）；多副本前需共享实现与原子语义                                                                                                               | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-06                                                                               |
| BE-15        | 已修复 | 停用端策略的「最后 admin 端」判定未按 realm 过滤、读失败被缓存 60s；按 `allowedRealms` 过滤候选、`readFailed` 不缓存                                                                           | `client-policy-admin.service.ts`、`client-policy.service.ts`、对应单测                                                                        |
| BE-16        | 已修复 | 风险标识提取散落且 Google credential 无稳定标识；统一 `extractWalnutAdminRiskIdentifier`（`google:<sub>`，不落 credential 原文）                                                               | `risk-identifier.ts`、`risk.guard.ts`、`risk.guard.identifier.spec.ts`、`log.auth.shared.service.ts`                                          |
| BE-17        | 已修复 | 失败登录 Redis 键含可还原标识原文；信息键与锁键改用 `digestLogIdentifier` 摘要                                                                                                                 | `failedLogin.service.ts`、`failedLogin.service.spec.ts`                                                                                       |
| BE-18        | 已修复 | Redis 会话创建后后续失败未补偿；OTP / WeChat / Google / OAuth 签发失败时删除已写会话（PG 回滚 + Redis 补偿）                                                                                   | `shared.service.ts`、`wechat-auth.service.ts`、`otp.service.ts`、`oauth-callback.api-spec.ts`                                                 |
| dup-provider | 已修复 | `OtpSettingService` 重复 provider 注册；删除重复实现并收敛模块装配                                                                                                                             | `otp.module.ts`、`otp.setting.service.ts`、`otp.setting.service.spec.ts`                                                                      |

### 4.2 客户端（`CL-01..CL-14` + `MfaVerified` cleanup）

| ID                  | 处置   | 根因与修复摘要                                                                                                                                                     | 主要验证 / 证据                                                                                                                   |
| ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| CL-01               | 已修复 | 策略运营无 UI；新增 `/system/auth-policy` 列表/详情/编辑/启停，支持 `reason` + `expectedVersion`、40003 冲突、显式/继承、权限与 visitor 门控；seed 可见菜单与 i18n | `apps/admin/src/views/system/auth-policy/**`、`locale-keys.test.ts`、`policy.test.ts`、seed parity                                |
| CL-02               | 已修复 | 会话管理无 UI；新增会话列表、按 sid 踢出、revoke-all `keepCurrent`；visitor-only 只读、legacy `sid=null` 不可按 sid 撤销                                           | `apps/admin/src/views/me/tabs/security/tab3/session.vue`、`session-model.ts`、对应单测                                            |
| CL-03               | 已修复 | MFA 运营入口/状态不全；补 TOTP/备用码/WebAuthn 既有能力的 UI 入口与状态，沿用 reauth 流程                                                                          | `views/me/tabs/security/tab2/index.vue`、`mfa-actions.ts`、`api/auth/mfa.ts`、对应单测                                            |
| CL-04               | 已修复 | 动态路由在登出/切换账号后残留；新增 teardown/rebuild 与确定性无名路由名，旧路径回落 404                                                                            | `router/utils/dynamic-routes.ts`、`before-each.ts`、`dynamic-routes.test.ts`、`before-each.test.ts`                               |
| CL-05               | 已修复 | 刷新/重试无上限或错误分流不清；重试封顶、40112/40113 分流且不无限重试，单飞重试                                                                                    | `utils/http/interceptors/response/authRetry.ts`、`authRetry.test.ts`、`interceptor.ts`                                            |
| CL-06               | 已修复 | visitor 菜单/`useMenuTree` 与只读语义不一致；页面级 visitor 门禁与菜单树收敛                                                                                       | `hooks/useVisitorReadonly.ts`、`components/Business/VisitorReadonlyNotice/**`、`views/system/role/useMenuTree.ts`、`menu-tree.ts` |
| CL-07               | 已修复 | 小程序导航仍用 fixture；接真实 `GET /auth/permissions`（不可信输入收敛）、contract matcher、隐藏页/隐藏 tab 页面守卫、登录/刷新/角色/av/登出会话事件重拉投影       | `apps/miniapp/src/api/permissions.ts`、`navigation/page-access.ts`、`permission-match.ts`、`session-events.ts`、runtime 与单测    |
| CL-08               | 已修复 | 小程序把 40122 当终态清会话；40122 改为能力拒绝，保留 AT/RT/signKey 并抛明确能力错误，对齐 mobile-app                                                              | `apps/miniapp/src/http/axios-client.ts`、`api/auth-token.ts`、`axios-client.test.ts`、runtime 测试                                |
| CL-09               | 已关闭 | 桌面端 QR 深链已实现（`qr/confirm#t=` 内存槽 / 去重 / bootstrap 排队 / 登录后接续确认）；证据见 §10 与 Round 2 提交 `6d9525b7` / `65936b1d`                        | `apps/desktop/src/main/deeplink.ts`、`apps/admin/src/utils/desktop/qr-deep-link.ts`                                               |
| CL-10               | 已关闭 | mobile-app 已接入统一 OPAQUE + 标准 CAP + app MFA / 身份自助 allowlist；证据见 §10 与 `apps/mobile-app/src/http/clientType.ts` / `views/login/login-flow.ts`       | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-15                                                                   |
| CL-11               | 已修复 | admin 缺 roleMode 切换与相关 socket/状态重连；补切换入口、store 更新与重连处理                                                                                     | `layout/default/TheHeader/src/switchRoleMode.vue`、`store/modules/user/role-switch.ts`、`role-switch.test.ts`                     |
| CL-12               | 已关闭 | 小程序凭据已改 AES-256-GCM 透明加密 + 独立密钥文件 + fail-closed（AU-12，Round 2 `4770ca32`）；残余风险已文档化                                                    | `apps/miniapp/src/utils/storage-crypto.ts`、`api/auth-token.ts`                                                                   |
| CL-13               | 已关闭 | 小程序 MFA 页「信任此设备」默认关（备用码强制不信任）、https 协议 URL + `pages/legal`、keepalive / 设备单飞 / 迟到签名不重放（AU-13，决策 O-15）                   | `apps/miniapp/src/pages/mfa/`、`pages/login/otp-login.ts`、`pages/legal/index.vue`、`composables/useKeepAlive.ts`                 |
| CL-14               | 已修复 | admin 路由白名单过宽；收紧 `_auth` 公开路由边界并补守卫/测试                                                                                                       | `router/utils/whitelist.ts`、`before-each.ts`、对应单测                                                                           |
| MfaVerified cleanup | 已修复 | 清理 `MfaVerified` 遗留路由/页面/跳转/i18n/测试引用，保留必要 MFA 验证语义                                                                                         | `views/error/MfaVerified/index.vue`、路由/拦截器引用清理、admin 单测/build 通过                                                   |

### 4.3 测试（`TS-01..TS-07`）

| ID    | 处置   | 说明                                                                                                                                                                                                                      | 证据                                                                                                   |
| ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| TS-01 | 已修复 | 边界场景缺少真实 HTTP 覆盖；新增 `role-mode-matrix`、`auth-policy-live-session`、`auth.expiry-and-races`、`identity-status-and-signup` 四个 API spec 并接入 `test:security`（同时接入 `oauth-callback`）                  | `apps/server/package.json` 的 `test:security`；`test:security` 24 文件 / 198 用例通过                  |
| TS-02 | 已关闭 | 初始测试观察项（原始明细不可追溯）；2026-12-17 按仅观察项登记，测试扩面 / 命名 drift 守卫 / 复审修复后最终 92 specs / 805 tests 收口后关闭，见 §10 / §11 与决策 O-22 / O-25 / O-27                                        | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-23                                        |
| TS-03 | 已修复 | 缺真实子进程 + 真实 HTTP + 隔离 PG/Redis 的多角色/多域/策略/数据权限/会话场景矩阵；新增 `auth-scenario-seed.ts` 与 `auth-permission-real-scenario.server-e2e.spec.ts`（23 用例），并修复 app_setting 缺失基线夹具生命周期 | `auth-permission-real-scenario.server-e2e.spec.ts` 23/23 连续两次通过；`helpers/auth-scenario-seed.ts` |
| TS-04 | 已修复 | 账号状态与错误码断言不精确；在 account-matrix / identity / real-scenario 用例中固定 40103/40104/40115/40121/40122 等精确码与无会话断言                                                                                    | `identity-status-and-signup.api-spec.ts`、`account-matrix.int-spec.ts`、真实场景矩阵                   |
| TS-05 | 已关闭 | 测试覆盖/工装观察项；2026-12-17 按仅观察项收口（测试扩面 + 命名 / 门禁复核），见 §10 与决策 O-22 / O-25                                                                                                                   | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-23                                        |
| TS-06 | 已关闭 | 测试覆盖/工装观察项；2026-12-17 按仅观察项收口（测试扩面 + 命名 / 门禁复核）                                                                                                                                              | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-23                                        |
| TS-07 | 已关闭 | 测试覆盖/工装观察项；2026-12-17 按仅观察项收口（测试扩面 + 命名 / 门禁复核）                                                                                                                                              | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-23                                        |

### 4.4 独立复审发现（`REV-SEC` / `REV-ARCH` / `REV-CLIENT` / `REV-TEST`）

| ID            | 级别 | 发现摘要                                                                           | 处置   | 证据 / 说明                                                                                             |
| ------------- | ---- | ---------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------- |
| REV-SEC-01    | P1   | 入口端策略读取失败被当作默认启用，存在 fail-open                                   | 已修复 | `AuthPolicyService` 增加 `policy_read_failed` 并 fail-closed；`evaluateRealmEntry` 复用统一判定         |
| REV-SEC-02    | P1   | Redis 读取失败与键缺失混淆，可能错误撤销现役 RT                                    | 已修复 | Refresh 状态三态/四态化（ok/missing/mismatch/error）；error → 40101 且不撤销、不删会话                  |
| REV-SEC-03    | P2   | 匿名动态路由名称不确定，teardown 后旧路径行为不稳定                                | 已修复 | 确定性无名路由名 + teardown 后旧路径 404；`dynamic-routes.test.ts`                                      |
| REV-SEC-04    | P1   | 菜单创建不失效权限缓存，更新失效范围过宽                                           | 已修复 | `menu.service.ts` create 全量失效；update 仅权限相关列失效；`menu.service.spec.ts` / `menu.api-spec.ts` |
| REV-ARCH-01   | P1   | 目标保护按有效角色判定，绑定 root/developer 的目标切低权角色后可被低权管理员修改   | 已修复 | 目标保护按绑定角色（realm + status，忽略 roleMode/currentRole）；操作者仍按有效角色                     |
| REV-ARCH-02   | P2   | 与 REV-SEC-02 同源：Redis 错误分支未区分读失败与键缺失                             | 已修复 | 同 REV-SEC-02；`refresh.reuse.spec.ts` 回归用例                                                         |
| REV-ARCH-03   | P2   | DB 事务 + `runAfterCommit` 辅助逻辑在多处手写，边界不统一                          | 延后   | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-01                                         |
| REV-ARCH-04   | P2   | OAuth 编排与 legacy 方法仍有重复实现                                               | 延后   | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-02                                         |
| REV-ARCH-05   | P2   | security-policy 与 `revokeRTForUser` 各自注册 after-commit 清理，存在重复清理/事件 | 已修复 | 会话清理单一 owner：`skipSessionCleanup` + `preserveSessionIds`；`refresh.policy.spec.ts` 断言调用序列  |
| REV-ARCH-06   | P2   | OTP 注册谓词在 send/verify/入口策略重复实现                                        | 已修复 | 注册谓词集中并与 `evaluateRealmEntry` 共用；`otp.service.send.spec.ts`                                  |
| REV-ARCH-07   | P2   | 有效角色解析在数据权限/授权 provider 多处重复，缺统一 loader/记忆化                | 延后   | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-03                                         |
| REV-ARCH-08   | P2   | 客户端策略停用候选端未按 realm 允许集过滤                                          | 已修复 | `client-policy-admin.service.ts` 按 `allowedRealms` 过滤；对应单测                                      |
| REV-ARCH-10   | P2   | visitor 只读后缀与相关路由常量散落，跨端不同源                                     | 已修复 | 常量/判定/路由迁入 `@walnut/contract`，contract 快照更新                                                |
| REV-ARCH-11   | P2   | 策略/设置测试夹具在多个 spec 重复且状态恢复不一致                                  | 已修复 | `apps/server/apps/api/test/api/helpers/auth-policy-fixtures.ts` 共享夹具                                |
| REV-ARCH-13   | P2   | 小程序权限投影 / 会话刷新链路架构收敛项（与 CL-07/CL-08 同批）                     | 已修复 | `permissions.ts` / `session-events.ts` / `projection-store.ts`                                          |
| REV-ARCH-14   | P2   | 小程序运行态与页面访问守卫的状态归属（与 CL-07/08 同批）                           | 已修复 | `runtime-state.ts`、`page-access.ts`、`navigation.ts`、runtime 测试                                     |
| REV-ARCH-15   | P2   | 真实场景 seed 夹具约 1900 行、职责过集中                                           | 延后   | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-04                                         |
| REV-ARCH-16   | P2   | Google 失败风控标识与 RiskGuard 不一致                                             | 已修复 | 共用 `extractWalnutAdminRiskIdentifier` / `google:<sub>`；`log.auth.shared.service.spec.ts`             |
| REV-ARCH-19   | P2   | 小程序原生 tabbar / 运行态同步（与 CL-07/08 同批）                                 | 已修复 | `custom-tab-bar/index.vue`、`runtime-state.ts`、`runtime` 测试                                          |
| REV-ARCH-20   | P2   | 菜单更新列过宽 / 缓存失效范围与权限列耦合（与 REV-SEC-04 同批）                    | 已修复 | 真 PATCH 更新、只失效权限相关列；`menu.api-spec.ts` / `menu.service.spec.ts`                            |
| REV-CLIENT-01 | P1   | 小程序遇到 40113 未重新签发 signKey，后续请求持续失败                              | 已修复 | `wechat-sign.ts` / `auth-token.ts` 40113 重签逻辑；单测                                                 |
| REV-CLIENT-02 | P2   | admin i18n 缺少参数替换/兜底                                                       | 已修复 | `apps/admin/src/locales/fallback.ts`、`fallback.test.ts`                                                |
| REV-CLIENT-03 | P2   | 隐私/安全页缺少 visitor 门控                                                       | 已修复 | `useVisitorReadonly.ts`、`VisitorReadonlyNotice`、隐私页接线                                            |
| REV-CLIENT-04 | P2   | 策略编辑器重开沿用旧未保存状态                                                     | 已修复 | `syncPolicyEditorState`；`policy.test.ts`                                                               |
| REV-CLIENT-05 | P2   | roleMode 切换后 socket/状态未重连                                                  | 已修复 | `role-switch.ts` / `role-switch.test.ts`                                                                |
| REV-CLIENT-06 | P2   | 新增 UI 文案/测试缺口                                                              | 已修复 | `views/system/auth-policy/__tests__/locale-keys.test.ts`、`mfa-actions`/`session-model` 单测            |
| REV-CLIENT-07 | P2   | 客户端测试缺口（重试/路由/访客）                                                   | 已修复 | `authRetry.test.ts`、`before-each.test.ts`、`dynamic-routes.test.ts`、`useVisitorReadonly.test.ts`      |
| REV-CLIENT-08 | P2   | 小程序刷新节流与刷新失败时保留会话                                                 | 已修复 | `session-events.ts`、`api/auth-token.ts`、`runtime-state.ts`、对应单测                                  |
| REV-CLIENT-09 | P2   | 小程序 `isRoot` 判定与页面访问二次复核                                             | 已修复 | `navigation/permission-match.ts`、`page-access.ts`、`permission-match.test.ts` / `page-access.test.ts`  |
| REV-CLIENT-10 | P2   | 小程序原生 tabbar 与运行态一致性                                                   | 已修复 | `custom-tab-bar/index.vue`、`runtime-state.ts`、runtime 测试                                            |
| REV-TEST-01   | P2   | 新边界 spec 未接入 `test:security` 门禁                                            | 已修复 | `apps/server/package.json` 清单；`test:security` 24/198 通过                                            |
| REV-TEST-02   | P2   | 策略/设置测试夹具重复、helper 缺失                                                 | 已修复 | `auth-policy-fixtures.ts`；REV-ARCH-11 同批                                                             |
| REV-TEST-03   | P2   | `app_setting` 缺失基线的夹具生命周期问题                                           | 已修复 | 夹具按真实基线快照恢复/补行；真实场景与 API spec 连续通过                                               |
| REV-TEST-04   | P2   | 断言不够精确（错误码/无副作用/并发结果）                                           | 已修复 | 新增/加强精确码、无 RT 轮换、无残留行断言；真实场景与竞态 spec                                          |
| REV-TEST-05   | P2   | 真实场景与安全门禁的测试接线/断言覆盖                                              | 已修复 | `test:security` 清单 + 真实场景 server-e2e + `auth:manifest` 读数                                       |

### 4.5 真实环境验证发现（2026-12-16 凌晨，已修复）

| ID      | 级别 | 发现摘要                                                                                              | 处置   | 证据 / 说明                                                                                                            |
| ------- | ---- | ----------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| MON-01  | P1   | 新浏览器匿名 pre-device 心跳写入空白 `device_id` 幽灵行，真实设备心跳撞 `uq_monitor_visitor` 报 40000 | 已修复 | `AppMonitorUserService.updateState` / repo 空白 deviceId no-op + 按 visitorId 条件收养幽灵行；跨设备仍 40099；+10 单测 |
| I18N-01 | P2   | admin 缺少 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google` 文案           | 已修复 | seed `sys_locale` 补 zh/en 6 行（2280 → 2286）；`lint:seed` 通过                                                       |
| I18N-02 | P2   | `auth.profileFieldNotEditable` 未进入 `i18n.generated.d.ts`                                           | 已修复 | 补齐生成类型；`contract:i18n` 通过                                                                                     |
| OBS-01  | P3   | 新库首次启动 bootstrap 预热前 settings cache 出现 null 告警日志（预热后行为正常）                     | 登记   | [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-25                                                        |

> 真实环境验证的登录/页面路径、清理证据与截图位置见 §6.4；决策见 [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md) D-13。

## 5. 文件规模与改动面

### 5.1 规模口径（dated snapshot）

- **判据**：`git status --short`、`git diff --numstat`、`git ls-files --others --exclude-standard`。
- **2026-12-16 03:10（+08:00）快照（本报告落盘前）**：已跟踪修改 **174** 个文件（`+10514 / -1798`）；未跟踪 **65** 个文件（含本轮新增源码、测试、夹具与新增文档）。这些数字会随文档落盘与后续清理变化，仅作当次规模参考。
- **改动面**：服务端认证/授权/系统域/配置/身份/安全/可观测 + seed 与 OpenAPI/api-types；admin 策略/会话/MFA/路由/访客/重试/角色切换；miniapp 权限投影/页面守卫/会话刷新/运行态/tabbar；contract visitor 与路由常量；工具链 `check-seed`；新增边界 API spec、架构 drift spec 与真实场景 server-e2e。

### 5.2 主要文件面

| 区域               | 主要新增/修改路径                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 说明                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 服务端认证内核     | `apps/server/libs/auth/src/modules/{otp,opaque,app-password,password,refresh,session,signout,shared,wechat}/**`、`apps/server/libs/guards/src/guards/risk.guard.ts`、`apps/server/libs/utils/src/risk-identifier.ts`、`apps/server/libs/identity/src/user_identity/**`                                                                                                                                                                                                                                                              | 注册域/身份状态/撤销/刷新/补偿/风险标识                                                |
| 服务端授权与系统域 | `apps/server/libs/auth/src/modules/admission/auth-policy.service.ts`、`apps/server/libs/auth/src/modules/client/**`、`apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts`、`apps/server/libs/system/src/{data-scope,menu,role,logs,realm-write}/**`、`apps/server/libs/security/src/risk/modules/failedLogin.service.ts`                                                                                                                                                                                      | 入口 fail-closed、有效/绑定角色、realm 写入、缓存失效、失败登录摘要                    |
| 服务端配置与观测   | `apps/server/libs/config/src/**`、`apps/server/libs/observability/src/metrics/metrics.const.ts`、`apps/server/apps/api/src/i18n/{zh_CN,en_US}/business.json`                                                                                                                                                                                                                                                                                                                                                                        | prod observe 闸、profile 字段文案、指标标签                                            |
| OAuth/Google       | `apps/server/libs/auth/src/modules/oauth/**`、`apps/server/libs/auth/src/modules/google/**`、`apps/server/apps/api/src/modules/auth/modules/{google,oauth}/**`                                                                                                                                                                                                                                                                                                                                                                      | 纯策略、service 事务、补偿、回调失败处理                                               |
| seed 与契约        | `apps/server/db/seed/{sys_menu,sys_role_menu,sys_locale,app_setting}.json`、`packages/platform-any/contract/src/{permission-match.ts,routes.ts,index.ts}`、`packages/platform-any/contract/src/__snapshots__/index.test.ts.snap`、`apps/server/openapi.json`、`packages/generated/api-types/src/schema.d.ts`、`tooling/scripts/src/ci/check-seed.ts`                                                                                                                                                                                | 最小权限 seed、AuthPolicy 菜单/文案、visitor 契约、userName 契约同步、adminSignup 校验 |
| admin 客户端       | `apps/admin/src/views/system/auth-policy/**`、`apps/admin/src/api/system/auth-policy.ts`、`apps/admin/src/api/auth/session.ts`、`apps/admin/src/views/me/tabs/security/**`、`apps/admin/src/router/**`、`apps/admin/src/utils/http/interceptors/response/**`、`apps/admin/src/hooks/useVisitorReadonly.ts`、`apps/admin/src/locales/fallback.ts`、`apps/admin/src/store/modules/user/role-switch.ts`                                                                                                                                | 策略/会话/MFA UI、动态路由、重试、访客门禁、roleMode 切换、i18n                        |
| miniapp 客户端     | `apps/miniapp/src/api/{permissions,session-events,auth-token,wechat-sign}.ts`、`apps/miniapp/src/navigation/{permission-match,page-access,menu-projection,projection-store,navigation}.ts`、`apps/miniapp/src/runtime-state.ts`、`apps/miniapp/src/pages/**`、`apps/miniapp/src/custom-tab-bar/index.vue`                                                                                                                                                                                                                           | 真实权限投影、matcher、隐藏页守卫、刷新事件、40122 保留会话、tabbar/运行态             |
| 服务端测试资产     | `apps/server/apps/api/test/api/auth/{role-mode-matrix,auth-policy-live-session,auth.expiry-and-races,identity-status-and-signup}.api-spec.ts`、`apps/server/apps/api/test/api/auth/oauth/oauth-callback.api-spec.ts`、`apps/server/apps/api/test/api/helpers/auth-policy-fixtures.ts`、`apps/server/apps/api/test/architecture/seed-permission-parity.drift.spec.ts`、`apps/server/apps/api/test/server-e2e/auth-permission-real-scenario.server-e2e.spec.ts`、`apps/server/apps/api/test/server-e2e/helpers/auth-scenario-seed.ts` | 边界 HTTP、seed parity、真实子进程场景矩阵                                             |
| 文档               | `apps/docs/src/zh-CN/content/reports/auth-module-audit-2026-12-15-implementation.md`、`apps/docs/src/zh-CN/content/plans/auth-module-audit-2026-12-15-{ledger,decisions}.md`、`apps/docs/src/zh-CN/content/review/backend/auth-module-audit-2026-12-15.md`、总计划/worklog/索引/sidebar                                                                                                                                                                                                                                             | 本轮留痕与导航（D2 负责的旧活文档清理不计入本表）                                      |

## 6. 验证与门禁读数

> 以下均为 2026-12-16 凌晨收口快照的真实读数；不同轮次之间用例数可能有变化，以最后收口快照为准。全量 `test:integration` 已收口通过（见 §6.3），真实环境验证见 §6.4。

### 6.1 服务端

| 项                             | 读数（2026-12-16 凌晨收口快照）                                                                                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `types:check`                  | 通过                                                                                                                                                                                                                                                                           |
| 单元测试（`test`）             | 307 文件通过 + 1 跳过（308）；2927 用例通过 + 2 跳过（2929）（monitor 修复 +10；此前 2917）                                                                                                                                                                                    |
| `test:integration`（全量）     | 123 文件 / 1143 通过 + 1 跳过 / 1144 总计；exit 0；约 1091s（清理证据见 §6.3）                                                                                                                                                                                                 |
| `test:security`                | 24 文件 / 198 用例通过                                                                                                                                                                                                                                                         |
| `test:server:e2e`（default）   | 6 文件通过 / 5 文件跳过；58 用例通过 / 46 跳过                                                                                                                                                                                                                                 |
| 真实场景（real-scenario）      | 23/23 通过，连续两次                                                                                                                                                                                                                                                           |
| `test:server:e2e:admin-native` | 13/13 通过                                                                                                                                                                                                                                                                     |
| `test:server:e2e:app-password` | 9/9 通过（历史读数；该 suite 与旧 app-password 模块已在 P2 硬切中移除，不再作为现役命令）                                                                                                                                                                                      |
| `test:server:e2e:all`          | 65 通过 / 39 跳过                                                                                                                                                                                                                                                              |
| `test:server:e2e:default-deny` | 63 通过 / 41 跳过                                                                                                                                                                                                                                                              |
| `test:server:e2e:entry`        | 68 通过 / 36 跳过                                                                                                                                                                                                                                                              |
| server build                   | 通过                                                                                                                                                                                                                                                                           |
| `auth:manifest`                | 最新（monitor 修复后重生成）：`handlers=243`、`controllers=55`、`missing=0`、`allZero=true`；`generatedAt=2026-12-15T19:55:49.208Z`；`sourceDigest=sha256:b429063aabfb0ef1b0cf8fbf80da8d3c48066659354f122aaa920e5314de37ea`（旧读数 `ed4c93c5…` @ `2026-12-15T18:21:38.855Z`） |
| seed 重放                      | `sys_menu=187`、`sys_role_menu=230`、`sys_locale=2286`（原 2280 + 真实环境补录 6 行）；`app_setting` 含 `adminSignup:0`；`lint:seed` 通过                                                                                                                                      |
| `contract:permissions`         | 119 权限点通过                                                                                                                                                                                                                                                                 |
| `contract:routes`              | 55 controllers / 243 routes / 190 constants 通过                                                                                                                                                                                                                               |
| `contract:coverage`            | 220=220 通过                                                                                                                                                                                                                                                                   |
| `contract:i18n`                | 通过                                                                                                                                                                                                                                                                           |

### 6.2 客户端、契约与工具

| 项                                     | 读数（2026-12-16 凌晨收口快照）                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| admin `test`                           | 24 文件 / 198 用例通过                                                                                                                                        |
| admin `types:check` / build            | 通过                                                                                                                                                          |
| miniapp `test`                         | 37 文件 / 403 用例通过                                                                                                                                        |
| miniapp `test:runtime`                 | 5/10 通过                                                                                                                                                     |
| miniapp `types:check` / `lint` / build | 通过；主包 1260.3 KB / 2048 KB                                                                                                                                |
| contract `test`                        | 7 文件 / 132 用例通过；types 通过；快照已更新                                                                                                                 |
| contract 门禁                          | `contract:permissions` 119 权限点通过；`contract:routes` 55 controllers/243 routes/190 constants 通过；`contract:coverage` 220=220 通过；`contract:i18n` 通过 |
| `lint:seed`                            | 通过                                                                                                                                                          |

### 6.3 集成、文档与未执行项

- **全量 `test:integration`（最终收口）**：**123 文件 / 1143 通过 + 1 跳过 / 1144 总计，exit 0，约 1091s**。清理证据：隔离 PG 库已 drop；本轮 Redis 键 941 个已清理、残留 0；开发 Redis DB0 键数 858 → 858（未 FLUSHDB）。此前 03:1x 的后台初跑未被记为通过，本节以最终收口读数为准。
- **测试基础设施（2026-12-16 凌晨）**：
  - 新增统一 OTP 发送 IP/设备配额隔离 helper `apps/server/apps/api/test/api/helpers/otp-abuse.ts`（`clearOtpSendQuota`，仅清当前 run 前缀的 `AUTH:OTP:SEND:IP:*` / `DEV:*`），接入 `otp.api-spec.ts`、`otp.app-realm.api-spec.ts`、`identity-status-and-signup.api-spec.ts`、`reauth-forgot-password.api-spec.ts`、`mobile-app-sign.api-spec.ts`、`auth-client-policy-realm-gate.api-spec.ts` 与 `device.miniapp-contract.int-spec.ts`，消除共享 supertest 源 IP 跨 spec 累加导致的 42901。
  - `wechat-login.api-spec.ts` 的旧迁移（`AuthWechatMiniapp1793490000000`）回放用例在执行前清理旧 CHECK 值集之外的 `sys_log_auth` 行，避免串行全量跑时存量 `password`/`device` 等审计行使旧迁移报 `ck_log_auth_type`（仅测试库隔离清理，不改业务或迁移语义）。
  - 以上接线后全量 `test:integration` 收口通过（见上）。
- **文档门禁**（D1 收口时实测）：`pnpm walnut lint:docs-refs` 通过（372 篇活文档、0 失效引用）；`lint:doc-ts` 通过（265 篇活文档、129 个 ts 块 + 5 个 json 块）；`lint:doc-budget` 通过（7 个常驻文件均在预算内）；`lint:adr` 通过（42 篇 ADR）；`oxfmt --check` 对 10 个触碰文件通过；`pnpm walnut build:docs` 通过（VitePress 死链门禁 + pagefind，309 个 HTML 文件 / 307 页索引，总约 120s）。**最终文档补丁后复跑**：`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `lint:adr` 全部通过（计数同上）；6 个触碰文档 `oxfmt --check` 通过；`pnpm --filter @walnut/docs build` 通过（309 个 HTML 文件 / 307 页索引，77.53s，末次复跑 79.59s）。结果同时记入 [worklog](../plans/overnight-worklog.md) `2026-12-15` 节。
- **未执行/未声称**：未做外部供应商真机/真实凭证测试；未做生产部署；历史批次已提交（`95719150..d05fafc2`），后续实现、清理与文档已提交本地分支、**未 push**；`prepush` / `openapi:check` 等最终门禁由 Owner 复核后的推送/合并流程执行。
- **`auth:manifest` / dist 重生成**：已在 monitor 修复后重生成（§6.1 最新读数），并随 `17e6a145` 提交；其后至 `d05fafc2` 无 controller/DTO 改动，AU-21 已关闭；若后续再改 controller/DTO，仍按 [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) AU-21 重跑并复核。

### 6.4 真实环境验证（2026-12-16 凌晨）

- **环境与初始化**：5432 本机隔离 PG 库 `walnut_admin_overnight_ui_*` + Redis DB14 unique prefix；跑完 26 个 migration + 全量 seed（含 `app_setting` 24 行 / 每 key 一行）；真实构建后的 server 起在 3000，admin dev 起在 3100（HTTPS self-signed）。
- **admin 浏览器链路（Playwright chromium）**：
  - 账号经 OPAQUE 登录 + 真实 TOTP MFA 校验后进入 home；`/system/auth-policy` 显示 8 行，可编辑抽屉（reason / version / 字段）通过；`/me/basic` 更新 payload 不含 `userName`；`/me` 安全页 MFA 状态（TOTP enabled + WebAuthn bound）与会话弹窗列表/操作通过。
  - visitor-only 账号登录（无 MFA）后，auth-policy / user / device / log auth 页面均显示只读提示，未出现被拒 API 或 40105。
  - 截图留存 `/tmp/auth-ui-verify/`。
- **miniapp 验证**：`pnpm --filter @walnut/miniapp dev` 编译通过（首次构建约 87.7s），随后停止；微信开发者工具 CLI 已登录，`test:weapp` 10/10 通过（含 8 个真实 DevTools automator 测试）；DevTools 已退出、端口释放。
- **真实环境发现并修复**：`POST /app/monitor/user/state` 在全新浏览器上因匿名 pre-device 心跳插入 `app_monitor_user`（空白 `device_id` + visitorId）、随后真实设备心跳撞 `uq_monitor_visitor` 而报 40000；修复为空白 deviceId no-op + 按 visitorId 条件收养幽灵行 + 跨设备不匹配仍 40099（§3.7 / §4.5），新增 10 个单测。同时补齐 seed `sys_locale` 3 组 zh/en 文案（2280→2286）与 `i18n.generated.d.ts` 的 `auth.profileFieldNotEditable`（`contract:i18n` 通过）。
- **清理**：相关进程已停止；隔离 PG 库已 drop；Redis 清理 147 个测试键，保留 1 个基线键；开发 Redis DB0 键数 858 → 858（未 FLUSHDB）。启动期 settings-cache null 告警（新库 bootstrap 预热前）登记 ledger AU-25。

## 7. 证据与后续

### 7.1 证据路径索引

| 主题                 | 路径                                                                                                                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 总计划 / 调研 / 留痕 | `apps/docs/src/zh-CN/content/plans/auth-module-audit-plan.md`、`apps/docs/src/zh-CN/content/industry-research/auth-module-architecture-research-2026-12-15.md`、`apps/docs/src/zh-CN/content/plans/overnight-worklog.md`                 |
| 遗留台账 / 决策      | `apps/docs/src/zh-CN/content/plans/auth-module-audit-2026-12-15-ledger.md`、`apps/docs/src/zh-CN/content/plans/auth-module-audit-2026-12-15-decisions.md`                                                                                |
| 独立评审             | `apps/docs/src/zh-CN/content/review/backend/auth-module-audit-2026-12-15.md`                                                                                                                                                             |
| 服务端核心与授权     | `apps/server/libs/auth/src/modules/**`、`apps/server/libs/guards/src/**`、`apps/server/libs/system/src/**`、`apps/server/libs/identity/src/**`、`apps/server/libs/config/src/**`                                                         |
| 客户端               | `apps/admin/src/**`、`apps/miniapp/src/**`                                                                                                                                                                                               |
| 契约 / seed / 生成物 | `packages/platform-any/contract/src/**`、`packages/generated/api-types/src/schema.d.ts`、`apps/server/openapi.json`、`apps/server/db/seed/**`、`tooling/scripts/src/ci/check-seed.ts`                                                    |
| 测试资产             | `apps/server/apps/api/test/**`（api / architecture / integration / server-e2e）、`apps/server/apps/api/test/api/helpers/otp-abuse.ts`、`apps/admin/src/**/__tests__/**`、`apps/miniapp/src/**/*.test.ts`、`apps/miniapp/test/runtime/**` |
| 真实环境验证         | 截图 `/tmp/auth-ui-verify/`；隔离库/Redis 已清理；见 §6.4（不保留任何 token/cookie/OTP 原文）                                                                                                                                            |

### 7.2 后续动作

1. 所有者复核本分支历史批次（`95719150..d05fafc2`）与后续实现 / 清理 / 文档提交、[决策记录](../plans/auth-module-audit-2026-12-15-decisions.md) 的待确认项（含 D-13）与 [ledger](../plans/auth-module-audit-2026-12-15-ledger.md) 的遗留项后，决定推送与合并；**当前已提交本分支、未 push**。
2. 推送/合并前按 Owner 复核结果跑 `prepush`、`openapi:check` 与必要的生成物检查；若再改 controller/DTO，按 AU-21 重生成 `auth:manifest` / 重建 contract dist（本轮 monitor 修复后已重生成最新读数并随 `17e6a145` 提交，§6.1）。
3. 旧活文档清理（D2）与最终文档补丁已完成；收口流程复核死链与文档门禁（本次补丁已跑，结果见 worklog）。
4. 遗留项按 owner 与触发条件排期（新增 AU-25 启动期 settings-cache null 告警）；新增 `TODO` / `FIXME` 必须携带 ledger ID 或 issue 指针。
5. **2026-12-16 最终实现追记**：P0–P3 / CAP / P2 客户端实现、最终清理与文档同步已提交本地分支
   （未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）；
   旧 `app-password` 模块 / `/auth/app/password/*` / `@node-rs/argon2` / `test:server:e2e:app-password`
   已移除（CI 中对应 e2e step 同步移除）；`LoginChannel.APP_PASSWORD` 已移除，旧身份行仅保留为惰性残留
   （宽限期后清理为运营动作，尚未执行）；自服务权限 `MePermissions` / 偏好与 OPAQUE 改密权限点已移除
   （seed 授权同步清理）；`AuthCapabilitiesController` 使用精确 `/auth/capabilities` 前缀；
   最终门禁读数见 worklog 最终节与 [realm 计划 §12](../plans/auth-realm-capability-unification-plan.md)；
   真机 CAP / OPAQUE、WXWebAssembly 真机、生产看板 / 告警接线与全量 integration 最终复跑仍未完成，
   详见 [决策 O-11](../plans/auth-module-audit-2026-12-15-decisions.md) 与 worklog 最终节。

## 8. 2026-12-16 最终新波次追记（已本地提交，26 commits，未 push）

> 本节只做新波次的高层留痕，不追改前文 2026-12-15 审计事实与批次记录；逐项实现 / 交接以
> [realm 计划 §12.4](../plans/auth-realm-capability-unification-plan.md#implementation-status)、
> [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md)、
> [env 治理计划](../plans/backend-env-config-governance-plan.md)、[决策 O-12](../plans/auth-module-audit-2026-12-15-decisions.md#o-12)
> 与 [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md) §6 为准。

- **miniapp WXWebAssembly 全量上线**：能力切为 `capSolver:'cap-wx'` / `opaqueClient:true`；标准 CAP
  WASM 与 OPAQUE WASM / glue 经 `apps/miniapp/scripts/extract-wasm-assets.ts` 抽取到
  `src/assets/wasm`；密码登录 / 设置 / 修改 UI + 强度检查；统一 OPAQUE 登录 / 用户端点接受
  miniapp；迁移 `179360`；移除 CAP 等价例外与 2027 门禁 / env / overrides（例外登记表为空）；
  `auth-request-origin.guard.ts` 增加原生载体 `servicewechat.com` Referer 豁免。
- **严格 `opaque-v1`**：`libs/identity/src/user_identity/opaque-format.ts` 仅接受
  `metadata.format === 'opaque-v1'`；缺失 metadata / 旧 `app-password-v1` / 未知显式格式一律不按
  OPAQUE 读取（`resetRequired`、40103 假计算、OTP 重置覆盖）；旧格式识别分支删除，历史 migration /
  audit 保留。
- **Policy Center v1 后端 + Admin UI + `app_setting` 迁移**：`apps/server/libs/auth/src/modules/policy-center/**`、
  迁移 `179361` 三表、四类边界、不变量只读、revision append-only + CAS + 审计 + rollback、目录 /
  effective / exceptions / revisions / diff / simulate / app-settings / modes / rollback admin API、
  `system:policy-center:*` 权限 seed、16 个安全策略键迁入 `sys_policy_value`、`app.crypto.hkdfInfo`
  改 `WalnutAdminConstCryptoHKDFInfo`、`app.default.role` 并入 `app.functional.role`、seed 仅 5 前端
  键 + `lint:seed` 禁入、通用 setting 禁写迁移键 + `APP:SETTING` 缓存投影。**Admin UI 已落地**：
  `/system/policy-center` 五 tab（Catalog & Effective Values / History & Rollback / Modes / Exceptions /
  Simulate）、schema 驱动 FamilyEditor（表单 + JSON、CAS expectedVersion + reason、invariant /
  dedicated-endpoint 只读禁用）、revision diff + CodeMirrorMerge + 回滚、mode 到期校验、simulate 多
  section 干跑、权限门控与 zh/en 文案；seed 补 System 菜单 `PolicyCenter` + developer/admin 角色授权 +
  locale keys；admin 32 文件 / 287 用例（新增 34 用例 / 3 文件）、typecheck/build、定向 eslint/oxfmt、
  `lint:seed`、后端 seed drift specs 16 用例通过。**边界**：observe / enforce 模式记录 / 审计 / 到期 /
  effective / simulate 已落库，但该时点消费方决策分支仍按 enforce 语义读取（无 fail-open；后由 §9 运行期
  波次交付 preview 五族 observe/enforce 与消费接线）；`auth.cleanup.retention` 等消费接线与旧库遗留行清理
  随后续波次处理；OpenAPI / api-types / auth manifest 已由集成批次刷新并随 26 个本地提交提交。
- **env / config 治理 Phase 0**：`env-registry.ts`（2026-12-16 快照 99 活跃 + 16 retired）、parity /
  drift 门禁、allowlist 外禁裸读 `process.env`；移除 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` /
  `AUTH_ADMISSION_OBLIGATIONS`、`AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` /
  `client-policy.env.ts`、`AUTH_RT_REUSE_GRACE_SECONDS` / `AUTH_DEVICE_TRUST_DAYS` 公开 env；嵌入
  reuse grace 10 秒 / device trust 30 天常量；cleanup 三内部过渡 env 保留待接 Policy Center。
- **验证（已知口径，不扩大）**：miniapp DevTools 闭环通过（unit 512/51 files、production build 主包
  1688.4 KB / 2048.0 KB、automator 既有 e2e 10/10、真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e
  1/1 覆盖 cap-wx / CAP token 缓存 / OTP 登录 / OTP 重认证设密 / OPAQUE 登录 / refresh 轮换 / 旧口令
  拒绝 / 改密 / 新口令登录；console 0 error）；DevTools 无 `selectComponent('.page-shell')`，QR 入口
  由能力声明 + 既有 mock 扫码页 automator 验证；**iOS / Android 真机未验证**，人工兼容性清单保留。
  Policy Center / env 治理有实现批次的单测与定向 PG/Redis 规格；文档收口批次不重跑完整服务端测试 /
  integration。未验证 / 未执行：全量 integration 最终复跑、真机 mobile CAP / OPAQUE、旧行宽限期清理、
  生产看板 / 告警接线、30 天观察、`prepush` / push。

## 9. 2026-12-16 运行期 / 配置 / 测试波次追记（已本地提交，26 commits，未 push）

> 本节记录既有新波次提交（本地分支最近 `02985ead` 等 16 个提交，未 push）之后的**运行期 / 配置 / 测试波次**；
> 不追改前文历史审计事实。详见 [决策 O-13](../plans/auth-module-audit-2026-12-15-decisions.md#o-13)、
> [realm 计划 §12.3/12.4](../plans/auth-realm-capability-unification-plan.md)、
> [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md) 与
> [env 治理计划](../plans/backend-env-config-governance-plan.md)。

- **Policy Center observe / enforce 语义**：descriptor 新增 `observeStrategy: 'preview' | 'enforce-only'`
  （目录 `1.1.0`）；仅 `auth.cleanup.retention` / `auth.observation.thresholds` / `auth.risk.thresholds` /
  `auth.session.runtime` / `auth.event-bus.tunables` 为 preview；`auth.client-policy`、`app.auth.*`、
  `app.global.*`、`app.functional.role`、不变量、限时例外、bootstrap 恒 enforce-only（更新 observe 被拒 40099；
  库中遗留 observe 行按 enforce 忽略）。运行期唯一门面 `PolicyCenterRuntimeService` /
  `decidePolicyRuntimeValue`：enforce（含过期 observe 回落 enforce）应用候选；observe 返回 fail-closed 基准并记录
  `would_apply` / `would_deny`；失败 / 非法 / 未知键回落基准；2s 进程内缓存，本地值 / mode / rollback 写入立即失效；
  有界指标 `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}` 与去重日志
  `[PolicyCenterRuntime]`（仅元数据，无值 / PII / 密钥）。`PolicyCenterObservationService` + 纯函数
  `evaluateObservationWindow` 只读评估窗口 / 样本 / 拒绝率（不自动晋升）；simulate 支持 `observation` 输入（零写入）。
- **消费接线与 env 收口**：cleanup 三内部过渡 env、event-bus 两调参 env、`AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` /
  `APP_INSTANCE_ROLE` 退役（`env-registry` 91 活跃 + 24 retired）；通道由 `APP_CACHE_PREFIX` 派生、实例标识自动生成、
  角色按进程入口派生，启动摘要 `[AuthConfig]` 打印计算身份；`AUTH_EVENT_BUS_ENABLED` 保留应急回滚；cleanup / risk /
  observation / session runtime / event-bus 五族消费接线（refresh purge / legacy 报告 / 孤儿会话 / auth log purge /
  client policy audit、risk 阈值解析 + 全部 risk 服务、reuse grace / device trust、事件总线 / socket reconcile）。
- **legacy 清理**：`app_setting` 迁移键回读移除（`APP:SETTING` 投影只来自 Policy Center，旧行被忽略 / 跳过）；
  `OtpSettingService.getAdminSignupEnabled` 删除。
- **缺陷修复（真实后端集成测试第一批发现 3 个）**：
  1. `PolicyCenterService` defaultRole 校验 DI：由 `Pick<SysRoleRepoService,...>` 退化成 Object 元数据导致生产注入缺失；
     改具体类 + `@Inject(SysRoleRepoService)` 并在 `AuthPolicyCenterModule` 显式 import `SysRoleRepoModule`，update /
     rollback / setting 委托共享 40000 判据。
  2. migration `179349` 重放作用域：按列存在性只更新 `app:miniapp`、跳过已是目标值的行；不覆盖 179350 的
     `replace_scope=NULL` 归一、不触碰 `admin:miniapp`（重放 no-op）。
  3. Policy Center revisions：分页参数非整数 / 越界受控 40099、`actorId` / `:id` 非 UUID 受控 40002、rollback
     `revisionId` UUID 校验；不再把非法值送进 PG uuid 比较退化成 50000。
- **测试扩面（真实后端）**：新增 / 扩展 `opaque-boundary.api-spec.ts`、`miniapp-cap-advanced.api-spec.ts`、
  `policy-center-api.api-spec.ts`、`policy-center-app-setting.api-spec.ts`、`policy-runtime-api.api-spec.ts`、
  `policy-runtime-session.api-spec.ts`、`policy-runtime-consumers.int-spec.ts`、
  `seed-policy-setting-boundary.spec.ts`、`auth-wave-migrations.int-spec.ts`、
  `auth-miniapp-policy-state.int-spec.ts`、`miniapp-policy-center.server-e2e.spec.ts`、
  `policy-runtime-e2e.server-e2e.spec.ts`（server-e2e 为真实子进程 + 真实 HTTP / PG / Redis）；首批测试发现 3 个
  缺陷并已修复，原 `it.fails` 标记用例转为通过。集成批次已刷新 openapi / api-types / auth manifest（最终验证已在 §10 完成双跑核对；已随 26 个本地提交提交，未 push；见 AU-33）。
- **验证边界（不扩大；截至 2026-12-16，最终验证见 §10）**：本轮文档同步不重跑完整服务端测试 / integration，不声称 30 天观察、真机、全量
  integration 最终复跑或 `prepush` / push 已完成；三端闭环已于 2026-12-16 实际执行并记录在
  [三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md) §8（Web / Desktop 安装态 0.2.8 / Miniapp
  DevTools），其中 OS 深链 / LNA 弹窗 / SmartScreen / 真机仍为人工发布门禁。文档门禁见
  [夜间任务留痕](../plans/overnight-worklog.md) 对应节。

## 10. 2026-12-17 最终收口波次追记（已本地提交，26 commits，未 push；复审修复波次已在本地工作区完成）

> 本节记录 AU-01..04/09/11/13/17/18/19/20/22/23/24/25/30 与残余硬化的最终处置；逐条证据以
> [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md) 与 [决策 O-14..O-26](../plans/auth-module-audit-2026-12-15-decisions.md) 为准。
> 复审修复波次（2026-12-17）见 §11。

- **架构收敛（AU-01..04，决策 O-14）**：
  - `libs/db/src/db.hook.ts`：`withAfterCommitHooks` / `executeAfterCommitHooks`（提交后执行、失败仅日志、
    回滚丢弃、嵌套隔离、钩子内内联不双跑）；`tx.runner.ts` / `withWalnutRlsTransaction` 支持
    `afterCommitHooks` opt-in；OAuth / Google / OTP 写路径迁移；测试 `db.hook.spec.ts` / `tx.runner.spec.ts`。
  - `OAuthLoginService` / `OAuthLoginModule` 统一 GitHub / Gitee / Google（同邮箱复用策略、事务内解析建号绑定
    签发、失败补偿、提交后欢迎信），facade 只留 provider spec；测试 `oauth-login.service.spec.ts` 等。
  - `EffectiveRoleLoaderService` + ALS 请求级 memo 统一操作者有效角色 / 目标绑定角色 / DataScope / Role shared；
    架构 drift spec `effective-role-loader.drift.spec.ts`。
  - 真实场景夹具拆为 `auth-scenario-{accounts,db,fixtures,native-login,policies,settings,seed}` 7 helper + 桶导出；
    `auth-permission-real-scenario.server-e2e.spec.ts` 23/23。
- **TOTP / app realm（AU-09 / AU-13 / AU-19，决策 O-15 / O-16，ADR 0048）**：
  - 旧 TOTP secret / 二维码永不重显；备用码重生成端点（`MFA_ENROLL` 再认证 + 现有因子证明 + 4/60s 限流 +
    整组原子替换 + no-store + 审计）；TOTP 时间步 Redis 原子单调 CAS（±30s / TTL 180s / 并发单胜者 /
    Redis 故障 50302）；admin 再认证弹窗 / 一次性展示 / 换绑指引。
  - app realm 身份 canonical 绑定 / 解绑（advisory lock、冲突 40000、不自动合并、keep-one 含 OAuth、bump
    authzVersion / 40120 刷新自愈、OAuth 列表脱敏 / 敏感解绑 / 审计无 PII）；app MFA（策略驱动、AT
    `mfaSetupRequired` 提示、TOTP/WebAuthn 双域自助、`SysUserMfaTotpStatusGuard` 保留 admin 权限点路径、
    miniapp/mobile 按 payload 分流）；资料 `age` 等值域校验 + admin / miniapp UI。
  - miniapp 信任设备默认关（备用码强制不信任）、https 协议 URL 配置 + `pages/legal`、keepalive abort /
    迟到响应丢弃、HMAC 边界 / 迟到 40112 不重放 / 设备登记单飞；测试 `miniapp` 收口时 530 用例（复审修复后
    54 文件 / 542 + runtime 7 / 25，见 §11）、最终构建主包 1.67 MB（含 `pages/legal` 与资料年龄）。
- **多实例工程前置与外部发布边界（AU-18 / AU-30，决策 O-17 / O-21，ADR 0047）**：
  - CAP `AUTH_CAP_TOKEN_STORE=file | redis` 适配器；`app.setting.changed` / `auth.policy.changed` /
    `auth.client_policy.changed` 跨实例失效 + 重连清缓存 + 有界 TTL；OPAQUE state GETDEL；实例身份 /
    角色派生 + `[Instance]` 摘要 + JSON 日志字段；worker Redis 心跳；admin socket websocket；nginx upstreams /
    SSE / 安全头；`walnut_auth_sessions_active` scrape PG 聚合；`deploy/monitoring/`；只读观察 CLI。
  - 双实例真实 PG/Redis 15 测试 + metrics 6（2026-12-17 最终验证）；真实多副本拓扑、LB `real_ip`、socket adapter
    产品决策、staging 演练与 30 天生产观察单列为外部发布门禁（未执行）。
- **桌面 D4b 与客户端/测试残余（AU-17 / AU-22 / AU-23）**：
  - loopback 状态快照 / 只读 IPC / 诊断页 / 发现探测 / 兜底页修复；收口时 `test:loopback` 4/4、desktop 198 /
    admin 328 测试（2026-12-17 最终验证；复审修复后分别为 9 / 209 / 376，见 §11）；真实 LNA 弹窗 / OS 深链 /
    SmartScreen 仍是人工发布门禁。
  - legacy `session_id=NULL` 按 sid 返回 40401；R2-6..12 修复；会话维护契约（`ClientTypeList` / RLS preflight /
    Redis 重试 / SSL-timeout）；启动摘要改 Nest Logger；异常指标路径归一；测试命名 drift 守卫（106 标题）
    - 收口时 `test:security` 39 specs / 321 tests（复审修复后 92 / 805，见 §11）；TS 观察项关闭。
- **最终验证与证据（2026-12-17；本节为修复波次前基线）**：
  - **自动化最终门禁（修复波次前基线）**：server unit / architecture 339 文件 / 3340 passed / 1 skipped；contract 153；admin 328；
    miniapp 530；desktop 198 + `test:loopback` 4/4；mobile-app 207；tooling scripts 1256 passed / 4 skipped、
    release 249；真实 PG/Redis 门禁 API / integration Batch A 21 specs / 199 tests、Batch B 22 specs / 194 tests、
    role API 1/8、server-e2e 5 specs / 46 passed / 3 skipped、`test:security` 39 specs / 321 tests；所有隔离 run
    DB0 913 → 913、无 FLUSH；根 types 25/25、lint 25/25 0 errors、format 3931 files、boundaries 25 packages；
    OpenAPI（328 schemas）/ api-types / auth manifest（`handlers=258` / `controllers=58` /
    `sourceDigest=sha256:7502bab5…`）双跑一致，生成物已随 26 个本地提交 `eb8ee611..b34d55f5` 提交（未 push）。汇总见
    [最终收口计划 §4](../plans/auth-permission-audit-final-closure-plan.md)（修复后最终读数见 §11）。
  - **三端最终闭环（修复波次前手工基线）**：Web（fresh DB）登录 / CAP / OPAQUE / MFA / Policy Center 筛选修复 1/1 + reset 43 /
    Modes / Exceptions / Simulate / 备用码重生成（no-store、10 码、遮罩、旧码语义 10/10）/ age 23→31→23 /
    signout 20000 与撤销，`pageErrors=0`、`consoleErrors=1`（外部 GSI）、28 截图；Desktop 最新 NSIS 0.2.8
    安装到 `D:\walnut-verify\installed-final`（loopback 47822、诊断页、Policy Center 1/1、备用码 UI、
    signout 20000，12 截图，`pageErrors=0`）；Miniapp 隔离夹具 + 最新构建主包 1.67 MB + 真后端 e2e 1/1
    （41.46s、0 console errors）+ automator 9 截图 + 捕获时 530 单测；MFA trusted-switch 边界如实记录（未伪造）。
    证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`（含 `round1/20261216-evidence/` 历史轮次），
    逐项对账见 [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8。
  - **未执行 / 未声称**：`prepush` / push（本地 commit 已完成 26 个，未 push；复审修复波次未提交）；OS / 真机 / LNA / SmartScreen /
    微信真机人工验收；多副本部署与 staging 演练；30 天墙钟生产观察；旧身份行 / 旧配置清理。三端手工证据为修复波次前基线；
    修复后以完整自动化门禁 + desktop loopback Playwright 复核（见 §11）。
  - 文档 / ADR / 调研 / 索引与门禁结果见
    [夜间任务留痕](../plans/overnight-worklog.md) 2026-12-17 节。

## 11. 2026-12-17 独立多轮复审与修复波次追记（本地工作区，未提交）

> 独立多轮复审（Round 1 五路并行 reviewer + 独立对抗探针；Round 2 复审 / 对抗复跑）发现 P1 / P2
> （无 P0）与残余问题；全部在本地修复波次修复，修复后全量自动化最终门禁通过。逐项证据与最终读数见
> [最终收口计划 §7](../plans/auth-permission-audit-final-closure-plan.md)、
> [决策 O-27](../plans/auth-module-audit-2026-12-15-decisions.md) 与
> [夜间任务留痕](../plans/overnight-worklog.md) 2026-12-17 节。

- **缓存 / 投影 fail-closed**：`APP:SETTING` getters 形状校验 + failClosed 默认；extract / 单键投影共享
  Redis 锁；投影失败本地 fail-closed overlay / 广播 / 有界重试；Lua merge 保留 TTL；`FunctionalGuard`
  校验迁移安全键完整 auth 对象 schema（部分对象 `{"authEnable":1}` → 50301，通用前端键仍缺省放行）；
  fresh-seed 默认值仍来自 Policy Center 投影。
- **Policy Center**：mode 读失败 → `readFailed` / preview 基线；部分对象调参默认补齐、安全门控缺失
  failClosed；simulate 非数组 / 嵌套非法输入 → 40099；179363 回填非法旧值持久化 `failClosedValue`、
  合法迁移、已有行优先、幂等、DOWN no-op；WeChat capability fallback `newUserSignup=0`。
- **身份 / 登出**：identity check / send-code 复用 OTP `sendEnable` / 滥用 / 日预算 / visitor / 限流；
  `/check` 统一接受（无存在性 oracle、被抑制目标不发码、中性文案 + 计时缓解）；keep-one advisory lock
  覆盖 update / status / unbind / unbindOAuth；`gender: null` → 40000；signout 原生 CAP / Origin 需核实
  RT 行 + 设备 + 非 cookie 通道（伪造 `x-client-type` 被拒）。
- **TOTP / 备用码**：bind 时间步 claim 防重放；备用码不授予 trusted device（`MfaVerified` WebAuthn 恢复
  trusted / 备用码清除禁用）；bind 串行 + 迁移 179364 去重 / 部分唯一索引 `uq_user_mfa_totp_device`；
  并发不同 ticket 单胜者；备用码重生成 no-store / 审计 / 旧码失效。
- **基础设施**：Redis 有界 connect / quit / destroy；事件总线 stop/start 竞态守卫 / 重连 handler 保留；
  运行期 tunable 热重应用；CAP file 共享卷不保证多副本安全 / TTL 校验 / Redis 超时语义；OPAQUE
  `takeStrict` Redis 错误 → 50002；IP 黑名单锁 / RMW / 去重 / 缓存；会话维护迁移 179362 pending 标记 +
  游标收敛（>1000 行）；worker 心跳指标 + 逐 series Missing/Stale 告警；cleanup 指标标签 `cleanup_job`；
  nginx `/w/v1` SSE；角色 memo bypass / 失效；after-commit 嵌套组合；监控表达式测试；
  `deploy/monitoring/{prometheus.yml,alerts.yml,dashboard.json}`。
- **客户端**：admin socket `auth` payload + 服务端 `handshake.auth` 回落 / 安全校验；`MfaVerified`
  WebAuthn trusted 恢复 / 备用码清理禁用；desktop 剪贴板仅真实 loopback origin（回退 / dev 拒绝）、
  内部 deep-link bridge、诊断本地化、确定性探测 / 配置隔离；miniapp Wot event normalizer 应用到 MFA /
  password / profile / login、setup-required 会话撤销 / 清态 / 停留登录、profile 加载失败 / dirty / reload
  守卫、legal `requiresAuth:false` 守卫、keepalive 注释如实；mobile MFA 5 路径 `x-refresh-token`、40102
  MFA→登录、secure storage flush await / 持久化验证、新增 `/profile` 路由 / 视图 / API + 测试；admin
  identity-check 中性文案。
- **测试 / 迁移**：`test:security` 扩面 **39 → 92 specs（805 tests）**；`auth-security-suite.drift.spec.ts`
  覆盖 integration specs；命名守卫修复 roots / `int-spec` 且 allowlist 归零；多实例测试 scoped Redis
  client kill + 非 DB0 fail-fast；新增迁移 `179362` SessionMaintenanceRetry、`179363` PolicyCenterBackfill、
  `179364` TotpBindUnique 及 PG 集成 / 迁移测试。
- **最终验证读数（当前树快照）**：server unit / architecture **348 文件通过 / 1 skipped，3477 tests passed /
  1 skipped**；contract 153；admin **42 / 376**；miniapp **54 / 542** + runtime **7 / 25**；mobile **28 / 237**；
  desktop **15 / 209** + `test:loopback` **9**；tooling scripts **1259 passed / 4 skipped**；root types **25/25**、
  root test **30/30**、lint **25/25（0 errors）**；format / boundaries / madge / syncpack / lockfile / workflows /
  secrets / seed / docs 全绿；`test:security` **92 files / 805 tests passed**（DB0 unchanged、无 FLUSH）；定向
  `app-settings-merge` / `redis-lifecycle` / `policy-center.pg` **3 / 7**；变更规格
  `policy-center-app-setting` / `external-oauth` / `guard-matrix` **3 / 73**；server-e2e default/new
  **9 passed / 4 skipped**、**66 passed / 36 skipped**；迁移 179362 / 179363 / 179364 测试通过；OpenAPI
  hash `4ef923f6…` 未变、api-types schema hash `d779393a…` 未变、auth manifest `sourceDigest=sha256:76c50924…`、
  `handlers=258` / `controllers=58` / `missing=0` / `allZero=true`。
- **三端与外部边界**：三端手工证据为修复波次前基线（README 已标注），修复后以完整自动化 + desktop
  loopback Playwright 复核，未重拍手工三端；外部发布门禁（真机 / OS / LNA / SmartScreen / 微信真机、
  多副本部署 / staging、30 天观察、旧行 / 旧配置清理、prepush / push）未执行。
