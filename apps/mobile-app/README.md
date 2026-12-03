# `@walnut/mobile-app` — 移动端 App 骨架

Vue 3 + Vite 的 web 内核 + Capacitor Android 壳。本批（M1）**零业务内容**：首页只证明三件事——
web 内核能跑、共享层（`@walnut/contract` / `@walnut/utils` / `@walnut/client` 的结构接口）能消费、
真实后端能打通。批次计划见
[`apps/docs` 的 mobile / miniapp 计划](../../apps/docs/src/zh-CN/content/plans/mobile-miniapp-plan.md)。

## 目录与 D6

- web 内核：`apps/mobile-app`（`dist` 是 Capacitor 的 `webDir`）。
- Android 原生工程：`infra/native/android`（Capacitor 9 的 `android.path` 支持 app 外目录，**未回退**）。
  它不是 workspace 包，不参与 pnpm / turbo 的包图；构建只经 Capacitor CLI 或 Gradle wrapper。
- iOS：本批不做（`cap add ios` 明确不执行）。

## 本机环境准备（Windows，2026-12-04 实测）

安装产物**全部在用户目录**，不写系统目录、不改系统级 PATH：

| 组件                      | 版本 / 位置                                                                                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| JDK（Temurin 21）         | 21.0.13.1+2，`%LOCALAPPDATA%\walnut-android\jdk\jdk-21.0.13.1+2`。**Capacitor 9 的 Android 模板按 source/target 21 编译**，JDK 17 实测直接失败（`无效的源发行版：21`）；JDK 17.0.21.1+2 仍保留在 `...\jdk\jdk-17.0.21.1+2`，但 `JAVA_HOME` 必须指向 21 |
| Android cmdline-tools     | `%LOCALAPPDATA%\walnut-android\sdk\cmdline-tools\latest`（sdkmanager 19.0）                                                                                                                                                                            |
| platform-tools / emulator | 37.0.3 / 37.3.10                                                                                                                                                                                                                                       |
| SDK platform              | `android-35`（AVD 运行）与 `android-37.0`（Capacitor 9 的 `compileSdk=37`）                                                                                                                                                                            |
| build-tools               | 35.0.0、36.0.0（AGP 9.4.1 自动安装）、37.0.0                                                                                                                                                                                                           |
| system image              | `system-images;android-35;google_apis_playstore;x86_64`                                                                                                                                                                                                |
| AVD                       | `walnut-pixel`（Pixel 6 设备定义，x86_64，1080x2400，Android 15）                                                                                                                                                                                      |
| Maestro                   | 2.13.0，`%LOCALAPPDATA%\walnut-android\maestro\maestro\bin`                                                                                                                                                                                            |

用户级环境变量（新开终端生效）：

```powershell
[Environment]::SetEnvironmentVariable('JAVA_HOME',  "$env:LOCALAPPDATA\walnut-android\jdk\jdk-21.0.13.1+2", 'User')
[Environment]::SetEnvironmentVariable('ANDROID_HOME', "$env:LOCALAPPDATA\walnut-android\sdk", 'User')
[Environment]::SetEnvironmentVariable('ANDROID_SDK_ROOT', "$env:LOCALAPPDATA\walnut-android\sdk", 'User')
```

并把以下目录**前置**到用户 PATH（本机已有 JDK 8，后置会让 `java` 仍解析到 8；Gradle 读 `JAVA_HOME`、
Maestro 也读 `JAVA_HOME`，但命令行验证最好一致）：

- `%LOCALAPPDATA%\walnut-android\jdk\jdk-21.0.13.1+2\bin`
- `%LOCALAPPDATA%\walnut-android\sdk\platform-tools`
- `%LOCALAPPDATA%\walnut-android\sdk\emulator`
- `%LOCALAPPDATA%\walnut-android\sdk\cmdline-tools\latest\bin`
- `%LOCALAPPDATA%\walnut-android\maestro\maestro\bin`

### WHPX / 模拟器加速

2026-12-04 实测 `emulator -accel-check` 返回 **`WHPX(10.0.26200) is installed and usable`**，
无需管理员再开系统功能。若换机器后返回不可用：

```powershell
# 管理员 PowerShell（或「启用或关闭 Windows 功能」里勾选 Windows 虚拟机监控程序平台）
dism /online /enable-feature /featurename:HypervisorPlatform /norestart
```

开启后重启。未开启时模拟器只能软件加速（极慢，Maestro 仍可能跑，但不建议）。
安装 / 升级 SDK 组件：

```bash
sdkmanager "platform-tools" "platforms;android-35" "platforms;android-37.0" \
  "build-tools;35.0.0" "build-tools;37.0.0" "emulator" \
  "system-images;android-35;google_apis_playstore;x86_64"
avdmanager create avd -n walnut-pixel -k "system-images;android-35;google_apis_playstore;x86_64" -d pixel_6
```

### 明早需要人工确认 / 安装的项

- **WHPX**：本机已可用，无需操作；换机器时按上一节检查。
- **微信开发者工具**：属于 miniapp 批次（不是本批）；届时需图形化安装并登录微信账号，
  命令行安装器不代为登录。
- **Android Studio**：不需要。命令行 SDK + Gradle wrapper 足够构建 debug APK。

## 本地开发流

### 浏览器（最快的共享层验证）

```bash
# 1) 后端（apps/server 目录；本机 PG / Redis 已在 WSL2 容器里）
cd apps/server && pnpm dev
# 2) 前端
pnpm --filter @walnut/mobile-app dev      # http://127.0.0.1:5173
```

`/api/*` 由 Vite dev server 按 `.env` 的 `VITE_PROXY` 代理到 `http://127.0.0.1:3000/w/v1`，
与 `apps/admin` 的 `useAppEnvProxy` 同语义（前缀去掉、尾部保留）。首页显示后端返回的
`zh_CN` 语言包条数即共享层 + 真实后端打通。

### Bootstrap 冒烟（`dev:smoke`）

```bash
pnpm --filter @walnut/mobile-app dev:smoke
```

只验「dev server 能起来 + 首页可访问」：脚本先要一个空闲端口（本机 5173 常被占用），
spawn `vite dev --strictPort`，轮询 `http://127.0.0.1:<port>/` 直到 200 且 HTML 含 `#app`
挂载点，再观察 1s；启动级 error（Vite 启动失败 / `Error:` 栈）或进程提前退出即非零退出。
结束时按进程树收掉（Windows `taskkill /T /F`），不留 dev server。

后端没启动**不算失败**：本脚本不发 `/api` 请求，代理失败属于运行期数据问题，不是 bootstrap
问题。它**不进 turbo 的 `test` / CI**：要真起 dev server 并走 HTTP，属于本机开发环境检查；
纯逻辑（URL 映射 / 代理表）仍由 `test` 覆盖。

### 模拟器（AVD `walnut-pixel`）

第一个终端启动模拟器并确认在线：

```bash
emulator -avd walnut-pixel
adb devices   # 等到设备状态是 device（不是 offline / unauthorized）
```

### Android live reload

模拟器在线后：

```bash
pnpm --filter @walnut/mobile-app dev:android
# 真机：MOBILE_APP_DEV_HOST=192.168.x.x pnpm --filter @walnut/mobile-app dev:android
```

脚本先起 Vite，再以 `MOBILE_APP_SERVER_URL=http://<MOBILE_APP_DEV_HOST>:5173` 调
`cap run android`。**`server.url` 只在命令环境里存在**，不写进 `capacitor.config.ts`。
模拟器默认 `MOBILE_APP_DEV_HOST=10.0.2.2`（AVD 访问宿主回环）；真机必须换成 LAN IP，
此时 Vite 会自动监听 `0.0.0.0`。

Android 壳内没有 Vite proxy，`.env.android` 把 `VITE_API_BASE_URL` 指到
`http://10.0.2.2:3000/w/v1`（模拟器访问宿主机回环）。这个跨源请求需要后端 CORS 放行
`http://localhost`（scheme 降级后）与 `https://localhost`（默认 scheme）；本地可按下面方式起后端
（只影响当前进程，不进任何提交文件）：

```bash
cd apps/server && \
SOCKET_SERVER_PORT=5199 \
APP_CORS_ALLOW_ORIGINS="http://127.0.0.1:3100,http://localhost:3100,http://127.0.0.1:5173,http://localhost:5173,http://localhost,https://localhost" \
pnpm dev
```

## 测试

```bash
pnpm --filter @walnut/mobile-app test            # 纯逻辑单测（vitest）
pnpm --filter @walnut/mobile-app dev:smoke       # 开发态启动冒烟
pnpm --filter @walnut/mobile-app test:e2e:android # Maestro（需模拟器 + 已安装 APK）
```

`test` 覆盖 URL 拼接（`src/http/url.ts`）、fetch adapter 的信封解包 / 错误码（`src/http/fetch-client.ts`）、
代理表解析（`build/proxy.ts`）与 Android 版本号派生（`build/android-version.ts`）。

### Maestro

```bash
# 模拟器已启动、APK 已安装
pnpm --filter @walnut/mobile-app test:e2e:android
# 或
maestro test apps/mobile-app/test/maestro/home.yaml
```

Capacitor 的 WebView 内容不在原生 accessibility 树里，flow 必须在**元数据段**（文件开头
`---` 之前）声明 `androidWebViewHierarchy: devtools`；写进 `launchApp` 的选项里不会生效。
`test/maestro/home.yaml` 已是这个形态。

## 发版：tag 自动挂 debug APK（M3）

推送 `v*.*.*` tag 后，`.github/workflows/release.yml` 的 `android` job 与桌面 job 并列
（都只 `needs: release`，互不阻塞）：ubuntu-latest + temurin JDK 21 →
`turbo run build --filter=@walnut/mobile-app` → `cap sync android` → 版本对齐 →
`./gradlew assembleDebug` → 以 `WalnutMobile-<version>-debug.apk` 挂到该 tag 的 GitHub Release
（`gh release upload --clobber`，同一 tag 重跑覆盖旧资产）。

- **签名口径**：debug APK。debug keystore 由 Gradle 在 runner 的 `~/.android` 自动生成并自签，
  仓库 / CI 不持有任何签名密钥；产物用于侧载与内测，**不能上应用商店**。正式签名另立批次。
- **versionName / versionCode 对齐**：`versionName` = `apps/mobile-app/package.json` 的版本
  （fixed 组与全仓锁步；workflow 会先断言 tag = `v<version>`）；`versionCode` =
  `major*1_000_000 + minor*1_000 + patch`（0.1.24 → 1024）。Gradle 里的值由
  `pnpm --filter @walnut/mobile-app android:version` 在打包前改写，实现与单测在
  `build/android-version.ts`；**不要手改 `app/build.gradle` 的这两行**（脚本会覆盖）。
- **发布构建不带本机联调变量**：走普通 `vite build`（https scheme、无 `allowMixedContent`），
  不是 `build:android`（那条脚本只配 http 后端联调）。
- 需要解密 env 的只有 admin / server；mobile-app 只读仓内 `.env` / `.env.android`，
  所以 android job 没有 `decrypt-env` 步骤。
- 现状边界：壳内 API base 仍取构建期 `VITE_API_BASE_URL`（默认 `/api`，WebView 里没有 Vite
  proxy），正式可用的 HTTPS API 地址随 P4 的域名 / CORS 决策落地；本批只接通
  「tag → 可安装 APK」这条资产链。

本机复现 release 的打包顺序（不改提交，`build.gradle` 会被脚本改写）：

```bash
pnpm exec turbo run build --filter=@walnut/mobile-app
pnpm --filter @walnut/mobile-app exec cap sync android
pnpm --filter @walnut/mobile-app android:version
pnpm --filter @walnut/mobile-app android:assemble
```

## 分发

本机产出 debug APK 并侧载：

```bash
pnpm --filter @walnut/mobile-app build:android   # vite build --mode android + cap sync
pnpm --filter @walnut/mobile-app android:assemble
# 产物：infra/native/android/app/build/outputs/apk/debug/app-debug.apk
adb install -r infra/native/android/app/build/outputs/apk/debug/app-debug.apk
```

这是**本机联调**口径；release 资产由上一节的 tag workflow 生成。

`build:android` 会设 `MOBILE_APP_ALLOW_MIXED_CONTENT=true` 与 `MOBILE_APP_ANDROID_SCHEME=http`
（本机后端是 http；实测仅开 mixed-content 仍被 WebView 拦，页面 scheme 一并降到 http 才通），
并且只让 **debug** 变体允许明文 HTTP
（`infra/native/android/app/src/debug/AndroidManifest.xml`）。发布构建不要带这两个变量，API 必须 HTTPS。

## 工具链覆盖

本端已被仓库「三件套」实际扫到（2026-12-04 R3 用临时违规探针逐项实测，探针已删除）：

| 面               | 命令（本仓入口）                                        | 本端覆盖                                                                                                                                                              | 实测                                                                                                                 |
| ---------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 格式             | `pnpm walnut format:check`（oxfmt，唯一真源）           | `src/**`、`build/**`、`scripts/**`、`*.config.ts`、`test/maestro/*.yaml`、README                                                                                      | 故意写坏 `src/__coverage_probe.ts` 的行距 / 引号 → `oxfmt --check` 报红                                              |
| Lint             | `pnpm lint`（`turbo lint` → 本包 `eslint .`，vue 预设） | `src/**`（含 `.vue` 模板）、`build/**`、`scripts/**`、`vite.config.ts`、`vitest.config.ts`、`capacitor.config.ts`                                                     | 未用变量在 `src/` 与 `capacitor.config.ts` 均被 ESLint 抓住；模板里未使用的 `v-for` 别名被 `vue/no-unused-vars` 抓住 |
| Lint（快速通道） | `pnpm walnut lint:oxlint`（根 `.oxlintrc.json`）        | 与 ESLint 同一 ignore 面；`.vue` 只跑 script 块，模板归 ESLint                                                                                                        | 重复对象键只被 oxlint 抓住（ESLint 侧该规则由双轨去重段关闭）                                                        |
| 类型             | `pnpm types:check` → 本包 `vue-tsc --noEmit`            | `src/**/*.ts`、`src/**/*.vue`、`types/**/*.d.ts`、`build/**/*.ts`、`scripts/**/*.ts`、`vite.config.ts`、`vitest.config.ts`、`capacitor.config.ts`、`eslint.config.ts` | 类型错误在 `src/` 与 `capacitor.config.ts` 都报红                                                                    |

有意排除 / 不适用：

- `infra/native/android` 的 Java / Gradle / Manifest：原生工程不是 workspace 包，不进 TS 类型程序、
  ESLint 与 oxlint；由 Capacitor / Gradle 自己的构建与 AndroidManifest 校验负责。
- `dist/`（Vite 构建产物）与 `node_modules/`：全仓 ignore 面。
- `index.html`：只有 `<div id="app">` 与模块入口，无内联脚本；HTML 本身不进 lint / 类型检查。
- `.env` / `.env.android`：构建期由 Vite `loadEnv` 读取，不是 TS 源码。

## 环境变量

| 变量                             | 默认                                | 作用                                                                  |
| -------------------------------- | ----------------------------------- | --------------------------------------------------------------------- |
| `VITE_APP_TITLE`                 | `Walnut Mobile`                     | 页面标题                                                              |
| `VITE_HOST` / `VITE_PORT`        | `127.0.0.1` / `5173`                | dev server 绑定（`MOBILE_APP_DEV_PORT` 可覆盖脚本端口）               |
| `VITE_PROXY`                     | `/api → http://127.0.0.1:3000/w/v1` | dev 代理表，形状与 admin 相同                                         |
| `VITE_API_BASE_URL`              | `/api`                              | fetch adapter 的 base；Android 模式下由 `.env.android` 覆盖为绝对地址 |
| `MOBILE_APP_SERVER_URL`          | 空                                  | 仅 dev:android 设置，注入 Capacitor `server.url`                      |
| `MOBILE_APP_DEV_HOST`            | `10.0.2.2`                          | dev:android 里模拟器/真机访问宿主的地址                               |
| `MOBILE_APP_ALLOW_MIXED_CONTENT` | 空                                  | 仅 `build:android` 设为 `true`；发布构建不要设                        |
| `MOBILE_APP_ANDROID_SCHEME`      | 空（Capacitor 默认 https）          | 仅 `build:android` 设为 `http`：本机后端是 http 时避免 mixed content  |

## 本批没做的

- 业务页面、路由、登录态、i18n 接入（P2 起）。
- 相机 / Preferences 等原生能力（P4）。
- iOS 工程与 CI（P4 / P5）；Android **debug** APK 已随 release tag 挂资产（M3），但 gradle 不进 PR CI。
- `server.url` / API 地址的发布形态（P4 定 HTTPS 域名与 CORS 白名单）。
