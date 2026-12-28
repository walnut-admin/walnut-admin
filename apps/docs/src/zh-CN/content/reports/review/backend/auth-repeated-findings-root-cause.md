# 认证与权限「反复 review 仍出问题」的根因分析

> **状态**：只读分析 · 2026-12-12 · 工作区口径（含未提交的 R1/R2/R3、小程序 Batch A/B 改动）
> **输入**：`auth-permission-audit.md`（2026-12-10 快照）、`auth-audit-2026-12-11.md`、
> R1/R2/R3 的 Review 与实施记录、小程序微信计划 Batch A/B Review、App 旧账号隔离维度 OTP 计划与
> Plan Review、`overnight-worklog.md` 的「多路 Review 与修复批次」/「架构暂停线」。
> **方法**：文档对账 + 当前代码只读核对；**未起服务、未连 PG/Redis、未做漏洞利用**。
> 行号为 2026-12-12 工作区口径，后续提交会漂移；路径与语义不会。
> **边界**：本文不评价某个具体补丁写得对不对，只回答「为什么下一轮 review 还会发现同型问题」。
> 不记录 secret / token / PII 原文。
>
> **后续进展（2026-12-14）**：文中的核心判断「没有 `AuthContext`、没有统一 `AdmissionGuard`」已由
> **K0–K6 落地**修正（`AuthContext` / `AdmissionGuard` / `AuthPolicyService` / 声明式元数据 /
> `EnforceAll` / default-deny）；**K7a（账号定 旧账号隔离维度）/ K7b（策略 / 守卫 / 义务）/ K7c 均已完成（自动化）**，
> 复审修复见 [账号定权限模型（K7）计划](../../../plans/auth-account-authority-plan.md)。本文保留为根因分析的历史证据，具体缺陷状态以代码与 [Auth 路线图](../../../roadmap/auth.md) 为准。
>
> **状态表时效说明（2026-12-16）**：下文 §1 的「当前状态」列是 **2026-12-12 的只读快照**（保留不改写）；
> 其中「未修 / 部分修 / 在修」不代表 2026-12-16 现状。此后 K0–K6 / K7a–K7c 已完成，2026-12-15 夜间全量审计
> 又关闭了 `BE-*` / `CL-*` / `TS-*` 主体 P0/P1（无未处理复审 P0/P1）。逐条当前状态以
> [Auth 路线图](../../../roadmap/auth.md)、[遗留台账](../../../plans/auth-module-audit-2026-12-15-ledger.md) 与
> [评审快照](./auth-module-audit-2026-12-15.md) 为准。

---

## 0. 结论先行

这轮之后仍然「总能发现问题」，主要不是同一个 bug 反复回归，而是**同一组架构缺口在新代码路径上不断长出新的实例**：

1. **判定点分散**：`clientType` / `旧账号隔离维度` / `deviceId` / 会话 / 权限 / 数据权限
   由 controller、strategy、多个 Guard、`/auth/permissions`、`DataScopeService`、
   `RbacAuthorizationProvider` 各自计算，没有一份请求级 `AuthContext`，也没有一个
   只做一次 旧账号隔离维度 判定的 `AdmissionGuard`。
   **（2026-12-13 注：K0–K6 已落地 `AuthContext` / `AdmissionGuard` / `AuthPolicyService`，
   K7a 已把 旧账号隔离维度 权威收口到账号；本节保留为当时根因。）**
2. **修复方式以「在发现点加分支」为主**：visitor 白名单、设备角色门、by-id scope、
   MFA 原生端豁免、40109 自愈……每一条都能立刻堵住已发现的路径，但也让
   「同一语义」又多了一个实现点；下一个端点只要复制最近的实现，就会复制它的缺口。
3. **机械门禁只覆盖「形状」，不覆盖「语义」**：覆盖门禁只要求
   `@HasPermission` / `@HasRole` 存在，guard-order 门禁只要求顺序不变，
   `test:security` 只在有 `ENV_KEYS` 的 job 里跑，OpenAPI 生成物靠手工重导。
   这些门禁拦得住「忘了挂装饰器」，拦不住「挂在了错误的阶段」「该端不该读却读了」
   「测试客户端和真实端不是一回事」。

一句话：**当前 S1-S5 是止血，不是收口；在 `AuthContext` + `AdmissionGuard` +
`AuthPolicyService` 落地前，继续加端点/端/策略/测试都会复制旧模式。**

```mermaid
flowchart TB
  subgraph Symptoms[重复出现的问题形态]
    S1[visitor / 默认角色越权]
    S2[设备 by-id / 空闲设备越权]
    S3[旧账号隔离体系 / clientType 不一致]
    S4[漏挂守卫或默认放行]
    S5[撤销滞后 / 会话复活]
    S6[测试假绿 / 真机未验]
    S7[文档 / 契约 / 生成物漂移]
  end

  subgraph Roots[架构根因]
    R1[无单一 AuthContext / AdmissionGuard]
    R2[多份会话与令牌表示各自判定]
    R3[默认 observe / 静默降级]
    R4[元数据与守卫阶段无机械门禁]
    R5[授权与数据权限双源 / 双写]
    R6[handler / service 补丁式判定]
    R7[测试拓扑 ≠ 运行拓扑]
    R8[文档契约不是可执行不变量]
  end

  S1 --> R1
  S1 --> R3
  S2 --> R5
  S2 --> R6
  S3 --> R1
  S4 --> R4
  S5 --> R2
  S6 --> R7
  S7 --> R8

  R1 --> R4
  R2 --> R6
  R3 --> R4
  R5 --> R6
  R7 --> R4
  R8 --> R4
```

---

## 1. 重复问题表

> 状态口径：
> **已修** = 当前工作区主路径有代码与测试；**已修（残余）** = 主路径已闭合但仍有同型边界；
> **部分修** = 主路径已堵但仍有同型入口；
> **未修** = 当前仍可按原路径复现或只能靠人工约定；**架构待定** = 已被列为目标架构前置。
> 同一行可能跨多轮 review，说明它不是「回归」，而是**同一模式的多次实例化**。
>
> 本轮多路 Review（R2-B 授权面、Auth 内核、多端/微信、R3-B0 指标、App 登录计划、
> 测试基建）的 P1/P2 汇总见 `overnight-worklog.md:735-757`；本表按**问题模式**归并，
> 不重复列每条编号。

| #   | 问题模式                                                                                                                                                                                         | 出现过的 review / 批次                                                                                                                                                       | 当前状态         | 证据（file:line）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **visitor 只读白名单 + 默认注册**：visitor 的后缀白名单可读全局表，匿名 OTP 注册即进 admin 旧账号隔离维度 visitor                                                                                | AUTHZ-04 / AUTHZ-06（2026-12-10）；2026-12-11 P0-B；S1 visitor；R2-B「visitor 可读监控/日志 PII」                                                                            | 部分修           | `apps/server/libs/guards/src/guards/permission.guard.ts:40-42`、`:94-106`；`apps/server/libs/const/src/app/permission.ts:23-53`；`apps/server/db/seed/app_setting.json:72`、`:226`（`newUserSignup` 已置 0）；`apps/server/libs/guards/src/guards/visitor.guard.ts:16-23`；端点侧手工 `@WalnutAdminDecoratorVisitorDeny()`：`device.controller.ts:130,164,322,336`、`monitor/user.controller.ts:134,144`、`log.auth.controller.ts:80`                                                                                                                      |
| 2   | **设备 by-id 越权 / 空闲设备写**：按 id 反查任意用户的设备；无在线用户的设备可被跨部门 lock/ban                                                                                                  | AUTHZ-17（2026-12-10）；2026-12-11 P0-B；R2-B Review「device.read 无角色门、空闲设备写越权」；S1；R2 批次 B3                                                                 | 部分修           | `apps/server/apps/api/src/modules/system/device/device.controller.ts:112-171`（角色门 + visitor deny）；`apps/server/libs/system/src/device/device.service.ts:303-341`（反查/history 按 `isUserInScope` 过滤）；`device.service.ts:229-265`（`read`/`list` 仍无行级 scope）；`apps/server/apps/api/src/common/repository/data-scope.ts:155`、`:177-179`（`sys_user_device` / `sys_device` 豁免）                                                                                                                                                           |
| 3   | **旧账号隔离体系 / clientType 不一致**：登录入口只 observe、JWT/refresh 各自比较、没有统一 AdmissionGuard；跨端旧会话可继续刷新                                                                  | AUTHZ-02 / AUTHZ-04 / AUTHZ-24；2026-12-11 P1-4；App 旧账号隔离维度 OTP 计划 G3；Plan Review 的 Risk/CAP P0                                                                  | 部分修 / 在修    | `apps/server/libs/auth/src/modules/shared/shared.service.ts:60-72`（登录 旧账号隔离维度 mismatch 仅 observe）；`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts:116-132`；`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:970-1000`；`apps/server/libs/auth/src/modules/client/client-context.ts:63-85`；`apps/docs/src/zh-CN/content/plans/auth-app-otp-login-plan.md:77`、`:110-111`、`:542-556`                                                                                                           |
| 4   | **默认放行 / 漏挂守卫**：无权限元数据时放行、`@HasRole([])` 或未设 mode 时放行、CRUD/类级装饰器绕过覆盖门禁、ALS 系统通道 fail-open                                                              | AUTHZ-11 / AUTHZ-12；R2-B Review「CRUD/类级权限绕过覆盖门禁、ALS 系统通道 fail-open」；S2；2026-12-11 §4.2                                                                   | 部分修           | `apps/server/libs/guards/src/guards/permission.guard.ts:59-67`（已改 fail-closed）；`roles.guard.ts:110-159`（已改 AND/SWITCH fail-closed）；`apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts:12-14`、`:319-330`（只扫 `@Controller`）；`apps/server/libs/guards/src/interceptors/request/als.interceptor.ts:64-77`；`apps/server/libs/guards/src/guards/mfa.guard.ts:84-99`（策略读失败回落 `requireMfa=false`）                                                                                                                 |
| 5   | **守卫阶段与上下文错位**：Device / Risk / CAP 在 JWT 之前，读不到 AT 的 `ct`/`旧账号隔离维度`，匿名一律按 `admin-web`；`require_device=false` 与原生端 CAP 免检无法按端生效                      | AUTHZ-18 的 Sa-Token 偏差（`require_device` 实际永远 admin-web）；2026-12-11 §4.1；App 旧账号隔离维度 OTP 计划 `:77`、`:805-820`；Plan Review P0「真实小程序被 Risk/CAP 拦」 | 未修（架构待定） | `apps/server/apps/api/src/app/app.module.ts:108-128`（Device 在 JWT 前）；`apps/server/apps/api/test/architecture/guard-order.drift.spec.ts:20-33`（黄金顺序把该顺序钉死）；`apps/server/libs/guards/src/guards/client-profile.ts:21-35`（未登录一律 `admin-web`）；`apps/server/libs/guards/src/guards/risk.guard.ts:68`（只读 `DEVICE_ID` cookie）；`apps/server/libs/auth/src/modules/client/client-context.ts:63-85` 只服务登录入口，Guard 阶段走的是 `client-profile.ts`，两处不是同一份解析                                                          |
| 6   | **多份会话 / 令牌表示与撤销**：AT 快照、Redis session、RT 行、policy 行、`sys_user` 各自判定；登出/踢人/改密后旧 AT 可能多活一个 TTL；同设备重登曾复活旧 jti                                     | AUTHZ-05 / 14 / 15 / 16 / 22 / 25 / 27 / 31；2026-12-11 P1-3 / P1-5 / P1-11；S4                                                                                              | 已修（残余）     | `packages/platform-any/contract/src/token.ts:15`、`:18-34`、`:53`（AT 仍带角色快照，`sid` 仍可选）；`access-payload.validator.ts:146-174`（av + 实时快照覆盖）；`apps/server/libs/cache/src/service/authz.cache.ts:216-248`（after-commit bump / generation）；`user.crud.service.ts:123-135`（提交后 bump）；`refresh.shared.service.ts:600-656`（登录一律新 jti，不 revive）；`monitor/user.controller.ts:91-126`（心跳复用 `validateAccessPayload`）；残余：`user.shared.service.ts:131-180` 的 `switchRole` 仍是「先 bump 后写」                       |
| 7   | **高角色目标与默认角色提权**：`defaultRole` 可写成 root；非 root 管理员可改 root 口令/清密/锁屏；update 可写 root junction                                                                       | AUTHZ-07（2026-12-10）；2026-12-11 P0-A / P1-2；R1 批次 2B（step-up + 目标保护）                                                                                             | 已修             | `apps/server/libs/app-domain/src/setting/setting.role-validation.ts:61-99`；`setting.service.ts:58-61`；`user.crud.service.ts:58-70`、`:99-135`；`data-scope.service.ts:280-345`、`:432`；`apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts:252-275`（`RequireSensitiveForTarget` + `assertUserInScope`）                                                                                                                                                                                                                          |
| 8   | **凭据落日志 / 端侧存储 / CSRF**：RT jti 与 deviceId 进 info 日志；生产 `SameSite=None`；AT/sessionKey 落 localStorage；小程序明文 storage                                                       | AUTHZ-19 / AUTHZ-20；2026-12-11 P1-1 / P1-8；S3 日志摘要；R1 批次 3A/3B                                                                                                      | 部分修           | `apps/server/libs/auth/src/modules/shared/shared.service.ts:151-165`（jti/deviceId 摘要）；`refresh.shared.service.ts:167-169`；`apps/server/libs/cookie/src/cookie.service.ts:32-34`、`:43-47`（`SameSite=Lax`）；`apps/admin/src/store/modules/user/access-token.ts:10-26`（AT 只在内存）；`apps/admin/src/store/modules/app/app-security.ts:53-75`（sessionKey 迁 sessionStorage）；`apps/miniapp/src/api/auth-token.ts:26`、`:46-54`、`:220-227`（仍 `wx.setStorageSync` 明文）                                                                        |
| 9   | **测试假绿（含收集失败）**：关键 auth api-spec 不在默认门禁；全量 integration 不进 prepush；fork PR 跳过 DB 套件；真实端用 mock/stub；曾有 auth api-spec 收集期失败导致 `test:security` 实际未跑 | 2026-12-11 §9；R1 P1-5；R2 批次 A P1-3；worklog「测试基建」T1；小程序 Batch A/B                                                                                              | 部分修 / 在修    | `apps/server/package.json:52-53`（`test:security` 固定清单）；`.github/workflows/ci.yml:590-599`（仅 `DOTENVX_KEYS` 存在时跑，fork PR 跳过）；`tooling/scripts/src/ci/prepush.ts:156-163`（prepush 只 `turbo run test`）；`apps/server/apps/api/vitest.config.ts:22-26`（默认单测不收 `test/api` / `test/integration`）；小程序 OPAQUE 测试整组 `describe.skip`（历史 `auth.test.ts`，B3 已删除并由 `app-session.test.ts` 取代）；`apps/docs/src/zh-CN/content/plans/overnight-worklog.md:746`（auth api-spec 收集期大面积为空，`test:security` 实际未跑） |
| 10  | **契约 / 生成物 / 文档漂移**：`sid` 契约可选但运行时必需；OpenAPI 曾不表达权限/角色/Device/Sign/CAP；新错误码要手工同步 ErrorMap/i18n/手抄码表/文档；review 文档是快照且不追改状态               | AUTHZ-24 / AUTHZ-26 / AUTHZ-32；R1 批次 2 P0（OpenAPI 未重生成）；R2 批次 A R2-10；App 旧账号隔离维度 OTP G11；worklog N12-09                                                | 部分修           | `packages/platform-any/contract/src/token.ts:15`；`apps/server/apps/api/src/common/swagger/swagger.document.ts:97-135`（已加 `x-walnut-permission` / `x-walnut-role` / guard 扩展）；`apps/docs/src/zh-CN/content/plans/auth-app-otp-login-plan.md:110-111`、`:237-254`（40137 五层同步未落）；`apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md:1058-1063`（生成物 P0）；`auth-audit-2026-12-11.md:3-10`（快照声明）；`overnight-worklog.md:402`（N12-09「已完成须以合并后代码复核」）                                              |
| 11  | **半成品认证链**：OTP/OPAQUE/Google/WeChat 入口已开、账户生命周期/限流/绑定/解绑不闭环；`user_oauth` 曾只有空壳 controller；微信 legacy 默认关闭但保留                                           | AUTHZ-08 / 09 / 10 / 32；小程序 Batch A Review（换绑/unionid/字典 P1）；App 旧账号隔离维度 OTP 计划（未实施）                                                                | 部分修           | `apps/server/libs/auth/src/modules/otp/otp.service.ts:52-152`；`otp.setting.service.ts:58-78`（已用 `toSettingBoolean`）；`opaque/admin/opaque.admin.service.ts:46,63,93`；`wechat/wechat-auth.service.ts:357,399,432,742-754`；`user_oauth` 空壳 controller 已删、表/service 仍在（`libs/identity/src/user_oauth/**`）；`apps/docs/src/zh-CN/content/plans/auth-app-otp-login-plan.md` 整篇仍为「计划·未实施」                                                                                                                                            |

> 说明：表中「已修」只表示**该条主路径**在当前工作区闭合，不代表同类语义只有一处实现；
> 第 2 节会说明为什么它们仍会在下一轮 review 以新形态出现。

---

## 2. 根因聚类

### R1 没有单一 `AuthContext` / `AdmissionGuard`

**现象**：`clientType`、`旧账号隔离维度`、`deviceId`、`Authorization`、用户状态、会话记录
在每个消费者里各解析一次。controller 用 `resolveClientContext(req)`，Guard 用
`resolveGuardRequestClientType(request)`，JWT 用 AT claims，refresh 用 RT 行，
审计用 `request.user` 或声明的 `clientType`，数据权限再查一次 `旧账号隔离列`。

**证据**：

- `apps/server/libs/auth/src/modules/client/client-context.ts:63-85`：登录入口解析一次；
- `apps/server/libs/guards/src/guards/client-profile.ts:21-35`：Guard 阶段再解析一次，
  且未登录一律 `admin-web`；
- `apps/server/libs/auth/src/modules/shared/shared.service.ts:60-72`：登录入口的 旧账号隔离维度
  比较仍受 `旧准入强制开关` 控制；
- `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts:116-132`：
  JWT 层又比较一次「会话 ct 推导的 旧账号隔离维度 × 会话 旧账号隔离维度」；
- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:970-1000`：
  refresh 层再比较一次；
- `apps/server/libs/guards/src/guards/permission.guard.ts:78`、
  `roles.guard.ts:80`、`mfa.guard.ts:60`：每个 Guard 各自向 provider 要一次角色快照。

**为什么它是根因**：只要新增一个入口（OTP、OPAQUE、Google、GitHub、Gitee、WeChat、
未来的扫码/设备发现），就要重新决定「入口声明的端 → 旧账号隔离维度 → 用户 → 会话」这一串；
任何一处漏掉或顺序不同，就产生新的 旧隔离/端 不一致。App 旧账号隔离维度 OTP 计划里的
Risk/CAP P0 不是新 bug，而是这条链在「匿名预认证阶段」的必然表现：
`Device` / `Risk` / `CAP` 在 JWT 之前，读不到 AT，只能按 `admin-web` 最严档位处理，
于是原生端 `require_cap=false` / `require_device=false` 永远不生效。

### R2 多份会话 / 令牌表示各自判定

**现象**：同一个「这个请求是谁、这个会话还有效吗」的问题，至少有五份表示：

| 表示                                                                                            | 谁在写             | 谁在判                        |
| ----------------------------------------------------------------------------------------------- | ------------------ | ----------------------------- |
| AT claims（`sid`/`ct`/`旧账号隔离维度`/`av`/角色快照）                                          | 登录 / 刷新签发    | JWT strategy、Guard、前端     |
| Redis 会话 `AUTH:SESSIONS:<user>:<device>:<sid>`                                                | 登录 / 刷新 touch  | `validateAccessPayload`、心跳 |
| PG `auth_refresh_token` 行（`session_id`/`client_type`/`旧账号隔离维度`/`absolute_expires_at`） | 登录 / 轮换 / 撤销 | refresh 链、会话管理          |
| `auth_client_policy` 行                                                                         | 管理端 CRUD / seed | Device/MFA/Sign/CAP、登录链   |
| `sys_user` / `sys_user_role`                                                                    | 用户/角色写路径    | Provider、DataScope、登录链   |

**证据**：

- `packages/platform-any/contract/src/token.ts:15`（`sid?` 可选）、`:18-34`（AT 仍带
  `roleIds/roleNames/currentRole` 快照）、`:53`（`mfaSetup`）；
- `access-payload.validator.ts:146-174`：av 比对通过后用实时快照**覆盖** AT 的角色字段，
  说明 AT 里的角色字段是「非权威但仍存在」的第二份表示；
- `apps/server/libs/cache/src/service/authz.cache.ts:216-248`：after-commit bump +
  generation，说明缓存一致性只能靠额外机制补；
- `refresh.shared.service.ts:600-656`：登录一律新 jti，旧实现「revive 已撤销行」已删；
- `monitor/user.controller.ts:91-126`：心跳原本只验签，现在复用完整 AT 校验。

**为什么它是根因**：每加一种「会话状态」——MFA verified、设备 trust、signKey、
reauth ticket、绝对上限、reuse 宽限——都要决定它挂在哪份表示上、什么时候失效。
MFA 的三套状态位（`sys_user.mfa_setup`、AT `mfaSetup`、`AUTH:MFA:VERIFIED`）
就是这条根因的典型：修一个入口，另一个入口仍能写同一个状态位。

### R3 默认值 / observe-only / 静默降级

**现象**：系统在「不确定」时倾向选择「不阻断」：

- `旧准入强制开关` / `AUTH_CLIENT_ENFORCE` 默认 observe，只 warn；
- `resolveGuardRequestClientType` 未登录默认 `admin-web`；
- `mfa.guard.ts:84-99` 策略读失败回落 `requireMfa=false`；
- `permission.guard` 旧实现无元数据 warn 后放行（已改 fail-closed）；
- `roles.guard` 旧实现数组 + 未设 mode 时 `canNext` 保持 true（已改 fail-closed）；
- ALS 的 `systemChannel` 旧实现可把已登录请求抬到 system（已改只在匿名生效）。

**证据**：见上；另 `apps/server/libs/config/src/modules/auth.config.ts:99-104`
明确写「两个强制开关默认关闭（观察模式）」，`apps/server/libs/config/src/validation.ts:500-504`
在生产要求显式设置（`AUTH_ALLOW_OBSERVE_IN_PROD=1` 可豁免）。

**为什么它是根因**：observe 本身是合理的上线策略，但当**业务代码里也到处是
`?? 'admin-web'` / `catch -> false` / `status ?? true`** 时，运维开关与代码默认值
会叠加成「默认不阻断」。review 每轮都能找到一个新的「策略读失败/字段缺失/异常分支
→ 放行」路径；修法通常是再加一个 `catch` 或再加一个默认值，而不是把「失败时
拒绝还是放行」收口成策略的一部分。

### R4 元数据覆盖与守卫阶段没有机械门禁

**现象**：有覆盖门禁，但只覆盖 `@Controller` 下的 `@HasPermission`/`@HasRole`
形状；不覆盖：

- `@WebSocketGateway` / 动态 handler / 未挂 Guard 的端点；
- visitor deny、旧账号隔离维度 白名单、数据 scope、Sign/CAP/Device 档位；
- 「这个 Guard 在 JWT 之前，不能读 `request.user`」这类**阶段契约**；
- 「这个端点必须要求 admin 旧账号隔离维度」这类**语义**。

**证据**：

- `apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts:12-14`：
  判据是「`@Controller` 下每个非 private/protected 方法必须有权限/角色元数据或登记豁免」；
- `apps/server/apps/api/test/api/auth/authorization-matrix.scan.ts:299-340`：
  生成式矩阵也只扫 controller/handler；
- `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts:20-33`：
  黄金序列把 Device 在 JWT 之前**钉死**，但没有判据说「pre-auth guard 不得依赖
  post-auth 上下文」；
- `apps/server/libs/guards/src/guards/visitor.guard.ts:70-73`：visitor deny 是方法级
  手动装饰器，新增读端点不会自动继承。

**为什么它是根因**：门禁保护的是「形状」，review 发现的是「语义」。
下一个端点只要挂上 `@HasPermission` 就能过覆盖门禁，即使它忘了 `@VisitorDeny`、
忘了 admin 旧账号隔离维度、忘了数据 scope；下一个 Guard 只要顺序不变就能过 guard-order，
即使它读了一个该阶段还不存在的字段。

### R5 授权与数据权限双源 / 双写

**现象**：「能不能看这个菜单/按钮」与「能不能执行这个动作/看这行数据」由不同服务计算：

- `/auth/permissions`：`menu.shared.service.ts` 从菜单 + 实时 membership 派生；
- Guard：`rbac-authorization.provider.ts` 从角色 + 菜单 + 缓存派生；
- 数据权限：`DataScopeService.resolveForUser` 与
  `RbacAuthorizationProvider.getDataScope` 各算一次描述符；
- RLS：`als.interceptor.ts` 再把描述符翻译成事务 GUC。

**证据**：

- `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:120-167`：
  `/auth/permissions` 的 visitor/root/COMBINE 分支；
- `apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts:231-296`：
  Guard 的 `getPermissions` 自己再算一遍（角色面经 `getRoles`，权限面读菜单/缓存）；
- `rbac-authorization.provider.ts:297-330`：`getDataScope` 在 provider 内做 ct 校验；
- `apps/server/libs/system/src/data-scope/data-scope.service.ts:280-345`：又一套
  `assertUserInScope` / 目标保护；
- `als.interceptor.ts:43-77`：再消费 provider 的描述符并写 RLS 设置。

**为什么它是根因**：同一语义（visitor、root 短路、角色合并、部门天花板）在
「前端权限串」「后端 Guard」「数据行过滤」「RLS」四处各有一份实现。review 每轮
都能找到一处与另一处不一致：前端显示写按钮而后端 40105、`/auth/permissions`
与 Guard 的 root/visitor 口径不同、设备 list 有角色门但 read 没有 scope。
修一处不会自动修另外三处。

### R6 handler / service 补丁式判定

**现象**：授权判定越来越多地出现在 controller / service 内部：

- device controller：每个方法手挂 `@HasRole` + `@VisitorDeny`，service 再按
  `isUserInScope` 过滤；
- monitor：`resolveVerifiedUserId` 在 controller 内做完整 AT 校验；
- user_lock：`resetUserLock` 在 controller 内 `assertUserInScope` +
  `RequireSensitiveForTarget`；
- wechat：`旧账号类型断言` 在 service 内逐个入口调用；
- opaque admin：改密/清密/锁屏各自 `assertUserInScope`。

**证据**：见第 1 节第 2/7/11 行；另
`apps/server/libs/auth/src/modules/wechat/wechat-auth.service.ts:742-754` 的注释
明确写「这些端点只要求 JWT，入口声明不是权威值」。

**为什么它是根因**：每个补丁都解决一个已发现路径，但把「这个动作需要什么」
从「策略」降级成「这个 handler 记得调什么」。下一个 handler 只要复制相邻实现，
就会继承相邻实现的缺口；review 也会继续在「新 handler 少调了一个 assert」上
发现新问题。补丁越多，越难回答「全局到底有哪些授权不变量」。

### R7 测试拓扑 ≠ 运行拓扑

**现象**：

- 默认单测只收 `apps/api/src/**`、`libs/*/src/**`、`test/architecture/**`，
  不收 `test/api/**` / `test/integration/**`；
- 关键 auth API 套件在 `test:security`，只有 CI 的 `auth-api` job 在
  `DOTENVX_KEYS` 存在时跑；fork PR 直接 skip；
- prepush 只跑 `turbo run test`，不跑 `test:security`；
- 小程序 Batch B 用 mock `wx.login` / `getPhoneNumber`，真机与真实凭证 smoke
  留到 Batch C；Batch A 的 wechat API spec 用本地 HTTP stub；
- 曾有 auth api-spec 收集期失败，导致 `test:security` 实际未执行。

**证据**：`apps/server/apps/api/vitest.config.ts:22-26`；
`apps/server/package.json:52-53`；`.github/workflows/ci.yml:590-599`；
`tooling/scripts/src/ci/prepush.ts:156-163`；
小程序 OPAQUE 测试整组 `describe.skip`（历史 `auth.test.ts`，B3 已删除）；
`overnight-worklog.md:746`。

**为什么它是根因**：review 的「已修」经常由单测/架构 spec 证明，而真实 HTTP、
真实端、真实凭证路径不在同一套门禁里。测试客户端（supertest helper、mock wx、
内存缓存）与真实客户端（浏览器 cookie/CSRF、小程序 storage/signKey、桌面
loopback）不是一回事；一旦真实端接入，旧的「已修」会以新症状出现。

### R8 文档 / 契约 / 生成物不是可执行不变量

**现象**：

- review 文档是**快照**（`auth-audit-2026-12-11.md:3-10` 明确写「正文结论与证据按
  该基线保留、未追改」），下一轮 reviewer 读到的是旧状态；同一问题会在新快照里
  以新编号再出现；
- 契约字段与运行时不一致（`sid?` 可选但运行时必需）；
- 新错误码/新 DTO 要手工同步 contract enum、ErrorMap、手抄码表、i18n、
  OpenAPI、`schema.d.ts`、文档基线；
- 计划文档写「已完成」时工作区可能未提交、未合并（`overnight-worklog.md:402`
  的 N12-09 已明确警告）。

**证据**：见第 1 节第 10 行；另
`apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md:1058-1063`
（OpenAPI 未重生成导致 prepush/CI 必红）、
`auth-app-otp-login-plan.md:237-254`（40137 五层同步清单）。

**为什么它是根因**：文档/契约承担了「状态账本」和「不变量」两个职责，但两者都
不是机器可执行的。review 找不到一个「当前哪些不变量已由代码/测试承诺」的单一
账本，只能重新读代码；读到的又是不同快照，于是重复发现、重复修、重复漂移。

---

## 3. 每个根因「为什么 review 还会再犯」

| 根因                                 | 新代码的默认路径（变更路径）                                                                                                                                                | review 看到的新实例                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **R1 无 AuthContext/AdmissionGuard** | 新增 controller → 复制相邻 controller 的 `resolveClientContext` + `@HasPermission`；新增 strategy → 自己再比较一次 旧账号隔离维度；新增 Guard → 自己决定 `admin-web` 默认值 | 「这个端点没校验 旧账号隔离维度」「这个端在登录入口被 observe 放过了」「原生端在这个 Guard 里被当成 admin-web」                           |
| **R2 多份会话表示**                  | 新增令牌/会话能力 → 选一份表示写入（AT claim / Redis / RT 行），忘了另外两份；新增撤销场景 → 只清其中一处                                                                   | 「登出后旧 AT 还能用」「改密后 RT 还能刷」「MFA verified 与 AT 的 mfaSetup 不一致」                                                       |
| **R3 默认 observe/静默降级**         | 新增策略读取 → `try/catch` 后 `return false` / `?? default`；新增强制开关 → 默认关闭 + warn；新增配置字段 → 缺省值选宽松                                                    | 「策略服务抖动时这个端被放行」「空字符串被解析成 0」「生产漏配开关仍是 observe」                                                          |
| **R4 元数据/阶段无门禁**             | 新增端点 → 只挂 `@HasPermission` 过覆盖门禁；新增 Guard → 只保证顺序不改；新增 visitor 敏感读 → 忘了 `@VisitorDeny`                                                         | 「这个 handler 有权限元数据但没 旧账号隔离维度 门」「这个 socket/动态 handler 完全不在矩阵里」「这个 pre-auth Guard 读了 `request.user`」 |
| **R5 授权/数据权限双源**             | 新增权限展示 → 改 `menu.shared`；新增 Guard 判定 → 改 provider；新增数据过滤 → 改 `DataScopeService` 或 RLS；三处不同步                                                     | 「前端有按钮但后端 40105」「`/auth/permissions` 与 Guard 的 root/visitor 结果不同」「设备 list 有角色门、read 没有 scope」                |
| **R6 补丁式判定**                    | 新 handler → 复制相邻 handler 的 `assertUserInScope` / `旧账号类型断言` / `resolveVerifiedUserId`；漏一个分支就产生新缺口                                                   | 「这个 by-id 写路径没调 scope」「这个 wechat 入口没调 `旧账号类型断言`」「这个心跳没复用完整 AT 校验」                                    |
| **R7 测试拓扑错位**                  | 新功能 → 写单测 mock Guard/Provider；API spec 需要 PG/Redis/env，放到 `test/api`；真实端用 mock wx / supertest helper                                                       | 「单测绿但真实 HTTP 401」「`test:security` 没跑/收集失败」「mock 通过、真机失败」                                                         |
| **R8 文档/契约漂移**                 | 新 DTO/错误码 → 只改代码；review 文档 → 只写结论不写状态；计划 → 先写「已完成」后补记录                                                                                     | 「OpenAPI 生成物过期」「`sid` 契约可选但运行时必需」「上一轮说已修的问题这轮又出现」                                                      |

**复发路径图**：

```mermaid
flowchart LR
  A[新增端点 / 端 / 守卫 / 策略 / 测试] --> B{复制最近的实现}
  B --> C[controller 各自 resolveClientContext<br/>手挂装饰器与 assert]
  B --> D[Guard 按全局黄金顺序执行]
  C --> D
  D --> E{该阶段能读到权威上下文吗}
  E -- 否 --> F[回落默认 admin-web /<br/>cookie-only 设备 / 空 scope / observe]
  E -- 是 --> G[继续业务判定]
  F --> H[review 发现越权或口径不一致]
  G --> H
  H --> I[在发现点加补丁：<br/>新装饰器 / 新 assert / 新 catch / 新例外]
  I --> J[本轮 review 通过]
  J --> A
  style F fill:#ffe0e0
  style I fill:#fff3cc
```

这张图的重点是：**补丁让本轮通过，但没有改变 B 的复制源**。只要 `AuthContext` /
`AdmissionGuard` / `AuthPolicyService` 没有成为新的复制源，A → B → F → H → I 的循环
就会继续。

---

## 4. 架构级修复优先级

### P0：必须先做，否则继续加补丁仍会复发

**按根因映射**：R1（AuthContext/AdmissionGuard）、R3（默认 observe/静默降级）、
R4（元数据/阶段门禁）必须先修；R5 的单一 PDP 是 `AuthPolicyService` 的核心，
与 R1 同批。R2（会话表示收敛）、R6（补丁式判定清理）、R7（测试拓扑）、
R8（生成物一条命令）可以放到 P1，但其中 AT 瘦身、`test:security` 门禁、
生成物 CI 比对应作为 K 批次的并行护栏，不能等所有端点迁完再补。

1. **`AuthContext`（请求级上下文）**
   - 一次解析：`clientType`（声明值 vs 服务端权威值）、`旧账号隔离维度`、`device`
     （id/source/proof）、`user`（id/status）、`session`（sid/deviceId/
     clientType/absoluteExpiresAt）、`credential`（AT/RT/OTP/OPAQUE/WeChat）、
     `policy`（端策略快照）。
   - 明确阶段：`pre-auth` 只能拿到声明值与设备/风险因子；`post-auth` 才能拿到
     AT/会话/用户；**禁止 pre-auth Guard 读 `request.user`**。
   - 所有 controller / Guard / interceptor 只消费同一份 context，不再各自
     `resolveClientContext` / `resolveGuardRequestClientType`。

2. **`AdmissionGuard`（单一账号判定）**
   - 入口 `clientType` → 期望 旧账号隔离维度 只算一次；
   - 登录入口、OTP/OPAQUE/WeChat/OAuth、refresh、JWT 校验都走同一个判定；
   - 跨 旧账号隔离维度 用独立错误码（计划中的 40137）并在身份解析点抛出，不依赖
     `旧准入强制开关` 的业务分支；
   - `旧准入强制开关` / `AUTH_CLIENT_ENFORCE` 只作为部署模式，不再散落在
     业务代码里。

3. **`AuthPolicyService`（单一 PDP）**
   - 输入：`AuthContext` + action/resource；
   - 输出：allow/deny + reason + obligations（step-up、visitor 只读、数据 scope、
     target protection、端策略）；
   - 权限、角色、visitor、数据权限、目标保护、MFA/Sign/CAP 档位都在这里组合；
   - `/auth/permissions` 变成同一个 service 的**投影**，不再有第二套菜单计算；
   - Guard 只做「取 context → 调 policy → 执行 obligation」。

4. **机械门禁升级**
   - 覆盖门禁从「`@Controller` + `@HasPermission`」扩到：
     `@Controller` / `@WebSocketGateway` / 动态 handler，且元数据必须包含
     `permission|role` + `旧账号隔离维度` + `visitor` + `dataScope` + `sign/cap/device` 档位；
   - 增加「pre-auth Guard 不得读 `request.user`」的结构测试；
   - 增加「controller 不得直接调用 `resolveClientContext`」的 grep 门禁；
   - `AUTH_*_ENFORCE` 只允许在 `AdmissionGuard` / `AuthPolicyService` 读取，
     其它文件出现即红。

### P1：P0 之后做，能显著降低复发面

5. **收敛会话/令牌表示**：AT 只保留身份/会话引用（`sub`/`sid`/`av`/`ct`/`旧账号隔离维度`），
   角色/权限快照不再作为权威；RT 行 + Redis session + policy 行由同一个
   session state machine 管理；MFA 的「登记」与「本次证明」拆成两个状态。
6. **测试拓扑对齐运行拓扑**：真实 HTTP + 真实 PG/Redis 的 auth 套件进入
   merge gate（至少 `test:security` 在 prepush 或 required check）；fork PR 跑
   非 DB 子集；增加「测试收集失败即红」的守护；真实端 contract test
   （浏览器 cookie/CSRF、小程序 storage/signKey、桌面 loopback）独立成层。
7. **文档/契约变成可执行不变量**：`contract → ErrorMap → i18n → OpenAPI →
   schema.d.ts → 文档基线` 一条命令生成 + CI 比对；review 文档增加「状态账本」
   字段（finding id / 修复 commit / 验证 spec），并明确「快照不追改」；
   计划里的「已完成」必须绑定合并后的 commit。

### P2：可以后置，但不要在 P0 前恢复功能批次

8. 端策略管理 UI、指标/看板扩展、legacy 微信清理、`user_oauth` 自助绑定/解绑、
   App 旧账号隔离维度 OTP B2-B4、自建扫码/设备发现。原因见 `overnight-worklog.md:793-799`：
   这些都是在旧判定模式上继续加端点，会扩大 P0 的复制面。

---

## 5. 与当前 S1-S5 止血的关系

S1-S5 是**正确的止血**：它们堵住了当前可复现的越权/泄露路径，并补了真实
HTTP/PG/Redis 的行为测试；这些测试在架构迁移后应继续作为验收基线保留。
但它们不是架构收口，原因如下：

| 止血项                 | 现在修了什么                                                                     | 为什么不是收口                                                                                            | 未来被谁吸收                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **S1 设备/visitor**    | device read/lock/ban 角色门、空闲设备 scope、visitor 授权、monitor active 行     | 角色门与 `@VisitorDeny` 是逐端点手工挂；设备 `read`/`list` 仍无行级 scope；visitor 后缀白名单仍是独立规则 | `AuthPolicyService` 的 `visitor` / `旧管理端隔离值` / `dataScope` obligation；端点装饰器退化为元数据声明 |
| **S2 覆盖门禁/ALS**    | CRUD/类级权限覆盖、PREEMPTION 限制、ALS `systemChannel` 只对匿名生效             | 覆盖仍只扫 `@Controller`；ALS 仍是「描述符翻译器」，不是授权决策点                                        | `AuthContext` 提供统一上下文；`AuthPolicyService` 决策；覆盖门禁扩到 socket/动态 handler                 |
| **S3 MFA/OPAQUE/日志** | MFA 首绑 reauth、备用码耗尽回落、OPAQUE 账号级限流、日志摘要、OTP 锁定/SMS bizId | 每个入口仍自己决定「要不要 reauth」「要不要限流」「日志打什么」；MFA 三套状态位仍在                       | `AuthContext.credential` + `AuthPolicyService` 的 step-up obligation；日志由统一 audit 投影              |
| **S4 40109/observe**   | 过期 RT 行过滤、40109 自愈、显式 observe 开关                                    | 客户端自愈是 UX 补丁；observe 仍是两套开关 + 代码默认值；会话状态仍分散在 RT 行/Redis/AT                  | 单一 session state machine；`AuthPolicyService` 的部署模式；客户端自愈可保留为 UX                        |
| **S5 指标**            | OAuth 失败指标、geo 旁路、policy cache 单样本                                    | 指标修正不改变判定路径；标签仍从分散的 `request.user` / 声明值取                                          | `AuthContext` 统一标签；指标层保留                                                                       |
| **T1 测试基建**        | auth api-spec 收集失败根因与守护                                                 | 只修了「能收集」，没有改变「关键套件不在默认门禁 / 真实端用 mock」                                        | 测试拓扑 P1；`test:security` 进 merge gate                                                               |

**结论**：S1-S5 应作为「行为契约」保留，但实现层在 `AuthContext` / `AdmissionGuard` /
`AuthPolicyService` 落地后要**主动删减/合并**，否则会变成新的历史包袱：
例如 `VisitorDeny` 逐端点装饰器、`resolveVerifiedUserId`、`旧账号类型断言`
逐个入口调用、`menu.shared` 的第二套权限计算，都应在目标架构里被吸收。

```mermaid
flowchart TB
  subgraph Stopgap[S1-S5 / T1 止血]
    S1[S1 设备与 visitor 补丁]
    S2[S2 覆盖门禁与 ALS]
    S3[S3 MFA / OPAQUE / 日志]
    S4[S4 40109 与 observe]
    S5[S5 指标]
    T1[T1 测试收集]
  end

  subgraph Target[目标架构]
    AC[AuthContext<br/>一次解析 clientType / 旧账号隔离维度 / device / session / user]
    RG[AdmissionGuard<br/>单一账号判定 / 40137]
    AP[AuthPolicyService<br/>permission + role + visitor + dataScope + target + step-up]
    GATE[机械门禁<br/>元数据 / 阶段 / 生成物 / 真实端契约]
  end

  S1 -. 行为用例保留 .-> AP
  S2 -. 覆盖规则扩展 .-> GATE
  S3 -. reauth / 限流语义 .-> AP
  S4 -. 会话状态机 .-> AC
  S5 -. 指标标签 .-> AC
  T1 -. 测试拓扑 .-> GATE

  AC --> RG --> AP --> GATE
```

---

## 6. 目标架构的最小闭环（供 K 重构计划拆分）

不做「大爆炸重写」，先做一个**能承载所有旧行为的最小闭环**：

1. **`AuthContext` 由 middleware/interceptor 在 Guard 链之前建一次**
   - 只放「可验证的事实」：声明端、cookie/header 来源、设备 id、请求路径；
   - JWT 之后补「权威事实」：AT claims、会话记录、用户行、策略快照；
   - 明确 `pre-auth` / `post-auth` 两个只读视图，禁止跨阶段写。

2. **`AdmissionGuard` 取代分散的 旧账号隔离维度 比较**
   - 登录入口：`clientType -> 旧账号隔离维度`，与用户 `旧账号隔离维度` 比较；
   - JWT/refresh：`session.clientType -> 旧账号隔离维度`，与 `旧会话隔离字段` 比较；
   - 跨 旧账号隔离维度 统一 40137（或既有 40121 的明确子语义），不依赖 observe 开关；
   - `旧准入强制开关` 只控制「部署是否允许 observe」，不控制业务分支。

3. **`AuthPolicyService` 取代 Guard 内的权限/角色/visitor/scope 组合**
   - `permission.guard` / `roles.guard` / `visitor.guard` 只负责把元数据交给 policy；
   - `DataScopeService` 只保留「部门树/描述符计算」这类纯函数，不再承担授权判定；
   - `RbacAuthorizationProvider` 成为 policy 的 RBAC 数据源，不再是第二套决策点；
   - `/auth/permissions` 调用同一个 policy 的 `projectPermissions()`。

4. **会话状态机**
   - 一张状态表（逻辑上）：`active / rotated / revoked / expired / absolute-expired`；
   - AT / RT / Redis session / policy 行都是它的投影，不允许各自解释；
   - 撤销 = 状态迁移 + 投影更新，客户端只处理终态。

5. **元数据 schema**
   - 端点声明：`@Auth({ 旧账号隔离维度, clients, permission, role, visitor, dataScope, sign, cap, device, stepUp })`；
   - 覆盖门禁检查 schema 完整性，而不是只检查「有没有 `@HasPermission`」；
   - Guard 只消费 schema，不再在 handler 内写 `if (用户旧隔离列 !== ...)`。

---

## 7. 应被废弃 / 合并的现有模块

| 现状                                                                                                     | 处置                                                               | 理由                                                                                                  |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `apps/server/libs/guards/src/guards/client-profile.ts` + 各 Guard 自己的 `resolveGuardRequestClientType` | 合并进 `AuthContext`                                               | 同一问题在不同阶段得到不同答案；pre-auth 永远 admin-web 是 App 旧账号隔离维度 P0 的直接原因           |
| `apps/server/libs/system/src/menu/shared/menu.shared.service.ts` 的 `getCorePermissions`                 | 降级为 `AuthPolicyService.projectPermissions()` 的投影             | 与 Guard 的 `RbacAuthorizationProvider.getPermissions` 是两套计算，已多次出现 root/visitor 口径不一致 |
| `apps/server/libs/system/src/data-scope/data-scope.service.ts` 的 `resolveForUser` / `assertUserInScope` | 保留部门树/描述符纯函数；授权判定合并进 `AuthPolicyService`        | 与 `RbacAuthorizationProvider.getDataScope`、ALS、RLS 四处重复                                        |
| `apps/server/libs/guards/src/guards/visitor.guard.ts` 与 `permission.guard.ts` 的 visitor 分支           | 合并为 policy 的 `visitor` 规则                                    | 逐端点 `@VisitorDeny` 无法被覆盖门禁保证；后缀白名单是第二套权限语义                                  |
| `apps/server/libs/guards/src/guards/roles.guard.ts` 的角色组合逻辑                                       | 合并进 `AuthPolicyService`                                         | `@HasRole` + mode + effectiveRoleMode 的组合已多次出现 fail-open 修复                                 |
| AT 契约里的 `roleIds/roleNames/currentRole/mfaSetup`                                                     | 从权威面移除（可保留非权威展示字段，但 Guard 不再读）              | AT 是登录快照，实时 membership 已由 provider/av 覆盖；保留就是第二真源                                |
| `sys_user.mfa_setup` + AT `mfaSetup` + `AUTH:MFA:VERIFIED` 三套状态                                      | 拆成「账号已登记因子」与「本次会话已证明」两个状态                 | 当前最弱路径决定整体强度；`/auth/mfa/verify` 类端点容易再次写错状态位                                 |
| `AuthSharedService` 的登录/会话/策略/审计聚合                                                            | 按 token 签发 / session lifecycle / client policy / audit 拆边界   | 它是多个判定点的共同入口，继续加分支会让复制源更复杂                                                  |
| `user_oauth` 空壳 controller（已删）                                                                     | 保留表/service 供 Google 绑定；自助绑定/解绑等产品需求再单独立计划 | 端点存在但无实现会诱导客户端按「存在即合理」接入                                                      |

---

## 8. 验收判据（机械可核对）

架构迁移是否真的收口，不看「又修了多少条」，看下面这些判据：

1. `apps/server/apps/api/src` 内不再出现 controller 直接调用
   `resolveClientContext` / `assertEndpointClientAllowed`（登录入口由统一的
   `AuthContext` 工厂调用）；grep 门禁为 0。
2. `apps/server/libs/guards/src/guards` 内不再出现 `request.user` 读取早于
   JWT 阶段的结构；`guard-stage.drift.spec` 对每个 APP_GUARD 断言其允许读取的
   context 字段。
3. 所有 `@Controller` / `@WebSocketGateway` / 动态 handler 都在同一份
   authorization registry 里，且元数据包含 只读角色 / dataScope 判据；
   覆盖门禁不再只认 `@HasPermission`。
4. `/auth/permissions` 与 `permission.guard` 对同一用户返回同一权限集；
   由 contract test 直接比较，而不是各自单测。
5. `旧准入强制开关` / `AUTH_CLIENT_ENFORCE` 只在 `AdmissionGuard` /
   `AuthPolicyService` 内出现；其它文件出现即红。
6. `contract → ErrorMap → i18n → OpenAPI → schema.d.ts → 文档基线` 由一条命令
   生成，CI 比对零 diff；新错误码不再依赖手抄清单。
7. `test:security` 进入 merge gate（至少 required check）；fork PR 跑非 DB 子集
   并在 PR 上显式标注；测试收集失败视为红，不允许「0 tests passed」。
8. review 文档带 finding 状态账本（id / 状态 / 修复 commit / 验证 spec）；
   计划文档的「已完成」必须指向合并后的 commit，而不是工作区。

---

## 9. 边界与未验证

- 本文是静态分析，不证明任何运行时漏洞可利用；需要运行时的项仍以
  `auth-audit-2026-12-11.md` 第 11 节与 `auth-permission-audit.md` 第 7 节为准。
- 行号是 2026-12-12 工作区口径；R1/R2/R3/小程序 Batch A/B 的改动尚未提交，
  「已修」需要在合并后的代码上复核（worklog N12-09 同口径）。
- 本文不打印任何 secret / token / PII；引用的日志/审计字段只到字段名与摘要语义。
- 未覆盖：socket/SSE 的真实鉴权、微信真机、邮件/SMS 投递、多副本事件总线；
  这些是 R3 B1-B4 与小程序 Batch C 的范围，不应被本文的「已修」误导。

---

> **2026-12-14 复审结论**：K7c 独立复审发现的 P0 / P1 / P2 已修复（signKey 死锁、CAP 窄回退、
> 签发 / 轮换 旧账号隔离维度 拒绝、override 过期 fail-closed、JWT/WS 非法 clientType 等），自动化证据见
> [账号定权限模型（K7）计划](../../../plans/auth-account-authority-plan.md) 的「2026-12-14 K7c 独立复审与修复」一节。
> 本文保留为 2026-12-12 根因分析快照，不追改正文。
