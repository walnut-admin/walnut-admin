# ADR-0056: 设备身份 SDK（`@walnut/device-identity-sdk`）

> **状态：Accepted（已实施）**。按用户 Round11 提议把设备体系独立成 SDK。**Round12 收尾完成三端收编**：admin / desktop、miniapp、mobile 已切换到 `@walnut/device-identity-sdk`，旧 PoP / v1 解包 / RSA 生命周期副本已删除或收缩为平台 adapter；核心包 **80 tests**。实现事实与偏差见下方 `Implementation Progress`；现行边界与协议看 [签名与加密体系](../shared/sign.md)。
> **现行事实入口**：三端接线现状、测试读数与未验边界以 [签名与加密体系](../shared/sign.md)、[V3 / pre-auth 验证快照](../reports/round12-v3-validation.md) 与代码为准；本 ADR 的 `Status` 只表示决策生效。
> **后续注记（2026-12-21）**：请求签 / 响应签均已 v3-only；`aesKey` 现在只服务响应签的 `kResp`（HKDF salt）与 `kRespDevice`，不再服务 v2 请求签；设备身份 / RSA / PoP 的边界不变。
> **2026-12-22 审计复核**：v3-only 已随 v0.4.0 发布；本文 Implementation Progress 的「未发布」与「Round12 时点」读数不再代表现行，现行接线与未验边界以 [签名与加密体系](../shared/sign.md) 为准。

**Date:** 2026-12-20
**Status:** Accepted

## Context

设备体系原本就是一套独立的“设备身份域”：Device ID 客户端生命周期、设备 RSA（约 30 天、客户端生成 / 公钥 PoP 登记）、R2-B 旧钥 proof / reset / rotate、`aesKey` 解包与设备私钥材料。它目前在 admin、miniapp、mobile 各有一份 PoP / R2-B / `aesKey` 状态机（约 2.5k 行生产代码 + 3k 行专门单测），并已出现校验、TTL/kid、HKDF 缺省值、单飞归属等漂移；Round11 的 R2-B native reset 又会改同一批代码。

它不是 `@walnut/session-key-sdk`：设备 RSA 是 RSA-OAEP 解密 / 包裹、设备级 30 天、非签名；会话 P-256 是 ES256 签名、每登录一把、可随登出 / 撤销失效。两者不能共 key / 生命周期 / 恢复，也不互为 Phase 0 依赖。

## Decision

1. **新增 `@walnut/device-identity-sdk`**（建议目录 `packages/platform-any/sdk/device`，包名 `@walnut/device-identity-sdk`；子路径 `/id`、`/key`、`/pop`、`/handshake`，不使用 `/pow`）。
2. **拥有**：Device ID 客户端 ensure / 注册 / reset 能力；设备 RSA 生成 / 安全存储 / 加载 / 清理；PoP（challenge → initial）、旧钥 proof、R2-B reset / rotate；`aesKey` 解包与设备签名材料 provider；设备私钥的受控能力（字段解密只给句柄）。
3. **不拥有**：服务端设备签发 / Device Guard、设备管理（ban / lock / list / 强制下线）UI 与服务端状态、登录 / 会话 / refresh / step-up、请求 / 响应签、字段信封策略、CAP / Risk、UI 文案；桌面快捷登录 Ed25519 批准钥（ADR 0042）是另一域。bootstrap 40667 / 40605 的触发、重试与跳转仍留 app / request。
4. **依赖**：只依赖 `@walnut/crypto-sdk` 原语 + `@walnut/contract`；不 import `@walnut/sign-sdk`；存储 / 传输 / 设备 ID 存取通过 app adapter 端口注入；`auth-sdk` / 组合根通过端口编排（不是互相 import）。
5. **迁移**：先等 R2-B native reset 收口并冻结语义；再把纯函数 / 状态机抽入 SDK、收编 admin / miniapp / mobile、**删除旧副本**（只搬家不改旧实现则收益为负）。前置：`isValidDeviceId` / 前缀等共享判据上提 `@walnut/contract`；`crypto-sdk` 的 v1 解包补设备 RSA 句柄入口，便于删 native 副本。全量（包核心 + 三端切换 + 四端回归 + 删旧）粗估 **8–12 人日**，只做包核心 / 1–2 端不算完整交付。
6. **不改 wire / 服务端协议**；独立设备 key 绑定（把设备 RSA kid / 公钥指纹进 session / Token）仍不在本项，继续 P2 暂缓。

## Alternatives considered

- **继续散在各端 adapter / auth 组合根**：保留现有 3 份实现与漂移，不解决重复；拒绝作为长期方案。
- **并入 `@walnut/auth-sdk`**：auth-sdk 是会话编排状态机，不含密码学 / 存储原语；设备身份的生命周期与端口会把它扩大为混合包；拒绝。
- **与 `@walnut/session-key-sdk` 合并**：算法、生命周期、服务端状态、恢复路径不同；合并会引导共享 key / 生命周期，违背“一把钥匙一个用途”；拒绝。
- **只抽设备 RSA 密钥原语（`device-key-sdk`）**：无法统一 Device ID / PoP / R2-B / 握手状态机，重复仍在；拒绝，采用 `device-identity-sdk` 的范围。
- **先只做新包不切换旧端**：留下并行重复、负收益；拒绝。

## Consequences

- 统一设备状态机、PoP / R2-B / 存储适配边界，减少四端漂移；不新增安全性质、不改 wire / server 校验、不防 XSS / root / 被控客户端，也不提升性能。
- 三端切换和删旧是 8–12 人日的主要成本；与 R2-B native reset 有顺序依赖，不能同时改同一批 native 文件。
- 需要新的端口 / adapter 设计与回归；`device-identity-sdk` 与 `session-key-sdk` 共享 `crypto-sdk` 原语与平台适配模式，但**不 import `@walnut/storage-sdk`**（存储由 app adapter 端口注入；Round11 review P2-3 已统一口径），各自独立生命周期。

## Implementation Progress

**2026-12-20 收尾（已提交本分支；未发布）**：三端核心收编 + 删旧完成；单测 / 类型 / lint / 构建通过（详见 `verification-artifacts/2026-12-21-round12/reports/device-identity-sdk-integration-report.md`，gitignored）。

- **三端切换**：admin / desktop 经 `device-identity.ts` + `device-pop-adapter.ts`；miniapp 经 `device-rsa.ts`（wx adapter）+ `sign-handshake.ts`；mobile 经 `device-rsa.ts`（Keystore adapter）+ `mobile-crypto-session.ts`。Device ID / 设备 RSA / PoP / R2-B / `aesKey` 解包统一经 SDK，不再有并行设备状态机。
- **删旧**：admin `sign-initial-pop.ts`、`sign-aes-key-recovery.ts`；miniapp `v1-envelope.ts`；mobile `v1-response.ts`。保留的是 adapter / app 编排壳（pre-auth 登记、恢复闸门、错误映射）。
- **前置上提**：`@walnut/contract` 新增 `device.ts`（`d1_` + 32hex 判据唯一真源）；`@walnut/crypto-sdk` 增 `RsaProvider` 句柄版 v1 入口（`decryptResponseFieldWithProvider` / `encryptRequestFieldWithProvider`）；`@walnut/device-identity-sdk` 依赖 `@walnut/contract` 并委托其判据。
- **实现偏差 / 新增选项**：`ensureRegistered`、`useCurrentKeyAsPreviousProof`、`keepSigningMaterial`、`forgetCachedKey`、`DeviceV1AesGcmPort` 等（为保留旧时序与 onHide 内存语义）；核心包 **80 tests**。
- **仍未做**：设备 key 绑定（每请求设备私钥签名 / 公钥指纹进会话）、设备证明（Play Integrity / App Attest / DeviceCheck）、mobile 真 Keystore RSA / kid 轮换；`apps/server` 仍保留一份 `d1_` 判据副本（建议后续 re-export contract）；真 DevTools / AVD smoke 与最终 E2E 由 Round12 收尾验证记录，见验证快照。

## Related

- [签名与加密体系（唯一入口）](../shared/sign.md) —— 现行协议、密钥边界与 SDK 分层。
- [ADR 0055](./0055-session-p256-v3-request-signing.md) —— 会话 P-256（独立、非本项 Phase 0）。
- [ADR 0042](./0042-desktop-quick-login-fixed-port-device-key.md) —— 桌面快捷登录 Ed25519 批准钥（不同域）。
