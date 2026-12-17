# Auth 全链路执行清单（2026-12-12）

> **状态**：执行清单 · 2026-12-12 · 工程收口（2026-12-14：T2 自动化部分完成；**2026-12-16 状态刷新见 §0.1**；**2026-12-17 最终收口与验证**：AU-01..33 全部关闭、D4b 已实现、Q4/Q5 正式 won't-do、Q-App 由中立 QR 取代；复审修复后自动化最终门禁通过，三端手工证据（修复波次前基线）已完成并留证，证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`；本地已提交 26 个 commit `eb8ee611..b34d55f5`，未 push，复审修复波次已在本地工作区完成、未提交；真机 / OS / LNA / SmartScreen / 多副本部署 / 30 天观察为外部发布门禁，见[最终收口计划](./auth-permission-audit-final-closure-plan.md)）。
> **定位**：把 [Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md) 的批次顺序落成
> 可逐项勾选的执行清单；本文**不替代**路线图，也不复制各专项计划的接口、DTO、状态机与错误码。
> **读者**：仓库所有者、调度 Agent、按批执行的实现 Agent、独立 Review Agent。
> **边界**：本文只写状态、依赖、验收与执行顺序；接口细节以
> [Auth 内核重构计划](./auth-kernel-refactor-plan.md)、
> [App realm 登录计划](./auth-app-realm-otp-plan.md)、
> [自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md) 为准。
> **规则**：本文不改业务代码、不 commit / push；不打印 secret / token / 设备标识全值；
> 需要数量时以门禁或扫描结果为准，不写会腐烂的计数。

## 0. 状态快照（2026-12-12）

> 状态口径：**已完成（工作区）**（历史口径）表示代码与测试当时在工作区通过、尚未提交或合并；2026-12-17 收口后
> 实现已本地提交（26 个 commit `eb8ee611..b34d55f5`，未 push），后续提交状态以 `git status` / `git log` 为准。**在途** 表示已有部分文件，但批次验收未闭合。

| 事项              | 状态              | 说明 / 证据                                                                                                                               |
| ----------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| K0 / K1 / K2 / K3 | **已完成**        | `AuthContext`、JWT facts、`RealmGuard` observe、准入元数据、`AuthPolicyService` 义务与 native 预认证 CAP；详见 K 计划                     |
| T 真实 server e2e | 已完成            | 真实 NestJS 子进程 + 真实 HTTP + 隔离 PG / Redis 的 server-e2e 底座；入口 / 义务套件已落地；入口见 `apps/server/apps/api/test/server-e2e` |
| H0a               | 已完成            | 扫码 / 快捷登录的契约、路由与错误码；桌面端口 / 协议 / 签名常量归 H0b（已补 `contract/src/desktop.ts`，ADR 0042）                         |
| operate-log 夹具  | 已完成            | 真实 server e2e 的 operate-log 夹具，用于审计链路跨层断言                                                                                 |
| K3.5              | **已完成**        | 全 handler 元数据回填、覆盖报告与豁免表；见 §2                                                                                            |
| M0a               | **已完成**        | admin-mobile 数据面（contract / DB CHECK / 策略种子 / 维护任务），无登录入口                                                              |
| Q0                | **已完成**        | login intent 纯状态机（Lua CAS、tombstone、deadline），无 HTTP / 限流 / 审计接线                                                          |
| Q5 调研           | 已归档（backlog） | [扫码抗截图 / 抗翻拍调研](../industry-research/qr-screenshot-photo-protection-research.md)；不阻塞 Q0–Q3 与 M2                            |

> 注：交付路线图与本清单的批次状态已同步；后续状态变化仍以本文 §0 与对应批次表为准。

### 0.1 状态刷新指针（2026-12-16；2026-12-17 收口更新）

> 下面是 2026-12-16 的状态刷新；§0 与下方批次表保留 2026-12-12 快照原文，不改写历史。

- **2026-12-15 夜间全量审计**：四路审计 + 修复 + 独立复审 + 真实 HTTP/PG/Redis 验证已完成自动化部分；历史批次已提交 `95719150..d05fafc2`，Round 2 审计项已分 7 个本地提交 `5bb3cba5..65936b1d`，文档跟进为本地提交（均未 push；2026-12-17 收口合计 26 个本地提交 `eb8ee611..b34d55f5`）；无未处理复审 P0/P1。见 [评审快照](../review/backend/auth-module-audit-2026-12-15.md)、[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)、[遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md)、[决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)。
- **R2**：策略 CRUD + admin 配置页 `/system/auth-policy`、会话管理 UI、MFA 管理 UI、admin 通配匹配均已落地；AuthPolicy 菜单在 System 下可见。
- **R3**：B0 / B1 / B2 已完成（指标、跨实例事件总线与 reconcile、清理任务）；**B3–B4 工程前置已随 2026-12-17 收口波次闭环**（CAP 共享 Redis、跨实例失效、OPAQUE GETDEL、实例身份 / 日志 / 心跳、socket websocket、nginx / SSE、观测基线；AU-18 / ADR 0047）；真实多副本拓扑 / staging 演练 / 30 天生产观察仍属外部发布门禁。
- **OpenAPI / 契约**：`x-walnut-guards` / `x-walnut-permission` / `x-walnut-role` / `x-walnut-role-mode` 已注入；`currentRole: string | null`，新签 AT 使用 `sid` 必填的 `IWalnutAdminIssuedAccessTokenPayload`。
- **生产准入**：`NODE_ENV=production` 拒绝未设置或显式 `observe`（仅限时 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 豁免）；dev / test / stage 保持默认 `observe`。
- **真机 / 产品面**：2026-12-17 三端最终闭环（Web / Desktop 安装态 0.2.8 / Miniapp DevTools）已执行并留证，见[三端手册](../monorepo/three-end-closed-loop-verification.md) §8；真实设备 / OS 深链 / LNA / SmartScreen / 微信真机仍待人工，完整剩余项以 [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md) 为准。

## 1. 执行原则

1. **API-first**：先落 contract / 路由 / DTO / 错误码 / 服务端策略与 OpenAPI，再由客户端消费生成类型；
   不为「先做出界面」造临时接口或前端假数据。
2. **认证链不用 mock**：OTP 生成、缓存、校验、失败计数、限流、realm 判定、审计、Guard 顺序都必须
   真实执行；唯一允许替换的是外部短信 / 邮件 / legacy 微信 API 的 **provider / HTTP client 边界**。
3. **真实 server + 测试 PG / Redis + 真实 HTTP**：批次验收必须有真实 NestJS 进程、真实 cookie /
   token / 签名、真实 PG 行与 Redis 状态；只写「单测通过」不构成批次验收。
4. **不手搓 JWT、不伪造会话**：测试 token 必须由真实登录 / 刷新产生；负路径用真实刷新、真实踢人、
   真实短 TTL、真实停用 / 锁定构造，不能拼 payload 冒充。
5. **UI 只在必须环节启用**：扫码确认页、桌面 / 移动确认页、快捷登录入口这些必须有 UI 的环节才做
   界面；纯服务端批次不先铺 UI，登录页只保留当前可用的最小入口。
6. **K 是功能批次的硬前置**：K3.5 未收口不做 K4；K4 未冻结不开工 QR / device 端点；依赖不满足的
   批次一律标记 `blocked`，不按「可并行」处理。

## 2. K3.5 执行清单（已完成；历史检查清单）

### 2.1 全量扫描面

覆盖范围以覆盖门禁的扫描结果为准，不能只扫 `modules/**`：

- **HTTP controller**：`apps/api/src` 与 `libs` 下的全部 `*.controller.ts`，含 CRUD 复合装饰器
  生成的路由；`apps/server/apps/api/src/app/app.controller.ts` 与
  `apps/server/libs/app-domain` 下的 controller 必须单独确认 owner。
- **SSE**：`@Sse` handler 与 OAuth 等 SSE 入口进入清单，不能因为不是普通 JSON 响应而漏扫。
- **WebSocket**：`@WebSocketGateway` 的 `@SubscribeMessage` handler 进入清单；`afterInit` /
  `handleConnection` 等生命周期钩子排除。
- **类级声明**：类级 `@Public` 必须逐 handler 收窄或登记 `metadata-exception`，不能整类放行。
- **豁免表**：与 `permission-coverage.registry` 合并为一张账本，不新增第二张表；扫描报告按模块与
  入口类型分组输出。

### 2.2 回填规则

1. **按模块回填**，优先登录 / 刷新 / OAuth / 设备 / 用户自助端点；每个 handler 只加元数据，
   不改行为、不改错误码。
2. **管理面默认 `@RequireRealm(Realm.ADMIN)`**：`system`、`app` 组合根、`app-domain` 等管理面
   端点一律默认 admin realm，`@HasPermission` / `@HasRole` 作为资源授权叠加在 realm 类别上。
3. **`@AuthenticatedOnly` 只给真正两端共用并登记的自助端点**：逐条写 `owner` / `reason` /
   `expiresAt`；管理面不得用 `@AuthenticatedOnly` 绕过 realm 声明。
4. **匿名入口用 `@Public({ reason })`**，并补 `@RequireClientType(...)` 收窄；OAuth callback 是
   显式例外：`@Public` + `reason` + state 绑定，不补 `@RequireClientType`，登记 `kind=metadata`
   例外。
5. **每个 handler 恰好一个准入类别**：`@Public` / `@AuthenticatedOnly` / `@RequireRealm` 三选一；
   `@RequireClientType` 只是收窄条件，不构成第二类别；`@Public` 与 `@AuthenticatedOnly` 不得混用。
6. **禁止 blanket**：不允许「整个文件一个 `@AuthenticatedOnly`」或为了过门禁批量复制注解；Review 按
   模块抽查，管理面豁免尤其要少。

### 2.3 门禁与完成判据

- 覆盖门禁**硬失败**：零缺失，或全部命中未过期、未悬空、未重复的豁免；报告作为 PR 描述附件。
- `@AuthFlow` **entry 集合冻结**：K3.5 前后 `auth-entry.registry` 的 handler 清单 diff 必须为 0；
  不得把 device / initial / cap / sign / lang 等入口变成 entry。
- 每个 `@AuthenticatedOnly` 都有登记，且 app realm AT 调这些 handler 的预期矩阵逐条通过。
- 真实 server 在 `AUTH_ADMISSION_MODE=entry` 下既有 API 冒烟全绿；K3.5 只加元数据，行为不变。
- 验收命令：

```bash
pnpm --filter @walnut/server test -- auth-metadata-coverage
pnpm --filter @walnut/server test
pnpm walnut prepush
```

**回滚**：只加元数据，`AUTH_ADMISSION_MODE` 仍为 `observe` / `entry`；回滚即 revert 注解。
**禁止**在 K3.5 同时切 `all` —— 切全量是 K4 的事。

## 3. 批次执行清单（K3.5 之后）

> 每批的接口、DTO、状态机、错误码与文件面见对应专项计划；本表只写目标、依赖、验收、测试类型与
> 状态。每批完成定义见[交付路线图](./auth-full-chain-delivery-roadmap.md) §7.1。

### 3.1 内核 enforce

| 批次 | 目标                                                         | 依赖 | 验收                                                                                                                                                                   | 测试类型        | 状态       |
| ---- | ------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------- |
| K4   | `EnforceAll` + 删除 controller / strategy / service 手写准入 | K3.5 | `all` 模式全量回归；`resolveClientContext` / `assertEndpointClientAllowed` 调用点清零；40121 / 40122 owner 正确；OAuth state 绑定；WS 握手；`test:security` / e2e 全绿 | 真实 HTTP + e2e | **已完成** |

### 3.2 app realm 登录

| 批次 | 目标                                                                                                         | 依赖                                      | 验收                                                                                                                                                                     | 测试类型                | 状态                                          |
| ---- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | --------------------------------------------- |
| B2   | 后端 OTP app realm（手机 + 邮箱）：白名单、realm 隔离、标识规范化、并发注册、限流、审计、能力探测            | K2 / K3（已完成）；新端点自带 K3.5 元数据 | 真实无 cookie 小程序客户端 send / verify 全链；新用户自动建 app 用户；跨 realm 40137；admin OTP 零回归；限流与日预算；审计不含 PII；OpenAPI / ErrorMap / i18n 零 diff    | 真实 HTTP + integration | **已完成**                                    |
| B3   | 小程序登录页改为「手机 / 邮箱 OTP」主卡片 + 可选 openid 登录（开关控制）；删手机号快速验证与 OPAQUE 必败表单 | B2                                        | 小程序 runtime / 真机：发送倒计时、验证码登录、协议勾选、错误文案；无 `getPhoneNumber`、无 OPAQUE 表单；openid 入口仅在开关开启时出现；不删 `sys_user_wechat` / 微信模块 | 真机 + 小程序 runtime   | **已完成（自动化；真机/runtime 待人工证据）** |
| B4   | app 账号密码：登录、设置、修改、reauth OTP；小程序密码 tab                                                   | B2、B3                                    | 真实无 cookie 小程序：密码登录 / 设置 / 修改 / reauth ticket 全链；错误口令常数时间假校验；KDF 耗时与限流；admin OPAQUE 不受影响；OpenAPI 零 diff                        | 真实 HTTP + 真机        | **已完成（自动化；真机/runtime 待人工证据）** |

### 3.3 移动端

> **历史标注**：M0a / M0b / M1 / M2 的 `admin-mobile` 是立项时的过渡载体，K7c（迁移 179356）
> 已完全删除，不再签发；现役统一 `mobile-app` 的 admin / app 会话（管理员 OTP + MFA）。
> 批次记录保留为实施历史。

| 批次 | 目标                                                                                               | 依赖              | 验收                                                                                                                                                      | 测试类型                       | 状态                                          |
| ---- | -------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------- |
| M0a  | admin-mobile 数据面：contract / realm 映射 / DB CHECK / 策略种子 / 默认策略 / 维护任务；无登录入口 | H0a（已完成）     | contract 测试与快照；迁移 + 策略种子 parity；维护任务对 admin-mobile 的过滤正确；无新端流量                                                               | integration（contract / 迁移） | **已完成**                                    |
| M0b  | admin-mobile 登录入口 + Risk / CAP / Sign 原生预认证 + admin-mobile CAP 显式 override 契约         | M0a、K4、CAP 扩展 | 真实无 cookie admin-mobile：OPAQUE / OTP / MFA 登录；CAP 按显式 override 判定；Sign / Risk 不误杀；admin-web / admin-desktop 档位不变；`test:security` 绿 | 真实 HTTP                      | **已完成**                                    |
| M1   | 移动壳登录：admin-mobile 走 admin realm；mobile-app 走 app realm；按构建形态固定 `x-client-type`   | M0b、B2 / B4      | 真实设备 / 模拟器 + 真实后端：登录 → 刷新 → 权限 → 踢人 → 绝对过期；header 与构建形态一致；mobile-app 不打 admin 端点；会话持久化与安全存储               | 真机 + 真实 HTTP               | **已完成（自动化；真机/runtime 待人工证据）** |
| M2   | admin-mobile 扫码确认（相机 / 相册、权限、扫码页、确认页、深链 intent-filter）                     | M1、Q1            | 真实手机扫 admin-web 二维码：scan → confirm → Web exchange 全链；确认端响应不含 token；相机权限拒绝有降级提示                                             | 真机                           | **已完成（自动化；真机扫码待人工证据）**      |
| M3   | 发布配置：Android 签名、商店审核、真机矩阵、隐私合规复核                                           | M2                | 安装包可安装；目标 Android 版本与屏幕矩阵通过；隐私声明含相机 / 相册；回滚安装包可用                                                                      | 真机（人工）                   | **未开始**                                    |

### 3.4 自建扫码

| 批次  | 目标                                                                                     | 依赖          | 验收                                                                                                                                                                  | 测试类型                  | 状态                                                                                    |
| ----- | ---------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------- |
| Q0    | login intent 纯状态机：类型、Lua CAS、tombstone、deadline；无 HTTP、无限流 / 审计接线    | H0a（已完成） | 真实 Redis：合法迁移全覆盖；非法迁移 CONFLICT；过期 EXPIRED；并发 confirm / exchange 只有一个赢家；租约过期收敛为 CONSUMED；键前缀受保护                              | integration（真实 Redis） | **已完成**                                                                              |
| Q1    | QR 服务端端点：ticket / status / scan / confirm / cancel / exchange + DTO + integration  | Q0、K4        | 真实 HTTP + 真实 PG / Redis：create → scan → confirm → exchange 全链；确认端拿不到 token；跨 realm 确认端换不到会话；重复兑换 40052；`matchCode` 展示；开关关闭 50301 | 真实 HTTP + integration   | **已完成**                                                                              |
| Q2    | Web 扫码 UI：API 模块、替换占位 QR 组件、状态机 UI、确认页、i18n                         | Q1            | admin 构建 + e2e 双 context：QR tab 仅在开关打开时渲染；无假二维码；状态轮询与过期刷新；确认页需要 admin 登录；40109 提示换账号 / 退出                                | e2e                       | **已完成**                                                                              |
| Q3    | 端点接线：审计 / `sys_log_auth` / 40109 预检 / Redis 限流 / 指标 / 日志 canary           | Q2、D4a       | e2e 全链；审计类型与 digest 正确；限流跨实例；日志不含 ticket / verifier / token / 手机号 / 邮箱原文；指标可抓取                                                      | e2e + integration         | **已完成**                                                                              |
| Q-App | 小程序扫码（app realm）：已登录小程序扫 app realm Web 二维码，复用 intent 状态机与扫码页 | B3 / B4、Q1   | 小程序 runtime / 真机：扫码 → 确认 → app realm Web 会话；**不确认 admin-web**；跨 realm 明确拒绝；无 token 泄露                                                       | 真机 + 小程序 runtime     | **已由中立 QR 取代（O-01 / O-16）**：admin-web 双域承载 app 扫码，不建独立 app Web 站点 |
| Q5    | 扫码抗截图 / 抗翻拍：只提高成本、非安全边界                                              | Q3 + M2       | 调研已归档；**不把截屏检测当安全边界**；P0 仍是短 TTL + 一次性 + 发起端绑定 + `matchCode` + 显式确认；不阻塞 Q0–Q3 / M2                                               | 调研（无实现）            | **正式 won't-do（O-19）**                                                               |

### 3.5 桌面快捷登录

| 批次 | 目标                                                                                                       | 依赖                                                                                          | 验收                                                                                                                                                          | 测试类型                           | 状态                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------- |
| H0b  | H0 余项：键前缀上收、e2e 常量镜像、OpenAPI / schema 与错误码生成物同步；**桌面端口 / 协议 / 签名常量已补** | H0a（已完成）                                                                                 | 生成物全等；e2e 常量镜像对账；纯收尾，无行为变化                                                                                                              | integration（生成物 / contract）   | **已完成**                                                                       |
| H1   | 深链解析 / 白名单 / 脱敏 / 冷启动排队 / renderer ready 握手 / 最小 IPC                                     | H0a（已完成）                                                                                 | desktop 单测：合法路径与未知 host / path；超长与非法参数；fragment 提取；日志不含 ticket；冷启动排队不丢事件；旧深链只聚焦主窗的行为被替换为可测试解析器      | integration（desktop 单测）        | **已完成**                                                                       |
| H2   | loopback 固定端口 + `/v1/desktop/hello` + CORS / OPTIONS / PNA / Host / Origin / Sec-Fetch-Site / 限流     | H0a（已完成）+ [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)（已批准） | desktop 单测 + curl：Host 不匹配 403；Origin 缺失 / 不在白名单；OPTIONS；非 JSON；body 超限；限流；Windows excluded range 跳过并记日志；不读 / 不设 cookie    | integration（desktop 单测）        | **已完成**                                                                       |
| H4   | 设备密钥原语：Ed25519 生成 / `safeStorage` 加解密 / 签名验签 + `auth_device_key` 表与 repo；无注册端点     | H0a（已完成）+ [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)（已批准） | desktop 单测：生成 / 读取 / 加解密 / 签名验签；迁移 + repo；无注册端点                                                                                        | integration（desktop / 迁移）      | **已完成**                                                                       |
| D0   | device intent 端点：创建 / status / summary / detail / attach / approve / deny / claim + verifier + 签发   | Q0、K4                                                                                        | 真实 HTTP + 真实 PG / Redis：create → attach → approve → claim 全链；summary 签名可验、篡改 / 过期拒绝；确认端拿不到 Web RT；重复 claim 40052；开关关闭 50301 | 真实 HTTP + integration            | **已完成**                                                                       |
| D1   | 设备密钥端点：注册 / 轮换 / 吊销 / 列表                                                                    | H4、D0、K4                                                                                    | 真实 HTTP：注册 → 轮换 → 吊销 → 列表；已吊销 key 不能签名；只允许 admin-desktop；迁移与集成测试绿                                                             | 真实 HTTP + integration            | **已完成**                                                                       |
| D2   | 桌面主进程：直连 summary + 验签、原生确认框、签名、深链解析、IPC；壳内 detail / attach / approve           | D1、H1、D0                                                                                    | 服务端 + 桌面端技术闭环：原生确认框只展示服务端签名摘要；renderer 伪造展示字段被忽略；签名错误 / 过期 / 不匹配拒绝；确认端不返回 token                        | integration（desktop + 真实 HTTP） | **已完成**                                                                       |
| D4a  | 深链-only Web UI：创建 intent、打开 `walnut-admin://auth/device`、claim 轮询、40109、OTP / 密码降级        | D2、D0、H1                                                                                    | e2e：Web 创建 intent → 深链 → 桌面确认 → claim → admin-web 会话；未安装桌面端 / 取消 / 超时降级到密码或 OTP；40109 提示；不弹假确认                           | e2e                                | **已完成（Web 侧真实 e2e 4 passed；OS 深链 / Electron 原生确认等仍待人工证据）** |
| D3   | loopback 探测与唤醒：固定端口列表、`/v1/desktop/intent`、限流、Sec-Fetch-Site 记录                         | D2、H2                                                                                        | desktop 单测 + curl 冒烟：端口回退；LNA 权限态；202 状态；未知 Origin 无 ACAO；`Sec-Fetch-Site: cross-site` 记录；不判身份                                    | integration（desktop 单测）        | **已完成**                                                                       |
| D4b  | loopback 探测 UI：LNA 权限态、固定端口探测、202 状态、失败降级、诊断页 / 兜底页；复用 D4a 入口             | D3、D4a                                                                                       | e2e + admin 单测：探测成功走一键登录；失败降级深链 / 密码 / OTP；权限拒绝有提示；不阻塞 D4a                                                                   | e2e + `test:loopback`              | **已实现（2026-12-17，ADR 0049）**；真实 LNA 弹窗 / OS 深链人工门禁待执行        |

### 3.6 授权收口、多实例与 SSE

| 批次  | 目标                                                                                    | 依赖      | 验收                                                                                                                                    | 测试类型              | 状态                      |
| ----- | --------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------- |
| K5    | Permission / Role 迁全局管线 + `default-deny` + 覆盖门禁硬失败                          | K4        | 无准入类别的非 Public handler 40122；`AppKeyCurrent` 动态权限不被误杀；Throttler 顺序与 40105 / 40106 / 42901 优先级不变；e2e 全绿      | 真实 HTTP + e2e       | **已完成**                |
| K6    | 删除旧开关 / 过渡装饰器，文档与计划状态收口                                             | K5        | cleanup drift spec 零命中；旧 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 与过渡装饰器不再出现；文档门禁与 `build:docs` 全绿；e2e 全绿 | 真实 HTTP + e2e       | **已完成**                |
| R3-B1 | 跨实例事件总线：会话撤销、authzVersion、policy 失效、OAuth SSE 结果投递；reconcile 兜底 | R3-B0     | 双实例 + 真实 Redis：A 踢人 B 可见；总线断开后 reconcile 收敛；重复 / 乱序 / 未知版本不炸；指标与 runbook                               | integration（双实例） | **已完成**                |
| R3-B2 | 清理任务：RT 保留窗口、过期撤销批处理、孤儿 / legacy / policy / audit 收敛、dry-run     | R3-B0     | 真实 PG / Redis：两次执行幂等；保留窗口正确；锁 / 失败 / 并发测试绿；不误删现役会话；指标可抓取                                         | integration           | **已完成**                |
| Q4    | SSE 推送：`/auth/qr/events`、版本去重、断线重连；跨实例走 R3 事件总线                   | Q3、R3-B1 | 轮询 P0 足够；无强体验需求，未来另立项；不阻塞扫码主链路                                                                                | 真实 HTTP + e2e       | **正式 won't-do（O-19）** |

### 3.7 最终集成

| 批次             | 目标                                                                                                                       | 依赖                                         | 验收                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 测试类型                   | 状态                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------- |
| T2 / 最终 Review | 全端、全登录方式、扫码、快捷登录、跨 realm、错误码、装饰器元数据、刷新 / 踢人 / 绝对过期的系统性真实集成测试 + 独立 Review | T、K6、B4、M3、Q3、Q-App、D4b、R3-B1 / R3-B2 | 矩阵全绿；无 mock 认证链；Review P0 / P1 关闭或书面接受；runbook 可执行；文档与计划状态一致。自动化（2026-12-14 本地全量快照）：unit 301 files / 2783 tests passed（2 skipped）；security 19 files / 155 tests；integration 118 files / 1091 tests passed（1 skipped）；六模式 server-e2e（observe / entry / all / default-deny / admin-native / app-password）全绿；OpenAPI / build:docs / prepush 40/40（contract-diff 真跑）绿；CI 覆盖 test:security + server-e2e；e2e 与 DevTools automator 见下方 2026-12-14 自动化补充；真机证据（M3 / B3/B4/M1 / M2 扫码）与 D4a OS 深链 / Electron 原生确认仍待补，Q-App / D4b 产品面待决策。 | 真实 HTTP + e2e + 真机证据 | **自动化部分完成（2026-12-14；真机 / 产品面待补）** |

> **2026-12-14 自动化补充**（本地快照，计数按当日口径）：`pnpm --filter @walnut/e2e test`
> 18 files / 277 tests passed；其中 `tests/journey/device-login.spec.ts` 目标 run 4 passed（真实
> 浏览器点击 `DesktopLoginButton` → 创建 intent → 测试侧真实 admin-desktop 会话 + 临时 Ed25519
> 设备密钥 detail / summary / attach / approve → claim → Web 登录；含 deny 负向）。
> `pnpm --filter @walnut/miniapp test:weapp` 10 passed / 10（含扫码页 mock：mock `wx.scanCode`
> 返回 `walnut-admin://auth/qr#t=<ticket>` + mock `/auth/qr/scan`，验证进入 confirm 阶段、短码、
> origin、掩码账号与 ticket 上报）。仍未覆盖、留待人工：D4a 的 OS 协议真正唤起 Electron、桌面
> 原生确认框、窗口焦点、托盘、DPAPI / Keystore 跨重启；小程序真机相机 / 相册选择 / 微信原生
> 扫码 UI / 权限弹窗；D4b 已于 2026-12-17 实现（ADR 0049），真实 Chromium LNA 权限弹窗 / OS 深链 /
> SmartScreen 仍为人工发布门禁（AU-22）。

## 4. 真实集成测试矩阵

### 4.1 账号与 token 来源

- **账号矩阵**：`root` / `admin` / `developer` / `visitor` / `app-user` / `locked` / `MFA`。
  `locked` 是已有锁定记录或停用状态的账号；`MFA` 是已绑定 MFA 因子的账号。账号由迁移 / seed 或
  测试夹具真实创建，密码 / OTP 走真实登录。
- **token 必须来自真实登录**：admin-web / admin-desktop 走真实登录拿 cookie 与 AT；miniapp /
  app 走真实无 cookie 登录拿 AT + body RT + signKey。刷新、踢人、登出、改密都通过真实 API 触发。
- **禁止手搓 JWT**：不得用测试密钥签一个 payload 冒充过期 / 跨 realm / 错 `ct` 的 token。负路径用
  真实短 TTL、真实撤销、真实停用 / 锁定、真实跨端登录构造；只有「篡改签名」类用例允许在真实 token
  上改动后用真实验签失败。
- **token 维度**：admin-web、admin-desktop、miniapp、app；每种再覆盖过期、撤销 / 踢人、跨 realm、
  错 `ct`（token 声明的端与端点允许集不一致）。

### 4.2 矩阵

| #   | 用户      | token / 端               | 端点族              | 期望码            | 构造 / 断言                                                                           |
| --- | --------- | ------------------------ | ------------------- | ----------------- | ------------------------------------------------------------------------------------- |
| 1   | root      | admin-web                | 系统 CRUD           | 20000             | 真实 root 登录；验证 realm / client 仍受端点声明约束                                  |
| 2   | admin     | admin-web                | 系统 CRUD（有权限） | 20000             | 真实授权账号；权限与角色同时满足                                                      |
| 3   | admin     | admin-web                | 系统 CRUD（无权限） | 40105             | 移除该角色权限后重登 / 刷新；断言权限面拒绝                                           |
| 4   | admin     | admin-web                | 角色门端点          | 40106             | 用不含目标角色的真实账号；断言角色面拒绝                                              |
| 5   | developer | admin-web                | 管理面只读          | 20000             | developer 角色允许的管理面端点；不越权写                                              |
| 6   | visitor   | admin-web                | 系统 CRUD 写        | 40105             | 真实 visitor 登录；写动作被 visitor 语义拒绝                                          |
| 7   | visitor   | admin-web                | 系统 CRUD 读        | 20000             | 仅访问 visitor 被授予的只读子集                                                       |
| 8   | app-user  | miniapp                  | app 自助            | 20000             | 真实 OTP / 密码登录；`/auth/permissions`、`/system/user/me/profile` 全链              |
| 9   | app-user  | miniapp                  | 系统 CRUD           | 40122             | app realm token 打 admin 端点；端点不允许该 client / realm                            |
| 10  | app-user  | miniapp                  | 刷新                | 40121             | 用 app realm 的真实 RT，但请求声明 admin-web；断言客户端 / 会话不一致                 |
| 11  | locked    | admin-web                | 登录                | 40118 / 40104     | 锁定记录命中 40118；账号停用命中 40104；两者都来自真实 DB 状态                        |
| 12  | MFA       | admin-web                | 敏感操作            | 40119             | 未完成 step-up 的真实请求；完成真实 ticket 后重放同一请求得 20000                     |
| 13  | admin     | admin-web                | 登录                | 40109             | 同 `(user, device, clientType)` 已有现役 RT；真实第二次登录                           |
| 14  | 匿名      | admin-web                | CAP 保护的登录入口  | 40116             | 真实 CAP 挑战未完成；不是伪造 header                                                  |
| 15  | 匿名      | admin-web                | CAP 保护的登录入口  | 40117             | 真实 CAP 挑战过期后重试                                                               |
| 16  | app-user  | miniapp                  | OTP send            | 42901（HTTP 429） | 真实连续发送触发限流 / 日预算；断言冷却与 `Retry-After`                               |
| 17  | app-user  | miniapp                  | QR / device         | 50301             | `app.auth.qrcode=0` / `app.auth.deviceLogin=0`；真实开关关闭                          |
| 18  | app-user  | miniapp                  | app 密码            | 50301             | `app.auth.password.authEnable=0`；密码入口不可用                                      |
| 19  | admin     | admin-web（AT 过期）     | 任意受保护端点      | 40101             | 真实短 TTL 等待 AT 过期；刷新后重放成功                                               |
| 20  | admin     | admin-web（RT 被踢）     | 刷新                | 40102             | 真实按 sid 踢 / 全端登出后拿旧 RT 刷新；断言终态                                      |
| 21  | admin     | admin-desktop            | 快捷登录 / 确认     | 20000 / 40122     | 桌面 cookie + 设备签名真实链；admin-web token 打桌面专属端点断言 40122                |
| 22  | app-user  | miniapp（跨 realm 身份） | OTP / 密码登录      | 40137             | 用 app 账号走 OPAQUE / admin 通道，或用 admin 账号走 app 账号密码；真实身份解析点拒绝 |
| 23  | admin     | admin-web                | OPAQUE 登录         | 20000             | 真实 OPAQUE start / finish；错误口令另断言 40103                                      |
| 24  | app-user  | mobile-app（app）        | app 自助            | 20000             | 真实 app realm 无 cookie 登录；body RT；与 `mobile-app` admin 会话的端点隔离          |
| 25  | admin     | admin-web                | 刷新                | 20000             | 真实 RT 轮换成功；旧 RT 在宽限期外重放另断言 40124                                    |
| 26  | admin     | admin-web                | 自助（profile 等）  | 20000             | 真实登录后访问本人资料 / 偏好；不依赖管理面权限                                       |

> 矩阵里的 `42901` 是业务码，HTTP 状态为 429；`50301` 是端点 / 通道关闭；`40137` 是 app realm
> 身份归属冲突。三者都不要用别的错误码兜底。

### 4.3 负路径构造要求

- **真实刷新**：用登录返回的 RT 调真实 refresh，轮换后旧 RT 重放应命中 reuse / 撤销策略；不要直接
  改 Redis 造「已撤销」。
- **真实踢人**：用会话列表 + 按 sid 踢 / 全端登出 API，再拿被撤的 RT 刷新；断言 40102 / 40124。
- **真实短 TTL**：测试环境通过配置把 AT / RT / 绝对 TTL 调短，等待真实过期；不要伪造 `exp`。
- **真实跨 realm**：分别用 admin 与 app 账号真实登录，拿两端 token 互打对方端点；不要手写 realm。
- **真实错 `ct`**：用另一端的真实 token 或真实刷新声明触发；断言 40121 / 40122 的 owner 正确。
- **真实停用 / 锁定**：通过管理 API 或测试夹具改 DB 状态后重新登录 / 刷新；断言 40104 / 40118。
- **CAP / MFA**：走真实挑战与真实 ticket；断言 40116 / 40117 / 40119 后能按协议继续。

### 4.4 覆盖门禁

每个批次至少跑与本批相关的定向用例，合并前跑全量：

```bash
pnpm -C apps/server test
pnpm -C apps/server test:integration
pnpm -C apps/server test:security
pnpm -C apps/server test:server:e2e
pnpm -C apps/server test:server:e2e:entry
pnpm -C apps/server test:server:e2e:all
pnpm -C apps/server test:server:e2e:default-deny
pnpm -C apps/server test:server:e2e:admin-native
# 旧 app-password 专用 suite 已随 P2 统一 OPAQUE / 旧口令硬切删除
pnpm walnut e2e:default
pnpm walnut prepush
```

> `pnpm walnut prepush` 的 `test` 段只跑 turbo 的包级单测，**不含** `test:integration` /
> `test:security` / `test:server:e2e`；prepush 绿不能当作 T2 证据。T2 的矩阵证据必须来自
> 上面这些命令（含全部 server-e2e 专用模式）的真实输出。

T2 额外要求：矩阵按端与登录方式全部执行，人工验收项附设备 / 系统 / 时间 / 结果证据；
D4a 的 OS 深链唤起 Electron / 桌面原生确认框 / 窗口焦点 / 托盘 / DPAPI·Keystore 跨重启、
小程序真机相机 / 相册选择 / 原生扫码 UI / 权限弹窗、D4b 的真实 Chromium LNA 权限弹窗不能以
自动化替代。

## 5. Legacy 清理策略

### 5.1 K4：删除手写准入

- 删除 controller / strategy / service 里的手写 clientType 白名单、realm 比较与入口断言。
- `resolveClientContext` / `assertEndpointClientAllowed` 的调用点清零；保留统一 metadata +
  `RealmGuard` / `AuthPolicyService` 判定。
- K4 只做 enforce 与删除，不再补元数据；发现缺失退回 K3.5，不在 K4 里顺手改声明。

### 5.2 K6：删除旧开关与过渡装饰器

- 删除旧 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 与启动摘要中的旧开关分支；保留一个发布周期
  的 `observe` 能力用于回滚。
- 删除 `SignFreeNative` / `CapFreeNative` 等 B2 过渡装饰器与手写豁免；cleanup drift spec 零命中。
- 删除前确认没有下游批次仍依赖过渡键；K6 与文档状态同批收口。

### 5.3 微信：保留基础 openid，只清高级生态

- **保留**：基础 openid 模块、`sys_user_wechat` 表、openid 绑定 / 解绑、小程序 openid 登录；
  默认由 `app.auth.wechat.authEnable=0` 关闭，打开后按既有行为工作。
- **不保留 / 不实现**：微信开放平台「网站应用」登录、Web / PC 微信 OAuth、小程序手机号快速验证
  （`getPhoneNumber`）、微信扫码登录。
- **不删历史文档**：[微信生态接入路线图](./wechat-ecosystem-roadmap.md)、
  [小程序微信 Auth 子计划](./auth-miniapp-wechat-plan.md) 只作为历史与 legacy 证据；不据此恢复高级
  功能，也不把基础 openid 说成「已取消」。
- B3 只删登录页的高级生态入口与 OPAQUE 必败表单，不删微信模块 / 表 / 基础绑定；openid 登录入口
  受开关控制，不是默认主路径。

## 6. 提交策略

按主题分 commit，一个 commit 只做一件事；scope 用 workspace 包名或基础设施 scope。示例：

| 主题            | 典型 scope                       | 包含                                                         | 不要混入                           |
| --------------- | -------------------------------- | ------------------------------------------------------------ | ---------------------------------- |
| T 底座          | `test(server)` / `ci(tooling)`   | 真实 server e2e、隔离 PG / Redis、operate-log 夹具、失败留证 | 业务端点、临时探针、env-local      |
| 文档            | `docs(docs)`                     | 执行清单、路线图、口径修订、侧边栏                           | 代码与生成物                       |
| 契约 / H0       | `feat(contract)`                 | 路由、错误码、桌面端口常量、生成物同步                       | 手改生成物不跑生成命令             |
| Auth 内核 K0–K3 | `feat(server)`                   | `AuthContext`、RealmGuard、AuthPolicyService、装饰器与测试   | K3.5 回填、K4 enforce              |
| K3.5            | `refactor(server)`               | 只加 metadata、覆盖报告、豁免登记                            | 切 `all`、删手写准入               |
| M0a             | `feat(server)`                   | admin-mobile contract / 迁移 / 策略种子 / 维护任务           | 登录入口、白名单                   |
| Q0              | `feat(server)`                   | intent 状态机与真实 Redis 测试                               | HTTP、限流、审计接线               |
| admin           | `feat(admin)`                    | 扫码 / 快捷登录 UI、API 模块、i18n                           | 服务端协议变更                     |
| miniapp         | `feat(miniapp)`                  | OTP / 密码 UI、可选 openid 入口、runtime 测试                | 删除 `sys_user_wechat` / 微信模块  |
| desktop         | `feat(desktop)`                  | loopback、深链、设备密钥、IPC、确认框                        | 提交设备私钥 / 本机日志            |
| tooling / CI    | `chore(tooling)` / `ci(tooling)` | 门禁、生成脚本、CI 接线                                      | secrets、token、cookie、验证码原文 |

提交前检查：

- 不提交 `env-local/`、`.env.keys`、日志、截图、失败留证、临时生成文件与个人测试脚本。
- 生成物（OpenAPI、api-types、schema）只在跑对应生成命令后提交，并附零 diff 证明。
- 不在 commit message / PR 描述里写 token、ticket、verifier、手机号 / 邮箱原文。

## 7. 决策日志

| 日期       | 决策                                                                                                               | 影响 / 备注                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 2026-12-12 | 微信基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认开关关闭；高级生态取消                              | B3 不删微信模块 / 表；只删 `getPhoneNumber`、Web OAuth、开放平台网站应用、微信扫码登录                     |
| 2026-12-12 | Q-App 只做 app realm：小程序扫 app realm Web 二维码，不确认 admin-web                                              | 跨 realm 确认需要独立授权模型与所有者书面决策；首期用测试 Web / e2e 验收                                   |
| 2026-12-12 | admin-mobile CAP 用显式 override，不用 blanket 豁免                                                                | 限定登录入口，带 owner / reason / expiresAt；条件仍是设备已验证 + `policy.requireCap=false` + 策略读取成功 |
| 2026-12-12 | 桌面固定端口 / 设备密钥 / summary 签名由 [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md) 裁决 | ADR 0040 的随机端口部分被取代；H2 / H4 / D1 / D3 决策 unblocked，实现仍按批次顺序，不前进批次              |
| 2026-12-12 | K3.5 与 K4 分开评审：K3.5 只加元数据，K4 只 enforce + 删除                                                         | 避免一个 PR 同时改语义与改声明；K3.5 覆盖报告作为 K4 前置证据                                              |
| 2026-12-12 | 22:00 后无人值守按各批「推荐项」继续，并把选择、备选与回滚写进本表与夜间留痕                                       | 不可逆操作、恢复微信高级生态、跨 realm 放开仍等所有者确认                                                  |

## 8. 维护规则

1. **状态变化回改本文**：批次开始 / 完成 / blocked / 回滚时，同步改 §0 与对应批次表，并回改
   [Auth 路线图](../roadmap/auth.md) 与[交付路线图](./auth-full-chain-delivery-roadmap.md)。
2. **接口细节以专项计划为准**：本文只写目标与验收；DTO、错误码、状态机、文件面变化先改专项计划，
   再在本文引用，不复制。
3. **完成定义**：按[交付路线图](./auth-full-chain-delivery-roadmap.md) §7.1；
   人工验收项没有证据不标完成。
4. **不写会腐烂的计数**：用例数、端点数、包数只放门禁记录；本文用判据与门禁命令表达。
5. **留痕**：每批的范围、决策、遗留与门禁写入[夜间任务留痕](./overnight-worklog.md)；不另起新篇。

## 9. 与专项计划的关系

- **顺序 / 依赖 / 回滚**：[Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md)。
- **内核 K0–K6**：[Auth 内核重构计划](./auth-kernel-refactor-plan.md)（K3.5 的扫描面、回填规则与门禁）。
- **app realm**：[App realm 登录计划](./auth-app-realm-otp-plan.md)（B2 / B3 / B4）。
- **扫码 / 快捷登录**：[自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md)
  （Q / D / M / H）。
- **生产化 / 授权 / 多实例**：[R1](./auth-r1-production-hardening-plan.md)、
  [R2](./auth-r2-policy-management-plan.md)、[R3](./auth-r3-multi-instance-observability-plan.md)。
- **错误码与客户端映射**：[错误码目录](../backend/permissions/error-codes.md)、
  [Auth 手册](../backend/permissions/index.md)。
- **Q5 调研**：[扫码抗截图 / 抗翻拍调研](../industry-research/qr-screenshot-photo-protection-research.md)
  （as-of 快照，不随代码维护）。
