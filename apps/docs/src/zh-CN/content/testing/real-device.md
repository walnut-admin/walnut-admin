---
docType: testing
owner: testing
---

# 真机与真实运行时验证

> **读这一页能回答**：什么算「真端」、什么只是模拟器；三套端各自有哪些真实运行时入口、前置条件与证据；发版前真机 checklist 怎么填。
> **权威边界**：命令以各包 `package.json` 与 `apps/e2e/README.md` 为准；本页写口径、矩阵与未验边界。

## 口径（先统一用词）

| 名称                       | 是什么                                                      | 不等于                       |
| -------------------------- | ----------------------------------------------------------- | ---------------------------- |
| Web Chromium               | 真浏览器（Playwright 隔离 profile）                         | 真机 / 真微信                |
| Desktop Electron           | 真壳（Windows 真窗口）                                      | 浏览器 E2E                   |
| 微信开发者工具（DevTools） | 小程序**模拟器** + automator                                | 真微信客户端                 |
| Android AVD                | **模拟器**（emulator）                                      | Android 真机                 |
| 真机                       | 真微信客户端、Android 真机、iOS（如可用）、真实安装的桌面版 | 任何模拟器 / 单测 / API spec |

**未验 ≠ 通过**：没有在真机 / 真端跑过的，就写「未验」；不要用单测、API spec、AVD 或 DevTools 截图代替真机结论。

## 三套端真实运行时矩阵

| 端                 | 入口                                                          | 环境 / 前置                                                              | 结果口径                                                                | 证据                                                                    |
| ------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Web                | `pnpm walnut e2e:smoke` / `e2e:default` / 各 project          | 独立 PG/Redis、stage 产物、Chromium                                      | nightly / 本地真实浏览器                                                | `verification-artifacts/<date>-roundN/e2e/`（ignored）；公开媒体在 docs |
| Desktop            | `pnpm --filter @walnut/desktop test:loopback`、`test:smoke`   | Windows + Electron + 显示环境；smoke 需真后端                            | 壳层 / 接线 smoke；不进 CI                                              | 本地证据；不把业务 E2E 搬进 Desktop                                     |
| miniapp · headless | `pnpm --filter @walnut/miniapp test:runtime`                  | 仅 Node（真实 weapp-vite 编译 + 模拟器；无需 DevTools/DB）               | PR `miniapp-runtime` job                                                | CI 日志 / 本地日志                                                      |
| miniapp · DevTools | `pnpm --filter @walnut/miniapp test:weapp`                    | 先 `build:weapp` 出 `dist/app.json`；本机微信开发者工具 + CLI / 服务端口 | mock 冒烟 + gated 真实链路；strict 才可作证据                           | 本地 / 自托管日志 + 截图                                                |
| miniapp · 真微信   | 手工 checklist                                                | 真微信客户端、测试账号、可用后端 / 域名                                  | 发版前手工验收                                                          | 脱敏截图 / 录屏 + 记录表                                                |
| mobile · 单测      | `pnpm --filter @walnut/mobile-app test`                       | Node + jsdom                                                             | PR `quality`（affected）                                                | CI / 本地日志                                                           |
| mobile · Maestro   | `pnpm --filter @walnut/mobile-app test:e2e:android`           | 已安装 APK + Maestro + AVD / 真机                                        | 首屏 smoke（`test/maestro/home.yaml`）                                  | 本地日志 / 截图                                                         |
| mobile · AVD 链路  | `pnpm --filter @walnut/mobile-app test:e2e:android:flow`      | `adb`、AVD（默认 `walnut-pixel`）、已装 APK、e2e 凭据、真后端            | 登录 + MFA → v3 会话密钥 → 资料页 → 重置密钥 → 回首页无循环（首跑 6/6） | 本地证据（`apps/mobile-app/test-results/`，gitignored）；未进 CI        |
| mobile · native    | `./gradlew connectedDebugAndroidTest`（`SecureStoreTest.kt`） | Android 设备 / AVD                                                       | Keystore 安全存储仪器测试                                               | 本地日志；不进 CI                                                       |
| Desktop 安装版     | 手工 checklist                                                | Windows 安装包 / `win-unpacked`                                          | 安装 / 升级 / 单实例 / 托盘 / 深链 / loopback 回退 / updater            | 发版前证据                                                              |

> nightly 的 `mobile` project 是 Web admin 在 Pixel 7 视口下的布局回归，**不是** mobile-app 客户端 E2E。

## miniapp：runtime、DevTools 与 strict

1. **`test:runtime`（PR 必跑）**：`vitest.runtime.config.ts` 的 `globalSetup`（`test/runtime/global-setup.ts`）调 `harness.buildRuntimeArtifact()` 只编译一次产物到 `.weapp-vite/test-artifacts/runtime`，各 spec 经 `harness.createRuntimeProject()` 复用；teardown 删除产物目录，避免陈旧产物。不要用裸 `vitest run test/runtime/x.spec.ts` 跑单文件（没有 globalSetup，会明确报缺少共享产物）。
2. **`test:weapp`（DevTools automator）**：命令先 `build:weapp` 再跑 `vitest.e2e.config.ts`。两类 spec：mock 冒烟（`weapp.e2e.spec.ts`）与真实链路（`auth-wasm.e2e.spec.ts`，需 `MINIAPP_REAL_AUTH_E2E=1` + 本机后端 :3300 + DB/Redis）。缺 dist / DevTools CLI 时默认 `describe.skip`（exit 0），并打印 `SKIPPED ≠ PASS`。
3. **strict 证据 run**：`MINIAPP_E2E_REQUIRE=1` 下任何 skip 原因都让对应 spec 在收集阶段失败（非零退出），包括缺 dist、缺 CLI、未开启 `MINIAPP_REAL_AUTH_E2E=1`。判据在 `test/e2e-gate.ts`，单测在 `test/node/e2e-gate.test.ts`；不要用默认宽松模式的「全 skipped」当证据。
4. **真微信手工**：DevTools 通过不等于真机通过。发版前按下方 checklist 在真微信走登录 / 扫码 / 设备禁用等关键路径。
5. **注意**：`test:weapp` 的 `build:weapp` 是未压缩产物，用于 automator；主包体积门禁看 `pnpm --filter @walnut/miniapp build`。DevTools 版本、基础库、dist 大小 / SHA 与后端 commit 都要记录。

## mobile：单测、Maestro、AVD 与 native

- `test` 覆盖逻辑 / 组件 / 路由 / 会话密钥 / 签名 / 错误码策略；测试 helper 统一从 `src/test-support.ts` 取，不再在 spec 内抄 `makeAccessToken` / `fakeClient` / `createFlushStore`。
- `test:e2e:android` 是 Maestro 首屏 smoke（`test/maestro/home.yaml`），只证明安装包能启动到登录首屏；不代表完整登录 / 握手 / 恢复流程。
- `test:e2e:android:flow` 是 **tracked 的真 AVD 链路 runner**（`test/e2e/mobile-v3-flow.ts`，README 在 `test/e2e/README.md`）：`adb` 真实触摸 + WebView CDP，登录 + MFA → v3 会话密钥登记 → 资料页（`v3.sk1-*` 签名断言）→ 重置设备签名密钥 → 回首页 → 资料页再载入（无 reset 循环）。缺凭据 / adb / 设备 / APK 直接 exit 2，不 skip 成绿；时间步账本与 Web e2e 共享（`apps/e2e/.e2e/totp-step-tracker.json`）。
- 该 runner **不进 GitHub-hosted CI**（需要 Android SDK + AVD + 真后端）；证据落 gitignored 的 `apps/mobile-app/test-results/e2e/android-v3-flow/`（截图 / 日志 / summary；原始抓包只留 `.local/`）。它只覆盖登录 + MFA → v3 会话密钥 → 资料页 → reset → 重握手这条主链路，不等于完整回归。**首跑已通过 6/6**（AVD `walnut-pixel` / Android 15 + 真后端 3001 + 3002 APK；runner 31.7s）：register 1×20000、profile 为 `v3.sk1-*`、reset 恰 1 次、重握手 1/1/1、重置后 resetCount=0；证据在 `verification-artifacts/2026-12-22-round13/firstrun/mobile/`（ignored）。前置见 `test/e2e/README.md`：先 `android:version` 再 assemble（否则 `INSTALL_FAILED_VERSION_DOWNGRADE`）、后端用 `backendEnvOverrides()` 启动并把 `http://localhost` 加进 CORS（裸 `start:stage` 会被引导密码启动闸拒绝）。
- `SecureStoreTest.kt`（`infra/native/android/app/src/androidTest/...`）是 native 仪器测试，验证 Keystore 安全存储；用 `./gradlew connectedDebugAndroidTest` 跑，记录设备 / API 版本。
- 真机 / AVD 记录：设备名 / 型号、Android 版本 / API、APK SHA、后端地址与 commit、账号（脱敏）、步骤结果、截图 / 录屏路径。

## Desktop 与 Web

- Desktop：`test`（壳层单测）随 turbo test；`test:loopback` 无后端，验证端口回退 / 诊断 / 深链 / clipboard 等；`test:smoke` 需真后端 + 真窗口。二者需要 Windows + 显示环境，不进 GitHub-hosted CI；发版前在 Windows 真壳 / 安装版走 checklist。
- Web：Playwright 真 Chromium；nightly 矩阵覆盖 smoke / risk / network / pages / journey / mobile（Pixel 7 布局）。本地命令与排障见 [E2E 测试](/content/testing/e2e-testing)。
- 真机 / 安装版验收：安装、升级、单实例、托盘、深链、loopback 回退、updater 等；不复制 Web 业务 E2E。

## 发版前真机 checklist

| 端      | 至少验证                                                                                                             | 记录                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| miniapp | 真微信登录（OTP / 密码按配置）、扫码 / 深链、设备绑定、设备被禁用 / 锁定页面、退出重登、`test:weapp` strict 证据     | 微信版本 / 基础库 / 设备、dist SHA / 大小、后端 commit、结果、截图 / 录屏 |
| mobile  | 安装最新 APK、登录（OTP / OPAQUE / MFA）、会话密钥登记、资料 / 恢复页、设备禁用 / 锁定、退出重登、native SecureStore | 设备 / Android / API、APK SHA、后端地址 / commit、结果、证据              |
| Desktop | 安装 / 启动、登录 / 退出、loopback、深链、托盘、单实例、updater                                                      | 安装包版本 / commit、机器 / 系统、结果、证据                              |
| Web     | 最近一轮 nightly 全绿或本地 smoke / 关键 project 复跑                                                                | run 链接 / 日志、profile、commit                                          |

## 未验清单（当前边界）

- **真微信客户端**、**Android 真机**、**iOS**（如可用）、**Windows 安装版**的实际发版验收：未验。
- `test:weapp` 在当前提交上的**全量** DevTools 读数未复核；已做的是 strict 负对照（缺 dist / 缺真实链路开关时非零退出）。
- **mobile AVD runner**：已首跑 6/6（AVD，非真机）；GitHub-hosted nightly 未触发，runner 仍依赖本机 / 自托管环境；**miniapp DevTools 的 nightly 自托管 job** 未落地。
- **GitHub-hosted nightly**：`e2e.yml` 的定时 / 手动触发尚未在 GitHub 上实跑；本地已首跑 `integration` 全量（165/165 files、1445 passed / 1 skipped、约 18m21s；60min job 余量约 3.2×），Web E2E 按各 project 单独跑。首次真实夜间 run 的时长 / artifact 仍待观测。
- 错误码 / 流程影像：已归档三套端真实运行时影像；**Web 68/68 个 UI 生产码 docs 内嵌**，Desktop 逐码直采 0，miniapp 真采 6 码、mobile 5 码（UI 各缺 61；as-of `2026-12-22` / `eaf043240`），见 [四端证据缺口](/content/errors/evidence-native)。覆盖、来源与未采集条目（视频、OAuth 成功回调、OTP 自动注册、Desktop loopback 真握手 / Electron 原生确认框、native `40114`、mobile `40119` 等，以清单为准）见 [影像归档 · 未采集清单](/content/errors/evidence#gaps)，保持「未验」。
- 低版本基础库 / 旧 Android WebView 兼容性：未系统验证。

## 相关

[测试总览](/content/testing/) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [证据与视频归档](/content/testing/evidence) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [三端闭环验证手册](/content/monorepo/three-end-closed-loop-verification)
