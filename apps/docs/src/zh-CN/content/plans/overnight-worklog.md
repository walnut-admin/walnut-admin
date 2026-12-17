# 夜间任务留痕（Overnight Worklog）

> **定位**：所有夜间全自主任务的**实时留痕真源（append-only）**。记录「做了什么、谁做的、到哪一步、留了什么」；技术细节仍以各任务自己的决策文档 / ADR / 计划篇为准，本文件不复述。
> **维护方式**：主对话只做调度与核验，每完成一个阶段即追加一行状态与 commit；不删除历史，纠错用「更正」行。
> **读者**：次日早晨的所有者；后续夜间任务开工前先读上一夜的「遗留登记」。
> **约定**：
>
> - 每夜一个 `## YYYY-MM-DD · 主题` 节，含「范围 → 阶段表 → 时间线 → 决策 → 遗留登记 → 门禁」。
> - 状态取值：`待开始` / `进行中` / `已完成` / `阻塞（需拍板）` / `已回滚`。
> - 遗留必须进表：`级别（P0/P1/P2）| ROI（高/中/低）| 处理（本轮做 / 下轮 / 登记不实施）| 原因与触发条件`。
> - 新增 `TODO` / `FIXME` 必须带遗留 ID 或 issue 指针，否则 review 打回。
> - 不写会腐烂的计数（包数 / 文件数 / 用例数只在当次门禁记录里出现）。
>
> **更正（2026-12-17 收口后）**：2026-12-12 / 2026-12-15 / 2026-12-16 各历史节中的「未提交 / 工作区 / 未 commit / 待新增」为当时过程快照；
> 2026-12-17 收口后实现、测试、文档与生成物已本地提交 26 个 commit（`eb8ee611..b34d55f5`，未 push，收口时树干净），
> 验证证据目录仍为 gitignored 本地保留；**2026-12-17 独立多轮复审与修复波次已在本地工作区完成（未提交，未 push）**，见本页 2026-12-17 节「复审发现与修复记录」。

## 2026-12-10 · 后端认证/权限内核改造（P0 → P1 → P2）+ 小程序 wave 复审

### 范围与前置

- 输入文档：[Sa-Token 调研](../industry-research/sa-token-auth-system-research.md)、[多端认证与权限升级计划](../plans/auth-multi-client-upgrade-plan.md)、[AUTHZ 专项审查](../review/backend/auth-permission-audit.md)。
- 基线：`caebd13c`（小程序 wave 已提交；工作区干净）。
- 口径：不引入 Sa-Token / Casbin / 外部 IdP；借概念自研 NestJS 内核；D1-D6 按计划推荐默认值拍板（用户已授权）。

### 阶段表

| 阶段 | 内容                                                                                      | 执行          | 状态                 | commit                  |
| ---- | ----------------------------------------------------------------------------------------- | ------------- | -------------------- | ----------------------- |
| A    | 小程序 wave 复审（6 个提交）+ 文档同步                                                    | Agent（并行） | 已完成               | `807426d8`              |
| B    | 后端 P0 安全止血：MFA / authzVersion / 覆盖门禁 / RT-session / 角色 live / OTP / 提权     | Agent（串行） | 已完成               | `2c7c649c`..`3f0275ac`  |
| C    | **测试基础设施**：测试库/测试 Redis 启动与每轮初始化、仿生产账号矩阵、测试夹具文档        | Agent（并行） | 已完成               | `96224f8f`              |
| D    | 后端 P1 多端内核：realm / clientType / client policy / RT 通道 / 会话管理 / 绝对 TTL      | Agent（并行） | 已完成               | `d38cb5e4`              |
| E    | 后端 P2 授权抽象：Provider / Matcher / 缓存分层 / 数据权限收口 / 审计                     | 下夜登记      | 待开始               | —                       |
| F    | **权限全接口测试闭环**：登录/刷新/会话/角色/菜单/用户/MFA/OTP/签名/敏感操作等全部权限端点 | 基建已就绪    | 部分完成（矩阵下夜） | `96224f8f`              |
| G    | **文档站权限大章节**：子模块清单、每模块 Mermaid 流程图、闭环文档补全                     | Agent（并行） | 已完成               | `f9578756` + `8e8b8a1f` |
| H    | 多轮并行复审（安全 / 架构 / 回归 / 测试 / 文档）→ 修复 → 再复审                           | Agent × 多轮  | 已完成               | `5a826f8f` 等           |
| I    | 全量门禁（prepush）+ 早晨汇总                                                             | 主对话        | 已完成               | `f3de6618` 后工作区     |

### 时间线

| 时间  | 事件                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------- |
| 21:5x | 夜间任务启动；A、B 两线并行派出                                                                                     |
| 22:0x | 用户追加：严格多轮 review、交付物规范、遗留登记、夜间留痕                                                           |
| 22:1x | 用户追加：权限测试基础设施专项 + 文档站权限大章节/流程图                                                            |
| 22:4x | 阶段 A 完成：keep-alive 跨账号泄漏等修复，`807426d8`；miniapp 76 单测 / 9 runtime / 9 e2e / build+size 1482.7 KB 绿 |
| 23:0x | 阶段 B 首版完成：单测 1217 / build / lint / types 绿；主对话全量 integration 发现 33 失败（旧 spec 假设）           |
| 23:4x | 安全复审发现 2 个真 P0：MFA 自助绑定绕过、safe-role UUID 大小写绕过；已回派修复                                     |
| 00:1x | 架构复审追加：refresh 竞态、live 快照 av、e2e/生成物/覆盖盲区/developer 保护；并入同轮修复                          |
| 02:3x | 阶段 B 修复完成：单测 1225 / 构建 / lint / types / boundaries 绿；F1 隔离库跑 762 集成全绿                          |
| 03:0x | 主对话共享库独立 integration 仍被延迟 teardown 误删（76 文件失败）→ 阶段 C 优先级提升；P0 已提交                    |
| 03:1x | P0 提交：`2c7c649c` / `4481fcd3` / `1c35f38e` / `7a035fb3` / `3f0275ac`；C/D/G 三线并行启动                         |
| 04:5x | P1 完成并提交 `d38cb5e4`；测试基建 `96224f8f`；文档章节 `f9578756`；单测 1261 / 构建 / lint / types 绿              |
| 05:0x | 独立全量 integration（隔离库 + Redis 租约）启动；契约/密钥/边界门禁复跑全绿；第二轮复审 + 文档对账并行              |
| 05:5x | 第二轮复审：1 新 P0（TOTP status 旁路）+ 登录 av 竞态 P0 + 多项 P1；修复提交 `c77b8223`..`8e8b8a1f`                 |
| 06:0x | 独立全量 integration 复跑：**773 passed / 1 skipped**，隔离库/Redis/DB0 清理证据通过；prepush 启动；第三轮核验中    |
| 06:1x | 第三轮：安全无新 P0；架构确认 RT 跨端 P0 + policy 地板/admin 终态 P1；修复提交 `5a826f8f`..`f3de6618`               |
| 06:2x | 最终修复：N1/N2/N3 + policy 地板只作用于未配置端 + 40121/40122 服务端登出；unit 1285；最终集成/ prepush 进行中      |
| —     | 各阶段完成后在此追加（含耗时、门禁结果、异常）                                                                      |

### 测试与文档专项要求（2026-12-10 追加）

**测试基础设施（阶段 C / F）**

1. 测试库与测试 Redis 独立：不碰 dev/prod 库；Redis 用独立 DB index 或独立实例，键前缀可辨识。
2. 每轮测试前初始化：drop/create/migration（含可逆校验）+ seed；Redis 清理本套件键，避免跨 spec 污染。
3. **仿生产账号矩阵**（用户口径「仿照代付环境」）：root / developer / 受限委派管理员 / 普通管理员 / visitor-only / visitor+业务角色（COMBINE）/ 多角色顺序 / 禁用用户 / MFA 用户 / 锁定用户；固定 UUID 或可预测 id，测试可重复。
4. 所有权限相关端点做 API 级闭环（真实 HTTP 栈 + 真实 DB/Redis）：成功、拒绝（401/403/40105）、撤销即时性、跨端 token 混用拒绝、MFA 第二因子、OTP 一次性、签名/CAP/设备链。
5. 测试代码规范：按验收判据命名、单用例单断言目标、helper 复用、禁止 sleep 式等待；测试夹具文档写清怎么起环境、怎么造账号、怎么清理。

**文档站（阶段 G）**

1. 权限作为**独立一级章节**（不是 backend/modules 下的散页）：先盘点子模块（auth / session / refresh / mfa / otp / opaque / sign / device / role / menu / identity / data-scope / guards / sensitive / audit 等，以代码为准），再给每个子模块一页。
2. 已有闭环文档保留并挂到新章节；缺流程图的补 **Mermaid 流程图**（登录、刷新、撤销、MFA、数据权限判定、Guard 链）。
3. 每页统一结构：职责 → 关键表/缓存键 → 接口清单 → 流程图 → 失败模式 → 测试覆盖 → 关联 ADR/计划。
4. 文档门禁：`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `lint:emoji` + VitePress 渲染。

### 决策记录

1. **借概念不借框架**：不引入 Sa-Token 依赖、不新增全局 `APP_GUARD`；realm/clientType/authzVersion 校验进现有 JwtAccessGuard/Strategy。
2. **D1**：单 `sys_user` + `realm` 列（admin/app），角色/菜单加 realm，现有行回填 admin。
3. **D2**：非浏览器端 RT 走 body/header + 端侧安全存储；小程序登录走微信一键 + 手机号 + OTP。
4. **D3**：clientType = `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`。
5. **D4**：P0 覆盖门禁 + live membership；P2 再抽 AuthorizationProvider + 通配符；独立权限表按默认**不建**（除非 P2 证据要求）。
6. **D5**：会话绝对上限 admin 7 天 / app 30 天，按 client policy 可配。
7. **D6**：不引入策略引擎 / IdP，保留触发条件。

### 遗留登记

| ID   | 来源        | 级别 | ROI | 处理            | 说明                                                                                                                                                     |
| ---- | ----------- | ---- | --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W-01 | 小程序复审  | P2   | 中  | 下轮（M4/R2）   | 隐藏 tab 仍可被 `switchTab`/深链打开；`requiresAuth`/`permission` 只是 registry 元数据，需页面级 allowlist 或守卫收口                                    |
| W-02 | 小程序复审  | P2   | 中  | 登记（依赖 M4） | R1 仍用 fixture 导航、OPAQUE 登录不可用；真实 `/auth/permissions` 需登录路线落地                                                                         |
| W-03 | 小程序复审  | P3   | 中  | 下轮            | `test:weapp` 走 production 占位域名，仅验证首页错误态；需 dev 构建跑一次成功态                                                                           |
| W-04 | 小程序复审  | P3   | 低  | 登记            | `useKeepAliveData.invalidate()` 不取消在途 fetch，迟到写入可能重填缓存（当前无调用方）                                                                   |
| W-05 | 小程序复审  | P3   | 低  | 登记            | `isAuthFailureForCurrentSession` 在「当前无 AT」时仍触发一次刷新（无功能危害）                                                                           |
| W-06 | 小程序复审  | P3   | 低  | 登记            | `TAB_FALLBACK` 极端误配下 `indexRoute` 可能指向默认回落的隐藏 tab                                                                                        |
| W-07 | 小程序复审  | P3   | 低  | 下轮            | i18n 远端形状校验缺独立集成测试（共享谓词已有单测）                                                                                                      |
| W-10 | P0 架构偏差 | P1   | 中  | 下轮（P1-5）    | `AUTH:MFA:VERIFIED` 仍按 user+device 分键，未加 sid；WS/SSE 已建立连接不随版本撤销主动断开（只拦新握手）                                                 |
| W-11 | P0 偏差     | P2   | 低  | 登记            | 小程序未识别 40120（登录/刷新链 P1-4 前不可达）；`trusted` refresh 未透传 `em`；TOTP 时间窗内 code 重放未做 last-used-step                               |
| W-12 | P0 偏差     | P2   | 中  | 下轮            | 集成测试延迟 teardown 误删共享库（阶段 C 修复）；豁免表 codeowner/快照约束、glob 转义、批量 bump 逐用户容错                                              |
| W-13 | P1 偏差     | P1   | 高  | 下夜            | 全局 Guard 未按 clientType 读取 Device/Sign/CAP/MFA 档位（P1-7 部分）；socket 长连接不随会话撤销断开                                                     |
| W-14 | P1 偏差     | P2   | 中  | 下夜            | P1-8 微信/手机号登录、app realm 默认角色/权限集；P1-9 OPAQUE/OTP 收口；P1-10 Google FedCM                                                                |
| W-15 | P1 偏差     | P2   | 中  | 下夜            | 角色/用户 DTO 未回显 realm；`sys_log_operate` 无 clientType/realm；DataScope 未按 realm 分支；MFA 轮换入口未接 header RT                                 |
| W-16 | 测试基建    | P2   | 中  | 下夜            | 旧版 run 无 Redis 租约的升级窗口；risk/murlock/Bull 依赖独占逻辑库；murlock releaseTime 200ms 时序风险（既有）                                           |
| W-17 | 计划批次    | P2   | 高  | 下夜            | P2 授权抽象整批（Provider/Matcher/缓存分层/数据权限收口/审计）未开始；F 全端点矩阵仅部分覆盖                                                             |
| W-18 | 第二轮复审  | P2   | 中  | 下夜            | DTO 可选性 `?` 与 AGENTS 字数预算（100%）；safe-role 合法编辑策略（当前任何含 safe role 的 update 都 40000）；TOTP/WebAuthn 轮换端点缺独立 HTTP 因子用例 |
| W-19 | 第二轮复审  | P2   | 中  | 下夜            | legacy 会话行 `session_id=NULL` 无法按 sid 精确踢（只能按设备）；旧版 run 与新版并发的极端窗口；`applyNewLoginPolicy` 主要路径已补测                     |
| W-20 | 第三轮复审  | P2   | 中  | 下夜            | MFA verify 端点 `resolveClientContext` 仍在轮换/回种 cookie 之后（非法 header 会写坏 cookie）；reuse 检测在 MFA 端点不触发撤销                           |
| W-21 | 第三轮复审  | P2   | 低  | 登记            | native-mfa 用例是 admin-web 会话声明 miniapp（观察模式），未证明真实 miniapp RT 行/会话；待 P1-8 真实原生登录补                                          |
| W-22 | 第三轮复审  | P2   | 低  | 登记            | 迁移 DOWN 不删 Redis 会话键、滚动升级旧 pod 仍按设备维度；legacy keepCurrent 边界；`token.ts` 注释仍写 40101                                             |
| —    | —           | —    | —   | —               | 后端 P1/P2 完成后继续回填                                                                                                                                |

### 门禁记录

- 基线（2026-12-10 小程序 wave）：miniapp 70 unit / 9 runtime / 9 e2e；utils 68；motion 3；mobile-app 17；size 1481.1 KB；`prepush` 38/39 通过（1 段 oasdiff 本机跳过）。
- 阶段 A（`807426d8`）：miniapp lint / types / 76 单测 / 9 runtime / 9 automator / build / size 1482.7 KB 全绿；docs-refs 绿；utils 68 / motion 3 / mobile-app 17 绿（复审 Agent 记录）。
- 阶段 B（`2c7c649c`..`3f0275ac`）：server 单测 156 文件 / 1225 用例、build、lint（0 error）、types、admin lint/types、e2e types、boundaries、format、contract:permissions/i18n、openapi 生成物恢复一致；集成测试在**隔离库** 77 文件 / 762 通过 / 1 跳过；共享库独立复跑被延迟 teardown 干扰（76 文件失败），交阶段 C 修基建后重跑。
- 阶段 C/D/G（`96224f8f` / `d38cb5e4` / `f9578756`）：unit 161 文件 / 1261 用例、build/lint/types、contract/openapi、docs 门禁绿；隔离库 integration 79 文件 / 770 通过 / 1 跳过（主对话独立复跑 506s，teardown 只 drop 本轮库、Redis 残留 0、dev DB0 键数不变）。
- 第二轮修复（`c77b8223`..`8e8b8a1f`）：unit 163 文件 / 1283 用例、隔离库 integration 79 文件 / 773 通过 / 1 跳过（主对话独立复跑 488s）；format/docs-refs/doc-ts/doc-budget/emoji/contract-routes 绿；prepush 首跑 37/39（format=worklog、test=e2e 前缀），均已修复。
- 第三轮修复（`5a826f8f`..`f3de6618`）：unit 163 文件 / 1285 用例、隔离库 integration 79 文件 / **776 通过 / 1 跳过**（主对话独立复跑 425s，teardown/Redis/DB0 证据通过）；build/lint/types/客户端/文档门禁绿；最终 prepush 见下。
- 最终 prepush（`7e0e48ba` 后工作区）：**39 段 38 通过 / 1 跳过（contract-diff 本机缺基线，CI 权威）/ exit 0，总 84.2s**。
- 本夜各阶段门禁完成后在此追加。

## 2026-12-11 · 后端多端架构收口与独立审计闭环

### 范围与前置

- 承接 2026-12-10 的 P0/P1 内核，继续完成 P2 授权抽象、P1-7 安全档位、P1-9/P1-10 认证收口、测试基建、Auth 文档、类型与注释规范；另一对话的独立审计（基线 `c5763841`）归档后逐条修复。
- 审计快照：[认证与权限复审（2026-12-11）](../review/backend/auth-audit-2026-12-11.md)；正文保持基线结论，后续以本节为准。

### 阶段表

| 阶段 | 内容                                                           | 状态   | 主要提交                             |
| ---- | -------------------------------------------------------------- | ------ | ------------------------------------ |
| A    | P2 授权抽象 + P1-7 安全档位 + 缓存收口                         | 已完成 | `cfdad162`                           |
| B    | P1-9 再认证/忘记密码 + P1-10 Google FedCM + MFA 入口 + WS 撤销 | 已完成 | `69fc6c89`                           |
| C    | admin 忘记密码/改密 UI + hookTimeout + 文档                    | 已完成 | `ed77f74d` / `8adaccff` / `8324a6bd` |
| D    | 数据库去重（policy.realm/索引/CHECK/RT claims）                | 已完成 | `cf181c0f`                           |
| E    | visitor 只读语义 + MFA/visitor effective                       | 已完成 | `a19d37a6` / `b79dbe09`              |
| F    | 类型加固（roleMode/realm/clientType）                          | 已完成 | `e3d8164f`                           |
| G    | Auth 手册横向梳理（10 页 + 14 Mermaid）                        | 已完成 | `c3fe5709`                           |
| H    | 注释 Lint 规则 + 全仓清理（3474 条）                           | 已完成 | `ebace9c3`..`c5763841`               |
| I    | 独立审计 P0/P1 修复（默认配置/RT/高角色/缓存/真实端）          | 已完成 | `aa9f8c67`..`05026927`               |
| J    | 全量门禁 + prepush                                             | 已完成 | —                                    |

### 决策记录

1. **visitor 产品语义**：全页面可见 + 只读后缀白名单（list/read/tree/detail/export/download + ALI STS），绝不写；visitor-only / +业务角色 COMBINE / SWITCH current=visitor / SWITCH 业务角色四种组合分别生效；MFA 豁免只在 effective 集合恰好只有 visitor 时。
2. **roleNames/currentRoleName 保持 string**：`sys_role.role_name` 允许自定义角色，原 `RoleType[]` 与库表不符；内置角色比较用 `Role` 常量。`realm/roleMode/clientType` 已收窄为联合类型。
3. **缓存真源**：用户级只有 `AUTH:USER:AUTHZ:<userId>:<av>` + `AUTH:USER:AUTHZ_GEN` 世代；角色/realm 维度是派生；`AUTH:USER:LIVE`/`AUTH:PERMISSIONS` 仅历史。
4. **去重**：`auth_client_policy` 唯一键 `client_type`（realm 由映射派生）；删 3 个无用索引；补 7 个 CHECK；RT JWT 只签 `jti/sid`。
5. **注释规范**：禁 P/AUTHZ/批次/日期等临时信息；模块≤10、函数≤6、局部≤3；规则已切 error，全仓 0 违规。
6. **审计修复口径**：默认注册关闭、defaultRole 双层 safe-role、RT jti 按 RT 行 ct 判定、登录不复用旧 jti、心跳校验会话、高角色目标仅 root、缓存 after-commit+世代、浏览器只认签名 device cookie、SameSite=Lax+Origin、OAuth 端白名单。

### 遗留登记

| ID   | 来源 | 级别 | ROI | 处理 | 说明                                                                                                   |
| ---- | ---- | ---- | --- | ---- | ------------------------------------------------------------------------------------------------------ |
| W-23 | 审计 | P1   | 高  | 下批 | 真实 miniapp/mobile 登录（P1-8）、小程序安全存储、AT 不再放 localStorage；当前服务端通道就绪、端侧未接 |
| W-24 | 审计 | P1   | 中  | 下批 | JWT key ring/kid 轮换；refresh 已钉 HS256，kid 未做                                                    |
| W-25 | 审计 | P1   | 中  | 下批 | CSRF double-submit token/AT 内存化；当前 SameSite=Lax + Origin/Referer 已做                            |
| W-26 | 审计 | P2   | 中  | 下批 | `auth_client_policy` 无 CRUD API/UI；env 兜底在种子行存在时失效；desktop 默认策略与种子一致性          |
| W-27 | 审计 | P2   | 中  | 下批 | reuse detection 跨端撤销仍按整设备；会话列表含过期行；legacy `session_id=NULL` 不可按 sid 踢           |
| W-28 | 审计 | P2   | 中  | 下批 | `user_oauth` 空壳/死路由、security-tab2、linkType、trust 30 天、TOTP unbind TODO                       |
| W-29 | 审计 | P2   | 低  | 下批 | OpenAPI 不表达权限/角色/Device/Sign/CAP；`sid`/`currentRole` 契约收紧；export/seed 丢 realm            |
| W-30 | 自查 | P2   | 低  | 下批 | 测试用例名称字符串仍含批次编号（非注释，规则不覆盖）；F 矩阵未穷尽 134 handler                         |
| W-31 | 自查 | P2   | 低  | 下批 | 多实例 socket 事件仅进程内；SSE 撤销映射、murlock 200ms 时序、policy 60s 缓存跨实例                    |

### 门禁记录

- 类型加固/注释清理后：server unit **187 文件 / 1532 用例**；全仓 lint 25/25、`walnut-comment` 0；format/docs/boundaries/openapi 绿。
- 审计修复后：server unit **187 文件 / 1532+**；隔离库 integration **91 文件 / 865 通过 / 1 跳过**（686s；只 drop 本轮库、Redis 残留 0、dev DB0 2942→2942）。
- 最终 prepush（`05026927` 后）：**39 段 38 通过 / 1 跳过（contract-diff 本机缺基线，CI 权威）/ exit 0，161.1s**。
- 注释清理：三路 691 + 1341 + 1442 → 0；额外 28 文件；AST/字符串/YAML 对比零代码差异。

## 2026-12-11 · Auth R1 生产化收口（批次 1：可切强制 + 存量清理 + 观测基线）

### 范围与前置

- 输入：[Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md) 批次 1；基线为 `fcbf6e3b` 之后的脏工作区（其它 Agent 在改设备信任期 / 微信通道 / JWT·refresh·session 收口）。
- 本批只做「开关可校验 + 启动可见 + 存量会话 dry-run/apply + 40120-40124 指标基线」；不碰 `refresh/**`、`mfa/**`、`password/**`、`session/**`、`jwt/access-payload.validator.ts`。
- 不 commit / 不 push（实施 Agent 无提交权限）。

### 阶段表

| 阶段 | 内容                                      | 执行  | 状态   | commit |
| ---- | ----------------------------------------- | ----- | ------ | ------ |
| 1    | 开关解析 / 启动校验 / `[AuthConfig]` 摘要 | Agent | 已完成 | 未提交 |
| 2    | 存量会话维护服务 + CLI（默认 dry-run）    | Agent | 已完成 | 未提交 |
| 3    | 40120-40124 指标基线 + 活跃会话统计       | Agent | 已完成 | 未提交 |
| 4    | 单测 / 定向 integration / 文档留痕        | Agent | 已完成 | 未提交 |

### 时间线

| 时间  | 事件                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 23:4x | 红测落地：config/摘要/指标/维护服务/CLI 5 个 spec，26 用例失败                                                                       |
| 23:4x | 配置层实现：`auth-enforce.ts` + `auth-runtime-summary.ts` + validation/process.d.ts/main.ts；红测转绿（82 passed）                   |
| 23:5x | 维护服务/CLI/指标模块落地；单测 24 passed；drift spec 绿                                                                             |
| 23:5x | integration 首跑发现 Nest DI 解析失败（Pick 类型无运行时 token）→ 显式 `@Inject` 修复                                                |
| 23:5x | 二次 integration 发现 dry-run 恒 0：`sys_user` FORCE RLS 让 app 连接 JOIN 空集 → 维护仓库改走惰性管理通道（`DATABASE_PG_USER/PASS`） |
| 23:5x | 预集成重跑被并行 Agent 的 `wechat-auth.service.ts` 解析错误阻断（`payload` 重复声明），登记为已知阻塞                                |

### 决策记录

1. **指标落点改为全局异常过滤器**：计划建议在 `access-payload.validator` / `refresh.shared` / `shared.service` 补行，但这些文件在并行 Agent 手里；过滤器是受控拒绝的唯一出口，覆盖 40120-40124 同样完整，且不动认证内核。后续需要区分来源时再加细 event。
2. **维护服务独立成 `modules/maintenance/`**：`session/**` 是另一 Agent 的收口范围，不改其模块装配；新模块经 `auth.module.ts` 进图，不暴露 HTTP 端点。
3. **清理连接通道 = 管理角色**：`sys_user` 开了 FORCE RLS，用运行时 `walnut_app` 连接读会得到空集（dry-run 假报 0）；改为与迁移 / `db:export` / seed 同源的 `DATABASE_PG_USER/PASS`，惰性连接。
4. **D-1 未生效**：prod 未显式设置两个开关时只 warn，不启动失败（计划 §4.3 退化方案）；待运维确认后再收紧。

### 遗留登记

| ID   | 来源   | 级别 | ROI | 处理   | 说明                                                                                          |
| ---- | ------ | ---- | --- | ------ | --------------------------------------------------------------------------------------------- |
| R1-1 | 批次 1 | P2   | 中  | 已完成 | 并行 Agent 改动收敛后重跑 `auth-r1-enforce.api-spec.ts`：7/7 绿；wechat/security 阻断已消失   |
| R1-2 | 批次 1 | P3   | 中  | 登记   | 指标基线目前不区分 40121 的抛出点（AT 校验 / refresh / 登录入口）；需要时在各拒绝点加细 event |
| R1-3 | 批次 1 | P3   | 低  | 登记   | D-1（prod 未显式设置 → 启动失败）仍待产品/运维拍板                                            |

### 门禁记录

- 新增单测（config / 摘要 / 指标 / 维护服务 / CLI）：5 文件 / 84 用例 passed。
- 既有 config 回归（`process-env.drift` / `auth.config` / `validation`）：3 文件 / 40 用例 passed。
- `pnpm -C apps/server types:check`：本批文件 0 错误；剩余错误全部来自并行 Agent 的在途文件（wechat / cache / client-account）。
- integration：`auth-r1-enforce.api-spec.ts` **7/7 passed**（真实 HTTP + 临时 PG/Redis；teardown 只 drop 本轮库，Redis 残留 0）。
- CLI：`--dry-run --json` 输出 `total=0`；`--stats` 输出 `[AuthMetrics] active_sessions total=0`；根入口 `pnpm walnut auth:cleanup:legacy -- --dry-run --json` 通过。
- CLI 首次运行遇到 `@walnut/contract` / `@walnut/utils` 的 dist 落后于源码（并行 Agent 未重建），本地重建两个包后通过；非代码改动。
- 文档门禁：`lint:docs-refs` / `lint:doc-ts` / 本批文件 `format:check` 绿；全仓 `format:check` 仍被并行 Agent 在途文件阻断。

## 2026-12-12 · Auth R1 批次 2：JWT key ring / kid + 高角色 step-up

### 范围与前置

- 输入：[Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md) 批次 2（2A / 2B）。
- 基线：批次 1 之后的脏工作区；并行 Agent 正在做 R2 批次 A / 小程序 Batch A（wechat、client 域、contract client.ts 等）。
- 本批只改 key ring / kid、条件 step-up 与审计；**未改** `libs/auth/src/modules/client/**`、`contract/src/client.ts`、`auth/wechat/**`、`sys_user_wechat`、`identity/user_oauth`、`refresh.shared.service.ts` 的日志/业务。
- 不 commit / 不 push（实施 Agent 无提交权限）。

### 阶段表

| 阶段 | 内容                                                            | 执行  | 状态   | commit |
| ---- | --------------------------------------------------------------- | ----- | ------ | ------ |
| 2A-1 | 红测：key ring 解析 / 五态 / 签发 kid / 策略 provider           | Agent | 已完成 | 未提交 |
| 2A-2 | 实现：config 校验 + `JwtKeyRingService` + AT/RT 接线 + 启动摘要 | Agent | 已完成 | 未提交 |
| 2A-3 | runbook（AT / RT 轮换、回滚、演练）                             | Agent | 已完成 | 未提交 |
| 2B-1 | 红测：条件守卫 / operationType 绑定 / step-up 矩阵              | Agent | 已完成 | 未提交 |
| 2B-2 | 实现：公开目标判定 + 守卫 + 四类端点接线 + 审计                 | Agent | 已完成 | 未提交 |
| 2B-3 | 真实 HTTP 矩阵 + 审计字段断言 + 回归                            | Agent | 已完成 | 未提交 |

### 时间线

| 时间  | 事件                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------- |
| 00:31 | 2A 红测落地：5 个 spec 共 29 用例失败（模块不存在 / 无 kid）                                                                    |
| 00:33 | 2A 实现完成：config 纯函数 + token key ring + 两个 strategy 切 `secretOrKeyProvider`；5 files / 79 tests 绿                     |
| 00:36 | 2B 红测落地：守卫 18 用例 + 服务 operationType 5 用例；首跑暴露测试桩缺 `getHandler` / `ttl`，修正后 43 tests 绿                |
| 00:38 | 2B 实现完成：`isProtectedTargetUser` / `isRootActor` public、条件守卫、四类端点接线、`admin_sensitive` 审计                     |
| 00:41 | integration `admin-target-protection` 首跑：功能面通过，审计断言因 `restoreMocks: true` + beforeAll spy 失效 → 改每用例现装现用 |
| 00:44 | step-up 矩阵 17/17 绿（root 未 step-up 40119 / step-up 后 20000 / 非 root ALL 40105 / 禁用 onlyWhenDisabling）                  |
| 00:46 | 2A integration `auth-r1-keyring` 6/6 绿（登录 kid / refresh kid / previous 可用 / unknown 40101 / 缺 kid 回落）                 |
| 00:47 | 5 个 auth 回归 integration（refresh-rotation / jwt-guard / auth-session / admin-target-protection / keyring）58/58 绿           |
| 00:49 | 全量单测 225/226 files 绿；唯一失败为并行 Agent 的 wechat 端点清单（非本批路由）                                                |

### 决策记录

1. **解析器放 `libs/config/src/utils/jwt-key-ring.ts`**：启动校验在 infra 层，token 是 tech-assemble；放 token 会让 config 反向依赖（违反 ADR 0022）。token 侧只消费纯函数。
2. **未知 kid 复用 40101 / 40102**：客户端对这两个码的终态语义已正确；未知 kid 用 `[AuthMetrics] jwt_kid_unknown` 做运维信号，不扩 wire 契约。
3. **缺 kid 回落 current**：两阶段上线窗口兼容；同时用 `jwt_kid_missing` 观察遗留流量。previous secret 签的缺 kid token 会被 current key 拒（保留期只对「带 kid 的旧 token」有效）。
4. **step-up 只对 root 操作者**：非 root 对受保护目标仍是 40105 硬拒绝（计划 D-2 推荐口径）；守卫放行给服务层硬闸，不把 40105 改写成 40119。
5. **`onlyWhenDisabling` 同时认布尔 `false` 与字符串 `'false'`**：guard 先于 ValidationPipe，只认布尔会被字符串形态绕过。
6. **审计双落点**：守卫记 step-up 通过/拒绝；服务/控制器记业务成功（reason 可传，默认机器枚举）。不新增表、不记录 secret。
7. **env-local 流程约束（Review P1-4）**：本批为跑 integration 跑过 `pnpm setup-env`，覆盖了在用 `env-local/`（含本地微信凭据）。后续批次不得对在用 env-local 直接跑 setup-env；先备份或在独立 worktree 解密。本批未恢复 / 打印任何 secret，微信两键由 owner 自行填回。

### 遗留登记

| ID    | 来源   | 级别 | ROI | 处理 | 说明                                                                |
| ----- | ------ | ---- | --- | ---- | ------------------------------------------------------------------- |
| R1-2A | 批次 2 | P3   | 中  | 登记 | RT previous key 只做单测；API 级轮换需改 env 重启，已在单测逐态覆盖 |
| R1-2B | 批次 2 | P3   | 低  | 登记 | `jwt_kid_*` 指标聚合文档留给 3C；当前生产可观测面是日志行           |
| R1-2C | 批次 2 | P3   | 中  | 登记 | 条件守卫对每个请求多一次 `isRootActor` 查询；如成热点可合并两次查询 |

### 门禁记录

- 2A 单测：`jwt-key-ring` / `key-ring.service` / `token.service` / `refresh.strategy` / `jwt-access.strategy` → 5 files / 82 tests passed（Review 修复后含新增 3 条）。
- 2B 单测：`sensitive-target.guard` / `sensitive.service` / `opaque.admin.scope` / `sensitive.guard` → 43 tests passed。
- 全量单测：227/228 files passed（1997 passed / 1 skipped）；唯一失败仍为并行 Agent 在途的 wechat 端点清单（`risk.sensitivity.spec`，非本批新增路由）。
- integration：5 个 auth spec（含两个新增）58/58 passed；teardown 只 drop 本轮库，Redis 残留 0。
- `pnpm -C apps/server types:check`：修复后 0 error。
- 契约：`packages/platform-any/contract` 快照更新 1 处（`USER_ADMIN_MANAGE`），55 tests passed。
- 文档门禁：`pnpm walnut lint:docs-refs` / `lint:doc-ts` 绿；本批 37 个文件 `oxfmt --check` 绿（并行在途文件未纳入）。

### 批次 2 Review 修复（P0 + P1）

- **P0-1 已修**：重建 `@walnut/contract` dist 后重跑 `openapi:export` + `openapi:generate`，`apps/server/openapi.json` 与 `packages/generated/api-types/src/schema.d.ts` 已含三份 admin DTO 的 `reason` 与 `SecuritySensitiveVerifyRequestDTO.operationType` 的 `user_admin_manage`；连续两次导出/生成逐字节 identical，`openapi:check` 在临时 `GIT_INDEX_FILE` 下两段通过（未 stage / commit；prepush 的 `--cached` 段待提交后绿）。
- **P1-1 已修**：previous-keys 缺冒号错误只报「第 N 段 / length」，不再回显 secret；新增两条 message 不含 secret 的断言。
- **P1-2 已修**：runbook 增补阶段一 kid 固化、AT/RT 切换前观察闸（`jwt_kid_missing` 归零 + TTL）、多实例「先 previous 后 current」顺序；`refresh.strategy.spec` 新增 pre-ring RT + 已切 current → 验签失败的机理用例。
- **P1-3 已修**：keyring API spec 改为 env 快照 + `Reflect.deleteProperty` 还原，不再写空串；新增快照/还原语义用例；keyring + refresh-rotation + jwt-guard 两种文件顺序各 33/33 绿。
- **P1-4 已登记**：见决策记录第 7 条。
- 未 commit / 未 push。

## 2026-12-12 · Auth R1 批次 1 Review 修复（P0 + P1）

### 范围与前置

- 输入：`plans/auth-r1-production-hardening-plan.md` 的 `## 批次 1 Review`（结论「不予通过」）；只修 P0-1 与 P1-1..P1-6，不扩 P2。
- 工作区仍有其它 Agent 在途改动（批次 2 key-ring / R2 policy env / wechat / cache）；本批用定向 Edit，保留同文件新增。
- 不 commit / 不 push。

### 阶段表

| 阶段 | 内容                                                           | 执行  | 状态   | commit |
| ---- | -------------------------------------------------------------- | ----- | ------ | ------ |
| 1    | P0-1 process.d.ts 两个开关改可选                               | Agent | 已完成 | 未提交 |
| 2    | P1-1 空串数值 env + 测试                                       | Agent | 已完成 | 未提交 |
| 3    | P1-2 CLI 审计/警告 stderr logger + 测试                        | Agent | 已完成 | 未提交 |
| 4    | P1-3 --apply --yes / --expect-db / --expect-host + target JSON | Agent | 已完成 | 未提交 |
| 5    | P1-4 CLI 进程级开关 + build/run 拆分 + runbook                 | Agent | 已完成 | 未提交 |
| 6    | P1-5 auth-api CI 接线                                          | Agent | 已完成 | 未提交 |
| 7    | P1-6 prod 未显式设置开关 fail-closed + 豁免                    | Agent | 已完成 | 未提交 |
| 8    | 复跑单测 / integration / types / workflow / docs               | Agent | 已完成 | 未提交 |

### 决策记录

1. **P1-6 采用 fail-closed**：`NODE_ENV=production` 且任一强制开关未显式设置时 `validateConfig` 抛错；`AUTH_ALLOW_OBSERVE_IN_PROD=1` 是唯一显式豁免。观察窗口内跑清理 CLI 时用 `docker compose exec -e AUTH_ALLOW_OBSERVE_IN_PROD=1`，豁免只作用于该 CLI 进程。
2. **P1-2 用真实 sink 而非复制结果**：CLI 注入只转发 `AuthAudit` / `SessionMaintenanceService` 的 stderr LoggerService；`--json` stdout 保持干净，测试直接断言 `AuthAuditService.emit` 落到 stderr。
3. **P1-4 进程级开关**：CLI 入口在动态 import AppModule 之前设置 `WALNUT_ADMIN_BOOTSTRAP_TASKS=off` + `WORKER_STANDALONE=true`，避免 bootstrap（含非幂等 rotateAppKey）与 cron；生产 runbook 只跑已构建产物，不再在镜像里跑 pnpm/nest。

### 遗留登记

| ID   | 来源      | 级别 | ROI | 处理 | 说明                                                                                                                                            |
| ---- | --------- | ---- | --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-4 | Review P2 | P2   | 中  | 下轮 | P2-5 SQL 硬编码 clientType / P2-6 管理角色 rolbypassrls 校验 / P2-7 Redis 删除失败不可重试 / P2-8 ssl/timeout / P2-10 补充 isolate 用例等仍登记 |
| R1-5 | Review P2 | P3   | 低  | 登记 | `[AuthConfig]` 仍走 console（P2-11）、指标 path cardinality（P2-3）、runbook 独立页（P2-13）                                                    |

### 门禁记录

- 单测（config / exceptions / maintenance）：12 files / 191 tests passed。
- API：`auth-r1-enforce.api-spec.ts` 7/7 passed（真实 PG/Redis；teardown 只 drop 本轮库，Redis 残留 0）。
- 类型：`pnpm -C apps/server types:check` 本批 0 错误；全仓剩余 1 条来自并行在途文件（mfa.cache.spec.ts）。
- Workflow：`pnpm walnut lint:workflows` 通过。
- CLI 冒烟：dry-run JSON 含 target；`--apply` 缺 `--yes` exit 1；`--expect-db` 不匹配 exit 1（均未写库）。
- 文档：`lint:docs-refs` / `lint:doc-ts` / 本批文件 `oxfmt --check` 通过。
- 未 commit / 未 push。

## 2026-12-12 · Auth R1/R2/小程序 Batch A 夜间批次

### 范围与前置

- 输入文档：[Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md)（批次 1 / 2）、[Auth R2 授权与策略管理实施计划](./auth-r2-policy-management-plan.md)（批次 A）、[Auth R3 运维观测与多实例计划](./auth-r3-multi-instance-observability-plan.md)（只读，未实施）、[小程序微信 Auth 子模块计划](./auth-miniapp-wechat-plan.md)（Batch A）、[Auth 模块组织与文档体系梳理计划](./auth-module-organization-docs-plan.md)（只读，未实施）、[微信生态接入现状评估](./wechat-ecosystem-integration-assessment.md)、[微信生态接入路线图](./wechat-ecosystem-roadmap.md)；调研输入为 [小程序快捷登录最新调研](../industry-research/wechat-miniapp-login-latest-research.md) 与 [Web/PC 微信快捷登录与二维码调研](../industry-research/wechat-web-pc-qr-login-research.md)。
- 基线：`fcbf6e3b` 之后的脏工作区；多 Agent 并行，按文件面切批（R1 不碰 client/wechat，R2 不碰 token/config，小程序 Batch A 只碰 wechat 链路与端侧登录页）。
- 授权口径：用户已拍板本轮做 R1 批次 1+2、R2 批次 A、小程序 Batch A；R1 批次 3、R2 批次 B、R3 B0-B4、小程序 Batch B/C、Auth 组织文档批次均**未实施**，进遗留表。
- 本夜所有改动**未 commit / 未 push**（实施 Agent 无提交权限）。

### 阶段表

| 批次 | 内容                                                                                      | 执行   | 状态                           | commit |
| ---- | ----------------------------------------------------------------------------------------- | ------ | ------------------------------ | ------ |
| R1-1 | 强制开关解析 / 启动校验 / 存量清理 CLI / 40120-40124 指标基线                             | Agent  | 已完成（含 Review P0+P1 修复） | 未提交 |
| R1-2 | JWT key ring + kid / 高角色 step-up / runbook / OpenAPI 与生成类型重导                    | Agent  | 已完成（含 Review P0+P1 修复） | 未提交 |
| R1-3 | 端侧凭据（AT 内存化 / double-submit）+ 运维收口                                           | —      | 未开始（遗留）                 | —      |
| R2-A | 端策略 CRUD / 乐观锁 / 审计 / after-commit 缓存失效 / 契约 / 集成                         | Agent  | 已完成（Review 修 3 个 P1）    | 未提交 |
| R2-B | 授权面收口（匹配器下沉 / admin 通配 / 矩阵扩面 / 数据权限边界）                           | —      | 未开始（遗留）                 | —      |
| R3   | 多实例与观测 B0-B4                                                                        | —      | 未开始（仅计划）               | —      |
| WX-A | 微信后端基座 + mock（`sys_user_wechat` / `app-user` / 40131-40136 / native 签名 / smoke） | Agent  | 已完成（Review 修 4 个 P1）    | 未提交 |
| WX-B | 小程序端微信登录 / 手机号 / bindTicket / 自动签名（mock 全绿）                            | Agent  | 已完成                         | 未提交 |
| WX-C | 真实凭证 smoke + 真机验收 + 文档收口                                                      | —      | 未开始（Secret 丢失阻塞）      | —      |
| DOC  | Auth 组织 / 错误码 / 文档体系批次 1、2                                                    | —      | 未开始（遗留）                 | —      |
| WEBC | 微信生态 Web/PC P0-P4 与二维码                                                            | —      | 未开始（缺网站应用凭证）       | —      |
| 收口 | 全量 integration + 单测 + desktop / miniapp / tooling + types + 契约 / 文档               | 主对话 | 已完成                         | 未提交 |

### 时间线

| 时间        | 事件                                                                                                                                                |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 23:xx       | R1 批次 1 Review 修复收口（开关可选 + prod fail-closed）；R1 批次 2 红测落地                                                                        |
| 00:24       | **事故**：某批次为跑 integration 执行 `pnpm setup-env`，在用 `env-local` 被整文件重建，微信 AppID/Secret 丢失（见「事故登记」）                     |
| 00:3x-00:5x | R1 批次 2 实现 + 矩阵集成：key ring / kid 签发验签、step-up 只约束 root、审计双落点；5 个 auth 回归 spec 绿                                         |
| 01:xx       | R2 批次 A 实现并 Review（修 3 个 P1：maxSessions 上限、并发自锁锁序、schema spec 顺序依赖）；小程序 Batch A 后端基座 + mock 并 Review（修 4 个 P1） |
| 01:1x       | 微信生态路线图定稿：Web/PC 判定「必须网站应用」；二维码拆成网站应用扫码（P1）与小程序扫码（P2）                                                     |
| 01:xx-02:xx | OpenAPI 导出 + 生成类型重导（R1-2 的 DTO 字段）；三步 integration 收口只改旧夹具/断言，不改守卫与迁移语义                                           |
| 02:xx       | 最终全量 integration 全绿；文档留痕与侧边栏登记开始；本夜无 commit                                                                                  |

### 决策记录

1. **R1 生产强制 fail-closed**：`NODE_ENV=production` 且强制开关（`AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE`）未显式设置时启动直接失败；唯一豁免是 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（单进程、观察窗口跑清理 CLI 用），不再保留「只 warn」的退化路径。
2. **key ring 两阶段上线**：签发恒带 `kid`，验签按 `kid` 选 key；未知 kid 复用 40101/40102 并用 `jwt_kid_unknown` 做运维信号；缺 kid 回落 current 只服务过渡窗口（`jwt_kid_missing` 归零 + 旧 TTL 到期后才切）；多实例顺序是「先发 previous、再发 current」；AT/RT 共用同一 ring。
3. **step-up 只约束 root 操作者**：root 操作受保护目标需二次认证（40119），非 root 对受保护目标仍是 40105 硬拒绝；不把 40105 改写成 40119，也不把 step-up 扩到普通目标。
4. **R2 策略语义**：读取顺序 row > env > 内置默认；NULL = 继承（status 除外）；写路径 row 级 `version` 乐观锁 + 缺行 upsert；越界值判 invalid 回落默认并标注来源；floor 只约束未配置端；写后 after-commit 失效缓存；写操作全进审计（who/what/why）。本轮只做后端 CRUD + 契约 + 集成，admin UI 下轮。
5. **小程序 Batch A 只做后端基座 + mock**：手机号是账号主凭证，`openid/unionid` 只做绑定识别；`session_key` 不落库、不进 DTO/Redis/日志/审计；登录绑定在同一事务 + advisory lock；SignGuard 增 native 分支（miniapp/mobile-app 不回落浏览器分支，缺 per-session signKey 即 40112 fail-closed）；新增 40131-40136，openid/手机号冲突不自动合并（40133/40136 走人工/换绑）。凭证缺失时 smoke 自动 skip 并如实记录。
6. **Web/PC 微信登录必须网站应用**：用户描述的「探测本机微信 → 弹微信组件授权」是微信开放平台**网站应用**内建的微信快速登录（`fast_login`），浏览器侧是 Chrome 142+ 的本地网络访问（LNA）权限，不是第三方 SDK/Web Bluetooth；现有小程序 AppID 不能替代，必须新建网站应用 + 申请微信登录权限 + 配置授权回调域。
7. **二维码拆两条链路**：网站应用扫码（P1，微信页面自渲染/轮询，本仓无 ticket）与小程序扫码（P2，自建 ticket 状态机 `PENDING/SCANNED/CONFIRMED/CONSUMED/EXPIRED`）不共用状态机；桌面端走系统浏览器 + 一次性 ticket + `walnut-admin://auth/callback` + loopback 兑换（P3）。

### 遗留登记

| ID     | 级别 | ROI  | 处理               | 原因与触发条件                                                                                                                                                                                                                                    |
| ------ | ---- | ---- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N12-01 | P1   | 高   | 下批               | R1 批次 3（AT 内存化 / double-submit / 运维收口）未实施；触发条件：R1 批次 1/2 合并且开关与 key ring 稳定后，与 admin 端一起改                                                                                                                    |
| N12-02 | P1   | 高   | 下批               | R2 批次 B 未实施（匹配器下沉 / admin 通配 / 矩阵扩面 / 数据权限边界 / `getDataScope` 消费方）；依赖批次 A 合并                                                                                                                                    |
| N12-03 | P1   | 中高 | 下批（B0 先行）    | R3 B0-B4 未实施：多实例撤销仍进程内、无 `/internal/metrics`；B0 指标是 B1/B2 的验收语言                                                                                                                                                           |
| N12-04 | P1   | 高   | 下一实施批次       | 小程序 Batch C（真机 / 文档收口）未实施；Batch B 的客户端 mock 闭环与 Review 已完成（无 P0/P1，18 条 P2 见计划文档）。Secret 已恢复并过真实 smoke；**个人主体 `principal_type=0` 导致手机号组件不可用**，需先补 app realm OTP 兜底（见 OTP 计划） |
| N12-05 | P1   | 中   | 登记（P0 可先做）  | 微信 Web/PC P0-P4 未实施；触发条件：网站应用 AppID/Secret + 微信登录权限审核通过 + 授权回调域；无网站应用就没有 Web 扫码/快速登录                                                                                                                 |
| N12-06 | P0   | 高   | 需用户处理（阻塞） | 微信 AppID/Secret 丢失且 `env-encrypted` 为空占位；见「事故登记」，真实 smoke 只能 skip，Batch C 阻塞                                                                                                                                             |
| N12-07 | P2   | 中   | 登记               | 二维码真机验收未做；触发条件：小程序可发布 + 确认页 + ticket 状态机（P2）/ 网站应用 P1 上线（扫码）                                                                                                                                               |
| N12-08 | P2   | 中   | 下批               | Auth 组织 / 错误码 / 文档体系批次 1、2 未实施；错误码目录页缺失、部分注释计数仍会腐烂；与 R1 共享文件，需串行                                                                                                                                     |
| N12-09 | P2   | 中   | 合并后复核         | 三份计划都写「基线 `fcbf6e3b` + 脏工作区」，工作区改动量大且未提交；所有「已完成」须以合并后代码复核，不能当已上线能力                                                                                                                            |
| N12-10 | P2   | 中   | 提交前拆分复核     | `openapi.json` / 生成类型重导时工作区有并行批次改动；`openapi:check` 的 `--cached` 段要等提交后才绿                                                                                                                                               |
| N12-11 | P2   | 中   | 下轮               | R2 / 小程序 Review 的 P2/P3 登记（maxSessions 边界、floor 来源标注、读腿 fail-open、矩阵缺口等）明细见各自计划文档的 Review 段                                                                                                                    |
| N12-12 | P2   | 中   | 下轮（文档收口）   | `build:docs` 在 HEAD `fcbf6e3b` 即因 `roadmap/index.md` 指向 `../plans/`、`../review/` 的目录链接而无 `index.md` 失败；需补两个落地页或改链接                                                                                                     |

### 门禁记录

- 2026-12-12 夜间口径（最终 integration 收口后）：
  - 全量 integration：**62 文件 / 571 用例全绿**（auth / system / app-monitor / integration-auth / integration-db）。
  - server 单测：**228 文件 / 1998 passed + 1 skipped**。
  - desktop **4 文件 / 34**；miniapp **12 文件 / 102 passed + 1 skipped**；tooling **66 文件 / 1156**。
  - **types 0 error**；contract（含快照）/ openapi / docs 门禁绿。
- R1-2 OpenAPI 重导：`openapi:export` + `openapi:generate` 连续两次逐字节一致；`openapi:check` 在临时 `GIT_INDEX_FILE` 下两段通过（未 stage / 未 commit）。
- R2-A：策略单测 6 文件 / 65、策略集成 2 文件 / 16、`auth-client-policy` API 14、`authorization-matrix` API 10、architecture 19 文件 / 141，全绿。
- WX-A：定向单测 + 迁移 `up → 重复 up → down → up` + contract/openapi 绿；`test:wechat:smoke` 因 Secret 缺失 **skip**（未验证，不记通过）。
- WX-B（2026-12-12，未提交）：小程序 `test` **16 文件 / 189 passed + 1 skipped**、`test:runtime` **5 文件 / 9 passed**、`types:check` 0 error、`lint` 0 error、`build` 成功且主包 **1521.6 KB < 2048 KB**（±1KB 构建波动）、`check:analyze` 预算通过。mock 覆盖首登未绑定→手机号→tokens、bindTicket 重放 40135、换绑/解绑清 signKey、40112/40113 重放、40131-40136 文案；签名用 RFC 4231 + Node 向量。真实凭证 smoke 与真机未做（Batch C）。
- 本收口轮文档门禁（2026-12-12）：`lint:docs-refs` 绿（397 篇活文档）、`lint:doc-ts` 绿（157 ts 块 + 5 json 块）、`lint:doc-budget` 绿（7 个常驻文件都在预算内）、`format:check` 绿（3278 文件）。
- `build:docs` **未通过（非本轮引入）**：VitePress 报 3 条死链，全部来自 `content/roadmap/index.md` 对 `../plans/`（2 处）与 `../review/` 的目录链接；这两个目录自 `fcbf6e3b` 起就没有 `index.md`，属既有缺陷。本轮新增与引用的链接未被报死链；构建在 dead-link 检查处即失败，pagefind 未执行，故不记通过。

### 事故登记

#### A-1 · 2026-12-12 00:24 · `env-local` 被 `setup-env` 覆盖，微信 AppID/Secret 丢失

- 事实：`pnpm setup-env` 会从 `env-encrypted/` 解密并**整文件重建** `env-local/`。某批次为跑 integration 执行该命令后，`apps/server/env-local/.env.development` 中被覆盖清空了只存在于本机的 `WECHAT_MINIAPP_APPID` / `WECHAT_MINIAPP_SECRET`。
- 影响：真实微信 smoke 无法执行（只能 skip），小程序 Batch C 真实凭证验证阻塞。
- 恢复结果（2026-12-12）：所有者重新提供 AppSecret，已写入 `env-local` 并备份；真实
  `stable_token`（errcode 0）与 `code2Session` smoke（errcode 40029，1 test passed）均通过。
  真机验收仍受**个人主体**（`principal_type=0`，手机号组件不可用）阻塞，见路线图 §6.1.1。
- 未泄露：`env-local` 已 gitignore、`env-encrypted/` 内两键是空占位；**没有任何 secret 进入 git / 文档 / 日志**（本留痕与相关计划均未记录值）。
- 恢复：由所有者在微信后台确认/重置 AppSecret，重新写入 `env-local`（必要时同步 `env-encrypted` 密文与 CI Secret）。不要从聊天记录、截图或 shell history 里找回旧值。
- 规程（立即生效）：**禁止对在用 `env-local` 直接跑 `pnpm setup-env`**；需要解密时先备份 `env-local`，或在独立 worktree 解密。

## 2026-12-12 · Auth R1 批次 3：端侧凭据 + 运维收口

### 范围与前置

- 输入：[Auth R1 生产化收口实施计划](./auth-r1-production-hardening-plan.md) 批次 3（3A / 3B / 3C）。
- 基线：批次 1/2 之后的脏工作区；并行 Agent 正在做 R2 批次 B、小程序 Batch B、设备域收口。
- 本批只改 admin / client 的端侧凭据、权限文档与 CI；**未改** contract 权限、guards 授权、data-scope、miniapp、wechat 在途源码；**未对在用 `env-local` 跑 `setup-env`**，未打印任何 secret。
- 不 commit / 不 push。

### 阶段表

| 阶段 | 内容                                                               | 执行  | 状态   | commit |
| ---- | ------------------------------------------------------------------ | ----- | ------ | ------ |
| 3A-1 | 红测：admin AT 内存 / sessionKey 迁移 / BroadcastChannel / restore | Agent | 已完成 | 未提交 |
| 3A-2 | 实现：AT 内存化 + sessionStorage 适配器 + 恢复守卫 + HAS_SESSION   | Agent | 已完成 | 未提交 |
| 3A-3 | 存储边界 drift spec（AT 不持久化 / restore 注册 / 文档存在）       | Agent | 已完成 | 未提交 |
| 3B-1 | CSRF 覆盖面核查 + 不引入 double-submit 结论                        | Agent | 已完成 | 未提交 |
| 3B-2 | 小程序存储边界文档 + 现有单测复核（未改小程序代码）                | Agent | 已完成 | 未提交 |
| 3C-1 | 日志脱敏 drift spec（先红后绿）+ 两个拦截器 URL→path               | Agent | 已完成 | 未提交 |
| 3C-2 | `test:security` 固定清单 + CI `auth-api` 接线 + fork notice        | Agent | 已完成 | 未提交 |
| 3C-3 | 4 个 runbook + threshold / metrics / config / roadmap 回写         | Agent | 已完成 | 未提交 |
| 3C-4 | 定向单测 / types / docs 门禁 / workflow lint                       | Agent | 已完成 | 未提交 |

### 时间线

| 时间  | 事件                                                                                                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 09:00 | admin 5 个前端测试文件先落地：模块不存在 → 全红；client adapter 同样红                                                                                                        |
| 09:04 | 3A 实现完成：AT 只存 ref、sessionKey 进 sessionStorage、restore 守卫注册在 beforeEach 前；admin 19 tests 绿                                                                   |
| 09:06 | 存储边界 drift 首跑：HAS_SESSION 断言误判注释 + 3B 文档缺失 → 2 红；修正断言后仅剩文档红                                                                                      |
| 09:09 | 3C 日志门禁首跑：抓到 `request.url` / `req.path` 等 URL 插值 → 红；收窄为 query-bearing 判据                                                                                  |
| 09:10 | 修 decrypt / encrypt 拦截器 `request.url → request.path`；微信在途文件登记 R1-3C-1；日志门禁 2 tests 绿                                                                       |
| 09:13 | `lint:docs-refs` 398 篇 / `lint:doc-ts` 157+5 块 / workflow lint 全绿                                                                                                         |
| 09:19 | `build:docs` 渲染与死链阶段通过；pagefind 后处理因本机 npx 解析失败（环境问题，登记 R1-3C-4；2026-12-14 已修：indexingCommand 直调 workspace 内 pagefind CLI，build:docs 绿） |
| 09:23 | 定向 ESLint / oxfmt 修正后复跑；admin types 0 error、admin 25 tests、server 定向 46 tests 绿                                                                                  |
| 09:34 | R1-3C-1 收口：微信失败日志改 `method + pathname`、删除临时豁免；log spec 3 tests + wechat-api 23 tests 绿                                                                     |
| 09:35 | 微信 4 个单测文件 36 tests、`wechat-login.api-spec` 15 tests 绿（真实 PG/Redis + HTTP stub，Redis 残留 0）                                                                    |

### 决策记录

1. **admin 接入最小 vitest**：计划原本写「admin 无法直接跑 vitest」；本批按「先写前端测试」的要求补 jsdom + `@` 别名配置，只测纯逻辑（不启动完整应用），复用既有 vitest / jsdom / `@walnut/vitest-config`，不引入新框架。
2. **增加 legacy sessionKey 迁移**：不迁移会让升级后所有在用用户第一次刷新被迫重登；实现复制到 sessionStorage 后删 localStorage，sessionStorage 不可用时也删（失败方向是重登，不是把签名材料留在磁盘）。
3. **BroadcastChannel 拆成纯工厂 + 启动接线**：工厂可注入 fake channel 单测；真实接线放 `bootstrap.ts`（store hydrate 后、router 前）。peer 登出走 `SignoutFromPeer` 避免广播回环。
4. **日志门禁增加 URL 面规则**：计划只列 jti / token / sessionKey / password / secret / verifyCode；实现额外禁止可能带 query 的 path / url，并修复两个拦截器。微信通道的 `path=` 最初因在途登记 R1-3C-1；小程序 Batch B 完成后已改为 `method + pathname` 并删除临时豁免。
5. **`test:security` 选 7 个 spec**：四个主 spec + refresh-rotation / auth-session / session-management；不进 prepush（需要隔离 PG/Redis + 全量 AppModule）。
6. **文档回写只改事实**：roadmap / permissions index / modules/auth 只补 3A/3B/3C 状态与 prod fail-closed，不复制计划正文。

### 遗留登记

| ID      | 来源 | 级别 | ROI | 处理                 | 说明                                                                                                                                                                                  |
| ------- | ---- | ---- | --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-3C-1 | 3C   | P2   | 中  | 已完成（Batch B 后） | `wechat-api.service.ts` 失败日志改为 `method + pathname`（`toLogPathname` 剥 query/hash）；临时豁免已删除，微信目录纳入通用扫描；新增带 query/hash 的脱敏单测                         |
| R1-3C-2 | 3C   | P3   | 中  | 登记                 | `test:security` 未本地执行（禁止对在用 env-local 跑 setup-env，且需隔离 PG/Redis）；由 CI `auth-api` job 跑                                                                           |
| R1-3C-3 | 3A   | P3   | 低  | 登记                 | e2e DevTools 断言（localStorage 无 AT / F5 / 新标签页）未跑；已由 admin 单测 + drift spec 覆盖                                                                                        |
| R1-3C-4 | 3C   | P3   | 低  | 已修复（2026-12-14） | `build:docs` 的 pagefind 后处理曾在本机失败（npx 路径解析），与文档死链无关；2026-12-14 已修：`indexingCommand` 直调 workspace 内 pagefind CLI，本地 `build:docs` exit 0（298 pages） |

### 门禁记录

- admin：`test` 6 files / 25 tests（本批 5 files / 19）；`types:check` 0 error。
- client：`test` 14 files / 62 tests；`types:check` 0 error。
- server 定向：架构 drift 2 文件 + log privacy 相关 5 文件 → 7 files / 47 tests 全绿。
- R1-3C-1 收口：微信单测 4 files / 36 tests；`wechat-login.api-spec` 1 file / 15 tests（真实 PG/Redis + HTTP stub；只 drop 本轮库，Redis 残留 0，未 FLUSH DB 0）。
- server `types:check`：本批 0 error；全仓仍有并行在途文件的错误，本批未新增。
- 文档：`lint:docs-refs` 398 篇 0 引用错误；`lint:doc-ts` 157 ts + 5 json 全绿；`lint:workflows` 通过。
- `build:docs`：VitePress 渲染 / 死链阶段通过，pagefind 后处理环境失败（R1-3C-4；2026-12-14 已修，`indexingCommand` 直调 workspace 内 pagefind CLI，本地 exit 0）。
- 本批文件 `oxfmt --check` / 定向 ESLint 全绿；未跑全量 `format:check`（脏工作区含并行在途文件）。
- 未 commit / 未 push。

## 2026-12-12 · 微信开放平台资质实测（Web/PC 登录阻塞确认）

### 范围与前置

- 目标：趁所有者在开放平台后台，确认能否创建网站应用、拿 `WECHAT_WEB_APPID` / `WECHAT_WEB_SECRET`、配置授权回调域。
- 前置：内置浏览器已登录开放平台；生产 API 域名 `api.walnut-admin.com`（`deploy/nginx/conf.d/api.conf`）。

### 实测结论

| 检查点         | 实测       | 判据                                                                                              |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| 账号主体       | 个人       | 账号中心 → 基本资料：主体类型 = 个人                                                              |
| 开发者资质认证 | 未认证     | 验证状态「未认证」；申请材料要求企业公函 / 授权书 / 企业法人资质 / 对账单                         |
| 创建网站应用   | 不可用     | 管理中心 → 网站应用：按钮 `btn_primary_disabled`，列表长期「加载中」                              |
| 新控制台建站   | 空壳       | `developers.weixin.qq.com/console/product/web/create` 二次扫码后只有「回到首页」                  |
| 公开规则       | 个人不支持 | 2026-09-14 起个人主体不能创建新应用；网站应用要求企业 / 组织主体 + 资质认证 + 审核 + 回调域 + ICP |

### 处置

- `WECHAT_WEB_APPID` / `WECHAT_WEB_SECRET` 判定为**当前不存在**，不伪造、不把小程序 AppID 当网站应用 AppID。
- 结论与材料清单写入 `wechat-ecosystem-roadmap.md` §6.2.1；Web/PC 链路保持关闭 / 占位。
- 已通过企微机器人把阻塞点与五步解锁条件发给所有者（`message aibot send`，`success: true`）。
- 小程序 Secret 已恢复并验证（`stable_token` errcode 0；`code2Session` 对无效 code 返回 40029），未再丢失；2026-12-12 09:42 正式跑 `WECHAT_MINIAPP_SMOKE=1` + `node --env-file=env-local/.env.development` 的 smoke，1 test passed（appIdPrefix `wx9028`，errcode 40029）。

## 2026-12-12 · Auth R2 批次 B：授权面收口

### 范围与前置

- 输入：[Auth R2 授权与策略管理实施计划](./auth-r2-policy-management-plan.md) §5 / §10.2；基线 HEAD `fcbf6e3b` + 并行工作区（R1 批次 3 / 小程序 Batch B 在途）。
- 范围：B1 匹配器下沉 + admin 通配；B2 矩阵扩面；B3 设备 / deleted / realm-aware data scope；B4 RLS 运行时；B5 `getDataScope` 消费方。**未做** R1 批次 3、小程序 Batch B、策略 CRUD（批次 A 已完成）。
- 约束：不改 R1 在途 store/router/CI 与小程序文件（admin 仅 `user-permission.ts` 经拍板）；不 commit / push。

### 阶段表

| 阶段 | 内容                                                                                    | 执行  | 状态   |
| ---- | --------------------------------------------------------------------------------------- | ----- | ------ |
| B1   | 匹配器下沉 contract / server thin re-export / admin hasPermission / 端口 drift          | Agent | 已完成 |
| B2   | 扫描器扩面（scope/isPublic/isStream）+ expectations + 真实 HTTP 执行 + drift            | Agent | 已完成 |
| B3   | 设备反查/history/by-id 写 scope + deleted recover/deleteMany + realm-aware getDataScope | Agent | 已完成 |
| B4   | RLS 事务边界 / auth_client_policy 豁免 / sys_deleted scope                              | Agent | 已完成 |
| B5   | ALS 走 `getDataScope` 端口 + fail-closed + 端口注释（ABAC 触发条件）                    | Agent | 已完成 |
| 门禁 | unit / API / integration / contract / types / lint / format / docs                      | Agent | 已完成 |

### 决策记录

1. admin store 冲突：R1 批次 3 占用 store/router；经拍板只改 `user-permission.ts`（`hasPermission` 调 contract matcher），其余文件零改动。
2. `libs/app-domain` 的 shared controller 按 app-domain 作用域执行；DEFERRED 只剩 5 个 techniques health（类级 root/developer 角色门）。
3. `AppKeyController.getCurrent` 用 `PARAM_VALUES={type:'RSA_PAIR'}` 触达权限门；不把 enum pipe 的 40099 当作可接受拒绝，`PREEMPTION_CODES` 为空。
4. `recover` / `deleteMany` / 设备 by-id 读写均改为显式 actor 参数；删除路径保留 `deleteRealMany` 供内部清理。
5. `getDataScope` 每请求读 `sys_user` 做 realm/clientType 一致性（计划口径）；性能登记 R2-14。
6. `orRole` 不接线，drift spec 静态守卫生产调用方为 0。

### 遗留登记

| ID    | 来源 | 级别 | ROI | 处理   | 说明                                                                                                         |
| ----- | ---- | ---- | --- | ------ | ------------------------------------------------------------------------------------------------------------ |
| R2-14 | B5   | P2   | 中  | 下轮   | `getDataScope` 每请求读用户行；可把 realm 校验并入描述符缓存                                                 |
| R2-15 | B3   | P3   | 低  | 登记   | 不可见快照的 recover 仍为 scope 读的 40401；显式 40105 只在行可见时触发                                      |
| R2-16 | B3   | P3   | 中  | 登记   | 设备 scope 只有真实 PG 的 service 级用例；HTTP 面缺部门档位 actor（内置 ADMIN 角色 data_scope 不可安全改写） |
| R2-17 | B2   | P3   | 低  | 登记   | `security` 作用域当前无权限 handler；新增时 drift 强制执行或登记延后                                         |
| R2-18 | B1   | P3   | 低  | 发版前 | contract 新子路径需重建 dist；本轮已 build，dist 不入库                                                      |

### 门禁记录

- contract：`pnpm --filter @walnut/contract exec vitest run` → 6 文件 / 76 用例通过。
- admin：`pnpm --filter @walnut/admin exec vitest run` → 6 文件 / 25 用例通过。
- server unit：`pnpm -C apps/server test` → 233 文件 / 2025 passed + 1 skipped。
- architecture：22 文件 / 162 用例通过（含 authorization-port / 矩阵执行计划 drift）。
- 矩阵 API：12 用例通过；`auth-system` 96 + `app-domain` 32 个 handler 执行，5 个 health 延后。
- RLS：12 用例；设备 scope：21 用例；回收站 scope：9 用例；设备/回收站 API 回归：11 + 7 用例。
- 全量 integration：`pnpm -C apps/server test:integration` → 101 文件 / 972 passed + 1 skipped（隔离 PG + Redis DB15；未 FLUSH DB0）。
- `types:check`（server / contract / admin）：0 error；`contract:routes` / `permissions` / `lint` / `coverage` 全绿。
- 本批文件 ESLint 0 error、`oxfmt --check` 通过；未 commit / 未 push。

### 复验 P2 收口（2026-12-12）

| 项                                       | 处置                                                                                                                                                                                                                                                              | 证据                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| P2-2 visitor user read 只断言 code       | authorization-matrix 补两条断言：读本人详情 20000 且 `data.id` = visitor；读他人详情 40401。红测复现根因是 `mergeWalnutDataScopeFindWhere` 对象展开让 scope `id` 覆盖 base `id`（readById 任意 id 返回当前用户行）；修为同列 `And(Equal(...), Equal(...))` 合取。 | authorization-matrix 12/12；data-scope 单测 37/37；data-scope/user/deleted API 57/57 |
| P2-4 覆盖门禁把 SetMetadata 当授权       | 门禁改为「权限元数据 + 能消费元数据的 guard」双条件；guard 集合 = 基类 + 显式白名单 + 源码传递继承基类的自定义 guard。补 5 条 fixture（裸 SetMetadata 负向、方法/类级 guard 正向、自定义继承正向、无关 guard 负向）。                                             | permission-coverage drift 16/16；architecture 23 文件 / 184 用例                     |
| P2-5 recoverMine SYS_USER 高角色门无测试 | 补 unit 3 条（非 root/developer 属主 40105 且不恢复、root 属主成功、非 SYS_USER 属主仍放行）+ 真实 PG 1 条（DEPT 属主 40105 且快照/账号均不复活、root 属主恢复成功并清快照）。                                                                                    | deleted.service.spec 9/9；deleted.recycle.pg.int-spec 10/10                          |

- `pnpm -C apps/server types:check` → 0 error；本批 6 文件 ESLint 0 error、`oxfmt --check` 通过；未 commit / 未 push。

## 2026-12-12 · Auth 错误码目录与失真文档（批次 1）

### 范围与前置

- 目标：把 `40099`、`40100-40124`、`40131-40136` 收成可对账目录；修正 OAuth/Google、controller 清单、reauth ticket 等失真表述。
- 事实源：contract `response-code.ts`、exceptions、JWT validator、OTP/WeChat controller、`auth-http.module.ts`。
- 只改文档与侧边栏；未改代码/计划文档；未 commit / 未 push。

### 交付

| 文件                                              | 内容                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `backend/permissions/error-codes.md`              | 新增：码值/异常类/语义/meta/客户端动作/可重试/日志红线 + 易混码辨析 + 新增码流程 |
| `backend/permissions/index.md`                    | 删除计数式表述；OAuth/Google 改为已接 clientContext + 白名单 + state 绑定        |
| `backend/permissions/database-and-api-changes.md` | OAuth 行更新；修正常量名；去掉易腐烂行号                                         |
| `backend/modules/auth.md`                         | controller 清单改为以 `auth-http.module.ts` 为准；修表格竖线                     |
| `backend/permissions/login-account.md`            | `AUTH:REAUTH_TICKET` 键补 `sid`                                                  |
| `.vitepress/config/zh.ts`                         | 侧边栏「错误码目录」                                                             |

### 门禁与后续

- `lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `build:docs`（pagefind 前）通过；本批 6 文件 `oxfmt --check` 通过。
- 全仓 `format:check` 红：均为并行 Agent 尚未格式化的 server/metrics/plan 文件，本批文件不在其中。
- 独立 Review 已派出；结论未回前不标记「已收口」。
- 后续：错误码目录需在 app realm OTP 落地后补 OTP 通道的客户端动作（若复用 40136 则补一句，不新增码）。

## 2026-12-12 · 方向变更：取消微信外部登录，转自建扫码 / 设备发现

### 决策（所有者原话口径）

- **不再做任何微信外部登录的妥协**：开放平台网站应用、Web/PC 微信 OAuth 与快速登录、
  微信「手机号快速验证」组件、`WECHAT_WEB_APPID` / `WECHAT_WEB_SECRET` 全部取消。
- 登录收敛为：**账号密码 + 手机验证码 + 邮箱验证码**。
- 扫码登录**自建**：Web 生成二维码，已登录的客户端扫码确认，Web 完成登录；不依赖微信登录态。
  **先服务 admin-web**：扫码端必须是 admin realm 的已登录客户端（桌面端/手机 APP 管理员）；
  小程序是 app realm（`app-user`），不能直接扫 admin-web，跨 realm 绑定列为后续议题。
- 桌面端做**设备发现 + 一键登录**：范围收窄为 **Web/浏览器发现本机正在运行的桌面端**；
  不做「桌面端扫描同局域网其他设备」，mDNS/UDP 只作为未来扩展。
- 微信相关代码保留但标记 **legacy / 默认关闭**，不再新增微信能力。

### 立即动作

| 动作                                                                    | 状态              |
| ----------------------------------------------------------------------- | ----------------- |
| 停止开放平台网站应用/微信 Web OAuth/手机号组件推进                      | 已停              |
| 文档加方向变更横幅（微信路线图 / 小程序微信计划）                       | 已完成            |
| 调整 app realm OTP 计划：手机 + 邮箱 OTP 为主路径，补小程序密码登录方案 | 计划 Agent 调整中 |
| 调研：自建扫码登录                                                      | Agent 进行中      |
| 调研：桌面局域网设备发现/一键登录                                       | Agent 进行中      |
| 评估：仓库自建扫码/设备发现现状与可复用原语                             | Agent 进行中      |
| 调研：小程序无 WASM 的账号密码登录                                      | Agent 进行中      |

### 后续顺序

1. 四路调研产出 → 主对话核验 → 计划 Agent 写实施计划（自建扫码 / 设备发现 / 登录改造）。
2. 计划 Review → 分批次实施（每批 Plan → Implement → Review）。
3. 微信 legacy 代码在第一批里做 default-off/文档标注，不删除，避免误伤历史测试。

## 2026-12-12 · R1-3C-1 Review 与入站日志残留（R1-3C-5）

### Review 结论

- R1-3C-1（微信出站日志 query/hash 泄露）**可收口**：`toLogPathname` 剥离 query/hash；
  12 处 logger 逐条核对无敏感原文；定向 3 tests + 微信 4 files / 36 tests 绿。
- 但「3C 日志脱敏全量收口」被 **P1** 阻塞：全局 `LoggerMiddleware` 仍把
  `req.originalUrl`（含 query）与 `body` 原文写入 info 日志；prod 只脱敏部分键，
  默认键不含 `code` / `js_code` / `phoneCode` / `loginCode` / `bindTicket` / `access_token` / `state`；
  该目录不在 `log-redaction.drift.spec.ts` 的 `SCAN_ROOTS`。
- P2 残留：门禁扫描器对字符串拼接/间接变量/error 对象的漏报；hash/fallback/error
  getPhoneNumber 测试盲区；文档「未改 wechat」与 TDD 2 vs 3 tests 口径（**已在本批修正**）；
  `sign.guard.ts` raw debug、`error.service.ts` path query、operate-log url、SMS 手机号日志等既存面。

### 处置

| ID      | 内容                                                                                                                     | 状态                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| R1-3C-5 | `LoggerMiddleware` url 只记 path；query/params/body 全环境脱敏 + 共享 extraKeys；门禁纳入 middleware / crud / app-domain | 已完成（TDD，含 S3 / P1-4 复验） |
| R1-3C-6 | drift 扫描器漏报/误报（拼接、间接变量、error、pathname sanitizer）                                                       | 登记                             |
| R1-3C-7 | 微信单测 hash/fallback/axios error/getPhoneNumber 负向断言                                                               | 登记                             |
| R1-3C-8 | 其它认证面 URL/PII 日志（sign.guard raw、error.service path、operate-log、SMS）                                          | 登记                             |

### 实施记录（R1-3C-5）

- **文件**：`apps/server/apps/api/src/middleware/src/logger.middleware.ts`（url 只取
  `req.path`，缺失回退 `originalUrl.split('?')[0]`；query/params/body 去掉生产分支、所有环境
  脱敏；日志专用 extraKeys 不进全局 `DEFAULT_SENSITIVE_KEYS`；`phoneCode` 额外精确键整值掩码）、
  `apps/server/apps/api/src/middleware/src/__tests__/logger.middleware.spec.ts`（新增）、
  `apps/server/apps/api/test/architecture/log-redaction.drift.spec.ts`（`SCAN_ROOTS` 加
  `apps/api/src/middleware`，补 `url: req.originalUrl` / `body: req.body` 字段级断言）。
- **TDD 红 → 绿**：先跑新 spec，3 tests 全红（`url` 带
  `?access_token=LEAK_QUERY&code=LEAK_CODE`，query/params/body 原文进 logger）；实现后
  2 files / 6 tests 绿（logger middleware 3 + drift 3）。
- **门禁**：`pnpm -C apps/server types:check` 0 error；本批 3 文件 `oxfmt --check` / 定向
  ESLint 全绿；`lint:docs-refs` 400 篇活文档 0 条不存在引用、`lint:doc-ts` 161 个 ts 块 +
  6 个 json 块可解析、`lint:doc-budget` 7 个常驻文件均在预算内。
- **结论**：R1-3C-5 首轮可收口；S3 复验又发现 5 个键漏网，见下节补齐。**不声称** 3C 日志脱敏已全量收口（R1-3C-6/7/8 仍登记）。

### S3 复验补齐（R1-3C-5）

- **新发现**：`verifyCode` / `identifier` / `userName` / `reauthToken` / `resetToken` 仍原样进
  Request End body（info 级、14 天轮转）。`reauthToken` 在 start 腿只验不消费，日志读者可在
  300s 内改口令 / 绑 MFA；`resetToken` 不绑 device/sid，日志读者可重置口令。
- **修复**：logger 专用 extraKeys 补齐上述 5 键（仍不进全局 `DEFAULT_SENSITIVE_KEYS`）；
  `log-redaction.drift.spec.ts` 新增「敏感键清单只增不减」门禁（从源码数组读取，删任意键即红）。
  同批把认证面残留原文改 digest：`opaque.user.controller.ts` 的 MITM warn（userName）、
  `aliyun.sms.service.ts` 全部日志 / 错误路径（手机号）、`github` / `gitee` strategy 的 email
  （`maskEmail` → `digestLogIdentifier`，与 oauth service 既有口径一致）。
- **TDD 红 → 绿**：先红 7 条（middleware 1 / drift 键清单 1 / aliyun SMS 2 / opaque 1 /
  oauth strategy 2），实现后 5 files / 14 tests 绿（logger 3 + drift 4 + opaque 1 + sms 2 + oauth 4）。
- **门禁**：`pnpm -C apps/server types:check` 0 error；本批 10 文件 `oxfmt --check` / 定向 ESLint 全绿。
- **结论**：R1-3C-5 在 S3 复验后补齐；**仍不声称** 3C 日志脱敏全量收口（R1-3C-6/7/8 登记）。

### P1-4 DB / 审计面收口（R1-3C-5）

- **新发现（两条 DB 路径）**：`operate-log.decorator.ts` 的 `requestData` 直写 `request.body`
  未掩码，经 `SysLogOperateDTOSafe` 暴露给 `LOG.OPERATE.READ`（`change-password/finish`、
  admin `password/update/finish` 的 `{ finish, reauthToken }`）；`error.service.ts` 只用默认键
  掩码 body，`path: req.url` 带 query，`message/stack` 未清洗（TypeORM 唯一键 detail 可带 jti）。
- **修复**：敏感键清单下沉 `libs/utils/src/mask.ts`（`REQUEST_LOG_SENSITIVE_KEYS` +
  `maskRequestSensitiveFields` + `scrubSensitiveLogText`），logger / operate-log / error reporter
  共用并补 `finish`；`requestData` 写前掩码（`raw_*` 旁路列同样只接脱敏后数据），operate-log
  `url` 与 error `path` 都改 `req.path`；error 的 message/stack 清洗 `(jti)=(...)` 形态；
  drift 新增 identifier（`reauthToken` / `resetToken` / `identifier` / `userName` / `finish`）
  命中并修掉 `rate.service.ts` 的 rate-limit warn 原文；`SCAN_ROOTS` 扩到 `libs/crud/src`、
  `libs/app-domain/src`。
- **TDD 红 → 绿**：先红 4 条（operate-log 1 / error 1 / drift 仓库扫描 1 / 键清单 1）；
  实现后 8 files / 36 tests 绿（logger 3 + drift 4 + opaque 1 + sms 2 + oauth 4 + operate-log 1 +
  error 1 + utils mask 20）。
- **门禁**：`pnpm -C apps/server types:check` 0 error；
  9 个代码文件 `oxfmt --check` / 定向 ESLint 全绿；docs refs / doc-ts / doc-budget 通过。
- **结论**：stdout 与 DB / 审计面均已闭合；R1-3C-6/7/8 仍登记（扫描器语法级盲区 / 微信测试面 /
  其它分散 PII），不声称全量收口。

### P2 遗留登记（owner + reason + 判据）

| ID              | owner                        | reason（为什么不在本批）                                                                                        | 判据（何时可关闭）                                                                    |
| --------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| R1-3C-6（P2-1） | 3C 后续批次（Auth R1 owner） | 扫描器只认 logger 调用里的直接模板插值；拼接 / 间接变量 / error 对象需要语法级分析，超出本批 P1 的改动面        | 自测补「变量拼接 / 间接赋值 / error 对象」三类且各能红；仓库扫描仍 0 误报             |
| R1-3C-7（P2-2） | 微信 legacy 维护批次         | R1-3C-1 只改了出站日志与 `toLogPathname`；hash / fallback / axios error / getPhoneNumber 分支缺少负向断言       | 四类分支各补一条「日志不含凭据」断言并全绿                                            |
| R1-3C-8（P2-4） | 3C 后续批次（Auth R1 owner） | `sign.guard.ts` / `error.service.ts` / operate-log / SMS 分散在认证面与审计面，有的受全局默认键影响，需逐点设计 | 每个点改为 masked / 仅 path 输出并补定向单测；相关目录纳入 `SCAN_ROOTS` 后扫描 0 违规 |

## 2026-12-12 · R3-B0 指标与观测地基

### 交付

- 新增 `libs/observability`（Registry/metrics service/Auth 指标/标签白名单）；
  `prom-client` 走 catalog；`/internal/metrics` 默认不挂载，启用需 `METRICS_ENABLED=true`
  - `METRICS_TOKEN >= 32`，Bearer 鉴权、405、`Cache-Control: no-store`；nginx 对 `/internal/`
    `^~` 404 + 大小写兜底，`post-verify.sh` 把公网 404 当硬条件。
- 指标：登录尝试（method/realm/client_type/result）、40120-40124（code/scope）、RT reuse、
  authzVersion mismatch、policy cache、进程默认指标；标签只允许枚举，禁止 userId/jti/deviceId/IP/path。
- 接线：OTP/OPAQUE/微信登录日志、AuthAudit、authz.cache、JWT validator、refresh、client policy、
  socket；登录指标用 WeakSet 去重，4012x 只在抛出点计，避免双计。
- 门禁：server unit 236 files / 2068 passed + 1 skipped；metrics 集成 5/5；types 0；
  lint/workflow/post-verify/docs/lockfile/audit/boundaries 绿；本批 40 文件 format 绿。
- 未完成：`walnut_auth_sessions_active` 的 60s 采集未接；B1/B2 事件总线/清理指标未做；
  env-encrypted 的 `METRICS_*` 模板未写（需密钥所有者重加密）。
- 独立 Review 已派出；结论未回前不标记「已收口」。

### Review P1 修复（2026-12-12）

| 项                       | 修法                                                                                                                                                                      | 证据                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| OAuth 业务失败计 success | GitHub/Gitee 回调 catch 调 `markAuthLogFailure(req, errMsg)` 写请求级失败标记；`recordAuth` 把后到的 success 翻成 failure（指标+审计）；失败风控仍由 handler 采集，不重复 | `github.controller.ts` / `gitee.controller.ts` / `log.auth.shared.service.ts` |
| geo 查询失败丢登录样本   | 登录指标移到 `getLocationFromBaidu` 之前；geo 包 try/catch，失败只 `location=null`，不阻断审计/风控                                                                       | `log.auth.shared.service.ts`                                                  |
| policy cache 双计        | 读表异常只记 `error`，不再同时 `miss`；一次 lookup 一条样本                                                                                                               | `client-policy.service.ts` / spec                                             |

- TDD：新增 6 条红测先红后绿；定向 6 spec / 70 tests 绿；types 0；docs 门禁绿。
- 未跑 `auth.metrics.pg.int-spec.ts`（本机 PG/Redis 未启动），合并前由全量集成环境复验。
- `build:docs` 的 VitePress 渲染 + sitemap（含死链）通过；pagefind 仍为本机 runner 路径问题。

## 2026-12-12 · 调研收口：自建扫码 / 设备发现 / 无 WASM 密码

### 产出

| 文档                                                                | 结论                                                                                                                                       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `industry-research/self-built-qr-login-research.md`                 | 方案 B：Web ticket + admin realm 确认端 + 一次性 exchange code + SSE/轮询；ticket 只证明浏览器，不携带令牌；小程序 app-user 不扫 admin-web |
| `industry-research/nearby-device-one-click-login-research.md`       | 同机 Web→桌面端：loopback 只是通道；身份 = 桌面端密钥 + 原生确认 + 后端 ticket + Web verifier；深链降级；不自签名 TLS                      |
| `industry-research/miniapp-password-login-without-wasm-research.md` | 不做纯 JS OPAQUE；传统口令 + Argon2id（回退 scrypt）+ 限流/设备绑定/OTP step-up；与 admin OPAQUE 账号域隔离                                |
| `plans/self-built-qr-device-login-repo-assessment.md`               | 扫码只有百度占位；桌面 loopback 随机端口、无 CORS/PNA、无本地 API；可复用 Redis/session/AT/RT/loopback 代理                                |

### 所有者裁决

1. 自建扫码先服务 **admin-web**；扫码端必须 **admin realm**；手机 APP 扫码**新增 `admin-mobile`** clientType。
2. 设备发现只做 **Web/浏览器发现本机桌面端 + 一键登录**；不做 LAN 其他设备。
3. 小程序密码登录标识用 **手机号/邮箱**，不用 userName。
4. 不再依赖微信外部登录；微信代码 legacy/default-off。

### 下一步

- 实施计划已落盘：[self-built-qr-device-login-plan.md](./self-built-qr-device-login-plan.md)（含 K 前置、Q/D/M/H 批次、测试矩阵、开放决策）；独立 Plan Review 首轮发现 4 P0（H0 生成物/ErrorMap、admin-mobile 原生预认证、桌面确认展示数据可信、D2/D4 批次拆分）与 10 P1，修订中。计划明确：Auth 内核重构 K 是端点批次硬前置；H/Q0/M0a 无判定前置可先做；桌面一键登录 D 系列先可用，QR 手机扫码端依赖 admin-mobile。
- App realm 登录计划先修订 P0（native Risk/CAP、40137 ErrorMap）再实施 B2/B3/B4。
- 现有 Auth P1 修复（R2 设备/visitor、MFA/OPAQUE、R3 指标、40109）并行收口后复验。

## 2026-12-12 · 多路 Review 与修复批次（P1 收口）

### Review 结论

| 来源               | P0  | P1  | 关键项                                                                                  | 处置                                                  |
| ------------------ | --- | --- | --------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| R2-B 授权面        | 0   | 4   | device.read 无角色门、空闲设备写越权、CRUD/类级权限绕过覆盖门禁、ALS 系统通道 fail-open | S1 设备/visitor 修复；S2 门禁/ALS 修复                |
| Auth 内核          | 0   | 4   | MFA 首次绑定无再认证、OPAQUE 无账号级限流、生产 force 开关缺失、失败日志原标识          | S3 MFA/OPAQUE/日志修复                                |
| 多端/微信          | 0   | 4   | visitor 可读监控/日志 PII、SSE 进程内、loopback 无发现能力、40109 死锁                  | S1 visitor；S4 40109；SSE/loopback 进 QR/设备计划前置 |
| R3-B0 指标         | 0   | 2   | OAuth 业务失败计 success、地理查询失败丢登录样本                                        | S5 指标修复                                           |
| App realm 登录计划 | 2   | 8   | 真实小程序被 Risk/CAP 拦、40137 未进 ErrorMap；设置键/规范化/密码读取/reauth/i18n/审计  | Plan 修订 Agent                                       |
| 测试基建           | 0   | 1   | 30/33 auth api-spec 收集期失败，test:security 实际未跑                                  | 测试基建 Agent                                        |

### 修复批次（并行，未 commit / 未 push）

| 批次 | 范围                                                                                             | 文件面                                                   |
| ---- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| S1   | 设备 read/lock/ban 角色门、空闲设备 scope、visitor 授权、recoverMine SYS_USER、monitor active 行 | device/deleted/permission.guard/monitor/log/user + tests |
| S2   | CRUD/类级权限覆盖门禁、PREEMPTION 限制、ALS systemChannel fail-closed                            | permission-coverage/authorization-matrix/als + tests     |
| S3   | MFA 首次绑定 reauth、备用码耗尽 mfa_setup、OPAQUE 账号级限流、日志摘要、OTP 锁定/SMS bizId       | mfa/opaque/failedLogin/otp + tests                       |
| S4   | 40109 自愈、过期 RT 行过滤、显式 observe 开关                                                    | refresh.repo/admin/miniapp/env + tests                   |
| S5   | OAuth 失败指标、geo 查询旁路、policy cache 单样本                                                | log.auth/oauth/policy + tests                            |
| T1   | auth api-spec 收集失败根因与守护                                                                 | test helper/config + docs                                |

- **T1 根因（2026-12-12）**：不是 OPAQUE，而是 Vitest 5.1.2 默认 `fsModuleCache` 的毒缓存：
  `node_modules/.vitest-cache/_manifest-server-*.json` 把 `session-management.api-spec.ts` 的旧转换产物
  固化到一个已无链接指向的孤儿 peer 变体（`vitest@5.1.2_@types+node@26_...`），worker 实际跑另一变体，
  `describe` 的 runner 状态未初始化 → `runner.config` undefined。修法：integration config 关闭
  `fsModuleCache`；`auth-login.ts` 的 OPAQUE 改惰性 `await import` + `await ready`（行为不变）；
  补 collect 守卫 spec；清理临时探针 config。**已完成**：integration/e2e config `fsModuleCache:false`，
  `auth-login.ts` 惰性 `await import()` + `await ready`，新增 `auth-login.api-spec.ts` 收集守卫；
  临时 probe config/插桩全部清理；session-management 单跑 5 passed，3 auth spec + wechat-login + 守卫
  5 files / 40 tests 绿；types 0；格式/ESLint 绿。

修复完成后统一复验：定向测试 + types + docs 门禁。

### S3（Auth 内核 P1）实施结果

- **状态**：已完成（工作区，未 commit / 未 push）。
- **修复**：MFA 首绑/换绑统一走 `MFA_ENROLL` 一次性 reauth ticket（TOTP generate/bind、WebAuthn
  register options/verify），reauth 四端点补 `MFAFree` 解首绑死锁；`reauth/otp/*` 改挂 OTP
  通道开关（OPAQUE 关闭 + OTP-only 登录仍可取票首绑）；备用码耗尽 / 停用最后一个因子时同事务
  回落 `sys_user.mfa_setup`；OPAQUE `login/start` 10/60s（handshake）、`login/finish` 4/60s
  （签名验算），超限 42901，专用 metadata key 不污染全局 realIp 桶；identifier 硬拒绝只在
  finish 且按 identifier+来源 IP（全局 count 只告警/CAP）；failedLogin / GitHub / Gitee /
  opaque.user.service 的原始
  登录标识改 `digestLogIdentifier`；OTP 发新码清失败计数、SMS 错码保留 bizId 到重试上限。
  admin `/mfa-required` 两个弹窗接入 reauthModal（口令 / OTP），E2E J6/J10 与协议 client 同批接线。
- **TDD**：先写失败断言再实现，相关定向 spec（mfa / otp / opaque / security）+ 架构 drift 全绿；
  真实 HTTP 闭环 `user-mfa` / `sensitive-totp` / `authz-p0` / `opaque-admin` / `reauth-forgot-password`
  全绿（含 OPAQUE 关闭 + OTP-only 登录 → reauth/otp 取票 → MFA 首绑）；`opaque-admin` 用例间清
  login 限流桶并恢复登录态，避免 42901 / 级联 40112。限流回归覆盖「13 个不同账号 login/start
  不 42900、同账号 finish 第 5 次 42901」。
  `pnpm -C apps/server types:check` / admin / e2e types 全绿。
- **S3-3 已收窄到 identifier + IP**：硬拒绝只在 `login/finish`（start 只靠 10/60 throttle），
  只接收凭据校验失败（口令错误/未知用户）；auth guard 只转发显式标记，匿名 handshake /
  client-error / 协议参数错误 / 限流本身不计。全局 identifier count 只告警/CAP，不直接硬拒；
  IP A 的 5 次错口令只锁 IP A，IP B 受害者仍可登录（同一 IP 仍锁）。OTP 重置/reauth 成功、
  管理员改密/清密后清零；device/IP 维度计数保留。
- **遗留**：S3-2 `openapi.json` / api-types 未重生成（并行 DTO 在途）；S3-3 剩余：官方客户端
  口令错误走匿名可伪造的 `login/client-error`，因此不计入锁定 —— 账号锁定只覆盖能到达 server
  finish 校验的凭据失败；S3-4 动态限流仍是进程内存储（多副本前按 `libs/throttle` 约束处理）。

### S1 · 设备/visitor 运行时越权收口（2026-12-12）

- `device.controller.ts`：read/lock/unlock/ban/unban 补 `@HasRole([root, developer, admin], OR)`；
  `device.service.ts` by-id 写读取**全部** `left=false` 行逐个 `isUserInScope`，空闲设备要求
  root/developer/admin；`monitor.user.repo` 新增 `findActiveUsersByDeviceId`（去重/排序/缺行跳过）。
- `permission.guard.ts` visitor 分支：后缀白名单只是上限，还必须由 effective 权限集实际授予
  （复用 matcher，AND/OR 一致）；monitor/user、monitor/server、log.auth、identity/user 补 `VisitorDeny`。
- `deleted.service.ts recoverMine`：SYS_USER 快照复用 `assertCanManageSnapshot` 高角色门。
- TDD 红→绿：visitor-semantics 5/5、device.api-spec 13/13、deleted.api-spec 8/8、设备 scope 真实 PG
  21/21、authorization-matrix 12/12、architecture 22 文件/169 用例、相关单测 229/229；types 0。
- R2 计划 decision #6/R2-16 已改为真实边界（read/lock/ban 有角色门，不再声称 list/read 由角色门兜底）。

### S4 · 40109 死锁与显式 observe（2026-12-12）

- **根因**：`findActiveByDeviceIdAndUserId` 不过滤 `expired_at`，过期未 purge 行挡住新登录；
  admin 启动恢复失败 / signout 失败只清本地，RT cookie 仍现役，下次登录恒 40109，客户端无自愈。
- **Server**：现役判定加 `expiredAt > now`；`findActiveByUserIdAndClientType` 同步；新增
  `revokeExpiredByDeviceIdAndUserId`，登录写腿在 duplicate 判定后、INSERT 前撤销同维度过期行；
  未过期现役行仍按 `on_new_login=reject` 返回 40109。
- **Admin**：新增 `duplicateAuth.ts` 单飞自愈器；40109 → best-effort signout 撤 RT → `Signout(false)`
  清本地回登录 → 提示「已结束本设备旧会话，请重新登录」；`_duplicateAuthRetried` 防递归。
- **Miniapp**：40109 同样 best-effort signout + 清 AT/RT + reLaunch；WeChat/OPAQUE 登录映射同文案。
- **Env**：`env-encrypted` 三环境显式 `AUTH_CLIENT_ENFORCE=0` / `AUTH_REALM_ENFORCE=0`（observe，
  dotenvx 加密、`.env.keys` 未改），注释写明观察后切 1、回滚改 0；`env-local` 同值。
- **TDD/门禁**：repo/shared 红→绿，server refresh 68、admin 30、miniapp 195+1 skip；
  boundaries / 定向 ESLint / oxfmt / admin+miniapp types 绿；server types 本批文件 0，全仓受并行
  device/T1 在途文件影响。
- **未改**：默认 `onNewLogin=reject` 策略；真实未过期同设备会话仍按产品策略 40109，客户端自愈后重登。

### 架构暂停线（2026-12-12）

所有者指出「反复 review 仍出问题」的根因是 Realm/端/会话/授权判定点分散。已派三路只读调研：
现有判定点测绘、Sa-Token/Nest Guard/DI 设计、重复问题根因聚类。**在 `AuthContext` +
`RealmGuard` + `AuthPolicyService` 目标架构定稿前，暂停 B2/B3/B4 登录改造与自建扫码/
设备发现的新实现批次**；只保留 S1-S5/T1 的 P1 止血。定稿后先做架构迁移批次，再恢复功能批次，
避免新端点继续复制旧的散判定模式。

### 架构调研进展（A1/A2 已落盘，A3/K 在途）

- [auth-enforcement-architecture-review.md](../review/backend/auth-enforcement-architecture-review.md)（840 行）：
  - 判定点不缺，缺的是「判定点归属的唯一性」；同一语义在 4–10 个位置各实现一次，输入/默认/失败模式不同。
  - 8 个根因：无单一 AuthContext、默认不安全开关面、元数据覆盖靠豁免、多份 session 表示、
    权限与数据权限双源、handler/service 补丁式判定、Guard 顺序/双实例、测试客户端与真实端不一致。
  - 先收口：`access-payload.validator` → AuthContext；登录签发 realm×client 一次判定；
    `AuthorizationDecisionService` 合并 root/visitor/permission。
- [auth-enforcement-architecture-research.md](../industry-research/auth-enforcement-architecture-research.md)（1213 行）：
  - 推荐 **方案 A**：保留多 Guard，新增请求级 `AuthContext` + 只做 realm/client 准入的 `RealmGuard`
    - 只做准入策略的 `AuthPolicyService`；不合并成单一巨型 `AuthGuard`。
  - `RealmGuard` 在 `JwtAccessGuard` 之后、Risk/CAP/MFA 之前：先判 AT/会话/RT 身份自洽（40121），
    再判端点 realm/client 允许集（40122）；realm 由服务端签发的 clientType 推导，请求声明只用于匿名入口白名单。
  - 默认拒绝 = CI 静态覆盖门禁 + 运行期 fail-closed；`Permission`/`Role` 迁全局管线放 P5。
  - 实施顺序 P0 上下文/中间件 → P1 JWT facts + RealmGuard observe → P2 `@RequireRealm/@RequireClientType`
    → P3 `AuthPolicyService` → P4 EnforceAll → P5 Permission/Role 全局化。
- [auth-repeated-findings-root-cause.md](../review/backend/auth-repeated-findings-root-cause.md)（538 行）：8 根因聚类
  - 重复问题表 + 复发机制；结论 **S1-S5 是止血，不是收口**，K 落地前继续加端点/端/策略/测试都会复制旧模式。
- K 重构计划已落盘并完成首轮 Review 修订：[auth-kernel-refactor-plan.md](./auth-kernel-refactor-plan.md)
  （K0–K6，5 张 Mermaid）。Review 的 5 个 P0 已修：
  1. subject 只存原始事实；`isRoot/isVisitorOnly/effective 角色集` 移入 `AuthContextMemo`（libs/guards，
     AuthorizationProvider 单次计算，fail-closed，不回退 AT）。
  2. `AuthPolicyService` 移到 `libs/auth/src/modules/admission`，guards 通过 AuthModule 注入；补无环证明/drift。
  3. 新增 **K3.5 元数据回填**（全 handler 补 Public/AuthenticatedOnly/RequireRealm/RequireClientType，
     覆盖报告+豁免表绿；K4 只删手写准入+enforce）。
  4. `@AuthenticatedOnly` 只给明确两端共用自助端点；admin 默认 `@RequireRealm('admin')`；逐个 owner/reason/expiry。
  5. K0/K1 硬默认 observe，不读旧开关推导 mode；K2 起显式设置；all/default-deny 生产闸要求 coverage OK。
     K2 解锁 B2/B3/B4，K4 解锁 QR/device。Plan Review 复验中。

### K0 · AuthContext 骨架（已完成，零行为变化）

- 新增 `libs/types/src/walnut-admin/auth-context.d.ts`、`libs/auth/src/modules/context/{auth-context.writer.ts,module,index}`、
  `apps/api/src/middleware/src/auth-context.middleware.ts`、`libs/guards/src/interceptors/request/auth-context-finalize.interceptor.ts`；
  修改 types reference/express.d.ts、auth.module、middleware.module、app.module、guards barrel、device.guard。
- 零行为证据：仅 middleware 创建 `req.auth`；没有 guard 读取 `req.auth` 做判定；`stage` 恒 pre-auth，
  finalize 的 40101 断言只在 post-auth 生效（K1 才写 stage）；DeviceGuard 只在原本 `return true` 路径追加 device facts。
- 门禁：定向 5 spec / 60 tests；全量 server 单测 249 文件 / 2183 passed + 1 skipped；types / lint:dts /
  boundaries / 本批 ESLint / oxfmt 全绿。未 commit / 未 push。

### K1 · JWT facts + RealmGuard observe（已完成，零行为变化）

- `access-payload.validator` 新增可选 `onFacts`，成功返回前产出 payload/deviceId/sessionId/session/realmFacts；
  `consistent = realm 相等 && (ct 相等 || shareToken 同 realm)`；返回值与 401xx 顺序不变。
- `jwt-access.strategy` 写 subject（仅原始事实）/session/realmFacts，最后推进 `stage=post-auth`；
  写入顺序 session→realmFacts→subject→stage，半写入不改变认证结果；`req.auth` 缺失 no-op。
- 新增 `libs/auth/src/modules/admission/{auth-policy.service,module}`（纯 entry/access PDP，不 import guards）与
  `libs/guards/src/guards/realm.guard.ts`（所有 HTTP 分支 return true，只读 `req.auth`，只记
  `metadata_missing`/`would_deny` 指标）；注册在 JWT 之后、post-auth Risk/CAP 之前。
- 指标：`walnut_auth_admission_observe_total{stage,reason,decision}`、`admission_would_deny_total{code}`、
  `admission_context_missing_total{stage}`；标签只枚举。
- 门禁：定向 9 files / 103 tests；全量 server 单测 **256 文件 / 2248 passed + 1 skipped**；
  architecture 24 files / 194 passed；types / boundaries / madge（无环）/ ESLint / oxfmt 全绿。
  零行为证据：RealmGuard 全分支 return true；K1 无 handler 声明元数据，只产生 `metadata_missing` allow；
  未读 `AUTH_ADMISSION_MODE`，未从旧开关推导 mode。未 commit / 未 push。

## 2026-12-15 · Auth 权限模块全量审计与夜间加固

### 范围与前置

- 输入：[总计划](./auth-module-audit-plan.md)、[行业调研](../industry-research/auth-module-architecture-research-2026-12-15.md)；输出：[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)、[遗留台账](./auth-module-audit-2026-12-15-ledger.md)、[决策记录](./auth-module-audit-2026-12-15-decisions.md)、[评审快照](../review/backend/auth-module-audit-2026-12-15.md)。
- 基线：分支 `feat/auth-module-audit`，起点 `95719150`（`main` 合并提交）；**改动已分 34 个细粒度 commit 提交到本分支（`95719150..d05fafc2`）**，工作区干净、未 push，待所有者复核。
- 范围：四路只读审计（服务端认证内核、服务端授权与系统域、OAuth/Google 事务、客户端/测试/文档）→ Round 1 / Round 2 修复 → 独立复审修复 → 并发竞态修复 → 文档留痕。
- 边界：静态审计 + 隔离测试 PG/Redis + 真实 NestJS 子进程/HTTP；未做生产部署；未使用真实微信/OAuth 供应商凭证；未对在用 `env-local` 跑 `setup-env`；未 FLUSH 开发 Redis DB0。执行跨 2026-12-15 夜间至 2026-12-16 凌晨（文件名与本节日期按 2026-12-15 对齐）。

### 阶段表

| 阶段        | 内容                                                                                                              | 执行           | 状态                        | commit                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------- | -------------- | --------------------------- | ---------------------- |
| R1-A        | 服务端认证内核：`BE-02/05/06/07/10/11/12/13/16/17` + duplicate provider                                           | Agent          | 已完成                      | 已提交（分批见时间线） |
| R1-B        | 服务端授权与系统域：`BE-01/04/09/15`                                                                              | Agent          | 已完成                      | 已提交（分批见时间线） |
| R1-C        | OAuth/Google 事务：`BE-08/18`                                                                                     | Agent          | 已完成                      | 已提交（分批见时间线） |
| R1-D        | admin 客户端：`CL-04/05/06/14` + `MfaVerified` cleanup                                                            | Agent          | 已完成                      | 已提交（分批见时间线） |
| R1-E        | 小程序客户端：`CL-07/08`（真实 `/auth/permissions`、页面守卫、40122 保留会话）                                    | Agent          | 已完成                      | 已提交（分批见时间线） |
| R2-A        | seed 权限对账：`BE-03`（最小权限矩阵、AuthPolicy 菜单、i18n、parity drift spec）                                  | Agent          | 已完成                      | 已提交（分批见时间线） |
| R2-B        | admin 策略 / 会话 / MFA UI + roleMode 切换：`CL-01/02/03/11`                                                      | Agent          | 已完成                      | 已提交（分批见时间线） |
| R2-C        | 边界与真实场景测试：`TS-01/03/04`；4 个边界 API spec 入 `test:security`；真实场景 23/23 两轮                      | Agent          | 已完成                      | 已提交（分批见时间线） |
| R2-D        | 文档过期清理（旧活文档）                                                                                          | D2 并行 Agent  | 已完成（含最终文档补记）    | 已提交（分批见时间线） |
| R2-E/Review | 独立复审 `REV-*` 修复与收口；延后架构项入 ledger                                                                  | Agent          | 复审修复完成；遗留入 ledger | 已提交（分批见时间线） |
| Concurrency | 并发竞态：用户级事务 advisory 锁 `lockUserSessionScope`；revoke-all / 按 sid 踢 vs refresh 3 轮并发通过           | Agent          | 已完成                      | 已提交（分批见时间线） |
| Docs D1     | implementation / ledger / decisions / review / plan 回填 / worklog / index / sidebar                              | Docs Agent D1  | 已完成                      | 已提交（分批见时间线） |
| Real-env    | 真实环境验证：隔离 PG/Redis + 构建 server/admin Playwright + miniapp DevTools；发现并修复 monitor 幽灵行/缺失文案 | Agent          | 已完成（2026-12-16 凌晨）   | 已提交（分批见时间线） |
| Test-infra  | OTP 配额隔离 helper `otp-abuse.ts` 接入 OTP specs；wechat 旧迁移回放前清理 `sys_log_auth`                         | Agent          | 已完成                      | 已提交（分批见时间线） |
| Docs Final  | 最终读数 / 真实环境 / 测试基础设施补记；docs 门禁复跑                                                             | 最终文档 Agent | 已完成                      | 已提交（分批见时间线） |

### 时间线

| 时间                   | 事件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 傍晚        | 四路只读审计启动；总计划与行业调研落盘；`auth:manifest` 初版读数为 `handlers=243`、`missing=0`、`allZero=true`（generatedAt `2026-12-15T18:21:38.855Z`，最终读数见下）                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-15 夜间        | Round 1 R1-A..R1-E 落地：认证内核/授权/OAuth/客户端修复；server 定向单测与边界 API spec 逐步转绿                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-15 深夜        | Round 2 R2-A seed 对账、R2-B admin 策略/会话/MFA UI、R2-C 边界与真实场景测试落地；真实场景 23/23 连续两次通过                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-16 凌晨        | 独立复审 `REV-*` 修复；并发竞态用用户级 advisory 锁修复并 3 轮通过；server/admin/miniapp/contract/seed 门禁读数收口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-16 03:0x–03:1x | 全量 `test:integration` 后台启动（初版快照未记通过，最终收口见下）；D1 文档留痕、索引与 sidebar 登记完成                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-16 凌晨        | 真实环境验证：隔离 PG `walnut_admin_overnight_ui_*`（5432）+ Redis DB14 unique prefix，26 migration + 全量 seed（`app_setting` 24 行/每 key）；构建 server 3000 + admin dev 3100（HTTPS self-signed）；Playwright chromium 经 OPAQUE + 真实 TOTP MFA 登录 home；`/system/auth-policy` 8 行 + 可编辑抽屉、`/me/basic` payload 无 `userName`、`/me` MFA 状态与会话弹窗通过；visitor-only 账号各只读页显示只读提示且无被拒 API/40105；截图 `/tmp/auth-ui-verify/`；清理：进程停止、库 drop、Redis 147 测试键清除留 1 基线键、dev DB0 858→858                                                                                     |
| 2026-12-16 凌晨        | miniapp：`pnpm --filter @walnut/miniapp dev` 编译通过（首次约 87.7s）后停止；微信开发者工具 CLI 已登录，`test:weapp` 10/10（8 个真实 DevTools automator 测试）通过；DevTools 退出、端口释放                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-16 凌晨        | 真实环境发现并修复：`POST /app/monitor/user/state` 新浏览器匿名心跳写入空白 `device_id` 幽灵行、真实设备心跳撞 `uq_monitor_visitor` 报 40000 → `AppMonitorUserService.updateState`/repo 空白 deviceId no-op + 按 visitorId 条件收养幽灵行 + 跨设备仍 40099（+10 单测，2917→2927）；seed `sys_locale` 补 `security.verify.title1`/`security.bind.title1`/`app.auth.other.google` zh/en（2280→2286）；`i18n.generated.d.ts` 补 `auth.profileFieldNotEditable`（`contract:i18n` 通）；`auth:manifest` 重生成（generatedAt `2026-12-15T19:55:49.208Z`，digest `b429063a…`）；决策 D-13，启动期 settings-cache null 告警登记 AU-25 |
| 2026-12-16 凌晨        | 测试基础设施：新增 `test/api/helpers/otp-abuse.ts`（`clearOtpSendQuota`）接入 OTP 相关 specs；`wechat-login.api-spec.ts` 旧迁移回放前清理旧 CHECK 值集之外的 `sys_log_auth` 行；全量 `test:integration` 收口 **123 文件 / 1143 通过 + 1 跳过 / 1144 总计，exit 0，约 1091s**；隔离库 drop、Redis 941 键清理残留 0、dev DB0 858→858（未 FLUSHDB）                                                                                                                                                                                                                                                                              |
| 2026-12-16 凌晨        | D2 旧活文档清理 + 最终文档补记（读数/真实环境/测试基础设施）落盘；docs 门禁复跑通过；**无 commit / 无 push**，待次日 Owner 复核后提交                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-16 09:33–10:05 | 按依赖拆成 34 个细粒度 commit（`5e21fd4a`..`d05fafc2`）提交到本分支，工作区干净；未 push，待次日 Owner 复核；`17e6a145` 重生成 `auth:manifest`（AU-21 关闭），`5e21fd4a` 修正 contract `token.ts` 注释（AU-10 关闭）                                                                                                                                                                                                                                                                                                                                                                                                          |

### 决策记录

1. **OTP 注册域由可信载体决定 + `adminSignup` 默认关闭**：拒绝请求自报 `clientType` 切 admin 域；seed 显式写 `adminSignup:0` 并由 `check-seed` 校验。
2. **身份 `status/verified` 统一不变量**：各登录通道统一判据；禁用/未验证身份不签发会话，重置路径静默不发码并在 finish 复核。
3. **目标保护按绑定角色、操作者按有效角色**：绑定 root/developer 的目标即使切到低权角色仍受保护；操作者权限按有效 roleMode/currentRole。
4. **生产禁止 observe + 唯一显式豁免**：`AUTH_ADMISSION_MODE` 为 observe/未设置时生产启动失败，`AUTH_ALLOW_OBSERVE_IN_PROD=1` 仅作临时观察/回滚窗口。
5. **入口策略 fail-closed + Refresh 三态错误**：策略读取失败以 `policy_read_failed` 拒绝；Redis 读失败返回 40101 且不撤销 RT/不删会话/不轮换。
6. **seed 最小权限矩阵 + 可见 AuthPolicy 菜单**：admin 只读策略、developer 可更新，visitor 派生只读、root 不写显式 junction，parity drift spec 机械对账。
7. **契约常量下沉 `@walnut/contract`**：visitor 只读后缀/判定与新增路由常量单源并更新快照。
8. **用户级事务 advisory 锁串行化会话写链**：锁序固定「advisory 用户锁 → RT 行锁」，正确性优先于同用户并发写吞吐。
9. **架构类延后项带触发条件登记**：事务 helper 统一、OAuth 编排去重、有效角色 loader、真实场景夹具拆分等入 ledger（AU-01..04），不夜间强行重构。
10. **所有者复核前不 commit / 不 push**：所有改动留工作区，待次日确认后再拆分提交、跑最终门禁。
11. **真实环境验证发现（monitor 心跳幽灵行与缺失文案/i18n 类型）**：空白 deviceId 心跳 no-op，历史幽灵行按 visitorId 条件收养，跨设备不匹配仍 40099；补齐 seed 文案与 `i18n.generated.d.ts` 并由 `contract:i18n`/`lint:seed` 钉住（D-13）。
    （完整背景/选项/影响/可逆性见 [决策记录](./auth-module-audit-2026-12-15-decisions.md)。）

### 遗留登记

> 完整表（含 owner、触发条件、既有 `W/R1/N12/R2` 交叉引用）见 [遗留台账](./auth-module-audit-2026-12-15-ledger.md)；以下为代表项。

| ID    | 来源                | 级别 | ROI | 处理                                | 原因与触发条件                                                                                                     |
| ----- | ------------------- | ---- | --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| AU-01 | REV-ARCH-03         | P2   | 中  | 下批                                | 事务 + after-commit helper 未集中；触发：新增跨存储写路径或同类缺陷复发                                            |
| AU-02 | REV-ARCH-04         | P2   | 中  | 下批                                | OAuth 编排/legacy 方法重复；触发：新增 provider 或维护 legacy 方法                                                 |
| AU-03 | REV-ARCH-07         | P2   | 中  | 下批                                | 有效角色 loader/记忆化未统一；触发：重复计算成为热点或新增角色判定点                                               |
| AU-04 | REV-ARCH-15         | P2   | 中  | 下批                                | 真实场景 seed 夹具约 1900 行待拆分；触发：新增场景或维护成本上升                                                   |
| AU-06 | BE-14               | P2   | 中  | 下批                                | 共享 Redis 限流/节流存储未集中；触发：多副本部署或限流一致性要求                                                   |
| AU-12 | CL-12 / W-23        | P1   | 高  | 下批                                | 小程序凭据仍 wx storage 明文；触发：真机/安全评估或 W-23 排期                                                      |
| AU-14 | CL-09               | P2   | 中  | 下批（待产品决策）                  | 桌面 QR 深链回产品形态未定；触发：所有者确认深链方案或桌面端发版需求                                               |
| AU-16 | Q-App               | P1   | 中  | 下批                                | 小程序扫 app realm Web 二维码未开始；触发：产品确认入口与排期                                                      |
| AU-18 | R3-B3/B4            | P1   | 中  | 下批                                | 多副本前置与运维演练未实施；触发：多实例部署或上线排期                                                             |
| AU-21 | 收口                | P2   | 中  | 本轮已重生成；commit 前有改动再重跑 | monitor 修复后已重生成 `auth:manifest`（`b429063a…` @ `2026-12-15T19:55:49.208Z`）；再改 controller/DTO 时重跑     |
| AU-22 | 验收                | P2   | 中  | 下批                                | 真机/DevTools/Electron 深链/LNA 等人工证据缺口；触发：发版前人工验收排期（admin 浏览器 + miniapp DevTools 已补验） |
| AU-23 | TS-02 / TS-05..07   | P2   | 中  | 下批                                | 审计测试类观察项，计划 §1.3 登记；触发：后续测试批次逐条核对或发版门禁要求                                         |
| AU-25 | 真实环境 · 启动日志 | P3   | 低  | 下批                                | 新库首次启动 bootstrap 预热前 settings cache null 告警，预热后正常；触发：新库首启告警收敛或启动日志零 warn        |

### 门禁记录

- **服务端**（2026-12-16 凌晨收口快照）：`types:check` 通过；unit **307 文件通过 + 1 跳过（308） / 2927 用例通过 + 2 跳过（2929）**（monitor 修复 +10；此前 2917）；`test:security` **24 文件 / 198 用例通过**；`server-e2e` default **6 文件通过 / 5 跳过，58 通过 / 46 跳过**；真实场景 **23/23 连续两次**；admin-native **13/13**；app-password **9/9**；all **65 通过 / 39 跳过**；default-deny **63 通过 / 41 跳过**；entry **68 通过 / 36 跳过**；server build 通过；`auth:manifest` 最新（monitor 修复后重生成）`handlers=243` / `controllers=55` / `missing=0` / `allZero=true` / `generatedAt=2026-12-15T19:55:49.208Z` / `sourceDigest=sha256:b429063aabfb0ef1b0cf8fbf80da8d3c48066659354f122aaa920e5314de37ea`（旧读数 `ed4c93c5…` @ `2026-12-15T18:21:38.855Z`）；`contract:permissions` **119 权限点通过**；`contract:routes` **55 controllers / 243 routes / 190 constants 通过**；`contract:coverage` **220=220 通过**；`contract:i18n` 通过；seed 重放 `sys_menu=187`、`sys_role_menu=230`、`sys_locale=2286`（原 2280 + 真实环境补录 6 行），`app_setting` 含 `adminSignup:0`；`lint:seed` 通过。
- **客户端 / 契约**（2026-12-16 凌晨收口快照）：admin **24 文件 / 198 用例通过**，types/build 通过；miniapp **37 文件 / 403 用例通过**、runtime **5/10**、types/lint/build 通过、主包 **1260.3 KB / 2048 KB**；contract **7 文件 / 132 用例通过**、types/routes/coverage/i18n 通过、快照已更新。
- **全量 `test:integration`（最终收口）**：**123 文件 / 1143 通过 + 1 跳过 / 1144 总计，exit 0，约 1091s**；隔离 PG 库已 drop；本轮 Redis 键 941 个清理、残留 0；开发 Redis DB0 858 → 858（未 FLUSHDB）。03:1x 后台初跑不记通过，以本最终读数为准。
- **真实环境验证（2026-12-16 凌晨）**：
  - admin：隔离 PG `walnut_admin_overnight_ui_*`（5432）+ Redis DB14 unique prefix；26 migration + 全量 seed（`app_setting` 24 行 / 每 key 一行）；构建 server 3000 + admin dev 3100（HTTPS self-signed）；Playwright chromium 经 OPAQUE + 真实 TOTP MFA 登录 home；`/system/auth-policy` 8 行 + 可编辑抽屉（reason/version/fields）、`/me/basic` payload 无 `userName`、`/me` MFA 状态（TOTP enabled + WebAuthn bound）与会话弹窗通过；visitor-only 账号登录（无 MFA）后 auth-policy/user/device/log auth 页面显示只读提示且无被拒 API/40105；截图 `/tmp/auth-ui-verify/`；清理：进程停止、库 drop、Redis 147 测试键移除留 1 基线键、dev DB0 858→858。
  - miniapp：`pnpm --filter @walnut/miniapp dev` 编译通过（初始构建约 87.7s）后停止；微信开发者工具 CLI 已登录，`test:weapp` 10/10 通过（含 8 个真实 DevTools automator 测试）；DevTools 退出、端口释放。
  - 真实环境发现并修复：monitor 心跳幽灵行 40000（空白 deviceId no-op + 按 visitorId 条件收养幽灵行 + 跨设备仍 40099，+10 单测）；seed 缺失 `security.verify.title1`/`security.bind.title1`/`app.auth.other.google`（zh/en，2280→2286）；`auth.profileFieldNotEditable` 补进 `i18n.generated.d.ts`（`contract:i18n` 通过）；决策 D-13。
- **测试基础设施**：新增 `apps/server/apps/api/test/api/helpers/otp-abuse.ts`（`clearOtpSendQuota`）接入 OTP 相关 specs（`otp.api-spec.ts`、`otp.app-realm.api-spec.ts`、`identity-status-and-signup.api-spec.ts`、`reauth-forgot-password.api-spec.ts`、`mobile-app-sign.api-spec.ts`、`auth-client-policy-realm-gate.api-spec.ts`、`device.miniapp-contract.int-spec.ts`）；`wechat-login.api-spec.ts` 旧迁移回放前清理旧 CHECK 值集之外的 `sys_log_auth` 行；此后全量 integration 收口通过。
- **文档门禁**（D1 收口时实测）：`lint:docs-refs` 通过（372 篇活文档、0 失效引用）；`lint:doc-ts` 通过（129 ts 块 + 5 json 块）；`lint:doc-budget` 通过（7 个常驻文件均在预算内）；`lint:adr` 通过（42 篇 ADR）；触碰的 10 个文档/配置 `oxfmt --check` 通过；`build:docs` 通过（VitePress 死链门禁 + pagefind，309 个 HTML 文件 / 307 页索引，约 120s）。
- **最终文档门禁（最终文档补丁后复跑）**：`lint:docs-refs` 通过（372 篇活文档、0 失效引用）；`lint:doc-ts` 通过（265 篇活文档、129 ts 块 + 5 json 块）；`lint:doc-budget` 通过（7 个常驻文件均在预算内）；`lint:adr` 通过（42 篇 ADR）；6 个触碰文档 `oxfmt --check` 通过；`pnpm --filter @walnut/docs build` 通过（VitePress 死链门禁 + pagefind，309 个 HTML 文件 / 307 页索引，77.53s，末次复跑 79.59s）。
- **未执行 / 未声称**：无生产部署；无真实微信/OAuth 供应商凭证联调；无真机验收证据（admin 浏览器 Playwright 与 miniapp DevTools 已验证，真机仍未做，AU-22）；本分支已提交 34 个 commit（`95719150..d05fafc2`）、**未 push**；`prepush` / `openapi:check` 等最终门禁由次日 Owner 复核后的推送/合并流程执行。

## 2026-12-16 · 所有者决策确认与 Round 2 工作区波次

### 范围与前置

- 输入：2026-12-15 夜间审计交付物、[realm 能力矩阵统一计划](./auth-realm-capability-unification-plan.md)、
  [WXWebAssembly spike](./miniapp-wxwebassembly-cap-opaque-spike.md)、
  [Auth 策略中心调研](../industry-research/auth-policy-engine-research-2026-12-16.md)、
  [多实例就绪评估](./auth-multi-instance-readiness.md)。
- 基线：分支 `feat/auth-module-audit`；历史审计批次已提交 `95719150..d05fafc2`（未 push）；
  **Round 2 代码 + 文档改动在当前工作区、未 commit / 未 push**，待所有者复核。
- 本次文档批次边界：只改 `apps/docs` 文档、侧边栏与索引；不修改应用源码、不 commit / push；
  记住我调研文档由并行 agent 负责，本批不创建占位、不登记不存在的文件。

### 阶段表

| 阶段             | 内容                                                                                                                            | 状态                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 决策确认         | 所有者批准 D-01..D-13（D-01 按新注册策略修订）并给出 2026-12-16 决策（O-01..O-09）                                              | 已完成（记录于 decisions）   |
| Round 2 代码波次 | CAP/Lock 原生 deviceId、Redis throttler、session DTO 设备信息/lastActive、WebAuthn 列表/解绑、miniapp 存储加密、desktop QR 深链 | 工作区已实现，待复核 / 提交  |
| ADR 与文档接线   | ADR 0043 / 0044 / 0045、plans / research sidebar 与索引、移动端真机验收清单、permissions 文档同步                               | 已完成（worklog 落盘即本次） |
| 文档门禁         | `lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `lint:adr` / `docs build` / oxfmt                                        | 待回填（见下方门禁记录）     |

### 时间线

| 时间              | 事件                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-16 日间   | 所有者复核 2026-12-15 夜间审计默认决策：D-01..D-13 全部获批；D-01 修订为公共注册仅 app realm、admin 自助注册关闭（管理端创建 / 邀请）。                                                                                                                                                                                  |
| 2026-12-16 日间   | 所有者拍板 realm 隔离保留 + 能力矩阵统一（强类型声明 / 纯函数 resolver）、admin-web / admin-desktop 双域、中立 QR 票 + 同域确认、统一 OPAQUE 与旧 app Argon2id 硬切、口令强度后端模块 + k-anonymity SHA-1 前缀 API、保留独立登录表单、记住我调研中不定案。                                                               |
| 2026-12-16 日间   | 所有者拍板原生 CAP 策略：mobile-app / admin-desktop 标准 cap.js、CAP token cookie 优先 + `X-Cap-Token` 回落、miniapp CAP 等价门禁保留至 2027-12-31（auth 后端 owner 复核）；WX spike 结论为 DevTools 通过 CAP `solve_pow` / OPAQUE 基础协议、真机待验。                                                                  |
| 2026-12-16 日间   | 所有者拍板 admin native 登录 30 天观察与回滚（miniapp / mobile-app 独立监控、阈值、owner、值班 admin API 停用策略、周报）；`active=false` 语义修正（活动 / 留存标记，不是拒绝 / 退役）；清理保留期 7 天 / 180 天 + 首周 dry-run；多实例延后实施（2026-12-17 收口已补齐多实例工程前置，实际多副本部署仍为外部发布门禁）。 |
| 2026-12-16 日间   | 所有者拍板后端 libs 不搬迁（C4）、barrel 死导出不做专用脚本（C5）；确认内部无旧 admin-mobile APK 依赖；移动端不做商店发布（debug APK 侧载 + 真机验收清单）；app 账号互联 / app MFA / 资料扩展暂停，app 用户默认个人中心自助面；策略字段先 seed / 配置、admin UI 下一批。                                                 |
| 2026-12-16 日间   | Round 2 工作区代码波次：CAP/Lock 原生 deviceId、Redis 限流存储、会话 DTO `deviceName`/`lastActiveAt` + UI、WebAuthn list/unbind + UI、miniapp AES-GCM 存储加密、desktop QR 深链支持；新增对应单测 / API spec / 集成测试（见门禁记录）。                                                                                  |
| 2026-12-16 文档批 | 新建 ADR 0043 / 0044 / 0045 并登记侧边栏与索引；登记 realm 计划 / WX spike / 策略调研；新建移动端真机验收清单；同步决策记录、台账、reports、roadmaps 与 permissions 文档。                                                                                                                                               |

### 决策记录

1. **D-01..D-13 全部获批**：D-01 修订为公共登录入口只注册 app realm、admin 自助注册关闭（管理员走管理端创建 / 邀请）；D-12 对 Round 2 工作区继续有效（不 commit / 不 push）。完整 O-01..O-09 见 [决策记录](./auth-module-audit-2026-12-15-decisions.md) 文末。
2. **Realm 与能力矩阵**：保留 realm 隔离 / 安全下限边界；`admin-web` / `admin-desktop` 双域；登录页不选 realm、保留独立登录表单；中立 QR 票 + 同域确认；管理面 API 恒 admin-only；公共注册仅 app；策略字段先 seed / 配置、admin UI 下一批 → [ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)。
3. **统一 OPAQUE**：admin 与普通用户统一 OPAQUE；旧 app Argon2id 硬切、不转换 / 双写，OTP 重置；miniapp OTP-only 至 WXWebAssembly 验证；全局开关 + `(realm, clientType)` 策略收窄；口令强度后端模块 + k-anonymity SHA-1 前缀弱 / 泄露查询 API；记住我调研中不定案。
4. **CAP**：mobile-app / admin-desktop 标准 cap.js；CAP token cookie 优先 + `X-Cap-Token` 回落；miniapp 等价门禁保留至 2027-12-31（owner = auth 后端 owner 复核），失败回退 OTP-only + 等价门禁 → [ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)。
5. **策略中心**：内部有类型策略 / 能力中心（声明目录、纯函数 resolver、版本 / 审计 / dry-run / observe-enforce、缓存失效、admin UI 下一批）；现阶段不引入外部 PDP，按触发条件后置 → [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md)。
6. **观察 / 回滚**：admin native 登录 30 天观察；登录失败率 / 4012x / RT reuse / MFA verify 失败率（指标待新增；2026-12-17 已落地 `walnut_auth_mfa_verify_total`）/ 人工 incident 阈值；auth 后端 owner 负责、值班可 admin API 停用 `(realm, clientType)` 策略、周报；详见 [Runbook](../backend/permissions/runbook.md)。
7. **active 语义**：`active=false` = 活动 / 不活跃 + 留存标记（monitor 心跳 / left / stale 写入，purge 用 `active=false AND updated_at < cutoff`），不是拒绝 / 退役；拒绝用 `banned` 或删行 → 修订 `C6`。
8. **清理保留期**：过期 RT 7 天、`sys_log_auth` 180 天、首周 dry-run。
9. **多实例 / libs / 盲区**：多实例延后（清单已建）；后端 libs 不搬（C4）；共享包 barrel 死导出不做专用脚本（C5）；旧 admin-mobile APK 内部无依赖（关闭）。
10. **移动端**：本轮不做商店发布，debug APK 侧载 + [真机验收清单](./mobile-app-real-device-acceptance-checklist.md)；账号互联 / app MFA / 资料扩展暂停；app 用户默认个人中心自助面；页面复用 realm 隔离角色 / 菜单。

### 遗留登记

- 台账更新（详见 [遗留台账](./auth-module-audit-2026-12-15-ledger.md)）：`AU-10` / `AU-21` 已关闭；Round 2 工作区实现关闭 `AU-05`（CAP/Lock 原生 deviceId）、`AU-06`（Redis throttler）、`AU-07`（会话 DTO deviceName/lastActiveAt）、`AU-08`（WebAuthn list/unbind）、`AU-12`（miniapp 存储加密）、`AU-14`（desktop QR 深链），**均为未提交改动，待复核 / 提交**，不声称已提交；`AU-18` 按所有者决策延后实施（评估清单已建）；`AU-19` 暂停；`AU-22` 人工证据清单已建、真机待执行；`AU-09`（TOTP 重显）仍登记。
- 新增 `AU-26..AU-30` 跟踪已批准待实施的统一 OPAQUE / 口令强度、realm 能力矩阵 / 双域 / 中立 QR、原生标准 CAP / `X-Cap-Token`、内部策略中心、admin native 观察回滚。
- 记住我调研文档：任务期间工作区出现并行 agent 新建的调研文件（未由本批创建 / 修改），本批按其现有内容登记 sidebar / industry-research 索引（不重写正文）。

### 门禁记录

- **Round 2 代码测试（工作区新增 / 修改，读数待 Round 2 收口或复核提交时确认）**：新增 / 扩展 `apps/server/libs/guards/src/guards/__tests__/device-id.spec.ts`、`cap.guard.spec.ts`、`lock.guard.spec.ts`、`apps/server/libs/throttle/src/__tests__/`、`apps/server/apps/api/test/integration/auth/throttle.storage.int-spec.ts`、`apps/server/apps/api/test/api/system/user/webauthn-manage.api-spec.ts`、`apps/server/libs/identity/src/user_mfa/__tests__/webauthn.manage.spec.ts`、`apps/server/libs/auth/src/modules/session/__tests__/session-management.service.spec.ts`、`apps/miniapp/src/utils/{storage,aes-gcm,storage-crypto}.test.ts`、`apps/miniapp/src/api/auth-token.test.ts`、`apps/desktop/src/main/deeplink.test.ts`、`apps/desktop/src/preload/api.test.ts`、`apps/desktop/src/shared/deep-link-guard.test.ts`、`apps/admin/src/views/me/tabs/security/tab2/__tests__/mfa-actions.test.ts`、`apps/admin/src/views/qr/__tests__/qr-confirm.test.ts`、`apps/admin/src/utils/desktop/__tests__/qr-deep-link.test.ts` 等；**本轮文档批次未执行完整代码测试 / 全量 integration，不声称代码门禁已通过**。
- **文档门禁（本批实测）**：`pnpm walnut lint:docs-refs` 通过（379 篇活文档、0 失效引用）；`pnpm walnut lint:doc-ts` 通过（272 篇活文档、129 个 ts 块 + 5 个 json 块）；`pnpm walnut lint:doc-budget` 通过（7 个常驻文件均在预算内）；`pnpm walnut lint:adr` 通过（45 篇 ADR）；触碰文档 `oxfmt --check` 通过；`pnpm --filter @walnut/docs build` 通过（318 个 HTML 文件 / 316 页索引，末次约 281s；首次构建遇瞬态 ENOENT 重试后通过）。
- **未执行 / 未声称**：无 commit / 无 push；未执行生产部署；真机 / Electron OS / 真机 WXWebAssembly 证据未产生（见 AU-22 与移动端验收清单）；openapi / auth:manifest / contract 生成物校验由 Round 2 代码收口负责。

## 2026-12-16 · Round 2 本地提交、记住我决策与文档收口

### 范围与前置

- 前置：2026-12-16 所有者决策确认（O-01..O-09）与 Round 2 工作区波次（见上节，历史快照保留）；
  随后所有者作出「记住我」最终决定（O-10），并要求将 Round 2 代码波次拆为本地 commit 提交（不 push）。
- 代码波次：Round 2 改动已拆为 7 个本地提交（位于 `d8eba3f3` 之后，均未 push）：
  - `5bb3cba5` fix(server): gate CAP and lock device ids by trusted channel (AU-05)
  - `53fbd8c5` feat(server): store throttler counters in shared Redis (AU-06)
  - `3a3af38e` feat(server): manage WebAuthn credentials with session-scoped MFA proof (AU-08)
  - `f465f005` feat(admin): add WebAuthn credential and session device management (AU-07/AU-08 UI + seed locale)
  - `4770ca32` feat(miniapp): encrypt persisted auth credentials with AES-GCM vault (AU-12)
  - `6d9525b7` feat(desktop): deliver QR confirmation deep links to renderer (AU-14)
  - `65936b1d` feat(admin): confirm QR login tickets from desktop deep links (AU-14)
- 复审修复已并入上述提交：CAP / Lock 只按可信通道读取 deviceId、CAP 缓存按无 deviceId 分区、
  MFA 因子证明按会话绑定、miniapp 写失败撤销、desktop QR 深链去重 / bootstrap / deep-link 状态、
  Redis Cluster hash tag / throttler 真实 Redis 测试 / 批量清理。
- 文档跟进为本地提交（未 push）；本批只修改文档并运行文档门禁 / 格式检查，不修改应用代码。

### 决定记录

- **记住我（O-10，2026-12-16）**：所有者选择保留既有加密保存口令行为（admin 现行为 `userName + password`
  经 AES-GCM 保存、登录页回填），**所有用户一致**（admin realm 与后续在 admin-web / admin-desktop 登录的
  app realm 普通用户）；miniapp 保持只记用户名、不保存密码；本轮不改为仅记用户名，也无需代码改动；
  所有者明确接受残余风险（同源 XSS / 本地解锁用户 / 共享设备可解密或读取回填口令，OPAQUE 不阻止重放）。
  研究文档的「仅记用户名 / 浏览器密码管理器 / 持久会话 / passkey」建议保留为推荐记录；可选加固
  （TTL / 登出改密清理 / non-extractable key）仅记录为未实现评估项。详见决策记录 O-10、调研 §5.4、
  ADR 0043、realm 能力统一计划 §9.2 Q11。
- **Round 2 状态**：AU-05/06/07/08/12/14 由「工作区、待复核」改为「已提交（本地分支，未 push）」，
  并引用对应提交；P0–P3 realm 能力矩阵 / 统一 OPAQUE / 标准 CAP / 策略中心仍待实施（ADR 0043/0044/0045），
  不因 Round 2 提交而声称已实现。

### 文档 / ADR 更新

- 更新 ADR 0043（记住我最终决定、实施状态澄清 Round 2 审计项 ≠ P0–P3）、ADR 0044 / 0040（Round 2 本地提交引用）、
  决策记录（新增 O-10，更新 O-02 / O-09 / D-12 状态与头部）、遗留台账（AU-05/06/07/08/12/14 / AU-18 / AU-26 / W-23）、
  realm 能力统一计划（§9.1 风险表、§9.2 Q11、客户端职责段）、记住我调研文档（新增 §5.4 所有者决定，保留推荐）、
  industry-research 索引、权限手册（index / token-session / login-account / mfa / request-security /
  database-and-api-changes / testing-troubleshooting）、auth 模块页、路线图（auth / miniapp / mobile-app /
  desktop / index）、plan 索引 / 总计划 / 全链路执行清单 / 多实例就绪评估 / 移动端真机验收清单 /
  评审快照基线说明 / worklog 本条目。
- 「记住我」状态统一为「已决定（保留既有加密保存口令，所有用户一致，残余风险接受）」，不再出现
  调研中 / 不定案 / 不扩展到普通用户的现行表述（历史 worklog 条目保留当时记录，由本条目追记最终决定）。
- 多实例评估中限流共享存储从「工作区在途（未提交）」更新为已提交本地 `53fbd8c5`（未 push），其余多副本前置仍为阻塞。

### 门禁记录

- **代码门禁（据提交时记录，本批未重跑）**：`pnpm types:check` 在 Round 2 代码波次提交后通过；本 docs 批次
  未运行代码测试 / 全量 integration，不声称重跑或声称测试读数变化。此前 2026-12-15 夜间审计的测试读数保留在
  上节历史记录。
- **文档门禁（本批实测）**：`pnpm walnut lint:docs-refs` 通过（379 篇活文档、0 失效引用）；`pnpm walnut lint:adr` 通过（45 篇 ADR）；`pnpm walnut lint:doc-ts` 通过（272 篇活文档、129 个 ts 块 + 5 个 json 块）；`pnpm walnut lint:doc-budget` 通过（7 个常驻文件均在预算内）；`pnpm walnut format:check` 通过（3723 个文件格式正确）；`pnpm walnut build:docs` 通过（VitePress 死链门禁 + pagefind，318 个 HTML 文件 / 316 页索引，构建约 160s / 命令 165s）。
- **未执行 / 未声称**：Round 2 代码已是 7 个本地提交，文档跟进为本地提交（均未 push）；本批未 push；
  未运行代码测试 / 全量 integration；未执行生产部署；真机 / WXWebAssembly 真机证据未产生（AU-22）；
  `prepush` 留待推送/合并流程。

## 2026-12-16 · P0–P3 实现收口与最终文档同步

### 范围与前置

- 分支 `feat/auth-module-audit`，起点 `95719150`；本地分支已分多批提交（未 push；实现批次
  `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）：历史审计批次 `95719150..d05fafc2`、
  Round 2 本地提交（`5bb3cba5..65936b1d`）、2026-12-16 决策 / ADR / 计划文档批次
  （`3bedef74`..`51f50bb3`）、P0–P3 / CAP / P2 客户端实现提交（`55c65056..cef6ef77`）以及最终清理与
  文档同步提交（清理 `LoginChannel.APP_PASSWORD` / `MePermissions` 权限点与 seed 授权 / CI
  app-password e2e step，`AuthCapabilitiesController` 精确 `/auth/capabilities` 前缀）。
- 最终文档同步已提交本地分支（未 push）；另一并行 agent 清理 `LoginChannel.APP_PASSWORD` 残留与
  `apps/mobile-app/README.md` 的改动已并入同一分支提交。

### 阶段 / 提交分组

| 组                  | 内容                                                                                                                                                                                                                                     | 提交                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 文档决策            | ADR 0043 / 0044 / 0045、realm 计划、策略调研、Round 2 文档                                                                                                                                                                               | `3bedef74` · `c4cd53af` · `0b6384ef` · `51f50bb3`                           |
| P0 策略 / 能力      | contract `auth-policy.ts` 类型化声明 + 纯 resolver；`AuthPolicyService` 委托；`assertLoginEntryAllowed`；app-only 自助注册；`allowed_login_channels` / `require_mfa_setup` 迁移与策略页字段；统一 `GET /auth/capabilities`；MFA 结果指标 | `e70b2c1d` · `732a62cf` · `5f83ad97` · `55c65056`                           |
| P1 双域 / 自助 / QR | 双域策略行启用与登录入口策略；中立 QR 票 + 同域确认 + 审计实际 realm；admin 能力驱动登录 / `AppSelfService` 自助页；miniapp 能力门控 QR；mobile-app app 会话 QR                                                                          | `6c75064b` · `70cebb81` · `f869c41e` · `994a2fd1` · `d3f1b81e`              |
| CAP 标准            | desktop / mobile-app `cap-js`、迁移 `179359` 归一 `require_cap=NULL`、`CapGuard` cookie 优先 + `X-Cap-Token` 回落、mobile cap.js 客户端、删除 desktop/mobile native 例外、miniapp 硬门禁常量                                             | `c6dc774f`                                                                  |
| P2 OPAQUE / 硬切    | 统一 OPAQUE 登录端点 / canonical userName / `opaque-v1` / legacy 不读 / 口令强度 API / 删除旧 app-password 模块 / 路由 / 设置 / `@node-rs/argon2`；`@walnut/client` 共享原语；admin / mobile-app 客户端接入；miniapp 移除密码            | `2e6dbb17` · `fe9e4d63` · `e08a1a6a` · `37e70764` · `0509ebb9` · `cef6ef77` |

迁移：`1793570000000-AuthClientPolicyChannels`（新增 `allowed_login_channels` / `require_mfa_setup`，
种 `(app, admin-web/admin-desktop)` 占位行）、`1793580000000-EnableAppWebDesktopClients`（启用双域
Web / Desktop 行）、`1793590000000-EnableStandardCapForDesktopMobile`（desktop / mobile 四行
`require_cap=NULL`）。旧 app-password 身份行保留为惰性残留，宽限期后的清理为运营动作，未执行。

### 实现要点

- **P0**：contract `CLIENT_CAPABILITIES` 中四端静态上限均为 `[admin, app]`；`REALM_POLICY` /
  `LOGIN_CHANNEL_POLICY` / `REGISTRATION_POLICY` / `QR_CONFIRM_MATRIX` / `resolveQrConfirmation`；
  server `apps/server/libs/auth/src/modules/admission/auth-policy.resolver.ts` 纯解析，读失败
  fail-closed；OTP 共享自助注册仅 app（已有账号保持 `user.realm`）；能力端点统一公开
  `GET /auth/capabilities`，旧 `/auth/app/capabilities` 保留且 `password=false`；admin 策略页可编辑
  新字段（`/system/auth-policy`）。
- **P1**：admin-web / admin-desktop 双域；app 自助页 `AppSelfService`（`apps/admin/src/views/app/self-service/index.vue`，
  seed 菜单 `AppSelfService` 授予 `app-user`；资料 / 会话撤销 / 偏好 / 退出 / OPAQUE 口令卡），header
  用户中心 `Me → AppSelfService → hidden`；`PATCH /system/user/preference` 双域自助（无权限点）；管理面 API
  仍 admin-only。QR 中立票默认 `targetRealm=null` + `allowedRealms` 快照、可选 targetRealm 校验；
  `QR_CONFIRM_MATRIX` 严格同域，旧 v1 票 admin-only fail-safe、跨域 `40054`、exchange 预检
  `40109` 双域、审计 `sys_log_auth(type='qrcode')` 写实际 realm；QR controller 元数据双域，
  admin 确认页 realm 感知，miniapp / mobile-app app 会话可扫 / 确认（miniapp `auth-capabilities`
  qr 门控、mobile router + clientType）。
- **P2**：统一 OPAQUE 登录 `POST /auth/opaque/login/{start,finish,client-error}`（userName / 已验证
  邮箱 / 已验证手机号解析账号并返回 canonical userName；omitted identifierType 自动识别；旧
  `/auth/opaque/user/login/*` 保留 admin-web / desktop 兼容别名；客户端 admin-web / desktop /
  mobile-app；miniapp `opaqueClient:false` 受控拒绝）；新写入
  `metadata={format:'opaque-v1',algo:'opaque',version:1}`，兼容存量 admin 空 metadata，legacy
  `app-password-v1` / 未知格式不按 OPAQUE 读取（`resetRequired`、40103 等时假计算、OTP 重置 /
  注册覆盖为 `opaque-v1`）；`GET /auth/opaque/user/status` 返回 `{set,usable,resetRequired}`；
  `/auth/app/password/*` 模块 / controller / strategy / hash / DTO 与 `app.auth.password` 移除，
  `@node-rs/argon2` 移除，旧行仅惰性残留；miniapp 密码登录 / 页面 / API 移除；共享
  `@walnut/client` OPAQUE 与口令策略 / 强度原语；`POST /auth/password/strength/check` 公开
  k-anonymity SHA-1 前缀（本地语料 + 可选远端 HIBP range、1.8s 超时 / TTL 缓存 / fail-open）；
  admin / mobile-app 设密 / 改密 / 重置执行策略与泄露检查（检查器故障 fail-open）；记住我维持
  O-10 既有行为。
- **CAP**：`admin-desktop` / `mobile-app` `capSolver='cap-js'`，`miniapp=null`；`CapGuard` cookie
  优先 + `x-cap-token` header 回落（载体能力 / 声明端 / 可信设备约束，错误码保持 40111 / 40116 /
  40117）；mobile-app 自托管 cap.js widget / WASM 资产、内存 token、单飞求解与 40111/40116/40117
  重试；admin-desktop 经 loopback 使用 admin dist cap.js cookie；desktop / mobile native CAP 例外
  删除；仅 miniapp 保留带 `WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL='2027-12-31'` /
  owner `auth-backend-owner` 的等价门禁，不静默续期。
- **可观测**：新增 `walnut_auth_mfa_verify_total{realm,client_type,factor,result}`（`factor`：
  `totp` / `webauthn` / `backup_code` / `unknown`；`result`：`success` / `failure`；无 PII 标签；
  失败率 = `failure / (success + failure)`），接线 `/auth/mfa/verify`、TOTP verify、WebAuthn
  authenticate verify 与 `/security/sensitive/verify` MFA step-up；30 天观察阈值不变。

### 最终清理与验证门禁

- **最终清理事实**：`LoginChannel.APP_PASSWORD` 已移除（`sys_log_auth` 历史 `password` 值仅为存量行
  保留）；`MePermissions` / 偏好 PATCH 4 项 / `me:auth:opaque:changePassword` 权限点已移除，contract
  权限分组现仅 `SystemPermissions` / `AppPermissions`，seed 菜单元素与角色授权同步清理；偏好 PATCH
  与 OPAQUE 改密现为无权限点双域自助；CI 的 app-password e2e step 已移除；`AuthCapabilitiesController`
  使用精确 `/auth/capabilities` 前缀。
- **最终门禁（通过；2026-12-16 历史快照，非当前口径）**：服务端 unit 313 文件 / 3113 通过 + 2 跳过；contract 153；`@walnut/client` 93；
  admin 254；mobile-app 205；miniapp 431；desktop 185；全仓 `types:check` 25/25；选定 PG/Redis API 规格
  （含 `cap-guard-header` 5/5）；OpenAPI 校验；contract routes / permissions / i18n；boundaries；
  `lint:seed` / lockfile / syncpack / secrets；文档门禁与 `build:docs`。
- **未验证 / 未执行（不声称完成）**：全量服务端 integration 最终复跑（仅定向规格）、真实设备 mobile
  CAP / OPAQUE 验收、WXWebAssembly 真机 iOS / Android 验证、宽限期后的 legacy DB 行清理、生产看板 /
  告警外部接线、30 天观察、`prepush` / push。

### 文档同步与门禁

- 更新 ADR 0043 / 0044 / 0045 实施状态；更新 realm 计划（新增 §12 实施记录与迁移 / 提交分组）、
  遗留台账（AU-15/16/26/27/28 关闭；AU-29/30 部分交付）、决策 O-01..O-11、实施报告、所有载体
  路线图、权限手册（index / login-account / mfa / request-security / token-session /
  database-and-api-changes / runbook / testing-troubleshooting / audit-metrics / error-codes /
  authorization）、`backend/modules/auth.md`、`backend/testing.md`、`shared/opaque.md` 与相关
  计划 / 调研中的失效路径与旧命令说明（不引用已删除文件）。
- **文档门禁（本批实测）**：`pnpm walnut lint:docs-refs` 通过（380 篇活文档、0 失效引用）；
  `pnpm walnut lint:adr` 通过（45 篇 ADR）；`pnpm walnut lint:doc-ts` 通过（272 篇活文档、129 个 ts 块 +
  5 个 json 块）；`pnpm walnut lint:doc-budget` 通过（7 个常驻文件均在预算内）；
  `pnpm walnut format:check` 通过（oxfmt，3766 个文件）；`pnpm walnut build:docs` 通过（VitePress 死链
  门禁 + pagefind，318 个 HTML 文件 / 316 页索引）。
- **未执行 / 未声称**：无 push；未执行生产部署；未运行全量代码测试 / integration；
  未产生真机 / WXWebAssembly 人工证据（AU-22）。

## 2026-12-16 · 最终新波次：miniapp WXWebAssembly / 严格 opaque-v1 / Policy Center v1 / env 治理 / 文档收口

### 范围与前置

- 基线：分支 `feat/auth-module-audit` 工作区（既有实现批次 `55c65056..cef6ef77` 已提交本地，未 push；
  新波次实现与文档收口在工作区，未提交）。
- 范围：miniapp WXWebAssembly 全量上线（`cap-wx` + 统一 OPAQUE、移除 CAP 等价例外 / 2027 门禁）；
  严格 `opaque-v1`（仅 `opaque-v1` 可读、旧格式识别分支删除）；Policy Center v1 后端 + **Admin UI**
  - `app_setting` 迁移 16 键；env / config 治理 Phase 0（单一 `env-registry`、旧开关与 env 兜底移除）；
    文档收口（ADR 0043—0046、两个新计划、权限手册 / 模块 / 路线图 / 调研 / 台账 / 决策 / 报告 / 评审 /
    工作日志，含 Admin UI 落地后的同步与 `apps/server/db/seed/README.md`）。
- 约束：只改 `apps/docs/**` 文档（含 plans 留痕）与 `apps/server/db/seed/README.md`，不改代码 / seed JSON /
  包文件 / 生成物 / OpenAPI / schema / auth manifest；不 commit。

### 阶段表

| 阶段 | 内容                                                                                                   | 状态             |
| ---- | ------------------------------------------------------------------------------------------------------ | ---------------- |
| A    | 文档结构与实现事实核对（env-registry、policy-center、app_setting、miniapp 能力 / 路径、迁移）          | 已完成           |
| B    | 新计划登记 sidebar / plans index；更新两个计划的当前边界与交接                                         | 已完成           |
| C    | 更新 ADR 0043 / 0044 / 0045 实施状态，新增 ADR 0046 与 ADR index                                       | 已完成           |
| D    | 更新权限手册 / 配置 / 模块 / shared / 路线图 / 调研中与实现矛盾的描述                                  | 已完成           |
| E    | 更新审计台账 / 决策 / 报告 / 评审 / 工作日志（高层面，准确区分未验证 / 未提交）                        | 已完成           |
| F    | 文档门禁与死链构建（`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `build:docs`） | 见下（门禁记录） |
| G    | Admin UI 落地后的文档同步（移除 pending 声明、补 UI / seed / locale / 测试证据与 AU-29/AU-31 状态）    | 已完成           |

### 时间线

| 时间 | 事件                                                                                                                                                                                                                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| —    | 核对实现事实：`env-registry.ts`（2026-12-16 快照 99 活跃 + 16 retired）、`policy-center.controller.ts` 路由与权限 seed、`app_setting.json` 5 前端键、迁移 `179360` / `179361`、`auth-capabilities.ts` `cap-wx` / `opaqueClient:true`、`opaque-format.ts` 仅 `opaque-v1`、`extract-wasm-assets.ts` 实际资产路径 `apps/miniapp/src/assets/wasm`    |
| —    | 登记两个新计划到 `.vitepress/config/zh.ts` sidebar 与 `plans/index.md`                                                                                                                                                                                                                                                                           |
| —    | 更新 ADR 0043 / 0044 / 0045 与 index；新增 ADR 0046（env 治理）                                                                                                                                                                                                                                                                                  |
| —    | 更新 `backend/**`、`shared/opaque.md`、`monorepo/env-management.md`、`roadmap/**`、`industry-research/**`、`adr/**`、计划与审计留痕                                                                                                                                                                                                              |
| —    | 修复 `lint:docs-refs` 首次发现的 miniapp wasm 资产路径引用（`src/assets/wasm` 而非 `src/wasm/src/assets`；脚本补全 `apps/miniapp/` 前缀）                                                                                                                                                                                                        |
| —    | Policy Center Admin UI 落地（`/system/policy-center`、五 tab、FamilyEditor、CodeMirrorMerge diff、回滚 / 模式 / 例外 / simulate、System 菜单 + developer/admin 授权 + locale keys；admin 32 文件 / 287 用例、typecheck/build、定向 eslint/oxfmt、`lint:seed`、seed drift specs 16 用例通过），同步全部相关文档与 seed README 并移除 pending 声明 |

### 决策记录

1. **miniapp 全量上线口径**：`miniapp` 能力切为 `capSolver:'cap-wx'` / `opaqueClient:true`，密码登录 /
   设置 / 修改 UI + 强度检查落地；统一 OPAQUE 登录 / 用户端点接受 miniapp；CAP 等价例外与 2027-12-31
   门禁 / env / overrides 移除（例外登记表为空）；`auth-request-origin.guard.ts` 对原生载体豁免
   servicewechat.com Referer；迁移 `179360`。**DevTools 闭环通过，但不把 DevTools 结果当作 iOS /
   Android 真机通过；人工兼容性清单保留。**
2. **严格 `opaque-v1`**：仅 `metadata.format === 'opaque-v1'` 可按 OPAQUE 读取；缺失 metadata /
   旧 `app-password-v1` / 未知显式格式一律 `resetRequired`（40103 假计算、OTP 重置覆盖）；旧格式识别
   分支删除，历史 migration / audit 保留。
3. **Policy Center v1 边界**：后端已落地（三表 179361、四类边界、不变量只读、revision append-only +
   CAS + 审计 + rollback、admin API + 权限 seed、16 键迁移、HKDF 常量、general setting 禁写 + 缓存
   投影）；**Admin UI 已落地（同日后续）**：`/system/policy-center` 五 tab（Catalog & Effective Values /
   History & Rollback / Modes / Exceptions / Simulate）、schema 驱动 FamilyEditor（表单 + JSON、CAS
   expectedVersion + reason、invariant / dedicated-endpoint 只读禁用）、CodeMirrorMerge diff + 回滚、
   mode observe/enforce 到期校验、exceptions 视图、simulate 多 section 干跑、权限门控与 zh/en 文案；
   seed 补 System 菜单 `PolicyCenter` + developer/admin 角色授权 + `sys_locale` locale keys；**observe /
   enforce 仅记录 / 审计 / 到期 / effective / simulate，消费方决策分支当前仍按 enforce 语义读取（无
   fail-open）**；cleanup / 观察 / 风险阈值消费接线与旧库遗留行清理待后续。
4. **env 治理**：单一 `env-registry.ts`；Phase 0 移除旧开关与 `AUTH_CLIENT_*` / 默认 TTL / reuse grace /
   device trust 公开 env 与 `client-policy.env.ts`；cleanup 三内部过渡 env 保留待 Policy Center 接读；
   Phase 1–2 交接。
5. **验证口径**：不扩大既有已引用证据——miniapp DevTools 闭环（unit 512/51 files、production build
   主包 1688.4 KB / 2048.0 KB、automator 10/10、真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e 1/1、
   console 0 error）；Policy Center / app_setting / env 治理引用实现批次单测与定向 PG/Redis 规格；
   **Admin UI**：admin 32 文件 / 287 用例（新增 34 用例 / 3 文件）、admin typecheck/build、定向
   eslint/oxfmt、`lint:seed`、后端 seed drift specs 16 用例通过；文档收口批次只跑文档门禁，不重跑
   完整服务端测试 / integration。

### 遗留登记

| ID    | 来源               | 级别 | ROI | 处理     | 说明                                                                                                                                                                                            |
| ----- | ------------------ | ---- | --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AU-31 | Policy Center 后续 | P2   | 中  | 下批     | observe 决策分支语义与接线、cleanup / 观察 / 风险阈值消费接线、旧 `app_setting` 迁移键行清理与 legacy 回读移除（Admin UI 已落地）                                                               |
| AU-32 | env 治理           | P2   | 中  | 下批     | Phase 1 `auth.cleanup.retention` 消费接线并下线 cleanup 三内部过渡 env；Phase 2 event-bus / 会话运行期调参策略族与 `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` 派生下线      |
| AU-33 | 集成生成物         | P1   | 高  | 集成批次 | `auth:manifest` / OpenAPI / api-types 待集成批次统一重生成（当前 `sourceDigest` 过期属预期；后续最终验证已刷新并双跑一致，见本文最终节）                                                        |
| AU-22 | 人工验收           | P2   | 中  | 人工排期 | miniapp iOS / Android 真机、低版本基础库、性能 / 内存及真实设备 mobile CAP / OPAQUE 仍未验证；DevTools 无 `selectComponent('.page-shell')`，QR 入口由能力声明 + 既有 mock 扫码页 automator 覆盖 |
| —     | 过程               | —    | —   | 已登记   | 旧行宽限期清理、30 天观察执行、生产看板 / 告警外部接线、多实例均保持原台账状态                                                                                                                  |

### 门禁记录

- `pnpm walnut lint:docs-refs`：通过（384 篇活文档、0 失效引用；首次跑出 2 处 miniapp wasm 资产路径引用，修正后复跑通过）。
- `pnpm walnut lint:adr`：通过（46 篇 ADR；编号连续、状态枚举、必需小节与 index 双向对齐）。
- `pnpm walnut lint:doc-ts`：通过（275 篇活文档、129 个 ts 块 + 5 个 json 块）。
- `pnpm walnut lint:doc-budget`：通过（7 个常驻文件均在预算内）。
- `pnpm walnut build:docs`：通过（VitePress 死链门禁 + pagefind；321 个 HTML 文件、索引 319 页；首次 283.5s，最终复跑 113.8s）。
- `pnpm exec oxfmt --check apps/docs/src/zh-CN/content apps/docs/.vitepress/config/zh.ts apps/server/db/seed/README.md`：格式化修复后通过。
- **Admin UI 落地同步后复跑**：`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` / `oxfmt --check` 全部通过（读数同上；Admin UI 代码测试证据为 admin 32 文件 / 287 用例、typecheck/build、定向 eslint/oxfmt、`lint:seed`、后端 seed drift specs 16 用例，由 Admin UI 批次执行，非文档批次重跑）。
- **未执行 / 未声称**：无 commit / push；未运行完整代码测试 / integration；未生成真机 / WXWebAssembly 人工证据；未重生成 OpenAPI / api-types / auth manifest。

## 2026-12-16 · 运行期 / 配置 / 测试波次：Policy Center observe 语义、五族消费接线、过渡 env 退役与 legacy 清理

### 范围与前置

- 基线：分支 `feat/auth-module-audit` 工作区；既有 2026-12-16 新波次（miniapp WXWebAssembly、严格 `opaque-v1`、
  Policy Center v1 后端 + Admin UI + `app_setting` 迁移、env / config 治理 Phase 0、文档收口）已提交本地分支
  （未 push；最近 `02985ead` 等 16 个提交）；本波运行期 / 配置 / 测试改动在工作区（未提交）。
- 范围：Policy Center `observeStrategy` / 运行期门面 / 五族消费接线 / 观察评估只读 / simulate observation；
  cleanup / event-bus / 身份过渡 env 退役与实例身份派生；legacy `app_setting` 回读移除与
  `OtpSettingService.getAdminSignupEnabled` 删除；集成测试发现 3 个缺陷修复；真实后端集成 / server-e2e 测试扩面；
  文档同步（本页、台账、决策、报告、评审、ADR 0045/0046、两个计划、realm 计划、backend / permissions / shared 相关页）。
- 约束：只改 `apps/docs/**`（及此前已存在的根 `AGENTS.md` 指针，本波未改）；不改代码 / 测试 / seed / 生成物；不 commit；
  **不改 `monorepo/three-end-closed-loop-verification.md` 当前运行证据**；不声称 NSIS 安装 / 浏览器 / 人工三端验证已执行。

### 阶段表

| 阶段 | 内容                                                                                                        | 状态       |
| ---- | ----------------------------------------------------------------------------------------------------------- | ---------- |
| A    | 核对运行期 / 配置代码事实：observeStrategy、运行期门面、五族接线、env 退休、legacy 清理、缺陷修复、测试文件 | 已完成     |
| B    | 更新核心文档：configuration / env-management / schema / auth / security / permissions / testing / opaque    | 已完成     |
| C    | 更新计划：app_setting 迁移、env 治理、realm §12.3/12.4、决策 O-13                                           | 已完成     |
| D    | 更新 ADR 0045 / 0046 实施状态                                                                               | 已完成     |
| E    | 更新审计台账（AU-29/30/31/32/33）、报告、评审与工作日志                                                     | 已完成     |
| F    | 文档门禁（lint:docs-refs / lint:adr / lint:doc-ts / lint:doc-budget / build:docs / oxfmt）                  | 见门禁记录 |

### 时间线

| 时间 | 事件                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —    | 核对代码事实：`PolicyCenterObserveStrategy` / registry 五 preview 族 + 其余 enforce-only、`PolicyCenterRuntimeService` / `decidePolicyRuntimeValue` / 2s 缓存 / 指标与日志、`PolicyCenterObservationService` / `evaluateObservationWindow` / simulate observation、cleanup / risk / session / event-bus 消费接线、env-registry 91 活跃 + 24 retired、179349 重放作用域、defaultRole DI 与 revisions 分页 / UUID 校验 |
| —    | 同步核心文档与权限手册：observe / enforce 语义、指标 / 日志、env 退役与实例身份派生、legacy 回读移除、观察评估只读不自动晋升、404 错误码 / 排障 / 测试覆盖矩阵                                                                                                                                                                                                                                                       |
| —    | 同步计划 / ADR / 审计留痕：迁移计划与 env 计划标记运行期 / Phase 1–2 已交付、realm §12.3/12.4 更新、ADR 0045/0046 实施状态、AU-31/32/33 关闭与 AU-29/30 备注、O-13 与报告 / 评审追记                                                                                                                                                                                                                                 |
| —    | 未修改 `three-end-closed-loop-verification.md` 当前运行证据与生成物 / 代码；报告集成批次刷新生成物位于工作区、待提交核对                                                                                                                                                                                                                                                                                             |

### 决策记录

1. **observe 语义边界**：安全族（`auth.client-policy`、`app.auth.*`、`app.global.*`、`app.functional.role`）、不变量、
   限时例外、bootstrap 恒 enforce-only；仅五个运行期调参族 preview。更新 observe 被拒 40099，遗留 observe 行按
   enforce 忽略；observe 绝不应用候选值，失败回落基准（fail-closed / 无 fail-open）；过期 observe 自动回落 enforce。
2. **观察评估只读**：`PolicyCenterObservationService` / `evaluateObservationWindow` 只给 readiness / reasons，不写库、
   不自动晋升；晋升是显式带审计的 mode 变更；simulate `observation` 同样零写入。
3. **env 收口**：Phase 1–2 交付（91 活跃 + 24 retired）；`AUTH_EVENT_BUS_ENABLED` 保留应急；实例身份派生并在启动摘要
   打印；多实例跨进程缓存失效仍按 AU-18 后置（2026-12-17 收口已随 AU-18 / ADR 0047 闭环）。
4. **legacy 清理**：`APP:SETTING` 投影只来自 Policy Center，旧 `app_setting` 迁移键行忽略（物理清理可选运维）；
   `OtpSettingService.getAdminSignupEnabled` 删除。
5. **验证口径**：不扩大已有测试证据——使用报告与集成批次确认的事实：新增 / 扩展 12 个真实后端规格（含两个真实子进程
   server-e2e）；第一批集成测试发现 3 个缺陷（defaultRole DI、179349 重放作用域、revisions 分页 / UUID 50000）并已修复，
   原 `it.fails` 转正；**未声称** 30 天观察、真机、NSIS 安装 / 浏览器 / 人工三端闭环、全量 integration 复跑完成。

### 遗留登记

| ID    | 来源               | 级别 | ROI | 处理     | 说明                                                                                                                              |
| ----- | ------------------ | ---- | --- | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| AU-31 | Policy Center 后续 | P2   | 中  | 已关闭   | 运行期语义 / 消费接线 / legacy 清理已交付；残余多实例跨进程缓存失效按 AU-18 延后；旧库遗留 `app_setting` 行物理清理可选           |
| AU-32 | env 治理           | P2   | 中  | 已关闭   | Phase 1–2 已交付（91 活跃 + 24 retired）；Phase 3 可选模板密钥补密文仍待密钥所有者                                                |
| AU-33 | 集成生成物         | P1   | 高  | 已关闭   | 集成批次已刷新 openapi / api-types / auth manifest（工作区，待提交核对；以最终 diff / digest 为准）                               |
| AU-30 | 观察与指标         | P2   | 中  | 下批     | 指标 / Runbook / 只读观察评估已落地；30 天观察执行与生产看板 / 告警外部接线未做                                                   |
| AU-22 | 人工验收           | P2   | 中  | 人工排期 | miniapp iOS / Android 真机、真机 mobile CAP / OPAQUE、NSIS 安装 / 浏览器 / 人工三端闭环仍未验证（三端手册证据待主流程运行后填写） |
| —     | 过程               | —    | —   | 已登记   | 旧行宽限期清理、多实例、旧库遗留 `app_setting` 物理清理、`prepush` / push 未执行                                                  |

### 门禁记录

- `pnpm walnut lint:docs-refs`：通过（385 篇活文档、0 失效引用；包名豁免 16 条、路径豁免 16 条）。
- `pnpm walnut lint:adr`：通过（46 篇 ADR；编号连续、状态枚举、必需小节与 index 双向对齐）。
- `pnpm walnut lint:doc-ts`：通过（276 篇活文档里的 132 个 ts 块 + 5 个 json 块均可解析）。
- `pnpm walnut lint:doc-budget`：通过（7 个常驻文件均在预算内；`monorepo/index.md` 100%、`AGENTS.md` 96% 等未超限）。
- `pnpm walnut build:docs`：通过（VitePress 死链门禁 + pagefind；322 个 HTML 文件、索引 320 页；首次构建 92.29s / 命令 96.5s，最终复跑 83.40s / 86.3s）。
- `pnpm exec oxfmt --write` 修复 14 个变更文档的表格 / 排版后，复跑 `oxfmt --check` 通过（见最终门禁复跑）。
- **未执行 / 未声称**：无 commit / push；未运行完整代码测试 / integration；未生成真机 / NSIS / 浏览器 / 人工证据；
  未修改生成物（由集成批次刷新）；未修改 `three-end-closed-loop-verification.md` 当前运行证据。

## 2026-12-17 · 最终收口波次：台账关闭、三端最终证据、ADR / 调研 / 手册、最终验证回填与文档对账

### 范围与前置

- 输入：2026-12-16 运行期 / 配置 / 测试波次之后的收口任务；最终验证（定向分批）与三端最终闭环（修复前基线）已完成，证据在 gitignored 的
  `verification-artifacts/2026-12-17-auth-closure/`（`web/`、`desktop/`、`miniapp/`、`round1/20261216-evidence/`、
  `.local/`、README 索引）与 `verification-artifacts/final-integration/`、`.tmp/gate-rerun-20261217/`；集成 agent
  的代码 / 测试改动与生成物刷新已随收口本地提交；文档 owner 仅改 `apps/docs/**`（不改代码 / 测试 / seed / 生成物 /
  openapi / 清单）。
- 分支：`feat/auth-module-audit`（收口时本地已提交 26 个 commit，`eb8ee611..b34d55f5`，树干净，未 push；生成物已提交；
  复审修复波次已在本地工作区完成（未提交，未 push），未随 `b34d55f5` 提交）。

### 阶段表

| 阶段 | 内容                                                                                                                         | 执行       | 状态   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| 1    | 阅读工作区代码 / 测试与三端证据，核对 AU-01..33 与 legacy 处置                                                               | 文档 owner | 已完成 |
| 2    | 关闭 `plans/auth-module-audit-2026-12-15-ledger.md`（全量 AU + AU-11 disposition + 外部门禁）                                | 文档 owner | 已完成 |
| 3    | 更新 `plans/auth-module-audit-2026-12-15-decisions.md`（O-14..O-26）与头状态                                                 | 文档 owner | 已完成 |
| 4    | 更新实施报告 §10、评审快照 §9、roadmap / 专项计划 / 移动端清单 / 三端手册                                                    | 文档 owner | 已完成 |
| 5    | 新增 ADR 0047 / 0048 / 0049、ADR 0040/0042/0043–0046 追记、调研与最终收口计划；登记 index / sidebar                          | 文档 owner | 已完成 |
| 6    | 运行文档门禁（`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` / `oxfmt --check`）并回填本节 | 文档 owner | 已完成 |
| 7    | 最终验证读数与三端最终证据对账（`verification-artifacts/2026-12-17-auth-closure/`、`.tmp/gate-rerun-20261217/`）             | 文档 owner | 已完成 |
| 8    | 回填三端手册 §8 最终证据、AU 关闭证据、最终收口计划 §4、最终计数与外部未执行边界                                             | 文档 owner | 已完成 |
| 9    | 最终回填后重跑文档门禁与 `oxfmt --check`，确保新增链接 / 路径 / 围栏通过                                                     | 文档 owner | 已完成 |

### 决策记录

1. 按所有者「长期、现代、成熟、安全」授权完成 O-14..O-26：架构收敛全部落地；TOTP 永不重显 / 备用码重生成 /
   时间步原子 CAS；app 账号互联不自动合并 / keep-one 含 OAuth / app MFA 策略驱动；多实例工程前置闭环、部署与
   30 天观察外部化；桌面 D4b 渐进增强 / 诊断 / 兜底页修复；Q4/Q5 正式 won't-do；外部人工门禁单列不冒充执行。
2. 测试语义：标题以行为命名、去批次编号（106 标题 + drift 守卫）；`test:security` 收口时 39 specs / 321 tests
   （复审修复后扩面至 **92 specs / 805 tests**，见本节「复审发现与修复记录」）；TS-02/05..07 作为仅观察项关闭。
3. 验证口径：最终证据已执行并落盘在 gitignored `verification-artifacts/2026-12-17-auth-closure/`（三端
   `final-evidence.md` + README 索引 + `round1/20261216-evidence/` 历史证据）；文档只引用已执行证据，
   不写未执行项为通过；本地 commit 已完成（26 个，`eb8ee611..b34d55f5`，未 push），外部发布门禁与
   `prepush` / push 仍未执行，单列不冒充；上述自动化与三端证据为**修复波次前**基线。

### 遗留登记（无开放工程项）

| 类别                   | 状态 / 说明                                                                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工程台账 `AU-01..33`   | 全部已关闭（台账 §1）；AU-11 全量处置见台账 §2                                                                                                                                                                                                              |
| 最终验证与证据         | 已完成（2026-12-17）：自动化门禁与三端最终闭环读数已回填台账 §6 / 收口计划 §4 / 三端手册 §8；证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`（含 README 索引与 `round1/` 历史证据）                                                     |
| 外部发布门禁（未执行） | 真机 / OS / LNA / SmartScreen / 微信真机；多副本拓扑 / LB `real_ip` / socket adapter 决策 / staging 演练；30 天生产观察与生产监控接线；旧身份行 / 旧配置清理；可选模板密钥；`prepush` / push（本地 commit 已完成 26 个，未 push；台账 §4、最终收口计划 §5） |

### 最终验证读数（2026-12-17 修复波次前基线）

> 以下为**修复波次前**读数，保留作历史对比；修复后最终读数见下方「复审发现与修复记录」§ 最终验证读数。

- **包级**：server unit / architecture **339 文件 / 3340 passed / 1 skipped**；contract **153**；admin **328**；
  miniapp **530**；desktop **198** + `test:loopback` **4/4**；mobile-app **207**；tooling scripts
  **1256 passed / 4 skipped**；tooling release **249**。
- **真实 PG / Redis**：API / integration Batch A **21 specs / 199 tests**；Batch B **22 specs / 194 tests**；
  role API **1 spec / 8 tests**；server-e2e 目标批次 **5 specs / 46 passed / 3 skipped**；`test:security`
  **39 specs / 321 tests**；全部隔离库、独立 Redis 前缀，dev DB0 **913 → 913**、无 FLUSH。
- **仓库级**：根 types **25/25**、根 lint **25/25 0 errors**、format **3931 files**、boundaries **25 packages**；
  OpenAPI 双跑一致（**328 schemas**，sha256 `4ef923f6…`）、api-types schema（`d779393a…`）、auth manifest
  （`handlers=258` / `controllers=58` / `missing=0` / `allZero=true` / `sourceDigest=sha256:7502bab5…`）；生成物
  已随 26 个本地提交 `eb8ee611..b34d55f5` 提交（未 push）。
- **三端最终闭环**：Web（28 截图；Policy Center 筛选修复 1/1 / reset 43 / 重筛 1/1；备用码重生成 no-store +
  10 码 + 遮罩 + 旧码语义 10/10；age 23→31→23；signout 20000 与撤销；`pageErrors=0`、`consoleErrors=1`
  外部 GSI）；Desktop（最新 NSIS 0.2.8、132,139,766B、fuses 校验、安装 `D:\walnut-verify\installed-final`、
  loopback 47822、诊断页、登录 / MFA / Policy Center 1/1 / 备用码 UI / signout，12 截图、`pageErrors=0`）；
  Miniapp（隔离 DB + Redis DB6 / `WALNUT_CACHE` / development；夹具 `qrcode=1` + `newUserSignup=1`；
  构建主包 1.67 MB 含 `pages/legal` 与年龄；`auth-wasm` e2e 1/1 41.46s、0 console errors；9 截图；530 单测；
  MFA trusted-switch 边界如实记录、未伪造）。证据根 `verification-artifacts/2026-12-17-auth-closure/`（gitignored；
  README 索引 + 三端 `final-evidence.md` + `round1/20261216-evidence/` + `.local/` 已清理为 seeding 日志）。
- **外部未执行**：真机 / OS / LNA / SmartScreen / 微信真机；多副本部署与 staging 演练；30 天生产观察；
  旧身份行 / 旧配置清理；`prepush` / push（本地 commit 已完成 26 个，未 push）。
- **时点说明**：本节读数与三端证据为**修复波次前**基线（独立多路复审发现的问题已在本地修复波次修复，
  见下方「复审发现与修复记录」）；三端手工证据未在修复后重拍，修复后由完整自动化 + desktop loopback
  Playwright 复核。

### 门禁记录

- `pnpm walnut lint:docs-refs`：**通过**（389 篇活文档；包名豁免 16 条、路径豁免 16 条；0 失效引用）。首跑发现
  1 处证据相对路径被写成仓库顶层脚本目录引用、以及门禁记录中的缩写路径，已改为非路径表述 /
  完整仓库路径后复跑通过。
- `pnpm walnut lint:adr`：**通过**（49 篇 ADR；编号连续、状态枚举合法、四个必需小节齐备、index 双向对齐；含 0047–0049）。
- `pnpm walnut lint:doc-ts`：**通过**（280 篇活文档里的 132 个 ts 块 + 5 个 json 块均可解析 / 合法 JSON）。
- `pnpm walnut lint:doc-budget`：**通过**（7 个常驻文件均在预算内：`AGENTS.md` 96%、`CLAUDE.md` 89%、
  `apps/docs/src/zh-CN/content/monorepo/index.md` 100%、`apps/admin/AGENTS.md` 97%、`apps/miniapp/AGENTS.md` 83%、
  `apps/docs/AGENTS.md` 96%、`apps/server/AGENTS.md` 100%）。
- `pnpm walnut build:docs`：**通过**（VitePress 死链门禁 + pagefind；327 个 HTML 文件、索引 325 页 / 1 language /
  24494 words；build complete 49.79s，命令总 51.7s）。
- `oxfmt --check`（62 个变更 / 新增文档）：**通过**（先 `oxfmt --write` 再 `--check`，All matched files use the correct format）。
- **未执行 / 未声称**：`prepush` / push（本地 commit 已完成 26 个，未 push）；外部发布门禁（真机 / OS / LNA / SmartScreen / 微信真机、
  多副本部署 / staging 演练、30 天生产观察、旧身份行 / 旧配置清理）；不把自动化和三端最终闭环写成这些门禁已通过。

### 复审发现与修复记录（2026-12-17）

> **状态**：独立多轮复审（Round 1 五路并行 reviewer + 独立对抗探针；Round 2 复审 / 对抗复跑）已完成；
> 发现 P1 / P2（无 P0）与残余问题全部在**本地工作区修复波次（未提交，未 push）**修复；修复后全量自动化
> 最终门禁通过。三端手工证据（`verification-artifacts/2026-12-17-auth-closure/`）为**修复波次前基线**，
> 修复后由完整自动化 + desktop loopback Playwright 复核，未重拍手工三端；外部发布门禁未执行。

#### 范围与前置

- 输入：2026-12-17 最终收口实现（26 commits `eb8ee611..b34d55f5`）之上的独立多路复审结论；
  复审覆盖服务端缓存 / 投影、Policy Center、身份 / 登出、TOTP / 备用码、多实例基础设施、四端客户端、
  测试与门禁。
- 约束：本轮只改文档 / 复审修复（代码 / 测试 / 迁移由修复波次在本地工作区完成）；不提交、不 push；
  外部发布门禁保持未执行；不把修复前手工三端证据说成修复后重拍。

#### 关键修复（逐域）

- **缓存 / 投影 fail-closed**：`APP:SETTING` getters 形状校验 + failClosed 默认；extract / 单键投影共享
  Redis 锁；投影失败本地 fail-closed overlay / 广播 / 有界重试；Lua merge 保留 TTL；`FunctionalGuard`
  校验迁移安全键完整 auth 对象 schema（部分对象 `{"authEnable":1}` → 50301，通用前端键仍缺省放行）；
  fresh-seed 默认值仍来自 Policy Center 投影。
- **Policy Center**：mode 读失败 → `readFailed` / preview 基线；部分对象调参默认补齐、安全门控缺失
  failClosed；simulate 非数组 / 嵌套非法输入 → 40099；179363 回填非法旧值持久化 `failClosedValue`、
  合法迁移、已有行优先、幂等、DOWN no-op；WeChat capability fallback `newUserSignup=0`。
- **身份 / 登出**：identity check / send-code 复用 OTP `sendEnable` / 滥用 / 日预算 / visitor / 限流；
  `/check` 统一接受（无存在性 oracle、被抑制目标不发码、中性文案 + 计时缓解）；keep-one advisory lock
  覆盖 update / status / unbind / unbindOAuth；`gender: null` → 40000；signout 原生 CAP / Origin 需核实
  RT 行 + 设备 + 非 cookie 通道（伪造 `x-client-type` 被拒）。
- **TOTP / 备用码**：bind 时间步 claim 防重放；备用码不授予 trusted device（`MfaVerified` WebAuthn 恢复
  trusted / 备用码清除禁用）；bind 串行 + 迁移 179364 去重 / 部分唯一索引 `uq_user_mfa_totp_device`；
  并发不同 ticket 单胜者；备用码重生成 no-store / 审计 / 旧码失效。
- **基础设施**：Redis 有界 connect / quit / destroy；事件总线 stop/start 竞态守卫 / 重连 handler 保留；
  运行期 tunable 热重应用；CAP file 共享卷不保证多副本安全 / TTL 校验 / Redis 超时语义；OPAQUE
  `takeStrict` Redis 错误 → 50002；IP 黑名单锁 / RMW / 去重 / 缓存；会话维护迁移 179362 pending 标记 +
  游标收敛（>1000 行）；worker 心跳指标 `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance,role}`
  - 逐 series Missing/Stale 告警；cleanup 指标标签 `cleanup_job`；nginx `/w/v1` SSE；角色 memo bypass /
    失效；after-commit 嵌套组合；监控表达式测试；`deploy/monitoring/{prometheus.yml,alerts.yml,dashboard.json}`。
- **客户端**：admin socket `auth` payload + 服务端 `handshake.auth` 回落 / 安全校验；`MfaVerified`
  WebAuthn trusted 恢复 / 备用码清理禁用；desktop 剪贴板仅真实 loopback origin（回退 / dev 拒绝）、
  内部 deep-link bridge、诊断本地化、确定性探测 / 配置隔离；miniapp Wot event normalizer 应用到 MFA /
  password / profile / login、setup-required 会话撤销 / 清态 / 停留登录、profile 加载失败 / dirty / reload
  守卫、legal `requiresAuth:false` 守卫、keepalive 注释如实；mobile MFA 5 路径 `x-refresh-token`、40102
  MFA→登录转换、secure storage flush await / 持久化验证、新增 `/profile` 路由 / 视图 / API + 测试；
  admin identity-check 中性文案。
- **测试 / 迁移**：`test:security` 扩面 **39 → 92 specs（805 tests）**；`auth-security-suite.drift.spec.ts`
  覆盖 integration specs；命名守卫修复 roots / `int-spec` 且 allowlist 归零；多实例测试 scoped Redis
  client kill + 非 DB0 fail-fast；新增迁移 `179362` SessionMaintenanceRetry、`179363` PolicyCenterBackfill、
  `179364` TotpBindUnique 及 PG 集成 / 迁移测试。

#### 最终验证读数（复审修复后当前树快照，2026-12-17）

- **包级 / 架构**：server unit / architecture **348 文件通过 / 1 skipped，3477 tests passed / 1 skipped**；
  contract **153**；admin **42 文件 / 376**；miniapp **54 / 542** + runtime **7 / 25**；mobile **28 / 237**；
  desktop **15 / 209** + `test:loopback` **9**；tooling scripts **1259 passed / 4 skipped**；release **249**。
- **仓库级**：根 types **25/25**、root test **30/30**、lint **25/25（0 errors）**；format / boundaries /
  madge / syncpack / lockfile / workflows / secrets / seed / docs 门禁全绿。
- **真实 PG / Redis**：`test:security` **92 files / 805 tests passed**（DB0 unchanged、无 FLUSH）；定向
  `app-settings-merge` / `redis-lifecycle` / `policy-center.pg` **3 files / 7 tests**；变更规格
  `policy-center-app-setting` / `external-oauth` / `guard-matrix` **3 files / 73 tests**；server-e2e
  default/new **9 passed / 4 skipped**、**66 passed / 36 skipped**；迁移 179362 / 179363 / 179364 测试通过。
- **生成物**：OpenAPI hash `4ef923f6…` 未变；api-types schema hash `d779393a…` 未变；auth manifest
  `sourceDigest=sha256:76c50924…`、`handlers=258` / `controllers=58` / `missing=0` / `allZero=true`。
- **三端与外部**：Web / Desktop / Miniapp 手工证据为修复波次前基线（README 已标注）；修复后以完整自动化
  门禁 + desktop loopback Playwright 复核，未重拍手工三端。未执行：真机 / OS / LNA / SmartScreen /
  微信真机、多副本部署与 staging 演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push（本地
  26 commits 已提交，复审修复波次未提交）。

#### 文档门禁（复审修复后最终回填）

- `pnpm walnut lint:docs-refs`：**通过**（389 篇活文档；包名豁免 16 条、路径豁免 16 条；0 失效引用）。
- `pnpm walnut lint:adr`：**通过**（49 篇 ADR；编号连续、状态枚举合法、四个必需小节齐备、index 双向对齐）。
- `pnpm walnut lint:doc-ts`：**通过**（280 篇活文档里的 132 个 ts 块 + 5 个 json 块均可解析 / 合法 JSON）。
- `pnpm walnut lint:doc-budget`：**通过**（7 个常驻文件均在预算内：`AGENTS.md` 96%、`CLAUDE.md` 89%、
  `apps/docs/src/zh-CN/content/monorepo/index.md` 100%、`apps/admin/AGENTS.md` 97%、`apps/miniapp/AGENTS.md` 83%、
  `apps/docs/AGENTS.md` 96%、`apps/server/AGENTS.md` 100%）。
- `pnpm walnut build:docs`：**通过**（VitePress 死链门禁 + pagefind；build complete）。
- `oxfmt --check`（变更文档）：**通过**（先 `oxfmt --write` 再 `--check`，All matched files use the correct format）。
  证据目录 README 与三端 `final-evidence.md`（gitignored）同步更新并格式化；证据路径与截图数量（Web 28 / Desktop 12 /
  Miniapp 9）核对存在。
- **未执行 / 未声称**：`prepush` / push / CI（本地 26 commits 已提交，复审修复波次未提交）；外部发布门禁（真机 / OS /
  LNA / SmartScreen / 微信真机、多副本部署 / staging 演练、30 天生产观察、旧身份行 / 旧配置清理）；三端手工证据
  未在修复后重拍。

## 模板（后续夜间任务复制）

```text
## YYYY-MM-DD · 主题
### 范围与前置
### 阶段表
### 时间线
### 决策记录
### 遗留登记
### 门禁记录
```
