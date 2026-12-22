# mobile-app 真 AVD E2E runner（v3 主链路）

> 从 Round12 ignored 的一次性脚本（`verification-artifacts/2026-12-21-round12/e2e/v3-full/tools/mobile-v3-e2e.mjs`）
> 提升为 tracked runner（Round13 D 残余）。**AVD 是模拟器，不是真机**；真机验收仍按
> [真机与真实运行时验证](/content/testing/real-device) 的手工 checklist。

## 入口

```bash
# 前置：AVD 已启动 + APK 已安装 + e2e 后端栈就绪 + apps/e2e/.auth/credentials.json 存在
pnpm --filter @walnut/mobile-app test:e2e:android:flow
node apps/mobile-app/test/e2e/mobile-v3-flow.ts --help
```

| 脚本                    | 用途                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `test:e2e:android:flow` | 本 runner：登录 + MFA → v3 会话密钥 → 资料页 → 重置设备签名密钥 → 回首页无 reset 循环 |
| `test:e2e:android`      | 既有 Maestro 首屏 smoke（`test/maestro/home.yaml`）；只证明能启动到登录首屏           |

**不进 GitHub-hosted CI**（需要 Android SDK + AVD + 真后端栈）；与 Web e2e 一样在本地 / 自托管 / 发版前跑。
缺前置直接非零退出（exit 2），没有 skip 成绿的分支。

## 前置

1. **AVD**：`walnut-pixel` profile（Android 15 / API 35，x86_64）；默认 `ANDROID_SERIAL=emulator-5554`。
2. **APK**：
   ```bash
   pnpm --filter @walnut/mobile-app android:version
   pnpm --filter @walnut/mobile-app build:android
   pnpm --filter @walnut/mobile-app android:assemble
   adb install -r infra/native/android/app/build/outputs/apk/debug/app-debug.apk
   ```
   应用内 `VITE_API_BASE_URL` 指向 AVD 可达地址（`http://10.0.2.2:3001/w/v1`）；后端真实栈
   （`walnut_e2e` 库 / 默认 3001）需已启动。runner 不启动、不改后端。
   **`android:version` 不能省**：仓库里的 `build.gradle` `versionCode` 是占位 `1`，该脚本按
   `package.json` 写回 `versionCode 3002` / `versionName 0.3.2`（会改 tracked 的
   `infra/native/android/app/build.gradle`，不提交时构建后还原）。已装 3002 的 AVD 跳过它直接
   `adb install -r` 会 `INSTALL_FAILED_VERSION_DOWNGRADE`（2026-12-21 首跑实测）。
   **起后端也不能直接 `pnpm --filter @walnut/server start:stage`**：`.env.stage` 的
   `DATABASE_PG_APP_PASS` 是开发引导密码，`NODE_ENV=stage` 启动闸会拒绝。要像
   `apps/e2e/playwright.config.ts` 的 `serverEnv()` 一样注入 `backendEnvOverrides()`
   （`walnut_e2e` / 5433 / 6380 / 3001 / 3002 / `walnut_app_e2e_only` 等），并给 WebView 的
   origin `http://localhost` 追加 CORS 白名单（`backendEnvOverrides()` 默认只列 4173 本体）。
   2026-12-21 首跑用 `NODE_ENV=development` + `--env-file=env-local/.env.stage` + 上述覆盖启动
   （命令见 `verification-artifacts/2026-12-22-round13/reports/round13-firstrun-report.md` §1.2）。
3. **凭据**：`apps/e2e/.auth/credentials.json`（`userName` / `password` / `totpSecret`，由 e2e 的
   stack-setup 生成，gitignored）。runner 只读该文件，**不复制、不打印**凭据；可用
   `MOBILE_E2E_CREDENTIALS` 指向别的文件。
4. **adb**：在 `PATH`，或设置 `ANDROID_HOME` / `ANDROID_SDK_ROOT`（runner 用 `platform-tools/adb`）。

## 环境变量

| 变量                                | 默认                                               | 说明                                                        |
| ----------------------------------- | -------------------------------------------------- | ----------------------------------------------------------- |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | —                                                  | Android SDK 路径（决定 adb 位置；缺省用 PATH 的 adb）       |
| `MOBILE_E2E_ADB`                    | 由 SDK 推导                                        | 直接指定 adb 可执行文件                                     |
| `ANDROID_SERIAL`                    | `emulator-5554`                                    | 设备 serial（`adb devices` 里的一列）                       |
| `MOBILE_E2E_APP_ID`                 | `com.walnut.mobile`                                | 应用包名                                                    |
| `MOBILE_E2E_CREDENTIALS`            | `apps/e2e/.auth/credentials.json`                  | 凭据 JSON                                                   |
| `MOBILE_E2E_OUT`                    | `apps/mobile-app/test-results/e2e/android-v3-flow` | 证据输出目录（gitignored）                                  |
| `MOBILE_E2E_CDP_PORT`               | `9222`                                             | `adb forward` 的 WebView DevTools 端口                      |
| `MOBILE_E2E_TOTP_TRACKER`           | `apps/e2e/.e2e/totp-step-tracker.json`             | 时间步账本（与 Web e2e 共享；只存 `sha256(secret) → step`） |
| `MOBILE_E2E_DPR` / `MOBILE_E2E_TOP` | `2.625` / `128`                                    | `walnut-pixel` 屏幕参数（CSS 坐标 → adb 像素）              |

## 步骤与断言（6 步）

| 步骤                                  | 断言                                                                                                                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start-app`                           | `pm clear` → 启动 `MainActivity` → `adb forward` 到 WebView DevTools → 等到 page target                                                                                                                                                                                   |
| `login-password-and-totp`             | 登录页 → 密码 tab → OPAQUE + CAP → TOTP MFA → 首页（真实输入 + 真实点击）                                                                                                                                                                                                 |
| `login-handshake-and-signed-requests` | 登录握手（challenge / initial / aes-key）齐全；`/auth/session-key/register` 发生且 body 含 `kid` / `publicKey` / `signature`；native 登录阶段全 SignFree（允许 0 个已签名请求，首个 v3 签名见资料页 GET；若出现签名则必须是 `v3.sk1-*`）；native 不走 v3-pre / preAuthKey |
| `profile-and-reset-entry`             | 资料页 GET 必为 `v3.sk1-*` + `X-Sign-Version: 3` + `20000`；设备签名密钥卡片存在；进入 recovery 页                                                                                                                                                                        |
| `reset-sign-key-and-done`             | 点「安全检查并重置」→ 恰 1 次 `/security/sign/reset` → recovery done → 之后重新完成握手（challenge / initial / aes-key）                                                                                                                                                  |
| `post-reset-profile-and-no-loop`      | 返回首页 → 再进资料页成功；期间 reset 次数 = 0（无重置循环）                                                                                                                                                                                                              |

## 输出（全部在 `MOBILE_E2E_OUT`，gitignored）

| 文件                                | 内容                                                                  |
| ----------------------------------- | --------------------------------------------------------------------- |
| `logs/mobile-v3.log`                | 逐事件 JSONL（已脱敏）                                                |
| `logs/mobile-v3-summary.json`       | 步骤 / 时长 / 错误 / 请求摘要（已脱敏）                               |
| `screenshots/*.png`                 | 8 张步骤截图 + `FAILED-*` 失败截图（本地证据，**不提交**）            |
| `.local/mobile-v3-capture.raw.json` | 原始请求抓包（仅本地，含敏感头；**绝不进 git / docs / CI artifact**） |

脱敏：账号、口令、TOTP secret 替换为 `[SECRET]`；`Bearer ...` / `eyJ...` 替换为 `[TOKEN]`；
`X-Sign` / `X-Nonce` 等只记录形状 / 是否非空。公开 docs 影像另走 `apps/e2e/scripts/round13-media` 的脱敏流程。

## 退出码

- `0`：全部步骤 passed；
- `1`：步骤失败（summary 写 `failed` + `fatal`，失败截图）；
- `2`：前置缺失（凭据 / adb / 设备不在线 / 未安装 APK）。

## 边界与未验

- **AVD 是模拟器**（Android 15 / API 35）；真机、低版本 Android WebView、iOS 未验。
- **不进 CI**：GitHub-hosted runner 没有 Android SDK / AVD；如要夜间跑需自托管 Windows/Linux runner。
- 只覆盖 v3 主链路（登录 + MFA + 会话密钥 + 重置恢复），不覆盖 OTP / QR / OAuth / 设备禁用页等其余流程；
  那些见 [功能测试](/content/testing/functional-testing) 与各端单测 / 影像归档。
- 固定 DPR / 顶部偏移只对 `walnut-pixel` profile 校准过；换设备需用 env 覆盖并实测。
- 时间步账本与 Web e2e 共享，**只支持串行 run**（非并发安全）；不要并发跑 AVD runner 与 Web e2e。
- **首跑已通过**（2026-12-21 03:44–03:45 Asia/Shanghai，HEAD `6d803fb2` + 新构建 APK/后端，AVD `walnut-pixel`）：
  6/6 steps passed、exit 0、墙钟 61s；证据在
  `verification-artifacts/2026-12-22-round13/firstrun/mobile/`（脱敏日志 / summary / 8 张截图，原始抓包未复制）。
  旧记录：tracked 化落库时未在 AVD 实跑，仅做过 `--help` / TOTP 单测 / lint / format / 类型静态检查。
- **v3-only 复跑已通过**（2026-12-22 22:50–22:52 Asia/Shanghai，HEAD `60940396d`，无 `SIGN_V3_MODE`；新构建
  APK `versionCode 4000` / `0.4.0`）：6/6 steps passed、37 requests / 2 signed（均为 `v3.sk1-*`）、
  profile GET `v3`+`X-Sign-Version: 3`+`20000`、reset 恰 1 次 `20000`（fresh-login）、重置后
  `resetCount=0` 无循环；证据在 `verification-artifacts/round17/native-v3/mobile/`。
  **v3-only 适配修正**：旧断言要求登录步骤「存在已签名请求」——v3-only 后 native 登录阶段（OPAQUE /
  CAP / MFA / 握手 / register）全部 SignFree，首个签名请求是资料页 GET，该断言必假；已改为「若出现签名
  必须是 v3；首个 v3 请求的硬断言仍留在资料页 GET」，并加 `requests.responseSigns` 观测（默认策略 0 次；
  临时把 `/system/user/me/profile` 加进 `auth.response-sign.runtime.extraPaths` 时可见 `v3` 响应签且
  客户端验签通过，见 round17 报告）。
