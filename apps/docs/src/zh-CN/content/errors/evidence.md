---
docType: error-code
owner: auth
---

# 错误码影像归档

> **定位**：三套端（Web+Desktop / miniapp / mobile）的**认证流程 + 错误码效果**真实影像入口：哪张图对应哪个码 / 流程、行为是什么、哪些没采到及原因。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：行为以 [90 码 × 三套端矩阵](/content/errors/matrix) 为准；本页只放证据与说明。**未采集 ≠ 已通过**——缺的列在 [未采集清单](#gaps)，不伪造 UI。
> **机器索引**：`/media/round13/index.json`（schema `round13-evidence-v1`：`code / surface / behavior / files / sha256 / status / sourceRun`）；用 `apps/e2e/scripts/round13-media/build-media-index.ts` 生成与校验。

## 覆盖速览 {#coverage}

| 端          | 已采证据                                                                                                                                   | 已采到的错误码                                                                                  | 说明                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Web+Desktop | 登录页 / 首页 / 数据页 / 重登；设备封禁 4 步 + 设备锁定 3 步；`40103` `40102` `40118` `40119` `40116` `40117`；`/not-allowed` 4 个补齐 key | `40102` `40103` `40116` `40117` `40118` `40119` `40606` `40607`（+ 4 个 not-allowed type 页面） | 真实 stage 栈（3001/4173）；Desktop 壳登录 / 首页复用真 Electron 证据 |
| miniapp     | 登录 / MFA / 首页 / 签名恢复（真 DevTools）；设备封禁 4 步 + 设备锁定 3 步；`40102 userKickOther` banner；设备页白屏 bug 修复后复采        | `40102` `40606` `40607`（+ 登录流程截图）                                                       | 真 WeChat DevTools 9421 + 真后端；F2 修复后复采（`miniapp/errors/`）  |
| mobile      | 登录 / MFA / 首页 / 资料 / 签名恢复（真 AVD）；设备封禁 4 步 + 设备锁定 3 步；`40102 userKickOther` banner                                 | `40102` `40606` `40607`（+ 登录流程截图）                                                       | 真 AVD `emulator-5554` + 真 APK（当前 HEAD 构建）+ 真后端             |

> 影像合计 **50 张 / 11 个码**（Web+Desktop 23 / miniapp 13 / mobile 14；另有 4 个 `/not-allowed` type 页面映射）。68 个「有 UI」的生产码按矩阵**默认 context** 的 `ui` 列统计：已采 9 个（含 3 个 `/not-allowed` 页面渲染）；其余 **59 个**参数 / 业务 toast / inline 码共用同一组件，未逐个截屏（`coverage.uiRequiredNotCaptured`），列在 [未采集清单](#gaps)（不是缺失实现）。**仅变体有 UI** 的码（`40117` `stage=cap-refresh-failed`、`40119` 带 `challengeId`）不在该 68 码内，两者均已采（见下表）。`drill-only` 10 码见下，不伪造 UI。

来源 run（`index.json.sourceRun`）：`round13-media-web`（`apps/e2e/tests/media/round13-media.spec.ts`，default profile 3001/4173）、`round13-media-miniapp`（`apps/e2e/scripts/round13-media/capture-miniapp.ts`）、`round13-media-mobile`（`apps/e2e/scripts/round13-media/capture-mobile.ts`）、`round12-v3-full`（既有真栈登录 / MFA / 首页 / 签名恢复）。

## Web+Desktop

### 登录认证流程 {#web}

| 步骤             | 影像                                                                               | 行为 / 来源                                                         |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 登录页           | ![Web 登录页](/media/round13/web-desktop/flows/login/01-login-page.png)            | `/auth`：账号 + 密码表单；真实 OPAQUE 登录                          |
| 登录成功 → 首页  | ![Web 首页](/media/round13/web-desktop/flows/login/02-home-after-login.png)        | CAP + TOTP 通过 → 默认布局；侧边栏来自 `/auth/permissions`          |
| 数据页           | ![Web 数据页](/media/round13/web-desktop/flows/login/03-data-page.png)             | 登录后受保护页面（`v3-e2e-full` 真栈，`web/off`）                   |
| 登出后重登       | ![Web 重登后首页](/media/round13/web-desktop/flows/login/04-after-relogin.png)     | 登出 → 登录页 → 重登回首页（`v3-e2e-full`，`web/off`）              |
| Desktop 壳首页   | ![Desktop 壳首页](/media/round13/web-desktop/flows/login/desktop-shell-home.png)   | 真 Electron 内 UI 登录（`AT ct=admin-desktop`，`v3-e2e-full`）      |
| Desktop 壳数据页 | ![Desktop 壳数据页](/media/round13/web-desktop/flows/login/desktop-shell-data.png) | 壳内 `/system/user`；loopback 改写 `x-client-type`（`v3-e2e-full`） |

### 设备封禁 40607 → `/device-blocked`

| 步骤                     | 影像                                                                                                      | 行为                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 封禁后重新加载 → 40607   | ![Web 设备封禁页](/media/round13/web-desktop/flows/device-banned/01-device-blocked-page.png)              | 真实 DeviceGuard 拦截 → `/device-blocked`：退出登录 / 联系管理员；**无重新检测**；脱敏设备号 |
| 退出 → 登录页原因 banner | ![Web 封禁退出后登录页 banner](/media/round13/web-desktop/flows/device-banned/02-login-notice-banner.png) | `Signout(false)` 只清本地 → 登录页 `login-notice` 一次性 banner                              |
| 重登 → 回设备页          | ![Web 重登仍被挡](/media/round13/web-desktop/flows/device-banned/03-relogin-back-to-blocked.png)          | 登录请求 40607 → 回 `/device-blocked`（防循环）                                              |
| 解禁 → 重登              | ![Web 解禁后重登首页](/media/round13/web-desktop/flows/device-banned/04-unbanned-relogin-home.png)        | 解禁后真实登录成功回首页                                                                     |

### 设备锁定 40606 → `/device-locked`

| 步骤                   | 影像                                                                                              | 行为                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 锁定后重新加载 → 40606 | ![Web 设备锁定页](/media/round13/web-desktop/flows/device-locked/01-device-locked-page.png)       | `/device-locked`：重新检测 / 退出登录 / 联系管理员 |
| 仍锁时「重新检测」     | ![Web 重新检测仍锁](/media/round13/web-desktop/flows/device-locked/02-retry-still-locked.png)     | 再次 40606 → 留在 `/device-locked`；无自动重试     |
| 解锁 → 重新检测        | ![Web 解锁后恢复](/media/round13/web-desktop/flows/device-locked/03-unlocked-retry-recovered.png) | 回被拦路由 `/system/user`                          |

### 错误码 / 交互

| 码 / 场景                                       | 影像                                                                                                  | 行为（真实采集）                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `40103` 口令错                                  | ![Web 40103](/media/round13/web-desktop/errors/40103-wrong-password.png)                              | 登录页 toast（服务端 `msg`）；随后正确口令可继续登录                                                                 |
| `40102` + `revokeReason=updatePass`             | ![Web 40102 updatePass banner](/media/round13/web-desktop/errors/40102-revoked-updatePass-banner.png) | 无 socket 端：改密后下一次请求 → 40101 → refresh 40102 + meta → 登录页一次性 banner                                  |
| `40118` 账号锁定                                | ![Web 40118 /lock](/media/round13/web-desktop/errors/40118-account-locked-lock-page.png)              | 本机 `sys_user_device.locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → 复用 `/lock` + `AccountLockBanner`          |
| `40119` step-up                                 | ![Web 40119 VerifyAuth](/media/round13/web-desktop/errors/40119-step-up-verify-dialog.png)            | 设备管理页锁定设备 → 40119 → `VerifyAuth` 弹窗（TOTP）→ 带 ticket 重放 20000                                         |
| `40116` CAP 交互弹窗                            | ![Web 40116 CAP 弹窗](/media/round13/web-desktop/errors/40116-cap-interaction-modal.png)              | 清风险 / CAP 缓存后导航 → 40116 → `cap-widget` 弹窗 → 求解 → 同一请求重放 20000                                      |
| `40117` CAP 刷新失败回退                        | ![Web 40117 回退 CAP 弹窗](/media/round13/web-desktop/errors/40117-cap-refresh-fallback.png)          | 低风险设备清 CAP 凭据 → 真实 40117 → 阻断 `/security/cap/**` 使无感刷新失败 → 回退交互 `cap-widget` → 求解重放 20000 |
| `42900` → `/not-allowed?type=tooManyRequests`   | ![not-allowed tooManyRequests](/media/round13/web-desktop/errors/not-allowed-tooManyRequests.png)     | **页面渲染**（合法 `?type=` 直达）；文案 key 已补齐                                                                  |
| `40111` → `/not-allowed?type=capjsTokenInvalid` | ![not-allowed capjsTokenInvalid](/media/round13/web-desktop/errors/not-allowed-capjsTokenInvalid.png) | **页面渲染**（同上）；触发链见单测 / API spec                                                                        |
| `/not-allowed?type=riskTooHigh`                 | ![not-allowed riskTooHigh](/media/round13/web-desktop/errors/not-allowed-riskTooHigh.png)             | **页面渲染**（补齐文案 key）；集中表暂无默认码映射到此 type（`40666` 是 log-only reserved），仅采页面                |
| `40604` → `/not-allowed?type=userAgent`         | ![not-allowed userAgent](/media/round13/web-desktop/errors/not-allowed-userAgent.png)                 | **页面渲染**（同上）                                                                                                 |

> `/not-allowed` 4 张图是页面渲染证据（合法受控 type 直达），**不冒充**「服务端 forbidden → notAllowedType」触发链；其中 `riskTooHigh` 集中表暂无默认码映射，仅采补齐后的页面渲染。映射由 `@walnut/error-presentation` 单测 + 既有 `guard-matrix` E2E 覆盖。触发链未单独录像。

## miniapp

| 步骤                           | 影像                                                                                              | 行为                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 登录页                         | ![miniapp 登录页](/media/round13/miniapp/flows/login/01-login.png)                                | `pages/login/index`（验证码 / 密码）                                          |
| MFA 步骤                       | ![miniapp MFA](/media/round13/miniapp/flows/login/02-mfa-step.png)                                | 真实 TOTP 后进首页                                                            |
| 首页                           | ![miniapp 首页](/media/round13/miniapp/flows/login/03-home.png)                                   | 登录成功                                                                      |
| 签名恢复页                     | ![miniapp 恢复页](/media/round13/miniapp/flows/login/04-sign-recovery-mfa.png)                    | 旧钥丢失 → `pages/sign-recovery` 内联 MFA（`v3-e2e-full` R2-B）               |
| 恢复完成                       | ![miniapp 恢复完成](/media/round13/miniapp/flows/login/05-sign-recovery-done.png)                 | 重置后重新握手                                                                |
| `40102` + `userKickOther`      | ![miniapp 40102 banner](/media/round13/miniapp/errors/40102-revoked-userKickOther-banner.png)     | 服务端修复后真 DevTools 复采：登录页一次性原因 banner（「已在其他设备登录」） |
| 40607 → `pages/device-blocked` | ![miniapp 设备封禁页](/media/round13/miniapp/flows/device-banned/01-device-blocked-page.png)      | 独立页：退出登录 / 联系管理员 / 脱敏编号                                      |
| 退出 → 登录页 banner           | ![miniapp 封禁退出 banner](/media/round13/miniapp/flows/device-banned/02-login-notice-banner.png) | `deviceLoginNotice='blocked'` 一次性 banner                                   |
| 重登 → 回设备页                | ![miniapp 重登仍被挡](/media/round13/miniapp/flows/device-banned/03-relogin-back-to-blocked.png)  | 登录被 40607 挡 → 回设备页                                                    |
| 解禁 → 重登                    | ![miniapp 解禁后首页](/media/round13/miniapp/flows/device-banned/04-unbanned-relogin-home.png)    | 回首页                                                                        |
| 40606 → `pages/device-locked`  | ![miniapp 设备锁定页](/media/round13/miniapp/flows/device-locked/01-device-locked-page.png)       | 独立页：重新检测 / 退出 / 联系管理员                                          |
| 仍锁时重新检测                 | ![miniapp 重新检测仍锁](/media/round13/miniapp/flows/device-locked/02-retry-still-locked.png)     | 仍留在锁定页                                                                  |
| 解锁 → 重新检测                | ![miniapp 解锁后恢复](/media/round13/miniapp/flows/device-locked/03-unlocked-retry-recovered.png) | 回首页                                                                        |

> miniapp 设备页首采时整页空白（wevu 页面数据代理 + 冻结 resolution 的 P0 渲染 bug）；修复（`readPlainView` 浅拷贝）并重建/复采后为上方有效 UI。`40102` 原因 banner 在服务端 origin guard 修复后已真 DevTools 复采（见上表与 F2）。详见 [发现并修复的问题](#findings)。

## mobile

| 步骤                      | 影像                                                                                            | 行为                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 登录页                    | ![mobile 登录页](/media/round13/mobile/flows/login/01-login-page.png)                           | `/login`（手机 / 邮箱验证码、密码）；测试占位号码已遮盖（banner 图除外，见脱敏说明） |
| MFA 步骤                  | ![mobile MFA](/media/round13/mobile/flows/login/02-mfa-step.png)                                | 真实 TOTP 后 `#/home`                                                                |
| 首页                      | ![mobile 首页](/media/round13/mobile/flows/login/03-home-after-login.png)                       | 登录成功                                                                             |
| 资料页                    | ![mobile 资料页](/media/round13/mobile/flows/login/04-profile-loaded.png)                       | 登录态读 `/system/user/me/profile`                                                   |
| 签名恢复                  | ![mobile 恢复页](/media/round13/mobile/flows/login/05-sign-recovery-attempt.png)                | `/sign-recovery` 重置入口                                                            |
| 恢复完成                  | ![mobile 恢复完成](/media/round13/mobile/flows/login/06-sign-recovery-done.png)                 | 重置并重新登记                                                                       |
| 40607 → `/device-blocked` | ![mobile 设备封禁页](/media/round13/mobile/flows/device-banned/01-device-blocked-page.png)      | 独立页：退出登录 / 联系管理员 / 脱敏编号                                             |
| 退出 → 登录页 banner      | ![mobile 封禁退出 banner](/media/round13/mobile/flows/device-banned/02-login-notice-banner.png) | `login-notice` 一次性 banner                                                         |
| 重登 → 回设备页           | ![mobile 重登仍被挡](/media/round13/mobile/flows/device-banned/03-relogin-back-to-blocked.png)  | 登录被 40607 挡 → 回设备页                                                           |
| 解禁 → 重登               | ![mobile 解禁后首页](/media/round13/mobile/flows/device-banned/04-unbanned-relogin-home.png)    | 回 `#/home`                                                                          |
| 40606 → `/device-locked`  | ![mobile 设备锁定页](/media/round13/mobile/flows/device-locked/01-device-locked-page.png)       | 独立页：重新检测 / 退出 / 联系管理员                                                 |
| 仍锁时重新检测            | ![mobile 重新检测仍锁](/media/round13/mobile/flows/device-locked/02-retry-still-locked.png)     | 仍留在 `/device-locked`                                                              |
| 解锁 → 重新检测           | ![mobile 解锁后恢复](/media/round13/mobile/flows/device-locked/03-unlocked-retry-recovered.png) | 回 `#/home`                                                                          |
| `40102` + `userKickOther` | ![mobile 40102 banner](/media/round13/mobile/errors/40102-revoked-userKickOther-banner.png)     | 登录页一次性原因 banner（测试占位号码已脱敏）                                        |

## 发现并修复的问题 {#findings}

### F1（P0，已修）：miniapp 设备页整页空白

- **现象**：真 DevTools 下 `pages/device-blocked` / `pages/device-locked` 只剩导航标题，正文空白；appservice console 报 `TypeError: 'get' on proxy: property 'copy' is a read-only and non-configurable data property on the proxy target …`。40607 链路本身通（登录页原因 banner 正常）；mobile 同流程正常。
- **根因**：设备页把 resolver 的**深度冻结** `resolution`（`copy` 只读不可配置）放进 `ref(read…View())`，wevu 的页面数据代理读取冻结属性触发 proxy invariant；换 `shallowRef` 仍不够（页面数据仍会被代理）。
- **修复**：页面改为 `readPlainView()` **浅拷贝原始字段 + 文案**（`copy: { ...raw.resolution.copy }`）进页面状态，不再持有冻结对象 —— `apps/miniapp/src/pages/device-blocked/index.vue`、`device-locked/index.vue`；mobile 两个 views 同步改 `shallowRef`。`types:check` 通过，重建 miniapp（`mangle:false`，1940.2 KB）并重启 DevTools 复采。
- **复验**：设备页由空白（约 10 KB）变为完整页面（67 KB / 72 KB）；`device-blocked` / `device-locked` 与两次「重新检测」全部真实通过（见上方 miniapp 表与 `miniapp-capture-*.log`）。

### F2（已修 + 已真端复采）：miniapp `40102 + userKickOther` 未显示原因 banner

- **现象**：撤 RT 墓碑 + 清 `AUTH:SESSIONS` 后下一次请求 → 落登录页但 `sessionEndNotice=null`、`loginNotice=null`；**mobile 同注入**可正常显示 banner。
- **根因**：不是 miniapp 映射 / 状态问题。DevTools 抓包显示 miniapp 的 refresh 请求被服务端 `AuthRequestOriginGuard` 以 **40000 cross-site** 拒绝（`servicewechat` Referer 不在 allowlist；原生豁免要求 RT 行未撤销，而 `userKickOther` 注入恰是 revoked）→ 到不了 `JwtRefreshGuard` 的 40102 + `meta`，客户端按刷新失败清态回登录。
- **修复**：`AuthRequestOriginGuard` 仅对原生 refresh 通道（header / body RT + 合法 `x-device-id` + RT 行 `clientType ∈ {miniapp, mobile-app}`，**含 revoked**）放行 origin；不签发 token，随后仍由 `JwtRefreshGuard` 返回 40102 + `meta`；web / cookie 跨站、无 / 错 deviceId、非 native clientType 仍 40000。origin guard 单测 25 passed（+7 正反）；miniapp 回归 77 files / 781 tests（含 `40101 → refresh 40102 + userKickOther` 完整拦截器链）。
- **复验**：重建 `dist-stage` 后真 WeChat DevTools 复采通过 —— `miniapp/errors/40102-revoked-userKickOther-banner.png`（登录页一次性原因 banner「已在其他设备登录」），后端不再对该 refresh 返回 40000 origin-guard；影像索引 50 items / miniapp 13。Web `40102 updatePass` 与 mobile `40102 userKickOther` 已有真实 banner。

## 未采集清单（如实） {#gaps}

| 范围        | 未采集                                                                                                         | 原因                                                                   | 替代证据                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Web+Desktop | `40109` / `40121` / `40123` / `40124` / `40127` 各自原因 banner；socket `force:quit` 登录页 banner             | 未逐个触发（`40102 updatePass` 已真采）；socket 强踢有既有 journey E2E | `session-end` 单测 + `journey/force-quit.spec.ts`                              |
| Web+Desktop | `40099 + response-signature`、`40122`、`40125–40129` 自愈网络序列                                              | v3 默认 off；需指定环境或触发注入                                      | 单测 / API spec / `v3-e2e-full` 报告                                           |
| Web+Desktop | `40111`、`42900` 的**触发链**（非页面渲染）                                                                    | 需构造 CAP 凭据形态 / 限流桶；此处只采 `/not-allowed` 页面渲染         | `risk/cap.spec.ts`、`guard-matrix` API spec                                    |
| Web+Desktop | `40114` / `40115` MFA 路由页；MFA 首次绑定                                                                     | 登录流程中已走真实 MFA，但未单独截 `/mfa-required` / `/mfa-verified`   | `journey/mfa-totp-bind.spec.ts` + 端单测                                       |
| Web+Desktop | `40601–40605`、`40608`、`40610` 的 `/not-allowed` 各 type；`40605` 自愈失败                                    | 复用同一 NotAllowed 组件；此处采 4 个补齐 key                          | 组件单测 + `guard-matrix`                                                      |
| miniapp     | `40118`、`40119`、`40114/40115` 落点；`40102` 其它 `revokeReason`（`userKickOther` 已采）                      | 采集窗口优先设备页 / 登录；未在 DevTools 触发锁定 / step-up 分支       | 端单测；Web 有 40118 / 40119 / 40102；miniapp / mobile 有 userKickOther banner |
| mobile      | `40118` 账号锁定页、`40119` step-up 页、`40114/40115` MFA 落点                                                 | 采集窗口优先设备页与 40102；未在 AVD 触发锁定 / step-up 分支           | 端单测 / 构建；Web 有 40118 / 40119 影像                                       |
| 三端        | OAuth（Google/GitHub/Gitee）、QR 跨端、Desktop loopback 一键登录、WebAuthn、OTP 登录、注册 / 忘记 / 改密全流程 | 需外部 OAuth / 第二设备 / 真实认证器；不在当前采集窗口                 | `v3-e2e-full` 报告、既有 journey E2E；登录主链已采                             |
| 三端        | 视频（mp4/webm）                                                                                               | 全部用真实截图 + 网络 / 行为说明；未录视频（不做无用转码 / 体积）      | 截图 + `capture-log.json`                                                      |

**其余「有 UI」的生产码**（参数 / 业务 / 服务端 toast / inline 类共 **59 个**，见 `index.json` 的 `coverage.uiRequiredNotCaptured`）未逐个截屏：它们复用同一 toast / 页内提示组件（代表证据：`40103` toast、`not-allowed` 页），行为由 [90 码 × 三套端矩阵](/content/errors/matrix) 与端单测覆盖。**不把「未单独截图」写成「无 UI」**。

**`drill-only` 10 码**：`40100 40110 40402 40600 40666 40800 50003 50303 50400 50500` 无生产 throw（`40666` 风险过高只升级 CAP），只能 ErrorMap 演练；**不建 UI 影像**，矩阵里标 `drill-only`。`40666` 在 Web/native 都是仅 console。

## 脱敏与校验

- **脱敏**：无 token / 密码 / 验证码 / 真实邮箱手机 / 完整 deviceId / 密钥 / 内网 IP；mobile 登录页主截图的测试占位号码已遮盖；`40102` banner 图中该测试占位号可见（公开测试号 `13800138000`，非真实 PII）；`capture-log.json` 只记 envelope `code` / `msg` 与界面文案（元数据在 `verification-artifacts/.../media/raw/**`，不入文档站）。
- **人工复核**：逐张看过 login / MFA / device 页 / 错误页截图；`/media/round13/index.json` 记录每个文件的 `sha256` / `bytes`；引用的文件都存在（`build-media-index.ts` 校验）。
- **可复跑**：见 `/media/round13/README.md` 与 `apps/e2e/scripts/round13-media/`；`media` project 只在 `--project=media` 显式注册，常规 E2E / CI 不带采集。
- **真实机制**：40606 / 40607 为 DB 真值 + 清缓存后由真实 DeviceGuard 拦截（非 mock）；40102 为管理员改密真实 revoke（Web） / RT 墓碑 + 清会话（mobile `userKickOther`）；40118 为 DB 锁定 + 清缓存后真实 LockGuard；40119 为真实 sensitive 守卫；40116 / 40117 为真实 CAP 守卫（40117：清 CAP 凭据但保留已处理风险标记 → 真实 40117；阻断 `/security/cap/**` 让无感刷新失败 → 回退交互 cap-widget → 求解重放）。

## 相关

[错误码总览](/content/errors/) ｜ [90 码 × 三套端矩阵](/content/errors/matrix) ｜ [流程总览](/content/flows/) ｜ [登录认证全流程](/content/flows/auth-login) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [测试总览](/content/testing/)
