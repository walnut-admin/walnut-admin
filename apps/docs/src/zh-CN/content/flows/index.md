---
docType: flow
owner: auth
---

# 流程总览

> **定位**：跨端认证与设备流程的入口：一次流程怎么走、失败分支落到哪个错误码、三套端表现与证据在哪。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：现行协议与约束看 [签名与加密体系](/content/shared/sign)；码语义看 [错误码总览](/content/errors/)；流程正文以代码为准。**B2 错误码 UI / B3 影像在途**：本页把「当前事实」与「在途设计」分开标注。

## 读法：三套端

流程按**三套端**组织：**Web+Desktop 共用一套**、**小程序**、**APP**。三套端共享协议与错误码，不共享 UI：入口、弹层、路由、返回栈、静默策略各自实现，但**行为语义**必须一致。

流程页固定写法：结论与范围 → 状态机 / 时序 → 分支表（条件 / 三套端行为 / 错误码 / 证据）→ 三套端差异 → 未验 / 边界。骨架见 [文档模板](/content/start/templates)。

## 当前可读的过渡入口

| 主题                                                               | 现行入口                                                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 登录与会话全链（OPAQUE / OTP / OAuth / MFA / CAP / QR / loopback） | [登录与账号域](/content/backend/permissions/login-account)、[认证全链](/content/backend/modules/auth)   |
| 请求签名 v2 / v3 / v3-pre、step-up ticket、响应签名                | [签名与加密体系](/content/shared/sign)、[设备与请求安全](/content/backend/permissions/request-security) |
| 设备追踪、设备禁用 / 锁定 / 强制下线                               | [设备追踪](/content/shared/device)、[设备与请求安全](/content/backend/permissions/request-security)     |
| 失败分支落到哪个错误码                                             | [错误码总览](/content/errors/)                                                                          |
| 复跑步骤与证据                                                     | [测试总览](/content/testing/)                                                                           |

## 当前事实：认证与 step-up（摘要）

- **登录**：统一 OPAQUE（`opaque-v1`）、OTP、Google FedCM、GitHub / Gitee OAuth、中立 QR 同域确认、桌面 loopback；微信外部登录已取消（只保留基础 openid，默认关闭）。
- **请求签名**：v2 默认且唯一回退；v3（已登录 `sk1-`）/ v3-pre（admin/desktop 未登录 `pk1-`）已落盘，`SIGN_V3_MODE` 默认 `off`；`X-Sign-Version` 缺失 / 未知 → 40112；server legacy 已删。
- **step-up**：`40119` → `/security/sensitive/verify` → 一次性 `X-Sign-Ticket`（约 45s）→ 重放原请求；三套端均已采集验证码 / 验证方式。
- **会话终态**：`40102` 可带 `meta.revokeReason`；`40127` 终态（`rotation_in_progress` 作为例外不终态）；`40122` 能力拒绝保留会话。
- **错误码 UI**：`@walnut/error-presentation` 已建包；三端接线（B2）、设备禁用 / 锁定页、40102 原因、40117 CAP 回退**在途**——见 [错误码总览](/content/errors/)。

## 设备禁用 / 锁定流程（B2 在途） {#device-banned}

> **状态：设计定稿（B1），三端实现与证据在途（B2 / B3）**。以下「服务端事实」已成立；「目标流程 / 页面」是计划，不是已上线。

### 服务端事实（已成立）

- **封禁（ban）**：同事务写 `sys_device.banned=true`，撤销该设备**所有用户**的 RT（`deviceBanned`），after-commit 清会话 / 权限 / MFA 缓存，再断 socket；解禁不踢人。
- **锁定（lock）**：只写 `locked=true`，**不撤 RT**、不断 socket；DeviceGuard 每次请求在认证前拦截（ban 先于 lock）。
- **refresh 也被挡**：`POST /auth/refresh` 在锁定 / 封禁期间同样 40606 / 40607。
- **登录入口不是 DeviceFree**：被封设备连登录请求也会被 40607 挡（`DeviceFree` 只覆盖 capabilities / password-strength / signout / device.initial 等少量端点）。
- **`/system/device/initial` 不检查 banned / locked**，不能当「解禁探测」；解禁后的重新检测应由受保护请求 / 登录流程承担。
- **实时断线只有 admin 有 socket**：miniapp / mobile 只会在下一次 HTTP 请求或 refresh 撞 40607。

### 目标流程（设计；B2 在途）

```text
管理员在另一设备 ban / lock 该设备
  → 受害设备下一次 device-guarded 请求（或 refresh）收到 40607 / 40606
  → request 层 forbidden → 端 effects.onForbidden
  → Web+Desktop：router.replace(device-blocked / device-locked)
    miniapp：wx.reLaunch('/pages/device-blocked/index')（hidden，requiresAuth:false）
    mobile：router.replace({name:'device-blocked'})
```

| 项                        | 目标（B2）                                                                                                                                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device-blocked`（40607） | 标题「设备已被禁用」；说明「此设备已被管理员停用，暂时无法访问或登录」；脱敏设备编号（尾 4 位，显式点击才复制完整值）；主操作「退出登录」→ 清本地会话（不再发会循环的 signout API）→ 登录页带一次性 notice；次操作「联系管理员」；**不把「返回登录」当主按钮、不自动重试 / 重登** |
| `device-locked`（40606）  | 标题「设备已被锁定」；说明「管理员解锁后点重新检测即可恢复」；主操作「重新检测」→ Web reload / 回首页、miniapp `reLaunch` 首页、mobile `replace` 首页；次操作「退出登录」→ 登录页带 notice；**不自动重试、不自动清会话**（lock 未撤 RT，解锁后可恢复）                            |
| 触发                      | `createAdminEffectPorts().onForbidden` / miniapp / mobile 的 effects 先判 40606 / 40607 → 记录状态 + 路由，返回 true；其余走原 not-allowed / 页面逻辑                                                                                                                             |
| refresh 被拒              | 40607 同样进入 `onForbidden`；refresh 失败处理不把 40607 当 terminal（canonical 是 `forbidden`），保留会话判断交给设备页                                                                                                                                                          |
| 防循环                    | 登录页读一次性 `deviceBlocked` / `deviceLocked` notice；再次撞 40607 → 回专用页；banned 不提供重新检测；locked 的「重新检测」由受保护请求 / 首页守卫承担                                                                                                                          |
| 路由可达                  | Web：动态 auth route 允许已清 / 未登录到达；miniapp：hidden + `requiresAuth:false`；mobile：`beforeEach` 白名单允许 `session === null` 时进入                                                                                                                                     |
| 脱敏                      | 页面不显示完整 deviceId；截图 / 日志红线同样适用（尾 4 位 + 显式复制）                                                                                                                                                                                                            |
| 严禁                      | 不对 40606 / 40607 做 refresh / sign / deviceReset 自愈（`40605` 才走 deviceReset）；不伪造 UI / 不自动重登                                                                                                                                                                       |

**B2 验证点**：`resolveErrorPresentation(40607 / 40606)` → `device-blocked` / `device-locked`；`onForbidden` 并发两次只导航一次；Web E2E ban → 40607 → 设备页 → 退出 → 重新登录；unban / unlock 恢复；miniapp DevTools 与 mobile AVD；截图无完整 deviceId / token。

### 会话终态原因（设计；B2 在途）

- `40102 + meta.revokeReason` 需按原因展示：`rotate` 不提示被踢；`deviceBanned` 优先设备页；其余已知原因（被踢 / 角色停用 / 改密 / 版本升级等）登录页一次性 banner。
- request 侧小改（无 UI）：`SessionEndInput` / `SessionExpiredEvent` 增加可选 `meta` 并透传；`@walnut/error-presentation` 的 `describeSessionEndNotice(meta?, code?)` 产出文案；三端 effects 记录 + 登录页展示，登录成功清除。
- 现有 admin socket `force:quit` 倒计时弹窗保留；`40102 + meta` 是 socket 不可用时的兜底。

## 登录全流程：B3 证据单元（待录）

每个单元按「步骤 → 预期 UI / 分支 → 证据」记录；真实证据优先，未验写「未验」：

| 流程组                           | 关键分支                                                                   |
| -------------------------------- | -------------------------------------------------------------------------- |
| OPAQUE 登录 / 注册 / 忘记 / 改密 | 成功；口令错；CAP 触发；MFA 要求 / 验证；40117 CAP 过期重弹；40119 step-up |
| OTP（邮箱 / 短信）               | 发送 / 校验成功；过期 / 频控；注册关闭；MFA 后首登                         |
| OAuth（Google / GitHub / Gitee） | 成功；`400000` 取消；绑定冲突；新用户注册关闭                              |
| 扫码 / 桌面 loopback             | 展示二维码；已扫 / 已确认；过期；取消；同域矩阵拒绝；桌面深链 / 端口回退   |
| MFA / WebAuthn                   | 绑定；验证；备用码；恢复 / 防重放；40114 / 40115 落点                      |
| refresh / 登出 / 强制下线        | 轮换成功；40102 + revokeReason；设备页；终态回登录；登出清态               |
| 设备禁用 / 锁定                  | 40607 / 40606 → 专用页；退出 / 重新检测；防循环；脱敏                      |
| 请求签名 / 响应签                | 40112 / 40113 / 40126；40125–29 的 v3 自愈；40099 response-signature       |

## 媒体与证据约定（B3）

- 目录：`apps/docs/src/public/media/flows/<flow-id>/<step>-<surface>.png|mp4`；`surface` = `web` / `desktop` / `miniapp` / `mobile`；Web+Desktop 共用可标 `covers: web-desktop`，壳特有路径（loopback、深链）单独 `desktop`。
- 命名：全小写 + 连字符；禁止空格 / 中文文件名 / 时间戳后缀；alt 写「端 + 状态 + 场景」。
- 视频：evidence run 才录（默认 off），15–60 秒、≤5 MB / 段、配 poster；长流程拆段；脱敏后入库。
- 失败分支直接链到 [错误码总览](/content/errors/) 对应锚点；证据页只放索引 + 一句结论，整段日志留 report / gitignored。
- 未覆盖项必须列「未覆盖」表并进 B 线待办；不得用「暂无 UI」掩盖缺口。

## 本章将包含（A3 / B3 后）

| 页面            | 回答什么                                                                        |
| --------------- | ------------------------------------------------------------------------------- |
| `auth-login`    | 登录全流程：OPAQUE / OTP / OAuth / QR / loopback / MFA / CAP / refresh / logout |
| `device-banned` | 设备被禁用 / 被锁 / 强制下线：三套端表现、恢复动作与证据                        |
| `request-sign`  | 请求签名、step-up ticket、响应签校验的跨端流程                                  |
| 其它认证流程    | 按 B 线清单逐页补齐                                                             |

## 相关

[错误码总览](/content/errors/) ｜ [测试总览](/content/testing/) ｜ [签名与加密体系](/content/shared/sign) ｜ [权限与安全](/content/backend/permissions/) ｜ [ADR 索引](/content/adr/)
