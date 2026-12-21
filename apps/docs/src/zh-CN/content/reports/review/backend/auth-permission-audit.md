# 认证与权限专项审查（AUTHZ）— 2026-12-10 快照

> **后续进展（2026-12-14）**：本文是历史快照，文中多数 P0/P1 已由 R1 / R2 / R3 与 K0–K6 收口；
> K7a（账号定 realm）已完成，K7b（策略 / 守卫 / 义务）已完成，K7c（放开 admin realm / 移除 admin-mobile）已完成（自动化）。
> 2026-12-14 后续：K7a/b/c 已完成（自动化），K7c 复审修复见 [账号定 realm（K7）计划](../../../plans/auth-realm-from-account-plan.md)。具体缺陷状态以代码、
> [Auth 路线图](../../../roadmap/auth.md) 与 [夜间任务留痕](../../../plans/overnight-worklog.md) 为准，
> 不要直接按本文的「未修」清单排期。

> **状态**：专项审查 · 2026-12-10 工作区快照（只读，未起服务、未连数据库、未跑渗透）。
> **范围**：`apps/server/libs/auth`、`guards`、`identity`、`token`、`security`、`system`（role/menu/data-scope/device）、
> `scope-resolver`、`libs/db` 的 data-scope 部分；`apps/server/apps/api/src/modules/auth` 与
> `modules/system/{identity,role,menu,device}`；`packages/platform-any/contract` 的 routes/token/permissions/role/identity；
> 迁移与 seed；以及 admin / miniapp / desktop 三端的登录、权限、设备调用方。
> **方法**：纯白盒静态审查（逐文件读实现 + 调用方反查 + 契约/迁移/seed 对账）。**没有**起服务、连库、发请求或运行测试；
> 凡需运行时才能定论的项，统一放在第 7 节，不写进结论。
> **证据口径**：每条发现都给出仓库内真实存在的 `路径:行号`（2026-12-10 快照；行号会随后续提交漂移，路径不会）。
> 对已知线索逐条标注「确认 / 部分确认 / 证伪」，证伪的写清原因，不硬凑。
> **与其它文档的关系**：本篇是 [`review/backend`](index.md) 四线评审（DOC/ARCH/CQ/SEC）之后的**认证与权限专题加深**，
> 不重复 socket/SSE 等通用项（见 [security.md](security.md) 的 SEC-001/002/003）；已知线索来自
> [Sa-Token 调研篇](../../../industry-research/sa-token-auth-system-research.md)，批次编号引用
> [多端认证升级计划](../../../plans/auth-multi-client-upgrade-plan.md)，**只引用、不修改**。
> 模块级现状以 [backend/modules/auth.md](../../../backend/modules/auth.md) 与
> [ADR 0027](../../../adr/0027-data-scope-row-level-six-tier-and-rls.md) 为准。
> **侧边栏**：已挂载到「后端评审」分组（2026-12-10）。

---

## 0. 结论先行

### 0.1 执行摘要

认证链的**单端实现是扎实的**：OPAQUE 口令交换、设备绑定与滑动续期、RSA 握手 + 双因子 HMAC、RT 行级 revoke-and-insert 轮换、
Redis 会话键校验、风控降级分级、管理端二次认证（敏感操作 40119）都有明确的近期加固痕迹；数据权限侧采用「应用层谓词 + PG RLS
双保险」，解析器读 `sys_user_role` 实时 membership 而不是 AT 快照，这一点比多数同规模项目做得更好。

但把**授权轴**和**多端轴**放在一起看，结论要反过来：当前模型把「谁能做什么」建立在三个互相不一致的真源上 ——
AT 快照（`roleNames/currentRole/mfaSetup`）、Redis 权限缓存（由菜单/角色计算）、实时数据库 membership。三者只在登录/刷新瞬间对齐，
而**权限守卫的 visitor 特例**与**菜单服务的 visitor 全菜单特例**只在特定 roleMode/多角色条件下交叉出一个越权缺口；
另一条独立路径是「用户更新可写 root 角色」：任何持有 `system:user:update` 的委派管理员可以在数个请求内把自己提升为 root。
与此同时，MFA 的「验证」端点并不校验任何第二因子，多端维度（clientType/aud）完全缺失，非浏览器端拿不到 RT。
这三类问题分别对应「安全」「多端目标」「架构一致性」，且都已有可复现的白盒路径。

**最重要的一句**：这不是「某个 guard 写错了」的问题，而是**授权模型缺少一个统一的 PDP（策略决策点）**——
角色、菜单、权限缓存、AT 快照、RLS 描述符各算各的，没有一条「以实时 membership 为准」的单一判据。

### 0.2 优先级汇总（2026-12-10 快照口径）

| 优先级 | 条数 | 编号                    | 主题分布                                                                                                                            |
| ------ | ---- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| P0     | 6    | AUTHZ-01 ~ 05、AUTHZ-07 | MFA 1 · 多端/令牌维度 2 · 账号域 1 · 撤销与提权 2                                                                                   |
| P1     | 17   | AUTHZ-06、08 ~ 23       | OTP 1 · OPAQUE/Google 2 · 密钥与权限入口 2 · JWT/声明 2 · 会话 4 · 越权收口 1 · 端策略/CSRF/存储 3 · 设备语义 1 · visitor/COMBINE 1 |
| P2     | 9    | AUTHZ-24 ~ AUTHZ-32     | 契约 1 · 缓存 1 · 审计/文档 1 · 会话 API 2 · 配置 1 · 守卫语义 1 · 心跳 1 · 半成品 1                                                |
| 合计   | 32   | —                       | 27 条已知线索全部复核（24 确认、3 部分确认、0 整条证伪、1 个子项证伪）；AUTHZ-06/07/29/30/31/32 为本次新增                          |

> 条数是**本次快照的审查口径**，不是代码度量；增删条目时请同步本文与批次映射表，不要让它变成「永远对不上的历史数字」。

### 0.3 严重度定义

- **P0**：可被利用（拿到不应有的权限/凭据/数据）**或**直接阻断多端目标（小程序/App 无法登录或刷新）。
- **P1**：架构/一致性缺陷，会在升级、扩容、端扩展或事故复盘时反噬；当前可能被现有约束压住，但约束一松动就变成 P0。
- **P2**：可维护性、契约漂移、DX、边缘正确性；不修不会立刻出事，但会让下一个人踩坑。

### 0.4 四条最短攻击链（白盒推演，未经运行时验证）

| 链路                 | 步骤                                                                                                                           | 依赖                                                                  | 终点                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | -------------------------- |
| A：多角色越界        | visitor + 业务角色的用户 → `switchRole` 到业务角色 → 刷新 → `GET /auth/permissions`（COMBINE 且 visitor 居首时全菜单）→ 全权限 | 多角色前提 + COMBINE 有效配置 + `findByIds` 顺序；AUTHZ-04 + AUTHZ-06 | 全站权限（条件满足时）     |
| B：受限管理员到 root | 持有 `system:user:update` 的账号 → 更新自己/可达用户的 `roles` 加 root → 刷新                                                  | AUTHZ-07（safe-role 校验只加在 create）                               | 后台 root                  |
| C：第一因子到全站    | 拿到口令/OTP + 设备 cookie → `POST /auth/mfa/verify {trusted:true}` → 设备信任 30 天 + verified 缓存 24h + 新 AT/RT            | 账号已启用至少一种 MFA（AUTHZ-01 的前置恰好是「有 MFA 的账号」）      | 绕过第二因子               |
| D：撤不掉            | 管理员移除 root 角色/封禁用户 → 旧 AT 在剩余 TTL 内继续通过 JWT + 权限守卫（root 短路读快照）                                  | 用户不主动刷新/被踢；AUTHZ-05                                         | 最长一个 AT TTL 的越权窗口 |

---

## 1. P0（立即处置）

### AUTHZ-01【P0·安全】`/auth/mfa/verify` 只校验「已启用 MFA 类型数」，第二因子可被「声明」绕过

**证据**

- `apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts:51-89`：`POST verify` 的 body 只有 `AuthMfaVerifyDTO`，
  端点标记 `MFAFree + LockFree`，校验通过后写 RT cookie 并返回新 AT。
- `apps/server/libs/auth/src/modules/mfa/mfa.dto.ts:3-10`：DTO 只有 `trusted: boolean`，没有 code/challenge/assertion 字段。
- `apps/server/libs/auth/src/modules/mfa/mfa.service.ts:31-60`：`verifyMfaStatus` 仅调用
  `getIsCurrentUserMfaVerified(userId)`；`dto.trusted` 只被透传给 post-verification，**不参与任何密码学校验**。
- `apps/server/libs/identity/src/user_mfa/shared/user_mfa.shared.service.ts:66-76`：判据是
  `countEnabledMfaTypesByUserId(userId) >= methodsRequiredCount` ——「用户登记过 N 种 MFA」而不是「本次请求证明了其中一种」。
- `apps/server/libs/auth/src/modules/mfa/mfa.post.service.ts:37-52`：无条件把 `sys_user_device.trusted` 写成客户端传入值，
  事务提交后写 `AUTH:MFA:VERIFIED:<userId>:<deviceId>`，并轮换 RT（旧 jti 撤销、新 jti 回种）。
- `apps/server/libs/guards/src/guards/mfa.guard.ts:58-81`：全站 MFA 闸门只认 `user.mfaSetup`、AT 里的 `mfaVerified`、
  或上面的 verified 缓存 —— 三者都被本端点直接满足。

**问题描述**

这不是「实现写漏了一个分支」，而是端点语义本身成立不了：它把「设备信任声明」和「第二因子验证」合并成了同一个写操作。
真正的 TOTP/WebAuthn 校验在 `apps/server/apps/api/src/modules/system/identity/mfa/totp.controller.ts:86-100` 等自助端点里，
但攻击者不需要走那里 —— 直接调用 `/auth/mfa/verify` 就能得到同样的 verified 缓存与 trusted 设备。
`backend/modules/auth.md` 把该端点描述为「登录后的设备可信声明」，恰恰说明这是被文档承认的设计，但它与 MFA 守卫共享同一个状态位，
在安全上等价于「把门锁的钥匙交给门铃」。

**影响 / 攻击场景**

1. 攻击者已拿到第一因子（口令喷射成功、OTP 拦截、会话窃取中的 AT + 同设备 cookie）。
2. 直接 `POST /auth/mfa/verify`，body `{ "trusted": true }`。
3. 得到：`sys_user.mfa_setup=true`、设备 trusted 30 天、`AUTH:MFA:VERIFIED` 缓存（TTL 等于 RT TTL）、新的 AT/RT。
4. 之后所有 `@WalnutAdminGuardMFA` 端点放行；即使 `trusted=false`，verified 缓存照样写入（见 AUTHZ-21）——
   设备是否被标记 trusted 只影响新 AT 的 `mfaVerified`，不影响缓存在该设备上的放行。

对「已经配置了 MFA 的账号」——也就是最需要保护的账号——该端点把第二因子降级为一句 JSON 布尔值。

**修复方向**

- 端点改为必须携带第二因子证明：TOTP/WebAuthn/备用码的校验结果，或由这些校验成功后签发的**短时一次性 ticket**（绑定 userId/deviceId/sid）；
- `trusted=false` 不写 verified 缓存；缓存 TTL 与会话/AT 绑定，不再等于 RT TTL；
- 或者直接下线该端点，让客户端只走 `totp/verify`、`webauthn/authenticate/verify`；
- 回归用例至少覆盖「只有第一因子 → 必须失败」「TOTP 成功 → 成功」「旧 code 重放 → 失败」。

**置信度**：高（端点、DTO、服务、缓存、守卫五处证据闭环；与调研篇 P0-1 的复核结论一致）。**已复核**：是。

---

### AUTHZ-02【P0·多端】无 `clientType` / `aud` 维度：四端共用同一套 token、会话与设备轴

**证据**

- `apps/server/libs/token/src/token.service.ts:59-80`：AT/RT 的签发只带 `{ jti, sid }`（RT）与业务快照（AT），
  没有 `aud`、`clientType`、`iss`；
- `packages/platform-any/contract/src/token.ts:6-27`：AT/RT payload 契约同样没有端维度字段；
- `apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts:20-51`：RT 行只有
  `jti / user_id / device_id / encrypted_token / expired_at / revoked`，无端类型；
- `apps/server/libs/identity/src/user_device/entity/user-device.entity.ts:27-32`：`link_type` 列存在（CHECK `user|admin|system`），
  但全仓无写入方（`grep linkType` 只命中实体与 DTO），默认值是 `system`；
- 全仓 `clientType` 在 server 业务代码中零命中（仅 TypeORM 依赖声明里有同名变量）；
- `apps/server/apps/api/src/modules/system/identity/user.me.controller.ts` 与 `auth` 各登录通道均不接受端类型入参。

**问题描述**

「谁在登录」只有 userId + deviceId，没有「从哪一端登录」。AT 一旦签发，在 admin-web、admin-desktop、miniapp、未来的
mobile-app 之间语义完全相同；权限集、会话策略、MFA 档位、审计字段都无法按端区分。
`user_device.link_type` 是为这个目标预留的字段，但从未被写入或消费，等于一个死列。

**影响 / 攻击场景**

- 桌面端复用浏览器 cookie 语义（`apps/desktop/src/main/loopback.ts:40-46` 只剥 Domain），服务端无法识别 desktop，
  也就无法对桌面端做更严/更宽的策略；
- 小程序/App 的 token 与 Web 完全同权：一旦未来用非 cookie 通道交付 RT，Web 的 token 可以直接在原生端使用，
  无法做「端级绑定」；
- 审计里只有 os/browser（`apps/server/libs/system/src/logs/auth/entity/log-auth.entity.ts:18-28`），没有端类型，
  事故复盘分不清「这是网页还是壳」。

**修复方向**：按计划 P1-2 把 `clientType` 写进登录入参、AT/RT claims、RT 行、审计与权限计算；`link_type` 同步落写入方，
或明确删除。端类型必须由**服务端可验证的信号**（签名端点/UA + 设备证明）推导，不能只信客户端自报。

**置信度**：高。**已复核**：是（线索 2 的延伸：`linkType` 未写入已单列在 AUTHZ-23）。

---

### AUTHZ-03【P0·多端】非浏览器端没有 RT 交付/刷新通道：RT 只有 HttpOnly cookie 一条路

**证据**

- `apps/server/libs/auth/src/modules/cookie/cookie.service.ts:16-21`：`setRTJtiCookie` 只写 `RT_JTI` cookie；
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:34-71`：refresh 只从 `RT_JTI` cookie 取 jti
  （`JwtRefreshGuard` 读 cookie，见 `refresh.guard.ts:19-31`）；
- `apps/server/apps/api/src/modules/auth/auth.controller.ts:48-79`：signout 同样以 RT cookie 为唯一凭据；
- `apps/server/libs/auth/src/dto/auth.dto.ts:14-24`：登录成功响应只有 `accessToken + sessionKey`，**不返回 RT**；
- `apps/miniapp/src/api/auth.ts:22-31`：小程序端自述两层服务端门槛（登录链不在 SignFree/CapFree 名单 + RT 是 HttpOnly cookie 无 cookie jar）；
- `apps/miniapp/AGENTS.md:85`（D23 / D24）：OPAQUE / RT 阻塞与登录路线，明确「不要降级明文口令」。

**问题描述**

RT 的交付与使用被写死为浏览器 cookie：没有 `X-Refresh-Token`、没有 body 交付、没有「一次性 refresh ticket」。
非浏览器端即便解决了 OPAQUE/WASM 与签名握手，也拿不到 RT、无法刷新、无法登出。

**影响 / 攻击场景**：小程序与原生 App 的登录链在服务端层面不可达（不是客户端工作量问题）。这也是「多端目标」被直接阻断的根因，
与 AUTHZ-02 一起构成 P1-4/P1-8 的前置。

**修复方向**：按计划 P1-4 增加 body/header RT 通道，端侧安全存储；刷新/登出共用同一套轮换与撤销语义；
RT 通道的选择必须与 clientType 绑定（cookie 只给 Web/桌面，header 只给声明的原生端），并加端级绑定校验。

**置信度**：高。**已复核**：是。

---

### AUTHZ-04【P0·安全】账号域混用：OTP/OAuth 自动注册落进后台 `sys_user` 与 visitor 角色轴

**证据**

- `apps/server/libs/identity/src/user/shared/user.shared.service.ts:39-54`：`createForAuthUser` 用
  `functionalRole.defaultRole` + `roleMode: SWITCH` 创建用户；
- `apps/server/db/seed/app_setting.json:83`：`app.functional.role` 的 `defaultRole` 是 visitor 的 uuid；
- `apps/server/db/seed/sys_role.json:43-51`：visitor 的 `data_scope` 是 5（SELF）；
- `apps/server/db/seed/app_setting.json:72`：邮件 OTP 的 `authEnable` 与 `newUserSignup` 都是 `"1"`（默认开启）；
- `apps/server/libs/auth/src/modules/otp/otp.service.ts:93-115`：新身份先判 `newUserSignup`，然后直接 `createForAuthUser` +
  `createIdentity`，没有 realm/租户/审批；
- `apps/server/libs/identity/src/user/entity/user.entity.ts:19-77`：`sys_user` 没有 `realm` 列；
- `apps/server/libs/guards/src/guards/permission.guard.ts:26-31`：visitor 白名单是「任意以 `:list` / `:read` 结尾的权限串」。

**问题描述**

C 端自助注册用户与后台管理员共用同一张 `sys_user`、同一套 `sys_role`、同一套部门/数据权限语义。
visitor 的「只读」不是用独立权限集实现的，而是权限守卫里的字符串后缀白名单；一旦 roleMode 或 guard 分支变化，
「只读」就不再成立（见 AUTHZ-06）。同时 visitor 能读到的 `:list/:read` 里包含**未被 RLS 覆盖的全局表**：
`sys_role`、`sys_menu`、`sys_device`、字典/语言/设置等（注册表与豁免清单见
`apps/server/apps/api/src/common/repository/data-scope.ts:81-127` 与 `:143-190`），其中设备列表含 IP、位置、硬件信息。

**影响 / 攻击场景**

- 默认配置下，任何能收邮件的人都能注册成 `sys_user`（visitor），进而读取角色定义、菜单/权限全集、设备清单等管理面元数据；
- 为 AUTHZ-06 提供了「默认 visitor 账号」这一前提（多角色越界场景）；
- 部门/数据权限对 C 端用户没有业务意义，却在 RLS 与 resolver 里被当成员工语义计算，长期会污染权限模型；
- 后台管理员与 C 端用户共用唯一约束、软删、回收站、审计等机制，运营上难以分治。

**修复方向**：按计划 P1-1 引入 `realm`（或独立 C 端用户表/账号体系），登录入口绑定 realm；visitor 不再作为「C 端默认角色」，
而是后台内的只读演示角色；C 端权限集与后台权限集分开计算。

**置信度**：高。**已复核**：是。

---

### AUTHZ-05【P0·安全】撤销与 root/visitor 判定依赖 AT 快照：禁用、移角色、封禁最多滞后一个 AT TTL

**证据**

- `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts:41-57`：JWT 校验只做「验签 + 过期 + 会话键存在」，
  **不查用户状态、不查实时角色**；
- `apps/server/libs/guards/src/guards/permission.guard.ts:66-72`：root 短路读 `user.roleNames[0]`（COMBINE）或
  `user.currentRoleName`（SWITCH），两者都来自 AT；
- `apps/server/libs/guards/src/guards/roles.guard.ts:51-57`：同样的快照短路；`:100-107` 的单角色分支在 SWITCH 下仍对
  `allRoleNames` 判 `includes`，不看当前角色；
- `apps/server/libs/token/src/token.service.ts:92-108`：`roleIds/roleNames/currentRole/currentRoleName/mfaSetup` 全部写进 AT；
- `apps/server/libs/system/src/role/shared/role.shared.service.ts:43-70`：`/auth/permissions` 的计算确实按实时 membership 过滤，
  但 guard 侧读的是缓存/快照，二者不同源；
- `apps/server/libs/system/src/role/repo/role.repo.service.ts:62-68`：`findByIds` 没有 `order`，`roleNames[0]` 的顺序由数据库返回顺序决定；
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts:108-135`：`switchRole` 只失效 data-scope，不动权限缓存。

**问题描述**

「撤销」的生效点被拆成三处：JWT 层只看会话键；权限 guard 看 Redis 权限缓存（TTL = AT TTL）；角色/root 短路看 AT 快照。
管理员移除角色、禁用用户、封禁设备之后，旧 AT 在剩余 TTL 内仍然通过 JWT；如果权限缓存尚未过期，还会继续通过权限守卫。
root 的判定尤其危险：`roleNames[0]` 依赖未定义顺序，且「移除 root 角色」不会让旧 AT 里的 `roleNames` 消失。

**影响 / 攻击场景**

- 事故响应时「已禁用账号」仍可操作最长一个 AT TTL（配置值决定，通常 15 分钟）；
- 被移除 root 的账号在窗口内仍享受 root 短路；
- `findByIds` 无排序让 `roleNames[0]` 在不同数据库/不同查询计划下可能变化，导致 root/visitor 短路时灵时不灵；
- 与 AUTHZ-06 叠加：快照里的 roleMode/roleNames 正是提权链要利用的字段。

**修复方向**：按计划 P0-2 引入 `authzVersion`（角色/状态/改密/全端登出时 INCR，JWT 校验比对）+ live membership 判定；
P0-5 给 `findByIds` 显式排序；root/visitor 不再读快照。

**置信度**：高。**已复核**：是（线索 5 + 12 合并；`findByIds` 无排序为本次补充证据）。

---

### AUTHZ-07【P0·安全】用户更新可把 root/developer 写进 junction：create 拦了，update 没拦

**证据**

- `apps/server/libs/identity/src/user/services/user.crud.service.ts:34-41`：create 检查
  `dto.roles?.some(id => WalnutAdminConstSafeRoleId.includes(id))` 并拒绝；
- 同文件 `:80-95`：update 直接 `sysUserBasicRepo.update(id, dto, em)`，**没有 safe-role 检查**；
- `apps/server/libs/identity/src/user/user.basic.repository.ts:77-103`：`roles !== undefined` 时整组替换 junction，
  并校正 `current_role_id`；
- `apps/server/libs/const/src/role/index.ts:12-23`：safe role id = root + developer；
- `apps/server/apps/api/src/modules/system/user/dto/user.dto.ts:136-139`：`SysUserDTOUpdateRequest` 接受任意 `roles: uuid[]`；
- `apps/server/apps/api/src/modules/system/identity/user.controller.ts:71-85`：update 只要求 `system:user:update`；
- `apps/server/db/seed/sys_role.json:23-24`：root 角色 uuid 在公开 seed 中可直接读到。

**问题描述**

create 把 root/developer 当作「不可由普通管理员授予」的安全角色，但 update 的整组替换路径完全绕过了这个判据。
`system:user:update` 是一个常见的委派权限（编辑用户资料/状态），持有者可以对**自己**（RLS SELF 允许改本人行）或
数据权限内的任意用户追加 root。junction 不是 RLS 注册表（`data-scope.ts:201-203` 明确豁免），写入不受行级限制。

**影响 / 攻击场景**

- 低权限管理员（或通过其他路径拿到 `system:user:update` 的账号）`PATCH /system/user/update/{self}`，body 里带上 root 角色 uuid；
- 刷新 AT 后 `roleNames` 含 `root`，权限/角色守卫的 root 短路生效；
- 若 root 角色 uuid 未知，可先用 `system:role:list`（visitor 白名单也放行）或读公开 seed 获得；
- 即使不加 root，加 developer（同样在 safe 列表）也可能获得高权限。

**修复方向**：把 safe-role 判据下沉到 repository/service 的**所有**写路径（create/update/recover/批量导入），
而不是只在 create 的 DTO 层；同时增加「操作者角色 ≥ 目标角色」的层级校验；对 root 的授予要求二次认证与审计事件。

**置信度**：高（代码路径完整；未实际发请求）。**已复核**：是（新发现）。

---

## 2. P1（架构/一致性，升级时会反噬）

### AUTHZ-06【P1·安全】visitor 的「全菜单」特例 + 守卫不看当前角色：COMBINE 部署下多角色用户可拿到全权限（条件 P0）

> 编号说明：本条初版按 P0 记录，二次复核发现触发前提比初版窄：`setPermissions` 对 visitor 跳过写缓存，visitor-only 账号走不通；
> 且需要「有效 roleMode = COMBINE + 多角色 + visitor 排在首位」。改为 P1，并在正文写清前提；编号保留以避免与批次映射/引用断链。

**证据**

- `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:133-142`：`primaryRole === Role.VISITOR` 时
  `findAllMenus()` —— **visitor 被当成「拥有全部菜单」**；`:205-207` 把全部菜单的 `meta.permission` 变成权限串；
- `apps/server/libs/guards/src/guards/permission.guard.ts:66-94`：visitor 白名单只在
  `roleMode === SWITCH && currentRoleName === VISITOR` 时生效；当前角色不是 visitor 时，SWITCH 分支也不做「只给当前角色权限」的过滤；
- 同文件 `:97-132`：其余路径只检查 `allPermissions.includes(payloadPermission)`，没有角色/当前角色过滤；
- `apps/server/libs/cache/src/service/permissions.cache.ts:30-38`：`setPermissions` 对
  `currentRoleName === VISITOR` **直接跳过写缓存** —— 这是目前唯一挡住「visitor-only 直连提权」的偶然缓解；
- `apps/server/libs/cache/src/service/appSettings.cache.ts:282-296`：零配置兜底 `globalValue = COMBINE`；
  seed 是 `switchable`（`apps/server/db/seed/app_setting.json:83`）；
- `apps/server/libs/system/src/role/repo/role.repo.service.ts:62-68`：`findByIds` 无 `order`，`roleNames` 顺序由数据库返回顺序决定；
- `apps/server/apps/api/src/modules/system/identity/user.me.controller.ts:68-97`：`switchRole` / `switchRoleMode` 都没有权限装饰器；
  `switchRole` 在 row roleMode=SWITCH 时可在 junction 内自由切换，`switchRoleMode` 可直接写 `combinable`；
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts:108-135`：`switchRole` 只失效 data-scope，不清权限缓存。

**问题描述**

菜单服务把「visitor」解释为「看全部菜单（含全部权限串）」；权限守卫则把 visitor 的白名单绑定在
`roleMode === SWITCH && currentRoleName === VISITOR` 上。两处语义只在「当前角色是 visitor」时勉强对齐；
一旦当前角色是别的角色，守卫既不执行 visitor 白名单，也不限制「只用当前角色的权限」——它只检查缓存里的权限串。

复核后，**visitor-only 账号的直连链路不成立**：`setPermissions` 见到 `currentRoleName === VISITOR` 就不写缓存，
后续 COMBINE 路径因空缓存直接 40105。要走通必须同时满足：

1. `app.functional.role` 的有效 roleMode 为 **COMBINE**（零配置默认即 COMBINE；seed 的 `switchable` 下
   `getCoreMenus` 只取 `currentRole`，不包含 visitor，因此 seed 默认配置不受影响）；
2. 用户 junction 里**同时有 visitor 与至少一个业务角色**，且 `findByIds` 的返回顺序把 visitor 排在 `roleNames[0]`；
3. 当前角色是业务角色（不是 visitor）：row roleMode 为 SWITCH 时可用自助 `switchRole` 切换（目标在 junction 内即可），
   否则由管理员配置；当前角色是 visitor 时 `setPermissions` 会跳过、链路断掉。

注意：满足条件 1-3 时**不需要**把 roleMode 改成 combinable。守卫的 SWITCH 分支对「非 visitor 当前角色」同样不做
当前角色过滤，缓存里有全权限就放行；`switchRoleMode` 的自助只是另一个放大器（让用户能主动选择 COMBINE 分支），
不是本链的必要条件。

**影响 / 攻击场景**

满足条件时，`/auth/permissions` 以 `primaryRole=visitor` 计算出全菜单 → 全权限串写入缓存；权限守卫因当前角色不是 visitor
而不执行白名单，只做字符串包含判断 → 任意 `@HasPermission` 端点通过。
典型场景：一个 C 端 OTP 用户（默认 visitor）被授予某个只读/业务角色，在 COMBINE 部署下，他获得的不只是该业务角色，
而是**全站权限**（包括 create/update/delete 角色、菜单、字典、设备等）。影响面大于「多给了一个角色」本身，
但起点是已有多角色绑定的账号，且受 `findByIds` 顺序影响，因此定级 P1（条件满足时等同 P0）。

**修复方向**

- visitor 不再被菜单服务特殊化为「全菜单」；只读能力用独立权限集/只读角色表达，不用 `:list/:read` 后缀通配；
- 权限守卫按「当前角色」过滤权限（SWITCH 下只认 currentRole，COMBINE 下才合并），visitor 规则与 roleMode 解耦；
- `setPermissions` 的 visitor 分支改为「写 visitor 权限集」而不是「不写」（当前跳过是隐式缓解，不是设计）；
- `switchRole` / `switchRoleMode` 加权限点/策略；授权判定改为 live membership + 当前角色的单一 PDP；
- 回归用例：「visitor-only 不得通过任何写权限」「visitor + 业务角色在 COMBINE 与两种 `findByIds` 顺序下都不得获得全菜单」。

**置信度**：中高（静态链路可证，但依赖配置、多角色前提与 `findByIds` 顺序；需运行时确认）。**已复核**：是（新发现；初版 P0 判定已按复核下调）。

---

### AUTHZ-08【P1·安全】OTP 链路未闭环：明文日志、验码不限次、非原子消费、purpose 未绑定、发送先于注册校验

**证据**

- `apps/server/libs/auth/src/modules/otp/otp.strategy.ts:32`：`logger.log(\`validate: ${type} - ${identifier}, ${verifyCode}\`)`
  —— **info 级**日志直接打验证码；
- `apps/server/libs/cache/src/service/verifyCode.cache.ts:20-22`、`:50-51`：写入验证码时 `logger.debug` 也带 `verifyCode`；
- `apps/server/libs/auth/src/modules/otp/shared/otp.shared.service.ts:134-179`：`verifyCode` 只读缓存/阿里云结果，
  **没有尝试次数、失败计数、锁定**；
- 同文件 `:184-186`：`removeVerifyCode(identifier)` 只删 visitor 键；
  auth-user 键（`verifyCode.cache.ts:23-27`）没有任何删除调用方；
- `apps/server/libs/auth/src/modules/otp/otp.service.ts:140-152`：验证码删除在 `authWithOtp` 的 `finally`；
  若 `validateIdentity`（strategy 内、更早）抛错，根本走不到这里；
- `apps/server/libs/auth/src/modules/otp/otp.controller.ts:46-56`：只有 `send` 挂动态 throttle；
  `:58-93` 的 `verify` 没有 `@OtpDecoratorThrottle`，只有全局 IP 限流；
- `apps/server/libs/auth/src/modules/otp/dto/otp.dto.ts:12-22`：`OtpSendDTO/OtpVerifyDTO` 只有 `type/identifier/verifyCode`，
  **没有 purpose/scene**；缓存键只有 `userId + identifier`，为 A 用途发的码可被 B 用途消费；
- `apps/server/libs/auth/src/modules/otp/otp.service.ts:133-135`：`sendVerifyCode` 不检查 identifier 是否已注册/是否允许注册，
  注册校验要等到验码后的 `validateIdentity`；
- `apps/server/apps/api/src/modules/system/identity/user_identity.controller.ts:92-113`：身份绑定的 `check` 端点
  **没有任何 throttle**，却会触发验证码发送；
- `apps/server/libs/sms/src/sms.processor.ts:24-30`：欢迎短信 job 只 `logger.log(phoneNumber)`，是 stub。

**问题描述**

OTP 是登录链里唯一「无密码」的凭据面，但它的消费语义没有闭环：码可以重复用、可以跨用途用、可以无限猜、可以读日志拿。
另外，`verifyCode` 对 SMS 走阿里云 `bizId`（一次失败即删 bizId，相当于一次尝试），对邮件走本地缓存（无限次尝试）——
两条通道的安全强度不一致。

**影响 / 攻击场景**

- 读日志的人可在 TTL（默认 300s）内直接登录；
- 邮件验证码 6 位、无失败计数：单 IP 受全局限流，但 `DEVICE_ID` 可通过 `/system/device/initial` 轮换（限 4 次/分），
  失败登录计数键是 `identifier:deviceId`（`apps/server/libs/security/src/risk/modules/failedLogin.service.ts:41-44`），
  轮换设备即可稀释计数；分布式 IP 下可对验证码做在线枚举；
- 绑定/敏感操作的码用后不删，TTL 内可再次使用；
- 发送先于注册校验 → 关闭注册后仍可被用来刷短信/枚举号码是否已注册；
- 欢迎短信 stub 让 OTP 新用户收不到产品承诺的欢迎消息（功能缺口）。

**修复方向**：按计划 P0-7 做闭环：删日志（含 cache debug）、验码加尝试次数/锁定、原子 get-and-delete、
`removeVerifyCode` 覆盖 user 维度、验证码绑定 purpose/scene、发送前做注册/频率校验；顺带统一 SMS/邮件两条通道的尝试语义。
身份绑定的 `check` 与 OTP `send` 共用同一个发送限流器。

**置信度**：高。**已复核**：是（线索 6 全部确认；新增「cache debug 日志」「身份 check 无 throttle」「bizId 一次性」三处证据）。

---

### AUTHZ-09【P1·安全】OPAQUE 注册/忘记密码半成品；`register/finish` 可在不再认证的情况下替换登录口令

**证据**

- `apps/server/libs/auth/src/modules/opaque/opaque.module.ts:6`：`// TODO 还差注册和忘记密码流程`；
- `apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts:175-215`：
  `register/start|finish` 是**登录态**的「补挂/替换口令」，不是匿名注册；
- `apps/server/libs/auth/src/modules/opaque/core/opaque.core.service.ts:450-500`：`finishRegister` 按 `userId` upsert
  password identity，**不校验旧口令、不要求敏感操作认证、不撤销其他会话**；
- 同文件 `:502-578`：`finishChangePassword` 同样 upsert，但 controller 在改密后会调用
  `signoutService.doSignout(..., { trigger: 'security-policy', revokeReason: 'updatePass' })`；
- `packages/platform-any/contract/src/routes.ts:5-40`：只有 login/change-password 常量，**没有 register/forget 常量**；
- `apps/server/db/seed/app_setting.json:115-116`：`app.auth.opaque` 的 `register` 默认 `"1"`。

**问题描述**

「注册」在服务端是「已登录用户设置/替换口令」；「忘记密码」只有管理员重置与锁屏密码验证，没有自助找回。
更关键的是：`register/finish` 不需要旧口令，也不触发全端下线 —— 一个拿到 AT 的攻击者（且已过 MFA/设备信任）可以静默设置新口令，
并把原会话留着，形成持久化后门；而正常的 `change-password` 反而会踢掉所有会话。

**影响 / 攻击场景**：会话被短暂窃取 → 攻击者补挂口令 → 原主改密也未必能立刻发现（没有通知/审计语义）；
口令身份被替换后，原口令失效；忘记口令且无其他身份的用户只能等管理员。

**修复方向**：按计划 P1-9 明确匿名注册与忘记密码路线；`register/finish` 至少要求「旧口令或敏感操作认证」，
并与 `change-password` 一样撤销全端会话；补 contract 常量；对 `register` 的开启状态加审计。

**置信度**：高。**已复核**：是。

---

### AUTHZ-10【P1·安全/隐私】Google FedCM 半成品：永远自动注册、无邮箱复用/绑定、默认关闭、ID Token 全量入日志

**证据**

- `apps/server/libs/auth/src/modules/google/google.service.ts:31-70`：`validateGoogle` 无条件走
  `getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser`，TODO 明确「未做同邮箱复用 + identity/oauth 绑定」；
- `apps/server/apps/api/src/modules/auth/modules/google/google.controller.ts:27-45`：`defaultClosed: true`，
  未配置即 50301；
- `apps/server/libs/auth/src/modules/google/google.strategy.ts:89-103`：`logger.log(\`validate: ${JSON.stringify(ticket)}\`)`
  —— 把完整 ID Token payload（email/name/sub/picture 等 PII）写进日志；
- 同文件 `:26-46`：JWKS 只在构造函数里 `importJWK` 一次，没有 kid 未命中后的刷新重试；
- 同文件 `:77-80`：只校验 issuer/audience，**不校验 `email_verified`**。

**问题描述**：Google 登录要么关闭，要么一开就为每个 Google 账号新建一个本地用户；同一邮箱的既有用户不会被复用，
也不会生成 `user_identity` / `user_oauth` 绑定。启用后会产生重复账号、错误的默认角色与无法合并的权限。

**影响**：半交付状态；启用即账号膨胀；PII 进日志；密钥轮换后需重启才能恢复登录；未校验 `email_verified` 时
对非 Gmail 邮箱的账号可信度不足。

**修复方向**：按计划 P1-10 补同邮箱复用 + `user_identity`/`user_oauth` 绑定，移除 `defaultClosed`；或彻底下线端点与配置。
日志只打 `sub` 的摘要；JWKS 加 kid miss 刷新；校验 `email_verified === true`。

**置信度**：高。**已复核**：是。

---

### AUTHZ-11【P1·安全】`GET /auth/keys` 无权限点：任意登录用户可取 vendor key

**证据**

- `apps/server/apps/api/src/modules/auth/auth.controller.ts:81-91`：只有 `@WalnutAdminDecoratorEncryptResponse('B')`，
  **没有 `@WalnutAdminDecoratorHasPermission`**；
- `apps/server/libs/auth/src/auth.service.ts:40-46`：返回 `vendor.baidu` 配置值；
- `apps/server/libs/guards/src/guards/permission.guard.ts:48-54`：没有权限元数据时 guard 直接 `return true`
  （仅打 warn），所以 visitor 也能调用；
- 对照 `packages/platform-any/contract/src/permissions.ts` 的权限全集里没有对应的 `auth:keys` 权限码。

**问题描述**：vendor key 属于服务端配置，不属于「登录即可见」的前端配置。它的暴露面没有任何权限/角色/审计约束，
且响应只做了 RSA 信封加密（客户端能解），不构成访问控制。

**影响**：任何登录用户（包括 visitor / OTP 自助注册用户）可拿到百度 AK；若该 AK 有配额/计费/调用权限，可被滥用。
这也是「无授权覆盖门禁」的现成例子。

**修复方向**：加权限点（例如 `app:key:read` 之外的独立 `auth:keys:read`）并限制到 root/developer；补审计事件；
或把 vendor key 改为服务端代理调用，不下发。

**置信度**：高。**已复核**：是。

---

### AUTHZ-12【P1·架构】权限与菜单强耦合，且没有授权覆盖门禁：漏挂 `@HasPermission` 即默认开放

**证据**

- `packages/platform-any/contract/src/permissions.ts:1-25`：权限码的来源被定义为「controller 里的真实装饰器」，
  没有独立 permission/resource 表；
- `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:205-207`：权限串来自 `sys_menu.meta.permission`；
- `apps/server/libs/guards/src/guards/permission.guard.ts:48-54`：无元数据 → 放行（warn）；
- `apps/server/apps/api/test/architecture/` 下的 drift spec 清单里没有「controller 权限覆盖」扫描
  （现有的只有 guard 顺序、模块图、repo-global 等）；
- 现成缺口：AUTHZ-11 的 `/auth/keys`、`user.me` 的 roleMode/role 切换端点。

**问题描述**：新增一个纯 API 权限必须造一条 `element` 菜单行；反过来，新增 controller 时漏挂权限装饰器不会红，
默认对所有登录用户开放。多端场景下，同一个权限串也无法按端差异化。

**影响**：权限面靠人肉纪律维持；菜单表承担了 UI 元数据 + 权限载体两种职责；无法做「资源级权限」和「端级权限集」。

**修复方向**：按计划 P2-1/P2-5 引入 AuthorizationProvider 与（可选的）独立权限表；按 P0-3 增加 drift spec：
扫描所有 controller handler，非 Public/豁免项必须有权限元数据，豁免项登记 owner/reason/到期日。

**置信度**：高。**已复核**：是。

---

### AUTHZ-13【P1·安全】JWT 单对称密钥、无 `kid`/轮换；refresh 策略未钉算法

**证据**

- `apps/server/libs/token/src/token.service.ts:31-33`、`:45-47`：access/refresh 各一把 `configService.get(...secret)`，
  没有 key ring、没有 `kid`；
- 同文件 `:59-80`：签发不带 `kid`，验签只认单一 secret；
- `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts:28-38`：AT 侧显式 `algorithms: ['HS256']`；
- `apps/server/libs/auth/src/modules/refresh/refresh.strategy.ts:12-21`：RT 侧**没有** `algorithms`，且
  `ignoreExpiration: true`（过期由 PG 行兜底，可接受，但算法白名单缺失）。

**问题描述**：对称密钥泄露只能靠「全量换 secret + 所有会话失效」处置，无法平滑轮换；没有 `kid` 就无法做
「新旧密钥并存」的灰度。RT 策略少了 AT 已经加上的算法钉死，属于纵深不一致（实际可利用性低，因为仍需 secret 才能伪造）。

**影响**：密钥事故的恢复成本高；轮换窗口内无法验证旧 token；审计上无法知道 token 由哪把 key 签发。

**修复方向**：引入 key ring（`kid` + 多 secret），签发写 `kid`，验签按 `kid` 选 key；给 refresh 策略补 `algorithms: ['HS256']`；
轮换流程写进运维文档。

**置信度**：高。**已复核**：是。

---

### AUTHZ-14【P1·一致性】AT 声明膨胀且是登录快照：`roleIds/roleNames/currentRole/mfaSetup` 与实时 membership 双源

**证据**

- `packages/platform-any/contract/src/token.ts:6-20`：AT 里带 `roleIds/roleNames/currentRole/roleMode/currentRoleName/mfaSetup/mfaVerified`；
- `apps/server/libs/token/src/token.service.ts:92-108`：这些字段在登录/刷新时一次性写入；
- `apps/server/libs/guards/src/guards/{permission,roles,mfa}.guard.ts`：分别读其中不同子集；
- `apps/server/libs/system/src/role/shared/role.shared.service.ts:43-70`：菜单计算又按实时 membership 过滤。

**问题描述**：同一事实有多个真源：AT 快照、Redis 权限缓存、`sys_user_role` 实时表、data-scope 描述符缓存。
不同 guard 读不同源，导致「为什么这个用户能访问」需要同时看四处。AT 体积也随角色数增长。

**影响**：授权推理困难；快照与实时状态漂移（AUTHZ-05）；客户端 decode AT 就能看到角色清单（信息暴露，非致命）。

**修复方向**：AT 只保留 `userId/sid/少量版本号`，角色/权限走实时或版本化缓存；与 P0-2/P2-1 一起做。

**置信度**：高。**已复核**：是。

---

### AUTHZ-15【P1·可用性/一致性】同设备重复登录 40109 拒绝且不替换；RT cookie 丢失会锁死；无 replaced 语义

**证据**

- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:342-401`：`generateRefreshToken` 先查现役行，
  存在即抛 `DuplicateSignIn`（40109）；并发首插由部分唯一索引兜底（`:395-400`）；
- `apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts:12-19`：`uq_rt_active_device_user` 只约束
  「未撤销行恰一行」；
- `apps/server/libs/auth/src/modules/shared/shared.service.ts:33-58`：先建 Redis 会话，再生成 RT；40109 时事务回滚但 Redis 键留下；
- 全仓没有「新登录替换旧会话」的策略分支，也没有 `replaced` 语义/通知。

**问题描述**：同一浏览器清掉 cookie、换隐私窗口、或 RT cookie 丢失后，用户再次登录会被 40109 拒绝，必须等 RT 过期
（默认 24h）或让管理员踢设备。这不是安全策略，而是可用性缺陷；同时每次失败登录留下一个孤儿会话键（见 AUTHZ-27）。

**影响**：用户自助恢复路径缺失；共享设备场景体验差；失败登录产生 Redis 垃圾与审计噪声。

**修复方向**：按计划 P1-3 把「拒绝/替换/共享」做成 client policy 配置；P1-4 让 RT 通道可恢复（body/header 或一次性 ticket）；
至少提供「当前设备重新登录即替换旧会话」的受控分支，并写 `replaced` 事件。

**置信度**：高。**已复核**：是。

---

### AUTHZ-16【P1·架构】RT 行没有 `session_id`：会话与 RT 只靠 RT JWT 内的 `sid` 弱关联

**证据**

- `apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts:20-51`：列里没有 `session_id`；
- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:308-323`：轮换时 `sessionId` 只进新 RT 的 JWT 载荷，
  不落行；
- `apps/server/libs/auth/src/modules/session/session.service.ts:69-71`：会话键是
  `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，与 RT 表是两套存储；
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:58-63`：sessionId 来自 `req.RT.sid`。

**问题描述**：要撤销「某一台设备上的某一个会话」，只能按 `(userId, deviceId)` 整组撤；RT 行无法直接按 sid 查/删；
会话键与 RT 行可能一边有一边无（AUTHZ-27）。审计也无法把一次刷新归因到具体 session。

**影响**：会话管理 API（P1-5）没有数据基础；事故处置只能整设备踢；孤儿/漂移难以发现。

**修复方向**：按计划 P0-4 给 RT 行加 `session_id`（新行必填，旧行可空），撤销 RT 时联动会话，refresh 时从 RT JWT 回填；
补一致性巡检/单测。

**置信度**：高。**已复核**：是。

---

### AUTHZ-17【P1·安全】管理端按 id 操作用户：清密/重置锁屏绕过数据权限天花板；设备视角可反查任意用户

**证据**

- `apps/server/apps/api/src/modules/auth/modules/opaque/admin/opaque.admin.controller.ts:27-78`：密码更新/清空按 body 里的
  `id` 操作，只要求 `system:user:pass:update` / `system:user:pass:clear`；
- `apps/server/libs/auth/src/modules/opaque/admin/opaque.admin.service.ts:39-78`：`clearPassword` 直接按 userId 查/删
  `sys_user_identity`（该表在 RLS 豁免清单，`data-scope.ts:175-179`），不校验目标是否在操作者数据权限内；
- `apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts:247-266`：`PUT reset/:userId` 只要求
  `system:user:lock:reset`；`apps/server/libs/identity/src/user_lock/shared/user_lock.shared.service.ts:318-328`
  直接更新该用户全部设备锁状态（`sys_user_device` 同样是 RLS 豁免表）；
- `apps/server/libs/identity/src/user_device/shared/user_device.shared.service.ts:48-53`、`:133-140`：
  `getAllUsersByDeviceId` 走 `withWalnutSystemManager`，设备视角用户列表不受部门天花板约束（注释自述是设计取舍）；
- `apps/server/libs/identity/src/user/repo/user.repo.service.ts:71-75`：`findUserByUserId` 无 em 时开 system 事务。

**问题描述**：lead 15 的原始表述是「`findUserByUserId` 走 system 通道，改密/清密/重置锁屏可越出部门天花板」。
复核后要**部分修正**：密码更新在 `finishChangePassword` 传了 `ctx.em`，`sys_user` 的 RLS 会拦住天花板外的目标；
但**清密**与**重置锁屏**操作的是 RLS 豁免表，确实不受限；`startChangePassword`（无 em）仍会泄露目标存在性。
设备→用户的反查是显式设计取舍，但结果是「有设备权限的人能看到任意设备上的任意用户」。

**影响**：持有 `pass:clear` / `lock:reset` 的受限管理员可以对 root 或部门外用户执行操作（清口令 = 账号被强制降级为其他登录方式；
重置锁屏 = 绕过用户的锁屏保护）；设备管理员可枚举任意设备的用户归属。没有「操作者角色 ≥ 目标角色」的校验。

**修复方向**：按计划 P2-4 引入 `requireUserInScope(actor, targetUserId)`，对 `system` 通道做显式豁免登记；
对 safe 用户（root/developer）与高角色目标增加二次认证/审批；设备→用户的反查至少要求目标用户可见或加审计。

**置信度**：中高（清密/锁屏路径确定；改密路径受 RLS 限制，已在文中修正）。**已复核**：是（部分确认）。

---

### AUTHZ-18【P1·架构】没有 per-client 安全档位：Sign/CAP/Device 默认对所有端点开启

**证据**

- `apps/server/apps/api/src/app/app.module.ts:97-155`：全局 APP_GUARD 链固定为 IP → Security → Device → Risk → CAP → JWT →
  Risk → CAP → MFA → Sign → Lock；`techniques/tech.module.ts:32-37` 再挂 Throttler；
- `apps/server/libs/guards/src/guards/sign.guard.ts:80-181`：非 `SignFree` 端点一律要求 RSA 握手 + 时间戳 + nonce + sign ticket + HMAC；
- `apps/server/libs/guards/src/guards/device.guard.ts:80-170`：非 `DeviceFree` 端点一律要求服务端签发的 deviceId cookie；
- 全部判据里没有 clientType/端策略分支。

**问题描述**：安全档位是「端点级开关」（Free 装饰器），不是「端 × 端点」策略。小程序/原生 App 要么实现整套浏览器安全栈
（RSA 握手、cookie、签名），要么被排除。桌面端能过是因为它复用了浏览器语义 + UA token，而不是因为有一套 desktop 档位。

**影响**：多端接入成本极高；为接入而加 `SignFree` 会连带削弱 Web 的安全面（同一端点无法按端区分）。

**修复方向**：按计划 P1-3/P1-7 建 client policy（realm × clientType），声明每端需要的 Device/Sign/CAP/MFA 档位；
首方原生端用设备证明 + 简化签名，不降级为无签名。

**置信度**：高。**已复核**：是。

---

### AUTHZ-19【P1·安全】生产 `SameSite=None` + 无 CSRF token：refresh/signout 可被跨站触发

**证据**

- `apps/server/libs/cookie/src/cookie.service.ts:50-61`：prod 默认 `sameSite: 'none'`、`domain: .<pkg.config.domain>`；
- 同文件 `:35-48`（dev lax）、`:77-83`（stage lax）；
- `apps/server/apps/api/src/modules/auth/auth.controller.ts:48-79`：signout `JwtFree + SignFree`，只凭 RT cookie；
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:34-48`：refresh `JwtFree + SignFree`，只凭 RT cookie；
- 全仓没有 CSRF token / double-submit / Origin 校验的登录链实现。

**问题描述**：`SameSite=None` 是为了 OAuth 回调跨站，但它同时让 `/auth/refresh`、`/auth/signout` 接受跨站请求。
由于这两个端点都不要求签名，跨站表单即可触发登出或强制轮换 RT。响应虽然读不到（同源策略），但副作用已经发生。

**影响**：登出 CSRF（强迫退出）、刷新竞争（多标签页/跨站触发导致 RT 轮换竞争，放大 AUTHZ-15 的 40109/40102）；
当前没有「跨站改密/改绑」的 cookie 端点，所以危害有边界，但一旦新增 cookie 化的敏感端点就会升级。

**修复方向**：Web 端改用 `SameSite=Lax`（同站部署不需要 None）；OAuth 回调需要的跨站场景单独用 state + 短时 ticket，
不要全局放宽；或加 double-submit CSRF token，并在 refresh/signout 校验 Origin/Referer。

**置信度**：中高（配置与端点确认；实际跨站行为需浏览器/部署验证，见第 7 节）。**已复核**：是（部分确认）。

---

### AUTHZ-20【P1·安全】AT + sessionKey 存在 localStorage；小程序明文 storage

**证据**

- `apps/admin/src/store/modules/user/access-token.ts:21-44`：AT 通过 `useAppStorageAsync` 持久化；
- `apps/admin/src/store/modules/app/app-security.ts:50-55`、`:106`：RSA 私钥与 `sessionKey` 同样持久化；
- `packages/platform-web/client/src/persistent/storage/localStorage.ts:1-23`：底层就是 `window.localStorage`；
  `packages/platform-web/client/src/persistent/enhance/sync.ts:1-54` 的「加密」是客户端内置密钥的对称加密，不构成安全边界；
- `apps/miniapp/src/api/auth-token.ts:45`、`:111`：`wx.setStorageSync` 明文存 AT/session；
- `apps/miniapp/AGENTS.md:85`：小程序侧已承认安全存储缺失。

**问题描述**：`sessionKey` 是双因子签名的根密钥（服务端只存 hash），与 AT 放在同一个可被 XSS 读取的存储里。
XSS 一次即可同时拿到「令牌 + 签名能力」，服务端的双因子签名对此不设防。

**影响**：XSS → 完整会话接管 + 可伪造任意签名的请求；持久化让影响跨标签页/跨重启。

**修复方向**：AT 只放内存，刷新靠 HttpOnly cookie；`sessionKey` 尽量放内存/WebCrypto 不可导出密钥；
小程序用端侧安全存储或短期 token + 服务端会话；CSP 与 XSS 防线同步加固。

**置信度**：高。**已复核**：是。

---

### AUTHZ-21【P1·一致性】MFA verified 缓存 TTL = RT TTL，且 `trusted=false` 也写缓存

**证据**

- `apps/server/libs/cache/src/service/mfa.cache.ts:28-33`：`setVerifiedCache` 的 TTL 取 `getRefreshTokenExpireSeconds()`；
- 同文件 `:67-72`：`touchVerifiedCache` 在每次 refresh 时把 TTL 再拉满；
- `apps/server/libs/auth/src/modules/mfa/mfa.post.service.ts:45-47`：无条件写 verified 缓存，不看 `trusted`；
- `apps/server/libs/guards/src/guards/mfa.guard.ts:70-78`：命中缓存即放行，不再要求任何因子。

**问题描述**：一次「验证」（实际上没有验证，见 AUTHZ-01）可以管 24 小时，并且随刷新无限续期；`trusted=false` 只影响设备信任，
不影响 verified 缓存。MFA 的「新鲜度」语义丢失。

**影响**：与 AUTHZ-01 叠加时，攻击者只需成功一次即可长期保持 MFA 通过；敏感操作（改密、清密）也不再要求重新证明第二因子。

**修复方向**：verified 缓存 TTL 绑 AT/会话（15 分钟级），敏感操作要求重新验证；`trusted=false` 不写缓存；
缓存键加入 sessionId，登出/踢设备时联动删除。

**置信度**：高。**已复核**：是。

---

### AUTHZ-22【P1·安全】无绝对会话上限、无最大设备数、无 RT reuse detection

**证据**

- `apps/server/libs/auth/src/modules/session/session.service.ts:84-93`：每次 refresh `expire` 到 RT TTL；
- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:317-321`：每次轮换把 `expiredAt` 重置为 now + RT TTL；
- `apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts:20-51`：没有 `absolute_expires_at`；
- 同文件 `:43-48`：只有 `revoked/revoke_reason`，没有 reuse 计数/告警；
- `generateRefreshToken` 按 `(userId, deviceId)` 建行，设备数没有上限。

**问题描述**：RT 是滑动过期，刷新一次续 24h，理论上可以无限续；设备数量无界；旧 jti 重放只返回 40102，
不会撤销该设备其他会话、不会告警、没有指标。被盗 RT 可以长期使用。

**影响**：令牌被盗后的暴露窗口无上限；无法通过指标发现「同一 RT 被两处使用」；设备列表无限增长。

**修复方向**：按计划 P1-6 加 `absolute_expires_at`；旧 jti 重放 → 撤销该设备全部会话 + 事件/指标；P1-3 加最大会话/设备数策略。

**置信度**：高。**已复核**：是。

---

### AUTHZ-23【P1·一致性】设备/ MFA 语义未定：TOTP unbind 自称伪需求、device trust 30 天硬编码、linkType 未使用、security-tab2 待移除

**证据**

- `apps/server/libs/identity/src/user_mfa/totp/totp.service.ts:344`：`TODO 伪需求 不存在解绑 只存在禁用和重新绑定`，
  但端点 `DELETE /system/user/mfa/totp/unbind` 存在（`totp.controller.ts:72-84`）；
- `apps/server/libs/identity/src/user_device/repo/user_device.repo.service.ts:41-50`：`trustedExpiredDays = 30`，注释 `TODO extract to config`；
- `apps/server/libs/identity/src/user_device/entity/user-device.entity.ts:30-32`：`link_type` 只有默认值，无写入/消费；
- `apps/server/apps/api/src/modules/system/identity/user.me.controller.ts:41-42`：`// TODO should remove` 的 `security-tab2` 仍在线；
- `apps/server/libs/identity/src/user_mfa/totp/totp.service.ts:347-360`：unbind 时把 `mfa_setup` 直接置 false（与 cron 收敛双写）。

**问题描述**：产品语义（禁用 vs 解绑 vs 重绑）没有拍板，端点却已上线；设备信任期是硬编码常量；`link_type` 是死列；
`security-tab2` 是待删端点。这些不是「大 bug」，但会让后续 P1-2/P1-3 的端/设备策略缺少确定语义。

**影响**：客户端不知道 unbind 后是否还能用备用码/是否要重新绑定；信任期不可配；设备语义无法按端扩展。

**修复方向**：按计划 P2-7 拍板并清理；device trust TTL 进配置；`linkType` 落写入方或删除；删除 `security-tab2` 并同步 API 类型。

**置信度**：高。**已复核**：是。

---

## 3. P2（可维护性 / 契约 / 边缘）

### AUTHZ-24【P2·契约】`sid` 在 AT 契约里可选，但实现处处必需

**证据**

- `packages/platform-any/contract/src/token.ts:7`：`sid?: string`；
- `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts:47-54`：`sid` 缺失 → 40101；
- `apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts:66-74`：显式判空并抛「AT 过期」；
- `apps/server/libs/guards/src/guards/sign.guard.ts:144-152`：`userSession.sid!` 非空断言参与双因子派生。

**问题描述**：类型说可选，运行时说必需。任何构造 AT 的新路径（测试、脚本、未来端点）漏 `sid` 时，
错误会在 guard 层以「AT 过期/签名失败」的形态出现，很难定位。

**修复方向**：AT 类型把 `sid` 改必填；签发处集中校验；guard 用显式错误码区分「缺 sid」与「过期」。

**置信度**：高。**已复核**：是。

---

### AUTHZ-25【P2·一致性】`switchRole` 不清权限缓存：旧角色权限最多残留一个 AT TTL

**证据**

- `apps/server/libs/identity/src/user/shared/user.shared.service.ts:108-135`：只 `dataScopeInvalidator.invalidateForUser`；
- `apps/server/libs/identity/src/user/services/user.crud.service.ts:85-91`：只有 `roles` 整组替换才清 `AUTH:PERMISSIONS`；
- `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:129-142`：权限计算依赖 `user.currentRole`（AT 快照）。

**问题描述**：切换当前角色后，权限缓存仍是旧角色的权限串；guard 只看缓存。客户端按注释需要「换新 AT」，
但在换 AT 之前，旧缓存仍然有效。

**修复方向**：`switchRole` 里清该用户全部设备的权限缓存；或把权限缓存键加入 currentRole 维度。

**置信度**：高。**已复核**：是。

---

### AUTHZ-26【P2·可观测/文档】审计没有 clientType；OpenAPI 只表达 JWT 的 Free，不表达 Device/Sign/CAP

**证据**

- `apps/server/libs/system/src/logs/auth/entity/log-auth.entity.ts:13-61`：字段只有 ip/location/os/browser/user/identifier/device/success/msg/type；
- `apps/server/apps/api/src/common/swagger/swagger.document.ts:30-63`：按 `JwtFree/JwtOptional` 注入 bearer 声明；
  Device/Sign/CAP 的 Free 元数据没有对应的文档表达；
- `apps/miniapp/src/api/auth.ts:8`、`:128-137`：错误码用的是 `@walnut/contract` 常量（**不是**本地枚举）。

**问题描述**：登录审计无法按端归因；OpenAPI 读者会以为「没有 security 就是完全不设防」，而实际上还有 Device/Sign/CAP/Risk/MFA。
线索 25 的「小程序错误码本地枚举」在复核中**证伪**：小程序用的是共享契约常量，本地 `AuthErrorCode` 只是 UI 层错误分类。

**修复方向**：审计加 clientType（与 P1-2 同批）；OpenAPI 在 tag/description 里补 guard 链说明或自定义扩展字段；
小程序错误分类文案与契约码做映射表。

**置信度**：高（审计/文档部分）；「本地枚举」证伪。**已复核**：是（部分确认）。

---

### AUTHZ-27【P2·健壮性】同设备重复登录失败留下孤儿 session

**证据**

- `apps/server/libs/auth/src/modules/shared/shared.service.ts:33-38`：先 `createAuthSession`（Redis 写，非事务）；
- 同文件 `:52-58`：再 `generateRefreshToken`；40109 由 `refresh.shared.service.ts:348-350` 抛出；
- `apps/server/libs/auth/src/modules/session/session.service.ts:109-150`：会话 TTL = RT TTL，没有补偿删除。

**问题描述**：40109 只回滚 PG 事务，Redis 里的 session 键留在原地直到 TTL。它不会被任何 AT 引用，
但会出现在会话统计/缓存巡检里，且与「同设备只有一个会话」的直觉不符。

**修复方向**：先抢 RT 行再建会话；或在捕获 40109 时补偿删除刚建的 session；加单测覆盖。

**置信度**：高。**已复核**：是。

---

### AUTHZ-28【P2·能力缺口】无 per-AT 吊销、无公开的会话管理 API

**证据**

- `packages/platform-any/contract/src/routes.ts:5-40`：`AuthRoutes` 没有 sessions 相关常量；
- `apps/server/apps/api/src/modules/auth/` 下没有 sessions controller；
- 现有「踢人」只有：设备列表 `force-quit`（`user_device.controller.ts:67-82`）、管理员封禁设备、改密全端下线（`signout.service.ts:267-289`）；
- AT 的吊销粒度是「会话键」：`session.service.ts:306-333` 只能按 user/device/session 删，但没有对外端点。

**问题描述**：用户无法自助查看/撤销「某一台设备上的某一个会话」；管理员只能整设备踢；AT 本身无法按 jti 吊销。
这是 P1-5 的能力缺口，也是「会话」作为一等对象的缺失。

**修复方向**：按计划 P1-5 加 `GET /auth/sessions`、`DELETE /auth/sessions/:sid`、`POST /auth/sessions/revoke-all`；
数据基础依赖 AUTHZ-16 的 `session_id`。

**置信度**：高。**已复核**：是。

---

### AUTHZ-29【P2·配置】OTP 布尔配置用 `!!` 强转：`"0"` 仍为真，与其它 guard 的 `+value === 1` 不一致

**证据**

- `apps/server/libs/auth/src/modules/otp/otp.setting.service.ts:50-80`：`getNewUserSignup` / `getAuthEnabled` / `getSendEnabled`
  都是 `!!config.xxx`；
- `apps/server/libs/guards/src/guards/functional.guard.ts:73-79`：使用 `+parsedMainData[detailKey] !== 1`；
- `apps/server/db/seed/app_setting.json:72`：seed 里这些值是字符串 `"1"` / `"0"`；
- `apps/server/libs/auth/src/modules/oauth/github/github.service.ts:108-110`：GitHub 用 `=== 0` 判关闭。

**问题描述**：同一份设置数据，有的地方按数字比较、有的按真值比较。管理员把 `authEnable` 写成字符串 `"0"` 时，
OTP 仍被视为开启；关闭注册/发送不生效。当前 seed 的 `"1"` 恰好掩盖了问题，但「关闭」路径是坏的。

**修复方向**：统一一个 `toSettingBoolean(value)`（只认 `1` / `"1"` / `true`），全仓设置读取走它；补一条「字符串 0 = 关闭」的测试。

**置信度**：高。**已复核**：是（新发现）。

---

### AUTHZ-30【P2·守卫语义】`roles.guard` 单角色分支在 SWITCH 下不看当前角色（潜在误放行）

**证据**

- `apps/server/libs/guards/src/guards/roles.guard.ts:105-108`：`if (typeof payloadRole === 'string') canNext = allRoleNames.includes(payloadRole)`；
- 同文件 `:93-102`：数组 + OR 在 SWITCH 下用的是 `user.currentRoleName`，与单角色分支口径不一致；
- 当前调用方都是数组 + OR（`health.controller.ts:30`、`deleted.controller.ts:61/101`、`log.operate.controller.ts`），
  所以目前是**潜在**问题。

**问题描述**：未来若有人写 `@HasRole(Role.ROOT)`，一个 SWITCH 用户即使当前角色是 visitor，只要 junction 里有 root 就会通过。
这与「switch 只激活当前角色」的产品语义冲突。

**修复方向**：单角色分支与数组 OR 分支统一：SWITCH 下用 `currentRoleName`，COMBINE 下用 `roleNames`；补单测。

**置信度**：高（代码语义；当前无触发点）。**已复核**：是（新发现）。

---

### AUTHZ-31【P2·安全】在线心跳接受「未过期但已撤销」的 AT，可伪造 userId 归属

**证据**

- `apps/server/apps/api/src/modules/app/monitor/user/user.controller.ts:59-93`：`POST state` 用
  `tokenService.verifyAccessToken` 只验签 + 过期，注释自述「会话键存在性由其它端点把关」；
- 对照 `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts:41-57`：HTTP 侧还有会话键校验；
- `apps/server/libs/auth/src/modules/session/session.service.ts:306-333`：踢人/登出会删会话键。

**问题描述**：被踢下线/已登出的 AT 在过期前仍能通过心跳的身份声明，把受害者的 userId 写进攻击者的 monitor 行
（F-47 已修「匿名自报」，但撤销态仍可自报）。

**影响**：在线列表伪造/污染、误导管理员对「谁在线」的判断；不涉及数据写（除 monitor 行）。

**修复方向**：心跳也校验会话键（payload.sid + deviceId），或只信任服务端签发的短时 monitor ticket。

**置信度**：高。**已复核**：是（新发现）。

---

### AUTHZ-32【P2·半成品】`user_oauth` 只有表与空壳 controller：C 端无法自助绑定/解绑 OAuth

**证据**

- `apps/server/apps/api/src/modules/system/identity/user_oauth.controller.ts:1-9`：空 controller，只保留路由前缀；
- `apps/server/libs/identity/src/user_oauth/`：实体/仓库存在，绑定只在 GitHub/Gitee 登录时创建；
- `packages/platform-any/contract/src/routes.ts:52`：`USER_OAUTH` 前缀仍导出给前端。

**问题描述**：OAuth 绑定没有管理面；用户无法查看/解绑第三方账号；前端的路由前缀是死端点。

**修复方向**：实现绑定列表/解绑（要求敏感操作认证），或删除 controller 与 contract 常量，避免半成品。

**置信度**：高。**已复核**：是（新发现）。

---

## 4. 已知线索逐条复核（1–27）

> 口径：**确认** = 与代码一致；**部分确认** = 主体成立但有关键修正；**证伪** = 与代码不符。每条给一句话依据。

| #   | 线索                                                                                        | 结论                       | 依据 / 修正                                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `/auth/mfa/verify` 只校验已启用类型数，DTO 只有 `trusted`                                   | 确认                       | 五处证据闭环，见 AUTHZ-01；文档也把它描述为「设备可信声明」                                                                                                                                        |
| 2   | 无 `clientType`/`aud`，四端不区分；`linkType` 未写入                                        | 确认                       | token/RT/device 实体与全仓 grep 均无端维度，见 AUTHZ-02                                                                                                                                            |
| 3   | 非浏览器端无 RT 交付/刷新通道                                                               | 确认                       | 只有 `RT_JTI` cookie；登录响应无 RT，见 AUTHZ-03                                                                                                                                                   |
| 4   | 账号域混用：OTP/Google 自动注册用 defaultRole + SWITCH                                      | 确认                       | `createForAuthUser` + seed defaultRole=visitor；补充「visitor 白名单可读全局表」，见 AUTHZ-04                                                                                                      |
| 5   | 撤销依赖 AT 快照；root/visitor 短路读快照；`findByIds` 无排序                               | 确认                       | guard/strategy/menu/role repo 四处一致，见 AUTHZ-05                                                                                                                                                |
| 6   | OTP 七项缺口（日志/限次/原子/删除/purpose/先发后校验/欢迎 stub）                            | 确认                       | 全部可定位；补充 cache debug 日志、身份 check 无 throttle、SMS bizId 一次性，见 AUTHZ-08                                                                                                           |
| 7   | OPAQUE register 是登录态补挂；忘记密码缺失；routes 缺常量                                   | 确认                       | `opaque.module.ts:6` TODO；controller 无 JwtFree；contract 无 register，见 AUTHZ-09                                                                                                                |
| 8   | Google 永远自动注册、未做同邮箱复用/绑定、controller defaultClosed                          | 确认                       | service TODO + controller 配置；补充 ID Token 全量日志、无 `email_verified`，见 AUTHZ-10                                                                                                           |
| 9   | `/auth/keys` 无权限点，任意登录用户可取 vendor key                                          | 确认                       | controller 无 HasPermission，guard 无元数据即放行，见 AUTHZ-11                                                                                                                                     |
| 10  | 权限与菜单强耦合；无授权覆盖门禁                                                            | 确认                       | 权限串来自 menu；architecture drift spec 清单无覆盖扫描，见 AUTHZ-12                                                                                                                               |
| 11  | JWT 单对称密钥、无 `kid`/轮换                                                               | 确认                       | token service 单 secret；补充 refresh 策略未钉算法，见 AUTHZ-13                                                                                                                                    |
| 12  | AT 声明膨胀且是登录快照                                                                     | 确认                       | contract + token service，见 AUTHZ-14                                                                                                                                                              |
| 13  | 同设备重复登录 40109、不替换；RT cookie 丢失锁死                                            | 确认                       | `generateRefreshToken` 先判现役行；无 replace/revive 分支，见 AUTHZ-15                                                                                                                             |
| 14  | RT 行无 `session_id`，session 与 RT 靠 RT JWT `sid` 弱关联                                  | 确认                       | 实体无列；轮换只把 sid 放进 JWT，见 AUTHZ-16                                                                                                                                                       |
| 15  | 服务层 `findUserByUserId` 走 system，受限管理员可按 id 越出部门天花板（改密/清密/重置锁屏） | **部分确认**               | 改密在 `finish` 传了 `ctx.em`，`sys_user` RLS 会拦天花板外目标；**清密**（identity 表豁免）与**重置锁屏**（user_device 豁免）确实不受限；`startChangePassword` 无 em 仍会泄露存在性。见 AUTHZ-17   |
| 16  | 无 per-client 安全档位                                                                      | 确认                       | 全局 guard 链 + 端点级 Free，无端策略，见 AUTHZ-18                                                                                                                                                 |
| 17  | prod `SameSite=None` + 无 CSRF token，refresh/signout 可跨站触发                            | **部分确认**               | 配置与端点确认；影响限于登出/轮换（响应不可读），无跨站改密端点。见 AUTHZ-19                                                                                                                       |
| 18  | AT + sessionKey 存 localStorage；小程序明文 wx storage                                      | 确认                       | 底层 localStorage；「加密」是客户端密钥；小程序 `setStorageSync`，见 AUTHZ-20                                                                                                                      |
| 19  | MFA verified 缓存 TTL = RT TTL，`trusted=false` 也写                                        | 确认                       | cache 取 RT TTL；post service 无条件写，见 AUTHZ-21                                                                                                                                                |
| 20  | 无绝对会话上限/最大设备数/RT reuse detection                                                | 确认                       | 实体无绝对过期列；轮换重置过期；重放只 40102，见 AUTHZ-22                                                                                                                                          |
| 21  | TOTP unbind 语义未定                                                                        | 确认                       | `totp.service.ts:344` TODO 原文，见 AUTHZ-23                                                                                                                                                       |
| 22  | device trust 30 天硬编码；security-tab2 TODO；linkType 未使用                               | 确认                       | 三处均可定位，见 AUTHZ-23                                                                                                                                                                          |
| 23  | `sid` 契约可选但实现必需                                                                    | 确认                       | contract `sid?`；strategy/mfa/sign 均依赖，见 AUTHZ-24                                                                                                                                             |
| 24  | `switchRole` 不清权限缓存，旧权限最多残留一个 AT TTL                                        | 确认                       | 只失效 data-scope；仅 roles 整组替换清权限，见 AUTHZ-25                                                                                                                                            |
| 25  | 审计无 clientType；OpenAPI 不表达 Free；小程序错误码本地枚举                                | **部分确认（后一项证伪）** | 审计无端类型确认；OpenAPI 已按 JwtFree/JwtOptional 注入 bearer，但仍不表达 Device/Sign/CAP；小程序用的是 `@walnut/contract` 常量，**不是**本地枚举（本地 `AuthErrorCode` 是 UI 分类）。见 AUTHZ-26 |
| 26  | 同设备登录失败留下孤儿 session                                                              | 确认                       | 先建 Redis 会话后抢 RT；40109 只回滚 PG，见 AUTHZ-27                                                                                                                                               |
| 27  | 无 per-AT 吊销；无公开「登出全部设备」API                                                   | 确认                       | contract 无 sessions 路由；只有设备/管理员踢人，见 AUTHZ-28                                                                                                                                        |

**证伪说明**：只有线索 25 的「小程序错误码本地枚举」被证伪。`apps/miniapp/src/api/auth.ts` 明确 import
`WalnutAdminConstAppResponseCode`，本地 `AuthErrorCode` 是给 UI 分支用的分类枚举，不是服务端错误码的第二份真源。
其余线索均成立，其中 15/17/25 做了范围修正（不改变主体结论）。

---

## 5. 跨主题总结

### 5.1 OTP 链路：唯一「无密码」入口，却是最不闭环的一条

OTP 的发送、缓存、验证、消费、清理分散在 `otp.service`、`otp.shared.service`、`verifyCode.cache`、`otp.strategy` 四处，
没有单一事务边界：验证码「读」和「删」不在一个原子操作里，失败路径不删，成功路径只删 visitor 键，purpose 不参与键。
再叠加「明文进日志」与「验码无每次尝试上限（只有 IP/设备维度的失败登录计数，且设备 id 可轮换稀释）」，它的实际强度低于口令登录。
邮件通道尤其弱（本地缓存无尝试计数），SMS 通道因阿里云 `bizId` 一次性反而更强——两条通道的安全语义应当显式对齐，而不是靠实现细节。

### 5.2 OPAQUE / Google 半成品：认证方式的「入口」齐了，「账户生命周期」没齐

OPAQUE 有完整的登录与改密握手，但匿名注册、忘记密码、`register` 的再认证语义都没定；Google 有 FedCM 校验，
但账户复用/绑定是 TODO，端点默认关闭。结果是：**新增用户只能走 OTP**，而 OTP 恰好是安全最弱的一条；
「忘记密码」只能找管理员。半成品比「没有」更危险，因为它们已经暴露了端点与契约，客户端会按「存在即合理」去接。

### 5.3 MFA 语义：三套状态位（AT `mfaSetup`/`mfaVerified`、`sys_user.mfa_setup`、`AUTH:MFA:VERIFIED`）互相覆盖

`mfa_setup` 既表示「用户配置了几种 MFA」，又被 `/auth/mfa/verify` 写成 true；`mfaVerified` 既表示「本设备可信」，
又被当作「第二因子已通过」；verified 缓存既可由真正的 TOTP/WebAuthn 写入，也可由无证明的 `/auth/mfa/verify` 写入。
守卫按「任一为真即放行」组合，于是最弱的那条路径决定了整体强度。正确做法是把「设备信任」与「第二因子通过」拆成两个独立状态，
后者只由证明写入，且短 TTL、绑会话。

### 5.4 端维度缺失：不是「加个字段」，而是三处契约同时缺

`clientType` 需要同时进：① 登录入参与 token claims（`aud`/自定义 claim）；② RT 行与设备行（可查询、可撤销）；
③ 审计与权限计算（端级权限集/策略）。只做 ① 会让 RT 无法按端撤销；只做 ② 会让 token 仍可跨端复用；
只做 ③ 会让审计与真实会话对不上。计划 P1-2/P1-3 的顺序（先 realm，再 clientType，再 policy）是对的，不能跳步。

### 5.5 撤销一致性：三个真源、三个生效点、三个 TTL

- 真源：`sys_user_role`（实时）、`AUTH:PERMISSIONS`（缓存）、AT（快照）；
- 生效点：JWT 会话键（refresh/signout 时删）、权限缓存（角色变更时清）、AT 快照（只能等过期）；
- TTL：AT（分钟级）、权限缓存（= AT）、MFA verified（= RT）、会话（= RT，且滑动）。

任何「撤销」需求都要回答「这三个点各自什么时候生效」。当前没有统一的版本号/事件，所以答案只能是「最多一个 AT TTL」。
`authzVersion`（P0-2）是唯一能把三者收口到一个判据的机制。

### 5.6 权限模型耦合：菜单是 UI 元数据，不应当权限真源

当前 `sys_menu.meta.permission` 同时承担「前端菜单/按钮显隐」与「后端权限串」两种职责，导致：
新增纯 API 权限要造 UI 行；权限串的拼写由菜单编辑者决定；visitor 的「全菜单」特例在多角色/COMBINE 组合下可能变成「全权限」。
P2-1 的 AuthorizationProvider + P2-5 的独立权限表是把「资源/动作」从「UI 结构」里解耦的正确方向；
在没建表之前，至少应把「权限串全集」收敛为 contract 常量，并让菜单只引用常量（当前 seed 已是这个形态，但运行时没有强约束）。

---

## 6. 与实施计划批次的映射（只引用，不修改计划）

> 计划文档：[auth-multi-client-upgrade-plan.md](../../../plans/auth-multi-client-upgrade-plan.md)。下表把本篇发现挂到既有批次，
> 便于排期时直接引用；**没有**新增/调整批次。

| 批次  | 计划标题                 | 本篇对应                     | 备注                                                         |
| ----- | ------------------------ | ---------------------------- | ------------------------------------------------------------ |
| P0-1  | 修 MFA 绕过              | AUTHZ-01、AUTHZ-21           | 必须同批：只修证明不修缓存 TTL，窗口仍在                     |
| P0-2  | 撤销版本（authzVersion） | AUTHZ-05、AUTHZ-14、AUTHZ-25 | root/visitor 改 live 判定是同一批                            |
| P0-3  | 授权覆盖门禁             | AUTHZ-11、AUTHZ-12、AUTHZ-06 | visitor 规则也应纳入「显式声明」范围                         |
| P0-4  | RT/session 一致性        | AUTHZ-16、AUTHZ-27           | `session_id` 是会话管理 API 的前置                           |
| P0-5  | 角色顺序与 live 判定     | AUTHZ-05                     | `findByIds` 显式排序 + root 短路改 live                      |
| P0-6  | 回归与监控               | 全部 P0                      | 建议新增：visitor-only/多角色用例、update 写 root 用例       |
| P0-7  | OTP 验证码安全闭环       | AUTHZ-08                     | 补 cache debug 日志、身份 check 限流、SMS/邮件语义对齐       |
| P1-1  | realm 落地               | AUTHZ-04                     | C 端与后台分域是 visitor 提权的根修                          |
| P1-2  | clientType 落地          | AUTHZ-02                     | claims + RT 行 + 审计三处同改                                |
| P1-3  | client policy            | AUTHZ-15、AUTHZ-18、AUTHZ-22 | 拒绝/替换/共享、最大会话/设备数                              |
| P1-4  | RT 交付通道              | AUTHZ-03、AUTHZ-15           | 非浏览器端的唯一出路；与端绑定同做                           |
| P1-5  | 会话管理                 | AUTHZ-28、AUTHZ-16           | 列表/踢/全端登出                                             |
| P1-6  | 绝对上限与重用检测       | AUTHZ-22                     | `absolute_expires_at` + 重放事件                             |
| P1-7  | 安全档位                 | AUTHZ-18                     | 端 × 端点策略，不做全局降级                                  |
| P1-8  | 端侧登录                 | AUTHZ-03、AUTHZ-04           | 小程序/App 登录链                                            |
| P1-9  | OPAQUE/OTP 收口          | AUTHZ-09、AUTHZ-08           | 匿名注册/忘记密码/发送前校验/contract 常量                   |
| P1-10 | Google FedCM 补全或下线  | AUTHZ-10                     | 复用/绑定或删除；PII 日志同批                                |
| P2-1  | AuthorizationProvider    | AUTHZ-12、AUTHZ-06           | guard 只依赖端口                                             |
| P2-2  | PermissionMatcher        | AUTHZ-12                     | 通配符/OR/角色组合                                           |
| P2-3  | 权限缓存分层             | AUTHZ-25、AUTHZ-05           | 角色维度 + 版本号失效                                        |
| P2-4  | 数据权限收口             | AUTHZ-17                     | `requireUserInScope` + 系统通道豁免登记                      |
| P2-5  | 独立权限表（可选）       | AUTHZ-12                     | 与菜单解耦                                                   |
| P2-6  | 审计事件                 | AUTHZ-26                     | 登录/踢/封禁/二级认证事件 + clientType                       |
| P2-7  | 半成品清理               | AUTHZ-23、AUTHZ-11、AUTHZ-32 | `/auth/keys`、security-tab2、trust TTL、linkType、user_oauth |

**建议的额外回归用例**（不属于任何既有批次，供 P0-6 采纳）：

1. visitor-only 账号把 `role_mode` 改为 `combinable` 后，`GET /auth/permissions` 不得返回写权限，任何写端点必须 40105；
2. visitor + 业务角色的账号，在 COMBINE 配置与两种 `findByIds` 顺序下都不得获得全菜单/全权限；
3. `PATCH /system/user/update/{self}` 带 root/developer 角色必须 40000/403（与 create 同口径）；
4. 禁用用户/移除 root 角色后，旧 AT 下一次请求即失败（P0-2 的验收）；
5. `/auth/mfa/verify` 只有第一因子时必须失败（P0-1 的验收）；
6. OTP 同一验证码第二次使用必须失败；验证码字符串不得出现在任何日志级别（P0-7 的验收）。

---

## 7. 未覆盖 / 需运行时验证

以下项目**没有**在本次白盒审查中定论，落地前需要运行时或部署侧确认：

| 项                          | 为什么要运行时                                                                              | 建议验证方式                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| socket/SSE 真实可达性与鉴权 | 静态只能看到装饰器与路由；反代/端口/UA 会改变结论                                           | 部署后从公网分别访问 `/socket/*`、SSE 端点；核对 nginx `location` 与 `Sec-WebSocket-*`                                         |
| AUTHZ-06 的越界链           | 需要真实 JWT/RT、签名握手、TOTP 绑定、多角色 junction 与当前角色切换                        | 按 0.4 链路 A：先验 visitor-only 必须失败（40105），再验 visitor+业务角色在 COMBINE/switchable 与两种 `findByIds` 顺序下的结果 |
| AUTHZ-07 的 update 提权     | 需要 RLS 运行态（`walnut_app` 角色、`set_config`）与 junction 写入                          | 以受限管理员账号更新自己 roles 为 root，刷新后访问 root-only 端点                                                              |
| RLS 运行时                  | 迁移存在不等于策略生效；连接角色、`FORCE ROW LEVEL SECURITY`、`set_config` 事务边界都要实测 | 用应用角色连库，分别以 anonymous/scoped/system 模式查询注册表与豁免表                                                          |
| 微信真机                    | 小程序 WASM/WebCrypto/cookie 能力只能在真机确认                                             | 真机跑 OPAQUE 能力探测；确认 `wx.setStorageSync` 的隔离与清除行为                                                              |
| 邮件/SMS 实际投递           | 队列/供应商/模板都可能失败；失败可见性在代码外                                              | 触发验证码与欢迎消息，检查 Bull failed、供应商回执、日志脱敏                                                                   |
| 多副本行为                  | 限流是进程内、设置 memo 是进程内、RLS 是连接级                                              | 起两个 backend 副本，验证限流阈值、设置变更传播、会话/权限缓存一致性                                                           |
| Cookie 属性真实下发         | `__Secure-`/`__Host-` 前缀、Domain、SameSite 在反代与浏览器下的组合                         | 部署后抓 `Set-Cookie`，核对前缀约束与 OAuth 回调                                                                               |
| OAuth state/回调            | 需要真实 provider 与回调域名                                                                | GitHub/Gitee 各跑一次登录，验证 state 绑定、SSE 投递、失败日志                                                                 |
| 桌面端 UA/loopback          | 壳的 UA、Host 白名单、cookie 剥 Domain 只在打包后成立                                       | 打包桌面端，验证登录/刷新/登出与浏览器隔离                                                                                     |

---

## 8. 附录

### A. 关键文件索引（按主题）

| 主题           | 文件                                                                                                                                                                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登录/令牌签发  | `apps/server/libs/auth/src/modules/shared/shared.service.ts`、`apps/server/libs/token/src/token.service.ts`                                                                                                                                              |
| JWT 校验       | `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts`、`jwt-access.guard.ts`                                                                                                                                                                    |
| RT 轮换/撤销   | `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts`、`repo/refresh.repo.service.ts`、`entity/refresh-token.entity.ts`                                                                                                           |
| 会话           | `apps/server/libs/auth/src/modules/session/session.service.ts`                                                                                                                                                                                           |
| Cookie         | `apps/server/libs/auth/src/modules/cookie/cookie.service.ts`、`apps/server/libs/cookie/src/cookie.service.ts`                                                                                                                                            |
| MFA            | `apps/server/libs/auth/src/modules/mfa/{mfa.service,mfa.post.service,mfa.dto}.ts`、`apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts`、`apps/server/libs/identity/src/user_mfa/**`、`apps/server/libs/guards/src/guards/mfa.guard.ts` |
| OTP            | `apps/server/libs/auth/src/modules/otp/**`、`apps/server/apps/api/src/modules/auth/modules/otp/**`、`apps/server/libs/cache/src/service/verifyCode.cache.ts`                                                                                             |
| OPAQUE         | `apps/server/libs/auth/src/modules/opaque/**`、`apps/server/apps/api/src/modules/auth/modules/opaque/**`                                                                                                                                                 |
| Google/OAuth   | `apps/server/libs/auth/src/modules/google/**`、`apps/server/libs/auth/src/modules/oauth/**`                                                                                                                                                              |
| 权限守卫       | `apps/server/libs/guards/src/guards/{permission,roles,mfa,device,sign,cap,risk,lock,sensitive}.guard.ts`                                                                                                                                                 |
| 权限计算       | `apps/server/libs/system/src/menu/shared/menu.shared.service.ts`、`apps/server/libs/system/src/role/shared/role.shared.service.ts`、`apps/server/libs/cache/src/service/permissions.cache.ts`                                                            |
| 数据权限       | `apps/server/libs/system/src/data-scope/**`、`apps/server/libs/db/src/data-scope-rls.ts`、`apps/server/apps/api/src/common/repository/data-scope.ts`                                                                                                     |
| 用户/身份/设备 | `apps/server/libs/identity/src/{user,user_identity,user_device,user_lock,user_mfa,user_oauth}/**`                                                                                                                                                        |
| 契约           | `packages/platform-any/contract/src/{routes,token,permissions,role,identity,data-scope}.ts`                                                                                                                                                              |
| 迁移/seed      | `apps/server/apps/api/migrations/**`、`apps/server/db/seed/{app_setting,sys_role,sys_role_menu,sys_user_role}.json`                                                                                                                                      |
| 客户端         | `apps/admin/src/store/modules/{user,app}/**`、`apps/miniapp/src/api/{auth,auth-token}.ts`、`apps/desktop/src/main/loopback.ts`                                                                                                                           |

### B. 术语表

| 术语               | 含义（本仓口径）                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| realm              | 账号域/租户域。计划 P1-1 引入，用于把后台管理员与 C 端用户分到不同用户/角色/权限空间；当前**不存在**                 |
| clientType         | 客户端类型（admin-web / admin-desktop / miniapp / mobile-app）。用于 token claims、RT 行、策略与审计；当前**不存在** |
| deviceId           | 服务端签发的设备业务键（`d1_` 前缀 + 随机段），存在 `DEVICE_ID` 签名 cookie 与 `sys_device.device_id`；不是指纹      |
| RBAC               | 基于角色的访问控制。本仓是「用户 → 角色 → 菜单 → 权限串」的变体，没有独立 permission 表                              |
| RLS                | PostgreSQL Row-Level Security。数据权限三期的数据库侧天花板，按事务 GUC（mode/user_id/dept_ids）过滤                 |
| PDP                | Policy Decision Point，策略决策点。本仓目前没有单一 PDP；角色/菜单/缓存/快照各算各的（见 5.6）                       |
| AT / RT            | Access Token（JWT，分钟级）/ Refresh Token（JWT jti + PG 行，天级，滑动）                                            |
| sid                | 会话 id。AT/RT 的 claim，对应 Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                                        |
| OPAQUE             | 口令不落服务器的 PAKE 协议；本仓用 `@serenity-kit/opaque` 做登录与改密                                               |
| TOTP / WebAuthn    | 两种第二因子；TOTP 是 6 位时间码，WebAuthn 是公钥断言                                                                |
| CAP                | 人机验证（cap.js）；由 Risk Guard 的 recommendation 触发                                                             |
| Sign / Sign Ticket | 请求签名（RSA 握手协商 AES key + HMAC）与设备级签名票据                                                              |
| safe role          | root / developer，创建用户时禁止授予；**更新用户时未拦截**（AUTHZ-07）                                               |
| visitor            | 内置只读角色；默认角色（OTP 自动注册）与 `:list/:read` 白名单的组合是 AUTHZ-04/06 的根因                             |

---

## 9. 附：本次审查不做的事

- 不修改任何源码、迁移、seed、契约；不新增/调整计划批次；不 commit/push。
- 不对运行时行为下结论（第 7 节列出的项需要真实服务/数据库/客户端）。
- 不重复 SEC/CQ/ARCH 已覆盖的通用问题（socket 握手、SSE 投递、fire-and-forget、日志脱敏等），
  只在与本专题交叉时引用其编号（如 F-06/F-28/F-47）。
