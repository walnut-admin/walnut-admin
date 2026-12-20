# ADR-0056: 设备身份 SDK（`@walnut/device-identity-sdk`）

> **设计提案（Proposed）**：尚未实施、未建包；按用户 Round11 提议把设备体系独立成 SDK。详细调研、三端差异矩阵与迁移步骤见 Round11 设备身份 SDK 设计报告。**Round12 更新（2026-12-20）**：同批的 `@walnut/session-key-sdk` 已建包并实现（默认 `off` 的 v3 / pre-auth 也复用既有 RSA 握手登记 `pk1-`），但**本 ADR 的设备身份 SDK 仍未开工**；设备身份逻辑仍分散在 admin / miniapp / mobile，`pk1-` 没有独立 SDK。状态仍 `Proposed`，工作量与迁移顺序不变（另见 [Round12 验证快照](../monorepo/round12-v3-preauth-validation.md)）。

**Date:** 2026-12-20
**Status:** Proposed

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

## Related

- [签名与加密体系（唯一入口）](../shared/sign.md) §7.1 / §7.5 —— 目标 SDK 分层与设备身份域边界。
- [ADR 0055](./0055-session-p256-v3-request-signing.md) —— 会话 P-256（独立、非本项 Phase 0）。
- [ADR 0042](./0042-desktop-quick-login-fixed-port-device-key.md) —— 桌面快捷登录 Ed25519 批准钥（不同域）。
