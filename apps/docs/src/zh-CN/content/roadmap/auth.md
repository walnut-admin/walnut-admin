---
docType: roadmap
owner: lead
---

# 权限与认证（Auth）路线图

> **定位**：Auth 的当前阶段、下一步、依赖与暂缓项；不是批次流水。
> **读者**：lead、贡献者、评审。
> **权威边界**：现行协议与不变量看 [签名与加密体系](/content/shared/sign)；当前模块事实看 [权限与安全](/content/backend/permissions/)；决策理由看 ADR 0043–0049 / 0052–0057。

## 现在在哪

**工程主线已收口**：统一 OPAQUE 登录面、双域（admin-web / admin-desktop）+ app realm 能力矩阵、标准 CAP 与小程序 WXWebAssembly、中立 QR 同域确认、Policy Center（observe / enforce + fail-closed）、多实例工程前置、TOTP 防重放、app 账号互联 / MFA、桌面 loopback 渐进增强、统一 env 治理均已落地。审计登记的工程项已关闭；证据与外部门禁见 [Auth 审计收口报告](/content/reports/auth-audit-2026-12)。

| 能力       | 当前状态（现在时）                                                                                                                                                                                                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登录协议   | 统一 OPAQUE（`opaque-v1`）、邮箱 / 短信 OTP、Google FedCM、GitHub / Gitee OAuth；app 账号密码已硬切移除                                                                                                                                                                                                                      |
| 令牌与会话 | AT + RT 行级轮换、Redis 在线会话、`sid` 关联、绝对 TTL、reuse detection、会话列表 / 按 sid 踢 / 全端登出                                                                                                                                                                                                                     |
| 多端边界   | realm 隔离保留；`clientType` 管端、RBAC 管功能；admin-web / admin-desktop 双域；miniapp / mobile 走 app realm                                                                                                                                                                                                                |
| 第二因子   | TOTP（永不重显 secret、备用码、时间步防重放）、WebAuthn、MFA step-up                                                                                                                                                                                                                                                         |
| 风控 / CAP | 服务端 CAP / Device / Sign / Risk 守卫；Policy Center 安全族 enforce-only；风险与挑战在服务端判定                                                                                                                                                                                                                            |
| 请求签名   | **v3-only**：已认证 v3（`sk1-`）/ 未登录与 MFA-pending 的 admin·desktop v3-pre（`pk1-`）；`X-Sign-Version` 只接受 `3`；无 v2 / v1 请求验签、无版本模式或回退；40129 reserved。响应签 v3-only（`resp-v3`）；策略 1.5.0 只留 `errorShell` / `anonymous` / `signFree` / `extraPaths`；见 [签名与加密体系](/content/shared/sign) |
| 多实例     | 共享 CAP 存储、跨实例失效、实例身份 / 心跳、nginx / SSE、观测基线已就绪；**实际多副本部署与 30 天观察是外部发布门禁**                                                                                                                                                                                                        |

## 下一步

| 优先级 | 项                                                                                                                                                                                   | 依赖                   | 验收                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| P0     | **外部发布门禁**：真机验收（mobile CAP / OPAQUE、miniapp iOS / Android）、Chromium LNA / SmartScreen / OS 深链                                                                       | 真机 / 签名 / 发布流程 | 清单逐项勾选，见 [移动端真机验收清单](/content/plans/mobile-app-real-device-acceptance-checklist)             |
| P0     | **多副本部署与 staging 演练**、30 天生产观察                                                                                                                                         | 部署拓扑 / LB / 观测   | 见 [Auth 多实例就绪评估](/content/plans/auth-multi-instance-readiness)                                        |
| P1     | **v3-only 真端回归**：响应签 v3-only 后的真浏览器全链、miniapp 真 DevTools、mobile 真 AVD / 真机；`anonymous` / `signFree` / `errorShell` 开启后的设备绑定与 `extraPaths` 管理端编辑 | 真运行端 E2E           | 见 [签名与加密体系](/content/shared/sign) 与 [V3 / pre-auth 验证快照](/content/reports/round12-v3-validation) |
| P2     | **v3-only 收敛**：`signVersions` 固定 `{accepted:[3],recommended:3,required:true}`；无版本模式可灰度；评估 `req.walnutSignV2` 字段名与 `kResp` 域名字的兼容面                        | 兼容面复核             | 协议 / 契约测试                                                                                               |
| 已完成 | **错误码三套端统一处置 + 设备禁用 / 被锁流程**：`@walnut/error-presentation` 三端已接入；40117 CAP 回退、40118 锁屏、40102 原因、40119 step-up、40114/15 落点、40606/40607 设备页    | 错误码策略表与 UI      | 单测 + 真运行端影像；未采项见 [影像归档](/content/errors/evidence#gaps)                                       |
| P2     | **C 审计 P2 候选**：`auth-error` 文案层已迁入 `@walnut/error-presentation`；`session-key-runtime（候选）` / `auth-capabilities（候选）` 保留 P2（不强行抽取）                        | 真实重复 / 维护成本    | 见 [SDK 消费矩阵](/content/shared/sdk-consumption)                                                            |
| 已完成 | 多端 SDK 消费与分层收口：device SDK 三端收编、sign-sdk `/protocol` `/response`、原语 / `exportKey` 归 crypto-sdk、v2 请求签与版本模式开关删除                                        | —                      | 见 [客户端 JSSDK 路线图](/content/roadmap/client-sdk)、[测试总览](/content/testing/)                          |
| P2     | 残余旧行 / 旧配置清理；SDK 消费矩阵与定期复核；残余人审项                                                                                                                            | 发布节奏               | 见 [架构待办](/content/monorepo/architecture-todo)                                                            |

## 暂缓与触发条件

| 项                                                                     | 处置                                                              | 触发条件                                                |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------- |
| DPoP / RFC 9421 / mTLS / per-session 非对称响应签                      | 暂不立项（保持 X-Sign v3 与 HMAC `resp-v3` 响应签）               | 出现跨域重放、第三方 API 接入或合规要求                 |
| Q4 SSE 通道 / Q5 抗截图                                                | 正式 won't-do                                                     | 需求或威胁模型变化时重新评估                            |
| 微信开放平台「网站应用」、Web 微信 OAuth、手机号快速验证、微信扫码登录 | 取消；只保留基础 openid 能力                                      | 业务明确要求且合规可行                                  |
| 应用商店发布                                                           | 不做；Android debug APK 侧载                                      | 运营决策                                                |
| 日志与可观测 SDK                                                       | 另线，未开工                                                      | [日志与可观测 SDK 路线图](/content/roadmap/logging-sdk) |
| 通用「大而全 auth-core」/ 新 `auth-flow` 包                            | 不做；请求策略归 `@walnut/request`，会话机制归 `@walnut/auth-sdk` | 出现真实第二消费者再评审                                |

## 设计原则（判据）

1. **统一 OPAQUE**：口令登录面只有一套；旧格式硬切，不做兼容层。
2. **realm 隔离 + 能力矩阵**：realm 保留隔离边界，能力按 `clientType` 统一声明；不为每端复制 controller。
3. **三套端共享协议，不共享 UI**：Web+Desktop 共用一套、小程序一套、APP 一套；错误码与流程行为统一，入口 / 弹层 / 路由各自实现。
4. **default-deny / fail-closed**：入口策略、Policy Center、MFA-pending 宽限都按 fail-closed 处理；读失败不得回落宽松默认。
5. **一个 key 一个用途**：`sessionKey` / `aesKey` / `exportKey` / 设备 RSA / `sk1-` / `pk1-` 不混用。

## 未决 / 边界

- 外部发布门禁（真机 / OS 级 / 多副本 / 30 天观察）未执行；工程关闭不等于发布通过。
- v3-only 真运行端证据：真 Web `auth-setup` / `smoke/home` 已跑（MFA-pending 走 pk1 v3-pre → MFA 完成后登记 sk1 走 v3）；响应签 v3-only 后的真浏览器全链、miniapp 真 DevTools、mobile 真 AVD / 真机仍未验，单测与 API spec 不替代真机证据；见 [测试总览](/content/testing/)。
- 语言协商：`WalnutAcceptLanguageResolver` 已实现（`Accept-Language` 的 BCP47 / 下划线归一到 `zh_CN` / `en_US`，保 q 偏好；`X-Language` / `?xl=` 仍优先）；`LanguageMiddleware`（OTP / 欢迎邮件 `req.language`）仍读原始头，`zh-CN` 邮件仍会回退 en_US，属残余。

## 相关

[Auth 审计收口报告](/content/reports/auth-audit-2026-12) ｜ [签名与加密体系](/content/shared/sign) ｜ [权限与安全](/content/backend/permissions/) ｜ [客户端 JSSDK 路线图](/content/roadmap/client-sdk) ｜ [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) ｜ [ADR 0043](/content/adr/0043-auth-realm-capability-unification-and-unified-opaque)、[0044](/content/adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate)、[0047](/content/adr/0047-auth-multi-instance-readiness-shared-state)、[0048](/content/adr/0048-totp-recovery-replay-and-app-realm-linking-mfa)、[0055](/content/adr/0055-session-p256-v3-request-signing)、[0057](/content/adr/0057-realm-permission-convergence)
