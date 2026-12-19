# Auth 权限模块审计决策记录（2026-12-15）

> **状态**：夜间默认已由所有者确认（2026-12-16）—— **D-01..D-13 全部获批**；其中 **D-01 按新注册策略修订**
> （公共入口只注册 app realm、admin 自助注册关闭、管理员走管理端创建 / 邀请），D-12 的「不 push」仍执行。
> 2026-12-16 的所有者决策（realm / OPAQUE / CAP / 观察回滚 / active 语义 / 保留期 / 多实例 / 移动端验收 /
> 记住我等）追加在文末「2026-12-16 所有者决策记录」节，原 D-01..D-13 正文保留为历史记录。
> **2026-12-17 收口追记**：本轮**最终收口决策 O-14..O-26** 已追加在文末；工程台账 `AU-*` 已全部关闭，
> 外部发布运维 / 人工门禁单列（30 天生产观察、多副本部署与演练、真机 / OS 深链 / LNA / SmartScreen /
> 微信真机等），不声称已执行。新架构决策见 ADR 0047 / 0048 / 0049；收口总览见
> [最终收口计划](./auth-permission-audit-final-closure-plan.md)，相关行业对照见
> [Auth 收口决策调研（2026-12-17）](../industry-research/auth-closure-decisions-research-2026-12-17.md)。
> **基线**：分支 `feat/auth-module-audit`，起点 `95719150`（`main` 合并提交）；历史批次已提交 `95719150..d05fafc2`；
> Round 2 代码已本地提交 `5bb3cba5..65936b1d`；后续 P0–P3 / CAP / P2 客户端实现（`55c65056..cef6ef77`）、
> 最终清理与文档同步、既有 2026-12-16 新波次（miniapp WXWebAssembly 全量上线 / 严格 `opaque-v1` /
> Policy Center v1 后端 + Admin UI + `app_setting` 迁移 / env 治理 Phase 0 / 文档收口）已提交本地分支
> （未 push；2026-12-17 收口后共 26 个本地提交 `eb8ee611..b34d55f5`）；**2026-12-16 运行期 / 配置 / 测试波次**
> （observe/enforce 语义、消费接线、过渡 env 退役、legacy 清理、测试扩面）与 **2026-12-16/17 最终收口波次**
> （AU-01..04/09/11/13/17/18/19/20/22/23/24/25/30 处置、三端验证证据、文档 / ADR / 调研收口）已本地提交
> （未 push）；**2026-12-17 独立多轮复审与修复波次**已在本地工作区完成（未提交），见文末 O-27。
> 最终决策记录见 O-13 与 O-14..O-27。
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
- **状态**：夜间默认执行，待所有者确认（若产品希望 admin 可自助注册，需所有者显式把默认值改为 1 并接受风险）。**2026-12-16 所有者确认：方向通过并修订——公共登录入口只自助注册 `app` realm，`admin` 自助注册关闭，管理员由管理端创建 / 邀请；详见文末 O-01。**

## D-02 · 身份 `status` / `verified` 统一不变量

- **背景**：`BE-06` 暴露各登录通道对 `user_identity.status` 与 `verified` 的判定不一致：OTP、OPAQUE、app-password、password reset、WeChat 对禁用/未验证身份的处理存在差异，可能签发会话或静默进入错误分支。
- **选项**：
  - A. 各通道各自保留既有判定；
  - B. 统一为服务端单一判据：`status=true` 是硬条件；需要证明拥有权的通道还要求 `verified=true`（OTP 本身可把未验证身份证明为 verified，再回写）；禁用/未验证按既有错误码受控拒绝且不签发会话；重置路径静默不发码、在 finish 复核。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：身份行是登录身份的单一权威；跨通道路径不一致会把「禁用账号」被另一入口绕过的风险长期留存。统一判据可被测试直接钉住，也符合「单一权威、默认拒绝」。
- **影响**：`identity-status-and-signup.api-spec.ts` 等测试补齐；已有合法用户不受影响；未验证身份必须先完成证明；禁用身份在所有入口被拒绝（OTP 40104、口令类 40103、重置静默/受控）。
- **可逆性**：中。逻辑集中在 `user_identity` 与各登录服务判据，可回退代码；但若线上存在故意保留的「未验证可登录」数据，回退会恢复旧行为，需评估存量。
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**
  **2026-12-19 Round2 更新**：F-04 已把登录后 AT 校验 / refresh 轮换的 `status` / `shareToken` 读失败也改为
  fail-closed（受控 40122；`readFailed` 不写缓存）；上面「登录后访问路径保持既有兜底」仅为 2026-12-16 当时口径，
  不再是当前实现。见 [台账](./auth-module-audit-2026-12-15-ledger.md) §9 与
  [最终收口计划](./auth-permission-audit-final-closure-plan.md) §9。

## D-03 · 目标保护按绑定角色，操作者权限按有效角色

- **背景**：`BE-04` 指出操作者高角色判定未按有效 `roleMode/currentRole`；复审 `REV-ARCH-01` 又发现若目标保护也按有效角色，绑定 root/developer 的目标在被切到低权角色后会被低权管理员改密/禁用，形成提权链。
- **选项**：
  - A. 操作者与目标都按有效角色；
  - B. 操作者按有效角色（realm + status + effectiveRoleMode + currentRole，与 RBAC 同口径）；目标保护按**绑定角色**（realm + status=true，忽略 roleMode/currentRole）。
- **推荐与选择**：**B**（夜间默认执行，含 `REV-ARCH-01` P1 修复）。
- **理由**：操作者权限必须尊重当前角色/模式（不能拿已切走的角色权限）；目标是否受保护取决于其绑定身份本身，不能因目标主动降权展示而失去保护。两者语义不同，不能共用一个口径。
- **影响**：`DataScopeService` 拆分有效角色解析与绑定角色解析；数据权限/目标保护/step-up 回归补测；`role-mode-matrix` 覆盖 SWITCH-bound-root 场景。
- **可逆性**：高。纯服务端判定逻辑，代码可回退；但回退会重新打开 P1 提权链，默认不建议。
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**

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
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**

## D-06 · Refresh Redis 错误三态，读失败不撤销 RT

- **背景**：`BE-10` + `REV-SEC-02` / `REV-ARCH-02`：refresh 需要确认 Redis 会话存在且与 RT 快照一致。若把 Redis 读失败与键缺失混为一谈，一次瞬时故障会撤销用户现役 RT（错误踢人/放大故障）。
- **选项**：
  - A. 读失败按缺失处理（撤销 RT，严格 fail-closed）；
  - B. 三态/四态语义：`ok` 放行；`missing` 撤销现役 RT 并 40101；`mismatch` 40121 不撤销；`error` 返回 40101 但**不撤销 RT、不删会话、不轮换**（预检与事务锁内一致）。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：键缺失是可确认的会话终止，读失败是基础设施异常；后者应拒绝本次 refresh 但不扩大破坏（不把用户全端踢下线）。三态还保留了事务内二次校验，关闭预检到轮换间的竞态。
- **影响**：refresh 多一次会话读取；错误分支不产生写副作用；测试覆盖预检 missing/error/mismatch 与锁内复检。
- **可逆性**：高。逻辑集中在 `refresh.shared.service.ts` 与 session 读取接口，可回退。
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**

## D-07 · Seed 最小权限矩阵 + 可见 AuthPolicy 菜单

- **背景**：`BE-03` 发现 seed 与 contract/controller 权限漂移；`CL-01` 又要求 admin 策略 UI 能从菜单树可达。既有内置角色授予偏宽（admin 可写策略等），且 visitor/root 有显式 junction 的冗余写法。
- **选项**：
  - A. 保持既有 seed，仅补缺失菜单；
  - B. 重建最小权限矩阵：`sys_menu` 187 行含可见 AuthPolicy 菜单（`/system/auth-policy`、组件 `system/auth-policy/index`，权限 `system:auth:policy:{list,read,update}`）；`sys_role_menu` 230 行按 admin / developer / app-user 最小权限授予；visitor 由可见菜单派生只读、root 不写显式 junction；`sys_locale` 2286 行补齐 UI 文案（2026-12-16 真实环境补录 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google` zh/en 6 行，由 2280 增至 2286）；`check-seed` 要求 `adminSignup: 0` 显式存在；parity drift spec 机械对账。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：最小权限是长期安全基线；admin 拥有策略只读、developer 拥有更新权限，既满足运营又避免普通管理员任意改安全策略；visitor/root 用派生/短路语义而非重复 junction，减少数据漂移。机械 parity 门禁防止下次再漂移。
- **影响**：内置角色权限集合变化（admin 对策略只读；developer 可更新等，以 seed 为准）；依赖旧宽授权的自动化/账号需按新矩阵调整；`lint:seed`、`contract:permissions` 验证。
- **可逆性**：中。seed 是数据（可重放/回滚），但权限回收会影响既有内置角色，需所有者确认矩阵口径后合入。
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**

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
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**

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
- **状态**：夜间默认执行，待所有者确认是否提前排期。**2026-12-17 更新：AU-01/02/03/04 已全部实现并关闭（见 O-14），本决策的「延后」状态被取代。**

## D-12 · 所有者复核前不 commit / 不 push

- **背景**：本轮在所有者授权下夜间全自主推进，涉及安全姿态、seed 权限矩阵、契约快照与大量未提交改动；直接提交会绕过所有者确认。
- **选项**：
  - A. 夜间按批次直接 commit / push；
  - B. 所有改动留在工作区（分支 `feat/auth-module-audit`），文档/决策/台账/评审留痕完整，待所有者复核后再决定拆分提交与合并；全量 integration 与文档构建已在收口前跑绿，最终 `prepush` 由 Owner 复核后的提交流程执行。
- **推荐与选择**：**B**（夜间默认执行）。
- **理由**：尊重所有者对难逆/产品决策的确认权；保留可审阅的完整工作区与证据链；避免在并行文档清理（D2）与最终门禁完成前固化历史。
- **影响**：决策时无 commit / 无 push（后续已按所有者确认分多批本地提交，见状态行）；上述决策与遗留项待确认；提交时需按包/主题拆分并确保 `auth:manifest`/dist/OpenAPI 与 contract 快照一致（AU-21）。
- **可逆性**：高（复核后可随时提交或回退工作区）。
- **状态**：夜间默认执行；待所有者复核后解除。**2026-12-16 所有者确认：D-01..D-13 获批；历史批次已按 34 个 commit 提交到本分支（未 push）；Round 2 代码已按所有者要求拆为 7 个本地 commit 提交（`5bb3cba5..65936b1d`，未 push），后续实现、清理与文档同步亦已提交本地分支（未 push）。D-12 的「不 push」继续执行。**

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
- **状态**：夜间默认执行，待所有者确认。**2026-12-16 所有者确认：已批准（D-01 按新注册策略修订，其余按原口径）。**

## 2026-12-16 所有者决策记录（Round 2）

> 本节记录 2026-12-16 所有者复核确认的全部决策；`D-01..D-13` 已全部批准（D-01 按 O-01 修订），
> 下列条目与既有正文冲突时以本节为准。架构落地以
> [ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)、
> [ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)、
> [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md) 与
> [realm 能力矩阵统一计划](./auth-realm-capability-unification-plan.md) 为真源。

### O-01 · Realm 隔离保留 + 能力矩阵统一（双域 / 中立 QR / 注册域）

- **决定**：保留 realm 作为账号域 / 权限域 / 隔离与安全下限边界，不合并 admin / app 数据面、
  不做跨 realm 账号桥接；统一能力矩阵由强类型声明 + 纯函数 resolver 驱动（Policy Center-lite），
  现阶段不引入外部策略引擎。`admin-web` 与 `admin-desktop` 的允许域都扩为 `admin + app`；
  登录页不选 realm、保留按登录方式独立的既有表单（不重构成单一自动识别输入框）；扫码使用
  中立票 + 严格同域确认（允许域快照 + `targetRealm` 可空）；菜单 / 页面 / API 权限复用既有
  realm 隔离的角色 / 菜单；管理面 API 恒为 admin-only；公共注册只开放 app realm，admin 自助
  注册关闭，管理员走管理端创建 / 邀请。
- **影响**：修订 2026-12-15 `D-01`；`admin-web` / `admin-desktop` 静态允许域、QR 状态机、注册
  策略、审计 realm 与菜单 / 自助页均按计划 P0–P3 分批实施；策略字段经 seed / 配置与 admin 策略页
  生效（`allowed_login_channels` / `require_mfa_setup` 已在策略页可编辑）。
- **状态**：已实施（2026-12-16，本地分支 `feat/auth-module-audit`，实现批次 `55c65056..cef6ef77`，未 push）；
  P0 Policy Center-lite / 能力矩阵与 P1 双域 / 自助 / 中立 QR 已落地，实现记录见 [O-11](#o-11)。

### O-02 · 统一 OPAQUE 口令、旧 app Argon2id 硬切与强度检查

- **决定**：admin 与普通用户统一使用 OPAQUE（admin-web / mobile-app / admin-desktop）；旧 app
  Argon2id（`app-password-v1`）硬切，不转换、不双写、不双读，经 OTP 证明后重新设置口令；
  后续移除 `/auth/app/password/*`。小程序在 `WXWebAssembly` 验证前隐藏密码 tab、只开放 OTP
  （+ legacy 微信默认关闭）；验证失败回退为 OTP-only + 既有 CAP 等价门禁。保留全局
  `app.auth.opaque` 开关，并通过 `auth_client_policy` 按 `(realm, clientType)` 收窄；不新增
  per-realm 独立开关。口令强度由后端口令强度模块 + k-anonymity 哈希前缀（弱口令 / 泄露集）
  查询 API 提供，客户端只发送 SHA-1 前缀，不在前端内置弱口令列表。「记住我」沿用既有加密保存
  口令行为（**所有用户**一致：admin realm 与后续在 admin-web / admin-desktop 登录的 app realm 普通
  用户；小程序仍只记用户名），不改为「仅记用户名」；所有者 2026-12-16 明确保留并**接受残余风险**，
  详见文末 O-10。
- **影响**：OPAQUE 登录 / 自助 / 忘记口令端点双域化与旧口令硬切已落地；`@walnut/client` 共享
  OPAQUE / 口令策略 / 强度原语；旧 app-password 模块、路由、`app.auth.password` 设置与
  `@node-rs/argon2` 已移除；旧 `app-password-v1` 行不按 OPAQUE 读取（`resetRequired` /
  40103 等时假计算 / OTP 重置覆盖）；`GET /auth/opaque/user/status` 与
  `POST /auth/password/strength/check` 已提供；WXWebAssembly spike 结论见
  [spike 记录](./miniapp-wxwebassembly-cap-opaque-spike.md) 与 ADR 0044。
- **状态**：已实施（2026-12-16，本地分支，未 push）；`miniapp` 维持 OTP-only（`opaqueClient:false`），
  `mobile-app` 已接 OPAQUE 密码 tab；旧行宽限期后清理尚未执行、真机验收待补（见 O-11）。

### O-03 · 原生 / 桌面端 CAP 策略与小程序过渡门禁

- **决定**：`admin-desktop` 与 `mobile-app` 接入标准 cap.js；CAP token 采用 cookie 优先 +
  `X-Cap-Token` header 回落（非浏览器载体受控使用，不绕过声明端 / deviceId 校验）；`miniapp`
  保留 CAP 等价门禁至 **2027-12-31**（owner = **auth 后端 owner**，到期前复核，不得静默续期），
  等待 WXWebAssembly 真机验证；真机验证失败时回退为 OTP-only + 既有等价门禁。
- **依据**：WXWebAssembly spike 在 DevTools 已通过 CAP `solve_pow` / OPAQUE 基础协议，真机
  （iOS / Android、低版本基础库、65 MiB 内存、耗时 / ANR、真实 HTTP）仍待验证；cap.js widget
  原样不可行，需小程序适配层。
- **状态**：已实施（2026-12-16，本地分支，未 push）：`admin-desktop` / `mobile-app`
  `capSolver='cap-js'`，迁移 `1793590000000-EnableStandardCapForDesktopMobile` 归一四行
  `require_cap=NULL`；`CapGuard` cookie 优先 + `X-Cap-Token` 回落；mobile-app 自托管 cap.js /
  内存 token / 单飞求解 / 40111 / 40116 / 40117 重试；desktop / mobile native CAP 例外删除；
  仅 `miniapp` 保留硬门禁常量 `2027-12-31` / owner `auth-backend-owner` 的等价门禁与 OTP-only
  （WX 真机待验，见 O-11）。

### O-04 · admin native 登录观察与回滚

- **决定**：admin native 登录采用 **30 天观察期**；`miniapp` 与 `mobile-app` 分别监控 / 回滚；
  指标覆盖登录失败率、4012x 安全错误 / RT reuse、**MFA verify 失败率（需新增指标）**、人工
  incident / 活跃会话；默认阈值：
  - 24h 登录失败率 > 5% 或高于 7 日基线 2 倍；
  - 15min 4012x 安全错误 / RT reuse > 1% 或高于基线 2 倍；
  - MFA verify 失败率 > 5% 或高于基线 2 倍；
  - 出现任何确认的安全事件 / 人工 incident。
    由 **auth 后端 owner** 负责；值班 on-call 可通过 admin API 停用对应 `(realm, clientType)`
    策略；每周输出周报。
- **状态**：指标与 Runbook 已落地：新增 Prometheus 计数器
  `walnut_auth_mfa_verify_total{realm, client_type, factor, result}`（`factor`：`totp` / `webauthn` /
  `backup_code` / `unknown`；`result`：`success` / `failure`；失败率 = `failure / (success + failure)`），
  接线 `/auth/mfa/verify`、TOTP verify、WebAuthn authenticate verify 与 `/security/sensitive/verify`
  的 MFA step-up；不引入 PII 标签。30 天观察期尚未上线执行，生产看板 / 告警规则为外部接线待办
  （见 O-11 与 [Runbook](../backend/permissions/runbook.md#native-observation)）。
  **2026-12-17 追记**：活跃会话 scrape 聚合、只读观察 CLI、`deploy/monitoring/` 抓取 / 告警 /
  看板 JSON 已交付（O-21）；30 天墙钟生产观察与实际生产接线仍是外部发布运维门禁，未声称已执行。

### O-05 · 设备 `active=false` 语义修正（修订 `C6`）

- **决定**：`sys_device.active = false` 表示**活动 / 不活跃 + 留存标记**（由 monitor 心跳 /
  left / stale 路径写入；purge 按 `active=false AND updated_at < cutoff` 筛选），**不是拒绝 /
  退役状态**；拒绝设备使用 `banned`，或删除设备行。**不**把 `active=false` 加成请求拒绝条件。
- **影响**：修订 [reports/decisions.md](../reports/decisions.md) `C6`（2026-12-16 已裁决）；
  文档与测试按此口径，避免重新引入「假退役 / 活性锚点自毁」问题。
- **状态**：已批准；文档同步。

### O-06 · 清理保留期默认值

- **决定**：接受 R3 清理默认值——过期 RT 保留 **7 天**，`sys_log_auth` 保留 **180 天**；上线
  **首周 dry-run**（由部署环境变量开启），之后按默认执行。
- **状态**：已批准（对应 `WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS` 现行默认值）。

### O-07 · 多实例、后端 libs 与共享包盲区

- **决定**：多实例（多副本）**延后实施**（2026-12-17 收口已补齐工程前置，见 O-17 / ADR 0047；实际多副本部署仍为外部发布门禁），独立评估清单见
  [auth-multi-instance-readiness](./auth-multi-instance-readiness.md)，不现在落地；
  后端 libs **接受推荐不搬迁**（保持内部 NestJS libs，不建 `platform-node` 平台包，对应 `C4`）；
  共享包 barrel 死导出盲区 **接受不做专用脚本**（对应 `C5`）；旧 `admin-mobile` APK：内部确认
  **无旧 APK 依赖**，该项关闭。
- **状态**：已批准 / 已确认（`C4` / `C5` 已结案）。**2026-12-17 追记**：多实例**工程前置**已按长期正确方向补齐并关闭 `AU-18`（见 O-17 / ADR 0047）；实际多副本拓扑、LB / `real_ip`、socket adapter 产品决策、staging 演练与 30 天生产观察仍属外部发布运维门禁，不声称已上线。

### O-08 · 移动端发布与验收

- **决定**：本轮**不做商店发布**，继续 debug APK 侧载；补充
  [移动端真机 / 现实环境验收清单](./mobile-app-real-device-acceptance-checklist.md) 并作为人工证据
  口径；账号互联 / app MFA / 个人资料扩展在 realm 与口令模型收口前暂停；app 用户默认进入个人
  中心自助面（账号信息、口令设置 / 修改、会话 / 下线、退出、偏好；MFA / 身份绑定 / 设备管理 /
  锁屏先隐藏），页面复用 realm 隔离角色 / 菜单。
- **状态**：已批准；真机验收待执行（`AU-22`）。**2026-12-17 追记**：原「账号互联 / app MFA / 资料扩展暂停」已由 O-16 解冻并落地（见 ADR 0048）；`mobile-app` 自助面与路由同步更新；真机 / OS 人工验收仍属外部发布门禁。

### O-09 · Round 2 审计项波次（已实现并已提交本地分支）

- **状态**：已实现并已提交（本地分支 `feat/auth-module-audit`，未 push）；Round 2 代码波次拆为下列 7 个本地提交：
  - `5bb3cba5` fix(server): gate CAP and lock device ids by trusted channel (AU-05)
  - `53fbd8c5` feat(server): store throttler counters in shared Redis (AU-06)
  - `3a3af38e` feat(server): manage WebAuthn credentials with session-scoped MFA proof (AU-08)
  - `f465f005` feat(admin): add WebAuthn credential and session device management (AU-07/AU-08 UI + seed locale)
  - `4770ca32` feat(miniapp): encrypt persisted auth credentials with AES-GCM vault (AU-12)
  - `6d9525b7` feat(desktop): deliver QR confirmation deep links to renderer (AU-14)
  - `65936b1d` feat(admin): confirm QR login tickets from desktop deep links (AU-14)
- **覆盖内容**：
  - CAP / Lock 原生 deviceId 读取（统一 `resolveGuardDeviceId` / helper，`AU-05` 关闭）；
  - Redis 限流共享存储（`RedisThrottlerStorage` + 集成测试，`AU-06` 关闭）；
  - 会话 DTO 补 `deviceName` / `lastActiveAt` 与 admin 会话 UI（`AU-07` 关闭）；
  - WebAuthn 列表 / 解绑端点与 admin UI（`AU-08` 关闭；TOTP 重显口径见 `AU-09`：旧 secret / 二维码永不重显，新增受再认证 + 因子证明保护的备用码重新生成）；TOTP 时间步防重放（W-11）与小程序 MFA 设备信任 / 协议 URL（AU-13）、keep-alive 失效取消（W-04）同波次落地；
  - 小程序端侧存储加密（AES-256-GCM + 独立密钥文件 + fail-closed，`AU-12` 关闭；残余风险为防
    storage 快照的纵深防御，不是 OS Keystore）；
  - 桌面 QR 深链支持（`qr/confirm#t=` 内存槽、去重、bootstrap 前排队、登录后接续确认页，
    `AU-14` 关闭）；
  - 多实例就绪评估文档（不实施；`AU-18` 保留登记）。
- **复审修复已并入上述提交**：CAP / Lock 只按可信通道读取 deviceId、CAP 缓存按无 deviceId 分区、
  MFA 因子证明按会话绑定、miniapp 写失败撤销、desktop QR 深链去重 / bootstrap / deep-link 状态、
  Redis Cluster hash tag / throttler 真实 Redis 测试 / 批量清理。
- **测试读数**：`pnpm types:check` 在代码波次提交后通过；本 docs 批次只更新文档并运行文档门禁与
  格式检查，不声称重跑完整代码测试 / 全量 integration。
- **后续实现（O-11，2026-12-16）**：Round 2 之后 P0 Policy Center-lite / 能力矩阵、P1 双域 /
  自助 / 中立 QR、CAP 标准、P2 统一 OPAQUE / 旧口令硬切与各客户端接入已作为 `55c65056..cef6ef77`
  提交到同一本地分支（其后含清理与文档提交，详见 git log；未 push）。迁移
  `179357/179358/179359` 与验证读数见 O-11。

### O-10 · 「记住我」保留既有加密保存口令（所有用户，残余风险接受）

- **背景**：[客户端「记住我」与口令留存行业调研评估](../industry-research/auth-remember-me-credential-storage-research-2026-12-16.md)
  梳理了当前 admin「记住我」默认勾选、无 TTL 地以 AES-256-GCM 保存 `userName + password`、登录页
  自动回填、登出 / 改密不清理等事实，并指出同源 XSS / 本地解锁用户 / 共享设备可直接解密或读取
  已回填口令，OPAQUE 也不阻止被偷明文口令重放；调研建议改为仅记用户名并交给浏览器密码管理器。
- **选项**：
  - A. 立即改为仅记用户名（迁移旧密文），Web 端不再保存密码；
  - B. 保留现有加密保存口令行为，接受残余风险，所有用户统一口径（miniapp 保持只记用户名）；
  - C. 移除「记住我」保存密码但暂不提供替代。
- **决定（选择 B）**：保留现有加密保存 `userName + password` 的行为，对**所有用户**一致（admin realm
  用户，以及后续在 admin-web / admin-desktop 登录的 app realm 普通用户）；本轮**不**改为仅记用户名，
  也**不**对普通用户禁用。既有 admin 行为本就保存 `userName + password`（加密 localStorage），
  本次决策不需要代码改动；miniapp 继续保持只存用户名、不保存密码。双域 / 统一 OPAQUE 落地后，
  app 用户使用 admin web / 桌面时沿用同一「记住我」行为，保持「所有用户」一致。
- **理由**：所有者权衡安全与登录体验后，选择保留自动回填的便利，接受调研列出的残余风险；调研的
  「仅记用户名 / 浏览器密码管理器 / 持久会话 / passkey」建议保留为推荐记录，但不是本轮决定。
- **影响**：文档与计划不再称「记住我」为调研中 / 不定案 / 不扩展到普通用户；本决策不改变现有
  登录接口与契约。后续可选加固（如为保存口令增加 TTL、登出 / 改密时清理、non-extractable key）仅作为
  非阻塞评估项记录，**未实现，不声称已做**。
- **残余风险（所有者明确接受）**：同源 XSS / 恶意脚本 / 被投毒依赖可读取或解密本地保存的口令；
  共享设备或本地已解锁用户可看到回填口令；保存的口令无服务端撤销（只能改密）；OPAQUE 不改变
  客户端持有明文口令的风险模型。保留该行为不宣称提供对抗 XSS / 本地攻击者的安全边界。
- **状态**：已批准（2026-12-16 所有者决定）；现有行为保持不变，未追加代码改动。

### O-11 · 实现完成记录（2026-12-16） {#o-11}

- **范围**：O-01..O-08 对应的 P0–P3 主路径、标准 CAP 与 P2 客户端实现已提交本地分支
  `feat/auth-module-audit`（起点 `95719150`；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，
  详见 git log；未 push）。最终清理已提交本地分支：`LoginChannel.APP_PASSWORD` 移除（`sys_log_auth`
  历史 `password` 值保留）、`MePermissions` / 偏好与 OPAQUE 改密权限点移除（seed 菜单元素与角色授权
  同步清理）、CI app-password e2e step 移除、`AuthCapabilitiesController` 使用精确 `/auth/capabilities`
  前缀。
- **P0**：contract `auth-policy.ts` 类型化声明（`CLIENT_CAPABILITIES` / `CARRIER_REALM_CEILING` /
  `REALM_POLICY` / `LOGIN_CHANNEL_POLICY` / `REGISTRATION_POLICY` / `QR_CONFIRM_MATRIX` /
  `resolveQrConfirmation`）；服务端纯 resolver `auth-policy.resolver.ts`，`AuthPolicyService`
  委托；`assertLoginEntryAllowed` 按策略行状态 / `allowed_login_channels` 与读失败 fail-closed；
  共享 OTP 自助注册仅 app；迁移 `1793570000000-AuthClientPolicyChannels`（新列 + app×Web/Desktop
  占位行）与 `1793580000000-EnableAppWebDesktopClients`（启用双域）；admin 策略页可编辑
  `allowed_login_channels` / `require_mfa_setup`；统一公开 `GET /auth/capabilities`（旧
  `/auth/app/capabilities` 保留 `password=false`）。
- **P1**：admin-web / admin-desktop 双域；app 自助页 `AppSelfService`（账号资料 / 会话撤销 /
  偏好 / 退出 / OPAQUE 口令卡）+ 菜单 seed 与 `app-user` 授权；header 用户中心
  `Me → AppSelfService → hidden`；双域 `PATCH /system/user/preference`（无权限点自助）；中立 QR 票（默认
  `targetRealm=null` + `allowedRealms` 快照、可选 targetRealm 受载体 / 策略校验）、严格同域确认
  （旧 v1 票 fail-safe admin-only、跨域 `40054`、exchange 预检 `40109` 双域、审计写实际 realm）；
  miniapp / mobile-app app 会话可扫 / 确认（admin 确认页按 realm 感知、miniapp 消费
  `auth-capabilities` 的 qr 门控、mobile-app router / clientType 放开）。
- **P2**：统一 OPAQUE 登录 `POST /auth/opaque/login/{start,finish,client-error}`（userName /
  已验证邮箱 / 已验证手机号 → 账号 canonical userName；omitted identifierType 自动识别；旧
  `/auth/opaque/user/login/*` 为 admin-web / desktop 别名；客户端 admin-web / desktop /
  mobile-app，miniapp `opaqueClient:false` 受控拒绝）；`metadata={format:'opaque-v1',algo:'opaque',version:1}`；
  存量 admin 空 metadata 兼容；legacy `app-password-v1` / 未知格式不按 OPAQUE 读取
  （`resetRequired`、40103 等时假计算、OTP 重置 / 注册覆盖为 `opaque-v1`）；
  `GET /auth/opaque/user/status`；`/auth/app/password/*` 模块 / controller / strategy / hash / DTO
  与 `app.auth.password` 移除、`@node-rs/argon2` 移除；旧行保留为惰性残留（宽限期后清理为
  运营动作，尚未执行）；miniapp 密码登录 / 页面 / API 移除（OTP + legacy 微信）；`@walnut/client`
  共享 OPAQUE / 口令策略 / 强度原语；`POST /auth/password/strength/check` 公开 k-anonymity
  SHA-1 前缀检查（本地语料 + 可选 `AUTH_PASSWORD_BREACH_API_BASE` 远端 range、1.8s 超时 / TTL 缓存
  / fail-open）；admin / mobile-app 在设密 / 改密 / 重置时执行策略与泄露检查（检查器故障 fail-open）；
  记住我保持 O-10 既有行为。
- **CAP**：contract `admin-desktop` / `mobile-app` `capSolver='cap-js'`、`miniapp=null`；迁移
  `1793590000000-EnableStandardCapForDesktopMobile` 归一四行 `require_cap=NULL`；`CapGuard`
  cookie 优先 + `X-Cap-Token` header 回落（载体 / 声明 / 可信设备约束，缺失 / 畸形错误保持
  40111 / 40116 / 40117）；mobile-app 自托管 cap.js widget / WASM / 内存 token / 单飞求解 /
  40111 / 40116 / 40117 重试；admin-desktop 使用 admin dist cap.js + loopback cookie；两端
  native 例外删除；miniapp 等价门禁仅保留至 2027-12-31（owner `auth-backend-owner`，硬常量）。
- **可观测**：`walnut_auth_mfa_verify_total{realm,client_type,factor,result}` 接线
  `/auth/mfa/verify`、TOTP / WebAuthn verify 与 `/security/sensitive/verify` MFA step-up；无 PII
  标签；30 天观察阈值不变。
- **验证（2026-12-16 历史快照；非当前口径）**：服务端 unit / architecture 313 文件 / 3113 通过 + 2 跳过；contract 153；
  `@walnut/client` 93；admin 254；mobile-app 205；miniapp 431；desktop 185；`pnpm types:check` 25/25
  通过；admin / mobile-app / miniapp 构建通过；选定 PG/Redis API 规格通过（含 `cap-guard-header` 5/5）；
  OpenAPI 校验、contract routes / permissions / i18n、boundaries、`lint:seed` / lockfile / syncpack /
  secrets 与文档门禁均通过。**未验证 / 未执行（时点）**：真机 mobile CAP / OPAQUE 验收、`miniapp` WXWebAssembly
  iOS / Android 真机、宽限期后旧行清理、生产看板 / 告警外部接线、30 天观察、全量服务端 integration
  最终复跑（仅定向规格）、`prepush` 与 push。当前最终读数见 O-27 / [最终收口计划](./auth-permission-audit-final-closure-plan.md) §4。
- **详细记录**：[realm 能力矩阵统一计划](./auth-realm-capability-unification-plan.md) §12、
  [遗留台账](./auth-module-audit-2026-12-15-ledger.md)（AU-15/16/26/27/28 关闭；AU-29/30 部分交付）、
  [夜间任务留痕](./overnight-worklog.md) 最终节。

### O-12 · 2026-12-16 最终新波次：miniapp 全量上线 / 严格 `opaque-v1` / Policy Center v1 后端 / env 治理 {#o-12}

- **范围（2026-12-16 落地时在工作区；已随 2026-12-17 收口 26 个本地提交提交，未 push）**：
  - **miniapp WXWebAssembly 全量上线**：contract `CLIENT_CAPABILITIES` 将 `miniapp` 设为
    `capSolver:'cap-wx'`、`opaqueClient:true`；标准 CAP WASM 与 OPAQUE WASM / glue 经
    `apps/miniapp/scripts/extract-wasm-assets.ts` 抽取到 `src/assets/wasm`；统一 OPAQUE 登录 /
    用户端点接受 miniapp；密码登录 / 设置 / 修改 UI + 强度检查落地；迁移
    `1793600000000-EnableMiniappWasmCapOpaque`；删除 miniapp CAP 等价例外、2027-12-31 门禁常量 /
    env / overrides（例外登记表为空）；`auth-request-origin.guard.ts` 新增原生载体
    servicewechat.com Referer 豁免。
  - **严格 `opaque-v1`**：`apps/server/libs/identity/src/user_identity/opaque-format.ts` 仅接受
    `metadata.format === 'opaque-v1'`；缺失 metadata / 旧 `app-password-v1` / 未知显式格式一律不按
    OPAQUE 读取（`resetRequired`、40103 等时假计算、OTP 重置覆盖为 `opaque-v1`）；旧格式识别分支
    删除，历史 migration / audit 保留；旧 app-password 模块 / 路由 / 设置 / 依赖不再存在。
  - **Policy Center v1 后端 + Admin UI + `app_setting` 迁移**：新领域模块
    `apps/server/libs/auth/src/modules/policy-center/**`；迁移 `1793610000000-PolicyCenter` 建
    `sys_policy_value` / `sys_policy_revision` / `sys_policy_mode`；四类边界（invariant /
    bounded-tunable / time-bound-exception / bootstrap-kill-switch）、不变量只读、revision
    append-only + CAS + reason / actor + 审计 + rollback；admin API `/system/policy-center/*` 与权限
    `system:policy-center:{list,read,update,simulate,rollback}` seed（developer 全授、admin
    list/read/simulate、visitor/root 不授）；seed 同步落 System catalog 下可见菜单 `PolicyCenter`
    （path `policy-center`，component `system/policy-center/index`，title `sys.menu.system.policyCenter`）
    - developer/admin 角色菜单授权 + `sys_locale.json` 的 `sys.menu.system.policyCenter` /
      `sys.policyCenter.*` zh/en 文案；16 个 `app_setting` 安全策略键迁入 `sys_policy_value`
      （`app.auth.*` 10、`app.global.{capjs.config,forceQuit.config,ipBlackList,osWhiteList,
      browserWhiteList}` 5、`app.functional.role` 1 并吸收 `app.default.role`）；`app.crypto.hkdfInfo`
      改代码 / 契约不变量 `WalnutAdminConstCryptoHKDFInfo`；seed 仅 5 个前端键 + `lint:seed` 禁入；
      通用 `/app/setting` 写迁移 / 退役键 40000 并委托 Policy Center；`APP:SETTING` 缓存投影合并策略值；
      角色默认校验共享并保持 epoch / 授权快照失效语义。
  - **Policy Center Admin UI（同日后续落地）**：`/system/policy-center` 页面（System 菜单
    `PolicyCenter`）五 tab —— Catalog & Effective Values、History & Rollback、Modes、Exceptions、
    Simulate；schema 驱动 `FamilyEditor`（表单 + JSON 模式、CAS `expectedVersion` + `reason`、
    invariant / dedicated-endpoint 行只读禁用）；revision 详情字段 diff + CodeMirrorMerge
    before/after 对比 + 回滚 modal；mode observe / enforce + 到期校验；exceptions 只读视图；simulate
    多 section dry-run 编辑器与结果表 / 摘要；按 `system:policy-center:{list,read,update,simulate,
    rollback}` 权限门控并含 visitor 只读提示；zh/en 文案来自 seed + 页面 fallback；测试 32 文件 /
    287 用例（新增 34 用例 / 3 文件）、typecheck/build、定向 eslint/oxfmt、`lint:seed`、后端 seed
    drift specs 16 用例通过。
  - **env / config 治理 Phase 0**：`env-registry.ts`（单一分类 / 生命周期 / 模板期望 / retired 账本；
    2026-12-16 快照 99 活跃 = 79 validated + 14 内部 / 运行期 + 6 test-only，16 retired）+ parity /
    drift 门禁 + 禁止 allowlist 外裸读 `process.env`；移除 `AUTH_REALM_ENFORCE` /
    `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 与 `AUTH_CLIENT_*` /
    `AUTH_DEFAULT_ABSOLUTE_TTL_*` / `client-policy.env.ts` 兜底层；`AUTH_RT_REUSE_GRACE_SECONDS`（10）
    与 `AUTH_DEVICE_TRUST_DAYS`（30）改代码常量；cleanup 保留三内部过渡 env（待 Policy Center
    `auth.cleanup.retention` 消费接线；已由 O-13 运行期波次交付）。
- **验证（已知口径，不扩大）**：miniapp DevTools 闭环通过——unit 512/51 files、production build 主包
  1688.4 KB / 2048.0 KB、automator 既有 e2e 10/10、真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm
  e2e 1/1（cap-wx 能力、CAP token 缓存命中、OTP 登录、OTP 重认证设密、OPAQUE 登录、refresh 轮换、
  旧口令拒绝、改密、新口令登录；console 0 error）；DevTools 当前构建无 `selectComponent('.page-shell')`，
  QR 入口由能力声明 + 既有 mock 扫码页 automator 覆盖。Policy Center 后端 / Admin UI / env 治理有
  实现批次的单测与定向 PG/Redis 规格；**Admin UI**：admin 32 文件 / 287 用例（新增 34 用例 / 3 文件：
  `apps/admin/src/api/system/__tests__/policy-center.test.ts`、
  `apps/admin/src/views/system/policy-center/__tests__/{policy-center,messages}.test.ts`）、admin
  typecheck/build、定向 eslint/oxfmt、`lint:seed`、后端 seed drift specs 16 用例通过；**文档收口批次
  只跑文档门禁，不重跑完整服务端测试 / integration**。
- **未验证 / 后续交接**：miniapp iOS / Android 真机、低版本基础库、性能 / 内存（人工兼容性清单
  保留）；observe 决策分支语义与接线 / cleanup 与观察 / 风险阈值消费接线 / legacy 回读移除 / 过渡 env 退役
  已由 **O-13 运行期 / 配置波次**交付（旧库遗留 `app_setting` 行运行时忽略，物理清理可选；多实例跨进程缓存失效
  已随 AU-18 / ADR 0047 闭环，实际多副本部署仍属外部发布门禁）；OpenAPI / schema / auth manifest 最新刷新见 AU-33
  并已随 26 个本地提交提交（未 push）；旧行宽限期清理与真机 mobile CAP / OPAQUE 未执行。
- **详细记录**：[realm 计划 §12.4](./auth-realm-capability-unification-plan.md#implementation-status)、
  [app_setting ↔ Policy Center 迁移计划](./auth-config-policy-center-migration-plan.md)、
  [后端 env / config 治理计划](./backend-env-config-governance-plan.md)、
  [遗留台账](./auth-module-audit-2026-12-15-ledger.md)（AU-28/AU-29 关闭；AU-31 保留 observe 分支 / 消费接线 / legacy 清理；AU-32/33 交接）、
  ADR 0043 / 0044 / 0045 / 0046 与 [夜间任务留痕](./overnight-worklog.md)。

### O-13 · 2026-12-16 运行期 / 配置 / 测试波次：Policy Center observe 语义、消费接线、过渡 env 退役与 legacy 清理 {#o-13}

- **范围（2026-12-16 落地时在工作区；已随 2026-12-17 收口 26 个本地提交提交，未 push）**：
  - **Policy Center observe / enforce**：descriptor 新增 `observeStrategy: 'preview' | 'enforce-only'`（目录
    `1.1.0`）；仅 `auth.cleanup.retention` / `auth.observation.thresholds` / `auth.risk.thresholds` /
    `auth.session.runtime` / `auth.event-bus.tunables` 为 preview；`auth.client-policy`、`app.auth.*`、
    `app.global.*`、`app.functional.role`、不变量、限时例外、bootstrap 恒 enforce-only；更新 observe 被拒 40099，
    库中遗留 observe 行按 enforce 忽略。运行期唯一门面 `PolicyCenterRuntimeService` / `decidePolicyRuntimeValue`
    （enforce 含过期 observe 回落应用候选；observe 返回 fail-closed 基准并记录 `would_apply` / `would_deny`；
    失败 / 非法 / 未知键回落基准；2s 缓存本地写失效）；有界指标
    `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}` 与去重日志
    `[PolicyCenterRuntime]`（不含值 / PII / 密钥）；`PolicyCenterObservationService` + 纯函数
    `evaluateObservationWindow` 只读评估（不自动晋升），simulate 支持 `observation` 输入。
  - **消费接线 / env 收口**：cleanup 三内部过渡 env、event-bus 两调参 env、`AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` /
    `APP_INSTANCE_ROLE` 退役（当前 registry 91 活跃 + 24 retired）；通道由 `APP_CACHE_PREFIX` 派生、实例标识自动生成、
    角色按进程入口派生，启动摘要打印计算身份；`AUTH_EVENT_BUS_ENABLED` 保留应急；cleanup / risk / observation /
    session runtime / event-bus 五族消费接线；risk 阈值接入 `SecurityRiskConfigService.resolveThresholds()` 与 risk 服务；
    session runtime 接入刷新 reuse grace / 设备信任；event-bus tunables 接入事件总线 / socket reconcile。
  - **legacy 清理**：`app_setting` 迁移键回读移除（`APP:SETTING` 投影只来自 Policy Center，旧行忽略）；
    `OtpSettingService.getAdminSignupEnabled` 删除。
  - **缺陷修复（真实后端集成测试第一批发现 3 个）**：`PolicyCenterService` defaultRole 校验 DI（具体
    `SysRoleRepoService` + `@Inject` + `AuthPolicyCenterModule` import `SysRoleRepoModule`，update / rollback /
    setting 委托共享 40000）；migration 179349 重放只作用 `app:miniapp`（不碰 `admin:miniapp`、不覆盖 179350 归一、
    已目标值 skip）；revisions 分页 / UUID 校验受控 40099 / 40002（不再 50000；rollback revisionId UUID 校验）。
  - **测试扩面**：新增 / 扩展 `opaque-boundary.api-spec.ts`、`miniapp-cap-advanced.api-spec.ts`、
    `policy-center-api.api-spec.ts`、`policy-center-app-setting.api-spec.ts`、`policy-runtime-api.api-spec.ts`、
    `policy-runtime-session.api-spec.ts`、`policy-runtime-consumers.int-spec.ts`、`seed-policy-setting-boundary.spec.ts`、
    `auth-wave-migrations.int-spec.ts`、`auth-miniapp-policy-state.int-spec.ts`、
    `miniapp-policy-center.server-e2e.spec.ts`、`policy-runtime-e2e.server-e2e.spec.ts`（server-e2e 为真实子进程）；
    首批发现 3 个缺陷并已修复，原 `it.fails` 转正。
- **选择与理由**：安全族 / 不变量绝不接受 observe；仅非安全运行期调参族允许 preview observe，且 observe 只观测不生效、
  失败一律回落基准（无 fail-open）；观察晋升为显式审计变更，不做自动改写；过渡 env 与 legacy 回读一次性收口，
  避免影子配置与双真源。
- **可逆性**：中。运行期门面 / 策略族 / env 退役为代码与配置变更，可回退代码；已退役 env 不再解析，回滚需迁回
  策略行或代码默认（不回退 env 解析）。多实例跨进程缓存失效已随 `AU-18` / ADR 0047 闭环（事件总线失效 + 重连清缓存 + 有界 TTL），实际多副本部署为外部发布门禁。
- **状态**：已实现；`AU-29` / `AU-31` / `AU-32` / `AU-33` 关闭（残余见台账）；最终自动化验证（复审修复后，见 O-27）与三端最终闭环（修复波次前手工基线）已完成
  （2026-12-17，见 O-26 / O-27）；`AU-30` 30 天观察执行、真机 / OS / LNA / SmartScreen 人工验收、多副本部署与 staging 演练等
  外部发布门禁及 `prepush` / push（本地 commit 已完成 26 个，未 push；复审修复波次未提交）仍未执行。
- **详细记录**：[realm 计划 §12.3/12.4](./auth-realm-capability-unification-plan.md)、
  [app_setting 迁移计划](./auth-config-policy-center-migration-plan.md)、
  [env 治理计划](./backend-env-config-governance-plan.md)、
  [遗留台账](./auth-module-audit-2026-12-15-ledger.md)、ADR 0045 / 0046 与 [夜间任务留痕](./overnight-worklog.md)。

## 2026-12-17 最终收口波次决策（O-14..O-26）

> 本节记录 2026-12-16/17 收口波波的自主决策（按所有者「长期、现代、成熟、安全」授权）。
> 所有条目均已按决策实施或作为外部发布门禁明确登记；**不声称日历 / 真机 / 生产环境动作已执行**。
> 架构真源见 [ADR 0047](../adr/0047-auth-multi-instance-readiness-shared-state.md)、
> [ADR 0048](../adr/0048-totp-recovery-replay-and-app-realm-linking-mfa.md)、
> [ADR 0049](../adr/0049-desktop-loopback-progressive-enhancement-diagnostics.md)，收口总览见
> [最终收口计划](./auth-permission-audit-final-closure-plan.md)。

### O-14 · 架构收敛项落地（AU-01 / AU-02 / AU-03 / AU-04）

- **决定**：把 D-11 延后的四项架构收敛在独立可验收范围内全部实现，而不是继续登记：
  1. DB 事务生命周期与 after-commit 收集统一到 `db.hook.ts` / `tx.runner.ts`，
     `withQueryRunnerTransaction` / `withWalnutRlsTransaction` 以 `afterCommitHooks` opt-in，
     OAuth / Google / OTP 写路径迁移（钩子只在 commit + release 成功后执行，回滚丢弃，hook
     失败只记日志不顶替返回值）；
  2. GitHub / Gitee / Google 统一走 `OAuthLoginService` / `OAuthLoginModule`，provider 只提供
     差异 spec（同邮箱复用规则、注册开关检查顺序、邮箱验证策略、注册 profile），事务 / 绑定 /
     补偿 / 提交后欢迎信单份实现；
  3. `EffectiveRoleLoaderService` 唯一加载 user / junction / role / effectiveRoleMode，用
     `ALSRequestService` 请求级 memo 单飞；RBAC provider、DataScope、Role shared 与目标绑定保护
     共用；不改变失败 fail-closed 语义；
  4. 真实场景夹具拆 7 helper + 桶导出，保留原 import 路径；23/23 场景矩阵作为验收基线。
- **理由**：消除重复实现导致的边界漂移（事务守卫 / OAuth 补偿 / 角色口径），同时降低真实场景
  夹具维护成本；均有单测 / 架构 drift spec / 真实场景测试钉住。
- **可逆性**：中（纯内部重构，公共 API / 契约不变，可按提交回退）。
- **状态**：已实现（2026-12-17 收口，已本地提交 26 commits，未 push）；证据见台账 AU-01..04 行与实施报告 §10。

### O-15 · TOTP secret hygiene、备用码重生成与时间步防重放（AU-09 / W-11）

- **决定**：旧 TOTP secret / 二维码**永不重显**；设备丢失走「解绑 + 再认证 + 重绑」。新增
  `POST /system/user/mfa/totp/backup-codes/regenerate`，必须同时具备 `MFA_ENROLL` 再认证 ticket
  与当前因子证明（TOTP 或未用备用码），4/60s 动态限流，事务内整组原子替换旧码、旧码立即失效，
  `Cache-Control: no-store` 一次性展示并写审计；TOTP 验证增加按 `(userId, mfaRowId)` 单调递增的
  Redis 原子时间步 CAS（±30s 容差、TTL 180s、并发单胜者、Redis 故障 50302 fail-closed）。
- **理由**：恢复能力必须保留，但长期凭据不能为了 UI 方便被重显；无状态 TOTP 校验无法抵御同
  时间步重放与并发，单调 CAS 是跨副本一致的 fail-closed 方案。
- **影响 / 可逆性**：新增端点与 DTO、admin 再认证弹窗与一次性展示、缓存键 `AUTH:MFA:TOTP_STEP`；
  旧 TOTP 流程行为不变（除同时间步重放被拒）；可回退代码，但必须保留「不重显」安全姿态。
- **状态**：已实现（2026-12-17 收口，已本地提交 26 commits，未 push）；ADR 0048 Decision 1/2；证据见台账 AU-09 行。

### O-16 · app realm 账号互联 / app MFA / 资料扩展（AU-19）

- **决定**：解冻 app 账号能力并明确安全边界：
  - 自助身份只绑定 / 解绑手机号 / 邮箱；canonical 规范化 + 事务 advisory lock + 全局（跨用户 /
    跨 realm）查重，唯一冲突翻译 40000；**不自动合并**既有账号；keep-one 判据包含验证过的登录
    身份、口令与另一启用 OAuth；OAuth 列表脱敏、解绑需敏感证明与 keep-one、审计无原文；
    登录身份变更清授权快照，移除 / 改绑 / 停用 / OAuth 解绑 bump `authzVersion`（40120 刷新自愈）；
  - app MFA 复用统一 TOTP / WebAuthn / 敏感校验通道，由 `(realm, clientType)` 策略
    `require_mfa` / `require_mfa_setup` 驱动；AT 写 `mfaSetupRequired` 仅作 UX 提示；admin
    `PUT totp/status` 路径原样走权限点，app 走本人自助（`SysUserMfaTotpStatusGuard`，未知 realm
    fail-closed）；miniapp / mobile 按 payload 分流，不按 realm 硬编码；
  - 资料开放 `age`（契约范围，仅展示），统一校验昵称 / 简介长度、控制字符与头像 URL（http(s) /
    站内相对路径）；admin `AppSelfService` 与 miniapp profile UI 同步；visitor 只读拒绝写。
- **理由**：账号互联是成熟产品必备，但自动合并会破坏账号所有权 / realm 隔离；复用既有 MFA 与
  资料校验避免双实现与注入面。
- **可逆性**：中（新端点 / DTO / UI / 策略驱动；`require_mfa_setup` 默认关闭，可由策略逐端开启）。
- **状态**：已实现（2026-12-17 收口，已本地提交 26 commits，未 push）；ADR 0048 Decision 3/4；真实 API 13 场景通过。

### O-17 · 多实例就绪工程收口与发布运维边界（AU-18）

- **决定**：按长期正确方向补齐多副本工程前置，同时把真正多副本部署划为外部发布运维门禁：
  - `AUTH_CAP_TOKEN_STORE=file | redis`（默认 file 单实例；redis 共享适配器带前缀 / TTL 上限 /
    2s 超时 / GETDEL 一次性消费 / fail-closed，不静默回退 file）；
  - 跨实例失效：`app.setting.changed`、`auth.policy.changed`、`auth.client_policy.changed` +
    重连清缓存 + 60s memo TTL / 2s policy runtime TTL；OPAQUE state GETDEL 原子消费；
  - 实例身份 / 角色派生 + `[Instance]` 摘要 + JSON 日志 `instanceId` / `role`；worker Redis
    心跳；admin socket `transports:['websocket']`；nginx API / socket upstream、SSE 不缓冲 /
    长超时 / 安全头、compose 注释；活跃会话 scrape PG 聚合 + `deploy/monitoring/`。
- **外部发布门禁（未执行，不声称）**：多副本拓扑与副本数、LB / nginx `real_ip` 与
  `APP_TRUST_PROXY_HOPS`、Socket.IO Redis adapter 是否引入（产品决策）、staging D1–D14 演练、
  滚动发布 / 回滚、30 天生产观察；检查单见
  [Auth 多实例就绪评估清单](./auth-multi-instance-readiness.md)。
- **单实例运维 caveat**：保持 `file` 默认 / 可用 `AUTH_EVENT_BUS_ENABLED=false` 退化 / worker
  仍单副本 / 同机多实例必须隔离日志目录或走 stdout；禁止只切一台副本的 CAP 或总线配置。
- **状态**：工程已实现（2026-12-17 收口，已本地提交 26 commits，未 push）；ADR 0047；双实例 15 测试 + metrics 6。

### O-18 · 桌面 loopback 渐进增强与诊断（AU-17 / D4b）

- **决定**：D4b loopback 探测为**显式点击触发**的渐进增强：先查 LNA 权限态（`loopback-network`
  → `local-network-access`；unsupported ≠ denied），只探测固定端口 + 校验协议 / `instanceId`，
  只 POST 公开 `intentId + challenge`，仅 202 视为已通知，60s 无确认提示，失败 / 超时自动回落
  深链（LNA denied 不自动探测，仅显式深链按钮）。新增契约白名单 loopback 状态快照、主进程 /
  preload 只读 IPC（发送方 origin 校验）、admin `/desktop/diagnostics` 与兜底页展示；修复兜底页
  自定义协议 origin 归一与 `persist:desktop` 分区协议注册。真实 Chromium / Windows LNA 权限
  弹窗、OS 协议唤起、原生确认 / SmartScreen 仍为 AU-22 人工发布门禁。
- **理由**：深链主路径可在受限浏览器 / OS 上工作，loopback 只应作为可降级增强；诊断面需可核对
  但不泄漏本机配置。
- **状态**：已实现（2026-12-17 收口，已本地提交 26 commits，未 push；复审修复波次在本地工作区完成）；ADR 0049；复审修复后 `test:loopback` 9/9、desktop 209 / admin 376
  测试（2026-12-17 最终快照；修复前基线为 loopback 4/4、desktop 198 / admin 328）；最终闭环（修复波次前手工基线）已实际安装 0.2.8 到 `D:\walnut-verify\installed-final`（loopback 47822、
  诊断页 / 登录 / MFA / Policy Center 1/1 / 备用码 / signout，12 截图）；人工 LNA / OS 深链 / SmartScreen 未执行。

### O-19 · Q4 SSE / Q5 抗截图正式 won't-do（AU-20）

- **决定**：Q4 扫码状态 SSE 不实施——P0 轮询已满足功能与安全语义，SSE 只是延迟优化；R3 事件
  总线虽就绪但无强需求，未来有体验数据再立项。Q5 抗截图 / 抗翻拍不实施——截屏 / 翻拍检测只能
  提高攻击成本、不构成安全边界，且与可访问性 / 兼容性冲突；安全由一次性 ticket、短 TTL、同域
  确认与显式拒绝承担，继续在文档中如实写残余风险。
- **触发条件**：Q4 若轮询体验成为已知痛点且事件总线可复用，可单独评估 `/auth/qr/events`；Q5 若
  出现真实扫码劫持 / 截图传播 / 冒充确认事件，再评估风险提示或更严格确认。
- **状态**：正式 won't-do（已关闭）；QR 计划与 roadmap 同步。

### O-20 · AU-22 人工发布门禁（真机 / OS / LNA / SmartScreen / 微信真机）

- **决定**：AU-22 工程侧关闭，但真实设备与 OS 级证据保持**外部人工发布门禁**：移动端真机 /
  Android 机型矩阵 / Keystore 重启恢复、小程序 iOS / Android 真机与低版本基础库 / 相机相册 /
  微信原生扫码 UI、桌面 OS 深链唤醒 / 原生确认框 / 窗口焦点 / 托盘 / Chromium LNA 权限弹窗 /
  SmartScreen、真实更新链首 tag、桌面 NSIS 安装与真实后端手工闭环均需人工按清单执行并留证。
- **已执行的诚实记录**：2026-12-17 已在隔离环境实际完成 Web（Playwright Chrome）、桌面最新 NSIS 0.2.8
  安装到 `D:\walnut-verify\installed-final`（实际 loopback `47822`，诊断页 / MFA / Policy Center / 备用码 / 登出）
  与小程序 DevTools automator（真后端 e2e 1/1、9 截图）最终闭环；证据在 gitignored
  `verification-artifacts/2026-12-17-auth-closure/`，见 [三端手册](../monorepo/three-end-closed-loop-verification.md) §8。
  这些**不等于**真机 / LNA 弹窗 / SmartScreen / 微信真机验收。
- **状态**：工程已关闭；人工门禁待发布前执行（清单：移动端真机验收清单、三端闭环手册、桌面
  端壳计划 §5.1）。

### O-21 · AU-30 观察与指标：工程交付 + 30 天墙钟观察外部化

- **决定**：工程侧交付活跃会话 scrape 时 PG 聚合（`walnut_auth_sessions_active`，
  `max by (job)` 聚合防翻倍）、只读观察 CLI `auth:observation:report`（不写库 / 不改 mode /
  不自动晋升）、`deploy/monitoring/` Prometheus 抓取 / 告警规则 / Grafana 看板 JSON、只读
  `PolicyCenterObservationService` / `evaluateObservationWindow` 与 simulate observation 输入。
- **外部化**：生产 Prometheus 实际抓取 / 告警接线、30 天墙钟观察、周报、阈值触发与显式晋升
  仍属发布运维 / 值班门禁；不自动晋升 enforce，晋升必须显式 mode 变更（reason +
  expectedVersion + 审计 / revision）。
- **状态**：工程已关闭（AU-30）；外部 30 天观察未执行。

### O-22 · AU-11 遗留处置与测试语义（AU-23 / R1 / R2 / N12 / W / TS）

- **决定**：AU-11 逐项处置完毕（全量表见台账 §2）：能实现的安全 / 正确性项全部实现；已被后续
  架构 / 决策取代的标「已取代」；低 ROI、无真实风险或依赖已取消生态的正式 won't-do（如 W-05 /
  W-07 / R1-2A / R1-3C-6/7 / R2-15 / R2-17 / Q4/Q5）并写明理由 / 触发条件。测试语义：测试标题
  以行为命名、不带批次编号（106 个重命名 + `auth-test-naming.drift.spec.ts`，在途 allowlist
  只减不增）；`test:security` 收口时 39 specs / 321 tests（复审修复后 **92 specs / 805 tests**，见 O-27）；TS-02/05..07 原始来源不可追溯，按仅观察项登记并在
  测试扩面 / 门禁 / 命名收口后关闭，不作为开放工程缺陷。
- **状态**：已关闭；台账 §2 为最终处置索引。

### O-23 · fresh-seed Policy Center 默认值 / failClosed、Catalog 修复与验证发现

- **决定**：
  1. **fresh-seed 语义对齐**：迁移后空库无 `sys_policy_value` / 迁移 `app_setting` 行时，
     `APP:SETTING` 投影必须包含全部 16 个迁移键的 descriptor 默认值（与迁移前 seed 语义一致），
     修复登录页通道全关 / `JSON.parse(undefined)`；读失败或非法存储值仍投影 `failClosedValue`
     （如通道全关）；旧 `app_setting` 迁移键行不再参与投影。补 `policy-center-fresh-defaults`
     回归与 `setting.repo.service.spec.ts`。
  2. **Catalog 筛选陈旧**：Policy Center Catalog 分组表格抽为 `PolicyCatalogGroups` 组件，把分组
     数据 / 列 / 刷新签名折叠进 `NCollapseItem :key`，数据变化时重挂载表格；补 jsdom 回归测试
     （筛选 / 重分组 / 有效值更新 / 空分组）。
  3. **三端验证环境发现（如实修正手册，不绕过安全校验）**：
     - Web Vite HTTPS `https://127.0.0.1:3110` signout 被 Origin/Referer 守卫 40000（默认白名单
       端口 3100/3000/8886/4173 且代理协议 http/https 不一致）→ 手工环境需
       `APP_CORS_ALLOW_ORIGINS=https://127.0.0.1:3110`（或对齐代理头）；生产同域 / 桌面 loopback
       不受影响；
     - 小程序真实后端 e2e 需 `NODE_ENV=development`（否则 DevTools UA 被 `isbot` 判 bot → 40608）
       且需在隔离库写 Policy Center 测试夹具（`app.auth.qrcode=1`、`app.auth.email.newUserSignup=1`）
       以满足既有 spec 的 QR / 注册断言；
     - 桌面 loopback 反代 `/api/health/ready` 会落到 `/w/v1/health/ready`（40400），健康探针在根
       `/health/ready`，手册区分根探针与 loopback `/api` 反代探针；
     - Browser Use IAB UA 含 Electron 会被安全守卫判 `browser=Electron` 40602；手工 Web 闭环
       改用 Playwright + 真实 Chrome 158 / Chrome UA（不改安全策略 / 白名单）。
- **状态**：已实现 / 已修正（2026-12-17 收口，已本地提交 26 commits，未 push）；三端手册已更新，证据路径见手册「本轮验证记录」。

### O-24 · AU-25 新库首次启动日志与缓存告警收敛

- **决定**：启动诊断在 bootstrap 预热完成后执行；冷缓存 / 未预热导致的缺失只记跳过 / 受控默认，
  不再产生 `[AppSettings] cache value missing` / `"undefined" is not valid JSON` 告警或错误；
  畸形存储值仍 warn（不掩盖真实配置损坏）。fresh seed 默认值投影与 failClosed 语义保持。
- **理由**：新库首启告警是误报噪声且曾与 fresh seed 投影缺陷叠加导致通道空白；收敛后可区分
  「未预热」与「真实损坏」。
- **状态**：已实现（AU-25 关闭）；证据 `fresh-startup-logs.server-e2e.spec.ts`、
  `fresh-startup-preheat.api-spec.ts`。

### O-25 · 残余硬化与测试语义（R2-6..12 / 会话维护 / 日志 / AU-23）

- **决定**：
  - 客户端策略残余 R2-6..12 按长期正确语义修复：realm 级失效载荷、最后启用端覆盖缺行 / 载体上限、
    `realm-floor` 来源、读腿拆两次失败语义、`ClientTypeList` 顺序、读端点 admin realm actor 纵深、
    测试补齐；
  - legacy `session_id=NULL` 行不可按 sid 寻址：空 / 任意 sid 返回受控 40401 且不撤任何行（不退化
    为按设备误踢）；`revoke-all keepCurrent` / 按 clientType 精确清等降级语义保留并测；
  - 会话维护契约：`ClientTypeList` 生成 SQL、管理通道 RLS preflight（BYPASSRLS / SUPERUSER）、
    Redis 删除有限重试 + 幂等重跑、继承运行时 SSL / statement_timeout / 超时；
  - 启动 `console.log/warn` 改 Nest Logger（统一 Winston 管道与可 grep 的 `[AuthConfig]` /
    `[AuthKeys]` / `[Instance]` / `[Metrics]`）；异常指标 `path` 归一为路由模板 / `:id` 降基数；
  - 测试命名 drift 守卫 + 106 个标题重命名；`test:security` 收口时 39 specs / 321 tests（复审修复后扩面至 **92 specs / 805 tests**，见 O-27）；TS 观察项关闭。
- **状态**：已实现（2026-12-17 收口，已本地提交 26 commits，未 push）；台账 §2 对应项已关闭。

### O-26 · 最终验证口径、证据与文档收口

- **决定**：文档、决策与验证记录严格区分「已执行证据」与「外部发布门禁」：
  - **最终自动化验证已执行（2026-12-17；复审修复后当前树快照）**：服务端 unit / architecture
    **348 文件通过 / 1 skipped、3477 tests passed / 1 skipped**；contract 153；admin **42 文件 / 376**；
    miniapp **54 / 542** + runtime **7 / 25**；mobile **28 / 237**；desktop **15 / 209** + `test:loopback` **9**；
    tooling scripts **1259 passed / 4 skipped**、release 249；真实 PG/Redis **`test:security` 92 files /
    805 tests passed**、定向 `app-settings-merge` / `redis-lifecycle` / `policy-center.pg` 3 files / 7 tests、
    变更规格 `policy-center-app-setting` / `external-oauth` / `guard-matrix` 3 files / 73 tests、server-e2e
    default/new 9 passed / 4 skipped 与 66 passed / 36 skipped、迁移 179362 / 179363 / 179364 测试通过；
    根 types 25/25、root test 30/30、lint 25/25 0 errors；format / boundaries / madge / syncpack / lockfile /
    workflows / secrets / seed / docs 门禁全绿；OpenAPI（328 schemas，sha256 `4ef923f6…` 未变）/ api-types
    schema（`d779393a…` 未变）/ auth manifest（`handlers=258` / `controllers=58` / `missing=0` /
    `allZero=true` / `sourceDigest=sha256:76c50924…`）双跑一致；全部隔离库 DB0 unchanged、无 FLUSH。
    > 修复前基线（server 339 / 3340、admin 328、miniapp 530、desktop 198 + loopback 4、mobile 207、
    > `test:security` 39 / 321、manifest `7502bab5…`）仅作历史对比。
  - **三端最终闭环已执行（2026-12-17；修复波次前手工基线）**：证据在 gitignored
    `verification-artifacts/2026-12-17-auth-closure/`（`web/` 28 截图、`desktop/` 12 截图、
    `miniapp/` 9 截图、`round1/20261216-evidence/` 历史证据、`.local/` 已清理为隔离库 seeding 日志、
    README 索引）；逐项对账见三端手册 §8，不在文档站嵌真实截图 / 原始日志，不提交证据目录。
    Web fresh DB 完成登录 / CAP / OPAQUE / MFA / Policy Center 筛选修复（1/1、reset 43）/
    Modes / Exceptions / Simulate / 备用码重生成（no-store、10 码、遮罩、旧码语义 10/10）/ age
    23→31→23 / signout 20000 与撤销；Desktop 最新 NSIS 0.2.8 安装到 `D:\walnut-verify\installed-final`
    （loopback 47822、诊断页、登录 / MFA / Policy Center 1/1 / 备用码 UI / signout）；Miniapp
    隔离夹具（`qrcode=1` + `newUserSignup=1`，仅测试数据）+ 最新构建主包 1.67 MB + 真后端 e2e 1/1
    （41.46s、0 console errors）+ 9 截图；MFA trusted-switch 边界如实记录（无已绑定 TOTP，单测覆盖，
    未伪造）。修复后未重拍手工三端，改以完整自动化门禁 + desktop loopback Playwright 复核。
  - **外部发布门禁未执行**：真机 / OS 深链 / LNA 弹窗 / SmartScreen / 微信真机、多副本部署与 staging
    演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push（本地 commit 已完成 26 个，未 push；
    复审修复波次在本地工作区、未提交）；不得以自动化结果冒充。
- **状态**：已完成（2026-12-17）；文档、台账、三端手册与证据索引同步，生成物已随 26 个本地提交提交（未 push）；复审修复波次已完成并于当前树通过全量自动化门禁，见 O-27。

### O-27 · 独立多轮复审发现与修复波次（2026-12-17）

- **背景**：2026-12-17 独立多轮复审（Round 1 五路并行 reviewer + 独立对抗探针；Round 2 复审 / 对抗复跑）
  在收口实现上发现 P1 / P2 问题（无 P0）及残余问题；全部在本地修复波次（未提交）修复，修复后完整自动化
  最终门禁全绿。逐项清单与读数的完整版见
  [最终收口计划 §7](./auth-permission-audit-final-closure-plan.md) 与
  [夜间任务留痕](./overnight-worklog.md) 2026-12-17 节。
- **决定（修复口径）**：
  - **缓存 / 投影 fail-closed**：`APP:SETTING` getters 形状校验 + failClosed 默认；投影共享 Redis 锁；
    投影失败本地 fail-closed overlay + 广播 + 有界重试；Lua merge 保留 TTL；`FunctionalGuard` 校验迁移
    安全键完整 auth 对象 schema，部分对象（如 `{"authEnable":1}`）→ 50301；fresh-seed 默认值仍来自
    Policy Center 投影。
  - **Policy Center**：mode 读失败 → `readFailed` / preview 基线；部分对象调参默认补齐、安全门控缺失
    failClosed；simulate 非数组 / 嵌套非法输入 → 40099；179363 回填非法旧值持久化 `failClosedValue`、
    合法迁移、已有行优先、幂等、DOWN no-op；WeChat capability fallback `newUserSignup=0`。
  - **身份 / 登出**：identity check / send-code 复用 OTP `sendEnable` / 滥用 / 日预算 / visitor / 限流；
    `/check` 统一接受（无存在性 oracle、被抑制目标不发码、中性文案 + 计时缓解）；keep-one advisory lock
    覆盖 update / status / unbind / unbindOAuth；`gender: null` 受控 40000；signout 原生 CAP / Origin 需
    核实 RT 行 + 设备 + 非 cookie 通道，伪造 `x-client-type` 被拒。
  - **TOTP / 备用码**：bind 时间步 claim 防重放；备用码不授予 trusted device（`MfaVerified` WebAuthn
    恢复 trusted / 备用码清除禁用）；bind 按 user/device 串行 + 迁移 179364 去重 / 部分唯一索引；并发
    不同 ticket 单胜者；备用码重生成 no-store / 审计 / 旧码失效。
  - **基础设施**：Redis 有界 connect / quit / destroy；事件总线 stop/start 竞态守卫与重连 handler 保留；
    运行期 tunable 热更新重应用；CAP file 共享卷不保证多副本安全 / TTL 校验 / Redis 超时语义；
    OPAQUE `takeStrict` Redis 错误 → 50002；IP 黑名单锁 / RMW / 去重 / 缓存；会话维护迁移 179362
    pending 标记 + 游标收敛（>1000 行）；worker 心跳指标 + 逐 series Missing/Stale 告警；Prometheus
    cleanup 标签 `cleanup_job`；nginx `/w/v1` SSE；角色 memo bypass / 失效；after-commit 嵌套组合；
    监控表达式测试。
  - **客户端**：admin socket `auth` payload + 服务端 `handshake.auth` 回落 / 安全校验；`MfaVerified`
    trusted 恢复 / 备用码清理；desktop 剪贴板仅真实 loopback origin（回退 / dev 拒绝）、deep-link bridge、
    诊断本地化、确定性探测 / 配置隔离；miniapp Wot event normalizer（MFA / password / profile / login）、
    setup-required 会话撤销 / 清态 / 停留登录、profile 加载失败 / dirty / reload 守卫、legal
    `requiresAuth:false` 守卫、keepalive 注释如实；mobile MFA 5 路径 `x-refresh-token` 头、40102
    MFA→登录转换、secure storage flush await + 持久化验证、新增 `/profile` 路由 / 视图 / API + 测试；
    admin identity-check 中性文案。
  - **测试门禁**：`test:security` 扩面 39 → **92 specs / 805 tests**；`auth-security-suite.drift.spec.ts`
    覆盖 integration specs；命名守卫修复 roots / `int-spec` 且 allowlist 归零；多实例测试 scoped Redis
    client kill + 非 DB0 fail-fast；新增迁移 179362 SessionMaintenanceRetry / 179363 PolicyCenterBackfill /
    179364 TotpBindUnique 及测试。
- **验证（当前树最终快照）**：见 O-26；三端手工证据为修复波次前基线，修复后以完整自动化门禁 +
  desktop loopback Playwright 复核；外部发布门禁仍未执行。
- **状态**：修复波次已完成于本地工作区（未提交，未 push）；全量自动化最终门禁通过。

## 相关文档

- [Auth 权限模块审计遗留台账](./auth-module-audit-2026-12-15-ledger.md)
- [Auth 权限模块最终收口计划](./auth-permission-audit-final-closure-plan.md)
- [Auth 权限模块全量审计实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)
- [Auth realm 隔离与能力矩阵统一设计](./auth-realm-capability-unification-plan.md)
- [小程序 WXWebAssembly spike](./miniapp-wxwebassembly-cap-opaque-spike.md)
- [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)
- [Auth 多实例就绪评估清单](./auth-multi-instance-readiness.md)
- [Auth 策略引擎与策略中心调研评估（2026-12-16）](../industry-research/auth-policy-engine-research-2026-12-16.md)
- [客户端「记住我」与口令留存行业调研评估（2026-12-16）](../industry-research/auth-remember-me-credential-storage-research-2026-12-16.md)
- [Auth 收口决策调研（2026-12-17）](../industry-research/auth-closure-decisions-research-2026-12-17.md)
- [夜间任务留痕](./overnight-worklog.md)
