# 移动端（mobile-app）路线图

> **定位**：`apps/mobile-app` Capacitor Android 载体的路线图。目标形态是**一个载体一份客户端**：
> 只维护一份 `mobile-app` 客户端、一个安装包；管理员与普通用户由**账号**决定 realm，
> 不再按构建形态产出 `admin-mobile` / `app` 两种包。共享前置与 realm / clientType 口径见
> [路线图总览](./index.md)，设计与批次见 [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
>
> **状态**：进行中。M1 登录地基与 M2 扫码确认**代码已落地、自动化通过**；真机 / 模拟器人工证据
> 待补。**客户端单载体化已完成**（删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，
> 统一 `mobile-app`）；**安全存储已完成**（Android Keystore AES-256-GCM，fail-closed；真机
> Keystore 证据待补）。**K7a / K7b / K7c 已完成（K7c 自动化；真机 / Keystore 证据待补）**；服务端
> `admin-mobile` 已随 K7c **完全删除，无兼容层**，统一 `mobile-app` / `admin-native`。
>
> **一句话判断**：移动端已收敛为单载体并补齐安全存储；服务端 admin realm 已放开（管理员 OTP +
> MFA），admin-mobile 已删除；剩下的是真机证据与发布（M3）。

## 0. 定位与边界

- **一个载体一份客户端**：目标只维护一份 `@walnut/mobile-app` 客户端、一份 UI / 路由 / 安装包；
  不拆「管理员 App」「用户 App」两个独立客户端，也不做双包长期方案。
- **realm 由账号决定**：登录页不提供 realm 选择器；管理员账号走 OTP + MFA 后获得 admin realm 会话，
  app 账号走 OTP / 密码获得 app realm 会话。clientType 始终是 `mobile-app`，只描述载体与传输能力。
- **客户端单载体已落地**：已删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，
  clientType 固定 `mobile-app`；登录 / 刷新只校验 clientType，realm 从 AT 读。服务端
  `admin-mobile` 已随 K7c 完全移除（无兼容层），现役就绪。
- **admin realm 已放开（K7c）**：`miniapp` / `mobile-app` 的 `allowedRealms` 同时包含
  `admin` / `app`；管理员账号 OTP 后完成 MFA 即得到 admin 会话，app 账号仍进 app realm。
- **clientType 是载体传输形态**：客户端不能用运行期开关改 clientType，也不能把 `app` 请求发进
  admin 端点；服务端按 AT 里的 `ct` 与实际策略判定。K7c 后不存在 `admin-mobile` 请求头。
- **Android only**：原生工程在 `infra/native/android`，不是 workspace 包；iOS 暂不做。

## 1. 现状基线（代码证据）

| 能力           | 现状                                                                                                                                                                                                                                                                               | 主要证据                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 壳与构建       | Vue 3 + Vite web 内核 + Capacitor Android；已删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，只产出 `mobile-app`；HTTP 客户端按会话 realm 拒绝跨域端点与绝对 URL                                                                                                            | `apps/mobile-app/src/http/clientType.ts`、`apps/mobile-app/src/http/fetch-client.ts`                                    |
| 设备与登录     | 匿名设备登记（`d1_...` 本地复用）；统一 `mobile-app` 登录：OTP 后按 AT realm 分流，admin realm 进 TOTP / 备用码 MFA、app realm 直接进首页；服务端 K7c 已放开 admin realm，旧 `admin-mobile` 已删除；body RT；401 分流（刷新 / 重签 / 清态）；启动恢复                              | `apps/mobile-app/src/api`、`apps/mobile-app/src/session/session.ts`                                                     |
| 签名通道       | 业务请求取 per-session signKey，构造 native 签名头；客户端固定 `mobile-app` 通道，服务端把 `mobile-app` 与 `miniapp` 并入同一 native 通道（admin / app 会话共用），admin-mobile 独立通道已随 K7c 删除                                                                              | `apps/mobile-app/src/http/sign.ts`、`apps/server/libs/guards/src/guards/sign.guard.ts`                                  |
| 扫码确认（M2） | `/scan` 路由始终注册，但只有 admin realm 会话可进入；相机 / 相册经 `@capacitor/camera` 取图，QR 解码为纯 JS；确认页只展示服务端白名单字段，默认焦点「拒绝」，确认端不持有 Web AT / RT；服务端 QR 允许集已随 K7c 放开（`miniapp` / `mobile-app` 的 admin 会话可确认，app 会话拒绝） | `apps/mobile-app/src/views/scan/index.vue`、`apps/mobile-app/src/qr/camera-scanner.ts`、`apps/mobile-app/src/api/qr.ts` |
| 密码登录（B4） | 服务端 app 密码已具备（`/auth/app/password/*`），但客户端登录页密码 tab 仍是禁用占位（未接密码表单）；当前管理员走 OTP + MFA，app 密码登录启用另立决策                                                                                                                             | `apps/mobile-app/src/views/login/index.vue`                                                                             |
| OPAQUE         | 管理员 OPAQUE 未接（先验证原生 WebView 的 WASM 可用性）；当前管理员走 OTP + MFA，OPAQUE 另立批次（WASM / 包体风险）                                                                                                                                                                | `apps/mobile-app/README.md`、`apps/mobile-app/src/http/clientType.ts`                                                   |
| 会话存储       | AT / RT / sessionKey / signKey 进入自研 Capacitor 安全存储（Android Keystore AES-256-GCM，fail-closed）；deviceId / fingerprint 留普通存储；真机 Keystore 验证待补                                                                                                                 | `apps/mobile-app/src/session/secure-storage.ts`、`infra/native/android/app/src/main/java/com/walnut/mobile/`            |
| 发布           | tag 触发的 Android job 产出 `WalnutMobile-<version>-debug.apk` 并挂 GitHub Release；debug keystore 自签，不能上应用商店；客户端单载体后仍只产出一个包                                                                                                                              | `.github/workflows/release.yml`、`apps/mobile-app/README.md`                                                            |
| 测试           | 纯逻辑单测、本地 `node:http` 真实 fetch 全链、单载体构建断言、安全存储测试、Maestro flow（模拟器 + 已安装 APK）；真机扫码与 Keystore 待人工证据；`admin-mobile` 字面值只保留在「不再是合法 clientType」的负向断言里                                                                | `apps/mobile-app/test`                                                                                                  |

## 2. 阶段

### R1 · 登录地基与扫码确认（已完成，自动化）

- **目标**：移动壳能完成设备登记、登录、刷新、会话恢复，并让 admin 会话成为 admin-web 的
  扫码确认端（原 `admin-mobile` 目标已随 K7c 删除，现役统一 `mobile-app`）；发布链能产出
  可侧载的内部 debug APK。
- **范围**：
  - 构建形态冻结、跨目标端点拒绝；
  - 设备登记、OTP / MFA 登录、native 签名、body RT、401 分流与启动恢复；
  - M2 扫码 / 确认页、相机 / 相册取图、权限拒绝降级；
  - tag → debug APK 资产。
- **依赖**：B2 app realm OTP、Q1 扫码端点、服务端 native sign 通道（历史 M0b `admin-mobile`
  准入已删除，不再是现役依赖）。
- **验收**：登录 → 刷新 → 权限 → 踢人 → 绝对过期；实际 header 与构建形态一致；
  `app` 包不打 admin 端点；扫码 → 确认 → Web exchange 全链且确认端无 token；相机拒绝可降级相册；
  真机 / 模拟器人工证据留档。
- **状态**：已完成（自动化；真机 / 模拟器人工证据待补）。**M2 代码已落地**，README 已同步单载体现状。

### R2 · 单客户端与安全基建（已完成：客户端与服务端；K7c 自动化，真机证据待补）

- **目标**：把移动端收敛成**一个客户端**：登录时由账号自动定 realm，不再按构建形态产出两个包；
  随 K7c 移除 `admin-mobile`，补齐投入真实业务前必须的安全基建。
- **范围**：
  - **K7a / K7b 前置已完成**：登录 / 会话 realm 以账号为准；策略 / 守卫 / 义务按账号 realm
    判定。
  - **K7c 登录（已完成）**：固定 clientType 为 `mobile-app`；服务端放开管理员账号
    OTP + MFA（TOTP / 备用码）→ admin realm；app 账号 OTP / 密码 → app realm。
  - **K7c 移除 admin-mobile（已完成）**：客户端已删除 admin-mobile 目标；服务端删除 admin-mobile 的
    API 分支、MFA / QR 判断、签名通道与策略行；**不做兼容层、不做老会话兼容**。
  - **K7c 扫码（已完成）**：`/scan` 是 admin 会话的 `mobile-app` 能力；服务端允许集已放开，
    确认端仍不持有 Web AT / RT；app 账号不能确认 admin-web。
  - **安全存储（已完成）**：AT / RT / signKey 已进 Android Keystore 安全存储（AES-256-GCM，
    fail-closed），不再以明文落盘；真机解密 / 重启恢复证据待补。
  - **签名 / 设备**：保持 native per-session signKey、设备登记与 401 分流；统一到
    `mobile-app` 通道，不再有 admin-mobile 独立通道。
  - **OPAQUE**：另立批次评估（原生 WebView WASM / 包体风险）；当前管理员用 OTP + MFA，不承诺 OPAQUE。
  - 真机矩阵与扫码人工验收补齐。
- **依赖**：K7a / K7b / K7c 已完成（K7c 自动化）；客户端单载体化、安全存储与
  小程序 MFA / 扫码客户端 UI 已完成；B4 服务端已完成。
- **验收**：只产出一个客户端包（Android 侧即单 APK）；同一账号在 admin / app 身份下登录后 realm 正确；
  管理员未完成 MFA 进不了业务端点；跨 realm 端点仍被服务端拒绝；安全存储重启后可恢复且无明文 token；
  app 账号密码（服务端）可用、客户端密码 tab 仍为占位；扫码确认只对 admin 会话开放；
  admin-mobile 运行时引用清零；真机证据齐全。
- **状态**：已完成（K7c 服务端自动化完成；真机 / Keystore / 扫码人工证据待补）。客户端单载体化与安全存储已完成；服务端 K7c 已放开
  admin realm、删除 admin-mobile。

### R3 · 发布与规模化（登记）

- **目标**：从「可侧载的内部包」推进到可分发、可运维的移动端。
- **范围（候选）**：正式签名与商店审核、真机 / 系统版本矩阵、隐私声明（相机 / 相册）、
  崩溃与性能监控、灰度与回滚安装包；iOS 由触发条件决定。
- **依赖**：R2 单客户端与安全存储、商店资质、隐私合规复核。
- **验收**：签名包可安装、可升级、可回滚；矩阵覆盖目标系统与屏幕；隐私声明与权限一致。
- **状态**：登记。

## 3. 暂缓与触发条件

| 项                            | 处置                                     | 触发条件 / 说明                                                                |
| ----------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| K7 账号定 realm               | 已完成（K7a / K7b / K7c；K7c 自动化）    | admin realm 已放开（管理员 OTP + MFA）；真机证据待补                           |
| `admin-mobile` 移除           | 已完成（K7c）                            | **完全删除，无兼容层 / 老会话兼容**；统一 `mobile-app`；审计历史值保留不再签发 |
| 端侧安全存储                  | 已完成（客户端；真机 Keystore 证据待补） | 自研 Capacitor 插件 + Android Keystore AES-256-GCM，fail-closed；真机证据待补  |
| app 账号密码登录（客户端）    | 计划（另立决策）                         | B4 服务端已具备；当前管理员走 OTP + MFA，密码 tab 仍禁用占位                   |
| 管理员 OPAQUE（native）       | 暂缓（另立批次）                         | 原生 WebView 的 WASM 可用性验证通过，且产品仍需要 OPAQUE；否则只保留 OTP + MFA |
| iOS 工程 / 商店               | 暂缓                                     | Apple 开发者账号、macOS 构建资源与商店资质到位                                 |
| 正式签名 / 上架               | 暂缓（R3）                               | 需要对外分发或商店审核；当前只做 debug APK 侧载                                |
| app realm 业务面              | 登记                                     | 产品明确 C 端功能与合规要求；当前只做登录地基                                  |
| 两个长期并行的客户端包        | 不做                                     | 与「一个载体一份客户端」冲突；已收敛为单一 `mobile-app`                        |
| 登录页选择 realm / 运行期切换 | 不做                                     | realm 由账号决定；客户端不得按本地开关或构建目标改 realm / clientType          |

## 4. 未决决策

1. **K7c 后 40137 的语义（已裁决）**：管理员账号在 miniapp / mobile-app 不再触发 40137（经 MFA 放行）；
   40137 只保留给「账号 realm 与通道允许域不匹配」的跨域拒绝。审计标签仍分列 realm / clientType。
2. **admin-mobile 的旧数据处置**：旧 RT 行已由 179356 直接删除，策略行与 CHECK 已收窄；
   审计历史值保留、不再签发；剩余只需确认内测环境无旧 APK 依赖。
3. **密码 KDF（已裁决并落地）**：Argon2id（`@node-rs/argon2`）已用于 app 口令哈希；scrypt 仅保留为原生依赖构建失败时的回退预案，不再是未决项。
4. **安全存储后端（客户端已裁决）**：自研 Capacitor app-local 插件 + Android Keystore
   AES-256-GCM，fail-closed；剩余 WebView / 模拟器降级口径与真机 Keystore 证据。
5. **分发方式**：继续侧载 debug APK，还是进入商店 / 企业分发；与签名成本一起拍板。
6. **真机验收责任人**：M2 扫码、M3 矩阵由谁在什么设备上执行并留证。
7. **管理员 OPAQUE 的时点**：原生 WebView WASM 可用性与包体预算评估通过后另立批次，不阻塞 T2 最终验收。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **K7 设计**：[账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
- **实施计划**：[mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)。
- **扫码与设备登录**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **app realm 登录**：[App realm 登录计划](../plans/auth-app-realm-otp-plan.md)。
- **Auth 路线图**：[权限与认证（Auth）](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **本机命令与现状边界**：仓库内 `apps/mobile-app/README.md`（已同步单载体与安全存储现状）。
