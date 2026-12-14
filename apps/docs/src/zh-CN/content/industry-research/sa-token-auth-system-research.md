# Sa-Token 与多端认证权限体系调研（2026-12）

> **状态：调研 · 2026-12-10 定版（as-of 快照，不随代码维护）**
>
> **定位**：industry-research 栏目的专项调研——回答三个问题：Sa-Token 的认证/权限设计到底怎么做的、
> Walnut 现有内核与它差在哪、有没有比它更现代的选择。配套实施计划见
> [后端多端认证与权限系统升级计划](../plans/auth-multi-client-upgrade-plan.md)。
>
> **证据口径**：Sa-Token 源码为 tag `v1.46.0`（2026-08-19 发布；本次读的是 `dev` 分支
> 2026-12-07 的 HEAD `b29ce38`，版本常量仍为 1.46.0）。本仓结论来自 2026-12-10 逐文件阅读；
> 星数、版本、发布时间来自 Gitee/GitHub/npm 当日检索，复核时以链接为准。文中结论标注
> 【源码】【文档】【推断】，未标注的为综合判断。
>
> **读者**：评审权限升级方案、准备排期的仓库所有者与 agent。
>
> **一句话结论**：Sa-Token 是「轻量认证引擎」，不是 RBAC 权限系统；Walnut 现有内核在认证强度与
> 数据权限上已是它的超集，真正缺的是「端维度 + 权限抽象 + 撤销版本」。所以**借概念、不借框架**：
> 主线收口自研内核，策略引擎/IdP 走触发式引入。

## 0. 结论先行

1. **Sa-Token 核心没有任何数据库表**。登录态、Session、封禁、二级认证全部是 `SaTokenDao` 的
   key-value；官方仓库无 `.sql`、无 `CREATE TABLE`，默认实现是内存 Map，生产必须换 Redis。【源码】
2. **Sa-Token 不提供 RBAC**。用户/角色/菜单/权限表、角色继承、当前角色切换、数据权限都不在框架内；
   权限数据由业务实现 `StpInterface#getPermissionList / getRoleList` 提供，框架只做字符串匹配。
   官方 demo 的 `StpInterfaceImpl` 也是硬编码 `list.add("user-add")`。【源码】
3. **权限匹配是「授予侧通配符」**：`art.*` 能匹配 `art.add`，反过来不成立；`*` 是上帝权限。
   框架默认不缓存权限，官方建议业务侧按「账号 → 角色 → 权限」两级缓存。【源码】【文档】
4. **多端模型是三个正交维度**：`loginType`（账号体系）、`deviceType`（终端类型，自由字符串）、
   `deviceId`（设备标识）；没有内置的 web/app/miniapp 枚举，也没有自动客户端识别。【源码】
5. **Sa-Token 的强项是「状态化会话语义」**：注销/踢人/顶人/封禁/二级认证/同端互斥/最大登录数，
   而且用墓碑值（`-4` 被顶、`-5` 被踢）保留「为什么下线」的语义。【源码】
6. **它的弱项同样明确**：Session 整包 JSON 读写、无 CAS/事务，终端列表内嵌 Account-Session 成热 key；
   JWT Mixin 模式踢人/顶人能力残缺，Stateless 模式完全不可撤销；全局静态门面不适合 NestJS DI。【源码】【推断】
7. **本仓不是白纸**：OPAQUE、设备绑定、RSA+AES+HMAC 请求签名、CAP/风控、RT 密文落库与
   revoke-and-insert 轮换、六档数据权限 + PG RLS，这些 Sa-Token 都没有。全盘替换是负收益。
8. **真正的 P0 在「端维度」与「撤销一致性」**：没有 `clientType`/`aud`、非浏览器端没有 RT 通道、
   后台管理员与 C 端用户共用账号轴、角色撤销依赖 15 分钟 AT 快照。另有一个已复核的 MFA 绕过：
   `POST /auth/mfa/verify` 只声明 `{ trusted }` 就写 verified 缓存，不校验第二因子。
9. **横向对比没有单一替代品**：会话层 Sa-Token 仍是功能蓝本；授权模型 Casbin/OpenFGA/Cerbos 更现代；
   认证协议 Keycloak/Zitadel/Casdoor/Logto 更标准但更重，且小程序场景摩擦大。Walnut 的净收益最高项
   是「收口现有内核 + 抽象 PDP 接口」，不是换栈。
10. **最终路线**：A（自研 NestJS 权限内核，借鉴 Sa-Token 概念）为主线；B（Casbin/OpenFGA/Cerbos）
    与 C（Casdoor/Keycloak/Logto 等 IdP）只在明确触发条件下启动。先做 P0 止血，再做多端内核与授权抽象。

## 1. 调研问题与口径

### 1.1 三个问题

1. Sa-Token 的后端权限系统设计、架构、数据库表、接口是什么样？哪些值得借鉴？
2. Walnut 现有认证/权限体系与它相比，差距在哪？Sa-Token 是否已是最接近完美的设计？
3. 有没有比 Sa-Token 更好、更现代、更开源的设计？如果有，差在哪、什么时候该引入？

### 1.2 证据口径

- **Sa-Token 源码**：`dromara/sa-token`，临时 clone 只读，未执行任何构建/安装/测试；版本与行号
  引用以本次 clone 为准。
- **本仓**：`apps/server` 逐文件阅读，关键结论亲自复核（尤其 P0）。
- **横向对比**：GitHub API / Gitee API / npm registry 2026-12-10 检索；版本与星数是当日快照。
- **文档链接**：Sa-Token 官方域名已从 `sa-token.cc` 迁移到 `sa-token.com`（301），下文统一用新域名。

## 2. Sa-Token 拆解

### 2.1 版本与模块

| 模块               | 职责                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------ |
| `sa-token-core`    | 核心认证引擎，零 Spring 依赖；抽象、默认实现、配置、Session、DAO、上下文、策略、事件 |
| `sa-token-starter` | Servlet / Spring Boot 2/3/4 / WebFlux / Solon / JFinal / JBoot 等整合                |
| `sa-token-plugin`  | Redis、Redisson、JWT、SSO、OAuth2、API Key、签名、Dubbo、gRPC、AOP、JSON 序列化等    |
| `sa-token-demo`    | 示例合集；权限数据均为硬编码                                                         |
| `sa-token-doc-new` | VitePress 文档站                                                                     |

v1.46.0 值得注意的变更：随机串改用 CSPRNG（`SecureRandom`）、Redis `KEYS` 改 `SCAN`、
JSON 反序列化白名单、禁止 `loginId` 含冒号、`update` 使用 `SET ... XX KEEPTTL`。【源码】

### 2.2 核心架构

| 抽象                          | 职责                     | 关键点                                                                         |
| ----------------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| `StpLogic`                    | 单账号体系的全部核心逻辑 | 持有 `loginType`；所有 key 带 `tokenName + loginType`                          |
| `StpUtil`                     | 静态门面                 | 默认实例 `new StpLogic("login")`，方法体全部转发                               |
| `SaTokenDao`                  | 持久层端口               | String/Object/Session 读写 + `searchData`；无 CAS/事务                         |
| `SaSession`                   | 会话容器                 | Account / Token / Custom / Anon 四类；`set` 即整包写回                         |
| `SaTerminalInfo`              | 登录终端                 | token、deviceType、deviceId、extraData、createTime                             |
| `SaTokenContext` / `SaHolder` | 请求上下文适配           | Servlet/WebFlux/Solon/RPC 各有实现；`SaHolder` 静态取 Request/Response/Storage |
| `SaTokenConfig`               | 全局配置                 | 超时、并发、共享、token 风格、Cookie/Header/Body 读取等                        |
| `SaStrategy`                  | 可替换算法               | `createToken`、`createSession`、`hasElement`、`routeMatcher` 等                |
| `StpInterface`                | 权限/角色数据源          | `getPermissionList` / `getRoleList` / `isDisabled`；框架不缓存                 |
| `SaTokenEventCenter`          | 同步事件                 | 登录/注销/踢/顶/封禁/二级认证/Session 生命周期                                 |
| `SaTokenPlugin`               | 插件 SPI                 | `META-INF/satoken/...` 自动加载；插件可注册注解处理器                          |

设计范式：接口 + 默认实现、静态全局注册表（`SaManager`）、模板方法 + 策略、上下文适配器、
同步事件监听、Java SPI 插件。它刻意不依赖 Spring，因此 core 可以脱离容器运行——这也是它
无法直接复用到 NestJS 的根本原因。

### 2.3 登录、校验、注销、顶人

**登录链路**（`StpLogic.login`）：

```text
login(id, parameter)
  → createLoginSession
      → 校验 loginId（非空、非异常标记、默认不含冒号）
      → 决定 token（并发/共享/顶人策略）
      → 创建或续期 Account-Session
      → 把 SaTerminalInfo 写进 terminalList
      → 写 token → loginId 映射（TTL = timeout）
      → 可选写 last-active、Token-Session、登录事件、最大登录数清理
  → setTokenValue
      → Storage（本次请求）
      → 可选写 Cookie / 响应头
```

**请求校验**（`StpLogic.getLoginId`）：依次从 Storage、body、header、cookie 取 token；查
`token → loginId` 映射；再按墓碑值区分失效原因；最后做 active-timeout 检查与自动续签。

| 值   | 含义                     |
| ---- | ------------------------ |
| `-1` | 未读到有效 token         |
| `-2` | token 无效               |
| `-3` | token 已过期             |
| `-4` | 已被顶下线               |
| `-5` | 已被踢下线               |
| `-6` | 已冻结（active-timeout） |
| `-7` | 未按前缀提交             |

**关键语义**：注销删除映射；踢人把 value 写成 `-5`；顶人写成 `-4`，并保留 TTL。下一次请求
会抛出对应的 `NotLoginException`，客户端因此能区分「过期 / 被顶 / 被踢」。这是 Sa-Token
最值得借鉴的细节之一。

| 操作              | token 映射 | Token-Session | Account-Session 终端 | 下次请求                   |
| ----------------- | ---------- | ------------- | -------------------- | -------------------------- |
| `logout()`        | 删除       | 默认删除      | 移除该 terminal      | 未登录                     |
| `logout(loginId)` | 逐个删除   | 逐个删除      | 清空该账号终端       | 全部失效                   |
| `kickout`         | 改为 `-5`  | 默认删除      | 移除 terminal        | `-5`                       |
| `replaced`        | 改为 `-4`  | 默认删除      | 移除 terminal        | `-4`                       |
| `disable`         | 不删除     | 不变          | 不变                 | 仅显式 `checkDisable` 拦截 |
| `renewTimeout`    | 更新 TTL   | 更新 TTL      | `updateMinTimeout`   | 继续有效                   |

### 2.4 Token 形态与 JWT 三模式

内置风格：`uuid`（默认）、`simple-uuid`、`random-32/64/128`、`tik`。它们都是**有状态** token：
token 只是句柄，真正登录态在 `SaTokenDao` 的映射里。

| 能力           | JWT Simple   | JWT Mixin                | JWT Stateless |
| -------------- | ------------ | ------------------------ | ------------- |
| 登录数据       | Redis 映射   | JWT 内                   | JWT 内        |
| Session        | Redis        | Redis                    | 无            |
| 注销           | 服务端删映射 | 仅客户端清理             | 仅客户端清理  |
| 踢人/顶人      | 支持         | **不支持**（直接抛异常） | **不支持**    |
| active-timeout | 支持         | 支持                     | 不支持        |
| id 反查 token  | 支持         | 支持                     | 不支持        |
| 账号封禁       | 支持         | 支持                     | 不支持        |

结论：**「需要撤销」就不要用无状态 JWT**。Mixin 是半状态，踢人能力残缺；Stateless 适合短 TTL、
低风险场景，不适合后台管理。Walnut 现在是「短 AT + 服务端会话存在性校验 + RT 轮换」，
方向正确，不应回退。

### 2.5 多端模型

Sa-Token 没有内置「Web / App / 小程序 / 桌面」枚举。它给的是三个正交维度：

| 维度         | 含义                               | 谁决定                                  | 作用                               |
| ------------ | ---------------------------------- | --------------------------------------- | ---------------------------------- |
| `loginType`  | 账号体系 / 账号表                  | 开发者创建 `StpLogic` 时指定            | 隔离 key 前缀、Session、权限数据源 |
| `deviceType` | 终端类型（自由字符串，默认 `DEF`） | 登录时 `SaLoginParameter.setDeviceType` | 同端互斥、按端注销/踢人            |
| `deviceId`   | 设备唯一标识                       | 登录时 `setDeviceId`                    | 可信设备、按设备踢人、终端列表     |

同账号多端登录行为矩阵：

| `isConcurrent` | `isShare` | 其他              | 行为                                                                    |
| -------------- | --------- | ----------------- | ----------------------------------------------------------------------- |
| `true`         | `false`   | 默认              | 每次登录新建 token；多端/同端多 token 共存；超 `maxLoginCount` 清理最旧 |
| `true`         | `true`    | 默认              | 同 `loginId + deviceType` 复用旧 token；不同 deviceType 独立            |
| `false`        | 任意      | 默认              | 新登录把**同 deviceType** 的旧终端标记 `-4`                             |
| `false`        | 任意      | `ALL_DEVICE_TYPE` | 新登录把该账号所有设备标记 `-4`                                         |
| `false`        | 任意      | `NEW_DEVICE`      | 只要存在任意有效终端就拒绝本次登录                                      |

**对本仓的映射建议**：

- `loginType` 对应「账号域 / 权限域」（admin / app），不是客户端类型。
- `deviceType` 对应「客户端类型」（admin-web / admin-desktop / miniapp / mobile-app）。
- `deviceId` 对应现有服务端签发的设备 id。
- 同一张用户表、同一套角色权限 → 共用一个 realm；不同账号表/权限域才拆 realm。
- 不要把「客户端类型」当 `loginType`，否则同一账号跨端无法共享会话与权限缓存。

**已知坑**（不要照抄）：`JUST_CREATED` 是全局 Storage key，不带 `loginType`，同一请求内先登录
admin 再登录 user 会互相覆盖；同一浏览器域下不同端默认共用 `satoken` cookie 名，会互相覆盖；
`isShare` 复用没有分布式锁，高并发登录可能产生多余 token；`terminalList` 无上限且整包读写，
大账号会成为 Redis 热 key。【源码】【推断】

### 2.6 存储与 key 设计

| 用途            | key 模板                                              | Value                       | TTL            |
| --------------- | ----------------------------------------------------- | --------------------------- | -------------- |
| token → loginId | `{tokenName}:{loginType}:token:{token}`               | loginId，或 `-3/-4/-5` 墓碑 | `timeout`      |
| Account-Session | `{tokenName}:{loginType}:session:{loginId}`           | Session JSON                | `timeout`      |
| Token-Session   | `{tokenName}:{loginType}:token-session:{token}`       | Session JSON                | token 剩余 TTL |
| last-active     | `{tokenName}:{loginType}:last-active:{token}`         | 时间戳                      | `timeout`      |
| 服务封禁        | `{tokenName}:{loginType}:disable:{service}:{loginId}` | 等级                        | 封禁时长       |
| 二级认证        | `{tokenName}:{loginType}:safe:{service}:{token}`      | 标记                        | `safeTime`     |
| Custom-Session  | `{tokenName}:custom:session:{customId}`               | Session JSON                | 全局 timeout   |
| 临时 Token      | `{tokenName}:temp-token:{token}`                      | 业务值                      | 创建时指定     |
| Same-Token      | `{tokenName}:var:same-token`                          | 随机串                      | 配置值         |

**并发边界**：`SaTokenDao` 没有 CAS/版本号/事务；注销、踢人跨多个 key 无原子性；Account-Session
的终端列表是「读整包 → 改内存 → 整包写回」，并发登录可能丢更新。多实例必须共享 Redis；
在线用户列表应另建索引，不要依赖 `searchData` 的 `SCAN`。

### 2.7 权限模型、注解与拦截

**权限数据源**：`StpInterface` 只有三个方法——`getPermissionList`、`getRoleList`、
`isDisabled`。框架不缓存；官方建议业务侧缓存「账号 → 角色 → 权限」，避免直接缓存
「账号 → 权限」导致角色变更时大面积失效。

**匹配规则**：`hasElement` 先精确 `contains`，再对「用户拥有的权限」逐个做 glob 匹配。
方向很重要：用户有 `art.*`、要求 `art.add` → 通过；用户有 `art.add`、要求 `art.*` → 不通过。
`*` 是上帝权限。

**注解全表**（核心）：

| 注解                                       | 参数                                     | 行为                       |
| ------------------------------------------ | ---------------------------------------- | -------------------------- |
| `@SaCheckLogin`                            | `type`                                   | 校验登录                   |
| `@SaCheckRole`                             | `value[]`、`mode=AND/OR`、`type`         | 角色校验                   |
| `@SaCheckPermission`                       | `value[]`、`mode`、`orRole[]`、`type`    | 权限校验；失败后可回落角色 |
| `@SaCheckOr`                               | `login/role/permission/safe/disable/...` | 任一通过即通过             |
| `@SaCheckSafe`                             | `value="important"`、`type`              | 二级认证                   |
| `@SaCheckDisable`                          | `value={"login"}`、`level=1`、`type`     | 服务级封禁                 |
| `@SaIgnore`                                | 无                                       | 跳过注解 + 路由鉴权        |
| `@SaCheckHttpBasic` / `@SaCheckHttpDigest` | realm/account                            | HTTP Basic/Digest          |

插件注解：`@SaCheckSign`（API 签名）、`@SaCheckApiKey`（API Key + scope）、`@SaCheckEL`
（SpEL）、`@SaCheckAccessToken` / `@SaCheckClientToken` / `@SaCheckClientIdSecret`（OAuth2）。

**生效顺序**（Spring MVC `SaInterceptor`）：先注解鉴权，后路由鉴权；注解内部先类、后方法；
同元素多注解按处理器注册顺序执行；`@SaIgnore` 最优先，抛 `StopMatchException` 跳过两者。
多个普通注解之间是 AND，不是短路或。AOP 模式没有路由鉴权，且不能与拦截器同时使用。

**路由 DSL**：`SaRouter.match("/user/**").notMatch("/user/doLogin").check(r -> ...)`；
支持 path、HTTP method、boolean、lambda，可无限连缀。它没有「路由 → 权限」数据表，
权限码与接口的关系是编译期写在代码/注解里的。

**多账号**：`new StpLogic("admin")` / `new StpLogic("user")`，key 前缀隔离；注解用 `type` 指定。
同端多账号默认共用 cookie 名会覆盖，需要重写 `splicingKeyTokenName`。Sa-Token **没有当前角色
切换**，同端多角色只是 `getRoleList` 返回多个；Walnut 的 `roleMode + currentRoleId` 比它更完整。

### 2.8 数据库表：核心没有，插件也没有

| 项目           | 是否有表 | 结论                                                                                       |
| -------------- | -------- | ------------------------------------------------------------------------------------------ |
| Sa-Token 核心  | **否**   | 纯 `SaTokenDao` KV；默认内存，生产 Redis                                                   |
| OAuth2 插件    | **否**   | code/token/client-token 全走 `SaTokenDao`；client 由 `SaOAuth2DataLoader` 提供；官方无 DDL |
| SSO 插件       | **否**   | ticket 走 KV；client 列表在配置/Session；三种模式靠共享 Cookie/Redis/HTTP 校验             |
| 官方 demo RBAC | **否**   | `StpInterfaceImpl` 硬编码权限；`SysUser` 只是 `id/name/age` 玩具对象                       |

OAuth2 唯一在文档里出现的「表」是 openid 映射表，但只是字段建议（`client_id`、`user_id`、
`openid` 等），不是建表 SQL；当前版本也没有 PKCE、没有 `device_code`。【源码】【文档】

**这意味着**：想「照搬 Sa-Token 的表」是照搬不到的。如果 Walnut 将来做 OAuth2 Provider/SSO，
需要按自己的 PG 规范设计表（client/code/token/consent/openid、sso_client/ticket 等），而不是
找官方脚本。现阶段我们只是 OAuth **客户端**，不需要这些表。

### 2.9 优点与局限

**优点**：

1. 抽象干净：认证逻辑、存储、上下文、会话、配置边界清晰，core 不依赖 Spring。
2. Token 与 Session 解耦：换 token 形态不影响 Session 模型。
3. 多账号是一等公民：`loginType` 从 key 到注解全链路隔离。
4. 多端能力实用：`deviceType + deviceId + 终端列表` 覆盖同端互斥、按端踢人、在线设备。
5. 撤销语义完整：踢人/顶人用墓碑值保留原因；封禁、二级认证、临时 token 都是原语。
6. 双层 Session 实用：Account 跨端共享，Token 单端隔离。
7. 扩展点丰富：DAO、Listener、Strategy、Plugin SPI、StpInterface、AnnotationHandler。
8. 安全细节在进步：CSPRNG、JSON 白名单、SCAN、禁止 `loginId` 含冒号、KEEPTTL。

**局限**：

1. 无内置 RBAC 存储、无菜单、无数据权限、无角色继承、无当前角色切换。
2. 权限检查无缓存，业务不缓存就是每请求打库。
3. 通配符只有 glob，没有分段语义、没有 deny、没有 ABAC/策略表达式。
4. 路由权限写在代码里，改权限要发版。
5. Session 整包 JSON 读写，无 CAS/事务；终端列表内嵌，热 key 且无上限。
6. JWT Mixin 踢人/顶人残缺，Stateless 完全不可撤销。
7. 全局静态门面 + ThreadLocal，异步/线程池/SSE 需要额外桥接，不适合 NestJS DI。
8. 事件同步且仅进程内，多实例踢人/审计需要业务补 MQ/Redis Pub/Sub。
9. 不做 CSRF、密码编码、注册、限流、验证码、MFA 业务流程。
10. Java/Spring 生态绑定，NestJS 无法直接复用。

## 3. 本仓现状与差距

### 3.1 认证链路

| 能力          | 现状                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| 登录方式      | OPAQUE 口令（明文不出端）、OTP 邮箱/短信、Google FedCM、GitHub/Gitee OAuth、MFA（TOTP/WebAuthn/备用码）  |
| Access Token  | JWT HS256，`Authorization: Bearer`，TTL 900s；payload 含 `sid`、角色快照、MFA 状态                       |
| Refresh Token | JWT 本体不下发；PG `auth_refresh_token` 存 AES-GCM 密文；客户端只拿 `RT_JTI` 签名 HttpOnly cookie        |
| 会话          | Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>` 存 `SHA-256(sessionKey)`；每请求校验存在性               |
| 设备          | 服务端签发 `d1_` + 32 hex；签名 cookie + `sys_device` 档案；封禁/锁定/滑动续期                           |
| 签名          | 未登录 `HMAC(raw, aesKey)`；已登录 HKDF 派生密钥 + 时间戳窗口 + nonce + sign ticket                      |
| 续期          | `POST /auth/refresh`：revoke-and-insert 轮换 + 悲观锁 + 部分唯一索引，旧 jti 永久撤销                    |
| 注销          | 按 `(userId, deviceId)` 撤全部 RT + 清权限/会话/MFA 三键缓存；支持自助踢人、管理员踢人、安全策略全端登出 |

### 3.2 授权模型

- RBAC 实体：`sys_user`、`sys_role`、`sys_menu`（权限串挂在菜单行）、`sys_user_role`、
  `sys_role_menu`、`sys_role_dept`、`sys_dept`、`sys_employee`。**没有独立的 `sys_permission` 表。**
- 权限判定：`WalnutAdminGuardPermission` 读 `@HasPermission` 元数据，按 `userId + deviceId`
  从 Redis 取权限串，支持 AND/OR 精确匹配；root/visitor 有短路。
- 权限缓存：`AUTH:PERMISSIONS:<userId>:<deviceId>`，TTL 与 AT 对齐；角色/菜单/用户角色变更时失效。
- 数据权限：角色 `data_scope` 六档（ALL/CUSTOM/DEPT/DEPT_AND_CHILD/SELF/DEPT_OR_SELF），
  解析器产出描述符；应用层基类注入谓词，数据库层 PG RLS 用 GUC fail-closed 兜底。
- 守卫链：顺序以 `apps/server/apps/api/src/app/app.module.ts` 的 `APP_GUARD` 装配为真源，
  由 `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts` 逐位机械守。

### 3.3 多端现状

| 端            | 实际形态                              | 认证可行性           | 问题                                                                              |
| ------------- | ------------------------------------- | -------------------- | --------------------------------------------------------------------------------- |
| admin Web     | Vue SPA，同源 `/api`                  | 完整跑通             | 无 clientType；AT + sessionKey 存 localStorage                                    |
| Electron 桌面 | admin dist + loopback 静态服务 + 反代 | 复用浏览器语义，能用 | 不是原生客户端；服务端无法识别 desktop                                            |
| 微信小程序    | weapp-vite + wevu                     | **事实上不能登录**   | OPAQUE 需要标准 WebAssembly/WebCrypto；RT 是 HttpOnly cookie，小程序无 cookie jar |
| 手机 App      | 未实现                                | 可行但成本高         | 需原生 OPAQUE 或 OTP、需手动管理 RT、需设备证明/签名通道                          |

### 3.4 与 Sa-Token 概念映射

| Sa-Token                     | 本仓对应                                                        | 状态                                            |
| ---------------------------- | --------------------------------------------------------------- | ----------------------------------------------- |
| `StpLogic`（按账号体系隔离） | 无；单一 JWT Guard + 全局策略                                   | 缺失                                            |
| `StpUtil`（统一门面）        | `AuthService` / `AuthSharedService` / `AuthSignoutService` 分散 | 部分                                            |
| `SaSession`                  | `AuthSessionService` 的 Redis 会话                              | 部分（只有 hash/时间，无终端/属性）             |
| `SaTokenDao`                 | Redis 缓存 + PG RT 仓库两套                                     | 部分（无统一端口）                              |
| `StpInterface`               | `SysMenuSharedService` / `SysRoleSharedService`                 | 部分（有实现，无端口）                          |
| `SaTokenConfig`              | env + 常量                                                      | 部分（TTL/secret 可配，并发/共享/最大数不可配） |
| `@SaCheckLogin`              | 全局 JWT Guard 默认要求登录 + `@JwtFree`                        | 已有（反向模型）                                |
| `@SaCheckPermission`         | `@HasPermission` + `WalnutAdminGuardPermission`                 | 已有（无通配符）                                |
| `@SaCheckRole`               | `@HasRole` + `WalnutAdminGuardRole`                             | 已有                                            |
| `@SaIgnore`                  | `@JwtFree` / `@JwtOptional` + 多个 Free 标记                    | 部分（无统一 public 元数据）                    |
| kickout / replaced           | 踢人有；重复登录是拒绝（40109），无「新登录替换旧会话」         | 部分                                            |
| `isConcurrent` / `isShare`   | 每 `(user, device)` 一条未撤销 RT                               | 部分（无按端策略）                              |
| 二级认证                     | `@RequireSensitive`（40119）                                    | 部分（无一次性临时授权）                        |
| 多账号体系                   | 无                                                              | 缺失                                            |
| 权限通配符                   | 无，精确 `includes`                                             | 缺失                                            |
| 分布式会话                   | Redis 共享                                                      | 已有                                            |

### 3.5 差距排序（已复核）

#### P0（安全可利用或多端目标不可达）

| ID   | 差距                             | 影响                                                                                                      | 证据                                                                                                                                                                                                                                                              |
| ---- | -------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-1 | **MFA 第二因子可被「声明」绕过** | 只拿第一因子的攻击者可直接调用 `/auth/mfa/verify`，写 verified 缓存并换新 RT，跳过 TOTP/WebAuthn          | `apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts`、`apps/server/libs/auth/src/modules/mfa/mfa.service.ts`、`apps/server/libs/identity/src/user_mfa/shared/user_mfa.shared.service.ts`；`backend/modules/auth.md` 也把它描述为「设备可信声明」 |
| P0-2 | 无 `clientType` / `aud` 维度     | 无法表达 admin-web / desktop / miniapp / app 的 token 策略、权限集、会话策略与端级审计                    | `apps/server/libs/token/src/token.service.ts`、`apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts`                                                                                                                                         |
| P0-3 | 非浏览器端没有 RT 交付/刷新通道  | RT 只以 HttpOnly cookie 下发；小程序/原生 App 无 cookie jar，无法刷新                                     | `apps/server/libs/auth/src/modules/cookie/cookie.service.ts`、`apps/miniapp/AGENTS.md`（D23 阻断说明）                                                                                                                                                            |
| P0-4 | 账号域混用                       | 后台管理员与 OTP 自动注册的 C 端用户共用 `sys_user` 与同一套角色轴；数据权限按员工部门语义，对 C 端无意义 | `apps/server/libs/identity/src/user/entity/user.entity.ts`、`apps/server/db/seed/sys_role.json`、`apps/server/libs/identity/src/user/shared/user.shared.service.ts`（`createForAuthUser` 用 `functionalRole.defaultRole`）                                        |
| P0-5 | 权限/角色/封禁撤销依赖 AT 快照   | 角色移除、用户禁用后旧 AT 最长 15 分钟仍可用；root 短路读 AT 快照且 `roleNames[0]` 顺序不确定             | `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts`、`apps/server/libs/guards/src/guards/permission.guard.ts`、`apps/server/libs/guards/src/guards/roles.guard.ts`                                                                                     |

> P0-1 的复核结论：`verifyMfaStatus` 只调用 `getIsCurrentUserMfaVerified`（判断用户已启用的 MFA
> 类型数是否达到配置要求），不接收也不校验 TOTP/WebAuthn/备用码；DTO 只有 `trusted` 一个字段。
> 随后 `handlePostVerification` 写 `AUTH:MFA:VERIFIED` 并轮换 RT。这不是误读。

#### P1（架构/一致性会在升级中反噬）

1. **权限与菜单强耦合**：没有独立 permission/resource 表，新增纯 API 权限要造 `element` 菜单行。
2. **无授权覆盖门禁**：新增 controller 漏挂 `@HasPermission` 即对所有登录用户开放；已有
   `/auth/keys` 这类任意登录用户可取 vendor key 的例子，需业务确认是否预期。
3. **JWT 单对称密钥、无 `kid`**：密钥泄露只能全量下线，无法平滑轮换。
4. **AT 声明膨胀且是登录快照**：`roleIds/roleNames/currentRole/mfaSetup` 与实时 membership 双源。
5. **同设备重复登录 = 40109，不替换**：RT cookie 丢失会锁死 24h，只能等过期或管理员介入。
6. **RT 行无 `session_id`**：session 与 RT 只靠 RT JWT 内的 `sid` 弱关联，无法按 sid 管理/清理。
7. **服务层可绕过数据权限**：`findUserByUserId` 走 `system` 通道，受限管理员可越出部门天花板。
8. **无 per-client 安全档位**：签名/CAP/设备握手默认对所有端点开启，原生端接入成本极高。
9. **OTP 验证码链路未闭环**：验证码明文进日志、验码无频次限制、非原子消费、用户维度验证码
   删除只清 visitor、purpose/scene 未绑定、欢迎短信是 stub。详见 §3.7。
10. **Google OAuth 半成品**：`defaultClosed`、永远自动注册、未完成同邮箱复用/绑定；OPAQUE
    匿名注册/忘记密码仍有 TODO。详见 §3.7。
11. **CSRF 面**：prod `SameSite=None`、无 CSRF token，refresh/signout 可被跨站触发。
12. **AT + sessionKey 存 localStorage**：XSS 可同时拿到令牌与签名根密钥；小程序是明文 wx storage。
13. **MFA verified 缓存 TTL = RT TTL**：一次 MFA 管 24h，`trusted=false` 也写缓存。
14. **无绝对会话上限/最大设备数**：被盗 RT 可无限续期，设备数量无界。

#### P2（可维护性/DX/边缘）

`linkType` 字段未使用；`sid` 契约可选但实现必需；`switchRole` 不清权限缓存；RT 重放无 reuse
detection 指标；无 per-AT 吊销；审计日志无 clientType；`/auth/keys` 无权限点；OpenAPI 不表达
Free 元数据；小程序错误码本地枚举；OTP 自动注册默认角色；同设备登录失败留下孤儿 session。

### 3.6 评分卡

| 维度                 | 评级   | 依据                                                              |
| -------------------- | ------ | ----------------------------------------------------------------- |
| 认证强度（单端）     | A-     | OPAQUE、设备绑定、签名双因子、会话可撤销、RT 轮换                 |
| 会话/令牌生命周期    | A-     | AT 15min / RT 24h 滑动 / 会话键校验；缺绝对上限与 reuse detection |
| RBAC 完整性          | B+     | 菜单权限串完整；无独立 permission/resource，无通配符              |
| 数据权限             | A-     | 六档 + 谓词 + RLS；服务层直取存在绕过面                           |
| 多端扩展性           | D      | 无 client 维度；非浏览器 RT 通道缺失；账号域混用                  |
| 可维护性/DX          | B      | 守卫链强但难推理；Free 标记多；缺授权覆盖门禁                     |
| 与 Sa-Token 概念契合 | 约 60% | 注解/会话/踢人有对应；多账号、DAO/StpInterface 抽象、策略配置缺失 |

### 3.7 半成品与未闭环清单（2026-12-10 复核）

> 这些不是新需求，而是历史批次中止后留下的缺口。按「能否被利用 / 是否阻断多端」排序；
> 批次编号对应[实施计划](../plans/auth-multi-client-upgrade-plan.md)。

| 区域      | 未闭环项                           | 现状 / 证据                                                                                                | 影响                                   | 批次        |
| --------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------- |
| OTP       | 验证码明文进日志                   | `apps/server/libs/auth/src/modules/otp/otp.strategy.ts` 的 `validate` 直接 `logger.log(..., verifyCode)`   | 能读日志的人可在 TTL 内直接登录        | P0-7        |
| OTP       | 验码无频次限制/锁定                | 动态 throttle 只挂在 `POST /auth/otp/send`；verify 只做一次缓存比较                                        | 验证码可被暴力尝试                     | P0-7        |
| OTP       | 非原子消费                         | `verifyCode` 只读；删除在 `authWithOtp` 的 `finally`；`validateIdentity` 抛错时不会走到                    | 并发/失败可重放同一码                  | P0-7        |
| OTP       | 用户维度验证码不删                 | `removeVerifyCode(identifier)` 只删 visitor cache；绑定/敏感操作走 auth-user cache                         | 已用过的码在 TTL 内仍有效              | P0-7        |
| OTP       | purpose / scene 未绑定             | DTO 只有 `type/identifier/verifyCode`；auth-user 缓存键只有 userId + identifier                            | 为 A 用途发的码可被 B 用途消费         | P0-7        |
| OTP       | 发送先于注册校验                   | `sendOtp` 不检查 identifier 是否存在/是否允许注册；`validateIdentity` 在验码后才判                         | 关闭注册仍发码（短信成本/枚举面）      | P1-9        |
| OTP       | 欢迎短信是 stub                    | `apps/server/libs/sms/src/sms.processor.ts` 的 welcome job 只打印手机号                                    | OTP 新用户收不到欢迎短信               | P2-7        |
| OTP       | 自动注册进 admin 角色轴            | `createForAuthUser` 用 `functionalRole.defaultRole` + `roleMode: SWITCH`                                   | C 端用户拿到后台默认角色               | P1-1        |
| OPAQUE    | 匿名注册缺失                       | `register/start` 与 `register/finish` 是登录态「补挂/替换口令」，不是注册                                  | 新用户只能走 OTP/Google                | P1-9        |
| OPAQUE    | 忘记密码缺失                       | 只有登录态改密与管理员重置；`apps/server/libs/auth/src/modules/opaque/opaque.module.ts` 自记 TODO          | 忘记口令且无其他身份的用户无法自助恢复 | P1-9        |
| OPAQUE    | 契约缺 register 常量               | `packages/platform-any/contract/src/routes.ts` 只有 login/change-password 常量                             | 客户端只能硬编码，端点半隐身           | P2-7        |
| Google    | 永远自动注册                       | `apps/server/libs/auth/src/modules/google/google.service.ts` 的 TODO：未做同邮箱复用 + identity/oauth 绑定 | 启用后每次登录都可能新建用户           | P1-10       |
| Google    | 默认关闭                           | controller 用 `defaultClosed: true`                                                                        | 功能半交付；文档与端点存在但不可用     | P1-10       |
| MFA       | `/auth/mfa/verify` 可绕过          | 只校验已启用类型数，不校验证明                                                                             | 第一因子即可跳过第二因子               | P0-1        |
| MFA       | `trusted=false` 也写 verified      | `handlePostVerification` 无条件写缓存                                                                      | 设备信任语义失真                       | P0-1        |
| MFA       | TOTP unbind 语义未定               | `totp.service.ts` 注释「伪需求 不存在解绑 只存在禁用和重新绑定」                                           | 端点存在但产品语义不清                 | P2-7        |
| 权限      | `/auth/keys` 无权限点              | `apps/server/apps/api/src/modules/auth/auth.controller.ts` 的 TODO；任意登录用户可取 vendor key            | 越权取密钥                             | P0-3        |
| 权限      | 无覆盖门禁                         | 漏挂 `@HasPermission` 即默认开放                                                                           | 新增端点静默裸奔                       | P0-3        |
| 权限      | 菜单/权限强耦合                    | 无独立 permission 表；API 权限要造 element 菜单                                                            | 多端权限集难差异化                     | P2-1 / P2-5 |
| 会话      | RT 仅 cookie                       | 非浏览器端无刷新通道                                                                                       | 小程序/App 不可用                      | P0-3 / P1-4 |
| 会话      | 无 `session_id` / 绝对上限 / reuse | RT 行只有 jti/user/device/expired                                                                          | 无法按会话管理、RT 可无限续期          | P0-4 / P1-6 |
| 会话      | 40109 锁死                         | 同设备重复登录拒绝，不替换；cookie 丢失无法自助                                                            | 用户等 24h 或管理员介入                | P1-4        |
| 一致性    | 角色顺序 / root 快照               | `roleNames[0]` 依赖未定义顺序                                                                              | 短路不稳定                             | P0-5        |
| 一致性    | `switchRole` 不清权限缓存          | 只清 data-scope                                                                                            | 旧角色权限最多残留一个 AT TTL          | P2-3        |
| 用户/设备 | `linkType` 未使用                  | 实体/DTO 有字段，无写入/消费                                                                               | 设备无业务端类型                       | P2-1        |
| 用户/设备 | trusted 30 天硬编码                | `apps/server/libs/identity/src/user_device/repo/user_device.repo.service.ts` 的 TODO「extract to config」  | 策略不可配                             | P2-7        |
| 用户/设备 | `security-tab2` TODO 移除          | `apps/server/apps/api/src/modules/system/identity/user.me.controller.ts` 注释                              | 死端点/维护噪音                        | P2-7        |
| 客户端    | 小程序 OPAQUE/RT 阻断              | 标准 WebAssembly/WebCrypto 缺失；无 cookie jar                                                             | 小程序不能登录                         | P3-3        |
| 客户端    | 手机 App 未实现                    | 无端侧认证实现                                                                                             | 多端目标缺一端                         | P3-4        |
| 客户端    | 桌面复用 Web                       | loopback 反代 + 浏览器语义                                                                                 | 服务端无法识别 desktop                 | P1-2 / P3-2 |

**收口原则**：P0-7 与 P0-1 同批做（都是登录链安全）；OPAQUE/Google 在 D1/D2 拍板后做，
避免账号域模型未定时返工；其余在对应批次顺手清理，不单独开「重构批」。

## 4. 横向对比

### 4.1 候选全景（2026-12-10 检索口径）

| 候选        | 定位          | 协议            | 语言       | 最新版本           | 星数（GitHub，除注明） | 结论                                    |
| ----------- | ------------- | --------------- | ---------- | ------------------ | ---------------------- | --------------------------------------- |
| Sa-Token    | Java 认证框架 | Apache-2.0      | Java       | v1.46.0（2026-08） | 49.6K（Gitee）         | 会话语义蓝本，不可直接用                |
| Casbin      | 策略引擎      | Apache-2.0      | Go / TS    | v3.11.0（2026-08） | 20.5K                  | 可嵌入；无行级/列表过滤                 |
| OpenFGA     | ReBAC         | Apache-2.0      | Go         | v1.23.1（2026-12） | 6.3K                   | ReBAC 触发时首选                        |
| SpiceDB     | ReBAC         | Apache-2.0      | Go         | v1.57.1（2026-11） | 7.3K                   | 技术强但重；无 first-class 多租户       |
| Cerbos      | 策略引擎      | Apache-2.0      | Go         | v0.58.0（2026-11） | 4.7K                   | PlanResources 对行级最友好；仍是 0.x    |
| OPA         | 通用策略      | Apache-2.0      | Go         | v1.23.2（2026-12） | 12.6K                  | 表达力强；Node SDK 旧、运维重           |
| Keycloak    | 全栈 IdP      | Apache-2.0      | Java       | 26.8.2（2026-11）  | 38.3K                  | 对外 SSO 可选；Node adapter 2026-12 EOL |
| Zitadel     | 全栈 IdP      | AGPL-3.0        | Go         | v4.22.0（2026-12） | 15.8K                  | 现代但 AGPL；仅对外场景                 |
| Casdoor     | 全栈 IdP      | Apache-2.0      | Go         | v4.35.0（2026-12） | 15.1K                  | 国内/微信小程序最顺                     |
| Logto       | OIDC IdP      | MPL-2.0         | TypeScript | v1.47.0（2026-12） | 15.1K                  | 轻量、中文文档；小程序仍需自定义        |
| Better Auth | TS 认证框架   | MIT             | TypeScript | 1.7.30（2026-12）  | 31.1K                  | 现代 TS 参考；无官方 TypeORM adapter    |
| SuperTokens | 认证平台      | Apache-2.0 core | Java/Node  | v12.5.1（2026-11） | 15.4K                  | 官方 NestJS；替换现有会话收益低         |
| CASL        | ABAC 库       | MIT             | TypeScript | 7.1.4（2026-12）   | 7.1K                   | 前后端共享条件规则                      |
| Passport    | 认证中间件    | MIT             | JS         | 0.7.0（2023）      | 23.5K                  | 本体停更；`@nestjs/passport` 仍维护     |

生态变化（2026-12 检索）：Auth.js v5 长期 beta 且进入维护模式；Lucia 已废弃；Passport 本体
2024-08 后停更；Ory 自托管 release 停滞；oso 归档；Permify 被 FusionAuth 收购且 AGPL；
Zitadel 转 AGPL；Keycloak Node adapter 2026-12-08 EOL。选型先看「还在不在维护」。

### 4.2 决策矩阵

权重：授权表达力 20%、NestJS/TS 集成 20%、多端会话 15%、部署运维（反向）10%、国内生态 10%、
成熟度与近半年活跃 10%、许可风险 5%、与 Walnut 现状契合 10%。分数 1-5，是「作为组件」的
通用评价，不等于「Walnut 直接采用」的结论。

| 候选        | 授权 | Nest/TS | 多端 | 部署 | 国内 | 成熟 | 许可 | 契合 | 加权 |
| ----------- | ---- | ------- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| Better Auth | 4    | 4       | 4    | 5    | 3    | 5    | 4    | 3    | 4.00 |
| Casbin      | 4    | 5       | 1    | 5    | 4    | 5    | 5    | 3    | 3.90 |
| Casdoor     | 4    | 3       | 4    | 3    | 5    | 5    | 3    | 2    | 3.65 |
| CASL        | 3    | 5       | 1    | 5    | 3    | 4    | 5    | 4    | 3.60 |
| Logto       | 4    | 3       | 4    | 3    | 4    | 5    | 4    | 2    | 3.60 |
| OpenFGA     | 5    | 4       | 1    | 3    | 2    | 5    | 5    | 3    | 3.50 |
| SuperTokens | 3    | 5       | 5    | 2    | 2    | 4    | 3    | 2    | 3.50 |
| Cerbos      | 5    | 4       | 1    | 3    | 2    | 4    | 4    | 2    | 3.25 |
| Sa-Token    | 3    | 1       | 5    | 3    | 5    | 5    | 4    | 1    | 3.15 |
| Passport    | 1    | 5       | 2    | 5    | 3    | 2    | 3    | 5    | 3.15 |
| SpiceDB     | 5    | 3       | 1    | 2    | 2    | 5    | 4    | 2    | 3.05 |
| Keycloak    | 4    | 2       | 3    | 2    | 3    | 5    | 4    | 1    | 2.95 |
| Zitadel     | 3    | 2       | 3    | 3    | 2    | 5    | 3    | 1    | 2.70 |
| OPA         | 5    | 2       | 1    | 2    | 2    | 4    | 4    | 1    | 2.65 |

**Walnut 净收益**（独立于通用分）：Casbin 4（资源级条件增量）、CASL 4（前后端共享条件）、
Passport 4（已在用，保持）、OpenFGA 3（ReBAC 触发时）、Cerbos 3（行级过滤）、Casdoor 3、
Sa-Token 3（功能蓝本）、Better Auth 2、Logto 2、Keycloak 2、SuperTokens 2；其余当前场景
不匹配或已停滞/废弃。

### 4.3 三种架构路线

| 维度        | A：自研 NestJS 权限内核（借鉴 Sa-Token） | B：引入 Casbin/OpenFGA/Cerbos | C：引入 Keycloak/Zitadel/Casdoor/Logto |
| ----------- | ---------------------------------------- | ----------------------------- | -------------------------------------- |
| 新增组件    | 无                                       | sidecar/服务                  | IdP 服务 + DB                          |
| 迁移成本    | 低（增量）                               | 中                            | 高                                     |
| 时间量级    | 2-4 人周                                 | 2-8 人周                      | 6-12 人周                              |
| 对多端友好  | 高                                       | 不涉及                        | 低（小程序需自定义）                   |
| 主要风险    | 自研安全/RLS 漏配                        | 过度设计/双源真相             | 锁定/AGPL/迁移/运维                    |
| Walnut 判定 | **主线**                                 | 触发式                        | 触发式                                 |

**路线 A 的具体形态**：保留 OPAQUE、设备、签名、CAP/风控、RT 轮换、六档数据权限 + RLS；
把权限判定收口到 `AuthorizationService`（PDP 接口），当前 RBAC 作为默认 Provider；补齐
`realm/clientType`、`authzVersion`、per-client policy、绝对会话上限与 reuse detection。

**路线 B 的触发条件**：出现「资源分享/组织层级/多产品统一授权」且 `ListObjects` 能显著简化
查询 → OpenFGA；权限规则每月频繁变更、业务方要求自助配置、或合规要求「策略即代码 + 审计」
→ Casbin/Cerbos。Casbin 不能做行级/列表过滤；Cerbos 的 `PlanResources` 是外置引擎里最接近
行级过滤的，但仍不如 PG RLS 直接在数据库兜底。

**路线 C 的触发条件**：对外提供 OIDC/SAML/SCIM、企业客户 SSO、AD/LDAP、多租户 SaaS 独立用户
体系。若启动，国内场景优先 Casdoor（原生支持微信小程序）→ Keycloak（生态最大但重）→ Logto
（TS/轻量）→ Zitadel（AGPL 需评估）。注意：OPAQUE 哈希无法导出到 IdP，迁移需重置口令或自定义 SPI。

## 5. 选型结论

### 5.1 Sa-Token 是否最接近完美

**作为「功能蓝本 / 会话语义」：是。** 多端、同端互斥、踢人、二级认证、多账号、SSO、OAuth2、
网关鉴权，2026 年仍没有同类框架在「功能覆盖 + 中文文档 + 活跃度」上全面超过它。

**作为「Walnut 的架构答案」：不是。** 它是 Java 一站式框架、RBAC-only、无行级/ReBAC/策略即代码；
核心无表、权限数据完全外置；全局静态门面与 ThreadLocal 与 NestJS DI/显式导入冲突。Walnut 已经
在 NestJS 里做出了「Sa-Token 会话语义 + OPAQUE + 设备绑定 + 请求签名 + RT 轮换 + RLS」的超集。
真正要演进的是**授权决策层的可抽象性**，不是会话层换框架。

### 5.2 借鉴清单

1. **三维身份模型**：`realm`（≈ `loginType`，账号/权限域）× `clientType`（≈ `deviceType`，端）×
   `deviceId`（设备）。三者正交，进入登录入参、AT/RT claims、会话 key、权限解析、审计。
2. **`StpInterface` 式权限端口**：把 `SysMenuSharedService` / `SysRoleSharedService` 收敛为
   `AuthorizationProvider`（`getRoles` / `getPermissions` / `getDataScope`），Guard 只依赖接口。
3. **显式登录策略**：`allowConcurrent` / `shareToken` / `maxSessions` / `onNewLogin`
   （replace/reject/allow）/ `replaceScope` / `absoluteTtl`，按 realm × clientType 配置。
4. **kick / replaced / disable 词汇**：把「拒绝重复登录」「新登录替换旧会话」「管理员踢人」
   「账号封禁」拆成明确语义；本仓现在只有 reject + kick，没有 replace。
5. **墓碑值语义**：撤销后保留短期状态（`-4/-5` 的等价物），让客户端能区分「过期 / 被顶 / 被踢」。
6. **二级认证原语**：本仓有 `@RequireSensitive`，可补一次性 `stepUpToken`（短 TTL、单次消费、
   绑定操作），用于改密/支付/高危操作。
7. **授予侧通配符**：只允许用户拥有的权限带 `*`，注解/要求侧禁止 `*`；`*` 仅 root 使用。
8. **默认拒绝 + 覆盖门禁**：所有非 `@Public` handler 必须有权限元数据或登记豁免，启动/CI 扫描。
9. **权限缓存分层**：`role:<roleId>:permissions` + `user:<userId>:roles` + `authzVersion`，
   角色变更只清角色维度，用户维度用版本号失效。
10. **审计事件**：登录/注销/踢/顶/封禁/二级认证/API Key 都发领域事件，驱动审计、WebSocket、
    指标；不要只记录登录。

### 5.3 不借鉴清单

1. **不要引入 Sa-Token 框架本身**：Java-only，NestJS 无法复用；照搬等于重写。
2. **不要用 Spring AOP / 静态 `StpUtil` / ThreadLocal 上下文**：与 Nest DI、ADR 0020
   「禁止隐式全局」冲突；用 provider + AsyncLocalStorage。
3. **不要用 KV-only 会话模型替代现有 RBAC/RLS**：审计、数据权限、菜单管理都依赖 PG 表。
4. **不要用简单 role/permission 列表替代六档数据权限 + RLS**：会退化本仓最强能力。
5. **不要用 JWT Stateless/Mixin 替换现有 AT/RT**：会丢失踢人/顶人/封禁/会话审计。
6. **不要照搬 `@SaCheckOr` 的嵌套复杂度**：组合装饰器 + `orRole` 足够。
7. **不要为了「多端」强行多账号**：多端 ≠ 多账号体系；先区分「同一用户多设备」与「不同用户池」。
8. **不要照搬 Java SPI**：NestJS 用 provider token + 动态模块 + `ModuleRef`。

### 5.4 目标形态（AuthKernel）

```text
Client (admin-web / admin-desktop / miniapp / mobile-app)
  → Guard Chain（IP → Security → Device → Risk → CAP → JWT → Risk → CAP → MFA → Sign → Lock → Throttle）
  → AuthKernel
      ├─ RealmRegistry            // admin / app（未来 tenant）
      ├─ ClientPolicy             // 每 realm × clientType 的登录/会话/安全档位
      ├─ TokenService             // AT/RT 签发、claims 最小化、kid 轮换
      ├─ SessionStore (port)      // Redis；会话元数据/终端索引
      ├─ RefreshTokenStore (port) // PG；session_id 绑定、轮换、reuse detection
      ├─ KickoutService           // reject / replace / kick / disable
      └─ StepUpService            // 敏感操作二次认证 / 一次性临时授权
  → AuthorizationService (PDP)
      ├─ AuthorizationProvider    // roles / permissions / dataScope（默认 RBAC）
      ├─ PermissionMatcher        // 通配符 + AND/OR + orRole
      └─ RouteCoverage            // 默认拒绝 + 覆盖门禁
  → DataScope（仅 admin realm）→ PG RLS
  → Handler
```

保留现有：OPAQUE、设备签发/信任/封禁、RSA+AES+HMAC 签名、CAP/风险、六档数据权限 + RLS、
RT 密文落库与 revoke-and-insert、审计日志。

### 5.5 实施

批次、表结构、迁移路径与验收判据见
[后端多端认证与权限系统升级计划](../plans/auth-multi-client-upgrade-plan.md)。第一步不是接新端，
而是 **P0 止血**：修 MFA 绕过、补 `authzVersion`、加授权覆盖门禁、补 RT/session 一致性。

## 6. 参考来源

### 6.1 Sa-Token

- Gitee：<https://gitee.com/dromara/sa-token>
- GitHub：<https://github.com/dromara/sa-token>
- 文档：<https://sa-token.com>（`sa-token.cc` 301 跳转）
- 权限认证：<https://sa-token.com/use/jur-auth.html>
- 注解鉴权：<https://sa-token.com/use/at-check.html>
- 路由拦截：<https://sa-token.com/use/route-check.html>
- 多账号：<https://sa-token.com/up/many-account.html>
- 同端互斥：<https://sa-token.com/up/mutex-login.html>
- JWT 集成：<https://sa-token.com/plugin/jwt-extend.html>
- OAuth2：<https://sa-token.com/oauth2/readme.html>
- SSO：<https://sa-token.com/sso/readme.html>

### 6.2 横向对比

- Casbin：<https://github.com/apache/casbin> ｜ <https://casbin.org/zh/docs/overview>
- OpenFGA：<https://github.com/openfga/openfga> ｜ <https://openfga.dev/docs>
- SpiceDB：<https://github.com/authzed/spicedb> ｜ <https://authzed.com/docs>
- Cerbos：<https://github.com/cerbos/cerbos> ｜ <https://docs.cerbos.dev/>
- OPA：<https://github.com/open-policy-agent/opa> ｜ <https://www.openpolicyagent.org/docs/latest/>
- Keycloak：<https://github.com/keycloak/keycloak> ｜ <https://www.keycloak.org/docs/latest/server_admin/>
- Zitadel：<https://github.com/zitadel/zitadel> ｜ <https://zitadel.com/docs>
- Casdoor：<https://github.com/casdoor/casdoor> ｜ <https://casdoor.org/>
- Logto：<https://github.com/logto-io/logto> ｜ <https://docs.logto.io/>
- Better Auth：<https://github.com/better-auth/better-auth> ｜ <https://www.better-auth.com/docs>
- SuperTokens：<https://github.com/supertokens/supertokens-core> ｜ <https://supertokens.com/docs>
- CASL：<https://github.com/stalniy/casl> ｜ <https://casl.js.org/>
- Passport：<https://github.com/jaredhanson/passport> ｜ <https://www.passportjs.org/>

### 6.3 本仓

- 认证文档：[backend/modules/auth.md](../backend/modules/auth.md)
- 安全文档：[backend/modules/security.md](../backend/modules/security.md)
- 数据权限设计：[plans/data-scope-design.md](../plans/data-scope-design.md)
- 数据权限 ADR：[ADR 0027](../adr/0027-data-scope-row-level-six-tier-and-rls)
- 小程序登录调研：[miniapp-login-research.md](./miniapp-login-research.md)
- 实施计划：[plans/auth-multi-client-upgrade-plan.md](../plans/auth-multi-client-upgrade-plan.md)
