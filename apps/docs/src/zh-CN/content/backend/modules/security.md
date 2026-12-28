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

> **当前事实（与 [签名与加密体系](/content/shared/sign) 一致）**：
> **请求签 v3-only**：`X-Sign-Version` 只接受 `3`，缺失 / 非 `3` → 40112；已认证走 v3（`sk1-`），未登录 admin / desktop 走 v3-pre（`pk1-`），MFA-pending 已认证会话按服务端状态判定走 `pk1-` v3-pre；MFA 端点与 session-key 的 challenge / register / status 为 SignFree。没有 v2 / v1 请求验签、没有任何版本模式或回退开关、没有 v2 回退；40129 保留为 reserved、不 emit。
> **响应签 v3-only（默认全覆盖，ADR 0061）**：唯一 `resp-v3` 信封；客户端恒发 `X-Response-Sign-Version: 3` + `X-Nonce`。除 `@FreeResponse`、raw / 非信封响应、无签名材料与签名材料引导端点（`@WalnutAdminDecoratorResponseSignBootstrap()`：`/system/device/initial`、`/security/sign/{challenge,initial,aes-key,reset}`、`/security/rsa/public-key`，客户端在解包响应前尚未持有材料）外，服务端只要存在签名计划就签：已验证 v3 会话（`sk1-`）的成功信封响应全路径用 `kResp`，安全 4xxxx 错误壳默认签，无会话上下文但有设备 `aesKey` + nonce 的成功信封响应用 `kRespDevice`；在字段加密后的最终 wire body 上签名。已签 v3 会话请求的成功信封响应缺头 fail-closed 40099；错误壳带头必验；没有响应签模式 / 关闭 env、路径白名单或运行期签名策略族；SignFree 请求（如 admin refresh）不再发送 `sk1`。
> `@walnut/sign-sdk` 只暴露 `/protocol` / `/response`；原语与 `exportKey` 归 `@walnut/crypto-sdk`；`@walnut/device-identity-sdk` 已三端收编。
> **客户端错误码表现**：`@walnut/error-presentation` 已三端接入；40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/40115 落点、40606/40607 设备页；用户侧行为见 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/)（影像覆盖与未采项见 [影像归档](/content/errors/evidence#gaps)）。

## 1. 全局 guard 链全景

### 1.1 顺序与职责

```
IP -> Security -> Device -> Risk(前) -> CAP(前) -> JWT -> Admission -> Risk(后) -> CAP(后) -> MFA -> Sign -> Lock -> Throttler -> Authorization
```

| #   | Guard                           | 职责                                                                                                                                          | 主要失败码                                    | 跳过装饰器 / 开关                                                                                                        |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | `WalnutAdminGuardIP`            | 查 `realIp` 是否在永久（`APP:SETTING` 的 `app.global.ipBlackList`）或临时（Redis）黑名单                                                      | 40603                                         | `@WalnutAdminGuardIpFree()`（**当前 0 处调用**：批次 8 / B3 撤掉了全部 4 处豁免 —— IP 黑名单没有中间件兜底，豁免即缺口） |
| 2   | `WalnutAdminGuardSecurity`      | UA 存在性、恶意路径、bot、可疑请求、OS/浏览器白名单（第一方桌面 token 显式放行）                                                              | 40604 / 40610 / 40608 / 40609 / 40601 / 40602 | 无（仅 dev 的 `isPostman` 旁路）                                                                                         |
| 3   | `WalnutAdminGuardDevice`        | 校验签名 `DEVICE_ID` cookie；缓存/DB 查设备行；封禁与锁定判定；IP 漂移时更新设备 IP                                                           | 40605 / 40606 / 40607                         | `@WalnutAdminGuardDeviceFree()`                                                                                          |
| 4   | `WalnutAdminGuardRisk`（前）    | 采集 pre-auth 频率，评估 IP/设备/失败登录/位置/频率，写 `request.risk`                                                                        | 40666（当前不可达，见 P1-13）                 | 无                                                                                                                       |
| 5   | `WalnutAdminGuardCap`（前）     | 读 `request.risk.comprehensive.recommendation`；强制 `CAPJS_TOKEN` cookie 与缓存校验                                                          | 40111 / 40116 / 40117                         | `@WalnutAdminGuardCapFree()`                                                                                             |
| 6   | `JwtAccessGuard`                | `Authorization: Bearer <AT>`；`validate` 查 `AUTH:SESSIONS`                                                                                   | 40101 / 40120 / 40121 / 40123                 | `@WalnutAdminGuardJwtFree()`；另有 `@WalnutAdminGuardJwtOptional()`                                                      |
| 7   | `WalnutAdminGuardAdmission`     | clientType / 端策略与访问声明准入：非法声明 40099、入口白名单 / 策略停用 / default-deny 缺元数据 40122；`AUTH_ADMISSION_MODE` 决定 enforce 面 | 40099 / 40122                                 | `@RequireAccess` / `@RequireClientType` metadata；`AUTH_ADMISSION_MODE`                                                  |
| 8   | `WalnutAdminGuardRisk`（后）    | 合并 post-auth 的 user/userDevice 评估，重写 `request.risk`                                                                                   | 40666（同前）                                 | 无                                                                                                                       |
| 9   | `WalnutAdminGuardCap`（后）     | 与 #5 同一实现；已有 userId 时把 critical factor 标记为用户-设备维度                                                                          | 40116 / 40117                                 | `@WalnutAdminGuardCapFree()`                                                                                             |
| 10  | `WalnutAdminGuardMFA`           | 已登录用户的 `mfaSetup` 强制与设备级 MFA 可信缓存                                                                                             | 40114 / 40115                                 | `@WalnutAdminGuardMFAFree()`                                                                                             |
| 11  | `WalnutAdminGuardSign`          | 请求签 v3-only：版本门（只收 `3`）→ 已认证 v3（`sk1-`）/ 未登录与 MFA-pending v3-pre（`pk1-`）；ES256 验签                                    | 40112 / 40113 / 40125–40128                   | `@WalnutAdminGuardSignFree()`                                                                                            |
| 12  | `WalnutAdminGuardLock`          | 用户-设备锁定状态（两个缓存键都缺失时回源 DB；P1-20 修复了旧实现把 miss 折叠成「未锁定」的洞）                                                | 40118                                         | `@WalnutAdminGuardLockFree()`                                                                                            |
| 13  | `WalnutAdminGuardThrottler`     | 全局限流（K5 从 tech.module 迁回组合根）；`@WalnutAdminDecoratorThrottle` 动态覆盖该端点的 limit / ttl / blockDuration                        | 42900                                         | 端点装饰器 `@WalnutAdminDecoratorThrottle`                                                                               |
| 14  | `WalnutAdminGuardAuthorization` | `@HasPermission` / `@HasRole` 的唯一全局执行点（K5），严格在 Throttler 之后；`@Public` 跳过；`@DynamicAuthorization` 跳过静态 PERMISSION      | 40105 / 40106                                 | `@Public`、`@DynamicAuthorization`；无资源元数据直接放行（缺准入元数据由 AdmissionGuard 拒）                             |

顺序的隐含约束（改装配顺序前必须逐条核对）：

- **CAP 依赖 Risk**：CAP 只在 `request.risk` 已写出 `comprehensive.recommendation` 时执行
  token 校验；Risk 未运行或评估异常时，`risk.sensitivity.ts` 登记的敏感端点（如 `/auth/**`
  凭据面、`/security/sign/*`）返回 40667，其余端点 fail-open 并写 `meta.riskDegraded`。
  因此把 CAP 提到 Risk 前面等于让敏感端点也无法执行 CAP 校验。
- **Sign 依赖 JWT**：已登录请求的双因子密钥需要 `req.user.userId/sid`；Sign 必须在 JWT 之后。
- **MFA 依赖 JWT**：`mfaSetup/mfaVerified` 来自 AT payload，JWT 之后才有 `req.user`。
- **Lock 依赖 JWT**：锁定判定按 `userId + deviceId`。
- **Risk 跑两次、CAP 跑两次**是为了「登录前按设备/IP 判、登录后叠加用户维度」；
  `app.module.ts` 里 Risk/CAP 各注册了两个 `APP_GUARD` provider（同一个类、两个实例），
  两轮共享 `request.risk`。
- **Admission 紧跟 JWT**：它读 JWT 解析出的身份 / 端点 metadata；必须排在 post-auth Risk / CAP 之前。
- **Authorization 严格在 Throttler 之后**（K5）：未授权请求同样消耗配额，40105 / 40106 不抢 429。
- **资源授权已全局化**：`@HasPermission` / `@HasRole` 不再由方法级 `@UseGuards` 执行，而是统一的
  `WalnutAdminGuardAuthorization`；仍走方法级装饰器的是敏感操作（`@UseGuards` / `@RequireSensitive`）、
  functional 与动态授权等（晚于全局链）。

Free 装饰器的实现都是 `SetMetadata(Symbol(...), true)`，Guard 用
`reflector.getAllAndOverride([handler, class])` 读取，**handler 优先于 controller 类**。
一个端点可以同时挂多个 Free（如 `security/sign/*` 五连 Free），但每个 Guard 只认自己的键。
`@CapFree('native')`（如 signout）不是全端豁免：只对服务端核实 RT 行与设备匹配的原生会话生效，
浏览器仍按 CAP 要求处理。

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

1. 绑定由**服务端请求事实**构造：`userId / deviceId / sid / action`（`METHOD + route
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

> 现行口径与 [签名与加密体系](/content/shared/sign) 一致：请求签 v3-only（v3 / v3-pre），响应签 v3-only（`resp-v3`）；没有版本 / 模式 / 回退开关；40129 保留为 reserved、不 emit。决策与过程记录见 [ADR 0055](../../adr/0055-session-p256-v3-request-signing.md) 与 [ADR 0054](../../adr/0054-request-signing-hardening-v2-and-device-proof.md)。

### 2.1 请求签：v3 / v3-pre

- **版本门**：`X-Sign-Version` 只接受 `3`；缺失、`2`、`1`、`4`、`02` 等 → **40112**（不消费 nonce，不回落任何版本）。`SignGuard` 先过策略门，再判版本，然后按认证态分派 `SignV3Verifier` / `SignV3PreAuthVerifier`；v2 / v1 请求验签、版本模式 env 与客户端版本偏好都不存在。
- **v3（已认证）**：`X-Sign: v3.<sk1-kid>.<sig>`，ES256；canonical 11 字段（method / path / query / contentType / bodySha256Hex / timestamp / nonce / kid / sid / ticketId / ua），`sid` 由服务端从 AT 取；wire body 取 `req.rawBody`（`NestFactory` `rawBody: true`）实际字节；时间窗 past 120s / future 60s → **40113**；nonce `:V3:` TTL 240s，**验签通过后**原子 `SET NX EX`；`kid` 接受当前 epoch 与相邻 epoch。
- **v3-pre（未登录 / MFA-pending 的 admin·desktop）**：`X-Sign: v3.<pk1-kid>.<sig>`，canonical 首行 `v3-pre`，用 `deviceId` 代 `sid`；`pk1-` 通过 `/security/sign/{challenge,initial}` 的可选 `preAuthKey` + P-256 PoP 登记（域 `walnut-preauth-key-pop-v1`）。未登录的 miniapp / mobile 没有 `pk1-`，只走 SignFree / `@NativePreAuth` 端点。
- **MFA-pending 的服务端状态判定**（`mfa-pending.ts`）：仅当已认证会话 `sessionKeys.state === 'none'` + `createdAt` 距今 ≤ 5 分钟（refresh 不续期）+ 已启用 MFA 且本会话 verified cache 未命中 + 非 native 载体时，允许该请求用 `pk1-` 的 v3-pre；active / revoked / 超窗 / 缺会话 / cache 命中 / cache 读失败 → 40126 `preauth_envelope_invalid`（`meta.pending` 给原因）。**不看 AT `mfaVerified`**（设备信任）。普通已认证请求只认 v3。
- **MFA 端点 SignFree**：`/auth/mfa/*` 与 `/system/user/mfa/totp/*` 类级 `WalnutAdminGuardSignFree()`；仍强制 AT + MFA / Lock 守卫，native 无 `pk1-` 也可完成 MFA 收尾。admin 的 reauth（`/auth/opaque/reauth/*` 等）仍要求签名 → 走 pending v3-pre。
- **会话 key 生命周期**：`POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`。`challenge` / `register` / `status` 为 SignFree + MFAFree（仍要求 AT + 设备绑定 + PoP；`challenge` / `register` 受 `isFreshLogin` 5 分钟与已启用 MFA 的 verified cache 约束）；`rotate` / `revoke` 走正常签名链。登记仅 fresh-login、无旧 key、一次性 challenge；`rotate` 旧钥 120s `retiring`；`revoke` 后 v3 → 40127。刷新不换 key；记录存 `AuthSession.sessionKeys`（无新 DB 迁移）。
- **`signVersions` 能力**：`GET /auth/session-key/status` 返回固定 `{ accepted: [3], recommended: 3, required: true }`，没有 `mode`；`registration.reason` 可为 `fresh_login_ok` / `already_registered` / `register_not_fresh` / `key_state_revoked` / `mfa_pending`（`mfa_pending` 时客户端不尝试登记 sk1，继续 pk1 v3-pre）。
- **失败语义**：40112 版本头缺失 / 非 `3`；40113 时间窗；40125 缺 key / 需登记（`no_session_key` / `preauth_key_required`）；40126 信封 / 验签 / pending 不满足；40127 key revoked / 终态；40128 challenge / PoP 无效；**40129 保留 reserved、不 emit**（`@walnut/request` 归 `business`，无回退）。`meta.reason` 是受控诊断词，不新造 40130+。
- **一次性 `X-Sign-Ticket`**：40119 → `/security/sensitive/verify` → 约 45s `st_…`；重放时 `ticketId` 进 canonical，Sensitive 守卫 Lua 原子消费并核对 user / device / sid / action / resource / bodyHash；消费即焚。设备级 `SIGN_TICKET` cookie 不存在。
- **R2-B 与 SEC-5**：`force` 换不同公钥要旧钥 proof / `previousNonce`；`POST /security/sign/reset` 只认 fresh-login 或内联凭据单次校验；`POST /security/sign/challenge` 20 次 / 60s / IP → 42900；nonce 验证通过后才 `SET NX EX`。
- **观测**：`walnut_auth_sign_requests_total{version,client_type,result,reason}` 与 `walnut_auth_sign_responses_total{result}`；不含 path / raw / 签名 / 密钥；标签归一保留既有版本取值，不再产生 v2 / v1 成功流量。

### 2.2 响应签：v3-only

- **唯一信封**：`X-Response-Sign: v3.<e-epoch>.<64hex>`；raw 绑定 METHOD + 归一化业务 path + request nonce + status + 响应体 SHA-256；`kid` 恒 `e<epoch>`。v2 信封 / raw 不存在，收到 v2 头按 `malformed` → 40099。
- **客户端恒发** `X-Response-Sign-Version: 3`，并补 `X-Nonce`；没有客户端响应签模式 / accept 参数。
- **签发**（端无关、默认覆盖，ADR 0061）：已验证 v3 会话（`sk1-`）的成功信封响应全路径签 `kResp`；安全 4xxxx 错误壳默认签；无会话上下文但有设备 `aesKey` + nonce 时成功信封响应全路径签 `kRespDevice`；在字段加密后的最终 wire body 上签名。`@FreeResponse`、raw / 非信封响应、无签名材料与签名材料引导端点（`@WalnutAdminDecoratorResponseSignBootstrap()`，材料正在下发 / 刚重置、客户端此刻无法验签）是协议层客观例外。
- **策略**：没有路径白名单、响应签运行期策略族或额外路径 env；没有响应签开关。SignFree 只决定请求签，SignFree 请求（如 admin refresh）不再发送 `sk1`，不构成响应签例外清单。
- **缺头与失败**：已签 v3 会话请求的成功信封响应缺头 → 40099 fail-closed（不按 path 判定）；错误壳带头必验，缺头走原流程；匿名 / 无签名材料请求缺头走原流程；验签失败一律 40099 `kind='response-signature'`，不 refresh / 不重签 / 不清态 / 不重试，也不进入 40099 恢复流程。
- **SDK 归属**：`@walnut/sign-sdk` 只有 `/protocol`（v3 / v3-pre canonical、PoP、nonce、UA；v2 canonical helper 保留给 wire body 归一）与 `/response`（kResp / kRespDevice / `resp-v3` / HMAC 比对）；原语与 `exportKey` 归 `@walnut/crypto-sdk`；设备身份归 `@walnut/device-identity-sdk`。
- **客户端错误码表现**：`@walnut/error-presentation` 已三端接入；40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114 / 40115 落点、40606 / 40607 设备页；用户侧行为见 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/)。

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
| POST `/security/sign/reset`           | `@AuthenticatedOnly` + 设备绑定 + `@RequireAccess()` + `@WalnutAdminGuardMFAFree()`                                                                                                               | 无     | `{ method?, credential? }` → `true`；fresh-login 或内联凭据单次校验；清 RSA / aesKey / ticket；8/60s → 42900                                                              |
| POST `/auth/session-key/challenge`    | `@AuthenticatedOnly` + 设备绑定；SignFree + MFAFree；每 handler 20/60s/IP                                                                                                                         | 无     | `{ purpose: 'register' \| 'rotate', previousKid? }` → `{ challengeId, challenge, expiresAt }`（120s 一次性）                                                              |
| POST `/auth/session-key/register`     | 同上（SignFree + MFAFree；已启用 MFA 的 pending 会话被 isFreshLogin 拒）                                                                                                                          | 无     | `{ challengeId, kid, alg, publicKey, signature }` → 登记当前 sid 的 `sk1-`；仅 fresh-login 5min、无旧 key；错 PoP 40128                                                   |
| POST `/auth/session-key/rotate`       | 正常签名链 + 20/60s/IP                                                                                                                                                                            | 无     | 新钥 PoP + 旧钥 proof → 新 key active；旧 key 120s `retiring` 宽限                                                                                                        |
| DELETE `/auth/session-key`            | 正常签名链（幂等）                                                                                                                                                                                | 无     | — → `true`；撤销当前 sid 的 key（`state=revoked`），会话保留；后续 v3 40127                                                                                               |
| GET `/auth/session-key/status`        | `@AuthenticatedOnly` + 设备绑定；SignFree + MFAFree（只读）                                                                                                                                       | 无     | — → key 状态 / 登记预检（reason 含 `mfa_pending`）/ 固定 `signVersions`：`{ accepted: [3], recommended: 3, required: true }`                                              |

补充（不属于 security controller，但同属安全面）：设备注册
`POST /system/device/initial`（Device/Sign/JWT/CAP Free + Throttle）与设备锁定/封禁
`PATCH /system/device/:id/{lock,unlock,ban,unban}`（全链 + `system:device:*`）。

> 会话 P-256 生命周期 controller 在 auth 模块（`/auth/session-key/*`）；pre-auth 登记复用上面的 `/security/sign/{challenge,initial}` 可选 `preAuthKey`，不新增 security 路由。`challenge` / `register` / `status` 走 SignFree + MFAFree，`rotate` / `revoke` 走正常签名链；请求签 v3-only，详见 §2.1。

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
