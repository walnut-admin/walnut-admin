---
docType: roadmap
owner: lead
---

# 移动端（mobile-app）路线图

> **定位**：`apps/mobile-app`（Android APP）的当前阶段、下一步与暂缓项；实施细节在 `apps/mobile-app/README.md` 与源码。
> **读者**：lead、移动端维护者、评审。
> **权威边界**：现行协议看 [签名与加密体系](/content/shared/sign)；错误码表现看 [错误码总览](/content/errors/)；测试现状看 [测试总览](/content/testing/)。

## 现在在哪

**登录与安全主路径已完成**：统一 OPAQUE（`opaque-v1`）、OTP、设备 RSA + PoP + `/aes-key` + 浏览器式签名、每会话 P-256 v3（`SIGN_V3_MODE` 默认 `off`）、R2-B reset / rotate、Keystore 保根。设备身份已切 `@walnut/device-identity-sdk`，旧 PoP / v1 解包副本已删或收缩为平台 adapter。

| 面         | 当前状态                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 框架       | Capacitor + Vue 3；Android debug APK 侧载（不做应用商店发布）；iOS 未做                                                                                              |
| 登录       | 统一 OPAQUE / OTP / 扫码确认（中立票 + 同域矩阵）；CAP 走隐藏 widget 自动求解                                                                                        |
| 设备与签名 | 设备 RSA（WebCrypto 优先 + 纯 JS fallback；Keystore 包裹根）+ PoP + R2-B + `/aes-key`；v2（默认）/ v3（默认 `off`）                                                  |
| 会话       | `@walnut/auth-sdk` + `@walnut/session-key-sdk`；refresh 单飞、step-up、会话终态                                                                                      |
| 请求层     | `@walnut/request/fetch`（三端默认接入，无 legacy 开关）                                                                                                              |
| 存储       | Android Keystore 保根 + `@walnut/storage-sdk` 的 record-v2 AAD 规范；不是 JS SecureVault                                                                             |
| 错误码表现 | 已接 `@walnut/error-presentation` adapter：device-blocked / device-locked 独立页、40102 原因、40114/40115 落点、40119 step-up；真 AVD 设备页 / 登录 / 40102 影像已采 |

## 下一步

| 优先级 | 项                                                                                                                                                                          | 依赖                         | 验收                                                                                    |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| 已完成 | **错误码 UI 接线**：全局 `onForbidden` → device-blocked / device-locked 页；40102 + `revokeReason` 原因；40114/40115 统一落点；40119 step-up                                | `@walnut/error-presentation` | 单测 + 真 AVD 设备页 / 40102 影像；路由白名单允许 blocked 页；设备号脱敏                |
| 已完成 | **错误码 / 流程证据**：登录主链、设备禁用 / 锁定、40102、`40118` / `40115` 重采；三套端影像归档见 [影像归档](/content/errors/evidence)                                      | B3                           | [影像归档](/content/errors/evidence) + 未采集清单；无 UI 码给 console / 网络 / 路由证据 |
| 已完成 | **AVD E2E tracked 化（D2）**：真实 AVD 全链 runner 落 `apps/mobile-app/test`（登录 → 握手 → profile → reset → 回首页），AVD 首跑 **6/6**（非真机）                          | D 线                         | 可复跑入口 + 证据 JSON / 截图（`verification-artifacts/.../firstrun/mobile/`）          |
| P1     | **真实 AVD / 真机 v3 E2E**：`ensure` → v3 请求 → 40125–29 → refresh → 登出；R2-B 恢复（tracked runner 已覆盖 v3 会话密钥 / reset 主链，`40125–29` 与 refresh / 登出未覆盖） | 最终 E2E 窗口                | 证据写 as-of 与未验边界                                                                 |
| P1     | **真机验收**：Android 真机、Keystore 重启恢复、QR / OTP / MFA、深链 / CAP                                                                                                   | 真机                         | 清单逐项勾选；AVD 不等于真机                                                            |
| P2     | 设备 key 绑定 / 设备证明（Play Integrity）、真 Keystore RSA / kid 轮换、mobile 字段加密 v1                                                                                  | 另行立项                     | 见 [架构待办](/content/monorepo/architecture-todo)                                      |

## 暂缓与触发条件

| 项                                      | 处置                                      | 触发条件                |
| --------------------------------------- | ----------------------------------------- | ----------------------- |
| 应用商店发布 / iOS                      | 不做；Android debug APK 侧载              | 运营决策                |
| 设备证明（Play Integrity / App Attest） | P2 暂缓                                   | 真实对抗数据 / 合规要求 |
| 真 Keystore RSA / kid 轮换              | 未做；当前 Keystore 保 AES 根 + 规范 AAD  | 安全评审要求            |
| 字段加密 v1 全量消费                    | 未接；字段信封只在 Web / Desktop 真实消费 | 明确需求                |
| 应用级生物识别锁                        | 已完成 L1（AVD 验证）；真机待验           | 真机验收                |

## 未验 / 边界

- 真机（Android 实机）与 keystore 重启恢复：**未验**；AVD 证据不等于真机。
- 真实 AVD + 真实 v3 server 的全链路：以最终 E2E 报告与 [测试总览](/content/testing/) 为准。
- 错误码 UI 与设备禁用 / 锁定页已实现并采到真 AVD 影像；`40118` / `40115` 已重采；mobile `40119`、native `40114`、CAP 交互网络序列与 OAuth 成功回调等未采；**未采 ≠ 已通过**，见 [影像归档 · 未采集](/content/errors/evidence#gaps)。
- 低版本 APK 升级 / 旧数据迁移：已有 AVD 升级验证记录；最终 HEAD 重跑以测试章为准。

## 相关

[路线图总览](./index) ｜ [Auth 路线图](./auth) ｜ [客户端 JSSDK 路线图](./client-sdk) ｜ [签名与加密体系](/content/shared/sign) ｜ [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) ｜ [测试总览](/content/testing/) ｜ [架构待办](/content/monorepo/architecture-todo)
