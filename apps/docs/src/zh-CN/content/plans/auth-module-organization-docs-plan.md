# Auth 模块代码组织、错误码与文档体系梳理计划

> **状态**：计划 · 2026-12-11 · 基线 HEAD `fcbf6e3b`（工作区有其它 Agent 的并行改动，本文件只做计划，不改代码、不 commit/push）。
> **定位**：把 Auth（认证）模块的**代码组织编排、错误码治理、注释与文档体系**拆成可执行批次与机械验收判据。安全语义与批次口径仍以 [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md) 为真源；R1 生产化收口的执行细节以 [Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md) 为准，本文件不重复。
> **读者**：实施 Agent（按批执行）+ 主对话（调度与核验）+ 次日所有者（读遗留）。
> **一句话目标**：在不改变认证/会话/授权运行语义的前提下，让 Auth 的**模块边界可解释、错误码可查可对账、注释只说为什么、文档能随代码实时核对**。
>
> **2026-12-16 执行指针**：**批次 1（错误码目录 / 失真文档回写等）已按 2026-12-12 工作记录交付**，
> 详见 [夜间任务留痕](./overnight-worklog.md) 的 2026-12-12 节；后续状态以
> [遗留台账](./auth-module-audit-2026-12-15-ledger.md) 与 [评审快照](../review/backend/auth-module-audit-2026-12-15.md)
> 为准。本文件保留计划、批次口径与历史验收判据，不作为 2026-12-16 的逐项完成状态台账。

## 1. 状态、基线与范围

### 1.1 基线

- 代码基线：`fcbf6e3b`（2026-12-11）。工作区存在并行改动（`git status` 非空），实施前必须先核对自己的文件面是否与他人重叠，**不要整文件覆盖**。
- 文档基线：[Auth 路线图](../roadmap/auth.md)（其页头写的是 `36913b81` 之后的提交链）、[认证与权限复审快照](../review/backend/auth-audit-2026-12-11.md)（`c5763841` 基线，结论按当时保留）、[夜间任务留痕](./overnight-worklog.md)（2026-12-10 / 2026-12-11 两夜）。
- 已存在的 Auth 手册：[权限与安全章节总览](../backend/permissions/index.md)（登录、令牌、数据库变更、MFA、请求安全、授权、数据权限、审计、排障等专题页）与深潜页[认证全链](../backend/modules/auth.md)。本计划**不新建平行手册**，只补缺口、去重复、修失真。
- 已运行的基线门禁（本次只读核查，见 §9）：`pnpm -C apps/server madge` 报告 `No circular dependency found`；lint 分层规则（ADR 0022）在 `apps/server/eslint.config.ts` 里机械守 lib 之间的依赖方向。

### 1.2 与其它文档/计划的分工

| 文档                                                                                   | 回答什么                                             | 与本计划的关系                                      |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| [Auth 路线图](../roadmap/auth.md)                                                      | 中长期还差什么、按什么顺序做                         | 本计划只做「组织/错误码/注释/文档」，不新增安全能力 |
| [多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)                          | 批次、决策 D1-D6、已落地进度与偏差                   | 本计划不改变其批次口径；冲突时以它为准              |
| [Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md)                   | 强制开关、key ring/kid、step-up、AT 内存化、运维收口 | 文件面有交叠（配置/守卫/文档），实施时按 §10 串行   |
| [夜间任务留痕](./overnight-worklog.md)                                                 | 做了什么、谁做的、遗留 W-xx                          | 本计划完成后按 §11 模板追加，不改历史行             |
| [认证全链](../backend/modules/auth.md) / [权限与安全](../backend/permissions/index.md) | 现状实现与安全域串联                                 | 本计划的主要修改对象；保留「深潜页 + 专题页」分工   |

### 1.3 范围

**做**：

1. **代码组织编排**：盘点 `libs/auth` 子模块职责、依赖方向、公共端口与模块注册；给出「保持现状 vs 重构」判据与低风险收口项；高风险改动只给分阶段方案，不在本计划内大拆。
2. **错误码体系**：以 `40099` 与 `40100-40124` 为范围，盘点语义、抛出点、`meta`、i18n、前端映射；建立可维护的错误码目录；明确去重/保留/废弃口径与新增流程。
3. **注释与文档**：清理过期/临时注释（含 lint 覆盖不到的 `.d.ts`），统一「为什么」注释；补整体架构图、关键流程图、数据流转（表/缓存键/队列/事件/cron）、子模块索引与缺口页、失败模式、测试覆盖、ADR 关联。
4. **测试与门禁**：文档四道门禁 + 代码 unit/API/integration + 错误码 parity + 循环依赖/边界。

**不做**：

- 不改认证/会话/授权运行语义，不改错误码数值，不改表结构，不新增全局 `APP_GUARD`。
- 不引入 Sa-Token / Casbin / OpenFGA 等新框架；不重写 OPAQUE、签名、CAP、数据权限。
- 不把 [认证全链](../backend/modules/auth.md) 整页重写为「新手册」；也不复制已有专题页内容。
- 不在本计划内做 `refresh.shared.service.ts` 的大拆分、`SysAuthModule` 改名、`auth_client_policy` CRUD。

### 1.4 口径与写法约定

- **「OS 模块」在本计划中一律指 Auth（认证）模块**，不涉及 Electron/系统 OS。
- **「组织」** = 目录、命名、端口、模块注册、依赖方向与公共导出面；不含业务逻辑重写。
- **「实时文档」** = 与代码同源的现状文档：页头写基线，正文写「真源符号」，关键源码用 `// LINK` 指回文档锚点；不是自动生成文档，也不追求把代码注释搬进文档。
- **不写会腐烂的计数**：controller 数量、页面数量、用例数量、端点数量都不写死；用「清单以某个文件/某个数组为准」表达。错误码用连续区段 `40100-40124` 表达，属于稳定协议而非计数。
- **新增文件路径的写法**：本计划中「建议新增」的文件用**不加反引号的完整路径**（如 apps/docs/src/zh-CN/content/backend/permissions/error-codes.md）。原因：`lint:docs-refs` 只校验反引号里的现存路径，提前写成反引号会让门禁红；文件创建后应改回反引号并删除本注记。

## 2. 子模块清单与依赖图

### 2.1 `libs/auth` 子模块清单

> 目录均相对 `apps/server/libs/auth/src/`。职责按代码现状归纳；「关键 provider」只列该子模块对外真正被注入的类/函数，不列内部私有类。

#### 2.1.1 核心令牌与会话

| 子模块   | 目录 / 关键文件                                                                                                               | 职责                                                                                                       | 关键 provider / 纯函数                                                                                             | auth 内出边                                                              | auth 内入边                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------ |
| jwt      | `modules/jwt/`（`jwt-access.strategy.ts`、`jwt-access.guard.ts`、`access-payload.validator.ts`）                              | AT 验签、会话存在性、绝对上限、realm/clientType、`av` 与实时快照校验；HTTP 与 WS/心跳共用 validator        | `JwtAccessTokenStrategy`、`JwtAccessGuard`、`validateAccessPayload`                                                | session、client                                                          | auth.module、guards（APP_GUARD）、socket         |
| session  | `modules/session/`（`session.service.ts`、`session-management.service.ts`、`session-management.dto.ts`）                      | Redis 会话（sessionKey 哈希、realm/clientType/绝对上限）、TTL 触碰、按 sid/端撤销、会话列表/踢人/全端登出  | `AuthSessionService`、`AuthSessionManagementService`                                                               | 无（只依赖 cache/token/const）                                           | jwt、refresh/shared、signout、controllers        |
| refresh  | `modules/refresh/`（`entity/`、`repo/`、`shared/refresh.shared.service.ts`、`refresh.strategy.ts`、`refresh-entry.guard.ts`） | RT 行存储、轮换（revoke-and-insert）、reuse detection、绝对上限、端级新登录策略、MFA 轮换入口闸、过期清理  | `AuthRefreshSharedService`、`AuthRefreshRepositoryService`、`JwtRefreshStrategy`、`AuthRefreshEntryGuard`          | session、client、audit、shared/log-privacy                               | shared、mfa.post、signout、controllers           |
| client   | `modules/client/`（`client-context.ts`、`client-policy.service.ts`、`entity/`、`repo/`）                                      | 请求端上下文解析（header/body/query/默认）、realm 映射、入口白名单、`auth_client_policy` 读取与 cache      | `resolveClientContext`、`shouldExposeRefreshTokenInBody`、`assertEndpointClientAllowed`、`AuthClientPolicyService` | 无（exceptions/contract/db）                                             | jwt、shared、refresh/shared、login strategies    |
| shared   | `modules/shared/`（`shared.service.ts`、`log-privacy.ts`、`welcome/`）                                                        | `generateAuthTokens` 一次性装配（策略、会话、AT、RT、设备绑定、解锁、快照、审计）；日志摘要；欢迎邮件/短信 | `AuthSharedService`、`digestLogIdentifier`、`SharedWelcomeService`                                                 | refresh/shared、session、audit、client                                   | otp、google、oauth、opaque/core                  |
| cookie   | `modules/cookie/cookie.service.ts`                                                                                            | `RT_JTI` cookie 的写入（maxAge 取 RT TTL）；底层委托 `libs/cookie`                                         | `AuthCookieService`                                                                                                | token、libs/cookie                                                       | mfa.module、refresh.module、auth-http.module     |
| audit    | `modules/audit/auth-audit.service.ts`                                                                                         | 认证/会话领域事件的结构化日志与进程内计数；不新增表/基础设施                                               | `AuthAuditService`、`WalnutAdminAuthAuditEvent`                                                                    | 无                                                                       | refresh/shared、mfa.post、signout、shared        |
| signout  | `modules/signout/signout.service.ts`、`types.d.ts`                                                                            | 四类登出：主动退出、踢其他设备、管理员踢人、安全策略全撤；撤 RT + 删会话 + 清权限/数据权限/风险缓存        | `AuthSignoutService`                                                                                               | refresh/shared、session、audit、system（menu）+ 注入端口（risk/monitor） | auth.service、opaque/admin、password、app-domain |
| password | `modules/password/`（`auth-password.service.ts`、`reauth.setting.service.ts`）                                                | 再认证 ticket（OPAQUE 旧口令 / OTP 本人身份）、忘记口令 resetToken、一次性消费与全端下线                   | `AuthPasswordService`、`ReauthSettingService`                                                                      | opaque/core、otp/shared、signout                                         | opaque/user、auth-http.module                    |
| mfa      | `modules/mfa/`（`mfa.service.ts`、`mfa.post.service.ts`、`mfa.dto.ts`）                                                       | MFA status/verify、一次性 ticket 消费、设备信任、verified 缓存、RT 轮换                                    | `AuthMfaService`、`AuthMfaPostVerificationService`                                                                 | refresh/shared、audit、identity（模块另 import shared/cookie）           | auth-http.module、identity（端口实现）           |

#### 2.1.2 登录通道

| 子模块       | 目录 / 关键文件                                                                                     | 职责                                                                                       | 关键 provider                                                        | auth 内出边                                   |
| ------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------- |
| opaque/core  | `modules/opaque/core/`（`opaque.core.service.ts`）                                                  | OPAQUE 协议服务端：login start/finish、注册、改密；口令不落明文；按 userId upsert identity | `AuthOpaqueCoreService`                                              | shared、client（type）                        |
| opaque/user  | `modules/opaque/user/`（`opaque.user.service.ts`、`opaque.user.strategy.ts`）                       | 用户自助 login/register/change-password/reauth/forget 的编排与 strategy                    | `AuthOpaqueUserService`、`AuthOpaqueUserStrategy`                    | core、password、shared、signout               |
| opaque/admin | `modules/opaque/admin/`（`opaque.admin.service.ts`）                                                | 管理员改密/清密：数据权限天花板 + 目标高角色保护 + 全端下线                                | `AuthOpaqueAdminService`                                             | core、signout、system（DataScopeService）     |
| otp          | `modules/otp/`（`otp.service.ts`、`otp.setting.service.ts`、`shared/`、`guard/`、`const/`、`dto/`） | 邮箱/短信验证码发送、校验、自动注册、purpose 绑定、原子消费/限次、动态 throttle            | `OtpService`、`OtpSettingService`、`OtpStrategy`、`OtpSharedService` | shared、welcome、client、identity、mailer/sms |
| google       | `modules/google/`（`google.service.ts`、`google.strategy.ts`）                                      | Google FedCM：远程 JWKS、RS256、`email_verified`；已绑定 → 同邮箱复用 → 按开关建号         | `AuthGoogleService`、`AuthGoogleStrategy`                            | shared、welcome、client                       |
| oauth/gitee  | `modules/oauth/gitee/`（`gitee.service.ts`、`gitee.strategy.ts`、`strategy.ts`）                    | Gitee 授权码登录：state 签名/一次性/设备绑定、邮箱冲突拒绝、SSE 投递                       | `OAuthGiteeService`、`OAuthGiteeStrategy`                            | shared、welcome、oauth/shared                 |
| oauth/github | `modules/oauth/github/`（`github.service.ts`、`github.strategy.ts`、`strategy.ts`）                 | GitHub 授权码登录：同上                                                                    | `OAuthGitHubService`、`OAuthGitHubStrategy`                          | shared、welcome、oauth/shared                 |
| oauth/shared | `modules/oauth/shared/oauth-state.service.ts`                                                       | OAuth `state` 一次性 nonce、签名、设备绑定                                                 | `OAuthStateService`                                                  | 无（cache/exceptions）                        |

#### 2.1.3 组合根与 app 层

| 位置                                                        | 职责                                                                                   | 关键点                                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `apps/server/libs/auth/src/auth.module.ts`                  | `SysAuthModule` 聚合数据面；导出子模块                                                 | 名字与 `Auth*` 命名不一致；把 `SysMenuSharedModule` 再导出（外部消费方待核实，见 §3.2） |
| `apps/server/libs/auth/src/auth.ports.ts`                   | 反转依赖端口：风险缓存清理（security）、在线监控踢人（app monitor）                    | 绑定跟随实现层；缺绑定启动期 DI 报错                                                    |
| `apps/server/apps/api/src/modules/auth/auth-http.module.ts` | HTTP 组合根：controller + passport mixin guard + origin guard + refresh entry guard    | controller 清单**以本文件的 `controllers` 数组为准**，不在文档/注释里写数量             |
| `apps/server/apps/api/src/modules/auth/` 下的 controller    | auth / refresh / session / otp / google / opaque user/admin / mfa / oauth gitee/github | controller 依赖 wire DTO、param decorator、guards；下沉 lib 会形成 lib → app 反向依赖   |
| `apps/server/libs/guards/src/`                              | 全局守卫链与授权端口（`AuthorizationProvider` / `PermissionMatcher`）                  | guards → auth（SignGuard 用 `AuthSessionService`），auth 不得 import guards（否则环）   |

### 2.2 外部边界与依赖方向

> 方向真源：[ADR 0022](../adr/0022-backend-lib-layering-and-composition-roots.md) 与 `apps/server/eslint.config.ts` 的分层名单。箭头 = 「imports」。

```mermaid
flowchart TB
  subgraph APP["app 组合根"]
    HTTP["auth-http.module.ts\ncontroller + passport mixin guard"]
  end
  subgraph AUTH["libs/auth（领域域）"]
    JWT["jwt"]
    SESSION["session"]
    REFRESH["refresh"]
    CLIENT["client"]
    SHARED["shared"]
    SIGNOUT["signout"]
    PASSWORD["password"]
    MFA["mfa"]
    LOGIN["opaque / otp / google / oauth"]
  end
  subgraph DOWN["下层 libs"]
    IDENTITY["identity\n用户 / 设备 / MFA / OAuth"]
    SYSTEM["system\n菜单 / 角色 / 数据权限 / 设备"]
    TOKEN["token\nAT 签发与配置"]
    CACHE["cache\n域缓存（opaque/verifyCode/mfa/authz）"]
    COOKIE["cookie\n技术 cookie"]
    DB["db / repository"]
  end
  subgraph UP["上层 libs"]
    GUARDS["guards\n全局守卫 / 授权 Provider"]
    SECURITY["security\nrisk / sensitive / sign / cap"]
    APPDOMAIN["app-domain\nmonitor / error / setting"]
  end
  HTTP --> JWT
  HTTP --> REFRESH
  HTTP --> SESSION
  HTTP --> MFA
  HTTP --> LOGIN
  HTTP --> SHARED
  HTTP --> SIGNOUT
  JWT --> SESSION
  JWT --> CLIENT
  REFRESH --> SESSION
  REFRESH --> CLIENT
  REFRESH --> SHARED
  SHARED --> REFRESH
  SHARED --> SESSION
  SHARED --> CLIENT
  SIGNOUT --> REFRESH
  SIGNOUT --> SESSION
  PASSWORD --> LOGIN
  PASSWORD --> SIGNOUT
  LOGIN --> SHARED
  LOGIN --> CLIENT
  AUTH --> IDENTITY
  AUTH --> SYSTEM
  AUTH --> TOKEN
  AUTH --> CACHE
  AUTH --> COOKIE
  AUTH --> DB
  GUARDS --> AUTH
  GUARDS --> IDENTITY
  GUARDS --> SYSTEM
  GUARDS --> SECURITY
  SECURITY --> AUTH
  APPDOMAIN --> AUTH
```

**边界要点**：

- **auth → guards 是禁止边**。`libs/auth/src/index.ts` 顶部注释已写明原因：passport mixin guard 继承 guards 的 `AuthGuard`，而 guards 的 `SignGuard` 又依赖 auth 的 `AuthSessionService`；下沉会形成环。因此 controller 与 mixin guard 留在 app 组合根。
- **auth → security 是禁止边**。登出后的风险缓存清理与 socket 踢人走 `auth.ports.ts` 的注入端口；security/app-domain 反向实现并绑定。
- **auth → system 是允许边**，真实用途集中在：`SysMenuSharedService`（`/auth/permissions` 与登出后的权限缓存清理）和 `SysDeviceRepositoryService`（refresh 的设备封禁/锁定兜底）。两者都是「auth 上层消费 system 能力」，不构成反向依赖。
- **identity 的设备端口已存在但不覆盖 `banned`/`locked`**：`WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE` 的 `IIdentityDeviceRow` 只有 `deviceId/deviceName/deviceInfo/locationInfo`；refresh 的 `assertDeviceUsable` 需要 `banned`/`locked`，所以暂时仍直连 `SysDeviceRepositoryService`。这是「端口未覆盖」而非「绕端口」，见 §3.2 的裁决。
- **cache 的域缓存**（opaque / verifyCode / mfa / authz / device）是 D12 登记过的技术层域形状缓存，不迁回 auth；键前缀在 `libs/const/src/app/cache.ts` 登记。

### 2.3 基线机械结论

| 检查                           | 命令 / 真源                                                                       | 基线结论                                                    |
| ------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 循环依赖（server apps + libs） | `pnpm -C apps/server madge`                                                       | `No circular dependency found`                              |
| lib 分层方向                   | `apps/server/eslint.config.ts` 的 `layer(...)` + `lib-registration.drift.spec.ts` | 机械守；auth 在 system 之上、guards 之下                    |
| 公共导出面                     | `apps/server/libs/auth/src/index.ts`                                              | 宽 barrel：module/service/strategy/DTO/entity/repo 全量导出 |
| app/lib 反向依赖               | ESLint `libs-boundary`（`libs/**` 禁 `@/*`）                                      | 编译前拦截                                                  |
| 错误码 ↔ 异常类 ↔ 演示端点     | `error-map.drift.spec.ts` + `contract:i18n` + contract 快照                       | 当前一致；但目录页与文档未形成单一真源                      |

## 3. 组织调整建议（保留 / 重构判据）

### 3.1 判据

| 判据                                 | 结论「保持」                         | 结论「重构」                                   |
| ------------------------------------ | ------------------------------------ | ---------------------------------------------- |
| 是否改变运行语义                     | 不改变                               | 改变（需要迁移/开关/回滚方案）                 |
| 重复是否已稳定出现第三次             | 两处相似（如 gitee/github）          | 第三处出现，或已有两处开始漂移                 |
| 是否存在现成公共端口                 | 端口已存在但字段不足 → 先补端口      | 无端口且消费方 ≥ 2 → 先立端口再搬              |
| 文件是否只有一个变化理由             | 是（如 RT 生命周期）                 | 否（如「轮换 + 撤销 + 策略」三类变更互不相干） |
| 是否有 characterization/集成测试兜底 | 有，且能在改动前跑绿                 | 没有 → 先补测试，不搬代码                      |
| 影响面                               | 单文件/单模块，可 revert 一个 commit | 跨 lib / 跨端协议 / 表结构 → 必须分阶段        |

### 3.2 逐项裁决

| ID   | 事项                                                                                                                                | 裁决                          | 批次   | 理由 / 验收                                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| O-1  | 过期计数与批次标记（`index.ts` 的「九个 auth 子目录」、app `auth.module.ts` 的「9 个 controller」、`signout/types.d.ts` 的 `P1-5`） | **调整**（只改注释）          | 批次 1 | 计数已腐烂；改为「清单以 `auth-http.module.ts` 的 controllers 数组 / 本文件导出列表为准」。验收：`pnpm lint` 绿，人工复核注释无计数。              |
| O-2  | `// TODO identifier`（`risk.guard.ts`）                                                                                             | **调整**（写明触发条件/去向） | 批次 1 | 裸 TODO 无 owner/触发条件；改为指向具体文档锚点或删除。验收：用 `rg` 搜 TODO/FIXME，相关目录只剩带说明的条目。                                     |
| O-3  | 公共导出面宽 barrel（entity/repo 也导出）                                                                                           | **保持**（先文档化）          | 批次 2 | 收窄会牵动 app 与测试的大量 import；先用「子模块索引」标出哪些是公共端口、哪些是内部实现。触发条件：出现跨 lib 直接 import entity/repo。           |
| O-4  | `SysAuthModule` 把 `SysMenuSharedModule` 再导出                                                                                     | **待核实后收口**（可选）      | 批次 1 | 当前未发现外部消费方；若确认无消费方，删除该 export 并跑 auth/DI 用例。风险低、回滚一个 commit。                                                   |
| O-5  | `SysAuthModule` 命名与 `Auth*Module` 不一致                                                                                         | **保持**                      | —      | 改名会牵动 `@walnut-server/auth` 的公开符号与 app 组合根；收益只是命名整齐，判据不成立。                                                           |
| O-6  | refresh 的 `SysDeviceRepositoryService` 直连                                                                                        | **保持**（登记触发条件）      | —      | identity 设备端口不含 `banned`/`locked`；先扩端口（可选字段 + 双读）再切换，才符合「先立端口再搬」。触发：需要第三处设备状态读或端口自然扩展。     |
| O-7  | `refresh.shared.service.ts` 体量（轮换 / 撤销 / 策略 / transport / MFA 调用者绑定）                                                 | **保持，不拆分**              | —      | 变化理由都围绕 RT 生命周期；拆分需先有 characterization 测试与调用方迁移。触发条件：出现第二类独立变更（如 key ring/kid 进轮换）且单文件继续膨胀。 |
| O-8  | gitee / github service 近重复                                                                                                       | **保持**（第三处出现再抽）    | —      | 两处相似但各自绑定 provider 词汇与邮箱策略；抽象会引入泛型回调，收益低于维护成本。触发：新增第三个 OAuth provider。                                |
| O-9  | Google 与 gitee/github 的账号解析策略差异（同邮箱复用 vs 拒绝）                                                                     | **保持 + 文档化**             | 批次 1 | 这是刻意差异（Google 的 `email_verified` 已证明邮箱所有权）；错误码目录/子模块页要写清，避免被当成 bug 改掉。                                      |
| O-10 | `shared/welcome` 与认证令牌无关                                                                                                     | **保持**（登记候选）          | —      | 欢迎邮件/短信当前显式下线；若复活，应走 identity 的通知端口，而不是 auth 自己发。                                                                  |
| O-11 | `auth.service.ts` 的 `getSecretKeys`（vendor.baidu）                                                                                | **保持**（登记）              | —      | 它是 app 密钥端点的一部分，不是认证；迁移会改 controller 依赖面。触发：密钥端点独立成模块时一并搬。                                                |
| O-12 | auth 内部模块级依赖顺序（audit/client/session ↔ shared/refresh/signout/login）                                                      | **文档化 + 可选 drift spec**  | 批次 2 | 当前无环；但「login 通道不得被 shared/refresh 反向 import」「jwt 不得 import login 通道」这类层内规则没有机械守卫。是否加 spec 见 §12。            |

### 3.3 高风险改动的分阶段方式（若将来触发）

以「拆分 `refresh.shared.service.ts`」为例，**不在本计划执行**，只留可复用的分阶段模板：

1. **阶段 0（只加测试）**：为 `getNewAccessToken`、`generateRefreshToken`、`applyNewLoginPolicy`、reuse/绝对过期路径补 characterization 测试（真实 PG/Redis），锁定当前行为与事务边界。
2. **阶段 1（只抽纯函数）**：先把宽限期判定、响应体是否回 jti、撤销范围计算抽成纯函数（已有 `shouldExposeRefreshTokenInBody` 先例），调用方不变。
3. **阶段 2（移动服务）**：按「轮换 / 撤销 / 策略」拆服务，保留原 service 作为门面委托；同一 commit 内不改行为。
4. **阶段 3（删门面）**：全部调用方迁移后删除旧入口；每阶段独立 commit、独立回滚。

**判据**：任一阶段不能让 `pnpm -C apps/server test` 与 auth API/integration 子集同时绿，就停在上一阶段，不继续。

## 4. 错误码目录与映射

### 4.1 范围与真源

- contract 真源：`packages/platform-any/contract/src/response-code.ts`（数值与常量名）。
- 异常类真源：`apps/server/libs/exceptions/src/business/auth.ts`（认证/会话相关）与 `apps/server/libs/exceptions/src/base/400.ts`（参数类）。
- i18n 真源：`apps/server/apps/api/src/i18n/{zh_CN,en_US}/response.json`；生成物 `apps/server/libs/types/src/i18n.generated.d.ts`。
- 前端映射：`packages/platform-web/client/src/auth-error.ts`（终态判定）与 `apps/admin/src/utils/http/interceptors/response/interceptor.ts`（刷新/登出/重放）。
- 现有守护：`contract:i18n`（JSON ↔ 生成物 ↔ contract 码覆盖）、`error-map.drift.spec.ts`（enum ↔ 演示端点 ErrorMap 且类实例化后 `errCode` 对齐）、contract 快照（数值变更会 diff）。

### 4.2 认证/会话错误码目录（40100-40124）

> 「生产抛出点」只列主要模块/类；同一码可能在多个守卫/服务出现。`meta` 只允许服务端可验证的枚举/计数，不含 jti、验证码、口令或 PII。

| 码    | 常量                                           | 语义（什么时候出现）                                                                        | 主要生产抛出点                                                          | `meta`                                       | 客户端动作                                     |
| ----- | ---------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------- |
| 40099 | `BAD_REQUEST_DATA_ERROR`                       | 通用请求参数错误；`clientType` 非法（不是合法枚举值）也走这里                               | `resolveClientContext`、参数 pipe、各 controller                        | 无                                           | 修正请求参数；不要重试                         |
| 40100 | `UNAUTHORIZED`                                 | 未认证（通用基类）；**当前无独立生产抛出点**，仅作异常基类/演示端点                         | 无（保留码）                                                            | 无                                           | 按未认证处理；实际链路由更具体的 401xx 覆盖    |
| 40101 | `UNAUTHORIZED_ACCESS_TOKEN_EXPIRED`            | AT 过期，或 Redis 会话键不存在（登出/踢人/按 sid 撤会话后旧 AT）                            | `JwtAccessStrategy`、`JwtAccessGuard`、refresh 入口、MFA controller     | 无                                           | 先 `POST /auth/refresh`；失败再重登            |
| 40102 | `UNAUTHORIZED_REFRESH_TOKEN_EXPIRED`           | RT 行不存在/已撤销/设备不匹配/sid 不匹配；reuse 宽限期内也走这里                            | `JwtRefreshStrategy`、`AuthRefreshSharedService`                        | `{ revokeReason? }`（墓碑，枚举值）          | 重新登录；按 `revokeReason` 提示被顶/被踢      |
| 40103 | `UNAUTHORIZED_INVALID_CREDENTIALS`             | 用户名/口令错误；OPAQUE client-error；锁屏兜底验证失败                                      | OPAQUE 登录/改密、lock 验证                                             | `{ failCount, retryAfterSec? }`（锁屏）      | 提示错误；显示倒计时                           |
| 40104 | `UNAUTHORIZED_ACCOUNT_BANNED`                  | 账号状态被禁止登录                                                                          | `SysUserSharedService` 登录 payload 组装/状态检查                       | 无                                           | 联系管理员；不要自动重试                       |
| 40105 | `UNAUTHORIZED_NO_PERMISSION`                   | 权限串不匹配；visitor 写动作；`VisitorDeny`；数据权限天花板/目标高角色保护                  | `PermissionGuard`、`DataScopeService`、设备控制器角色策略               | 无                                           | 不要刷新；提示无权限/联系管理员                |
| 40106 | `UNAUTHORIZED_NO_ROLE_PERMISSION`              | 角色不满足（`@HasRole`，含 SWITCH/AND）                                                     | `RolesGuard`                                                            | 无                                           | 提示角色不足；必要时切换角色                   |
| 40107 | `UNAUTHORIZED_OAUTH_FAILED`                    | OAuth/IdP 校验失败；**当前主要来自 Google strategy**；gitee/github 的回调失败走 40000/40108 | `AuthGoogleStrategy`                                                    | 无                                           | 重新发起登录；不要刷新 AT                      |
| 40108 | `UNAUTHORIZED_SIGNUP_BANNED`                   | 系统禁止注册：OTP/OAuth/Google 新用户建号被拒；app realm 自助注册在建号前拒绝               | `OtpService`、Google/Gitee/GitHub service、`SysUserSharedService`       | 无                                           | 提示未开放注册；不要重试                       |
| 40109 | `UNAUTHORIZED_DUPLICATE_AUTH`                  | 同 `(user, device, clientType)` 已有现役 RT；或超过 `max_sessions`/不允许并发               | `AuthRefreshSharedService.generateRefreshToken` / `applyNewLoginPolicy` | 无                                           | 先登出或换设备/端；按策略提示                  |
| 40110 | `UNAUTHORIZED_SIGNOUT_FAILED`                  | 登出失败；**当前无生产抛出点**，仅保留码与演示端点                                          | 无（保留码）                                                            | 无                                           | 按登出失败处理；可重试                         |
| 40111 | `UNAUTHORIZED_BOT_VERIFY_FAILED`               | CAP 人机验证失败                                                                            | `CapGuard`                                                              | 无                                           | 重新完成人机验证                               |
| 40112 | `UNAUTHORIZED_INVALID_SIGNATURE`               | 请求签名无效（双因子 HMAC/AES 链路）                                                        | `SignGuard`                                                             | 无                                           | 重新握手（`/security/sign/initial` + aes-key） |
| 40113 | `UNAUTHORIZED_EXPIRED_SIGNATURE`               | 签名过期/时间窗越界                                                                         | `SignGuard`                                                             | 无                                           | 重新握手                                       |
| 40114 | `UNAUTHORIZED_MFA_REQUIRED`                    | 需要 MFA 但未完成（guard 层）                                                               | `MfaGuard`                                                              | 无                                           | 走 MFA 绑定/验证                               |
| 40115 | `UNAUTHORIZED_MFA_VERIFY_FAILED`               | MFA 验证失败/无 ticket/换绑未证明既有因子                                                   | `MfaGuard`、`AuthMfaService`、`mfa.policy.service`                      | 无                                           | 重新走第二因子；不要重复提交同一 ticket        |
| 40116 | `UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED`    | 需要人机交互（CAP 挑战）                                                                    | `CapGuard`                                                              | 无                                           | 拉 CAP 挑战并完成                              |
| 40117 | `UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED`        | CAP 需要刷新                                                                                | `CapGuard`                                                              | 无                                           | 刷新 CAP 后重试                                |
| 40118 | `UNAUTHORIZED_ACCOUNT_LOCKED`                  | 账号被锁定                                                                                  | `LockGuard`                                                             | 无                                           | 提示锁定与解锁方式                             |
| 40119 | `UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED` | 敏感操作需要二次验证                                                                        | `SensitiveGuard`                                                        | `{ level, operationType, availableMethods }` | 弹二次验证；成功后由拦截器重放原请求           |
| 40120 | `UNAUTHORIZED_AUTHZ_VERSION_STALE`             | `av` 落后：角色/状态/软删/改密/全端登出后旧 AT 不再匹配                                     | `JwtAccessStrategy`、`AuthSharedService`、refresh                       | 无                                           | 强制刷新；不要直接重登（先刷新）               |
| 40121 | `UNAUTHORIZED_CLIENT_MISMATCH`                 | AT/RT 的 realm/clientType 与会话记录/RT 行/入口声明不一致（强制开关开启时）                 | `JwtAccessStrategy`、`validateAccessPayload`、refresh、WS               | 无                                           | 换正确的端重新登录，不要刷新                   |
| 40122 | `UNAUTHORIZED_CLIENT_NOT_ALLOWED`              | 登录入口/端点不允许该 clientType；策略行 `status=false`                                     | `resolveClientContext` 调用方、`AuthClientPolicyService`/refresh        | 无                                           | 换允许的端或联系管理员                         |
| 40123 | `UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED`        | 会话达到绝对期限；滑动 TTL 仍有效也不能续                                                   | `AuthRefreshSharedService`、`AuthSessionService.touchAuthSessionTTL`    | 无                                           | 重新登录；不要刷新                             |
| 40124 | `UNAUTHORIZED_RT_REUSE_DETECTED`               | 旧 RT jti 在宽限期外被重放；已撤销该设备全部会话                                            | `AuthRefreshSharedService`                                              | 无                                           | 重新登录；疑似泄露时提示用户                   |

### 4.3 去重、保留与废弃口径

1. **不重编号、不删码**：40100-40124 已进入 contract 快照、OpenAPI 枚举（`@walnut/api-types`）、i18n、前端终态判定与审计历史；改数值/删常量属于跨端破坏性变更，ROI 不成立。
2. **保留但标注「无生产抛出点」**：`40100`、`40110`。它们仍在演示端点与 contract 中，作为通用/保留语义存在；目录页必须写明，避免读者误以为可以依赖。
3. **`40099` 不新增专用码**：`clientType` 非法本质是请求参数错误；新增 `AUTH_CLIENT_INVALID` 会让客户端多一个分支却无不同动作，违反「码值语义必须改变客户端动作」的判据。
4. **40105 与 40106 的分工写死**：40105 = 权限/数据范围/目标保护；40106 = 角色不满足。两者都是 401 HTTP 语义（沿用现有协议），不改 403。
5. **40102 的墓碑语义**：`meta.revokeReason` 只来自 RT 行的 `revoke_reason` 列，是枚举快照；不得把 jti、设备指纹或用户输入写进 meta。
6. **40107 的边界**：Google id_token 校验失败是 40107；gitee/github 的 state/换码失败是 40000，注册关闭是 40108。若未来客户端要求「所有 OAuth 失败一个码」，再单独评估，不在本计划改。
7. **新增错误码的判据**：只有当「客户端动作不同」（刷新 vs 重登 vs 换端 vs 二次验证）或「服务端撤销范围不同」时才新增；否则复用既有码 + `meta`。新增流程见 §4.4。

### 4.4 新增错误码流程（门禁清单）

1. `packages/platform-any/contract/src/response-code.ts` 增加值 + 注释（语义 + 客户端动作）。
2. 更新 contract 快照（快照 diff 属预期，需在 PR 说明）。
3. `apps/server/apps/api/src/i18n/zh_CN/response.json` 与 `en_US/response.json` 同步加键；跑 `pnpm walnut contract:i18n`。
4. `apps/server/libs/exceptions/src/business/auth.ts` 加异常类（或复用基类）。
5. `apps/server/libs/app-domain/src/error/error.controller.ts` 的 `ErrorMap` 加映射；跑 `error-map.drift.spec.ts`。
6. 前端：`packages/platform-web/client/src/auth-error.ts` 判定是否终态；admin 拦截器是否需要分支。
7. 文档：错误码目录页加行；若涉及新流程，补到对应专题页的「失败模式」段。
8. 测试：至少一条 API 用例断言 `body.code`，以及一条「客户端动作」单测（若改了前端映射）。

### 4.5 前端映射现状

| 位置                                                             | 作用                                                                             | 现状                                                               |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `packages/platform-web/client/src/auth-error.ts`                 | `TERMINAL_AUTH_ERROR_CODES`（40121/40122/40123/40124）与「是否调服务端 signout」 | 已覆盖；40121/40122 调服务端 signout，40123/40124 只本地登出       |
| `apps/admin/src/utils/http/interceptors/response/interceptor.ts` | 40101/40102/40120 刷新/重登；40119 弹窗重放；40121-40124 终态                    | 已覆盖；40120 与 40101 同路径刷新                                  |
| `apps/miniapp/src/http/axios-client.ts`                          | 小程序刷新链                                                                     | 仅识别 40101；40120-40124 的端侧终态仍属端侧批次（见路线图 R4/R5） |

## 5. 文档清单（架构 / 流程图 / 数据流 / 子模块）

### 5.1 现有文档盘点

| 文档                                                                   | 覆盖什么                                                    | 状态 / 缺口                                                                                                                                             |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [权限与安全总览](../backend/permissions/index.md)                      | 模块地图、三维身份、真源矩阵、缓存分层、状态表              | **有失真**：§6 仍写「OAuth/Google 的 clientType 未接线」，与 HEAD 代码（OAuth 三入口已 `resolveClientContext`）冲突；§7 的「只剩…等少数项」是计数式表述 |
| [登录与账号域](../backend/permissions/login-account.md)                | OPAQUE/OTP/Google/Gitee/GitHub、账号/身份/OAuth、登录流程图 | 基本完整；需补「账号解析优先级」与「错误码目录」互链；`AUTH:REAUTH_TICKET` 键漏写 `sid` 段（实际键含 sessionId）                                        |
| [Token 与会话](../backend/permissions/token-session.md)                | AT/RT payload、刷新轮换、会话管理、撤销矩阵                 | 基本完整；需补「会话管理序列图」与 `meta.revokeReason` 说明                                                                                             |
| [数据库与接口变更](../backend/permissions/database-and-api-changes.md) | 迁移、接口矩阵、开关、真源审计                              | **有失真**：§3.1 的 Google/GitHub/Gitee 行写「未接 clientContext」；§3.6 的新增错误码表与目录页重复                                                     |
| [MFA](../backend/permissions/mfa.md)                                   | TOTP/WebAuthn、首次开启 vs 换绑、ticket                     | 需补「ticket 在轮换链中的位置」序列图                                                                                                                   |
| [设备与请求安全](../backend/permissions/request-security.md)           | Guard 链、设备、端级档位、Risk/CAP、签名、敏感操作、CSRF    | 基本完整；Guard 链图是核心资产                                                                                                                          |
| [授权](../backend/permissions/authorization.md)                        | 角色模式、Provider/Matcher、缓存失效、visitor 组合          | 基本完整；`orRole` 未接线等已知缺口已写                                                                                                                 |
| [数据权限](../backend/permissions/data-scope.md)                       | 六档、应用谓词 + RLS、注册表、缓存失效                      | 基本完整；ADR 0027 已链                                                                                                                                 |
| [审计与指标](../backend/permissions/audit-metrics.md)                  | 双日志、领域事件、指标现状                                  | 基本完整；可补事件表与「日志不含 jti」约束                                                                                                              |
| [测试与故障排查](../backend/permissions/testing-troubleshooting.md)    | 测试分层、覆盖矩阵、错误码决策树                            | 决策树只覆盖常见码；缺 40100/40103/40104/40107/40108/40109/40110/40111/40114/40118 等分支                                                               |
| [认证全链](../backend/modules/auth.md)                                 | 未登录链、登录后链、OAuth、接口表、历史注记                 | **有结构问题**：子模块表存在未转义竖线（表格被拆列）；页头「9 个 controller」已腐烂；大量批次编号适合迁到「历史注记/计划」而不是主表                    |

### 5.2 建议新增的文档（按判据）

**判据**：只有当「现有页没有稳定锚点覆盖」且「该子模块有独立失败模式/表/端口」时才新建一页；否则只补现有页的小节 + 子模块索引跳转。禁止复制已有页内容。

| 建议新增（完整路径，实施时创建）                                              | 回答什么                                                                | 为什么不能只并入现有页                                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| apps/docs/src/zh-CN/content/backend/permissions/architecture.md               | 整体架构：模块图、组合根、请求生命周期、真源矩阵、依赖方向与禁止边      | 现有总览是「阅读顺序」而非「结构图」；深潜页又按时间链组织         |
| apps/docs/src/zh-CN/content/backend/permissions/data-flow.md                  | 数据流转：表、缓存键、队列、事件、cron 的写入/读取/保留期               | 现有「表/缓存键」散在各页，缺一张跨模块的流转图                    |
| apps/docs/src/zh-CN/content/backend/permissions/error-codes.md                | 错误码目录：码、常量、语义、抛出点、meta、i18n、前端动作                | 现有只有「新增码表」与「排障树」，没有单一真源目录                 |
| apps/docs/src/zh-CN/content/backend/permissions/submodules/index.md           | 子模块索引：每个 `libs/auth` 子模块 → 职责/关键 provider/对应文档锚点   | 现有模块表在深潜页且已失真；需要一个不随实现细节腐化的导航页       |
| apps/docs/src/zh-CN/content/backend/permissions/submodules/client-policy.md   | 端上下文解析、realm 映射、`auth_client_policy` 读取/默认/env 兜底/缓存  | 现有只在登录页与请求安全页各写一段，缺端到端策略页                 |
| apps/docs/src/zh-CN/content/backend/permissions/submodules/signout.md         | 四类登出、撤销矩阵、socket 主动断开、审计事件                           | 撤销矩阵在 token-session 只有一小节；signout 是独立失败面          |
| apps/docs/src/zh-CN/content/backend/permissions/submodules/password-reauth.md | 再认证 ticket、忘记口令、一次性消费、全端下线                           | 现有 login-account 只列接口；ticket 生命周期与失败模式需要独立说明 |
| apps/docs/src/zh-CN/content/backend/permissions/submodules/rt-transport.md    | RT 的 cookie/header/body 三通道、桌面 loopback、CSRF/Origin、响应体 jti | 跨 token-session / request-security / database 三页，缺单一入口    |
| apps/docs/src/zh-CN/content/backend/permissions/submodules/token-issuance.md  | `generateAuthTokens` 的会话/AT/RT/设备绑定/解锁/快照/审计装配顺序       | 现有只在登录页用一张流程图概括，缺「每一步失败会怎样」             |

> 不新建 `otp.md` / `oauth.md` / `mfa.md` / `audit.md`：现有 [登录与账号域](../backend/permissions/login-account.md)、[MFA](../backend/permissions/mfa.md)、[审计与指标](../backend/permissions/audit-metrics.md) 已有稳定锚点，补小节即可。

### 5.3 流程图与架构图清单

| 图                                  | 落点（现有或建议新增）                                                                                                                  | 类型              | 真源（读代码时看哪里）                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------- |
| 整体模块与依赖图                    | `architecture.md`（建议新增）`#module-graph`                                                                                            | `flowchart`       | `libs/auth/src/**` 的 module imports + ADR 0022                  |
| 登录 → 会话/AT/RT 签发              | 现有 [login-account#login-flow](../backend/permissions/login-account.md#login-flow)，补 `#issuance-failure`                             | `flowchart`       | `shared.service.ts` 的装配顺序                                   |
| 刷新轮换与旧 RT 重放                | 现有 [token-session#refresh-rotation](../backend/permissions/token-session.md#refresh-rotation)                                         | `flowchart`       | `refresh.shared.service.ts` 的 `getNewAccessToken` / reuse 分支  |
| 会话管理（列表/按 sid 踢/全端登出） | `token-session.md` 增 `#session-lifecycle-sequence`（建议）                                                                             | `sequenceDiagram` | `session-management.service.ts`、`session.controller.ts`         |
| 登出/踢人/封禁的撤销范围            | `submodules/signout.md`（建议新增）`#revoke-matrix`                                                                                     | `flowchart`       | `signout.service.ts`、`session.service.ts`、`auth.ports.ts`      |
| MFA ticket 与轮换                   | 现有 [mfa#first-setup-vs-rebind](../backend/permissions/mfa.md#first-setup-vs-rebind)，补 `#ticket-sequence`                            | `sequenceDiagram` | `mfa.service.ts`、`mfa.post.service.ts`、`mfa.cache.ts`          |
| 全局 Guard 链                       | 现有 [request-security#guard-chain](../backend/permissions/request-security.md#guard-chain)                                             | `flowchart`       | `app.module.ts` 的 `APP_GUARD` + `guard-order.drift.spec.ts`     |
| 数据权限谓词 + RLS                  | 现有 [data-scope#scope-flow](../backend/permissions/data-scope.md#scope-flow)                                                           | `flowchart`       | `data-scope.service.ts`、`data-scope.resolver.ts`、迁移 RLS 策略 |
| 授权缓存失效                        | 现有 [authorization#cache-invalidation](../backend/permissions/authorization.md#cache-invalidation)                                     | `flowchart`       | `authz.cache.ts`、`role.service.ts`、`user.crud.service.ts`      |
| 错误码排查树                        | 现有 [testing-troubleshooting#troubleshooting-tree](../backend/permissions/testing-troubleshooting.md#troubleshooting-tree)，补全缺失码 | `flowchart`       | 错误码目录页 + 各 Guard/Service                                  |
| 数据流转（表/缓存/队列/事件）       | `data-flow.md`（建议新增）`#lifecycle`                                                                                                  | `flowchart`       | 见 §5.4 的表                                                     |

> Mermaid 改动要在亮/暗主题下各看一次；不要在节点文本里写竖线、花括号等会破坏语法的字符（本仓的 VitePress 插值规避规则同样适用于正文，围栏内也尽量别写）。

### 5.4 数据流转底稿（表 / 缓存键 / 队列 / 事件）

#### 5.4.1 表

| 表                   | 主键/关键列                                                                                                                          | 写入点                                                 | 读取点                                                    | 保留/清理                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `auth_refresh_token` | `jti`、`user_id`、`device_id`、`client_type`、`realm`、`session_id`、`revoked`、`revoke_reason`、`expired_at`、`absolute_expires_at` | 登录 `generateRefreshToken`、轮换 `updateRefreshToken` | `JwtRefreshStrategy`、refresh 链、会话管理、cron          | 过期行由 cron 标记 revoked；每小时物理清理（`AUTH_DELETE_REFRESH_PG_PURGE`） |
| `auth_client_policy` | `client_type` 唯一、并发/替换/绝对 TTL/`require_*`/`status`                                                                          | 迁移种子；无 CRUD API（现状）                          | `AuthClientPolicyService`（进程缓存 60s + DB + 默认/env） | 静态配置；变更靠 SQL/迁移                                                    |
| `sys_user`           | `realm`、`status`、`mfa_setup`、`role_mode`、`current_role_id`、`dept_id`                                                            | 用户 CRUD、自动注册、身份绑定                          | 登录 payload、Guard、数据权限                             | 软删/回收站                                                                  |
| `sys_user_identity`  | `user_id`、`type`、`purpose`、`value_hash`、`verified`                                                                               | OPAQUE 注册/改密、OTP/OAuth 登录、身份绑定             | 登录通道、忘记口令、身份校验                              | 随用户生命周期                                                               |
| `sys_user_oauth`     | `provider`、`provider_id`、`user_id`                                                                                                 | Google/Gitee/GitHub 首次登录绑定                       | 已绑定复用                                                | 随用户生命周期                                                               |
| `sys_user_device`    | `user_id`、`device_id`、`trusted`、`link_type`                                                                                       | 登录 `bindDeviceForUser`、MFA trusted                  | 会话/设备列表、MFA 豁免                                   | 解绑不撤 RT（不同生命周期）                                                  |
| `sys_device`         | `device_id`、`banned`、`locked`、`active`、`stale`、IP/定位/硬件                                                                     | 设备登记、封禁/锁定、cron 标记 stale                   | DeviceGuard、refresh 兜底、设备列表                       | 每日 3 点留存清理（`SYS_DEVICE_RETENTION_PURGE`）                            |
| `sys_log_auth`       | `user_id`、`device_id`、`client_type`、`realm`、`success`、`type`                                                                    | 登录审计拦截器 + 失败路径显式补记                      | 审计页/日志接口                                           | 审计表；不参与运行时判定                                                     |
| `sys_log_operate`    | `user_id`、`device_id`、`url`、`status_code`、`request/response`                                                                     | 操作日志拦截器/CRUD 工厂                               | 审计页/操作日志接口                                       | 审计表；**当前无 `client_type`/`realm`**（已登记）                           |

#### 5.4.2 缓存键

| 键                                                                  | 值                                                     | TTL                       | 谁写 / 谁读                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------- |
| `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                           | sessionKey 哈希、realm/clientType、`absoluteExpiresAt` | 滑动 RT TTL，封顶绝对上限 | `AuthSessionService` 写；JWT strategy/Guard、refresh、signout 读 |
| `AUTH:USER:VERSION:<userId>`                                        | 整数授权版本                                           | 无 TTL（缺失按 0）        | 角色/用户/改密/全端登出 INCR；JWT strategy 读                    |
| `AUTH:USER:AUTHZ:<userId>:<av>`                                     | 用户级授权快照（角色面 + 派生权限面）                  | AT 有效期                 | 登录/刷新写；JWT strategy 与 Provider 共读                       |
| `AUTH:USER:AUTHZ_GEN`                                               | 全局授权世代整数                                       | 无 TTL                    | 菜单/权限内容变更 INCR；快照读写比对                             |
| `AUTH:ROLE:PERMISSIONS:<roleId>`                                    | 角色 → 权限串                                          | AT 有效期                 | Provider 回填；角色变更删除                                      |
| `AUTH:REALM:PERMISSIONS:<realm>`                                    | realm 全量权限串（root 短路）                          | AT 有效期                 | Provider 回填；角色/菜单变更删除                                 |
| `AUTH:OPAQUE_STATE:<userName>:<deviceId>:*`                         | OPAQUE server state / session key                      | 30s                       | OPAQUE core 写/读                                                |
| `AUTH:OAUTH_STATE:<nonce>`                                          | 发起设备 + 语言                                        | 10min                     | OAuth state service 写/读                                        |
| `AUTH:VERIFY_CODE:<scope>:<purpose>:<identifier>`                   | 验证码/失败计数/阿里云 BizId                           | 按设置（send/verify TTL） | OTP shared 写/读；purpose 隔离                                   |
| `AUTH:REAUTH_TICKET:<userId>:<deviceId>:<sid>:<sha256>`             | 再认证票据（只存哈希）                                 | 300s                      | password service 写/读                                           |
| `AUTH:PASSWORD_RESET:<sha256>` / `:INDEX:<userId>`                  | 忘记口令票据（只存哈希）                               | 600s                      | password service 写/读                                           |
| `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`                       | 已验证标记                                             | AT 有效期                 | MFA post verify 写；MFA guard 读                                 |
| `AUTH:MFA:TICKET:<userId>:<deviceId>:<sid>`                         | 一次性 ticket                                          | 120s，GETDEL              | MFA 真实第二因子成功写；`/auth/mfa/verify` 消费                  |
| `AUTH:MFA:TOTP` / `AUTH:MFA:WEBAUTN`                                | 绑定/挑战状态                                          | 短 TTL                    | identity/system MFA 服务写/读                                    |
| `SYSTEM:DEVICE:<deviceId>`                                          | 设备快照（locked/banned/active/currentIp）             | 与设备生命周期            | 设备服务写；DeviceGuard/refresh 读                               |
| `SYSTEM:DEVICE:COOKIE_RENEW`                                        | 上次续期时刻                                           | 续期间隔                  | cookie 续期闸                                                    |
| `SECURITY:LOCK:<userId>:<deviceId>` / `SECURITY:LOCK:UNLOCK_AUTH:*` | 锁定/解锁授权                                          | 按锁策略                  | lock guard/service 写/读                                         |
| `risk:failed_login:*` / `risk:ip_blacklist:*`                       | 失败计数/IP 黑名单                                     | 15min / 30min             | risk service 写/读                                               |

#### 5.4.3 队列、事件、cron

| 类型 | 名称                                                             | 生产                                                             | 消费                                        | 说明                                                    |
| ---- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------- |
| 队列 | `app-email`（`WalnutAdminConstAppQueue.EMAIL`）                  | OTP 邮件、欢迎邮件、忘记口令邮件                                 | mailer processor                            | Bull；失败 job 留 failed 集合可排查；OTP 验证码不进日志 |
| 队列 | `app-phone`（`WalnutAdminConstAppQueue.PHONE`）                  | 短信验证码                                                       | sms processor（阿里云）                     | 一次性 BizId + 失败留痕                                 |
| 事件 | `AUTH_SESSION_REVOKED`（`event.auth.session.revoked`）           | `AuthSessionService.revokeSession` / `revokeSessionByClientType` | `socket.service`（按 user/device/sid 断开） | 进程内 EventEmitter；跨实例广播不在单实例口径内         |
| 事件 | `AUTH_AUTHZ_VERSION_BUMPED`（`event.auth.authz.version.bumped`） | `AuthzCache.bumpVersion`                                         | `socket.service`（按 user 断开）            | 同上                                                    |
| cron | `AUTH_DELETE_REFRESH_PG_PURGE`（每小时）                         | `refresh.pg.purge.service`                                       | PG 物理删除过期 RT 行                       | 单实例 try-lock；与「标记 revoked」语义不同             |
| cron | 每 2 小时撤销过期 RT                                             | `task.service` → `revokeExpiredRefreshTokenForCronJob`           | PG 行置 `revoked=true`                      | API 进程内 `@Cron`                                      |
| cron | `SYS_DEVICE_RETENTION_PURGE`（每天 3 点）                        | `device.pg.purge.service`                                        | 设备留存清理                                | 与 auth 相邻，不是 auth lib                             |

### 5.5 调研与实时文档的分工

| 类型      | 位置                                                                                                                                                     | 写法                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 行业调研  | `apps/docs/src/zh-CN/content/industry-research/`                                                                                                         | 冻结语料：保留当时结论与链接，不追改；本计划不改                    |
| 路线图    | [roadmap/auth.md](../roadmap/auth.md)                                                                                                                    | 中长期 R1-R5、触发条件、未决决策；只更新状态与链接                  |
| 执行计划  | [auth-multi-client-upgrade-plan.md](./auth-multi-client-upgrade-plan.md)、[auth-r1-production-hardening-plan.md](./auth-r1-production-hardening-plan.md) | 批次/验收/偏差；本计划不复制其批次表                                |
| 现状手册  | [backend/permissions/**](../backend/permissions/index.md)                                                                                                | 与代码同源；页头写基线，正文写「真源符号」，改代码时同步改这里      |
| 深潜/历史 | [backend/modules/auth.md](../backend/modules/auth.md)                                                                                                    | 保留接口细节与历史注记；状态类批次编号逐步迁到「历史注记/计划」链接 |
| 决策      | `apps/docs/src/zh-CN/content/adr/`                                                                                                                       | 结构性决策（分层、数据权限、工具链）继续走 ADR；本计划不新增 ADR    |
| 留痕      | [overnight-worklog.md](./overnight-worklog.md)                                                                                                           | append-only；按 §11 模板追加                                        |

**实时同步机制**：

1. 每个现状页页头补一行 `> 基线：<commit/日期>；真源：<关键文件/符号>`；代码改动时先看页头是否过期。
2. 关键源码加 `// LINK: apps/docs/src/zh-CN/content/backend/permissions/<page>.md#<anchor>`（`// LINK` 是根 `AGENTS.md` 纪律 7 的既有约定；注释 lint 会豁免仓库路径）。优先加在：`refresh.shared.service.ts`、`session.service.ts`、`client-policy.service.ts`、`access-payload.validator.ts`、`signout.service.ts`、`auth-audit.service.ts`。
3. 新增/修改错误码时，错误码目录页与 i18n 同批改；新增/修改端点时，子模块索引页与 `contract:routes` 同批改。
4. 每次大改后跑 §9 的文档门禁；不追求「文档覆盖率」这种没有判据的指标。

## 6. 批次拆分

### 6.1 批次总览

| 批次   | 主题                                      | 包含                                                                                    | 可独立验收 | 依赖                                    |
| ------ | ----------------------------------------- | --------------------------------------------------------------------------------------- | ---------- | --------------------------------------- |
| 批次 1 | **组织/错误码/注释梳理（低风险）**        | 盘点与裁决、注释与计数修正、错误码目录页、失真文档修正、可选 drift spec、`// LINK` 种子 | 是         | 无；与 R1 计划并行时按 §10 串行共享文件 |
| 批次 2 | **文档体系（架构/流程图/数据流/子模块）** | 架构页、数据流页、子模块索引与缺口页、流程图补全、交叉链接、侧边栏登记                  | 是         | 批次 1 的错误码目录与锚点稳定           |

### 6.2 批次 1：组织/错误码/注释（建议 2-3 人日）

**目标**：不改运行语义，把「会腐烂的文字」清掉，把错误码变成可查可对账的单一目录。

子项：

1. **盘点落表**：把 §2 的子模块表、§2.2 的边界、§3.2 的裁决写进文档/计划留痕；确认 `madge` 与分层门禁基线。
2. **注释修正**：
   - `apps/server/libs/auth/src/index.ts`：删除「九个 auth 子目录」，改成「导出面以本文件为准；子模块清单见文档」。
   - `apps/server/apps/api/src/modules/auth/auth.module.ts`：删除「9 个 controller」，改成「清单以 `auth-http.module.ts` 的 controllers 数组为准」。
   - `apps/server/libs/auth/src/modules/signout/types.d.ts`：删除 `P1-5` 批次标记，保留语义说明。
   - `apps/server/libs/guards/src/guards/risk.guard.ts`：把裸 `TODO identifier` 改成具体触发条件与去向（或删除）。
   - 扫一遍 `apps/server/libs/auth/src/**/*.d.ts`（lint 的注释规则对 ambient 文件有豁免，必须人工看）。
3. **错误码目录**：新增 `backend/permissions/error-codes.md`（建议新增），按 §4.2 的表；把 [数据库与接口变更](../backend/permissions/database-and-api-changes.md) §3.6 与 [测试与故障排查](../backend/permissions/testing-troubleshooting.md) 的重复表改为链接 + 必要摘要。
4. **失真文档修正**：
   - [权限与安全总览](../backend/permissions/index.md)：修正「OAuth/Google clientType 未接线」；把「只剩…等少数项」改成状态判据；加错误码目录与架构/数据流页链接。
   - [数据库与接口变更](../backend/permissions/database-and-api-changes.md)：修正 §3.1 的 OAuth 行与 §5 的「OAuth 未接 clientType」登记；§3.6 改为链接。
   - [认证全链](../backend/modules/auth.md)：修 `opaque/user` 与 `mfa` 两行的表格转义（`\|`）；把「9 个 controller」改成判据；把主表的批次编号收拢到「历史注记」段并链接计划。
5. **可选收口**：确认 `SysAuthModule` 是否还需要导出 `SysMenuSharedModule`；若无外部消费方则删除 export（跑 DI/API 用例）。确认后再决定是否加 auth 内部依赖 drift spec（见 §12）。
6. **`// LINK` 种子**：给 §5.5 列出的关键文件加指向错误码目录/流程页的 `// LINK` 注释（只加注释，不改逻辑）。

**批次 1 验收**：

- `pnpm lint` 绿（含 `walnut-comment`）；`pnpm -C apps/server test` 绿；auth API/integration 子集绿（有 PG/Redis 时）。
- `rg` 在 `apps/server/libs/auth/src` 与 `apps/server/apps/api/src/modules/auth` 的 `.d.ts` 中无 `P[0-9]-` / `AUTHZ-` / `20[0-9]{2}-` 批次/日期标记。
- 错误码目录覆盖 `40099` + `40100-40124`；`contract:i18n`、`error-map.drift.spec.ts` 绿；没有改任何码值/异常类语义。
- 失真文档的硬伤清零：OAuth 状态、破表、计数。
- 无运行行为变化：madge 无环、boundaries 绿。

### 6.3 批次 2：文档体系（建议 3-5 人日）

**目标**：让新人和实施 Agent 能从「一页架构 + 一页数据流 + 一组流程图 + 子模块索引」回答「Auth 怎么组成、请求怎么走、数据落在哪、失败怎么查」。

子项：

1. **架构页**（`architecture.md`，建议新增）：模块图（§2.2）、组合根与 app/lib 分工、真源矩阵（链到总览）、依赖禁止边、`SysAuthModule` 与 `AuthHttpModule` 的关系。
2. **数据流页**（`data-flow.md`，建议新增）：把 §5.4 的表转成正文 + Mermaid 生命周期图；标注「写入点/读取点/清理点」。
3. **子模块索引**（`submodules/index.md`，建议新增）+ 缺口页（§5.2 列出的 client-policy / signout / password-reauth / rt-transport / token-issuance）：每页固定结构「职责 → 关键文件/端口 → 表/缓存 → 流程 → 失败模式/错误码 → 测试 → ADR/计划」。
4. **流程图补全**：§5.3 标「建议」的图（会话管理序列、signout 撤销矩阵、MFA ticket 序列、错误码树补全）；已有图只补锚点/修正，不重画。
5. **交叉链接与侧边栏**：新页登记到 `apps/docs/.vitepress/config/zh.ts` 的「权限与安全」侧边栏；总览/深潜页/计划页互相链接；每个新页页头写基线与真源。
6. **文档门禁全跑**：见 §9。

**批次 2 验收**：

- 从 [权限与安全总览](../backend/permissions/index.md) 出发，最多两次点击可达：架构页、数据流页、错误码目录、每个子模块缺口页。
- 每个新页有页头基线/真源、至少一张图或一张表、失败模式段、测试入口、关联 ADR/计划。
- VitePress 构建（含死链）绿；`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` 绿；亮/暗主题图正常。
- 全文无「会腐烂的计数」、无原始插值字面量、无未转义表格竖线。

### 6.4 与其它并行工作的顺序

1. 先确认工作区 `git status` 中与 Auth 文档/代码重叠的文件（当前已知 `database-and-api-changes.md` 等有并行改动）；**同一文件同一时间只允许一个 Agent 写**。
2. 与 [Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md) 的交叠面：`apps/server/libs/config/src/modules/auth.config.ts`、`apps/server/apps/api/src/app/app.module.ts`、`error.controller.ts` 附近。本计划的批次 1 不改这些文件；若 R1 批次正在改，先等它提交。
3. 批次 1 的错误码目录与批次 2 的架构/数据流页可以分两个 Agent 并行，但 `index.md` / `database-and-api-changes.md` 的链接收口由一个人统一做。

## 7. 文件级改动

> 「修改」行的路径是现存文件；「新增」行是实施时创建的文件（按 §1.4 不加反引号）。

### 7.1 批次 1

| 类型 | 路径                                                                          | 改什么                                               | 验收点                                                                    |
| ---- | ----------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------- |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/error-codes.md                | 错误码目录（§4.2）、meta、前端动作、新增码流程       | `contract:i18n` + `error-map.drift.spec` 绿；目录覆盖 40099 + 40100-40124 |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/index.md`                    | 修正 OAuth 状态、计数式表述；加目录/架构/数据流链接  | 无「未接线」失真；链接可达                                                |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/database-and-api-changes.md` | §3.1 OAuth 行、§5 未接线登记、§3.6 重复表改链接      | 与 HEAD 代码一致；无重复表                                                |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/testing-troubleshooting.md`  | 错误码树补全；链到目录页                             | 树覆盖目录中的认证码                                                      |
| 修改 | `apps/docs/src/zh-CN/content/backend/modules/auth.md`                         | 修破表、删计数、收拢批次编号                         | 表格列数一致；无「9 个 controller」                                       |
| 修改 | `apps/server/libs/auth/src/index.ts`                                          | 删「九个 auth 子目录」                               | `pnpm lint` 绿                                                            |
| 修改 | `apps/server/apps/api/src/modules/auth/auth.module.ts`                        | 删「9 个 controller」                                | 同上                                                                      |
| 修改 | `apps/server/libs/auth/src/modules/signout/types.d.ts`                        | 删 `P1-5` 标记                                       | 同上                                                                      |
| 修改 | `apps/server/libs/guards/src/guards/risk.guard.ts`                            | `TODO identifier` 写明触发条件/去向                  | 无裸 TODO                                                                 |
| 修改 | `apps/server/libs/auth/src/modules/client/client-context.ts`                  | 「四个轮换端点…5 处漂移」改为调用点清单/判据（可选） | 注释不写计数                                                              |
| 修改 | `apps/server/libs/auth/src/auth.module.ts`                                    | 可选：删除未使用的 `SysMenuSharedModule` 导出        | DI/API 用例绿；无外部消费方证据                                           |
| 新增 | apps/server/apps/api/test/architecture/auth-module-graph.drift.spec.ts        | 可选：auth 内部层内依赖白名单（见 §12）              | spec 绿；违规即红                                                         |

### 7.2 批次 2

| 类型 | 路径                                                                          | 改什么                                                     | 验收点                       |
| ---- | ----------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------- |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/architecture.md               | 模块图、组合根、请求生命周期、禁止边                       | 图渲染；链到总览/ADR 0022    |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/data-flow.md                  | 流转表 + 生命周期图                                        | 表/键/队列/事件/cron 全覆盖  |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/submodules/index.md           | 子模块索引 + 每行指向现有锚点或缺口页                      | 无孤儿子模块                 |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/submodules/client-policy.md   | 端上下文、realm 映射、策略读取/默认/env/缓存               | 固定结构齐备                 |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/submodules/signout.md         | 四类登出、撤销矩阵、socket、审计                           | 固定结构齐备                 |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/submodules/password-reauth.md | reauth ticket、忘记口令、一次性消费、全端下线              | 固定结构齐备                 |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/submodules/rt-transport.md    | cookie/header/body、桌面 loopback、CSRF/Origin、响应体 jti | 固定结构齐备                 |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/submodules/token-issuance.md  | `generateAuthTokens` 装配顺序与每步失败                    | 固定结构齐备                 |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/token-session.md`            | 补会话管理序列图、`meta.revokeReason` 说明                 | 图/表/失败模式齐             |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/login-account.md`            | 补账号解析优先级、错误码目录链接                           | 与 Google/OAuth 代码一致     |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/mfa.md`                      | 补 ticket 序列图                                           | 与 `mfa.post.service` 一致   |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/audit-metrics.md`            | 补事件表与「日志不含 jti」约束                             | 与 `auth-audit.service` 一致 |
| 修改 | `apps/docs/src/zh-CN/content/backend/permissions/index.md`                    | 加新页链接与阅读路径                                       | 两次点击可达                 |
| 修改 | `apps/docs/.vitepress/config/zh.ts`                                           | 「权限与安全」侧边栏登记新页                               | 新页可达；构建绿             |
| 修改 | `apps/docs/src/zh-CN/content/backend/modules/auth.md`                         | 链到新页；历史注记与现状页分工                             | 不复制新页内容               |

## 8. 测试与门禁

### 8.1 文档门禁

```bash
pnpm walnut lint:docs-refs      # 包名 / 仓库路径 / 相对链接
pnpm walnut lint:doc-ts         # ts 围栏块必须能按 TS 解析；JSON 别标 ts
pnpm walnut lint:doc-budget     # 常驻 AGENTS 预算（本计划不改常驻文件，跑一遍防回归）
pnpm walnut build:docs          # VitePress 构建 = 死链门禁
pnpm exec oxfmt --check apps/docs/src/zh-CN/content/plans/auth-module-organization-docs-plan.md
```

### 8.2 代码与错误码门禁

```bash
pnpm lint                       # 含 walnut-comment（禁临时信息 / 行数阈值 / emoji）
pnpm types:check
pnpm -C apps/server test        # 单测 + 架构 drift spec（含 error-map.drift.spec）
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts apps/api/test/architecture/error-map.drift.spec.ts
pnpm walnut contract:i18n       # JSON ↔ 生成物 ↔ contract 响应码
pnpm walnut contract:routes
pnpm walnut contract:coverage
pnpm walnut contract:permissions
pnpm -C apps/server madge       # 循环依赖
pnpm walnut boundaries          # 包边界
```

### 8.3 API / 集成（需要 PG + Redis + `apps/server/env-local`）

```bash
pnpm -C apps/server test:integration apps/api/test/api/auth
pnpm -C apps/server test:integration apps/api/test/integration/auth
```

> `test:integration` 的 include 同时收 `apps/api/test/integration/**/*.int-spec.ts` 与 `apps/api/test/api/**/*.api-spec.ts`；每轮隔离库 + Redis 租约，清理只用 `SCAN`/`UNLINK`，禁止 `FLUSHDB`。缺环境时该段验收记「未通过」，不得只跑单测充数。

### 8.4 注释专项（lint 覆盖不到的面）

```bash
# .d.ts 的 ambient 注释不被 walnut-comment 覆盖，人工/脚本扫批次与日期标记
rg -n "P[0-9]-[0-9]|AUTHZ-[0-9]|20[0-9]{2}-[0-9]{2}-[0-9]{2}" apps/server/libs/auth/src --glob "*.d.ts"
# 裸 TODO/FIXME（应为 0 或每条都有触发条件/去向）
rg -n "TODO|FIXME" apps/server/libs/auth/src apps/server/libs/guards/src apps/server/libs/identity/src apps/server/libs/system/src
```

### 8.5 表格形态检查（避免再出现未转义 `|`）

```bash
node -e "const fs=require('fs');const f=process.argv[1];const lines=fs.readFileSync(f,'utf8').split(/\r?\n/);let h=null,inF=false;lines.forEach((l,i)=>{if(/^\s*\`\`\`/.test(l)){inF=!inF;return}if(inF)return;if(/^\s*\|/.test(l)){const c=l.trim().replace(/^\|/,'').replace(/\|\s*$/,'').split('|').length;if(h===null){h=c;return}if(/^\s*\|[\s:|-]+\|\s*$/.test(l))return;if(c!==h)console.log(f+':'+(i+1)+' cells='+c+' header='+h)}})" apps/docs/src/zh-CN/content/backend/modules/auth.md
```

> 这是临时核对命令，不新增门禁；若要长期防回归，应在文档 CI 里加一条 markdown 表格检查（另立计划）。

## 9. 验收判据

### 9.1 批次 1（Definition of Done）

| 判据             | 机械核对                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| 无语义变更       | `git diff` 只含注释/文档/可选 export；auth unit + API/integration 子集绿；madge/boundaries 绿                |
| 注释不腐烂       | `pnpm lint` 绿；`.d.ts` 批次/日期扫描为空；裸 TODO 清零或带触发条件                                          |
| 错误码单一目录   | `40099` + `40100-40124` 每行有常量/语义/抛出点/meta/客户端动作；`contract:i18n` 与 `error-map.drift.spec` 绿 |
| 失真文档清零     | 无「OAuth clientType 未接线」；`auth.md` 两处表格列数与表头一致；无「9 个 controller」/「九个 auth 子目录」  |
| 新增文件可被引用 | 新建页登记侧边栏后 `build:docs` 绿（批次 2 统一登记；批次 1 先保证链接不指向不存在文件）                     |

### 9.2 批次 2（Definition of Done）

| 判据           | 机械核对                                                                             |
| -------------- | ------------------------------------------------------------------------------------ |
| 架构可解释     | 架构页含模块图、组合根、禁止边、真源矩阵；与 §2.2 一致                               |
| 数据可追溯     | 数据流页覆盖 §5.4 的表/键/队列/事件/cron；每个键写 TTL 与写读方                      |
| 子模块无孤儿   | `submodules/index.md` 覆盖 §2.1 全部子模块；每行指向现有锚点或缺口页                 |
| 流程图可读     | §5.3 的图全部存在；亮/暗主题渲染正常；不写坏语法                                     |
| 导航可达       | 从总览两次点击可达所有新页；`zh.ts` 已登记                                           |
| 文档门禁全绿   | `lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` / `format:check` |
| 文档与代码一致 | 每个新页页头有基线/真源；关键源码 `// LINK` 指向存在的锚点                           |
| 不复制、不腐烂 | 新页不复制现有页大段内容；无计数、无原始插值字面量、无未转义表格竖线                 |

## 10. 风险与回滚

| 风险                                               | 影响                                                       | 缓解                                                                                                 | 回滚                                   |
| -------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 并行 Agent 改同一文件                              | 冲突/覆盖                                                  | 开工前 `git status` + 文件面认领；`database-and-api-changes.md` 等已知脏文件先协调                   | 按 commit revert；冲突文件从 HEAD 重做 |
| 修正「OAuth 未接线」时误改工作区未提交内容         | 破坏他人改动                                               | 只改 HEAD 已存在的段落；先 `git diff <file>` 看现状                                                  | 保留原文件副本；不整文件覆盖           |
| 删除 `SysAuthModule` 的 `SysMenuSharedModule` 导出 | 某个隐式消费方 DI 失败                                     | 先全仓搜 `SysMenuSharedService` + 跑 API 用例；找不到消费方才删                                      | 一个 commit revert                     |
| 注释改动被当成逻辑改动                             | review 噪音                                                | 注释 commit 与逻辑 commit 分开；commit message 写 `docs`/`chore` 前缀（scope 用 `server` 或 `docs`） | 无需回滚                               |
| 错误码目录与 contract 漂移                         | 目录页说谎                                                 | `contract:i18n` + `error-map.drift.spec` 每批跑；新增码按 §4.4 流程                                  | 目录页回退到上一版；码值不动           |
| 新页死链                                           | `build:docs` 红                                            | 先写页再登记侧边栏；相对链接只用现存文件；提交前跑构建                                               | 删除链接或补页                         |
| Mermaid 语法/主题问题                              | 图不显示                                                   | 节点文本避开竖线/花括号；亮暗各看一次；复杂图拆两张                                                  | 回退图到上一版；保留文字表             |
| 新页与现有页重复                                   | 维护两份真源                                               | 判据：有稳定锚点就不新建页；新页只写缺口；交叉链接                                                   | 合并回现有页，删除新页                 |
| 与 R1 计划交叠                                     | 同文件冲突/重复改                                          | 本计划批次 1 不碰 config/app.module/error.controller；R1 先提交后再动                                | 等 R1 commit 后 rebase                 |
| 文档预算                                           | 本计划不改 AGENTS，无预算风险；若有人把参考内容塞回 AGENTS | 新内容一律进文档站；`lint:doc-budget` 会红                                                           | 把内容挪回文档站                       |

## 11. 留痕模板

实施完成后按 [夜间任务留痕](./overnight-worklog.md) 的约定，在当日节内 append；不新建文件、不改历史行。

```text
### Auth 模块组织 / 错误码 / 文档体系（批次 N）

#### 范围与前置
- 输入：plans/auth-module-organization-docs-plan.md（本文件）；基线 <commit>；工作区状态 <clean/dirty 说明>
- 本批只做 <批次号>；未做项见遗留登记

#### 阶段表
| 阶段 | 内容 | 执行 | 状态 | commit |
| --- | --- | --- | --- | --- |
| 1 | <子项> | Agent | 已完成 | <hash> |
| 2 | <子项> | Agent | 已完成 | <hash> |

#### 时间线
| 时间 | 事件 |
| --- | --- |
| HH:MM | <关键节点：首次实现 / 复审发现 / 修复 / 门禁结果> |

#### 决策记录
1. <实际拍板/偏离计划之处；偏离必须写「为什么」与「影响面」>

#### 遗留登记
| ID | 来源 | 级别 | ROI | 处理 | 说明 |
| --- | --- | --- | --- | --- | --- |
| AUTH-ORG-N | <来源> | P? | 高/中/低 | 本轮做/下轮/登记不实施 | <原因与触发条件> |

#### 门禁记录
- `<命令>`：<结果摘要，含耗时；不要只写「绿」>
- 文档：<lint:docs-refs / doc-ts / doc-budget / build:docs 各自结果>
- 代码：<unit / API / integration / madge / boundaries 各自结果>

#### 回滚记录（如有）
- <回滚的 commit / 原因 / 验证结果>
```

留痕硬要求：

- 每条 commit 对应本文件的批次/子项编号；实现与计划不一致时先在「决策记录」写偏差，再改代码。
- 门禁命令与输出摘要必须出现在「门禁记录」；不允许只写「已测试」。
- 新增 `TODO` / `FIXME` 必须带 `AUTH-ORG-N` 遗留 ID 或文档锚点。
- 不写会腐烂的计数（用例数只在当次门禁记录里出现）。

## 12. 需拍板与触发式事项

| 编号 | 事项                                                      | 推荐默认                                                                   | 备选与影响                                                               |
| ---- | --------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Q-1  | 是否新增 auth 内部依赖 drift spec（层内白名单）           | **新增**（低风险、纯静态扫描；能防 shared/refresh 反向 import login 通道） | 不加则只靠 madge 防环，防不了「无环但方向错」；加了需要维护白名单        |
| Q-2  | 是否拆分 `refresh.shared.service.ts`                      | **不拆**（本计划只加 `// LINK` 与文档）                                    | 拆分收益是单一职责，成本是 RT 全链回归；按 §3.3 分阶段，等第二类变更触发 |
| Q-3  | 是否把 gitee/github 合并成共享 OAuth 账号解析器           | **不合并**（第三处 provider 出现再抽）                                     | 合并可减重复，但会引入 provider 回调/泛型；两处现有测试已覆盖差异        |
| Q-4  | 是否删除 `SysAuthModule` 对 `SysMenuSharedModule` 的导出  | **先核实再删**（找不到消费方就删）                                         | 保留会让 auth 的公共面看起来依赖 system 菜单；删除需跑 DI 用例           |
| Q-5  | 错误码目录是一页还是按域拆多页                            | **一页**（40099 + 40100-40124 连续段）                                     | 拆多页会让「码 → 常量 → 异常类」对照断裂；一页更适合排障                 |
| Q-6  | 是否为错误码目录加文档 parity 测试（markdown ↔ contract） | **暂不加**（现有 `contract:i18n` + `error-map.drift.spec` 已覆盖代码侧）   | 目录页出现第一次漂移时再加；否则维护成本 > 收益                          |
| Q-7  | 子模块是否每模块一页                                      | **不逐模块建页**：索引页 + 缺口页（§5.2）                                  | 逐模块建页会复制现有 login/token/MFA 内容，形成第二真源                  |
| Q-8  | `auth.md` 的历史注记是否迁到归档                          | **不迁**（保留为深潜页，主表收拢批次编号）                                 | 迁归档会丢接口细节；保留但明确「现状看 permissions 簇」                  |

## 13. 关联文档

- 路线图：[Auth 路线图](../roadmap/auth.md)
- 执行计划：[后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)、[Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md)
- 现状手册：[权限与安全总览](../backend/permissions/index.md)、[登录与账号域](../backend/permissions/login-account.md)、[Token 与会话](../backend/permissions/token-session.md)、[MFA](../backend/permissions/mfa.md)、[设备与请求安全](../backend/permissions/request-security.md)、[授权](../backend/permissions/authorization.md)、[数据权限](../backend/permissions/data-scope.md)、[审计与指标](../backend/permissions/audit-metrics.md)、[测试与故障排查](../backend/permissions/testing-troubleshooting.md)
- 深潜页：[认证全链](../backend/modules/auth.md)
- 决策：[ADR 0022 后端 lib 分层](../adr/0022-backend-lib-layering-and-composition-roots.md)、[ADR 0027 数据权限六档与 RLS](../adr/0027-data-scope-row-level-six-tier-and-rls.md)
- 调研：[Sa-Token 与多端认证权限体系调研](../industry-research/sa-token-auth-system-research.md)
- 留痕：[夜间任务留痕](./overnight-worklog.md)
- 待办：[架构待办](../monorepo/architecture-todo.md)
