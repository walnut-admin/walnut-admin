# ADR-0055: 每会话 P-256 请求签名（`@walnut/session-key-sdk`）与 v3 协议

> **设计提案（Proposed）**：接口、错误码、字段与阈值均为设计候选，**尚未实施**；现行生产协议仍是 v2（`X-Sign-Version: 2`）。完整威胁模型、流程图与实施 WBS 见 [签名与加密体系](../shared/sign.md) §7–§8 与 Round11 P-256 ADR 草稿。

**Date:** 2026-12-20
**Status:** Proposed

## Context

v2 的请求签名由 `sessionKey` / `aesKey` 经 HKDF 派生 `kReq`，是双方共享的 HMAC 密钥：服务端保存的材料足以离线重构签名能力。设备 RSA 是 RSA-OAEP 的设备级解密 / 包裹密钥，不是请求签名密钥；`exportKey` 是客户端独占加密根，不参与 v2 签名。

用户已确认：新增 `@walnut/session-key-sdk`，为已登录请求引入每会话 P-256（ES256）非对称签名；**按四端完整交付，不做单端生产试点**。先 ADR，再实现。

## Decision

1. **新增 `@walnut/session-key-sdk`**：只负责会话 P-256 密钥生命周期、challenge + PoP 登记、v3 请求签名与清理；不做登录 / OPAQUE / CAP / MFA、会话状态机 / refresh 单飞、HTTP 重试、响应签、设备 RSA/PoP/R2-B 或 UI。
2. **密钥与绑定**：登录后由客户端 CSPRNG 独立生成 P-256 密钥对（**不派生自 `exportKey` / `sessionKey`**；不替换设备 RSA；服务端只见公钥）；每 `sid` 一把，服务端把公钥存入会话记录（`sid ↔ kid ↔ SPKI`），试点设计不新增 DB 迁移。采用 **`sid` map 绑定**，不引入 AT/RT `cnf` claim；AT-only 不能重登记；登记用 challenge（候选 120s）+ PoP，仅 fresh-login（候选 5 分钟内）且当前无旧 key 可登记；丢钥走重新登录；`rotate` 提供候选 120s 旧钥宽限。
3. **v3 请求签名**：复用现有 `X-Timestamp` / `X-Nonce` / `X-Sign-Version` / `X-Sign` 四个头，`X-Sign-Version: 3`、`X-Sign: v3.<kid>.<签名>`；canonical = v2 的 10 字段 + `sid`（共 11 字段，候选）；时间窗、一次性 nonce、`X-Sign-Ticket` 语义与 v2 对齐。响应签继续 HMAC `kResp`（适配 v3 上下文与响应 `kid`），不做非对称响应签。字段信封、设备 RSA、ticket、CAP / Risk / RBAC 不变。
4. **接口与错误**：候选 `/auth/session-key/{challenge,register,rotate,status}` + `DELETE`；候选新错误码 40125–40129（重登 / 重签 / challenge 重试 / 服务端导向回退）。所有名字与值在实现前由 ADR/评审定稿。
5. **灰度与回滚**：`off → observe → prefer → required`，反向回滚；观察窗口候选 ≥7 天；`required` 时已登记会话不再接受 v2 请求，防降级必须由服务端版本分派 + 客户端不静默回落；保留旧 v2 直到四端全部切换完成。**四端完整交付**顺序：后端先改 → admin-web（Desktop 共用构建）先用新 SDK 跑通端到端验收 → miniapp / mobile 全部接入；中途不再按端确认，不设“单端生产试点”。
6. **范围外**：非对称响应签（另 +8–20 人日）、设备 key 绑定 / 设备身份域（`@walnut/device-identity-sdk` 独立，不是本项 Phase 0 硬依赖）、DPoP / RFC 9421 / mTLS、完整在线轮换 / 多端恢复。WBS 23–38 人日（预期约 30–32），先交付 ADR 与 SDK 边界，再按里程碑实现。

## Alternatives considered

- **继续加固 HMAC v2**：换算法 / 加盐 / 更多 HKDF 分域仍是双方共享，服务端静态材料仍可离线签；拒绝。
- **用设备 RSA 直接签请求**：设备 RSA 是 RSA-OAEP 解密 / 包裹用途，不能签名；且它是约 30 天设备级密钥，不是每会话、不能随登出 / 撤销失效；拒绝。
- **从 OPAQUE `exportKey` 派生会话密钥**：`exportKey` 在 OPAQUE 下跨登录稳定（其他登录方式每次随机），会得到长期 / 生命周期不一致的密钥，并把加密根与签名根耦合；拒绝，改为客户端独立生成每会话密钥。
- **先做单端生产试点 / 只做 Web+Desktop**：用户已明确要求不做单端试点，按四端完整交付；拒绝。
- **直接上 DPoP / RFC 9421**：标准互通 / 外部 API 的收益不成立，且需先有会话密钥底座；先做自研 v3，标准协议保留条件触发；拒绝在本项引入。
- **独立 `riskRef` / 非对称响应签**：与本项正交，另项评估 / 排期；不在本 ADR 范围。

## Consequences

- 四端 + 服务端 + 新 SDK 的完整改造（23–38 人日），需新依赖的供应链评审（miniapp / mobile 的纯 JS ECDSA）；主要风险为丢钥 / 多标签、刷新 / 撤销不一致、降级、性能与测试向量漂移。
- 收益只在 `required` 稳态、已登录请求且 v2 已认证请求被拒后完整成立：降低“服务端静态材料可伪造请求”的面；**不解决** XSS / 被控端 / 服务端被完全攻陷、RT 盗用、响应签、传输层、权限 / 风控 / 限流；不构成不可否认签名。
- 新增 `@walnut/session-key-sdk` 后，`@walnut/sign-sdk` 保持 HTTP 签名协议（请求+响应）职责，`@walnut/crypto-sdk` 增补 P-256 原语；不新建 `response-sign-sdk`，不改 `sign-sdk` 名。
- 需在实现前定稿 Q1–Q15（见 Round11 P-256 ADR 草稿）：包括接口 / 错误码、token 绑定、轮换 / 宽限、依赖与版本、指标阈值、旧 v2 退场时间等。

## Related

- [签名与加密体系（唯一入口）](../shared/sign.md) —— 现行密钥关系、目标 SDK 分层、P-256 叠加图与不变量。
- [ADR 0054](./0054-request-signing-hardening-v2-and-device-proof.md) —— v2 与设备证明方向（本文继承其边界，不回溯修改）。
- [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) —— 现有四个客户端 SDK 与会话 / 密钥边界。
