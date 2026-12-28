---
docType: report
owner: monorepo
---

# 四端演示视频：录屏能力评估与真实流程短片

> **回答的问题**：用户问「有没有内置的录视频能力？把外部端、桌面端、小程序端和 APP 模拟器上的操作都做一个录屏放到文档站」。
>
> **先给结论**：**没有内置录屏工具**。CUA 工具面只有截图、窗口与输入自动化，没有录制 / 导出视频的 API；本轮验证可行的替代是 **Playwright `recordVideo`**（浏览器自带）、**Android `adb shell screenrecord`**（AVD / 真机）与 **ffmpeg `gdigrab`**（Windows 窗口区域，需要自备 ffmpeg）。
>
> 本轮实际产出 **Web / Mobile / Desktop 三段真实录屏**（H.264 MP4，15–40 s、每段 ≤5 MB）；**小程序端本轮未录**，原因与替代见 §五。本页只嵌入**真实录制**的短片，并逐段写明流程、时长、大小、脱敏与边界。**没有用截图假装录屏**。同批真实截图见 [四端基线截图与关键节点图库](./four-end-screenshot-gallery.md)。

日期 / 口径：2026-12-19，HEAD `731cdb88`，四个端各用独立隔离栈（克隆 DB + 独立 Redis DB / 前缀 + 独立端口）。脚本、日志与原始帧在 gitignored 的 `verification-artifacts/2026-12-19-round5/video/`；完整报告见 `verification-artifacts/2026-12-19-round5/reports/docs-video.md`。**视频是演示材料，不替代各端回归报告的通过/失败读数**。

## 一、能力评估（实测结论）

| 方案                                 | 本轮实测                 | 适用范围                 | 关键限制 / 实测命令                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CUA / 内置桌面工具**               | ❌ 无录屏 API            | 只能截图                 | 工具面只有 `getScreenshot`（单帧）与鼠标键盘 / 窗口操作，没有帧序列录制或视频导出；**没有内置录屏**，本轮也没有 CUA 录出的视频                                                                                                                                                                                                                                                                                                                                          |
| **Playwright `recordVideo`**         | ✅ Web 真实录屏 1 段     | 浏览器                   | `browser.newContext({ recordVideo: { dir, size } })` 必须**新建 context**，不能挂在已有 CDP 页面上；`context.close()` 后 `page.video().path()` 才是完整 WebM（VP9）。需把 `userAgent` 设为正常浏览器 UA——默认 `HeadlessChrome` UA 会被安全守卫按 bot 拦成 `40608`（本轮踩到）                                                                                                                                                                                           |
| **Android `adb shell screenrecord`** | ✅ Mobile 真实录屏 1 段  | AVD / 真机（本轮仅 AVD） | `screenrecord --time-limit 70 --bit-rate 2M /sdcard/x.mp4`；H.264 Baseline MP4、无音轨、变帧率；结束用 `pkill -INT screenrecord` 后用 `adb pull` 取回。录制加输入都走真实 `adb input tap` + WebView `Input.insertText`                                                                                                                                                                                                                                                  |
| **ffmpeg `gdigrab`（Windows 窗口）** | ✅ Desktop 真实录屏 1 段 | Windows 桌面窗口         | 系统 PATH **没有** ffmpeg / ffprobe；从 npmmirror 下载 `@ffmpeg-installer/win32-x64@4.1.0` 解压到 ignored 的 `verification-artifacts/2026-12-19-round5/video/tools/`（ffmpeg.exe 约 64 MB，含 libx264 + gdigrab，无 ffprobe）。`-f gdigrab -i title=…` 实测**找不到** Electron 窗口（精确标题、中英文子串都报 `Can't find window`）；改为按窗口外框的 `-offset_x/-offset_y/-video_size` 录制桌面区域，并用 `SetForegroundWindow` 把目标窗口置前、逐帧核对画面只含该窗口 |
| **微信开发者工具**                   | ❌ 本轮未录              | 小程序 DevTools          | DevTools 没有可直接导出的录屏接口；如需视频只能走同一套 ffmpeg 窗口区域录制（或截图序列合成）。本轮时间优先给了 Web / Mobile / Desktop，**小程序未录**，不冒充；替代见 [截图图库](./four-end-screenshot-gallery.md) 中小程序的真实 DevTools 截图                                                                                                                                                                                                                        |

**一句话**：内置能力只有截图；要视频得外接 **Playwright（Web）/ adb（Android）/ ffmpeg（Windows 窗口）**。三种方式在本轮都真实跑通并产出了可播放的 H.264 MP4。

## 二、Web 真实录屏：登录 → CAP/OPAQUE → TOTP → 首页 → 策略中心 → 退出

<video controls preload="metadata" poster="/media/round5/video/web-login-demo-poster.png" width="100%" style="max-width: 860px; border-radius: 10px; margin: 16px 0">
  <source src="/media/round5/video/web-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round5/video/web-login-demo.mp4">web-login-demo.mp4</a>。
</video>

| 项          | 实测值                                                                                                                                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 类型        | **真实录屏**（Playwright `recordVideo`，新建 context；非截图合成）                                                                                                                                                                                             |
| 流程        | `/auth` 登录页 → 填写 admin 账号 / 口令 → 点击人机验证 CAP → OPAQUE 登录 → `/mfa-verified` → TOTP 动态码 → `/home` 首页 → 策略中心目录 → 模式 → 限时例外 → 仿真干跑「运行仿真」→ 头像菜单退出登录 → 确认 → 回到 `/auth`                                        |
| 时长 / 大小 | **38.96 s** / **3.18 MB**（3,183,794 B）                                                                                                                                                                                                                       |
| 规格        | 1280×720，H.264 High + yuv420p，25 fps，无音轨；原录制为 VP9 WebM（41.32 s），裁掉开头 1.5 s 引导画面并转码为 H.264 MP4（faststart）                                                                                                                           |
| 环境        | HEAD `731cdb88`；真实 Chromium（Playwright 自带）headless；admin 当前 dist（`index.html` sha256 `E955337A…B3D242D`）经 3170 静态代理 → 隔离后端 3370 / socket 5270；克隆 DB `walnut_admin_manual_20261219_r5video`；Redis DB13 + 独立前缀；前端未走 dev server |
| 读数        | summary 9/9 checks：`opaque/login/start` + `finish` 20000、MFA verify 20000、`policy-center/simulate` 20000、signout 20000、登录页 / 首页 / 策略中心均可见                                                                                                     |
| 脱敏        | 登录页公开演示口令提示 toast 用录制专用 CSS 隐藏；TOTP 输入框用 `-webkit-text-security: disc` 录成圆点（口令框本身是原生密码框）；**画面不含密码 / TOTP 数字 / token / cookie**                                                                                |
| 脚本        | `verification-artifacts/2026-12-19-round5/video/scripts/web-record.mjs`（`web-record-summary.json`、`web-record.log`）                                                                                                                                         |

> 说明：`gdigrab` / `recordVideo` 的等待节奏为演示做了放慢（例如登录页停留约 1.4 s、CAP 点击、MFA 提交后停留），因此时长比真实操作略长；没有改任何业务逻辑。

## 三、Mobile 真实录屏：Android AVD 上登录 → TOTP → 首页 → 个人资料 → 退出

<video controls preload="metadata" poster="/media/round5/video/mobile-login-demo-poster.png" width="360" style="max-width: 100%; border-radius: 12px; margin: 16px 0">
  <source src="/media/round5/video/mobile-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round5/video/mobile-login-demo.mp4">mobile-login-demo.mp4</a>。
</video>

| 项          | 实测值                                                                                                                                                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 类型        | **真实录屏**（`adb shell screenrecord` 录 AVD 画面 + 真实 `adb input tap` 操作；非截图合成）                                                                                                                                                                                                                                   |
| 流程        | 登录页（默认手机验证码 tab）→ 密码 tab → 填 admin 账号 / 口令 → OPAQUE 登录 → 两步验证 → TOTP 动态码 → 已登录首页 → 个人资料（加载成功）→ 返回首页 → 退出登录 → 「正在返回登录页…」退出过渡（成片结束；退出后回到登录页的截图见同目录证据 `mobile-09-after-signout.png`）                                                      |
| 时长 / 大小 | **25.80 s** / **0.33 MB**（332,370 B）                                                                                                                                                                                                                                                                                         |
| 规格        | 720×1600（竖屏，源 1080×2400），H.264 High + yuv420p，15 fps 恒定（源是屏幕变帧率，重载主机上平均约 3.8 fps），无音轨                                                                                                                                                                                                          |
| 环境        | HEAD `731cdb88` 重新构建的 stock debug APK（`VITE_API_BASE_URL=http://10.0.2.2:3374/w/v1`，sha256 `60D7DC6F…B535DA`，13,544,716 B）；headless AVD `walnut-pixel`（Android 15，`sdk_gphone64_x86_64`）；隔离后端 3374 / socket 5274；克隆 DB `walnut_admin_manual_20261219_r5video_mobile`；Redis DB14 + 独立前缀；**不是真机** |
| 读数        | `mobile-record-summary.json` 4/4 checks：loginScreen、mfaVerified（到 `home-screen`）、profileLoaded、signout；42 条网络事件；真机/模拟器之外的真实 WebView + 真后端                                                                                                                                                           |
| 脱敏        | ① TOTP 输入框用 CSS 录成圆点；② Android WebView 会在**被聚焦的掩码输入框**短暂显示最后一位——原始帧在约 8.6–9.5 s（口令末位）与 15.6–16.5 s（TOTP 末位）出现该现象，成片用**同帧干净字段区域**覆盖这两小段（8.4–9.55 s、15.5–16.55 s），并已抽帧核对全部为圆点；未脱敏 raw 不交付                                               |
| 脚本        | `verification-artifacts/2026-12-19-round5/video/scripts/mobile-record.mjs`（`mobile-record.ps1` 安装/拉起；`mobile-record-summary.json`、`mobile-record.log`）                                                                                                                                                                 |

> AVD 在重载主机上首次启动出现过系统级「System UI isn't responding」弹窗，已点掉并对该 AVD 设置 `hide_error_dialogs=1`；随后冷启重录，成片内无弹窗。模拟器为无窗口软件渲染，变帧率偏低，转码时统一到 15 fps 并降到 720×1600。

## 四、Desktop 真实录屏：win-unpacked Electron 登录 → TOTP → 首页 → 策略中心 → 退出

<video controls preload="metadata" poster="/media/round5/video/desktop-login-demo-poster.png" width="100%" style="max-width: 860px; border-radius: 10px; margin: 16px 0">
  <source src="/media/round5/video/desktop-login-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round5/video/desktop-login-demo.mp4">desktop-login-demo.mp4</a>。
</video>

| 项          | 实测值                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 类型        | **真实录屏**（ffmpeg `gdigrab` 录 Electron win-unpacked 窗口区域；非截图合成）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 流程        | 窗口 `认证 - Walnut Admin` 登录页 → CAP 人机验证 → admin 账号 / 口令 → OPAQUE → `/mfa-verified` → TOTP → `/home` → 策略中心（策略目录 → 模式）→ 头像菜单退出登录 → 确认 → 回到 `/auth` 登录页                                                                                                                                                                                                                                                                                                                                                                     |
| 时长 / 大小 | **24.93 s** / **2.40 MB**（2,395,076 B）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 规格        | 1280×800（含 Electron 标题栏 / 菜单栏），H.264 High + yuv420p，15 fps，无音轨，faststart；gdigrab 直接录成 H.264 MP4，未再转码 / 未裁剪                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 环境        | HEAD `731cdb88`；`pnpm --filter @walnut/desktop dist:pack` 重打的 `apps/desktop/release/win-unpacked`（Electron 45.8.2 / Chromium 156；内嵌 admin dist `index.html` sha256 `E955337A…B3D242D`，与当前 admin dist 一致；**未安装 NSIS**）；CDP 9345；loopback 47824；隔离 `--user-data-dir` + `APPDATA` / `LOCALAPPDATA`（`D:\walnut-verify\r5video-desktop`）；隔离后端 3376 / socket 5276；克隆 DB `walnut_admin_manual_20261219_r5video_desktop`；Redis DB15；gdigrab 区域 `(320,116) 1280×800`，录制前后用 `SetForegroundWindow` 把目标窗口置前并核对窗口 rect |
| 读数        | `desktop-record-summary.json` 8/8 checks：OPAQUE `login/start` + `finish` 20000、MFA verify 20000、policy catalog 20000、登录页 / 首页 / 策略中心 / 退出后 `/auth` 均可见；55 条 API 记录                                                                                                                                                                                                                                                                                                                                                                         |
| 脱敏        | 口令框为原生密码框，TOTP 输入框用 CSS 录成圆点；5 fps 抽帧核对两个输入框全程只有圆点（无 Android 那种末位字符外露）；首启引导 tour 与 GitHub star 提示用 UI 自己「不再显示」的两个 cookie 跳过（第一次尝试时 tour 遮住了「模式」按钮导致点击超时，失败证据保留在 `desktop-99-failure.png`）；公开演示口令提示 toast 用 CSS 隐藏                                                                                                                                                                                                                                   |
| 脚本        | `verification-artifacts/2026-12-19-round5/video/scripts/desktop-record.mjs`（`launch-desktop.ps1`、`gen-summary-keys.mjs`、`clone-db-desktop.mjs`；`desktop-record-summary.json`、`desktop-record.log`）                                                                                                                                                                                                                                                                                                                                                          |

> **录法边界（如实）**：`gdigrab -i title=…` 实测找不到 Electron 窗口（精确中文标题与 ASCII 子串均 `Can't find window`），所以 Desktop 录的是**与目标窗口外框完全重合的桌面区域**（`-offset_x 320 -offset_y 116 -video_size 1280x800`），并在录制前后 `SetForegroundWindow` 把该窗口置前；contact sheet 与关键帧逐张核对只出现自己的 `Walnut Admin` 窗口（含 `策略中心 - Walnut Admin` 标题栏），没有录到桌面其它内容。这一方式依赖窗口保持前台——若录制时被别的窗口遮挡，画面会不可用；本轮成片已核对可用。没有采用整屏录制或截图替代。
>
> 另：登录后进入 `/home` 与跳转策略中心时，应用自身有短暂的加载空白帧（路由切换），是真实行为，未剪掉。

## 五、小程序端：本轮未录（如实说明）

- **未录**。CUA 无内置录屏；微信开发者工具也没有可直接导出的录屏接口。要产出视频需另起 DevTools 仿真器 + automator 驱动，再用 ffmpeg 对 DevTools 窗口做区域录制（同 Desktop 的方式）。
- 本轮在 Web / Mobile / Desktop 三段真实录屏后时间用尽，没有为小程序录屏，**也没有用截图冒充录屏**。
- 替代：真实 DevTools 跑出的登录 / OTP / home / profile / signout / QR 等截图已在 [四端基线截图与关键节点图库](./four-end-screenshot-gallery.md)（来源为 Round2–Round4 的小程序真实回归）。
- 如果后续要补：可复用 `verification-artifacts/2026-12-19-round5/video/scripts/desktop-record.mjs` 里的 ffmpeg `gdigrab` 区域录制 + `SetForegroundWindow` 模式；窗口标题为微信开发者工具的项目窗口，边界同样需要逐帧核对。

## 六、复现、产物与边界

**产物（两处镜像）**：VitePress `srcDir: 'src'`，构建实际拷贝的是 `apps/docs/src/public/`；因此视频同时放在 `apps/docs/public/media/round5/video/` 与 `apps/docs/src/public/media/round5/video/`（两处内容一致）。本页引用的文件：

- `/media/round5/video/web-login-demo.mp4`（3,183,794 B）、`web-login-demo-poster.png`
- `/media/round5/video/mobile-login-demo.mp4`（332,370 B）、`mobile-login-demo-poster.png`
- `/media/round5/video/desktop-login-demo.mp4`（2,395,076 B）、`desktop-login-demo-poster.png`

**工作脚本（gitignored，不入库）**：`verification-artifacts/2026-12-19-round5/video/scripts/`——`web-record.mjs`、`mobile-record.mjs` + `mobile-record.ps1`、`desktop-record.mjs`、`launch-desktop.ps1`、`clone-db*.mjs`、`start-backend.ps1`（隔离 DB / Redis / 端口）、`build-mobile-apk.ps1`；ffmpeg 位于同目录树 `video/tools/package/ffmpeg.exe`。

**安全边界**：

- 所有账号口令从本机 `account .txt` 只在内存读取；TOTP secret 从克隆 DB 用 `MFA_ENCRYPTION_KEY` 只在内存解密；**不写日志、不写截图、不写视频**。
- 没有操作 dev / 生产库，没有 `FLUSH` Redis；只用自己的克隆 DB、独立 Redis DB / 前缀与端口（3370/5270、3374/5274、3376/5276、47824、9345、3170）。
- 没有 commit / push，没有改业务源码 / 依赖 / lock；没有安装 NSIS；没有碰用户 Chrome / 其它 Agent 的 worktree。
- 视频与截图的敏感扫描（口令 / TOTP 明文 / JWT / accessToken / refreshToken / sessionKey）零命中，详见报告。

**能力 / 素材边界**：

- **CUA 无内置录屏**，本轮所有视频都不是 CUA 录的。
- Mobile 是 **AVD 模拟器**，不是真机；Desktop 是 **win-unpacked**（未安装 NSIS），不是安装版；Web 是 admin 当前 dist + 隔离后端，不是线上演示站。
- Desktop 用「窗口外框的桌面区域」录制而不是按标题抓窗口（`gdigrab title=` 实测失败）；录制时目标窗口被 `SetForegroundWindow` 置前，逐帧检查只出现该 Electron 窗口。若录制期间别的窗口盖上来，画面会不可用——本轮成片已核对可用。
- 为了让演示连贯，登录后自动跳过了首启引导 tour / GitHub star 提示（写的是 UI 自己「不再显示」的 cookie），策略中心只展示读取与干跑，不做真实策略修改。
- 演示节奏放慢、时长取舍与转码（裁剪 / 缩放 / fps / CRF）只影响观感，不改变操作真实性。

## 七、Round16：Policy Center 五页签录屏（V-01）

- **成片**：[`policy-center-walkthrough.mp4`](/media/round16/policy-center/policy-center-walkthrough.mp4)（43.08s / 1440×900 / H.264 High yuv420p / 25 fps / 1.51 MB；[poster](/media/round16/policy-center/policy-center-walkthrough-poster.png)）。采集 as-of `dcc8f0e15`；raw webm 88.44s，裁掉登录段 20.57s。
- **采集口径**：真实 admin UI + 真实后端，新浏览器设备走真实 UI 登录（CAP + MFA TOTP，登录段不进成片）→ `/system/policy-center`：策略目录（折叠只读组 → 筛选 `auth.risk.thresholds` → FamilyEditor「编辑策略族值」后取消；再筛 `auth.client-policy` 8 个端策略行）→ 历史与回滚（空态 + 筛选区）→ 模式（5 行 → 打开「调整模式」选观察 → 取消）→ 限时例外（空态）→ 仿真干跑（appSettings / loginEntries 草稿 + capabilities → 82 个样本 / 1 个变化）。**全程只读 / 取消，无策略写入**；仿真为服务端只读干跑。
- **截图（10 张，`/media/round16/policy-center/`）**：[01 目录总览](/media/round16/policy-center/01-catalog-overview.png) ｜ [02 筛选 auth.risk.thresholds](/media/round16/policy-center/02-catalog-filter-risk-thresholds.png) ｜ [03 FamilyEditor（取消）](/media/round16/policy-center/03-family-editor-risk-thresholds.png) ｜ [04 client-policy 8 端](/media/round16/policy-center/04-catalog-client-policy.png) ｜ [05 历史与回滚空态](/media/round16/policy-center/05-revisions-empty.png) ｜ [06 模式 5 行](/media/round16/policy-center/06-modes.png) ｜ [07 调整模式弹窗](/media/round16/policy-center/07-mode-dialog-observe.png) ｜ [08 限时例外空态](/media/round16/policy-center/08-exceptions-empty.png) ｜ [09 仿真表单](/media/round16/policy-center/09-simulate-form.png) ｜ [10 仿真结果](/media/round16/policy-center/10-simulate-result.png)
- **复跑**：`E2E_MEDIA_CAPTURE=1 node apps/e2e/scripts/run.ts --project=media tests/media/round16-policy-center.spec.ts`。逐文件说明 / 脱敏 / 前置 / 原始日志见 `public/media/round16/README.md` 与 `verification-artifacts/round16/media-policy/`；ffmpeg 默认取 round5 tools，可用 `ROUND16_FFMPEG` 覆盖。
- **边界**：录屏只证明当前构建下这些页面可到达、可读、可仿真；不证明策略写入 / 回滚的因果与 observe 窗口，也不替代 Guard 的真实触发证据。历史与例外为空是该基线真实状态，未造写操作；逐策略视觉仍有缺口（已删除的旧策略族不再补采）。目录事实为当时 registry `1.5.0` / 37 descriptors / 44 预期行（as-of `dcc8f0e15`；此后统一账号模型已删除旧策略族，当前以 registry 源码为准）；缺口与后续采集项见 [验证证据地图](/content/testing/verification-evidence) 与 [四端证据缺口](/content/errors/evidence-native)。

## 八、相关页面

- [四端基线截图与关键节点图库](./four-end-screenshot-gallery.md)：同一批真实回归的关键界面截图（Web / Desktop / 小程序 / Mobile / Passkey / 跨端）。
- [真机与真实运行时验证](/content/testing/real-device)：手工闭环的三件套证据、隔离 PG / Redis 与端口约定；[验证证据地图与复现手册](/content/testing/verification-evidence)：四端证据索引。
