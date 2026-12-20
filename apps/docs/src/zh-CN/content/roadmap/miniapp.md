---
docType: roadmap
owner: lead
---

# 小程序（miniapp）路线图

> **定位**：`apps/miniapp` 的当前阶段、下一步与暂缓项；实施细节在 `apps/miniapp/README.md`、`MIGRATION-DECISIONS.md` 与源码。
> **读者**：lead、小程序维护者、评审。
> **权威边界**：现行协议看 [签名与加密体系](/content/shared/sign)；错误码表现看 [错误码总览](/content/errors/)；测试现状看 [测试总览](/content/testing/)。

## 现在在哪

**登录与安全主路径已完成**：统一 OPAQUE（`opaque-v1`）、OTP、标准 CAP（WXWebAssembly / `cap-wx`）、设备 RSA + PoP + `/aes-key` + 浏览器式签名、每会话 P-256 v3（`SIGN_V3_MODE` 默认 `off`）。设备身份已切 `@walnut/device-identity-sdk`，旧 PoP / v1 解包副本已删或收缩为平台 adapter。

| 面         | 当前状态                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 框架       | weapp-vite 7 + wevu + Vue 3 SFC + Wot UI 2.3.2；主包体积受 2 MB 门禁约束                                                                                                                         |
| 登录       | 统一 OPAQUE / OTP / 扫码确认（中立票 + 同域矩阵）；CAP 走 `cap-wx`（WXWebAssembly）；微信外部登录已取消，只保留基础 openid 能力                                                                  |
| 设备与签名 | 设备 RSA（pure JS + storage-sdk 加密封存）+ PoP + R2-B reset / rotate + `/aes-key`；请求签名 v2（默认）/ v3（`SIGN_V3_MODE` 默认 `off`）                                                         |
| 会话       | `@walnut/auth-sdk` + `@walnut/session-key-sdk`；refresh 单飞、step-up、会话终态                                                                                                                  |
| 请求层     | `@walnut/request`（`createBusinessRuntime` + axios 胶水）；响应码策略与重放预算统一                                                                                                              |
| 存储       | `@walnut/storage-sdk` 完整直接消费：记录 v2 + AAD + keyring + rotation + `.bak` 恢复                                                                                                             |
| 错误码表现 | 已接 `@walnut/error-presentation` adapter：device-blocked / device-locked 独立页、40102 原因、40114/40115 落点、40119 step-up；真 DevTools 设备页 / 登录 / `40102 userKickOther` banner 影像已采 |

## 下一步

| 优先级 | 项                                                                                                                                            | 依赖                         | 验收                                                                                           |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------- |
| 已完成 | **错误码 UI 接线**：`onForbidden` → device-blocked / device-locked 页；40102 + `revokeReason` 原因；40114/40115 统一落点；40119 step-up       | `@walnut/error-presentation` | 单测 + 真 DevTools 设备页 / 登录影像；不形成登录循环；设备号脱敏；`40102 userKickOther` 已复采 |
| 已完成 | **错误码 / 流程证据**：登录主链、设备禁用 / 锁定、关键交互、`40118` / `40115` / `40119` 重采；影像归档见 [影像归档](/content/errors/evidence) | B3                           | [影像归档](/content/errors/evidence) + 未采集清单；无 UI 码给 console / 网络 / 路由证据        |
| P1     | **真实 DevTools / 真后端 v3 E2E**：`ensure` → v3 请求 → 40125–29 → refresh → 登出；R2-B 恢复                                                  | 最终 E2E 窗口                | 证据落 `verification-artifacts/`，写 as-of 与未验边界                                          |
| 已完成 | **测试基建（D2）**：`test:runtime` 进 PR CI（`miniapp-runtime` job）；runtime harness 抽离并共享一次构建；`test:weapp` strict 门禁            | D 线                         | 见 [测试总览](/content/testing/)                                                               |
| P1     | **真机验收**：iOS / Android 真微信、低版本基础库、冷启动 / 恢复                                                                               | 真机                         | 逐项清单 + 证据；DevTools 不等于真机                                                           |
| P2     | v3 / pre-auth 灰度（按开关 `off → observe → prefer → required`）                                                                              | 真机 E2E、开关评审           | 见 [签名与加密体系](/content/shared/sign)                                                      |

## 暂缓与触发条件

| 项                                                     | 处置                                             | 触发条件                   |
| ------------------------------------------------------ | ------------------------------------------------ | -------------------------- |
| 微信开放平台「网站应用」、Web 微信 OAuth、微信扫码登录 | 取消（只保留基础 openid）                        | 业务明确要求且合规可行     |
| 小程序原生安全存储 / 更强抗提取                        | 暂不做（pure JS 私钥是 best-effort，加密封存槽） | 安全评审要求四端同等抗提取 |
| 小程序字段加密 v1                                      | 未接；字段信封只在 Web / Desktop 真实消费        | 出现明确需求               |
| 独立微信录制能力                                       | 另起评估（现有工具链无法导出录屏，不用截图假冒） | 需要视频证据时             |
| 应用商店 / 发布                                        | 不做线上发布                                     | 运营决策                   |

## 未验 / 边界

- 真机（iOS / Android 实机）与低版本基础库兼容性：**未验**。
- 真实 DevTools + 真实 v3 server 的全链路：以最终 E2E 报告与 [测试总览](/content/testing/) 为准；单测与 headless runtime 不替代真 DevTools。
- 错误码 UI 与设备禁用 / 锁定页已实现并采到真 DevTools 影像；`40102 userKickOther` banner、`40118` / `40115` / `40119` 已复采；native `40114`、`40102` 其它原因、CAP 交互网络序列等未采；**未采 ≠ 已通过**，见 [影像归档 · 未采集](/content/errors/evidence#gaps)。
- 老版本 APK / 旧包的兼容策略：当前为开发阶段，不做 legacy 兼容层；以现行协议为准。

## 相关

[路线图总览](./index) ｜ [Auth 路线图](./auth) ｜ [客户端 JSSDK 路线图](./client-sdk) ｜ [签名与加密体系](/content/shared/sign) ｜ [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) ｜ [测试总览](/content/testing/) ｜ [架构待办](/content/monorepo/architecture-todo)
