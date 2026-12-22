---
docType: error-code
owner: auth
---

# 错误码 × 三套端行为矩阵

> **定位**：90 个 contract 码在 Web+Desktop / miniapp / mobile 上的**默认**用户侧表现（由 `@walnut/error-presentation` resolver 现算，不手抄）。
> **更新方式**：改表后重跑 `node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/generate-error-matrix.ts` 重新生成本页。
> **变体**（`meta` / `stage`）见本页末尾；证据影像见 [错误码影像归档](/content/errors/evidence)；策略分层见 [错误码总览](/content/errors/)。

## 读法

- **UI 形态**：`toast` / `inline`（页内）/ `modal`（弹层）/ `page`（路由或独立页）/ `none`（静默，仅逻辑）/ `console`（仅日志）。Web+Desktop 共用 `web` surface。
- **默认 context** = 普通响应（无 `meta` / `stage`）：`40102` 默认落登录页；`40119` 默认 silent（**带 `challengeId` 才弹 VerifyAuth / 进 step-up 页**，见变体）；`40117` 默认 silent（`stage=cap-refresh-failed` 时 Web 重弹 CAP）。
- **`locked` 列**：语义锁定码（端 override 不可改页面/标签/语义动作）；**证据**列 `drill-only` = 无生产 throw，只能 ErrorMap 演练，**不伪造 UI**。

## 汇总（`validateErrorPresentation().stats` 实测）

| 维度                            | 读数                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| 总码 / BASE                     | 90 / 90（含 20000 SUCCESS）                                                              |
| evidence                        | production 79（含 `20000` 成功）· drill-only 10 · reserved 1（`40129`）                  |
| 语义锁定（10）                  | `40100`、`40109`、`40121`、`40122`、`40123`、`40124`、`40127`、`40606`、`40607`、`40666` |
| 三端 override                   | 109 条                                                                                   |
| Web ui 分布                     | none 12 · toast 41 · inline 15 · page 20 · modal 1 · console 1                           |
| native（miniapp=mobile）ui 分布 | none 14 · inline 66 · page 9 · console 1                                                 |

> `40116`（CAP 弹窗）在 Web 是 modal、native 是 silent（自动求解）；`40119` 默认 silent，带 `challengeId` 时 Web=modal / native=page；`40117` 默认 silent，Web `cap-refresh-failed` 变体=modal。
>
> **口径**：`90 = 1 success + 78 production + 10 drill-only + 1 reserved`。`40129` 行内为 `reserved`，不计入 `production`；`error-matrix.json` artifact 若仍把 `40129` 记作 `production`（合计 80），以 resolver `stats.evidence` 与本表行内为准。

## 全量矩阵（90 码）

<!-- doc-norm: history-ok reason="resolver fallback 文案含「本次登录」，非历史叙述" -->

| 码      | 语义（resolver fallback）                                              | 分组                | Web+Desktop                                | miniapp                           | mobile                            | 证据                    | 锁定 |
| ------- | ---------------------------------------------------------------------- | ------------------- | ------------------------------------------ | --------------------------------- | --------------------------------- | ----------------------- | ---- |
| `20000` | 成功                                                                   | success             | 静默                                       | 静默                              | 静默                              | production              |      |
| `40000` | 请求参数错误                                                           | request-invalid     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40001` | 数据已存在                                                             | request-invalid     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40002` | 无效的资源 ID                                                          | request-invalid     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40003` | 配置已被他人修改，请刷新后重试                                         | request-invalid     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40011` | 请求数据解密失败，请重试                                               | crypto              | 静默                                       | 静默                              | 静默                              | production              |      |
| `40012` | 加密公钥已更新，请重试                                                 | crypto              | 静默                                       | 静默                              | 静默                              | production              |      |
| `40050` | 登录二维码无效或已失效，请刷新后重试                                   | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40051` | 登录二维码已过期，请刷新后重试                                         | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40052` | 登录请求状态已变化，请重新发起                                         | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40053` | 该登录二维码已被其他设备扫描，请取消后重新发起                         | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40054` | 扫码的账号或设备与当前会话不一致，请重新扫码                           | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40055` | 登录兑换凭据无效或已使用，请重新扫码                                   | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40056` | 兑换设备与发起登录的设备不一致，请在发起登录的设备上完成               | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40057` | 登录请求过于频繁或尝试次数过多，请稍后重试                             | login-intent-qr     | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40060` | 登录请求无效或已失效，请重新发起                                       | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40061` | 登录请求已过期，请重新发起                                             | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40062` | 登录请求状态已变化，请重新发起                                         | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40063` | 该登录请求已被其他桌面端绑定，请换一台设备或在原设备完成               | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40064` | 设备签名无效或已过期，请重新确认                                       | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40065` | 设备密钥无效或已吊销，请重新注册设备密钥                               | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40066` | 该设备已有生效中的密钥，请走轮换流程                                   | login-intent-device | 页内 inline                                | 页内 inline                       | 页内 inline                       | production              |      |
| `40099` | 通用请求参数错误                                                       | request-invalid     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40100` | 未认证，请重新登录后重试                                               | auth-session        | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） | 是   |
| `40101` | 访问令牌已过期                                                         | auth-refresh        | 静默                                       | 静默                              | 静默                              | production              |      |
| `40102` | 会话已结束，请重新登录。                                               | auth-session        | `/auth（登录页 banner）` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | production              |      |
| `40103` | 用户名或密码错误                                                       | auth-credential     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40104` | 账号被禁止登录                                                         | auth-credential     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40105` | 无访问权限，请联系管理员或切换角色后重试                               | forbidden           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40106` | 无角色权限，请联系管理员或切换角色后重试                               | forbidden           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40107` | 第三方认证失败，请重试或更换登录方式                                   | auth-credential     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40108` | 系统已禁止注册                                                         | auth-credential     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40109` | 已结束本设备旧会话，请重新登录。                                       | auth-session        | `/auth（登录页 banner）` · 回登录页        | `登录页 banner` · 回登录页        | `登录页 banner` · 回登录页        | production              | 是   |
| `40110` | 登出失败，请稍后重试                                                   | auth-credential     | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `40111` | 人机验证失败，请刷新页面后重试。                                       | captcha             | `/not-allowed?type=capjsTokenInvalid`      | 静默                              | 静默                              | production              |      |
| `40112` | 请求签名校验失败，请重试                                               | auth-signature      | 静默                                       | 静默                              | 静默                              | production              |      |
| `40113` | 请求签名已过期，请重试                                                 | auth-signature      | 静默                                       | 静默                              | 静默                              | production              |      |
| `40114` | 请完成多因素验证后继续。                                               | mfa                 | `/mfa-required` · MFA 落点                 | 页内 inline · MFA 落点            | 页内 inline · MFA 落点            | production              |      |
| `40115` | 多因素验证未通过，请重试。                                             | mfa                 | `/mfa-verified`                            | 页内 inline                       | 页内 inline                       | production              |      |
| `40116` | 请完成人机验证后继续。                                                 | captcha             | CAP 交互弹窗（cap-widget）                 | 静默                              | 静默                              | production              |      |
| `40117` | 验证码已过期，正在刷新后重试。                                         | captcha             | 静默                                       | 静默                              | 静默                              | production              |      |
| `40118` | 账号已被锁定，请先解锁账号后再继续操作。                               | account-lock        | `/lock（AccountLockBanner）`               | `pages/account-locked`            | `/account-locked`                 | production              |      |
| `40119` | 该操作需要二次验证，请完成验证后继续。                                 | step-up             | 静默 · sign-recovery                       | 静默 · sign-recovery              | 静默 · sign-recovery              | production              |      |
| `40120` | 登录状态已变更，请刷新后重试                                           | auth-refresh        | 静默                                       | 静默                              | 静默                              | production              |      |
| `40121` | 登录端与会话不匹配，请使用正确的客户端重新登录。                       | auth-session        | `/auth（登录页 banner）` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | production              | 是   |
| `40122` | 当前登录入口不支持该客户端类型，请使用对应客户端。                     | capability          | toast                                      | 页内 inline                       | 页内 inline                       | production              | 是   |
| `40123` | 会话已达到最长有效期，请重新登录。                                     | auth-session        | `/auth（登录页 banner）` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | production              | 是   |
| `40124` | 检测到旧令牌重放，本会话已失效，请重新登录。                           | auth-session        | `/auth（登录页 banner）` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | production              | 是   |
| `40125` | 当前会话需要启用新的请求签名密钥，请重试或重新登录                     | auth-signature      | 静默                                       | 静默                              | 静默                              | production              |      |
| `40126` | 请求签名校验失败，请重新签名后重试                                     | auth-signature      | 静默                                       | 静默                              | 静默                              | production              |      |
| `40127` | 会话签名密钥已失效，请重新登录。                                       | auth-session        | `/auth（登录页 banner）` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | production              | 是   |
| `40128` | 签名登记校验失败，请重新获取挑战后重试                                 | auth-signature      | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40129` | 当前服务端暂不支持该请求签名版本，请切换后重试                         | auth-signature      | 静默                                       | 静默                              | 静默                              | reserved                |      |
| `40131` | 微信登录凭证无效或已过期，请重新登录                                   | auth-wechat         | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40132` | 微信拒绝了本次登录，请稍后重试或联系客服                               | auth-wechat         | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40133` | 微信或手机号绑定冲突，请按提示换绑或联系客服                           | auth-wechat         | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40134` | 需要先完成手机号验证                                                   | auth-wechat         | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40135` | 登录票据已失效，请重新发起微信登录                                     | auth-wechat         | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40136` | 该手机号已用于管理端账号，请使用管理端或联系管理员                     | auth-wechat         | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40137` | 该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。       | auth-credential     | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40300` | 禁止访问                                                               | forbidden           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40400` | 资源未找到                                                             | not-found           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40401` | 数据未找到                                                             | not-found           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40402` | 请求的页面不存在                                                       | not-found           | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `40600` | 当前请求不可接受，请稍后重试。                                         | forbidden           | `/not-allowed?type=notAllowed`             | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `40601` | 当前操作系统不受支持，请更换设备后重试。                               | forbidden           | `/not-allowed?type=os`                     | 页内 inline                       | 页内 inline                       | production              |      |
| `40602` | 当前浏览器不受支持，请更换浏览器后重试。                               | forbidden           | `/not-allowed?type=browser`                | 页内 inline                       | 页内 inline                       | production              |      |
| `40603` | 当前网络地址已被拒绝访问。                                             | forbidden           | `/not-allowed?type=ip`                     | 页内 inline                       | 页内 inline                       | production              |      |
| `40604` | 当前客户端标识不受支持，请使用受支持的客户端。                         | forbidden           | `/not-allowed?type=userAgent`              | 页内 inline                       | 页内 inline                       | production              |      |
| `40605` | 当前设备不受支持，请重新初始化设备后重试。                             | device              | `/not-allowed?type=device`                 | 页内 inline                       | 页内 inline                       | production              |      |
| `40606` | 此设备已被管理员锁定，解锁后可重新检测并继续使用。                     | device              | `/device-locked`                           | `pages/device-locked`             | `/device-locked`                  | production              | 是   |
| `40607` | 此设备已被管理员停用，暂时无法访问或登录。请使用其他设备或联系管理员。 | device              | `/device-blocked`                          | `pages/device-blocked`            | `/device-blocked`                 | production              | 是   |
| `40608` | 检测到异常访问，请稍后重试。                                           | forbidden           | `/not-allowed?type=notAllowed`             | 页内 inline                       | 页内 inline                       | production              |      |
| `40609` | 检测到可疑请求，请稍后重试                                             | forbidden           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40610` | 当前访问路径被拒绝                                                     | forbidden           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40666` | 风险等级过高                                                           | forbidden           | 仅 console                                 | 仅 console                        | 仅 console                        | drill-only（不伪造 UI） | 是   |
| `40667` | 风控服务暂不可用，请稍后重试                                           | forbidden           | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `40800` | 请求超时，请稍后重试。                                                 | timeout             | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `42900` | 请求过于频繁，请稍后重试。                                             | rate-limit          | `/not-allowed?type=tooManyRequests` · 限流 | 页内 inline · 限流                | 页内 inline · 限流                | production              |      |
| `42901` | 操作过于频繁，请稍后重试                                               | rate-limit          | toast · 限流                               | 页内 inline · 限流                | 页内 inline · 限流                | production              |      |
| `50000` | 服务异常，请稍后重试。                                                 | server-error        | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `50001` | 服务异常，请稍后重试。                                                 | server-error        | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `50002` | 服务异常，请稍后重试。                                                 | server-error        | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `50003` | 服务异常，请稍后重试。                                                 | server-error        | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `50300` | 服务暂不可用，请稍后重试。                                             | service-unavailable | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `50301` | 当前功能暂不可用，请稍后重试。                                         | service-unavailable | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `50302` | 依赖服务暂不可用，请稍后重试。                                         | service-unavailable | toast                                      | 页内 inline                       | 页内 inline                       | production              |      |
| `50303` | 服务正在维护中，请稍后重试。                                           | service-unavailable | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `50400` | 请求超时，请稍后重试。                                                 | timeout             | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |
| `50500` | 服务异常，请稍后重试。                                                 | server-error        | toast                                      | 页内 inline                       | 页内 inline                       | drill-only（不伪造 UI） |      |

## 关键变体（meta / stage；默认行不体现）

| 码      | context                            | Web+Desktop                                | miniapp                           | mobile                            |
| ------- | ---------------------------------- | ------------------------------------------ | --------------------------------- | --------------------------------- |
| `40102` | meta.revokeReason=updatePass       | `/auth（登录页 banner）` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 | `登录页 banner` · 回登录页 · 终态 |
| `40102` | meta.revokeReason=deviceBanned     | `/device-blocked` · 终态                   | `pages/device-blocked` · 终态     | `/device-blocked` · 终态          |
| `40102` | meta.revokeReason=rotate           | 静默                                       | `登录页 banner` · 回登录页 · 终态 | 静默                              |
| `40117` | stage='cap-refresh-failed'         | 回退交互 CAP 弹窗                          | 静默                              | 静默                              |
| `40119` | meta.challengeId 非空              | `dialog` · step-up                         | `pages/step-up` · step-up         | `/step-up` · step-up              |
| `40127` | meta.reason='rotation_in_progress' | 静默                                       | 静默                              | 静默                              |
| `40099` | stage='response-signature'         | toast                                      | 页内 inline                       | 页内 inline                       |

> **v3-only 语义**：`40112` 只由 `X-Sign-Version` 缺失 / `2` / 未知触发（v2 请求签已删）；`40113` 为 v3 时间窗越界；`40125`（缺会话 key → `sessionKeyHeal`）、`40126`（信封 / 签名 / nonce 无效 → 只重签）、`40113` 为静默自愈；`40127` 终态重登；`40128` 按 business 报错；`40129` 仅保留枚举 / **reserved（不再 emit；`X-Sign-Version: 2` 头实测 → `40112`）**，行内文案仅保留回退。见 [影像归档 · 后续⑧](/content/errors/evidence#web-v3)。

## 与 `@walnut/request` 的分工

- **动作 / 预算 / 终态判定**（refresh、重试、清态、登出）归 `@walnut/request`；本表只描述**用户侧看到什么**；`retry` / `refresh` 是手动入口，不自动重试。
- **`onSessionExpired` 的 16 个 reason 文案**由 `describeSessionEndNotice` 唯一映射（`rotate` 不展示；`deviceBanned` 走设备页）；见 [40102 会话终止原因](/content/flows/auth-interactions#session-end)。
- 新增 / 修改一个码：按 `packages/business/error-presentation/README.md` §7 的步骤改 BASE / override + 测试；本页重跑生成器即可。

## 相关

[错误码总览](/content/errors/) ｜ [错误码影像归档](/content/errors/evidence) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [登录认证全流程](/content/flows/auth-login)
