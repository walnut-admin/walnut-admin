# 多账号 / 端类型 / 会话 / 授权的收口架构调研（2026-12）

> **状态：调研 · 2026-12-12 定版（as-of 快照，不随代码维护）**
>
> **后续进展（2026-12-14）**：本文的收口方案已被采纳并落地为 **K0–K6**（`AuthContext` /
> `AdmissionGuard` / `AuthPolicyService` / 声明式元数据 / `EnforceAll` / default-deny）；
> **K7a（账号定 旧账号隔离维度）已完成**，K7b（策略 / 守卫 / 义务）已完成，K7c（放开 admin 旧账号隔离维度 / 移除 admin-mobile）已完成（自动化；真机 / DevTools 证据待补）。本文保留为设计依据。
>
> **2026-12-16 追记**：文中盘点的旧 env 开关（`AUTH_CLIENT_ENFORCE` / `旧准入强制开关` /
> `AUTH_ADMISSION_OBLIGATIONS` 等）已从代码 / schema / 模板移除；`AUTH_CLIENT_*` / 默认 TTL env 兜底
> 亦已删除，见 ADR 0046 与 [env 治理计划](../plans/backend-env-config-governance-plan.md)。
>
> **定位**：回答一个架构问题——当系统同时有「账号（旧账号隔离维度）」「端类型（clientType）」「会话（session）」
> 「授权（permission/role/data scope）」四个维度时，判定逻辑应该收口到哪里，才不会散落在 controller、
> guard、strategy、service 里各写一套。调研对象是 Sa-Token 的 `StpLogic`/`SaTokenContext` 体系、
> NestJS 的请求生命周期与 guard 机制、以及 PEP/PDP 这类授权架构模式。结论落到 Walnut 的可实施方案。
>
> **读者**：要改认证/授权链路的仓库所有者与 agent；准备排期「多端 + 多账号」收口的人。
>
> **证据口径**：Sa-Token 读的是 `dev` 分支源码（2026-12-12 的 HEAD）与官方文档；NestJS 读的是官方文档；
> 模式部分读 NIST 词汇表/SP 800-162、OPA、Cedar、OpenFGA 官方文档。文中标【源码】【文档】【模式】
> 【本仓】；未标注的是综合判断。Sa-Token 的文档站与源码可能继续演进，复核以文末链接为准。
>
> **一句话结论**：**保留多 Guard，新增请求级 `AuthContext`、一个只做 clientType 准入的 `AdmissionGuard`、
> 一个只做「请求是否放行 + 附带什么义务」的 `AuthPolicyService`**；不要合并成单一巨型 `AuthGuard`，
> 也不要在 controller 里继续补 `if (旧账号隔离维度 !== ...)`。收口的关键不是「少几个类」，而是
> **每个事实只有一个权威来源、每个拒绝只有一个 owner、每个 handler 的准入意图可被静态检查**。

## 0. 结论先行

1. **推荐方案 A（多 Guard + `AuthContext` + `AdmissionGuard` + `AuthPolicyService`）**，分两步走：
   - **A1（低风险）**：中间件建上下文，JWT 层写「身份事实」，`AdmissionGuard` 在 JWT 之后做路由级
     clientType 准入，`AuthPolicyService` 作为策略门面被各 guard 调用；现有 guard 的职责与顺序基本不动。
   - **A2（默认拒绝）**：把 `Permission` / `Role` 从方法级 `@UseGuards` 迁入全局管线（或至少加
     覆盖门禁），让「没声明 = 拒绝」成为编译期/CI 期可证的状态，而不是运行期靠人记得挂装饰器。
2. **方案 B（单一 `AuthGuard` + 内部 strategy chain）不推荐**。它把 Nest 的声明式元数据、独立的
   失败语义、现有的 guard 顺序 drift spec 全部压进一个类；收益是「看起来只有一个入口」，代价是
   测试组合爆炸、失败定位变难、任何一处 fail-open 就是全站开放。Sa-Token 也不是这么做的——
   它的 `StpUtil` 只是门面，真正的隔离靠「一个 loginType 一个 `StpLogic` 实例」，而不是一个大函数。
3. **方案 C（只加 `旧账号隔离声明` 装饰器 + 在现有 guard 里补判定）只适合作为过渡**。没有单一执行点，
   注解只是注释；旧账号隔离维度 判定仍会在 JWT validator、client-profile、policy service、controller 之间漂移。
4. **AdmissionGuard 的关键不变量**（详见 §6.3）：
   - **身份一致性先于路由约束**：token/session/RT 三方不一致时先报 40121，不要先报「端点不允许」。
   - **旧账号隔离维度 由服务端签发的 clientType 推导**（**K7a 起已改为账号 `用户旧隔离列` 为权威；载体 / 通道只校验允许域**），永远不从请求声明推导。
   - **请求声明不是身份**：匿名入口只拿它做入口白名单；已登录请求只认 AT 的 `ct`。
   - **`shareToken` 只放宽 ct，不放宽 旧账号隔离维度**。
   - **4012x 的 owner 不变**：AdmissionGuard 只新增 40121/40122 的路由级判定，不接管 40101/40120/40123/40124。
5. **最痛的点不是写代码，是「改顺序 + 改默认语义」**：`AdmissionGuard` 插在 JWT 之后会改变黄金序列，
   drift spec 必须同步；默认拒绝会让一批「只要求登录、没挂权限」的 handler 变红，需要一张有
   owner/到期日的豁免表。这两件事都必须由所有者拍板（§9）。

## 1. 问题定义与判据

### 1.1 四个维度不是一回事

| 维度             | 回答的问题                                                             | 权威来源                                                                   | 不该由谁决定                             |
| ---------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------- |
| `旧账号隔离维度` | 这是哪个账号/权限域（admin / app）                                     | `旧账号隔离列`、`旧账号隔离列`、`旧账号隔离列`；会话记录与 RT 行是快照     | 请求 header/body 的自报值                |
| `clientType`     | 这是哪种客户端形态（admin-web / admin-desktop / miniapp / mobile-app） | 登录时服务端签发，写入 AT `ct`、会话记录、RT 行                            | 未登录请求的自报值（只能用于入口白名单） |
| `session`        | 这次登录是否还存在、是否被撤销/顶号/绝对过期                           | Redis 会话键 + RT 行                                                       | AT 本身（AT 只是会话的引用）             |
| `authorization`  | 这个主体能不能做这个动作、能看到哪些行                                 | `sys_user_role` / `sys_role_menu` / `sys_menu.permission` + 数据权限描述符 | AT 里的登录时角色快照                    |

四者混在一起写，最常见的三个 bug 是：

- 把 `clientType` 当身份：若信任未登录请求的自报值，`x-client-type: admin-desktop` 就能选到
  `require_cap=false` 的档位（本仓已把未登录请求钉在 `admin-web`，正是为了避免这一点）；
- 把 `旧账号隔离维度` 当端类型：`admin-desktop` 和 `admin-web` 共享 admin 旧账号隔离维度，却被写成两个 旧账号隔离维度；
- 把「登录时快照」当实时授权：角色被停用后旧 AT 仍按旧快照放行。

### 1.2 本仓现状：判定散在哪

【本仓】当前实现已经在很多点上做对了，但「判定入口」仍然是分散的：

| 位置                                                                  | 现在做什么                                                                    | 收口后应该变成                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `apps/server/libs/auth/src/modules/client/client-context.ts`          | 解析 header/body/query 的 `clientType`，提供 `assertEndpointClientAllowed`    | 只保留「解析声明」；入口白名单改由 `@RequireClientType` + `AdmissionGuard` 执行  |
| `apps/server/apps/api/src/modules/auth/**/*.controller.ts`            | 每个登录 handler 自己调用 `assertEndpointClientAllowed(clientContext, [...])` | 声明式元数据；handler 不再写准入判断                                             |
| `apps/server/libs/guards/src/guards/client-profile.ts`                | guard 侧解析 clientType：已登录用 AT `ct`，未登录一律 `admin-web`             | 保留为「事实读取」；写入 `AuthContext.declaration`，由 `AdmissionGuard` 统一判定 |
| `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`   | 会话存在性、绝对上限、AT×会话 ct、策略停用、`av`、实时快照                    | 保留为「认证内核」；把 `旧账号隔离事实` 写进上下文，不在这里做路由级判断         |
| `apps/server/libs/auth/src/modules/client/client-policy.service.ts`   | 行/env/默认三层解析、旧账号隔离维度 地板、`isClientEnforced`/`旧隔离强制开关` | 保留为「配置解析器」；由 `AuthPolicyService` 组合，不合并                        |
| `apps/server/libs/guards/src/guards/permission.guard.ts`              | 权限串匹配；visitor 白名单                                                    | 保留；读 `AuthContext` 的角色快照，避免重复 `getRoles`                           |
| `apps/server/libs/guards/src/guards/roles.guard.ts`                   | 角色匹配；root/visitor 语义                                                   | 保留；同上                                                                       |
| `apps/server/libs/guards/src/guards/mfa.guard.ts`                     | 组合「策略 requireMfa + visitor 豁免 + mfaSetup」                             | 决策部分上移 `AuthPolicyService`；guard 只执行                                   |
| `apps/server/libs/guards/src/guards/visitor.guard.ts`                 | 再算一次 effective 角色集合判断 visitorOnly                                   | 读 `AuthContext.subject.isVisitorOnly`（一次计算，多处复用）                     |
| `apps/server/libs/guards/src/interceptors/request/als.interceptor.ts` | guard 之后解析数据权限描述符，种 ALS                                          | 读 `AuthContext` 的权威 ct；数据权限仍走 `AuthorizationProvider`                 |
| `apps/server/apps/api/src/app/app.module.ts`                          | 全局 guard 的装配顺序                                                         | 新增 `AdmissionGuard` 的固定槽位；顺序仍以装配为真源                             |

> 这些位置本身没有错，错在「同一个判断有多个入口」。例如 visitor 判定在 permission / role / mfa /
> visitor-deny 里各写一遍；`clientType` 在 controller、client-profile、JWT validator 里各解析一遍；
> `旧账号隔离维度` 在 client policy、JWT validator、ALS 里各推导一遍。每多一个入口，就多一个漂移面。

### 1.3 收口的判据

用五条判据评估任何方案：

1. **单一权威（single source of truth）**：每个事实只允许一个地方产生，其他人都消费。
2. **单一 owner（single owner per denial）**：每个错误码只允许一个层抛出；调用方不重复判定。
3. **默认拒绝（default deny）**：没有显式声明「公开/仅登录/需要权限」的 handler 不允许上线。
4. **声明式（declarative）**：handler 上写「意图」，不写「怎么判」；判定逻辑在 guard/policy 里。
5. **可静态验证（architecture-testable）**：顺序、覆盖、越权读取都能被 CI 拦住，而不是靠 review。

### 1.4 非目标

- **不引入 OPA / Cedar / OpenFGA / Casbin 等外部授权引擎**。理由见 §4.6：当前规模下，引入 sidecar
  或独立服务带来的运维、延迟、一致性成本，大于它解决的问题；先借概念（PEP/PDP、default deny、
  policy-as-code 的组织方式），不借运行时。
- **不重写认证协议**。OPAQUE、JWT、RT 轮换、设备 cookie、MFA、CAP、Sign 都保留。
- **不把数据权限（RLS/六档）塞进准入 guard**。数据权限是「能看哪些行」，不是「能不能进这个 handler」。

## 2. Sa-Token 拆解：它如何把四件事收进一个 logic/context

Sa-Token 是 Java 生态的轻量认证框架。它的价值不在功能多，而在**把「账号体系 / 端 / 会话 / 权限」
的差异收敛到 `StpLogic` 一个对象里**，业务代码只面对 `StpUtil` 或自定义的 `StpXxxUtil`。

### 2.1 `StpUtil` 只是门面，`StpLogic` 才是引擎

【源码】`StpUtil` 是静态工具类，官方文档明确说它「并没有任何代码逻辑，唯一做的事就是对成员变量
`stpLogic` 的各个 API 包装一下进行转发」。真正的状态与算法在 `StpLogic`：

- `public String loginType`：账号类型，构造时固定，运行期不可改；
- `StpLogic(String loginType)`：每个账号体系一个实例；
- `login/logout/checkLogin/isLogin/getLoginId`：登录态；
- `getSession/getTokenSession`：会话；
- `checkPermission/checkRole/getPermissionList/getRoleList`：权限与角色；
- `disable/kickout/replaced`：封禁/踢人/顶号；
- `splicingKey*`：所有 Redis key 的拼接规则。

【源码】key 的形态直接把 `loginType` 编进去：

```text
<tokenName>:<loginType>:token:<tokenValue>          // token -> loginId
<tokenName>:<loginType>:session:<loginId>           // Account-Session
<tokenName>:<loginType>:token-session:<tokenValue>  // Token-Session
<tokenName>:<loginType>:last-active:<tokenValue>    // 最后活跃时间
<tokenName>:<loginType>:disable:<service>:<loginId> // 封禁
<tokenName>:<loginType>:safe:<service>:<tokenValue> // 二级认证
```

这意味着 **两个账号体系即使 loginId 都是 `10001`，也不会串**：`admin:10001` 与 `user:10001`
落在不同的 key 空间。官方文档把这叫「多账号体系」，并明确两个体系「完全隔离」。

【文档】多账号有两种落地方式：

- 复制 `StpUtil` 成 `StpUserUtil`，把 `LoginType` 从 `login` 改成 `user`；
- 用一个 `StpKit` 持有多个 `StpLogic`：`StpKit.ADMIN` / `StpKit.USER`，各自 `login` / `checkPermission`。

注解也支持多账号：`@SaCheckLogin(type = StpUserUtil.TYPE)`、`@SaCheckRole(value = "xxx", type = "user")`。
同一个请求可以同时登录 admin 和 user 两个体系；要判断「当前是哪个体系」，就分别 `isLogin()` 并读
`getLoginType()`。文档还特别提醒：`loginType` 不能在运行期 `setLoginType("user")`，会造成线程安全
与逻辑错乱。

> **对本仓的启示**：旧账号隔离维度 不是「在同一个 logic 里加一个 if」，而是「一个 旧账号隔离维度 一套 logic/策略」。
> Walnut 的 `admin` / `app` 两个 旧账号隔离维度 应该有各自的策略解析、各自的默认档位、各自的错误语义；
> 但共享同一套请求管线。这正是 `AuthPolicyService` 按 `(clientType)` 解析策略、`AdmissionGuard`
> 按 旧账号隔离维度 声明准入的形态。

### 2.2 `SaTokenContext`：让鉴权代码不依赖 Web 框架

【源码】`SaTokenContext` 是一个接口，核心方法：

- `setContext(SaRequest req, SaResponse res, SaStorage stg)` / `clearContext()`；
- `isValid()`；
- `getModelBox()`；
- 默认方法 `getRequest()` / `getResponse()` / `getStorage()`。

`SaRequest` / `SaResponse` / `SaStorage` 是对不同 Web 框架的包装；Servlet 环境用一个全局
`SaTokenContextFilterForServlet` 在 `try/finally` 里 `setContext` / `clearContext`，底层用
`ThreadLocal` 保存当前请求。于是 `StpUtil.isLogin()` 不需要传 `HttpServletRequest`，它从上下文里取。

【文档】`SaHolder` 提供三类作用域：

- `SaHolder.getStorage()`：请求级 `SaStorage`，请求结束即清；
- `StpUtil.getSession()`：会话级 `SaSession`；
- `SaHolder.getApplication()`：应用级 `SaApplication`。

> **对本仓的启示**：Nest 没有 `ThreadLocal` 的 Servlet 过滤器，但有 `AsyncLocalStorage`（ALS）与
> request 对象。`AuthContext` 应该像 `SaStorage` 一样是「请求级、可读、在请求结束时丢弃」；
> 区别是 Nest 的 guard 阶段早于 ALS interceptor，所以**上下文必须在 middleware 创建、guard 填充、
> interceptor 冻结**，而不是等到 ALS interceptor 才建。

### 2.3 `SaRouter` + `SaInterceptor` + 注解：一个 preHandle 收口两类检查

【源码】`SaInterceptor.preHandle` 做两件事：

1. 如果 `isAnnotation` 且 handler 是 `HandlerMethod`，调用
   `SaAnnotationStrategy.instance.checkMethodAnnotation.accept(method)`；
2. 执行构造时传入的 `auth` 函数，通常是 `SaRouter.match(...).notMatch(...).check(...)` 链。

也就是说，**注解鉴权与路由鉴权在同一个拦截器里、同一个时点执行**，不存在「注解靠 AOP、路由靠
另一个 filter」的两套时序。`SaRouter` 支持 `match` / `notMatch` / `check` / `stop` / `back` / `free`；
`stop` 停止后续匹配但继续进 Controller，`back` 直接返回响应。

【源码】`SaAnnotationStrategy` 是一个 `Map<Class<?>, SaAnnotationHandlerInterface<?>>` 注册表：

- 默认注册 `@SaCheckLogin` / `@SaCheckRole` / `@SaCheckPermission` / `@SaCheckSafe` /
  `@SaCheckDisable` / `@SaCheckHttpBasic` / `@SaCheckHttpDigest` / `@SaCheckOr` 的处理器；
- `checkMethodAnnotation` 先检查方法所属类，再检查方法；
- `@SaIgnore` 优先级最高，直接 `SaRouter.stop()` 跳过整个校验；
- 可以 `registerAnnotationHandler` 注册自定义注解。

【文档】注解鉴权默认关闭，必须手动注册 `SaInterceptor`；拦截器模式只能覆盖 Controller 层，想在
Service 层也用注解，需要 AOP 插件。注解的语义是「多个注解天然 AND」；`@SaCheckPermission` 的
`mode = SaMode.AND/OR` 控制数组内关系，`orRole` 提供「权限不满足时再看角色」的兜底。

> **对本仓的启示**：Walnut 目前是「全局 guard 做认证/安全，方法级 `@UseGuards` 做权限/角色」。
> 这相当于把 Sa-Token 的一个 preHandle 拆成两段，且方法级那段的顺序由装饰器**自下而上**决定。
> 目标架构应该把「准入」全部放全局管线（至少 clientType），把「资源级授权」也尽量放全局，
> 让 handler 只留元数据，不留执行顺序。

### 2.4 `StpInterface` 与 `SaStrategy`：把「数据」和「算法」都做成可替换点

【文档】`StpInterface` 是权限数据的唯一入口：

- `getPermissionList(Object loginId, String loginType)`；
- `getRoleList(Object loginId, String loginType)`；
- `isDisabled(Object loginId, String service, String loginType)`（封禁持久化）。

框架只做字符串匹配（精确、`art.*`、`*.delete`、`*` 上帝权限），不关心权限从哪来。这与 Walnut 的
`WALNUT_ADMIN_AUTHORIZATION_PROVIDER` 端口是同一个思路：guard 只依赖端口，换 RBAC/ABAC/OpenFGA
只换绑定。

【文档】`SaStrategy` 是算法替换点，包含：

- `createToken` / `createSession` / `generateUniqueToken`；
- `hasElement`（权限/角色的模糊匹配）；
- `autoRenew`（是否自动续期）；
- `createStpLogic`（按 loginType 创建 logic）；
- `routeMatcher`（路由匹配）；
- `createSaRequest` / `createSaResponse` / `createSaStorage`（上下文包装）；
- `getSaTokenConfig`（配置来源）。

【源码】注解侧还有独立的 `SaAnnotationStrategy`，与 `SaStrategy` 分开：前者管「注解 -> 处理器」，
后者管「核心算法」。这个拆分值得借鉴：**策略解析（policy）与执行算法（matcher/creator）不要混在
一个类里**。

### 2.5 `SaTokenDao` 与 `SaSession`：存储是端口，会话分三层

【文档】`SaTokenDao` 是持久化端口，方法分三组：

- 字符串：`get` / `set` / `update` / `delete` / `getTimeout` / `updateTimeout`；
- 对象：`getObject` / `setObject` / `updateObject` / `deleteObject` / `getObjectTimeout` /
  `updateObjectTimeout`；
- 会话：`getSession` / `setSession` / `updateSession` / `deleteSession` / `getSessionTimeout` /
  `updateSessionTimeout`；另有 `searchData`。

常量 `SaTokenDao.NEVER_EXPIRE = -1`、`SaTokenDao.NOT_VALUE_EXPIRE = -2`。

【源码】默认实现 `SaTokenDaoDefaultImpl` 基于 `ConcurrentHashMap` + `SaTimedCache`，进程重启即丢；
生产要换 Redis 插件。框架不强制存储，登录态、Session、封禁、二级认证全是 key-value。

【文档】会话分三种：

- **Account-Session**：按 `loginId` 分配，同一账号在 PC/APP 共享；`StpUtil.getSession()`；
- **Token-Session**：按 token 分配，同账号不同设备各自独立；`StpUtil.getTokenSession()`；
- **Custom-Session**：按调用方给的 SessionId 分配；`SaSessionCustomUtil.getSessionById("goods-10001")`。

> **对本仓的启示**：Walnut 的会话已经是「Redis 会话键 + RT 行」两层，比 Sa-Token 的
> Account-Session/Token-Session 更贴近「设备 + 端 + sid」的真实粒度。不要为了对齐 Sa-Token 而
> 引入 Account-Session 概念；相反，应该把「会话记录」作为 `AuthContext` 的权威事实之一。

### 2.6 `deviceType/deviceId` 与 kick/replace/disable

【文档】同端互斥的模型是：

- `StpUtil.login(10001, "PC")`：指定设备类型登录；
- `isConcurrent = false`：同类型设备只允许单地点，后登录的把先登录的顶下线（`replaced`）；
- 不同类型设备可同时在线；
- `StpUtil.getLoginDevice()` 查当前 token 的设备类型；
- `StpUtil.logout(10001, "PC")` 按设备注销；`logout(10001)` 注销该账号所有端。

【文档】踢人有三种语义：

- `logout`：强制注销，清 token 信息，之后再访问是「Token 无效」；
- `kickout`：踢下线，**不清 token 信息**，之后再访问是「Token 已被踢下线」；
- `replaced`：新登录顶掉旧登录时自动调用，通常业务不直接调。

【文档】封禁：

- `disable(loginId, time)` / `disable(loginId, service, time)`：账号级/服务级封禁，`-1` 永久；
- `isDisable` / `checkDisable` / `getDisableTime` / `untieDisable`；
- `disableLevel(loginId, level, time)` / `checkDisableLevel`：分级封禁；
- 自 v1.31.0 起，`login()` 不再自动检查封禁，必须自己 `checkDisable`；封禁也不会自动踢掉已登录会话，
  官方建议 `kickout` + `disable` 一起用；
- 持久化封禁可实现 `StpInterface.isDisabled(...)`，返回 `SaDisableWrapperInfo`。

> **对本仓的启示**：Walnut 的 `DeviceGuard` + `sys_device.locked/banned` + `LockGuard` 已经覆盖
> 设备与用户锁定；RT 轮换 + `revokeSession` 覆盖踢人/顶号。缺的不是能力，而是「这些事实没有
> 汇总到一个请求级对象」，导致 MFA、Sign、ALS 各自再查一遍。`AuthContext` 应该承载
> `device` / `session` / `lock` 的事实，而不是让每个 guard 重新读 cookie/Redis。

### 2.7 Sa-Token 的收口方式总结

| 收口点     | Sa-Token 的做法                                 | 解决的问题                                    |
| ---------- | ----------------------------------------------- | --------------------------------------------- |
| 账号体系   | 一个 `loginType` 一个 `StpLogic`                | 同 id 不同体系不串；每个体系可独立配置        |
| 请求上下文 | `SaTokenContext` + `SaHolder`/`SaStorage`       | 鉴权代码不依赖 Web 框架；业务代码不传 request |
| 路由/注解  | `SaInterceptor` 的 `preHandle` 同时做注解与路由 | 只有一个执行时点，不存在两套时序              |
| 权限数据   | `StpInterface`                                  | 框架不绑定 RBAC 表；换数据源不改 guard        |
| 算法       | `SaStrategy` / `SaAnnotationStrategy`           | 匹配、创建、续期、注解处理都可替换            |
| 存储       | `SaTokenDao`                                    | 内存/Redis 可换；key 由 logic 统一拼          |
| 会话       | Account/Token/Custom 三档                       | 账号级共享与设备级隔离分开                    |
| 端         | `deviceType` + `isConcurrent`                   | 同端互斥、异端并存                            |
| 封禁/踢人  | `disable` / `kickout` / `replaced`              | 撤销语义分开，错误信息可区分                  |

**不能照搬的地方**：

- Sa-Token 没有「旧账号隔离维度 作为权限域」的概念，它的 `loginType` 更接近「账号表」；Walnut 的 旧账号隔离维度 还
  参与角色/菜单过滤与数据权限，必须保持 旧账号隔离维度 与 clientType 的正交。
- Sa-Token 的 `StpUtil` 是静态全局单例，Nest 里应该用 DI + 请求上下文，而不是静态状态。
- Sa-Token 的注解拦截器默认关闭，靠开发者记得注册；Walnut 应该反过来——**默认开启，缺声明即拒绝**。

## 3. NestJS 机制：guard 能做什么、不能做什么

### 3.1 请求生命周期

【文档】NestJS 官方给出的顺序是：

```text
中间件（全局 -> 模块）
  -> guard（全局 -> controller -> route）
  -> interceptor（全局 -> controller -> route，前置）
  -> pipe（全局 -> controller -> route -> 参数级）
  -> handler
  -> service
  -> interceptor（route -> controller -> 全局，后置）
  -> exception filter（route -> controller -> 全局）
  -> response
```

要点：

- **Guard 在所有中间件之后、所有 interceptor/pipe 之前**。这意味着 guard 里拿不到 pipe 转换后的
  DTO，也拿不到 interceptor 包装后的结果；它只能看原始 request + `ExecutionContext` 元数据。
- **Guard 返回 `false` 会抛 `ForbiddenException`（403）**；要自定义错误码就自己 `throw`。
- **多个 `APP_GUARD` 按注册顺序执行**；`APP_GUARD` 是伪 provider，启动后不能用 `app.get()` 取。
- **全局 guard 先于 controller guard，controller guard 先于 route guard**。
- **方法级 `@UseGuards` 的顺序由装饰器书写顺序决定，而 controller 上的装饰器是自下而上执行**；
  这就是 Walnut 现有 `@HasPermission` 注释里提醒「放在 JWT guard 之前」的原因。

### 3.2 Guard 与 Interceptor 的职责边界

【文档】Guard 的定义是「determine whether a given request will be handled by the route handler,
based on conditions present at runtime」；它「have access to the `ExecutionContext`」，
所以知道接下来要执行哪个 handler。Interceptor 的定位是 AOP：

- 在方法执行前后绑定逻辑；
- 转换返回值/异常；
- 在特定条件下完全覆盖方法行为；
- 通过 `CallHandler.handle()` 决定是否继续。

因此边界应该是：

| 关注点                          | Guard                                       | Interceptor                          |
| ------------------------------- | ------------------------------------------- | ------------------------------------ |
| 是否允许进入 handler            | ✅                                          | ❌（不该在这里做拒绝）               |
| 读取 handler/class 元数据做准入 | ✅                                          | 可以读，但语义上属于横切             |
| 建立请求级上下文                | 可以填充，但不该创建（创建要在 middleware） | 可以冻结/补全，但晚于 guard          |
| 统一响应包装/加密/日志          | ❌                                          | ✅                                   |
| ALS 上下文                      | ❌（ALS interceptor 在 guard 之后）         | ✅（但只能包 handler，包不到 guard） |
| 事务                            | ❌                                          | ✅                                   |

> **关键结论**：`AuthContext` 不能在 interceptor 里创建，因为 interceptor 在 guard 之后；也不能
> 依赖 request-scoped DI 在 guard 里懒创建，因为 request scope 会冒泡且增加每请求实例化成本。
> **唯一正确的创建点是 middleware**；guard 只做「填充/判定」，interceptor 做「冻结/消费」。

### 3.3 `ExecutionContext` / `Reflector` / 元数据

【文档】`ExecutionContext` 继承 `ArgumentsHost`，提供：

- `getType()`：`'http' | 'rpc' | 'ws'`；
- `getClass<T>()`：当前 controller 类；
- `getHandler()`：当前 handler 方法；
- `switchToHttp()` / `switchToRpc()` / `switchToWs()`；
- `getArgs()` / `getArgByIndex()`。

`Reflector` 的常用方法：

- `get(key, target)`：只读某一级；
- `getAllAndOverride(key, [handler, class])`：方法级优先，方法没写才看类级；
- `getAllAndMerge(key, [handler, class])`：合并两级。

这正好支撑「类级默认 + 方法级覆盖」的声明式元数据：controller 上写 `@RequireAccess()`，
某个方法写 `@Public()` 覆盖。注意 `getAllAndOverride` 的语义是「有值就覆盖」，不是「合并数组」；
如果要合并多个声明，必须显式用 `getAllAndMerge` 并定义合并规则。

### 3.4 `APP_GUARD` 的顺序与模块扫描

【文档】`APP_GUARD` 可以注册多次，每次注册生成一个独立的 provider token；「every registered guard
runs for each request, in registration order」。`@nestjs/authorization` 的文档进一步指出：
**全局 guard 的顺序受模块扫描/import 顺序影响**，认证 guard 必须排在授权 guard 之前，否则授权
guard 看到的是匿名用户；如果顺序反了，应用可能启动失败或每个请求都 401。

Walnut 的 `guard-order.drift.spec.ts` 已经把这件事机械化：它不是 import `AppModule`，而是走模块图，
按「模块扫描序 × providers 数组序」摊平 `APP_GUARD`，再与黄金序列逐位比对。这个测试是资产，
目标架构必须继续保留它，并在插入 `AdmissionGuard` 时同步更新。

### 3.5 Request-scoped DI 的成本

【文档】Nest 的 `Scope.REQUEST` provider 每个请求实例化一次，且 **scope 会沿注入链向上冒泡**：
一个 request-scoped service 会让依赖它的 controller 也变成 request-scoped。官方明确说
「Request-scoped providers affect application performance」「Unless a provider must be request-scoped,
we strongly recommend using the default singleton scope」，并给出「设计良好的应用延迟增加不超过 ~5%」
的量级。

> **对本仓的启示**：不要为了 `AuthContext` 把 guard 改成 request-scoped。正确做法是：
> singleton 的 middleware/guard/service + 请求对象上的 `req.auth` + ALS 里的只读引用。
> 这样既没有 scope 冒泡，也能在 handler/service 里读到同一份上下文。

### 3.6 `@Public()` 与默认拒绝

Nest 核心没有内置 `@Public()`；但官方 `@nestjs/authorization` 包给出了一个很重要的范式：

- `AuthorizationGuard` **默认拒绝**：handler 只有声明了 `@Can()` / `@Can.Anyone()` / `@Public()`
  才会执行；「A route whose `@Can()` was forgotten is therefore closed, not open」；
- 启动日志会列出「因为没有声明而被拒绝」的 handler；
- 认证与授权分离：授权 guard 读 `request.user`，不负责认证；guest 的拒绝是 401，已登录用户的拒绝是 403；
- 两个全局 guard 的顺序由 import 顺序决定，`AuthenticationModule` 必须在前。

> **对本仓的启示**：Walnut 现在的 `WalnutAdminGuardJwtFree` / `JwtOptional` 是「显式公开」，方向是对的；
> 但 `Permission` / `Role` 仍然是「忘了挂就裸奔」，与默认拒绝相反。目标架构应该把
> 「handler 的准入类别」变成必填项：`@Public` / `@AuthenticatedOnly` / `@RequirePermission` /
> `@RequireRole` 四选一（或命中豁免表），由 CI 静态检查。

## 4. 架构模式：PEP/PDP、默认拒绝、声明式、上下文、策略即代码

### 4.1 PEP / PDP / PIP / PAP

【模式】NIST CSRC 词汇表（源自 SP 800-162）的定义：

- **PEP（Policy Enforcement Point）**：「Enforces policy decisions in response to a request from a
  subject requesting access to a protected object; the access control decisions are made by the
  policy decision point.」
- **PDP（Policy Decision Point）**：「Computes access decisions by evaluating the applicable digital
  policies and metapolicies.」
- **PIP（Policy Information Point）**：为 PDP 提供属性/上下文数据；
- **PAP（Policy Administration Point）**：策略的编写与管理。

落到 Walnut：

- **PEP** = 各个 guard（IP/Security/Device/Risk/Cap/JWT/MFA/Sign/Lock/Permission/Role/...）；
- **PDP** = `AuthPolicyService`（准入策略）+ `AuthorizationProvider`（资源授权）；
- **PIP** = `AuthContext`（请求事实）+ Redis/PG（会话、策略、角色、数据权限）；
- **PAP** = `auth_client_policy` 管理面 + 代码里的装饰器元数据 + 豁免登记表。

关键不是引入新组件，而是**把「决策」从「执行」里拆出来**：guard 不再自己读 policy、自己算 visitor、
自己比较 旧账号隔离维度；它问 PDP 要一个 decision，然后执行（放行/抛错/打点）。

### 4.2 默认拒绝

【模式】Cedar 的语义是最清晰的教科书：

- 没有 `permit` 就是 Deny；
- 任何 `forbid` 命中都覆盖 `permit`；
- 策略求值出错时跳过该策略，而不是让错误变成 Deny（避免第 101 条策略写错导致全站拒绝）。

【文档】`@nestjs/authorization` 把默认拒绝落到 Nest：没声明 `@Can()` 的 handler 默认关闭。

Walnut 的默认拒绝应该分两层：

1. **静态默认拒绝**：CI 检查每个 handler 的准入类别；缺声明 = 构建失败。这是最便宜的「拒绝」，
   不会把错误带到运行期。
2. **运行期默认拒绝**：guard 发现元数据缺失/上下文缺失时，抛受控错误（40101/40105/40122），
   而不是 `return true`。现有 permission/role guard 已经是 fail-closed，要保持。

### 4.3 声明式元数据

声明式的好处是「意图可读、可静态检查、可生成文档」。Sa-Token 用注解，Nest 用 `SetMetadata` +
`Reflector`，两者本质相同。关键是**元数据只描述意图，不描述实现**：

- 好：`@RequireAccess()`、`@RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)`；
- 坏：`旧复合检查装饰器(...)`——把执行顺序写进注解，等于把 guard 逻辑复制到每个 handler。

### 4.4 Auth Context

Auth Context 是「一次请求的身份与安全事实的快照」。它解决三个问题：

- **避免重复解析**：clientType、deviceId、role snapshot、policy 只算一次；
- **避免口径漂移**：permission/role/MFA/visitor 都读同一份 `isVisitorOnly`；
- **可审计**：每个 decision 带 `stage`/`reason`/`policyVersion`，出问题能回答「谁在哪个阶段拒的」。

它必须是**请求级、不可变（handler 之前冻结）、可序列化用于日志**的。不要把它做成全局单例，
也不要把可变状态放进 ALS 后忘记清理。

### 4.5 Guard pipeline

Guard pipeline 的核心不是「链式调用很酷」，而是**顺序即安全语义**：

- 便宜的、不需要身份的检查在前（IP/UA）；
- 建立身份/设备事实的检查在中（Device/JWT）；
- 依赖身份的检查在后（旧隔离/风险 post/MFA/Sign/Lock）；
- 需要最具体身份的检查最后（Throttler，避免为被拒请求消耗配额）。

顺序一旦确定，就要有 drift spec 锁住；否则一次「把 CAP 挪到独立模块」就可能让 CAP 掉到 JWT 之后，
语义反转（本仓已经踩过这个坑，spec 注释里有记录）。

### 4.6 Policy-as-code 与外部引擎的边界

| 方案           | 核心模型                                                                                   | 适合什么                                                       | 为什么现在不引入                                                                  |
| -------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **OPA / Rego** | 策略即代码；服务把决策查询发给 OPA；OPA 求值 Rego 返回结果；可 sidecar/库/服务部署         | 策略频繁变更、跨服务统一策略、需要独立策略发布流程             | 多一个进程/服务与策略分发链路；Rego 学习成本；当前策略规模用 TS 服务 + 元数据足够 |
| **Cedar**      | PARC（principal/action/resource/context）；`permit`/`forbid`；默认拒绝；forbid 覆盖 permit | 需要形式化、可分析、强默认拒绝的授权                           | 需要引入 Cedar 授权器与实体模型；与现有 RBAC 表/端口重复                          |
| **OpenFGA**    | ReBAC；type definitions + relationship tuples；`check`/`list-objects`/`list-users`         | 资源分享、组织层级、多产品统一授权、需要反查「谁能看这个对象」 | 需要维护 tuple 存储与模型；当前数据权限用六档 + RLS 已够                          |
| **Casbin**     | model + policy（RBAC/ABAC）；matcher 表达式                                                | 需要可配置的访问模型、策略文件                                 | 与现有 `AuthorizationProvider` 端口职责重叠；引入后要维护两套权限真源             |

**边界结论**：

- 现在只借 **PEP/PDP 分层、default deny、declarative metadata、decision log** 四个概念；
- 不引入外部引擎；等到出现「策略需要业务自助配置」「需要跨服务统一授权」「需要 list-objects 反查」
  这类触发条件，再只替换 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER` 的绑定（现有端口注释已经写明这个路径）。
- `AuthPolicyService` 不是「第二个 RBAC 引擎」；它只回答「这个请求能不能进、带什么义务」，
  不回答「这个用户对这个资源有没有这个权限」。

## 5. 方案对比：A / B / C

### 5.1 方案 A：保留多 Guard + `AuthContext` + `AdmissionGuard` + `AuthPolicyService`

```text
middleware: 建 AuthContext（请求事实）
guards:     IP -> Security -> Device -> Risk(pre) -> Cap(pre) -> JWT
            -> AdmissionGuard（clientType 准入）
            -> Risk(post) -> Cap(post) -> MFA -> Sign -> Lock -> Throttler
            ->（方法级）Permission / Role / VisitorDeny / StepUp
interceptor: 冻结 AuthContext；ALS 读它；响应包装
```

- **可维护性**：高。每个 guard 仍是单一职责；`AuthContext` 承载共享事实；`AdmissionGuard` 只做一条轴；
  `AuthPolicyService` 只做准入策略。新增端类型只改 contract + policy 行 + 一个 metadata 允许集。
- **性能**：持平或更好。`AuthContext` memoize 角色快照/策略后，permission/role/MFA/visitor 不再各查
  一次 `getRoles`；`AdmissionGuard` 消费 JWT 已产出的 facts，不额外读 Redis；policy 仍是 60s 进程缓存。
- **测试性**：高。`AuthContext` 可用纯对象构造；`AdmissionGuard` 用矩阵表驱动；`AuthPolicyService` 是纯决策；
  现有 guard 单测不需要重写；drift spec 继续有效。
- **迁移成本**：低到中。A1 不改变现有 guard 行为，只加中间件/上下文/一个 guard/一个门面；
  各 guard 逐步改成读上下文，失败可回滚。A2（permission/role 全局化）成本中，但可分阶段。
- **失败模式**：上下文缺失 -> fail-closed；策略读失败 -> 用最严默认；Observe 模式只记日志不影响请求。
  失败是局部的，不会「一个类崩了全站开放」。
- **缺点**：组件变多；需要严格的写入边界（谁能改 `AuthContext`）与架构测试，否则上下文会变成新的垃圾场。

### 5.2 方案 B：单一 `AuthGuard` + 内部 strategy chain

```text
AuthGuard.canActivate()
  -> JwtStrategy -> DeviceStrategy -> SignStrategy -> 旧账号隔离策略
  -> MfaStrategy -> PermissionStrategy -> RoleStrategy -> DataScopeStrategy
```

- **可维护性**：表面高（一个入口），实际低。所有策略的顺序、短路、错误映射都硬编码在一个类里；
  新增一个端/一个策略要改核心类；策略之间的依赖（Sign 必须在 JWT 后、DataScope 必须在 Permission 后）
  只能靠注释和数组顺序维持。
- **性能**：没有本质收益。链路仍要做同样的 Redis/PG 查询；反而因为所有请求都走完整 chain，
  公开端点也要经过后续策略的「跳过判断」，更容易出现「忘了 skip」。
- **测试性**：差。单测每个 strategy 容易，但集成测试要覆盖「策略 A 短路后 B 是否执行」「异常从哪来」；
  现有各 guard 的单测、drift spec、错误码测试全部要重写。
- **迁移成本**：很高。等于重写整条安全链；40120-40124 的抛出点、CAP/Risk 的前后双实例、
  Sign 的登录前后差异、Lock 的用户级锁，都要在一个类里重新表达。
- **失败模式**：最危险。一个 strategy 的 `try/catch` 写错、一个 `return true` 放错位置，就是全站开放；
  而且很难从日志看出是哪一段放行的。
- **适用场景**：只有 3-5 个简单检查、没有多端/多 多阶段语义的小服务。Walnut 不适合。

### 5.3 方案 C：只加 `旧账号隔离声明` 装饰器 + 在现有 guard 里补判定

- **可维护性**：短期最低成本，长期最差。注解没有单一执行点，只能靠每个 guard 自己 `Reflector.get`；
  `旧账号隔离声明` 到底由 JWT guard、AdmissionGuard 还是 PermissionGuard 消费，会随着代码演进漂移。
- **性能**：不变（甚至更差，因为每个 guard 都可能再读一次元数据/策略）。
- **测试性**：只能测「某个 guard 有没有读注解」，测不了「所有 handler 是否都被覆盖」。
- **迁移成本**：最低。
- **失败模式**：最隐蔽。忘了在某个 guard 里加判断，注解就是装饰；新增 guard 不会自动继承语义。
- **适用场景**：只作为 A 的过渡（先加 `旧准入声明` 元数据，再由 `AdmissionGuard` 消费），不作为终态。

### 5.4 对比表与推荐

| 维度                   | A：多 Guard + Context + AdmissionGuard + Policy | B：单一 AuthGuard + strategy chain | C：只加 旧账号隔离声明 + 现有 guard 补判定 |
| ---------------------- | ----------------------------------------------- | ---------------------------------- | ------------------------------------------ |
| 可维护性               | 高（单一职责 + 单一事实源）                     | 低（巨型类 + 隐式顺序）            | 低（无单一执行点）                         |
| 性能                   | 持平或更好（上下文 memoize）                    | 持平（无本质收益）                 | 持平或更差（重复读）                       |
| 测试性                 | 高（矩阵/纯决策/现有单测保留）                  | 低（组合爆炸 + 重写）              | 低（只能测局部）                           |
| 迁移成本               | 低-中（A1 低，A2 中）                           | 很高（重写安全链）                 | 最低                                       |
| 失败模式               | 局部、可回滚、fail-closed                       | 全局、难定位、易 fail-open         | 隐蔽、易漏                                 |
| 与现有 drift spec 兼容 | 高（扩展黄金序列）                              | 低（全部重写）                     | 中（只加元数据检查）                       |
| 结论                   | **推荐**                                        | 不推荐                             | 仅过渡                                     |

**推荐 A**，理由不是「A 最先进」，而是「A 在保持现有安全语义的前提下，把新增复杂度放在可测试、
可回滚的边界上」。B 的复杂度是集中式的，一旦出错影响面最大；C 的复杂度是分散式的，最终会回到
今天的问题。

## 6. 目标架构

### 6.1 组件图

```mermaid
flowchart TB
  subgraph HTTP["HTTP 请求管线"]
    MW["AuthContextMiddleware<br/>创建请求级上下文"]
    G1["IP / Security / Device"]
    G2["Risk(pre) / Cap(pre)"]
    G3["JWT（认证内核）"]
    G4["AdmissionGuard<br/>clientType 准入"]
    G5["Risk(post) / Cap(post) / MFA / Sign / Lock / Throttler"]
    G6["方法级：Permission / Role / VisitorDeny / StepUp"]
    IC["AuthContextFinalizeInterceptor<br/>冻结 + ALS 种子"]
    H["Controller Handler"]
  end

  subgraph PDP["决策层"]
    APS["AuthPolicyService<br/>准入策略（PDP）"]
    ACP["AuthClientPolicyService<br/>行/env/默认 + 旧账号隔离维度 地板"]
    AP["AuthorizationProvider<br/>角色/权限/数据权限（PDP）"]
  end

  subgraph FACTS["事实层"]
    CTX["AuthContext<br/>transport / device / declaration / subject / 旧账号隔离事实 / session / decisions"]
    REDIS["Redis<br/>会话 / 版本 / 快照 / 策略缓存"]
    PG["PostgreSQL<br/>用户 / 角色 / 菜单 / RT 行 / 策略行"]
  end

  MW --> CTX
  G1 --> CTX
  G2 --> CTX
  G3 --> CTX
  G4 --> APS
  APS --> ACP
  APS --> CTX
  G5 --> APS
  G6 --> AP
  G6 --> CTX
  IC --> CTX
  H --> CTX
  AP --> PG
  ACP --> PG
  CTX --> REDIS
  CTX --> PG
```

### 6.2 `AuthContext`：字段与构建时机

#### 6.2.1 字段

| 分组           | 字段                                                                                                                         | 来源                         | 写入者                         | 说明                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| transport      | `requestId` / `method` / `path` / `route`                                                                                    | HTTP 请求                    | middleware                     | 审计与日志                                                               |
| transport      | `ip` / `realIp` / `ua` / `isPostman` / `isDev`                                                                               | IP/UA 中间件                 | middleware                     | 不再让 guard 重解析                                                      |
| device         | `deviceId` / `deviceSource`                                                                                                  | 签名 cookie 或 `x-device-id` | DeviceGuard                    | 浏览器只认 cookie                                                        |
| device         | `deviceState`                                                                                                                | 缓存/DB                      | DeviceGuard                    | `banned` / `locked` / `active` / `currentIp`                             |
| declaration    | `declaredClientType` / `declarationSource` / `declarationValid`                                                              | header/body/query            | middleware 或登录解析          | 只用于入口白名单                                                         |
| subject        | `userId` / `sessionId` / `deviceId`                                                                                          | AT + 会话                    | JWTGuard                       | `sid` 缺失 -> 40101                                                      |
| subject        | `旧账号隔离维度` / `clientType`                                                                                              | AT `旧账号隔离维度`/`ct`     | JWTGuard                       | 服务端签发值                                                             |
| subject        | `authzVersion` / `roleIds` / `roleNames` / `roleMode` / `effectiveRoleMode` / `currentRoleName` / `mfaSetup`                 | AT + 实时快照                | JWTGuard                       | 快照覆盖后的值                                                           |
| subject        | `isRoot` / `isVisitorOnly`                                                                                                   | 角色快照派生                 | JWTGuard 或 lazy               | 一次计算，多处复用                                                       |
| session        | `sessionRecord`                                                                                                              | Redis 会话键                 | JWTGuard                       | `旧账号隔离维度` / `clientType` / `absoluteExpiresAt`                    |
| session        | `rtRow`                                                                                                                      | RT 行                        | RefreshGuard 或 AdmissionGuard | 仅刷新/轮换流程                                                          |
| 旧账号隔离事实 | `旧令牌隔离字段` / `tokenClientType` / `旧会话隔离字段` / `sessionClientType` / `旧推导隔离字段` / `consistent` / `enforced` | JWT 校验内核                 | JWTGuard                       | AdmissionGuard 只消费，不重查                                            |
| policy         | `clientPolicy` / `policySource`                                                                                              | `AuthClientPolicyService`    | AuthPolicyService              | 60s 缓存                                                                 |
| policy         | `obligations`                                                                                                                | 决策结果                     | AuthPolicyService              | `requireDevice` / `requireCap` / `requireSign` / `requireMfa` / `stepUp` |
| decisions      | `decisions[]`                                                                                                                | 各阶段                       | 各 guard/policy                | append-only；`{stage, allow, code, reason, policyVersion}`               |
| memo           | `roleSnapshot` / `permissions` / `dataScope`                                                                                 | 端口                         | 首次读取者                     | Promise memo；失败也 memo（fail-closed）                                 |

#### 6.2.2 构建时机

| 阶段                                             | 做什么                                                                          | 为什么不能放到别的阶段                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `AuthContextMiddleware`                          | 创建 `req.auth`，填 transport/declaration 的空壳；不查 Redis/PG                 | middleware 是唯一早于所有 guard 的 Nest 阶段；interceptor 在 guard 之后   |
| `IPGuard` / `SecurityGuard`                      | 填 `ip` / `ua` / `isPostman` / `isDev` 的判定结果                               | 这些事实只在这里有                                                        |
| `DeviceGuard`                                    | 填 `deviceId` / `deviceSource` / `deviceState`                                  | 设备校验只做一次，后续 Risk/Cap/Sign 复用                                 |
| `JwtAccessGuard` + `JwtAccessTokenStrategy`      | 填 subject + `旧账号隔离事实` + `sessionRecord`；`handleRequest` 负责错误码收敛 | Passport 的 `validate` 只有这里能拿到 payload + req；错误码收敛必须在这里 |
| `AdmissionGuard`                                 | 读 `旧账号隔离事实` + 元数据 + policy，写 `admission` decision                  | 只有 guard 有 `ExecutionContext`，能读 handler/class 元数据               |
| `Risk` / `Cap` / `MFA` / `Sign` / `Lock`         | 读上下文；写自己的 decision/obligation                                          | 需要身份/设备事实；顺序固定                                               |
| `Permission` / `Role` / `VisitorDeny` / `StepUp` | 读 `subject` 的 memo 快照；写资源级 decision                                    | 方法级，晚于全局 guard                                                    |
| `AuthContextFinalizeInterceptor`                 | `Object.freeze` 上下文；把只读引用种进 ALS；断言关键不变量                      | interceptor 是 handler 前最后一个统一阶段                                 |
| handler / service                                | 只读；通过 `@Auth()` 或显式参数拿上下文                                         | 禁止在 service 里改身份/重新解析 旧账号隔离维度                           |

> **类型放置**：`IWalnutAdminAuthContext` 的形状放 `apps/server/libs/types`（纯类型，供 auth/guards 共用），
> 运行时创建放 `apps/server/apps/api/src/middleware`，写入 helper 放 `apps/server/libs/guards/src/context/`。
> 不要让 `libs/auth` 反向 import `libs/guards`；JWT 侧只写 `req.auth` 的已知字段（结构类型）。

### 6.3 `AdmissionGuard`：判定矩阵与不变量

#### 6.3.1 职责边界

`AdmissionGuard` **只做三件事**：

1. **匿名入口**：校验请求声明的 `clientType` 是否在端点允许集内，且策略启用；
2. **已登录访问**：校验主体 clientType 是否满足端点声明；
3. **刷新流程**：校验 RT 行的 `client_type` / `旧账号隔离维度` / `sid` 与会话、AT 一致（消费 refresh guard 的 facts）。

它**不做**：

- 不验证 JWT 签名/过期（JWT guard）；
- 不查会话是否存在/绝对过期（JWT 校验内核）；
- 不比较 `av`（JWT 校验内核）；
- 不做权限/角色匹配（Permission/Role guard）；
- 不做数据权限（ALS/data scope）；
- 不重复查 policy 全局 `status`（JWT 校验内核已经做；`AdmissionGuard` 只用 policy 的 `shareToken`/端点允许集）。

#### 6.3.2 判定矩阵

先用一张图固定「事实的优先级」：三方一致性是前置条件，端点声明是收窄条件，policy 是最后的开关。
下表是「整个准入链」的合并矩阵；`owner` 列说明每个格子的实际执行者。`R` = 旧账号隔离维度，`C` = clientType，
`S` = 会话记录，`RT` = refresh token 行。

```mermaid
flowchart LR
  A["AT claims<br/>旧账号隔离维度 / ct"] --> D{"AT / 会话 / RT 三方一致？"}
  B["会话记录<br/>旧账号隔离维度 / clientType"] --> D
  C["RT 行（仅刷新）<br/>client_type / 旧账号隔离维度 / sid"] --> D
  D -- 否 --> E["40121（enforce）<br/>observe 只记录"]
  D -- 是 --> F{"满足端点声明？<br/>旧准入声明 / @RequireClientType"}
  F -- 否 --> G["40122"]
  F -- 是 --> H{"policy 允许？<br/>status / shareToken / 端点白名单"}
  H -- 否 --> I["40122 / 40099"]
  H -- 是 --> J["放行 + obligations"]
```

| #   | AT `R/C`                | 会话 `R/C`          | RT 行 `C/R`            | 请求声明        | 端点声明                                             | 策略                                                               | owner                     | 结果                                                         |
| --- | ----------------------- | ------------------- | ---------------------- | --------------- | ---------------------------------------------------- | ------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------ |
| 1   | admin/admin-web         | admin/admin-web     | —                      | 可无            | `@RequireAccess()` + `@RequireClientType(admin-web)` | status=true                                                        | JWT + 旧账号隔离体系      | 放行                                                         |
| 2   | admin/admin-desktop     | admin/admin-desktop | —                      | 可无            | `@RequireClientType(admin-web)`                      | status=true                                                        | 旧账号隔离体系            | **40122**（身份一致，但端点不允许该端）                      |
| 3   | admin/admin-desktop     | admin/admin-web     | —                      | —               | 任意                                                 | 任意                                                               | JWT 内核                  | **40121**（token 与会话不一致；enforce 时）                  |
| 4   | admin/admin-web         | admin/admin-web     | —                      | —               | `@RequireAccess()`                                   | 任意                                                               | 旧账号隔离体系            | **40122**（跨 旧账号隔离维度 端点）                          |
| 5   | 缺失 `sid` / 会话不存在 | —                   | —                      | —               | 任意                                                 | 任意                                                               | JWT 内核                  | **40101**（先于 旧账号隔离体系）                             |
| 6   | admin/admin-web         | admin/admin-web     | —                      | —               | 任意                                                 | status=false                                                       | JWT 内核                  | **40122**（端已停用；已签发 AT 也生效）                      |
| 7   | admin/admin-web         | admin/admin-web     | —                      | —               | 任意                                                 | `shareToken=true`，AT ct 与会话 ct 不同但同 旧账号隔离维度         | JWT 内核                  | 放行（只放宽 ct）                                            |
| 8   | admin/admin-web         | admin/admin-web     | —                      | —               | 任意                                                 | `shareToken=true`，但 AT 旧账号隔离维度 与会话 旧账号隔离维度 不同 | JWT 内核                  | **40121**（shareToken 不放宽 旧账号隔离维度）                |
| 9   | app/miniapp             | app/miniapp         | app/miniapp（刷新）    | body 可带       | `@AuthFlow(refresh)` + `@RequireAccess()`            | status=true                                                        | Refresh + 旧账号隔离体系  | 放行                                                         |
| 10  | app/miniapp             | app/mobile-app      | app/mobile-app（刷新） | —               | 刷新端点                                             | 任意                                                               | Refresh + 旧账号隔离体系  | 归属不符 -> **40102**；归属对但 ct 与会话不一致 -> **40121** |
| 11  | 匿名                    | —                   | —                      | `miniapp`       | `@Public` + `@RequireClientType(miniapp)`            | status=true                                                        | 旧账号隔离体系            | 放行                                                         |
| 12  | 匿名                    | —                   | —                      | `admin-web`     | `@Public` + `@RequireClientType(miniapp)`            | 任意                                                               | 旧账号隔离体系            | **40122**                                                    |
| 13  | 匿名                    | —                   | —                      | 非法值          | 任意                                                 | 任意                                                               | 旧账号隔离体系 / 登录解析 | **40099**                                                    |
| 14  | 匿名                    | —                   | —                      | 未声明          | `@Public` + `@RequireClientType(admin-web)`          | 任意                                                               | 旧账号隔离体系            | 放行（默认 admin-web）                                       |
| 15  | 匿名                    | —                   | —                      | `admin-desktop` | 受保护端点（非 Public）                              | 任意                                                               | JWT                       | **40101**（先认证；不因声明而放行）                          |

> 表的读法：**第 3 行永远先于第 2 行**。身份一致性是「事实是否自洽」，端点允许集是「这个自洽的
> 身份能不能进这个门」。先判前者，避免把「token 被混用」误报成「端点不支持该端」，也避免攻击者
> 用端点声明探测 旧账号隔离维度 策略。

#### 6.3.3 判定流程

```mermaid
flowchart TD
  A["请求进入 AdmissionGuard"] --> B{"端点是否 @Public？"}
  B -- 是 --> C{"有已认证主体？"}
  C -- 否 --> D{"声明合法且在端点允许集？"}
  D -- 否 --> E["40099 / 40122"]
  D -- 是 --> F{"策略 status=true？"}
  F -- 否 --> G["40122"]
  F -- 是 --> H["放行（匿名）"]
  C -- 是 --> I{"旧账号隔离事实的一致性？"}
  I -- 否 --> J{"enforce 模式？"}
  J -- 是 --> K["40121"]
  J -- 否 --> L["observe：记录 would_deny，继续"]
  I -- 是 --> M{"主体 ct 满足端点声明？"}
  M -- 否 --> N["40122"]
  M -- 是 --> O{"是刷新流程且 RT 行存在？"}
  O -- 是 --> P{"RT 的 ct/sid 与会话/AT 一致？"}
  P -- 否 --> Q["40121 / 40102"]
  P -- 是 --> R["放行（已认证）"]
  O -- 否 --> R
  B -- 否 --> S{"有已认证主体？"}
  S -- 否 --> T["40101（JWT 已先拒；此处兜底）"]
  S -- 是 --> I
```

#### 6.3.4 不变量

1. **I1 唯一权威元组**：每个已认证请求恰好有一个 `(userId, sessionId, deviceId, 旧账号隔离维度, clientType)`；
   AT、会话记录、RT 行（存在时）必须一致。任何不一致都是 40121，不允许「取其中一个继续」。
2. **I2 身份一致性先于路由约束**：先判 `旧账号隔离事实的一致性`，再判 `旧准入声明`/`@RequireClientType`。
3. **I3 旧账号隔离维度 由服务端签发的 clientType 推导**：`旧账号隔离维度 = 按端反推旧隔离维度的函数(sessionClientType)`；
   请求声明永远不参与 旧账号隔离维度 推导。
   **（K7a 更新：旧账号隔离维度 权威改为账号 `旧账号隔离列`；载体 / 通道通过 `旧允许账号范围` 校验，
   不再由 clientType 推导。本条保留为调研时的设计基线。）**
4. **I4 请求声明不是身份**：匿名请求的声明只用于入口白名单；已登录请求只认 AT 的 `ct`。
   未登录的 guard 侧策略仍按最严默认端（admin-web）取档位。
5. **I5 策略停用作用于已签发 AT**：`status=false` 必须让旧 AT 也失效（JWT 内核现有行为），
   不能只拦新登录。
6. **I6 `shareToken` 只放宽 ct**：同 旧账号隔离维度 内允许 AT ct 与会话 ct 不同；跨 旧账号隔离维度 永远 40121。
7. **I7 RT 只能收窄**：刷新必须携带 RT 行，且 RT 行的 `client_type` / `旧账号隔离维度` / `sid` 与会话/AT 一致；
   没有 RT 行就不刷新。
8. **I8 4012x owner 稳定**：`AdmissionGuard` 只新增 40121/40122 的路由级判定；40101/40120/40123/40124
   仍由 JWT 内核/刷新服务拥有。
9. **I9 observe 不改结果**：observe 模式只写 `would_deny` 指标/日志，不改变 allow/deny；
   日志失败不得影响请求。
10. **I10 默认拒绝**：A2 之后，非 `@Public` handler 没有 `旧准入声明`/`@RequireClientType`/
    `@AuthenticatedOnly` 之一，CI 失败；运行期缺元数据时 `AdmissionGuard` fail-closed。

### 6.4 `AuthPolicyService`：收口哪些决策

#### 6.4.1 决策清单

| 决策         | 输入                                               | 输出                                           | 执行者                          | 说明                                          |
| ------------ | -------------------------------------------------- | ---------------------------------------------- | ------------------------------- | --------------------------------------------- |
| 端策略解析   | `clientType`                                       | `IWalnutAdminClientPolicy` + source            | 组合 `AuthClientPolicyService`  | 行 > env > 默认；旧账号隔离维度 地板保留      |
| 匿名入口准入 | 声明 + 端点元数据 + policy                         | `allow` / `40099` / `40122`                    | `AdmissionGuard`                | 只做入口白名单 + status                       |
| 已登录准入   | `subject` + `旧账号隔离事实` + 端点元数据 + policy | `allow` / `40121` / `40122`                    | `AdmissionGuard`                | 不重复查会话/av                               |
| 刷新准入     | AT + 会话 + RT 行 + 端点元数据                     | `allow` / `40102` / `40121`                    | `AdmissionGuard` + RefreshGuard | RT 行事实由 RefreshGuard 提供                 |
| Device 义务  | policy                                             | `requireDevice`                                | `DeviceGuard`                   | 匿名按最严默认                                |
| CAP 义务     | policy + risk recommendation + 端点敏感度          | `requireCap` / `challenge`                     | `CapGuard`                      | 前后两次执行，读同一决策                      |
| Sign 义务    | policy + 登录态                                    | `requireSign` + 签名模式                       | `SignGuard`                     | 登录前后规则不同                              |
| MFA 义务     | policy + subject + visitor                         | `requireMfa` / `exempt`                        | `MFAguard`                      | visitor 豁免只在 effective 集合恰好 [visitor] |
| Step-up 义务 | 端点敏感级别 + subject + device                    | `level` / `operationType` / `supportedMethods` | `SensitiveGuard`                | 现有 `sensitive.config` 保留                  |
| Risk 建议    | `request.risk` + 端点敏感度                        | `allow` / `challenge` / `deny`                 | `RiskGuard` / `CapGuard`        | 评分仍在 SecurityRiskModule；policy 只做映射  |
| 决策日志     | 上述所有                                           | `decision` 记录                                | 各 guard                        | 统一格式；拒绝恰好一条                        |

#### 6.4.2 返回类型

```ts
interface IAuthDecision {
  allow: boolean
  /** 受控拒绝码；allow=true 时为空 */
  code?: 40099 | 40101 | 40102 | 40105 | 40114 | 40119 | 40121 | 40122
  /** 给日志/指标的原因，不放敏感值 */
  reason: string
  /** 需要执行的义务；guard 负责落实 */
  obligations: Array<
    | { type: 'device' }
    | { type: 'cap'; challenge: boolean }
    | { type: 'sign'; mode: 'anonymous' | 'session' }
    | { type: 'mfa' }
    | { type: 'stepUp'; level: number; operationType: string }
  >
  /** 策略版本/来源，便于排查「为什么昨天能进今天不能」 */
  policyVersion: string
  /** 决策阶段：entry / access / refresh / resource */
  stage: 'entry' | 'access' | 'refresh' | 'resource'
}
```

#### 6.4.3 与现有服务/端口的边界

| 组件                      | 保留职责                                                   | 不吸收                                       |
| ------------------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `AuthClientPolicyService` | 行/env/默认解析、旧账号隔离维度 地板、60s 缓存、管理面诊断 | 不做准入判定、不抛 HTTP 错误                 |
| `AuthorizationProvider`   | 角色快照、权限串、数据权限描述符                           | 不做 clientType 准入、不做 MFA/CAP           |
| `AuthPolicyService`（新） | 准入策略 + 义务计算 + decision log                         | 不做 RBAC 匹配、不做数据权限谓词、不验 token |
| `AuthSessionService`      | 会话创建/读取/撤销/绝对上限                                | 不做策略判定                                 |
| `RefreshSharedService`    | RT 轮换、reuse detection、撤销范围                         | 不做端点准入                                 |
| `SecurityRiskModule`      | 风险评分/信号采集                                          | 不做最终 allow/deny（由 policy 映射）        |
| `DataScopeService` / RLS  | 行级谓词、系统通道                                         | 不做 handler 准入                            |

> **命名注意**：`AuthPolicyService` 与 `AuthClientPolicyService` 只差一个词，容易混。建议在代码注释里
> 固定叫法：前者是「准入策略门面（admission PDP）」，后者是「端策略配置解析器（client policy resolver）」。
> 如果团队觉得名字太近，可改名为 `AuthAdmissionService`；本文按任务要求用 `AuthPolicyService`。

#### 6.4.4 失败模式

- **policy 读失败**：`AuthClientPolicyService` 已有「回落默认 + 记 error」；`AuthPolicyService` 必须
  用**最严默认端（admin-web）**继续，而不是放行。对匿名入口，策略读失败时拒绝需要 CAP/Sign 的端点，
  而不是跳过。
- **端口异常**：`AuthorizationProvider` 抛错 -> Permission/Role 40105（现有 fail-closed 保留）。
- **上下文缺失**：已认证请求没有 `旧账号隔离事实` -> 40101 + error 日志；这是装配错误，启动自检应拦住。
- **决策日志失败**：try/catch 吞掉，只记 logger，不影响请求。

### 6.5 声明式 metadata 清单

| 装饰器                                                                                        | 轴                 | 消费者                                       | 默认                                 | 与现有代码的关系                                                  |
| --------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------- |
| `@Public({ auth: 'none' \| 'optional', reason })`                                             | 是否允许匿名       | JWT guard + 覆盖门禁                         | 非 Public = 必须认证                 | 组合现有 `WalnutAdminGuardJwtFree` / `JwtOptional`；`reason` 必填 |
| `@RequireAccess()`                                                                            | 账号               | `AdmissionGuard`                             | 无声明 = CI 失败（A2）               | 新增                                                              |
| `@RequireClientType(...clientType)`                                                           | 端类型             | `AdmissionGuard`（已登录）/ 入口检查（匿名） | 无声明 = 不限端（A1）/ CI 失败（A2） | 新增；替代 controller 里的 `assertEndpointClientAllowed`          |
| `@RequirePermission(perm, mode)`                                                              | 资源权限           | `PermissionGuard`                            | 无声明 = 40105（A2 起 CI 失败）      | 现有 `WalnutAdminDecoratorHasPermission` 的目标名；可先加别名     |
| `@RequireRole(roles, mode)`                                                                   | 资源角色           | `RoleGuard`                                  | 无声明 = 40106                       | 现有 `WalnutAdminDecoratorHasRole` 的目标名                       |
| `@VisitorDeny()`                                                                              | visitor 显式拒绝   | `VisitorDenyGuard`                           | 不拒绝                               | 现有 `WalnutAdminDecoratorVisitorDeny`                            |
| `@RequireMfa()`                                                                               | 强制 MFA           | `MFAguard`                                   | 由 policy `requireMfa` 决定          | 新增；与现有 `@MFAFree` 反向                                      |
| `@RequireStepUp({ level, type })`                                                             | 敏感操作二次验证   | `SensitiveGuard`                             | 按端点敏感度                         | 现有 `WalnutAdminGuardRequireSensitive` / `...ForTarget`          |
| `@DataScopeSystemChannel()`                                                                   | RLS 系统通道       | ALS / RLS                                    | 无                                   | 现有                                                              |
| `@AuthFlow('login' \| 'refresh' \| 'step-up')`                                                | 流程类型           | `AdmissionGuard` / RefreshGuard              | 普通 access                          | 新增内部元数据；用于选择 fact 集                                  |
| `@AuthenticatedOnly()`                                                                        | 仅登录、无资源权限 | 覆盖门禁                                     | 无                                   | 新增；给 `/auth/me` 这类端点一个合法类别                          |
| `@DeviceExempt(reason)` / `@CapExempt(reason)` / `@SignExempt(reason)` / `@MfaExempt(reason)` | 豁免               | 对应 guard + 覆盖门禁                        | 不豁免                               | 现有 `*Free` 装饰器的受控版本；`reason` 必填、进豁免表            |

**设计约束**：

- 元数据只表达「意图」，不表达「顺序」。不要写 `旧两步检查装饰器` 这种复合注解。
- 每个 handler 的准入类别必须**恰好一个**：`@Public` / `@AuthenticatedOnly` / `@RequirePermission` /
  `@RequireRole`。可以有额外的 `旧准入声明` / `@RequireClientType` 作为收窄条件。
- 豁免必须有 `reason` 与 owner；CI 检查过期时间，过期即红。参考现有
  `permission-coverage.registry.ts` 的 owner/reason/expiresAt 形态。

### 6.6 固定 Guard 顺序与「为什么」

```mermaid
flowchart TD
  subgraph MW["中间件（早于所有 guard）"]
    M1["AuthContextMiddleware<br/>创建 req.auth"]
  end

  subgraph GLOBAL["全局 guard（APP_GUARD 注册序）"]
    G1["IP<br/>网络层黑名单"]
    G2["Security<br/>UA / 黑名单路径 / bot"]
    G3["Device<br/>设备身份 + 封禁/锁定"]
    G4["Risk(pre)<br/>匿名风险采集"]
    G5["Cap(pre)<br/>匿名人机验证"]
    G6["JWT<br/>认证：签名/会话/av/绝对上限"]
    G7["旧账号隔离体系<br/>clientType 准入"]
    G8["Risk(post)<br/>登录后风险"]
    G9["Cap(post)<br/>登录后挑战"]
    G10["MFA<br/>多因子"]
    G11["Sign<br/>请求签名"]
    G12["Lock<br/>用户锁定"]
    G13["Throttler<br/>限流"]
  end

  subgraph METHOD["方法级 guard（controller/route）"]
    H1["Functional"]
    H2["VisitorDeny"]
    H3["Permission"]
    H4["Role"]
    H5["StepUp / SensitiveTarget"]
  end

  M1 --> G1 --> G2 --> G3 --> G4 --> G5 --> G6 --> G7 --> G8 --> G9 --> G10 --> G11 --> G12 --> G13 --> H1 --> H2 --> H3 --> H4 --> H5
```

> 方法级的顺序是**目标语义**；当前实现里方法级 guard 由 `@UseGuards` 装饰器的书写顺序决定，而
> controller 装饰器自下而上执行。A2/P5 把 Permission/Role 迁入全局管线后，这个顺序才真正固定。

| 位置                                                      | 为什么必须在这里                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| IP 第一                                                   | 最便宜；不需要解析 body、不查 Redis/PG；在最早的层拒掉已知恶意来源                                                 |
| Security 第二                                             | UA/黑名单/bot 仍是请求形态判断，不需要身份；放在 Device 前避免为可疑请求建设备状态                                 |
| Device 第三                                               | 建立设备事实，供 Risk/Cap/Sign 复用；封禁/锁定设备在认证前就拒绝，避免其尝试登录                                   |
| Risk(pre) 第四                                            | 匿名请求也要风控；此时还没有用户，只能用 IP/UA/设备/行为信号                                                       |
| Cap(pre) 第五                                             | 匿名端点的人机验证；在 JWT 前，因为登录端点本身可能 JWT-free                                                       |
| JWT 第六                                                  | 认证只做「你是谁」；不做 旧账号隔离维度 路由判断、不做权限                                                         |
| **旧账号隔离体系 第七**                                   | 身份刚建立；clientType 一致性是廉价且确定性的检查；放在 post-auth Risk/Cap 前，避免跨端主体消耗昂贵的风险/挑战资源 |
| Risk(post) 第八                                           | 需要用户身份做行为基线；必须在 JWT 后                                                                              |
| Cap(post) 第九                                            | 读 post-auth Risk 的 recommendation；必须在 Risk(post) 后                                                          |
| MFA 第十                                                  | 需要用户 + policy；必须在认证后                                                                                    |
| Sign 第十一                                               | 登录前用匿名 key，登录后用 session 派生 key；顺序错了规则就错（现有注释已写明）                                    |
| Lock 第十二                                               | 用户级锁定需要 userId；必须在 JWT 后                                                                               |
| Throttler 最后                                            | 需要最具体的身份（userId 或 IP）；放最后避免为已被拒的请求消耗配额                                                 |
| 方法级：Functional → Visitor → Permission → Role → StepUp | 资源级判断；Functional 是功能开关，Visitor 是显式拒绝，Permission/Role 是授权，StepUp 是敏感操作二次验证           |

**顺序不变量**：

- **JWT 必须在 旧账号隔离体系 / MFA / Sign / Lock / Permission / Role 之前**；否则 `request.user` 为空。
- **Risk/Cap 各出现两次**（认证前/后），不是笔误；两次实例共享同一决策来源。
- **Sign 必须在 JWT 之后**；登录前后签名规则不同。
- **Throttler 必须是全局最后一个**；它需要最具体的限流键。
- **方法级 guard 在全局之后**；controller 装饰器自下而上，目标架构应尽量把准入放全局，减少对装饰器顺序的依赖。

### 6.7 默认拒绝 / Observe 迁移

#### 6.7.1 阶段

```mermaid
stateDiagram-v2
  [*] --> Observe
  Observe --> 旧隔离强制模式: 观察期 would_deny 清零
  旧隔离强制模式 --> EnforceAll: 登录/刷新端点全绿
  EnforceAll --> DefaultDeny: 覆盖门禁全绿 + 豁免表有 owner/到期日
  DefaultDeny --> EnforceAll: 回滚（关开关）
  EnforceAll --> 旧隔离强制模式: 回滚（缩允许集）
  旧隔离强制模式 --> Observe: 紧急回滚
```

- **Observe**：`AdmissionGuard` 计算 decision，但不拒绝；只对 `would_deny` 打结构化日志与指标。
  同时跑「元数据覆盖报告」（CI warning，不失败）。
- **旧隔离强制模式**：先对登录/刷新端点 + 高风险 admin 端点开启强制；其余仍在 observe。
  允许集用 env/配置控制，不写死在代码。
- **EnforceAll**：全部 `旧准入声明`/`@RequireClientType` 生效；`assertEndpointClientAllowed`
  的 controller 调用点删除；覆盖报告升级为 CI 失败。
- **DefaultDeny**：`Permission`/`Role` 迁入全局管线（或至少覆盖门禁强制）；没有准入类别的 handler
  不允许合并。

#### 6.7.2 开关与观测

- 复用现有 `AUTH_CLIENT_ENFORCE` / `旧准入强制开关`，新增一个总开关
  `AUTH_POLICY_MODE=observe|enforce`（或 `AUTH_ADMISSION_MODE`），避免每个 guard 各自读 env。
- 指标：
  - `auth_admission_decisions_total{stage,decision,code}`；
  - `auth_admission_would_deny_total{code}`（observe 专用）；
  - `auth_context_missing_total`；
  - `auth_policy_error_total`；
  - `auth_decision_latency_ms`（P99）。
- 日志：只对 `would_deny` / 拒绝打结构化行，字段包含 `requestId`、`route`、`stage`、`code`、`reason`、
  `policyVersion`；**不打印 token、session key、deviceId 全值**（deviceId 只打前缀）。
- 回滚：一个全局开关 + 允许集配置；不做 per-endpoint 旁路（旁路会成为永久漏洞）。

#### 6.7.3 验收标准

- Observe 期：合法流量 `would_deny` 为 0；非法流量的 `would_deny` 与预期矩阵一致。
- 旧隔离强制模式：登录/刷新端点的 40121/40122 分布与基线一致（没有意外新增）。
- EnforceAll：所有 handler 有准入类别；豁免表每条有 owner/reason/expiresAt；过期项为 0。
- DefaultDeny：新增 handler 忘声明时 CI 必红；运行期缺元数据时 40105/40122，不出现 200。

### 6.8 架构测试

| 测试                                         | 断言                                                                                                                                                                                         | 拦住什么                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `guard-order.drift.spec.ts`（扩展）          | 全局 guard 摊平序列与黄金表逐位一致；`AdmissionGuard` 在 JWT 之后、post-auth Risk 之前；Risk/Cap 各两次                                                                                      | 搬模块/改注册顺序导致语义反转 |
| `auth-metadata-coverage.drift.spec.ts`（新） | 每个非 private/protected handler 恰好属于 `@Public` / `@AuthenticatedOnly` / `@RequirePermission` / `@RequireRole` 之一；豁免表 owner/reason/expiresAt 非空；无悬空登记                      | 漏挂装饰器导致裸奔            |
| `旧账号决策专项规格（已移除）`（新）         | `req.用户旧隔离列` / `req.user.ct` / `按端反推旧隔离维度的函数` / `assertEndpointClientAllowed` 只允许出现在白名单目录（`libs/guards`、`libs/auth`、`apps/api/src/modules/auth` 的登录解析） | clientType 判定重新散落       |
| `auth-context-write.drift.spec.ts`（新）     | 只有 `AuthContextWriter` 能写；handler/service 只 import 只读类型；集成测试断言 `Object.isFrozen`                                                                                            | 上下文变成可变垃圾场          |
| `auth-error-ownership.drift.spec.ts`（新）   | 40120-40124 的抛出点只在白名单文件；每个码只有一个 owner 模块                                                                                                                                | 错误码语义漂移                |
| `policy-decision-log.spec.ts`（新）          | 每个拒绝恰好一条 decision；allow 不重复打拒绝日志                                                                                                                                            | 审计重复/缺失                 |
| `permission-coverage.drift.spec.ts`（保留）  | 现有权限/角色覆盖                                                                                                                                                                            | 回归                          |

> 这些测试都应该是**源码级/模块图级**，不 import 应用、不依赖 DB/Redis。本仓的
> `module-graph.ts` 与 `permission-coverage.drift.spec.ts` 已经证明这条路可行。

## 7. 与现有代码的映射

### 7.1 保留 / 合并 / 删除

| 现有对象                                                              | 处置                    | 说明                                                                                                          |
| --------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `WalnutAdminGuardIP`                                                  | 保留                    | 只加「写 `AuthContext.transport`」                                                                            |
| `WalnutAdminGuardSecurity`                                            | 保留                    | 同上                                                                                                          |
| `WalnutAdminGuardDevice`                                              | 保留                    | 写 `device` 事实；策略读取改由 `AuthPolicyService` 提供                                                       |
| `WalnutAdminGuardRisk`（两个实例）                                    | 保留                    | 写 risk facts/recommendation；决策映射可逐步上移                                                              |
| `WalnutAdminGuardCap`（两个实例）                                     | 保留                    | 从 `AuthPolicyService` 取 obligation；不再各自读 policy                                                       |
| `JwtAccessGuard` + `JwtAccessTokenStrategy` + `validateAccessPayload` | 保留                    | 认证内核；产出 `subject` + `旧账号隔离事实` + `sessionRecord`                                                 |
| `AuthRefreshEntryGuard`                                               | 保留                    | 产出 `rtRow` facts；与 `AdmissionGuard` 的刷新分支共享                                                        |
| **`AdmissionGuard`（新）**                                            | 新增                    | 只做 clientType 准入 + 刷新一致性（消费 facts）                                                               |
| **`AuthPolicyService`（新）**                                         | 新增                    | 准入 PDP 门面；组合 client policy + 端点元数据 + risk/step-up 映射                                            |
| **`AuthContext`（新）**                                               | 新增                    | 请求级事实容器；middleware 创建，guard 填充，interceptor 冻结                                                 |
| `WalnutAdminGuardMFA`                                                 | 保留                    | 决策上移；guard 只执行                                                                                        |
| `WalnutAdminGuardSign`                                                | 保留                    | 从 policy 取 `requireSign`/模式；顺序不变                                                                     |
| `WalnutAdminGuardLock`                                                | 保留                    | 顺序不变                                                                                                      |
| `WalnutAdminGuardThrottler`                                           | 保留                    | 顺序不变                                                                                                      |
| `WalnutAdminGuardPermission`                                          | 保留（A1）；A2 可迁全局 | 读上下文 memo 的角色/权限；visitor 判定复用                                                                   |
| `WalnutAdminGuardRole`                                                | 保留（A1）；A2 可迁全局 | 同上                                                                                                          |
| `WalnutAdminGuardVisitorDeny`                                         | 保留                    | 读 `isVisitorOnly`，不再自己查端口                                                                            |
| `WalnutAdminGuardSensitive` / `SensitiveTarget`                       | 保留                    | 读 policy 的 step-up obligation                                                                               |
| `WalnutAdminGuardFunctional`                                          | 保留                    | 功能开关，与 旧账号隔离维度 无关                                                                              |
| `AuthClientPolicyService`                                             | 保留                    | 配置解析器；不合并进 `AuthPolicyService`                                                                      |
| `RbacAuthorizationProvider` / `WALNUT_ADMIN_AUTHORIZATION_PROVIDER`   | 保留                    | 资源授权 PDP；换 ABAC/OpenFGA 只换绑定                                                                        |
| `resolveClientContext`                                                | 保留                    | 解析声明；登录 handler 仍需要它来签发 `ct`                                                                    |
| `assertEndpointClientAllowed`                                         | **删除调用点**          | 由 `@RequireClientType` + `AdmissionGuard` 替代；函数可保留给登录服务内部做防御性断言，但 controller 不再调用 |
| `resolveGuardRequestClientType`                                       | 保留                    | guard 侧事实读取；写进上下文                                                                                  |
| `ALSRequestInterceptor`                                               | 保留                    | 读冻结后的上下文；数据权限仍走端口                                                                            |
| `permission-coverage.registry.ts`                                     | 保留并扩展              | 增加准入类别豁免；owner/reason/expiresAt                                                                      |

### 7.2 必须保持的行为

1. **各端的行为**：
   - `admin-web` / `admin-desktop` 走 HttpOnly cookie 交付 RT；`miniapp` / `mobile-app` 没有 cookie jar，
     轮换后的新 jti 必须回 body（`shouldExposeRefreshTokenInBody` 只认 RT 行 `client_type`）。
2. **40120-40124 的语义**：
   - 40120：`av` 落后（角色变更/禁用/软删/改密/全端登出）；
   - 40121：token 的 ct 与会话/RT/入口声明不一致（enforce 时）；
   - 40122：端被停用 / 端点不允许该端；
   - 40123：会话绝对过期；
   - 40124：RT jti 轮换后重放（reuse detection）。
3. **visitor**：只读白名单、`VisitorDeny` 对菜单树显式拒绝、MFA 豁免只在 effective 集合恰好
   `[visitor]` 时成立；COMBINE 下 visitor+admin 不得豁免 MFA。
4. **数据权限**：RLS 系统通道只对匿名请求生效；已登录但描述符缺失必须落 `anonymous`（不能 fail-open）；
   `@DataScopeSystemChannel` 的登记表与 drift spec 保留。
5. **MFA / CAP / Sign**：
   - 匿名 guard 不信任自报 `clientType`，一律按最严默认端取档位；
   - `admin-desktop` 默认 `require_cap=false`，但这是策略行/默认值，不是硬编码；
   - Sign 必须在 JWT 后，登录前后规则不同。
6. **会话/设备**：
   - 浏览器 AT 只认签名 `DEVICE_ID` cookie，`x-device-id` 只对原生端生效；
   - 设备封禁/锁定在认证前拒绝；
   - 会话绝对上限不可被滑动 TTL 越过。
7. **登录入口**：
   - `clientType` 非法 -> 40099，不静默降级；
   - 入口白名单 -> 40122；
   - 跨 旧账号隔离维度 登录不自动桥接（app 用户与 admin 用户是两个域）。

### 7.3 错误码 owner 表

| 码    | owner                                                | 触发点                                             | `AdmissionGuard` 是否参与 |
| ----- | ---------------------------------------------------- | -------------------------------------------------- | ------------------------- |
| 40099 | 登录解析 / AdmissionGuard（匿名声明）                | `resolveClientContext` 非法值                      | 是（匿名入口）            |
| 40101 | JWT 内核                                             | 无 AT / 过期 / 会话不存在 / 浏览器用 header device | 否（兜底）                |
| 40102 | RefreshGuard / RefreshSharedService                  | RT 行不存在/已撤销/归属不符/reuse 宽限期           | 否                        |
| 40105 | PermissionGuard / DataScope                          | 权限不匹配、visitor 写、数据权限外                 | 否                        |
| 40106 | RoleGuard                                            | 角色不匹配、SWITCH+AND 误配                        | 否                        |
| 40114 | MFAguard                                             | `requireMfa` 且 `mfaSetup=false`                   | 间接（obligation）        |
| 40119 | SensitiveGuard                                       | step-up 未通过                                     | 间接（obligation）        |
| 40120 | JWT 内核                                             | `av` 落后                                          | 否                        |
| 40121 | JWT 内核（身份一致性）/ AdmissionGuard（刷新 RT 行） | token×会话×RT 不一致                               | 是（刷新分支）            |
| 40122 | JWT 内核（策略停用）/ AdmissionGuard（端点不允许）   | 端停用、入口/端点不允许                            | 是（端点声明）            |
| 40123 | JWT 内核                                             | 绝对过期                                           | 否                        |
| 40124 | RefreshSharedService                                 | RT 重放                                            | 否                        |

> **不要**让 `AdmissionGuard` 变成「什么都抛」的万能 guard。它只新增 40121（刷新 RT 行）与 40122
> （端点/入口不允许）；其他码保持原 owner。这样错误码目录与前端分支不需要重写。

### 7.4 文件级改动地图

| 文件/目录                                                                           | 改动                                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `apps/server/libs/types/src/walnut-admin/express.d.ts`                              | 增加 `auth?: IWalnutAdminAuthContext`                                     |
| `apps/server/libs/types/src/walnut-admin/auth-context.ts`（新）                     | `IWalnutAdminAuthContext` / `旧账号隔离事实接口` / `IAuthDecision` 纯类型 |
| `apps/server/apps/api/src/middleware/src/auth-context.middleware.ts`（新）          | 创建上下文；挂在 CookieParser/IP/UA 之后                                  |
| `apps/server/apps/api/src/middleware/middleware.module.ts`                          | 注册中间件（顺序写死）                                                    |
| `apps/server/libs/guards/src/context/auth-context.writer.ts`（新）                  | 唯一写入口；`setSubject` / `setDevice` / `addDecision`                    |
| `旧账号隔离 Guard 文件（已删除）`（新）                                             | `AdmissionGuard` + 元数据读取                                             |
| `apps/server/libs/guards/src/policy/auth-policy.service.ts`（新）                   | 准入 PDP 门面                                                             |
| `旧访问声明装饰器（已移除）`（新）                                                  | `旧准入声明`                                                              |
| `apps/server/libs/guards/src/decorators/requireClientType.decorator.ts`（新）       | `@RequireClientType`                                                      |
| `apps/server/libs/guards/src/decorators/public.decorator.ts`（新）                  | `@Public`（组合现有 free 标记）                                           |
| `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`                 | 产出 `旧账号隔离事实` / `sessionRecord`，不改变现有判定                   |
| `apps/server/libs/auth/src/modules/jwt/jwt-access.guard.ts`                         | `handleRequest` 成功后写 subject/context                                  |
| `apps/server/libs/auth/src/modules/refresh/refresh-entry.guard.ts`                  | 写 `rtRow` facts；保持现有 40102 语义                                     |
| `apps/server/apps/api/src/app/app.module.ts`                                        | 注册 `AdmissionGuard`（JWT 之后）                                         |
| `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`                  | 黄金序列加 `AdmissionGuard`                                               |
| `apps/server/apps/api/test/architecture/auth-metadata-coverage.drift.spec.ts`（新） | 准入类别覆盖                                                              |
| `旧账号隔离决策专项规格（已移除）`（新）                                            | 禁止散落判定                                                              |
| `apps/server/apps/api/test/architecture/auth-error-ownership.drift.spec.ts`（新）   | 错误码 owner                                                              |
| `apps/server/apps/api/src/modules/auth/**/*.controller.ts`                          | 删除 `assertEndpointClientAllowed` 调用，改 `@RequireClientType`          |

> 具体目录名以仓库现状为准；`libs/guards` 是装配层，`AuthPolicyService` 放这里可以依赖 `libs/auth`
> 而不造成反向依赖。`libs/types` 只放类型，不能放运行时。

## 8. 实施顺序、风险与性能

### 8.1 建议顺序

| 批次 | 内容                                                                            | 风险 | 回滚                   |
| ---- | ------------------------------------------------------------------------------- | ---- | ---------------------- |
| P0   | 类型 + middleware + `AuthContextWriter` + 冻结 interceptor；现有 guard 只写不读 | 低   | 删除中间件即回滚       |
| P1   | JWT 产出 `旧账号隔离事实`；`AdmissionGuard` observe 模式 + 指标                 | 低   | 关开关                 |
| P2   | `旧准入声明`/`@RequireClientType` 铺到登录/刷新端点；旧隔离强制模式             | 中   | 缩允许集               |
| P3   | `AuthPolicyService` 接管 CAP/Sign/MFA/Device obligation；guard 改为读 decision  | 中   | 逐 guard 回滚          |
| P4   | 全量 EnforceAll；删除 controller 的 `assertEndpointClientAllowed`               | 中   | 全局开关               |
| P5   | `Permission`/`Role` 全局化 + DefaultDeny + 覆盖门禁硬失败                       | 高   | 恢复 `@UseGuards` 注册 |

### 8.2 风险

| 风险           | 影响                                  | 缓解                                                             |
| -------------- | ------------------------------------- | ---------------------------------------------------------------- |
| Guard 顺序改错 | CAP/Risk 语义反转、Sign 在 JWT 前失败 | drift spec + 装配即真源；`AdmissionGuard` 只插一个固定槽位       |
| 上下文未创建   | 所有 guard 读不到 facts               | 启动自检 + middleware 注册测试；缺失时 40101 + error 日志        |
| 观察期日志量   | 日志膨胀                              | 只对 `would_deny` 打日志；指标聚合；采样                         |
| 默认拒绝误伤   | 合法端点 401                          | 豁免表 + 分阶段；先 warning 后 fail                              |
| 策略读失败     | 登录/刷新被拒                         | 最严默认 + 降级日志；CAP/Sign 按端点敏感度决定是否 fail-close    |
| 双份策略读取   | 性能下降                              | `AuthContext` memo；`AuthPolicyService` 只做一次解析；指标看 P99 |

### 8.3 性能预算

- 目标：认证/准入链 P99 不高于现状 + 5ms（不含业务 handler）。
- 手段：
  - `AuthContext` memo 角色快照/权限/策略，减少重复 Redis/PG 读；
  - `AdmissionGuard` 消费 JWT facts，不新增 Redis 读；
  - 策略 60s 进程缓存保留；
  - 决策日志异步/结构化，避免同步 JSON 大对象；
  - 不在 guard 里做 DB 全表查询；`getRoles` 的缓存策略沿用现状。

## 9. 需要所有者拍板的点

### 9.1 `AdmissionGuard` 是新增槽位，还是并入 `JwtAccessGuard`？

- **选项 A（推荐）**：JWT 之后新增 `AdmissionGuard`。职责清晰，可 observe，可独立测试；代价是黄金序列
  多一位，drift spec 与文档要同步。
- **选项 B**：把 clientType 路由判定塞进 `JwtAccessGuard.handleRequest`。零新槽位，但 guard 需要
  读 `ExecutionContext` 元数据（passport 的 `handleRequest` 有 context），职责混合，且 observe/回滚
  只能靠 JWT guard 内部开关。
- **建议**：A。顺序变化是一次性的、可测试的；职责混合是长期的。

### 9.2 默认拒绝的强度：CI 失败还是运行期拒绝？

- **选项 A（推荐）**：CI 失败（静态覆盖门禁）+ 运行期 fail-closed 双保险。新 handler 忘声明无法合并；
  运行期缺元数据返回 40105/40122，不返回 200。
- **选项 B**：只做运行期拒绝。开发体验差（上线才发现），但迁移快。
- **选项 C**：只做 CI warning。最平滑，但等于没有默认拒绝。
- **建议**：A；豁免表必须有 owner/reason/expiresAt，过期即红。

### 9.3 `Permission` / `Role` 是否从方法级迁入全局管线？

- **选项 A（推荐，P5）**：迁入全局。彻底消除「controller 装饰器自下而上」的顺序陷阱；所有请求走同一
  管线；默认拒绝更容易实现。代价是公开端点/仅登录端点需要显式类别，迁移面较大。
- **选项 B**：保留方法级，只加覆盖门禁。改动小，但顺序陷阱仍在；新增 guard 可能插错位置。
- **建议**：A，但放在 P5；先完成 clientType 收口，再动资源级授权。

### 9.4 `AuthPolicyService` 的边界：只做准入，还是也做资源授权？

- **选项 A（推荐）**：只做准入（entry/access/refresh + obligations），资源授权仍走
  `AuthorizationProvider`。两个 PDP 职责清晰，换 ABAC/OpenFGA 只换后者。
- **选项 B**：把权限/角色也并入 `AuthPolicyService`。看起来「一个决策点」，实际把 RBAC 与准入耦合，
  未来换引擎要改两处。
- **建议**：A。命名上如果担心与 `AuthClientPolicyService` 混淆，可改为 `AuthAdmissionService`。

### 9.5 错误码优先级：旧账号隔离体系 在 post-auth Risk/Cap 之前，是否接受？

- 现状：JWT 之后立即 post-auth Risk → Cap。插入 `AdmissionGuard` 后，跨 端不允许的请求会先拿到
  40121/40122，而不是 40111/40116/40114。
- **选项 A（推荐）**：接受。身份/端不一致是比风险挑战更根本的拒绝；也更省资源。
- **选项 B**：把 `AdmissionGuard` 放到 MFA 之后、Sign 之前。保留现有风险优先级，但跨端请求会先经历
  CAP/MFA，浪费资源且错误码更嘈杂。
- **建议**：A；在错误码目录里补一句「40121/40122 可能先于 40111/40114/40116 出现」，前端按码分支即可。

> **命名备注**：`@HasPermission` / `@HasRole` 已在大量 controller 中使用，重命名是纯 churn。
> 建议保留现有名字，在文档里映射到 `@RequirePermission` / `@RequireRole` 的概念名；如果团队坚持统一，
> 用 codemod 一次性改，不要长期双名。

## 10. 参考来源

### 10.1 Sa-Token

- 仓库：<https://github.com/dromara/Sa-Token>
- 登录认证：<https://sa-token.com/use/login-auth.html>
- 权限认证：<https://sa-token.com/use/jur-auth.html>
- 注解鉴权：<https://sa-token.com/use/at-check.html>
- 路由拦截：<https://sa-token.com/use/route-check.html>
- 多账号体系：<https://sa-token.com/up/many-account.html>
- 同端互斥：<https://sa-token.com/up/mutex-login.html>
- 账号封禁：<https://sa-token.com/up/disable.html>
- 踢人下线：<https://sa-token.com/use/kick.html>
- 会话模型：<https://sa-token.com/fun/session-model.html>
- 上下文：<https://sa-token.com/fun/sa-token-context.html>
- `SaTokenDao`：<https://sa-token.com/api/sa-token-dao.html>
- `SaStrategy`：<https://sa-token.com/api/sa-strategy.html>
- 源码 `StpLogic`：<https://github.com/dromara/Sa-Token/blob/dev/sa-token-core/src/main/java/cn/dev33/satoken/stp/StpLogic.java>
- 源码 `SaTokenContext`：<https://github.com/dromara/Sa-Token/blob/dev/sa-token-core/src/main/java/cn/dev33/satoken/context/SaTokenContext.java>
- 源码 `SaTokenDaoDefaultImpl`：<https://github.com/dromara/Sa-Token/blob/dev/sa-token-core/src/main/java/cn/dev33/satoken/dao/SaTokenDaoDefaultImpl.java>
- 源码 `SaAnnotationStrategy`：<https://github.com/dromara/Sa-Token/blob/dev/sa-token-core/src/main/java/cn/dev33/satoken/strategy/SaAnnotationStrategy.java>
- 源码 `SaInterceptor`：<https://github.com/dromara/Sa-Token/blob/dev/sa-token-starter/sa-token-spring-boot-webmvc-v3v4-common/src/main/java/cn/dev33/satoken/interceptor/SaInterceptor.java>

### 10.2 NestJS

- 请求生命周期：<https://docs.nestjs.com/faq/request-lifecycle>
- Guards：<https://docs.nestjs.com/guards>
- Authorization（`@nestjs/authorization` 的默认拒绝范式）：<https://docs.nestjs.com/security/authorization>
- Execution context：<https://docs.nestjs.com/fundamentals/execution-context>
- Interceptors：<https://docs.nestjs.com/interceptors>
- Injection scopes：<https://docs.nestjs.com/fundamentals/injection-scopes>

### 10.3 授权架构模式

- NIST CSRC Glossary · PEP：<https://csrc.nist.gov/glossary/term/pep>
- NIST CSRC Glossary · PDP：<https://csrc.nist.gov/glossary/term/PDP>
- NIST SP 800-162（ABAC 指南）：<https://csrc.nist.gov/pubs/sp/800/162/upd2/final>
- OPA 文档：<https://www.openpolicyagent.org/docs/latest/>
- OPA Philosophy：<https://www.openpolicyagent.org/docs/latest/philosophy/>
- Cedar Authorization：<https://docs.cedarpolicy.com/auth/authorization.html>
- OpenFGA Concepts：<https://openfga.dev/docs/concepts>

### 10.4 本仓

- Guard 顺序黄金序列：`apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`
- 权限覆盖门禁：`apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts`
- 授权端口：`apps/server/libs/guards/src/authorization/authorization.port.ts`
- 端上下文解析：`apps/server/libs/auth/src/modules/client/client-context.ts`
- AT 校验内核：`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`
- 端策略解析：`apps/server/libs/auth/src/modules/client/client-policy.service.ts`
- 权限/角色/数据权限文档：`apps/docs/src/zh-CN/content/backend/permissions/`
- 多端升级计划：`apps/docs/src/zh-CN/content/plans/auth-multi-client-upgrade-plan.md`
- Sa-Token 调研（前序）：[sa-token-auth-system-research.md](./sa-token-auth-system-research.md)
