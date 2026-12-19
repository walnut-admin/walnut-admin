# Round7 四端流程媒体资源映射（round7-flow-media）

> 本目录是文档站页面 [`/content/monorepo/round7-flow-media`](/content/monorepo/round7-flow-media) 的静态资源。
> **VitePress 实际读取的是 `apps/docs/src/public/`**（`srcDir: 'src'` → `publicDir = src/public`）；`apps/docs/public/` 是仓库既有镜像，两份内容保持一致。
> 本轮（2026-12-20）新增：**小程序端真实录屏 1 段 + 关键节点真实 Automator 截图 4 张**；Web / Desktop / Mobile 三段视频**复用 Round5**（`/media/round5/video/*`，本目录不复制）。完整能力评估与复现见 gitignored 报告 `verification-artifacts/2026-12-20-round7/reports/media-recording.md`。

## 文件 → 来源映射

| 文档站路径 (`/media/round7/…`)                   | 来源（gitignored）                                                 |      大小 | sha256                                                             | 说明                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------ | --------: | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `video/miniapp-native-rsa-login-demo.mp4`        | `video/miniapp/out/miniapp-native-rsa-login-demo.mp4`              | 361,222 B | `327f0a5fe29d8c4e03cd1cbac9646ef6ab12e8ac7232bcb2526f5593bc9c6fec` | **真实录屏**：ffmpeg `gdigrab` 窗口区域（1920×1040，15 fps，H.264 High + yuv420p，无音轨，48.00 s），来自 E2E 8/8 的 `8e887ca5` 运行；非截图合成 |
| `video/miniapp-native-rsa-login-demo-poster.png` | `video/miniapp/out/miniapp-native-rsa-login-demo-poster.png`       | 133,648 B | `787464f0f63c84f107a82252fefb3ab1a01bac3663ef631645dce6e736668773` | 成片 5.85 s 首帧（邮箱 OTP 已发送、验证码为空态；右侧预览小窗已遮盖）                                                                            |
| `miniapp/miniapp-login-otp-sent.png`             | `e2e/mobile-miniapp/miniapp-e2e/screenshots/02-login-otp-sent.png` |  50,198 B | `49e3b72bec4d71a7d70c38e1d84ebaf389e0533fed25d0009f9ac55f31f0d217` | **真实 Automator 截图**（`miniProgram.screenshot()`，351×760）；验证码已发送、未输入；邮箱为临时测试地址                                         |
| `miniapp/miniapp-home.png`                       | `e2e/mobile-miniapp/miniapp-e2e/screenshots/03-home.png`           |  41,317 B | `be826a6d4e61cb9d8701e279c602deef152904b031a0c2e3b68788d6dc0faa32` | 真实截图：OTP 登录后首页（首笔签名请求 / 握手完成后）                                                                                            |
| `miniapp/miniapp-profile.png`                    | `e2e/mobile-miniapp/miniapp-e2e/screenshots/04-profile.png`        |  37,709 B | `08ddd357aa2391e60624178315f9ba42f481e24aa6028ab4edd99ca6baefff03` | 真实截图：个人资料（已签名 GET 成功）                                                                                                            |
| `miniapp/miniapp-signed-out.png`                 | `e2e/mobile-miniapp/miniapp-e2e/screenshots/07-signed-out.png`     |  43,264 B | `90a26a5b799c9d1ab62385d0e14bc540688655879168498772b0c283edfb8e7f` | 真实截图：退出登录回登录页（AT/RT 已清，设备 RSA 保留）                                                                                          |

- 截图文件来自同一轮真实 DevTools 运行（`miniapp-r7-summary.json`：8/8 steps passed；`miniapp-e2e` 目录），未裁剪/未改像素。
- 小程序视频的来源 raw：`video/miniapp/out/miniapp-flow-raw3.mp4`（180 s，1,035,951 B，未脱敏，**不交付**）；成片从 raw `5.5–53.5 s` 裁剪（覆盖 23:59:10→23:59:55 的完整流程 + 前后各约 1.5 s 登录页）。

## 成片脱敏 / 后处理（已披露）

1. **一次性验证码**：`raw 11.55–12.1 s`（成片 `6.02–6.62 s`）OTP 输入框会显示验证码。成片用空态同区域画面（raw 11.3 s）覆盖整行（`x=800..1120, y=550..605`），逐帧复核均为「请输入验证码」占位；未脱敏 raw 与含验证码的抽帧不交付。
2. **Automator `screenshot()` 预览小窗**：每次 `miniProgram.screenshot()` 会让 DevTools 短暂弹出 ~280×600 的预览小窗（出现在右侧空白区，**不遮模拟器**；10 次、每次约 0.5 s）。成片用干净帧替换右侧 `x≥1520` 条带（含其阴影），模拟器、标题栏、菜单栏、底部页面路径未动；对成片 10 fps 扫描右侧条带亮度：无异常亮帧（max 35）。
3. 其余画面未裁剪、未缩放、未改色；无加速、无拼接（仅裁剪 + 上述两处局部覆盖）。
4. 画面中可见：临时测试邮箱 `miniapp-r7-<时间戳>@example.com`（`example.com` 保留域名，非真实 PII）、自动生成的演示用户名 `user_xxxxxx`、页面时间。**不包含**密码、TOTP secret、验证码（已遮）、access/refresh token、sessionKey、cookie、JWT。

## 边界

- 小程序画面来自**微信开发者工具模拟器**（`iPhone 12/…` 默认设备，非真机）。
- 视频是**演示/流程证据**，不替代 E2E 的通过/失败读数；8/8 PASS 的读数、注入方式与边界见 `verification-artifacts/2026-12-20-round7/reports/e2e-mobile-miniapp.md`。
- 微信开发者工具没有可导出视频的官方录屏；本片是 **窗口区域屏幕录制**（ffmpeg `gdigrab`），不是官方录屏、也不是截图合成。
