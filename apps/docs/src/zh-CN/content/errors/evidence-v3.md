---
docType: error-code
owner: auth
---

# v3-only 错误码证据：自愈网络序列与真实验签失败

> **定位**：v3-only 签名体系下 v3 错误码的证据展开页——真实网络序列（`v3-*.json`）、`40099` 真实验签失败图、`40125` 修复前对照与 `40127` / `40128` 真实落点；是 [错误码影像归档](/content/errors/evidence#web-v3) 的展开页。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：`X-Sign-Version` 只接受 `3`（`sk1-` 会话 / `pk1-` v3-pre），缺失 / `2` / 未知值 → `40112`；`40129` 仅保留枚举、不产生。本页只放证据与采集边界，逐码行为以 [90 码 × 三套端矩阵](/content/errors/matrix) 为准；**未采集 ≠ 已通过**，其余缺口见 [未采集清单](/content/errors/evidence#gaps) 与 [四端证据缺口](/content/errors/evidence-native)。
> **采集时点**：`round14-v3-web`；捕获 JSON 的 `commit` 为 `452f51b5a`，媒体索引 `ee441cac1`（`generatedAt 2026-12-21T03:25:01Z`），审计时点 HEAD `eaf043240`（文档落盘时 HEAD `32112f3e7`）。索引只核对文件存在与引用，未在审计时点 HEAD 重算 hash 或重采。

## 怎么读

- **`source: real-tampered`**：真实 v3 签名响应在浏览器侧被测试代理改 body / 去 `X-Response-Sign` 头，客户端真实验签得到 `40099 stage=response-signature`；不是 canonical 注入。
- **`source: real` 截图**：受控服务端状态（撤销 `sessionKeys`、改 challengeId、清 `sessionKeys` / `pk1`）触发的真实 `40127` / `40128` / `40125` 自愈或终态。
- **网络 JSON**：只记请求头子集（`X-Sign-Version` / `X-Sign` / `X-Nonce` / `X-Timestamp`）与响应 `code` / `msg` / `meta.reason` / `X-Response-Sign`；不记 token / cookie / 完整 deviceId。`probe-v3-errors.json` 的 `CAPJS_TOKEN` 是伪造签名 cookie（无真实凭据）。
- **静默码**：`40101` / `40112` / `40113` / `40120` / `40125` / `40126` 没有可见 UI 截图，以网络序列 / probe 为证；不伪造弹层。

## 截图证据

| 码 / 场景                      | 触发与行为                                                                                                                                                                       | 影像                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `40099` 响应体被改             | 真实 `/system/user/lock/read` v3 响应被改 body（保留原 `X-Response-Sign`）→ 验签失败 → `40099 stage=response-signature` → toast「响应完整性校验失败，请重试」；`real-tampered`。 | ![40099 响应体被改](/media/round13/web-desktop/errors/40099-response-signature-tampered.png)        |
| `40099` 响应签缺失             | 同一真实响应去掉 `X-Response-Sign` 头 → 白名单强制层 missing → 同一 toast；`real-tampered`。                                                                                     | ![40099 响应签缺失](/media/round13/web-desktop/errors/40099-response-signature-missing.png)         |
| `40125` 修复前对照             | `no_session_key` → 未 reconcile → 重放仍 `40125` → toast「当前会话需要启用新的请求签名密钥，请重试或重新登录」；`real`。                                                         | ![40125 修复前](/media/round13/web-desktop/errors/40125-no-session-key-not-healed.png)              |
| `40127` 真实终态               | `sessionKeys.state=revoked` → 真实 `40127 key_state_revoked` → 清态 → `/auth` login-notice「会话已结束 / 会话签名密钥已失效，请重新登录。」；`real`。                            | ![40127 真实终态](/media/round13/web-desktop/errors/40127-key-state-revoked-real.png)               |
| `40128` 真实 challenge_invalid | 40125 heal 的 register `challengeId` 改成不存在的 `sc_0…0` → 真实 `40128 challenge_invalid` → toast「签名登记校验失败，请重新获取挑战后重试」；`real`。                          | ![40128 真实 challenge_invalid](/media/round13/web-desktop/errors/40128-challenge-invalid-real.png) |
| 自愈后 `/system/user`          | 真实 `40126` / `40113` → 重签重放 `20000` → 页面正常、无弹窗 / 无登出；`real`。                                                                                                  | ![40126 / 40113 自愈后](/media/round13/web-desktop/flows/login-v3/04-healed-system-user.png)        |
| v3-pre `40125` 自愈后登录      | 删设备 `pk1` → 登录请求 `40125 preauth_key_required` → 重新登记 pk1 → 重签后登录成功（TOTP → 首页）；`real`。                                                                    | ![v3-pre 40125 自愈后](/media/round13/web-desktop/flows/login-v3/05-preauth-key-heal.png)           |

> `40125` 自愈后图（`06-40125-self-healed.png`）与 v3 登录 / MFA / 首页三图、`40128` 真图见 [登录认证全流程 · 后续⑧](/content/flows/auth-login#web-v3-flows)；`40128` 的注入 toast 与 `40099` 默认 stage 的注入 toast 见 [Web toast 证据](/content/errors/evidence-web-toasts)。

## 网络证据（`web-desktop/captures/`）

| 文件                                                                                               | 覆盖的真实序列                                                                                                                                  | 关键读数                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`v3-heal-network.json`](/media/round13/web-desktop/captures/v3-heal-network.json)                 | `40126` 改 `X-Sign` → `signature_invalid` → 重签 20000；`40113` 越窗 → 重签 20000；`40125` `no_session_key` → reconcile → 重新登记 → 重放 20000 | 重试 nonce 变化；自愈后无 toast / 无登出（截图 `04`）                                                                                                        |
| [`v3-preauth-heal-network.json`](/media/round13/web-desktop/captures/v3-preauth-heal-network.json) | 删设备 `pk1` → 登录先 `40125 preauth_key_required` → `/security/sign/initial` 20000 → 新 `pk1` 重签 → 登录成功 → 首页                           | 自愈后继续登录（截图 `05`）                                                                                                                                  |
| [`v3-failure-network.json`](/media/round13/web-desktop/captures/v3-failure-network.json)           | `40099` 改 body / 去响应签头 → toast；`40127` `state=revoked` → `/auth` login-notice；`40128` 独立用例                                          | 两条 `40099` 的 `text` 均为「响应完整性校验失败，请重试」；`40127` banner 命中                                                                               |
| [`v3-40128-network.json`](/media/round13/web-desktop/captures/v3-40128-network.json)               | 删 `sessionKeys` → `40125`；heal 发起的 register `challengeId` 被改成 `sc_0…0` → 真实 `40128 challenge_invalid` → toast                         | `40128` 出现 2 次；toast 文案与 resolver 一致                                                                                                                |
| [`v3-login-network.json`](/media/round13/web-desktop/captures/v3-login-network.json)               | v3-only 登录页 → `/mfa-verified`（`pk1-`）→ TOTP → 首页（`sk1-`）逐请求头                                                                       | `apiRequests` 44、`signedV3` 17（pre 12 + session 5）、`nonV3SignVersions` 0、`v2Envelopes` 0、`unexpectedNon20000` 空                                       |
| [`v3-probe-errors.json`](/media/round13/web-desktop/captures/v3-probe-errors.json)                 | 真实 backend + 真实 v3 / v3-pre 签名的 API 探针                                                                                                 | `totals.scenarios` 35、`matched` 35；覆盖 `40112` / `40113` / `40125` / `40126` / `40127` / `40128` / `40101` / `40120` / `40111` / `42900` / `40129` 不产生 |

**probe 覆盖范围（摘要）**：`40112` 的缺版本头 / `2` / `4` / preauth 下 `X-Sign-Version: 2`；`40126` 的 `envelope_invalid`、`signature_invalid`、`unknown_kid`、`nonce_invalid`、`timestamp_invalid`、`nonce_replay`、`preauth_*` 系列；`40127` 的 `key_state_revoked` 与 `already_registered`；`40128` 的 `challenge_invalid`、`pop_invalid`；`40113` 越窗；`40125` 两个 reason；`40101` → refresh → 20000；`40120` → refresh → 20000；`40111` 伪造 CAP cookie → 换真 CAP 重放 20000；`42900` 同 IP 第 5 次 `device/initial`。**probe 是 API 级匹配，不等于 UI 级通过**；`40101` / `40120` 的浏览器 UI 行为仍未采。

## 边界与不能证明的事

- **`40125` 旧图不是当前失败面**：`40125-no-session-key-not-healed.png` 保留作 F-V3-1 修复前对照；修复 `ee441cac1` 后 `no_session_key` 走 reconcile → 重新登记 → 重放 20000，不再出现该 toast。同一自愈路径的修复后图为 `flows/login-v3/06-40125-self-healed.png`（见 [登录认证全流程](/content/flows/auth-login#web-v3-flows)）。
- **`40129` 是 reserved**：contract 保留枚举与异常类，server 无 emit 路径；`X-Sign-Version: 2` 实测回 `40112`。统计口径为 `90 = 1 success + 78 production + 10 drill-only + 1 reserved`；`production` 79 含 `20000` 成功，`40129` 不参与。
- **未采项**：`40011` / `40012` 换钥重签；`40101` / `40120` 浏览器 UI 路径（只有 probe 网络证据）；native 的 v3-only 真端回归（miniapp / mobile）。见 [未采集清单](/content/errors/evidence#gaps) 与 [四端证据缺口](/content/errors/evidence-native)。
- **来源与采集**：`round14-media-v3.spec.ts`（真实 UI 与 v3 网络）与 `apps/e2e/scripts/round14-v3/probe-v3-errors.ts`（API 探针）；原始记录为 `capture-log-web-v3-*.json`、`probe-v3-errors.json`。脱敏规则同 [影像归档 · 脱敏与校验](/content/errors/evidence#脱敏与校验)。

## 相关

[错误码影像归档](/content/errors/evidence) ｜ [Web toast 证据](/content/errors/evidence-web-toasts) ｜ [四端证据缺口](/content/errors/evidence-native) ｜ [90 码 × 三套端矩阵](/content/errors/matrix) ｜ [登录认证全流程](/content/flows/auth-login#web-v3-flows) ｜ [签名与加密体系](/content/shared/sign) ｜ [测试总览](/content/testing/)
