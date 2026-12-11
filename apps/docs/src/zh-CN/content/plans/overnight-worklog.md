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
