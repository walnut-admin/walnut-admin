---
docType: roadmap
owner: lead
---

# 路线图总览（共享大纲）

> **定位**：各载体与共享层的**当前方向、阶段与触发条件**；不是批次流水。
> **读者**：lead、贡献者、评审。
> **权威边界**：现行实现看各专题页与代码；历史过程看 [报告与证据](/content/reports/) 与 [ADR](/content/adr/)；某个载体的细节看对应路线图。

## 0. 先读：账号—角色—权限与 clientType

- **账号、角色、菜单与权限** 全局唯一，功能权限由角色与权限点决定；**clientType** = 客户端形态（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`），只表达载体能力与端策略。任何账号均可在任一端按角色权限工作，端差异由通道能力、角色安全属性与端策略表达。
- **三套端** = Web+Desktop 共用一套 admin 构建、miniapp、mobile-app；Desktop 只多壳层（loopback、设备密钥、深链），不复制一套业务代码。
- 三个口径不要混：**四端**（4 个 `clientType`）/ **三套端**（3 套测试与 UI 面）/ **三套测试面**（同上）。见 [文档怎么更新](/content/start/contributing)。

## 1. 载体表

| 载体       | clientType      | 当前阶段                                                                                                                                                               | 路线图                     |
| ---------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 浏览器端   | `admin-web`     | 主路径完成；当前主线是外部发布门禁（真机 / LNA / SmartScreen / 多副本 / 30 天观察）；错误码表现层已接三端                                                              | [admin-web](./admin-web)   |
| 桌面壳     | `admin-desktop` | 与 admin-web 共用构建；loopback、设备密钥、深链主路径完成；安装 / 更新 / 签名人工门禁待执行                                                                            | [desktop](./desktop)       |
| 微信小程序 | `miniapp`       | 统一 OPAQUE / OTP / 标准 CAP（WXWebAssembly）/ 设备 RSA + PoP / session-key v3 已接；错误码表现 / 设备页已接；DevTools 影像见 [错误码总览](/content/errors/)；真机待验 | [miniapp](./miniapp)       |
| 手机 APP   | `mobile-app`    | 统一 OPAQUE / OTP / 设备 RSA + PoP / session-key v3 已接；错误码表现 / 设备页已接；AVD 影像已采；真机待验                                                              | [mobile-app](./mobile-app) |

## 2. 共享层（当前状态）

| 面           | 包 / 位置                                | 状态                                                                                                                                                            |
| ------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约         | `@walnut/contract`                       | 签名头 / canonical 常量 / 响应白名单 / 错误码 / Device ID 判据唯一真源                                                                                          |
| 密码学原语   | `@walnut/crypto-sdk`                     | AES-GCM、RSA-OAEP、P-256、HMAC、HKDF、编码、`exportKey` helper；WebCrypto + 纯 JS 兜底                                                                          |
| 签名协议     | `@walnut/sign-sdk`                       | `/protocol`（v3 / v3-pre / PoP / nonce / UA；含 v2 canonical wire body 归一 helper）、`/response`（`resp-v3` / kResp / kRespDevice / HMAC）；`/request` 不存在  |
| 会话密钥     | `@walnut/session-key-sdk`                | 每会话 P-256 生命周期（登记 / PoP / rotate / revoke）；三套端已接；`signVersions` 固定 `{accepted:[3],recommended:3,required:true}`                             |
| 设备身份     | `@walnut/device-identity-sdk`            | Device ID / 设备 RSA / PoP / R2-B；**三套端已收编**，旧 PoP / v1 解包 / RSA 生命周期副本已删                                                                    |
| 认证会话机制 | `@walnut/auth-sdk`                       | 会话记录、version、刷新单飞、签名材料协调、清理、step-up 事件；三套端已接                                                                                       |
| 存储         | `@walnut/storage-sdk`                    | 记录 v2 / AAD / keyring / rotation 核心；**三端有效消费**：miniapp 完整直接、admin 经 `@walnut/client` vault 间接、mobile 只消费 record-v2 AAD（Keystore 保根） |
| 业务请求层   | `@walnut/request`（business，不是 SDK）  | 响应码策略、重试 / 重放预算、陈旧守卫、step-up、响应验签编排、40125–40128 动作（40129 reserved）；三套端接入                                                    |
| 错误表现策略 | `@walnut/error-presentation`（business） | 90 码 BASE + 三套端 override + 变体 + 会话终态 + 纯函数 resolver；**三端已接入**（adapter 机械翻译）；包内 `test` 全绿；影像见 [错误码总览](/content/errors/)   |
| 日志与可观测 | 未建包（候选目录 `logging`）             | 另线；错误监控见 [轻量错误监控路线图](./error-monitoring)，统一日志 SDK 见 [日志与可观测 SDK 路线图](./logging-sdk)                                             |

**共享层收敛方向**：核心五件套（request / sign / crypto / auth / session-key）三端生产已覆盖；device SDK 已收编；错误表现层已收敛到 `@walnut/error-presentation`（三端 adapter 只做机械翻译）；storage 保持三种正确深度，不强迫所有端同一实现。**不做**大而全 `auth-core`、风控 SDK、通用事件总线；`knip:packages` 仍是非阻塞的定期复审项（既有 unused exports 在 tooling/db 等，不能写「已清零」）。

## 3. 端级路线图导航

[admin-web](./admin-web) ｜ [desktop](./desktop) ｜ [miniapp](./miniapp) ｜ [mobile-app](./mobile-app) ｜ [Auth 路线图](./auth) ｜ [客户端 JSSDK 路线图](./client-sdk) ｜ [日志与可观测 SDK](./logging-sdk) ｜ [轻量错误监控](./error-monitoring)

## 4. 状态口径

`已完成`（代码与自动化证据在）/ `进行中` / `计划` / `暂缓` / `登记`（暂不实施，保留触发条件）。
证据不足时加限定词：`已完成（自动化；真机证据待补）`；**不把「代码已落地」写成「真机已验收」**。

## 5. 暂缓项与触发条件（跨载体）

| 项                                                          | 处置                                               | 触发条件                                    |
| ----------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------- |
| DPoP / RFC 9421 / mTLS / 非对称响应签                       | 暂不立项（保持 X-Sign v3 + HMAC `resp-v3` 响应签） | 跨端重放、第三方 API 或合规要求             |
| 日志与可观测 SDK                                            | 另线                                               | 见 [日志与可观测 SDK 路线图](./logging-sdk) |
| 轻量错误监控（自建，不采用 Sentry）                         | 另线；错误捕获先行                                 | 见 [轻量错误监控路线图](./error-monitoring) |
| 通用 `auth-flow` / `auth-core` 框架                         | 不做；机制由 `auth-sdk` + `request` 承担           | 出现真实第二消费者                          |
| `session-key-runtime（候选）` / `auth-capabilities（候选）` | P2/P3 候选，未建包（C 审计；不强行抽取）           | 三端组合重复达到抽取阈值 / 真实第二消费者   |
| 设备 key 绑定 / 设备证明（Play Integrity / App Attest）     | P2 暂缓                                            | 真实对抗数据 / 合规要求                     |
| 应用商店发布 / iOS                                          | 暂不做；Android debug APK 侧载                     | 运营决策                                    |

## 6. 相关

[Auth 路线图](./auth) ｜ [客户端 JSSDK 路线图](./client-sdk) ｜ [日志与可观测 SDK](./logging-sdk) ｜ [轻量错误监控](./error-monitoring) ｜ [签名与加密体系](/content/shared/sign) ｜ [架构待办](/content/monorepo/architecture-todo) ｜ [ADR 索引](/content/adr/) ｜ [测试总览](/content/testing/) ｜ [错误码总览](/content/errors/)
