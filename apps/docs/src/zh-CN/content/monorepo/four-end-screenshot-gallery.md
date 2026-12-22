---
docType: report
owner: monorepo
---

# 四端基线截图与关键节点图库（Web / Desktop / 小程序 / Mobile）

> **定位**：把 Round2 / Round3 / Round4 真实回归里拍下的关键画面挑出来，按端整理成一页可浏览的「实际页面效果」图库：每端都有登录、MFA / 身份验证、首页、资料或设置等**基线**，以及 CAP、策略中心、40011 / 40122 / 40102 边界提示、多标签、跨端确认、相册扫码、指纹锁屏等**关键节点**。
> **读者**：想直接看「这些页面到底长什么样、报错/交互怎么呈现」的开发、测试与评审；不想先翻 gitignored 的原始证据目录。
> **权威边界**：本页只做**截图导航与画面说明**。通过/失败读数、注入方式、失败尝试与未做项，以各次验证报告原文为准（报告在 gitignored 的 `verification-artifacts/.../reports/` 与 `e2e/...`，**不入库、不可从部署后的文档站访问**）；截图不能单独当「通过」结论。环境边界见下一节，**不要把它读成真机 / 安装版 / 真实硬件**。**错误码的按端证据与缺口**另见 [错误码影像归档](/content/errors/evidence) 与 [四端证据缺口](/content/errors/evidence-native)。

本页收录 **35 张**（2026-12-19 整理）截图。图片已复制进 tracked 目录 `apps/docs/src/public/media/round5/{web,desktop,miniapp,mobile,passkey,crossend}/`（VitePress 的 `srcDir: 'src'`，实际 public 根是 `src/public`），并镜像一份到仓库既有的 `apps/docs/public/media/round5/`；文件名 → 原图映射与脱敏说明见同目录 `README.md`（原图 / 输出的 SHA-256 在 ignored 的 `manifest.json`）。正文用图号索引（`W` = Web、`D` = Desktop、`MP` = 小程序、`M` = Mobile、`PK` = Passkey、`X` = 跨端）。

## 先看边界：这些图是在哪儿拍的、不是什么

- **Web 基线（W1–W5）**：真实 Chromium + 真实 Vite dev（`https://localhost:3100`）+ 真实后端 + 隔离 PG / Redis；Round3 最终 Web，HEAD `8e368ca9` + 1 处 admin 修复（随后 `9bef81e9` 收录）；**28/28 checks**、signed probe 4/4；报告 `e2e-round3-web.md`。
- **Web 边界（W7–W10）**：同栈；Round4 真实边界，HEAD `0d952a7c`；**60/60**（多标签 40102 23 + 40011 22 + 40122 15；注入方式见 1.2 的「真 / 假」对照表）；报告 `real-boundary-integration.md`。
- **Web CAP（W6）**：同栈；Round4 相册 QR 轮，HEAD `5d8c614d`；相册 QR PASS、CAP 出现后求解；报告 `qr-album-e2e.md`。
- **Desktop（D1–D5）**：**真实 NSIS 安装版**（`D:\walnut-verify\round3-final`）+ 真实 Electron 窗口 + 真实后端（**不是** Round4 的 win-unpacked）；Round3 最终 Desktop，HEAD `8e368ca9` + 同一 admin 修复；CDP **18/18**、关联断言 **12/12**；报告 `e2e-round3-desktop.md`。
- **小程序（MP1–MP5）**：**微信 DevTools 模拟器**（窗口截图只有 **149×321**）+ 真实后端（**不是真机**）；Round3 最终小程序，HEAD `8e368ca9`；auth-wasm 1/1、capture 10/10、X-Sign v1 12/12；QR 第 2 次尝试 33/30 + 3 个已知脚本计数误差；报告 `e2e-round3-miniapp.md`。
- **Mobile 基线 / 扫码（M1–M8）**：**Android 15 AVD**（`walnut-pixel`）+ 真实后端（**不是真机**）；Round4-final mobile，HEAD `5dba86a7`（扫码轮 `5d8c614d`）；冷设备全链路 PASS（OPAQUE+CAP→TOTP→home→profile→storage→refresh→restore→signout）、signout 1×200；报告 `e2e-round4-mobile.md`、`qr-album-e2e.md`。
- **Mobile 指纹（M9）**：**Android 15 AVD**（`walnut-biometric-poc`）+ 真实后端（**不是真机 / 非真实指纹硬件**）；Round3 指纹 PoC，commit `a030fd4d`；开启→系统 prompt→冷启动锁→取消留锁→后台宽限→关闭，9 步实测；报告 `mobile-biometric-implementation.md`。
- **Passkey / WebAuthn（PK1–PK2）**：Chrome headless + **CDP Virtual Authenticator**（`protocol=ctap2`）、真实页面 / HTTP / DB（**不是真实硬件密钥或系统 Passkey**）；Round2 早间，HEAD `496d8cca`，2026-12-19 08:22–08:26；**50/50 checks**；报告 `e2e-webauthn-round2.md`。
- **跨端一键登录（X1–X4）**：Web Chromium + 桌面 **win-unpacked Electron 45.8.2**（**未安装 NSIS**）+ 真实后端；Round4 跨端，HEAD `6766cbba`（修复 `5dba86a7`）；修复前 15/17 → **17/17**（required 16/16）；**CUA 未获授权**，用替代自动化；报告 `desktop-crossend-cua.md`、`device-intent-audit.md`。

> **这些截图不能证明的事**：① 真机（iOS / Android 实机、真实相机 / 相册 / 指纹硬件 / OEM）—— Mobile 是 AVD、小程序是 DevTools；② 桌面 Round4 跨端不是安装版（win-unpacked），Round3 桌面基线才是 NSIS 安装版；③ Passkey 是虚拟认证器，不是真实硬件密钥；④ 40122 的截图为 route 注入的「服务端同形信封」，**不是**服务端策略实时拒绝产生的（真实 40122 浏览器路径本轮未触发）；⑤ 40011 / 40102 是「真实服务端行为 + 局部故障注入」，详见各图说明。

## 图例与选图原则

- **基线**：每端都选登录 → 身份验证 / MFA → 首页 → 资料 / 设置（或该端等价页面）。
- **关键节点**：CAP、策略中心（只读 / 可写、模式调整）、40011 / 40122 / 40102 边界、多标签保留会话、跨端原生确认与成功、相册扫码确认、指纹锁屏。
- **不选**：重复或信息量低的（`diag-guard-…` 时间线、`probe-…`、失败轮 `attempt…`、`before-audit-fix`）、全黑不可读的（系统 BiometricPrompt 的 secure window 截图）、以及含一次性 ticket 原图（`web-01-qr.png` 等）。完整「未选 / 为什么」见文末。
- **脱敏**：仅 2 张文档版做了处理（W6、M6，见各图说明与文末「敏感处理」）；其余 33 张为原尺寸无损重编码，未改像素、已去 metadata。

---

## 一、Web（真实 Chromium + 真实后端）

Round3 最终 Web 回归（`e2e-round3-web.md` @ `8e368ca9`）在真实 Chromium、真实 Vite dev（`https://localhost:3100`）、真实后端与隔离 PG / Redis 上完成 **28/28 checks**；`admin` 账号在策略中心是只读角色。本节 W1–W5 来自该轮，W6–W10 来自 Round4 的三个独立真实边界轮次（报告与 HEAD 见各自图注）。

### 1.1 基线：登录 → MFA → 首页 → 策略中心

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-login.png" alt="Web 登录页：账号登录 tab，账号与口令输入框为空" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W1 · Web 登录页</strong>：真实 Chromium 打开 <code>https://localhost:3100/auth</code>；账号登录 tab 默认选中，账号 / 口令为空，记住我、忘记密码与「其他登录方式」图标均渲染。起点状态，未输入凭据。<br>来源：<code>e2e-round3-web.md</code> @ <code>8e368ca9</code>；原图 <code>reg-admin-01-login.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-mfa-method.png" alt="Web 多因素认证 MFA 页面：身份验证器验证方式卡" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W2 · Web MFA 验证方式页</strong>：口令（OPAQUE）通过后进入 <code>/mfa-verified</code>，页面展示「多因素认证(MFA)」与「身份验证器」验证方式卡（TOTP）；下一步由真实 TOTP verify 20000 进入 <code>/home</code>。<br>来源：<code>e2e-round3-web.md</code> @ <code>8e368ca9</code>；原图 <code>reg-admin-03-mfa-method.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-home.png" alt="Web 我的主页：统计卡片、折线图、饼图与侧栏" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W3 · Web 首页「我的主页」</strong>：TOTP 后落地 <code>/home</code>；统计卡、折线图、饼图、侧栏导航与右上角头像均已渲染（admin 账号）。<br>来源：<code>e2e-round3-web.md</code> @ <code>8e368ca9</code>；原图 <code>reg-admin-04-home.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-policy-catalog.png" alt="Web 策略中心策略目录（as-of v1.3.0）：43 行策略与只读标记" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W4 · 策略中心 → 策略目录（只读，as-of catalog 1.3.0）</strong>：<code>/system/policy-center</code> 读到策略目录（当时 43 行策略、只读标记）；本轮 <code>admin</code> 只读——43 个编辑按钮全部 disabled，同一轮 <code>developer</code> 可写、<code>root</code> 全量可写。<strong>当前目录</strong>是 registry <code>1.5.0</code>：37 descriptors / 44 预期行（36 + 8 个 <code>auth.client-policy</code> 对；as-of <code>2026-12-22</code> / <code>eaf043240</code>），此图仅作交互参考，不是当前目录快照。<br>来源：<code>e2e-round3-web.md</code> @ <code>8e368ca9</code>；原图 <code>reg-admin-05-policy-catalog.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-policy-modes.png" alt="Web 策略中心策略模式页（as-of catalog 1.3.0）：5 行模式与调整模式按钮" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W5 · 策略中心 → 策略模式（as-of catalog 1.3.0）</strong>：策略模式 tab 的 5 行（如 <code>auth.cleanup.retention</code>、<code>auth.event-bus.fanout</code> 等）；admin 只读态下「调整模式」按钮不可用（developer / root 可写，见报告）。当前 registry <code>1.5.0</code> 仍是 5 个 preview 族，但行内值与说明以当前策略中心为准。<br>来源：<code>e2e-round3-web.md</code> @ <code>8e368ca9</code>；原图 <code>reg-admin-06-policy-modes.png</code>。</figcaption>
</figure>

### 1.2 关键节点：CAP、40122、40011、多标签 40102

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-cap.webp" alt="Web 登录页上的人机验证 CAP 控件；右上角演示浮层已打码" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W6 · Web CAP 人机验证</strong>：打开 <code>/auth</code> 后页面弹出 CAP「人机验证」控件（本轮 15:37:47 出现 → 15:37:48 求解），截图为求解前、登录表单未填写状态；登录卡片与 Cap 控件可见。<strong>脱敏</strong>：原图（2560×1800）右上角「只是一个演示」浮层含演示账号与口令，文档版整块打码并缩放到 1600×1125，不保留演示口令；原图只在 gitignored 证据目录。<br>来源：<code>qr-album-e2e.md</code> @ <code>5d8c614d</code>；原图 <code>web-cap-on-load.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-40122-toast.png" alt="Web 首页顶部红色 toast：当前登录入口不支持该客户端类型" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W7 · 40122 能力不匹配提示（保留会话）</strong>：顶部红色 toast 只有 1 条，文案为服务端 40122「当前登录入口不支持该客户端类型」。提示后会话保留：<code>GET profile</code> 仍 20000、AT / RT hash 前后一致、无 refresh / signout、无跳转、无重复通知。<strong>边界</strong>：该 40122 是 route 注入的「服务端同形信封」（HTTP 200，<code>code:40122</code>），不是服务端实时策略拒绝；真实服务端 40122 的浏览器路径本轮未触发。<br>来源：<code>real-boundary-integration.md</code> @ <code>0d952a7c</code>；原图 <code>r4-40122-02-toast.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-40011-after-save.png" alt="Web 个人设置安全设置页：保存锁屏设置后显示操作成功 toast" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W8 · 40011 真实注入 → 自动重取公钥 → 重试成功</strong>：root 真调 <code>POST /app/key/rotate/RSA_PAIR</code> 换钥（v10→v11）后，客户端仍缓存旧公钥 k0，第一次 <code>PATCH /system/user/lock/preference</code> 真实 40011（解密失败）→ 自动 <code>GET /security/rsa/public-key</code> 重取 → <strong>仅重试一次</strong> 20000 → toast「操作成功！」。<strong>错误对用户不可见</strong>（无错误 toast）；截图为恢复后的 <code>个人设置 → 安全设置</code> 页（操作前为 <code>r4-40011-01-lock-settings.png</code>）。<br>来源：<code>real-boundary-integration.md</code> @ <code>0d952a7c</code>；原图 <code>r4-40011-04-after-save.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-multitab-40102-tab-a.png" alt="多标签 40102 轮换后 tab A 仍停留在我的主页" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W9 · 多标签 40102 轮换（M2）· tab A</strong>：同一 BrowserContext 两个真实 tab（A/B）共享 cookie；M2 中 tab A 的 refresh 真实成功（20000），tab B 用旧 RT 的 refresh 连续两次真实 <code>40102 + revokeReason=rotate</code>（共 2 次，注入见下），runtime 判 <code>refresh-race</code> 保留会话。画面为 tab A 最终态：仍在 <code>/home</code>、侧栏与会话正常、<strong>无 toast、无清态、无跳 <code>/auth</code></strong>，后续普通请求仍 20000。画面「没有报错」正是预期。<br>来源：<code>real-boundary-integration.md</code> @ <code>0d952a7c</code>；原图 <code>r4-mt-07-final-tabA.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/web/web-multitab-40102-tab-b.png" alt="多标签 40102 轮换后 tab B 仍停留在我的主页" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 W10 · 多标签 40102 轮换（M2）· tab B</strong>：与 W9 同一个 BrowserContext 的另一个 tab；M2 中 tab B 的两次刷新均真实 40102-rotate，失败只影响它发起的那一次请求（reject <code>BusinessRequestError 40102 refresh-race</code>），不广播清态、不 revoke、不出现 toast；tab B 后续请求仍 20000、仍在 <code>/home</code>。<br>来源：<code>real-boundary-integration.md</code> @ <code>0d952a7c</code>；原图 <code>r4-mt-08-final-tabB.png</code>。</figcaption>
</figure>

**这三个边界场景的「真 / 假」对照**（避免把注入当成端到端真实）：

| 场景                   | 真实发生的部分                                                                    | 注入 / 构造的部分                                                           | 用户可见结果                                             |
| ---------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------- |
| 40011（W8）            | root 真调换钥 API；客户端仍用旧公钥加密；真实服务端 40011；真实自动重取公钥与重试 | 仅「缓存旧公钥」这一时序由真实换钥自然造成（非 mock 响应）                  | 无错误提示，重试后「操作成功！」                         |
| 40122（W7）            | 请求链路、登录后页面、后续 `GET profile` 20000 与会话保留均为真实                 | route 对该请求返回服务端同形的 40122 信封（未走服务端真实拒绝）             | 单条红色 toast；会话保留                                 |
| 40102 多标签（W9/W10） | 真实两 tab、真实 refresh / 旋转 / 40102 由后端返回                                | 仅在 refresh 请求上把 Cookie 换成该场景开始前的旧 RT，制造真实 40102-rotate | 无 toast、两 tab 保持登录、失败仅影响发起 tab 的单次请求 |

---

## 二、Desktop（Electron 真实安装版窗口）

Round3 最终 Desktop 回归（`e2e-round3-desktop.md` @ `8e368ca9` + 同一 admin 修复）：在 **真实 NSIS 安装版**（`D:\walnut-verify\round3-final`，Electron 真实主进程窗口、loopback `http://127.0.0.1:47823`）上完成 developer 的 OPAQUE + TOTP 登录（`/auth` → `#/mfa-verified` → `/home`）、Policy Center 目录 / 模式 / 写入 / 模拟、signout 与受保护路由重定向；CDP 18/18、关联断言 12/12。**Round4 跨端用的是 win-unpacked（见第六节），不是这一节的安装版。**

<figure style="margin: 24px 0">
  <img src="/media/round5/desktop/desktop-login.png" alt="Desktop 桌面端登录页：认证 - Walnut Admin" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 D1 · 桌面端登录页</strong>：Electron 真实窗口加载 <code>/auth</code>，标题「认证 - Walnut Admin」、中文渲染与登录表单完整；账号 / 口令为空。起点状态。<br>来源：<code>e2e-round3-desktop.md</code> @ <code>8e368ca9</code>；原图 <code>01-login-page.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/desktop/desktop-mfa-verified.png" alt="Desktop 多因素认证 MFA 页：身份验证器" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 D2 · 桌面端 MFA 页</strong>：OPAQUE start / finish 20000 后进入 <code>#/mfa-verified</code>，显示「多因素认证(MFA)」与身份验证器（TOTP）卡；下一步真实 TOTP verify 20000 → <code>/home</code>。<br>来源：<code>e2e-round3-desktop.md</code> @ <code>8e368ca9</code>；原图 <code>03-mfa-verified-card.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/desktop/desktop-home.png" alt="Desktop 我的主页：头像菜单展开，含个人中心、切换角色等" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 D3 · 桌面端首页「我的主页」</strong>：TOTP 后落地 <code>/home</code>；统计卡、折线图与饼图、侧栏、右上角头像菜单（个人中心 / 切换角色 / 退出登录等）可见；developer 账号。<br>来源：<code>e2e-round3-desktop.md</code> @ <code>8e368ca9</code>；原图 <code>04-home.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/desktop/desktop-policy-catalog.png" alt="Desktop 策略中心策略目录（as-of catalog 1.3.0）：43 行、36 descriptors、只读标记" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 D4 · 桌面端 Policy Center → 策略目录（as-of catalog 1.3.0）</strong>：catalog GET 20000：version <code>1.3.0</code>、36 descriptors、表格 43 行、29 处只读标记（只读 tag=true）；developer 可写，但目录本身只读。<strong>当前目录</strong>为 registry <code>1.5.0</code>：37 descriptors / 44 预期行（as-of <code>2026-12-22</code> / <code>eaf043240</code>；<code>auth.response-sign.runtime</code> 在 1.4.0 加入）；此图不是当前目录快照。<br>来源：<code>e2e-round3-desktop.md</code> @ <code>8e368ca9</code>；原图 <code>05-policy-center-catalog.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/desktop/desktop-policy-modes.png" alt="Desktop 策略中心策略模式（as-of catalog 1.3.0）：5 行模式与可用的调整模式按钮" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 D5 · 桌面端 Policy Center → 策略模式（可写，as-of catalog 1.3.0）</strong>：effective 20000，当时 43 items、readFailed=false；模式 tab 5 行、5 个「调整模式」按钮全部可点（developer）。随后在 <code>07</code> 模态框选 <code>auth.cleanup.retention</code> 并填原因 → <code>PATCH /system/policy-center/modes</code> 200/20000 → <code>08</code> toast「策略模式已更新」。当前 44 预期行下以当前策略中心为准。<br>来源：<code>e2e-round3-desktop.md</code> @ <code>8e368ca9</code>；原图 <code>06-policy-center-modes.png</code>。</figcaption>
</figure>

---

## 三、小程序（微信 DevTools 模拟器，非真机）

Round3 最终小程序真实链路（`e2e-round3-miniapp.md` @ `8e368ca9`）：微信 DevTools 模拟器 + 真实后端（`127.0.0.1:3312`）；auth-wasm 1/1、automator capture 10/10（9 张真 PNG、console error 0）、真实抓包 X-Sign v1 12/12；QR 第 2 次尝试 33 个 check / 30 ok + 3 个已知脚本计数误差（`wx.scanCode` 为接缝注入，非相机扫码）。**窗口截图原始尺寸只有 149×321**，文字较小，只作布局与状态证据；需要读细节时对照报告。**该轮未做 TOTP 绑定/挑战（无 `mfa_verify`），截图集中也没有退出登录画面**——见文末「未配图」。

<figure style="margin: 24px 0">
  <img src="/media/round5/miniapp/miniapp-login.png" alt="小程序登录页：验证码登录 tab" loading="lazy" style="width: 240px; max-width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 MP1 · 小程序登录页</strong>：验证码登录 tab，手机号与验证码输入框为空（密码登录 tab 见未选原图 <code>02-login-password-mode.png</code>）；顶部是 DevTools 模拟器窗口（149×321，非真机）。<br>来源：<code>e2e-round3-miniapp.md</code> @ <code>8e368ca9</code>；原图 <code>01-login.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/miniapp/miniapp-home.png" alt="小程序首页：国际化演示与用户信息" loading="lazy" style="width: 240px; max-width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 MP2 · 小程序首页</strong>：登录后首页「国际化演示（zh_CN）」、用户信息卡与 API base（<code>http://127.0.0.1:3312/w/v1</code>）；底部 Tab 可见。<br>来源：<code>e2e-round3-miniapp.md</code> @ <code>8e368ca9</code>；原图 <code>03-home.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/miniapp/miniapp-profile.png" alt="小程序个人页：账号资料与个人资料" loading="lazy" style="width: 240px; max-width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 MP3 · 小程序个人页</strong>：账号资料（用户 ID）与个人资料表单（昵称 / 简介 / 年龄等）；「账号密码」入口可见（改密页见未选原图 <code>05-password-set.png</code> / <code>07-password-change.png</code>）。<br>来源：<code>e2e-round3-miniapp.md</code> @ <code>8e368ca9</code>；原图 <code>04-profile.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/miniapp/miniapp-qr-confirm.png" alt="小程序扫码确认页：站点、脱敏账号、6 位短码与倒计时" loading="lazy" style="width: 240px; max-width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 MP4 · 小程序扫码确认页（QR pass1）</strong>：扫码后展示「授权这台浏览器登录」：站点、当前账号（已脱敏 <code>a***n</code>）、6 位短码与倒计时、「确认登录 / 不是我，拒绝」；本次 <code>wx.scanCode</code> 为 DevTools 接缝注入，不是相机扫码。<br>来源：<code>e2e-round3-miniapp.md</code> @ <code>8e368ca9</code>；原图 <code>12-pass1-miniapp-qr-confirm.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/miniapp/miniapp-qr-approved.png" alt="小程序扫码确认成功：已确认，请回到网页" loading="lazy" style="width: 240px; max-width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 MP5 · 小程序扫码已确认</strong>：点「确认登录」后进入已确认态「已确认，请回到网页完成登录」；对应 Web 侧随后进入 MFA → <code>/home</code>（<code>16-pass1-web-home-after-qr-mfa.png</code>）。<br>来源：<code>e2e-round3-miniapp.md</code> @ <code>8e368ca9</code>；原图 <code>13-pass1-miniapp-qr-approved.png</code>。</figcaption>
</figure>

---

## 四、Mobile（Android 15 AVD，非真机）

Round4-final mobile（`e2e-round4-mobile.md` @ `5dba86a7`）：Android 15 AVD `walnut-pixel` + 真实后端，重打 APK 冷设备全链路 PASS（OPAQUE+CAP → TOTP → `/home` → profile GET/PUT → storage v2 / AAD 14/14 → refresh 1×200 → force-stop 后 restore → signout 1×200），单测 38 / 383；`biometric` 默认关闭。**是 AVD 模拟器，不是真机**；截图为 1080×2400。M6–M8 来自 Round4 相册 QR 轮（`qr-album-e2e.md` @ `5d8c614d`），M9 来自指纹 PoC（`mobile-biometric-implementation.md` @ `a030fd4d`）。

### 4.1 基线：登录 → MFA → 首页 / 资料 → 退出

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-login.png" alt="Mobile 登录页：手机号、验证码、邮箱验证码、密码三个 tab" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M1 · Mobile 登录页</strong>：冷启动进入登录页（无锁屏）；手机号 / 邮箱验证码 / 密码三个 tab；手机号 <code>13800138000</code> 为测试数据，验证码为空。起点状态。<br>来源：<code>e2e-round4-mobile.md</code> @ <code>5dba86a7</code>；原图 <code>01-login-page.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-mfa.png" alt="Mobile 两步验证 TOTP 输入页（输入前，占位 000000）" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M2 · Mobile 两步验证（TOTP）</strong>：输入前状态（占位 <code>000000</code>）；本轮没有拍摄/保留任何含动态码的截图。下一步真实 TOTP MFA → <code>/home</code>。<br>来源：<code>e2e-round4-mobile.md</code> @ <code>5dba86a7</code>；原图 <code>04-mfa-step.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-home.png" alt="Mobile 已登录页：用户 admin、设备截断 ID、会话持久化状态与四个入口" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M3 · Mobile 已登录首页</strong>：MFA 后进入「已登录 / mobile-app / 管理员账号」页：用户 admin、设备 <code>d1_d2b611d30…</code>（截断）、AT 过期时间、sessionKey / Refresh Token「已持久化」（仅状态，不含令牌明细）；入口：个人资料 / 扫码确认登录 / 刷新会话 / 退出登录。<br>来源：<code>e2e-round4-mobile.md</code> @ <code>5dba86a7</code>；原图 <code>05-home-after-mfa.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-profile.png" alt="Mobile 个人资料页：昵称、简介、年龄、头像地址与指纹解锁卡（不可用）" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M4 · Mobile 个人资料页</strong>：资料已加载（昵称 Kaguya、简介、年龄、头像地址）；指纹解锁卡显示「不可用」——本轮 AVD 无安全锁屏、biometric 默认关闭（指纹有效路径见 M9 的另一轮 AVD 实验）。<br>来源：<code>e2e-round4-mobile.md</code> @ <code>5dba86a7</code>；原图 <code>06-profile-loaded.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-signed-out.png" alt="Mobile 退出登录后回到登录页" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M5 · Mobile 退出登录</strong>：真实点击「退出登录」→ <code>POST /auth/signout</code> 1×200；AuthAudit <code>signout success</code>、旧 RT 全部 revoked，页面回登录页；本轮无 40112 / 40113 / 40102 / 40099。<br>来源：<code>e2e-round4-mobile.md</code> @ <code>5dba86a7</code>；原图 <code>11-signed-out.png</code>。</figcaption>
</figure>

### 4.2 相册扫码确认（Photo Picker）

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-photo-picker.webp" alt="Android 15 原生 Photo Picker；二维码缩略图已打码" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M6 · Android 15 原生 Photo Picker</strong>：Web 端真实二维码 <code>adb push</code> 进相册后，「从相册选择二维码」拉起系统 Photo Picker（<code>This app can only access the photos you select</code>，Photos / Albums / Recent）；选图后 app 内 <code>jsQR</code> 解码成功 → <code>/w/v1/auth/qr/scan</code> 200。相册缩略图里有多张二维码（一次性 login ticket），<strong>文档版对二维码区域整块打码</strong>，界面保留；原图在 gitignored 证据目录。<br>来源：<code>qr-album-e2e.md</code> @ <code>5d8c614d</code>；原图 <code>07-photo-picker.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-scan-confirm.png" alt="Mobile 扫码确认页：站点、浏览器 UA、脱敏账号、6 位短码、剩余时间" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M7 · 相册扫码后的确认页</strong>：展示「授权这台浏览器登录」：站点 <code>https://127.0.0.1:3160</code>、浏览器 / 系统 UA、当前账号 <code>a***n</code>、6 位短码、剩余 153 秒，以及「确认登录 / 不是我，拒绝 / 重新扫描」；点「确认登录」→ <code>POST /w/v1/auth/qr/confirm</code> 200。<br>来源：<code>qr-album-e2e.md</code> @ <code>5d8c614d</code>；原图 <code>08-scan-confirm.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-scan-approved.png" alt="Mobile 扫码确认成功：已确认，请回到网页完成登录" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M8 · 相册扫码已确认</strong>：确认后回到 <code>#/home?qr=approved</code>，显示 banner「已确认，请回到网页完成登录。」；Web 侧随后 exchange → <code>/mfa-verified</code> → 真实 TOTP → <code>/home</code>（<code>web-04-home.png</code>，未选入）。<br>来源：<code>qr-album-e2e.md</code> @ <code>5d8c614d</code>；原图 <code>09-scan-approved.png</code>。</figcaption>
</figure>

### 4.3 指纹 App 锁（L1 本机 UX 门禁）

<figure style="margin: 24px 0">
  <img src="/media/round5/mobile/mobile-biometric-lock.png" alt="Mobile 指纹锁屏：取消指纹验证后仍停留锁屏并显示提示" loading="lazy" style="width: min(300px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 M9 · 指纹锁屏（取消系统 prompt 后仍锁定）</strong>：冷启动 / 后台超时进入锁屏；取消系统 BiometricPrompt 后停留在「指纹解锁」页并提示「已取消指纹验证，仍处于锁定状态。可再次点击「指纹解锁」或选择「使用其他方式登录」。」，未清会话、未导航；再点指纹解锁并 touch → 回首页。该轮 AVD 独立 9 步实测（开启 → 冷启锁 → 取消 → 后台 2s 免验 / 33s 重锁 → 关闭）。<strong>系统 BiometricPrompt 截图是 secure window 全黑（<code>20</code> / <code>30</code> / <code>51</code>），不选入</strong>；行为由 uiautomator 文本 + logcat <code>onAuthenticationSucceeded</code> 佐证。<br>来源：<code>mobile-biometric-implementation.md</code> @ <code>a030fd4d</code>；原图 <code>33-lock-after-cancel.png</code>。</figcaption>
</figure>

---

## 五、Passkey / WebAuthn 证据（Web）

Round2 早间 WebAuthn 真实闭环（`e2e-webauthn-round2.md` @ `496d8cca`，2026-12-19 08:22–08:26）：Chrome headless + 真实页面 + 真实 HTTP / DB；用 **CDP Virtual Authenticator**（`protocol=ctap2`、resident key、user verification）跑通绑定 → 退出 → MFA 选 WebAuthn 登录 → 列表 / 解绑；`run3` 50/50 checks。**不是真实硬件密钥或系统 Passkey**。同一报告还覆盖 TOTP 备用码重新生成 / 旧码失效 / 一次性（未配图）。

<figure style="margin: 24px 0">
  <img src="/media/round5/passkey/passkey-bind-success.png" alt="WebAuthn 安全密钥绑定成功弹窗：E2E Virtual Passkey 2026-12-19" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 PK1 · WebAuthn 绑定成功</strong>：安全设置 → WebAuthn「绑定」→ 再认证 → 填设备名 <code>E2E Virtual Passkey 2026-12-19</code> → <code>navigator.credentials.create</code>（虚拟认证器自动响应）→「注册成功」；<code>register/options</code> 与 <code>register/verify</code> 均 20000，DB <code>sys_user_mfa</code> 新增 webauthn 凭证（counter=1）。<br>来源：<code>e2e-webauthn-round2.md</code> @ <code>496d8cca</code>；原图 <code>06-webauthn-bind-success.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/passkey/passkey-mfa-methods.png" alt="MFA 验证方式页同时出现身份验证器与 WebAuthn 安全密钥两张卡" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 PK2 · 用 Passkey 完成 MFA</strong>：退出重登后 <code>/mfa-verified</code> 同时出现「身份验证器」与「WebAuthn 安全密钥」两张卡；点 WebAuthn 卡 → <code>authenticate/options</code> + <code>authenticate/verify</code> 20000 → <code>/home</code>（该窗口未调用 TOTP verify）。<br>来源：<code>e2e-webauthn-round2.md</code> @ <code>496d8cca</code>；原图 <code>08-mfa-methods-with-webauthn.png</code>。</figcaption>
</figure>

---

## 六、跨端：Web ↔ Desktop 一键登录

Round4 跨端一键登录（`desktop-crossend-cua.md`、`device-intent-audit.md` @ `6766cbba`，修复 `5dba86a7`）：Web `/auth` 点「使用本机桌面端登录」→ 探测 loopback（`127.0.0.1:47823`）→ 桌面弹**原生确认框「确认桌面登录」**→ 点「允许」→ attach / approve → Web claim → `/mfa-verified` → 真 TOTP → Web `/home`；桌面随后重新 MFA 回 `/home`。最终 **17/17 passed**（required 16/16）。

**边界如实**：本轮 **CUA 未获授权**（`cua.getApp` 等待用户批准超时、未获批准；全程没有用 Computer Use）；改用**替代自动化**：Playwright `connectOverCDP` 点真实 Web 按钮 + PowerShell UIA helper 点真实原生「允许」+ 脚本从隔离 clone 库取真实 TOTP。运行在 **win-unpacked Electron 45.8.2（未安装 NSIS）**。修复前 15/17 暴露 device intent 全程无审计（`login_intent_*` 0 条、`sys_log_auth` 未增），`5dba86a7` 修复后复跑 17/17。

<figure style="margin: 24px 0">
  <img src="/media/round5/crossend/crossend-web-entry.png" alt="Web 登录页底部使用本机桌面端登录入口" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 X1 · 跨端入口（Web）</strong>：未登录的 Web <code>/auth</code>；登录卡片底部有「使用本机桌面端登录」按钮（副标题「一键发起，请在桌面端确认」）。点击后先探测本机桌面端，再通知桌面端；这条路径不使用账号密码或二维码。<br>来源：<code>desktop-crossend-cua.md</code> @ <code>6766cbba</code>（修复 <code>5dba86a7</code>）；原图 <code>10-web-auth-entry.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/crossend/crossend-native-confirm.png" alt="桌面原生确认框：确认桌面登录，来自 http://127.0.0.1:3100 的登录请求" loading="lazy" style="width: min(572px, 100%); height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 X2 · 桌面原生确认框「确认桌面登录」</strong>：独立顶层窗口（<code>#32770</code>），显示「来自 http://127.0.0.1:3100 的登录请求」、站点、浏览器 / 系统 UA、匹配码（当次一次性）、发起时间、有效期至（180 秒），按钮「拒绝 / 允许」。<strong>CUA 未获授权</strong>，替代自动化用 PowerShell UIA helper 点击真实「允许」；不是人工/CUA 通过。<br>来源：<code>desktop-crossend-cua.md</code> @ <code>6766cbba</code>（修复 <code>5dba86a7</code>）；原图 <code>05b-native-device-confirm.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/crossend/crossend-web-home.png" alt="跨端一键登录后 Web 到达我的主页" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 X3 · 跨端登录成功（Web）</strong>：允许 → attach / approve → Web claim（先落到 <code>/mfa-verified</code>，见 <code>12a-web-mfa-after-oneclick.png</code>）→ 真 TOTP 20000 → <code>/home</code>；本图为最终 Web 首页（developer）。<br>来源：<code>desktop-crossend-cua.md</code> @ <code>6766cbba</code>（修复 <code>5dba86a7</code>）；原图 <code>12-web-home-after-oneclick.png</code>。</figcaption>
</figure>

<figure style="margin: 24px 0">
  <img src="/media/round5/crossend/crossend-desktop-home.png" alt="跨端登录后桌面端完成 MFA 回到我的主页" loading="lazy" style="width: 100%; height: auto">
  <figcaption style="font-size: 13px; color: var(--vp-c-text-2)"><strong>图 X4 · 跨端登录成功（Desktop）</strong>：桌面端随后重新 MFA 并回 <code>/home</code>（<code>14-desktop-remfa-before.png</code> 为 MFA 前）。最终读数：intentRef <code>9bb8153f5f5e</code>、AuthAudit 7 事件（4 条 <code>login_intent_*</code> 均 <code>kind=device</code>）、<code>sys_log_auth</code> 新增 <code>type=device</code>（69→70）、developer 活跃 <code>admin-desktop</code> 1 + <code>admin-web</code> 1；40608 / 40109 / 40102 = 0。<br>来源：<code>desktop-crossend-cua.md</code> @ <code>6766cbba</code>（修复 <code>5dba86a7</code>）；原图 <code>15-desktop-home-after-remfa.png</code>。</figcaption>
</figure>

---

## 未配图 / 不选：诚实清单

| 节点                                               | 有哪些原图 / 证据                                                                                                                                                                                                 | 为什么没放进图库                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 小程序退出登录                                     | 最终 HEAD 真实 DevTools 复测为**日志证据**：1× <code>POST /w/v1/auth/signout</code> 200、AuthAudit <code>signout/success=1</code>、RT revoked=true、回登录页（`miniapp-signout-fix.md`、`e2e-round4-miniapp.md`） | 本轮截图集没有 signout 画面；不拿其他轮/其他端的图冒充                                    |
| 小程序 MFA                                         | 最终 HEAD 未做 TOTP 绑定/挑战（无 <code>mfa_verify</code>）；仅有 MFA 边界页                                                                                                                                      | 没有可用的真实 MFA 截图；`05-miniapp-mfa-trusted-on.png` 是 QR pass1 的信任页，为控量未选 |
| Web 个人资料页                                     | 本次未单独拍资料页                                                                                                                                                                                                | W8 即「个人设置 → 安全设置」；资料边界见报告                                              |
| Web 策略模拟 / 修订 / 退出确认 / 受保护重定向      | <code>reg-admin-08</code>、<code>reg-root-09</code>、<code>reg-admin-14</code>、<code>reg-admin-16</code> 已留档                                                                                                  | 与 W4/W5 重复度高，为控量未选；读数见 `e2e-round3-web.md`                                 |
| Desktop 策略模拟 / 退出 / 受保护重定向             | <code>09</code>、<code>13</code>、<code>14</code> 已留档                                                                                                                                                          | 同上；D4/D5 已覆盖 Policy Center，登出与重定向以日志/报告为准                             |
| Mobile 重启恢复 / 刷新会话 / 资料保存 / 扫码入口页 | <code>09-session-refreshed</code>、<code>10-session-restored-after-restart</code>、<code>08-profile-saved</code>、<code>06-scan-page</code> 已留档                                                                | 为控量未选；全链路读数见 `e2e-round4-mobile.md`                                           |
| Mobile 系统 BiometricPrompt                        | <code>20-enable-system-prompt</code>、<code>30-coldstart-lock-prompt</code>、<code>51-after-away-over-grace</code>                                                                                                | **secure window 全黑不可读**，不选；M9 + uiautomator / logcat 佐证                        |
| 指纹开启态 / 关闭态                                | <code>21-app-lock-enabled</code>、<code>60-app-lock-disabled</code>、<code>36-home-after-unlock</code>                                                                                                            | 与 M9 同轮；为控量未选（21 的「已开启」态见报告）                                         |
| 跨端失败尝试                                       | <code>12b-web-finish-timeout.png</code>（修复后第 1 次尝试因遗留原生框失败，页面显示过期提示与「重新发起」）                                                                                                      | 属测试环境残留的失败尝试，保留在报告；为聚焦最终成功链未选                                |
| 失败轮 / 诊断截图                                  | <code>diag-guard-…</code>（时间线 33 张）、<code>probe-…</code>、<code>attempt1/2</code>、<code>…-before-audit-fix.png</code>                                                                                     | 重复、模糊或已过时；只保留报告中的如实记账                                                |
| 40122 真实服务端拒绝                               | 无                                                                                                                                                                                                                | 本轮 40122 为 route 注入；真实服务端 40122 浏览器路径未触发（边界，不写成通过）           |

## 敏感处理与敏感扫描

**处理**：

- **35 张**：33 张为原尺寸无损 PNG 重编码（Pillow `optimize=True`；未裁剪、未改像素；去除 EXIF / PNG 文本块等 metadata）；2 张为脱敏 WebP：
  - **W6 `web/web-cap.webp`**：原图右上角「只是一个演示」浮层含演示账号与口令 → 整块马赛克并缩放 1600×1125；CAP 控件与登录卡片保留。
  - **M6 `mobile/mobile-photo-picker.webp`**：相册缩略图中的二维码（一次性 login ticket）→ 整块马赛克；Photo Picker 界面保留。
- **没有**把密码 / TOTP secret / 动态码 / JWT / 原始 ticket 放进图片或本页：口令输入框均为空或圆点；TOTP 截图只取输入前（占位 `000000`）；二维码原图（`web-01-qr.png`、`qr-web-round4.png`）一律不选；登录请求短码是已消费 / 过期 intent 的一次性匹配码（不用于登录）。
- 保留的账号信息属测试数据：`admin` / `developer` / `root`、昵称 `Kaguya`、脱敏账号 `a***n`、测试手机号 `13800138000`、截断设备 ID `d1_…`；不含邮箱/真实手机号/真实姓名。
- 原始证据（含未脱敏原图）只在 gitignored 的 `verification-artifacts/` 与 `e2e/`，不入库。

**扫描**（结果明细见 ignored 报告 `verification-artifacts/2026-12-19-round5/reports/docs-gallery.md`）：

- 图片 metadata：33 张 PNG / 2 张 WebP 解码后 `info` 无自由文本；输出由 Pillow 重写，原图 metadata 不带入。
- 敏感值 needle 扫描：从 `C:/Users/tron/Downloads/account .txt`（仅内存读取）、`apps/server/env-local/.env.development`（`MFA_ENCRYPTION_KEY`、`AUTH_OPAQUE_SECRET`、`RT_ENCRYPTION_KEY` 等）与隔离库 TOTP secret（能连库时，仅内存解密）加载 needles，对 35 张输出图片字节、`apps/docs` 新页面 / README / manifest 扫描；同时扫 JWT-like、Bearer、`v1.<kid>.<hmac>` 三头与长 hex 模式。
- 原图与输出 SHA-256 全部记录在 `manifest.json`；逐张视觉复核（含 W6 / M6 脱敏后复查）。

## 体积、门禁与维护

- 体积：35 张合计 **3,745,565 B（约 3.57 MiB，单份）**；`apps/docs/src/public/` 与 `apps/docs/public/` 各一份（合计约 7.15 MiB）；单张最大 W1 约 435 KB（小于 500 KB），无超过 500 KB 的图；W6 1,007 KB → 168 KB，M6 350 KB → 42 KB。
- 维护：选图、脱敏、重编码与 manifest / README 生成脚本在 `verification-artifacts/2026-12-19-round5/scripts/docs-gallery/`（ignored）；新增截图时请同时更新本页、两份 `media/round5/` 与 `manifest.json`。
- 门禁（本次实跑读数见报告）：`pnpm walnut lint:docs-refs`、`pnpm walnut lint:adr`、`pnpm walnut lint:doc-ts`、`pnpm walnut lint:doc-budget`、`pnpm walnut build:docs`（死链 + 图片 404）、`pnpm exec oxfmt --check`（变更 md）、`git diff --check`。

## 相关页面

- [真机与真实运行时验证](/content/testing/real-device)：手工隔离栈、三件套证据与按端入口；[验证证据地图与复现手册](/content/testing/verification-evidence)：四端证据地图与复现入口。
- [四端演示视频（Web / Desktop / 小程序 / Mobile）](./four-end-video-demos.md)：同一批真实回归的录屏与流程短片（含能力评估与替代方式标注）。
- [ADR 0053：四包客户端 SDK 与会话 / 密钥策略](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)：40122 保留会话、同端 replace、密钥迁移等背景。
- [后端：错误码](../backend/permissions/error-codes.md)、[Cap.js 简易人机验证](../shared/capjs.md)
- 路线图：[Auth](../roadmap/auth.md) · [Desktop](../roadmap/desktop.md) · [Mobile App](../roadmap/mobile-app.md) · [Miniapp](../roadmap/miniapp.md)
