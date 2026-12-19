# `@walnut/mobile-app` — 移动端 App（单 APK）

Vue 3 + Vite 的 web 内核 + Capacitor Android 壳。客户端只有一个载体：
`x-client-type=mobile-app`，不再按构建期 target 产出 admin-mobile / app 两个包。
完成设备登记、OTP 登录、统一 OPAQUE 口令登录、**设备 RSA + PoP + 浏览器式签名**（Round6；旧 native per-session `signKey` 已退役）、body RT 与会话持久化；
登录成功后由 AT 的 realm 决定能力：admin realm 可走 MFA / 扫码确认，app realm 只有普通自助能力。
密码 tab 由 `GET /auth/capabilities` 的 `channels.opaque.enabled` 控制显隐（探测失败 fail-closed 隐藏）。
AT/RT/sessionKey 与设备 RSA 私钥（Round6；Keystore AES 包裹）、`exportKey`（Round6，独立槽）在 Android Keystore 安全存储（AES-256-GCM，见「安全存储与备份」）；旧 `signKey` 槽保留但不再读写。

> **2026-12-19 Round4 状态**：已接入 `@walnut/request`（`./fetch` 适配器，默认启用、无 legacy 开关）与 `@walnut/auth-sdk`
> （`session/auth-client.ts` + `http/business/session.ts` 桥；RT 只走 body）；新增**指纹 App 锁（L1）**（`walnut_biometric_v1` 独立
> key + 32B 本机解锁令牌；AT/RT/sessionKey/signKey 仍留 `WalnutSecureStorage`，不是服务端认证因子；真机 / OEM 未验证）；
> 真实相册 QR 登录闭环已在 AVD 走通。`storage-sdk` native adapter 已接（`1d90e755`：Android Keystore 保根 + 记录 v2 规范 AAD；旧记录可读并迁移；未重打 APK）；一号码（运营商）一键登录未做、需外部
> （阿里云 PNVS / 真实 SIM / 正式签名）。真机 Keystore / 商店发布 / 完整真机矩阵仍待人工；见
> [移动端路线图](../docs/src/zh-CN/content/roadmap/mobile-app.md) 与 [移动端一号码与指纹调研](../docs/src/zh-CN/content/industry-research/mobile-number-auth-and-biometric-research-2026-12-19.md)。
>
> **2026-12-19 Round6 状态**：**本 README 上方 / 下方 Round4 及以前描述中的「native per-session 签名 / `signKey` 三头 / signKey 安全槽」已被 Round6 取代**。mobile 已接**设备 RSA + PoP（`challenge` → `initial`）+ `/aes-key` + 浏览器式 HMAC**：`X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`（无 `X-Sign-Mode` / `X-Sign-Key-Id`；UA 固定 `MINIAPP_SIGN_UA='walnut-miniapp'`、`x-device-id` 与 AT 绑定、跳过 signTicket）。WebCrypto 优先 + 纯 JS fallback（动态 chunk）；AVD Android 15 WebView 实测 `https://localhost` / `http://localhost` 均 secureContext + subtle 可用，RSA keygen 90 ms、与 Node 向量一致；设备 RSA PKCS#8 存 Keystore AES 包裹槽 `WALNUT_MOBILE_APP_DEVICE_RSA_KEY`（M1；**API35+ 真 Keystore RSA 未做**），登录后重新导入为 non-extractable 句柄；登出 / 清会话不清设备密钥，仅显式 `resetIdentity` 或损坏重建。旧 `signKey` 路径 / `/security/sign/miniapp/key` 调用 / `X-Sign: v1.<kid>.<hmac>` 已退役（服务端旧 v1 头 40112）。`exportKey` 在 Keystore 独立槽（`EXPORT_KEY`；OPAQUE 传 `finishOpaqueLogin().exportKey`、其他登录本地生成；refresh 保留、清态删除）。**未做**：真机 / 真实后端全链登录；字段加密 v1 请求 / 响应 transform 未接（仅 `/aes-key` 信封）；pure-js fallback 在 AVD 实际运行；真 keystore RSA；mobile kid 轮换 / anti-rollback。单测 **44 files / 447**。详见 [Round6 实现摘要](../docs/src/zh-CN/content/monorepo/round6-native-rsa-exportkey.md)。
>
> **2026-12-20 Round7 状态**：**Sign v2 / 一次性 ticket / 响应签名 / R2-B 已接** —— 所有签名请求发 `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`（canonical 10 字段含 UA / `ticketId`；wire body SHA-256；登录前 `anon:req` 匿名单因子）；高敏操作 40119 → step-up 页采集验证码 → `POST /security/sensitive/verify` → `X-Sign-Ticket` 重放一次；响应验签（`responseSign` 注入，失败 `BusinessRequestError(code=40099, kind='response-signature')`，不清态 / 不重试；`responseSign: null` 可回滚）；R2-B 握手识别 `previousChallenge`，旧钥丢失尝试自动 reset **最多一次**（仅 fresh-login 生效；`resetSigningKey` 无 UI 入口；reset 端点免签 / 不进通用 step-up（F2））；旧 `Sensitive` 授权不读。**真实 AVD**：最终 `b6c56772` **run-7 PASS**（v2 13/13、`X-Response-Sign` mfa verify 1、自愈 / 冷启 / signout；ticket 合并后无回归）；`8e887ca5` 全链 PASS、`4d2eee99` run-6 v2 13/13 + 响应签；R2-B reset 真实端 E2E 未跑（单测 + API 覆盖）。
> 旧 signKey 通道**彻底删除** —— 服务端 `MiniAppSignService` / `/security/sign/miniapp/key` 路由 / 契约常量已删（**40400 NOT_FOUND**）；mobile 的 `SIGN_CREDENTIALS` 旧安全槽、`SignChannelUnavailableError` 与旧槽升级清理、`http/sign.ts` 已删除；旧拦截器回滚开关不适用于 mobile（一直无开关）。详见 [Round7 实现摘要](../docs/src/zh-CN/content/monorepo/round7-signing-hardening.md) 与 `e2e-mobile-miniapp.md`。

**服务端现状（K7c 已完成）**：服务端 `admin-mobile` 载体、策略行、签名通道与 e2e suite 已全部删除
（无兼容层）；`miniapp` / `mobile-app` 的 `allowedRealms` 同时包含 `app` / `admin`，管理员账号
OTP 后进入 admin realm 会话（完成 MFA 后才能进业务端点），扫码确认允许集也已放开。真实设备 /
模拟器的人工证据（登录、MFA、扫码、Keystore）仍待补，本文不把自动化通过写成真机已验收。
批次计划见
[`auth-realm-from-account-plan.md`](../../apps/docs/src/zh-CN/content/plans/auth-realm-from-account-plan.md)
与 [`self-built-qr-device-login-plan.md`](../../apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md)。

## 目录与 D6

- web 内核：`apps/mobile-app`（`dist` 是 Capacitor 的 `webDir`）。
- Android 原生工程：`infra/native/android`（Capacitor 9 的 `android.path` 支持 app 外目录，**未回退**）。
  它不是 workspace 包，不参与 pnpm / turbo 的包图；构建只经 Capacitor CLI 或 Gradle wrapper。
- iOS：本批不做（`cap add ios` 明确不执行）。

## 单载体与登录链

### 固定 clientType=mobile-app

- 只有一个构建 / 一个包：`pnpm dev` / `pnpm build` / `pnpm build:android` 都产出
  `mobile-app`；没有 `VITE_MOBILE_APP_TARGET`、`dev:admin-mobile`、`build:app`。
- `src/http/clientType.ts` 固定 `MOBILE_APP_CLIENT_TYPE = mobile-app`，签名通道固定
  `MINIAPP_SIGN_UA`（服务端 SignGuard 把 mobile-app 与 miniapp 并入同一 native 通道）。
- realm 不是构建期常量：登录 / 刷新响应只校验 clientType；realm 从 AT 解出
  （`getSessionRealm`），同一安装包可承载 admin / app 账号。
- HTTP 客户端不接受逐请求的 clientType 覆盖；端点准入只按当前会话 realm：
  admin realm 才能调 `/auth/qr/**`、`/auth/mfa/**`、`/system/user/mfa/**`、
  `/auth/opaque/admin/**`；app realm / 登录前拒绝这些管理员能力端点；admin realm
  反过来拒绝 `/auth/app/**`、`/auth/opaque/user/**` 等 app 自助端点；小程序入口恒拒绝。
  绝对 URL 与非 `/` 路径同样直接拒绝。
- 登录页不区分「管理员 App / 用户 App」：OTP 成功后若 AT realm 是 admin，读取 MFA
  状态并在需要时进入 TOTP / 备用码；app realm 直接进首页。扫码入口与 `/scan` 路由只对 admin
  realm 会话显示 / 放行。服务端 K7c 已放开 admin realm 与 QR 允许集；真机证据待补。
- 密码 tab 已从 app-password 切到统一 OPAQUE（`/auth/opaque/login/*`）：按
  `GET /auth/capabilities` 的 `channels.opaque.enabled` 控制显隐，探测失败 fail-closed 隐藏；
  管理员与 app 账号同一入口，登录后按 realm 分流 MFA / 普通会话。

### 请求 / 签名 / 会话

- `src/http/fetch-client.ts`：真实 fetch 客户端，`credentials: 'omit'`（无 cookie jar）。
  每笔请求固定 `x-client-type` + `x-device-id` + `x-fingerprint` + `Accept-Language`；
  登录后带 `Authorization: Bearer <AT>`。
- **业务请求层**：`@walnut/request` 的 fetch 适配器（`createBusinessFetchClient` + `createBusinessRuntime`，
  **默认启用**）承接响应码 → 动作 / 重试预算 / 单飞 endSession / 陈旧守卫 / 端点策略 / 错误归一；端侧只留
  fetch 传输 + typed ports（`src/http/business/{policy,session}.ts`、`src/http/errors.ts`）。回滚 = revert 接入提交
  （无 DB / 契约 / 服务端 / wire 变更）；行为对照与未接点见
  `verification-artifacts/2026-12-19-round3/reports/request-mobile-integration.md`。
- 业务请求（Round6 起四端统一 browser-style）：登录成功拿到 AT + `sessionKey` 后，首个带签请求在 `prepare` 内按需
  `POST /security/sign/challenge {force:true}` → 私钥 OAEP 解 nonce → `POST /security/sign/initial` → `POST /security/sign/aes-key`
  （解 v1 响应信封得 `aesKey` + `hkdfInfo`）→ 每请求 `X-Sign`（裸 64 hex）+ `X-Nonce`（32 hex）+ `X-Timestamp`；
  双因子 `HKDF-SHA256(SHA256(base64(sessionKey)), aesKey, hkdfInfo)`；UA 固定 `MINIAPP_SIGN_UA`，deviceId 走 `x-device-id`；
  **无 `X-Sign-Mode` / `X-Sign-Key-Id`**、无 cookie / signTicket。原文复用 `@walnut/utils/sign-raw` 的 `buildRequestRaw`；
  WebCrypto 优先（不 catch 降级）→ 无 subtle 时动态 import 纯 JS fallback。旧 `signKey` 端点 / 三头已退役（40112 / 40122）。
- CAP / Sign 预认证：服务端按「声明 native + device verified」走原生策略；本端**不实现
  cap.js 求解**，也不伪造 DEVICE_ID cookie。设备登记走匿名
  `POST /system/device/initial`，`d1_...` 落本地后跨会话复用。
- RT 主要在 `/auth/refresh` / `/auth/signout` 的 **body** 回传（`{ refreshToken }`），
  不进 URL / 日志，且**只走 body**（不再同时发 `x-refresh-token` header）；`x-refresh-token`
  header 仅在三个 MFA verify 端点发送（服务端 `AuthRefreshEntryGuard` 的 RT 入口闸，端点 body
  里没有 RT）。401 分流：
  40101/40120 刷新一次；40112/40113 重新握手 / 重签一次（Round6 起缺 `aesKey` / 验签失败 → challenge→initial→/aes-key 后重放）；40109/40121/40123/40124/40102 清本地会话
  （40109/40121 先 best-effort 撤服务端 RT）；MFA 步骤遇到 40102 退回登录步骤并提示重新登录；
  **40122 是载体 / 能力拒绝（例如 app 会话访问 admin 端点，或端策略 `status=false`），保留
  会话与签名材料（`aesKey`）**；40114/40115 留给登录页的 MFA 步骤；40118 锁定页 / 40119 step-up 指引页（Round6）由独立路由承接。共享层收紧：`40102 + meta.revokeReason='rotate'`
  保留会话（多端宽限语义，不终态）；40100 保留旧「只抛错、不清态」；40101 触发的 refresh 遇 5xx/网络错误
  保留会话（直接 `client.refresh()` 的 `clearOnFailure` 旧矩阵仍保留）。
- 个人资料：首页「个人资料」入口进入 `/profile`，读取 / 更新 `/system/user/me/profile`
  （昵称 / 简介 / 年龄 1-150 / 头像地址，按 contract 常量本地校验）；MFA 验证轮换出的
  RT 先 `await store.flush()` 落盘再返回。
- 启动恢复 / 刷新 / 握手 / 401 分流都不依赖构建 target：只校验 AT 的 clientType
  与过期状态，realm 从 AT 读。
- 会话持久化：AT/RT/sessionKey/userName 一个 JSON 包（`WALNUT_MOBILE_APP_SESSION`），
  加 Round6 独立安全槽：设备 RSA 私钥（`WALNUT_MOBILE_APP_DEVICE_RSA_KEY`，Keystore AES 包裹）与 `exportKey`（`EXPORT_KEY`）；
  它们在原生端进入 Android Keystore 安全存储；旧 `WALNUT_MOBILE_APP_SIGN_KEY` 槽保留但不再读写。
  deviceId 与 fingerprint 是设备级伪匿名标识，留在普通存储。登出 / 清会话清会话与 `exportKey`、**不清设备 RSA**；保留设备身份。
- 启动恢复：`createSessionApi().restore()` 在 AT 仍可用时直接复用；过期则 body RT 刷新一次；
  网络错误保留会话（等 40101 再刷新），服务端终态清态回登录。

### 安全存储与备份

- 原生端进入安全存储的是 **AT/RT/sessionKey/userName**、Round6 的**设备 RSA 私钥（Keystore AES 包裹）** 与 **`exportKey`**（旧 `signKey` 槽保留但不再读写）；
  `deviceId` / `fingerprint` 是设备级伪匿名标识，留在普通存储（不随备份迁移也无保密诉求）。
  它们仍是 origin 级 localStorage：debug 的 http scheme 与 release https 不共享，会重新登记设备。
- 实现是 Capacitor app-local 插件 `WalnutSecureStorage`（`infra/native/android/app/src/main/java/com/walnut/mobile/`），不是 npm 依赖：Android Keystore AES-256-GCM、256 位 key、
  12 字节随机 IV、128 bit tag，AAD 绑定 key 名，密文格式 `v1:` + Base64(iv || cipher || tag)。
  没有 `setUserAuthenticationRequired` / `setUnlockedDeviceRequired` / StrongBox 绑定。
- web 侧 `src/session/secure-storage.ts` 负责 hydrate / 迁移 / 写队列：
  - mount 前先 `await sessionStorageReady`（`main.ts` 最多等 2s），之后同步读内存缓存；
  - 首次升级把旧 localStorage 的会话 / signKey 导入安全存储并删除明文，写迁移标记
    `WALNUT_MOBILE_APP_SECURE_MIGRATED`，旧值不会复活；
  - 写入排队 + per-key generation：登出 / 清态后迟到的写直接丢弃；
  - fail-closed：Keystore 不可用、解密失败、写失败 → 清缓存 / 删旧密文 / `degraded` 提示，
    **绝不回退 localStorage 明文**；生产 web 只保留内存态；
  - 仅「DEV + 非原生」的浏览器调试态允许 localStorage 明文（登录页会显示降级提示）。
- 备份：Manifest `allowBackup=false` + `fullBackupContent=false` + Android 12+
  `res/xml/data_extraction_rules.xml` 排除 `root` / `sharedpref`。Keystore alias 不随备份迁移，
  复制密文到新设备也无法解密。
- 刷新 / 登出 / 清态的调用方都会 `await store.flush()`：新 RT / 删除动作落盘后才返回，
  登录 / 恢复 / 失败路径同样先写后走。

### 已知边界

- **服务端 K7c 已完成（工作区；主会话验证中）**：`mobile-app` 同时承载 admin / app 账号域，
  管理员 OTP 后必须完成 MFA（否则业务端点 40115），扫码确认已放开。真实设备 /
  模拟器证据仍待补，不宣称真机全链已验收。
- 管理员 OPAQUE 已接统一 `/auth/opaque/login/*`；原生 WebView 的 WASM / WebCrypto 真机可用性仍待验收。
- 旧 B4 app-password 通道已硬切移除；密码 tab 走统一 OPAQUE，能力关闭或探测失败时不展示。
- Round6 起四端统一 browser-style；旧 `/security/sign/miniapp/key` 已删除（Round7，404）。40122 作为 canonical
  能力拒绝时客户端保留会话并提示「签名通道未就绪」，不清态；40118 走锁定页、40119 走 step-up 指引页。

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
与 `apps/admin` 的 `useAppEnvProxy` 同语义（前缀去掉、尾部保留）。dev / build 都只有
`mobile-app` 一个客户端；首屏会自动登记设备，随后可发 OTP / 登录。管理员账号 OTP 后按
账号 realm 进入 MFA（K7c 已放开 admin realm）；app 账号直接进首页。

### Bootstrap 冒烟（`dev:smoke`）

```bash
pnpm --filter @walnut/mobile-app dev:smoke
```

只验「dev server 能起来 + 首屏可访问」：脚本先要一个空闲端口（本机 5173 常被占用），
spawn `vite dev --strictPort`，轮询 `http://127.0.0.1:<port>/` 直到 200 且 HTML 含 `#app`
挂载点，再观察 1s；启动级 error（Vite 启动失败 / `Error:` 栈）或进程提前退出即非零退出。
结束时按进程树收掉（Windows `taskkill /T /F`），不留 dev server。

后端没启动**不算失败**：本脚本不发 `/api` 请求，代理失败属于运行期数据问题，不是 bootstrap
问题。它**不进 turbo 的 `test` / CI**：要真起 dev server 并走 HTTP，属于本机开发环境检查；
纯逻辑与本地 runtime 链路由 `test` 覆盖。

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
live reload 与 APK 一样固定 `clientType=mobile-app`，不再有构建 target 环境变量。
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

`test` 覆盖单载体常量与会话 realm 端点约束（`src/http/clientType.ts` / `build/single-target.test.ts`）、**Round6 设备 RSA / PoP / 浏览器式签名 / v1 响应信封 / `exportKey` 槽**与旧 native 签名原文 / HMAC（`src/http/sign.ts`，Node `createHmac` 交叉验证）、fetch 客户端（固定头 / 签名 / body RT /
401 分流 / flush）、设备登记、OTP / MFA API、会话存储与启动恢复、安全存储
（`src/session/secure-storage.test.ts`：迁移、协议 / 可用性、解密 / 写失败、迟到写、
坏 JSON、登录 / 刷新 mode）；`src/http/runtime.test.ts` 起一个本地 `node:http` 服务走真实
fetch，验证「设备登记 → OTP → 签名业务请求 → 刷新 → 登出」全链，不依赖真实后端。
另有 URL 拼接、代理表与 Android 版本号派生的既有单测。Round6 最终：**44 files / 447 tests**（`main6-test2.log`）。

原生实现另有一组 instrumented 测试
（`infra/native/android/app/src/androidTest/java/com/walnut/mobile/SecureStoreTest.kt`：
往返、缺 key、AAD 绑定、密文篡改、自检），需要模拟器 / 真机：

```bash
cd infra/native/android && ./gradlew connectedDebugAndroidTest
```

`android:assemble` / `:app:assembleDebugAndroidTest` 只验证编译，不需要设备。

### Maestro

```bash
# 模拟器已启动、APK 已安装
pnpm --filter @walnut/mobile-app test:e2e:android
# 或
maestro test apps/mobile-app/test/maestro/home.yaml
```

Capacitor 的 WebView 内容不在原生 accessibility 树里，flow 必须在**元数据段**（文件开头
`---` 之前）声明 `androidWebViewHierarchy: devtools`；写进 `launchApp` 的选项里不会生效。
`test/maestro/home.yaml` 已是这个形态；M1 断言的是登录首屏（`login-screen` / 管理员 App /
手机验证码 / `login-submit`），`clearState` 会同时清掉 deviceId 与会话。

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

- `infra/native/android` 的 Kotlin / Java / Gradle / Manifest / XML：原生工程不是 workspace 包，不进 TS 类型程序、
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

- **B4 自助口令页**：密码设置 / 修改页面尚未接入移动端；登录已走统一 OPAQUE。
- **管理员 OPAQUE**：已接统一 `/auth/opaque/login/*`，待原生 WebView WASM / WebCrypto 真机验收。
- **真机证据**：登录 / MFA / 扫码 / Keystore 的模拟器与真机验收仍待补（服务端 K7c 已完成）。
- iOS 工程与 CI；Android **debug** APK 已随 release tag 挂资产（M3），但 gradle 不进 PR CI。
- `server.url` / API 地址的发布形态（P4 定 HTTPS 域名与 CORS 白名单）。
- 正式签名 / 应用商店分发；当前 release 资产仍是 debug APK。
- 生物识别 / 用户认证绑定的 Keystore（本批明确不用 `setUserAuthenticationRequired`）；
  换机后安全存储数据不迁移，用户需重新登录。
