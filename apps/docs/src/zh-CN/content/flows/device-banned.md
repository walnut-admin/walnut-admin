---
docType: flow
owner: auth
---

# 设备被禁用 / 锁定流程

> **定位**：管理员 ban / lock 一台设备后，**三套端**分别怎么落地、用户能做什么、怎么恢复、证据在哪。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：服务端事实以 DeviceGuard / `sys_device.banned|locked` 为准；用户侧表现由 `@walnut/error-presentation`（`40607 → device-blocked` / `40606 → device-locked`）决定；本页给流程 + 真实影像。错误码语义见 [错误码总览](/content/errors/)。

## 一句话结论

| 状态                     | 错误码                              | 落点                                                                            | 主操作                                                                           | 恢复                                     |
| ------------------------ | ----------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------- |
| 设备被**封禁**（banned） | `40607`                             | Web `/device-blocked`；miniapp `pages/device-blocked`；mobile `/device-blocked` | **退出登录**（只清本地，不再发会循环的 signout API）+ 联系管理员；**无重新检测** | 解禁后重新登录                           |
| 设备被**锁定**（locked） | `40606`                             | Web `/device-locked`；miniapp `pages/device-locked`；mobile `/device-locked`    | **重新检测**（仅用户点击）+ 退出登录 + 联系管理员                                | 解锁后点重新检测 → 回原路由；或退出重登  |
| 会话因设备封禁被撤       | `40102 + revokeReason=deviceBanned` | 同 banned → 设备页（**不**落登录页 banner）                                     | 同上                                                                             | 同上                                     |
| 设备页退出后             | —                                   | 登录页一次性原因 banner（`login-notice`）                                       | 重新登录                                                                         | 仍封禁 → 再次 40607 → 回设备页（防循环） |

## 服务端事实

- **封禁（ban）**：写 `sys_device.banned=true`，撤销该设备所有用户的 RT（`revokeReason=deviceBanned`），after-commit 清会话 / 权限 / MFA 缓存，再断 socket；解禁不踢人。
- **锁定（lock）**：只写 `sys_device.locked=true`，**不撤 RT**、不断 socket；DeviceGuard 每次请求在认证前拦截（**ban 先于 lock**）。
- **refresh 也会撞**：`POST /auth/refresh` 在锁定 / 封禁期间同样 `40606` / `40607`。
- **登录入口不是 DeviceFree**：被封 / 被锁设备连登录请求都会被挡；`/system/device/initial` 不检查 banned / locked，不能当解禁探测。
- **实时断线只有 Web+Desktop 有 socket**：miniapp / mobile 只会在下一次 HTTP 请求或 refresh 时撞 40607 / 40606。
- **页面的 `<deviceId>` 只显示脱敏值**（如 `d1_••••••cdef`）；完整值不入 URL / 日志 / 页面文本。native 的「复制设备编号」是显式用户动作。

## 流程

```mermaid
flowchart TD
  ADMIN["管理员 ban / lock<br/>sys_device.banned / locked"] --> HIT["设备下一次请求或 refresh<br/>收到 40607 / 40606"]
  HIT --> GUARD["DeviceGuard 拦截<br/>端 effects.onForbidden"]
  GUARD --> PAGE["设备页<br/>Web / miniapp / mobile 各自路由"]
  HIT -->|"40102 + deviceBanned"| PAGE
  PAGE -->|"退出登录"| CLEAR["清本地会话 → 登录页一次性原因 banner"]
  CLEAR -->|"仍封禁，重登"| HIT
  PAGE -->|"锁定态：重新检测"| RETRY["清设备页状态 → 回被拦路径重发请求"]
  RETRY -->|"仍锁：再次 40606"| PAGE
  ADMIN -->|"解锁 / 解禁"| UNLOCK["重新检测 / 重新登录"]
  RETRY -->|"已解锁"| OK["回原路由或首页"]
  UNLOCK --> OK
```

一句话：**封禁只有退出登录 + 联系管理员（无重新检测），锁定才有重新检测**；设备页退出后重登仍被挡 → 回设备页，不进入登录循环。

**防循环**：Web 用设备页守卫（设备态存在时任何导航都回设备页，含 Signout 的 200ms `/auth` 跳转）；miniapp 用 `reLaunch` + 1.5s 去抖 + 白名单路由；mobile 用 `replace` + 路由守卫白名单 + 在设备页时不 replace 登录页。banned 页不提供「重新检测」。

## Web+Desktop（真实采集）

采集方式：真实 stage 栈（3001/4173）；把本机设备的 `sys_device.banned|locked` 置真并清 `SYSTEM:DEVICE` 缓存（= 管理端 ban / lock 落库后的同一状态），由**真实 DeviceGuard** 拦截；未 mock 接口。脚本 `apps/e2e/tests/media/round13-media.spec.ts`。

### 设备封禁（40607）

| 步骤                                 | 影像                                                                                                      | 结果                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1. 封禁后重新加载 → 40607            | ![Web 设备封禁页](/media/round13/web-desktop/flows/device-banned/01-device-blocked-page.png)              | 落 `/device-blocked`；标题「设备已被禁用」；只有「退出登录 / 联系管理员」，**没有重新检测**；脱敏设备号 |
| 2. 点「退出登录」→ 登录页原因 banner | ![Web 封禁退出后登录页 banner](/media/round13/web-desktop/flows/device-banned/02-login-notice-banner.png) | `Signout(false)` 只清本地（不调会循环的 signout API）；登录页 `login-notice` 一次性 banner              |
| 3. 重登尝试 → 回设备页               | ![Web 重登仍被挡回设备页](/media/round13/web-desktop/flows/device-banned/03-relogin-back-to-blocked.png)  | 登录请求同样 40607 → 回 `/device-blocked`（不进入登录循环）                                             |
| 4. 解禁 → 重新登录                   | ![Web 解禁后重登首页](/media/round13/web-desktop/flows/device-banned/04-unbanned-relogin-home.png)        | 解禁后真实登录成功回首页                                                                                |

### 设备锁定（40606）

| 步骤                      | 影像                                                                                                      | 结果                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1. 锁定时重新加载 → 40606 | ![Web 设备锁定页](/media/round13/web-desktop/flows/device-locked/01-device-locked-page.png)               | 落 `/device-locked`；标题「设备已被锁定」；有「重新检测 / 退出登录 / 联系管理员」 |
| 2. 仍锁时点「重新检测」   | ![Web 重新检测仍锁](/media/round13/web-desktop/flows/device-locked/02-retry-still-locked.png)             | 目标页请求再次 40606 → 回 `/device-locked`；无自动重试 / 无死循环                 |
| 3. 解锁 → 重新检测        | ![Web 解锁后重新检测恢复](/media/round13/web-desktop/flows/device-locked/03-unlocked-retry-recovered.png) | 回到被拦路由 `/system/user`（被拦时的 returnTo），页面正常渲染                    |

> Desktop 与 Web 共用同一构建与页面（`web` surface）；真 Electron 壳的登录 / 首页证据见 [登录认证全流程](/content/flows/auth-login#web-desktop)。Desktop 壳的 ban / lock 未单独录（共用 UI，`covers: ['admin','desktop']`）。

## miniapp

采集方式：真 WeChat DevTools + 真后端 + 当前 HEAD 构建；DB 置 `banned|locked` 并清设备缓存 → 真 DeviceGuard → 真 `onForbidden` → `reLaunch` 设备页。脚本 `apps/e2e/scripts/round13-media/capture-miniapp.ts`。

| 步骤                          | 影像                                                                                                          | 结果                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 封禁 → `pages/device-blocked` | ![miniapp 设备封禁页](/media/round13/miniapp/flows/device-banned/01-device-blocked-page.png)                  | 独立页：设备已被禁用；退出登录 / 联系管理员 / 脱敏编号 |
| 退出 → 登录页原因 banner      | ![miniapp 设备封禁退出后登录页 banner](/media/round13/miniapp/flows/device-banned/02-login-notice-banner.png) | `deviceLoginNotice='blocked'` 一次性 banner            |
| 重登 → 回设备页               | ![miniapp 重登仍被挡](/media/round13/miniapp/flows/device-banned/03-relogin-back-to-blocked.png)              | 登录被 40607 挡 → 回设备页（防循环）                   |
| 解禁 → 重登                   | ![miniapp 解禁后重登首页](/media/round13/miniapp/flows/device-banned/04-unbanned-relogin-home.png)            | 回首页                                                 |
| 锁定 → `pages/device-locked`  | ![miniapp 设备锁定页](/media/round13/miniapp/flows/device-locked/01-device-locked-page.png)                   | 独立页：设备已被锁定；重新检测 / 退出 / 联系管理员     |
| 仍锁时重新检测                | ![miniapp 重新检测仍锁](/media/round13/miniapp/flows/device-locked/02-retry-still-locked.png)                 | 仍留在 `pages/device-locked`                           |
| 解锁 → 重新检测               | ![miniapp 解锁后恢复](/media/round13/miniapp/flows/device-locked/03-unlocked-retry-recovered.png)             | 回首页                                                 |

## mobile

采集方式：真 Android AVD（`emulator-5554`）+ 当前 HEAD 构建的 APK（`VITE_API_BASE_URL=http://10.0.2.2:3001/w/v1`）+ 真后端；`adb` 真实触摸 + WebView CDP 读取 DOM；DB 置 banned/locked 并清设备缓存 → 真实 DeviceGuard → `router.replace` 设备页。脚本 `apps/e2e/scripts/round13-media/capture-mobile.ts`。

| 步骤                     | 影像                                                                                                        | 结果                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 封禁 → `/device-blocked` | ![mobile 设备封禁页](/media/round13/mobile/flows/device-banned/01-device-blocked-page.png)                  | 独立页：设备已被禁用；退出登录 / 联系管理员 / 脱敏编号 |
| 退出 → 登录页原因 banner | ![mobile 设备封禁退出后登录页 banner](/media/round13/mobile/flows/device-banned/02-login-notice-banner.png) | 登录页 `login-notice` 一次性 banner                    |
| 重登 → 回设备页          | ![mobile 重登仍被挡](/media/round13/mobile/flows/device-banned/03-relogin-back-to-blocked.png)              | 登录请求 40607 → 回 `/device-blocked`                  |
| 解禁 → 重登              | ![mobile 解禁后重登首页](/media/round13/mobile/flows/device-banned/04-unbanned-relogin-home.png)            | 回 `#/home`                                            |
| 锁定 → `/device-locked`  | ![mobile 设备锁定页](/media/round13/mobile/flows/device-locked/01-device-locked-page.png)                   | 独立页：设备已被锁定；重新检测 / 退出 / 联系管理员     |
| 仍锁时重新检测           | ![mobile 重新检测仍锁](/media/round13/mobile/flows/device-locked/02-retry-still-locked.png)                 | 仍留在 `/device-locked`                                |
| 解锁 → 重新检测          | ![mobile 解锁后恢复](/media/round13/mobile/flows/device-locked/03-unlocked-retry-recovered.png)             | 回 `#/home`                                            |

## 已知边界 / 未采集

- **`40102 + revokeReason=deviceBanned` 落设备页**：由 admin / native 单测覆盖（`error-presentation` 适配 + 设备页状态）；此处真实采集用 40607 / 40606 触发设备页，未单独走 RT 撤销后的 40102 设备页路径。
- **`40605` 自愈失败 → `/not-allowed?type=device`**：后续③已采（`source: injected-response`）——真实列表请求注入 40605 → 应用自己的 deviceReset 重打 `/system/device/initial`（注入 50301 失败）→ 自愈失败回落 `onForbidden` → `/not-allowed?type=device`。截图见 [影像归档 · 后续③](/content/errors/evidence#web-final)（`web-desktop/errors/40605-not-allowed-device-self-heal-failed.png`），页面顶端同时有失败链真实 toast（未 P 图）。
- **native 的「复制设备编号 / 联系管理员」**：页面有按钮；截图未点开弹窗 / 剪贴板（剪贴板在 WebView 里依赖安全上下文，未真机验证）。
- **Desktop 壳的 ban / lock**：未单独录（共用 Web UI）。
- 影像索引 / 脱敏 / 重录步骤见 [错误码影像归档](/content/errors/evidence) 与 `apps/docs/src/public/media/round13/README.md`。

## 相关

[流程总览](/content/flows/) ｜ [登录认证全流程](/content/flows/auth-login) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [错误码总览](/content/errors/) ｜ [错误码影像归档](/content/errors/evidence) ｜ [90 码 × 三套端矩阵](/content/errors/matrix) ｜ [设备追踪](/content/shared/device) ｜ [设备与请求安全](/content/backend/permissions/request-security)
