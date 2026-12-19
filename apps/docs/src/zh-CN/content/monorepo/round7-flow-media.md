# Round7 四端流程媒体：小程序 DevTools 原生 RSA 登录实录

> **回答的问题**：小程序官方生态 / weapp-vite / 微信开发者工具有没有录屏能力？Playwright 能不能录 DevTools？OBS / CUA 行不行？复杂流程能不能挂视频到文档站？
>
> **先给结论**：**微信开发者工具没有「屏幕录像 / 导出视频」的官方能力**；官方的「录制回放」录的是**操作步骤脚本**（供 IDE / 云测回放），`miniprogram-automator` 与 weapp-vite 只有**截图**。Playwright `recordVideo` 只适用于浏览器新建 context，录不了 Electron 的 DevTools 窗口；CUA 没有录屏 API。**可行路线 = 可见的 DevTools 正常大窗口 + ffmpeg `gdigrab` 按窗口外框区域实录**——本轮已用它在真实 8/8 的 E2E 运行中录下小程序端完整流程，并接入本站。
>
> 本页：**小程序端 1 段 Round7 真实录屏（新）+ 4 张真实 Automator 截图（新）**；Web / Desktop / Mobile 三段**复用 Round5 真实录屏**并标明出处。录屏是演示 / 流程证据，**不替代 E2E 通过 / 失败读数**；小程序 8/8 与注入细节见 gitignored `verification-artifacts/2026-12-20-round7/reports/e2e-mobile-miniapp.md`。

日期 / 口径：2026-12-20（+08:00）。业务基线：E2E 运行于 `8e887ca5`（起始 main `4143628c`；`8e887ca5` 修了 MFA-pending 会话握手死锁），仅隔离栈（克隆 DB + 独立 Redis DB / 前缀 + 独立端口）。完整能力评估、复现命令、脱敏与门禁见 gitignored `verification-artifacts/2026-12-20-round7/reports/media-recording.md`。

> **Round7 latest 说明（不重录、不伪造）**：本页小程序 48.00s 录屏与 4 张截图的**录制基线是 `8e887ca5`**（v1 签名 + 三路自愈）。
> 之后 main 合入 Sign v2 / 一次性 ticket / 响应签名 / R2-B，**未重录**：`e2e-mobile-miniapp.md` 记录了最终 `b6c56772` 的 **Miniapp run-4（8/8 PASS、v2 10/10）**、**ticket run-7（改密 40119→verify TOTP→ticket→重放成功；40119=4、v2 16 signed）** 与 **Mobile run-7（v2 13/13 + `X-Response-Sign` mfa verify 1 + 自愈 / 冷启 / signout）**，以及 Mid-run `73941b00`（8/8、v2 10/10）与 `4d2eee99` run-6（v2 13/13 + 响应签）——读数以报告 / lead 最终 summary 为准。
> 已落地的协议与流程见 [Round7 实现摘要](./round7-signing-hardening.md)；视频仅作流程展示，**不替代 E2E 读数**，也不声称是最新 HEAD 的录屏。

## 一、小程序能录吗？（能力评估）

| 方案                                    | 结论                            | 实测 / 证据                                                                                                                                                                                                                                                                                                                                                                | 限制                                                                                                              |
| --------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **CUA（内置桌面工具）**                 | ❌ 无录屏 API                   | `cua.getCapabilities()` 的 `methods` 只有 `screenshot`（单帧）与窗口 / 输入操作，没有 `record` / `video`；`systemInput:false`                                                                                                                                                                                                                                              | 产不出视频；委派会话 `cua.getApp(...)` 返回 `APP_APPROVAL_UNAVAILABLE`，也没法用 CUA 去点 OBS / DevTools 界面     |
| **微信开发者工具自带**                  | ⚠️ 有「录制回放」，**不是视频** | 官方文档：[自动化 → 录制回放](https://developers.weixin.qq.com/miniprogram/dev/devtools/auto/record.html)、[云测 → 录制回放](https://developers.weixin.qq.com/miniprogram/dev/devtools/minitest/replay.html)。「工具 → 自动化测试 → 录制回放」录的是操作步骤 / `waitfor` 回放脚本，供回放与云测；`cli.bat --help` 的 `auto-replay` 也是回放用例。**未找到导出 mp4 的入口** | 不能导出可嵌入 docs 的视频                                                                                        |
| **`@weapp-vite/miniprogram-automator`** | ✅ 截图；❌ 无录屏              | `.d.mts` 只有 `screenshot(options?: { path, timeout })`，没有 `record*` / `video` API。实测 `Automator.connect({ wsEndpoint })` → `miniProgram.screenshot()`：1.07 s 得到 289×625 PNG（36,461 B）                                                                                                                                                                          | 只有单帧；窗口大时截图 351×760（等于模拟器逻辑尺寸），不高于窗口录制里的手机画面                                  |
| **weapp-vite 7.13.0（`wv`）**           | ✅ 截图；❌ 无录屏              | `wv --help` 无 `screenshot` / `record` 命令；源码 `weapp-vite/dist/cli.mjs` 有「截图当前页面」dev 热键 `s` → `takeScreenshot`（底层 automator）；没有录制入口                                                                                                                                                                                                              | 同 automator                                                                                                      |
| **Playwright `recordVideo`**            | ❌ 不适用于 DevTools / Electron | `recordVideo` 只能挂在**新建 browser context**（`browser.newContext({ recordVideo })`）；`connectOverCDP` 接入的既有页面 / Electron 窗口不能开始录制（Round5 实测结论）。DevTools 是 Electron 36 桌面应用                                                                                                                                                                  | 只适合 Web（Round5 实录）；录不了小程序模拟器                                                                     |
| **OBS Studio**                          | ⚠️ 已安装，未采用               | `C:\Program Files\obs-studio` 存在；`cua.findApps('OBS')` → OBS Studio。但按 CUA 规则无法在委派会话里 `getApp`（`APP_APPROVAL_UNAVAILABLE`）去选窗口；硬配 OBS 场景 / 窗口源成本高于 ffmpeg                                                                                                                                                                                | 本轮**没有用 OBS 录制**                                                                                           |
| **ffmpeg `gdigrab` 窗口区域**           | ✅ **可用（本轮采用）**         | 系统 PATH 无 ffmpeg；复用 Round5 下载的 `@ffmpeg-installer/win32-x64@4.1.0`（含 gdigrab + libx264）。`-f gdigrab -offset_x/-offset_y/-video_size`（= DevTools 窗口 `GetWindowRect`）+ `libx264`。实测 6 s 探针 + 真流程成片，逐帧确认只含 `walnut-miniapp` 窗口                                                                                                            | 录制时窗口须在前台且不被遮挡；`gdigrab -i title=` 对 Electron 窗口不可靠（Round5 踩坑），故按窗口 rect 录；无音轨 |

> **一句话**：官方没有「把模拟器操作录成 mp4」的原生按钮 / API；Automator / weapp-vite 只给截图。录小程序 = **可见 DevTools 窗口** + **ffmpeg 窗口区域 gdigrab**；OBS / Playwright / CUA 都不是本轮可行路线。

### 1.1 让 DevTools 正常大窗口 + 录制就绪的关键步骤（可复现）

1. 若遗留 `--cli --remote-port` 的**无窗口** DevTools 实例占着旧 HTTP 端口，先 `cli.bat quit --port <旧端口>`；否则 `cli.bat auto --port 3808` 会报 `IDE server ... must be restarted on port 3808 first`。
2. 启动**可见** IDE 并开自动化：
   ```powershell
   & 'C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat' auto `
     --project 'D:\walnut-admin\walnut-admin\apps\miniapp' `
     --auto-port 9421 --trust-project --port 3808 --disable-gpu
   ```
   得到窗口 `walnut-miniapp`（`GetWindowRect` 默认仅 280×600 → 用 `MoveWindow` 调到 **1920×1040**，模拟器约 355×765）。
3. **重建 `dist` 后必须清 DevTools 编译缓存并重编译**（本轮最大的坑）：`dist` 已是 `127.0.0.1:3334`、但 IDE 仍执行旧的 `<your-domain>` bundle；`program.compile()` / `program.clearCache()` 都是 `unimplemented`，重启 IDE 也读旧缓存。有效组合：
   ```powershell
   & 'C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat' cache --clean compile `
     --project 'D:\walnut-admin\walnut-admin\apps\miniapp' --port 3808
   ```
   再给窗口发 **Ctrl+R**（官方当前快捷键表的编译项目；Ctrl+B 已不是）。之后 `capabilitiesState === 'ready'`、`showPasswordMode === true`。
4. 用 `GetWindowRect` 的 rect 作 `gdigrab` 区域（`-offset_x 0 -offset_y 0 -video_size 1920x1040 -i desktop`），录制前 `SetForegroundWindow` 把**自己的** DevTools 窗口置前，录完恢复之前的 foreground；抽帧 / 亮度扫描确认没有窗口重叠或桌面其它内容。
5. 自动化 `program.screenshot()` 会让 DevTools 短暂弹一个 ~280×600 的预览小窗（在右侧空白区、不遮模拟器）；成片已按时间窗把这部分右侧条带替换为干净背景（见 §2 脱敏）。

## 二、小程序真实录屏：OTP 登录 → native RSA 握手 → 三个自愈 → signout

<video controls preload="metadata" poster="/media/round7/video/miniapp-native-rsa-login-demo-poster.png" width="100%" style="max-width: 960px; border-radius: 10px; margin: 16px 0">
  <source src="/media/round7/video/miniapp-native-rsa-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round7/video/miniapp-native-rsa-login-demo.mp4">miniapp-native-rsa-login-demo.mp4</a>。
</video>

| 项          | 实测值                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 类型        | **真实录屏**：ffmpeg `gdigrab` 录可见 DevTools 窗口区域（**非截图合成、非官方录屏**）                                                                                                                                                                                                                                                                                                                                                          |
| 流程        | 邮箱 OTP 新用户注册 / 登录 → 首页（`/auth/permissions` 已签名）→ 首轮 native RSA 握手 → 个人资料（已签名 GET）→ 隔离 Redis 注入 **40113 / 40012 / 40112** 三路自愈 → 重载 home / profile（会话持久化）→ 退出登录回登录页                                                                                                                                                                                                                       |
| 时长 / 大小 | **48.00 s** / **361,222 B**（约 0.35 MB）                                                                                                                                                                                                                                                                                                                                                                                                      |
| 规格        | 1920×1040（完整 DevTools 大窗口：标题栏 + 菜单栏 + 模拟器 + 页面路径），H.264 High + yuv420p，15 fps，无音轨，faststart                                                                                                                                                                                                                                                                                                                        |
| 环境        | 业务基线 `8e887ca5`；微信开发者工具 2.02.2612010；窗口 `walnut-miniapp` 1920×1040，IDE HTTP 3808，automator ws 9421；隔离后端 3334/5234；克隆 DB `walnut_admin_manual_20261220_r7_mobmini`；Redis DB10 + 前缀 `WALNUT_CACHE_R7_MOBMINI`；`apps/miniapp` 以 `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3334/w/v1` 重建（`--minify`，主包 1357.7 KB / 2048 KB）；仅 clone 打开 `app.auth.email.newUserSignup`（新 app-realm 邮箱用户，无 TOTP） |
| 读数        | `miniapp-r7-summary.json` **8/8 steps passed**；35 个 API 请求中 **10 个 signed**（`X-Sign` 64 hex、`X-Nonce` 32 hex 互异、`X-Timestamp` 13 位；0 legacy 头 / 0 旧端点）；握手 challenge/initial/aesKey = **4/4/3**；后端 `verified=7 / mismatch=1 / aesKeyMissing=1`，码 `40113=4 / 40012=4 / 40112=4 / 40099=0`；`login` / `signout` audit 各 1                                                                                              |
| 脱敏        | ① 一次性验证码只在 raw 11.55–12.1 s 的输入框出现 → 成片用空态整行画面覆盖（6.02–6.62 s），逐帧复核为「请输入验证码」占位；② `screenshot()` 预览小窗的 10 个时段把右侧空白条带替换为干净背景；③ 画面含临时测试邮箱 `miniapp-r7-<ts>@example.com`（`example.com` 非真实 PII）与演示用户名 `user_xxxx`；**不含**密码 / TOTP secret / 验证码 / token / cookie / JWT。未脱敏 raw 不交付                                                             |
| 脚本        | 录屏 `verification-artifacts/2026-12-20-round7/video/miniapp/scripts/record-miniapp.ps1`（窗口 `window.ps1`、`send-compile.ps1`）；E2E 驱动 `.../e2e/mobile-miniapp/miniapp-e2e/scripts/miniapp-r7-e2e.mjs`                                                                                                                                                                                                                                    |

### 2.1 流程：登录 → native RSA 握手 → 浏览器式签名 → 自愈

```mermaid
sequenceDiagram
    autonumber
    participant MP as 小程序（DevTools 模拟器）
    participant API as 隔离后端 3334
    Note over MP,API: ffmpeg gdigrab 录整个 1920×1040 DevTools 窗口
    MP->>API: 邮箱 OTP 新用户登录（@NativePreAuth sign-free）
    API-->>MP: AT / RT / sessionKey（登录响应）
    MP->>API: POST /security/sign/challenge {rsaPubKey, force:true}
    API-->>MP: challengeId + RSA-OAEP(nonce)
    MP->>MP: 设备私钥 RSA-OAEP 解 nonce（纯 JS）
    MP->>API: POST /security/sign/initial {challengeId, nonce, rsaPubKey}
    MP->>API: POST /security/sign/aes-key
    API-->>MP: v1 响应信封 → 解出 aesKey + hkdfInfo（仅内存）
    MP->>API: GET /auth/permissions（X-Sign 64hex + X-Timestamp + X-Nonce）
    MP->>API: GET /system/user/me/profile（已签名）
    Note over MP,API: 注入 40113 → 重握手(1/1/1)；注入 40012 → challenge+initial；注入 40112 → 重握手(1/1/1)；每次重放成功
    MP->>API: reload home / profile（sessionKey 来自加密存储；不再握手）
    MP->>API: POST /auth/signout → 回登录页（AT/RT 清空，设备 RSA 保留）
```

> 说明：`40012` 的自愈只走 `challenge → initial`（`recoverDeviceRegistration`），不取 `aes-key`；因此 4 轮里 `aesKey=3`。注入只改隔离 Redis 的本 run 设备键（删 `SECURITY:SIGN:AES_KEY` / `SECURITY:RSA:PUB_KEY`，或改坏 cached aesKey），未动其它 key / DB。

### 2.2 关键节点真实截图（Automator `screenshot()`，非视频抽帧）

| 登录页：邮箱验证码已发送                                                      | 首页：登录后首批已签名请求                      |
| ----------------------------------------------------------------------------- | ----------------------------------------------- |
| ![登录页：邮箱验证码已发送](/media/round7/miniapp/miniapp-login-otp-sent.png) | ![首页](/media/round7/miniapp/miniapp-home.png) |
| 351×760；验证码为空态；临时测试邮箱 `miniapp-r7-<ts>@example.com`             | 351×760；OTP 登录 → 首轮握手 → 签名请求后进入   |

| 个人资料：已签名 GET 成功                              | 退出后回登录页（AT/RT 清、设备 RSA 留）                       |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| ![个人资料](/media/round7/miniapp/miniapp-profile.png) | ![退出后登录页](/media/round7/miniapp/miniapp-signed-out.png) |
| 351×760；`profileLoaded=true`                          | 351×760；`signout` 200                                        |

> 这 4 张是 E2E 脚本在同一轮真实 DevTools 运行里用 `miniProgram.screenshot()` 采的（`miniapp-e2e/screenshots/`），未裁剪 / 未改像素；完整 10 张与三路自愈截图见 gitignored `e2e/mobile-miniapp/miniapp-e2e/screenshots/`。

## 三、Web / Desktop / Mobile：复用 Round5 真实录屏（本轮未重录）

> 以下三段是 **Round5（HEAD `731cdb88`）的真实录屏**，原样复用、**本轮没有重录**；逐段流程 / 读数 / 脱敏 / 边界见 [四端演示视频](./four-end-video-demos.md)。本轮 8e887ca5 上的 Web + Desktop 真实 E2E（非视频）与结论见 gitignored `verification-artifacts/2026-12-20-round7/reports/e2e-web-desktop.md`。

**Web（Round5）**：登录 → CAP / OPAQUE → TOTP → 首页 → 策略中心 → 退出；38.96 s / 3.18 MB，Playwright `recordVideo` 真实录屏。

<video controls preload="metadata" poster="/media/round5/video/web-login-demo-poster.png" width="100%" style="max-width: 860px; border-radius: 10px; margin: 12px 0">
  <source src="/media/round5/video/web-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round5/video/web-login-demo.mp4">web-login-demo.mp4</a>。
</video>

**Desktop（Round5）**：Electron `win-unpacked` 登录 → TOTP → 首页 → 策略中心 → 退出；24.93 s / 2.40 MB，ffmpeg `gdigrab` 真实录屏。

<video controls preload="metadata" poster="/media/round5/video/desktop-login-demo-poster.png" width="100%" style="max-width: 860px; border-radius: 10px; margin: 12px 0">
  <source src="/media/round5/video/desktop-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round5/video/desktop-login-demo.mp4">desktop-login-demo.mp4</a>。
</video>

**Mobile（Round5，AVD）**：Android 模拟器登录 → TOTP → 首页 → 个人资料 → 退出；25.80 s / 0.33 MB，`adb shell screenrecord` 真实录屏。

<video controls preload="metadata" poster="/media/round5/video/mobile-login-demo-poster.png" width="360" style="max-width: 100%; border-radius: 12px; margin: 12px 0">
  <source src="/media/round5/video/mobile-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round5/video/mobile-login-demo.mp4">mobile-login-demo.mp4</a>。
</video>

**四端媒体一览**

| 端      | 本轮素材                                                | 类型 / 时点                              | 流程                                                                        |
| ------- | ------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------- |
| Web     | `/media/round5/video/web-login-demo.mp4`                | Round5 真实录屏（731cdb88，未重录）      | 登录 → CAP / OPAQUE → TOTP → 首页 → 策略中心 → 退出                         |
| Desktop | `/media/round5/video/desktop-login-demo.mp4`            | Round5 真实录屏（731cdb88，未重录）      | Electron 登录 → TOTP → 首页 → 策略中心 → 退出                               |
| Mobile  | `/media/round5/video/mobile-login-demo.mp4`             | Round5 真实录屏（731cdb88，未重录；AVD） | 登录 → TOTP → 首页 → 个人资料 → 退出                                        |
| 小程序  | `/media/round7/video/miniapp-native-rsa-login-demo.mp4` | **Round7 真实录屏（8e887ca5，新）**      | OTP 登录 → native RSA 握手 → profile → 40113/40012/40112 自愈 → 重载 → 退出 |

## 四、边界与复现

- **没有用截图假冒录屏**：小程序成片是 `gdigrab` 逐帧录下的真实窗口；仅 ①验证码行空态覆盖 ②`screenshot()` 预览小窗的右侧空白条带替换 两处后处理，其余画面原样（未加速 / 未拼接）。
- **模拟器不是真机**：小程序画面来自 DevTools 的 `iPhone 12/…` 模拟器；真机 / 体验版仍需在微信后台配合法域名并另行验证。
- **不是官方录屏 / 不是自动录像**：DevTools 官方「录制回放」是步骤脚本；本片依赖外部 ffmpeg 与前台窗口，录制期间窗口被遮挡会失效（本轮用前景置前 + 抽帧核对保证）。
- **不替代 E2E**：`miniapp-r7-summary.json` 8/8 PASS 与 `miniapp-header-check.json`（10/10 signed、0 legacy、0 problems）是独立证据；视频只做展示。完整证据与未做项见 `verification-artifacts/2026-12-20-round7/reports/e2e-mobile-miniapp.md`、`media-recording.md`。
- **产物与哈希**：`apps/docs/src/public/media/round7/`（+ `apps/docs/public/media/round7/` 镜像）的 `README.md` 列了文件 → 来源 → sha256；原始脚本 / 日志 / 抽帧 / 未脱敏 raw 均在 gitignored `verification-artifacts/2026-12-20-round7/video/miniapp/`。
- **未做**：小程序真机录屏；OBS 窗口捕获（已安装但未走通）；用当前 HEAD 重录 Web / Desktop / Mobile（复用 Round5）；把 3 路自愈的瞬时错误码画面单独特写（它们只是 profile 重载前后的短暂 loading，画面与 4 张静态截图一致）。
