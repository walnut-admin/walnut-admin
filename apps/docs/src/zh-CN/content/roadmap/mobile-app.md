# 移动端（mobile-app）路线图

> **定位**：`apps/mobile-app` Capacitor Android 载体的路线图。目标形态是**一个载体一份客户端**；
> 当前同一份代码按构建形态产出 `admin-mobile` / `app` 两种包，属于 K7 前的过渡实现。
> 共享前置与 realm / clientType 口径见 [路线图总览](./index.md)。
>
> **状态**：进行中。M1 登录地基与 M2 扫码确认**代码已落地、自动化通过**；真机 / 模拟器人工证据
> 待补。仓库内 `apps/mobile-app/README.md` 的「本批没做的」仍把 M2 写成未做，已落后于代码，
> README 修正另批处理。
>
> **一句话判断**：移动端现在不缺登录与扫码代码，缺的是「单客户端」口径与真机证据；
> 在 K7 定稿前不要拆成两个客户端，也不要承诺管理员 / 用户各一个包。

## 0. 定位与边界

- **一个载体一份客户端**：目标只维护一份 `@walnut/mobile-app` 客户端、一份 UI / 路由 / 发布链；
  不拆「管理员 App」「用户 App」两个独立客户端，也不做双包长期方案。
- **当前过渡**：realm 仍由服务端按 `clientType` 映射推导，所以同一份代码用
  `VITE_MOBILE_APP_TARGET` 在构建期固定形态：
  `admin-mobile` → admin realm（OTP / MFA / 扫码确认端），`app` → app realm（OTP / 密码）。
  这个双形态是**过渡**，不是目标形态；目标由 **K7「账号自动定 realm」** 决定，K7 仍在调研中。
- **clientType 是载体传输形态**：客户端不能用运行期开关改 clientType，也不能把 `app` 请求发进
  admin 端点；服务端仍按 AT 里的 `ct` 与实际策略判定。
- **Android only**：原生工程在 `infra/native/android`，不是 workspace 包；iOS 暂不做。

## 1. 现状基线（代码证据）

| 能力           | 现状                                                                                                                                                                     | 主要证据                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 壳与构建       | Vue 3 + Vite web 内核 + Capacitor Android；构建期冻结目标，非法 `VITE_MOBILE_APP_TARGET` 直接构建失败；HTTP 客户端静态拒绝跨目标端点与绝对 URL                           | `apps/mobile-app/src/http/clientType.ts`、`apps/mobile-app/src/http/fetch-client.ts`                                    |
| 设备与登录     | 匿名设备登记（`d1_...` 本地复用）；admin-mobile 走 OTP + MFA（TOTP）；app 走 OTP；body RT；401 分流（刷新 / 重签 / 清态）；启动恢复                                      | `apps/mobile-app/src/api`、`apps/mobile-app/src/session/session.ts`                                                     |
| 签名通道       | 业务请求取 per-session signKey，构造 native 签名头；服务端 `SignGuard` 已把 `mobile-app` 与 `miniapp` 并入同一 native 通道（admin-mobile 独立）                          | `apps/mobile-app/src/http/sign.ts`、`apps/server/libs/guards/src/guards/sign.guard.ts`                                  |
| 扫码确认（M2） | `/scan` 路由只在 admin-mobile 形态注册；相机 / 相册经 `@capacitor/camera` 取图，QR 解码为纯 JS；确认页只展示服务端白名单字段，默认焦点「拒绝」，确认端不持有 Web AT / RT | `apps/mobile-app/src/views/scan/index.vue`、`apps/mobile-app/src/qr/camera-scanner.ts`、`apps/mobile-app/src/api/qr.ts` |
| 密码登录（B4） | 服务端 app 密码已具备，但客户端 `allowsPasswordLogin=false`，登录页密码 tab 仍是禁用占位                                                                                 | `apps/mobile-app/src/http/clientType.ts`、`apps/mobile-app/src/views/login/index.vue`                                   |
| OPAQUE         | admin-mobile 的 OPAQUE 未接（先验证原生 WebView 的 WASM 可用性）；当前 M1 只做 OTP                                                                                       | `apps/mobile-app/README.md`、`apps/mobile-app/src/http/clientType.ts`                                                   |
| 会话存储       | 运行期 localStorage（写失败退化内存态），测试注入内存实现；尚未接 Capacitor Preferences / 安全存储                                                                       | `apps/mobile-app/src/session/storage.ts`                                                                                |
| 发布           | tag 触发的 Android job 产出 `WalnutMobile-<version>-debug.apk` 并挂 GitHub Release；debug keystore 自签，不能上应用商店                                                  | `.github/workflows/release.yml`、`apps/mobile-app/README.md`                                                            |
| 测试           | 纯逻辑单测、本地 `node:http` 真实 fetch 全链、Maestro flow（模拟器 + 已安装 APK）；真机扫码待人工证据                                                                    | `apps/mobile-app/test`                                                                                                  |

## 2. 阶段

### R1 · 登录地基与扫码确认（已完成，自动化）

- **目标**：移动壳能完成设备登记、登录、刷新、会话恢复，并让 admin-mobile 成为 admin-web 的
  扫码确认端；发布链能产出可侧载的内部 debug APK。
- **范围**：
  - 构建形态冻结、跨目标端点拒绝；
  - 设备登记、OTP / MFA 登录、native 签名、body RT、401 分流与启动恢复；
  - M2 扫码 / 确认页、相机 / 相册取图、权限拒绝降级；
  - tag → debug APK 资产。
- **依赖**：M0b admin-mobile 准入、B2 app realm OTP、Q1 扫码端点、服务端 native sign 通道。
- **验收**：登录 → 刷新 → 权限 → 踢人 → 绝对过期；实际 header 与构建形态一致；
  `app` 包不打 admin 端点；扫码 → 确认 → Web exchange 全链且确认端无 token；相机拒绝可降级相册；
  真机 / 模拟器人工证据留档。
- **状态**：已完成（自动化；真机 / 模拟器人工证据待补）。**M2 代码已落地**，README 的过时描述
  不改变这一事实。

### R2 · 单客户端与安全基建（计划，依赖 K7）

- **目标**：把移动端收敛成**一个客户端**：登录时由账号自动定 realm，不再按构建形态产出两个包；
  同时补齐投入真实业务前必须的安全基建。
- **范围**：
  - K7 账号自动定 realm：同一次登录按账号身份落到 admin / app，clientType 仍表示「移动端」；
  - 收敛 `admin-mobile` / `mobile-app` 双形态（保留兼容 clientType 还是直接收敛，待设计）；
  - 打开 app 账号密码登录（B4 客户端侧）；
  - 端侧安全存储：替换 localStorage 接缝，接入 Capacitor Preferences / Android Keystore，
    AT / RT / signKey 不以明文落盘；
  - 评估 admin-mobile 的 OPAQUE（WebView WASM）是否仍需要；
  - 真机矩阵与扫码人工验收补齐。
- **依赖**：**K7 设计与所有者拍板（硬前置）**；安全存储依赖 catalog / 原生插件决策；
  B4 服务端已完成。
- **验收**：只产出一个客户端包（Android 侧即单 APK）；同一账号在 admin / app 身份下登录后 realm 正确；
  跨 realm 端点仍被服务端拒绝；安全存储重启后可恢复且无明文 token；密码登录可用；
  扫码确认仍只对 admin realm 开放；真机证据齐全。
- **状态**：计划。K7 未设计前不排期；在此之前保持双构建形态，不新增长期双包承诺。

### R3 · 发布与规模化（登记）

- **目标**：从「可侧载的内部包」推进到可分发、可运维的移动端。
- **范围（候选）**：正式签名与商店审核、真机 / 系统版本矩阵、隐私声明（相机 / 相册）、
  崩溃与性能监控、灰度与回滚安装包；iOS 由触发条件决定。
- **依赖**：R2 单客户端与安全存储、商店资质、隐私合规复核。
- **验收**：签名包可安装、可升级、可回滚；矩阵覆盖目标系统与屏幕；隐私声明与权限一致。
- **状态**：登记。

## 3. 暂缓与触发条件

| 项                         | 处置                     | 触发条件 / 说明                                                                |
| -------------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| K7 账号自动定 realm        | 调研中（共享前置）       | 所有者拍板设计并给出验收路径；在此之前不承诺单客户端，也不把双形态写成目标形态 |
| 端侧安全存储               | 计划（依赖 K7 / 业务面） | 移动端进入真实业务面或 K7 单客户端定稿；当前只保留 storage 接缝                |
| app 账号密码登录（客户端） | 计划（R2）               | B4 服务端已具备；等单客户端口径与密码 KDF 决策落地                             |
| admin-mobile OPAQUE        | 暂缓                     | 原生 WebView 的 WASM 可用性验证通过，且产品仍需要 OPAQUE；否则只保留 OTP       |
| iOS 工程 / 商店            | 暂缓                     | Apple 开发者账号、macOS 构建资源与商店资质到位                                 |
| 正式签名 / 上架            | 暂缓（R3）               | 需要对外分发或商店审核；当前只做 debug APK 侧载                                |
| app realm 业务面           | 登记                     | 产品明确 C 端功能与合规要求；当前只做登录地基                                  |
| 两个长期并行的客户端包     | 不做                     | 与「一个载体一份客户端」冲突；K7 后必须收敛                                    |

## 4. 未决决策

1. **K7 的 realm 判定模型**：按账号身份自动定 realm 后，40137 的语义、审计标签与迁移策略如何变化。
2. **`admin-mobile` clientType 的去留**：保留为兼容值，还是随单客户端收敛直接移除。
3. **密码 KDF**：Argon2id（新增依赖）还是 scrypt（零新依赖回退）。
4. **安全存储后端**：Capacitor Preferences + Keystore 的组合与降级策略（WebView / 模拟器）。
5. **分发方式**：继续侧载 debug APK，还是进入商店 / 企业分发；与签名成本一起拍板。
6. **真机验收责任人**：M2 扫码、M3 矩阵由谁在什么设备上执行并留证。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **实施计划**：[mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)。
- **扫码与设备登录**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **app realm 登录**：[App realm 登录计划](../plans/auth-app-realm-otp-plan.md)。
- **Auth 路线图**：[权限与认证（Auth）](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **本机命令与现状边界**：仓库内 `apps/mobile-app/README.md`（M2 描述已过时，以代码与本页为准）。
