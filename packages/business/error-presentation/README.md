# `@walnut/error-presentation` —— 错误码 → 用户侧表现的唯一真源

> **纯数据 + 纯函数**的跨端错误表现策略包：**90 个 contract 码的 BASE 表 + 三套端（web / miniapp / mobile）
> surface override + `describeSessionEndNotice` + 确定性 resolver + 校验辅助**。
>
> 它只回答「**最终失败时用户看到什么 / 去哪 / 什么语气**」；**不执行**任何 UI、路由、toast、i18n、store、网络、
> 重试、清态或会话动作。**只依赖 `@walnut/contract`**（90 码常量与类型），不 import `@walnut/request` / 任一 SDK /
> `@walnut/client` / Vue / 路由 / store / i18n / 平台 API / `apps/*`。
>
> **状态（Round13 B2-0，2026-12-20）**：包与表已落地、测试全绿；**三端尚未接线**（B2-1 request 透传 meta、
> B2-2 admin、B2-3 miniapp、B2-4 mobile）。本包不含文案实现：copy 只放 key + 中文 fallback，真正 i18n 查表在端。

## 1. 定位与边界

```
L0 @walnut/contract              90 个码值 + 类型（唯一真源；只读消费）
        ▲
L1 @walnut/request               「码 → 动作 / notify / 重试预算 / 终态判定」
        │                         （refresh / sign / cap / stepUp / deviceReset / terminal / duplicateAuth …）
        ▼
L2 @walnut/error-presentation ★  「码 + 端 + meta/stage → 用户侧表现」：ui / actions / page / tags / copy / evidence
        ▲                         （本包：纯数据 + 纯函数；不决定动作，不执行 UI）
        ▼
L3 apps/{admin,miniapp,mobile-app}  端 adapter：把 { ui, page, notAllowedType, actions, tags, copy } 翻成
                                      Naive toast / router.replace / wx.reLaunch / VerifyAuth·CAP 弹窗 / 视图组件 / i18n
```

**与 `@walnut/request` 的硬分工**（不要互相吞并）：

| 问题                                                                                                 | owner                                                                           | 本包是否回答            |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------- |
| 这个码触发 `refresh` / `sign` / `sessionKey` / `cap` / `stepUp` / `deviceReset` 哪个动作？重试几次？ | `@walnut/request`                                                               | ❌ 不写、不复制、不决策 |
| 自动 notify 还是静默？notify 去重多久？终态是否 revoke RT？                                          | `@walnut/request`                                                               | ❌                      |
| 最终失败后展示 toast / inline / 弹层 / 跳哪个页面槽位？什么 tag、什么 copy key？                     | **本包**                                                                        | ✅                      |
| 40122 能力拒绝是否等于登出？40127 rotation 是否终态？                                                | request 定动作；**本包用 `locked` 保证表现不被端改坏**（如 40122 永不落登录页） | ✅ 表现层               |
| 会话结束后登录页展示什么原因文案？                                                                   | **本包 `describeSessionEndNotice`**                                             | ✅                      |
| 真正的 i18n 词条、路由表、toast 组件、弹窗、store 清理、弹窗单飞 / 去抖                              | 端 adapter                                                                      | ❌                      |

**红线（`__tests__/boundary.drift.test.ts` 源码扫描守护）**：只允许 `@walnut/contract` 外部 import；无 DOM 全局
（`window` / `document` / `navigator` / `localStorage` …）、无 `fetch` / `XHR` / `WebSocket` / `wx` / `console` /
定时器 / `Date.now` / `Math.random` / `new Date`；无模块级可变状态（只有 `const`）；无 `vue` / `vue-router` / `pinia` /
`naive-ui` / `vue-i18n` / SDK / request import；`sideEffects: false`，源码直消费、无构建产物。

## 2. 导出面

根入口 `@walnut/error-presentation` 与子路径（`@walnut/error-presentation/<file>`）都可用。

| 入口                  | 内容                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.`（`src/index.ts`） | 全部公共类型 / 常量 / 函数（见下）                                                                                                                         |
| `/base`               | `ERROR_PRESENTATION_BASE`（90 条 BASE，深冻结）                                                                                                            |
| `/overrides`          | `WEB_PRESENTATION_OVERRIDES` / `MINIAPP_PRESENTATION_OVERRIDES` / `MOBILE_PRESENTATION_OVERRIDES` / `ERROR_PRESENTATION_OVERRIDES` / `NATIVE_INLINE_CODES` |
| `/resolve`            | `resolveErrorPresentation(input, tables?)`、`DEFAULT_ERROR_PRESENTATION_TABLES`                                                                            |
| `/session-end`        | `describeSessionEndNotice(meta?, code?)`、`SESSION_END_NOTICES`、`SESSION_END_CODES`、`ALL_SESSION_END_KINDS`、`ALL_SESSION_END_REASON_IDS`                |
| `/terminal-copy`      | `getTerminalAuthErrorMessage(code)`、`RT_REUSE_DETECTED_MESSAGE`、`SESSION_KEY_REVOKED_MESSAGE`、`SESSION_ENDED_MESSAGE`                                   |
| `/validate`           | `validateErrorPresentation(tables?)`、`assertValidErrorPresentation(tables?)`、`containsSensitiveCopyLeak`、`COPY_KEY_PATTERN`                             |
| `/vocabulary`         | 封闭词表 + 类型守卫 + `deriveErrorUiKind(actions)` + `ALL_ERROR_CODES`                                                                                     |
| `/types`              | 公共类型（零运行时）                                                                                                                                       |

核心 API：

```ts
import {
  ALL_ERROR_CODES, // 从 contract 枚举现算的 90 个码（升序）
  resolveErrorPresentation,
  describeSessionEndNotice,
  validateErrorPresentation,
} from '@walnut/error-presentation'

const r = resolveErrorPresentation({ code: 40607, surface: 'miniapp' })
// r → { ui: 'page', page: 'device-blocked', actions: ['route','logout','clear-session'],
//        tags: ['device-banned'], severity: 'error', locked: true, evidence: 'production',
//        once: false, source: 'override', copy: { titleKey, messageKey, fallbackTitle, fallbackMessage } }

const notice = describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }, 40102)
// → { kind: 'force-quit', reason: 'forceQuitOnline', titleKey: 'errors.sessionEnd.forceQuitOnline.title',
//     messageKey: '…message', fallbackTitle: '已被强制下线', fallback: '您已被管理员强制下线，请重新登录。',
//     severity: 'warning', present: true }
```

### 2.1 关键类型

| 类型                       | 说明                                                                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ErrorSurface`             | `'web' \| 'miniapp' \| 'mobile'`（Web + Desktop 共用 `web`）                                                                                                                             |
| `ErrorUiKind`              | `'none' \| 'toast' \| 'inline' \| 'modal' \| 'page' \| 'console'`（由 `actions[0]` 推导）                                                                                                |
| `ErrorAction`              | 13 个表现层动作（见 §3.2；**不是** request 的传输动作）                                                                                                                                  |
| `ErrorPageId`              | 稳定页面槽位：`login` / `home` / `not-allowed` / `mfa-required` / `mfa-verified` / `account-locked` / `device-blocked` / `device-locked` / `sign-recovery` / `step-up` / `server-error`  |
| `ErrorNotAllowedReason`    | `not-allowed` 的受控 `type`：`notAllowed` / `os` / `browser` / `ip` / `userAgent` / `device` / `deviceLocked` / `deviceBanned` / `riskTooHigh` / `tooManyRequests` / `capjsTokenInvalid` |
| `ErrorTag`                 | adapter 选 UI / 文案的稳定标签（见 §3.3）                                                                                                                                                |
| `ErrorSeverity`            | `'info' \| 'warning' \| 'error' \| 'critical'`（样式 / telemetry 提示，不是门禁）                                                                                                        |
| `EvidenceClass`            | `'production' \| 'drill-only' \| 'reserved' \| 'deprecated'`（B3 归档口径）                                                                                                              |
| `ErrorPresentationRule`    | BASE 规则：`actions` / `page?` / `notAllowedType?` / `tags?` / `severity` / `copy?` / `variants?` / `evidence` / `group` / `locked?` / `once?`                                           |
| `ErrorSurfaceOverride`     | 端差异：`code` / `surface \| 'all'` / `priority?` / `when?` / patch 字段 / `reason`（必填）                                                                                              |
| `ErrorPresentationVariant` | `when` + patch（40102 revokeReason、40127 rotation、40119 无 challengeId、40117 CAP 刷新失败、40099 response-signature、retryAfterSec）                                                  |
| `ErrorPresentation`        | 解析后的**不可变**表现（`code` / `surface` / `known` / `ui` / `actions` / `severity` / `page?` / `notAllowedType?` / `tags` / `copy` / `evidence` / `group` / `once` / `locked`）        |
| `ErrorResolution`          | `ErrorPresentation` + provenance：`source`（`base` / `variant` / `override` / `unknown-fallback`）、`variantIndex?`、`appliedOverrides`、`blockedOverrides`、`priority`                  |

`resolveErrorPresentation` 入参：`{ code: number, surface: ErrorSurface, context?: { meta?, stage? } }`；
`meta` 是 **wire 未信任输入**（只做白名单字段读取）；`stage` 缺省 `'response'`，可选
`'refresh-failure' | 'socket' | 'transport' | 'response-signature' | 'cap-refresh-failed'`。
第二个可选参数 `tables` 允许测试注入自定义表（默认 = 真实 BASE + 全部 override）。

## 3. 解析规则（确定性、不可变）

### 3.1 顺序

1. **BASE**：`base[code]`；无 → **unknown fallback**（见 §3.5），不再看 variant / override。
2. **variant**：按 `variants` 声明顺序，**只应用第一个** `when(ctx) === true` 的 patch。
3. **surface override**：取 `code` 匹配且 `surface === 当前端 || surface === 'all'` 且 `when` 命中（缺省命中）的条目，
   按 `(priority ?? 0)` **升序**、同优先级按**数组声明顺序**（稳定）逐条 patch。
4. **locked 语义锁定**（见 §3.4）：会改语义的 override **整条丢弃**并记入 `blockedOverrides`（不部分合并）。
5. 返回**深冻结**的 `ErrorResolution`（结果、数组、copy、轨迹全部冻结；同输入同输出；不修改 `meta` / 表）。

**patch 合并语义**（variant / override 共用）：

| 字段                      | 语义                                             |
| ------------------------- | ------------------------------------------------ |
| `actions` / `tags`        | **整体替换**（清空 tags 写 `[]`）                |
| `page` / `notAllowedType` | 字符串 = 设置；**`null` = 清除**；缺省 = 保持    |
| `copy`                    | **浅合并**（只覆盖给出的键；`undefined` 不覆盖） |
| `severity` / `once`       | 缺省 = 保持                                      |

`source`：有生效 override → `'override'`；否则命中 variant → `'variant'`；否则 `'base'`。`priority` = 最后一条生效
override 的 `priority`（无则 0）。`variantIndex` 即使随后被 override 覆盖也保留（可审计）。

### 3.2 `actions` 词表（有序；**首位 = 主呈现动作**）

| 动作                | 组           | 含义                                                                                                                    |
| ------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `toast`             | 主呈现       | 全局一次性提示（Web 有全局 toast；native 无 → 端 override 改 `inline`）                                                 |
| `inline`            | 主呈现       | 交调用页面 / 登录页状态机内联展示（native 默认）                                                                        |
| `dialog`            | 主呈现       | 应用级弹层（CAP 交互 / step-up；native 用独立页 → override 改 `route`）                                                 |
| `route`             | 主呈现       | 跳 `page` 槽位（必须带 `page`）                                                                                         |
| `silent`            | 主呈现       | 无 UI（自愈中 / 并发宽限 / 静默清态）                                                                                   |
| `log-only`          | 主呈现       | 仅 console / telemetry，无 UI（40666 死码）                                                                             |
| `reopen-cap`        | 流程意图     | 重新打开**交互式** CAP（只配 `dialog`）                                                                                 |
| `step-up`           | 流程意图     | 打开二次验证（配 `dialog` 或 `route`；与 MFA 不同流程）                                                                 |
| `retry` / `refresh` | 手动入口     | 页面上提供「重新检测 / 再试一次」「刷新」按钮。**只表示 UI 入口**，绝不表示自动重试 / 自动刷新会话（那是 request 独占） |
| `terminal`          | 会话终态表现 | request 已判终态 → 落 `login` 页 + 原因提示（不决定清态 / 撤 RT）                                                       |
| `clear-session`     | 会话终态表现 | 清本地会话（服务端已撤 RT；不发会循环的 signout API）                                                                   |
| `logout`            | 手动入口     | 页面上提供「退出登录」操作                                                                                              |

机械约束（`validate.ts`）：恰好一个主呈现动作且位于首位；`route ⇔ page`；`page === 'not-allowed' ⇔ notAllowedType`；
`step-up` 需 `dialog|route`；`reopen-cap` 需 `dialog`；`retry|refresh|logout|clear-session|terminal` 需 `route`；
`terminal` 必须 `page: 'login'`；`once` 只允许 `route + page: 'login'`；native（miniapp/mobile）不得解析出 `toast` 或
`page: 'not-allowed'`。

### 3.3 `tags` 词表

`session-ended` · `force-quit` · `duplicate-auth` · `device-banned` · `device-locked` · `device-reset` ·
`cap-interaction` · `cap-refresh` · `risk-challenge`（CAP 是风控升级路径；**不是** 40666）· `step-up` ·
`mfa-required` · `mfa-verify-failed` · `sign-recovery` · `rate-limited` · `retry-after` · `realm-conflict` ·
`account-locked` · `login-intent` · `wechat-legacy` · `reserved` · `unknown-code` · `response-signature`。

### 3.4 `locked` —— 语义锁定

`locked: true` 的码（10 个）：`40100`（未认证：不得变登录页）、`40109`、`40121`、`40122`（能力拒绝 ≠ 登出）、
`40123`、`40124`、`40127`（含 rotation variant）、`40606`、`40607`（设备页）、`40666`（死码不建 UI）。

锁定的 override **只能**：改 `copy` / `severity`，以及在 `toast` ↔ `inline` ↔ `silent` ↔ `log-only` 这些
**呈现通道**之间改写（例如 native 把 Web 的 `toast` 改成 `inline`）。
**不能**改：`page` / `notAllowedType` / `tags` / `once`，或增删语义动作（`route` / `dialog` / `reopen-cap` /
`step-up` / `retry` / `refresh` / `terminal` / `clear-session` / `logout`）。违规 override 整条忽略、记入
`blockedOverrides`（`blockedByLocked: true`），不部分合并。

> 为什么不是「只许改 copy / severity」：native 没有全局 toast，`40122` / `40100` 等必须能从 `toast` 改 `inline`；
> 锁定保护的是**语义**（不能把能力拒绝改成登出、不能把设备页改成别处），不是呈现通道。
> `40102` 刻意**不锁**：`miniapp` 的 `40102 + rotate` 已知走 terminal（见 §4），需要 override 改语义。

### 3.5 unknown fallback（未知码安全兜底）

`BASE` 没有的码（如新码先于客户端上线 / 预留段）：**web → `toast`，miniapp / mobile → `inline`**；
`known: false`、`source: 'unknown-fallback'`、`evidence: 'unknown'`、`group: 'unknown'`、`tags: ['unknown-code']`、
`locked: true`、`copy: { messageKey: 'errors.unknown.message', fallbackMessage: '操作失败，请稍后重试。' }`。
**不落登录页、不清态、不重试、不弹 step-up**；任何 override 也不能「劫持」未知码（直接终局返回）。

### 3.6 `once`

`once: true` = 登录页一次性提示（banner 只展示一次，端用内存态传递，不写 URL / 不落盘）。仅 6 个终态码：
`40102`（非 rotate / 非 deviceBanned 的变体仍为 true）、`40109`、`40121`、`40123`、`40124`、`40127`（rotation 变体为 false）。
40102 的 `deviceBanned` 变体落设备页 → `once: false`（不是登录页 banner）。

## 4. 三端 override（109 条：web 8 + miniapp 51 + mobile 50）

BASE 默认 = **Web + Desktop 现状**；原生独有码（登录意图 / 微信 legacy）以原生现状为 BASE。
`reason` 必填；同一 `(code, surface)` 不重复（当前仅 `40102/miniapp` 显式 `priority: 10`）。

| 差异                 | BASE / 说明                                                                                                         | 端 override                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 35 个 `toast` 码     | Web 全局 toast                                                                                                      | **miniapp / mobile → `inline`**（`NATIVE_INLINE_CODES`；与 BASE toast 集合逐一相等，漏改即红）         |
| 40111                | Web legacy → `not-allowed`（`type=capjsTokenInvalid`，tag `cap-interaction`）                                       | native → `silent`（CAP 自动求解）                                                                      |
| 40116                | Web 交互式 CAP 弹窗（`dialog` + `reopen-cap`）                                                                      | native → `silent`（无界面 PoW / 隐藏 widget）                                                          |
| 40117                | 默认 `silent`；`stage: 'cap-refresh-failed'` variant → Web 回退 `dialog + reopen-cap`                               | native（`cap-refresh-failed`）→ 仍 `silent`（自动重解；失败交页面 inline）                             |
| 40114 / 40115        | Web 路由页 `mfa-required` / `mfa-verified`                                                                          | native → `inline`（不跳 Web 路由）                                                                     |
| 40118                | Web：`route + retry + logout` + 解锁面板专属文案                                                                    | native：`route + logout`（仅返回登录）                                                                 |
| 40119                | 带 `challengeId`：Web `dialog + step-up`；无 `challengeId`：三端 `silent` + tag `sign-recovery`（不进通用 step-up） | native（带 `challengeId`）→ `page: step-up` + `route + step-up`                                        |
| 40131–40136          | 微信 legacy：BASE = `inline`（miniapp 现状），tag `wechat-legacy`                                                   | Web → `toast`（无微信入口，若出现按业务错误提示）；mobile 保持 inline                                  |
| 40600–40604 / 40608  | Web → `not-allowed` + 受控 `notAllowedType`                                                                         | native → `inline`                                                                                      |
| 40605                | BASE `silent`（deviceReset 自愈）                                                                                   | Web（自愈失败）→ `not-allowed` + `type=device`；native → `inline`（tag `device-reset`）                |
| 42900                | Web → `not-allowed` + `type=tooManyRequests`；带 `meta.retryAfterSec` → tag `retry-after`                           | native → `inline`（仍带 `retry-after`）                                                                |
| 40102 + rotate       | BASE variant → `silent`（并发宽限；Web / mobile 保持）                                                              | **miniapp → `page: login` + `route + terminal` + `once`**（已知端差异：request 已判 terminal；不统一） |
| 40102 + deviceBanned | BASE variant → `page: device-blocked`（`logout + clear-session`；三端同）                                           | —                                                                                                      |
| 40131–40136          | 见上                                                                                                                | 无其它                                                                                                 |
| 40606 / 40607        | 三端同页（locked；无 override）                                                                                     | —                                                                                                      |

**未在表中列出的码**：三端解析相同（BASE）。完整 90 码 × 3 端矩阵见 §9 附录。

## 5. 会话终态 `describeSessionEndNotice(meta?, code?)`

**不做终态判定**（request 的 terminal / duplicateAuth + 端清态流程负责）；只把 wire `meta.revokeReason`（或终态码）
翻成登录页一次性提示。调用时机：`onSessionExpired` / `onSessionCleared` 里记录 → 登录页读取展示。
输入 `meta` 视为未信任：只读白名单字段、不拼 key / 文案 / 日志、不模糊匹配（大小写 / 空白 / 原型链键一律回落）。

优先级：`meta.revokeReason`（13 个受控值白名单）> 40127 `meta.reason === 'rotation_in_progress'` > `code` > `generic`。

| `meta.revokeReason`                                              | `kind`               | `reason`（key 段）  | fallback                                                       |
| ---------------------------------------------------------------- | -------------------- | ------------------- | -------------------------------------------------------------- |
| `forceQuitOnline` / `forceQuitOffline`                           | `force-quit`         | 同名                | 您已被管理员强制下线，请重新登录。                             |
| `userKickOther`                                                  | `force-quit`         | `userKickOther`     | 您已在其他设备登录，本会话已结束。                             |
| `currentRoleBanned`                                              | `role-banned`        | `currentRoleBanned` | 当前角色已被停用，请重新登录。                                 |
| `currentUserBanned`                                              | `account-banned`     | `currentUserBanned` | 账号已被禁用，请联系管理员。                                   |
| `deviceHighRisk`                                                 | `device-risk`        | `deviceHighRisk`    | 本次会话因安全风险已结束，请重新登录。                         |
| `deviceBanned`                                                   | `device-banned`      | `deviceBanned`      | 本设备已被管理员禁用，请使用其他设备或联系管理员。             |
| `versionUpgrade`                                                 | `version-upgrade`    | `versionUpgrade`    | 系统已升级，请重新登录。                                       |
| `updatePass` / `resetPass` / `updateEmail` / `updatePhoneNumber` | `credential-changed` | `credentialChanged` | 账号安全信息已变更，请重新登录。                               |
| `rotate`                                                         | `rotate-grace`       | `rotate`            | 会话正在刷新，请稍后重试。（**`present: false`，端不得展示**） |

`meta.revokeReason` 缺失 / 不识别时按 `code`：`40102 → generic`（会话已结束，请重新登录。）、`40109 → duplicateAuth`、
`40121 → clientMismatch`、`40123 → absoluteExpired`、`40124 → rtReuse`、`40127 → signKeyRevoked`；其它 / 缺省 →
`generic`。`40127 + meta.reason === 'rotation_in_progress'` → `rotate-grace`（`present: false`）。
`40100` 不落专属原因（三端 override 为 business，不结束会话）；`40118` 是临时锁定页、不是会话结束。

`SessionEndNotice = { kind, reason, titleKey, messageKey, fallbackTitle, fallback, severity, present }`；
key 固定 `errors.sessionEnd.<reason>.title` / `.message`（与 40102 / 40109 / 40121 / 40123 / 40124 / 40127 的页面 copy key 同源）。
`SESSION_END_CODES = [40102, 40109, 40121, 40123, 40124, 40127]`；`present === false` 只属于 `rotate`。

### 5.1 终态固定文案 `getTerminalAuthErrorMessage(code)`

Round13 C-D3 起由本包单一提供（原 `@walnut/client/auth-error.ts` 已删除）。它**只做文案映射**，不做终态判定：
哪些码是 terminal / 是否 revoke 由 `@walnut/request` 的 canonical 策略（`DEFAULT_CODE_POLICY` + 端 override）决定；
admin 只在 `ADMIN_CODE_OVERRIDES.message` 里消费它，保持 `error.message` 字符串兼容。

| 码                                                                      | 文案                           |
| ----------------------------------------------------------------------- | ------------------------------ |
| `40124` `UNAUTHORIZED_RT_REUSE_DETECTED`                                | `Refresh Token Reuse Detected` |
| `40127` `UNAUTHORIZED_SESSION_KEY_REVOKED`（非 `rotation_in_progress`） | `Session Key Revoked`          |
| 其余（40121 / 40123 / 未知）                                            | `Session Ended`                |

旧 `TERMINAL_AUTH_ERROR_CODES` / `isTerminalAuthErrorCode` / `shouldRevokeServerSessionOnTerminalAuthError`
生产无消费者，已随文件删除（终态判定见 `@walnut/request`，revoke 由 code-policy 的 `revoke` 字段决定）。

## 6. 决策表（按组；实现细节看 `src/base.ts` 注释）

| 组（码）                                                                           | 数量 | 表现（Web / 原生）                                                                                       | 备注                                                                                              |
| ---------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `success`（20000）                                                                 | 1    | silent / silent                                                                                          | 非错误；占位                                                                                      |
| `request-invalid`（40000–40003、40099）                                            | 5    | toast / inline                                                                                           | 40099 有 `stage: 'response-signature'` variant（tag `response-signature`）                        |
| `crypto`（40011、40012）                                                           | 2    | silent / silent                                                                                          | crypto 自愈（仅 Web 有加密）；耗尽由 request notify                                               |
| `login-intent-qr`（40050–40057）                                                   | 8    | inline / inline                                                                                          | tag `login-intent`；页面状态机承接                                                                |
| `login-intent-device`（40060–40066）                                               | 7    | inline / inline                                                                                          | 仅 Web/Desktop 产生；tag `login-intent`                                                           |
| `auth-refresh`（40101、40120）                                                     | 2    | silent / silent                                                                                          | request 自愈 refresh                                                                              |
| `auth-signature`（40112、40113、40125、40126、40128、40129）                       | 6    | silent / silent（40128 toast / inline）                                                                  | 自愈 / 重签 / 换 challenge；40128 是 business；40129 保留枚举不产生                               |
| `auth-session`（40100、40102、40109、40121、40123、40124、40127）                  | 7    | toast/inline；终态 → login                                                                               | 40100 drill-only（不登出）；其余 `once` + `session-ended`（见 §4 / §5）                           |
| `auth-credential`（40103、40104、40107、40108、40110、40137）                      | 6    | toast / inline                                                                                           | 40110 drill-only；40137 tag `realm-conflict`                                                      |
| `auth-wechat`（40131–40136）                                                       | 6    | inline / inline（Web → toast）                                                                           | tag `wechat-legacy`；40136 另 tag `realm-conflict`                                                |
| `captcha`（40111、40116、40117）                                                   | 3    | 40111 not-allowed；40116 modal；40117 silent（失败回退见 §4）                                            | tag `cap-interaction` / `cap-refresh` / `risk-challenge`                                          |
| `step-up`（40119）                                                                 | 1    | modal / page（带 challengeId）；无 → silent + sign-recovery                                              | 不与 40115 MFA 共用页面                                                                           |
| `mfa`（40114、40115）                                                              | 2    | page / inline                                                                                            | Web `/mfa-required` `/mfa-verified`                                                               |
| `account-lock`（40118）                                                            | 1    | page `account-locked`（web retry+logout；native logout）                                                 | 非会话终态；不自动重试                                                                            |
| `capability`（40122）                                                              | 1    | toast / inline                                                                                           | **locked**：保留会话，永不落登录页                                                                |
| `forbidden`（40105、40106、40300、40600–40604、40608、40609、40610、40666、40667） | 13   | 40600–40604/40608 → not-allowed（native inline）；其余 toast / inline；40666 console                     | 40600/40666 drill-only；40666 `reserved` + `log-only` + locked                                    |
| `device`（40605、40606、40607）                                                    | 3    | 40605 自愈 silent（web 失败 not-allowed / native inline）；40606 `device-locked`；40607 `device-blocked` | 40606/40607 locked；三端同页                                                                      |
| `rate-limit`（42900、42901）                                                       | 2    | 42900 web not-allowed / native inline；42901 toast / inline                                              | 42900 `retry-after` tag；不自动重试                                                               |
| `not-found`（40400–40402）                                                         | 3    | toast / inline                                                                                           | 40402 drill-only                                                                                  |
| `timeout`（40800、50400）                                                          | 2    | toast / inline                                                                                           | 40800/50400 drill-only；传输超时走 `onTransportError`（非本表）                                   |
| `server-error`（50000–50003、50500）                                               | 5    | toast / inline                                                                                           | 只给通用文案（「服务异常，请稍后重试」），**不回显 DB / 缓存 / 队列细节**；50003/50500 drill-only |
| `service-unavailable`（50300–50303）                                               | 4    | toast / inline                                                                                           | 通用「服务暂不可用 / 维护中」；50303 drill-only                                                   |

**证据级别（B3 口径）**：`production` 80 / `drill-only` 10（`40100、40110、40402、40600、40666、40800、50003、50303、50400、50500`）
/ `reserved` 0 / `deprecated` 0。`drill-only` **不改变表现**（这些码若出现仍按表提示），只表示「无生产 throw，
B3 用 `GET /app/error/:code` 演练 + 标注演练」。`40666` 额外 `tags: ['reserved']` + `locked` + `log-only`：
**不要**给它造「高风险二次验证」页面 —— 高风险只走 CAP（40116/40117）；高敏操作走 40119。
**5xx 文案**：服务端 i18n 文案不回填 fallback；统一「服务异常，请稍后重试。」

## 7. 扩展步骤

1. **contract**：`response-code.ts` 加码 + 服务端 i18n / 异常类 / ErrorMap + 快照（不在本包范围）。
2. **`@walnut/request`**：`DEFAULT_CODE_POLICY` 显式登记 `[Code.X]`（exhaustive 测试会红）。
3. **本包 BASE**：在 `src/base.ts` 加一条（`actions` / `severity` / `evidence` / `group` / `copy`；有 meta 分支加
   `variants`）。漏加 → `validateErrorPresentation()` / `base.test.ts` 红（`contract 码 X 缺少 BASE 规则`）。
4. **端差异**：只有与 BASE 不同才写进对应 `*_PRESENTATION_OVERRIDES`（`reason` 必填；同码多条时给 `priority`）。
5. **端 adapter**：只有新增 `page` 才需要新路由 / 页面（`ErrorPageId` → 本端路由）；新增 copyKey 在三端各补词条或先用 fallback。
6. **测试**：`pnpm --filter @walnut/error-presentation test`（90 码覆盖 / 三端 override / locked / session notice / 校验器）；
   `validateErrorPresentation()` 必须 `ok`。
7. **B3**：新码按 `evidence` 补真实流程或 ErrorMap 演练证据（`production` 必须有真实证据）。

新增 **页面槽位** / **tag** / **action** 时同步 `vocabulary.ts` 的数组与 `validate.ts` 的约束（以及端 adapter 的穷举 switch）。
新增 **surface** 属于架构变更（现有三套端），不在本包内扩展。

## 8. 校验与测试

```bash
pnpm --filter @walnut/error-presentation test        # vitest（6 个测试文件）
pnpm --filter @walnut/error-presentation types:check # tsrs
pnpm --filter @walnut/error-presentation lint        # eslint
pnpm --filter @walnut/error-presentation build       # 纯源码占位（无产物）
pnpm exec oxfmt --check packages/business/error-presentation
```

- **`validateErrorPresentation(tables?)`** → `{ ok, issues, stats }`（不抛错）；`assertValidErrorPresentation` 失败抛错；
  覆盖 A 覆盖率 / B BASE 静态约束 / C override 约束 / D 90×3 解析矩阵不变量（详见 `src/validate.ts` 头注释）。
- `containsSensitiveCopyLeak(text)`：扫描 `_devMsg` / challengeId / availableMethods / ticketId / X-Sign-Ticket /
  X-Cap-Token / Bearer / JWT / deviceId / stack / SQL / 连接错误 / IP / 邮箱·URL / 手机号。所有 copy key 与 fallback 必须为 false。
- 测试文件：`src/base.test.ts`（覆盖 / 统计 / 关键行为）、`src/overrides.test.ts`（三端差异 / 不变量）、
  `src/resolve.test.ts`（fallback / 优先级 / locked / 冻结 / variant）、`src/session-end.test.ts`（13 reason + 6 code + 恶意 meta）、
  `src/validate.test.ts`（校验器正反例 + 敏感扫描）、`__tests__/boundary.drift.test.ts`（纯数据边界扫描）、
  `__tests__/registration.drift.test.ts`（登记面）。
- 真实表读数：**90 码**（79 production + 10 drill-only + 1 reserved）、**109 override**（web 8 / miniapp 51 / mobile 50 / all 0）、
  **locked 10**、**once 6**、**16 个 session-end reason**。

## 9. 登记面（照 `packages/business/README.md §5`）

| 面                  | 落点                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| workspace fixed 组  | `pnpm-workspace.yaml` → `versioning.fixed` 加 `'@walnut/error-presentation'`（`packages/business/*` 已覆盖目录）   |
| pnpm lock           | `pnpm-lock.yaml` 新增 importer（仅 `@walnut/contract` workspace 链接 + 既有 catalog devDeps；无新外部包）          |
| turbo / boundaries  | `turbo.json`：`["kind-lib", "platform-any", "layer-infra"]` + `build.outputs: []`（`pnpm walnut boundaries` 校验） |
| knip                | `knip.config.ts`：`'packages/business/error-presentation': { project: ['src/**/*.ts'] }`                           |
| commitlint          | `tooling/commitlint-config/index.ts` `SCOPES` 加 `'error-presentation'`                                            |
| release attribution | `tooling/release/src/release/attribution.ts` 加 `'error-presentation': '@walnut/error-presentation'`               |
| cycle gate          | `tooling/scripts/src/ci/check-cycles.ts` 的 `SCAN_ROOTS` + `WORKSPACE_SOURCES` 加本包                              |
| 组 README           | `packages/business/README.md` 的「当前子包」表加行                                                                 |
| 文档（后续）        | 根 `AGENTS.md` / 根 README 目录树 / docs 包表与错误码页（由文档 / B2-5 任务更新；**本包未改**）                    |

## 10. 待决 / 已知差异 / 给 B2 接线的话

- **三端未接线**（本任务范围外）：B2-1 先让 `@walnut/request` 的 `SessionExpiredEvent` / `SessionEndInput` 透传 `meta`
  （本包 `describeSessionEndNotice(meta, code)` 已就绪）；B2-2/3/4 在各端 effects 里把 `resolveErrorPresentation` 的结果
  翻译成路由 / 弹层 / toast / inline / i18n（`fallbackMessage` 兜底）。
- **`40117` 回退交互 CAP** 是**端 port 行为**（`createAdminCapPort` 在无感刷新失败后调交互弹窗），不是本包执行；
  本包只提供 `stage: 'cap-refresh-failed'` 时的表现（Web `dialog + reopen-cap`；native 仍 `silent`）。
  调用方在刷新失败分支用 `resolveErrorPresentation({ code: 40117, surface: 'web', context: { stage: 'cap-refresh-failed' } })` 判断即可。
- **`40119` 无 `challengeId`**：三端 `silent` + tag `sign-recovery` —— 由 sign-recovery 流程（admin `sign-recovery` 状态机 /
  native 恢复页）承接；不要送进通用 step-up 弹窗 / 验证页（`parseSensitiveChallenge` 也会拒绝）。
- **`40118` Web** 仍复用 AppLock `/lock`（与屏保共用）；文案已给 `errors.accountLocked.web.*`。是否拆独立页留给 B3 录屏后拍板。
- **`40102` miniapp rotate** 是唯一「已知端差异」：miniapp 回登录页、Web/mobile `silent`。请求层 `MINIAPP_CODE_OVERRIDES`
  与表一致；**不要顺手统一**。
- **`revokeReason` 词表**目前只在 `vocabulary.ts` 镜像（`SESSION_END_REVOKE_REASONS`；来源
  `apps/server/libs/const/src/app/setting.ts` 的 `WalnutAdminConstRevokeRTType`）；**建议上提 `@walnut/contract`**
  （本轮 contract 有其他 agent 改动，未动）。若服务端新增原因值：先加词表 + `SESSION_END_NOTICES` + `REVOKE_REASON_TO_NOTICE`，
  否则新值回落 generic（安全但无专属文案）。
- **unknown 新码**：先安全 fallback（web toast / native inline），必须尽快登记 BASE + canonical。
- **文案措辞**（`fallback*`）为建议文案，产品 / 合规可改字面量（key 不变）；admin 原 `/not-allowed` 4 个缺失 key
  （`userAgent` / `riskTooHigh` / `tooManyRequests` / `capjsTokenInvalid`）在本包有对应 `errors.*` fallback；B2 接 admin 时
  可补 `app.base.*` seed 或直接消费 `copy`（`notAllowedType` → `type` query 已给）。
- **`notAllowedType`** 对应 admin `/not-allowed?type=` 的受控值（原 `ADMIN_NOT_ALLOWED_ROUTE_MAP`）；B2 用它替代硬编码 map。
- **不放进本包**：文案 i18n 词条、路由表、toast/modal 组件、`onForbidden` 的 `removeCurrentPageRequests`、单飞去抖、
  自动 retry / refresh 预算、终态清态顺序。

## 11. 附录：90 码 × 三端解析矩阵（默认 context；变体见 §4/§5）

> 由 `resolveErrorPresentation({ code, surface })` 现算生成（默认 `stage: 'response'`、无 meta）。
> 40102 列的是「无 revokeReason」默认；40117/40119 列的是默认（`silent`）——变体见 §4。

| 码    | 符号                                         | 组                  | 证据       | web                                            | miniapp                                        | mobile                                         |
| ----- | -------------------------------------------- | ------------------- | ---------- | ---------------------------------------------- | ---------------------------------------------- | ---------------------------------------------- |
| 20000 | SUCCESS                                      | success             | production | none                                           | none                                           | none                                           |
| 40000 | BAD_REQUEST                                  | request-invalid     | production | toast                                          | inline                                         | inline                                         |
| 40001 | BAD_REQUEST_DATA_EXISTS                      | request-invalid     | production | toast                                          | inline                                         | inline                                         |
| 40002 | BAD_REQUEST_INVALID_ID                       | request-invalid     | production | toast                                          | inline                                         | inline                                         |
| 40003 | BAD_REQUEST_DATA_STALE                       | request-invalid     | production | toast                                          | inline                                         | inline                                         |
| 40011 | BAD_REQUEST_DECRYPT_FAILED                   | crypto              | production | none                                           | none                                           | none                                           |
| 40012 | BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND            | crypto              | production | none                                           | none                                           | none                                           |
| 40050 | QR_TICKET_INVALID                            | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40051 | QR_TICKET_EXPIRED                            | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40052 | QR_TICKET_STATE_CONFLICT                     | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40053 | QR_TICKET_ALREADY_SCANNED                    | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40054 | QR_TICKET_SCANNER_MISMATCH                   | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40055 | QR_EXCHANGE_INVALID                          | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40056 | QR_EXCHANGE_DEVICE_MISMATCH                  | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40057 | QR_TICKET_LIMIT                              | login-intent-qr     | production | inline                                         | inline                                         | inline                                         |
| 40060 | DEVICE_INTENT_INVALID                        | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40061 | DEVICE_INTENT_EXPIRED                        | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40062 | DEVICE_INTENT_STATE_CONFLICT                 | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40063 | DEVICE_INTENT_ALREADY_ATTACHED               | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40064 | DEVICE_SIGNATURE_INVALID                     | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40065 | DEVICE_KEY_INVALID                           | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40066 | DEVICE_KEY_CONFLICT                          | login-intent-device | production | inline                                         | inline                                         | inline                                         |
| 40099 | BAD_REQUEST_DATA_ERROR                       | request-invalid     | production | toast                                          | inline                                         | inline                                         |
| 40100 | UNAUTHORIZED                                 | auth-session        | drill-only | toast                                          | inline                                         | inline                                         |
| 40101 | UNAUTHORIZED_ACCESS_TOKEN_EXPIRED            | auth-refresh        | production | none                                           | none                                           | none                                           |
| 40102 | UNAUTHORIZED_REFRESH_TOKEN_EXPIRED           | auth-session        | production | page · `login` · terminal                      | page · `login` · terminal                      | page · `login` · terminal                      |
| 40103 | UNAUTHORIZED_INVALID_CREDENTIALS             | auth-credential     | production | toast                                          | inline                                         | inline                                         |
| 40104 | UNAUTHORIZED_ACCOUNT_BANNED                  | auth-credential     | production | toast                                          | inline                                         | inline                                         |
| 40105 | UNAUTHORIZED_NO_PERMISSION                   | forbidden           | production | toast                                          | inline                                         | inline                                         |
| 40106 | UNAUTHORIZED_NO_ROLE_PERMISSION              | forbidden           | production | toast                                          | inline                                         | inline                                         |
| 40107 | UNAUTHORIZED_OAUTH_FAILED                    | auth-credential     | production | toast                                          | inline                                         | inline                                         |
| 40108 | UNAUTHORIZED_SIGNUP_BANNED                   | auth-credential     | production | toast                                          | inline                                         | inline                                         |
| 40109 | UNAUTHORIZED_DUPLICATE_AUTH                  | auth-session        | production | page · `login` · terminal                      | page · `login` · terminal                      | page · `login` · terminal                      |
| 40110 | UNAUTHORIZED_SIGNOUT_FAILED                  | auth-credential     | drill-only | toast                                          | inline                                         | inline                                         |
| 40111 | UNAUTHORIZED_BOT_VERIFY_FAILED               | captcha             | production | page · `not-allowed` · type=capjsTokenInvalid  | none                                           | none                                           |
| 40112 | UNAUTHORIZED_INVALID_SIGNATURE               | auth-signature      | production | none                                           | none                                           | none                                           |
| 40113 | UNAUTHORIZED_EXPIRED_SIGNATURE               | auth-signature      | production | none                                           | none                                           | none                                           |
| 40114 | UNAUTHORIZED_MFA_REQUIRED                    | mfa                 | production | page · `mfa-required`                          | inline                                         | inline                                         |
| 40115 | UNAUTHORIZED_MFA_VERIFY_FAILED               | mfa                 | production | page · `mfa-verified`                          | inline                                         | inline                                         |
| 40116 | UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED    | captcha             | production | modal · reopen-cap                             | none                                           | none                                           |
| 40117 | UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED        | captcha             | production | none                                           | none                                           | none                                           |
| 40118 | UNAUTHORIZED_ACCOUNT_LOCKED                  | account-lock        | production | page · `account-locked` · retry,logout         | page · `account-locked` · logout               | page · `account-locked` · logout               |
| 40119 | UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED | step-up             | production | none                                           | none                                           | none                                           |
| 40120 | UNAUTHORIZED_AUTHZ_VERSION_STALE             | auth-refresh        | production | none                                           | none                                           | none                                           |
| 40121 | UNAUTHORIZED_CLIENT_MISMATCH                 | auth-session        | production | page · `login` · terminal                      | page · `login` · terminal                      | page · `login` · terminal                      |
| 40122 | UNAUTHORIZED_CLIENT_NOT_ALLOWED              | capability          | production | toast                                          | inline                                         | inline                                         |
| 40123 | UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED        | auth-session        | production | page · `login` · terminal                      | page · `login` · terminal                      | page · `login` · terminal                      |
| 40124 | UNAUTHORIZED_RT_REUSE_DETECTED               | auth-session        | production | page · `login` · terminal                      | page · `login` · terminal                      | page · `login` · terminal                      |
| 40125 | UNAUTHORIZED_SESSION_KEY_REQUIRED            | auth-signature      | production | none                                           | none                                           | none                                           |
| 40126 | UNAUTHORIZED_SESSION_KEY_INVALID             | auth-signature      | production | none                                           | none                                           | none                                           |
| 40127 | UNAUTHORIZED_SESSION_KEY_REVOKED             | auth-session        | production | page · `login` · terminal                      | page · `login` · terminal                      | page · `login` · terminal                      |
| 40128 | UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID   | auth-signature      | production | toast                                          | inline                                         | inline                                         |
| 40129 | UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED        | auth-signature      | reserved   | none                                           | none                                           | none                                           |
| 40131 | UNAUTHORIZED_WECHAT_CODE_INVALID             | auth-wechat         | production | toast                                          | inline                                         | inline                                         |
| 40132 | UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED        | auth-wechat         | production | toast                                          | inline                                         | inline                                         |
| 40133 | UNAUTHORIZED_WECHAT_BINDING_CONFLICT         | auth-wechat         | production | toast                                          | inline                                         | inline                                         |
| 40134 | UNAUTHORIZED_WECHAT_PHONE_REQUIRED           | auth-wechat         | production | toast                                          | inline                                         | inline                                         |
| 40135 | UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID      | auth-wechat         | production | toast                                          | inline                                         | inline                                         |
| 40136 | UNAUTHORIZED_WECHAT_REALM_CONFLICT           | auth-wechat         | production | toast                                          | inline                                         | inline                                         |
| 40137 | UNAUTHORIZED_IDENTITY_REALM_CONFLICT         | auth-credential     | production | toast                                          | inline                                         | inline                                         |
| 40300 | FORBIDDEN                                    | forbidden           | production | toast                                          | inline                                         | inline                                         |
| 40400 | NOT_FOUND                                    | not-found           | production | toast                                          | inline                                         | inline                                         |
| 40401 | NOT_FOUND_DATA_NOT_FOUND                     | not-found           | production | toast                                          | inline                                         | inline                                         |
| 40402 | NOT_FOUND_ROUTE_NOT_FOUND                    | not-found           | drill-only | toast                                          | inline                                         | inline                                         |
| 40600 | NOT_ACCEPTABLE                               | forbidden           | drill-only | page · `not-allowed` · type=notAllowed         | inline                                         | inline                                         |
| 40601 | NOT_ACCEPTABLE_OS_UNSUPPORTED                | forbidden           | production | page · `not-allowed` · type=os                 | inline                                         | inline                                         |
| 40602 | NOT_ACCEPTABLE_BROWSER_UNSUPPORTED           | forbidden           | production | page · `not-allowed` · type=browser            | inline                                         | inline                                         |
| 40603 | NOT_ACCEPTABLE_IP_BLOCKED                    | forbidden           | production | page · `not-allowed` · type=ip                 | inline                                         | inline                                         |
| 40604 | NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED        | forbidden           | production | page · `not-allowed` · type=userAgent          | inline                                         | inline                                         |
| 40605 | NOT_ACCEPTABLE_DEVICE_UNSUPPORTED            | device              | production | page · `not-allowed` · type=device             | inline                                         | inline                                         |
| 40606 | NOT_ACCEPTABLE_DEVICE_LOCKED                 | device              | production | page · `device-locked` · refresh,logout        | page · `device-locked` · refresh,logout        | page · `device-locked` · refresh,logout        |
| 40607 | NOT_ACCEPTABLE_DEVICE_BANNED                 | device              | production | page · `device-blocked` · logout,clear-session | page · `device-blocked` · logout,clear-session | page · `device-blocked` · logout,clear-session |
| 40608 | NOT_ACCEPTABLE_BOT_DETECTED                  | forbidden           | production | page · `not-allowed` · type=notAllowed         | inline                                         | inline                                         |
| 40609 | NOT_ACCEPTABLE_SUSPICIOUS_REQUEST            | forbidden           | production | toast                                          | inline                                         | inline                                         |
| 40610 | NOT_ACCEPTABLE_BLACK_LIST_PATH_DETECTED      | forbidden           | production | toast                                          | inline                                         | inline                                         |
| 40666 | NOT_ACCEPTABLE_RISK_TOO_HIGH                 | forbidden           | drill-only | console                                        | console                                        | console                                        |
| 40667 | NOT_ACCEPTABLE_RISK_UNAVAILABLE              | forbidden           | production | toast                                          | inline                                         | inline                                         |
| 40800 | REQUEST_TIMEOUT                              | timeout             | drill-only | toast                                          | inline                                         | inline                                         |
| 42900 | TOO_MANY_REQUESTS                            | rate-limit          | production | page · `not-allowed` · type=tooManyRequests    | inline                                         | inline                                         |
| 42901 | TOO_MANY_REQUESTS_RATE_LIMITED               | rate-limit          | production | toast                                          | inline                                         | inline                                         |
| 50000 | INTERNAL_SERVER_ERROR                        | server-error        | production | toast                                          | inline                                         | inline                                         |
| 50001 | INTERNAL_SERVER_ERROR_DATABASE               | server-error        | production | toast                                          | inline                                         | inline                                         |
| 50002 | INTERNAL_SERVER_ERROR_CACHE                  | server-error        | production | toast                                          | inline                                         | inline                                         |
| 50003 | INTERNAL_SERVER_ERROR_MQ                     | server-error        | drill-only | toast                                          | inline                                         | inline                                         |
| 50300 | SERVICE_UNAVAILABLE                          | service-unavailable | production | toast                                          | inline                                         | inline                                         |
| 50301 | SERVICE_UNAVAILABLE_ENDPOINT_DOWN            | service-unavailable | production | toast                                          | inline                                         | inline                                         |
| 50302 | SERVICE_UNAVAILABLE_DEPENDENCY_DOWN          | service-unavailable | production | toast                                          | inline                                         | inline                                         |
| 50303 | SERVICE_UNAVAILABLE_MAINTENANCE              | service-unavailable | drill-only | toast                                          | inline                                         | inline                                         |
| 50400 | GATEWAY_TIMEOUT                              | timeout             | drill-only | toast                                          | inline                                         | inline                                         |
| 50500 | HTTP_VERSION_NOT_SUPPORTED                   | server-error        | drill-only | toast                                          | inline                                         | inline                                         |
