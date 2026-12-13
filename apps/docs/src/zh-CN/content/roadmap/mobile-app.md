# 移动端（mobile-app）路线图

> **定位**：`apps/mobile-app` Capacitor Android 载体的路线图。目标形态是**一个载体一份客户端**：
> 只维护一份 `mobile-app` 客户端、一个安装包；管理员与普通用户由**账号**决定 realm，
> 不再按构建形态产出 `admin-mobile` / `app` 两种包。共享前置与 realm / clientType 口径见
> [路线图总览](./index.md)，设计与批次见 [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
>
> **状态**：进行中。M1 登录地基与 M2 扫码确认**代码已落地、自动化通过**；真机 / 模拟器人工证据
> 待补。K7 已从调研转为**计划 / K7a 进行中**；K7c 才放开 admin realm 并移除 `admin-mobile`。
> 仓库内 `apps/mobile-app/README.md` 的双目标与 M2 描述仍落后于目标形态，K7c 一并修正。
>
> **一句话判断**：移动端现在不缺登录与扫码代码，缺的是「单客户端」口径与真机证据；
> K7a 前不要把 admin realm 做成第二个构建目标，K7c 后也不保留 `admin-mobile` 兼容层。

## 0. 定位与边界

- **一个载体一份客户端**：目标只维护一份 `@walnut/mobile-app` 客户端、一份 UI / 路由 / 安装包；
  不拆「管理员 App」「用户 App」两个独立客户端，也不做双包长期方案。
- **realm 由账号决定**：登录页不提供 realm 选择器；管理员账号走 OTP + MFA 后获得 admin realm 会话，
  app 账号走 OTP / 密码获得 app realm 会话。clientType 始终是 `mobile-app`，只描述载体与传输能力。
- **当前过渡**：realm 仍由服务端按 `clientType` 映射推导，所以同一份代码用
  `VITE_MOBILE_APP_TARGET` 在构建期固定形态：
  `admin-mobile` → admin realm（OTP / MFA / 扫码确认端），`app` → app realm（OTP / 密码）。
  这个双形态是**过渡**，不是目标形态。**K7c 完全移除 `admin-mobile`**，不做兼容层、不做老会话兼容；
  开发阶段直接删，不保留过渡开关。
- **K7a / K7b 前不放开 admin realm**：K7a 只切登录 / 会话权威，K7b 只切策略 / 守卫 / 义务；
  管理员账号在 mobile-app 仍按现有 40137 拒绝。K7c 才打开登录矩阵。
- **clientType 是载体传输形态**：客户端不能用运行期开关改 clientType，也不能把 `app` 请求发进
  admin 端点；服务端仍按 AT 里的 `ct` 与实际策略判定。K7c 后不存在 `admin-mobile` 请求头。
- **Android only**：原生工程在 `infra/native/android`，不是 workspace 包；iOS 暂不做。

## 1. 现状基线（代码证据）

| 能力           | 现状                                                                                                                                                                                                                  | 主要证据                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 壳与构建       | Vue 3 + Vite web 内核 + Capacitor Android；当前构建期冻结 `admin-mobile` / `app` 目标，非法值直接构建失败；HTTP 客户端静态拒绝跨目标端点与绝对 URL。双目标是 K7c 前的过渡，K7c 删除目标开关，只产出 `mobile-app`      | `apps/mobile-app/src/http/clientType.ts`、`apps/mobile-app/src/http/fetch-client.ts`                                    |
| 设备与登录     | 匿名设备登记（`d1_...` 本地复用）；当前 admin-mobile 走 OTP + MFA（TOTP），app 走 OTP；K7c 后统一 `mobile-app`：管理员 OTP + MFA、app 账号 OTP / 密码；body RT；401 分流（刷新 / 重签 / 清态）；启动恢复              | `apps/mobile-app/src/api`、`apps/mobile-app/src/session/session.ts`                                                     |
| 签名通道       | 业务请求取 per-session signKey，构造 native 签名头；服务端 `SignGuard` 当前把 `mobile-app` 与 `miniapp` 并入同一 native 通道，admin-mobile 独立。K7c 删除 admin-mobile 独立通道                                       | `apps/mobile-app/src/http/sign.ts`、`apps/server/libs/guards/src/guards/sign.guard.ts`                                  |
| 扫码确认（M2） | `/scan` 路由当前只在 admin-mobile 形态注册；相机 / 相册经 `@capacitor/camera` 取图，QR 解码为纯 JS；确认页只展示服务端白名单字段，默认焦点「拒绝」，确认端不持有 Web AT / RT。K7c 改为 admin 会话的 `mobile-app` 能力 | `apps/mobile-app/src/views/scan/index.vue`、`apps/mobile-app/src/qr/camera-scanner.ts`、`apps/mobile-app/src/api/qr.ts` |
| 密码登录（B4） | 服务端 app 密码已具备，但客户端 `allowsPasswordLogin=false`，登录页密码 tab 仍是禁用占位；K7c 先打开 app 账号密码，管理员不走 app 密码通道                                                                            | `apps/mobile-app/src/http/clientType.ts`、`apps/mobile-app/src/views/login/index.vue`                                   |
| OPAQUE         | 当前 admin-mobile 的 OPAQUE 未接（先验证原生 WebView 的 WASM 可用性）；K7c 管理员先 OTP + MFA，OPAQUE 另立批次（WASM / 包体风险）                                                                                     | `apps/mobile-app/README.md`、`apps/mobile-app/src/http/clientType.ts`                                                   |
| 会话存储       | 运行期 localStorage（写失败退化内存态），测试注入内存实现；尚未接 Capacitor Preferences / 安全存储                                                                                                                    | `apps/mobile-app/src/session/storage.ts`                                                                                |
| 发布           | tag 触发的 Android job 产出 `WalnutMobile-<version>-debug.apk` 并挂 GitHub Release；debug keystore 自签，不能上应用商店；K7c 后仍只产出一个包                                                                         | `.github/workflows/release.yml`、`apps/mobile-app/README.md`                                                            |
| 测试           | 纯逻辑单测、本地 `node:http` 真实 fetch 全链、Maestro flow（模拟器 + 已安装 APK）；真机扫码待人工证据；admin-mobile 专用用例在 K7c 改为 mobile-app admin 用例                                                         | `apps/mobile-app/test`                                                                                                  |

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
  在 K7c 移除 `admin-mobile`，补齐投入真实业务前必须的安全基建。
- **范围**：
  - **K7a / K7b 前置**：登录 / 会话 realm 以账号为准；策略 / 守卫 / 义务按账号 realm 判定。
    K7a / K7b 完成前，管理员账号在 mobile-app 仍 40137，不提前打开登录。
  - **K7c 登录**：固定 clientType 为 `mobile-app`；删除 `VITE_MOBILE_APP_TARGET` 与 admin-mobile
    构建目标；管理员账号 OTP + MFA（TOTP / 备用码）→ admin realm；app 账号 OTP / 密码 → app realm。
  - **K7c 移除 admin-mobile**：删除 admin-mobile 的 API 分支、MFA / QR 判断、README 双目标描述、
    服务端签名通道与策略行；**不做兼容层、不做老会话兼容**。
  - **K7c 扫码**：`/scan` 改为 admin 会话的 `mobile-app` 能力；确认端仍不持有 Web AT / RT；
    app 账号不能确认 admin-web。
  - **安全存储**：替换 localStorage 接缝，接入 Capacitor Preferences / Android Keystore，
    AT / RT / signKey 不以明文落盘。
  - **签名 / 设备**：保持 native per-session signKey、设备登记与 401 分流；K7c 后统一到
    `mobile-app` 通道，不再有 admin-mobile 独立通道。
  - **OPAQUE**：另立批次评估（原生 WebView WASM / 包体风险）；K7c 管理员先 OTP + MFA，不承诺 OPAQUE。
  - 真机矩阵与扫码人工验收补齐。
- **依赖**：**K7a → K7b → K7c（硬前置）**；小程序 MFA / 扫码页与 mobile-app 单客户端改造并行；
  安全存储依赖 catalog / 原生插件决策；B4 服务端已完成。
- **验收**：只产出一个客户端包（Android 侧即单 APK）；同一账号在 admin / app 身份下登录后 realm 正确；
  管理员未完成 MFA 不建会话；跨 realm 端点仍被服务端拒绝；安全存储重启后可恢复且无明文 token；
  app 密码登录可用；扫码确认只对 admin 会话开放；admin-mobile 运行时引用清零；真机证据齐全。
- **状态**：计划。K7a 进行中；K7b / K7c 未开始。**K7a 前不放开 admin realm**；
  K7c 前继续保持双构建形态，但不再把它写成目标形态。

### R3 · 发布与规模化（登记）

- **目标**：从「可侧载的内部包」推进到可分发、可运维的移动端。
- **范围（候选）**：正式签名与商店审核、真机 / 系统版本矩阵、隐私声明（相机 / 相册）、
  崩溃与性能监控、灰度与回滚安装包；iOS 由触发条件决定。
- **依赖**：R2 单客户端与安全存储、商店资质、隐私合规复核。
- **验收**：签名包可安装、可升级、可回滚；矩阵覆盖目标系统与屏幕；隐私声明与权限一致。
- **状态**：登记。

## 3. 暂缓与触发条件

| 项                            | 处置                      | 触发条件 / 说明                                                                       |
| ----------------------------- | ------------------------- | ------------------------------------------------------------------------------------- |
| K7 账号定 realm               | 计划（K7a 进行中）        | K7a 登录 / 会话权威 → K7b 策略 / 守卫 / 义务 → K7c 放开 admin；K7a 前不放开管理员登录 |
| `admin-mobile` 移除           | 计划（K7c）               | **完全移除，不做兼容层 / 老会话兼容**；统一 `mobile-app`；开发阶段直接删，不保留过渡  |
| 端侧安全存储                  | 计划（依赖 K7c / 业务面） | 移动端进入真实业务面或 K7c 单客户端落地；当前只保留 storage 接缝                      |
| app 账号密码登录（客户端）    | 计划（K7c）               | B4 服务端已具备；等单客户端口径与密码 KDF 决策落地                                    |
| 管理员 OPAQUE（native）       | 暂缓（另立批次）          | 原生 WebView 的 WASM 可用性验证通过，且产品仍需要 OPAQUE；否则只保留 OTP + MFA        |
| iOS 工程 / 商店               | 暂缓                      | Apple 开发者账号、macOS 构建资源与商店资质到位                                        |
| 正式签名 / 上架               | 暂缓（R3）                | 需要对外分发或商店审核；当前只做 debug APK 侧载                                       |
| app realm 业务面              | 登记                      | 产品明确 C 端功能与合规要求；当前只做登录地基                                         |
| 两个长期并行的客户端包        | 不做                      | 与「一个载体一份客户端」冲突；K7c 必须收敛为单一 `mobile-app`                         |
| 登录页选择 realm / 运行期切换 | 不做                      | realm 由账号决定；客户端不得按本地开关或构建目标改 realm / clientType                 |

## 4. 未决决策

1. **K7c 后 40137 的语义**：管理员账号在 miniapp / mobile-app 不再触发 40137（经 MFA 放行）；
   40137 只保留给「账号 realm 与通道允许域不匹配」的跨域拒绝。审计标签仍分列 realm / clientType。
2. **admin-mobile 移除的部署窗口**：停止签发、撤销旧会话、部署不识别 admin-mobile 的版本、收窄
   DB CHECK 的先后顺序与内测用户通知节奏；不保留兼容层。
3. **密码 KDF**：Argon2id（新增依赖）还是 scrypt（零新依赖回退）。
4. **安全存储后端**：Capacitor Preferences + Keystore 的组合与降级策略（WebView / 模拟器）。
5. **分发方式**：继续侧载 debug APK，还是进入商店 / 企业分发；与签名成本一起拍板。
6. **真机验收责任人**：M2 扫码、M3 矩阵由谁在什么设备上执行并留证。
7. **管理员 OPAQUE 的时点**：原生 WebView WASM 可用性与包体预算评估通过后另立批次，不阻塞 K7c。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **K7 设计**：[账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
- **实施计划**：[mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)。
- **扫码与设备登录**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **app realm 登录**：[App realm 登录计划](../plans/auth-app-realm-otp-plan.md)。
- **Auth 路线图**：[权限与认证（Auth）](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **本机命令与现状边界**：仓库内 `apps/mobile-app/README.md`（M2 描述已过时，以代码与本页为准）。
