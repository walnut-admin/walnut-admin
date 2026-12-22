---
docType: roadmap
owner: lead
---

# 桌面端（desktop）路线图

> **当前事实**：desktop 共用 admin 构建，因此继承请求签 v3-only（已认证 `sk1-` / 未登录与 MFA-pending `pk1-` 的 v3-pre；无版本模式、无 v2 回退，40129 reserved）与响应签 v3-only（`resp-v3`；`auth.response-sign.runtime` 1.5.0 只有 `errorShell` / `anonymous` / `signFree` / `extraPaths`）、设备身份 SDK 三端收编与错误码表现层（三端已接；设备页 / 40102 / 40117 / 40118 / 40119）。真 Electron 壳登录 / 数据页 E2E 已跑；安装包 / 自动更新 / LNA / SmartScreen 仍是人工门禁。详见 [签名与加密体系](/content/shared/sign)、[SDK 消费矩阵](/content/shared/sdk-consumption) 与 [路线图总览](./index)。

> **定位**：`apps/desktop` Electron 薄壳的载体路线图。壳加载 admin 构建产物，承载既有登录协议；
> 它不复制业务面。**2026-12-16 实现（ADR 0043）**：`admin-desktop` 允许域已扩为
> `admin + app`（与 admin-web 同样双域），并接入标准 cap.js。
> 共享前置与 realm / clientType 口径见 [路线图总览](./index.md)。
>
> **状态**：进行中（2026-12-17 最终同步）。壳、固定端口 loopback、深链、设备密钥、服务端签名摘要与
> 原生确认链路已落地；Round 2 本地提交已实现 QR 深链支持（`qr/confirm#t=` 内存槽、去重、bootstrap
> 前排队、登录后接续确认页，`6d9525b7` / `65936b1d`，未 push）；双 realm、统一 OPAQUE 与标准 CAP
> 已实现（`6c75064b` / `179358` / `179359`，未 push）；**D4b loopback 探测 UI / 只读诊断面 / 兜底页修复
> 已实现**（2026-12-17，ADR 0049）；真实 Chromium / Windows LNA 权限弹窗、OS 深链 / 托盘 / SmartScreen
> 及真实自动更新首 tag 验证仍是外部人工门禁。K7a / K7b / K7c 已完成；K7c 不改变桌面壳协议。
>
> **一句话判断**：桌面端的「深链一键登录 + D4b 渐进增强 + 双域 + 标准 CAP」工程已闭环（含 2026-12-17 最新
> NSIS 0.2.8 实际安装到 `D:\walnut-verify\installed-final`、loopback `47822` 与诊断页实测）；剩下的是真实更新首 tag、OS / LNA /
> SmartScreen 人工验收与分发收口；壳保持薄，不要重写登录协议，也不要在壳里新造会话或权限判定。
>
> **Round12 时点记录（历史快照；当前口径见本页顶部）**：desktop 共用 `apps/admin/dist`，因此 **v3 已登录请求**、**pre-auth 未登录 `v3-pre` / `pk1-`** 与 **错误码表现层（三端已接）** 随 admin 构建继承（`x-client-type` 仍由 loopback 纠正为 `admin-desktop`）；desktop 不独立依赖 SDK、不单独接 `session-key-sdk`。真 Electron 壳登录 / 数据页 E2E 已跑；桌面安装包 / loopback 深链 / 自动更新 / SmartScreen 仍是人工门禁；不能把 admin 单测 / Web 真实 HTTP 证据写成「桌面安装版已验证」。详见 [Round12 验证快照](../reports/round12-v3-validation.md)。
>
> **2026-12-19 Round5 追记**：**RSA 四端复核确认只有 Web / Desktop 走设备 RSA + 浏览器签名 + 字段级信封**，miniapp / mobile 走 TLS + per-session `signKey`；desktop 复用 admin 产物，无第二套 RSA 代码（[四端覆盖矩阵](/content/shared/sign)）。admin 侧已**删除旧装 RSA 迁移 / 开关 / 旧 PEM 双读**，只保留新装 non-extractable 唯一路径（`479026ec`）；**R1 已落地**（`2d0f8b16`：`/security/sign/initial`、`/security/sign/aes-key`、`/security/rsa/public-key` 收窄 `admin-web` / `admin-desktop` + 非 AuthFlow Public 声明端 enforce；desktop 的 loopback `x-client-type: admin-desktop` 在允许集内）；**R1b 候选** `/auth/keys`、`/shared/ali/sts`；锁屏 `@DecryptRequest` 不盲目收窄；`x-client-type` 仍是自报、R2 匿名公钥覆盖不变；R2–R4 保留，**未单独跑真实 desktop E2E**。Round5 三段录屏包含 desktop（24.93s，[视频页](../monorepo/four-end-video-demos.md)）；**真实多标签 / 真实后端新装唯一路径 E2E、真实安装版完整登录回归、自动更新 / SmartScreen 仍为未做 / 人工门禁**（win-unpacked ≠ 安装版）。
>
> **2026-12-19 Round6 追记**：**「只有 Web / Desktop 有设备 RSA」已被 Round6 取代** —— native 四端统一 browser-only（设备 RSA + PoP + `/aes-key` + 浏览器式 HMAC，旧 `signKey` 退役）；R1 的收窄已放开为四端开放；R2 PoP（`challenge` + `initial`）、R1b 同 controller 跨 realm（`/auth/keys` → `app:shared:vendor:keys`，默认拒绝）、R4 锁屏 strict 信封已落地；`exportKey` 统一为客户端加密根（服务端不签发；`sessionKey` 仍为签名根）；desktop 复用 admin 产物，无第二套 RSA 代码。**未做**：真实 desktop E2E / 安装版完整登录回归仍为人工门禁；native 字段加密 / 加密响应消费未接。详见 [Round6 实现摘要](/content/shared/sign)。
>
> **2026-12-20 Round7 追记（历史快照；Sign v2 已由 v3-only 取代，现行见页首）**：desktop 与 Web 同源走 **Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 UA / `ticketId`；wire body SHA-256；40113 越窗）；`X-Sign-Ticket` 一次性 step-up（admin VerifyAuth 采验证码换 ticket）；`X-Response-Sign` 白名单响应验签（fail-closed 40099）；R2-B 旧钥 proof + 丢钥 `resetSignKey()`（`sign-recovery.ts` 恢复区，不再「删本机密钥重试」）；旧 admin 拦截器 / `USE_LEGACY_INTERCEPTORS` 已删。**真实 E2E**：最终 `b6c56772` Desktop **41/41**（Web 回归 54/54 + 新增特性 66/66；`e2e-web-desktop.md` 更新中、以报告为准）；`8e887ca5` v1 基线 39/39；证据 `e2e-web-desktop.md`。安装版完整登录回归 / 自动更新 / SmartScreen 仍为人工门禁。详见 [Round7 实现摘要](/content/shared/sign)。
>
> **2026-12-19 Round2 追记**：安装态真实登录 / 诊断 / Policy Center / 登出与受保护路由重定向经
> `e2e-desktop-round2.md` 验证通过；Web → loopback 一键登录原被 Bot 守卫 40608 拦（主进程摘要请求未带 UA）。
> 修复：主进程摘要请求显式带壳的 Chrome-like 第一方 UA（含 `@walnut/desktop/<version>`，
> `ensureDesktopSummaryUserAgent` / `getSummaryUserAgent`），**不改服务端守卫、不放宽 Bot 检查**；重新打包安装后
> 真实跨端一键登录 10/10 通过（`desktop-loopback-round2.md`）。真实 LNA 弹窗 / OS 深链 / SmartScreen / 自动更新
> 首 tag 仍为人工发布门禁；最终 HEAD 的 e2e 复跑由最终 e2e Agent 记录。
>
> **2026-12-19 Round3 追记**：① **真实安装版回归（修复版）**：NSIS sha256 `a4d6c086…`（`116,578,320 B / 111.18 MiB`）
> 安装到 `D:\walnut-verify\round3-final`（**529 文件 / 339,008,082 B / 323.30 MiB**）；developer 经 OPAQUE+TOTP 登录、
> Policy Center 目录 / 有效值 / 模式写入 / 仿真、signout 回登录页并验证受保护路由重定向；CDP 断言 **18/18**、关联断言
> **12/12**；monitor 17 次全部 20000（40099=0）、signout 恰 1 次 20000（40102=0）、服务端验签 21 verified / 0 rejected /
> 0 40112/40113；loopback + 健康 5/5。**真实阻断**：首次构建（缺 `ensureSignMaterial` 修复）安装后卡 `/auth` 无输入框，
> 根因与 Web 首跑同一处 `session.ts` 自等待死锁；`9bef81e9` 修复后重建 admin（100s）与 desktop（123s）才通过
> （`e2e-round3-desktop.md` §3、`e2e-round3-web.md` §2）。跨端一键登录（Web→loopback→desktop 确认）本轮 NOT RUN。
> ② **体积瘦身**：安装态 `378.97 → 323.28 MiB`（-55.69 MiB / -14.70%），NSIS `126.02 → 111.17 MiB`（-14.85 MiB /
> -11.79%）；`app.asar` 2.38 → 0.96 MiB，locales 55 → 2 份（1.14 MiB），admin dist 剔 `.gz`/`.br`/`.d.ts` / source map
> （506 文件）；优化后 Electron 壳仍占 **94–96%**（安装态约 95.7%），打包配置无法把安装体积做到 300 MiB 以下；
> `compression: maximum` 无效已回退；opt-in 进一步裁剪（如换大版本 / 运行时）可再评估（`desktop-size.md`）。
> 证据：gitignored `verification-artifacts/2026-12-19-round3/reports/e2e-round3-desktop.md`、`desktop-size.md`、`final-round3-summary.md`。
>
> **2026-12-19 Round4 追记**：① **Electron 45.6.0 → 45.8.2 已升级**（catalog 单点，`c9e0576a`；45 支持线至 2027-04-27；不升 46 beta，46 移除同步 `safeStorage` 需先做异步迁移）。desktop 单测 15 files / 218 tests、types / lint 通过；`dist:pack` 产出 NSIS 116,785,508 B / 111.38 MiB（较 Round3 +0.20 MiB）；`win-unpacked` 真启动 CDP 19/19（登录页渲染、`electron=45.8.2 / chrome=156.0.8078.159 / node=24.24.0`、loopback 诊断、updater）。**当时未安装 NSIS、未跑完整登录 / Policy E2E（跨端一键登录见 ④）、未升 46**。② **渲染层随 admin 接入新 SDK**：`@walnut/request`（`./axios`）+ `@walnut/auth-sdk`（`allowedClientTypes` 含 `admin-desktop`）+ `@walnut/crypto-sdk` / `@walnut/storage-sdk`（经 `@walnut/client`）；真实多标签 40102 / 40011 / 40122 集成 60/60 在 admin 渲染层验证。③ **体积 / 运行时调研**：见 [Electron 体积与运行时选型调研](../industry-research/electron-size-and-runtime-research-2026-12-19.md)——本仓约 309 MiB 壳 / 111 MiB NSIS 已属 Electron 精简档；Brotli 静态服务约 9.5 MiB 上限可评估；**Tauri 不迁移**（WebView2 离线安装 +约 127–180 MB、无体积优势，重写 ≥4–8 人周），仅硬指标时做 1–2 周 spike。④ **桌面跨端：替代自动化真实回归 17/17（非 CUA）**：准备阶段（`desktop-crossend-prep.md`，16:36）在 `6b8070bc` 重建 admin / desktop，隔离后端 3320 / 5220、clone 36 migrations、Redis DB15、Web 3100 headed Chromium、桌面 win-unpacked（Electron 45.8.2）；desktop developer 真登录 **7/7**、Web 入口 **5/5**、finish 预检 **8/8**、敏感扫描 0。**CUA `getApp` 等待用户授权超时、未获批准**（按规则未重试，未冒充 CUA）；改用替代自动化（Playwright CDP 9371 点真实 Web「使用本机桌面端登录」+ PowerShell UIA 点原生「允许」+ 真实 TOTP）。首次真实跨端 **15/17** 暴露 device intent 全程无 `login_intent_*` AuthAudit / `sys_log_auth(type=device)`；`5dba86a7` 修复（create / attach / approve / deny / consume / reuse / expire + device exchange；QR 语义不变；无迁移）后重建 server dist 复跑 **17/17**（required 16/16；intentRef `9bb8153f5f5e`；AuthAudit 7 事件：create / attach / approve / session_replace / login / consume / mfa_verify；`sys_log_auth` 69→70，`type=device`、`identifier=device:9bb8153f5f5e`、success=true；developer `admin-desktop` 1 + `admin-web` 1；40608/40109/40102=0；Web `/home` profile 20000）。失败 / 重试如实：首点 helper 过晚 60s 超时 DENY 一次、残留原生框致一次过期失败尝试、可选 deviceKey 断言修正一次（16/17 → 17/17）。**未安装 NSIS**；真实安装版完整登录回归 / 自动更新 / SmartScreen 仍为人工门禁；storage-sdk adapter 不涉及桌面（桌面渲染层即 admin）。17/17 的 cross-end 复跑基于 `5dba86a7` 及其后 `a28d3e03`（仅 docs）/ `bfd5b2b0`（仅 miniapp storage-crypto，不触桌面）的最终 HEAD `bfd5b2b0`；最终 HEAD 的 miniapp / mobile 回归见 `e2e-round4-miniapp.md` / `e2e-round4-mobile.md`。证据：`desktop-crossend-cua.md`、`device-intent-audit.md`、`desktop-crossend-prep.md`、`e2e/round4-crossend/logs/finish-summary.json`。

## 0. 定位与边界

- **一个载体一份客户端**：`@walnut/desktop` 是桌面端唯一客户端；渲染层加载 `apps/admin/dist`，
  业务页面、路由、状态全部留在站点，壳只补浏览器没有的能力。
- **壳薄**：本地 dist 托管、`/api` / `/socket` 反代、深链、托盘、通知、自动更新、
  本机设备确认；不在壳内实现第二套登录 UI 或权限判定。
- **固定端口不是新服务**：同一 loopback 服务上增加最小本地发现面（`/v1/desktop/**`），
  不另起一套本地 HTTP 服务（[ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)）。
- **账号域（双域已实现）**：`admin-desktop` 同时承载 `admin` + `app`（`CARRIER_REALM_CEILING` 与
  179358 策略行启用）；管理面 API 仍 admin-only；桌面快捷登录（设备密钥 / 原生确认）保持既有
  admin 语义，不因双域自动扩权（[ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)）。
  标准 cap.js 接入已实现（[ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)）；
  桌面壳通过 loopback 使用 admin dist 的 cap.js 与 cookie，不新造求解器。
- **只绑 `127.0.0.1`**：本地发现端点不判身份、不读 / 不设 cookie、不转发上游；同机其它进程
  与网页也可能访问固定端口，安全边界靠短 TTL、显式确认、设备签名与 Origin / Host 校验。

## 1. 现状基线（代码证据）

| 能力       | 现状                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 主要证据                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 壳与构建   | Electron + electron-vite 三段构建；主进程零 workspace 内 platform-node 依赖；NSIS 安装器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `apps/desktop`、`apps/desktop/build`                                                                                                    |
| loopback   | 按 `@walnut/contract` 固定端口列表顺序绑定；静态托管 admin dist + SPA fallback；`/api` / `/socket` 反代（含 WebSocket upgrade）；Host / Origin / 转发头适配                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `apps/desktop/src/main/loopback.ts`、`packages/platform-any/contract/src/desktop.ts`                                                    |
| 端口回退   | 固定端口整组不可用时只回退随机端口承载页面并关闭发现面，深链仍可用；不在运行时随机挑发现端口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `apps/desktop/README.md`、`apps/desktop/src/main/loopback.ts`                                                                           |
| 本地发现面 | `/v1/desktop/hello` 只读握手、`/v1/desktop/intent` 唤醒、`/v1/desktop/health`；强制自定义头触发 preflight；限流与 `Sec-Fetch-Site` 记录                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `apps/desktop/src/main/local-api.ts`、`apps/desktop/src/main/loopback.ts`                                                               |
| 深链       | `walnut-admin://auth/device`、`auth/qr#t=`、`qr/confirm#t=` 等限定路径；host / path 白名单、参数上限、冷启动排队、renderer ready 握手；日志只打 path + ref；Round 2 本地提交 `6d9525b7` / `65936b1d` 补齐 QR ticket 经内存交 renderer、重复深链去重、bootstrap 前排队与登录后接续确认页（未 push）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `apps/desktop/src/main/deeplink.ts`、`apps/desktop/src/main/index.ts`、`apps/admin/src/utils/desktop/qr-deep-link.ts`                   |
| 设备密钥   | Ed25519 生成 / 签名 / 验签；私钥经 `safeStorage` 加密落盘；Linux `basic_text` 后端禁用设备登录；服务端 `auth_device_key` 存储与轮换 / 吊销端点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `apps/desktop/src/main/device-key.ts`、`packages/platform-any/contract/src/desktop.ts`                                                  |
| 摘要与确认 | 主进程直连 `POST /auth/device/intent/summary`，用 env 提供的 Ed25519 公钥验签后才展示；验签失败 fail-closed；原生确认只展示服务端签名摘要，不把 token 交给 renderer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `apps/desktop/src/main/device-summary.ts`、`apps/desktop/src/main/device-confirm.ts`                                                    |
| 发布       | tag 触发的 Windows 安装器 job；NSIS 未签名；`latest.yml` / blockmap 挂 GitHub Release；electron-updater 已接线                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `.github/workflows/release.yml`、`apps/desktop/src/main/updater.ts`                                                                     |
| 登录与 CAP | 双域（admin / app）统一 OPAQUE + OTP + QR 同域确认；标准 cap.js（`capSolver='cap-js'`）经 admin dist / loopback cookie；策略行 `require_cap` 继承默认 true（迁移 179359）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `packages/platform-any/contract/src/auth-policy.ts`、`apps/server/libs/guards/src/guards/cap.guard.ts`、`apps/admin/public/vendor/cap/` |
| 真实证据   | D4a Web 侧真实 e2e 已补（`device-login.spec.ts`，2026-12-14 快照 4 passed）；**2026-12-17 最新 `dist:pack` NSIS 0.2.8（132,139,766B、fuses 校验）安装到 `D:\walnut-verify\installed-final`、实际 loopback `47822`（47821 被占用跳过）、诊断页 `/desktop/diagnostics` 与真实后端 3301 / Redis DB7 走通登录 + MFA + Policy Center 筛选 1/1 + 备用码 UI + 登出**（12 截图，证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/desktop/`，为修复波次前手工基线，见 [三端手册](../monorepo/three-end-closed-loop-verification.md) §8）；复审修复后 `test:loopback` 9 / desktop 15 文件 209 用例（修复前基线 4/4、desktop 198），修复后以完整自动化 + loopback Playwright 复核、未重拍安装态手工截图；**OS 协议唤起 / 原生确认框 / 托盘 / DPAPI·Keystore 跨重启、Chromium LNA 弹窗 / SmartScreen、真实更新首 tag 仍待人工** | [全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)、[三端手册](../monorepo/three-end-closed-loop-verification.md)         |

## 2. 阶段

### R1 · 壳与快捷登录闭环（已完成，本地分支，未 push）

- **目标**：桌面壳能稳定承载 admin 产物，并把「Web 创建 intent → 深链唤起 → 桌面原生确认 →
  Web 领取会话」跑通；不要求 loopback 探测。
- **范围**：
  - 固定端口列表 + 静态托管 + `/api` / `/socket` 反代；
  - 深链解析、白名单、冷启动排队、renderer 握手；
  - 设备密钥原语、`auth_device_key`、注册 / 轮换 / 吊销端点；
  - 服务端签名摘要 + 主进程验签 + 原生确认 + 显式 approve / deny；
  - D4a 深链-only Web UI 与 e2e。
- **依赖**：contract 桌面常量（H0）、login intent 状态机（Q0）、准入内核（K4）、
  [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)（已批准）。
- **验收**：固定端口绑定与 Host / Origin 拒绝；深链冷启动不丢事件；摘要篡改 / 过期 / 公钥缺失
  一律拒绝；确认端拿不到 Web AT / RT；Web claim 成功；未安装 / 取消 / 超时降级到密码或 OTP。
- **状态**：已完成（本地分支，未 push；自动化）。D4a Web 侧真实 e2e 已补（2026-12-14 快照 4 passed）；OS 深链唤起 Electron / 原生确认框 / 窗口焦点 / 托盘 / DPAPI·Keystore 跨重启与真机 / 真实安装包证据仍待补，不写成「真机已验收」。

### R2 · 发现面与发布收口（D4b 工程已实现；发布人工门禁待执行）

- **目标**：把 loopback 探测作为深链的增强路径补齐，并把真实更新链与安装体验收口。
- **范围**：
  - D4b loopback 探测 UI：LNA 权限态、固定端口探测、202 状态、失败降级；
  - Windows excluded port range 的运维核对与诊断信息（整组命中时改 contract + 文档，不运行时随机）；
  - 首发 tag 的真实更新链验证（旧版本检测 → 下载 → 重启后新版本）；
  - 安装器放行指引与失败诊断。
- **依赖**：D4a 真实证据稳定、所有者批准 D4b；首发 tag。
- **验收**：探测成功走一键登录；探测失败 / 权限拒绝降级深链或密码 / OTP 且有提示；
  excluded range 命中被记录并跳过；真实更新闭环一次；日志不含 ticket / verifier / token。
- **状态**：D4b 工程已实现（契约状态快照 / 只读 IPC / 诊断页 / 兜底页修复 / 探测与降级，`test:loopback` 4/4，
  ADR 0049）；真实 Chromium / Windows LNA 弹窗、OS 深链 / 原生确认 / 托盘 / SmartScreen 与真实更新首 tag
  仍需人工按清单执行；见 [三端手册](../monorepo/three-end-closed-loop-verification.md) 与
  [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)。

### R2.5 · 双域与标准 CAP（已实现，自动化 / 定向规格通过）

- **范围**：`admin-desktop` 双 realm 策略行启用（179358）；统一 OPAQUE（旧 `/auth/opaque/user/login/*`
  兼容别名）；标准 cap.js（`capSolver='cap-js'`、CAP token cookie 经 loopback、迁移 179359 归一
  `require_cap=NULL`）；QR 中立票同域确认（admin 会话确认 admin 票 / 中立票，app 会话确认 app 票）。
- **验证边界**：自动化 / 定向规格通过；真实安装包 / OS 深链 / 原生确认 / 托盘 / 真机人工证据仍待补，
  不写成「真机已验收」。
- **状态**：已实现（本地分支已分多批提交，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）。

### R3 · 多平台与分发（登记）

- **目标**：在 Windows-first 的前提下，按真实需求决定是否扩展到 macOS / 签名分发。
- **范围（候选）**：macOS 构建与 notarization、代码签名、更新通道分层、企业内网分发；
  Linux 默认不做。
- **依赖**：Apple 开发者账号、macOS 构建资源、商店 / 签名资质；真实用户需求。
- **验收**：安装包可安装、可更新、可回滚；隐私与安全清单复核；不改变登录协议。
- **状态**：登记。触发条件未成立前不排期。

## 3. 暂缓与触发条件

| 项                             | 处置                 | 触发条件 / 说明                                                                                                 |
| ------------------------------ | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| D4b loopback 探测 UI           | 已实现（2026-12-17） | 显式点击触发的渐进增强 + 诊断 / 兜底页修复（ADR 0049）；真实 Chromium / Windows LNA 弹窗属人工发布门禁（AU-22） |
| 真实自动更新链                 | 计划（首发 tag）     | 首个 `v*.*.*` tag 产出安装器后验证旧 → 新；失败则保留手动安装包路径                                             |
| macOS / iOS 桌面形态           | 暂缓                 | Apple 开发者账号、macOS runner 与签名资源到位；当前只分发 Windows                                               |
| Linux 桌面                     | 登记（默认不做）     | 出现明确用户 / 分发需求；不进入当前批次                                                                         |
| 代码签名 / notarization        | 暂缓                 | 对外分发或 SmartScreen 拦截成为真实阻塞；当前未签名 + 放行指引                                                  |
| LAN 其他设备 / mDNS / UDP 发现 | 暂缓                 | 只做 Web 发现本机桌面端；未来有明确多设备需求再评估                                                             |
| 在壳内新写业务面 / 第二套登录  | 不做                 | 壳保持薄；业务与登录协议留在 admin 产物                                                                         |

## 4. 未决决策

1. **D4b 的批准时点（已决）**：loopback 探测 UI 已实现并作为显式点击触发的渐进增强上线；真实 LNA 弹窗 / OS 深链 / SmartScreen 验收按 AU-22 人工门禁执行。
2. **Windows excluded port range 的变更流程**：整组端口被 Hyper-V / WSL / Docker 保留时，
   由谁负责同时改 contract 与文档，是否需要发布说明。
3. **真实更新链的责任人与环境**：首发 tag 由谁验证、失败如何回滚。
4. **设备密钥轮换 / 吊销的运营入口**：D1 端点已具备，桌面端与 admin-web 的运营界面尚未定。
5. **macOS 的触发条件**：用户规模、分发渠道与签名成本的取舍。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **桌面实施计划**：[桌面端计划](../plans/desktop-app-plan.md)（P0–P4 与批次验收）。
- **固定端口与设备密钥**：[ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)
  （部分取代 [ADR 0040](../adr/0040-desktop-shell-loopback-integration.md) 的随机端口决策）。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **扫码 / 快捷登录批次**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **本机命令与发布口径**：仓库内 `apps/desktop/README.md`。
- **客户端共享 SDK**：[四端客户端 JSSDK 路线图](./client-sdk.md) ｜
  [日志与可观测 SDK 路线图](./logging-sdk.md) ｜ [Round5 四 SDK 独立审计](/content/shared/sign) ｜ [Round6 实现摘要](/content/shared/sign) ｜
  [四端签名与加密覆盖矩阵](/content/shared/sign)。渲染层与 admin 共用认证 / 日志实现（desktop 不重复造）；
  Round5 四包打包一致化（tsdown / 混淆单行 `.min.js` / verify，version 0.2.8）与审计状态见审计页；主进程日志（Node）另作 L4 适配。
