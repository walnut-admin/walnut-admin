---
docType: reference
owner: auth
stability: iterating
stabilityReason: 安全与 guard 链仍在演进，页内含轮次与日期注记，待收口后转稳定
---

# 安全与 guard 链

后端的准入控制由一组**全局 Nest Guard** 和若干**方法级 Guard** 组成。全局 Guard 在
`apps/server/apps/api/src/app/app.module.ts` 的 `APP_GUARD` 里按顺序装配，方法级 Guard
（权限、角色、敏感操作、functional、throttle）经装饰器挂在具体的 controller/handler 上，
在全局链之后执行。

本文写**当前实现**与部署前提。认证流程本身的端点与令牌语义见 [认证全链](./auth.md)；
守卫链在 `apps/server/AGENTS.md` 里有简表，本文是展开版。

> **最终收尾（当前事实；§2.3–§2.6 为过程记录，冲突时以本行与 [签名与加密体系](/content/shared/sign) 为准）**：
> server legacy 已删——v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey`；`X-Sign-Version` 只接受 `2` / `3`，缺失 / 未知 → 40112；**v2 是唯一回退**，没有任何 env 能恢复 v1。
> `SIGN_V3_MODE` 仍为 `off|observe|prefer|required`、默认 `off`；SignGuard 已拆为 v2 / v3 / v3-pre verifier；`X-Sign-Ticket` 一次性头保留。
> 响应签 v3（`resp-v3`）/ 错误壳 / 设备绑定 / Policy Center `auth.response-sign.runtime` 已落盘，默认 `off`；`@walnut/sign-sdk` 已拆 `/protocol` / `/request` / `/response`，原语与 `exportKey` 归 `@walnut/crypto-sdk`；`@walnut/device-identity-sdk` 已三端收编。
> **客户端错误码表现**：`@walnut/error-presentation` 已三端接入；40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/40115 落点、40606/40607 设备页；用户侧行为见 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/)（影像覆盖与未采项见 [影像归档](/content/errors/evidence#gaps)）。

## 1. 全局 guard 链全景

### 1.1 顺序与职责

```
IP -> Security -> Device -> Risk(前) -> CAP(前) -> JWT -> Realm -> Risk(后) -> CAP(后) -> MFA -> Sign -> Lock -> Throttler -> Authorization
```

| #   | Guard                           | 职责                                                                                                                                     | 主要失败码                                    | 跳过装饰器 / 开关                                                                                                        |
| --- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | `WalnutAdminGuardIP`            | 查 `realIp` 是否在永久（`APP:SETTING` 的 `app.global.ipBlackList`）或临时（Redis）黑名单                                                 | 40603                                         | `@WalnutAdminGuardIpFree()`（**当前 0 处调用**：批次 8 / B3 撤掉了全部 4 处豁免 —— IP 黑名单没有中间件兜底，豁免即缺口） |
| 2   | `WalnutAdminGuardSecurity`      | UA 存在性、恶意路径、bot、可疑请求、OS/浏览器白名单（第一方桌面 token 显式放行）                                                         | 40604 / 40610 / 40608 / 40609 / 40601 / 40602 | 无（仅 dev 的 `isPostman` 旁路）                                                                                         |
| 3   | `WalnutAdminGuardDevice`        | 校验签名 `DEVICE_ID` cookie；缓存/DB 查设备行；封禁与锁定判定；IP 漂移时更新设备 IP                                                      | 40605 / 40606 / 40607                         | `@WalnutAdminGuardDeviceFree()`                                                                                          |
| 4   | `WalnutAdminGuardRisk`（前）    | 采集 pre-auth 频率，评估 IP/设备/失败登录/位置/频率，写 `request.risk`                                                                   | 40666（当前不可达，见 P1-13）                 | 无                                                                                                                       |
| 5   | `WalnutAdminGuardCap`（前）     | 读 `request.risk.comprehensive.recommendation`；强制 `CAPJS_TOKEN` cookie 与缓存校验                                                     | 40111 / 40116 / 40117                         | `@WalnutAdminGuardCapFree()`                                                                                             |
| 6   | `JwtAccessGuard`                | `Authorization: Bearer <AT>`；`validate` 查 `AUTH:SESSIONS`                                                                              | 40101 / 40120 / 40121 / 40123                 | `@WalnutAdminGuardJwtFree()`；另有 `@WalnutAdminGuardJwtOptional()`                                                      |
| 7   | `WalnutAdminGuardRealm`         | realm / clientType 准入：非法声明 40099、入口白名单 / 策略停用 / default-deny 缺元数据 40122；`AUTH_ADMISSION_MODE` 决定 enforce 面      | 40099 / 40122                                 | `@RequireRealm` / `@RequireClientType` metadata；`AUTH_ADMISSION_MODE`                                                   |
| 8   | `WalnutAdminGuardRisk`（后）    | 合并 post-auth 的 user/userDevice 评估，重写 `request.risk`                                                                              | 40666（同前）                                 | 无                                                                                                                       |
| 9   | `WalnutAdminGuardCap`（后）     | 与 #5 同一实现；已有 userId 时把 critical factor 标记为用户-设备维度                                                                     | 40116 / 40117                                 | `@WalnutAdminGuardCapFree()`                                                                                             |
| 10  | `WalnutAdminGuardMFA`           | 已登录用户的 `mfaSetup` 强制与设备级 MFA 可信缓存                                                                                        | 40114 / 40115                                 | `@WalnutAdminGuardMFAFree()`                                                                                             |
| 11  | `WalnutAdminGuardSign`          | HMAC 签名验签（未登录单因子 / 已登录双因子）                                                                                             | 40112 / 40113                                 | `@WalnutAdminGuardSignFree()`                                                                                            |
| 12  | `WalnutAdminGuardLock`          | 用户-设备锁定状态（两个缓存键都缺失时回源 DB；P1-20 修复了旧实现把 miss 折叠成「未锁定」的洞）                                           | 40118                                         | `@WalnutAdminGuardLockFree()`                                                                                            |
| 13  | `WalnutAdminGuardThrottler`     | 全局限流（K5 从 tech.module 迁回组合根）；`@WalnutAdminDecoratorThrottle` 动态覆盖该端点的 limit / ttl / blockDuration                   | 42900                                         | 端点装饰器 `@WalnutAdminDecoratorThrottle`                                                                               |
| 14  | `WalnutAdminGuardAuthorization` | `@HasPermission` / `@HasRole` 的唯一全局执行点（K5），严格在 Throttler 之后；`@Public` 跳过；`@DynamicAuthorization` 跳过静态 PERMISSION | 40105 / 40106                                 | `@Public`、`@DynamicAuthorization`；无资源元数据直接放行（缺准入元数据由 RealmGuard 拒）                                 |

顺序的隐含约束（改装配顺序前必须逐条核对）：

- **CAP 依赖 Risk**：CAP 只在 `request.risk` 已被前置 Risk 写入时工作；Risk 未运行或评估
  异常时 CAP 直接放行。因此把 CAP 提到 Risk 前面等于关掉 CAP。
- **Sign 依赖 JWT**：已登录请求的双因子密钥需要 `req.user.userId/sid`；Sign 必须在 JWT 之后。
- **MFA 依赖 JWT**：`mfaSetup/mfaVerified` 来自 AT payload，JWT 之后才有 `req.user`。
- **Lock 依赖 JWT**：锁定判定按 `userId + deviceId`。
- **Risk 跑两次、CAP 跑两次**是为了「登录前按设备/IP 判、登录后叠加用户维度」；
  `app.module.ts` 里 Risk/CAP 各注册了两个 `APP_GUARD` provider（同一个类、两个实例），
  两轮共享 `request.risk`。
- **Realm 紧跟 JWT**：它读 JWT 解析出的身份 / 端点 metadata；必须排在 post-auth Risk / CAP 之前。
- **Authorization 严格在 Throttler 之后**（K5）：未授权请求同样消耗配额，40105 / 40106 不抢 429。
- **资源授权已全局化**：`@HasPermission` / `@HasRole` 不再由方法级 `@UseGuards` 执行，而是统一的
  `WalnutAdminGuardAuthorization`；仍走方法级装饰器的是敏感操作（`@UseGuards` / `@RequireSensitive`）、
  functional 与动态授权等（晚于全局链）。

Free 装饰器的实现都是 `SetMetadata(Symbol(...), true)`，Guard 用
`reflector.getAllAndOverride([handler, class])` 读取，**handler 优先于 controller 类**。
一个端点可以同时挂多个 Free（如 `security/sign/*` 五连 Free），但每个 Guard 只认自己的键。

`req.isPostman` 是开发态旁路：`UserAgentMiddleware` 只在 `isDev` 且 UA 含 `PostmanRuntime`
时置 true；Security / Device / CAP / Sign 四家会跳过。IP / Risk / MFA / Lock 不跳过。

**第一方桌面客户端**（`@walnut/desktop` Electron 壳）走显式白名单：UA 里带合法
`@walnut/desktop/<semver>` token（版本段按 semver 形状校验、token 以空白为边界）时，
Security guard 在 bot 检查之后直接放行，不再查 OS / 浏览器白名单 —— ua-parser-js 会把壳的
`Electron/<version>` 认成 `browser=Electron`，按解析结果永远过不了白名单。裸
`Electron/<version>`（没有该 token）**不开**：继续按浏览器白名单拒绝（40602），否则任何
第三方 Electron 应用都能过。多端选型与桌面端准入的决策背景见
[ADR 0039](../../adr/0039-multi-end-client-selection.md)。

### 1.2 权限与角色（方法级）

**权限守卫** `WalnutAdminGuardPermission`，经 `@WalnutAdminDecoratorHasPermission(permission,
mode = 'and')` 挂载（由全局 `Authorization` Guard 在 Throttler 之后调用）：

1. 没有权限元数据：fail-closed —— 记 error 并抛 40105（装配错误不能把端点向所有登录用户开放）。
2. 没有 `req.user`：40105。
3. **角色 / 权限快照来自 `AuthorizationProvider`**（默认 `RbacAuthorizationProvider`）：读实时
   membership 并派生有效角色集与权限串；**不读 AT payload 快照、不读 `AUTH:PERMISSIONS` 设备缓存**
   （P2-3 / K5 后该设备维度缓存已无读写方）。memo 不可用或读取失败一律 fail-closed 40105。
4. **root 短路**：`isWalnutAdminRootActor` —— COMBINE 下 `roleNames.includes('root')`，SWITCH 下
   `currentRoleName === 'root'`（不再依赖「首位角色」）。
5. **visitor 特例**：effective 集合恰好只有 visitor 且 `roleMode=switchable + currentRoleName=visitor`
   时生效：required 的每条必须在只读后缀白名单内（`isWalnutAdminVisitorReadOnlyPermission`，含
   `app:shared:ali:sts`），且仍须由 effective 权限集实际授予；数组按 `and` / `or`。
6. 其余用户走 `PermissionMatcher`：精确匹配 + 授予侧前缀通配（`system:user:*` / `art.*`）+ 数组
   默认 `and`（fail-closed）/ 显式 `or`；`*` 仅 root。
7. 细节与失效通道见 [授权](../permissions/authorization.md)；缓存键是 `AUTH:USER:AUTHZ:<userId>:<av>`
   等派生缓存，见 [权限与安全](../permissions/index.md) §5。

**角色守卫** `WalnutAdminGuardRole`（`@WalnutAdminDecoratorHasRole`）同样只依赖
`AuthorizationProvider` 的 effective 角色快照（memo 不可用 / 失败 fail-closed 40106），不再回退
AT payload 快照；root 短路与 visitor 拒绝同上。数组 `and` 模式仅在 COMBINE 下真正判定；
`switchable + and` 是误配组合 —— P3-32（2026-10-29）起直接抛 40106，不再只打日志静默放行。

**visitor 拒绝守卫** `WalnutAdminGuardVisitorDeny`（`@WalnutAdminDecoratorVisitorDeny`）：
effective 角色集合**恰好只有 visitor** → 40105（通过 `AuthorizationProvider` 取 effective 快照；
端口异常 fail-closed）；未登录放行（交 JWT 守卫）。全局 `Authorization` Guard 会在角色/权限之前按
同一判据复算它。当前挂在 `GET /system/menu/tree`（P2-20：菜单树含隐藏行与权限串，visitor 无
导航需求 —— 导航来自 `/auth/permissions`）与设备敏感读端点（P0-B）。

**敏感操作守卫** `WalnutAdminGuardSensitive`（`@WalnutAdminGuardRequireSensitive({ level,
type })`）与 `WalnutAdminGuardSensitiveTarget`（`@WalnutAdminGuardRequireSensitiveForTarget`）：
要求已登录；**Round7 P0（2026-12-20）起校验一次性 step-up ticket**（请求头 `X-Sign-Ticket`），
不再读写旧 `sensitive_op:<userId>:<deviceId>:<level>`（15 分钟设备级授权已下线，遗留键不放行）。
判定 / 挑战生成共用 `guards/sensitive-step-up.ts` 的 `assertSensitiveTicket`：

1. 绑定由**服务端请求事实**构造：`userId / deviceId / sid / realm / action`（`METHOD + route
   pattern`）/ `resourceHash`（route params + query 稳定序列化）/ `bodyHash`（请求体稳定 JSON 的
   SHA-256）；
2. 无票 / 票无效 / 过期 / 重放 / 绑定不符 → 签发 `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`
   （TTL 120s，绑定上述事实 + `level / operationType`）→ 40119，`meta` 带 `needsVerification /
   level / operationType / availableMethods / preferredMethod / challengeId / challengeExpiresAt /
   reason`；
3. `POST /security/sensitive/verify` 用 `challengeId` + 凭据校验 → `GETDEL` 原子消费 challenge →
   返回一次性 `{ ticket, expiresAt }`（TTL 45s，随机 256bit，Redis 只存 `sha256(ticket)`）；
4. 目标请求带 ticket 重放 → Lua 原子 `GET + DEL + 写 USED 墓碑`，再逐字段核对绑定 → 放行
   （**消费即焚**：handler 前已消费，业务失败需重新验证）。

验证方式策略在 `sensitive.config.ts` 的 `SECURITY_LEVEL_STRATEGIES`；`40119` / verify 的
细分错误语义、覆盖清单、审计与客户端重试语义见
[设备与请求安全 §5.5](../permissions/request-security.md#sensitive)。旧 OPAQUE reauth ticket
（`AUTH_REAUTH_TICKET`，300s，涉及 `POST /auth/opaque/user/reauth/*`）与 `MFA_ENROLL` ticket
仍用于改密 start / 首次绑定 MFA，属于独立再认证，与 step-up ticket 叠加（不互相替代）。

**functional 守卫**（`WalnutAdminGuardFunctional`，经
`@WalnutAdminDecoratorFunctionalGuard(KEY, detailKey?, options?)`）：读 `APP:SETTING`。
**迁移到 Policy Center 的安全敏感键**（`isWalnutAdminMigratedAppSettingKey`，含 `app.auth.*`、
`app.global.*`、`app.functional.role`）恒 **fail-closed**：先按 Policy Center registry schema 校验完整
形状（对象型键须字段齐全、类型与范围合法；仅历史 `app.auth.email` / `app.auth.phone` 的
`dailyLimit` 允许缺省），缓存缺键 / 坏 JSON / 部分对象（如只有 `{"authEnable":1}`）/ detailKey
缺失或未声明 / 开关值不为 `1` 一律 **50301**（2026-12-17 复审修复；不再依赖 `defaultClosed`）。
**通用前端功能键**（非迁移键）保留历史「缺省放行、显式关闭才拦」口径：键或 detail 缺失时放行，
值 `!= 1` 时 50301；`{ defaultClosed: true }` 仍可让通用键在缺省 / 坏 JSON 时 50301。当前仓库内
安全迁移键无需该选项即 fail-closed。

**throttle** 由全局 `WalnutAdminGuardThrottler`（链尾、Authorization 之前）执行；挂了
`@WalnutAdminDecoratorThrottle(...)` 的端点（CAP challenge/redeem、`system/device/initial`、
OTP send）会动态覆盖该端点的 limit / ttl。tracker 默认取 `realIp`；OTP 的 tracker 是
`identifier:ip`。动态覆盖同步覆盖 `blockDuration`；`OtpSettingService.sendLimit/sendTtl`
由此真实生效。超限响应是 **HTTP 200 + `body.code = 42900`**（P3-1 裁决），`Retry-After`
头给出剩余秒数。

### 1.3 数据权限（行级 scope）

功能权限（上一节）决定「能不能调这个接口」，**数据权限**决定「这个接口能看到/改到哪些行」。
方案与取舍见 `apps/docs/src/zh-CN/content/plans/data-scope-design.md` §4（应用层 scope + 基类收口 +
fail-closed 注册表；PG RLS 留作三期硬上限），部门维度的实施计划见
`apps/docs/src/zh-CN/content/plans/data-scope-phase2-3-plan.md` §1。

**执行链**：

```
JWT Guard（request.user）→ ALS 拦截器解析描述符 → handler → 基类仓库注入谓词
```

- `apps/server/libs/guards/src/interceptors/request/als.interceptor.ts` 在请求进入 handler 前
  调 `DataScopeService.resolveForUser()`，把 `userId` 与描述符种进 ALS；
- `apps/server/libs/repository/src/pg-base.repository.ts` 的 `list`（在 `customize` 之后）、
  `readById`、`updateByField`、`deleteSoft*` 统一 `andWhere` / scoped where 注入，
  越权读/改/删一律 **40401**（不泄露行存在性）；
- `create` 对注册实体自动回填 owner（如 `app_demo.created_by`）；注册项显式开启
  `fillDeptOnCreate` 时**同时回填行级部门归属**（`app_demo.dept_id` 取创建者的
  `sys_employee.dept_id`，无职工行 → NULL）。归属列不接受 DTO 赋值，update 也会剔除。

**六档与多角色**（`sys_role.data_scope`，smallint；二期批 1 起）：

| 值  | 模式           | 行级谓词                                                            |
| --- | -------------- | ------------------------------------------------------------------- |
| 1   | ALL            | 不注入（root 恒 ALL）                                               |
| 2   | CUSTOM         | `dept 列 IN (sys_role_dept 部门清单)`（不递归子树；空清单默认拒绝） |
| 3   | DEPT           | `dept 列 IN (user.dept_id)`（dept 为 NULL → 默认拒绝）              |
| 4   | DEPT_AND_CHILD | `dept 列 IN (user.dept_id 的递归子树，含自身)`                      |
| 5   | SELF           | `owner 列 = 当前用户`                                               |
| 6   | DEPT_OR_SELF   | `owner 列 = 当前用户 OR dept 列 IN (子树)`                          |

部门子树由 `dept.basic.repository.findSubtreeById` 的递归 CTE（`CYCLE` 环保护）展开；
注册表实体的 `deptColumn` 缺失时，2/3/4 档位默认拒绝（6 档位退化为仅 SELF，不泄露）。
一期 → 二期的数值重映射（旧 2 SELF → 新 5、旧 3 CUSTOM → 新 2）在
`migrations/1793340000000-DataScopePhase2Dept.ts`；**CUSTOM 的「角色成员」语义已废除**，
部门清单由 `sys_role_dept` 承载（角色 create/update 的 `deptIds` 整组替换，read 回显）。

**行级部门归属（`app_demo` 示范）**：批 2 给 `app_demo` 加了 `dept_id uuid NULL`
（FK → `sys_dept` RESTRICT + `idx_demo_dept` partial index）。部门系档位按该列过滤；
NULL 行是「无部门归属」—— 只有 ALL 档位可见，SELF 仍可按 owner 看到自己创建的行，
DEPT / DEPT_AND_CHILD / CUSTOM 不会包含它。admin 的角色表单把 CUSTOM 的部门清单
做成部门树多选（`sys_role_dept`），用户表单把 `sys_user.dept_id` 做成部门树单选；
两处数据源都是 `GET /system/dept/tree`。

多角色按 **effective roleMode**（`SharedScopeResolverService`，与权限计算同口径）：
COMBINE 取各角色部门集合的并集、任一 SELF 时结果保留本人腿（DEPT_OR_SELF）；SWITCH
只看 currentRole；无启用角色 / 非法档位默认拒绝（恒假谓词）。`root` 契约角色恒 ALL；
`visitor` 固定 SELF —— permission.guard 对 visitor 放行所有 `:list` / `:read`，不能让它
落到默认 ALL 读全量业务表。

**注册表与 fail-closed**（`common/repository/data-scope.ts`）：

- 注册 = 强制过滤（`sys_user`、`sys_log_operate`、`sys_log_auth`、
  `app_monitor_user`、`sys_deleted`、`app_demo`、`sys_employee`）；
- 未注册 = 显式豁免，豁免清单逐条写理由（全局共享表、登录/安全面系统表、组织维度表、
  junction）；
- **fail-closed**：已注册实体在 ALS 里没有描述符时直接抛 403，绝不当 ALL。非 HTTP
  通道（cron / 脚本 / 测试）必须显式 `ALSRequestService.runAsSystem()` 进入系统通道；
- 机械守卫：注册表完整性单测（每张实体表必须注册或豁免）+ ESLint
  `no-restricted-syntax`（已注册实体的 `.getRepository()` 直连必须显式豁免并写理由）。

**端到端矩阵**：`apps/server/apps/api/test/api/system/data-scope/data-scope-matrix.api-spec.ts` 用
`app_demo` 作为靶表覆盖 M1-M10 —— 六档可见集合、越权 read/update 404、create 双回填、
多角色并集、visitor 仅本人、无角色登录被拒（空 roles_list 在 opaque 通道统一翻译为
40103）、角色改档位 / 换清单 / 清空清单后下一请求立即生效。

**缓存与失效**：`AUTH:DATA_SCOPE:<userId>`（不带 deviceId，TTL 与访问令牌同寿命）。
失效点：角色 dataScope/status 修改（按角色成员反查）、`sys_role_dept` 部门清单变更
（该角色成员）、部门移动（旧/新祖先链 + 被移动子树）、部门删除（删除前取的子树）、
用户角色整组替换 / 部门变更 / 删除 / 恢复 / 切换当前角色 / 角色模式（都只影响本人 ——
CUSTOM 改为部门清单后，角色成员变化不再影响同角色其他成员）。角色删除端点当前不存在；
新增删除通道时必须先按 roleId 反查成员再失效。

## 2. 签名体系

> **2026-12-20 Round7 已落地（收口 main `b6c56772`）**：**Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 **UA** / `ticketId`；
> wire body SHA-256；`kid=e<epoch>` 12h；past 120s / future 60s → 40113；nonce `:V2:<kid>:` TTL 240s；Round7 时点默认 `dual` + 高敏清单（Round8 起 `required`）；四端全量 + 匿名单因子）、
> **一次性 step-up ticket**（`X-Sign-Ticket`；旧 15 分钟 `sensitive_op:*` 下线）、**响应签名 `X-Response-Sign`**（白名单成功 JSON + 客户端 fail-closed）、
> **R2-B 旧钥 proof / reset**、**旧签名退役**（`MiniAppSignService` / `NativeSignService` / `SIGN_MINIAPP*` / `/security/sign/miniapp/key` → 40400 全删）均已实施。
> `exportKey` 仍为**客户端加密根**（`48e50c47` 等；服务端不签发 `sessionDataKey` / `sessionExportKey`；`sessionKey` 仍为签名根、v2 不消费 `exportKey`）。
> 实现摘要见 [Round7 实现摘要](/content/shared/sign)；口径见[设备与请求安全 §5.4](../permissions/request-security.md#signing) 与 [ADR 0054（Accepted）](../../adr/0054-request-signing-hardening-v2-and-device-proof.md)。
> **2026-12-20 Round8 收尾**：**默认 `SIGN_V2_MODE=required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试开关）、**SEC-5**（nonce 验签通过后才记录；`POST /security/sign/challenge` 20 次 / 60s / IP → 42900）、**OTP-only 改密 reauth ticket 等价 proof**（仅 `change-password/finish`，且仅账号无可用 step-up 方式时）、**sign / 响应签名指标**；见 §2.5 与 [Round7 实现摘要 §13](/content/shared/sign)。
>
> **2026-12-20 最终收尾**：每会话 P-256 v3（`sk1-`）、pre-auth B2（admin/desktop 未登录 `pk1-` / `v3-pre`）已落盘，`SIGN_V3_MODE` 默认 `off`、v2 仍是生产默认；review 7 项已修并验证（跨层）。**收尾变更**：server legacy 已删（v1 / `SIGN_V2_MODE` 双读 / 旧 `SIGN_TICKET` cookie / 旧头 / `deriveApiSignKey`）；`X-Sign-Version` 缺失 / 未知 → 40112；v2 是唯一回退；响应签 v3 / 错误壳 / 设备绑定已落盘（默认 `off`）；`@walnut/sign-sdk` 拆 `/protocol` `/request` `/response`、原语归 `crypto-sdk`；`@walnut/device-identity-sdk` 已三端收编；SignGuard 已拆分。仍**未做**：非对称响应签 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限 / 设备 key 绑定 / 设备证明。过程细节见 §2.6 与 [V3 / pre-auth 验证快照](../../reports/round12-v3-validation.md)。

### 2.1 签名原文

> **v1（已删除）**：`sign-v1.verifier.ts` 已随 server legacy 删除，其 `buildSignRaw` 按固定顺序拼接；
> `@walnut/utils/sign-raw` 的 v1 `buildSignRaw` / `SignRawParts` 也已删除。**现行唯一规则是 v2 canonical**
> （见 §2.4 与 [签名与加密体系](../../shared/sign.md)）。下方只保留 v1 的拼接规则说明（P2-5 扁平碰撞的
> 来由），不再有生产实现。

```
METHOD|PATH(去 /{prefix}/v{version})|扁平静态body排序串|timestamp=<ms>|nonce=<32hex>|ua=<User-Agent>
```

- `METHOD` 大写。
- 路径取 `req.url`（**含 query 串**），只去掉 `/{prefix}/v{version}` 前缀；去掉后为空串时用 `/`。
- body 用 `objectToPaths` 扁平化，键排序后拼 `k=v&k=v`；空 body 为空串。**P2-5 扁平碰撞**（`a.b` vs 嵌套、
  `a[0]` vs 数组等）是 v1 的已记录项；**v2 改用 wire body 字节 SHA-256 已修**（见 §2.4）。
- `timestamp` 是毫秒；`ua` 是原始 `User-Agent` 头，不做归一化。native 通道固定 UA 为 `walnut-miniapp`（不是网络 UA）；
  **v2 保留 UA** 作为第 10 字段（Round7 拍板；与早期计划「去 UA」相反）。

### 2.2 单因子 / 双因子

| 场景                                          | 密钥                                                                                                                   | 公式                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 浏览器未登录（`req.user` 为空）               | 设备握手得到的 `aesKey`（base64url 字符串的 UTF-8 字节）                                                               | `HMAC-SHA256(raw, aesKey)`                                                                                              |
| 浏览器已登录                                  | `HKDF-SHA256(ikm = SHA256(sessionKey), salt = aesKey, info = hkdfInfo, len = 32)`                                      | `HMAC-SHA256(raw, derivedKey)`                                                                                          |
| native（miniapp / mobile-app，Round6 已统一） | 登录后设备 RSA + PoP + `/aes-key` 得 `aesKey`；`HKDF-SHA256(ikm = SHA256(sessionKey), salt = aesKey, info = hkdfInfo)` | `HMAC-SHA256(raw, derivedKey)`；`X-Sign` 裸 64 hex；UA 固定 `walnut-miniapp`；`x-device-id` 与 AT 绑定；跳过 signTicket |

- `hkdfInfo` 是代码 / 契约不变量 `WalnutAdminConstCryptoHKDFInfo`（`API_SIGN: 'walnut-admin-api-sign-v1'`，
  位于 `apps/server/libs/const/src/app/setting.ts`），**不再从 `APP:SETTING` / `app_setting` 读取**
  （Policy Center 目录只读投影为 invariant；不可通过 DB / env / 管理端放宽）；握手第二步的响应
  会把它一起返回，客户端据此派生。
- 服务端只存 `SHA256(sessionKey)`（`AUTH:SESSIONS` 的 `authSessionKeyHash`），HKDF 直接以
  该 hash 作为 ikm（等价于 `SHA256(sessionKey)` 再派生）；客户端持有原始 sessionKey。
- 已登录请求的双因子派生失败**不再降级单因子**（P0-2 修复）：直接 40112。未登录请求仍走
  单因子，登录/握手端点因此可用。
- **`sessionKey` vs `exportKey`**：`sessionKey` 是签名根（仅登录响应返回；Redis 存 hash）；`exportKey` 是**客户端加密根**（所有认证方式在客户端获得：OPAQUE 用 `finishOpaqueLogin().exportKey`，其他登录本地 CSPRNG 生成；服务端不签发 / 不返回；旧 `sessionDataKey` / `sessionExportKey` 已移除；**不参与签名派生**，也不属于本页签名链）。v2 不消费 `exportKey`。详见 [Auth 路线图 §2.9](../../roadmap/auth.md)。
- **R2 PoP（Round6）**：`POST /security/sign/challenge` 发 120s 一次性 RSA-OAEP 挑战（绑定 deviceId + 公钥指纹 + force）；
  `POST /security/sign/initial` 的首次登记与 `force` 覆盖都要回传解出的 nonce；`challenge` / `initial` / `aes-key` 为 `@Public({ auth: 'optional' })` + 四端开放：
  admin/desktop 的 deviceId 只认签名 `DEVICE_ID` cookie；native 必须带**有效 AT + `x-device-id` 且与会话绑定**（匿名 / 错配拒绝，不回落 cookie）。
  PoP-A 不防 admin 侧持签名 cookie + 自有 keypair 的覆盖（B 类未做）。**旧 native `signKey` 已删除**：`v1.<kid>.<hmac>` / `X-Sign-Key-Id` / `X-Sign-Mode` 一律 40112；`/sign/miniapp/key` Round7 起已无路由（404）。

### 2.3 历史 v1 口径：nonce、时间窗与 Sign Ticket（v2 见 §2.4）

> 以下为 Round7 之前的 **v1** 口径（历史记录）；v1 / `SIGN_TICKET` 旧 cookie 已在最终收尾删除，当前口径见 §2.7 与 [签名与加密体系](/content/shared/sign)。

- `X-Timestamp` 与服务端时间差超过 **5 分钟**（300000 ms）→ 40112（四端统一 browser 语义；旧 native 40113 不再用于时间戳）。
- `X-Nonce` 必须是 **32 位十六进制**，否则 40112（格式校验先于签名比对）。
- nonce 记 `SECURITY:SIGN:NONCE:<nonce>`，TTL **660 秒**（`SIGN_NONCE_TTL_SECONDS = 11 * 60`；P2-6 修复：
  覆盖「未来时间戳 + nonce 窗口」）；重复 → 40112。
  P2-11 修复后（2026-10-29）：写入是单命令 `SET NX EX`（`AppTechCacheService.setIfAbsent`），
  写入失败即视为重复 —— 并发同 nonce 只有一路通过，不再有 GET 后 SET 的窄窗口。
- 写入时机：**Round8 SEC-5 起**，v1 / v2 均在**签名比对通过之后**才原子 `SET NX EX` 记录 nonce（`sign-v1.verifier.ts` / `sign-v2.verifier.ts`）；无效签名 / 越窗 / 错 kid / 错票 / 缺材料等失败路径不写 nonce；并发同 nonce + 有效签名仍只有一路成功（后到 40112）、重放仍 40112。Round7 及以前「先记后验」的 P3-1 口径已作废。
- `SIGN_TICKET`（**设备级长期 cookie，不是一次性票据**；**native 完全跳过**，不读不写不 Set-Cookie）：
  - 缓存 `SECURITY:SIGN:TICKET:<deviceId>` 存在且 cookie 存在但不相等 → 40112；
  - 缓存存在、cookie 缺失 → 接受并重发同一 ticket（自动补 cookie）；
  - 缓存缺失 → 用分布式锁（`APP:MURLOCK:SIGN:<deviceId>`）生成 16 字节 base64url 新票，
    写缓存与 cookie；因此**首次请求不需要预置 ticket**。
  - 缓存与 cookie 的有效期都是 AT 有效期；每次校验成功都会重写缓存并重发 cookie。
- 设备 AES 密钥缺失（缓存过期/未握手）→ **40113**；其余签名类失败统一 **40112**。
  签名比对用 `timingSafeEqual`，长度不等直接 false。
- **以上为 Round7 前规划（已落地，见 §2.4）**：v2 用 `X-Sign-Version` + `X-Sign: v2.<kid>.<hmac>` 显式分派；高风险操作新增一次性 `X-Sign-Ticket`（30–60s、`GETDEL`、绑定
  `userId/sid/deviceId/kid/action/method/path/resourceHash/bodyHash`，替代敏感 15 分钟重放）；`SIGN_TICKET` 在 v1 保留、v2 不依赖，v1 归零后 sunset。
  **→ 上述规划已在 Round7 落地，最终实现口径见 §2.4**（v2 无 `/security/sign/ticket`，ticket 由 `/security/sensitive/verify` 签发）。

### 2.4 Round7 已实现：Sign v2 / 一次性 step-up ticket / 响应签名 / R2-B

- **v2 请求**：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac64hex>` + `X-Timestamp` + `X-Nonce` + 可选 `X-Sign-Ticket`；canonical 首行 `v2` +
  10 个长度前缀字段 `METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, ticketId, ua`（`buildSignV2Raw` 与 SDK 同源）。
  body hash 取 **`req.rawBody`**（`NestFactory` `rawBody: true`）实际字节，不重新 `JSON.stringify`；不能拿到 rawBody 却声明有 body → 40112。
  时间窗 past 120s / future 60s → **40113**；nonce `SECURITY:SIGN:NONCE:V2:<kid>:<nonce>` **240s**；`kid` 白名单 `{epoch(now), epoch(now)-1, epoch(timestamp)}`。
  双因子 `HKDF(SHA256(sessionKey), aesKey, "walnut-reqsign-v2:req:<epoch>")`；匿名 `HKDF(SHA256(aesKey), aesKey, "walnut-reqsign-v2:anon:req:<epoch>")`；
  成功后挂 `req.walnutSignV2`（`version/kid/epoch/factor/ticketId/aesKey/sessionKeyHash/nonce`）。
  `SIGN_V2_MODE=off|observe|dual|required`（Round7 默认 `dual`；**Round8 起默认 `required`**，v1 已签名端点 → 40112；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试开关）+ `SIGN_V2_REQUIRED_PATHS`（仅 `dual` 生效；默认高敏清单）+ `SIGN_V2_SHADOW_SAMPLE_RATE`（默认 0）；`off/observe` 回滚，v2 失败不回落 v1。**SEC-1**：默认高敏清单 4 条为真实参数路由（`/system/user/device/force-quit/*`、`/system/user/device/lock/*`、`/system/user/mfa/webauthn/unbind/*`、`/system/user/lock/reset/*`；`totp/unbind` 精确）；`isSignV2RequiredPath` 大小写 / 尾斜杠 / query 归一（Express 同口径）；`normalizeResponseSignPath` 同步小写 + 尾斜杠。**Round7：默认 `dual` + 高敏清单；Round8：默认 `required`，v1 仅在显式回滚模式可达；v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修）**。
- **一次性 step-up ticket**：40119 带 `challengeId`（`sc_…`，120s）/ `challengeExpiresAt` / `reason`；`POST /security/sensitive/verify` 校验后 `GETDEL` challenge 并签发
  `st_<exp>_<43 base64url>`（45s）；目标请求带 `X-Sign-Ticket` 重放一次；`Sensitive` / `SensitiveForTarget` 守卫 Lua 原子 `GET→DEL→SET USED`（300s 墓碑）+ 全字段绑定核对 + 消费即焚。
  **旧 15 分钟 `sensitive_op:*` 不再读写、不放行**（`GET /security/sensitive/check` 恒 `needsVerification: true`）。详见 [设备与请求安全 §5.5](../permissions/request-security.md#sensitive)。
- **响应签名**：`X-Response-Sign: v2.<kid>.<hmac>`；raw `resp-v2\n<len>:requestNonce\n<len>:status\n<len>:bodySha256Hex\n`；`kResp = HKDF(…, "walnut-reqsign-v2:resp:<epoch>")`；
  只签 **v2 dual-factor 成功 JSON** 命中共享 `RESPONSE_SIGN_WHITELIST` 的响应；`Cache-Control: no-store`；CORS expose；客户端 fail-closed `40099 / response-signature`（不 refresh / 不清态 / 不重试）。
  不签 sign-free / 匿名 / 错误壳 / 非 2xx / SSE / 文件；`RESPONSE_SIGN_ENABLED` / `*_RESPONSE_SIGN_MODE` 可回滚。
- **R2-B**：`force` 换不同公钥要 `previousNonce`（来自 `previousChallenge`）；缺 / 错 / 旧指纹变 → 40099；`POST /security/sign/reset` 只认 fresh-login（**完整登录 + MFA 已验**的 ≤5min 会话，refresh 不续期；MFA-pending 不算，SEC-4）或内联凭据单次校验（**不读旧 grant**）；8/60s → 42900；审计 `sign_key_reset`。
  早先「PoP-A 不防 admin 侧持签名 cookie + 自有 keypair 覆盖（B 类未做）」已由 R2-B 关闭（旧公钥损坏只新钥 PoP 是显式 warn 取舍）。

### 2.5 Round8 收尾（2026-12-20）：v1 sunset / SEC-5 / OTP-only / sign 指标

- **v1 sunset**：`resolveSignV2Config` 未配置 → `required`；`SIGN_V2_MODE=dual|observe|off` 必须显式设置；非法值仍 fail-closed `required`。`SIGN_V2_REQUIRED_PATHS` 只影响显式 `dual`；v1 解析 / `SIGN_TICKET` 保留用于回滚。
- **SEC-5 nonce 后置**：v1 / v2 仅做 nonce 格式检查，HMAC 比对通过后再 `SET NX EX`（v1 660s / v2 240s）；无效签名不写 nonce，并发同 nonce 仍只一路成功、重放仍 40112（`sign-v1.verifier.ts` / `sign-v2.verifier.ts`）。
- **SEC-5 challenge 限流**：`POST /security/sign/challenge` 挂 `@WalnutAdminDecoratorThrottle(SecuritySignSettingService)`（20 次 / 60s / IP，共享 Redis 桶，`req.realIp`）→ 42900 + `Retry-After`；在 RSA-OAEP / Redis 写之前生效。`initial` / `aes-key` 不挂该桶。
- **OTP-only 改密（review 后收窄）**：`POST /auth/opaque/user/change-password/finish` 显式声明 `reauthOperation: 'change-password'`；**仅当账号无任何可用 step-up 方式（`getUserAvailableMethods(...).length === 0`）时**，同一请求内有效的一次性 reauth ticket 才等价 `X-Sign-Ticket`（只验不消费；controller 唯一消费）；有 email / phone / TOTP 等可用方式时仍要求 `X-Sign-Ticket`（40119 + challenge）；其他高敏端点不默认放宽。
- **指标**：`walnut_auth_sign_requests_total{version,client_type,result,reason}` 与 `walnut_auth_sign_responses_total{result}`（标签 / 口径见 [审计与指标 §4.3.2](../permissions/audit-metrics.md#prometheus-metrics)）；不含 path / raw / 签名 / 密钥。
- **Round11 已落地**：mobile / miniapp 的 R2-B reset 恢复页 + 按 `sessionKey` 的自动 reset 闸门（40119 后同会话不再自动 reset；miniapp 真实编译 headless runtime 2/2）。
- **Round12 真机基线（v3 前，HEAD `8fb49160`）**：miniapp 真实微信 DevTools 走通 R2-B 全链（旧钥丢失 → 40113 → 40119 → 内联 MFA → 首次登记 → done；暖会话 40113 后**未自动跳恢复页**，显式入口可完成；task-105 已修并真 DevTools 复验 7/7）；mobile 真 AVD + 真 APK 6/6；miniapp 压缩产物在 DevTools boot 失败（task-105 已修并真 DevTools 复验 7/7）；desktop 壳 / 真机未跑。详见 [Round12 验证快照](../../reports/round12-v3-validation.md)。
- **仍未做**：CAP / Risk 判定摘要绑 ticket、独立 `riskRef`、错误壳 / 匿名响应签名、设备 key 绑定、批量 ticket、WebAuthn step-up、请求幂等、完整风险阶梯、响应签名 Policy Center 配置面、旧 APK 最终 HEAD、native R2-B 真机 E2E；**SDK 拆分 / legacy 删除 / 设备身份 SDK**（见总览 §7）。SignGuard 拆分已于第二批③ 落地（见 §2.6）。

### 2.6 Round12：Sign v3 / pre-auth B2 / MFA-pending（默认 `off`）

> 时点 2026-12-20 21:20，分支 `feat/round12-v3-full-flow`（已提交；PR #49 待合并；**未发布**）；`SIGN_V3_MODE` 默认 `off`、v2 仍是生产默认。**review 7 项均已修并验证（跨层）**；admin preauth 客户端已交报告（真实 WebCrypto + 真实 HTTP 3/3）；miniapp E2E 修复（task-105）已修并真 DevTools 复验 7/7。最终真运行端 E2E 已跑（Web 三模式 / Desktop 真壳 / 3 套端真运行时；`round12-final-report.md`）；`resp-v3` 端到端与真机仍未验。细节见 [设备与请求安全 §5.4.4–5.4.6](../permissions/request-security.md#signing) 与 [验证快照](../../reports/round12-v3-validation.md)。

- **会话 P-256（`sk1-`）**：`POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`；`challenge` / `register` / `status` SignFree（仍要求 AT + 设备绑定），`rotate` / `revoke` 正常签名。**`status` 额外 MFAFree**（只读、不登记；MFA-pending 可安全读取且 `registration.allowed=false`；`challenge` / `register` 仍受 MFA guard，MFA-pending 不能登记 —— 修复 P1 登录死锁）。会话记录增 `sessionKeys`（不新增 DB 迁移）。登记仅 fresh-login 5min、无旧 key + 一次性 challenge + PoP；`rotate` 旧钥 120s `retiring`；`revoke` 后 v3 40127、v2 会话仍可用。服务端 P-256 / SPKI / 验签消费 `@walnut/crypto-sdk/p256`（**不再用 Node crypto 兜底**）。
- **v3 验签**：`SignV3Verifier` 独立模块；拆分后 v1 / v2 / v3 / v3-pre 都走各自 verifier，`sign.guard` 只做策略门、版本 / 降级门控与分派；`X-Sign-Version: 3` + `v3.<sk1-kid>.<sig>`；canonical 含 `sid`（11 字段，server 用 AT 的 `sid` 重建）；时间窗 past 120s / future 60s → 40113；nonce `:V3:` 240s，**验签通过后** `SET NX EX`；失败 → 40126 受控 reason。
- **pre-auth B2（`pk1-` / `v3-pre`）**：`SignV3PreAuthVerifier`；仅 `req.user == null`；`/security/sign/{challenge,initial}` 可选 `preAuthKey`（P-256 PoP 域 `walnut-preauth-key-pop-v1`），challenge 响应追加 `issuedAt`；记录 30d、R2-B reset / RSA 换钥清除；已认证用 `pk1-` → 40126 `envelope_invalid`；pre-auth 响应不签；仅 admin/desktop 未登录（native 保持 sign-free）。**admin preauth 客户端（task-106）已交报告**：独立 IDB `pk1-` 槽、复用 RSA challenge/initial + `preAuthKey`、40125 重登记 / 40126 重签 / 40129 粘性回退、登出保留 `pk1-`；真实 WebCrypto + 真实 HTTP 3/3；最终真运行端 E2E 已跑（Web 三模式 / Desktop 真壳 / miniapp 真 DevTools / mobile 真 AVD）；`40112-on-v3` 回退已修（task-110/111/112）。
- **SignGuard 拆分（第二批③，2026-12-20）**：`sign.guard.ts` 收薄为编排器（策略门 → 版本 / 降级门控 → verifier 分派 → 指标 / 失败归类）；协议校验在 `sign-v{1,2,3}.verifier.ts` / `sign-v3-preauth.verifier.ts`，请求归一在 `sign-request-normalizer.ts`（原 `sign-request-body.ts` 合入，导出名保留），ticket / crypto / 观测分别在 `sign-ticket.ts` / `sign-crypto.ts` / `sign-observability.ts`，共享类型在 `sign-shared-types.ts`。**构造器 / DI、守卫顺序、`req.walnutSignV2` 上下文形状、错误码与验签顺序不变**（纯移动）；单测 `sign.guard.spec` 57 + 新增专项 65、真实 API 6 spec 58/58、架构 344 passed / 1 skipped、types / build / 定向 lint 通过。
- **模式（`SIGN_V3_MODE`，默认 `off`）**：`off` → v3 / v3-pre 40129、v2 照旧；`observe` / `prefer` → 接受 v3 / v3-pre、匿名 v2 仍可用；`required` → 匿名 v2 40125 `preauth_key_required`、已认证 v2 40125 `v3_required`（唯一例外 MFA-pending 有界宽限）、v3 / v3-pre 通过；`required` 下 v1 一律 40112（**V3R-05 已修**；`SIGN_V2_MODE=' OFF '` 归一为 off，强制 v3 off）。`SIGN_V2_MODE=off` 强制 v3 `off`。
- **MFA-pending 宽限（最终目标语义）**：`required` 下已认证 v2 仅当服务端判断 `AuthSession.sessionKeys.state='none'` + `createdAt ≤ 5min`（refresh 不续期）+ 本会话 MFA 未完成（verified cache 未命中；`mfaSetup=false` 仅保留 fresh 登记窗口）+ 读取不失败（fail-closed）时放行；**不得用 AT `mfaVerified`（设备信任 `isTrusted`）**。**V3R-01 服务端已修（task-107）**：读 `AuthSession` + 本会话 MFA verified cache；40125 `meta` 增 `graceReason`；单测 + 真实 HTTP 8/8 覆盖 post-MFA untrusted / active+untrusted / fresh pending / seed cache 后 40125；未加显式 `mfaPending` claim。**客户端 helper 已修（task-110：admin 删除 `mfaVerified` 预判；post-MFA untrusted 可登记）**。
- **响应签**：v2 为 `v2.<e-epoch>.<hmac>`（`kid` 不是 `sk1-`）；pre-auth 不签；另已落盘 `resp-v3` / 安全错误壳 / 匿名与 sign-free 设备绑定（`kRespDevice`）与 Policy Center `auth.response-sign.runtime`，默认 `off`，详见 §2.7 与 [签名与加密体系](/content/shared/sign)。非对称响应签未做。
- **review 发现与状态（0 P0 / 3 P1 / 4 P2）**：V3R-01 MFA-pending 语义 —— **服务端已修**（task-107），客户端 helper 已修（task-110）；V3R-02 40127 全 terminal 误伤 `rotation_in_progress` —— **已修**（task-108 + task-110 + task-111/112；`rotation_in_progress` → business 不终态，admin rotate 预签解死锁）；V3R-03 rotate 歧义 rollback 丢新私钥 —— **已修**（task-108；dist 14/14）；V3R-04 pending+active 同 kid 死锁 —— **已修**（task-108；dist 14/14）；V3R-05 required 下 v1 / `' OFF '` 绕过 —— **已修**（task-107）；V3R-06 v3 收到 40112 不回退 —— **已修（task-110）**；V3R-07 throttle 覆盖 status / revoke —— **已修**（task-107）。
- **测试读数（修复后、各报告时点）**：`session-key-v3.api-spec` 8/8、`sign-v3-preauth.api-spec` 6/6、旧安全 API 44/44、架构 344 passed / 1 skipped；server unit 77/77（mfa-pending 6、sign.guard 57、sign-v3 8、session-key.controller 2、optional-dependency 4）；session-key-sdk 49/49 + dist 14/14；客户端 admin 613 / client 139 / miniapp 759 + runtime 31 / mobile 537；preauth 真实 WebCrypto + 真实 HTTP 3/3。**最终真运行端 E2E 已跑**（Web 三模式 / Desktop 真壳 / miniapp 真 DevTools / mobile 真 AVD，读数见 `round12-final-report.md`）；**未验**：`resp-v3` 端到端、`required` 灰度、真机；**review 7 项已全部修复并验证（task-107/108/110/111/112）**。

### 2.7 最终收尾（当前事实）

- **版本分派**：`X-Sign-Version` 只接受 `2` / `3`；缺失、`1`、`4`、`02` 等未知值 → 40112。v1 验签（`sign-v1.verifier`）、`SIGN_V2_MODE` 及 `SIGN_V2_REQUIRED_PATHS` / `SIGN_V2_SHADOW_SAMPLE_RATE`、旧 `SIGN_TICKET` cookie（`sign-ticket.ts` / 缓存键 / cookie 常量 / 生成锁）、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey` 均已删除；`SIGN_V3_MODE` 只读 `app.signV3`。
- **分派**：`sign.guard` 收薄为策略门 + 版本 / 降级门控 + verifier 分派；v2 / v3 / v3-pre 各有 verifier；`X-Sign-Ticket` 一次性头保留（进 canonical `ticketId`）。
- **v3 / pre-auth**：`SIGN_V3_MODE` 默认 `off`；`required` 的 MFA-pending 宽限与匿名 v2 → 40125 不变；`SIGN_V2_MODE` 不再存在，v2 是唯一回退。
- **响应签**：`resp-v2` 不变；`resp-v3`（METHOD + 归一化 path）、安全 4xxxx 错误壳、匿名 / sign-free 设备绑定（`kRespDevice`）、`auth.response-sign.runtime` 已落盘，默认 `off`。
- **SDK 归属**：`@walnut/sign-sdk` 拆 `/protocol` / `/request` / `/response`；原语与 `exportKey` 归 `@walnut/crypto-sdk`；设备身份由 `@walnut/device-identity-sdk` 拥有并已三端收编（旧 PoP / v1 解包 / RSA 生命周期副本已删或降为 adapter）。
- **客户端错误码表现**：`@walnut/error-presentation` 已三端接入（Web+Desktop / miniapp / mobile）；40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/40115 落点、40606/40607 设备页已落盘；用户侧行为以 [错误码总览](/content/errors/) 为准，影像覆盖与未采项见 [影像归档](/content/errors/evidence#gaps)。

## 3. CAP

cap.js 本身的接入方式、前端 widget 的挑战/兑换两段、以及 40116（要交互）/ 40117（无感刷新）两条
重试路的完整时序见 [cap.js 人机校验](../../shared/capjs.md)；本节只写**守卫侧**的口径。

- 挑战参数来自 `app.global.capjs.config`（2026-12-16 起权威存储在 Policy Center `sys_policy_value`，
  经 `APP:SETTING` 缓存投影供既有 getter 读取），缺省
  `{ count: 10, size: 16, difficulty: 4, ttl: 3600, throttleLimit: 4, throttleTtl: 60 }`。
- **`ttl` 的权威单位是「秒」**（与 descriptor 默认 `"ttl":3600` 一致）。
  三个消费方的换算**只允许**走 `apps/server/libs/const/src/app/cap.ts` 的 `resolve*`：
  `expiresMs = ttl * 1000`（cap.js 要毫秒）、cookie `maxAge = ttl * 1000`（Express 要毫秒）、
  校验缓存 `ttl = min(ttl, 20min)`（Redis 要秒）。
  历史问题是同一配置被当成**毫秒 / 秒 / 毫秒**三种解释，**不存在任何一个取值能让三处同时正确**：
  种子部署下 challenge 只有 3.6 秒、缓存只有 4 秒；空表部署下 cookie `maxAge` 变成 41.7 天。
- `POST /security/cap/challenge` 创建挑战（`expiresMs = ttl * 1000`，种子值下 ≈ 60 分钟）；
  `POST /security/cap/redeem` 校验 PoW 解，成功时写签名 `CAPJS_TOKEN` cookie
  （`maxAge = ttl * 1000`，种子值下 ≈ 60 分钟）。
  两者都是 `@WalnutAdminDecoratorFreeResponse()`：body 直接是 cap.js 协议形态，无 `{code,data}` 壳。
- cap.js token **本体寿命是 20 分钟**，第三方硬编码（`Date.now() + 20 * 60 * 1000`），
  **与 `ttl` 无关** —— `ttl` 只决定 challenge 有效期与 cookie 的 `maxAge`。
  token **一次性**：服务端 `validateToken` 成功即删除；客户端再次兑换得到
  `success: false`，必须重新 challenge。
- 全局 CAP Guard 的触发条件：`request.risk.comprehensive.recommendation` **存在**。
  - 存在但 cookie 缺失或校验失败：`shouldChallenge` 为 true → **40116**，否则 → **40117**。
  - **不存在**（Risk 未运行 / 无 deviceId / 评估异常）时按端点敏感度分级，与 risk.guard 同口径
    （见 4.3 的「风控降级分级」）：**敏感端点 → 40667**（fail-close），其余端点放行并把
    `request.riskDegraded ??= 'risk-recommendation-missing'` 留痕。这一条是守卫链的第三腿 ——
    即使将来有人把 Risk Guard 从 `APP_GUARD` 里挪走或调换顺序，凭据面也不会裸奔。
- 校验缓存键是 `SECURITY:CAP_TOKEN:<deviceId>:<sha256(token) 前 16 hex>`（P0-3 起与
  设备 + token 双重绑定），TTL = **`min(ttl, 20min)` 秒** —— 缓存**不得长于** token 本体寿命，
  否则缓存命中等于放行一枚 cap.js 已经不认的凭据。
  缓存未命中时在 `APP:MURLOCK:CAP:<deviceId>` 锁内调 `AppCapJS.validateToken` 真验。
- 三种出口**都真实可达**（P3-31 的死码已修）：
  - **40111** Bot Verify Failed：cookie 里的值不是一枚 cap.js token（伪造/损坏/被改写）——
    本地即可判定的客户端不可信，重放同一枚坏 cookie 不会自愈；
  - **40116** Interaction Required：需用户显式交互，或凭据缺失且 `shouldChallenge=true`；
  - **40117** Refresh Required：凭据缺失，或凭据已被 cap.js 判过期/已消费（一次性）——
    客户端无感刷新后重放即可自愈。
    `validateToken` **抛异常**（`.data/tokensList.json` 存储坏 / 只读文件系统 / 磁盘满）按
    **40116/40117** 处理，不按 40111 —— 设施故障不能冤枉用户是机器人。
- **CAP 只有单实例能力**：cap.js 的 token 存在**进程内本地文件** `.data/tokensList.json`，
  副本 A 签发的 token 在副本 B 查不到 ⇒ 多副本部署下校验必失败（40116/40117 风暴）。
  当前部署形态是**单实例**（启动日志会显式打印这条前提）；上多副本前必须先把 token 存储
  换成 Redis（cap.js 的 `storage.tokens` 适配器）或让所有副本共享同一持久卷。
- 校验通过后 `SecurityRiskChallengeStateService.markChallengeHandled` 把本次
  `criticalFactors` 标记为已处理：键形如
  `risk:challenge:<scope>:<值...>:<factor>`（scope 由 factor 前缀决定：device / user-device /
  user / ip / location），TTL 24 小时。未处理的 critical factor 会让下一轮风险评估继续
  要求挑战。

## 4. Device / Risk / IP

### 4.1 设备注册与身份签发

- 注册端点 `POST /system/device/initial`（系统模块）：Sign/JWT/CAP/Device Free，
  Throttle 4 次 / 60 秒，Risk 仍运行。
- `device_id` 由**服务端随机签发**：`generateDeviceId()` = `d1_` + `randomBytes(16).toString('hex')`
  （`libs/system/src/device/device-id.ts`）。**指纹不参与身份派生** —— 客户端自报的
  `X-Fingerprint` 影响不了自己的身份，这也是它与「自证 + 服务端加盐」那种设计的根本差别。
- 形态判据只有一处（`libs/const/src/app/device.ts` 的 `isValidDeviceId`：`d1_` + 32 位小写
  hex）；DB 侧另有同形态 CHECK `ck_device_device_id_form` 兜底，旧裸 64 hex 写不进去。
- **幂等键是 cookie**：带合法 `DEVICE_ID` cookie 再来 = 复用该 id 并整体覆盖（屏幕 / 硬件 /
  IP / 位置历史）；无 cookie 或形态非法 = 新签一个。
- **设备名由签发方决定**：每次 initial 都重新生成 `<设备类型>_<8 位随机 hex>` 并覆盖，客户端
  **不能传**（请求体带 `deviceName` 会被全局白名单判成 40099）。唯一性由服务端保证
  （`uq_device_name` 全局唯一，真撞了仍收敛为受控 40000，P3-2）。
- 注册时调外网 IP 地理 API（本地 IP 回 `LOCAL`）；响应是**拍平**形态
  `{ deviceId, latitude?, longitude?, countryCode? }`（定位服务无结果时只有 `deviceId`），
  并下发签名 `DEVICE_ID` cookie（30 天 maxAge）；事务提交后写 `SYSTEM:DEVICE:<deviceId>` 缓存。

### 4.2 Device Guard

1. 经统一 helper `getWalnutAdminDeviceIdWithSource` 读取设备 id（签名 `DEVICE_ID` cookie 优先；
   非浏览器端回落 `x-device-id` header）；缺失**或形态不是** `d1_` + 32 位小写 hex（旧裸 64 hex /
   伪造 / 空）→ **40605**。判据唯一真源是 `libs/const/src/app/device.ts`，DB 侧同形态 CHECK。
2. `SYSTEM:DEVICE:<deviceId>` 缓存未命中时回源 `sys_device`（P2-2：DB 是 `locked/banned`
   真源），查无 → 40605；命中则回填缓存。
3. 设备当前 IP 与 `realIp` 不同：在 `APP:MURLOCK:DEVICE:IP_CHANGE:<deviceId>` 锁内
   double-check 后调 `updateIpAndLocation`（写 IP / 位置历史，两段按 `arrayOptions.maxSize`
   等长裁剪；提交后回填缓存）。
   该更新会调外网地理 API，IP 频繁变化时有外部依赖成本。
4. `banned` → **40607**；`locked` → **40606**（先判 banned）。
5. 设备锁定/封禁的写入口是 `PATCH /system/device/:id/{lock,unlock,ban,unban}`，
   DB 事务 + after-commit 缓存双写。**封禁 = 踢下线**（拍板-4）：同一事务里撤该设备上所有用户的
   RT，提交后清会话键并断开该设备的 WS；解禁不触发任何踢人。
6. 校验**全通过**之后按续期窗口重发 cookie（滑动续期）：窗口闸是
   `SYSTEM:DEVICE:COOKIE_RENEW:<deviceId>`（TTL = 有效期的 80%），命中就重发并把 maxAge 拉满，
   于是 cookie 剩余寿命恒大于 20%。被封禁 / 锁定的设备走不到这一步。

### 4.3 Risk

前置（pre-auth）与后置（post-auth）分别计算加权分，综合分是两者的 **50/50** 平均；
等级阈值与各因子阈值由 `SecurityRiskConfigService.resolveThresholds()` 从 Policy Center
`auth.risk.thresholds`（preview 族）解析，代码默认 `CRITICAL >= 0.8`、`HIGH >= 0.6`、`MEDIUM >= 0.3`、
其余 LOW；observe 期间候选值不生效但会按是否收紧记录 `would_apply` / `would_deny`，enforce 才应用，
读取失败 / 越界回落代码默认。失败登录阈值、IP / 设备 / 用户限流阈值、设备新鲜度与用户设备不活跃天数同源。

| 阶段      | 因子（括号为权重）                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| pre-auth  | IP 永久/临时黑名单（1.0 / 0.8）、`DEVICE_NEW`（0.3，critical）、`DEVICE_RECENT`（0.15，critical）、设备当前/历史 IP 黑名单（0.3 / 0.2）、`DEVICE_BANNED`（1.0）、`DEVICE_LOCKED`（0.5）、`DEVICE_PRIVATE`（1.0，critical）、`LOCATION_HIGH_RISK_COUNTRY` / `LOCATION_VPN_OR_PROXY` / `LOCATION_JUMP`（0.6 / 0.4 / 0.3，均 critical）、`FAILED_LOGINS`（0.5）、`RATE_LIMIT_EXCEEDED`（0.3） |
| post-auth | `USER_DISABLED` / `USER_NO_PASSWORD` / `USER_NO_MFA`（0.5 / 0.1 / 0.1）、`USER_DEVICE_UNTRUSTED` / `TRUST_EXPIRED` / `LOCKED`（0.6 / 0.4 / 0.4，均 critical）、`USER_DEVICE_INACTIVE`（0.2）                                                                                                                                                                                               |

模块权重：IP 0.25、Device 0.25、FailedLogin 0.2、Location 0.15、Rate 0.15；post-auth 为
User 0.2、UserDevice 0.3。

- critical factor 未处理时，推荐直接是 `shouldChallenge: true`；然后 HIGH/CRITICAL → 挑战，
  MEDIUM → 只记录，LOW → 无动作。
- **口径（P1-13，2026-10-28）：不因「风险分高」阻塞**。`recommendation` 不含
  `shouldBlock`（旧实现恒 false 的幻觉字段已从类型与消费点摘除），risk.guard 只写
  `request.risk` 供 CAP guard 消费；受控 `HttpException`（如 40666 RiskTooHigh）原样放行到
  全局异常过滤器。
- 失败登录计数：键 `risk:failed_login:<identifier>:<deviceId>`（Redis Hash，TTL 15 分钟），
  计数达到 **5** 次即调 `SharedIpService.addToTemporaryBlacklist`，临时封 IP 30 分钟。
- 频率阈值（每分钟）：IP 120、设备 120、用户 120；另有一条 IP 5 分钟 400。超出按对数曲线
  计分；采集是 fire-and-forget，不阻塞请求。

#### 风控降级分级（敏感端点 fail-close · 批次 8 / B2）

「风险分」与「风控可用性」是两件事：前者从不阻塞，后者按端点分级 —— 混为一谈就会写出「风控一挂
也能放行登录」这种错的结论。

| 端点                   | 风控不可用 / 拿不到 deviceId / 评估抛异常                           | 留痕                                                                                                   |
| ---------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **敏感端点**（凭据面） | **fail-close**：受控 **40667**（`NOT_ACCEPTABLE_RISK_UNAVAILABLE`） | 不进响应壳（请求已被拒），`_devMsg` 带 `<reason> @ <METHOD path>`                                      |
| 其余端点               | fail-open：放行                                                     | 响应壳 `meta.riskDegraded` = `no-device-id` / `risk-evaluation-failed` / `risk-recommendation-missing` |

- **清单是唯一真源**：`libs/guards/src/guards/risk.sensitivity.ts`。它把 `/auth/**` 与
  `/security/**` 的**每一个**路由显式归类（各带一句归类理由），默认值是 fail-open；新增这两个
  家族的路由不同步这张表，`risk.sensitivity.spec.ts` 会直接红（报错里给出缺的 `METHOD path`）。
  全量登记而非只登记 fail-close 几条的理由：漏登记是**静默**的，默认 fail-open 会替新端点兜底。
- 不在清单里的路由 = fail-open，不需要登记。
- 40667 与 40666 刻意分开：40666 是「算出来了、分数太高」，40667 是「压根没算出来」（风控服务
  异常 / 没有 deviceId 可评估）。合成一个码，值班就分不清「有人在爆破」与「风控挂了」。
- 不做全局 fail-close：本仓没有风控 SLA，全关等于把风控服务变成全站单点。
- `meta.riskDegraded` 是**响应壳新增的可选字段**（成功拦截器只在非 `undefined` 时带它），缺省不传
  ⇒ 既有响应零 diff。不敏感端点维持 fail-open 是既定口径，但「这条 200 是在机器人防护缺席时放行
  的」必须能被排查到 —— 前端排障、运维看日志、自动化回归都直接读它。

### 4.4 IP 与部署前提

- `realIp` 由 `IpMiddleware` 用 `@supercharge/request-ip` 从请求取（首 header 优先），
  同时写 `X-IP` 头与 `req.realIp`。所有 IP 维度风控（黑名单、throttle tracker）都信任它。
- **部署强约束（P0-5）**：生产 nginx 必须**覆盖**而非追加转发头：

  ```nginx
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Real-IP $remote_addr;
  ```

  **不得使用 `$proxy_add_x_forwarded_for`**（它会把客户端伪造值留在首位）。直连暴露时
  客户端可任意伪造 `realIp`，黑名单与限流都可被绕过或嫁祸。
  2026-10-29 复核：`deploy/nginx/conf.d/api.conf` 的 `/`、`frontend.conf` 的 `/api/`、
  `/socket/` 与静态 `location /` 全部为覆盖式（`$remote_addr`）并带 `X-Real-IP`；新增任何
  后端入口都必须照此写。

- 永久黑名单键 `app.global.ipBlackList`（JSON 数组）**2026-12-16 起权威存储在 Policy Center
  `sys_policy_value`**，经 `APP:SETTING` 缓存投影供 `getAppSettings()` / IP Guard 读取；运行时写入经
  `IWalnutAdminBlacklistRepository` 端口走 `PolicyCenterService.updateFamilyValueSystem`（系统 actor +
  revision + 缓存投影），不再写 `app_setting`；`app.global.*` 等安全族为 `enforce-only`，接受
  `app.global.ipBlackList` 的 observe 模式会被拒（40099）；旧库遗留 `app_setting` 迁移键行已不再回读 / 投影
  （`APP:SETTING` 只来自 Policy Center）。临时黑名单是
  Redis `risk:ip_blacklist:<normalizedIp>`，TTL 1800 秒，IPv6 的冒号会替换为下划线，本地 IP 统一
  `127.0.0.1`。
- 黑名单路径：`WALNUT_ADMIN_PERMANENT_BLACKLIST_PATHS`（`/admin`、`/wp-admin`、`/.env` 等）。
  `security.guard` 只覆盖已路由请求；未命中路由的扫描路径由 `BlacklistPathMiddleware`
  （`forRoutes('*')`，用 `originalUrl`）兜底：命中即把 `realIp` 写入永久黑名单并回 **40610**
  （P1-11 修复）。guard 内部匹配前按 API 前缀 strip，常量本身是裸路径。

## 5. 接口表（security 模块）

统一响应壳 HTTP 200 + `body.code`；CAP 两个端点例外（`FreeResponse`，见 §3）。
「守卫链」只列与默认全链不同的部分。

| 方法 / 路径                           | 守卫链                                                                                                                                                                                            | 权限点 | 请求 → 响应                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/security/sign/challenge`       | `@Public({ auth: 'optional' })` + 四端；Risk fail-close；admin cookie / native AT+`x-device-id`；**Round8：`@WalnutAdminDecoratorThrottle(SecuritySignSettingService)` 20 次 / 60s / IP → 42900** | 无     | `{ rsaPubKey, force, preAuthKey? }` → `{ challengeId, challenge, expiresAt, issuedAt }`（R2 PoP 第一步；120s 一次性；**Round12** 可选绑定 `pk1-`）                        |
| POST `/security/sign/initial`         | 同上（Sign/CAP/JWT/Device/Lock/IP Free；deviceId 按 `resolveSignDeviceSource`）                                                                                                                   | 无     | `{ rsaPubKey, force, challengeId?, nonce?, previousNonce?, preAuthKey? }` → 已缓存的公钥或 `true`；首次登记 / force 覆盖要 PoP；可同次登记 `pk1-`（失败 40099，不写状态） |
| POST `/security/sign/aes-key`         | 同上                                                                                                                                                                                              | 无     | — → `{ aesKey: <EncryptResponse 信封>, hkdfInfo }`                                                                                                                        |
| ~~POST `/security/sign/miniapp/key`~~ | —                                                                                                                                                                                                 | —      | **Round7 已删除**：controller / `MiniAppSignService` / `NativeSignService` / 契约常量一并移除；请求 404                                                                   |
| GET `/security/rsa/public-key`        | Sign/JWT/CAP Free（四端）                                                                                                                                                                         | 无     | — → 服务端 RSA 公钥 PEM 字符串                                                                                                                                            |
| POST `/security/cap/challenge`        | CAP/JWT/Device/Lock Free + SignFree + Throttle                                                                                                                                                    | 无     | — → `{ challenge, token, expires }`（无壳）                                                                                                                               |
| POST `/security/cap/redeem`           | 同上                                                                                                                                                                                              | 无     | `{ token, solutions }` → `{ success, token?, expires? }`（无壳），成功下发 `CAPJS_TOKEN`                                                                                  |
| GET `/security/sensitive/check`       | 全链（JWT 生效）                                                                                                                                                                                  | 无     | query `level`（枚举）、`type`（可选枚举） → `{ needsVerification, remainingSeconds?, availableMethods?, preferredMethod? }`                                               |
| POST `/security/sensitive/verify`     | 全链 + `@WalnutTx()`                                                                                                                                                                              | 无     | `{ level, operationType?, method, credential, challengeId }` → `{ ticket, expiresAt }`（45s，`X-Sign-Ticket` 重放；不再写 15 分钟授权键）                                 |
| POST `/security/sign/reset`           | `@AuthenticatedOnly` + 设备绑定 + `@RequireRealm(admin, app)` + `@WalnutAdminGuardMFAFree()`                                                                                                      | 无     | `{ method?, credential? }` → `true`；fresh-login 或内联凭据单次校验；清 RSA / aesKey / ticket；8/60s → 42900                                                              |
| POST `/auth/session-key/challenge`    | `@AuthenticatedOnly` + 设备绑定；SignFree；每 handler 20/60s/IP（**Round12**）                                                                                                                    | 无     | `{ purpose: 'register' \| 'rotate', previousKid? }` → `{ challengeId, challenge, expiresAt }`（120s 一次性）                                                              |
| POST `/auth/session-key/register`     | 同上（SignFree）                                                                                                                                                                                  | 无     | `{ challengeId, kid, alg, publicKey, signature }` → 登记当前 sid 的 `sk1-`；仅 fresh-login 5min、无旧 key；错 PoP 40128                                                   |
| POST `/auth/session-key/rotate`       | 正常签名链 + 20/60s/IP                                                                                                                                                                            | 无     | 新钥 PoP + 旧钥 proof → 新 key active；旧 key 120s `retiring` 宽限                                                                                                        |
| DELETE `/auth/session-key`            | 正常签名链（幂等）                                                                                                                                                                                | 无     | — → `true`；撤销当前 sid 的 key（`state=revoked`），会话保留；后续 v3 40127                                                                                               |
| GET `/auth/session-key/status`        | `@AuthenticatedOnly` + 设备绑定；SignFree（只读）                                                                                                                                                 | 无     | — → key 状态 / 登记预检 / 服务端版本能力（`accepted` / `recommended` / `required`）                                                                                       |

补充（不属于 security controller，但同属安全面）：设备注册
`POST /system/device/initial`（Device/Sign/JWT/CAP Free + Throttle）与设备锁定/封禁
`PATCH /system/device/:id/{lock,unlock,ban,unban}`（全链 + `system:device:*`）。

> Round12 的会话 P-256 生命周期 controller 在 auth 模块（`/auth/session-key/*`）；pre-auth 登记复用上面的 `/security/sign/{challenge,initial}` 可选 `preAuthKey`，不新增 security 路由。`challenge` / `register` / `status` 走 SignFree，`rotate` / `revoke` 走正常签名链；默认 `SIGN_V3_MODE=off`，详见 §2.6。

## 6. 已知行为注记

- **P0-5（部署强约束）**：`realIp` 恒信任 `X-Forwarded-For`；生产 nginx 必须覆盖转发头，
  代码不做跳数校验（裁决见 DESIGN-ISSUES）。
- **P1-10（已修复）**：动态 throttle 的 `blockDuration` 与 ttl 同步覆盖；超限仍是
  HTTP 200 + body.code 42900、`Retry-After` 秒数。
- **P1-11（已修复）**：黑名单路径判定拆到中间件，未命中路由的扫描路径也能 40610 并自动拉黑。
- **P2-1（设计立场）**：`mfa.guard` 强制已登录非 visitor 用户 `mfaSetup=true`，无开关；
  `app.auth.mfa` 只影响敏感操作的方式数，不影响该 guard。
- **P3-1（裁决接受）**：429 语义只存在于 body.code，不放行原生 HTTP 429。
- **P3-8（豁免）**：CAP challenge/redeem 与 OAuth SSE 不走统一响应壳，属于协议/传输语义。
- **P1-13（已修复，2026-10-28）**：风险层口径定为「只触发 CAP 升级、不做阻塞」——
  `shouldBlock` 字段摘除；risk.guard 不再自行拒绝请求，受控异常不再被自身 catch 吞掉
  （40666 若未来由受控路径抛出可直达全局过滤器）。
- **P1-15（已修复 / 历史口径）**：`AUTH:PERMISSIONS` 设备维度缓存已被 P2-3 删除读写路径
  （Guard 改读 `AuthorizationProvider`，现役用户快照是 `AUTH:USER:AUTHZ:<userId>:<av>`），
  本条只保留历史记录，不再描述现役行为。
- **P1-16（已修复，2026-10-28）**：OTP 动态限流的元数据键错位已修，`sendLimit` / `sendTtl`
  自此真实生效。
- **P2-11（已修复，2026-10-29）**：nonce 去重改为单命令 `SET NX EX`，并发同 nonce 恰一通过
  （guard-matrix 新增 `Promise.all` 双请求用例）。
- **SEC-5（Round8，2026-12-20）**：nonce 写入延后到验签通过后（无效签名不落 nonce），并发幂等与重放语义不变；`POST /security/sign/challenge` 加 20 次 / 60s / IP 前置限流（42900）。详见 §2.5。
- **P2-15（已修复，2026-10-28；2026-12-16 运行期/迁移更新）**：永久 IP 黑名单键 `app.global.ipBlackList`
  已随 `app_setting` 迁移迁入 Policy Center `sys_policy_value`（seed 仅保留 5 个前端配置键，
  `lint:seed` 禁止迁移键回流入 seed）；运行时写入经端口走 `PolicyCenterService.updateFamilyValueSystem`。
  旧库遗留 `app_setting` 迁移键行不再回读（`APP:SETTING` 投影只来自 Policy Center），安全族恒 enforce。
- **Policy Center 运行期语义（2026-12-16）**：`auth.risk.thresholds` 为 preview 族，风控消费方统一经
  `SecurityRiskConfigService.resolveThresholds()`；observe 不改变安全判定（只记录 `would_apply` / `would_deny`
  与指标 / 去重日志），enforce 应用候选阈值；`app.global.*` / `auth.client-policy` 等安全族 `enforce-only`。
- **P2-12（已修复，2026-10-28）**：踢下线（force-quit / admin-kick）在撤 RT 之外，事务
  提交后按设备清 `AUTH:SESSIONS` / `AUTH:MFA:VERIFIED`（P2-3 后设备维度权限缓存已无读写方，
  不再清）；配合 JWT 会话键校验，旧 AT 立即失效。
- **P3-17（新登记）**：`ENDPOINTS.md` 把 `security/sensitive/verify` 的请求登记为
  `{basic,action,type,code}`，与 DTO 实际字段 `{level,operationType,method,credential}` 不符。
