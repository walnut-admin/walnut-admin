# 移动端（mobile-app）路线图

> **定位**：`apps/mobile-app` Capacitor Android 载体的路线图。目标形态是**一个载体一份客户端**：
> 只维护一份 `mobile-app` 客户端、一个安装包；管理员与普通用户由**账号**决定 realm，
> 不再按构建形态产出 `admin-mobile` / `app` 两种包。共享前置与 realm / clientType 口径见
> [路线图总览](./index.md)，设计与批次见 [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
>
> **状态**：进行中（2026-12-16 最终同步）。M1 登录地基与 M2 扫码确认**代码已落地、自动化通过**；真机 /
> 模拟器人工证据待补。**客户端单载体化已完成**（删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，
> 统一 `mobile-app`）；**安全存储已完成**（Android Keystore AES-256-GCM，fail-closed；真机
> Keystore 证据待补）。**K7a / K7b / K7c 已完成（K7c 自动化；真机 / Keystore 证据待补）**；服务端
> `admin-mobile` 已随 K7c **完全删除，无兼容层**，统一 `mobile-app` / `admin-native`。
> **2026-12-16 实现**：统一 OPAQUE（admin + app；共享 `@walnut/client` 原语 / 口令强度检查 / 能力门控
> 密码 tab）、标准 cap.js（`capSolver='cap-js'`、`X-Cap-Token` header、自托管 widget / WASM、单飞求解 /
> 40111/40116/40117 重试）与 app 会话 QR 确认已落地并本地提交（`0509ebb9` / `c6dc774f` / `d3f1b81e` 等，2026-12-17 收口共 26 commits，未 push）；
> 本轮**不做商店发布**，继续 debug APK 侧载 + 真机验收清单；**2026-12-17 收口**：app 账号互联 / app MFA /
> 资料扩展已实现并开放（不自动合并、keep-one 含 OAuth、策略驱动 MFA、资料值域校验；见 ADR 0048 / O-16），
> mobile allowlist 已放行 MFA / 身份 / 敏感校验双域自助端点；真机 / Keystore / OS 人工验收仍待执行（AU-22）。
>
> **一句话判断**：移动端已收敛为单载体并补齐安全存储、统一 OPAQUE 与标准 CAP；服务端 admin realm
> 已放开（管理员 OTP + MFA），admin-mobile 已删除；接下来是 debug APK 侧载真机验收（CAP / OPAQUE /
> Keystore / 扫码）与商店发布另触发；商店发布（M3）本轮不做。
>
> **2026-12-19 Round5 追记**：**mobile 没有设备 RSA**（RSA 只在 Web / Desktop），走 TLS + per-session `signKey` + CAP / Device；`SignGuard` 不回落另一通道（[四端覆盖矩阵](/content/shared/sign)）。**storage 审计 P0-1 已修**（`b0e5f9df`）：`SecureStore.get` 解密失败只抛 `E_DECRYPT_FAILED`、不再 `reset()` 清空全部；显式 `clear()`；JS 单条失败只清该 key 缓存；AVD instrumentation **7/7**。**auth 审计 P1-1~4 已修**（`d8f25937` / `a2118928`；`prepare` 复核会话对 mobile 生效）；**P1-5 已落地**（`5d16f00f`：`refreshMobileAuth` → `@walnut/request/refresh-policy`；classifier 用 request 词表 `refresh-expired`；不重试 rotate；transport 补空 RT 检查；auth-sdk 只留机制；`restore()` 留作机制无生产调用）；A7 跨实例只串行不去重、mobile 直清 store、refresh timeout 等 P2 未做。**RSA R1 已落地**（`2d0f8b16`）：mobile 已认证 AT 与匿名调 `/security/sign/initial`、`/security/sign/aes-key`、`/security/rsa/public-key` 均 **40122**；`/security/sign/miniapp/key` 通道不变；**R1b 候选** `/auth/keys`、`/shared/ali/sts`；R2–R4 保留。**仍保留**：旧 v0.2.8 APK 数据 → 新桥接完整升级 E2E **未做**（当前证据 = Kotlin instrumentation + JS 单测；不能拿 Round4 的旧 APK 兼容窗口当升级 E2E）；mobile kid 轮换 / 零化 / anti-rollback、真机未做。Round5 录屏含 mobile（25.80s，[视频页](../monorepo/four-end-video-demos.md)）；当前单测 mobile 39 / 390（HEAD `aea31caa`）。见 [Round5 四 SDK 独立审计](/content/shared/sign)。
>
> **2026-12-19 Round6 追记**：**「mobile 没有设备 RSA」已被 Round6 取代** —— mobile 接入设备 RSA + PoP（`challenge` → `initial`）+ `/aes-key` + 浏览器式 HMAC（旧 `signKey` 退役；`/sign/miniapp/key` 恒 40122；`X-Sign` 裸 64 hex + timestamp + nonce；UA 固定 `walnut-miniapp`、`x-device-id` 与 AT 绑定）。WebCrypto 优先 + 纯 JS fallback（动态 chunk）；AVD Android 15 WebView 实测 `https://localhost` / `http://localhost` 均 secureContext + subtle 可用，RSA keygen 90 ms、与 Node 向量一致；设备 RSA PKCS#8 用 Keystore AES 包裹槽（M1；API35+ 真 Keystore RSA 未做）；`exportKey` 统一客户端加密根（Keystore 独立槽）。**storage** 同源加固 + 旧 v0.2.8 APK → 新桥接 AVD 升级 E2E PASS（升级后需重验一次 TOTP；CAP 未覆盖；未在最终 HEAD 重打重跑）。**auth P2**：A7 跨实例、`restore()` 移除、`SessionEndReason`、refresh timeout、mobile 失败清态走 SDK 已落地。**error P2**：40118 锁定页、40119 `StepUpPort` 指引页（不采集验证码）、40100 `business`、notify 3s 去重。单测 **44 files / 447**。**未做**：真机 / 真实后端全链；字段加密 v1 请求 / 响应 transform 未接（仅 `/aes-key` 信封）；pure-js fallback 在 AVD 实际运行；真 Keystore RSA；mobile kid 轮换 / anti-rollback。详见 [Round6 实现摘要](/content/shared/sign)。
>
> **2026-12-20 Round7 追记（已落地）**：mobile 全部签名请求发 **Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；匿名 `anon:req` / 双因子；wire body SHA-256）；**一次性 step-up ticket**（step-up 页采集验证码 → `/security/sensitive/verify` → `X-Sign-Ticket` 重放一次）；**响应验签**（mobile 注入 `responseSign`，失败 `BusinessRequestError(code=40099, kind='response-signature')` 不清态 / 不重试；`responseSign: null` 可回滚）；**R2-B**：握手识别 `previousChallenge`（解不开 = 旧钥丢失 → 尝试自动 `reset` **最多一次** → 重新首次登记；仅 fresh-login 生效；无 UI 入口；reset 端点免签 / 不进通用 step-up（F2）），旧 `Sensitive` 授权不读；旧 `http/sign.ts` / `SIGN_CREDENTIALS` / `SignChannelUnavailableError` 已删。**真实 AVD**：最终 `b6c56772` **run-7 PASS**（v2 13/13、`X-Response-Sign` mfa verify 1、40113/40012/40112 自愈、冷启、signout；ticket 合并后无回归）；`8e887ca5` 全链 PASS、`4d2eee99` run-6 v2 13/13 + 响应签；R2-B reset 真实端 E2E 未跑（单测 + API 覆盖）。详见 [Round7 实现摘要](/content/shared/sign) 与 `e2e-mobile-miniapp.md`。
>
> **2026-12-20 Round12 追记（v3 已接，默认 `off`；工作区 WIP，未提交）**：**Round11 已补** R2-B reset 恢复页（`/sign-recovery`：reset → 40119 内联 MFA → 成功；无 MFA / 限流退出重登）+ 按 `sessionKey` 的自动 reset 闸门（上方 Round7 的「无 UI 入口」已被取代）。**Round12 已接已登录 Sign v3**：`src/crypto/session-key/`（WebCrypto P-256 + IDB 优先、Keystore 槽 / pure-js fallback）、`ensureRegistered(sid)`、refresh 同 sid 不换 key、登出 best-effort revoke、40125–40129 自愈、响应签 v2 上下文，消费 `@walnut/session-key-sdk`。读数：55 files / 531 tests；types / lint / build / oxfmt 通过；**无 v3 AVD / 真机 E2E**。**Round12 真机基线（v3 前、HEAD `8fb49160`）**：真 AVD + 真 APK 6/6（登录 → 资料 → 设备签名密钥入口 → reset → challenge/initial/aes-key → done → 资料页 200；fresh-login 直接放行，未走 old-key 内联 MFA）；**未验**：v3 后 AVD / 真机、WebCrypto + IDB / Keystore 真持久化、old-key 自动 reset → 内联 MFA、Maestro、真机 Keystore / 指纹 / 原生桥；review 7 项中 5 项已修（V3R-01 服务端 / 03 / 04 / 05 / 07），V3R-02 请求层 / admin、V3R-06、V3R-01 客户端 helper 在途（task-110）；`SIGN_V3_MODE` 未切 `required`。详见 [Round12 验证快照](../monorepo/round12-v3-preauth-validation.md) 与 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。
>
> **2026-12-19 Round2 追记**：Android 模拟器 + stock debug APK（直连隔离后端 3314）真实复测修复并闭环：
> F1 CORS 预检缺 `X-Sign-Mode` / `X-Sign-Key-Id`（契约 `RequestHeaders` 补两常量、CORS allowHeader 自动派生；
> 重建 contract + server dist 后通过）；F2 冷设备首登风险锁 unlock 失败 40667（murlock 全局 `autoExtend` /
> `ignoreUnlockFail` + 设备风险锁 TTL 5s）；F3 / F3-R `mfa/status` 失败被吞与 `trusted=false` step-up 会话被路由
> 守卫弹回（checking / ready / failed 状态机 + 按 `sid` / AT `exp` 的本地 step-up 标记，标记只是 UX fail-closed
> 辅助、服务端 `AUTH:MFA:VERIFIED` 缓存与 MFA Guard 仍是权威）；F4 debug logcat 泄露（`loggingBehavior:'none'`）。
> 最终 APK 冷设备全链路（登录 → MFA → 首页 → profile GET/PUT → refresh → 冷启动恢复 → signout）通过，raw logcat
> 0 敏感命中（`mobile-defects-round2.md`、`cors-sign-headers-round2.md` §8.4）。签名原语已改消费 `@walnut/sign-sdk`
> （Round2 试点）。仍为 debug APK 侧载 / 模拟器 + CDP 驱动；真机 Keystore / 真机矩阵 / 商店发布未做。
>
> **2026-12-19 Round3 追记**：**新 APK 冷设备全链路 PASS + legacy 兼容 PASS + v1 三头**。新 APK（`10,389,989 B`，
> sha256 `A38D45A6…`）冷设备链路 login=mfa → MFA=home → profile GET/PUT → refresh 200 → 冷启动 restore → signout 全过；
> 真机 CDP 抓包 4/4 签名请求为 `X-Sign: v1.<32hex kid>.<64hex hmac>`（100 字符），**无 `X-Sign-Mode` / `X-Sign-Key-Id`**；
> 服务端 native verified=4、非 verified=0、40112/40113=0；旧 APK（旧五头）对最终 server 同一全链路通过（`--allow-legacy` 4/4，
> strict 4/4 按预期拒绝），证明兼容窗口有效；F4 logcat 敏感 10 项全 0；monitor 不调（40099 N/A）；signout 恰 1 次 20000、
> 40102=0；`mobile-app-sign.api-spec` 10/10 + 静态协议检查 38/38。仍为 AVD 模拟器 + stock debug APK，真机 Keystore /
> 真机矩阵 / 商店发布未做；**未接入 `@walnut/request`**（仍走 fetch 请求链）；认证 SDK 原型暂停（未落地）。
> 证据：`e2e-round3-mobile.md`、`sign-headers.md`、`final-round3-summary.md`。
>
> **2026-12-19 Round4 追记**：① **`@walnut/request` 已接**（`./fetch` 适配器，默认启用、无 legacy 开关；`fetch-client.ts` 只留传输 / ports / 组合根；见 `request-mobile-integration.md`）；② **`@walnut/auth-sdk` 已接**（`session/auth-client.ts` + `http/business/session.ts` 桥；`retryRotateRace:false`；RT 只走 body；`restore()` / 显式 `clearAuthSession()` 保留旧矩阵；33 files / 287 tests，含 14 条 adapter 测试）；③ **指纹 App 锁（L1）已实现并真实 AVD 验证**（`a030fd4d`；`androidx.biometric` + AndroidKeyStore auth-per-use AES 解封 32B 本机解锁令牌；AT/RT/sessionKey/signKey 仍留 `WalnutSecureStorage`，**不是服务端认证因子**；mobile 单测 36 files / 361 tests；冷启动锁屏 / `home` 不 mount / 取消 / 后台 30s grace / 关闭后直进首页走通）；④ **真实相册 QR 登录闭环 PASS**（Android 15 原生 Photo Picker + Capacitor Camera `chooseFromGallery` + jsQR → 确认 → Web exchange → TOTP → `/home`；见 `qr-album-e2e.md`）；⑤ **未做**：一号码（运营商）一键登录**未做、需外部**（阿里云 PNVS / 真实 SIM / 正式签名，AVD 不可测；调研见 [移动端一号码与指纹调研](../industry-research/mobile-number-auth-and-biometric-research-2026-12-19.md)）；⑥ **storage-sdk native adapter 已接**（`1d90e755`：Android Keystore 保根、AAD 升级为 storage-sdk 记录 v2 规范 `buildRecordAad`、旧 AAD=key 名记录可读并迁移；不重写加密、不改 alias / `v1:` 密文格式；mobile 34 files / 295 tests、Kotlin 编译通过；合并时未重打 APK，**最终 HEAD 已重打并验证**）；⑦ **Round4 最终 HEAD 重打 APK + AVD 冷设备全链路 PASS**（HEAD `5dba86a7`，未改业务源码；APK `E2795110…` **13,544,716 B**、单测 38 / 383；冷设备 OPAQUE+CAP → TOTP → `/home` → profile GET/PUT → storage v2/AAD **14/14** + 无明文 → refresh 1×200 → force-stop restore → signout 1×200；v1 三头 4/4、native verified=4；无 40112/40113/40102/40099；**旧 APK 兼容 PASS**（旧五头 4/4，strict 4/4 按预期拒绝）；F4 logcat 全 0；biometric 默认关闭）；⑧ **未做**：真机 / 商店发布 / 真机 Keystore 矩阵 / 真实指纹启用（合并后未重测）；一号码（需外部）；负向 API 矩阵实机、新 APK 对旧 server、旧 v1 AAD 迁移实机路径；桌面跨端由替代自动化 17/17（CUA 未获授权，非 CUA 验证）；mobile kid 轮换未做。

## 0. 定位与边界

- **一个载体一份客户端**：目标只维护一份 `@walnut/mobile-app` 客户端、一份 UI / 路由 / 安装包；
  不拆「管理员 App」「用户 App」两个独立客户端，也不做双包长期方案。
- **realm 由账号决定**：登录页不提供 realm 选择器；管理员账号走 OTP + MFA 后获得 admin realm 会话，
  app 账号走 OTP / 统一 OPAQUE 获得 app realm 会话。clientType 始终是 `mobile-app`，只描述载体与传输能力。
- **客户端单载体已落地**：已删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，
  clientType 固定 `mobile-app`；登录 / 刷新只校验 clientType，realm 从 AT 读。服务端
  `admin-mobile` 已随 K7c 完全移除（无兼容层），现役就绪。
- **admin realm 已放开（K7c）**：`miniapp` / `mobile-app` 的 `allowedRealms` 同时包含
  `admin` / `app`；管理员账号 OTP 后完成 MFA 即得到 admin 会话，app 账号仍进 app realm。
- **clientType 是载体传输形态**：客户端不能用运行期开关改 clientType，也不能把 `app` 请求发进
  admin 端点；服务端按 AT 里的 `ct` 与实际策略判定。K7c 后不存在 `admin-mobile` 请求头。
- **Android only**：原生工程在 `infra/native/android`，不是 workspace 包；iOS 暂不做。

## 1. 现状基线（代码证据）

| 能力              | 现状                                                                                                                                                                                                                                                                                                                                                                                                                             | 主要证据                                                                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 壳与构建          | Vue 3 + Vite web 内核 + Capacitor Android；已删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，只产出 `mobile-app`；HTTP 客户端按会话 realm 拒绝跨域端点与绝对 URL                                                                                                                                                                                                                                                          | `apps/mobile-app/src/http/clientType.ts`、`apps/mobile-app/src/http/fetch-client.ts`                                                                                                                                                      |
| 设备与登录        | 匿名设备登记（`d1_...` 本地复用）；统一 `mobile-app` 登录：OTP + 统一 OPAQUE 后按 AT payload 的 `mfaSetup` / `mfaVerified` / `mfaSetupRequired` 与 `(realm, clientType)` 策略分流 MFA（已绑定未验证 → MFA 页；策略要求未绑定 → 提示去 Web 账号中心；否则首页），不按 realm 硬编码（能力门控密码 tab / 自动识别标识）；服务端 K7c 已放开 admin realm，旧 `admin-mobile` 已删除；body RT；401 分流（刷新 / 重签 / 清态）；启动恢复 | `apps/mobile-app/src/api`、`apps/mobile-app/src/api/opaque.ts`、`apps/mobile-app/src/api/capabilities.ts`、`apps/mobile-app/src/views/login/login-flow.ts`                                                                                |
| 签名通道          | 业务请求走设备 RSA 握手 + browser-style 双因子签名（2026-12-19 起签名原语消费 `@walnut/sign-sdk`）；旧 per-session signKey / `http/sign.ts` 兼容入口已在 Round7 删除；客户端固定 `mobile-app` 通道，服务端把 `mobile-app` 与 `miniapp` 并入同一 native 通道（admin / app 会话共用），admin-mobile 独立通道已随 K7c 删除                                                                                                          | `apps/mobile-app/src/crypto/sign-engine.ts`、`apps/server/libs/guards/src/guards/sign.guard.ts`、`packages/platform-any/sdk/sign`                                                                                                         |
| 扫码确认（M2）    | `/scan` 路由按同域确认矩阵进入（admin 会话确认 admin 票 / app 会话确认 app 票；跨域 `40054`）；相机 / 相册经 `@capacitor/camera` 取图，QR 解码为纯 JS；确认页只展示服务端白名单字段，默认焦点「拒绝」，确认端不持有 Web AT / RT；router / clientType 已放开 QR 路由（`d3f1b81e`）                                                                                                                                                | `apps/mobile-app/src/views/scan/index.vue`、`apps/mobile-app/src/qr/camera-scanner.ts`、`apps/mobile-app/src/api/qr.ts`、`apps/mobile-app/src/http/clientType.ts`                                                                         |
| 密码登录（旧 B4） | 旧 `/auth/app/password/*` 与客户端占位已移除（P2 硬切）；当前密码 tab 走统一 OPAQUE，由 `GET /auth/capabilities` 的 `channels.opaque` / `carrier.opaqueClient` 门控；仅 `opaque-v1` 可按 OPAQUE 读取，缺失 / 旧 `app-password-v1` / 未知格式行 `resetRequired` 并经 OTP 重置（旧格式识别分支删除、历史迁移 / 审计保留）                                                                                                          | `apps/mobile-app/src/views/login/index.vue`、`apps/mobile-app/src/api/opaque.ts`、[ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)                                                                         |
| OPAQUE            | **已实现**：mobile-app 使用统一 OPAQUE（admin + 普通用户）；登录标识支持 userName / 已验证邮箱 / 手机号，realm 由账号决定；共享 `@walnut/client` 原语；口令强度 k-anonymity 检查（弱 / 泄露拒绝，检查器故障 fail-open）                                                                                                                                                                                                          | `apps/mobile-app/src/api/opaque.ts`、`apps/mobile-app/src/views/login/login-flow.ts`、[realm 能力矩阵统一计划](../plans/auth-realm-capability-unification-plan.md)                                                                        |
| CAP               | **已实现**：标准 cap.js（`capSolver='cap-js'`）；自托管 cap.js widget / WASM 资产，token 只存内存（`X-Cap-Token` header），单飞求解与 40111/40116/40117 重试；native CAP 等价例外已删除                                                                                                                                                                                                                                          | `apps/mobile-app/src/http/cap.ts`、`apps/mobile-app/src/http/fetch-client.ts`、[ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)                                                                              |
| 自助面            | **已实现**：app 用户默认进入个人中心自助面（账号信息含 age、身份绑定 / OAuth 列表 / MFA 卡片、口令设置 / 修改、会话 / 下线、退出、偏好；设备管理 / 锁屏仍隐藏），页面复用 realm 隔离的角色 / 菜单；**账号互联 / app MFA / 资料扩展已实现（2026-12-17，ADR 0048）**；移动端登录按 AT `mfaSetup` / `mfaVerified` / `mfaSetupRequired` 分流（已绑定未验证 → MFA；策略要求未绑定 → 提示去 Web 账号中心，移动端无首绑 UI）            | `apps/admin/src/views/app/self-service/index.vue`（admin-web 承载）、`apps/mobile-app/src/views/login/login-flow.ts`、`apps/mobile-app/src/http/clientType.ts`、[ADR 0048](../adr/0048-totp-recovery-replay-and-app-realm-linking-mfa.md) |
| 会话存储          | AT / RT / sessionKey / signKey 进入自研 Capacitor 安全存储（Android Keystore AES-256-GCM，fail-closed）；deviceId / fingerprint 留普通存储；真机 Keystore 验证待补                                                                                                                                                                                                                                                               | `apps/mobile-app/src/session/secure-storage.ts`、`infra/native/android/app/src/main/java/com/walnut/mobile/`                                                                                                                              |
| 发布              | tag 触发的 Android job 产出 `WalnutMobile-<version>-debug.apk` 并挂 GitHub Release；debug keystore 自签，不能上应用商店；**2026-12-16 所有者决策：本轮不做商店发布，继续 debug APK 侧载 + [真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)**                                                                                                                                                              | `.github/workflows/release.yml`、`apps/mobile-app/README.md`                                                                                                                                                                              |
| 测试              | 纯逻辑单测、本地 `node:http` 真实 fetch 全链、单载体构建断言、安全存储测试、Maestro flow（模拟器 + 已安装 APK）；真机扫码 / Keystore / 桌面深链等人工证据按验收清单执行；`admin-mobile` 字面值只保留在「不再是合法 clientType」的负向断言里                                                                                                                                                                                      | `apps/mobile-app/test`、[真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)                                                                                                                                           |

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
    OTP + MFA（TOTP / 备用码）→ admin realm；app 账号 OTP / 统一 OPAQUE → app realm（旧 app 密码已移除）。
  - **K7c 移除 admin-mobile（已完成）**：客户端已删除 admin-mobile 目标；服务端删除 admin-mobile 的
    API 分支、MFA / QR 判断、签名通道与策略行；**不做兼容层、不做老会话兼容**。
  - **K7c 扫码（已完成）**：`/scan` 按中立票 / 同域矩阵工作（admin 会话确认 admin 票、app 会话确认
    app 票，跨域 `40054`）；服务端允许集已放开，确认端仍不持有 Web AT / RT；app 账号不能确认 admin realm 票。
  - **安全存储（已完成）**：AT / RT / signKey 已进 Android Keystore 安全存储（AES-256-GCM，
    fail-closed），不再以明文落盘；真机解密 / 重启恢复证据待补。
  - **签名 / 设备**：保持 native per-session signKey、设备登记与 401 分流；统一到
    `mobile-app` 通道，不再有 admin-mobile 独立通道。
  - **OPAQUE**：统一 OPAQUE 已在 P2 落地（共享 `@walnut/client` 原语、能力门控密码 tab）；原生 WebView WASM 真机验收仍待补。
  - 真机矩阵与扫码人工验收补齐。
- **依赖**：K7a / K7b / K7c 已完成（K7c 自动化）；客户端单载体化、安全存储与
  小程序 MFA / 扫码客户端 UI 已完成；统一 OPAQUE / 标准 CAP 已实现（R2.5）。
- **验收**：只产出一个客户端包（Android 侧即单 APK）；同一账号在 admin / app 身份下登录后 realm 正确；
  管理员未完成 MFA 进不了业务端点；跨 realm 端点仍被服务端拒绝；安全存储重启后可恢复且无明文 token；
  统一 OPAQUE 密码 tab 按能力门控可用（旧 app 密码已移除）；扫码确认按同域矩阵开放；
  admin-mobile 运行时引用清零；真机证据齐全。
- **状态**：已完成（K7c 服务端自动化完成；真机 / Keystore / 扫码人工证据待补）。客户端单载体化与安全存储已完成；服务端 K7c 已放开
  admin realm、删除 admin-mobile。

### R3 · 发布与规模化（登记；本轮不做商店发布）

- **目标**：从「可侧载的内部包」推进到可分发、可运维的移动端。
- **范围（候选）**：正式签名与商店审核、真机 / 系统版本矩阵、隐私声明（相机 / 相册）、
  崩溃与性能监控、灰度与回滚安装包；iOS 由触发条件决定。
- **依赖**：R2 单客户端与安全存储、商店资质、隐私合规复核。
- **验收**：签名包可安装、可升级、可回滚；矩阵覆盖目标系统与屏幕；隐私声明与权限一致。
- **状态**：登记。**2026-12-16 所有者决策**：本轮不做商店发布；继续 debug APK 侧载并按
  [真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md) 补齐真机矩阵 / Keystore /
  扫码 / 跨 realm / CAP / 桌面深链证据。

### R2.5 · 2026-12-16 已实现（ADR 0043 / 0044）

- **统一 OPAQUE**：mobile-app 接入共享 OPAQUE 客户端（admin + 普通账号；邮箱 / 手机号 / userName
  标识解析；首设 / 改密 / OTP 重置；旧 app Argon2id 硬切为 40103 + OTP 重置；密码 tab 能力门控） —
  已实现（`0509ebb9` / `e08a1a6a` / `37e70764` / `fe9e4d63`）。
- **标准 CAP**：mobile-app 接入标准 cap.js，token 使用 `X-Cap-Token` header（内存），单飞求解与
  40111 / 40116 / 40117 重试；删除 mobile-app native CAP 例外 — 已实现（`c6dc774f` / `179359`）。
- **跨 realm / 扫码**：mobile-app app 会话可确认 app 域票（中性票 + 同域确认，跨域 `40054`） —
  已实现（`d3f1b81e`）。
- **观察与回滚**：mobile-app 与 miniapp 分别监控 / 回滚；30 天观察期、阈值与周报见
  [Runbook](../backend/permissions/runbook.md) 与 [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)；
  `walnut_auth_mfa_verify_total` 已上线；2026-12-17 已补活跃会话聚合 / 观察 CLI / `deploy/monitoring/` 基线，
  生产看板实际接线与 30 天墙钟观察仍属外部发布门禁（O-21）。
- **状态**：代码 / 自动化已实现并本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）；真机验收清单已建、待执行。

## 3. 暂缓与触发条件

| 项                            | 处置                                     | 触发条件 / 说明                                                                                                                                                   |
| ----------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K7 账号定 realm               | 已完成（K7a / K7b / K7c；K7c 自动化）    | admin realm 已放开（管理员 OTP + MFA）；真机证据待补                                                                                                              |
| `admin-mobile` 移除           | 已完成（K7c）                            | **完全删除，无兼容层 / 老会话兼容**；统一 `mobile-app`；审计历史值保留不再签发；所有者确认内部无旧 APK 依赖（2026-12-16 关闭）                                    |
| 端侧安全存储                  | 已完成（客户端；真机 Keystore 证据待补） | 自研 Capacitor 插件 + Android Keystore AES-256-GCM，fail-closed；真机证据待补                                                                                     |
| 统一 OPAQUE（admin + app）    | 已实现（ADR 0043 · P2，本地分支未 push） | 共享 OPAQUE 客户端、标识解析、仅 `opaque-v1` 可读（旧 app Argon2id / 缺失 / 未知格式硬切 + OTP 重置）、口令强度 k-anonymity 检查；密码 tab 能力门控；真机验收待补 |
| 标准 CAP（mobile-app）        | 已实现（ADR 0044，本地分支未 push）      | 标准 cap.js + `X-Cap-Token` + 单飞求解 / 40111/40116/40117 重试；native 等价例外已删除；真机 WASM / CAP 验收待补                                                  |
| 账号互联 / app MFA / 资料扩展 | 已实现（2026-12-17，ADR 0048 / O-16）    | 原暂停已取消：app realm 身份绑定 / OAuth 列表解绑、策略驱动 MFA、age / 昵称 / 简介 / 头像值域校验与 UI 已落地；真机验收仍按 AU-22                                 |
| app realm 默认自助面          | 已实现（ADR 0043 / 0048）                | 个人中心自助：账号信息（含 age）/ 身份绑定 / OAuth / MFA / 口令 / 会话 / 退出 / 偏好；设备管理 / 锁屏先隐藏；admin-web 双域承载 `AppSelfService`                  |
| iOS 工程 / 商店               | 暂缓                                     | Apple 开发者账号、macOS 构建资源与商店资质到位                                                                                                                    |
| 正式签名 / 上架               | 暂缓（R3）；本轮明确不做商店发布         | 2026-12-16 所有者决策：继续 debug APK 侧载 + 真机验收清单                                                                                                         |
| app realm 业务面              | 登记                                     | 产品明确 C 端功能与合规要求；当前只做登录地基与默认自助面                                                                                                         |
| 两个长期并行的客户端包        | 不做                                     | 与「一个载体一份客户端」冲突；已收敛为单一 `mobile-app`                                                                                                           |
| 登录页选择 realm / 运行期切换 | 不做                                     | realm 由账号决定；客户端不得按本地开关或构建目标改 realm / clientType                                                                                             |

## 4. 未决决策

1. **K7c 后 40137 的语义（已裁决）**：管理员账号在 miniapp / mobile-app 不再触发 40137（经 MFA 放行）；
   40137 只保留给「账号 realm 与通道允许域不匹配」的跨域拒绝。审计标签仍分列 realm / clientType。
2. **admin-mobile 的旧数据处置（已关闭，2026-12-16）**：旧 RT 行已由 179356 直接删除，策略行与 CHECK
   已收窄；审计历史值保留、不再签发；所有者确认内部环境无旧 APK 依赖。
3. **密码 KDF（被 ADR 0043 取代并已硬切，2026-12-16）**：原 Argon2id（B4）与旧 app 密码接口 /
   依赖已移除；统一 OPAQUE、仅 `opaque-v1` 可读（旧 / 缺失 / 未知格式行经 OTP 重置）；旧行宽限期清理
   为运营动作（尚未执行）。
4. **安全存储后端（客户端已裁决）**：自研 Capacitor app-local 插件 + Android Keystore
   AES-256-GCM，fail-closed；真机 Keystore / 重启恢复证据按
   [真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md) 执行。
5. **分发方式（已决，2026-12-16）**：本轮不做商店发布，继续 debug APK 侧载；正式签名 / 商店 / 企业分发
   另触发（R3）。
6. **真机验收责任人（待所有者确认）**：M2 扫码、Keystore 重启、跨 realm / CAP / 桌面深链的机型矩阵与执行人
   见 [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md) §5；关联 AU-22。
7. **管理员 OPAQUE 的时点（已实现，2026-12-16）**：纳入统一 OPAQUE（ADR 0043）；mobile-app 与 admin-web /
   admin-desktop 均走 OPAQUE，旧 app Argon2id 已硬切；自动化 / 定向规格通过，真机验收待补。
8. **记住我（已决，2026-12-16，O-10）**：保留既有加密保存口令行为，所有用户一致（admin realm 与后续在
   admin-web / admin-desktop 登录的 app realm 普通用户），所有者明确接受残余风险（同源 XSS / 本地解锁用户等）；
   小程序仍只记用户名、不保存密码；不改为仅记用户名，也不作为本轮验收阻塞。
9. **观察与回滚**：admin native 登录 30 天观察；mobile-app 与 miniapp 独立监控 / 回滚，阈值 / owner /
   周报见 [Runbook](../backend/permissions/runbook.md)；`walnut_auth_mfa_verify_total` 已新增并接线，
   30 天观察与外部看板 / 告警接线仍待执行。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **K7 设计**：[账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
- **实施计划**：[mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)。
- **扫码与设备登录**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **app realm 登录**：[App realm 登录计划](../plans/auth-app-realm-otp-plan.md)。
- **Auth 路线图**：[权限与认证（Auth）](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **2026-12-16 决策**：[ADR 0043 realm 能力矩阵与统一 OPAQUE](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md) ｜
  [ADR 0044 原生 CAP 与小程序 WX 门禁](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md) ｜
  [realm 能力矩阵统一计划](../plans/auth-realm-capability-unification-plan.md)。
- **验收清单**：[移动端真机 / 现实环境验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)。
- **本机命令与现状边界**：仓库内 `apps/mobile-app/README.md`（已同步单载体与安全存储现状）。
- **客户端共享 SDK**：[四端客户端 JSSDK 路线图](./client-sdk.md) ｜
  [日志与可观测 SDK 路线图](./logging-sdk.md) ｜ [Round5 四 SDK 独立审计](/content/shared/sign) ｜ [Round6 实现摘要](/content/shared/sign) ｜
  [四端签名与加密覆盖矩阵](/content/shared/sign)。mobile-app 是认证 SDK 的三端消费者之一；日志适配在 L4，
  原生崩溃 / 日志桥为登记项。
