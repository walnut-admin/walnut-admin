# Auth 权限模块审计决策记录（2026-12-15）

> **状态**：夜间按推荐默认执行（工作区未提交）；**难逆 / 产品 / 安全姿态决策待所有者次日确认或调整**。
> **基线**：分支 `feat/auth-module-audit`，起点 `95719150`（`main` 合并提交）；无 commit / 无 push。
> **定位**：记录本轮审计—修复—复审中做出的难逆、产品与安全姿态决策：背景、选项、推荐与选择、理由、影响、可逆性；不复制 [总计划](./auth-module-audit-plan.md)、[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md) 与 [遗留台账](./auth-module-audit-2026-12-15-ledger.md) 的正文。
> **读者**：次日复核的仓库所有者、Auth/安全/架构负责人。
> **口径**：每条决策都标记「夜间默认执行」与可逆性；涉及所有者拍板的条目以本文为唯一记录入口，不散落在代码注释或聊天记录里。

## D-01 · OTP 注册域由可信载体决定 + `adminSignup` 默认关闭

- **背景**：审计发现 `BE-02` 的 OTP 自动注册路径信任请求自报的 `clientType`，可被用来在 admin realm 自注册；且 admin/app 共用的 OTP 滥用冷却可能在跨 realm 绕过。既有 `app.auth.{email,phone}` 配置只有 `newUserSignup`，没有区分 admin 自助注册的显式开关。
- **选项**：
  - A. 保留 `clientType` 自报，按 body/query 值决定注册 realm；
  - B. 以服务端可信载体（已解析的 `clientType` / 端策略）决定注册 realm，native 恒为 app；admin realm 需显式 `adminSignup` 开关，seed 默认 `0`（关闭）；发送/验证共用统一滥用限流。
  - C. 完全移除 OTP 自动注册，只允许管理员建号。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：满足「默认拒绝 + 最小权限 + 载体由服务端判定」；保留受控的自助注册能力，给运营显式开关与可机械校验的锚点（`check-seed` 强制显式 `adminSignup: 0`）；不因噎废食删除既有登录方式。
- **影响**：`admin` realm 的新账号不能经 OTP 自注册（需显式开启或管理员建号）；`app` realm 保持正常。seed 增加 `adminSignup: 0` 与 UI 文案；测试覆盖 header 优先级、native 恒 app、跨 realm 冷却统一。
- **可逆性**：高。关闭/开启只需改 `app.auth.*` 配置行并 seed；若需回到自报语义，改服务端解析点并回退测试即可（无 schema 迁移）。
- **状态**：夜间默认执行，待所有者确认（若产品希望 admin 可自助注册，需所有者显式把默认值改为 1 并接受风险）。

## D-02 · 身份 `status` / `verified` 统一不变量

- **背景**：`BE-06` 暴露各登录通道对 `user_identity.status` 与 `verified` 的判定不一致：OTP、OPAQUE、app-password、password reset、WeChat 对禁用/未验证身份的处理存在差异，可能签发会话或静默进入错误分支。
- **选项**：
  - A. 各通道各自保留既有判定；
  - B. 统一为服务端单一判据：`status=true` 是硬条件；需要证明拥有权的通道还要求 `verified=true`（OTP 本身可把未验证身份证明为 verified，再回写）；禁用/未验证按既有错误码受控拒绝且不签发会话；重置路径静默不发码、在 finish 复核。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：身份行是登录身份的单一权威；跨通道路径不一致会把「禁用账号」被另一入口绕过的风险长期留存。统一判据可被测试直接钉住，也符合「单一权威、默认拒绝」。
- **影响**：`identity-status-and-signup.api-spec.ts` 等测试补齐；已有合法用户不受影响；未验证身份必须先完成证明；禁用身份在所有入口被拒绝（OTP 40104、口令类 40103、重置静默/受控）。
- **可逆性**：中。逻辑集中在 `user_identity` 与各登录服务判据，可回退代码；但若线上存在故意保留的「未验证可登录」数据，回退会恢复旧行为，需评估存量。
- **状态**：夜间默认执行，待所有者确认。

## D-03 · 目标保护按绑定角色，操作者权限按有效角色

- **背景**：`BE-04` 指出操作者高角色判定未按有效 `roleMode/currentRole`；复审 `REV-ARCH-01` 又发现若目标保护也按有效角色，绑定 root/developer 的目标在被切到低权角色后会被低权管理员改密/禁用，形成提权链。
- **选项**：
  - A. 操作者与目标都按有效角色；
  - B. 操作者按有效角色（realm + status + effectiveRoleMode + currentRole，与 RBAC 同口径）；目标保护按**绑定角色**（realm + status=true，忽略 roleMode/currentRole）。
- **推荐与选择**：**B**（夜间默认执行，含 `REV-ARCH-01` P1 修复）。
- **理由**：操作者权限必须尊重当前角色/模式（不能拿已切走的角色权限）；目标是否受保护取决于其绑定身份本身，不能因目标主动降权展示而失去保护。两者语义不同，不能共用一个口径。
- **影响**：`DataScopeService` 拆分有效角色解析与绑定角色解析；数据权限/目标保护/step-up 回归补测；`role-mode-matrix` 覆盖 SWITCH-bound-root 场景。
- **可逆性**：高。纯服务端判定逻辑，代码可回退；但回退会重新打开 P1 提权链，默认不建议。
- **状态**：夜间默认执行，待所有者确认。

## D-04 · 生产禁止 observe，`AUTH_ALLOW_OBSERVE_IN_PROD=1` 为临时豁免

- **背景**：`BE-01` 生产环境允许 `observe`（或未设置）会让 `@RequireRealm` / `@RequireClientType` 对已认证请求只记 would_deny 不拒绝，形成 fail-open 缺口。此前 R1 的口径是「未显式设置才失败，显式 observe 允许」。
- **选项**：
  - A. 保持「必须显式设置 mode」，显式 observe 允许；
  - B. 生产禁止 observe（含未设置与显式 observe），`AUTH_ALLOW_OBSERVE_IN_PROD=1` 是唯一显式临时豁免，启动摘要持续 warn；
  - C. 完全删除 observe 模式。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：显式 observe 仍可能被误留生产；保留唯一显式豁免可服务临时观察/回滚窗口，同时默认 fail-closed；不删除 observe 以保留 dev/stage 与排障能力。
- **影响**：生产启动校验变严格；观察窗口需在单进程/CLI 显式设置豁免并按 runbook 使用；dev/test/stage 不受影响。配置测试与摘要文案更新。
- **可逆性**：高。改 `assertAuthObserveAllowedInProd` 即可回退；无数据迁移。
- **状态**：夜间默认执行，待所有者确认豁免是否保留及有效期策略。

## D-05 · 入口策略读取失败 fail-closed

- **背景**：`REV-SEC-01` 发现入口端策略（`auth_client_policy`）读取失败或解析器未装配时被当成「未配置/默认启用」，可能在 DB/解析器异常时放行被停用的端或登录入口。
- **选项**：
  - A. 读取失败回退内置默认（启用）；
  - B. 读取失败按 fail-closed 拒绝（`policy_read_failed`），`readFailed` 结果不写入策略缓存；单 realm 入口（如 OTP 注册）复用同一判定。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：入口策略是安全控制而非性能优化；「读不到」不等于「启用」。fail-closed 失败方向是受控拒绝（可告警/重试），不会放行未授权入口。
- **影响**：策略解析器缺失/DB 短时故障时，入口登录/注册返回 40122 类受控拒绝；`AuthClientPolicyService` 增加 `readFailed` 仍让登录后访问路径保持既有兜底（按需权衡）；测试覆盖读失败与缓存不固化。
- **可逆性**：中。纯代码判定可回退；回退会重新引入 fail-open 风险，需所有者显式接受。
- **状态**：夜间默认执行，待所有者确认。

## D-06 · Refresh Redis 错误三态，读失败不撤销 RT

- **背景**：`BE-10` + `REV-SEC-02` / `REV-ARCH-02`：refresh 需要确认 Redis 会话存在且与 RT 快照一致。若把 Redis 读失败与键缺失混为一谈，一次瞬时故障会撤销用户现役 RT（错误踢人/放大故障）。
- **选项**：
  - A. 读失败按缺失处理（撤销 RT，严格 fail-closed）；
  - B. 三态/四态语义：`ok` 放行；`missing` 撤销现役 RT 并 40101；`mismatch` 40121 不撤销；`error` 返回 40101 但**不撤销 RT、不删会话、不轮换**（预检与事务锁内一致）。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：键缺失是可确认的会话终止，读失败是基础设施异常；后者应拒绝本次 refresh 但不扩大破坏（不把用户全端踢下线）。三态还保留了事务内二次校验，关闭预检到轮换间的竞态。
- **影响**：refresh 多一次会话读取；错误分支不产生写副作用；测试覆盖预检 missing/error/mismatch 与锁内复检。
- **可逆性**：高。逻辑集中在 `refresh.shared.service.ts` 与 session 读取接口，可回退。
- **状态**：夜间默认执行，待所有者确认。

## D-07 · Seed 最小权限矩阵 + 可见 AuthPolicy 菜单

- **背景**：`BE-03` 发现 seed 与 contract/controller 权限漂移；`CL-01` 又要求 admin 策略 UI 能从菜单树可达。既有内置角色授予偏宽（admin 可写策略等），且 visitor/root 有显式 junction 的冗余写法。
- **选项**：
  - A. 保持既有 seed，仅补缺失菜单；
  - B. 重建最小权限矩阵：`sys_menu` 187 行含可见 AuthPolicy 菜单（`/system/auth-policy`、组件 `system/auth-policy/index`，权限 `system:auth:policy:{list,read,update}`）；`sys_role_menu` 230 行按 admin / developer / app-user 最小权限授予；visitor 由可见菜单派生只读、root 不写显式 junction；`sys_locale` 2286 行补齐 UI 文案（2026-12-16 真实环境补录 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google` zh/en 6 行，由 2280 增至 2286）；`check-seed` 要求 `adminSignup: 0` 显式存在；parity drift spec 机械对账。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：最小权限是长期安全基线；admin 拥有策略只读、developer 拥有更新权限，既满足运营又避免普通管理员任意改安全策略；visitor/root 用派生/短路语义而非重复 junction，减少数据漂移。机械 parity 门禁防止下次再漂移。
- **影响**：内置角色权限集合变化（admin 对策略只读；developer 可更新等，以 seed 为准）；依赖旧宽授权的自动化/账号需按新矩阵调整；`lint:seed`、`contract:permissions` 验证。
- **可逆性**：中。seed 是数据（可重放/回滚），但权限回收会影响既有内置角色，需所有者确认矩阵口径后合入。
- **状态**：夜间默认执行，待所有者确认。

## D-08 · Admin 策略/会话/MFA UI 范围与未支持端点登记

- **背景**：`CL-01`–`CL-03`、`CL-11` 要求补齐运营界面，但后端 API 不支持的能力（WebAuthn 列表/解绑、会话 `lastActive`/设备信息、TOTP 二维码/备用码重显等）不能在本轮硬造第二套接口。
- **选项**：
  - A. 为 UI 全量扩后端 API/契约；
  - B. 复用现有后端 API 与权限点，做策略界面（列表/详情/编辑/启停、乐观锁 40003、显式/继承）、会话界面（列表/按 sid 踢/revoke-all keepCurrent）、MFA 既有能力入口与状态、roleMode 切换；不支持的能力登记 ledger（AU-07/08/09），不新增未评审接口。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：遵守「不轻率扩契约 / 单一权威」；先让已有能力可用，缺口带 owner/触发条件排期；避免 UI 与后端接口在夜间同时扩张导致契约漂移。
- **影响**：admin 新增页面/API 封装与 i18n/测试；策略编辑遵守 `reason` + `expectedVersion` 与权限/visitor 门控；未支持能力在 UI 不显示或只读，登记遗留。
- **可逆性**：高。纯前端改动可回退，后端 API 零破坏性变更。
- **状态**：夜间默认执行，待所有者确认（尤其策略 UI 的权限矩阵与放置位置）。

## D-09 · 契约常量下沉 `@walnut/contract`

- **背景**：`REV-ARCH-10` 发现 visitor 只读后缀/判定与新增路由常量散落在服务端或客户端，跨端不同源，容易出现 admin 与 miniapp 语义漂移。
- **选项**：
  - A. 各端各自维护常量与判断；
  - B. 把 visitor 只读后缀白名单、判定函数与新增路由常量（`USER_ME_SWITCH_ROLE_MODE`、`AUTH_POLICY_ITEM`、`AUTH_POLICY_STATUS`）上收到 `@walnut/contract`，快照测试更新；服务端/客户端按需消费。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：共享契约是跨端唯一真源（ADR 0004）；visitor 语义尤其需要 admin/server/miniapp 一致；快照测试能机械拦截静默变更。
- **影响**：contract 公共导出与快照更新；客户端/服务端 import 调整；`contract` 7 文件 / 132 用例、routes/coverage 通过。
- **可逆性**：高。纯代码/契约迁移，可回退；回退会恢复跨端漂移风险。
- **状态**：夜间默认执行，待所有者确认。

## D-10 · 用户级事务 advisory 锁串行化会话写链

- **背景**：并发测试发现 revoke-all / 按 sid 踢与并发 refresh 之间存在竞态：策略撤销或踢人 UPDATE 可能漏掉并发轮换刚插入的新现役行，导致被踢会话仍可续期。
- **选项**：
  - A. 仅依赖 RT 行锁/唯一索引；
  - B. 引入用户级事务 advisory 锁 `lockUserSessionScope(userId, em)`（`pg_advisory_xact_lock(hashtextextended($1, 0))`），refresh、applyNewLoginPolicy、revokeRTForUser、revokeRTForUserDevice、session revoke-all/按 sid 踢、signout security-policy、OTP/app-password 会话写路径共享同一临界区；锁序固定为「advisory 用户锁 → RT 行锁」，非事务调用 no-op。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：竞态跨越「读旧行 → 撤销 → 插入新行」多个语句，行锁无法覆盖同一用户跨设备的集合级撤销；用户级锁粒度小（同用户会话写操作串行，不同用户不阻塞）且事务级自动释放，不引入外部锁服务。
- **影响**：同用户并发的 refresh/revoke 写链串行化（吞吐略降、正确性优先）；锁顺序不当可能死锁，已用单测钉住 SQL 形态与锁序，3 轮并发用例通过。
- **可逆性**：中。纯服务端事务逻辑可回退；但回退会重新打开竞态，默认不建议。
- **状态**：夜间默认执行，待所有者确认（认可「正确性优先于同用户并发写吞吐」）。

## D-11 · 架构类延后项带触发条件登记

- **背景**：复审提出若干合理但改动面大、非 P0/P1 的架构收敛项（事务+after-commit helper 统一、OAuth orchestrator 去重、有效角色 loader/记忆化、真实场景夹具拆分等）；夜间在有限窗口内全做会扩大风险面。
- **选项**：
  - A. 本轮全部顺手重构；
  - B. 不在本轮硬做，按 `REV-ARCH-03/04/07/15` 登记 ledger（AU-01..04），逐条写明原因、owner 与触发条件，后续批次按触发条件推进。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：本轮目标是审计 P0/P1 收口与可验证加固；架构收敛应独立评审与分阶段交付，避免夜间大范围改动掩盖真实修复。登记而非遗忘保证不静默遗漏。
- **影响**：代码存在已知重复/集中度问题但行为正确；后续排期可引用 ledger；不影响本轮验收判据。
- **可逆性**：高（决策本身可被后续批次推翻，按触发条件重新评估）。
- **状态**：夜间默认执行，待所有者确认是否提前排期。

## D-12 · 所有者复核前不 commit / 不 push

- **背景**：本轮在所有者授权下夜间全自主推进，涉及安全姿态、seed 权限矩阵、契约快照与大量未提交改动；直接提交会绕过所有者确认。
- **选项**：
  - A. 夜间按批次直接 commit / push；
  - B. 所有改动留在工作区（分支 `feat/auth-module-audit`），文档/决策/台账/评审留痕完整，待所有者复核后再决定拆分提交与合并；全量 integration 与文档构建已在收口前跑绿，最终 `prepush` 由 Owner 复核后的提交流程执行。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：尊重所有者对难逆/产品决策的确认权；保留可审阅的完整工作区与证据链；避免在并行文档清理（D2）与最终门禁完成前固化历史。
- **影响**：当前无 commit / 无 push；上述决策与遗留项待确认；提交时需按包/主题拆分并确保 `auth:manifest`/dist/OpenAPI 与 contract 快照一致（AU-21）。
- **可逆性**：高（复核后可随时提交或回退工作区）。
- **状态**：夜间默认执行；待所有者复核后解除。

## D-13 · 真实环境验证发现：monitor 心跳幽灵行与缺失文案/i18n 类型修复

- **背景**：2026-12-16 凌晨在隔离 PG/Redis + 构建 server + admin dev（Playwright chromium）做真实环境验证时发现：
  1. 全新浏览器的匿名 pre-device 心跳先写入 `app_monitor_user`（`device_id` 空白 + `visitorId`），随后真实设备心跳撞 `uq_monitor_visitor`，`POST /app/monitor/user/state` 返回 40000；
  2. admin 缺少 seed 文案 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google`（zh/en）；
  3. `auth.profileFieldNotEditable` 漏在 `apps/server/libs/types/src/i18n.generated.d.ts` 之外。
- **选项**：
  - A. 只在客户端调整心跳顺序/忽略 40000，并逐个补文案；
  - B. 服务端建立行键不变量：空白 `deviceId` 心跳 no-op 不写库；对历史幽灵行按 `visitorId` 条件收养（仅 `device_id` 为空且 `id`/`visitor_id` 命中）；跨设备 `visitorId` 不匹配仍返回 40099；补 10 个单测。同时在 seed `sys_locale` 补 3 组 zh/en 文案（2280→2286），同步 `i18n.generated.d.ts` 并跑 `contract:i18n`。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：monitor 行的唯一键必须由服务端签发的 `deviceId` 把守，空白行键不能落库；条件收养既能修复历史脏行，又不允许跨设备接管。文案与生成类型缺失属于 seed/生成物漂移，应在源头补齐并由门禁钉住。
- **影响**：`AppMonitorUserService.updateState` 与 repo（空白 deviceId no-op、`findFirstByVisitorId` / `adoptPhantomRow` 条件收养）；server unit 2917→2927（+10）；`sys_locale` 2286；`i18n.generated.d.ts` 补 `auth.profileFieldNotEditable`；`contract:i18n` 通过；`auth:manifest` 重生成（generatedAt `2026-12-15T19:55:49.208Z`，digest `b429063a…`）。启动期 settings-cache null 告警（新库预热前）作为低优先级登记 ledger AU-25。
- **可逆性**：高。服务端判定与 seed/类型修复均可代码回退；无 schema 迁移，无破坏性数据变更。
- **状态**：夜间默认执行，待所有者确认。
