---
docType: roadmap
owner: lead
---

# 四端客户端 JSSDK 路线图

> **定位**：四端技术栈不同，哪些客户端逻辑下沉到 `packages`、哪些不下沉、当前做到哪、下一步是什么。
> **读者**：lead、客户端 / SDK 维护者、评审。
> **权威边界**：包职责与边界以各包 README 与 ADR 0051–0057 为准；签名协议与密钥不变量看 [签名与加密体系](/content/shared/sign)。

## 先读：四端不等于四份认证代码

- **四端** = 四个 `clientType`：`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`；其中 **Web+Desktop 共用一套渲染层与业务代码**。
- 共享下沉的判据：通用性 / 可参数化 / 真实消费（ADR 0037），platform-any 零平台专有 API（ADR 0035）；认证域再加两条：**跨端安全语义已对齐**、**可独立回滚**。
- **路由构造、传输、存储实现、UI 不下沉**：动态路由 / `wx.reLaunch` / 静态 hash 是不同运行时；共享层只返回决策与事件，由宿主执行。
- **不做「大而全 auth-core」**：请求策略归 `@walnut/request`（business 层），会话机制归 `@walnut/auth-sdk`，协议归 `@walnut/sign-sdk`，密钥生命周期归 `@walnut/session-key-sdk` / `@walnut/device-identity-sdk`。

## 现在在哪

| 层           | 包 / 位置                                                                        | 职责                                                                                        | 现状                                                                                                      |
| ------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 契约         | `@walnut/contract`                                                               | header 名、版本、canonical 常量、响应白名单、错误码                                         | 已落地；签名头与错误码唯一真源                                                                            |
| 原语         | `@walnut/crypto-sdk`                                                             | AES-GCM、RSA-OAEP、P-256、HMAC、HKDF、编码、KAT                                             | 已落地；WebCrypto + 纯 JS 兜底                                                                            |
| 签名协议     | `@walnut/sign-sdk`                                                               | `/protocol`、`/response`：信封、canonical、派生、验签                                       | 已落地；v3 / v3-pre / `resp-v3`（v3-only，无 v2 / `/request`）                                            |
| 会话密钥     | `@walnut/session-key-sdk`                                                        | 每会话 P-256 生命周期、登记 / PoP / rotate / revoke                                         | 已落地并被三套端消费                                                                                      |
| 设备身份     | `@walnut/device-identity-sdk`                                                    | Device ID、设备 RSA、PoP、R2-B                                                              | **已三端收编**（admin / desktop、miniapp、mobile）；旧 PoP / v1 解包 / RSA 生命周期副本已删或降为 adapter |
| 存储         | `@walnut/storage-sdk`                                                            | 加密记录 v2、AAD、keyring / rotation、SecureVault 核心                                      | 已落地；Web / admin / miniapp / mobile 的深度不同（见下）                                                 |
| 会话机制     | `@walnut/auth-sdk`                                                               | 会话记录、version、刷新单飞、签名材料协调、清理、step-up 事件                               | 已落地；三套端已接；**不含错误码 / 重试 / 失败清态**                                                      |
| 业务请求层   | `@walnut/request`（`packages/business/request`，不是 SDK）                       | 请求组装、响应码策略、重试 / 重放预算、陈旧守卫、step-up、响应验签编排、40125–40129 动作    | 已落地；admin `./axios`、mobile `./fetch`、miniapp runtime 三端接入                                       |
| 错误表现策略 | `@walnut/error-presentation`（`packages/business/error-presentation`，不是 SDK） | 90 码表现 BASE + 三套端 override + 变体 + 会话终态 + 纯函数 resolver；三端 adapter 机械翻译 | **三端已接入**；只依赖 `@walnut/contract`；包内 `test` 全绿；影像见 [错误码总览](/content/errors/)        |
| 旧兼容       | `@walnut/client` 等                                                              | 兼容层、Web vault adapter、浏览器工具                                                       | 保留真实消费面；不再向 SDK 回灌业务策略                                                                   |

**存储消费深度（有意不同）**：miniapp 完整使用记录 v2 / keyring / AAD；admin 经 `@walnut/client` Web vault 间接使用；mobile 由原生 Keystore 保根 + 规范 AAD。**不强推所有端同一深度**，以安全语义等价为准。

**明确不做的**：不造风控 SDK（风控判定在服务端）；不建通用事件总线；不建 `secure-sdk` / `keystore-sdk` 之类空泛 facade；不把路由 / UI / 文案 / HTTP 重试放进 SDK；不新增 `auth-flow` 候选包（请求策略已由 `@walnut/request` 承担）。

## 下一步

| 优先级 | 项                                                                                                                                                                           | 依赖                 | 验收                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------- |
| 已完成 | **设备身份 SDK 三端收编**：admin / miniapp / mobile 切换到 `@walnut/device-identity-sdk`，删旧副本                                                                           | —                    | 三端测试全绿；旧路径无残留；R2-B / 暖会话恢复回归                                 |
| 已完成 | **签名层收口**：v3 / v3-pre / 响应签按 `/protocol` / `/response` 分工；v2 / v1 与 `/request` 已删；原语与 `exportKey` 归 `crypto-sdk`；server legacy 已删                    | —                    | 无第二份 canonical；三套端消费同一协议                                            |
| 已完成 | **错误码三套端策略统一**：`@walnut/error-presentation` 三端已接入；设备禁用页、会话终态原因、40117 CAP 回退、40118 锁屏、40119 step-up                                       | 错误码盘点与 UI 补齐 | 见 [错误码总览](/content/errors/)、[流程总览](/content/flows/)；未采项见 evidence |
| 已完成 | **SDK 消费矩阵与复核**：哪些包在哪端用、为什么不用、能否等价替代；storage 三端三种深度；`knip:packages` 非阻塞定期复审                                                       | 各端依赖清单         | 见 [SDK 消费矩阵](/content/shared/sdk-consumption)；不把「用上」当目标            |
| P2     | **C 审计 P2 候选**：`auth-error` 文案层已迁入 `@walnut/error-presentation`；`session-key-runtime（候选）`、`auth-capabilities（候选）` 仍保留 P2（只读审计评估，不强行建包） | 真实重复 / 维护成本  | 见 [SDK 消费矩阵](/content/shared/sdk-consumption)                                |
| P2     | 残余兼容面 / 旧行 / 旧配置清理（server legacy 已删；端侧旧 helper 按审计清单收敛）                                                                                           | 发布节奏             | 以当前代码与门禁为准，不保留新兼容层                                              |
| P2     | **日志与可观测**：统一日志核心、Web 采集、脱敏与采样                                                                                                                         | 另线排期             | 见 [日志与可观测 SDK 路线图](/content/roadmap/logging-sdk)                        |
| P2     | 残余兼容面清理（旧拦截器 / 旧开关 / 旧头）                                                                                                                                   | 发布节奏             | 以当前代码与门禁为准，不保留新兼容层                                              |

## 暂缓与触发条件

| 项                                    | 处置                                                                                                                            | 触发条件                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| DPoP / RFC 9421 / mTLS / 非对称响应签 | 暂不立项（保持 X-Sign v3 + `resp-v3` 响应签）                                                                                   | 跨域重放、第三方 API 或合规要求 |
| 通用认证编排框架 / `auth-flow` 包     | 不做；机制由 `auth-sdk` + `request` 分工承担                                                                                    | 出现真实第二消费者              |
| 日志与错误监控                        | 另线；错误监控见 [轻量错误监控路线图](/content/roadmap/error-monitoring)，统一日志见 [日志路线图](/content/roadmap/logging-sdk) | 见两份路线图的阶段与触发条件    |
| 新 `business` 包                      | 按真实重复与维护成本评估；不为「统一」而统一                                                                                    | 有可验证的跨端重复与明确 owner  |

## 相关

[Auth 路线图](/content/roadmap/auth) ｜ [签名与加密体系](/content/shared/sign) ｜ [报告与证据](/content/reports/) ｜ [ADR 0051](/content/adr/0051-client-sdk-auth-and-logging-boundaries)、[0052](/content/adr/0052-client-business-request-layer-and-business-group)、[0053](/content/adr/0053-client-sdk-four-packages-and-session-key-policies)、[0056](/content/adr/0056-device-identity-sdk)
