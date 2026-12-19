# ADR-0043: Auth realm 隔离与能力矩阵统一（统一 OPAQUE · 双域 Web / 桌面 · 中立 QR）

**Date:** 2026-12-16
**Status:** Accepted

## Context

Auth 模块在 2026-12 已落地 K7「账号定 realm」、app realm OTP / 账号密码、自建扫码与桌面快捷登录，
但登录方式、载体能力与策略仍分散在多个层：

- `@walnut/contract` 的 `CLIENT_PROFILES` 把「载体能做什么」与「能承载哪个 realm」混在一起；
  `admin-web` / `admin-desktop` 的 `allowedRealms` 固定为 `[admin]`，服务层、Guard、QR 状态机与
  前端多处保留 `realm === 'admin'` 或 `realm === 'app'` 分支。
- 口令存在两套真源：admin 用 OPAQUE（`/auth/opaque/user/*`），app 用 Argon2id
  （`/auth/app/password/*`，`metadata.format='app-password-v1'`）；两套哈希不可互转，且 app 用户
  无法经统一 OTP 重置口令。
- 扫码（login intent）票与确认端校验写死 admin realm；小程序 / mobile-app 的 app 会话无法确认
  app 域二维码，admin-web 也没有面向普通用户的入口。
- 身份入口、注册域、MFA / CAP / Sign / Device 义务与策略表之间存在隐性耦合：新增端或调整
  realm 组合要同步改 contract、多个服务分支、seed、测试与 UI，容易漂移。
- 小程序运行期没有标准 `WebAssembly`（`WXWebAssembly` 承载 CAP / OPAQUE 尚待真机验证），
  原生载体仍靠静态 CAP 等价门禁例外；`mobile-app` 与 `admin-desktop` 具备标准 cap.js 能力，
  尚未接入。

2026-12-16 所有者复核并批准以下方向（细节与分批见
[Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md)）：

- realm 继续作为隔离 / 安全下限边界，同时统一登录能力矩阵；
- `admin-web` 与 `admin-desktop` 都同时承载 `admin` / `app` 两个账号域；
- 口令统一为 OPAQUE，旧 app Argon2id 口令硬切；
- 公共登录入口只自助注册 `app` 账号，管理员由管理端创建 / 邀请；
- 扫码采用中立票 + 同域确认；
- 能力 / 策略矩阵由强类型声明与纯函数 resolver 驱动（Policy Center-lite，演进见
  [ADR 0045](./0045-internal-typed-policy-center-evolution.md)），现阶段不引入外部策略引擎。

## Decision 1: realm 保留为账号域、权限域与安全下限边界

- `sys_user.realm` 仍是唯一权威：角色 / 菜单 / 权限、`DataScope` 角色域过滤、默认角色、
  默认会话 TTL / 上限、realm 安全下限与审计域都按 realm 分。**不**合并 `admin` / `app`
  数据面，**不**做跨 realm 账号桥接。
- 管理面 API（用户 / 角色 / 菜单 / 策略 / 日志等）保持 `@RequireRealm(admin)`；app 用户即使被
  授予 app 域菜单，也不能调用管理面接口。
- 自助面接口保持双域可用（`@AuthenticatedOnly()` + 所有权 / 权限校验），不因放开 app 账号而
  扩大到管理面。
- 菜单 / 页面 / 权限继续复用既有 realm 隔离的角色与菜单模型；app 用户默认进入个人中心自助面
  （账号信息、口令设置 / 修改、会话列表 / 下线、退出、偏好；MFA / 身份绑定 / 设备管理 / 锁屏
  在明确支持前先隐藏）。
- realm 声明只表达「账号域 + 安全下限 + 默认值」，不再散落为服务层 `if (realm === ...)`
  决策分支；承载能力与策略由 Decision 3 的统一解析层推导。

## Decision 2: admin-web 与 admin-desktop 双域承载，登录页保持独立表单

- `admin-web` 与 `admin-desktop` 的静态允许域上限均为 `[admin, app]`；策略行
  `(realm, clientType)` 只能在静态上限内收窄（如 `status=false` 或
  `allowed_login_channels` 白名单），不能扩大。
- 不建设独立的 app 专属 Web 站点：普通用户与管理员共用同一 admin-web 构建、同一登录页与
  同一套认证 / 安全机制；登录页不让用户选择 realm，账号 realm 由服务端解析后的
  `sys_user.realm` 决定。
- **保留现有按登录方式独立的表单（OPAQUE / OTP / 扫码 / OAuth 各自入口），不重构成单一
  自动识别输入框**（所有者 2026-12-16 明确）；能力端点只决定各入口的显隐与可用性。
- 登录后菜单 / 路由 / 权限与数据范围仍按账号 realm 从服务端下发；app realm 默认提供可渲染的
  个人中心自助页，避免落入无权限页。
- `admin-desktop` 放开 app realm 后，桌面壳仍只承担承载与代理，不在壳内新造登录协议或权限
  判定；快捷登录（设备密钥 / 原生确认）的既有 admin 语义另行演进，不因双域自动扩权。

## Decision 3: 统一 OPAQUE 口令、旧 app Argon2id 硬切、口令强度检查接口

- admin 与普通（app）账号只保留 **OPAQUE 一种口令模型**：同一协议、统一端点、统一存储格式
  （`metadata.format='opaque-v1'`）与共享客户端实现；`admin-web`、`mobile-app`、
  `admin-desktop` 使用 OPAQUE。
- 登录标识支持 `userName` / 已验证邮箱 / 已验证手机号解析到账号；realm 从账号读取，登录请求
  不携带 realm；OPAQUE 的 canonical identifier 使用账号 `userName`。
- 旧 app Argon2id（`app-password-v1`）及任何非 `opaque-v1` 的遗留 / 未知口令格式**硬切**：不转换、
  不双写、不双读、不保留先旧口令登录再升级的窗口；旧行视为「需重置口令」
  （`resetRequired`），用户经 OTP 证明后重新设置 OPAQUE 口令；`/auth/app/password/*` 与 Argon2
  旧路径已移除。历史迁移与审计保留，但新 OPAQUE 登录路径只接受
  `metadata.format='opaque-v1'`。回滚以 OTP 登录 / 重置为兜底，不承诺恢复旧口令。
- 开关口径：保留全局 `app.auth.opaque` 开关，并通过 `auth_client_policy` 的
  `allowed_login_channels` 按 `(realm, clientType)` 收窄 / 灰度；不新增按 realm 独立的第二套
  口令开关。
- 口令强度与泄露检查由**后端口令强度模块**统一提供，采用 k-anonymity 哈希前缀查询 API
  （弱口令 / 已泄露口令集）：客户端只发送 SHA-1 前缀，不在前端内置弱口令列表，也不上送明文
  或完整哈希。OPAQUE 服务端不见明文，因此强度校验与后端 k-anonymity 检查共同构成口令策略，
  不能把客户端校验声称为服务端已见明文的强制。
- 小程序经 `WXWebAssembly` 适配后已接入统一 OPAQUE 与标准 CAP（`capSolver:'cap-wx'`、
  `opaqueClient:true`，密码登录 / 设置 / 修改 UI 已落地），不再保持 OTP-only；原过渡门禁与
  2027 例外已移除，见 [ADR 0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)。
  iOS / Android 真机兼容性仍待人工验收，不以 DevTools 结果冒充实机通过。
- 「记住我」**保留既有加密保存口令行为，对所有用户一致**（admin realm 与后续在 admin-web /
  admin-desktop 登录的 app realm 普通用户）；小程序保持只记用户名、不保存密码。所有者 2026-12-16
  明确保留该行为并**接受残余风险**（同源 XSS / 本地解锁用户等可解密，OPAQUE 不阻止重放），不改为
  「仅记用户名」，本轮不改接口与代码；见 [决策记录 O-10](../plans/auth-module-audit-2026-12-15-decisions.md)。

## Decision 4: 公共登录入口仅自助注册 app realm，管理员走管理 / 邀请

- 统一公共登录入口（OTP 等可获得注册能力的通道）自助注册的默认且唯一目标域为 `app`，默认
  角色 `app-user`；`admin` realm 不经公共入口自动建号。
- `admin` 账号由管理端创建 / 邀请流程或显式后台操作产生；既有 `adminSignup` 不再作为公共
  登录页自动创建 admin 账号的开关。
- 已有账号的 realm 永远读 `sys_user.realm`，不因入口或开关改变；未知 / 冲突的注册目标按默认
  拒绝处理。
- 本决策修订 2026-12-15 审计决策 `D-01` 的「由可信载体推导注册域」：在双域 Web / 桌面下
  载体无法唯一决定注册域，改为注册策略显式给出默认 `app`。

## Decision 5: 扫码使用中立票 + 严格同域确认

- QR 票新增 `targetRealm`（可空 = 中立）与 `allowedRealms` 快照；无 `targetRealm` 的中立票由
  确认账号的 realm 决定最终会话 realm，接口保留可选 `targetRealm` 供桌面或未来专属入口使用。
- 确认端会话 realm 必须属于票的 `allowedRealms`；`targetRealm` 非空时必须与之相等。**不允许
  跨 realm 确认**（admin 会话不能确认 app 票，反之亦然）；`miniapp` / `mobile-app` 的 app 会话
  可确认 app 域票据（已落地），确认端仍需具备 QR 确认 UI 能力。
- 票内 `web` 上下文、确认 / 审批状态机与兑换按确认账号 realm 签发会话 / cookie / 审计；
  旧版无 `targetRealm` / `allowedRealms` 的票按 admin-only 处理（fail-safe）。
- 审计 `sys_log_auth` 写实际账号 realm，不再固定 admin；跨域确认尝试按受控错误拒绝。

## Decision 6: 强类型声明 + 纯函数 resolver 统一能力矩阵

- 在 `@walnut/contract` 提供显式、强类型、可快照测试的声明：载体能力（RT 通道、CAP 求解器、
  签名通道、MFA / QR UI、OPAQUE 客户端能力等）、realm 安全下限与默认值、登录通道策略、
  QR 确认矩阵、注册策略。
- 服务端提供默认拒绝、无 DB / Redis 依赖的纯函数 resolver，统一产出登录入口、注册、QR 确认、
  访问与义务决策（含 `reason` / `policyVersion` / `readFailed`）；`AuthPolicyService`、guard
  与业务服务逐步委托它，不在业务代码新增 realm 特判。
- 策略读取失败按 fail-closed 处理（入口拒绝、不缓存失败结果）；策略行只能收窄静态
  声明上限（`AUTH_CLIENT_*` / 默认 TTL 的 env 兜底层已随 [ADR 0046](./0046-backend-env-config-governance.md)
  移除），不能放宽 realm 安全下限。
- 策略字段通过 seed / 配置与 admin 策略页生效；admin 策略页已可编辑 `allowed_login_channels` /
  `require_mfa_setup`（2026-12-16 实现）；声明层与 resolver 的版本 / 审计 / dry-run /
  observe-enforce 与外部 PDP 触发条件见 [ADR 0045](./0045-internal-typed-policy-center-evolution.md)。
- 迁移按计划分批推进（P0 策略声明与解析层 → P1 admin-web 双 realm 与 QR → P2 统一 OPAQUE 与
  旧口令切换 → P3 清理），每批可独立评审、灰度与回滚；`(app, admin-web)` 策略行 `status=false`
  与通道白名单是运行时回滚开关。

## Alternatives considered

- **保持现状：按 realm 写死载体画像与服务分支**。改动最小，但每新增一个域 / 端 / 通道组合都要
  在 contract、服务、guard、QR、seed、UI 与测试多处同步，双域 Web 与统一口令会让分支继续膨胀；
  默认拒绝与安全下限难以逐组合验证。
- **合并 admin / app realm 为单一账号域或做跨 realm 账号桥接**。能省去双域入口，但会破坏现有
  角色 / 菜单 / 数据范围与默认安全下限的隔离边界，越权面与审计歧义显著扩大，所有者明确
  保留 realm 隔离。
- **保留双口令（admin OPAQUE + app Argon2id）或做透明转换 / 双写**。两套真源长期并存会持续
  产生入口、限流、审计与迁移分叉；透明转换需要在服务端接触明文并引入隐性双路径，扩大明文
  暴露面并违背唯一口令模型。
- **单独建设 app realm Web 站点**。可隔离产品面，但要维护第二套构建、登录页与安全机制，
  且与「一个 admin 构建同时服务两个账号域、菜单按 realm 隔离」的既有模型冲突；所有者选择
  复用现有构建与登录页。
- **保持 admin-desktop 仅 admin，或要求登录前选择 realm / 仅接受预指定目标的二维码**。
  前者排除普通用户的桌面入口；后者把账号域选择前移到产品层并引入额外入口 / 事故面。所有者
  选择 admin-web / admin-desktop 双域 + 中立票 + 同域确认。
- **重构成单一自动识别输入框（统一账号 / 邮箱 / 手机号输入）**。看起来更简洁，但会改动既有
  独立登录表单与交互习惯；所有者明确保留现有独立表单，仅由能力端点控制显隐。
- **在前端内置弱口令表或把完整口令 / 完整哈希发给后端做强度查询**。前端字表可被绕过且持续
  维护成本高；完整哈希上送违反最小暴露。选择后端模块 + k-anonymity SHA-1 前缀查询 API。
- **现在引入外部策略引擎（OPA / Cedar / Cerbos / OpenFGA / SpiceDB 等）**。本仓是单后端、
  强类型 NestJS、当前单实例部署，安全下限与 realm / RLS 语义耦合紧密；新增外部运行时与
  策略分发会放大故障面且不能替代配置中心需求，按 [ADR 0045](./0045-internal-typed-policy-center-evolution.md)
  后置。
- **在小程序未验证 `WXWebAssembly` 前直接接入纯 JS OPAQUE 或取消其 CAP 门禁**。纯 JS OPAQUE
  与标准实现不可互通且性能风险高；取消门禁会把无 CAP 能力载体降为非受控。因此小程序在验证前
  保持 OTP-only + 现有等价门禁（见 ADR 0044）。

## Consequences

- 正面：realm 隔离与安全下限不变，同时一个 admin 构建即可服务管理员与普通用户；口令只保留
  OPAQUE 一种真源，消除双口令分叉；扫码与登录入口按账号 realm 决策；能力矩阵集中为声明 +
  纯函数 resolver，可全矩阵测试、默认拒绝并保留策略灰度 / 回滚开关。
- 负面：公共入口默认只注册 app，管理员开通流程需改由管理端 / 邀请；旧 app Argon2id 口令被
  硬切会造成一次用户可见的「需 OTP 重置」断点；OPAQUE 客户端与迁移、双域菜单 / 自助页、
  QR 状态机与策略 resolver 的改造面较大，需分阶段发布与回滚演练；口令强度检查需新增后端
  模块与网络依赖（弱口令 / 泄露库），要处理超时 / fail-closed 边界与隐私（只发 SHA-1 前缀）。
- 中性：admin-web / admin-desktop 的静态允许域上限扩为双域，但仍由 `(realm, clientType)`
  策略行运行时收窄；登录页保留按方式独立的表单；策略字段通过 seed / 配置与 admin 策略页生效；
  「记住我」按所有者 2026-12-16 决定保留既有加密保存口令（所有用户一致，接受残余风险，
  不阻塞本决策实施；见 O-10）。
- 约束：管理面 API 恒为 admin-only；app 用户只能拿 realm 隔离菜单与双域自助接口；策略不得
  突破静态声明上限或 realm 安全下限；任何入口不得信任客户端自报 realm；非 `opaque-v1`
  （含旧 app-password / 未知格式）不得被新 OPAQUE 登录路径读取；miniapp 已具备 `opaqueClient:true`
  与 `cap-wx` 能力，密码入口不再受过渡门禁隐藏。
- 实施状态（2026-12-16，最终实现记录）：**P0–P3 主路径已实施并提交到本地分支**
  （`feat/auth-module-audit` 已本地提交；2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，
  详见 git log）：
  - P0：contract `packages/platform-any/contract/src/auth-policy.ts` 增加 `CLIENT_CAPABILITIES` /
    `CARRIER_REALM_CEILING` / `REALM_POLICY` / `LOGIN_CHANNEL_POLICY` / `REGISTRATION_POLICY` /
    `QR_CONFIRM_MATRIX`；服务端纯 resolver `apps/server/libs/auth/src/modules/admission/auth-policy.resolver.ts`
    （`AuthPolicyService` 委托）；`assertLoginEntryAllowed` 按策略行 `status` / `allowed_login_channels`
    与读失败 fail-closed 校验 OTP / OAuth / WeChat / OPAQUE / QR 入口；共享 OTP 自助注册只落 app；
    迁移 `1793570000000-AuthClientPolicyChannels` 新增 `allowed_login_channels` / `require_mfa_setup`
    与 `(app, admin-web/admin-desktop)` 占位行，`1793580000000-EnableAppWebDesktopClients` 启用；
    Policy UI 可编辑新字段；统一公开 `GET /auth/capabilities`（旧 `/auth/app/capabilities` 保留，
    `password=false`），admin 登录 tab / OAuth / 忘记口令显隐消费能力探测并保留独立表单。
  - P1：admin-web 与 admin-desktop 均承载 admin / app；app 自助页 `AppSelfService`（菜单 seed
    `app/self-service/index`，授予 `app-user`；账号资料、会话 / 撤销、偏好、退出、OPAQUE 口令卡），
    header 用户中心 `Me → AppSelfService → hidden`；`/system/user/preference` PATCH 双域自助（无权限点；
    自服务权限点与 seed 授权已清理）；
    QR 中立票（默认 `targetRealm=null` + `allowedRealms` 快照，可选 `targetRealm` 受载体 / 策略
    校验）、严格同域确认（`QR_CONFIRM_MATRIX`，旧 v1 票 fail-safe admin-only，跨域 `40054`，
    exchange 预检 `40109` 双域，审计 `sys_log_auth(type='qrcode')` 写实际 realm）；QR controller
    元数据双域，admin 确认页按 realm 处理，miniapp / mobile-app app 会话可扫 / 确认（mobile-app
    router / clientType 同步放开，miniapp 消费 `auth-capabilities` qr 门控）。
  - P2：统一 OPAQUE 登录 `POST /auth/opaque/login/{start,finish,client-error}`（userName / 已验证
    邮箱 / 已验证手机号解析到账号并返回 canonical `userName`；omitted `identifierType` 自动识别；
    旧 `/auth/opaque/user/login/*` 作为 admin-web / admin-desktop 兼容别名；客户端覆盖
    admin-web / admin-desktop / mobile-app / miniapp）；新写入
    `metadata={format:'opaque-v1',algo:'opaque',version:1}`；**仅 `opaque-v1` 可按 OPAQUE 读取**
    （`apps/server/libs/identity/src/user_identity/opaque-format.ts`）——缺失 metadata、旧
    `app-password-v1` 与任何未知显式格式一律不按 OPAQUE 读取（`resetRequired`、40103 等时假计算、
    OTP 重置 / 注册覆盖为 `opaque-v1`，历史迁移 / 审计保留）；`GET /auth/opaque/user/status` 返回
    `{set,usable,resetRequired}`；旧 app-password 模块 / controller / strategy / hash / DTO /
    路由与 `app.auth.password` 设置移除，`@node-rs/argon2` 移除，旧行保留为惰性残留（宽限期后
    清理为运营动作，尚未执行）；共享 OPAQUE / 口令策略 / 强度原语落在 `@walnut/client`；
    口令强度 `POST /auth/password/strength/check`（公开 k-anonymity SHA-1 前缀 5 hex →
    suffix/count，本地常见弱口令语料 + 可选 `AUTH_PASSWORD_BREACH_API_BASE` 远端 range、1.8s
    超时、10 分钟缓存、fail-open），客户端只发送前缀，admin / mobile-app / miniapp 在设密 /
    改密 / 重置时执行策略与泄露检查（检查器故障 fail-open）；「记住我」维持既有行为（O-10）。
  - 2026-12-16 新波次（miniapp WXWebAssembly 全量上线 + 严格 `opaque-v1`）：`CLIENT_CAPABILITIES`
    中 `miniapp` 升为 `capSolver:'cap-wx'` / `opaqueClient:true`；统一 OPAQUE 登录 / 用户端点
    接受 miniapp；miniapp 密码登录 / 设置 / 修改 UI 与强度检查已落地；迁移 `1793600000000-EnableMiniappWasmCapOpaque`
    完成策略与能力切换；移除 miniapp CAP 等价例外与 2027 门禁 / env / overrides（例外登记表为空）；
    新增 auth-request-origin guard 对原生载体的豁免（服务端按声明载体识别，处理 servicewechat.com
    Referer 误伤）；旧 `app-password-v1` 专用识别分支删除，历史 migration / audit 保留。
  - CAP（ADR 0044）见对应 ADR 实现状态。
  - 验证口径：合同 / 客户端 / 服务端自动化与定向 PG/Redis 规格结果见
    [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md) §12、
    [小程序 WXWebAssembly spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md) 与
    [夜间任务留痕](../plans/overnight-worklog.md) 最终节；miniapp DevTools 闭环已验证（unit
    512/51 files、production build 主包 1688.4 KB / 2048.0 KB、automator 10/10 既有 e2e、真实后端
    `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e 1/1，控制台 0 error），但 iOS / Android 真机、低版本
    基础库与性能 / 内存仍未有证据，人工兼容性清单保留；真机 mobile CAP/OPAQUE、宽限期后旧行清理、
    生产看板 / 告警实际接线仍未完成；2026-12-17 复审修复后最终自动化门禁通过（`test:security` 92 files / 805 tests；
    server unit/architecture 348 文件通过 / 3477 passed + 1 skipped；admin 42 / 376、miniapp 54 / 542 + runtime 7 / 25、
    desktop 15 / 209 + loopback 9、mobile 28 / 237；OpenAPI / api-types hash 未变、auth manifest `sourceDigest=sha256:76c50924…`；
    修复前基线为 Batch A 21/199、Batch B 22/194、role 8、server-e2e 5/46/3 skipped、`test:security` 39/321），
    未声称全量 integration，不声称已验证。
  - 分阶段实施、验收矩阵与回滚开关以
    [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md) 为准。
  - **2026-12-17 收口追记**：app realm 账号互联（手机 / 邮箱 canonical 绑定与解绑、keep-one 含
    启用 OAuth、冲突 40000、不自动合并、OAuth 列表脱敏 / 敏感解绑、authzVersion bump 40120）、
    app MFA（策略 `require_mfa` / `require_mfa_setup` 驱动、AT `mfaSetupRequired`、TOTP / WebAuthn
    双域自助、`SysUserMfaTotpStatusGuard` 保留 admin 权限路径）与资料扩展（`age` 等值域 + UI）
    已落地，见 [ADR 0048](./0048-totp-recovery-replay-and-app-realm-linking-mfa.md)；多实例子域
    相关的缓存 / CAP / 跨实例失效见 [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md)。
    **2026-12-17 复审修复**：迁移安全键 functional 守卫改为完整 auth 对象形状校验 + fail-closed
    （缺键 / 坏 JSON / 部分对象一律 50301）；APP:SETTING 投影形状校验 / failClosed 兜底 / 共享锁 /
    失败 overlay + 广播 + 有界重试。外部人工验收（真机 / 微信真机 / LNA / SmartScreen）仍按发布门禁
    执行，未在工程台账挂空状态。

## Related

- [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md) — 目标模型、
  现存差距、统一 OPAQUE、QR 双 realm、分批迁移与测试矩阵
- [Auth 策略引擎与策略中心调研评估（2026-12-16）](../industry-research/auth-policy-engine-research-2026-12-16.md)
  — 策略中心与外部 PDP 评估
- [ADR 0044 原生 / 桌面端 CAP 策略与小程序 WXWebAssembly 过渡门禁](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)
- [ADR 0045 内部有类型策略 / 能力中心演进](./0045-internal-typed-policy-center-evolution.md)
- [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md) ｜
  [App realm 登录计划](../plans/auth-app-realm-otp-plan.md) ｜
  [自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)
- [登录与账号域](../backend/permissions/login-account.md) ｜
  [设备与请求安全](../backend/permissions/request-security.md) ｜
  [Token 与会话](../backend/permissions/token-session.md)
- [Auth 权限模块审计决策记录（2026-12-15）](../plans/auth-module-audit-2026-12-15-decisions.md)（D-01 修订；O-02 / O-10 记住我）
- [ADR 0039 多端客户端选型](./0039-multi-end-client-selection.md)（本文追记双域与 CAP 演进，原决策保留）
