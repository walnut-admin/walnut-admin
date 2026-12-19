# 共享能力总览

> 这里的「共享」指**前端到后端一条链路**的功能，不是单纯的前端或后端模块。
> 每篇按「流程、表与缓存、接口、失败模式」说明跨端契约；实现细节以代码为准。

## 页面索引

| 页面                                                  | 主题                                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [介绍](./introduction.md)                             | 共享能力的范围与阅读方式                                                                  |
| [设备追踪](./device.md)                               | 设备指纹、设备 ID 与设备状态                                                              |
| [Cap.js 简易人机验证](./capjs.md)                     | Cap token 的签发、校验与 Guard 接入                                                       |
| [接口签名安全防护](./sign.md)                         | 请求签名、时间戳 / nonce 与防重放                                                         |
| [请求签名 SDK](./sign-sdk.md)                         | 前端 `@walnut/sign-sdk`：多端签名、构建产物与接入                                         |
| [四端签名与加密覆盖矩阵](./sign-four-end-coverage.md) | Web / Desktop 的 RSA 链与 miniapp / mobile 的 native `signKey` 链：逐项覆盖、等价性与缺口 |
| [OPAQUE 认证](./opaque.md)                            | OPAQUE 口令认证流程与跨端实现                                                             |

## 内部规范（非用户文档）

- [Shared 文档编写规范](./WRITING_GUIDE.md) —— **内部规范，非用户文档**。只约束本目录技术文档的
  章节结构与写法，不是产品功能说明。

## 相关

- [内容总览](/content) ｜ [后端：Guard 链与安全](/content/backend/modules/security) ｜ [权限与安全](/content/backend/permissions/) ｜ [ADR 索引](/content/adr/)
