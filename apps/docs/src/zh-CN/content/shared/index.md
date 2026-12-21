---
docType: guide
owner: shared
---

# 共享能力总览

> 这里的「共享」指**前端到后端一条链路**的功能，不是单纯的前端或后端模块。
> 每篇按「流程、表与缓存、接口、失败模式」说明跨端契约；实现细节以代码为准。

## 页面索引

| 页面                                         | 主题                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [介绍](./introduction.md)                    | 共享能力的范围与阅读方式                                                                            |
| [设备追踪](./device.md)                      | 设备指纹、设备 ID 与设备状态                                                                        |
| [Cap.js 简易人机验证](./capjs.md)            | Cap token 的签发、校验与 Guard 接入                                                                 |
| [签名与加密体系](./sign.md)                  | 密钥根、v3 / v3-pre 请求签、v3 响应签、MFA-pending、40125–40129、step-up ticket、字段信封、SDK 现状 |
| [SDK 与业务包消费矩阵](./sdk-consumption.md) | 三套端分别真正消费了哪些包；storage 三种有效深度；不接的包与豁免；分层 / 纯度 / knip 口径           |
| [OPAQUE 认证](./opaque.md)                   | OPAQUE 口令认证流程与跨端实现                                                                       |

## 相关

- [内容总览](/content) ｜ [后端：Guard 链与安全](/content/backend/modules/security) ｜ [权限与安全](/content/backend/permissions/) ｜ [ADR 索引](/content/adr/) ｜ [文档怎么更新](/content/start/contributing)
