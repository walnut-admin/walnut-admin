---
docType: flow
owner: auth
---

# 流程总览

> **定位**：跨端认证与设备流程的入口：一次流程怎么走、失败分支落到哪个错误码、证据在哪。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：流程的现行事实以代码与本页为准；ADR 只解释为什么这样定。

## 读法

流程按**三套端**组织证据与行为：**Web+Desktop 共用一套**、**小程序**、**APP**。三套端共享协议与错误码，不共享 UI；入口、弹层、路由、静默策略可以不同。

本章的统一模板是「结论与范围 → 状态机 / 时序 → 分支表（条件 / 三套端行为 / 错误码 / 证据）→ 三套端差异 → 未验 / 边界」。骨架见 [文档模板](/content/start/templates)。

## 当前可读的过渡入口

本章正文正在由认证线与测试线落位；下列现行页已经覆盖对应主题，先从这里读：

| 主题                                                               | 现行入口                                                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 登录与会话全链（OPAQUE / OTP / OAuth / MFA / CAP / QR / loopback） | [登录与账号域](/content/backend/permissions/login-account)、[认证全链](/content/backend/modules/auth)   |
| 请求签名 v2 / v3、step-up ticket、响应签名                         | [签名与加密体系](/content/shared/sign)、[设备与请求安全](/content/backend/permissions/request-security) |
| 设备追踪、设备禁用 / 锁定 / 强制下线                               | [设备追踪](/content/shared/device)、[设备与请求安全](/content/backend/permissions/request-security)     |
| 失败分支落到哪个错误码                                             | [错误码总览](/content/errors/)                                                                          |
| 复跑步骤与证据                                                     | [测试总览](/content/testing/)                                                                           |

## 本章将包含

| 页面            | 回答什么                                                                        |
| --------------- | ------------------------------------------------------------------------------- |
| `auth-login`    | 登录全流程：OPAQUE / OTP / OAuth / QR / loopback / MFA / CAP / refresh / logout |
| `device-banned` | 设备被禁用 / 被锁 / 强制下线：三套端表现与恢复动作                              |
| `request-sign`  | 请求签名、step-up ticket、响应签校验的跨端流程                                  |
| 其它认证流程    | 按认证线清单逐页补齐                                                            |

每个流程页必须写清：三套端分支、失败落到的错误码、证据链接、未验边界。

## 相关

[错误码总览](/content/errors/) ｜ [测试总览](/content/testing/) ｜ [共享能力](/content/shared/) ｜ [ADR 索引](/content/adr/)
