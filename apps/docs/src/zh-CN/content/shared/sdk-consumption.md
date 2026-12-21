---
docType: reference
owner: sdk
---

# SDK 与业务包消费矩阵

> **定位**：三套端**各自真正消费了哪些包、为什么某些包不接、哪些是有效间接消费**。
> **读者**：评估「某个包有没有人用 / 该不该再逼各端接」的维护者、评审。
> **权威边界**：依赖与生产 import 以各端 `package.json` 与源码为准；本页是审计结论的现行索引（审计报告在 gitignored `verification-artifacts/`）。包内 API 看各 README。

## 三套端与判据

- **三套端** = **Web+Desktop**（共用 `apps/admin` 构建；Desktop 只多壳层）、**miniapp**、**mobile-app**。
- **直接消费** = `package.json` 声明依赖 + 生产文件有 import；**有效间接消费** = 经 `@walnut/client` 等适配层真实使用，且语义等价；**仅测试引用 / 仅类型**不算生产消费。
- 不把「用上」当目标：**安全语义等价 + 真实需要**才算接入；不适用就不接。

## 包 × 三套端

| 包                                       | Web+Desktop                        | miniapp                      | mobile                | 结论                                                                                                                         |
| ---------------------------------------- | ---------------------------------- | ---------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/request`（business）            | 直接（`./axios`）                  | 直接（runtime + axios 胶水） | 直接（`./fetch`）     | 三端已接                                                                                                                     |
| `@walnut/sign-sdk`                       | 直接                               | 直接                         | 直接                  | 三端已接；只暴露 `/protocol` `/response` 两个子路径（v2 请求签 `/request` 不存在）                                           |
| `@walnut/crypto-sdk`                     | 直接（+ `@walnut/client` 兼容层）  | 直接                         | 直接                  | 三端已接；原语与 `exportKey` helper 的唯一家                                                                                 |
| `@walnut/auth-sdk`                       | 直接                               | 直接                         | 直接                  | 三端已接；只做会话机制，不含错误码 / 重试 / 清态                                                                             |
| `@walnut/session-key-sdk`                | 直接                               | 直接                         | 直接                  | 三端已接；每会话 P-256（v3）；`signVersions` 固定 `{accepted:[3],recommended:3,required:true}`                               |
| `@walnut/device-identity-sdk`            | 直接                               | 直接                         | 直接                  | **三端已收编**；旧 PoP / v1 解包 / RSA 生命周期副本已删或降为 adapter                                                        |
| `@walnut/storage-sdk`                    | 有效间接（`@walnut/client` vault） | 直接完整                     | 仅 record-v2 AAD 契约 | 三种正确深度，见下节                                                                                                         |
| `@walnut/error-presentation`（business） | 已接（adapter）                    | 已接（adapter）              | 已接（adapter）       | 三端已接线，端 adapter 只做机械翻译；90 码 BASE + 109 override + 6 变体 + 16 会话终态原因；只依赖 contract；包内 `test` 全绿 |
| `@walnut/contract`                       | 直接                               | 直接                         | 直接                  | 契约唯一真源                                                                                                                 |

### storage：三种「有效消费」深度（不是缺口）

| 端          | 实际用法                                                                                            | 为什么不是直接接全套                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| miniapp     | **完整直接**：记录 v2 + AAD + keyring + rotation + `.bak` 恢复                                      | 需要纯 JS AES-GCM 与 wx 存储适配                                                                |
| Web+Desktop | **有效间接**：经 `@walnut/client` 的 Web adapter / `storage-vault`（`WA__REMEMBER`、legacy 迁移等） | 浏览器主密钥 non-extractable、IDB / WebCrypto 平台能力留在 platform-web；强制直连只会再造适配层 |
| mobile      | **只消费 record-v2 AAD 契约**；AEAD / 根 key 在 Android Keystore                                    | Keystore 不可导出，JS SecureVault 不适用；规范 AAD 已统一                                       |

**结论**：`storage-sdk` 不是「没用上」，而是三端三种**有意不同**的正确深度；缺的是证据与文档，不是依赖。**不**让 admin 直连 storage-sdk，**不**把 mobile 改成 JS SecureVault。

### 不接的包（豁免，不是缺口）

- miniapp 不接 `@walnut/client` / `@walnut/ui*` / `@walnut/hoc`（`platform-mini` 不依赖 `platform-web`）。
- mobile 不接 `@walnut/http`（用 `@walnut/request/fetch`）。
- Desktop 不单独接 SDK（共用 admin 构建；壳层只做 loopback / 设备密钥 / 深链）。
- 日志 / 可观测 SDK 未建；`knip:packages` 不是门禁（见下）。

## 分层与纯度

| 层               | 位置                                                                                                | 边界                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| L0 契约          | `@walnut/contract`                                                                                  | 码值 / 签名常量 / 白名单 / Device ID 判据；唯一真源                                                                               |
| L1 原语          | `@walnut/crypto-sdk`                                                                                | 无状态密码学；不认识业务码 / 路由 / UI                                                                                            |
| L2 协议 / 密钥域 | `@walnut/sign-sdk`、`@walnut/session-key-sdk`、`@walnut/device-identity-sdk`、`@walnut/storage-sdk` | 协议纯函数 / 密钥生命周期 / 设备身份 / 加密存储；不 import request / auth 状态                                                    |
| L2.5 会话机制    | `@walnut/auth-sdk`                                                                                  | 会话记录 / 版本 / 刷新单飞 / 签名材料 / 清理；不含错误码 / 重试 / 清态                                                            |
| L3 业务策略      | `@walnut/request`、`@walnut/error-presentation`（`packages/business/`，不是 SDK）                   | request：码分类、重试 / 预算、清态决策；error-presentation：码 → 用户侧表现（纯数据 + 纯函数）。都不含 UI 组件 / 路由 / i18n 文案 |
| L4 端            | `apps/admin`（Desktop 共用）、`apps/miniapp`、`apps/mobile-app`                                     | effects adapter：把 `{ui, page, copyKey, tag}` 翻成 toast / 弹层 / 路由；文案留在各端 i18n                                        |

**已知灰区（如实）**：

- `@walnut/session-key-sdk` 保留 40125–40128 的**协议错误词表**、40129 保留词（reserved，不 emit）与 40128 一次重试（协议级例外，不是动作策略）。
- ~~`@walnut/client/auth-error.ts` 文案层错层~~ **已迁移（C-D3）**：终态固定 `error.message` 现由 `@walnut/error-presentation` 的 `terminal-copy.ts` 单一提供（`getTerminalAuthErrorMessage`，admin `overrides.ts` 消费）；`auth-error.ts` 及无消费者的终态判定导出已删除，终态判定仍归 `@walnut/request`。
- 错误码的「动作 / 重试 / 清态」归 `@walnut/request`；「用户看到什么」归 `@walnut/error-presentation`；「实际怎么弹 / 怎么跳」归三端 adapter。三者不要互相吞并。

**C 审计留下的 P2 候选（未做，不写成已完成）**：

- `session-key-runtime（候选）`（P2）：三端 session-key 生命周期组合仍有重复，未抽取；当前各自在端内组合 `@walnut/session-key-sdk`。
- `auth-capabilities（候选）`（P3，可选）：能力探测装配仍在端内。
- ~~`auth-error` 文案层迁移到 `@walnut/error-presentation`~~ **已完成（见上）**；`knip:packages` 升级为阻塞门禁未做。
- 影像 / 证据覆盖与未采集清单不在本页判定范围，见 [影像归档](/content/errors/evidence) 与 [流程总览](/content/flows/)。

## 门禁与定期复核

- `@walnut/error-presentation` 有源码边界测试（不得 import UI / 路由 / 网络 / SDK）与登记面测试；`crypto` / `storage` 有红线测试。
- **`knip:packages` 不是阻塞门禁**：当前仍有既有 unused exports（多数在 `tooling/scripts` 的 db 部分，SDK 侧有少量 v3 别名 / helper），属**定期复审项**，不进 pre-push / CI 硬闸。不要为了让它变绿而删公共 API，也不要把「knip 已清零」写成事实。
- SDK 纯度没有统一红线门禁（只有 crypto / storage 有 `red-line.test.ts` + error-presentation 的边界测试）；靠审计 + 评审 + 包 README。
- 消费矩阵复核时机：新增 / 删除 SDK 或 business 包、三端依赖大改、季度走查。

## 相关

[签名与加密体系](/content/shared/sign) ｜ [客户端 JSSDK 路线图](/content/roadmap/client-sdk) ｜ [Auth 路线图](/content/roadmap/auth) ｜ [Monorepo 架构地图](/content/monorepo/architecture) ｜ [测试总览](/content/testing/) ｜ [ADR 0051](/content/adr/0051-client-sdk-auth-and-logging-boundaries)、[0052](/content/adr/0052-client-business-request-layer-and-business-group)、[0053](/content/adr/0053-client-sdk-four-packages-and-session-key-policies)、[0056](/content/adr/0056-device-identity-sdk)
