---
docType: guide
owner: monorepo
---

# 跨端同屏录屏：左右分栏版式与录制手册

> **回答的问题**：复杂策略 / 认证链路往往跨账号、跨端；同一个视频需要同时看到 Web 横屏与手机（或小程序）竖屏。本页给出已经落地的 16:9 左右分栏版式、两端录制与对齐方法、脱敏规则、验收清单，以及按优先级维护的跨端场景清单。
>
> **先看效果**：下面的版式样片用两段**独立**真实录屏验证「同屏长什么样」；真实联动样例见第五节，展示 Web 管理端锁定设备 → 手机 40606 设备锁定页 → Web 解锁 → 手机重新检测恢复。样片与联动在标题条上明确区分，不把剪接包装成因果。

<video controls preload="metadata" poster="/media/round17/cross-end/composite-layout-demo-poster.png" width="100%" style="max-width: 960px; border-radius: 10px; margin: 16px 0">
  <source src="/media/round17/cross-end/composite-layout-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round17/cross-end/composite-layout-demo.mp4">composite-layout-demo.mp4</a>。
</video>

| 项   | 值                                                                   |
| ---- | -------------------------------------------------------------------- |
| 类型 | **版式样片**：两段独立真实录屏（非同一次操作），只验证同屏版式       |
| 规格 | 1600×900（16:9）· 15 fps · H.264 High + yuv420p · faststart · 无音轨 |
| 左槽 | Web 策略中心 / Chrome 1440×900 → 1000×625（16:10 等比）              |
| 右槽 | Android AVD 登录态与密钥重置 / 1080×2400 → 281×625（≈9:20）          |
| 目的 | 验证标题条、端名、场景说明、步骤条与两端的可读性；不证明两端因果     |

## 一、两条路线：版式样片与真实联动

| 路线     | 回答什么                     | 素材要求                               | 标题条强制标记                                                          |
| -------- | ---------------------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| 版式样片 | 「同屏长什么样、能不能读」   | 已有真实录屏各取一段独立裁剪           | 琥珀色 `版式样片 · LAYOUT SAMPLE` + 「两段独立真实录屏 · 非同一次联动」 |
| 真实联动 | 「一端操作，另一端真的响应」 | 同一次运行、同一时间轴、事件有后端读数 | 绿色 `真实联动 · LIVE LINKED RUN` + 场景说明                            |

> 版式样片不能写成联动证据；真实联动也不靠旁白，而靠事件时间、响应码与 DB 行三类读数。两者用同一个合成器、同一个版式，只换标题与步骤条。

**什么时候值得做同屏**：一个现象必须两端同时在场才能解释 —— 一端改了策略 / 状态，另一端的行为随之变化；或同一账号 / 同一设备在不同端上的状态需要对照。单端就能说清的操作不要为分屏而分屏。

## 二、版式规格（合成器已固化）

```text
1600 × 900 · 48px 安全边距
┌─ 标题区 y=24..132 ────────────────────────────────────────────────┐
│ eyebrow 13px · 标题 40px bold · 副标题 16px        [路线徽标]      │
│                                                     说明 14px 右对齐 │
├─ 端名标签 y=142..172 ────────────── 分隔线 ─────── 端名标签 ───────┤
│ WEB 管理端 · 横屏 · Chrome · 1440×900    场景       MOBILE APP · 竖屏│
│ ┌──────────────────────────────────────┐  ┆  ┌───────────────────┐ │
│ │ 左槽 1000×625（16:10）               │ 同屏 │ 右槽 281×625      │ │
│ │                                      │  ┆  │ （9:20 + 12px 边框）│ │
│ └──────────────────────────────────────┘  ┆  └───────────────────┘ │
├─ 步骤条 y=828..882：4 格，当前格高亮 ──────────────────────────────┤
│ 01 标题 / detail │ 02 ... │ 03 ... │ 04 ...                        │
├─ 进度条 y=888..891 + 时间码 13px 等宽 ─────────────────────────────┤
└───────────────────────────────────────────────────────────────────┘
```

| 区域     | 规格                                                                                             | 约束 / 理由                                                                |
| -------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| 画布     | 1600×900，16:9，15 fps；H.264 High + yuv420p + faststart；无音轨                                 | 15 fps 对静态 UI 足够；手机源 1.92 fps 需重采样                            |
| 安全边距 | 左右 48 px；标题区 y≤132；视频区 y=182..807                                                      | 不把任何 UI 压到边缘；手机外框可超出视频线 12 px（y=170..819）             |
| 左槽     | 1000×625（16:10）；Web 1440×900 / Desktop 1280×800 等比缩放                                      | 不裁切 UI；`1440×900 → 1000×625` 恰为 16:10                                |
| 右槽     | 屏 281×625（≈9:20），外框 305×649，圆角 22 / 30                                                  | 1080×2400 等比；小程序 9:16 需另设槽宽（高 625 → 352 宽），保持右缘对齐    |
| 标题条   | 40px 微软雅黑 Bold；副标题 16px；eyebrow 13px；右侧徽标 15px bold + 说明 14px                    | 中文由 Pillow 用 `msyh.ttc` 渲染，不走 ffmpeg drawtext 的字体探测          |
| 端名标签 | 15px bold 胶囊 + 14px 规格；左端场景右对齐                                                       | 端名与素材必须一一对应；不写「外部端」这类含糊词                           |
| 步骤条   | 4 格；编号 13px；标题 16px bold；detail 13px；当前格青色描边 + 左侧色条                          | 单格可用宽度约 307px，超宽自动降到 11–13px；仍放不下就改文案，不缩到不可读 |
| 时间码   | 13px Consolas 等宽，右下；进度条 3px 横贯                                                        | 方便回查原始录制与剪辑定位；不外挂 SRT                                     |
| 配色     | 底 `#060B16→#0B1424`；正文 `#F8FAFC`；弱 `#94A3B8`；强调 `#38BDF8`；琥珀 `#FCD34D`；绿 `#6EE7B7` | 徽标色即语义：琥珀=样片、绿=真实联动、蓝=端名                              |

**文案规则**：

- 标题一句话说清「哪端 × 哪端、做什么」，副标题补来源与限定；路线徽标与 `note` 不省略。
- 步骤条只写两端各自「正在发生什么」；不要写「然后」「导致」这类未经证实的因果，真实联动才可写「→」。
- 字幕不烧在 UI 上：章节级说明由步骤条承担；确有逐句旁白需求时另配 `.srt` 或音频，不覆盖画面。
- 步骤条切换时间点与素材实际动作对齐；剪掉哪段就把 `at` 跟着改，不要留下空章节。

## 三、素材地图

| 素材                                                      | 规格                                  | 内容                                         | 用途 / 边界                                                      |
| --------------------------------------------------------- | ------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| `.../round16/policy-center/policy-center-walkthrough.mp4` | 1440×900 · 43.08 s · 25 fps           | Web 策略中心目录 / 家族 / 模式 / 仿真干跑    | 版式样片左槽；已登录后的真实 UI                                  |
| `.../native-v3/recordings/round17-mobile-v3.mp4`          | 1080×2400 · 85.78 s · 1.92 fps 变帧率 | Android 登录 → MFA → 个人资料 → 安全重置密钥 | 版式样片右槽（取 31–63 s，拉伸到 43 s）；静态 app 录屏           |
| `.../round5/video/web-login-demo.mp4`                     | 1280×720 · 38.96 s · 25 fps           | Web 登录全链路                               | 可替换左槽的登录场景；原片 16:9，放进 16:10 左槽需上下补边或改槽 |
| `.../round5/video/mobile-login-demo.mp4`                  | 720×1600 · 25.80 s · 15 fps           | Android 登录 → 首页 → 退出                   | 可替换右槽（9:20 → 9:16 槽）；已脱敏版                           |
| 真实联动 Web / AVD 原始录制                               | 1440×900 WebM / 1080×2400 MP4         | 设备管理锁定 → 40606 → 解锁 → 恢复           | 见第五节；原始文件在 gitignored artifacts，不出仓                |

> 素材路径均在 `apps/docs/src/public/media/` 或 `verification-artifacts/` 下；成片只放 `apps/docs/src/public/media/round17/cross-end/`。小程序当前没有现成录屏，只有 DevTools 截图 —— 需要视频时按 §4.3 用窗口区域录制补，不用截图冒充录屏。

## 四、录制与对齐

### 4.1 Web：Playwright `recordVideo` + 真实 UI

- 新建 context 时传 `recordVideo: { dir, size: { width: 1440, height: 900 } }`，viewport 同尺寸；`context.close()` 后 WebM 才完整。参考 `apps/e2e/lib/device-fixtures.ts` 的 `newBrowserContext`，它同时装了真实 Chrome UA、XFF 与引导 cookie。
- **UA 必须是真实浏览器串**（`SIGN_USER_AGENT`）；`HeadlessChrome` 会被 SecurityGuard 判 bot（40608）。设备身份用全新的 context，不要复用 storageState。
- 录制走 default E2E 隔离栈：静态代理 `http://127.0.0.1:4173` → 后端 3001 / socket 3002 → `walnut_e2e` @5433 / Redis 6380。别对着 dev / 生产库录。
- 单个 context 一个标签页；录制前用 `pnpm walnut build:stage` 确认 `apps/admin/dist-staging` 完整，**不要在别人重建 dist-staging 的窗口里录**（会 404 或空白登录页）。
- 登录走真实 UI（`loginViaUI`：CAP + OPAQUE + TOTP）；TOTP / 备用码输入框在**录制 context** 注入 `-webkit-text-security: disc`，录成圆点（见 `record-device-lock.ts`），不改产品代码。

### 4.2 手机：`adb screenrecord` + WebView CDP 的真实 tap

- 先 `adb devices` 确认 `emulator-5554`，AVD 停在**已登录首页**。`adb shell screenrecord --time-limit 180 --bit-rate 4M /sdcard/x.mp4` 后台起录；结束 `pkill -INT screenrecord` 再 `adb pull`（不 `kill -9`，否则尾帧可能不完整）。
- 交互不要走 JS `click()`：通过 `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>` 连 WebView CDP，取元素 `getBoundingClientRect()`，按 `devicePixelRatio` 与页面 `screenY` 换算出物理坐标，再 `adb shell input tap x y`；文本输入用 `Input.insertText`。这样录到的是真实触摸。
- 本机 AVD 为 1080×2400、DPR 2.625、WebView 顶部偏移 128 px；脚本从 CDP target 读 `screenY`，不硬编码。
- 录制前做一次「首页 → 个人资料 → 返回」的会话探针；探针失败说明手机会话不可用，先跑 `prepare-mobile-session.ts`（真实密码 + TOTP 重新登录，不 `pm clear`）。
- 长会话风险：各 E2E profile 共用同一个 Redis；别的 profile 的 `redis-gc` 会清掉不在其库内的设备键（设备缓存 / CAP / risk，不含 `AUTH:SESSIONS`），并发的会话操作也可能影响同账号长会话。录制时串行跑，别和登录 / 会话管理类 E2E 并发；探针失败就重登，探针 + `sys_device.locked` 复核能提前发现。
- AVD 是模拟器，不是真机；screenrecord 只在画面变化时出帧（平均约 1.92 fps），合成器用 `fps=15` 重采样 + `stretch` 拉伸，时间行为要按拉伸后的时间轴标注。

### 4.3 Desktop / 小程序（当前未纳入样片）

- **Desktop**：沿用四端演示的 ffmpeg `gdigrab` 区域录制（窗口外框 + `SetForegroundWindow` 置前），1280×800 正好 16:10 进左槽；录制前后逐帧核对画面只含目标窗口。没有 `gdigrab title=` 的窗口标题抓取可用，窗口不能遮挡。
- **小程序**：微信开发者工具没有导出录屏的 API，只能在 DevTools 窗口上用 `gdigrab` 区域录制或截帧序列（后者必须标「截图合成」，不能叫录屏）。竖屏 9:16 需另设右槽：高 625 → 宽 352，保持右缘对齐；把 `compose_cross_end.py` 的 `PHONE_W/PHONE_X` 提成 preset 即可。
- 桌面端 + 手机的组合，同理用 Desktop 录屏替换左槽；版式不变。

### 4.4 合成与同步

```bash
python apps/e2e/scripts/round17-composite/compose_cross_end.py \
  --config apps/e2e/scripts/round17-composite/layout-sample.json
```

- 配置里 `left/right.start/duration` 分别从源视频取段；`stretch` 是 PTS 倍率（手机源 32 s → 43 s 用 `1.34375`）；`steps[].at` 与成片时间轴对齐；`poster_at` 取海报帧。
- **变帧率源要加 `accurate: true`**（右槽 `adb screenrecord` 只有稀疏几帧时必须）：合成器先全片 `fps=15` 重采样再按时间 `trim`；直接输入 `-ss` 会从下一个关键帧起算，导致手机端错位十几秒。常规 25 fps 的 Web 源走快速 seek。
- **独立剪辑（版式样片）**：两端各取一段，只求版式与节奏；标题条必须写「非同一次联动」。
- **同一运行（真实联动）**：两端几乎同时起录，用 `events.json` 的墙钟事件求相对时间；取段时让「Web 锁定成功」与「手机锁定页首次出现」在成片上相邻，保持真实先后（Web 锁定 20000 → 手机 40606 → Web 解锁 20000 → 手机恢复）。不要用剪切把未发生的因果拼出来。
- 步骤条时间点按事件时间写；若时间拉伸（手机 1.92 fps），按拉伸后的成片时间写。时间码用于回查原始录制，不参与对齐计算。
- 首版不配乐、不烧字幕；需要旁白时另混音轨，合成器当前输出保持无音轨。

### 4.5 脚本文件、依赖与配置

| 文件（`apps/e2e/scripts/round17-composite/`） | 作用                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `compose_cross_end.py`                        | Pillow + ffmpeg 逐帧合成器：标题 / 端名 / 步骤条 / 时间码，不依赖 drawtext 中文字体          |
| `layout-sample.json`                          | 版式样片配置（Web 策略中心 × Android 登录态 / 密钥重置）                                     |
| `device-lock.json`                            | 真实联动配置（Web 设备管理锁定 → 手机 40606 → Web 解锁 → 手机恢复）                          |
| `record-device-lock.ts`                       | 真实联动录制：Web Playwright `recordVideo` + 真实 UI；手机 `adb screenrecord` + CDP 真实 tap |
| `prepare-mobile-session.ts`                   | AVD 会话失效 / 停在锁定页时，用真实 UI（OPAQUE + TOTP）重新登录到首页                        |

**依赖**：Python 3.10+、`Pillow`、`numpy`；中文字体 `C:/Windows/Fonts/msyh*.ttc`（微软雅黑）；ffmpeg 默认取 `verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe`（`--ffmpeg` 可覆盖）。录制侧另需 Node 24、Playwright Chromium、AVD `emulator-5554`、default 后端 3001、静态代理 4173，并先 `pnpm walnut build:stage` 产出 `apps/admin/dist-staging`。

**配置字段**：`out` / `poster` / `poster_at`（海报帧秒）；`duration`；`left` / `right` 的 `src` / `start` / `duration` / `stretch` / `accurate`；`title` / `subtitle` / `eyebrow` / `badge` / `badge_tone`（琥珀=样片、绿=真实联动）/ `note`；`steps[].at` / `title` / `detail`。`record-device-lock.ts` 中断时会补偿：停录、拉回已有录制、关闭浏览器写 WebM、必要时复位 `sys_device.locked` 并清 `SYSTEM:DEVICE:<deviceId>` 缓存；成功路径会删除该次录制的 Web 设备行。

## 五、真实联动样例：设备锁定 → 解锁 → 恢复

<video controls preload="metadata" poster="/media/round17/cross-end/composite-device-lock-demo-poster.png" width="100%" style="max-width: 960px; border-radius: 10px; margin: 16px 0">
  <source src="/media/round17/cross-end/composite-device-lock-demo.mp4" type="video/mp4">
  你的浏览器不支持 HTML5 video，请直接下载 <a href="/media/round17/cross-end/composite-device-lock-demo.mp4">composite-device-lock-demo.mp4</a>。
</video>

**场景**：同一台 Android AVD（已登录 admin），在 Web 管理端「设备管理」里被锁定，手机的下一次受保护请求命中 40606 进入设备锁定页；管理员在 Web 解锁后，手机点「重新检测」回到首页并恢复个人资料。

| 步骤 | Web 端（真实 UI）                                               | Android AVD（已登录）                                         | 判据                                                |
| ---- | --------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| 1    | 登录 → 设备管理 → 按设备名搜索 → 打开详情                       | 已登录首页（录制前会话探针通过）                              | 列表 / 详情 20000；`sys_device.locked=false`        |
| 2    | 点「锁定设备」→ 确认 → 首次 40119 → TOTP 二次验证 → 重放 20000  | 停在首页                                                      | `sys_device.locked=true`，`banned=false`            |
| 3    | 列表刷新；抽屉关闭                                              | 点「个人资料」→ 受保护请求 → 40606 → 设备锁定页（脱敏设备号） | 手机页 `device-locked-page` 可见；不撤 RT、不清会话 |
| 4    | 重新打开详情（按钮变「解锁设备」）→ 确认 → 40119 → TOTP → 20000 | 停在设备锁定页                                                | `sys_device.locked=false`                           |
| 5    | —                                                               | 点「重新检测」→ 请求成功 → 首页 → 个人资料恢复                | 首页 / 资料可见，`@admin` 正常                      |

**读数**：

- 锁定与解锁都走「40119 → TOTP step-up → 带 `X-Sign-Ticket` 重放 20000」两次请求；`sys_device.locked` 由 false → true → false，`banned` 保持 false。
- 手机先进入 `device-locked`（40606），解锁后必须手点「重新检测」才恢复；本页不会自动重试。
- 事件时间、DB 与响应码读数见 `verification-artifacts/round17/composite-video/real-linkage/events.json` 与 `checks.json`；成片里 Web 的 MFA / 二次验证输入框都是圆点，没有明文验证码。

**为什么需要两段素材**：Web 侧是新登录的 admin-web 会话；手机侧是**另一台设备**上已登录的 mobile-app 会话。当前登录策略的 `replace:same_client` 只撤同端（admin-web）不撤 mobile-app；但共享 Redis 与并发 runner 会带来长会话风险，所以录制前要重新登录 / 探针。

**边界**：AVD 是模拟器；只验证设备 `locked` 一个维度（`banned` 未动）；不涉及策略中心改配置；成片无音轨；Web 详情展示完整 deviceId（随机标识，不是凭证），手机锁定页显示脱敏号。

## 六、场景清单与优先级

> 按「安全关键 / 因果强 / 跨账号」排序，优先做能改变对方行为的强因果场景。状态只写事实：`已有真实联动` / `待录` / `需先补改动`。清单不设固定条数，随能力变化增删。

| 优先级 | 场景                                  | 端 × 账号                           | 同屏看什么                                                       | 判据                                                | 状态                         |
| ------ | ------------------------------------- | ----------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------- | ---------------------------- |
| P0     | 设备锁定 / 解锁                       | Web 管理员 × Android 已登录用户     | Web 详情锁定 → 手机 40606 锁定页 → Web 解锁 → 手机重新检测回首页 | 40119→20000 ×2；`locked` true→false；`banned` false | 已有真实联动样例             |
| P0     | 设备封禁 / 解禁                       | Web 管理员 × Android 用户           | 封禁后手机被踢、再登录被拒 / 40607；解禁后需重新登录             | 封禁撤 RT；与锁定「不撤 RT、可重检」对照            | 待录                         |
| P0     | 登录入口策略关停                      | Web 策略中心 × 小程序 / APP         | Web 关掉某端 / 某登录方式后，对应端登录入口消失或被拒            | 策略 diff + 两端登录响应码；录后恢复                | 需先补策略改动               |
| P0     | QR 跨端登录                           | 已登录手机 × Web 登录页（可跨账号） | Web 展示二维码 → 手机确认 / 拒绝 / 过期 → Web 状态变化           | 扫码状态 20000 / 拒绝 / 过期；两端同屏              | 待录                         |
| P0     | 会话终态（同账号多端）                | Web × 手机 / 小程序                 | 一端退出 / 强踢 / 改密 → 另一端回登录页并提示原因                | 40102 / 40118 / 登录页提示；RT 撤销记录             | 待录                         |
| P1     | 共享能力跨端开放                      | Web 授权 × 小程序 / APP             | Web 给角色授权共享能力 → 手机端可见并调用成功；未授权 40105      | 权限快照 + 40105 / 20000                            | 需先补改动                   |
| P1     | 敏感操作二次验证（40119）             | Web × 手机（同账号）                | Web 触发敏感验证的 TOTP 弹窗与重放；手机端是否被同步要求         | 40119 → verify → 20000；验证码全程遮罩              | 待录                         |
| P1     | 账号锁定 40118                        | Web 登录页 × 手机                   | 连续失败 / 管理锁定后两端展示锁定页或原因                        | 40118；DB 锁定态；解除后恢复                        | 部分截图已有，待同屏         |
| P1     | 多账号同设备                          | 同一 AVD 上 admin / 另一账号 × Web  | 同一设备切换账号后，设备归属、会话与权限差异                     | `sys_user_device` 归属；两端响应码                  | 待录                         |
| P1     | 角色切换 / 菜单权限收敛               | Web 角色管理 × 手机                 | Web 去掉权限 / 切角色后，手机端菜单与接口立刻收敛                | 40105；菜单差异                                     | 待录                         |
| P2     | 策略模式 observe ↔ enforce            | Web 策略中心 × 手机                 | Web 切模式 / 限时例外 → 手机重试时的行为差异                     | 策略版本 + 手机响应码前后                           | 待录                         |
| P2     | 登录方式策略（密码 / OTP / WebAuthn） | Web 策略中心 × 小程序               | Web 关掉一种方式，对应端登录页入口与提交结果                     | 入口可见性 + 被拒码                                 | 待录                         |
| P2     | Desktop × 手机                        | Desktop 横屏 × Android              | 同账号在桌面端与本机手机上的登录 / 锁屏 / 退出                   | 同 P0 项，换左槽                                    | 待录（复用 Desktop 录屏）    |
| P2     | 小程序 × Web                          | Web × 微信 DevTools                 | 同账号或跨账号在小程序上的登录 / QR / 权限                       | 同上面场景，换右槽                                  | 待录（需 DevTools 窗口录制） |

**优先级判据**：P0 = 安全关键且一端操作直接改变另一端准入 / 会话；P1 = 跨账号或权限传播，需准备数据；P2 = 单端可解释、或采集成本高（Desktop / 小程序窗口录制）。

## 七、脱敏与安全边界

| 风险                          | 规则 / 做法                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 口令 / TOTP / 备用码 / 验证码 | 永不入镜：密码框原生遮罩；TOTP 输入框用录制 context CSS 录成圆点；不录公开演示口令提示 toast                                            |
| Token / Cookie / session key  | 不打印、不写日志；不公开 E2E trace / HTML 报告（可能含请求头与响应体）                                                                  |
| 真实账号数据                  | 只用 E2E 隔离栈的演示账号；手机号 / 邮箱 / 真实用户名裁掉或遮罩                                                                         |
| 数据库 / 环境                 | 只用 `walnut_e2e` @5433 + Redis 6380 + 3001/3002 + 4173；不碰 dev / 生产；不 `FLUSH` Redis                                              |
| 设备号                        | 设备锁定页显示脱敏号；Web 详情显示完整 deviceId（随机技术标识、非凭证，用于两端对照）。要最小化标识时在合成器加遮罩；不要把设备号当凭证 |
| 原始录制                      | 只落 gitignored `verification-artifacts/`；进文档站的只有合成后的 MP4 与海报；交付前抽帧 + 文本扫描                                     |
| 未知来源素材                  | 不把截图拼成「录屏」；不把两段独立录屏写成同一运行；无把握时在标题条写清「版式样片」                                                    |

录制脚本只在内存读 `.auth/credentials.json`，事件日志只记设备标识 / 设备名 / 响应码。交付前做：2–5 fps 抽帧人工核对输入框、通知、地址栏；对日志与说明扫 `password|totp|accessToken|refreshToken|sessionKey|Bearer` 等关键词。

## 八、验收清单与复跑

**成片验收**（全部满足才算交付）：

- [ ] `ffmpeg -i`：1600×900、15 fps、H.264 High、yuv420p、无音轨；`-movflags +faststart`；`ffmpeg -v error -i <mp4> -f null -` 退出 0。
- [ ] 时长在预期内（无意外截断 / 冻结）；大小适合文档站（≤10 MB 可接受）。
- [ ] 标题条 / 端名 / 步骤条 / 时间码在 860 px 显示宽度下可读；中文字体正确、无裁切；安全边距内无关键信息。
- [ ] 左右端名与素材一致；路线徽标正确（样片 ≠ 真实联动）；样片 `note` 写明非同一次联动。
- [ ] 真实联动：`events.json` 的 40119 / 20000、`sys_device.locked` true→false、手机 `device-locked-page` → `home-screen` → `profile-screen` 全部对上；步骤条切换点与事件时间一致。
- [ ] 脱敏：抽帧无密码 / TOTP 明文 / token / cookie；录制时 OTP 圆点生效；日志无敏感串。
- [ ] 海报与视频同一帧；`apps/docs` 侧文件存在、链接可达（页面登记到侧边栏后跑 `pnpm -C apps/docs build`、`pnpm walnut lint:doc-norm`）。
- [ ] `report.md` 记录：源素材、原始录制、事件时间、DB / 响应码读数、未完成项与已知限制。

**复跑**：

```bash
# 1) 版式样片（只需 Python + Pillow/numpy + ffmpeg）
python apps/e2e/scripts/round17-composite/compose_cross_end.py \
  --config apps/e2e/scripts/round17-composite/layout-sample.json

# 2) 真实联动：确认 3001 后端 + 4173 静态代理 + AVD 在线；先恢复手机登录态，再录，再合成
node apps/e2e/scripts/round17-composite/prepare-mobile-session.ts
node apps/e2e/scripts/round17-composite/record-device-lock.ts
python apps/e2e/scripts/round17-composite/compose_cross_end.py \
  --config apps/e2e/scripts/round17-composite/device-lock.json

# 3) 解码 / 元数据校验（ffmpeg 用 round5 工具里那份）
ffmpeg -v error -i apps/docs/src/public/media/round17/cross-end/composite-layout-demo.mp4 -f null -
```

- 静态代理：`node apps/e2e/scripts/static-server.ts`（服务 `apps/admin/dist-staging`，先 `pnpm walnut build:stage`）。
- 录制脚本运行前会做手机会话探针；失败先跑 `prepare-mobile-session.ts`。若流程中断，脚本会尽力停录、拉回原始文件、关闭浏览器并复位仍锁定的设备（仅补偿）。
- 原始录制与事件落在 `verification-artifacts/round17/composite-video/real-linkage/`；`report.md` 在同级目录。它们 gitignored，不进公开站点。
- 与相关页面的关系：录屏能力评估见 [四端演示视频](./four-end-video-demos.md)；四端真实运行时与证据地图见 [真机与真实运行时验证](../testing/real-device.md)。
