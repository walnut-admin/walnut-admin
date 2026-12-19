# 移动端专项调研：本机号码一键登录与生物识别指纹解锁（2026-12-19）

> **性质**：只读调研（2026-12-19），回答「Android 侧一号码一键登录与指纹解锁各能做到什么、前置是什么」。
> **来源**：完整报告（gitignored）`verification-artifacts/2026-12-19-round3/reports/mobile-special-research.md` 与 `mobile-biometric-implementation.md`。
> **落地事实**：**指纹 App 锁（L1）已实现并在 AVD 真实走通**（`a030fd4d`）；**一号码一键登录未做**——缺阿里云 PNVS 开通 / 方案密钥 / 正式签名 / 真实 SIM，模拟器也不可测。本页不把「已调研」写成「已接」。
> **口径提醒**：本仓 `fingerprint` 字段（`x-fingerprint` / `WALNUT_MOBILE_APP_FINGERPRINT`）是 **32 hex 设备伪匿名标识**，不是生物识别；「一键登录」在本仓既有文档多指桌面 device intent（`/auth/device/*`），不是运营商号码认证。

## 0. 直接回答

### 0.1 本机号码一键登录

**没有任何 Android 权限 / Manifest 配置 / 系统 API 能让 App 直接读到本机号码并完成登录。** 真实形态是运营商号码认证：

1. **Android 端**集成阿里云 PNVS 一键登录 SDK（从控制台下载的 AAR：`auth*` 主包 + `logger*` + `main*`；`minSdk >= 21` / `compileSdk >= 30`，本工程 26 / 37 满足）；Manifest 声明 SDK Activity、合并网络 / Wi-Fi 权限、ProGuard 规则；
2. 在阿里云控制台用**应用包名 `com.walnut.mobile` + 包签名**创建「号码认证方案」，拿到**方案 Code / 认证方案密钥**（`setAuthSDKInfo(secret)`；**不是 AccessKey**）；
3. 在**用户同意隐私政策之后**初始化 SDK，调 `getLoginToken(activity, timeout)` 拉起运营商授权页（用户确认脱敏号码与协议）；成功后回调拿到**取号 Token**；
4. **服务端**拿 Token 调阿里云 `GetMobile`（`AccessToken`，一次性、短 TTL）换 11 位手机号，再走本仓「手机号登录身份 → 账号 → 会话」链路。

它与「本机号码自动填充」不同（后者只填提示、不认证）；与「本机号码自动读取」也不同。安全上等价于「当前这张实名 SIM 卡 + 移动数据网络 + 运营商网关校验」，**不是读取本机号**；**模拟器不支持**（阿里云 FAQ 明确依赖移动数据），需要真机 + 真实 SIM + 移动数据。

### 0.2 生物识别指纹

**Android 不会把指纹图像 / 模板交给 App，没有「读取指纹」的权限或 API。** 能做的是：

- UI / 验证入口：`androidx.biometric` 的 `BiometricPrompt` + `BiometricManager`（`BIOMETRIC_STRONG`）；宿主需 `FragmentActivity`（本工程 `MainActivity` 满足）；
- 密码学绑定：AndroidKeyStore 生成 **AES-256-GCM** 密钥，`setUserAuthenticationRequired(true)` + `setInvalidatedByBiometricEnrollment(true)`（API 30+ 用 `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)`；旧版 `-1`），`BiometricPrompt.CryptoObject(cipher)` 认证成功后在回调里 `doFinal`，解封一个 **32 字节随机本机解锁令牌**；
- 指纹模板只留 TEE / SE；能落 App 的是 **本机 Keystore 密钥 / 随机解锁令牌**，不是指纹。服务端不存指纹模板，也不能把「本机指纹验证成功」当作服务端可验证凭据。

## 1. 本仓现状（调研时）

| 面           | 一号码一键登录                                                                                                                                                                                                          | 指纹解锁                                                                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已有         | 服务端已有 `@alicloud/dypnsapi20170525@3.0.0`（其 Client 已含 `getMobile` / `verifyMobile` / `getPhoneWithToken`，当前只用了短信 `sendSmsVerifyCode` / `checkSmsVerifyCode`）；本仓手机号登录身份 / 账号 / 会话链路可用 | 无 `androidx.biometric` 依赖 / 权限 / 插件 / UI；现有 Keystore 明确**不做**用户认证绑定（`SecureStore.kt`，`walnut_secure_store_v1`，AAD=key 名） |
| 缺           | **无** Android SDK、无认证方案 / 签名、无 `number-auth` 登录通道 / 接口、无隐私同意页；release 为 unsigned、无 `signingConfigs`；无 PNVS 开通                                                                           | 无 androidx.biometric 依赖与插件；AVD `config.ini` 缺 `hw.fingerprint`（调研时未启动验证）；无真机 OEM 证据                                       |
| 外部前提     | 阿里云账号 + 实名 + **开通 PNVS** + RAM/AK（`dypns:GetMobile`）+ 认证方案（含包签名）+ 方案密钥 + 移动端 AAR + 真实 SIM + 移动数据 + 正式签名 + 隐私政策 / 授权页审核                                                   | 有指纹硬件 + 已录指纹 + 安全锁屏；Android 8.0+（建议 API 28+）；不需要云服务费用                                                                  |
| 模拟器可测性 | **不可测真实链路**（阿里云官方 FAQ 不支持模拟器；AVD `hw.gsmModem=yes` 只是模拟基带）；只能测 capability 隐藏 / 插件不支持 / 降级 OTP / 服务端 mock                                                                     | **可做 PoC**（官方模拟器 `finger touch`，API 23+ / SDK Tools 24.3+）；失败 / 锁屏 / 换指纹也需启动验证                                            |
| 费用         | 按量约 ¥0.05 / 次起（月 ≤10 万次），无免费测试包；仅 `GetMobile` 成功返回号码计费；另有套餐包                                                                                                                           | 无直接云费用；真机 / 测试机成本                                                                                                                   |

## 2. 推荐落地方案

### 2.1 一号码一键登录（未做；先服务端 mock + 插件 + 能力开关）

- **推荐**：阿里云 PNVS「一键登录」Android SDK + app-local Capacitor 插件 + 服务端 `GetMobile` 换号 + 新登录通道 `number-auth`（复用手机号身份 / 登录签发 / 策略）；v1 建议只 app realm + 已有手机号身份登录。
- **不用**：纯自动填充（不是认证）；把 `carrier` 当新能力名（本仓 `carrier` 已指**端载体** clientType）；不把号码认证伪装成 Passkey / WebAuthn。
- **分步**：① 无外部依赖可先做：服务端 mock + 端内插件接口 + capability 开关 + 降级 OTP；② 等资质 / 真机 / 签名到位再做真实取号链路与审计 / 策略 / 风控登记；③ 隐私政策 / 同意页 / 运营商协议与授权文案需法务审核。
- **未做清单**：PNVS 开通 / 方案 / 密钥、Android AAR、Capacitor 插件、`number-auth` 路由与审计、正式签名、真实 SIM 验证、资质与隐私合规。**需外部**。

### 2.2 指纹解锁（L1 本机应用锁，已实现）

- **定位**：**L1 本机 UX 门禁**，不是服务端认证因子；服务端 / 数据库 / 契约零改动。
- **实现**：`androidx.biometric:biometric:1.4.0` + app-local `WalnutBiometric` 插件（`BiometricPrompt(CryptoObject)` + auth-per-use AES-256-GCM key，alias `walnut_biometric_v1`，独立于 `walnut_secure_store_v1`）；解封 32B 随机本机解锁令牌（不返回 JS）；JS `app-lock` 状态机（cold boot 必锁、30s grace、取消不循环、lockout blocked、fatal 清态回登录、显式登出清 vault）；设置页开关 + 锁屏 + 登录页 notice + `App.vue` 顶层 gate（解锁前 `/home` 不 mount）。
- **保留**：AT / RT / sessionKey / signKey 原样留在 `WalnutSecureStorage`（非 auth-bound）；换指纹 / 清锁屏只会让本机应用锁失效，不会破坏登录态刷新 / 轮换协议；不要绑定 RT（后台刷新会失效），也不重写现有 Keystore 为 JS 加密。
- **AVD 实测**：真实 OPAQUE + TOTP 登录 → 开启指纹锁 → 系统 BiometricPrompt → `adb emu finger touch 1` → 解锁；冷启动仅锁屏 / `home` 不 mount；取消留锁屏；后台 2s 免验、33s 重锁 + prompt；关闭后冷启动直接进首页。最终 APK 约 9.6 MB。
- **未验证 / 风险**：真机 / OEM 未验证；`INVALIDATED`（换指纹）在 AVD 未取得干净证据；lockout / 错误指纹 / 系统「使用其他方式登录」未在设备上跑（单测覆盖）；未开 StrongBox / `setUnlockedDeviceRequired`；未做服务端 step-up 绑定（可选 P1：设备绑定签名密钥）。

### 2.3 指纹 API 选型与兼容性（调研读数）

- **库**：`androidx.biometric:biometric` **1.4.0**（AAR `minSdk=24`，本工程 26 满足；AAR 自带 `USE_BIOMETRIC` / `USE_FINGERPRINT` 合并权限）；不用 `biometric-ktx` / `biometric-compose`（alpha）或未审计的第三方 Capacitor 插件；自研 app-local `WalnutBiometric` 插件。
- **宿主**：`BiometricPrompt` 要 `FragmentActivity`；`MainActivity extends BridgeActivity → AppCompatActivity → FragmentActivity`，满足。`MainActivity` 的 `configChanges` 已含旋转相关；仍需在 `handleOnDestroy` 清理 prompt。
- **Authenticator**：只用 **`BIOMETRIC_STRONG`（Class 3）**；不用 `BIOMETRIC_WEAK` 解密钥；v1 **不把 `DEVICE_CREDENTIAL` 放进 Auth-bound 密钥路径**（`CryptoObject` + `DEVICE_CREDENTIAL` 仅 API 30+，且 key 的 `AUTH_BIOMETRIC_STRONG` 不能由设备凭据授权；设备 PIN 回退走「使用其他方式登录 → 完整 OTP / 密码」）。
- **门槛**：建议 `Build.VERSION.SDK_INT >= 28` 才显示「指纹解锁」开关（AndroidX 虽到 23，但 `BIOMETRIC_STRONG` / Crypto 组合旧机与 OEM 行为需另验）；`minSdk` 保持 26 不影响其他功能。
- **PromptInfo**：`setAllowedAuthenticators(BIOMETRIC_STRONG)` + `setNegativeButtonText("使用其他方式登录")` + `setConfirmationRequired(false)`；不能与 `DEVICE_CREDENTIAL` 同时 `setNegativeButtonText`。`setConfirmationRequired(false)` 只是 hint，不用于安全判断。
- **`BiometricManager.canAuthenticate`**：先查再弹；`NO_HARDWARE` / `HW_UNAVAILABLE` / `NONE_ENROLLED` / `SECURITY_UPDATE_REQUIRED` / `UNSUPPORTED` / `STATUS_UNKNOWN` 映射到 App `supported / enrolled / reason`，不弹 prompt；`NONE_ENROLLED` 用 `ACTION_BIOMETRIC_ENROLL`（API 30+）或安全设置引导；同时检查 `KeyguardManager.isDeviceSecure()`。
- **回调**：`onAuthenticationSucceeded` 才解封并置「已解锁」；`onAuthenticationFailed` 不回调 JS（系统允许重试，不覆盖系统提示）；`onAuthenticationError` 必须处理取消 / negative / lockout / 无硬件 / 安全更新等；只 resolve 一次；`Cipher.init` 阶段的 `KeyPermanentlyInvalidatedException` / `KeyStoreException` / `UserNotAuthenticatedException` 映射为 `invalidated` / `unavailable`，不抛给 JS 白屏。
- **强绑**：auth-per-use AES-256-GCM key（`setUserAuthenticationRequired(true)`、`setInvalidatedByBiometricEnrollment(true)`、API 30+ `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)`、旧 API `-1`）；AAD `walnut_biometric_v1`；32B token 只在原生内存、`finally` 清零、不返回 JS；verifier = SHA-256(token)。
- **备份 / 迁移**：`allowBackup=false` + `dataExtractionRules` 排除 sharedpref；Keystore key 不随备份迁移，新设备无 blob 只能重新登录。

### 2.4 失败路径矩阵（必须按这个测；实现已覆盖单测 / AVD 部分）

| #    | 场景                                          | 期望行为 / 对策                                                                                                          |
| ---- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| R-01 | 无指纹硬件 / 未录指纹                         | 开关不显示或置灰 + 引导设置；不弹 prompt；OTP / 密码可用；`reason` 明确                                                  |
| R-02 | 取消 / negative button / 返回                 | 留锁屏；不崩溃；「使用其他方式登录」→ 清会话 + best-effort 撤 RT → 登录页；不自动循环弹                                  |
| R-03 | 指纹不匹配                                    | 系统可重试；JS 不后退、不清态、不重复弹；不 Toast 干扰                                                                   |
| R-04 | `ERROR_LOCKOUT` / `LOCKOUT_PERMANENT`         | 不重试；提示稍后 / 使用其他方式；可从登录页重新登录；**不能变砖**                                                        |
| R-05 | 换指纹 → `KeyPermanentlyInvalidatedException` | 捕获；删 `walnut_biometric_v1` alias + `biometric_vault_*` + enabled；**清本地会话** → 登录页 + notice；重新登录可再开启 |
| R-06 | 移除安全锁屏                                  | key 永久失效 → 按 R-05 fallback；不崩                                                                                    |
| R-07 | 冷启动 / 进程被杀                             | 必回 Locked（若 enabled）；先解锁再 `restore()`；不因内存残留跳过                                                        |
| R-08 | 切后台 / 回前台                               | 超过 grace → 盖锁屏 + 验证；≤30s 免验；切后台立即盖锁屏；时钟回拨 fail-closed                                            |
| R-09 | Activity 销毁 / 旋转 / 切走                   | 回调收口；不 resolve 两次；回前台状态一致；`handleOnDestroy` 清理                                                        |
| R-10 | 密文 / prefs 被改 / replay                    | AES-GCM tag + AAD 失败 → 清 biometric 状态 + 清 session → 登录；不返回半截值；verifier 常量时间比对                      |
| R-11 | 备份 / 换机 / 恢复出厂                        | 不迁移指纹锁；新设备只能重新登录；不尝试恢复 blob                                                                        |
| R-12 | Root / 调试 / 改装 ROM / 模拟器               | **L1 不是防御手段**（可 `adb emu finger touch` / Frida / CDP）；只作 UX 门禁，不宣称防 root                              |
| R-14 | 同进程其它代码用 Key                          | auth-bound key 只保护解锁 token；AT/RT 仍在非 auth-bound store，同进程代码可读；不夸大                                   |
| R-15 | 并发 unlock                                   | 原生串行化，拒绝并发 prompt；`getActivity` 不可用 → unavailable                                                          |
| R-16 | 仅弱生物识别 / Class 2 人脸                   | 不提供指纹锁；不降级到弱识别解密钥；提示用密码 / 系统 PIN                                                                |

### 2.5 一号码若启动：建议默认值（待拍板，非现行实现）

| #   | 议题                    | 建议                                                                                               |
| --- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| D1  | 是否自动注册新 app 账号 | 先 **只允许已绑定手机号的账号**（未找到 → OTP / 密码后绑定）；先不做一键注册；无论哪种都不自动合并 |
| D2  | 开放 realm              | **v1 仅 app**；admin 继续 OTP / OPAQUE / QR；开放 admin 需 MFA / 风控 / 审计专项                   |
| D3  | 正式签名 / 方案 owner   | 先定 release keystore owner 与备份，再建方案；否则返工                                             |
| D4  | 隐私合规                | 先写隐私政策 / 用户协议 / 首次启动同意页，再接 SDK；授权页审核一并准备                             |
| D5  | 生物识别范围            | 先 L1 App 锁（已做）；L1.5 保险库 / L2 服务端 step-up 另立评审                                     |
| D6  | 触发点                  | 冷启动必验；回前台 grace 30–60s（实现取 30s）；敏感操作用 `ensureUnlocked` 统一接                  |
| D7  | 命名                    | `number-auth` / `numberAuth`；`carrier` 留给端载体；文案「本机号码一键登录（号码认证）」           |
| D8  | 旧账号绑手机号入口      | 需绑定入口（可复用 `/system/user/identity/*` + OTP + 敏感步进）；否则仅新用户 / 已绑用户可用       |
| D9  | 真机                    | 需移动 / 联通 / 电信测试机 + 实名 SIM；否则只能 mock / AVD 隐藏路径                                |

**建议顺序**：线 A（无需外部资质）指纹 L1 PoC 已做完；线 B 一号码先做服务端 **mock `GetMobile`** + 通道骨架 + capabilities / 按钮 / OTP 降级（无外部依赖），拿到 PNVS 方案 / 密钥 / 真机 / 签名后再走真机授权页 → 取号 → 换号全链与 3 网验收。

## 3. 与服务端 / 其他能力的关系

- **指纹不等于 RT 保护**：RT / sessionKey / signKey 的本地保护由现有 Android Keystore（`walnut_secure_store_v1`）承担；指纹解锁只是「本机 App 门禁」，401 / 清态由会话层负责。
- **一号码不是新协议大改**：复用现有「手机号登录身份 → 账号 → 会话」与 OTP / MFA 义务、Policy Center 策略、审计与风控；新增的是取号通道与登录入口。
- **Passkey / WebAuthn** 是另一套（本仓 admin 浏览器 / 桌面有；移动端未实现），与指纹 App 锁不是一回事；**本机号码**也不同于桌面 device intent 一键登录（`/auth/device/*`）。
- **生物识别版本边界**：AVD 可做集成 PoC 不等同真机验收；一号码真实链路必须真实 SIM + 移动数据 + 正式签名，模拟器不能替代。

## 4. 未做 / 需外部（截至 2026-12-19）

| 项                                  | 状态                                    | 阻塞 / 下一步                                                                                    |
| ----------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 一号码一键登录全链路                | **未做**                                | 阿里云 PNVS 开通 / 方案 / 密钥 / AAR / 正式签名 / 真实 SIM + 移动数据 / 隐私合规；AVD 不可测     |
| 一号码服务端 mock + capability 开关 | 可先做（未做）                          | 无外部依赖；与 OTP 降级并存                                                                      |
| 指纹 L1 App 锁                      | **已实现**（AVD 实测；单测 / 构建通过） | 真机 / OEM / INVALIDATED / lockout 真机证据、StrongBox / 用户认证评估、放量策略                  |
| 指纹服务端 step-up（可选）          | 未做                                    | 独立设备绑定签名密钥，不绑 RT；需安全评审                                                        |
| 真机验收矩阵                        | 未完成                                  | 外部发布门禁（见 [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)） |

## 5. 相关

- [移动端路线图](../roadmap/mobile-app.md) · [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) · [认证台账](../plans/auth-module-audit-2026-12-15-ledger.md)
- 实现与验证（gitignored）：`mobile-special-research.md`、`mobile-biometric-implementation.md`（分支 `feat/mobile-biometric4`，commit `a030fd4d`）
- 官方参考：Android BiometricPrompt / AndroidKeyStore、阿里云号码认证服务 PNVS 文档（完整链接见 gitignored 原报告 §7）
