# 前后端契约收口计划

> **定位**：把[前后端契约方案评估](/content/industry-research/frontend-backend-contract-assessment)判定的残差与 2026-11-30 三路盘点（server 侧语义值穷举 / admin 侧手写镜像反查 / OSS 共享包分类）的结论落成可执行批次。评估篇负责「为什么」，本篇负责「怎么做、怎么验」。
> **读者**：评审与执行批次的仓库所有者与 agent。各批独立可交付，按序号推进但允许并行（openapi 有意 diff 的批次除外，见 §3 串行约束）。
> **权威边界**：批次拆解、验收标准与已拍板决策以本篇为真源；路线判定以评估篇为真源；[ADR 0016](/content/adr/0016-validation-strategy) / [ADR 0023](/content/adr/0023-contract-uplift-and-route-parity-gates) 的决策不因本篇改变 —— 本篇是 0023 模式的延续收尾。盘点证据（file:line 级）以附录为准，与代码冲突时以代码为准并回改本篇。
> **状态**：**已完成（C0–C12）**。v2 于 2026-11-30 评审后扩写，此后按批次推进；批次表的状态列与提交号为准，未完成项在表内单独标注。
> **2026-12-16 追记**：本文记录 2026-11-30 C0–C12 收口；自服务权限 `MePermissions`（`me:auth:opaque:changePassword` 及偏好 PATCH 的 4 个权限点）随后已在 auth 收口批次移除，seed 菜单 / 角色授权同步清理；contract 权限分组现仅 `SystemPermissions` / `AppPermissions`，权限码与 seed 以当前代码 / 门禁为准。

## 0. 已拍板决策（2026-11-30 评审）

| #   | 决策项    | 结论                                                                                                                                  | 落点              |
| --- | --------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| D1  | 收束范围  | 四组全收：权限码 + seed parity、wire 枚举包、校验常量 + OpenAPI 结构修复、字典对齐                                                    | C3 / C5 / C6 / C7 |
| D2  | BasicMode | 统一到 `scope`（运行时现状；改 server 类型声明，seed 与 admin 不动，零数据迁移）                                                      | C0                |
| D3  | 登录口令  | **8..80**，仅长度进 contract；复杂度只作前端 UX 提示（`checkStrStrong` 保留不强制），不做服务端校验                                   | C6                |
| D4  | 顺带收编  | 可迁档小枚举、路由常量补全、e2e 桥扩容 + 常量收编三项纳入                                                                             | C5 / C8           |
| D5  | C2 方案   | 方案 A：server 拆响应面 DTO（id 必填），alias 层垫层全删                                                                              | C2                |
| D6  | 无 id 行  | AppLogger / AppMonitorCache 由 server 补真实 id，BaseAPI 约束不变；C2 验收 = 垫层清零                                                 | C2                |
| D7  | 不纳入    | 加密信封 tag/字段 contract 化、生成物替换扩大（SettingBackend / user_preference wire / updateProfile 等）—— 记入附录 D 候选，不排批次 | 附录 D            |

**晨会拍板（2026-12-01）**：

| #   | 决策项               | 结论                                                                                                                                                                                                                                                                                                                                                        | 落点         |
| --- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| D8  | 敏感操作 MFA 通道    | **实现**：`verifyMfaCode` 真实 TOTP 校验 + 40119 按用户绑定下发 mfa 方式 + int-spec（终结「禁用且烂尾」状态）；**策略扩围（owner 追认，2026-12-01）**：`identity_manage` / `email_status_toggle` 两个 operation 覆盖追加 mfa——此二者是全部敏感守卫端点，不补则 D8 效果不可达；纯追加无降级（mfa=HIGH ≥ account_critical 的 MEDIUM）                         | C10-1        |
| D9  | Locale 扩展口径      | **封闭**：Lang CRUD 加 contract Locale 值集校验（非法 lang 40099）+ DB CHECK，消灭「插入了但界面静默回退英文」                                                                                                                                                                                                                                              | C10-2        |
| D10 | paths 推导立项       | **升级为本轮开工（2026-12-01 二次拍板）**：①占位语法统一（contract `:id` → OpenAPI `{id}`，route parity 与消费面同步）；②admin url/query 切 paths 推导（95 个 API 函数全约束，5 处手写 query 类型化）——**url/query 的路径字面量 100% 受 paths 约束（响应面不在内）**；响应类型按硬验收不重做（保持语义别名），`EndpointData` 仅作基座导出、待响应面批次启用 | C9（已执行） |
| —   | oasdiff / Spectral   | **已拍板接入（owner 指令「两个都接、不等第二个消费者」）**：2026-12-01 重新联网核验后路线无更优替代——已随 C11 落地（Spectral 进 prepush、oasdiff 进 CI openapi job + `contract:diff` 命令）                                                                                                                                                                 | C11          |
| D11 | 契约工具链落位       | **方案一**：不建新包，Spectral / oasdiff / 可迁移的 fs 型 parity 落 `tooling/scripts` 的 `contract:*` 命令族（ADR 0029「命令表唯一家」；check-seed 先例）；server 只留 export CLI（AppModule 组合根，ADR 0022 D4）与 ErrorMap 类码校验（import server 运行时）两个搬不动的                                                                                  | C11          |
| D12 | minStrength 纸面矛盾 | **维持现实 + 文档化**：account_critical 实际允许 email（LOW）验证——安全上可接受（email 已验证过本人身份）；minStrength 语义写清为「策略意图声明，执行面由 supportedMethods 决定」；「真实执行强度闸」列为未来安全增强（会阻断未绑手机/TOTP 的用户）                                                                                                         | C13          |
| D13 | gbt_sex 映射口径     | **映射表纳入 parity**：check-seed 校验 dict 字符串值与 DTO 数值按 `String(v)` 映射后全等（映射规则写死并注明原因）                                                                                                                                                                                                                                          | C13          |
| D14 | 产品 UX 三件         | **挂账**：recover:mine 入口、admin 语言页收敛只读、monitor 卡片重排——等真实用户反馈或产品排期                                                                                                                                                                                                                                                               | 附录 D       |

## 1. 目标与非目标

**目标**（G0-G8）：

| 编号 | 目标                                                                                          | 主要证据（附录） |
| ---- | --------------------------------------------------------------------------------------------- | ---------------- |
| G0   | P0 缺陷修复：今天就坏 / 静默失效的漂移清零                                                    | 附录 B           |
| G1   | 请求类型生成化：`apps/admin/src/api/request.d.ts` 手写面收敛到带理由残留                      | 附录 C §1        |
| G2   | shim 源头修复：`packages/generated/api-types/src/index.ts` 垫层清零（方案 A + 无 id 行补 id） | 附录 C §1        |
| G3   | 权限码上收 contract + 双 parity 门禁（controller ↔ contract、seed ⊆ 全集）                    | 附录 A §1 / C §3 |
| G4   | route parity 盲区收口 + spec 路由覆盖率 + 菜单 name/component 对账                            | 附录 C §4        |
| G5   | wire 枚举上收（应迁 9 组 + 可迁档小枚举）+ admin 手写窄化改显式派生                           | 附录 A §2        |
| G6   | 校验约束常量上收 + field 装饰器 min/max/pattern 同步进 OpenAPI（结构修复）                    | 附录 A §3        |
| G7   | 字典对齐：dict type 名进 contract、4 张漂移 seed 修正、seed ↔ contract parity                 | 附录 A §4        |
| G8   | 路由常量补全（15 处 BaseAPI 前缀 + 方法级端点）+ e2e 桥扩容与常量收编                         | 附录 C §2 / §7   |

**非目标**（判定依据见评估篇；本次评审排除项见 D7 与附录 D）：

- 不迁移 Zod / Standard Schema（ADR 0016 触发条件未满足）。
- 不引入 tRPC / ts-rest / oRPC，不引入 hey-api / orval / kubb 生成 client（评估篇 §4.5）。
- 不给 `@walnut/http` 加任何 workspace 依赖。
- 不动 contract 的「语义轨 vs wire 轨」分工与 `openapi:check` 零 diff 门禁本身。
- 不做登录口令复杂度的服务端校验（D3：OPAQUE 架构下服务端只见派生参数，强校验无意义）。
- 不迁 env 派生值（ADR 0003）：API 前缀 / 版本、cookie `__Secure-` 前缀逻辑、token 有效期、cron / 队列名等（盘点已逐项标「不该迁」，见附录 A §5）。

## 2. 每批验收基线

机械验收，全绿才准提交：`pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm prepush`（已含 contract 快照、entries drift、route parity、openapi 零 diff、docs-refs、adr、doc-ts）+ 该批新增门禁通过 + 该批「手测点」。

**openapi 有意 diff 的串行约束**：C0（BasicMode / MFA transport）、C2（响应 DTO）、C6（min/max 进 OpenAPI）都会改 `apps/server/openapi.json`。这三个批次之间**串行推进**（每批单独 PR、diff 逐条审、重跑 `pnpm -C apps/server openapi:generate`），与其他批次并行不受限。

**提交口径**：scope 用真实包名（`feat(admin)` / `feat(server)` / `feat(contract)` / `feat(e2e)` 等）；C0 / C2 / C6 的 openapi 变更各自单独成批，不与其他职责混提交。

## 3. 批次总览

| 批  | 内容                                       | 前置               | openapi 有意 diff                           | 状态                                                                                                                                           |
| --- | ------------------------------------------ | ------------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| C0  | P0 缺陷修复与死物清理（G0）                | —                  | 是（BasicMode / MFA transport）             | ✅（`8f1a5c16` contract / `aa4f5c1b` server / `4756b0f9` e2e / `521c23f4` admin）                                                              |
| C1  | 请求类型生成化（G1）                       | —                  | 否（实际零 diff：删的是从未被扫描的死 DTO） | ✅（`91021031` api-types / `34f0c608` admin / `7556bb29` server）                                                                              |
| C2  | Safe shim 源头修复（G2，方案 A + 补 id）   | —                  | 是                                          | ✅（`b0b9bd66` server / `23544c66` api-types / `342c5c68` admin）                                                                              |
| C3  | 权限码上收 + 双 parity 门禁（G3）          | —                  | 否                                          | ✅（`a2ba22f4` contract / `7026a584` server / `4a1e98a9` parity / `64e022d1` admin / `4eacfd6b` e2e / `9b661c5f` seed / `7ed3d2a6` seed gate） |
| C4  | drift 盲区 + spec 覆盖率 + 菜单对账（G4）  | 建议 C3 后         | 否                                          | ✅（`7633bd84` route parity / `69338a06` ErrorMap+i18n / `e30b7ec8` 盲区记录 / `ef9caf3c` seed 门禁 / `652c9113` 菜单名对齐）                  |
| C5  | wire 枚举上收 + 可迁档小枚举（G5）         | —                  | 否（值集不变，只换真源）                    | ✅（`84f7966d` contract / `f5b461d9` server / `bccf2b6f` api-types / `3a28af17` admin）                                                        |
| C6  | 校验常量 + field 装饰器 swagger 同步（G6） | 建议 C5 后         | 是                                          | ✅（`5464d608` contract / `d27904e5` server / `1761f012` admin）                                                                               |
| C7  | 字典对齐（G7）                             | C5（枚举模块就位） | 否                                          | ✅（`3e072a99` contract / `9d6e67b5` server / `543f920d` admin / `0e001cb8` tooling）                                                          |
| C8  | 路由常量补全 + e2e 桥扩容（G8）            | C3（权限常量）     | 否                                          | ✅（`8c533845` contract / `e7beea6f` route parity / `fe54b920` admin / `9a99ea09` e2e）                                                        |
| C9  | paths 推导（D10：占位语法统一 + 签名推导） | C8                 | 否（server 装饰器未动，openapi 零 diff）    | ✅（`a326a869` contract / `8736a2da` api-types / `10c776c9` admin）                                                                            |
| C11 | 契约工具链接入（Spectral + oasdiff，D11）  | C10                | 否（工具只读）                              | ✅（提交清单见 §4 C11 验收段）                                                                                                                 |
| C12 | parity 迁移 + WARN 收敛（D11 后半）        | C11                | 否（工具只读）                              | ✅（提交清单见 §4 C12 验收段）                                                                                                                 |

建议主线：C0 → C1 → C2 →（C3 ∥ C5 → C6 → C7 → C8）→ C4 → C9。

## 4. 批次详解

### C0 P0 缺陷修复与死物清理（G0）

盘点确认「今天就坏 / 静默失效」的清单，全部是修复、不涉及新门禁。文件级工作分解：

**权限错配（4 处）**：

1. `apps/admin/src/views/me/tabs/security/tab3/device.vue` 解锁按钮的 `auth` 由 `system:user:device:lock` 改为 `system:user:device:unlock`（server 端点要求 unlock：现状只授 lock 的角色看得到按钮但必然 40105、只授 unlock 的看不到按钮）。
2. `apps/server/db/seed/sys_menu.json` 补登记 `system:user:device:unlock`（seed 现缺该权限，不补则上一条修完按钮仍不可见）；重灌 seed 按数据库初始化口径执行。
3. ~~`apps/admin/src/views/system/user/index.vue` 的 `auths` 补 `system:user:deleteMany`~~（**已撤销，2026-11-30 用户拍板**）：实施后 review 发现 server 从未实现 user 批量删除端点，补 auths 会把死按钮变成可见的死按钮；产品口径是**用户与角色都不支持批量删除**（角色连单个删除都没有），无端点是设计使然——已撤回该 auth 并从 seed 删除 `system:user:deleteMany` 死权限行（数据一并移除）。
4. `apps/admin/src/views/app/monitor/cache/index.vue` 的「清空全部」按钮补 `app:monitor:cache:clear` 门禁。
5. `apps/admin/src/views/app/monitor/server/index.vue` 给 cpu / os / disk / battery / time 五张卡补 `WAppAuthorize`（现状仅 memory / system / network 三卡有门禁，其余直接吃 40105）。

**BasicMode 统一 scope（D2）**：

6. `apps/server/libs/const/src/app/setting.ts` 的设置作用域常量值统一为 `scope`（类型声明与 seed / admin 运行时对齐；seed `apps/server/db/seed/app_setting.json` 与 `apps/admin/src/const/app.ts` 不动）；`openapi.json` 的 `mode` enum 随导出更新。

**认证链路**：

7. `apps/e2e/lib/protocol/client.ts` 的 OPAQUE server identifier 硬编码改为读 env（与 `apps/e2e/lib/account-fixtures.ts` 同源取 `APP_NAME`；现状一处读 env 一处硬编码，部署改名时登录必坏）。
8. `apps/admin/src/api/request.d.ts` 的 `OTP.Verify.verifyCode` 由 `number` 改 `string`（server 与生成物均为 string，现状类型错位）。
9. TOTP 输入框按 server 真源调整（已按实际结构执行，含一处清单纠偏）：登录 / 备用码通道改 6..20——`apps/admin/src/components/Global/VerifyAuth/components/VerifyCode.vue` 的 TOTP 分支拆为可变文本框（SMS / Email 仍为 6 位分格 OTP 输入）、`apps/admin/src/views/error/MfaVerified/index.vue` maxlength=20；`apps/admin/src/views/error/MfaRequired/totpModal.vue` 是**绑定**通道（`SysUserMfaBindTotpDTO` 严格 6 位数字），保持 6 位并加理由注释——计划原列该文件属误列（C0 review 已核）。

**server 侧缺口**：

10. 响应码 i18n 补三键：`apps/server/apps/api/src/i18n/zh_CN/response.json` 与 `en_US/response.json`（及 `apps/server/libs/types/src/i18n.generated.d.ts`）补 `40608` / `40609` / `40610`（guard 真的会抛，现状返回未翻译 key）。
11. 错误演练 ErrorMap 补缺码：`apps/server/libs/app-domain/src/error/error.controller.ts` 补 `40608 / 40609 / 40610 / 40667 / 42900 / 42901 / 50002 / 50003 / 50303`。
12. contract MFA transport 值集补 `cable` / `smart-card`（`packages/platform-any/contract/src/mfa.ts`，对齐 server WebAuthn DTO 的 7 值标准集）；`apps/server/libs/identity/src/user_mfa/webauthn/webauthn.service.ts` 的允许集（4 值）是策略而非值集，保持并在注释标注两者关系。

**死物清理**：

13. 删除 `apps/admin/src/utils/persistent/migrate.ts` 的 `/api/reset-cookies` 调用（server 无此路由，每次升级白打 404）。
14. `apps/admin/src/utils/http/interceptors/response/catch.ts` 的 `{ name: '500' }` 改 `layoutConst.serverError.name`（`'500'` 不是任何内置路由名）。
15. 删除 `apps/admin/src/const/app.ts` 的 `AppConstFontSize`（名为 FontSize 实为 Locale、全仓零消费）与 `apps/admin/src/socket/event.ts` 的 `AppSocketRooms` 死导出。
16. `apps/server/apps/api/src/socket/socket.gateway.ts` 的 dev 遗留事件（`hello` / `onMessage`，注释自认不在类型定义中）删除或标注 dev-only，批内定。
17. `apps/server/libs/const/src/app/task.ts` 两个零注册 cron 名（`AUTH_STATE` / `SYS_INIT_DEVICE_ID_LIST`）删除或注明保留理由。
18. `apps/admin/src/views/system/log/operate/schema.ts` 的 `actionType` 字典名改 `sys_action_type`（现状错用 `sys_operate_type`，与表格列不一致，见附录 A §4）。

**验收（已执行，2026-11-30）**：prepush 30/30 段全绿；contract 快照一次有意 diff（transport +2）；openapi 有意 diff 实际仅 BasicMode 3 处 enum——MFA transport 常量不在任何暴露 DTO，无 openapi 影响（计划原预期两者都有，已订正）。代码级手测点逐项自查通过，其中一处归属回填：「日志页 AUTH 行中文标签」依赖 C7 的 `sys_action_type` seed 补值，**归属改判 C7**（C0 review P1 处置，取改法 B；C7 已补 seed + 中文标签：`9d6e67b5`）。两路 review 的另一处 P1（user 批量删除死按钮）按用户拍板处置：撤回 auths + 删 seed 死权限（见第 3 条订正）；其余 P2 / P3 挂账见附录 D。

### C1 请求类型生成化（G1）

判据沿用 device initial 先例（`apps/admin/src/api/request.d.ts` 的 `System.Deivce.Initial` 注释）：**请求面就是生成物本身，不再有 shim**。`request.d.ts` 共 31 个手写成员（口径 2026-11-30），逐项归属：

| 成员                                                       | 归属                                      | 说明                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Auth.OTP.Send / Verify`                                   | 改生成物（`OtpSendDTO` / `OtpVerifyDTO`） | `verifyCode` 类型修正在 C0 已做                                                                                                                                                                                                                                                                          |
| `Auth.MFA.Totp.Bind / Verify`                              | 改生成物                                  | 生成 schema 已齐                                                                                                                                                                                                                                                                                         |
| `Auth.MFA.Webauthn.RegisterVerify / AuthenticateVerify`    | 改生成 schema + 三方类型交集              | 保留 `@simplewebauthn/browser` 的 `RegistrationResponseJSON` / `AuthenticationResponseJSON`（三方类型比 wire 更精确），其余字段取交集                                                                                                                                                                    |
| `Auth.MFA.Totp.Generate`                                   | **删除**                                  | server 该端点无 `@Body()`，手发的 `{ name }` 被静默忽略；连带删 `apps/admin/src/api/auth/mfa.ts` 的 data 参数与拼名逻辑                                                                                                                                                                                  |
| `Auth.KickOutAllDevices / KickOutAllDevicesForAdmin`       | **删除**                                  | 无 server 真源、无调用方                                                                                                                                                                                                                                                                                 |
| `Auth.Opaque.Register.Start / Finish`                      | **删除**                                  | 原被改密 API（`api/auth/opaque.ts`）借名，改用生成物后成为死成员（C1 review 订正：非「无调用方」）                                                                                                                                                                                                       |
| `Auth.Opaque.Login.* / Admin.*`                            | 改生成物                                  | `AuthOpaqueStartSignInDTO` 等；`ClientError` 联合改从 contract 派生（依赖 C5，可先类型后常量）                                                                                                                                                                                                           |
| `Auth.Password`                                            | **保留 + 改名** `LoginFormModel`          | 客户端表单模型：OPAQUE 流程 server 永远收不到明文 password；移出 `IRequestPayload` 命名空间                                                                                                                                                                                                              |
| `Auth.Google`                                              | server 侧批内小拍板                       | `libs/auth/src/modules/google/google.dto.ts` 是死 DTO（controller 无 `@Body()`，body 由 passport strategy 读）——推荐挂上 DTO 让 OpenAPI 文档化，或删 DTO；admin 裁决前保留手写 + 理由注释。**已裁决（编排方）：删 DTO**（行为零变更；挂 `@Body` 会凭空引入校验语义）——已执行（`7556bb29`，该文件已删除） |
| `System.UserIdentity.Status / Verify / Check / Bind`       | 改生成物 + 显式路径参数                   | server 把 `type/purpose` 放路径、body 只剩剩余字段；现状手写混在一起会掩盖分工                                                                                                                                                                                                                           |
| `System.Deleted.Recover`                                   | 改生成物（`SysDeletedDTORecoverRequest`） |                                                                                                                                                                                                                                                                                                          |
| `System.Deivce.Initial`                                    | 保留（已是生成物）                        | 仓内正确范例                                                                                                                                                                                                                                                                                             |
| `System.UserDevice.UpdateName / ForceQuit / Lock / Unlock` | 改生成物 + 路径参数                       | `deviceId` 走路径，body 只剩字段                                                                                                                                                                                                                                                                         |

**验收**：`request.d.ts` 只剩 4 条带理由条目（LoginFormModel、Google、WebAuthn 三方交集、Device.Initial）；admin 全量编译零新增 `as`。

**验收（已执行，2026-11-30）**：prepush 30/30 段全绿（lint / types:check / test 各包全过）；`request.d.ts` 31 → 4 条带理由残留；admin 的 `as` 断言计数与基线持平（零新增、零删减）。**openapi 零 diff**（Google 按「删除死 DTO」方案处置，该 DTO 从未进入 swagger 扫描），因此本批未单独成 openapi 提交。与归属表的三处偏差已按批内小拍板处置并如实记账：

1. `Auth.Opaque.Admin` 实际只有两个成员有 server 真源（`password/update/start|finish`；另有 `password/clear` 走 `clearPasswordAPI` 的手写 `{ id }`）。`ResetPasswordStart/Finish` 既无 server 端点也无调用方 —— 属死成员，从「改生成物」改判为删除。
2. 「`Totp.Generate` 的指纹拼名逻辑」不在 `mfa.ts`（那里只有透传），而在调用点 `views/error/MfaRequired/totpModal.vue` 的 `name` 入参上；随 `data` 参数一并移除，bind 通道的指纹名保留（server 真收）。
3. `packages/generated/api-types` 的语义别名提交用 `tooling` scope：commitlint 的 `SCOPES` 白名单未登记 `api-types`（README 既定的兜底口径），发版归属仍按路径优先落在 `@walnut/api-types`。登记新 scope 是独立的小改动，未夹带进本批。
4. （C1 review 订正）「`Opaque.Register.Start/Finish` 无调用方」表述不实：它们原被 `api/auth/opaque.ts` 的改密 API 借名（调用点 `user-auth.ts`），改用生成物 `AuthOpaqueStart/FinishChangePasswordRequest` 后才成为死成员——删除正确、理由已在本表订正。

另记一处实现取舍：WebAuthn 的「三方交集」采用 `Omit<生成物, 'response'> & { response: 三方类型 }` 而非裸 `A & { response: B }` —— 三方类型是 interface、没有隐式 index signature，裸交集会让 `RegistrationResponseJSON` 不可赋值给生成物的 `{ [key: string]: unknown }`，只能靠 `as` 硬塞（本批禁止新增断言）。

### C2 Safe shim 源头修复（G2，D5 / D6 已拍板）

1. **server 拆响应面**：在 `ApiWalnutOkResponse` / CRUD 工厂的**响应声明**处换用 id 必填的响应 DTO（对 Safe DTO 派生响应子类或重声明 `id` 必填），list 过滤面不动。涉及模块 = alias 层垫层的全部出现：menu / role / dept / user / device / device historyUsers / lang / locale（`groupKey` 语义一并进响应 DTO）/ dictType / dictData / logOperate / logAuth / deleted / appSetting。
2. **无 id 行补 id（D6）**：`AppLoggerDTO` / `AppMonitorCacheDTO` 在 server 侧补真实 id 字段（uuid 或稳定标识），admin 的 rowKey 逻辑不变。
3. **admin 删垫层**：`packages/generated/api-types/src/index.ts` 全部 `& { id: string }` 与 `& { id: string; groupKey: string }` 手写垫层删除（DESIGN-ISSUES 两处虚构随 server 补 id 一并消掉）。

**验收**：alias 层垫层清零；`openapi:check` 有意 diff 一次、单 PR；admin 全量编译过；contract 快照不受影响（wire 轨变更走 OpenAPI diff 审阅）。

**验收（已执行，2026-11-30）**：prepush 全绿（lint / types:check（admin / e2e / server 全过）/ test / format / openapi 零 diff 复验）。`openapi.json` 一次有意 diff，逐条可解释：新响应 DTO schema（`*DTOResponse`）的 `id` 进 `required`（locale 另含 `groupKey`）、list 响应行的 `required` 增补 `id`（**locale 行例外：只增补 `groupKey`——分组行无 id**）、logger / cache 两个组装行 schema 新增稳定 `id` 字段；只被响应引用的旧 Safe / DTO schema 随引用改指退出 `components`（无引用者不导出，非删除行为）；logOperate 的 read 文档由 `SysLogOperateDTO` 改指 Safe 派生的响应 DTO —— 快照两列不再出现在该端点文档里，与运行期 `ReadResponse extends Safe` 的事实对齐（快照仍由专门端点 `SysLogOperateDTOSnapshotResponse` 文档化）。实现走「Safe 派生响应子类 + `RealPartialType.requiredKeys`（只覆盖 swagger 面，请求派生 IsOptional 保留）」，Safe 与 list 过滤面零改动。两处与任务清单的偏差已记账：`refactor(api-types)` 的 scope 未登记进 commitlint `SCOPES`（按 C1 同款 `tooling` 兜底）；`AppMonitorUser` 不在本小节的模块清单，但属垫层基准（执行前 grep 复扫），响应 DTO 一并拆出。双 review 结论可合（P0 / P1 零）；**紧邻小修跟进中**：locale 单行 / read 文档口径对齐 wire（review P2-1）与 lint-staged 对生成物-only 暂存的假失败（review P2-2，C6 前必须修好）。

### C3 权限码上收 + 双 parity 门禁（G3）

迁移模式沿用 ADR 0023 Decision 1（按值迁 + server re-export 壳）。全集：29 个 controller 的 128 个唯一权限串（口径 2026-11-30 盘点，附录 A §1）。

1. contract 新增 permissions 模块（形态示意，全集以盘点表为准）：

   ```ts
   // 示意（非定稿）：分组与全集以 C3 盘点表为准
   export const SystemPermissions = {
     USER: {
       LIST: 'system:user:list',
       CREATE: 'system:user:create',
       DELETE_MANY: 'system:user:deleteMany',
     },
   } as const

   type Leaves<T> = T extends string ? T : Leaves<T[keyof T]>
   export type SystemPermission = Leaves<typeof SystemPermissions>
   ```

   范围：`system:*` 全部（**不含** `system:user:deleteMany` 与 `system:role:delete`——用户与角色不支持批量 / 单个删除，此二者是死权限；前者已在 C0 从 seed 移除，后者随本批 seed 对账移除）、`app:setting/*`、`app:monitor/*`、`app:logger/*`、`app:key:read`、`app:shared:*`、`me:auth:opaque:changePassword`、TOTP / OPAQUE 权限；`app:health:*` 一并收（可迁档）；`app:demo:*` / `app:error:test` 不收（无跨端消费）。

2. server：29 个 controller 的本地 `const Permissions` 改引用 contract（或薄 re-export），`WalnutAdminDecoratorHasPermission` 实参不变；顺带清理死常量（如 `apps/server/apps/api/src/modules/system/identity/user.controller.ts` 的 `DELETE_MANY` 与 `PASSWORD_RESET`——无端点、不在 seed，随本次上收一并删除）；同批清理 password 侧死物：`libs/identity/src/user/dto/password.dto.ts` 的 `ResetPasswordDto` / `UpdatePasswordDto`（零引用，C1 review 发现）。
3. admin：50 处模板拼接 + 22 处字面量改常量引用（消费面清单见附录 C §3）；`authKey` 约定映射随常量化消失。
4. e2e：`apps/e2e/lib/protocol/contract.ts` 桥增导出权限常量；spec 里 23 处手写权限串改桥（与 C8 桥扩容协同，权限部分属本批）。
5. **新门禁两条**：
   - permissions parity spec（落 `apps/server/apps/api/test/architecture/`，仿 route parity）：扫描全部 `HasPermission` 装饰器实参 ↔ contract 全集，双向锚定 + 全局唯一。
   - seed 权限 parity（扩展 `tooling/scripts/src/ci/check-seed.ts`）：`sys_menu.json` 中出现的权限串 ⊆ controller 权限全集（单向往，防死权限；「每个权限必须有菜单登记」不做强约束）。
6. seed 对账：删除 2 个死权限（`system:role:delete`、`app:health:database`；`system:user:deleteMany` 已在 C0 修复中移除）；补登记仅限「页面存在但 seed 缺登记导致不可见」的项（C0 已处理 unlock；其余 code-real-but-seed-missing 项列附录 A §1，是否进菜单是产品侧决策）。

**验收**：admin / e2e grep 不到 `system:` / `app:` 权限模板拼接与裸字面量（豁免：demo 页与显式清单）；server 本地 const 清零；两条 parity spec 双向绿；contract 快照已审。

**风险**：权限串改名是行为变更——快照 + 双 parity 三闸兜住；`sys_menu` 运行时数据是数据不是代码，本批只对账不重编菜单结构。

**验收（已执行，2026-11-30）**：prepush 30/30 全绿；OpenAPI 零 diff（权限串值不变、`HasPermission` 不进 swagger）；contract 快照一次有意 diff（仅新增 permissions 模块条目与 3 个运行时分组导出）。实扫口径与 2026-11-30 盘点的差异已记账：

1. **controller 面**：带权限执行点的 controller 32 个 = `const Permissions` 文件 29 个（含 demo / error）+ 3 个命名变体（`opaque.admin` / `opaque.user` / `totp`）。按计划排除 demo / error 后**上收 30 个**；那两个排除项保留本地常量（`app:demo:*` / `app:error:test` 无跨端消费），因此「本地 `const Permissions` 清零」严格成立面是 27/27（含该变量名的文件），另有 3 个变体名一并清零。
2. **权限串全集**：实扫 128 个唯一串（含死常量与 `app:key:read` 的 SetMetadata 形态）→ contract 收 **116 个**。差集 = demo 6 个（`app:demo:*` ×5 + `app:error:test`）+ 死常量 6 个（`system:user:deleteMany` / `system:user:pass:reset` / `system:lang:delete` / `system:user:mfa:totp:showQrcode|rebind|showBackupCodes`）。盘点表里的 `system:role:delete` 只在 seed 出现（代码从未声明），不属 contract 面。
3. **死权限实际 4 个而非 2 个**：除计划内的 `system:role:delete` / `app:health:database` 外，当批复扫发现 `system:lang:delete`（代码有常量、seed 有行、无 delete 端点）与 totp 的 3 个 `// TODO fulfill` 占位常量；本批一并清理。seed 删除 3 行（role:delete / health:database / lang:delete），均未被 `sys_role_menu` 授予。
4. **admin 消费面**：19 个文件（10 处 `authKey` 模板拼接 + menu 页动态动作拼接 + 其余字面量）；`system:lang:delete` / `system:lang:deleteMany` 两个 phantom auths 随死权限移除；demo 页（`views/demo/**`）按计划豁免。
5. **两条门禁**：permissions parity spec 8 条用例（双向锚定 + contract 值唯一/形态 + 扫描完整性 + 两个篡改自测）；`check-seed` 新增 4 条用例（死权限报红 / 正对照 / 空解析抛错 / 真实 contract 可解析）。`WalnutCrudDecorators` 不接收也不生成权限实参（权限始终是 controller 里独立的 `HasPermission` 装饰器），该边界在 spec 头注释如实记录。
6. **e2e**：桥增导出 `SystemPermissions`；4 个 spec 的手写权限串改桥（注释保留为说明文字）。
7. `pnpm walnut openapi:check` 零 diff；`pnpm walnut db:seed:pg` 幂等重放通过（upsert-only 不回收旧行，本地历史库的 3 行死权限需重建库或手删）。

### C4 drift 盲区收口 + spec 覆盖率 + 菜单对账（G4）

1. route parity spec 支持 `WalnutCrudDecorators` 展开的路由（解析工厂调用参数，不硬编码 controller 清单），消掉 spec 头注释的已知盲区主体。
2. **spec 路由覆盖率测试**（新增；评估篇 §5.5：Formbricks 防漂移三件套里本仓唯一缺的一件）：断言每条真实路由（含 CRUD 展开）都出现在 `apps/server/openapi.json` 的 `paths` 里。分工：route parity 管「路由 ↔ contract 常量」，覆盖率管「路由 ↔ 文档」。
3. 菜单对账：先实测 `apps/admin/src/router/utils/route.ts` 的 `resolveViewModules` 对「`node.component` 匹配不到 glob 集合」的行为（现状返回 undefined 仍注册路由 → 页面空白无编译红）；按实测结果补「seed 菜单 component ∈ glob 集合」与「seed 菜单 name ↔ admin 组件 `defineOptions({ name })`」的对账门禁（keep-alive / tab 缓存依赖两者一致；形态可以是 e2e 断言或构建期校验脚本）；对账前先校验全部菜单行的 `type` / `ternal` ∈ contract 枚举值集（C4 review P2-3：拼错值的行会静默绕过整条对账）。
4. （拍板项）oasdiff 接线：判据不变（出现第二个 API 消费者时价值转正），落点 CI openapi job 之后，接 prepush 表要过三表同步纪律。
5. （C0 review 挂账转正）ErrorMap 补 `40402`（`NOT_FOUND_ROUTE_NOT_FOUND` 有异常类无映射，错误演练会 `new undefined()` → 50000）；新增「响应码 enum（除 20000）⊆ ErrorMap 键集」机械门禁，杜绝同类缺口；新增 i18n JSON ↔ `apps/server/libs/types/src/i18n.generated.d.ts` 的 parity 测试（照 check-seed 形态——该生成物无守卫，曾长期漂移 50+ 键），且 response 双语翻译须**覆盖 contract 全部业务码**（C4 review P2-1）。
6. （C3 review 挂账转正，门禁加固）`check-seed.ts` 的 contract 解析先剥注释再取串（现状 `/…/g` 会把注释里的单引号串算进全集）+ 补「注释串不算数」「`permission` 非字符串」「contract 文件缺失抛错」三条用例；permissions parity spec 头注释补「import 别名盲区」（`import { … as HP }` 形式的执行点当前不可见，全仓无别名故风险低），或扫描前解析 import 别名表。
7. （C7 review 挂账转正，门禁增强）字典 parity 增强：受管字典的值集比较由 `Set` 改排序数组并显式报重复值；受管字典行的 label 必须在 zh_CN / en_US 的 `sys_locale` 中存在（缺翻译判红）；`app_setting_type` / `sys_type` 两张值集现成、有真实消费点，一并纳入 parity（`gbt_sex` 的字符串 ↔ 数值映射口径待拍板，缓纳）。
8. （C8 review 挂账转正，门禁加固）route parity 的 pattern 匹配补「模板段逐段同名」断言（contract `:id` vs 路由 `:idd` 当前不红——占位名失配会让运行期 URL 残留 `:param` 静默 404）+ 篡改自测；e2e `server-consts.ts` 增加源码解析机械 parity（仿 check-seed 手法，server 改键名不再只靠全量 e2e 兜底）。

**验收**：route parity spec 头注释盲区清单清零或逐条带理由；覆盖率 spec 绿；菜单对账门禁（若实测确需）落地并绿；ErrorMap 全覆盖门禁与 i18n parity 门禁绿。

**验收（已执行，2026-12-01）**：prepush 30/30 段全绿；`openapi.json` 零 diff（本批不碰 server 装饰器 / DTO，prepush 的 openapi 段与 `git diff --stat` 双重确认）。

1. **route parity 补面**：扫描器抽到 server 的 architecture drift spec 目录（C12 已整体迁至 `tooling/scripts/src/ci/route-scan.ts`，route parity 与覆盖率两条命令共用同一份解析结果）。复合装饰器按「`const { … } = WalnutCrudDecorators({…})` 解构绑定 + 调用点实参」展开：工厂绑定的 Read/Update/Delete/DeleteMany 第一参是 field，直接 import 原装饰器（logger 的 list）走 options, field 两参；verb / path 与 `libs/crud/src/*.ts` 逐条锚定（`Post('list')` / `Get(\`:${field}\`)`…），工厂形态一变即红；缺省 field 从`config.ts`与 read/update 的`= 'id'` 解析，不抄第二份。实扫 47 个 controller / 198 条路由 / 19 个 CRUD controller 展开 74 条；头注释原「复合装饰器盲区」主体清零，剩余边界（多行 / 数组路径 / import 别名与非解构形态）如实保留且后者直接 fail 而非静默漏。
2. **覆盖率 spec**：`openapi-route-coverage.drift.spec.ts` 断言扫描出的每条路由（含 CRUD 展开）都在 `openapi.json` 的 `paths` 里，`{id}` ↔ `:id` 归一后比较；断言**子集 + 基数相等**（`routes.size === documented.size`，C4 review P2-2 补——此前「176 == 176」只是观测不是闸），非 controller 来源的路径走显式 allowlist（初始为空）。差集自测从 paths 里删一条真实路由必须报缺。
3. **占位名一致性（C8 review P2-1）**：`matchesRoutePattern` 在两侧都是模板段时要求逐段同名（`:id` vs `:idd` 必须红，`:id(\\d+)` 的正则体仍只当通配）。篡改自测只改路由一侧（`:id/` → `:idd/`）：前缀兜底断言仍绿、报错含通用孤儿行 + 精确的「段形相同但占位名不一致」诊断——证明新判据是自己的牙，不是被覆盖断言顺带兜住。
4. **菜单对账（实测结论与形态选择）**：实测 `resolveViewModules` 在 glob 集合里匹配不到时返回 `undefined`，`buildRoutes` 不判空、把记录照样注册进 vue-router（memory history 下 `resolve` 仍能命中、`getRoutes` 也能列出）——访问是空白页，构建 / 类型检查零报错；name 侧 keep-alive 的 `include` 用菜单 name、组件缓存按 `defineOptions({ name })` 匹配，不一致时缓存静默失效。门禁**落在既有 `check-seed.ts`**（prepush 的 seed 段自动生效，不新增 bin / 命令表 / prepush 条目）而不是新脚本或 e2e 断言：判据只需要读两个仓内文件（`apps/server/db/seed/sys_menu.json` + `apps/admin/src/views/**`），e2e 要起全栈且覆盖不到构建期；`main()` 前置断言 views 目录存在（夹具根目录无 admin 源码时由测试显式跳过，不会静默关闸）。真实数据命中 1 处既有漂移：seed 菜单 `UseTableDemo` ↔ 组件 `defineOptions name: 'UseTable'`（e2e 的 routeName 也是前者）——按「路由名不动」对齐组件名（`652c9113`）。
5. **ErrorMap**（C0 挂账）：补 `40402 → WalnutAdminExceptionRouteNotFound`；新增 `error-map.drift.spec.ts`（enum 除 20000 与 ErrorMap 键集**双向**全等，两条篡改自测：删 40402 / 插入 enum 外 50999）；`error.api-spec.ts` 的手抄清单同步补齐 C0 的 9 码 + 40402（56 码），集成冒烟（真实 HTTP + PG/Redis）逐码通过。
6. **i18n parity**（C0 挂账）：`i18n-generated.drift.spec.ts` 解析 `i18n.generated.d.ts`（递归下降，只认 `"key": string` / 嵌套对象）并与 zh_CN / en_US 全部 namespace 的 JSON 叶子键集双向全等（段数组序列化，`{"a.b": …}` 与 `{"a":{"b":…}}` 不混同）；篡改自测覆盖「生成物缺键」「JSON 多键」。
7. **check-seed 加固**（C3 / C7 挂账）：contract 权限解析先剥注释（`stripComments` 与 dynamic-imports 门禁同一实现）；补注释串 / `permission` 非字符串 / contract 文件缺失三条用例。字典 parity：重复值显式判红（报错消息用排序数组保证确定性，成员比较为 Set 语义）、受管 label 必须在 zh_CN / en_US `sys_locale` 存在（缺语言行也红）、`app_setting_type` / `sys_type` 纳入（`gbt_sex` 的字符串 ↔ 数值映射仍待拍板，缓纳）；perms parity 头注释补 import 别名盲区（`e30b7ec8`）。用例 33 → 48。
8. **遗留**：~~oasdiff 接线（拍板项）未动~~ —— **C11 已接**（`contract:diff`，见 §4 C11）；plan 第 8 条的后半「e2e `server-consts.ts` 源码解析 parity」不在本批 7 项内，仍挂账 —— 本批只落了该条前半（占位名断言）。

### C5 wire 枚举上收 + 可迁档小枚举（G5）

按值迁 + server re-export 壳；**只换真源不改值**（BasicMode 的值修正在 C0 已做），openapi 零 diff。

contract 新模块规划（示意命名，批内定稿）：

| 新模块        | 收编内容（全集见附录 A §2）                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity.ts` | 用户身份 type（4 值）、身份 purpose（2 值）、OTP 通道（email / sms）、OPAQUE 客户端错误码（passwordError / serverStaticKeyMismatch）、OAuth 提供方                    |
| `security.ts` | 安全等级（basic / account_critical / financial / admin_critical）、敏感操作类型（8 值）、验证方式（password / sms / mfa / email）                                     |
| `audit.ts`    | 登录日志认证类型（8 值）、操作日志动作（10 值，含 AUTH）、操作日志类型（11 值）                                                                                       |
| 既有模块扩容  | App 设置类型 / 作用域并入 setting、应用日志类型（application / error）、HTTP 方法并入 http；**App 缓存类型实为新增模块 `./cache`（C5 review 订正——base 树无该文件）** |
| 可迁档小枚举  | 部门 / 岗位 / 职工状态、字典标签类型（5 值）、用户性别（数值 0/1/2/9）、设备关联 / 设备类型（desktop / mobile / tablet / bot）、App key 状态、风控降级原因（3 值）    |

配套修改：

1. server：各 const 文件改 re-export 壳（`libs/const/src/decorator/*`、`libs/security/src/sensitive/sensitive.const.ts`、`libs/auth/src/modules/otp/const/otp.const.ts`、`libs/identity/src/user_identity/identity.const.ts`、`libs/const/src/app/setting.ts`、`libs/const/src/app/cache.ts`、`libs/app-domain/src/logger/dto/logger.dto.ts` 等）；顺带消灭 server 自身魔法串（`libs/security/src/sensitive/sensitive.service.ts` 的身份 / 通道字面量、`libs/identity/src/user_identity/user_identity.service.ts` 的用途字面量）。
2. `apps/server/libs/identity/src/identity.ports.ts` 重复的 socket 事件联合改引用 contract（删第二份字面量）。
3. admin：`packages/generated/api-types/src/index.ts` 手写窄化（身份 type / purpose）改显式派生形态——`Extract<生成物类型, 'phoneNumber' | 'emailAddress'>`，server 改值集时编译可见；`sensitiveVerify.ts` / `VerifyAuth/types.ts` 用 contract 类型，映射函数加穷尽断言（server 新增 method 时编译红）；`views/app/logger/index.vue` 过滤项、`views/system/log/operate/index.vue` 的 `'UPDATE'` 比较改常量。

**验收**：contract 快照 / entries drift 绿；server 各 const 文件零字面量（只剩 re-export）；openapi 零 diff；admin 40119 处理链路的 level / operationType 不再是裸 string。

**验收（已执行，2026-11-30）**：prepush 30/30 段全绿；contract 快照一次有意 diff（仅新增模块条目与既有模块的新增键，既有值逐字未动）；`pnpm walnut openapi:check` 零 diff（值集不变，只换真源）。实扫与盘点的对照与偏差记账：

1. **值集清单（模块 × 值数）**：identity 4/2/2/2/3（身份 type / purpose / OTP 通道 / OPAQUE 客户端错误码 / OAuth 提供方）；security 4/8/4 + 风控降级原因 3；audit 8/10/11 + 应用日志类型 2；domain 2/2/3/5/4/3/4/3（部门 / 岗位 / 职工状态、字典标签类型、性别数值 0/1/2/9、设备关联 / 设备类型、App key 状态）；cache 5；setting 3/2（类型 / 作用域，`scope` 值保持 C0 口径）；http 7。与 2026-11-30 盘点逐项一致，无值集差异。
2. **三处形态变化（值逐字不变）**：OAuth provider 由 server 的扁平数组改为 contract 具名对象（`Object.values` / `IsEnum` / CHECK 对账均按值集消费，openapi 不暴露该 DTO）；`otpType` 的键由小写 `email`/`sms` 改为 contract 的 `EMAIL`/`SMS`（server 内无 `.email` / `.sms` 消费，grep 复核；`OtpIdentityTypeMap` 的键改取 contract 常量）；OPAQUE 客户端错误码的键按 contract 命名规范重排为 `PASSWORD_ERROR`/`SERVER_STATIC_KEY_MISMATCH`（C5 review 补记——原 const 是 `opaque.dto.ts` 文件内局部量、从未导出，无外部消费面）。
3. **真源壳改造清单**（23 个 server 文件）：identity.const / otp.const / opaque.dto / sensitive.const / logAuth / logOperate / setting / cache / logger.dto / methods + 可迁档 9 个文件（dept / post / employee / dict-data / user.const / device-geo.dto / user_device.dto / key.const / risk.sensitivity）；魔法串清理 2 个 service（sensitive / user_identity）；`identity.ports` 的 socket 事件联合改引用 `WalnutAdminSocketEvents`（删第二份字面量）。grep 判据：真源文件内无值字面量残留（仅 re-export 行 / server-only 键名与标题文案）。
4. **admin 消费面（6 文件）**：api-types 的身份 type / purpose 改 `Extract` / 生成物派生；sensitiveVerify + VerifyAuth types 的 level / operationType 改 contract 闭集类型（meta 解析加运行期值集守卫，不再 `as` 放行）；两套词表映射改显式 switch + `const _exhaustive: never` 穷尽断言（仓内惯用式），自测注入假 method 时 `sensitiveVerify.ts` 的 never 赋值编译红；日志页筛选项 / 操作日志 `UPDATE` 快照判断 / OPAQUE 客户端错误码改契约常量。**残留（记录不改行为）**：操作日志的方法筛选项仍手写 5 个方法串（HTTP 方法值集已进 contract，消费改造不属于本批验收点）。

### C6 校验常量 + field 装饰器 swagger 同步（G6，D3 已拍板）

**常量上收**（值即 server 真源，admin 镜像全部改为引用）：

```ts
// 示意（非定稿）：数值为 2026-11-30 评审拍板（D3）
export const PasswordPolicyConst = {
  LOGIN_MIN_LENGTH: 8,
  LOGIN_MAX_LENGTH: 80,
} as const
```

| 常量               | 值                                                                         | server 消费点                                                                                                                                                               | admin 消费点                                                                               |
| ------------------ | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 分页上限 / 默认    | `MAX_PAGE_SIZE=9999`、`DEFAULT_PAGE_SIZE=10`、`DEFAULT_PAGE=1`             | `libs/utils/src/list-page.ts`、`libs/list/src/list.dto.ts`                                                                                                                  | `useTableAPIListParams.ts`、`useTableAPI.ts` 分页选项                                      |
| 锁屏密码长度       | `6..64`                                                                    | `user_lock.dto.ts`                                                                                                                                                          | `tab3/device.vue`、`tab5/index.vue`（两处手抄收编）                                        |
| 登录口令长度（D3） | `8..80`                                                                    | ~~OPAQUE 注册 / 改密入口 DTO 加 Length 校验~~ **已纠偏（见下「与清单的偏差」）**：OPAQUE start/finish 是协议消息，server 无明文字段可挂——8..80 仅在持有明文的客户端表单执行 | 管理端重置（现状已是 8/80）、个人页改密（8/32 → 8/80）、`components/Extra/Password` 默认值 |
| TOTP 长度          | `VERIFY_CODE_LENGTH=6`、`BACKUP_CODE_MAX_LENGTH=20`                        | `totp.dto.ts`                                                                                                                                                               | VerifyAuth 输入框（C0 已修 UI，本批收常量）                                                |
| 其他可迁 limits    | role `deptIds≤200`、设备 `ipHistory≤5`、坐标范围、行政区划 depth `0..4` 等 | 各 DTO                                                                                                                                                                      | 暂无消费点的先入库备用                                                                     |

**结构修复（本批最高杠杆项）**：`apps/server/libs/decorators/src/field/string.decorator.ts`（及 number.decorator）把 `validateOptions` 的 `minLen/maxLen/min/max/pattern` 同步写进 `swaggerOptions`（显式传入的 swaggerOptions 优先）。现状两者不通，OpenAPI 全是裸 string，这是 admin 被迫手抄约束的根因。修复后生成物自带 minLength / maxLength / minimum / maximum。

**验收**：openapi 有意 diff 一次（约束出现，单 PR）；server 校验装饰器的裸长度字面量以「本批常量表覆盖范围」为界 grep 判据（dept/post/employee 编码长度等已登记遗留的允许保留，demo 页豁免）；admin 三处口令规则一致且引用常量；行为注记——登录不受影响（OPAQUE 不校验明文），仅新口令在注册 / 改密时受 8..80 约束（约束的执行位置见下「与清单的偏差」）。

**验收（已执行，2026-12-01）**：prepush 全绿（30 段，含 openapi 一致性「导出 → 生成 → git diff」）。常量落在 contract 新模块 `validation.ts`（值集类仍留各领域模块），三件套齐全：tsdown entry / 选择性 barrel / `index.test.ts` 快照。`openapi.json` 一次有意 diff（**+40 / −4 行**，逐条可解释）：① 31 处约束字段——list 分页 `page.minimum` / `pageSize.minimum+maximum`、`SortDTO.priority.minimum`、锁屏 `lockPwdHash` 6..64、TOTP `code` 6..6 与 6..20 直接来自本批常量；dept `deptCode` 64 / `phone` 32、post `postCode` 64、employee `employeeNo` 64 是**装饰器结构修复的连带面**（这些 DTO 仍是字面量，见「遗留」）；② locale 单行响应 `value` / `process` 补 `nullable` + `default` + 描述（wire 对齐：value 列 nullable、process 单行恒 null）；③ locale list 行 schema 由派生名 `SysLocaleDTOSafePickGroupKeyKeyProcessCreatedAtUpdatedAtPartial` 改为具名 `SysLocaleDTOListRow`（schema 体逐字不变，`SystemLocale` 别名改指具名类）。装饰器侧 `pattern` 同时补了 validator 支持（`Matches` + swagger `pattern`），当前无 DTO 使用。`RealPartialType.requiredKeys` 拆成 `ResponseRowPartialType`（响应行专用名 + 键名不在派生类时模块加载期抛错），16 处调用点随之改名、除 locale 具名化一处外其余 15 处 openapi 零变化。

**与清单的偏差（待拍板）**：OPAQUE 注册 / 改密 DTO **没有加** 8..80 Length —— server 侧的 `start` / `finish` 是 OPAQUE 协议消息（base64 派生记录），明文口令从未离开客户端，对协议消息套 8..80 会拒绝合法请求，服务端不存在「新口令」字段。该约束只能在持有明文的 admin 表单执行（本批已三处统一）；若要求服务端硬约束，需客户端额外上报明文或长度，违反 OPAQUE 前提，属安全 / 产品拍板项。**遗留**：dept / post / employee 编码长度（A§3「低优先」档）仍是 DTO 内字面量，grep 判据下仍可见 —— 未纳入本批。

### C7 字典对齐（G7）

1. contract 收编 **dict type 名常量**（14 个类型名，不迁数据行——数据仍走 DB / 字典通道交付）。
2. 修正 4 张漂移 seed（`apps/server/db/seed/sys_dict_data.json`，重灌按 seed 口径）：
   - `sys_auth_type`：删死值 `qq`，补 `otp` / `googleFedCM`（对齐登录认证类型 8 值）；
   - `sys_action_type`：补 `AUTH`（OPAQUE 改密 / 清密会真写这个动作）；
   - `sys_operate_type`：补 `auth.opaque.changePassword` / `user.lock.reset`；
   - `app_cache_type`：对齐 App 缓存类型 5 值（现状 seed 与 server 值集几乎不重合）。
3. admin 配套：`views/app/monitor/cache/index.vue` 的禁用列表按新值集重写（现状用旧值判断，等于失效）；`components/HOC/WithValue.tsx` 的 `'true'/'false'` 改用 contract 常量（sys_shared_status 的 seed 值协议）+ 纳入 parity；`views/system/dict/detail.vue` 的 tagType 选项改字典数据驱动或常量。
4. **新门禁**：seed ↔ contract parity 扩展进 `tooling/scripts/src/ci/check-seed.ts`——语义枚举型字典的 data 值集必须与 contract / server const 全等（展示型字典如 `gbt_*` 不纳管）。

**验收**：4 张字典 seed 与 contract 全等；admin 操作日志 AUTH 行有中文标签、缓存页类型列无裸值；seed parity spec 绿。**风险**：`db:seed:pg` 是 upsert-only——重放**不会回收**老库的旧字典行（「重灌」不成立，收敛只能重建库或定向 migration）；处置口径：`qq` 行保留（历史 `sys_log_auth` 行的标签翻译仍需要），旧 `app_cache_type` 6 行可定向 migration 清理或允许残留（见验收执行段的跟进）。

**验收（已执行，2026-12-01）**：prepush 30/30 段全绿；openapi 零 diff（本批不碰 DTO）；`db:seed:pg` 幂等重放 10 表通过。dict type 名实扫 14 个、与计划口径一致，contract 新增 `dict.ts`（`DictTypeNameConst` + `DictBooleanValueConst`，tsdown entry / barrel / 快照三件套齐）。4 张 seed 值集与 contract 全等（auth 8 / action 10 / operate 11 / cache 5），`sys_shared_status` 的 `'true'/'false'` 一并纳入 parity；8 个新 label key 的 zh_CN / en_US 翻译进 `sys_locale`，旧值翻译保留（老库残留的旧字典行仍能显示标签）。admin 19 处非 demo `dictType`（13 个文件）改 `DictTypeNameConst`（demo 页保留字面量作示例）；cache 删除禁用集按新值重写为 `built-in` / `auth` / `system`（与 server `cache.service.clear()` 保护集同口径）；`WithValue` 改引 `DictBooleanValueConst`；dict detail 的 tagType 选项从 `SysDictDataTagTypeConst` 派生。门禁 `check-seed.ts` 的 `DICT_CONTRACT_PARITY` 覆盖 5 组（4 语义字典 + 布尔值协议），源码解析 contract、常量缺失/空集 fail loudly、双向全等，check-seed 用例 +5（33 项；C7 全批新增 6 条，含 contract 快照 1 条）。**遗留**：老库按 upsert 口径不回收旧字典行（`qq` 行保留——历史 `sys_log_auth` 行标签翻译仍需要；旧 cache 类型 6 行可定向 migration 或允许残留，**重放不收敛**）；A§4 的「值已一致的 3 张」（`app_setting_type` / `sys_type` / `gbt_sex`）未并入本批 parity——前两张有真实消费点且 contract 值集现成，并入下一轮门禁增强成本低；`gbt_sex` 涉及字典字符串 ↔ DTO 数值的映射口径（待拍板）。**review 跟进（P2）**：单条缓存删除的 server 侧防呆以独立 `fix(server)` 跟进（保护集抽单一常量 + 删除入口拒绝受保护类型 + API spec），contract `cache.ts` 注释与 README 计数一并订正。

### C8 路由常量补全 + e2e 桥扩容（G8）

**contract routes 补方法级端点常量**（route parity 会自动双向锚定，防止漏）：`AppRoutes.MONITOR_USER_STATE`（`useMonitor.ts` 心跳）、SSE 路径段（`AuthRoutes` 的 OAUTH_GITHUB_SSE / OAUTH_GITEE_SSE，对应 `@Sse('sse/:fp')`）、`SystemEndpointRoutes` 补 device 六个动作端点（C8 实扫订正：原计划写五个）、log snapshot / device、user_device 四个动作端点、identity unbind 等（清单见附录 C §4）。admin `api/base.ts` 的通用后缀（`/list` `/deleteMany` `/clear`）做成 BaseAPI 本地常量（单一实现，不进 contract）。

**admin 配套**：15 处 `BaseAPI` 构造点的 `model/section` 字符串改传 contract 前缀（清单：附录 C §2）；`views/auth/src/shared/other.vue` SSE URL 改常量拼接；`api/index.ts` 的 `url: ''` 改 `AppRoutes.ROOT`；`useMonitor.ts` 的 `Authorization` 头改 `RequestHeaders.AUTHORIZATION`。

**e2e 桥扩容与常量收编**：

1. `apps/e2e/lib/protocol/contract.ts` 补导出：`Role`、`RoleMode`、`MenuType`、`MenuTernal`、`WalnutAdminSocketEvents`、`WalnutAdminSseEvents`、`WalnutAdminConstAppSettingForceQuitStrategy`、`RequestHeaders`、`DataScope`、`LockModeConst`（权限常量随 C3）。
2. e2e 手写改桥：socket 事件与强制退出策略（`tests/journey/force-quit.spec.ts`、`lock.spec.ts`）、裸 `DEVICE_ID`、角色名（`Role.ADMIN` / `VISITOR`；`test-home` 是 seed fixture 保留）、DB enum 值（`lib/pg.ts` 的菜单类型、`apps/e2e/scripts/prepare-db.ts` 的角色模式）。
3. server-only 常量（e2e 直连 DB / Redis 的键、risk factor、setting key）**不进 contract**，集中在 `apps/e2e/lib/` 单一常量文件并注明 server 真源位置（现状散在 redis.ts / pg.ts / 各 spec）。
4. `apps/e2e/lib/protocol/api-types.ts` 的 `EndpointData` 增加路径存在性编译断言（手写路径不存在于 `paths` 时要类型报错，而不是静默退化为宽类型）。
5. C3 的 e2e 权限串收编在本批合流验收。

**验收**：admin api 目录 grep 无裸前缀字符串（豁免显式清单）；e2e 桥之外 grep 不到 contract 已有常量的字面量（豁免：redact 脱敏名单、server-only 常量文件）；`EndpointData` 断言生效。

**验收（已执行，2026-12-01）**：prepush 全绿；`pnpm walnut openapi:check` 零 diff（server 方法级装饰器一个未动）。实扫口径与计划/盘点的偏差与取舍：

1. **contract 新增 13 条**：`AppRoutes.MONITOR_USER_STATE` / `MONITOR_USER_FORCE_QUIT`、`AuthRoutes.OAUTH_GITHUB_SSE` / `OAUTH_GITEE_SSE`、`SecurityRoutes.SENSITIVE_VERIFY`、`SystemEndpointRoutes` 的 device 六动作（current-active-user / history-users / lock / unlock / ban / unban）与 log snapshot / device。计划写「device 五个动作」，实扫为六个；`user_device` 四动作与 `identity` 各动态段（unbind / status / check / bind / send-code / verify）**已在既有常量中**，无新增。
2. **动态段表达（新先例）**：既有 contract 常量全是静态段；device / log 的 `:id` 是**中间路径段**，静态前缀表达不出来，故首次引入 `:id` 占位模板（route parity 的「带参路由 pattern」断言负责锚定），admin 消费面用 `.replace(':id', id)` 填值。SSE 的 `:fp` 是尾段，按 `USER_LOCK_RESET` 惯例只到静态段、由消费面拼接。
3. **route parity 扫描面补 `@Sse`**：`@Sse` 不在方法级谓词表里，新 SSE 常量会立即报「反孤儿」；`test(server)` 提交把 `Sse` 纳入扫描（纯测试面，openapi 零影响），同时把 OAuth SSE 两端点纳入路由覆盖断言。
4. **admin**：15 处 `BaseAPI` 构造点改 `baseAPI: <contract 前缀>`（构造入参由 `model/section` 两步拼接改为单前缀）；`/list` `/deleteMany` `/clear` 收进 `base.ts` 的 `BaseAPISuffix`（本地常量，不进 contract）；心跳 URL / `Authorization` 头 / OAuth SSE / `HelloAPI` 的 root 路径全部改常量。admin `src/api/**` 无裸前缀字面量。
5. **e2e 桥**：按实际消费扩容 `Role` / `RoleMode` / `MenuType` / `MenuTernal` / `WalnutAdminSocketEvents` / `WalnutAdminConstAppSettingForceQuitStrategy` / `RequestHeaders` / `DataScope` / `LockModeConst`，并补 DB 断言实际用到的操作日志类型 / 设置类型 / 身份 type×purpose / 安全等级；`WalnutAdminSseEvents` 无 e2e 消费，按桥头「只导出真正用到」纪律**未导出**。角色名、socket 事件、强制退出策略、锁屏模式、请求头、菜单类型 / 角色模式全部改桥；`DEVICE_ID` 改 `DEVICE_COOKIE_NAME`（`apps/e2e/scripts/env.ts`，本身已是 contract cookie 基名的派生）。`MenuTernal` / `DataScope` 的消费点是实体的 DDL 默认值断言（`meta.ternal='none'`、`role.dataScope=ALL`）。
6. **server-only 常量**：新建 `apps/e2e/lib/server-consts.ts`（缓存键段、裸 `sensitive_op`、`app_setting` 键、risk 键前缀、risk factor，逐条注 server 真源 file 位置），`apps/e2e/lib/redis.ts` / `apps/e2e/lib/pg.ts` / `apps/e2e/scripts/runtime-reset.ts` / `apps/e2e/scripts/prepare-db.ts` 与相关 spec 改为 import；值逐字未变。`apps/e2e/scripts/redis-gc.ts` 的键族表保持独立 —— 它的职责是对账 GC 键形，不是消费键。
7. **`EndpointData` 断言**：路径参数约束到 `keyof paths & string`，手写假路径在类型实参处直接 TS2344（已注入 `'/definitely-not-a-real-path'` 自测报红并回退）；动态拼接路径（`${...}/${id}`）改用显式命名的 `DynamicEndpointData` 降级，避免把协议客户端既有的动态调用面全部打红 —— 降级是显式 API，不是静默 fallback。
8. **残留（记录不改行为）**：`lib/pg.ts` 的 `sys_user_mfa.type = 'totp' | 'webauthn'` 仍是字面量 —— contract 的 MFA 类型是数组常量（无具名对象），取下标比字面量更脆；`lock.spec` 等对 `readLockCache(..., 'global')` 的 `'global'` 是锁缓存设备槽位，与设置作用域值同名但语义不同，未收。

### C9 拍板项评估（不默认执行）

> D10 的 `paths` 推导已升级为 C9 实施项并完成（实现与验收见本节后的「D10 paths 推导」）；下表只保留其余评估项。

| 项                       | 形态                                                                                                              | 启动判据                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| oasdiff / Spectral       | CI diff 段 / spec lint                                                                                            | 同 C4 拍板项                                           |
| Standard Schema 绿场试点 | 新建 NestJS 绿场模块用 Zod schema DTO（ADR 0016 触发条件之一）                                                    | 出现真绿场模块且接受双范式过渡期                       |
| 加密信封字段 contract 化 | `AES_256_GCM` tag 与信封字段名进 contract                                                                         | 本次未纳入（D7）；出现第二消费者时重提                 |
| 生成物替换扩大           | SettingBackend / AppSettingPublic / user_preference wire / updateProfile / clearPassword / LockRoute 六处改生成物 | 本次未纳入（D7）；随相关模块迭代顺带做                 |
| 缓存键 e2e 契约化        | server 缓存 / 锁键前缀进 contract 供 e2e 消费                                                                     | 倾向不迁（e2e 已集中常量文件）；清理逻辑频繁漂移时重提 |
| AppConstDevice 改名      | admin 断点适配器词汇改名（如 AppConstBreakpoint），避免与 server 设备类型枚举混淆                                 | 随 admin 重构顺带                                      |

### C10 晨会增补批次（2026-12-01，D8 / D9）

**C10-1 敏感操作 TOTP 校验实现（D8）**：终结「40119 链路禁用 MFA 且 `verifyMfaCode` 烂尾」的状态——`sensitive.service` 的 `verifyMfaCode` 实现真实 TOTP 校验（复用登录链路的 TOTP 校验内部实现，不抄第二份）、`getUserAvailableMethods` 按用户绑定下发 mfa 方式、校验失败走既有 40119 重试语义、int-spec 钉全链（绑定 TOTP → 40119 下发 mfa → verify code → 操作放行；错码拒绝）。注意：这是**行为变更**——绑定了 TOTP 的用户做敏感操作将多一道强验证；challenge 方式的选择仍走既有 sensitive 框架（sms/email 按原逻辑并存）。验收：int-spec + 单测 + prepush；openapi 预期零 diff（40119 meta 不在 swagger 面）。

> **状态：✅（2026-12-01，`57868bfd` / `59010270` / `feaa1bdd`）**。实现：登录链校验核心抽为 `SysUserMfaTotpService.verifyTotpOrBackupCode`（TOTP 窗口 / 备用码归一化 / 一次性消费 / 行锁同源），`verifyMfaCode` 只做失败归一（false → 既有 40000 `verificationFailed`，不抛 500）。**40119 下发语义**：`getUserAvailableMethods` 在 `supportedMethods` 允许时按已绑定启用中 TOTP 追加 mfa（sms → email → mfa，preferredMethod 仍取首项）；`identity_manage` / `email_status_toggle` 的 operation 覆盖补回 mfa（原覆盖省略只因校验未实现），sms/email 原逻辑并存。刻意未做：只绑 webauthn 的用户不列 mfa（敏感侧尚无 webauthn 校验）。admin 侧零改动（C0/C5 的 `mfa→totp` 映射与 6..20 输入已可达）；e2e S1 的「TOTP 不该出现」旧断言随行为变更更新。

**C10-2 Locale 封闭校验（D9）**：Lang CRUD 加 contract Locale 值集校验（`lang.dto.ts` 的 lang 字段挂 contract 值集——onlyIn 或 pipe，非法 lang 40099）+ DB 迁移为 `sys_lang` 加 CHECK 约束；效果：消灭「插入了但 locale message 静默回退 en_US」的失效态。验收：校验生效（非法 lang 被拒）+ 迁移幂等 + prepush；本批可能产生 openapi diff（lang DTO 若进 swagger 面，逐条审）。

> **状态：✅（2026-12-01，`18323514`）**。实现：`SysLangDTOBase.lang` 的 `validateOptions.onlyIn` 取 `[...Object.values(Locale)]`（contract 唯一真源），同一数组写进 `swaggerOptions.enum`；非法 lang 由全局 ValidationPipe 的 `WalnutAdminExceptionRequestDataError` 收敛为 **40099**，create / update 都从该基座派生，覆盖全部 Lang 写端点。迁移 `1793420000000-SysLangLocaleCheck`：先 `DELETE FROM sys_lang WHERE lang NOT IN ('zh_CN', 'en_US')` —— 外键 `fk_locale_lang` 是 `ON DELETE CASCADE`，子表翻译随行消失，无需先删 `sys_locale`，且全库没有其它表引用 `sys_lang`；再 `DROP CONSTRAINT IF EXISTS` + 建 `ck_sys_lang_lang`，新库由 `InitSchema` 建表时直接带同一约束。枚举三方守卫（DTO `IsIn` ↔ contract `Locale` ↔ `InitSchema` CHECK）已登记进 `dto-entity.drift.spec.ts`，DTO / 实体 / 迁移任一处漂移即红。**行为变更**：管理员不能再新建 zh_CN / en_US 之外的语言（旧行为是插入后 locale message 静默回退 en_US）；重复 create 合法值仍走既有 DB 23505 → 40000。**openapi 有意 diff**：`SysLangDTOResponse` / `SysLangDTOCreateRequest` / `SysLangDTOUpdateRequest` / `SysLangDTOSafePartial` / `SysLangDTOListPublicResponse` 五个 schema 的 `lang` 字段新增 `enum: ["zh_CN", "en_US"]`，`packages/generated/api-types` 的 `schema.d.ts` 同步生成 `"zh_CN" | "en_US"` union（admin 侧类型检查无改动）。**验证**：dev PG 实跑「预置 ja_JP + 子 locale → 迁移 up 清理 → CHECK 拒二次插入（23514 / `ck_sys_lang_lang`）→ down/up 可逆（**schema 可逆**——down 只删约束，不复活被清理的非法行）」；`pnpm test`（server 146 files / 1161 tests）、`pnpm lint`、`pnpm types:check` 全绿；`pnpm prepush` 的 C10-2 相关段全绿（openapi 段在生成物提交后零 diff），整表复跑仅红在并行 C10-1 review 的未提交 `sensitive` DTO / 单测文件（格式与 `describe` 大小写），与本批文件无关 —— 本批文件定向 eslint / oxfmt 全绿；`db:seed:pg` 幂等重放通过（sys_lang 两行），`lint:seed` 通过。**遗留 / 待拍板**：① 旧 api-spec / int-spec 的「任意代号建语言」fixture 已改复用 seed 的 zh_CN / en_US —— 新建语言与「改名清旧代号消息缓存」链路按 D9 不再可达，P2-17 只保留 update 侧的缓存重算断言；② 零 locale 语言的 0/0 计数用例在 seed 恒有两语言的前提下不可达，已从 int-spec 移除；③ admin 语言管理页仍是自由文本输入，非法值现在在提交时收到 40099（本批未改 UI，是否改为 enum 下拉待拍板）。

### D10 paths 推导（升级为 C9 实施，晨会拍板）

paths 推导立项为下一轮批次：① 统一占位语法（contract routes 的 `:id` → OpenAPI 的 `{id}`，route parity spec 与 admin/e2e 消费面同步——C8 review 已提示两套语法不同源的风险）；② admin API 签名切 `EndpointData` 同形态（e2e 已验证该形态，盘点发现的 5 处手写 query 参数届时全类型化）。**二次拍板（2026-12-01）升级：本轮接着做，已实施（见下方 C9 回填；`2e58bc9b` 提交信息里的「D15」即本项二次拍板，未另立决策行）。**

> **状态：✅（2026-12-01，C9 执行；`a326a869` contract / `8736a2da` api-types / `10c776c9` admin）**。实现与验收：
>
> **口径限定**：本批只覆盖 **url / query 的路径字面量**（95 个 API 函数全约束）；响应类型按硬验收**不重做**，仍为 `@walnut/api-types` 语义别名，`EndpointData` 仅作基座导出、待响应面批次启用。
>
> 1. **占位语法统一**：contract 的中间参模板 `:id` → `{id}`（与 openapi paths 同源，常量值可直接做 `ApiPath` 实参）；admin 消费面统一走 `fillRoute(常量, { id })`（helper 在 `apps/admin/src/api/path.ts`）。消费点形态相同（单占位、参数必填），选共享 helper 而非逐点 `.replace` —— 第二段给它加了 `P extends ApiPath` 与占位名参数校验。
> 2. **route parity 归一**：`isPlaceholderSegment` 同时识别 Nest 的 `:id` 与 contract 的 `{id}`，两侧模板段按占位名逐段比对；contract `{idd}` vs 路由 `:id` 与反向 `{id}` vs `:idd` 都会红，篡改自测补了反向用例。contract 快照随值形态更新（parity 的常量条数不变，值集口径变化属预期）；openapi 零 diff（server 装饰器未动）。
> 3. **api-types 类型底座**：新增纯类型工具 `ApiPath`（`keyof paths & string`）、`EndpointQuery`（端点 query 生成类型）、`EndpointData` / `DynamicEndpointData`（成功响应 data 推导，与 e2e 桥同源）、`ApiPathPrefix`（动态尾段路径的静态前缀集合）。
> 4. **admin 签名切换**：静态端点 url 用 contract 常量 `satisfies ApiPath`；中间参模板走 `fillRoute`；尾参 / 动态前缀走 `appendRoute`（前缀约束到 `ApiPathPrefix`）；`BaseAPI` 的 `baseAPI` 约束到 `ApiPathPrefix`、内部 URL 统一由 `appendRoute` 拼。**覆盖 95 个 API 函数**（其中 70 处静态端点 `satisfies ApiPath`，其余走 `fillRoute` / `appendRoute`）。5 处手写 query 全类型化：dict `types`、locale `cache`、logger `page`（从 URL 串改走 `params`）、area `pcode` / `codes`。响应类型保持现状（仍为 `@walnut/api-types` 语义别名）。
> 5. **消费点修正**：`useDict` 单类型分支改传单元素数组（wire 等价）；`AreaCascader` 顶层树显式传 `'0'` —— server 侧 `pcode` 管道必填，原无参调用会在运行期 40099。
> 6. **注入自测**：假静态路径 → TS1360；假动态前缀 → TS2345；logger query `page: string` → TS2322；全部回退后 admin 类型检查全绿。
> 7. **验收**：`pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm prepush` 全绿（prepush 36 段：35 真跑 + contract-diff 本机缺 oasdiff 跳过）；openapi 零 diff。
>
> **遗留 / 待拍板**：① `AppRoutes.KEY_AES_URL` 已删除（C9 review：它是 `/app/key/current/{type}` 的静态实例、不是模板，且已无消费者；admin 消费点只保留 `appendRoute(KEY_CURRENT, AppKeyTypeConst.AES_KEY_URL)` 一种表达，contract 快照随之收敛）。② `useMonitor.ts` 的心跳 `fetch` 与 `security/cap.ts` 的第三方 widget 基址不是 API 函数（无 `url` 配置），未纳入本批 url 约束。③ 前缀由 `ApiPathPrefix` 类型约束；后缀（`/list` / `/deleteMany` / `/clear`）是 BaseAPI 内部字面量——**route parity 看不到它们**，运行期由真实调用面兜底；多数模块不实现 clear/deleteMany，不对其做存在性断言。若要补门禁，按『每个 BaseAPI 实例实际使用的方法 × openapi paths』做消费表。

### C11 契约工具链接入（D11，落 `tooling/scripts` 命令族）

1. **Spectral 接入**：`@stoplight/spectral-cli` 进 `@walnut/scripts` devDeps + 定制 ruleset（起步收敛：operationId 稳定命名约定 / 规范正确性子集，首跑 findings 走「修复或显式 allowlist」分诊，不允许静默忽略）；新增 `pnpm walnut contract:lint` 命令（`tooling/scripts` 命令表 + bin），进 prepush 段（三表同步纪律 + gate-wiring 测试）。注意仓库纪律：不新建 `.mjs`/`.cjs`——ruleset 形态若 Spectral 加载器吃不了 `.ts`，用 YAML + 内联表达式，实施时验证并报告。
2. **oasdiff 接入**：新增 `pnpm walnut contract:diff` wrapper（`tooling/scripts`）：基线 = `git show main:apps/server/openapi.json` 临时落盘 vs 当前，`oasdiff breaking` 非零退出即红；二进制获取按环境分派（CI 走 GitHub Action / 二进制下载，本地 Windows 文档化官方安装方式，不强制本地跑——**门禁主体在 CI**）；规则从保守档起步。
3. **命令族接线**：`tooling/scripts/src/lib/commands.ts` 登记 contract 族 + prepush 段（Spectral 段本地跑；oasdiff 段以「本地有二进制才跑、CI 必跑」的可用性判据落地）——全程遵守三表同步纪律（prepush / release / CI workflow 互相引用且有测试钉死；`contract:lint` 不进 local-ci —— 那里只复刻构建类步骤）。

**验收**：`pnpm walnut contract:lint` / `contract:diff` 两条命令可用；首跑 findings 分诊清单（修复 or allowlist 逐条）；prepush 30→32 段全绿 + gate-wiring 测试同步；openapi.json 零 diff（工具只读不写）。

**验收（已执行，2026-12-01）**：两条命令真跑；prepush 32 段（新增 `contract-lint` / `contract-diff`）。实现决策与首跑分诊如实记录：

1. **Spectral 形态（依赖最简 + 仓库纪律）**：`@stoplight/spectral-cli` 6.17.1 进 `@walnut/scripts` devDependencies（catalog 新增条目；transitive 的 `rollup@2.80.0` 被 pnpm 的 trustPolicy 判「可信度下降」，按既有惯例只豁免这一个精确版本）。**`.ts` ruleset 实测不可行**：Spectral 6.17.1 的加载器报 `Unexpected token (Note that you need plugins to import files that are not JavaScript)`，YAML 里的内联 JS 也报 `Function is not defined` —— 最终形态是 `tooling/scripts/contract/spectral.yaml` + 内置函数（pattern / truthy / `spectral:oas` 的两条内置规则，其余全 off），**没有新建任何 `.js`**。规则 7 条：operationId 命名（`^[A-Z][A-Za-z0-9]*Controller_[a-z][A-Za-z0-9]*$`）、操作必须有 description、200 响应存在 / 有 content / 每个 media type 有 schema、operationId 唯一、`oas3-schema`。
2. **首跑 findings 分诊（200 条，全部「修复 or 显式 allowlist」二选一）**：196 条「缺 description」（存量只有 summary；补描述要改 server 并重导 openapi.json，超出 C11 只读边界 → 逐条 allowlist）；2 条 `OAuthGiteeController_OAuth` / `OAuthGithubController_OAuth`（`@Get('url') OAuth()` 的 PascalCase 方法名；正则不放宽，逐条 allowlist）；2 条 `oas3-schema`（`/auth/opaque/user/login/client-error` 与 `/app/error/{code}` 的响应 `data` 是 `{ type: 'null' }` —— 3.1 语法 vs 生成物 3.0.0，逐条 allowlist 并留作后续结构修复）。allowlist 是 `contract/allowlist.json`（键 = `<code>|<jsonpath>`，理由按 code 记录）；不在表里的 finding 判红，表里未命中的键只提示。**0 条未批准**。
3. **oasdiff 接线**：基线优先 `origin/main`、其次 `main`（`git show <ref>:apps/server/openapi.json` 落临时文件；`runSync` 补 `maxBuffer` 选项 —— openapi.json 已 >1MB，默认 1MB 上限会让 stdout 变空、看起来像「基线不存在」）。获取顺序 = 本机二进制 → docker daemon（`tufin/oasdiff` 镜像，官方 README 口径；非 `oasdiff/oasdiff`）→ 本地 `SkippedError`（退出码 3）/ CI `PreconditionError`（`GITHUB_ACTIONS=true`，退出码 2）。**保守档 = `--fail-on ERR`**（1.41.0 实测默认不断红，必须显式给）。CI 的 openapi job 末尾三步：fetch `origin/main` → 装钉版 oasdiff v1.41.0（官方 sha256 校验）→ 跑 `pnpm walnut contract:diff`。
4. **真跑证据（本地，基线 origin/main）**：`contract:diff` 报 0 error / 80 warning / 0 info（退出 0）；把已批准放行表临时清空后同一命令报 **39 处未批准 breaking**（退出 1），逐条与已知批次一致：19 条分页 / SortDTO `minimum`、13 条 dept/post/employee `maxLength`、5 条锁屏/TOTP `minLength`、2 条 `lang` enum 收紧（C6 + C10-2）。39 条逐条记入 `contract/oasdiff-approved-breakings.txt`（oasdiff `--err-ignore` 的 `METHOD /path <说明>` 精确组合）；80 条 WARN 在保守档不阻塞（`required` 收紧 / enum 追加等需人工判读的形态）。`contract:lint` 真跑 200 findings 全部命中 allowlist、0 条未批准。
5. **接线与三表**：命令表登记 `contract:lint` / `contract:diff`（bin `walnut-contract-lint` / `walnut-contract-diff`）；prepush 30→32 段（新段与 `gate-wiring.test.ts`、`prepush.test.ts` 的整表断言同步）；**`contract:lint` 进发版电池**（Spectral 是 devDependency，装了就在；`steps.test.ts` 与 release.md 的电池表同步）；**`contract:diff` 不进电池**（依赖外部二进制 / docker，权威触发面在 CI，`BATTERY_EXEMPT` 记口径）、也不进 `ci:local`（那里只复刻构建类步骤）。`ci-workflow.test.ts` 的 `sha256sum` 断言从「全文件禁用」收窄为「sha256sum 与 tokensList 同现」——旧内联 worker 冒烟的形态仍被钉住，C11 的资产校验不会误报。
6. **零 diff**：两条命令只读 openapi.json / schema.d.ts；本批提交前 `git diff --stat -- apps/server/openapi.json` 为空。
7. **提交清单**：`1f373f4a` feat(tooling)（工具实现 + 依赖）/ `9a51303c` ci(tooling)（ci.yml 接线）/ `cea948bc` feat(tooling)（prepush + 发版电池 + release.md 电池表）/ `f4ccc2fa` fix(tooling)（oasdiff 探测超时 10s→30s，杀软/满载下的假「工具缺失」）/ `7936bb61` test(tooling)（admin-credential 的 OPAQUE mock 与共享 worker 隔离，消除跨文件泄漏）/ 本 docs 提交（ci-cd.md 命令文档 + 计划勾选）。
8. **附带修复（C11 暴露的既有隐患）**：`@walnut/vitest-config` 的 `isolate: false` 下，`admin-credential.test.ts` 的文件级 `vi.mock('@serenity-kit/opaque')` 与 `seed.test.ts` 的真实模块互相污染（`--maxWorkers=1` 两个方向都能稳定复现；C11 新增两个测试文件改变了 worker 分批，把它从偶发变成 prepush 间歇红）。按 vitest 预设头注释的口径修：本文件 `beforeAll` 里 `resetModules` 后动态导入拿 mock 版，`afterAll` 用非提升的 `doUnmock` + `resetModules` 把真实模块还给后续文件；纯函数符号保持静态导入。

**遗留 / 待拍板**：① 196 条 description allowlist 是存量基线，补描述时删对应键即可（未命中的键只提示）；若产品/团队决定「summary 即文档」而不补 description，则应把规则改成 summary ∨ description 并清空这 196 条。② `oasdiff-approved-breakings.txt` 是「相对 main 的一次性已批准账本」，合并进 main 后整表失效，**何时删（合并当批 vs 后续清理）待拍板**；③ docker 回退镜像用 `tufin/oasdiff:latest`（默认值可被 `OASDIFF_DOCKER_IMAGE` 覆盖），是否钉版本 tag 待确认（Docker Hub 版本 tag 命名未在本机实测）；④ 保守档不判 WARN，收紧前需为 80 条 WARN 建同类 ignore。

### C12 parity 迁移（D11 后半，C11 之后）

fs 型 parity 检查从 server vitest 迁入 `tooling/scripts`（check-seed 形态）：route parity + 覆盖率、permissions parity、i18n parity（各自带篡改自测的形态改写为 check 脚本 + 用例）；迁后 server vitest 去重（不在两处跑）。**留在 server 不迁**：ErrorMap 类码校验（import `@walnut-server/exceptions` 运行时）、`export-openapi.ts`（AppModule 组合根）。判据与边界见 D11。

**验收（已执行，2026-12-01）**：prepush 32→36 段全绿；`openapi.json` 零 diff（本批只读）。

1. **WARN 收敛账本（C11 遗留④）**：新增 `tooling/scripts/contract/oasdiff-warn-ignore.txt`（80 条，`--warn-ignore`），档位 `FAIL_ON` 由 `ERR` 收紧为 `WARN`；两条 oasdiff 通道都显式带 `--err-ignore` + `--warn-ignore`。账本按来源分组：C6 57 条（19 个 list 端点的 page min 1 / pageSize min 1 / pageSize max 9999）、C2 20 条（locale 响应形状 18 + log/operate 快照列 2）、C0 3 条（BasicMode `scope` enum）。文件头注明生命周期与 ERR 账本同款：合并入 main 后整表清空。**真跑**：`contract:diff` 报 0 error / 0 warning（退出 0，基线 origin/main，本机二进制）；删掉账本一行后同一命令报 1 处未入账 WARN（退出 1），还原后恢复 0。`parseTally` 补认「No breaking changes to report…」（全量入账后的输出形态）。

2. **四件 fs 型 parity 迁入**（等价搬迁：检查逻辑逐行保留，只改运行形态并把 `process.cwd()` 参数化为 `repoRoot`）：

   | 命令                   | 实现（`tooling/scripts/src/ci/`）      | server 原 spec（已删）                 | 用例 | 真实仓库口径                                          |
   | ---------------------- | -------------------------------------- | -------------------------------------- | ---- | ----------------------------------------------------- |
   | `contract:routes`      | `contract-routes.ts` + `route-scan.ts` | `route-catalog.drift.spec.ts`          | 14   | 47 controller / 198 路由（CRUD 展开 74）/ 常量 139 条 |
   | `contract:coverage`    | `contract-coverage.ts`                 | `openapi-route-coverage.drift.spec.ts` | 9    | 扫描路由 176 = openapi paths 176                      |
   | `contract:permissions` | `contract-permissions.ts`              | `permissions-parity.drift.spec.ts`     | 11   | 828 文件 / 138 实参 / contract 116 码                 |
   | `contract:i18n`        | `contract-i18n.ts`                     | `i18n-generated.drift.spec.ts`         | 11   | 4 namespace / 56 业务码 / 双语各自全等                |

   迁入前确认四件全是 fs / 解析型（不 import server 运行时）。contract 运行时值改**源码解析**（照 check-seed 口径）：权限码解析 `permissions.ts` 的三个 `as const` 分组对象树（保留嵌套路径解析，替代原运行期导入）、i18n 业务码解析 `response-code.ts` 的数字字面量。命令名按 `contract:*` 族内聚：四条与 `contract:lint` / `contract:diff` 并列，一条命令只报一类问题（红点定位不混）。可红性：每件的 vitest 用例都含夹具目录篡改（contract 值写错 / 占位名 `:id`→`:idd` / openapi 缺路径 / 加假路径 / 权限实参未登记 / 死契约值 / 生成物缺键 / JSON 多键 / 缺业务码翻译），另有解析失败 fail loudly（CRUD 工厂锚点 / contract 计算值 / 模板串权限实参 / 非字符串叶子）；篡改后红、还原后绿由用例与真跑各证一次。

3. **server 侧去重**：删除四件原 spec 与 `route-scan.ts`；`error-map.drift.spec.ts` 的 `stripComments` 依赖抽到 `apps/api/test/architecture/text-utils.ts`（只留 ErrorMap 还需要的函数）。server vitest 146 files / 1143 tests 全绿，`test/architecture` 下不再有这四件；server `types:check` 通过。

4. **server-consts 机械 parity（C8 遗留）**：落在 `apps/e2e/lib/server-consts.test.ts`（9 用例）。落点判据=「谁跑得便宜」：判定对象就是 e2e 自己的 `lib/server-consts.ts`（import 本体而不是再解析一份源码），运行面是既有的 `vitest`（`turbo run test` / prepush 的 test 段已覆盖），不需要新命令 / bin / prepush 段 / CI 步骤；`contract:*` 是跨端契约的闸，不该背 e2e 私有镜像。对账方式：`ServerCacheKey` / `ServerSettingKey` / `RISK_FACTOR` 按「键存在 + 值逐字相等」，`ServerRiskKey` 按值集合（e2e 键名与 server 表键名不同），`PREFIX` / `APP_AUTH_PREFIX` / `SENSITIVE_OP_KEY_PREFIX` 钉派生前缀真源；负对照证明值漂移 / 键名漂移 / server 形态变化都会红。

5. **留 server 的判据（D11）**：`error-map.drift.spec.ts` 必须 `import * as serverExceptions from '@walnut-server/exceptions'` 并实例化每个异常类核验 `getResponse().errCode` —— 这是 server 运行时（Nest 依赖图），tooling 侧不 import 运行时，所以留 server；`export-openapi.ts` 要引导 AppModule（组合根，ADR 0022 D4），同样留 server。四件迁移件均无 runtime import，才进 tooling。

6. **接线**：命令表 + bin（`walnut-contract-{routes,coverage,permissions,i18n}`）；prepush 32→36 段；CI 的 openapi job 在 contract lint 后追加四步（只读、不需要 secret）；发版电池与 `release.md` 电池表同步（四条都在，gate-wiring 不豁免）；`prepush.test.ts` / `steps.test.ts` 的整表断言同步。`ci:local` 不进（那里只复刻构建类步骤）。

7. **零 diff 与全量验证**：`git diff --stat -- apps/server/openapi.json` 为空；`pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm prepush` 真跑全绿（摘要见提交说明）。

8. **提交清单**：`d88b9083` feat(tooling)（WARN 账本 + 档位切换）/ `5b5369ee` feat(tooling)（四件迁移 + 命令 / prepush / CI / 发版电池接线）/ `d9c08b50` test(server)（删除已迁 spec，去重）/ `c033a355` test(e2e)（server-consts parity）/ 本 docs 提交（计划 C12 勾选与回填）。

**遗留 / 待拍板**：

① 两份 oasdiff 账本（ERR 39 / WARN 80）都是「相对 main 的一次性账本」，合并入 main 后清空 —— 与 C11 遗留②同口径；清空后 `--fail-on WARN` 会让下一轮新增 WARN 直接判红。
② 任务口径写「20 条 /system/locale 响应形状」，实际 C2 组 20 条 = locale 18（4 type-changed + 14 required-removed）+ log/operate 快照列 2；账本按实际逐条记录。
③ `contract:permissions` 保留了原 spec 的「实参数 > 100 / contract 码 > 100」防退化阈值；若将来权限面合法收缩到 100 以下，应把它改成结构判据而不是放宽数字。
④ 原 spec 的两处已知盲区原样保留：route parity 的前缀常量对已常量化 controller 是同源自洽（真实改动由 openapi 零 diff 拦）、permissions 的 import 别名扫描不到。
⑤ 迁移后的 `contract:*` 四条命令在 `tooling/scripts` 的 vitest 里跑真实仓库（零 findings）+ 夹具反例；server 侧不再有同一检查。
⑥ docker 回退镜像仍是 `tufin/oasdiff:latest`（`OASDIFF_DOCKER_IMAGE` 可覆盖）—— 本机访问 Docker Hub 超时，无法实测版本 tag 命名，C11 遗留③继续挂账；钉版只需改 `DEFAULT_OASDIFF_DOCKER_IMAGE` 与对应测试一行。
⑦ 源码解析与运行期导入有一处必然差异：权限码 / 响应码里若出现非字面量叶子（计算值 / spread），解析器会**跳过**而不是报错；当前两个 contract 文件全是字面量，若将来引入计算值，解析器要同步扩展（与 check-seed 的常量解析同一边界）。

## 5. 附录 A：server 侧应迁清单总表（口径 2026-11-30 盘点）

### A§1 权限码（C3）

29 个 controller、去重 128 个动作串；分组按前缀 `system:*`（identity / role / menu / dict / lang / locale / log / dept / post / employee / deleted / device / user_device / user_lock / user_preference / mfa / opaque）、`app:*`（setting / monitor / logger / key / shared / health）、`me:*`（opaque changePassword）。完整「模块 → 动作全集 → 前端消费位置」在 C3 执行前以当批复扫为准。seed 漂移：`system:role:delete` / `app:health:database` 是死权限（代码无对应端点）；`system:user:deleteMany` 同为死权限（用户不支持批量删除，无端点），已在 C0 修复中从 seed 移除；`app:demo:*`、`app:error:test`、`app:health:postgres`、`app:key:read`、`app:shared:*`、`system:dict:data:deleteMany`、`system:user:device:unlock`、`system:user:mfa:totp:*`、`system:user:pass:reset`、`system:user:preference:*`、`system:user:updateProfile` 代码有而 seed 未登记（是否进菜单属产品侧，parity 门禁只查「seed ⊆ 全集」）。

### A§2 wire 枚举（C5）

| 值集                                        | server 真源（示例）                                                                                               | 值                                             | 备注                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| 用户身份类型                                | `libs/identity/src/user_identity/identity.const.ts`                                                               | phoneNumber / emailAddress / idCard / password | admin 手写窄化为 2 值 → 改显式 Extract        |
| 用户身份用途                                | 同上                                                                                                              | login / security                               |                                               |
| OTP 通道                                    | `libs/auth/src/modules/otp/const/otp.const.ts`                                                                    | email / sms                                    | request.d.ts 手写镜像                         |
| OPAQUE 客户端错误码                         | `opaque.dto.ts`                                                                                                   | passwordError / serverStaticKeyMismatch        | request.d.ts 手写镜像                         |
| 安全等级 / 敏感操作类型 / 验证方式          | `libs/security/src/sensitive/sensitive.const.ts`                                                                  | 4 值 / 8 值 / 4 值                             | 40119 meta 是跨端协议；收 contract 后类型化   |
| 登录认证类型 / 操作动作 / 操作类型          | `libs/const/src/decorator/logAuth.ts`、`logOperate.ts`                                                            | 8 值 / 10 值 / 11 值                           | 与字典 seed 三方漂移（C7 已对齐：`9d6e67b5`） |
| App 设置类型 / 作用域 / 缓存类型 / 日志类型 | `libs/const/src/app/setting.ts`、`cache.ts`、logger DTO                                                           | 3 / 2 / 5 / 2 值                               | 作用域值修正在 C0（D2）                       |
| 可迁档小枚举                                | dept / post / employee 状态、dict 标签类型、性别、OAuth provider、设备关联 / 设备类型、App key 状态、风控降级原因 | 各 2-8 值                                      | 同批收编（D4）                                |

不迁（留 server）：RT 吊销原因、风控等级 / 类型 / 因子、验证强度、运行环境、WebAuthn 第三方标准值、demo 枚举。

### A§3 校验常量（C6）

见 §4 C6 的表；另有可迁档：geo 坐标范围 / 元组长度、行政区划深度、部门 / 岗位 / 职工编码长度（低优先，无 admin 消费点）。不迁：口令复杂度（D3）、用户名规则（server 无真源）、手机 / 邮箱校验正则（server 只有掩码正则，语义不同——若要统一，server DTO 启用校验后再收）、文件大小 / 类型（无上传限制真源）、env secret 长度（ADR 0003）。

### A§4 字典（C7）

语义枚举型 4 张纳管（对齐 C5 的 audit / app 枚举）：`sys_auth_type`、`sys_action_type`、`sys_operate_type`、`app_cache_type`；值已一致的 3 张随后跟进：`app_setting_type`、`sys_type`、`gbt_sex`（注意字典值是字符串、DTO 是数值）；展示型（`sys_shared_status` / `sys_shared_success` / `gbt_*` 等）不纳管值集，但 `sys_shared_status` 的 `'true'/'false'` 值协议进 contract 常量（admin `WithValue.tsx` 在用）。

C7 已执行：4 张语义字典 + 布尔值协议由 `check-seed.ts` 的 `DICT_CONTRACT_PARITY` 全等核对（`3e072a99` / `9d6e67b5` / `0e001cb8`）；「值已一致的 3 张」未并入本批，`gbt_sex` 的字符串 ↔ 数值映射口径待拍板。

### A§5 明确不迁（备忘）

env 派生值、cookie 前缀逻辑、cron / 队列 / 锁名、server 内部枚举（RT 吊销原因、风控、回收站 modelName）、WebAuthn 第三方值、纯前端持久化键（`AppConstPersistKey`）、部署配置（socket path、OPAQUE identifier 由 env / 配置下发）。

## 6. 附录 B：P0 缺陷清单（= C0 工作分解索引）

权限错配 4 处（unlock 用 lock 权限 / deleteMany 死按钮——已撤销并删死权限 / cache clear 无门禁 / monitor 五卡无门禁）；BasicMode 三方不一致（D2）；e2e OPAQUE identifier 不一致；`verifyCode` 类型错位；TOTP 备用码 UI 不可达；响应码 i18n 缺 3 键；ErrorMap 缺 9 码；`/api/reset-cookies` 死调用；stale 路由名 `'500'`；contract MFA transport 5/7；admin / server 死代码若干（见 §4 C0）。

## 7. 附录 C：admin / e2e 侧收编与保留清单（口径 2026-11-30 盘点）

- **C§1** `request.d.ts` 逐项归属：见 §4 C1 表。
- **C§2** BaseAPI 15 处前缀清单（C8）：user / role / menu / dict-type / dict-data / locale / lang / device / deleted / log-operate / log-auth / app-setting / app-logger / monitor-cache / monitor-user（执行时以当批 grep 复扫为准）。
- **C§3** 权限消费面（C3）：约 20 个 view / hook 的 auths 与模板拼接位置、e2e 23 处手写权限串——执行时以当批 grep 复扫为准。
- **C§4** 方法级路径残留（C8）：device 五动作、log snapshot / device、user_device 四动作、identity 动态段、locale message、me switch-role、lock reset、monitor force-quit / state、logger 分页、sensitive verify、root 端点。
- **C§5** 保留 + 理由（不收编）：响应码比较（已全走 contract）、HTTP 标准状态码与 Content-Type、`AppConstDevice`（断点词汇，建议改名挂 C9）、`Auth.Password`（C1 改名）、WebAuthn 三方类型、`VerifyAuthMethodType` 适配层（两套词表刻意并存，映射函数加穷尽断言即可）、前端本地存储键（AI / IDB / migrate 版本键）、e2e 脱敏名单、内置路由 name/path（前端自有；seed 菜单 name 对账归 C4）。

## 8. 附录 D：未纳入候选与开放问题

**未纳入候选（本次评审排除，D7）**：见 §4 C9 后三行。

**开放问题**：

1. TOTP 备用码登录：C0 已按 server 真源（6..20）放开 UI；若产品确认不做备用码登录，回退为「记录理由并维持 6 位」。
2. Locale 扩展性：contract 的 Locale 是封闭值集（zh_CN / en_US），但 Lang CRUD 运行时可插任意 lang（message 端点静默回退 en_US）——「只支持两语言加校验」还是「Locale 可扩展」是产品决策，超本计划范围。
3. `system:deleted:recover:mine` server 有权限而 admin 无入口；`system:user:pass:reset` 同——是否暴露入口是产品侧。
4. monitor server 卡片是否按卡拆权限展示（C0 只补齐门禁，不做 UI 重排）。
5. 口令复杂度 UX 规则（`checkStrStrong` 的档位文案）是否统一——不强制、不进 contract，仅 UX。

**C0 review 挂账（P3，随相关批次顺带或单独裁决）**：

- `libs/security/src/sensitive/sensitive.service.ts` 的 `verifyMfaCode` **曾为 TODO/false**（敏感操作走 TOTP 永远失败——既有缺陷，非夜批引入）。**已由 C10-1 收口（2026-12-01，`57868bfd`）**。
- `MfaVerified` 验证按钮以 `>=6` 判定，半截备用码（7-13 位）也可点亮按钮（服务端 40000 兜底）；要更精确可判 `=== 6 || 归一化后 === 12`。
- e2e `lib/account-fixtures.ts` 只判 `APP_NAME === undefined`，新 `lib/protocol/client.ts` 还判空串——判定对齐。
- `i18n.generated.d.ts` 的 `import type { Path }` 形态与生成器默认输出（`import { Path }`）不一致，重生成会回滚产生噪音 diff——确认固定产出形态。
- 新增异常类内联于 `base.exception.ts` 且仅 500 子码赋 `this.name`，与 406 / 503 家族风格不一致（无功能影响）。
- C0 修复后本地库残留（`db:seed:pg` 是 upsert-only 不回收旧行）：旧 `system:user:deleteMany` 菜单行与更早的 `demo/table/base` 残留行仍在库里，需重建库（e2e preflight 路径）或手删；seed 真源已正确（172 行），CI 部署通道每次跑 seed 但同样不回收——纯本地/历史库运维项。
- `apps/docs/src/zh-CN/content/frontend/base/axios.md` 的「两侧 catch」表述相对重构后的 `@walnut/http` 已旧（并行 http 工作遗留，归 http 层作者处理）。
- C1 发现：commitlint `SCOPES` 白名单未登记 `api-types`（`feat(api-types)` 被 `scope-enum` 拒），现按 commitlint-config README 的 `tooling` 兜底口径提交；发版归属不受影响（路径优先）。是否正式登记进 SCOPES 单独立项（涉及 commitlint-config README 与发版归属表）。

## 9. 门禁接线与文档随批

- 新增测试的落点固定：**C12 起 fs 型 parity 的常驻家在 `tooling/scripts` 的 `contract:*` 命令族**（`src/ci/contract-*.ts` + `bin/`，逻辑与用例同目录）；只有需要 import server 运行时的检查（ErrorMap 类码）才进 `apps/server/apps/api/test/architecture/`（ADR 0023 Decision 3 同目录）；contract 用例进 `packages/platform-any/contract/src/index.test.ts`；seed parity 进 `tooling/scripts/src/ci/check-seed.ts`。
- 接 prepush / CI 新段时，遵守「门禁表只有一处」与三表同步纪律（prepush / local-ci / release 的表互相引用且有测试钉死）。
- 每批完成：更新本篇批次表勾选；评估篇残差表述的对应处回填「已收口（批次号 + 日期）」。

## 相关文档

- [前后端契约方案评估](/content/industry-research/frontend-backend-contract-assessment) —— 路线判定与开源案例证据
- [ADR 0023 契约上收与路由门禁](/content/adr/0023-contract-uplift-and-route-parity-gates) —— C3 / C8 迁移模式来源
- [ADR 0016 验证策略](/content/adr/0016-validation-strategy) 与 [Zod 评估](/content/adr/zod-evaluation) —— 非目标依据
- [ADR 0004 直接契约消费](/content/adr/0004-direct-contract-consumption) —— contract 不做包装层
- [ADR 0003 无默认环境值](/content/adr/0003-no-env-defaults) —— 不迁 env 派生值的依据
