---
docType: error-code
owner: auth
---

# 错误码总览

> **定位**：错误码的入口：**当前事实、表现策略的分层、三套端行为、证据索引与未覆盖清单**。
> **读者**：前后端、测试、协作方。
> **权威边界**：码值与类型以 `@walnut/contract` 为代码真源；请求层自动动作以 `@walnut/request` 的 `DEFAULT_CODE_POLICY` 为准；用户侧表现策略以 `@walnut/error-presentation` 为准；三端实际弹层 / 路由归端 adapter。**B2 三端接线 / B3 影像在途**，本页把「当前事实」与「在途计划」分开写，不把计划写成已上线。

## 一、当前事实（已落地）

- **码表**：`@walnut/contract` 共 90 个码（`20000 SUCCESS` + 89 个错误）；`DEFAULT_CODE_POLICY` 对 90 个码 100% 显式登记（exhaustive 测试守护）；服务端 `ErrorMap` 与「enum 除 20000」逐码全等。
- **响应壳**：业务错误**一律 HTTP 200** + `{ data:null, code, msg, meta?, requestId, _devMsg? }`；`_devMsg` 仅 dev，生产不返回。非 2xx 只来自网关 / 代理 / 无信封。
- **10 个码无生产 throw**（只经 ErrorMap 演练 / 预留 / Nest 映射）：`40100`、`40110`、`40402`、`40600`、`40666`、`40800`、`50003`、`50303`、`50400`、`50500`。其中 `40666`（风险过高）**无抛出路径**：风险只升级 CAP；不要为它伪造 UI。
- **现状三层 owner**：`@walnut/request` 的 `DEFAULT_CODE_POLICY`（class / action / notify / 预算）+ 三端 `*_CODE_OVERRIDES`（动作 / 文案小覆写）+ 三端 `effects` / 页面（路由 / 弹层 / 文案）。**尚无「用户侧表现唯一真源」**。
- **`@walnut/error-presentation` 已建包**（business，纯数据 + 纯函数，只依赖 `@walnut/contract`）：90 条 BASE（80 production + 10 drill-only）+ 109 条三端 surface override（web 8 / miniapp 51 / mobile 50）+ meta / stage 变体 + 16 个 session-end reason + `describeSessionEndNotice` + 纯函数 `resolveErrorPresentation`（`BASE → variant → override → locked → deep freeze`；unknown 安全 fallback）。**包已落地、三端接线 B2 在途**——不要写成「三端已消费」。
- **40119 step-up 三套端已采集验证码**：admin 弹窗；miniapp `pages/step-up` / mobile `views/step-up` 用 `meta.challengeId + availableMethods` 调 `POST /security/sensitive/verify` 换一次性 ticket 后由 request 重放一次。矩阵里「native 不采集」的旧句已过时。
- **CAP**：admin `40116` → 交互弹窗、`40117` → 无感刷新；miniapp（WASM PoW）/ mobile（隐藏 widget）的「重弹」= 重新自动求解，**没有可见弹层**。
- **40118 账号锁定**：Web 与屏保锁共用 `/lock`（`UnlockPanel` 两条解锁路）；miniapp / mobile 是专用锁定页（只给「返回登录」）。

## 二、当前缺口（B1 盘点事实；B2 在途，不计入已完成）

| 缺口                                        | 当前事实                                                                                                                               | 目标（B2 在途）                                                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| G1 设备禁用 / 锁定无全局处置                | miniapp / mobile 对 `40606` / `40607` 无 `onForbidden`：canonical `forbidden` → notify（no-op）→ throw；只有恰好 catch 的页面有 inline | 全局 `onForbidden` → 专用 `device-blocked` / `device-locked` 页（见 [流程总览 · 设备禁用](/content/flows/#device-banned)）   |
| G2 会话终态原因无 UI                        | `40102 + meta.revokeReason` 除 `rotate` 外全按通用终态回登录页；`SessionExpiredEvent` 不带 `meta`；native 无 socket                    | request 透传 `meta`；`describeSessionEndNotice`；三端登录页一次性原因 banner（banned 优先走设备页；`rotate` 不显示「被踢」） |
| G3 admin `/not-allowed` 缺 4 个文案 key     | `userAgent` / `riskTooHigh` / `tooManyRequests` / `capjsTokenInvalid` 在 seed 缺失，回显原始 key                                       | 补 zh / en 词条 + 页面用 presentation copy                                                                                   |
| G4 admin 40117 CAP 刷新失败不重弹           | refresh 返回空 token → `console.warn` + 不重放 + toast，无回退交互弹窗                                                                 | 空 token 时回退与 `40116` 同一交互单飞弹窗；失败才 toast                                                                     |
| G6 native 非登录页 40114 / 40115 无统一落点 | 仅登录页 MFA 步骤覆盖；已登录页面只能靠页面 catch                                                                                      | 统一落点（MFA 步骤 / 独立 MFA 页）                                                                                           |
| G7 设备 locked / banned 通用页不可操作      | Web `/not-allowed` 只有返回 / 联系管理员；banned 后登录仍被挡 → 可能登录循环；无脱敏设备号                                             | 专用设备页：脱敏设备号、退出 / 重新检测 / 联系管理员；banned 主操作不是「返回登录」                                          |
| G11 矩阵口径过期                            | matrix 写 native step-up「指引页不采集验证码」                                                                                         | 以本页 / 当前实现为准（已采集）                                                                                              |

> 其他已知项：40122 能力拒绝只有一次性 toast / inline（保留会话语义正确，可选统一文案）；native 账号锁定页无倒计时；`40666` 保持 reserved / drill-only；风险模型只影响 CAP（高风险 → step-up 需 server 另立项，不在 B2 偷做）。

## 三、目标分层（B2 落地用；不是当前三端已接线）

```text
L0 @walnut/contract                 码值 + 类型（90 码唯一真源）
L1 @walnut/request                  动作 / 重试 / 预算 / notify（不写 UI / 路由 / 文案）
L2 @walnut/error-presentation       用户侧表现唯一真源：ui / page / tags / copyKey / severity / 端 override
L3 apps/{admin,miniapp,mobile-app}  effects adapter：翻成 toast / 弹层 / 路由 / i18n 文案
L4 SDK                              零业务：不 import 以上任何错误表现
```

- **`@walnut/request` 不做 UI**：保持动作级（action / class / notify / 预算 / endReason）；`ui` / `page` / `copyKey` 不进 `DEFAULT_CODE_POLICY`。
- **`@walnut/error-presentation` 不做 UI**：只产出策略与 stable page slot（`login` / `not-allowed` / `account-locked` / `device-blocked` / `device-locked` / `step-up` / `sign-recovery` …）；路由字符串与 i18n 查表留端。
- **`ui` 由 `actions[0]` 推导**，不双写；`locked` 是**语义锁定**（禁止改 page / tags / once / 语义动作，允许 copy / severity 与呈现通道改写）；unknown fallback 固定「web toast / native inline；不登出、不清态、不重试、不可被 override 劫持」。
- **40102 + `revokeReason`**：`describeSessionEndNotice` 独立导出（13 个 `revokeReason` + 3 个 code / 通用）；`40102 rotate` 不提示被踢，`deviceBanned` 优先设备页。
- **`40117` CAP**：admin refresh 失败 → 重新交互，与 `40116` 同一单飞；native 仍自动求解。
- **`40666`**：不出新流程；风险过高由 CAP 挑战表达（若产品要求高风险 → step-up，需 server 侧另立项）。

## 四、读法：目录 / 行为 / 证据

| 层   | 回答什么                                              | 状态                                                                     |
| ---- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| 目录 | 码的语义、`meta`、可重试性、客户端动作                | 现行过渡入口见下；B3 后收敛为 `catalog`                                  |
| 行为 | 三套端分别怎么表现：toast / 弹层 / 路由 / 静默 / 清态 | 现行过渡入口见下；B2 后以 `@walnut/error-presentation` + 端 adapter 为准 |
| 证据 | 每个码 × 端 的截图 / 视频 / console / 网络 / 路由证据 | **B3 在途**；缺的列「未覆盖」，不算通过                                  |

**三套端** = Web+Desktop 共用一套 / 小程序 / APP。三套端共享策略与错误码，不共享 UI。**无 UI 变化的码**用 console、网络响应、路由变化或代码行为作证据，**不伪造 UI**。

### 证据与媒体约定（B3）

- 目录：`apps/docs/src/public/media/errors/<CODE>/<surface>-<state>.png|mp4`；`surface` = `web` / `desktop` / `miniapp` / `mobile`；`covers: web-desktop` 表示共用 UI。
- manifest：`content/errors/evidence.manifest.json`，字段至少 `code` / `surface` / `kind`（screenshot / video / console / network / route / code）/ `scenario` / `files[]` / `covers` / `asOf` / `redacted: true`；`evidence.md` 由 manifest 对账。
- 覆盖规则：**需要 UI 的码 × 三套端**都要有截图或视频；无 UI 的码给 console / network / route / code 证据；缺的列入「未覆盖」表。
- 脱敏红线：无 token / 密码 / 手机号 / 邮箱 / 真实 PII / 密钥 / 内部 IP；视频默认 off、evidence run 才录；不得用截图假冒 UI。

## 五、当前可读的过渡入口

| 主题                           | 现行入口                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| 认证与权限错误码语义           | [认证与权限错误码目录](/content/backend/permissions/error-codes)                    |
| 四端错误码决策矩阵（现状快照） | [四端错误码决策矩阵](/content/backend/permissions/error-code-matrix)                |
| 守卫链、请求安全与失败模式     | [设备与请求安全](/content/backend/permissions/request-security)                     |
| 认证故障排查                   | [测试与故障排查](/content/backend/permissions/testing-troubleshooting)              |
| 流程与分支（含设备禁用设计）   | [流程总览](/content/flows/) ｜ [设备禁用 / 锁定流程](/content/flows/#device-banned) |

> 上表两页「目录 / 矩阵」是当前实现快照，与 B1 盘点的差异（如 native step-up 采集、B2 目标 UI）以本页「当前事实 / 缺口」为准；A3 会把它们迁并为 `content/errors/{catalog,behavior,evidence}`。

## 相关

[流程总览](/content/flows/) ｜ [测试总览](/content/testing/) ｜ [SDK 消费矩阵](/content/shared/sdk-consumption) ｜ [权限与安全](/content/backend/permissions/) ｜ [ADR 索引](/content/adr/) ｜ [报告与证据](/content/reports/)
