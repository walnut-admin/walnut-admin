# Auth 内核重构实施计划（K0–K6）

> **状态**：K0–K6 已完成 · 2026-12-13（K6 删除旧开关 / 过渡装饰器，policy 成为唯一形态）
>
> **2026-12-14 后续**：`admin-mobile` 已在 K7c 完全删除（无兼容层，不再签发）；文中出现的
> `admin-mobile` 是 K0–K6 阶段的历史声明端，现役原生载体为 `miniapp` / `mobile-app`（见
> [账号定 realm（K7）计划](./auth-realm-from-account-plan.md)）。
>
> **定位**：把架构调研与功能计划里的认证前置约束，落成**可分批执行、可回滚、可被门禁验证**的
> Auth 内核重构计划。目标形态以 [多账号域/端类型/会话/授权收口调研](../industry-research/auth-enforcement-architecture-research.md)
> 的**方案 A** 为准，吸收 [现状测绘](../review/backend/auth-enforcement-architecture-review.md) 的
> `PrincipalResolver` / `AuthContext` 方向，以及
> [反复发现问题的根因分析](../review/backend/auth-repeated-findings-root-cause.md) 的复发机制结论。
>
> **读者**：仓库所有者、执行 K 批次的 agent、准备开工 App realm OTP（B2/B3/B4）与自建扫码/设备登录
> 端点批的 agent。
>
> **边界**：本文只写重构计划，不改业务代码、不改其他计划、不登记侧边栏（由主对话后续处理）。
> 不打印 secret / token / 设备标识全值；不写会腐烂的计数——需要数量时以对应门禁或扫描结果为准。
>
> **输入快照**：
> [A1 现状测绘](../review/backend/auth-enforcement-architecture-review.md) ·
> [A2 目标方案](../industry-research/auth-enforcement-architecture-research.md) ·
> [A3 复发根因](../review/backend/auth-repeated-findings-root-cause.md) ·
> [B2 App realm OTP 计划](./auth-app-realm-otp-plan.md) ·
> [QR / device 登录计划](./self-built-qr-device-login-plan.md)

## 0. 一页结论

1. **采用方案 A，不做单一巨型 `AuthGuard`，也不在 controller 里继续补 `if (realm !== ...)`。**
   收口靠四件事：**请求级 `AuthContext`、只做准入的 `RealmGuard`、只做准入策略的
   `AuthPolicyService`、以及可静态检查的声明式元数据**。
2. **K 是功能计划的硬前置，不是并行项。** 在 K0–K4 落地前继续加 App realm、扫码、设备或新端，都会复制
   A3 描述的「下一个端点复制最近实现」模式；功能计划只能在无 HTTP 判定面的批次里并行。
   **K2 解锁 B2 的 metadata/DTO/service 面；K3 解锁 B2 #31–#34 的 native 登录；K4 解锁 QR / device
   端点批**（与评审结论一致）。
3. **最小可上线批次是 K0 + K1**：上下文与事实层上线，`RealmGuard` 只 observe，行为零变化。
   **第一个改变行为的批次是 K2**（登录/刷新端点 `EnforceEntry`），K4 才全量 enforce；K3 与 K4 之间
   必须插入 **K3.5 元数据回填**，否则 K4 全量 fail-closed 会大面积 40122。
4. **默认拒绝是双保险**：CI 静态覆盖门禁让「忘声明」无法合并；运行期缺元数据 fail-closed 让
   「门禁漏网」也不会返回 200。豁免表必须有 owner / reason / expiresAt，过期即红。
5. **native 预认证 CAP 是显式例外，不是通用「声明端就能降档」。** 只有「非浏览器声明 + 设备已验证 +
   该端策略 `require_cap=false` + 声明端推导 realm 为 app」同时成立才跳过 CAP；admin-web /
   admin-desktop / admin-mobile / 未声明永远按 admin 档位（signout 的静态 override 是唯一例外）。
   跳过 CAP 的残余风险需要所有者书面接受（见 §7）。
6. **最大风险不是写代码，是改顺序和改默认语义**：`RealmGuard` 插入黄金序列、K3.5 元数据回填质量、
   K5 把 Permission/Role 迁入全局管线、以及 K4 删除 controller 手写准入，都必须配套 drift spec 与灰度开关。
7. **K 只收口 A3 的 R1 / R3 / R4**：单一 `AuthContext`/`RealmGuard`（R1）、默认 observe/静默降级（R3）、
   元数据与守卫阶段门禁（R4）。**R2（多份会话表示）、R5（授权与数据权限双源）、R7（测试拓扑）仍开放**；
   不要用「K 完成 = 全部收口」做验收口径。R2/R5/R7 另立计划或留在 R2/R3 生产加固批次。

## 1. 目标架构

### 1.1 组件与依赖方向

```mermaid
flowchart TB
  subgraph HTTP["HTTP 请求管线"]
    MW["AuthContextMiddleware<br/>创建请求级上下文（只填请求事实）"]
    PRE["IP / Security / Device<br/>Risk(pre) / Cap(pre)"]
    JWT["JwtAccessGuard + JwtAccessTokenStrategy<br/>认证内核：subject / realmFacts / session"]
    REALM["RealmGuard<br/>入口与访问准入（只做 realm/client）"]
    POST["Risk(post) / Cap(post) / MFA / Sign / Lock"]
    AUTHZ["Authorization（K5 迁全局）<br/>Permission / Role / Visitor"]
    THR["Throttler（准入链最后）"]
    FIN["AuthContextFinalizeInterceptor<br/>冻结 + 不变量断言"]
    H["Controller / Handler"]
  end

  subgraph PDP["决策层"]
    APS["AuthPolicyService（libs/auth）<br/>准入 PDP：entry / access / refresh / obligations"]
    ACP["AuthClientPolicyService<br/>端策略配置解析器（行 / env / 默认）"]
    AP["AuthorizationProvider<br/>资源授权 + 数据权限描述符"]
  end

  subgraph FACTS["事实层"]
    CTX["AuthContext<br/>transport / declaration / device / subject / realmFacts / session / decisions"]
    REDIS["Redis：会话 / av / 快照 / 策略缓存"]
    PG["PostgreSQL：用户 / 角色 / 菜单 / RT 行 / 策略行"]
  end

  MW --> CTX
  PRE --> CTX
  JWT --> CTX
  JWT --> APS
  REALM --> APS
  APS --> ACP
  APS --> CTX
  POST --> APS
  AUTHZ --> AP
  AUTHZ --> CTX
  FIN --> CTX
  H --> CTX
  AP --> PG
  ACP --> PG
  CTX --> REDIS
  CTX --> PG
```

**依赖方向（硬约束）**：

- `libs/guards` 已经依赖 `libs/auth`（端策略、刷新服务）；**`libs/auth` 不得反向 import `libs/guards`**。
- `AuthContext` 的**类型**放 `libs/types`（纯声明，无运行时）；**运行时 writer** 放 `libs/auth` 的 context
  模块；**创建空壳**放 `apps/api` 中间件；**冻结**放 `libs/guards` 的 interceptor。
- 不把 writer 放 `libs/guards`：JWT 侧（`libs/auth`）必须在认证成功后写 `subject` / `realmFacts`，
  若 writer 在 guards，只能让 `libs/auth` 反向依赖 guards，或在两个 lib 各写一套（违反「单一写入者」）。
- **`AuthPolicyService` 放 `libs/auth` 的 admission 模块，不放 `libs/guards`**：`AuthRefreshEntryGuard`
  在 `libs/auth` 内，刷新分支必须调用同一个 policy；若 policy 在 guards，会形成
  `libs/auth → libs/guards` 循环。元数据 key 放中立的 `libs/const`（auth 与 guards 都能 import），
  装饰器留 `libs/guards`，policy 只读 key，不 import 装饰器实现。
- 不为 `AuthContext` 新建 workspace 包；它是后端内部 lib 之间的共享契约，随 server 一起编译。

#### 1.1.1 无环证明（P0 评审项）

K4 要求 `libs/auth` 的 `access-payload.validator` / `refresh.shared.service` / `shared.service` 调
`AuthPolicyService`，因此它**必须在 `libs/auth`**，不能放 `libs/guards`。当前计划的依赖是单向的：

| 模块                                                        | 允许 import                                                                                          | 禁止 import                   |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------- |
| `libs/auth/src/modules/admission/**`                        | `@walnut/contract`、`@walnut-server/const`、`@walnut-server/types`（type）、同 lib 的 client/session | `@walnut-server/guards`       |
| `libs/auth/src/modules/jwt/**` / `refresh/**` / `shared/**` | 同 lib 的 admission（直接函数调用，不经过 Nest DI）                                                  | `@walnut-server/guards`       |
| `libs/guards/src/guards/**`                                 | `@walnut-server/auth`（含 `AuthPolicyService` 导出）、`@walnut-server/const`                         | 反向让 auth import guards     |
| `libs/guards/src/decorators/**`                             | `@walnut-server/const` 的 metadata key、`@walnut-server/auth` 的 JWT-free 组合件                     | `libs/auth` 的 admission 实现 |

**注入方式**：

- `libs/auth` 内部的 JWT / refresh / shared 直接调用同 lib 的 `AuthPolicyService`（函数级依赖，无环）。
- `libs/guards` 的 `RealmGuard` / `CapGuard` / `SignGuard` / `MFAguard` / `DeviceGuard` 通过
  `AuthModule` 导出的 provider **构造器注入** `AuthPolicyService`；不 import policy 的实现文件。
- 若后续要求更强隔离，可把 `IWalnutAdminAuthPolicy` 接口与 `WALNUT_ADMIN_AUTH_POLICY` token 放
  `libs/types` / `libs/const`，`AuthModule` 用 `useExisting` 绑定；本计划按直接注入实施，接口化是
  可选的下一步，不改变依赖方向。
- 机械守卫：`pnpm --filter @walnut/server madge`（循环依赖）+ 新增
  `auth-policy-boundary.drift.spec.ts`（扫描**整个 `libs/auth/src`** 不得出现 `@walnut-server/guards`；
  `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 的读取只允许 admission 模块；既有 ConfigService 使用不动）。

### 1.2 `AuthContext`：字段、权威来源、写入者、冻结时机

#### 1.2.1 形状

```ts
type WalnutAdminAuthStage = 'pre-auth' | 'post-auth'

interface IWalnutAdminAuthDeclarationFacts {
  /** 未声明为 null；非法值也保留原值供审计，但不参与判定 */
  clientType: IWalnutAdminClientType | null
  source: 'header' | 'body' | 'query' | 'none'
  valid: boolean
  /** 服务端推导值：声明端 → realm；未声明按 admin-web */
  derivedRealm: IWalnutAdminRealm
}

interface IWalnutAdminAuthSubjectFacts {
  userId: string
  sessionId: string
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  authzVersion: number
  /** 以下全部是 JWT / 会话的**原始事实**；`roleNames` 是全量 junction，不是权威 effective 集合 */
  roleIds: string[]
  roleNames: string[]
  roleMode: RoleModeType
  currentRoleName: string
  mfaSetup: boolean
  mfaVerified: boolean
}

interface IWalnutAdminRealmFacts {
  tokenRealm: IWalnutAdminRealm
  tokenClientType: IWalnutAdminClientType
  sessionRealm: IWalnutAdminRealm
  sessionClientType: IWalnutAdminClientType
  derivedRealm: IWalnutAdminRealm
  /** realm 相等 且（ct 相等 或 shareToken 允许同 realm 跨 ct）；否则 false */
  consistent: boolean
  /** ct 不同但被 shareToken 放宽（只放宽 ct，不放宽 realm） */
  ctRelaxedByShareToken: boolean
}

interface IWalnutAdminAuthContext {
  readonly requestId: string
  readonly method: string
  readonly path: string
  /** middleware 阶段拿不到 Nest route pattern，只能写 null；RealmGuard/finalize 可补 */
  readonly route: string | null
  readonly transport: {
    ip: string
    realIp: string
    isPostman: boolean
    isDev: boolean
  }
  readonly declaration: IWalnutAdminAuthDeclarationFacts
  device: {
    deviceId: string
    source: 'cookie' | 'header'
    verified: boolean
    state: 'active' | 'banned' | 'locked'
  } | null
  subject: IWalnutAdminAuthSubjectFacts | null
  session: {
    realm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    absoluteExpiresAt?: number
  } | null
  realmFacts: IWalnutAdminRealmFacts | null
  policy: {
    entry: IWalnutAdminClientPolicy | null
    subject: IWalnutAdminClientPolicy | null
    source: 'row' | 'env' | 'default' | 'unknown' | 'invalid'
    version: number
  } | null
  obligations: IWalnutAdminAuthObligation[]
  decisions: IWalnutAdminAuthDecision[]
  readonly stage: WalnutAdminAuthStage
}
```

> 上例是**形状示意**，字段以实施终稿的 `auth-context.d.ts` 为准。`memo`（effective 角色集合 / 权限 /
> 数据权限描述符）**不放进公开形状**：它由 `libs/guards` 的 `AuthContextMemo` 在同一个 request 上挂载，
> 由 `AuthorizationProvider.getRoles` **单次计算**并缓存。JWT 只写原始事实，不计算 `isRoot` /
> `isVisitorOnly` / `effectiveRoleMode`；这些派生结论只存在于 memo，memo 失败时 fail-closed，
> **禁止回退 AT 快照**。公开形状保持可序列化、可断言、可冻结。

#### 1.2.2 字段权威表

| 分组        | 字段                                                                                                                   | 权威来源                                       | 写入者                                        | 写入阶段     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------- | ------------ |
| transport   | `requestId` / `method` / `path` / `route`                                                                              | HTTP 请求                                      | middleware                                    | pre-auth     |
| transport   | `ip` / `realIp` / `isPostman` / `isDev`                                                                                | IP / UA / 配置                                 | middleware                                    | pre-auth     |
| declaration | `clientType` / `source` / `valid`                                                                                      | header / body / query（**客户端自报**）        | middleware                                    | pre-auth     |
| declaration | `derivedRealm`                                                                                                         | `getRealmByClientType(clientType)`；未声明默认 | middleware                                    | pre-auth     |
| device      | `deviceId` / `source` / `verified` / state                                                                             | 签名 `DEVICE_ID` cookie 或 `x-device-id` + DB  | DeviceGuard（仅完整校验通过才 verified=true） | pre-auth     |
| subject     | **原始事实**：`roleIds` / `roleNames` / `roleMode` / `currentRoleName` / `mfaSetup` / `mfaVerified`                    | AT claims + 会话记录                           | JWT strategy / validator                      | post-auth    |
| subject     | **不写** `isRoot` / `isVisitorOnly` / `effectiveRoleMode` / effective 角色集合                                         | 由 memo 派生                                   | 禁止 JWT 计算                                 | —            |
| session     | `realm` / `clientType` / `absoluteExpiresAt`                                                                           | Redis 会话键                                   | JWT strategy / validator                      | post-auth    |
| realmFacts  | `token*` / `session*` / `derivedRealm` / `consistent`                                                                  | JWT 校验内核                                   | JWT validator                                 | post-auth    |
| refresh     | RT 行的 `client_type` / `realm` / `sid`                                                                                | RT 行                                          | RefreshEntryGuard / policy                    | refresh 流程 |
| policy      | `entry` / `subject` / `source` / `version`                                                                             | `AuthClientPolicyService`（行 > env > 默认）   | AuthPolicyService                             | 各阶段       |
| memo        | `roleSnapshot` / `effectiveRoleNames` / `effectiveRoleMode` / `isRoot` / `isVisitorOnly` / `permissions` / `dataScope` | `AuthorizationProvider.getRoles` 等端口        | 首次读取者（libs/guards）                     | 各阶段       |
| obligations | 设备 / CAP / Sign / MFA / step-up                                                                                      | `AuthPolicyService`                            | AuthPolicyService                             | 各阶段       |
| decisions   | 每次准入的结果                                                                                                         | 各 guard / policy                              | 各 guard（append-only）                       | 各阶段       |

**关键口径**：

- `declaration.clientType` **不是身份**。它只在匿名入口用于白名单匹配；已登录请求的端以
  `subject.clientType`（AT `ct`）为准。
- `subject.realm` 由服务端签发的 `ct` 推导并与会话记录核对；请求 header/body 永远不参与 realm 推导。
- `realmFacts.consistent` 是「AT / 会话 /（刷新时）RT 行」三方一致性的唯一缓存；下游只读，不重查。
- **角色事实预算边界（P0 评审）**：JWT 只写 `roleIds` / `roleNames` / `roleMode` / `currentRoleName` /
  `mfaSetup` / `mfaVerified` 这些原始事实。`effectiveRoleMode`、effective 角色集合、`isRoot`、
  `isVisitorOnly` **不在 JWT 计算**——`roleNames` 是全量 junction，`roleMode` 是用户行值，JWT 拿不到
  `getRoles` 的 SWITCH 收窄结果。这些派生结论放 `AuthContextMemo`，由 `AuthorizationProvider.getRoles`
  单次计算；memo 失败时 fail-closed（MFA 不免、Permission/Role 拒绝），**禁止回退 AT 快照**。
  Permission / Role / MFA / Visitor 共用同一份 memo，不再各查一次 provider。

#### 1.2.3 构建阶段与为什么

| 阶段                           | 做什么                                                                         | 为什么不能放到别的阶段                                                |
| ------------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `AuthContextMiddleware`        | 创建 `req.auth` 空壳；填 transport 与 declaration；不查 Redis/PG               | middleware 是唯一早于全部 guard 的 Nest 阶段；interceptor 在 guard 后 |
| DeviceGuard                    | 校验设备形态、存在性、封禁/锁定；写 device facts + `verified`                  | 设备事实只在这里产生，Risk/Cap/Sign 复用                              |
| JwtAccessGuard / Strategy      | 验签、会话存在、绝对上限、`av`；写原始 subject/realmFacts/session              | Passport `validate` 是唯一同时拿到 payload 与 request 的点            |
| AuthContextMemo（首次读取）    | `getRoles` 单次计算 effective 集合 / isRoot / isVisitorOnly / 权限 / dataScope | 派生事实只在 libs/guards；失败 fail-closed                            |
| RealmGuard                     | 读 realmFacts + 元数据 + policy；写 admission decision/obligations             | 只有 guard 有 `ExecutionContext`，能读 handler/class 元数据           |
| Risk / Cap / MFA / Sign / Lock | 读上下文；写自己的 decision / obligation                                       | 需要身份或设备事实；顺序固定                                          |
| Authorization（K5）            | 读 subject 的 memo 快照；做资源级判定                                          | 资源授权晚于认证与准入                                                |
| AuthContextFinalizeInterceptor | `Object.freeze` 上下文；断言关键不变量；把只读引用交给 ALS                     | interceptor 是 handler 前最后一个统一阶段                             |

#### 1.2.4 冻结与不变量断言

- `AuthContextFinalizeInterceptor` 在 handler 之前冻结 `req.auth` 及嵌套事实对象；冻结后任何写入都是 bug。
- 冻结时断言：
  1. 受保护 handler 必须有 `subject`；缺失 -> 40101 + error 日志（装配错误，不静默放行）。
  2. `subject` 存在时 `realmFacts` 必须存在；缺失 -> 40101 + error 日志。
  3. `declaration.valid === false` 在已登录请求中**只记录**（`auth_declaration_invalid_total`），不参与判定；
     40099 只对消费声明的匿名入口（登录/OAuth/wechat/OTP）产生。
  4. `decisions` 中每个拒绝恰好一条；allow 不重复打拒绝日志。
- 测试直接断言 `Object.isFrozen(req.auth)` 与嵌套对象冻结；`auth-context-write.drift.spec` 禁止
  handler / service 写上下文。

### 1.3 `PrincipalResolver`：一个角色，不是新的巨型类

A1 提出的 `PrincipalResolver` 在本计划里**不落成一个新 service**，而是由两段唯一写入实现：

| 阶段   | 解析内容                                | 实现                                                                      |
| ------ | --------------------------------------- | ------------------------------------------------------------------------- |
| 匿名   | transport / declaration / device        | `AuthContextMiddleware` + `DeviceGuard`                                   |
| 已认证 | subject 原始事实 / session / realmFacts | `JwtAccessTokenStrategy` + `validateAccessPayload`（不算 effective 角色） |

理由：再包一层 `PrincipalResolver` 只会把「谁写上下文」变成两个入口；A1 的诉求是**单一事实源**，
不是单一类名。若团队坚持要一个可注入的门面，最多提供只读的 `AuthPrincipalReader`（读 `req.auth`），
不提供写入方法。

### 1.4 `RealmGuard`：职责、矩阵、不变量

#### 1.4.1 职责边界

`RealmGuard` **只做三件事**：

1. **匿名入口**：`entry` 模式只对带 `@AuthFlow('login')` 的 Public 端点校验请求声明的
   `clientType` 是否在端点允许集内、声明是否合法、端策略是否启用；`@AuthFlow('refresh')` 由
   `AuthRefreshEntryGuard` / `AuthPolicyService.evaluateRefresh` 消费，**不走 RealmGuard entry**。
   `all` / `default-deny` 对全部 Public 端点执行端点声明检查。其他 Public 在 entry 模式内不强制。
2. **已登录访问**：校验 `subject` 的 realm/clientType 是否满足端点声明；读 `realmFacts.consistent`
   记录一致性违例，但 **40121 由 JWT 内核（非刷新）/刷新 policy 拥有**，`RealmGuard` 不抛。
3. **刷新流程**：由 `AuthRefreshEntryGuard` 在拿到 RT 行后调用同一个 `AuthPolicyService.evaluateRefresh`；
   `RealmGuard` 本身不重查 RT 行（全局 guard 早于路由级 guard，拿不到 RT 行事实）。

它**不做**：JWT 签名/过期、会话存在性、绝对上限、`av`、权限/角色匹配、数据权限、CAP token 校验。
它也不重复查 policy 的全局 `status`——JWT 内核已经做；`RealmGuard` 只用 policy 的 `shareToken` /
端点允许集。

> **与 A2 的差异（有意）**：A2 的矩阵把刷新 RT 行判定画在 `RealmGuard` 里。Nest 的全局 guard 一定早于
> 路由级 `AuthRefreshEntryGuard`，全局 `RealmGuard` 拿不到 RT 行；强行重查会把「消费事实」变成
> 「第二次查询」。因此刷新判定固定在 `AuthRefreshEntryGuard` 调用 `AuthPolicyService.evaluateRefresh`，
> 与 `RealmGuard` 共享同一个决策函数和错误码 owner。

#### 1.4.2 判定矩阵

```mermaid
flowchart TD
  A["请求进入 RealmGuard"] --> B{"端点是否 @Public？"}
  B -- 是 --> B1{"有 @AuthFlow 标记？"}
  B1 -- 否 --> I0["非 entry Public：entry 模式只 observe<br/>all/default-deny 按端点元数据 enforce"]
  B1 -- 是 --> C{"声明合法？"}
  C -- 否 --> D["40099（消费声明的入口）"]
  C -- 是 --> E{"声明端在端点允许集？"}
  E -- 否 --> F["40122"]
  E -- 是 --> G{"端策略 status=true？"}
  G -- 否 --> H["40122"]
  G -- 是 --> I["放行（匿名）"]
  B -- 否 --> J{"有已认证 subject？"}
  J -- 否 --> K["40101（JWT 已先拒；此处兜底）"]
  J -- 是 --> L{"realmFacts.consistent？"}
  L -- 否 --> O["记录 consistency violation；40121 归 JWT/policy，RealmGuard 不抛"]
  O --> P
  L -- 是 --> P{"subject realm/client 满足端点声明？"}
  P -- 否 --> Q["40122"]
  P -- 是 --> R{"端点声明了准入类别？"}
  R -- 否 --> S["all：记 metadata_missing 放行<br/>default-deny：40122"]
  R -- 是 --> T["放行（已认证）"]
```

> 图中 `B1 -- 否` 的「非 entry Public」在 `entry` 模式直接 observe；在 `all` / `default-deny` 模式仍会
> 回到 `C → E → G` 做端点声明检查（图中省略这条回路，避免线太多）。

| #   | AT `realm/ct`       | 会话 `realm/ct`     | RT 行（仅刷新） | 请求声明        | 端点声明                                                 | 策略                             | owner            | 结果                                    |
| --- | ------------------- | ------------------- | --------------- | --------------- | -------------------------------------------------------- | -------------------------------- | ---------------- | --------------------------------------- |
| 1   | admin/admin-web     | admin/admin-web     | —               | 可无            | `@RequireRealm(admin)` + `@RequireClientType(admin-web)` | status=true                      | JWT + Realm      | 放行                                    |
| 2   | admin/admin-desktop | admin/admin-desktop | —               | 可无            | `@RequireClientType(admin-web)`                          | status=true                      | Realm            | **40122**（身份一致、端点不允许）       |
| 3   | admin/admin-desktop | admin/admin-web     | —               | —               | 任意                                                     | 任意                             | JWT 内核         | **40121**（enforce 时）                 |
| 4   | admin/admin-web     | admin/admin-web     | —               | —               | `@RequireRealm(app)`                                     | 任意                             | Realm            | **40122**（跨 realm）                   |
| 5   | 缺失 `sid` / 会话无 | —                   | —               | —               | 任意                                                     | 任意                             | JWT 内核         | **40101**（先于 Realm）                 |
| 6   | admin/admin-web     | admin/admin-web     | —               | —               | 任意                                                     | status=false                     | JWT 内核         | **40122**（端停用）                     |
| 7   | admin/admin-web     | admin/admin-web     | —               | —               | 任意                                                     | shareToken=true，ct 不同同 realm | JWT 内核         | 放行（只放宽 ct）                       |
| 8   | admin/admin-web     | admin/admin-web     | —               | —               | 任意                                                     | shareToken=true，realm 不同      | JWT 内核         | **40121**（不放宽 realm）               |
| 9   | app/miniapp         | app/miniapp         | app/miniapp     | body 可带       | `@RequireRealm(app)` + `@RequireClientType(miniapp)`     | status=true                      | Refresh + policy | 放行                                    |
| 10  | app/miniapp         | app/mobile-app      | app/mobile-app  | —               | 刷新端点                                                 | 任意                             | Refresh          | **40102** / **40121**（见 §1.4.4）      |
| 11  | 匿名                | —                   | —               | `miniapp`       | `@Public` + `@RequireClientType(miniapp)`                | status=true                      | Realm            | 放行                                    |
| 12  | 匿名                | —                   | —               | `admin-web`     | `@Public` + `@RequireClientType(miniapp)`                | 任意                             | Realm            | **40122**                               |
| 13  | 匿名                | —                   | —               | 非法值          | 消费声明的入口（`@RequireClientType`）                   | 任意                             | Realm            | **40099**（非消费入口只记录并回落默认） |
| 14  | 匿名                | —                   | —               | 未声明          | `@Public` + `@RequireClientType(admin-web)`              | 任意                             | Realm            | 放行（默认 admin-web）                  |
| 15  | 匿名                | —                   | —               | `admin-desktop` | 受保护端点（非 Public）                                  | 任意                             | JWT              | **40101**（先认证）                     |

> 读法：**第 3 行永远先于第 2 行**。身份一致性是「事实是否自洽」，端点允许集是「这个自洽的身份能不能进
> 这个门」。先判前者，避免把「token 被混用」误报成「端点不支持该端」，也避免攻击者用端点声明探测
> realm 策略。

#### 1.4.3 不变量

1. **I1 唯一权威元组**：每个已认证请求恰好有一个 `(userId, sessionId, deviceId, realm, clientType)`；
   AT、会话记录、RT 行（存在时）必须一致。**enforce 时**，未被 `shareToken` 放宽的 AT/会话/RT 不一致
   → 40121；**observe / 旧开关 kill switch 下**，JWT/刷新 policy 只记录 `would_deny` 并继续（见 I8）。
2. **I2 身份一致性先于路由约束**：先**记录/判定** `realmFacts.consistent`，再判定
   `@RequireRealm` / `@RequireClientType`；observe 下「先记录」不读作「先拒绝」。
3. **I3 realm 由服务端签发的 clientType 推导**：`realm = getRealmByClientType(sessionClientType)`；
   请求声明永远不参与 realm 推导。
4. **I4 请求声明不是身份**：匿名请求的声明只用于入口白名单；已登录请求只认 AT 的 `ct`。
   未登录的 guard 侧策略仍按最严默认端（admin-web）取档位，native 预认证 CAP 是唯一显式例外（§1.5.3）。
5. **I5 策略停用作用于已签发 AT**：`status=false` 必须让旧 AT 也失效（JWT 内核现有行为），不能只拦新登录。
6. **I6 `shareToken` 只放宽 ct**：`consistent = realm 相等 && (ct 相等 || shareToken 同 realm)`；
   跨 realm 永远 false/40121。`ctRelaxedByShareToken=true` 时端点 client 判定仍用 AT `ct`。
7. **I7 RT 只能收窄**：刷新必须携带 RT 行，且 RT 行的 `client_type` / `realm` / `sid` 与会话/AT 一致；
   没有 RT 行就不刷新。刷新判定由 `AuthPolicyService.evaluateRefresh` 统一执行。
8. **I8 4012x owner 稳定**：**40121 只由 JWT 内核（非刷新）与刷新 policy（RT 行）拥有**；
   `RealmGuard` 在任何分支都不抛 40121——非刷新 `consistent=false` 只记 `would_deny`/指标后继续。
   40101 / 40120 / 40123 / 40124 仍由 JWT 内核 / 刷新服务拥有；`RealmGuard` 只新增 40122。
9. **I9 observe 不改结果（仅对新增判定）**：observe 模式只写 `would_deny` 指标/日志，不改变
   **新增**的 identity/endpoint realm 判定；入口声明合法性（40099）与端点 client 白名单（40122）
   是既有行为，K2 后由 `RealmGuard` 始终执行（K2 期间 controller 仍保留防御性断言，K4 删除后由
   RealmGuard 唯一执行）。这样 K4 回滚到 observe 不会让登录入口重新接受错误端。
10. **I10 默认拒绝**：非 `@Public` handler 没有准入类别时，运行期 `RealmGuard` 在 `default-deny`
    模式 fail-closed（40122）；`all` 模式只记 `auth_metadata_missing_total` 并放行。CI 覆盖门禁在 K5 后硬失败。
11. **I11 声明合法性只对消费入口生效**：40099 只由消费声明的匿名入口（登录/OAuth/wechat/OTP/QR ticket）
    产生；已登录请求的 `declaration.valid=false` 只记录，不参与判定，也不改变 subject。

#### 1.4.4 刷新分支与错误码归属

- `RefreshEntryGuard` 在 `getTokenByJti` 拿到 RT 行后调用 `AuthPolicyService.evaluateRefresh`。
- 归属不符（RT 行的 `(userId, deviceId)` 与 AT 不一致）-> **40102**，且不触发撤销副作用（现有语义）。
- 归属正确但 RT 行 `realm` / `client_type` / `sid` 与会话/AT 不一致 -> **40121**（enforce 时；observe 只记录）。
- RT 重放 / reuse -> **40124**；绝对过期 -> **40123**；这些仍归刷新服务。
- `RealmGuard` 的全局分支在刷新端点只做「AT × 会话」一致性；不重复 RT 行判定。

#### 1.4.5 40099 与 40137 的归属

- **40099**：由 `AuthContextMiddleware` 解析声明时记录 `valid=false`。只有**消费声明的匿名入口**
  （`@RequireClientType` 的登录/OAuth/wechat/OTP/QR ticket 端点）由 `RealmGuard` 抛 40099；
  其他匿名端点忽略非法声明并按 admin-web 默认处理，已登录请求只记录
  `auth_declaration_invalid_total`、不参与判定。登录 service 不再解析 header/body/query，也不重复抛
  40099。
- **40137**：B2 计划新增的「跨 realm 登录」错误码**尚未进 contract**。K 不引入它；K4 把登录/刷新 service
  里的手写 realm 比较收敛为 `AuthPolicyService.assertLoginIdentity()`。**主判定点在 identity resolution
  （自动注册之前）**：OTP verify / password strategy / wechat 身份解析先比较「用户行 realm × 入口
  realm」，不通过直接抛 40137（B2 前保持 40121）；`generateAuthTokens` 只做**纵深防御**的同名断言，
  不承担唯一判定。B2 落地后 40137 owner 仍是 identity resolution，不是 RealmGuard。
- **40121 / 40122 owner 不变**：`RealmGuard` 不接管 40101/40120/40123/40124，也不把 40121 改造成
  「所有 realm 错误的万能码」。B2 §3.13 里「40137 由 RealmGuard 抛」需要按本计划 rebase（见 §4）。

### 1.5 `AuthPolicyService`：只做准入与义务

#### 1.5.1 边界

| 组件                      | 保留职责                                    | 不吸收                                       |
| ------------------------- | ------------------------------------------- | -------------------------------------------- |
| `AuthClientPolicyService` | 行/env/默认解析、realm 地板、60s 缓存、诊断 | 不做准入判定、不抛 HTTP 错误                 |
| `AuthorizationProvider`   | 角色快照、权限串、数据权限描述符            | 不做 realm/client 准入、不做 MFA/CAP         |
| `AuthPolicyService`（新） | 准入决策 + obligations + decision log       | 不做 RBAC 匹配、不做数据权限谓词、不验 token |
| `AuthSessionService`      | 会话创建/读取/撤销/绝对上限                 | 不做策略判定                                 |
| `RefreshSharedService`    | RT 轮换、reuse detection、撤销范围          | 不做端点准入                                 |
| `SecurityRiskModule`      | 风险评分/信号采集                           | 不做最终 allow/deny（由 policy 映射）        |
| `DataScopeService` / RLS  | 行级谓词、系统通道                          | 不做 handler 准入                            |

> 命名：`AuthPolicyService` 是「准入策略门面（admission PDP）」；`AuthClientPolicyService` 是「端策略配置
> 解析器（client policy resolver）」。两者不合并。
>
> 放置：`AuthPolicyService` 在 `libs/auth/src/modules/admission/`。它只依赖 `libs/const` 的 metadata key、
> `libs/types` 的纯类型和同 lib 的 `AuthClientPolicyService`；`libs/guards` 的 guard 与 `libs/auth` 的
> `RefreshEntryGuard` 都从 `@walnut-server/auth` 消费它。这样不产生 `libs/auth ↔ libs/guards` 循环。
> 端点敏感度 / step-up 配置由 guard 作为**入参**传给 policy，policy 不 import `libs/guards`。
> policy 方法接收 guard 用 `Reflector` 读出的 endpoint metadata（不直接依赖 `ExecutionContext`），
> 因此可以用纯对象单测。
>
> **deploymentMode（kill switch）**：policy 通过注入 `ConfigService`（或在构造时传入 `deploymentMode`
> 快照）读取 `auth.client.realmEnforce` / `clientEnforce` 与 `AUTH_ADMISSION_MODE`；JWT/refresh/login
> 只调 policy 的 `isIdentityConsistencyEnforced()` / `isRealmEnforced()` / `isClientEnforced()`，
> 不再各自读 env。旧开关切 0 仍然是真实的身份一致性 kill switch（K6 前）。`auth-policy-boundary.drift.spec`
> 只断言 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 字符串不在 admission 之外的 auth 文件出现；
> 既有 `ConfigService` 使用（client policy / oauth 等）不动。

| 依赖                      | 用途                                                   | 边界 spec 例外                                                                                                                       |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `ConfigService`           | 读 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / mode | `WalnutConfigModule` 是 `isGlobal: true`，`AuthPolicyModule` 不需要显式 import；显式 import 也不成环，二选一但模块测试要断言注入可用 |
| `AuthClientPolicyService` | 端策略行/env/默认 + `readFailed/source/version`        | admission 同 lib 依赖，不反向 import guards                                                                                          |

#### 1.5.2 决策清单与返回类型

| 决策         | 输入                                           | 输出                                           | 执行者                         |
| ------------ | ---------------------------------------------- | ---------------------------------------------- | ------------------------------ |
| 端策略解析   | `clientType`                                   | `IWalnutAdminClientPolicy` + source            | 组合 `AuthClientPolicyService` |
| 匿名入口准入 | 声明 + 端点元数据 + policy                     | allow / 40099 / 40122                          | `RealmGuard`                   |
| 已登录准入   | `subject` + `realmFacts` + 端点元数据 + policy | allow / 40122（40121 归 JWT/policy）           | `RealmGuard`                   |
| 刷新准入     | AT + 会话 + RT 行 + 端点元数据                 | allow / 40102 / 40121                          | `RefreshEntryGuard` + policy   |
| Device 义务  | policy + 声明                                  | `requireDevice`                                | `DeviceGuard`                  |
| CAP 义务     | policy + risk recommendation + 端点敏感度      | `requireCap` / `challenge`                     | `CapGuard`（前后两次）         |
| Sign 义务    | policy + 登录态 + 端点意图                     | `requireSign` + 模式                           | `SignGuard`                    |
| MFA 义务     | policy + subject + visitor                     | `requireMfa` / `exempt`                        | `MFAguard`                     |
| Step-up 义务 | 端点敏感级别 + subject + device                | `level` / `operationType` / `supportedMethods` | `SensitiveGuard`               |
| Risk 映射    | `request.risk` + 端点敏感度                    | `allow` / `challenge` / `deny`                 | `RiskGuard` / `CapGuard`       |
| 决策日志     | 上述所有                                       | `decision` 记录                                | 各 guard                       |

```ts
type WalnutAdminAdmissionCode = 40099 | 40101 | 40102 | 40121 | 40122

interface IWalnutAdminAuthDecision {
  allow: boolean
  /** 受控拒绝码；allow=true 时为空 */
  code?: WalnutAdminAdmissionCode
  /** 给日志/指标的原因；不放敏感值 */
  reason: string
  /** 需要执行的义务；guard 负责落实 */
  obligations: Array<
    | { type: 'device' }
    | { type: 'cap'; challenge: boolean }
    | { type: 'sign'; mode: 'anonymous' | 'session' }
    | { type: 'mfa' }
    | { type: 'stepUp'; level: number; operationType: string }
  >
  /** 策略版本/来源，统一 string（`source:version`，如 `row:7` / `default:0` / `invalid`） */
  policyVersion: string
  /** 决策阶段：entry / access / refresh / obligation */
  stage: 'entry' | 'access' | 'refresh' | 'obligation'
}
```

> `40105` / `40106` / `40114` / `40119` 不由 `AuthPolicyService` 直接抛：它们是资源授权、MFA、step-up
> guard 执行 obligation 后的结果。这样错误码 owner 表不变。

#### 1.5.3 native 预认证 CAP（P0）

**问题**：当前全局顺序是 Device → Risk(pre) → Cap(pre) → JWT；`client-profile.ts` 的
`resolveGuardRequestClientType` 在未登录时恒定 `admin-web`，而 admin-web 的 `require_cap=true`。
只给 OTP / 密码登录端点加 `CapFreeNative` 不够：登录后的 miniapp 业务端点在 CAP 预认证阶段仍是
「匿名 admin-web」，会在 40116/40117 被拦。

**策略（推荐 A）**：`AuthPolicyService.evaluateCapPreAuth()` 在 `capFree` / Postman 之后、CAP token 校验之前：

1. 用**只读、不抛错**的声明解析结果（`context.declaration`）取声明端；
2. 计算 `declaredRealm = getRealmByClientType(declared)`，**realm floor 先行**：只有 `declaredRealm === app`
   才可能进入 native 例外；`admin-mobile` 等 admin realm 端即使是非浏览器形态，也按 admin 档位
   （默认要求 CAP），不得用声明端降档；
3. 仅当 `!isBrowserClientType(declared)` **且** `context.device.verified === true` **且**
   该声明端的 policy 存在、`status=true`、`requireCap=false` 时，返回 `requireCap=false`；
4. 其余情况（admin-web / admin-desktop / admin-mobile / 未声明 / 声明非法 / 设备未验证 / 策略要求 CAP /
   策略读取失败）一律按 admin-web 最严档位要求 CAP；
5. 该分支只跳过 CAP，不跳过 Device / Risk / Sign / realm 白名单 / 限流。

> **与 B2 的两条件差异（有意）**：B2 §4.7.1 写的是「声明 native + 设备已验证」两条件；K 再加
> 「该端 policy `require_cap=false`」与「realm floor = app」。K 更严格：如果某个 app realm 端的策略行把
> `require_cap` 打开，K 仍要求 CAP；如果未来 `admin-mobile` 的 `require_cap=false`，它也不会因为
> 「非浏览器」被自动放进 native 例外。B2 的过渡实现可以保持两条件，但 rebase 到 K 后必须按 K 的
> 四条件（两条件 + 策略开关 + realm floor）执行；两条件不是长期契约。

```ts
function shouldSkipCapForNativePreAuth(input: {
  declaredClientType: IWalnutAdminClientType | null
  declaredRealm: IWalnutAdminRealm
  deviceVerified: boolean
  policyStatus: boolean
  policyRequiresCap: boolean
  policyReadFailed: boolean
}): boolean {
  if (input.declaredClientType === null) return false
  if (input.declaredRealm !== 'app') return false
  if (isBrowserClientType(input.declaredClientType)) return false
  if (!input.deviceVerified) return false
  if (input.policyReadFailed) return false
  if (!input.policyStatus) return false
  return input.policyRequiresCap === false
}
```

**`@DeviceFree` 与 `/auth/signout` 的边界（P1 评审项）**：

- `@DeviceFree` 会让 DeviceGuard 直接放行，**不写** `context.device`，因此 `deviceVerified` 永远为
  `false`。B2 里提到的 `request.authDeviceVerified` 在 K 中由 `context.device.verified` 取代，不再保留
  独立标志；native CAP 例外**不得**把「DeviceFree」当成「设备已验证」。
- `/auth/signout` 是 `JwtFree + SignFree + DeviceFree`，且风险分级是 fail-open（登出必须始终可用）。
  它不能靠全局 native 策略跳过 CAP，必须**显式**登记策略例外：
  - 在 `libs/const/src/app/auth-admission-overrides.ts` 增加一条静态 override：
    `POST /auth/signout` -> `nativeCapExempt: true`、`allowWithoutVerifiedDevice: true`、
    `realmAny: true`（admin 与 app realm 都可登出）、`owner/reason/expiresAt`；`AuthPolicyService`
    只对这条 override 放行声明 native（`miniapp` / `mobile-app`）的请求，其他端点不继承。
  - 理由是 signout 只撤销 RT / 会话，不签发凭据；且它仍受 RT 归属、Origin 校验、限流保护。
  - 不允许用全局 `@CapFree` 给 signout 放行 admin-web（那会让浏览器端也失去 CAP）。
- **Risk 设备解析**：`risk.guard.ts` 改为统一 `getWalnutAdminDeviceId(request)`（cookie 优先、
  `x-device-id` 回落），不再只读 cookie；但 DeviceFree 端点没有「已验证设备」语义，Risk 只把 header
  设备当作**评分输入**，不当作已验证事实。signout 是 fail-open，所以无 deviceId 时只写
  `riskDegraded`，不会 40667；如果未来有 DeviceFree + fail-close 端点，仍按 40667 拒绝，
  不得因为「声明 native」而绕过。
- **无 cookie signout 回归**：`POST /auth/signout` 只带 `x-client-type: miniapp` + `x-device-id` +
  RT（body/header），不带任何 cookie / CAP token，必须 200 且撤销对应 RT 行；同时断言没有
  `authDeviceVerified=true` 的伪造路径。
- **`device.verified` 的写入门槛**：只有 DeviceGuard 完整走完「`d1_` 形态 + 设备缓存/DB 存在 +
  未封禁 + 未锁定 + IP 漂移校验」后才写 `verified=true`；`require_device=false` 的跳过分支、
  `@DeviceFree`、Postman 豁免都不写 `verified`。DeviceGuard 之后 Risk/Cap/Sign 只读该字段。
- **策略读取元数据**：`AuthClientPolicyService` 增加 `resolveWithMeta()`，返回
  `{ policy, readFailed, source, version }`（`source` 区分 row/env/default，`readFailed` 区分「查不到行」
  与「读表异常」）。native CAP 判定要求 `readFailed === false`；`readFailed=true` 或抛错时要求 CAP，
  不允许把默认策略当成 `requireCap=false` 的依据。`version` 进 decision log，便于排查「昨天能进」。

**残余风险（必须由所有者接受）**：匿名请求可以先用合法设备（`d1_` 形态）再自报
`x-client-type: miniapp`，从而跳过 CAP。CAP 对「声明 native」的请求不再是有效防线；补偿控制是
DeviceGuard 的存在/封禁/锁定/IP 漂移校验、Risk 分级、OTP 发送/验证限流与日预算、密码失败限流、
realm 白名单、审计。要恢复 CAP，必须走「客户端证明」（signKey / attestation），不在 K 范围。
该风险同样适用于逐端点 `CapFreeNative` 方案（它的判据也是自报 header），不会更强。

**Sign 的 native 预认证**：与 CAP 分开。只有登录/入口端点通过 `@NativePreAuth()` 显式声明
「匿名 native 可免签」；登录后的 native 请求仍按 policy `requireSign` 走 per-session signKey。
不把「声明 native 就全局免签」做成策略，避免把签名这一控制面整体降级。

**策略读失败**：`AuthClientPolicyService.resolve` 已有「读表失败回落默认 + 记 error」；若它仍然抛错，
`AuthPolicyService` 按 admin-web 最严档位处理（要求 CAP），**绝不**回落到「跳过」。native 登录端点因此
可能在策略服务异常时 40667/40117，这是可用性换安全的明确取舍，需在 runbook 登记；
`auth_policy_error_total` 必须告警。（**2026-12-19 更新**：`readFailed` 已透出并由入口 / 义务面 / AT / refresh
消费，读失败不再按默认放行；见 §6 的 2026-12-19 口径更新。**Round3 补充**：`generateAuthTokens` 的「入口成功 → 签发瞬时读失败」残余窗口已关闭，改用 `resolveWithMeta`，`readFailed` ⇒ 40122 且先于任何写腿。）

#### 1.5.4 失败模式

- **policy 读失败**：最严默认端（admin-web）继续；匿名入口需要 CAP/Sign 的端点拒绝，而不是跳过。
- **端口异常**：`AuthorizationProvider` 抛错 -> Permission/Role 40105（现有 fail-closed 保留）；
  `AuthContextMemo.getRoles` 失败同样 fail-closed，MFA 不免、Visitor 不豁免，**禁止回退 AT 快照**。
- **上下文缺失**：已认证请求没有 `realmFacts` -> 40101 + error 日志；这是装配错误，集成测试应拦住。
- **决策日志失败**：try/catch 吞掉，只记 logger，不影响请求。
- **双份策略读取**：`AuthContext` 记录 `policy.entry` / `policy.subject`；同一阶段只解析一次，
  前后两次 CAP 是两个阶段，各自一次，但共享 `AuthClientPolicyService` 的 60s 进程缓存。

### 1.6 声明式 metadata

| 装饰器                                                | 轴                       | 消费者                                                           | 默认                                                  | 与现有代码的关系                                                                 |
| ----------------------------------------------------- | ------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| `@Public({ reason, auth })`                           | 是否允许匿名             | JWT guard + 覆盖门禁                                             | 非 Public = 必须认证                                  | 组合现有 `WalnutAdminGuardJwtFree` / `...JwtOptional`                            |
| `@AuthenticatedOnly()`                                | 仅登录（**任意 realm**） | 覆盖门禁 + `RealmGuard`                                          | 无声明 = 缺类别                                       | 只用于明确两端共用的自助端点；逐个登记 owner/reason                              |
| `@RequireRealm(...realm)`                             | 账号域 + 已登录          | `RealmGuard`                                                     | 缺声明：all 只记 metadata_missing；default-deny 40122 | 新增；admin controller 的**默认类别**（`@RequireRealm('admin')`，隐含已登录）    |
| `@RequireClientType(...clientType)`                   | 端类型                   | `RealmGuard`（入口/访问）                                        | 无声明 = 同 realm 不限端                              | 新增；替代 controller 的 `assertEndpointClientAllowed`                           |
| `@HasPermission(perm, mode)`                          | 资源权限                 | `Authorization`（K5）                                            | 无声明 = 40105                                        | **保留名字**；K5 去掉 `UseGuards`，改全局管线                                    |
| `@HasRole(roles, mode)`                               | 资源角色                 | `Authorization`（K5）                                            | 无声明 = 40106                                        | **保留名字**；同上                                                               |
| `@NativePreAuth()`                                    | native 入口意图          | `AuthPolicyService`                                              | 不免签/CAP 按策略                                     | 新增；吸收 B2 的 `SignFreeNative` / `CapFreeNative`                              |
| `@AuthFlow('login' \| 'refresh')`                     | 入口流程类型             | `RealmGuard`（login）/ `AuthRefreshEntryGuard`+policy（refresh） | 无标记 = 普通 access                                  | 新增；**entry 模式的唯一判据**；entry 只对 Public，refresh 不走 RealmGuard entry |
| `@DynamicAuthorization({ owner, reason, expiresAt })` | 动态权限豁免             | `Authorization`（K5）                                            | 无标记 = 不豁免                                       | 只给 AppKeyCurrent 这类「按参数决定权限」的路由；登记到合并 registry             |
| `@VisitorDeny()`                                      | visitor 显式拒绝         | `VisitorDenyGuard`                                               | 不拒绝                                                | 保留；K5 后逐步由 policy 的 visitor 规则吸收                                     |
| `@RequireMfa()` / `@MfaExempt(reason)`                | MFA 强制/豁免            | `MFAguard`                                                       | 由 policy `requireMfa` 决定                           | 新增；与现有 `@MFAFree` 反向                                                     |
| `@RequireStepUp({ level, type })`                     | 敏感操作二次验证         | `SensitiveGuard`                                                 | 按端点敏感度                                          | 现有 `WalnutAdminGuardRequireSensitive` 系列                                     |
| `@DataScopeSystemChannel()`                           | RLS 系统通道             | ALS / RLS                                                        | 无                                                    | 保留                                                                             |

**设计约束**：

- 元数据只表达「意图」，不表达「顺序」；不写 `@CheckRealmThenMfa` 这类复合注解。
- 每个 handler 的**准入类别恰好一个**：`@Public` / `@AuthenticatedOnly` / `@RequireRealm`。
  `@HasPermission` / `@HasRole` 是**资源授权 metadata**，叠加在非 Public 类别之上，不替代准入类别。
  `@RequireClientType` 是收窄条件，不是类别。
- **`@AuthenticatedOnly` 不是批量默认**：它表示「任意 realm 的登录用户」。admin controller / 管理面
  默认用 `@RequireRealm('admin')`；只有明确两端共用的自助端点（例如 `/auth/permissions` 这类按当前
  realm 投影的端点）才用 `@AuthenticatedOnly`，并且每个都在 `permission-coverage.registry.ts` 登记
  owner/reason/expiresAt。app AT 打 `@AuthenticatedOnly` 的预期矩阵必须显式测试。
- `@RequireRealm` / `@RequireClientType` 的数组不得为空；运行期空数组按配置错误 fail-closed。
- **`@AuthFlow` 是 entry 模式的唯一开关**：登录/OAuth/微信/OTP 入口标 `@AuthFlow('login')`；refresh
  端点标 `@AuthFlow('refresh')`，但**消费者是 `AuthRefreshEntryGuard` / policy**，不是 RealmGuard entry。
  `AUTH_ADMISSION_MODE=entry` 的 `RealmGuard` 只对 `@AuthFlow('login')` 的 Public 端点 enforce，其他
  Public（device/initial、cap、sign、lang、health 等）保持 observe。K3.5 只补 realm/client/类别元数据，
  **不得新增/删除 `@AuthFlow`**；K4 由 `all` 接管全部 Public 的强制面，`@AuthFlow` 清单仍不变
  （K4 不新增/修改端点声明）。
- **OAuth callback 例外**：`/oauth/*/callback` 是顶层跳转、没有 `x-client-type` header，声明端来自
  已验签的 `state.clientType`。callback **不标 `@AuthFlow`**（不进入 entry 强制），也**不标
  `@RequireClientType`**（避免 all 模式用默认 admin-web 误拒），由 OAuth guard 使用 state 绑定执行；
  **guard 仍把显式声明（`declaration.source !== 'none'`）的 `clientType` 传给 `consumeState` 做
  declared-vs-state 交叉校验**：两者都存在且不一致 -> 40122（不静默取 state）；未声明（source=none）
  不参与交叉校验，按 state 签发。`/url` / start 端点仍可标 `@AuthFlow('login')` + `@RequireClientType`。
  callback 在合并 registry 登记 `kind=metadata` 的 owner/reason 例外。
  回归：无 header + state 绑定 `admin-desktop` 必须按 admin-desktop 签发，不能回落 admin-web；
  显式 header 声明 admin-web + state 绑定 admin-desktop -> 40122。
- 类级 `@Public` 必须带 `reason`，且每个 handler 还要有显式 `@RequireClientType` 或登记豁免；
  不允许「整个 controller Public，客户端白名单靠默认」。
- 豁免必须有 `reason` 与 owner；CI 检查 `expiresAt`，过期即红。
- **key 的位置**：`PUBLIC` 之外的 `REALM` / `CLIENT_TYPE` / `AUTHENTICATED_ONLY` / `NATIVE_PREAUTH` /
  `AUTH_FLOW` / `DYNAMIC_AUTHORIZATION` 的 Symbol 放 `libs/const/src/decorator/auth.ts`；装饰器函数放
  `libs/guards`。`AuthPolicyService` 只 import key（不 import 装饰器），因此 `libs/auth` 不需要依赖
  `libs/guards`。
- **`/auth/signout` 的 native CAP 例外不做装饰器**：它是 `JwtFree + DeviceFree`，没有已验设备事实；
  例外登记在 `libs/const/src/app/auth-admission-overrides.ts`（route/method/owner/reason/expiresAt），
  只对声明 native 放行，避免把 `@CapFree` 扩大成浏览器也免检。

**`@Auth` 复合装饰器的建议**：**K0–K4 不新增 `@Auth`**。现有 `@HasPermission` / `@HasRole` 数量大，
一次性换名是纯 churn；正交装饰器更容易做逐轴覆盖与静态扫描。若 K6 后团队仍想要复合入口，可以实现
`@Auth({...})` 作为**同一组 metadata key 的语法糖**（内部调用 `@Public` / `@RequireRealm` /
`@RequireClientType` / `@HasPermission` / `@HasRole`），并由 drift spec 证明它没有写第二套 key。
B2 / QR 计划里的 `@Auth({...})` 目标写法按本计划 rebase 为正交装饰器；等 K6 的 sugar 落地后再统一。

**metadata 不进 contract / OpenAPI**：

- 新的 metadata key 只放 `libs/guards` 的装饰器文件，不进 `@walnut/contract`，不进 `openapi.json`。
- `@Public` 组合现有 JwtFree/Optional，保持 OpenAPI 的 bearer 声明不变；不新增 `x-walnut-realm` /
  `x-walnut-client-type` 扩展。
- `openapi-auth-contract.drift.spec` 保持现有断言；K2 额外断言新 metadata 不产生新的
  `x-walnut-*` 字段。

### 1.7 固定 Guard 顺序

```mermaid
flowchart TD
  subgraph MW["中间件（早于全部 guard）"]
    M1["AuthContextMiddleware<br/>创建 req.auth"]
  end

  subgraph GLOBAL["全局 guard（APP_GUARD 注册序）"]
    G1["IP<br/>网络层黑名单"]
    G2["Security<br/>UA / 黑名单路径 / bot"]
    G3["Device<br/>设备身份 + 封禁/锁定"]
    G4["Risk(pre)<br/>匿名风险采集"]
    G5["Cap(pre)<br/>匿名人机验证"]
    G6["JWT<br/>认证：签名/会话/av/绝对上限"]
    G7["Realm<br/>realm/client 准入 + 元数据完整性"]
    G8["Risk(post)<br/>登录后风险"]
    G9["Cap(post)<br/>登录后挑战"]
    G10["MFA<br/>多因子"]
    G11["Sign<br/>请求签名"]
    G12["Lock<br/>用户锁定"]
    G13["Throttler<br/>限流（准入链最后）"]
    G14["Authorization（K5）<br/>Permission / Role（限流之后）"]
  end

  subgraph METHOD["方法级 guard（保留）"]
    H1["Functional"]
    H2["VisitorDeny"]
    H3["Sensitive / SensitiveTarget"]
    H4["AppKeyCurrent（动态权限）"]
  end

  M1 --> G1 --> G2 --> G3 --> G4 --> G5 --> G6 --> G7 --> G8 --> G9 --> G10 --> G11 --> G12 --> G13 --> G14 --> H1 --> H2 --> H3 --> H4
```

| 位置                          | 为什么必须在这里                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| IP 第一                       | 最便宜；不需要解析 body、不查 Redis/PG；最早拒掉已知恶意来源                                                                        |
| Security 第二                 | UA/黑名单/bot 仍是请求形态判断，不需要身份；放在 Device 前避免为可疑请求建设备状态                                                  |
| Device 第三                   | 建立设备事实，供 Risk/Cap/Sign 复用；封禁/锁定设备在认证前拒绝                                                                      |
| Risk(pre) 第四                | 匿名请求也要风控；此时还没有用户，只能用 IP/UA/设备/行为信号                                                                        |
| Cap(pre) 第五                 | 匿名端点的人机验证；在 JWT 前，因为登录端点本身可能 JWT-free；native 策略在 K3 由 policy 裁决                                       |
| JWT 第六                      | 认证只做「你是谁」；不做 realm 路由判断、不做权限                                                                                   |
| **Realm 第七**                | 身份刚建立；realm/client 一致性是廉价且确定性的检查；放在 post-auth Risk/Cap 前，避免跨域主体消耗昂贵资源                           |
| Risk(post) 第八               | 需要用户身份做行为基线；必须在 JWT 后                                                                                               |
| Cap(post) 第九                | 读 post-auth Risk 的 recommendation；必须在 Risk(post) 后                                                                           |
| MFA 第十                      | 需要用户 + policy；必须在认证后                                                                                                     |
| Sign 第十一                   | 登录前用匿名 key，登录后用 session 派生 key；顺序错了规则就错                                                                       |
| Lock 第十二                   | 用户级锁定需要 userId；必须在 JWT 后                                                                                                |
| **Throttler 第十三**          | 需要最具体的身份（userId 或 IP）；先限流再资源授权，保持现有「方法级 Permission 在 Throttler 之后」的语义；K5 把注册迁回 app.module |
| **Authorization（K5）第十四** | 资源级判断；放在 Throttler 之后，避免未授权请求绕过限流；与现有方法级 `UseGuards(Permission)` 的执行序一致                          |

**顺序不变量**：

- **JWT 必须在 Realm / MFA / Sign / Lock / Authorization 之前**；否则 `request.user` 为空。
- **Risk/Cap 各出现两次**（认证前/后），不是笔误；两次实例共享同一决策来源。
- **Realm 必须在 JWT 之后、post-auth Risk/Cap 之前**。放 JWT 前看不到 subject；放 MFA 后会先消耗
  CAP/MFA 资源才拒绝跨域请求。
- **Realm 仍然覆盖 JwtFree 登录入口**：它是全局 guard，JwtFree 时 JWT 立即放行、无 subject，
  Realm 走匿名声明白名单分支。不要因为「登录端点没有 JWT」就把它挪到方法级。
- **Throttler 必须是所有准入/多因子 guard 的最后一个**；K5 的 Authorization 插在它**之后**，保持
  「先限流、后资源授权」的现有语义。若要把 Authorization 放到 Throttler 之前，必须显式接受
  「未授权请求不消耗配额」并补回归，不默认这么做。
- **Authorization 不是 Throttler**；它读 `request.user` + memo 角色快照，不读 policy。

**`guard-order.drift.spec` 同步**：

- 黄金序列加入 `WalnutAdminGuardRealm`（JWT 之后）与 K5 的 `WalnutAdminGuardAuthorization`（Throttler
  之后）；Risk/Cap 仍各两次。
- 新增 `auth-pipeline.registry.ts`（测试侧）：为每个全局 guard 声明 `phase`（network / pre-auth /
  authn / admission / post-auth / resource / throttle）与允许读取的上下文字段；spec 同时断言
  「顺序」与「阶段」。
- 保留现有跨模块断言（K1–K4 阶段 Throttler 来自 `tech.module.ts`），并新增「Realm 在 JWT 之后、
  第二个 Risk 之前」。K5 为了保持 Throttler → Authorization，把 Throttler 的 `APP_GUARD` 注册从
  `tech.module.ts` 迁到 `app.module.ts`（Authorization 之前），drift spec 同步改为两者都来自 app.module；
  或保持 Throttler 在 tech.module、把 Authorization 注册到 tech.module 的 Throttler 之后（二选一，
  默认前者：顺序真源留在 app.module）。
- 顺序真源仍是 `app.module.ts` 装配；spec 只复算，不反向生成。

### 1.8 旧原语到目标形态的映射

| 现状                                                                                      | 目标                                             | 处置                                                      |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| `apps/server/libs/auth/src/modules/client/client-context.ts` 的 `resolveClientContext`    | `AuthContext.declaration`（middleware 一次解析） | 保留为内部声明解析器；controller 不再调用                 |
| `assertEndpointClientAllowed`                                                             | `@RequireClientType` + `RealmGuard`              | 删除 controller / strategy 调用点                         |
| `apps/server/libs/guards/src/guards/client-profile.ts` 的 `resolveGuardRequestClientType` | `AuthContext.subject.clientType` / `declaration` | 删除 guard 侧调用；仅 context 工厂内部使用                |
| `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE`                                              | `AuthPolicyService` 的部署模式                   | K2–K4 兼容读取；K6 删除旧 env                             |
| `SignFreeNative` / `CapFreeNative`（B2 过渡键）                                           | `@NativePreAuth()` + `AuthPolicyService`         | K3 吸收并删除；若 B2 先落地则 rebase                      |
| `@HasPermission` / `@HasRole` 的 `UseGuards`                                              | 全局 Authorization（K5）                         | 保留装饰器名，移除 `UseGuards`，避免双跑                  |
| `VisitorDeny` / `permission.guard` 内的 visitor 分支                                      | `AuthPolicyService` 的 visitor 规则（后续）      | K5 先保留；K6 再评估合并                                  |
| `ALSRequestInterceptor` 的 data scope 解析                                                | 保留；改读冻结上下文 + provider                  | K3 起读 `subject.realm/clientType`，不再读 `request.user` |

## 2. 分批实施 K0–K6（含 K3.5）

> 批次依赖：K0 → K1 → K2 → K3 → **K3.5（元数据回填）** → K4 → K5 → K6。**B2 metadata/DTO/service 依赖
> K2，B2 native #31–#34 依赖 K3，QR / device 依赖 K4**；K5 可延后，不阻塞端点批。每批都可独立回滚，
> 不要求「一次性大爆炸」。

```mermaid
flowchart TB
  K0["K0 上下文骨架<br/>类型 / middleware / writer / freeze"]
  K1["K1 JWT facts + Realm observe<br/>零行为变化"]
  K2["K2 元数据铺登录/刷新<br/>EnforceEntry"]
  K3["K3 AuthPolicyService 义务<br/>CAP/Sign/MFA/Device + native CAP"]
  K35["K3.5 元数据回填<br/>全 handler 补 realm/client/Public<br/>覆盖报告 + 豁免表"]
  K4["K4 EnforceAll<br/>只删手写准入 + enforce"]
  K5["K5 Permission/Role 全局<br/>DefaultDeny + 覆盖门禁硬失败"]
  K6["K6 文档 / 清理 / 删旧开关"]
  Bmeta["B2 metadata / DTO / service<br/>K2 解锁"]
  Bnative["B2 native login #31–#34<br/>K3 解锁"]
  B4legacy["B4 set/change/reauth + legacy wechat<br/>K4 解锁"]
  Q["QR / device 端点批（K4 解锁）"]
  K0 --> K1 --> K2 --> K3 --> K35 --> K4 --> K5 --> K6
  K2 --> Bmeta
  K3 --> Bnative
  K4 --> B4legacy
  K4 --> Q
```

### K0 · 上下文骨架（零行为变化）

**目标**：请求级 `AuthContext` 存在、可冻结、可被测试；现有 guard **只写不读**（K0 只让 DeviceGuard
在校验通过后写 `device` 事实，没有 guard 读上下文），不改变任何判定。

**文件面**

```text
apps/server/libs/types/src/walnut-admin/auth-context.d.ts       新增：AuthContext / facts / decision 纯类型
apps/server/libs/types/src/index.ts                             增加 reference
apps/server/libs/types/src/walnut-admin/express.d.ts            IWalnutAdminExpressRequest 增加 auth?: IWalnutAdminAuthContext
apps/server/libs/auth/src/modules/context/auth-context.writer.ts       新增：唯一写入口（纯函数：create / setX / addDecision / freeze）
apps/server/apps/api/src/middleware/src/auth-context.middleware.ts     新增：创建 req.auth 空壳（transport + declaration）
apps/server/apps/api/src/middleware/middleware.module.ts        在 CookieParser / Fingerprint 之后注册
apps/server/libs/guards/src/guards/device.guard.ts             校验通过后写 context.device（只写不读）
apps/server/libs/guards/src/interceptors/request/auth-context-finalize.interceptor.ts  新增：冻结 + 断言
apps/server/apps/api/src/app/app.module.ts                      注册 APP_INTERCEPTOR（ALS 之前）
```

> writer 刻意做成**无 DI 的纯函数模块**：middleware、JWT strategy、DeviceGuard、interceptor 都直接
> import 函数，不引入新的 Nest 模块，也不需要在 `AppMiddlewareModule` 与 `AuthModule` 之间做模块导入。
> 这样既避免模块装配顺序问题，也让 writer 可以用纯对象单测。

**依赖**：无。只新增类型、中间件、writer、interceptor；不改 guard 判定。

**TDD**

- 先写 `auth-context.writer.spec.ts`：创建空壳、字段写入、`freeze` 后写入抛错、嵌套对象冻结。
- 先写 `auth-context.middleware.spec.ts`：header/body/query 声明解析、非法值 `valid=false` 不抛错、
  transport 从 `req.id` / `req.realIp` / `req.isPostman` 填充。
- 先写 `auth-context-finalize.interceptor.spec.ts`：受保护 handler 缺 subject 时抛 40101；匿名 handler
  不抛；冻结后 `Object.isFrozen` 为 true。
- 在现有 `device.guard.spec.ts` 增加断言：只有完整走完 `d1_` 形态 + 缓存/DB 存在 + 未封禁/锁定 +
  IP 校验后 `context.device.verified` 才为 true；`require_device=false` 跳过、`@DeviceFree`、Postman
  豁免都不写 verified。被拒请求不留下半写入。
- 加 `auth-context-write.drift.spec.ts`：只允许 writer 文件写 `req.auth`；handler/service 只 import 只读类型。

**验收命令**

```bash
pnpm --filter @walnut/server test -- auth-context
pnpm --filter @walnut/server types:check
pnpm walnut boundaries
pnpm walnut prepush
```

**回滚 / 开关**：删除中间件注册即可回滚；interceptor 在无 `req.auth` 时 no-op。

**风险**：middleware 顺序错会让 `req.id` / `realIp` 为空；用 `middleware.module.ts` 的顺序测试与
`create-api-app` 集成测试覆盖。冻结误伤现有 `req.auth` 写入者（当前无）——K0 先只冻结新增对象。

### K1 · JWT facts + `RealmGuard` observe（零行为变化）

**目标**：JWT 校验内核产出 `subject` / `session` / `realmFacts`；`RealmGuard` 在 observe 模式计算
would_deny 并打指标，但不改请求结果。

**文件面**

```text
apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts       增加 onFacts 回调；保持返回 payload
apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts            成功后写 subject / session / realmFacts
apps/server/libs/const/src/decorator/auth.ts                            新增：REALM / CLIENT_TYPE / AUTHENTICATED_ONLY / AUTH_FLOW / NATIVE_PREAUTH / DYNAMIC_AUTHORIZATION keys
apps/server/libs/auth/src/modules/admission/auth-policy.service.ts      新增：entry/access 决策骨架
apps/server/libs/auth/src/modules/admission/auth-policy.module.ts       新增：导出 policy（WalnutConfigModule 全局，可不显式 import）
apps/server/libs/auth/src/auth.module.ts                                导出 admission 模块
apps/server/libs/guards/src/guards/realm.guard.ts                       新增：入口/访问准入（observe 默认）
apps/server/apps/api/src/app/app.module.ts                              在 JWT 之后注册 RealmGuard
apps/server/libs/observability/src/metrics/auth.metrics.ts              新增 admission / would_deny / context_missing 计数与延迟直方图
apps/server/apps/api/test/architecture/guard-order.drift.spec.ts        黄金序列加入 RealmGuard
apps/server/apps/api/test/architecture/auth-pipeline.registry.ts        新增：phase 与允许读取字段
apps/server/apps/api/test/architecture/auth-policy-boundary.drift.spec.ts  新增：整个 libs/auth 不得 import libs/guards
apps/server/libs/guards/src/guards/__tests__/realm.guard.spec.ts        新增：矩阵表驱动
```

**依赖**：K0。

**TDD**

- `access-payload.validator.spec.ts` 扩展：一致/不一致/缺失 `ct`/shareToken 场景都产出正确 facts；
  **subject 不含 `isRoot` / `isVisitorOnly` / `effectiveRoleMode`**；不改变现有抛错。
- K1 只断言 subject 不含 `isRoot` / `isVisitorOnly` / `effectiveRoleMode`；**三组提权回归在 K3**
  （memo 在 K3 才建立），K1 不假装能验证 effective 判定。
- `realm.guard.spec.ts`：匿名入口允许/拒绝、已登录一致/不一致、跨 realm、缺元数据、`@JwtOptional` 空 subject。
- `auth-policy-boundary.drift.spec.ts`：**整个 `libs/auth/src`** 不得出现 `@walnut-server/guards`；
  `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 字符串只在 admission 出现；`madge` 循环依赖为 0。
- `guard-order.drift.spec.ts`：Realm 在 JWT 后、第二个 Risk 前；Risk/Cap 各两次；Throttler 在
  Authorization 前（K5），Authorization 是全局最后一个资源守卫。
- observe 集成：现有 auth api-spec 全绿；只要求**身份不一致**的 `would_deny` 为 0，不要求所有
  `would_deny` 为 0（元数据缺失在 K3.5 前仍允许记录）。

**验收命令**

```bash
pnpm --filter @walnut/server test
pnpm --filter @walnut/server types:check
pnpm --filter @walnut/server madge
pnpm walnut prepush
```

**回滚 / 开关**：K1 硬 observe，不读取 `AUTH_ADMISSION_MODE`（P0-5）；RealmGuard 只记录，删除
APP_GUARD 注册即完全回滚。旧开关只控制身份一致性。

**风险**：facts 未写入导致 RealmGuard 误判——用「受保护请求缺 realmFacts 即 40101」的断言拦住；
`validateAccessPayload` 的 WS 调用方不受影响（facts 回调可选）。

### K2 · 元数据铺登录/刷新 + `EnforceEntry`

**目标**：登录/刷新/OTP/OAuth/微信入口用 `@Public` + `@RequireRealm` + `@RequireClientType` 表达；
`AUTH_ADMISSION_MODE=entry` 时这些端点由 `RealmGuard` 强制，其余端点仍 observe。

**文件面**

```text
apps/server/libs/guards/src/decorators/public.decorator.ts              新增：组合 JwtFree / JwtOptional + reason
apps/server/libs/guards/src/decorators/requireRealm.decorator.ts        新增（key 在 libs/const）
apps/server/libs/guards/src/decorators/requireClientType.decorator.ts   新增（key 在 libs/const）
apps/server/libs/guards/src/decorators/authenticatedOnly.decorator.ts   新增（key 在 libs/const）
apps/server/libs/guards/src/decorators/authFlow.decorator.ts           新增：entry 模式唯一标记（login/refresh）
apps/server/libs/guards/src/index.ts                                    barrel 导出
apps/server/libs/config/src/modules/auth.config.ts                      AUTH_ADMISSION_MODE（observe|entry|all|default-deny）
apps/server/libs/config/src/utils/auth-enforce.ts                       校验 AUTH_ADMISSION_MODE（显式才生效）；旧开关只读身份一致性，不做 mode 推导
apps/server/libs/config/src/utils/auth-runtime-summary.ts               启动摘要打印 mode + source（env/default）+ 旧开关
apps/server/libs/auth/src/modules/admission/auth-policy.service.ts       entry 判定 + 端策略
apps/server/libs/guards/src/guards/realm.guard.ts                       entry enforce（仅 Public 入口）
apps/server/apps/api/src/modules/auth/**/*.controller.ts                登录/OAuth/微信/OTP 加 @AuthFlow('login')；refresh 加 @AuthFlow('refresh')；OAuth callback 不标
apps/server/apps/api/test/architecture/auth-entry.registry.ts           新增：@AuthFlow handler 清单（entry 集合的唯一账本）
apps/server/libs/auth/src/modules/otp/otp.strategy.ts                  入口白名单改为读 context（保留防御性断言）
apps/server/libs/auth/src/modules/opaque/user/opaque.user.strategy.ts  同上
apps/server/apps/api/test/architecture/auth-metadata-coverage.drift.spec.ts  新增（先 warning）
apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md            §3.13 / §4.7 / §12.5 rebase 到 K 元数据（K2 退出条件）
```

> `@AuthFlow('refresh')` 的消费者是 `AuthRefreshEntryGuard` / `AuthPolicyService.evaluateRefresh`，
> 不是 `RealmGuard` entry（entry 只对 Public 匿名入口）；OAuth callback 不标 `@AuthFlow`，由 state 绑定。

**依赖**：K1。

**TDD**

- 装饰器单测：`@Public` 组合 JwtFree/Optional、`reason` 必填、空 realm/client 数组 fail-closed；
  `@AuthFlow` 只接受 `login` / `refresh`。
- entry 集合账本：`auth-entry.registry.ts` 列出全部带 `@AuthFlow` 的 handler；`entry` 模式只对
  `@AuthFlow('login')` 的 Public enforce，`@AuthFlow('refresh')` 由 RefreshEntryGuard/policy 消费；
  `device/initial` / `cap` / `sign` / `lang` / health 等 Public 保持 observe。
- `RealmGuard` entry 矩阵：`miniapp` 声明打 admin-only 登录端点 -> 40122；**消费声明的入口**非法声明
  -> 40099；非消费入口 / 已登录请求的非法声明只记录并回落默认；未声明打 admin-web 端点 -> 放行；
  跨 realm 刷新 -> 40121。
- 登录控制器集成：OTP send/verify、OPAQUE login、password login（B2/B4 落地后）在
  `entry` 模式下错误码与旧白名单一致；admin-web 零回归。
- OAuth callback：无 header + state 绑定 `admin-desktop` 时仍按 admin-desktop 签发；callback 不进
  `@AuthFlow` entry 集合，避免被默认 admin-web 误拒。
- observe/enforce 对照：同一请求在 observe 下 200、enforce 下 40122。

**验收命令**

```bash
pnpm --filter @walnut/server test
pnpm --filter @walnut/server test:security
pnpm walnut openapi:check
pnpm walnut prepush
```

**回滚 / 开关**：`AUTH_ADMISSION_MODE=observe` 立即回滚；装饰器保留但 inert。旧开关继续控制
JWT/refresh 的身份一致性，直到 K4。

**风险**：类级 `@Public` 覆盖过宽（尤其 WeChat controller）；要求类级 Public 的每个 handler 显式
`@RequireClientType` 或登记豁免。OAuth callback 的 `state` 绑定端与声明端可能不同，入口白名单要按
callback 实际签发端声明，不能照抄 login/start。

### K3 · `AuthPolicyService` 接管义务（含 native 预认证 CAP）

**目标**：CAP / Sign / MFA / Device / Risk 的「要不要做」统一由 policy 决策；guard 改读 decision；
native 预认证 CAP 按 §1.5.3 生效。

**文件面**

```text
apps/server/libs/auth/src/modules/admission/auth-policy.service.ts      新增义务决策：cap/sign/mfa/device/risk/stepUp
apps/server/libs/auth/src/modules/admission/auth-policy.module.ts       导出
apps/server/libs/config/src/utils/auth-enforce.ts                       校验 AUTH_ADMISSION_OBLIGATIONS / COVERAGE_MANIFEST；生产闸
apps/server/libs/config/src/utils/auth-runtime-summary.ts               摘要打印 mode / obligations / 两个旧开关
apps/server/libs/const/src/app/auth-admission-overrides.ts              新增：signout 的 native CAP 静态例外（owner/reason/expiresAt）
apps/server/libs/guards/src/guards/cap.guard.ts                         读 policy decision；删除自己的 resolveClientPolicy
apps/server/libs/guards/src/guards/sign.guard.ts                        读 policy decision；native 入口按 @NativePreAuth
apps/server/libs/guards/src/guards/mfa.guard.ts                         读 policy decision + memo effective 角色集（isVisitorOnly）
apps/server/libs/guards/src/guards/device.guard.ts                      读 policy decision + 写 context.device.verified
apps/server/libs/guards/src/guards/risk.guard.ts                        设备优先读 context.device；DeviceFree 时读 header 仅评分；fail-close 无设备仍 40667
apps/server/libs/guards/src/guards/risk.sensitivity.ts                  保持端点敏感度真源
apps/server/libs/guards/src/decorators/nativePreAuth.decorator.ts       新增：登录入口 native 免签意图
apps/server/libs/guards/src/context/auth-context.memo.ts                新增：getRoles 单次计算 effective 集合 / isRoot / isVisitorOnly / 权限 / dataScope；失败 fail-closed
apps/server/libs/auth/src/modules/client/client-policy.service.ts       增加 resolveWithMeta(readFailed/source/version)；判定开关迁 policy
apps/server/apps/api/test/api/auth/signout-native.api-spec.ts           新增无 cookie signout 用例（K3 唯一新增的登录链集成）
```

**依赖**：K2。

**TDD**

- policy 单元矩阵：admin-web 有 CAP / app native 无 CAP / native 设备未验证仍要 CAP / admin-mobile 不得跳过 /
  策略读取失败仍要 CAP / Sign 登录入口免签 / 登录后 native 要 signKey / MFA visitor 豁免只在 effective
  集合恰为 visitor 时成立。
- `CapGuard` 单测：admin-web + `CapFree` 仍跳过；admin-web 无 token -> 40116/40117；native 设备验证后跳过；
  策略失败不跳过；`@DeviceFree` 不写 verified，signout 只走静态 override。
- `AuthContextMemo` 单测：`getRoles` 失败时 memo 存失败，Permission/Role/MFA 全部 fail-closed；
  不回落 `request.user` 的 AT 快照；SWITCH/COMBINE/visitor 三组提权用例通过。
- **无 cookie OTP/password 登录集成不在 K3**：按评审 P1-3 移到 B2 第一批（B2 §10.2 #31–#34 在那里执行）；
  K3 只保留 CapGuard/policy 单测与无 cookie signout 集成（signout 是现有端点，不依赖 B2）。
- 无 cookie signout：`POST /auth/signout` 带 RT + `x-client-type: miniapp` + `x-device-id`，不带 cookie /
  CAP token，200 且对应 RT 行 `revoked=true`；admin-mobile 同请求仍要求 admin 档位（静态 override 只列
  signout 且 `realmAny`）。
- B2 §10.2 的 #31–#34（native CAP 策略）在 B2 第一批回归，K3 合并时只把 policy 单测作为前置门禁。

**验收命令**

```bash
pnpm --filter @walnut/server test
pnpm --filter @walnut/server test:security
pnpm --filter @walnut/server test:integration -- auth
pnpm walnut e2e:default
```

**回滚 / 开关**：`AUTH_ADMISSION_OBLIGATIONS=legacy|policy`（K3 默认 legacy，验收后切 policy）；
切回 legacy 时 guard 走旧分支，policy 仍记录 decision 供对比。

**风险**：CAP 策略读失败导致真实小程序登录 40117（可用性）；用启动摘要 + `auth_policy_error_total`
告警，并在 runbook 登记「策略服务异常时 native 登录可能被拒」。Risk 设备从 cookie 改为 context 后，
header 设备来源必须仍经 DeviceGuard 校验，不能在 Risk 里直接信任 header。

### K3.5 · 元数据回填（P0 评审新增，K3 与 K4 之间）

**目标**：在 K4 全量 fail-closed 之前，把**所有 handler** 的准入声明补齐（realm/client + 准入类别），
并让覆盖门禁在 K4 前变绿。K4 只删手写准入和切 enforce，不再同时补元数据——否则 K4 会变成
「一个 PR 既改大量 controller、又切默认语义」的不可评审变更。

**文件面**

```text
apps/server/apps/api/src/**/*.controller.ts                补 @Public / @AuthenticatedOnly / @RequireRealm / @RequireClientType
apps/server/libs/**/*.controller.ts                        同上（门禁扫描面包含 libs，不能只扫 modules）
apps/server/apps/api/src/socket/**/*.ts                    补 gateway / message handler 的同类元数据（排除生命周期钩子）
apps/server/apps/api/src/**/*.gateway.ts                   同上（若存在）
apps/server/apps/api/src/app/app.controller.ts             owner: app
apps/server/libs/app-domain/src/key/*.controller.ts        owner: app-domain/key
apps/server/libs/app-domain/src/setting/*.controller.ts    owner: app-domain/setting
apps/server/libs/app-domain/src/error/*.controller.ts      owner: app-domain/error
apps/server/libs/app-domain/src/logger/*.controller.ts     owner: app-domain/logger
apps/server/libs/app-domain/src/monitor/cache/*.controller.ts   owner: app-domain/monitor-cache
apps/server/libs/app-domain/src/monitor/server/*.controller.ts  owner: app-domain/monitor-server
apps/server/libs/app-domain/src/shared/ali/*.controller.ts      owner: app-domain/shared-ali
apps/server/libs/app-domain/src/shared/area/*.controller.ts     owner: app-domain/shared-area
apps/server/libs/app-domain/src/demo/*.controller.ts            owner: app-domain/demo
apps/server/apps/api/test/architecture/permission-coverage.registry.ts  合并后的豁免表 + `@AuthenticatedOnly`/dynamic-authz 账本
apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts 适配合并 registry 的 kind 字段（不新增第二张表）
apps/server/apps/api/test/architecture/auth-metadata-coverage.drift.spec.ts  升为全量硬失败（realm/client + 准入类别）
apps/server/apps/api/test/architecture/auth-metadata.report.ts     新增：生成覆盖清单（missing/owners/generatedAt）+ 按模块分组打印
```

> 扫描面以 `auth-metadata-coverage.drift.spec` 的 `CONTROLLER_ROOTS` 为准：`apps/api/src` + `libs`
> 全量 `.ts`，不是只扫 `modules/**`。`app.controller` 与 libs 各 controller 的 owner 必须按上表登记到
> 合并后的 registry；漏一个 owner 或漏一个路径，K3.5 的「零缺失」验收就不成立。

**依赖**：K3（policy 与元数据 key 已就位）。

**TDD / 回填顺序**

1. 先让 scanner 输出**全量报告**：按 controller 分组列出「缺 realm / 缺 client / 缺类别 / 类级 Public
   未收窄」的 handler；报告不修改任何文件。
2. 按模块回填，优先登录/刷新/OAuth/微信/设备/用户自助端点：
   - 匿名入口：`@Public({ reason })` + `@RequireClientType([...])`（登录链按实际签发端）；
   - 管理面 / admin 自助端点：**默认 `@RequireRealm('admin')`**（隐含已登录）；保留现有
     `@HasPermission` / `@HasRole`；
   - 只有明确两端共用的自助端点才用 `@AuthenticatedOnly()`，并逐个在 registry 登记
     owner/reason/expiresAt；
   - 明确只允许浏览器/桌面壳的端点：`@RequireClientType([admin-web, admin-desktop])`，不要靠默认。
3. 每个 handler 回填后必须有**恰好一个准入类别**：`@Public` / `@AuthenticatedOnly` / `@RequireRealm`；
   `@HasPermission` / `@HasRole` 作为资源授权 metadata 叠加在非 Public 类别上（管理面 =
   `@RequireRealm('admin')` + `@HasPermission`/`@HasRole`）。不允许 `@AuthenticatedOnly` + `@RequireRealm`
   双类别。
4. 每个 `@AuthenticatedOnly` handler 都必须在 registry 有登记；CI 额外跑「app realm AT × 全部
   `@AuthenticatedOnly`」矩阵，确认没有 admin 自助端点被误标成跨 realm。
   OAuth callback 是显式例外：`@Public` + reason + state 绑定，不补 `@RequireClientType`，登记
   `kind=metadata` 例外；否则 `all` 模式会用默认 admin-web 误拒顶层跳转。
5. 确实无法在本批声明的端点登记豁免：`owner`（模块负责人）、`reason`（为什么现在不能声明）、
   `expiresAt`（ISO 日期，过期即红）。豁免不得用于管理面「绕过」realm 声明。
6. 验收报告零缺失（或全部命中未过期豁免），且 `auth-metadata-coverage.drift.spec` 全绿；报告必须覆盖
   `apps/api/src` + `libs`（含 `app.controller` 与 app-domain 各 controller），把报告作为 PR 描述附件。

**TDD 断言**

- `auth-metadata-coverage.drift.spec.ts`：所有非 Public handler 有 `@RequireRealm` 或
  `@AuthenticatedOnly`；所有 Public handler 有 `reason`；类级 Public 的每个 handler 有显式
  `@RequireClientType` 或豁免；每个 handler 恰好一个准入类别；CRUD / 类级 / `@Sse` / socket handler
  都进入扫描。
- 每个 `@AuthenticatedOnly` handler 在 registry 有 owner/reason/expiresAt；`app` realm AT 调这些
  handler 的预期矩阵逐条通过（只允许真正两端共用的自助端点）。
- **entry 集合冻结**：K3.5 前后 `auth-entry.registry.ts` 的 `@AuthFlow` handler 清单 diff 必须为 0；
  K3.5 只加 realm/client/类别，不得把 device/initial/cap/sign/lang 变成 entry。
- 豁免表：悬空、重复、过期、冗余都红。
- 抽样运行期：随机挑选若干新声明端点，在 observe 模式下 `would_deny` 与声明一致（不改变请求结果）。

**验收命令**

```bash
pnpm --filter @walnut/server test -- auth-metadata-coverage
pnpm --filter @walnut/server test
pnpm walnut prepush
```

**回滚 / 开关**：K3.5 只加元数据，`AUTH_ADMISSION_MODE` 仍为 `observe` / `entry`，行为不变；回滚即
revert 注解。禁止在 K3.5 同时切 `all`——切全量是 K4 的事。

**风险**：

- **为过门禁而 blanket `@AuthenticatedOnly`**：会把「管理面」降成「任意登录用户」。回填必须按端点
  真实意图选择类别；管理面保留 `@HasPermission` / `@HasRole` 并补 realm。Review 时按模块抽查，
  不允许「全文件一个 `@AuthenticatedOnly`」。
- **漏掉 socket / 动态 handler**：scanner 必须覆盖 `@WebSocketGateway` 与 `@Sse`；否则 K4 后这些入口
  仍是裸奔。验收报告按入口类型分组。
- **豁免表变成永久白条**：每条必须有 owner/reason/expiresAt；到期未处理即红，管理面豁免尤其要少。

### K4 · `EnforceAll` + 删除手写准入

**目标**：所有端点按**K3.5 已回填**的元数据强制；controller / strategy / service 不再手写 clientType
白名单、realm 比较；旧 `resolveClientContext` / `assertEndpointClientAllowed` 调用点清零。本批
**只做 enforce 与删除**，不再新增/修改端点声明（那已在 K3.5 完成）。

**文件面**

```text
apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts       身份一致性改调 AuthPolicyService（同 lib）
apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts  刷新一致性改调 policy.evaluateRefresh（同 lib）
apps/server/libs/auth/src/modules/shared/shared.service.ts              登录 realm 一致性改调 policy.assertLoginIdentity（同 lib，纵深）
apps/server/libs/auth/src/modules/otp/otp.service.ts                    身份解析点（自动注册前）调 assertLoginIdentity
apps/server/libs/auth/src/modules/password/auth-password.service.ts     身份解析点（自动注册前）调 assertLoginIdentity（B4）
apps/server/libs/auth/src/modules/wechat/wechat-auth.service.ts         身份解析点（自动注册前）调 assertLoginIdentity
apps/server/libs/guards/src/guards/realm.guard.ts                       全量 enforce（all：缺元数据只记 metadata_missing；default-deny 才 40122）
apps/server/libs/guards/src/guards/client-profile.ts                    删除 guard 侧解析（或仅保留 context 工厂内部）
apps/server/apps/api/src/modules/auth/**/*.controller.ts                删除 assertEndpointClientAllowed / resolveClientContext
apps/server/apps/api/src/modules/auth/**/*.strategy.ts                  删除入口白名单手写
apps/server/apps/api/src/modules/auth/modules/oauth/**/*.guard.ts      保留 state.clientType；start 用 declaration，callback 用 state
apps/server/apps/api/src/modules/auth/modules/oauth/gitee/gitee.guard.ts 删除 resolveClientContext/assertEndpointClientAllowed；start/callback 分流
apps/server/apps/api/src/modules/auth/modules/oauth/github/github.guard.ts 同上
apps/server/apps/api/src/socket/socket.middleware.ts                   WS 握手复用 validateAccessPayload + 注入 AuthPolicyService；HTTP middleware 不覆盖 socket
apps/server/apps/api/src/modules/system/**/*.controller.ts              删除手写 realm / 端比较
apps/server/libs/**/*.controller.ts                                     删除手写 realm / 端比较（app-domain 各模块）
apps/server/apps/api/test/architecture/realm-decision-source.drift.spec.ts  新增：realm/ct 判定只允许在白名单文件
apps/server/apps/api/test/architecture/auth-error-ownership.drift.spec.ts   新增：4012x 抛出点 owner
apps/server/apps/api/test/architecture/auth-context-write.drift.spec.ts     收紧：handler/service 零写入
apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md    §1.5 / §7.1 / §7.2 更新为 K0–K4 已完成（K4 退出条件）
apps/server/package.json                                                   test:security 固定清单加入新 auth spec
.github/workflows/ci.yml                                                   test:security 进 required check；0 tests collected 即红
apps/server/apps/api/vitest.config.integration.ts                          passWithNoTests=false / 收集失败即失败
tooling/scripts/src/ci/prepush.ts                                          真实 PG/Redis 的 auth 子集进 prepush 或 required check
```

> K4 触碰的 `libs/auth` 文件与 `AuthPolicyService` 同属一个 lib，直接调用，**不** import
> `libs/guards`；`libs/guards` 侧通过 `AuthModule` 注入 policy。`auth-policy-boundary.drift.spec` 与
> `madge` 在 K1 已建立，K4 验收再跑一次证明无环。

**依赖**：K3.5（元数据覆盖已绿）。

**TDD**

- grep 门禁：`apps/server/apps/api/src` 内零 `resolveClientContext` / `assertEndpointClientAllowed`；
  `libs/guards/src/guards` 内零 `request.user` 早于 JWT 的读取（按 phase 白名单）。
- 错误码 owner：40121/40122 只允许出现在白名单文件；40101/40120/40123/40124 不被 RealmGuard 接管。
- `metadata_missing` 指标为 0；`all` 下缺元数据只记录放行，`default-deny` 下才 40122（K5 验证）。
- 登录/刷新/OTP/微信/OAuth 全量集成：错误码分布与基线一致，无意外新增 40121/40122。
- `assertLoginIdentity` 在 identity resolution（自动注册之前）调用：OTP verify / password / wechat 先
  比较用户行 realm × 入口 realm；`generateAuthTokens` 只做第二道断言。40137 owner 留在身份解析点，
  `RealmGuard` 不接管。
- 旧开关是**真 kill switch**：`AUTH_REALM_ENFORCE=0` + `AUTH_ADMISSION_MODE=all` 时，身份一致性回到
  observe（40121 只记录），启动摘要同时打印 `admissionMode` 与 `realmEnforce/clientEnforce`；`all` 不覆盖
  旧开关。**回归**：AT realm × 会话 realm 不一致 + 旧开关 0 -> 请求 200，`auth_admission_would_deny_total{code=40121}`
  或等价指标 +1，且不返回 40121；把旧开关切 1 后同一请求 40121。
- OAuth state 的 `clientType` 绑定仍留在 OAuth guard：gitee/github guard 删除
  `resolveClientContext` / `assertEndpointClientAllowed`；**start/url 用 `req.auth.declaration`，
  callback 用已验签的 `state.clientType`，并把显式声明的 `declaration.clientType` 传给 `consumeState`
  做交叉校验（显式不一致 -> 40122；未声明不参与）**。回归「顶层跳转无 header + state 绑定
  admin-desktop」按 admin-desktop 签发、「显式 admin-web + state admin-desktop」40122；
  `realm-decision-source.drift.spec` 白名单登记 `oauth/**/*.guard.ts` 的 `state.clientType` 使用。
- AppKeyCurrent：`GET /app/key/current/:type` 的 `AES_KEY_URL` 分支仍由 `AppKeyCurrentGuard` 动态判定；
  保留静态 `PERMISSION` 供其 RSA_PAIR 分支，并在全局 Authorization 登记 dynamic-authorization 豁免，
  避免 `AES_KEY_URL` 被静态权限误杀（K5 承接该豁免）。
- 门禁拓扑：`test:security` 固定清单包含新 auth spec；CI required check 必须跑；`0 tests collected`
  视为失败（`passWithNoTests=false`），不允许「测试收集失败但门禁绿」。
- WS 握手：`socket.middleware.ts` 复用 `validateAccessPayload` 并注入 `AuthPolicyService`；不假设 HTTP
  `AuthContextMiddleware` 覆盖 socket，也不新增手写 realm/client 比较；40121/40122 语义与 HTTP 同源。

**验收命令**

```bash
pnpm --filter @walnut/server test
pnpm --filter @walnut/server test:security
pnpm --filter @walnut/server madge
pnpm walnut e2e:default
pnpm walnut openapi:check
pnpm walnut prepush
```

**回滚 / 开关**：`AUTH_ADMISSION_MODE=observe` 回滚准入；代码删除不可热回滚，回滚需部署上一版。
不提供 per-endpoint 旁路（旁路会变成永久漏洞）。

**风险**：K3.5 的元数据回填若有「blanket 声明」，K4 会把错误意图放大成运行期拒绝；合并前必须用
K3.5 的覆盖报告逐模块复核。删除 controller 白名单后，登录入口的 40099 改由 RealmGuard 抛；
前端错误码分支需同步（40099 语义不变）。

### K5 · Permission / Role 迁全局 + DefaultDeny + 覆盖门禁硬失败

**目标**：资源授权从方法级 `@UseGuards` 迁入全局管线；`@HasPermission` / `@HasRole` 只写元数据；
没有准入类别的 handler 不能合并；运行期缺元数据 fail-closed。

**文件面**

```text
apps/server/libs/guards/src/decorators/hasPermission.decorator.ts       去掉 UseGuards，只 SetMetadata
apps/server/libs/guards/src/decorators/hasRole.decorator.ts             同上
apps/server/libs/guards/src/guards/authorization.guard.ts               新增：全局 Permission/Role/Visitor 组合判定
apps/server/libs/guards/src/decorators/dynamicAuthorization.decorator.ts 新增：动态权限豁免（AppKeyCurrent 等）
apps/server/libs/guards/src/guards/permission.guard.ts                  保留给 AppKeyCurrentGuard / 显式 UseGuards
apps/server/libs/guards/src/guards/roles.guard.ts                       同上
apps/server/libs/app-domain/src/key/key.controller.ts                   登记 dynamic-authorization 豁免；保留静态 PERMISSION 供 AppKeyCurrentGuard
apps/server/apps/api/src/app/app.module.ts                              Throttler + Authorization 依次注册（Throttler 在前）
apps/server/apps/api/src/modules/techniques/tech.module.ts              移除 Throttler APP_GUARD（迁回 app.module）
apps/server/apps/api/test/architecture/guard-order.drift.spec.ts        黄金序列加入 Authorization
apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts 扩为「准入类别 + realm/client 元数据」硬失败
apps/server/apps/api/test/architecture/auth-metadata-coverage.drift.spec.ts  保持全量硬失败（K3.5 已建立，K5 不放松）
apps/server/apps/api/test/architecture/permission-coverage.registry.ts        沿用 K3.5 的合并豁免表；只允许收紧，不新增白条
```

**依赖**：K4。

**TDD**

- 覆盖门禁：CRUD 复合装饰器、类级 `@HasPermission` / `@HasRole`、`@Public`、`@AuthenticatedOnly`、
  `@WebSocketGateway` / 动态 handler 都进入扫描；缺**准入类别** -> 红；K3.5 已通过的全量声明
  不允许回退。
- 豁免表：悬空、重复、过期、冗余（已声明却仍豁免）都红；新增豁免必须有 owner/reason/expiresAt。
- `Authorization` 单测：root 短路、visitor 只读、SWITCH/COMBINE、空数组 fail-closed；无静态元数据时
  **不进入** Authorization（default-deny 由 RealmGuard 返回 40122）。
- 运行期默认拒绝：`default-deny` 下无元数据的非 Public handler 返回 40122；有权限/角色元数据但
  provider 失败仍 40105/40106。
- `AppKeyCurrentGuard` 动态权限路径仍生效：`GET /app/key/current/:type` 在全局 Authorization 中登记
  dynamic-authorization 豁免（保留静态 `PERMISSION` 给 `AppKeyCurrentGuard` 的 RSA_PAIR 分支）；
  `AES_KEY_URL` 仍「登录即可读」，`RSA_PAIR` 仍判 `app:key:read`，不被全局 Authorization 误杀。
- 限流语义回归：Authorization 在 Throttler **之后**；未授权请求仍消耗配额，40105/40106 与 429 的
  优先级与现状一致。
- guard-order spec：K5 后 Throttler 与 Authorization 都从 `app.module.ts` 摊平，Throttler 位次在前；
  `tech.module.ts` 不再有 APP_GUARD，worker 不依赖该注册。

**验收命令**

```bash
pnpm --filter @walnut/server test
pnpm --filter @walnut/server test:security
pnpm walnut prepush
pnpm walnut e2e:default
```

**回滚 / 开关**：恢复 `@HasPermission` / `@HasRole` 的 `UseGuards`、移除全局 Authorization 注册；
覆盖门禁可先降回 warning。回滚必须同步 guard-order spec，避免「spec 绿、运行时旧」。

**风险**：高。顺序变化 + 运行期默认拒绝会一次性暴露「元数据对但执行顺序不对」的端点；K3.5 已保证
元数据齐备，本批必须先用 observe 对照 + `would_deny` 指标验证，再切 `default-deny`。
`AppKeyCurrentGuard` 是双执行点，需在 K6 评估是否并入 Authorization。

### K6 · 文档 / 清理 / 删除旧开关

**目标**：删除过渡开关与过渡装饰器，更新文档与计划状态，让「没有第二套判定」成为可执行事实。

> **状态**：已完成（2026-12-13）。旧 env（`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` /
> `AUTH_ADMISSION_OBLIGATIONS`）只保留「出现即忽略 + 启动 warn」的集中告警；身份一致性始终
> enforce，CAP / Sign / MFA / Device / Risk 只走 `AuthPolicyService`。`AuthAdmissionCoverageManifest`
> 生产闸已落地（`all` / `default-deny` 缺清单或覆盖不完整即启动失败）；清单改由
> `pnpm walnut auth:manifest` 从源码生成（带 `sourceDigest`），启动闸比对当前代码 digest，
> 手写零值 JSON / 过期清单不再能通过（发布命令的 T2 已完成）。

**文件面**

```text
apps/server/libs/config/src/utils/auth-enforce.ts                       删除旧开关解析 / AUTH_ADMISSION_OBLIGATIONS；生产闸只认 AUTH_ADMISSION_MODE
apps/server/libs/config/src/modules/auth.config.ts                      删除 realmEnforce/clientEnforce 字段
apps/server/libs/config/src/utils/auth-runtime-summary.ts               更新摘要
apps/server/libs/guards/src/guards/cap.decorator.ts                     删除 CapFreeNative（若 B2 已加）
apps/server/apps/api/src/modules/auth/**/*.ts                           删除 SignFreeNative / CapFreeNative 残留
apps/server/AGENTS.md                                                   Security Guard 执行顺序更新（Realm / Authorization）
apps/docs/src/zh-CN/content/backend/permissions/authorization.md        目标形态与错误码优先级
apps/docs/src/zh-CN/content/backend/permissions/token-session.md        会话/刷新 owner 说明
apps/docs/src/zh-CN/content/backend/permissions/error-codes.md          40121/40122/40137 归属
apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md            K2 已 rebase；K6 只做最终一致性检查
apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md    K4 已 rebase；K6 只做最终一致性检查
apps/server/apps/api/test/architecture/auth-cleanup.drift.spec.ts       新增：旧开关 / 旧装饰器 / 手写判定不再出现
```

**依赖**：K5。

**TDD**

- `auth-cleanup.drift.spec.ts`：`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 不再出现在 `apps/api/src` /
  `libs`（文档与迁移说明除外）；`SignFreeNative` / `CapFreeNative` 不存在；controller 不 import
  `resolveClientContext` / `assertEndpointClientAllowed`。
- 文档门禁：`pnpm walnut lint:docs-refs`、`pnpm walnut lint:adr`、`pnpm walnut lint:doc-ts`、
  `pnpm walnut build:docs` 全绿。

**验收命令**

```bash
pnpm walnut prepush
pnpm walnut build:docs
pnpm walnut lint:docs-refs
pnpm walnut e2e:default
```

**回滚 / 开关**：保留一个发布周期的 `AUTH_ADMISSION_MODE=observe` 能力；旧 env 被删除后，
回滚需部署上一版。文档更新随代码同一提交，避免「代码已删、文档还在教旧开关」。

**风险**：部署环境仍设置旧 env 不会导致启动失败（K6 口径：忽略 + 启动 warn，发布说明要求删除）；
若旧 env 的值与 `AUTH_ADMISSION_MODE` 冲突，以新开关为准并在摘要打印。B2/QR 计划的状态若不同步，
会再次出现「计划说旧写法、代码已是新写法」的漂移。

## 3. 默认拒绝与迁移

### 3.1 CI 静态覆盖门禁

新增 `auth-metadata-coverage.drift.spec.ts`，**分两层升级**，避免 K4 与元数据回填混在一个 PR：

| 阶段 | 门禁强度                                  | 覆盖面                                                                                                                                                                                                                                       |
| ---- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K2   | warning（只报告，不红）                   | realm/client/Public/类别的全量报告，供 K3.5 回填                                                                                                                                                                                             |
| K3.5 | **全量硬失败（realm/client + 准入类别）** | 非 Public handler 必须有 `@RequireRealm` 或 `@AuthenticatedOnly`；Public 必须有 reason；每个 handler 恰好一个准入类别（`Public` / `AuthenticatedOnly` / `RequireRealm`）；`@HasPermission`/`@HasRole` 可叠加；类级 Public 已收窄；豁免表齐全 |
| K5   | **保持全量硬失败 + 运行期 DefaultDeny**   | 与 K3.5 同一份判据；K5 增加 Authorization 全局执行与运行期缺元数据拒绝，不新增元数据                                                                                                                                                         |

判据：

- 扫描 `apps/api/src` 与 `libs` 下全部 `.ts`（不按文件名过滤），解析 `@Controller` 与
  `@WebSocketGateway` 的 handler。
- 非 Public handler 满足二者之一：有 `@RequireRealm`，或有显式 `@AuthenticatedOnly`
  （表示「任意 realm」，只允许真正两端共用的自助端点）；`@RequireClientType` 是可选的收窄条件。
- 每个 `@AuthenticatedOnly` handler 必须在 registry 登记 owner/reason/expiresAt；CI 另跑
  「app realm AT × 全部 `@AuthenticatedOnly`」预期矩阵，防止 admin 自助端点被批量误标。
- 类级元数据按继承处理；类级 `@Public` 的每个 handler 必须有方法级 `@RequireClientType` 或豁免。
- CRUD 复合装饰器、`@Sse`、`@All`、未知路由拼装方式都进入扫描；不能靠「扫描器不认识」逃逸。
- Socket：`@SubscribeMessage` 的消息 handler 进入扫描；`onGatewayInit` / `onGatewayConnection` /
  `onGatewayDisconnect` / `afterInit` 等生命周期钩子**排除**（它们不是请求入口）。
- 豁免表**只有一份**：`permission-coverage.registry.ts`，字段 `handler` / `kind`（route-coverage /
  metadata / authenticated-only / dynamic-authz）/ `owner` / `reason` / `expiresAt`；
  悬空、重复、过期、冗余（已有元数据却仍豁免）都红。
- K3.5 的验收就是「全量零缺失（或全部命中未过期豁免）」；K4 不再补元数据，K5 只加全局执行与运行期拒绝。

### 3.2 运行期 fail-closed 与 `all` / `default-deny` 的区别

- **`all`（K4）**：有元数据 -> enforce；**缺元数据 -> 只记 `auth_metadata_missing_total` 并放行**
  （不返回 40122）。这是为了在 K3.5 覆盖报告之外的漏网端点仍可用，同时让指标暴露缺口。K4 的验收要求
  `metadata_missing` 为 0，但不把「缺元数据」本身变成 40122。
- **`default-deny`（K5）**：缺元数据 -> **40122**（配置缺失，不是权限不足）；有类别但
  `@RequireRealm` 缺失且不是 `@AuthenticatedOnly` -> 40122。
- `Authorization`（K5）：`@HasPermission` / `@HasRole` 元数据缺失但路由被声明为资源类 ->
  40105/40106（现有 guard 的 fail-closed 保留）。
- `req.auth` 缺失（middleware 未注册 / 装配错误）-> 40101 + error 日志；集成测试必须覆盖。
- observe 模式：只写 `would_deny`，不改变**新增** identity/endpoint realm 判定的 allow/deny；
  `would_deny` 不写响应、不抛错。入口声明合法性（40099）与端点 client 白名单（40122）是既有行为，
  K2 后由 RealmGuard 始终执行（见 §1.4.3 I9），不受 observe 影响。
- **`entry`（K2）**：**只对带 `@AuthFlow` 的**登录/刷新/OAuth/微信/OTP 入口 enforce；其余 Public
  （device/initial、cap、sign、lang、health）保持 observe。

### 3.3 开关与兼容

| 阶段  | 新开关                                                    | 旧开关                         | 行为                                                              |
| ----- | --------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------- |
| K0–K1 | **不读取 / 不推导** `AUTH_ADMISSION_MODE`；硬默认 observe | 继续作为身份一致性的**真开关** | 零行为变化；旧开关 true 不会被解释成 `all`                        |
| K2–K3 | `AUTH_ADMISSION_MODE=observe/entry`（显式才生效）         | 同上                           | 新开关只管路由准入；旧开关管身份一致性                            |
| K3.5  | 仍为 `observe` / `entry`                                  | 同上                           | 只补元数据；覆盖门禁全量硬失败，行为不变                          |
| K4    | `AUTH_ADMISSION_MODE=all`                                 | **仍是真开关**（不是别名）     | 有元数据 enforce，缺元数据只记录；旧开关仍可切 0 回 observe       |
| K5    | `AUTH_ADMISSION_MODE=default-deny`                        | 同上                           | 缺元数据运行期 40122 + CI 硬失败                                  |
| K6    | `AUTH_ADMISSION_MODE` 唯一真源                            | 删除                           | 生产必须显式设置；`AUTH_ALLOW_OBSERVE_IN_PROD` 保留为临时观察豁免 |

**兼容规则**：

- **K0–K1 禁止从旧开关推导 `all`**：两个旧开关都 true 时也只按 observe 运行。`AUTH_ADMISSION_MODE`
  在 K0–K1 未实现/不读取；启动摘要打印 `admissionMode=observe (source=default-k01)`。
- K2 起 `AUTH_ADMISSION_MODE` 只在**显式设置**时生效，默认 observe；启动摘要打印
  `source=env|default`，不打印旧开关推导。
- `all` / `default-deny` 是**生产敏感模式**：生产启动闸要求
  `AUTH_ADMISSION_MODE` 显式 + `AUTH_ADMISSION_COVERAGE_MANIFEST` 指向 K3.5 生成的覆盖清单；启动校验
  `handlers/controllers > 0`、五个缺失计数为 0、`allZero` 与实算一致、`sourceDigest` 匹配当前代码
  （清单由 `pnpm walnut auth:manifest` 生成，不是手写 env）。
  缺少覆盖标记时拒绝启动，避免「元数据没回填就全量 fail-closed」。
- 旧开关在 K6 前始终是**身份一致性的 kill switch**：K4 的 `all` 不覆盖它们；运维把旧开关切 0
  仍是合法的紧急回滚（身份一致性回到 observe），启动摘要必须同时打印两个轴的状态。
- `AUTH_ADMISSION_OBLIGATIONS=legacy|policy` 进生产启动校验与启动摘要；生产默认按发布批次显式设置，
  不允许脏值静默回落。
- K6 删除旧开关后，`auth-enforce.ts` 的生产闸只要求 `AUTH_ADMISSION_MODE` 显式；旧 env 被忽略并在
  启动日志打 warn，发布说明要求删除。

### 3.4 灰度顺序

```mermaid
stateDiagram-v2
  [*] --> Observe
  Observe --> EnforceEntry: 身份不一致 would_deny 清零 + 登录/刷新回归通过
  EnforceEntry --> EnforceAll: K3.5 覆盖绿 + 登录/刷新/OTP 全绿
  EnforceAll --> DefaultDeny: 覆盖门禁硬失败 + 豁免表 owner/到期日齐备
  DefaultDeny --> EnforceAll: 回滚（关 DefaultDeny）
  EnforceAll --> EnforceEntry: 回滚（缩允许集）
  EnforceEntry --> Observe: 紧急回滚
```

1. **staging observe**：K0–K1 全量；**身份不一致**的 `would_deny` 与预期矩阵对齐；P99 预算内。
2. **staging EnforceEntry**：K2；登录/刷新/OTP/微信/OAuth 全绿。
3. **staging K3.5**：元数据回填 + 全量覆盖门禁绿；用覆盖报告逐模块复核，行为仍 observe/entry。
4. **prod observe**：先只开指标，观察一个完整业务周期（覆盖早晚高峰/续期）。
5. **prod EnforceEntry**：登录/刷新先强制；出问题只缩允许集，不关总开关。
6. **prod EnforceAll**：K4；要求 K3.5 覆盖报告已绿；保留 `observe` 作为紧急回滚。
7. **prod DefaultDeny**：K5；先 warning 报告，清零后再硬失败。

回滚只用一个全局开关 + 允许集配置；**不做 per-endpoint 旁路**（旁路会成为永久漏洞）。

### 3.5 指标与日志

- `auth_admission_decisions_total{stage,decision,code}`；
- `auth_admission_would_deny_total{code}`（observe 专用）；
- `auth_context_missing_total`；
- `auth_policy_error_total{stage}`；
- `auth_metadata_missing_total{route}`（`all` 模式缺元数据只记录；`default-deny` 同时拒绝）；
- `auth_declaration_invalid_total{consumer}`（已登录/非消费入口只记录；消费入口才 40099）；
- `auth_admission_decision_duration_seconds`（直方图，用于 P99 预算）；
- `auth_admission_native_cap_exempt_total{client_type}`（native 预认证 CAP 跳过，仅枚举值）。

日志只对 `would_deny` / 拒绝打结构化行：`requestId`、`route`、`stage`、`code`、`reason`、
`policyVersion`；不打印 token、session key、deviceId 全值（deviceId 只打前缀）。日志失败 try/catch 吞掉。

## 4. 与现有功能计划的关系

### 4.1 K 是硬前置

- **B2/B3/B4（App realm OTP / 小程序 / 密码）**：**K2 解锁 metadata / DTO / service 面**（OTP
  send/verify、password login 的路由与声明、capabilities、小程序 OTP UI）；**B2 #31–#34 的无 cookie
  native 登录依赖 K3**（native CAP 策略），不是 K2。B4 的已登录端点（set/change/reauth）与 legacy 微信
  受保护端点仍需 K3 的 native CAP 义务、K4 的 EnforceAll 后才能收尾。无 HTTP 判定的前置批（契约、DTO、
  OTP 状态机、密码 KDF、迁移）可并行。
  > 交接口径：B2 若在 K3 前落地，`SignFreeNative` / `CapFreeNative` 两条件过渡必须写 owner（B2 负责人）
  > 与删除验收（K3 合并时删除第二个分支）；K3 合并后 **不允许**保留两条件实现。B2 第一批 #31–#34 的
  > 进入条件写「K3 已合并或 policy/CapGuard 单测已存在」，不再写成「K2 即可」。
- **QR / device 端点批**：**K4 解锁**；Q1 / D0 / D1 / M0b 等排在 K4 之后，无 HTTP 判定的
  H0/H1/H2/H4/Q0/M0a 可并行。
- **K3.5 不改变解锁点**：它只补元数据，不新增能力；B2 metadata 面仍以 K2 为门槛，native 登录以 K3 为
  门槛，QR 仍以 K4 为门槛。
- **计划文档 rebase 是退出条件，不是 K6 尾巴**：B2 §3.13 / §4.7 / §12.5 在 K2 退出时更新为「metadata +
  policy」；QR §1.5 / §7.1 / §7.2 在 K4 退出时更新为「K0–K4 已完成」；K6 只做最终一致性检查。
- **理由**：这些都是新判定面；在 K 之前开工会复制 A3 描述的「最近实现」模式。

### 4.2 B2 计划需要回改的章节

| B2 章节         | 现状                                                                        | K 落地后的回改                                                                                                                     |
| --------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| §3.13 D13       | `SignFreeNative` / `CapFreeNative` / `assertEndpointClientAllowed` 过渡形态 | 改为 `@Public` + `@RequireRealm` + `@RequireClientType` + `@NativePreAuth()`；`assertEndpointClientAllowed` 不再由 controller 调用 |
| §4.2 / §4.7     | OTP/password 端点守卫矩阵                                                   | CAP 预认证由 `AuthPolicyService` 全局裁决；`CapFreeNative` 删除或降为 intent 元数据；Risk 设备从 context 读                        |
| §4.7.1          | native CAP 策略                                                             | 保留为 K3 的输入；实现点从 `CapGuard` 分支上移到 `AuthPolicyService`；按 **四条件 + realm floor** rebase，signout 走静态 override  |
| §10.2 #31–#34   | 无 cookie native 用例                                                       | **B2 第一批**执行（K3 只留 policy/CapGuard 单测）；K4 再加登录后 `/auth/permissions`、`/system/user/me` 回归                       |
| §11 Batch B2/B4 | 文件清单含 guard 接线                                                       | 删除 `SignFreeNative` / `CapFreeNative` 文件项，改为元数据 + policy                                                                |
| §12.5           | rebase 说明                                                                 | 明确「K 先落地时，B2 只保留服务逻辑与 DTO；guard 接线按 K 重写」                                                                   |
| §13 R7/R16      | native 误放行 / CAP 残余风险                                                | R7 判据改为四条件 + realm floor + signout 静态 override；R16 由所有者接受并登记                                                    |

> **退出条件**：§3.13 / §4.7 / §12.5 的 rebase 必须在 **K2 退出前**完成（B2 的 metadata/DTO/service 面
> 依赖它），不能留到 K6；K3 合并时再删除 `SignFreeNative` / `CapFreeNative` 的第二个分支。

**40137 的特别说明**：B2 §3.13 写「40137 由 RealmGuard 统一抛」。K 的约束是 **40121/40122 owner 不变**，
且 40137 尚未进 contract。建议 rebase 为：

- 登录/密码/OTP 的「用户 realm × 入口 realm」不一致由**身份解析点（自动注册之前）**抛 40137（B2 自己的
  五层同步）；`generateAuthTokens` 只做纵深断言，不承担唯一判定；
- `RealmGuard` 只抛 40122（入口 client 不在端点允许集 / 端点 realm 不匹配）；
- 若所有者坚持 RealmGuard 抛 40137，必须在 K2 同一批完成 contract / ErrorMap / i18n / OpenAPI /
  文档基线五层同步，并把它列为 K2 的显式例外。默认不这么做。

### 4.3 QR / device 计划需要回改的章节

| QR 章节               | 回改                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------- |
| §1.5「Auth 内核衔接」 | 保留语义；装饰器名以 K 最终契约为准（`@Public` / `@RequireRealm` / `@RequireClientType`） |
| §3 端点声明表         | `@Public` 需带 reason；已登录端点补 `@RequireRealm`；`@RequireClientType` 允许集与 K 一致 |
| §7.1 批次依赖         | K 仍是 Q1/D0/D1/M0b 的前置；K4 后才开工                                                   |
| §7.2 执行顺序         | 顺序 2 的「K 外部」改为「K0–K4」；K5 不阻塞端点批                                         |
| §7.6 原生签名         | 删除「端点自行声明 SignFree/SignFreeNative」；改由 `@NativePreAuth` + policy              |
| §8 测试               | 跨 realm 用例按 K 的错误码契约（40122 / 40137 归属见 §4.2）                               |

> **退出条件**：QR 的 §1.5 / §7.1 / §7.2 在 **K4 退出前**更新为「K0–K4 已完成、K5 不阻塞」；K6 只做
> 最终一致性检查，不能作为 QR 端点批的前置文档工作。

### 4.4 K 落地后功能计划统一使用的表达

- 匿名入口：`@Public({ reason })` + `@RequireClientType([...])`；需要 native 免签时加 `@NativePreAuth()`。
  唯一不走装饰器的例外是 `/auth/signout`：它在 `auth-admission-overrides.ts` 登记 native CAP override。
- 已登录：`@RequireRealm('admin')` + `@RequireClientType([...])`；资源权限沿用 `@HasPermission` /
  `@HasRole`（K5 后全局生效）。
- 不再出现：`assertEndpointClientAllowed`、`resolveClientContext`、`user.realm !== getRealmByClientType(ct)`、
  `SignFreeNative` / `CapFreeNative`、端点内手写白名单。
- 策略：`require_sign` / `require_cap` / `require_mfa` / `onNewLogin` 由 `AuthPolicyService` 按端策略裁决；
  端点不自行豁免。

## 5. 测试矩阵

| 面                           | 测试                                                                                                        | 判据                                                                                                                                                                               | 环境 / 命令                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Guard 顺序                   | `guard-order.drift.spec.ts` + `auth-pipeline.registry.ts`                                                   | Realm 在 JWT 后、第二个 Risk 前；Throttler 在 Authorization 前（K5）；Risk/Cap 各两次                                                                                              | 源码级，`pnpm --filter @walnut/server test` |
| 元数据回填（K3.5）           | `auth-metadata-coverage.drift.spec.ts` + `auth-metadata.report.ts`                                          | 全 handler 有 `@Public` reason / `@RequireRealm` / `@AuthenticatedOnly`，且恰好一个准入类别；类级 Public 已收窄；CRUD/类级/socket 全覆盖；豁免 owner/reason/expiresAt 非空且未过期 | 源码级                                      |
| 准入类别（K5）               | `permission-coverage.drift.spec.ts` + `auth-metadata-coverage.drift.spec.ts`                                | 每个 handler 恰好一个准入类别 `@Public` / `@AuthenticatedOnly` / `@RequireRealm`；`@HasPermission`/`@HasRole` 可叠加；K3.5 已通过的全量声明不可回退                                | 源码级                                      |
| AuthenticatedOnly 账本       | `auth-metadata-coverage.drift.spec.ts` + auth API matrix                                                    | 每个 `@AuthenticatedOnly` 登记 owner/reason/expiresAt；app AT 只命中真正两端共用的自助端点；admin 自助默认 `@RequireRealm('admin')`                                                | 源码级 + 真实 PG/Redis                      |
| 依赖无环                     | `auth-policy-boundary.drift.spec.ts` + `madge`                                                              | 整个 `libs/auth/src` 不 import `libs/guards`；旧开关 env 只在 admission；循环依赖为 0                                                                                              | 源码级                                      |
| RealmGuard 判定矩阵          | `realm.guard.spec.ts`                                                                                       | AT/会话/RT/声明/端点/策略六轴表驱动；第 3 行先于第 2 行；shareToken 只放宽 ct                                                                                                      | 单元 + 集成                                 |
| entry 集合                   | `auth-entry.registry.ts` + `auth-metadata-coverage.drift.spec.ts`                                           | `entry` 模式只对 `@AuthFlow('login')` 的 Public enforce；refresh 由 RefreshEntryGuard/policy；`device/initial`、cap、sign、lang、health 保持 observe；K3.5 前后 entry 清单 diff=0  | 源码级 + 集成                               |
| 角色事实 / 提权              | `shared.service.spec.ts` + authorization matrix                                                             | SWITCH root+低权 current=低权、COMBINE visitor+admin、角色撤销后 stale visitor 均按 `getRoles` memo 判定；JWT 无 effective 字段；memo 失败拒绝                                     | 单元 + 真实 PG/Redis                        |
| 无 cookie native             | auth api-spec（**B2 第一批**，非 K3）                                                                       | 只带 `x-client-type: miniapp` + `x-device-id`，无 cookie，登录成功；登录后 `/auth/permissions`、`/system/user/me` 不被 CAP 预认证拦                                                | 真实 PG/Redis                               |
| 无 cookie signout            | auth api-spec（signout）                                                                                    | `POST /auth/signout` 带 RT + `x-client-type: miniapp` + `x-device-id`，无 cookie / CAP token，200 且 RT 被撤销；`@DeviceFree` 不伪造 verified                                      | 真实 PG/Redis                               |
| admin-web / admin-mobile CAP | `cap.guard.spec.ts` + API spec                                                                              | admin-web 无 token 仍 40116/40117；admin-mobile（admin realm）不得走 native 例外（signout 静态 override 除外）；`CapFree` 只豁免显式端点                                           | 单元 + 集成                                 |
| 策略失败 / 无设备            | policy 单测 + risk/cap 单测                                                                                 | 策略读失败 -> 要求 CAP（不跳过）；DeviceFree + fail-close 无设备仍 40667；signout fail-open 只写 riskDegraded                                                                      | 单元                                        |
| 跨 realm / 错误码            | 登录/刷新 API spec                                                                                          | 跨 realm 端点 40122；token×会话不一致 40121；RT 归属不符 40102；40101/40120/40123/40124 owner 不变                                                                                 | 真实 PG/Redis                               |
| 40121 owner / kill switch    | 双模式对照 spec                                                                                             | RealmGuard 不抛 40121；`AUTH_REALM_ENFORCE=0 + all + AT×会话不一致` -> 200 + 40121 指标；切 1 -> 40121                                                                             | 真实 PG/Redis                               |
| observe / enforce            | 双模式对照 spec                                                                                             | observe 下 200 + `would_deny` 指标；enforce 下 40122；同一请求两种模式结果可解释                                                                                                   | 集成                                        |
| 性能                         | `auth_admission_decision_duration_seconds` P99                                                              | 认证/准入链 P99 不高于现状 + 5ms（不含业务 handler）；策略 memo 生效，Realm 不新增 Redis 读                                                                                        | staging 压测 / 指标对比                     |
| 真实拓扑                     | `test:security` / `test:integration` / `e2e:default`                                                        | 真实 PG/Redis + 真实 HTTP；关键 auth 套件进 merge gate；测试收集失败即红                                                                                                           | 见命令                                      |
| 门禁拓扑                     | `apps/server/package.json` / `ci.yml` / `vitest.config.integration.ts`                                      | test:security 固定清单含新 spec；required check 必跑；`0 tests collected` 判红；fork PR 跳过需显式标注                                                                             | CI                                          |
| 上下文缺失 / 策略失败        | 装配错误 spec + policy 单测                                                                                 | 缺 `req.auth` -> 40101；策略读失败 -> 最严默认；决策日志失败不影响请求                                                                                                             | 单元 + 集成                                 |
| A3 复发门禁                  | `realm-decision-source.drift.spec.ts` / `auth-error-ownership.drift.spec.ts` / `auth-cleanup.drift.spec.ts` | 新端点不得再出现手写 realm/client 判定；4012x 单 owner；旧开关/旧装饰器不再出现                                                                                                    | 源码级                                      |

**命令口径**（以各包 `package.json` 与根命令表为准）：

```bash
pnpm --filter @walnut/server test
pnpm --filter @walnut/server test:security
pnpm --filter @walnut/server test:integration -- auth
pnpm walnut e2e:default
pnpm walnut openapi:check
pnpm walnut prepush
```

> `test:security` 依赖真实 PG/Redis 与 `ENV_KEYS`；fork PR / 无密钥环境按其现有跳过规则执行，但
> 合并前的 required check 必须跑过。`test:integration -- auth` 的过滤参数以 vitest 配置为准。

## 6. 风险

| 风险                              | 影响                                                              | 缓解                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guard 顺序改错                    | CAP/Risk 语义反转、Sign 在 JWT 前失败、Realm 看不到 subject       | 装配即真源；drift spec + phase registry；Realm 只插固定槽位；K5 的 Authorization 严格在 Throttler 之后                                                                                                                                                                                                                                                          |
| K5 限流语义（P1-5）               | Authorization 抢在 Throttler 前，未授权请求不消耗配额             | 把 Throttler 注册迁回 app.module 并排在 Authorization 前；guard-order spec 断言两者顺序；补 429 vs 40105 回归                                                                                                                                                                                                                                                   |
| 上下文未创建 / 未写入             | 所有 guard 读不到 facts，或误判匿名                               | middleware 注册测试 + 集成测试；缺 `req.auth` -> 40101；finalize 断言 subject/realmFacts；启动摘要打印上下文版本                                                                                                                                                                                                                                                |
| JWT 预算角色事实（P0-1）          | SWITCH/COMBINE 提权、stale visitor、AT 快照回退                   | JWT 只写原始事实；effective 集合/isRoot/isVisitorOnly 只在 `AuthContextMemo`；`getRoles` 单次计算；memo 失败 fail-closed                                                                                                                                                                                                                                        |
| `@AuthenticatedOnly` 批量误用     | app realm 用户进入 admin 自助端点                                 | admin 默认 `@RequireRealm('admin')`；`@AuthenticatedOnly` 逐个登记 owner/reason；app AT × 预期矩阵                                                                                                                                                                                                                                                              |
| K0/K1 旧开关推导 `all`（P0-5）    | 覆盖未回填就全站 40122                                            | K0–K1 硬默认 observe、不从旧开关推导；mode 只在 K2 后显式生效；`all`/`default-deny` 要求覆盖清单 missing=0                                                                                                                                                                                                                                                      |
| entry 集合漂移（P1-1）            | K3.5 给所有 Public 补 client 元数据，device/cap/sign 被误 enforce | entry 只看 `@AuthFlow('login')`；refresh 走 RefreshEntryGuard；K3.5 前后 `auth-entry.registry.ts` diff=0；非 entry Public 在 entry 模式 observe                                                                                                                                                                                                                 |
| 默认拒绝误伤                      | 合法端点 401/40122，业务不可用                                    | K3.5 先回填并让覆盖门禁绿；K4 才 enforce；豁免表 owner/reason/expiresAt；K2 只 EnforceEntry                                                                                                                                                                                                                                                                     |
| 元数据回填质量（K3.5）            | 为过门禁 blanket `@AuthenticatedOnly`，管理面降级                 | 按端点意图选类别；管理面保留 `@HasPermission`/`@HasRole` + realm；模块 owner 抽查；覆盖报告作 PR 附件                                                                                                                                                                                                                                                           |
| 策略读失败                        | 登录/刷新被拒，或策略失效时误放行                                 | `resolve()` 保留默认兜底，但 `readFailed` 由入口 / CAP / Device / Sign / MFA / AT / refresh 消费：入口 / AT / refresh 读失败受控 40122、MFA 恒要求 MFA + setup（visitor 不豁免）、失败不写缓存；`auth_policy_error_total` 告警；runbook 登记；登录入口→签发残余窗口已由 Round3 关闭（`generateAuthTokens` 用 `resolveWithMeta`，`readFailed` ⇒ 40122 先于写腿） |
| 双份策略读取                      | P99 上升                                                          | `AuthContext.policy` 记录 entry/subject 两次解析；同一阶段只解析一次；60s 缓存保留；P99 预算 +5ms                                                                                                                                                                                                                                                               |
| JWT-free 登录入口没有 RealmGuard  | 登录链绕过统一判定，B2 过渡检查永远删不掉                         | RealmGuard 是全局 guard，JwtFree 时走匿名分支；spec 断言登录端点确实经过 Realm；K2 的 entry 矩阵覆盖 OTP/OAuth/微信                                                                                                                                                                                                                                             |
| DeviceFree / signout 边界         | 无设备事实被误当「已验证」，CAP 被绕过或 signout 被误拦           | DeviceFree 不写 verified；signout 只走静态 override；无 cookie signout 回归；Risk 只把 header 设备当评分输入                                                                                                                                                                                                                                                    |
| native CAP 条件漂移（B2 两条件）  | K 四条件与 B2 两条件不一致，rebase 时误放行                       | K3 明确四条件（两条件 + require_cap + realm floor=app）；B2 §4.7.1 rebase 时按 K；admin-mobile 不走 native 例外                                                                                                                                                                                                                                                 |
| 匿名声明 native 的残余风险        | 自报 miniapp + 合法设备可跳过 CAP，机器人防护减弱                 | 明确 CAP 对声明 native 不再有效；Device 存在/封禁/锁定、Risk、限流/日预算、realm 白名单、审计补偿；所有者书面接受                                                                                                                                                                                                                                               |
| A3 复发：下一个端点复制最近实现   | 新端点再次长出散判定，K 后仍可能回归                              | `realm-decision-source` grep 门禁；覆盖门禁检查 realm/client 而不只是权限；review checklist 禁止 controller 手写准入；K6 清理断言                                                                                                                                                                                                                               |
| 40137 / 40121 / 40122 归属漂移    | 前端错误码分支错乱，B2 与 K 互相打架                              | K 默认只让 RealmGuard 抛 40122；40121 仍归 JWT/refresh；40137 归身份解析；owner 表 + `auth-error-ownership.drift.spec`                                                                                                                                                                                                                                          |
| 旧开关兼容期误判                  | 以为已全强制，实际身份一致性还在 observe                          | 启动摘要打印 mode/两个旧开关；K4 的 `all` 不覆盖旧开关（仍是 kill switch）；`all`/`default-deny` 要求覆盖清单 missing=0；K6 删除旧开关                                                                                                                                                                                                                          |
| K5 双执行点（AppKeyCurrentGuard） | 权限判定跑两次或漏一次                                            | 全局 Authorization 只处理静态元数据；动态路由登记豁免；K6 评估并入                                                                                                                                                                                                                                                                                              |

> **2026-12-19 更新（F-04 已 fail-closed，取代 2026-12-18 口径）**：上表「策略读失败 → 登录/刷新被拒」现在覆盖**登录 / 注册入口、CAP 等义务面，以及登录后的 AT 校验与 refresh 轮换**。2026-12-18 夜间曾按 [D-05](./auth-module-audit-2026-12-15-decisions.md) 把「登录后 JWT / refresh 的 `status` / `shareToken` 读失败回落默认」登记为**已接受风险**；该口径**已被 Round2 修复取代，不再是当前实现**。现在 `validateAccessPayload`、refresh 轮换、`isShareTokenAllowed` 全部消费 `resolveWithMeta.readFailed`：读失败 → 受控 **40122**（先于 shareToken / 身份一致性与任何轮换写腿），不写 60s 缓存、恢复即回源；正常 `status=false` 仍 40122；CAP / Device / Sign / MFA 读失败按最严默认（MFA 对全 realm 要求 MFA + setup、visitor 不豁免）。**残余窗口**：登录入口 `evaluateLoginEntry` 读失败已 40122，但入口 → `shared.service.generateAuthTokens` 的签发仍用 `resolve()`；两次读之间瞬时失败仍可能回落默认签发，需另批消除。详见 [台账 §9](./auth-module-audit-2026-12-15-ledger.md)、[最终收口计划 §9](./auth-permission-audit-final-closure-plan.md) 与 gitignored 的 `reports/auth-failclosed-round2-report.md`。

> **2026-12-19 Round3 更新（F-04 残余已关闭；F-09 仍开放）**：上述「登录入口 → `generateAuthTokens` 签发瞬时读失败」残余窗口已关闭——`shared.service.generateAuthTokens` 改用 `resolveWithMeta`，`readFailed === true` 时 warn + 抛 `WalnutAdminExceptionClientNotAllowed`（**40122**），位置在 `applyNewLoginPolicy` / `createAuthSession` / AT / RT / 设备绑定之前；`shared.service.spec.ts` +1 单测（定向 9 files / 91 tests 全绿）。**F-09 未完成**：仅新增 `optional-dependency-boundary.drift.spec.ts`（4 文件 / 12 个 `@Optional` 依赖登记 + missingBehavior / failClosed 守卫），大文件拆分（policy-center / registry / auth-policy / client-policy / sign.guard）未做，仍登记、建议另立结构整理批次。详见 [台账 §10](./auth-module-audit-2026-12-15-ledger.md) 与 [最终收口计划 §10](./auth-permission-audit-final-closure-plan.md)。

## 7. 开放决策（需要所有者拍板）

1. **`RealmGuard` 是新增槽位，还是并入 `JwtAccessGuard`？**
   - 推荐：**新增槽位**。职责清晰、可 observe、可独立测试；代价是黄金序列多一位、drift spec 同步。
   - 并入 JWT 的代价：`handleRequest` 需要读 `ExecutionContext` 元数据，职责混合，observe/回滚只能靠 JWT 内部开关。
2. **默认拒绝的强度：CI 失败、运行期拒绝，还是两者都做？**
   - 推荐：**两者都做**。CI 让「忘声明」无法合并；运行期让「门禁漏网」也不返回 200。
   - 豁免表必须有 owner/reason/expiresAt；过期即红。
3. **Permission / Role 是否从方法级迁入全局管线？**
   - 推荐：**K5 迁入**，但排在 K4 之后；先完成 realm/client 收口，再动资源级授权。
   - 备选：保留方法级 + 只加覆盖门禁；顺序陷阱仍在，新增 guard 可能插错位置。
4. **`AuthPolicyService` 的边界：只做准入，还是也做资源授权？**
   - 推荐：**只做准入 + obligations**；资源授权仍归 `AuthorizationProvider`。换 ABAC/OpenFGA 只换后者。
5. **40121 / 40122 的优先级：Realm 在 post-auth Risk/Cap 之前，是否接受？**
   - 推荐：**接受**。身份/端不一致比风险挑战更根本，且更省资源；错误码目录补一句
     「40121/40122 可能先于 40111/40114/40116 出现」，前端按码分支。
6. **是否重命名 `@HasPermission` / `@HasRole`？**
   - 推荐：**保留名字**（纯 churn）；文档里映射到 `@RequirePermission` / `@RequireRole` 的概念名。
     若团队坚持统一，用 codemod 一次性改，不要长期双名。
7. **是否新增 `@Auth` 复合装饰器？**
   - 推荐：**K0–K4 不新增**；K6 后若仍需要，只作为同一组 metadata key 的语法糖，并由 drift spec 证明
     没有第二套 key。B2/QR 的 `@Auth({...})` 目标写法先 rebase 为正交装饰器。
8. **40137 由谁抛？**
   - 推荐：**身份解析点**（OTP/密码/微信登录 service）继续抛 40137；`RealmGuard` 只抛 40122。
     理由：40121/40122 owner 不变，40137 尚未进 contract；若改由 RealmGuard 抛，必须同批完成五层同步。
9. **native 预认证 CAP 的残余风险是否接受？**
   - 推荐：**接受并登记**（B2 §4.7.1 已分析）；补偿控制见 §1.5.3。若不接受，B2/B3 的原生登录在现有
     CAP 预认证顺序下不可用，必须另做客户端证明（signKey / attestation），排期另立。
10. **K3.5 是否作为 K4 的合并门槛？**

- 推荐：**是**。K4 只允许在「realm/client 覆盖门禁绿 + 豁免表齐全」后合并；否则 K4 会同时承担
  元数据回填与默认语义切换，无法评审/回滚。

11. **native CAP 用四条件还是沿用 B2 的两条件？**

- 推荐：**四条件**（两条件 + `require_cap=false` + realm floor=app）。`admin-mobile` 等 admin realm
  端不走 native 例外；signout 走静态 override（`allowWithoutVerifiedDevice`），不扩大全局规则。
  若 owner 坚持两条件，必须把 `admin-mobile` / 策略行 `require_cap=true` 的误放行登记为接受风险。

12. **`@AuthenticatedOnly` 的使用边界？**

- 推荐：**只用于明确两端共用的自助端点**，逐个登记 owner/reason/expiresAt；admin controller / 管理面
  默认 `@RequireRealm('admin')`。不接受「admin 自助端点批量 `@AuthenticatedOnly`」——那会让 app realm
  用户进入 admin 自助面。

13. **K5 的 Throttler 顺序？**

- 推荐：**Throttler → Authorization**，把 Throttler 的 `APP_GUARD` 注册迁回 `app.module.ts` 并排在
  Authorization 前；保持现有「先限流、后资源授权」语义。若保持 Throttler 在 tech.module，则把
  Authorization 注册到 tech.module 的 Throttler 之后，二者选一但必须在 guard-order spec 固化。

## 8. 附录

### 8.1 错误码 owner 表（目标）

| 码    | owner                                      | 触发点                                             | RealmGuard 是否参与                            |
| ----- | ------------------------------------------ | -------------------------------------------------- | ---------------------------------------------- |
| 40099 | RealmGuard（仅消费声明的匿名入口）         | 非法 clientType                                    | 是（仅 `@AuthFlow`/`@RequireClientType` 入口） |
| 40101 | JWT 内核                                   | 无 AT / 过期 / 会话不存在 / 浏览器用 header device | 否（兜底）                                     |
| 40102 | RefreshEntryGuard / RefreshSharedService   | RT 行不存在/已撤销/归属不符/reuse 宽限期           | 否                                             |
| 40105 | PermissionGuard / DataScope                | 权限不匹配、visitor 写、数据权限外                 | 否                                             |
| 40106 | RoleGuard                                  | 角色不匹配、SWITCH+AND 误配                        | 否                                             |
| 40114 | MFAguard                                   | `requireMfa` 且 `mfaSetup=false`                   | 间接（obligation）                             |
| 40119 | SensitiveGuard                             | step-up 未通过                                     | 间接（obligation）                             |
| 40120 | JWT 内核                                   | `av` 落后                                          | 否                                             |
| 40121 | JWT 内核（非刷新身份一致性） / 刷新 policy | token×会话×RT 不一致                               | **否**（RealmGuard 只记录，不抛）              |
| 40122 | JWT 内核（策略停用） / RealmGuard（端点）  | 端停用、入口/端点不允许、缺准入元数据              | 是（端点声明）                                 |
| 40123 | JWT 内核                                   | 绝对过期                                           | 否                                             |
| 40124 | RefreshSharedService                       | RT 重放                                            | 否                                             |
| 40137 | 身份解析点（B2 落地后）                    | 跨 realm 登录                                      | 否（K 不接管）                                 |

### 8.2 文件面速查（新增 / 修改）

**新增（K0–K6）**

```text
apps/server/libs/types/src/walnut-admin/auth-context.d.ts
apps/server/libs/auth/src/modules/context/auth-context.writer.ts
apps/server/apps/api/src/middleware/src/auth-context.middleware.ts
apps/server/libs/auth/src/modules/admission/auth-policy.service.ts
apps/server/libs/auth/src/modules/admission/auth-policy.module.ts
apps/server/libs/const/src/decorator/auth.ts
apps/server/libs/const/src/app/auth-admission-overrides.ts
apps/server/libs/guards/src/interceptors/request/auth-context-finalize.interceptor.ts
apps/server/libs/guards/src/guards/realm.guard.ts
apps/server/libs/guards/src/context/auth-context.memo.ts
apps/server/libs/guards/src/decorators/public.decorator.ts
apps/server/libs/guards/src/decorators/requireRealm.decorator.ts
apps/server/libs/guards/src/decorators/requireClientType.decorator.ts
apps/server/libs/guards/src/decorators/authenticatedOnly.decorator.ts
apps/server/libs/guards/src/decorators/authFlow.decorator.ts
apps/server/libs/guards/src/decorators/nativePreAuth.decorator.ts
apps/server/libs/guards/src/decorators/dynamicAuthorization.decorator.ts
apps/server/libs/guards/src/guards/authorization.guard.ts
apps/server/apps/api/test/architecture/auth-pipeline.registry.ts
apps/server/apps/api/test/architecture/auth-entry.registry.ts
apps/server/apps/api/test/architecture/auth-metadata.report.ts
apps/server/apps/api/test/architecture/auth-metadata-coverage.drift.spec.ts
apps/server/apps/api/test/architecture/auth-policy-boundary.drift.spec.ts
apps/server/apps/api/test/architecture/realm-decision-source.drift.spec.ts
apps/server/apps/api/test/architecture/auth-error-ownership.drift.spec.ts
apps/server/apps/api/test/architecture/auth-context-write.drift.spec.ts
apps/server/libs/guards/src/guards/__tests__/realm.guard.spec.ts
apps/server/libs/auth/src/modules/admission/__tests__/auth-policy.service.spec.ts
```

**修改（关键）**

```text
apps/server/apps/api/src/app/app.module.ts
apps/server/apps/api/src/middleware/middleware.module.ts
apps/server/apps/api/src/modules/techniques/tech.module.ts
apps/server/apps/api/src/**/*.controller.ts
apps/server/libs/**/*.controller.ts
apps/server/apps/api/src/socket/socket.middleware.ts
apps/server/libs/types/src/walnut-admin/express.d.ts
apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts
apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts
apps/server/libs/auth/src/auth.module.ts
apps/server/libs/auth/src/modules/refresh/refresh-entry.guard.ts
apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts
apps/server/libs/auth/src/modules/shared/shared.service.ts
apps/server/libs/auth/src/modules/client/client-context.ts
apps/server/libs/auth/src/modules/client/client-policy.service.ts
apps/server/libs/guards/src/guards/cap.guard.ts
apps/server/libs/guards/src/guards/sign.guard.ts
apps/server/libs/guards/src/guards/mfa.guard.ts
apps/server/libs/guards/src/guards/device.guard.ts
apps/server/libs/guards/src/guards/risk.guard.ts
apps/server/libs/guards/src/decorators/hasPermission.decorator.ts
apps/server/libs/guards/src/decorators/hasRole.decorator.ts
apps/server/libs/app-domain/src/key/key.controller.ts
apps/server/libs/app-domain/src/key/key.current.guard.ts
apps/server/libs/observability/src/metrics/auth.metrics.ts
apps/server/libs/config/src/modules/auth.config.ts
apps/server/libs/config/src/utils/auth-enforce.ts
apps/server/libs/config/src/utils/auth-runtime-summary.ts
apps/server/apps/api/test/architecture/guard-order.drift.spec.ts
apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts
apps/server/apps/api/test/architecture/permission-coverage.registry.ts
apps/server/apps/api/test/architecture/auth-cleanup.drift.spec.ts
apps/server/package.json
apps/server/apps/api/vitest.config.integration.ts
.github/workflows/ci.yml
tooling/scripts/src/ci/prepush.ts
apps/server/AGENTS.md
apps/docs/src/zh-CN/content/backend/permissions/authorization.md
apps/docs/src/zh-CN/content/backend/permissions/token-session.md
apps/docs/src/zh-CN/content/backend/permissions/error-codes.md
apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
```

> 具体文件以实施时 `apps/server` 的目录为准；本表是「改动面」而非逐行清单。

### 8.3 验收清单（总）

- [x] guard-order.drift.spec` 黄金序列含 Realm / Authorization，phase 断言通过；Throttler 在 Authorization 之前。
- [ ] K3.5 覆盖报告零缺失（或全部命中未过期豁免）；覆盖 `apps/api/src` + `libs`（含 app.controller / app-domain）；全量 spec 绿。
- [ ] 覆盖门禁对 CRUD / 类级 / `@Public` / `@AuthenticatedOnly` / `@RequireRealm` / socket handler 生效，豁免表无过期项。
- [ ] 每个 `@AuthenticatedOnly` 有 owner/reason/expiresAt；app AT × 预期矩阵通过；admin 自助默认 `@RequireRealm('admin')`。
- [ ] entry 集合账本：K2 只 enforce `@AuthFlow`；K3.5 前后 diff=0；device/initial/cap/sign/lang 不受 entry 影响。
- [ ] 角色事实：JWT subject 不含 effective 字段；SWITCH/COMBINE/stale visitor 三组提权用例按 `getRoles` memo 判定，memo 失败 fail-closed。
- [x] `realm-decision-source` / `auth-error-ownership` / `auth-context-write` / `auth-policy-boundary` / `auth-cleanup` 新 drift spec 全绿；`madge` 无环。
- [ ] 无 cookie native 登录（**B2 第一批**）+ 登录后 `/auth/permissions`、`/system/user/me` 在真实 PG/Redis 下通过。
- [ ] 无 cookie signout 通过；`@DeviceFree` 不伪造 `deviceVerified`；admin-mobile 不走 native CAP 例外（signout override 除外）。
- [ ] 策略读失败时 native CAP 不放行；DeviceFree + fail-close 无设备仍 40667；`readFailed`/`source`/`version` 可观测。
- [ ] admin-web 在 native 策略开启后仍要求 CAP，未被误放行。
- [ ] K1 observe 期**身份不一致**的 `would_deny` 为 0；K4 后 `metadata_missing` 为 0；`all` 缺元数据放行、`default-deny` 40122 的差异有回归。
- [x] K6：`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 不再参与判定（仅集中 warn）；`AUTH_ADMISSION_MODE` 是唯一准入开关，`AUTH_ADMISSION_COVERAGE_MANIFEST` 进生产闸。
- [x] 40121 owner：JWT 内核 / 刷新 policy / admission policy；RealmGuard 不越界；身份不一致**始终** 40121（K6 删除 kill switch），不存在 `AUTH_REALM_ENFORCE=0` 放行分支。
- [ ] P99 认证/准入链不高于现状 + 5ms。
- [ ] `test:security` 固定清单进 required check；`0 tests collected` 判红。
- [ ] `pnpm walnut prepush`、`pnpm walnut build:docs`、`pnpm walnut openapi:check` 全绿。
- [x] K6 后 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` / `SignFreeNative` / `CapFreeNative` 不再出现在生产源码（文档 / 历史计划除外）；`resolveClientContext` / `assertEndpointClientAllowed` 零命中。
- [ ] B2/QR 计划的回改章节已更新，不再教旧写法。

## 9. 参考

- [多账号域 / 端类型 / 会话 / 授权收口调研](../industry-research/auth-enforcement-architecture-research.md)
- [认证 / 权限 / Realm / 端 / 会话 / 数据权限判定点架构测绘](../review/backend/auth-enforcement-architecture-review.md)
- [认证与权限「反复 review 仍出问题」的根因分析](../review/backend/auth-repeated-findings-root-cause.md)
- [App realm 登录计划](./auth-app-realm-otp-plan.md)
- [自建扫码 / 设备登录计划](./self-built-qr-device-login-plan.md)
- [认证审计（2026-12-11 快照）](../review/backend/auth-audit-2026-12-11.md)
- [权限与数据权限文档目录](../backend/permissions/index.md)
