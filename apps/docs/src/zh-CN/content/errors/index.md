---
docType: error-code
owner: auth
---

# 错误码总览

> **定位**：错误码的入口——**90 个码 × 三套端**分别「用户看到什么 / 走哪个页面 / 静默还是纯逻辑 / 证据在哪」。
> **读者**：前端、后端、测试、评审。
> **权威边界**：码值与类型以 `@walnut/contract` 为真源；请求层动作 / 重试 / 预算以 `@walnut/request` 为准；**用户侧表现唯一真源是 `@walnut/error-presentation`**（90 条 BASE + 三端 override + meta/stage 变体 + resolver；只依赖 contract，包内 `test` 全绿）；三端 adapter 只做机械落地。三端已接线；影像归档见 [错误码影像归档](/content/errors/evidence)（169 项影像 / 网络证据、76 个码，未采集项如实列在页内）；分端缺口见 [四端证据缺口](/content/errors/evidence-native)。

## 一页结论

| 项                    | 当前事实                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 码表                  | contract 90 个码（`20000 SUCCESS` + 89 个错误）；`DEFAULT_CODE_POLICY` 与 server `ErrorMap` 逐码对齐                                                                                                                                                                                                                      |
| 错误壳                | 业务错误**一律 HTTP 200** + `{ data:null, code, msg, meta?, requestId }`；非 2xx 只来自网关 / 代理 / 无信封                                                                                                                                                                                                               |
| 证据级别              | `90 = 1 success + 78 production + 10 drill-only + 1 reserved`（`40129`，保留枚举、无生产 emit）；`production` 79 含 `20000` 成功；drill-only 无生产 throw，只能 `GET /app/error/:code` 演练                                                                                                                               |
| Web+Desktop 分布      | toast 41 · page 20 · inline 15 · none 12 · modal 1 · console 1（Web 与 Desktop 共用同一构建）                                                                                                                                                                                                                             |
| miniapp / mobile 分布 | inline 66 · none 14 · page 9 · console 1 · **toast 0**                                                                                                                                                                                                                                                                    |
| 三端 override         | 109 条（web 8 / miniapp 51 / mobile 50），只在端行为与 BASE 不同时写、必带 `reason`                                                                                                                                                                                                                                       |
| 语义锁定（locked）    | 10 码：`40100 40109 40121 40122 40123 40124 40127 40606 40607 40666`（端 override 不得改 page/tags/once/语义动作）                                                                                                                                                                                                        |
| 完整矩阵              | [90 码 × 三套端行为矩阵](/content/errors/matrix)（由 resolver 现算生成；包 README §11 另有同源全表）                                                                                                                                                                                                                      |
| 影像覆盖              | **169 项 / 76 个码**（含 network capture）；**Web 68/68 个 UI 生产码 docs 内嵌**；来源 `real` 100 / `injected-response` 62 / `page-render` 4 / `real-tampered` 3；`40129` reserved；`drill-only` 10 码不伪造；索引采集时点 `ee441cac1`（早于审计时点 HEAD `eaf043240`）；见 [影像归档](/content/errors/evidence#coverage) |
| 四端覆盖              | **仅 Web 68/68 成立**；Desktop 逐码直采 0（共享构建推断）；miniapp 真采 6 码、mobile 5 码（UI 各缺 61，见 [四端证据缺口](/content/errors/evidence-native)）                                                                                                                                                               |

**证据分页**：[Web toast 全量（32 码，`injected-response`）](/content/errors/evidence-web-toasts) ｜ [v3-only 自愈与失败面](/content/errors/evidence-v3) ｜ [四端证据缺口（Desktop / native / 61×2 清单）](/content/errors/evidence-native)。

## 分层：谁决定「看到什么」

```text
L0 @walnut/contract               码值 + 类型（90 码唯一真源）
L1 @walnut/request                动作 / 重试 / 预算 / notify / 会话终态判定（不做 UI）
L2 @walnut/error-presentation     用户侧表现唯一真源：ui / page / tags / copyKey / severity / 端 override
L3 apps/{admin,miniapp,mobile}    唯一 adapter + effects：翻成 toast / 弹层 / 路由 / i18n 文案
L4 SDK                            零业务：不 import 以上任何错误表现
```

- **`@walnut/request` 不写 UI**：界面层只读它给出的动作结果与 `SessionExpiredEvent.meta`。
- **`@walnut/error-presentation` 不做 UI**：只产出稳定 page 槽位（`login` / `not-allowed` / `account-locked` / `device-blocked` / `device-locked` / `step-up` / `sign-recovery` …）与文案 key，路由字符串 / i18n 查表留端。
- **`ui` 由 `actions[0]` 推导**，不双写；`locked` 是语义锁定；unknown 码固定 web toast / native inline（不登出、不清态、不重试）。

## 哪些码有 UI、哪些静默、哪些只有逻辑

| 类别                        | 典型码                                                                                                                                                                                   | Web+Desktop                                            | miniapp / mobile                                                  | 证据口径                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 登录 / 账号 / 权限 toast 类 | `40103 40104 40105 40106 40107 40108 40300 42901` 等                                                                                                                                     | toast（服务端 `msg`）                                  | 页内 inline                                                       | 登录页 / 页面截图；无 UI 时用网络响应 + 说明                                                                                  |
| 请求 / 业务 / 服务端        | `40000–40003`、`40400–40401`、`5xx`、`503xx`                                                                                                                                             | toast / 页内错误                                       | 页内 inline                                                       | 真实触发优先；故障类可用 `GET /app/error/:code` 演练并标「演练」                                                              |
| 路由页                      | `40601–40605` → `/not-allowed?type=`；`40606` → `/device-blocked`；`40607` → `/device-locked`；`40118` → `/lock`；`40114/40115` → MFA 页；`42900` → `/not-allowed?type=tooManyRequests`  | 页面                                                   | 专属页 / 登录页 / 内联                                            | [影像归档](/content/errors/evidence) 优先；未采集项单列                                                                       |
| 会话终态                    | `40102`（16 个原因）、`40109 40121 40123 40124 40127`                                                                                                                                    | 登录页一次性 banner（`40102 + deviceBanned` → 设备页） | 登录页 banner / 设备页                                            | 40102 变体见 [关键交互](/content/flows/auth-interactions#session-end)                                                         |
| 弹层 / 交互                 | `40116` CAP 交互弹窗；`40117` 无感刷新失败 → 回退交互 CAP；`40119` VerifyAuth / step-up                                                                                                  | modal                                                  | 40116/40117 **静默自动求解**；40119 有 `challengeId` → step-up 页 | Web 40119 / 40117 与 miniapp `40119` 已采；native `40116/40117` 无可见弹层未采                                                |
| 纯逻辑 / 静默               | `40101 40120`（refresh 重放）、`40011 40012`（换钥重签）、`40112 40113`（失效材料 / 越窗重签）、`40125 40126`（会话 key 自愈 / 只重签）、`40122`（保留会话）、`40127 rotation`（非终态） | silent（成功后无 UI）                                  | silent                                                            | 网络序列 / capture-log；v3-only 下 `40112` 仅版本头不符，`40129` reserved 不产生；见 [后续⑧](/content/errors/evidence#web-v3) |
| 仅日志                      | `40666`（风险过高，无生产 throw）                                                                                                                                                        | console only                                           | console only                                                      | **reserved / drill-only**，不建 UI                                                                                            |
| 预留给 ErrorMap 演练        | `40100 40110 40402 40600 40800 50003 50303 50400 50500`                                                                                                                                  | 演练响应                                               | 演练响应                                                          | **drill-only**，不伪造 UI                                                                                                     |

> 「需 UI」的完整 code × 端清单以 [矩阵](/content/errors/matrix) 的 `page/modal/toast/inline` 列为准；`none/console` 类用网络 / console / 路由证据，不伪造弹层。

## 三套端的关键差异

| 主题                         | Web+Desktop                                                                         | miniapp                                                             | mobile                                |
| ---------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------- |
| 40607 设备封禁               | `/device-blocked`：退出登录（只清本地）+ 联系管理员；**无重新检测**；脱敏设备号     | `pages/device-blocked`（`reLaunch`，hidden 页）                     | `/device-blocked`（`router.replace`） |
| 40606 设备锁定               | `/device-locked`：重新检测 + 退出 + 联系管理员；解锁后回原路由                      | `pages/device-locked`                                               | `/device-locked`                      |
| 40102 原因                   | 登录页一次性 `login-notice` banner；`deviceBanned` → 设备页；`rotate` 不展示        | 登录页 `login-notice`；另支持 `40102 + deviceBanned` → 设备页       | 同 miniapp                            |
| 40118 账号锁定               | 复用 `/lock` + `AccountLockBanner`（不另建页）                                      | `pages/account-locked`（仅「返回登录」）                            | `/account-locked`                     |
| 40119 step-up                | 有 `challengeId` → VerifyAuth 弹窗；无 → `sign-recovery`                            | `pages/step-up` → `/security/sensitive/verify` → 一次性 ticket 重放 | `/step-up`                            |
| 40114 / 40115                | `/mfa-required` / `/mfa-verified`                                                   | 登录 / MFA / 恢复页内联；其它页 → `/pages/mfa/index?redirect=`      | `/login?step=mfa`                     |
| 40116 / 40117 CAP            | 40116 交互弹窗；40117 刷新失败回退交互弹窗（成功重放一次）                          | 静默自动求解（WASM PoW）                                            | 静默自动求解（隐藏 widget）           |
| 40122                        | toast（服务端 msg 兜底）+ 保留会话                                                  | 页内 inline + 保留会话                                              | 页内 inline + 保留会话                |
| `40099 + response-signature` | 真实验签失败 → toast「响应完整性校验失败，请重试」（v3 响应改 body / 缺响应签实测） | 命中 `response-signature` 专属 copy                                 | 同 miniapp                            |
| 40666                        | 仅 console，不路由                                                                  | 仅 console                                                          | 仅 console                            |

## dead / drill-only 10 码（不伪造 UI）

`40100`、`40110`、`40402`、`40600`、`40666`、`40800`、`50003`、`50303`、`50400`、`50500` 没有生产 throw（`40666` 风险过高只升级 CAP，永不抛）。它们只用于 `GET /app/error/:code` ErrorMap 演练或 Nest 默认映射；**不为其新建页面 / 弹层**，归档标注「drill-only / 未采集（无生产触发）」。

## 证据与维护

- **影像**：[错误码影像归档](/content/errors/evidence) — 截图 / 网络序列 / 行为说明；未采集清单与原因同页列出。
- **机器索引**：`apps/docs/src/public/media/round13/index.json`（schema `round13-evidence-v1`）；生成 / 校验脚本在 `apps/e2e/scripts/round13-media/`。
- **全表来源**：`packages/business/error-presentation/README.md` §11（90 码 × 三端解析矩阵）与本源表包；本页矩阵页由 `apps/e2e/scripts/round13-media/generate-error-matrix.ts` 现算生成，不手抄。
- **新增 / 修改一个码**：改 contract + `@walnut/error-presentation` BASE/override + 测试；重跑矩阵生成器并同步本页分组与影像索引（步骤见包 README §7）。
- **证据矩阵与未覆盖项**：见 [影像归档 · 覆盖矩阵](/content/errors/evidence#coverage)。

## 相关

[90 码 × 三套端矩阵](/content/errors/matrix) ｜ [错误码影像归档](/content/errors/evidence) ｜ [Web toast 全量](/content/errors/evidence-web-toasts) ｜ [v3-only 错误码证据](/content/errors/evidence-v3) ｜ [四端证据缺口](/content/errors/evidence-native) ｜ [流程总览](/content/flows/) ｜ [登录认证全流程](/content/flows/auth-login) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [认证与权限错误码目录（语义 / 触发场景）](/content/backend/permissions/error-codes) ｜ [测试总览](/content/testing/)
