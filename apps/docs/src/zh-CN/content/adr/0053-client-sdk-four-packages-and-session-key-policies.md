# ADR-0053: 客户端 SDK 四包落地——四包分层、40122 / 同端替换与会话 / 密钥策略

**Date:** 2026-12-19
**Status:** Accepted

## Context

[ADR 0051](./0051-client-sdk-auth-and-logging-boundaries.md) 与 [ADR 0052](./0052-client-business-request-layer-and-business-group.md) 把「可下沉的客户端逻辑」收口为请求业务层 + 纯编排 SDK。2026-12-19 Round4 用户批准并实际落地了四个 SDK 包与一批安全 / 会话策略，原有几处「计划 / 暂停 / 待裁决」口径已不再成立：

- **四包已落地**：`@walnut/sign-sdk`（原有）；`@walnut/crypto-sdk`（`sdk/crypto`，无状态机制层；admin / Web 真实消费）；`@walnut/storage-sdk`（`sdk/storage`，记录 v2 / AAD / keyring / rotation；Web adapter 接 Web/admin，miniapp 记录 v2 / keyring / AAD + 旧数据迁移，mobile 用 native Keystore + storage-sdk 规范 AAD）；`@walnut/auth-sdk`（`sdk/auth`，会话状态机 + 端口注入；admin、miniapp、mobile-app 三端真实接入）。`crypto-sdk` 以用户批准的例外落地（只有 admin 一个客户端消费者）。
- **`@walnut/request` 已三端**：admin（含 desktop 渲染层）默认走 `./axios`；mobile-app 默认走 `./fetch`；miniapp 默认走 `createBusinessRuntime` + axios 胶水。旧 admin / miniapp 拦截器仅作 `USE_LEGACY_INTERCEPTORS` 回滚窗口保留。
- **会话策略已由所有者拍板**：`40122` 对齐为 capability-denied（保留会话）；同账号同 `clientType` 新设备登录默认 `replace`（`replace_scope=same_client`，只保留最新一台）；`40102-rotate` 同端同设备默认替换后的宽限语义由 request + auth-sdk 分层承担。
- **Web 密钥迁移已从「仅方案」进入实现**：Phase A（vault 主密钥 non-extractable + 旧 extractable 主密钥数据迁移）在 Web/admin 真实启用；Phase B（设备 RSA 私钥 → non-extractable CryptoKey 新 IDB 槽位）新装默认，旧装**仅显式一次性开关灰度**，默认不自动迁移。
- **策略 / 请求 / SDK 的边界需要一篇可执行的现行记录**：否则 0051 的「auth-sdk 暂停、crypto/storage 未创建」、0052 的「本期仅 admin」、计划里的「未实施」会继续被当作现状引用。本文只记录**已落地部分的决定与不回退的边界**；未做项明确列在 Decision 5，不写成完成。

## Decision 1: 四个 SDK 包 + 业务层，各守一条边界

**包与职责**（目录组规则见 `packages/platform-any/sdk/README.md`，均 `kind-lib` + `platform-any`）：

| 包                    | 位置                        | 职责                                                                                                                                                                                                 | 依赖方向 / 边界                                                                                                                                                       |
| --------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/sign-sdk`    | `sdk/sign`                  | 签名原文规范化、HMAC / HKDF、native v1 三头、浏览器签名原语                                                                                                                                          | 不读存储 / 不做请求生命周期；`@walnut/utils/sign-raw` 是 wire 最底层                                                                                                  |
| `@walnut/crypto-sdk`  | `sdk/crypto`                | AES-256-GCM、RSA-OAEP-SHA256、编码、v1 字段信封、混合信封、单步握手、typed errors、KAT                                                                                                               | **无状态**：不读存储、不发 HTTP、不自动 force / 重试 / 降级、不认识 40011 / 40012 / 40112 / 40113 / 40119 / 端点 / UI；仅依赖 `@walnut/contract`                      |
| `@walnut/storage-sdk` | `sdk/storage`               | 记录 v2 + AAD、keyring（kid / generation / rotate / retire）、SecureVault、Web adapter 与旧 extractable 迁移；raw key 泛型 / `Keyring.restore` 供 miniapp；`buildRecordAad` 供 mobile native adapter | **不知道 token / session 语义**；仅依赖 `@walnut/crypto-sdk`；平台 adapter 负责 IDB / wx / Keystore 根；Android 仍由 Keystore 做 AEAD、不重写为 JS 加密               |
| `@walnut/auth-sdk`    | `sdk/auth`                  | 会话记录与 version、refresh 单飞 + 锁 + 40102-rotate 重试、签名材料协调、清理顺序、step-up UX 标记、事件                                                                                             | 端口注入；**不依赖 crypto / storage / request / sign**；实现 `@walnut/request` 的 `SessionPort`（结构镜像）而非反向依赖；不含错误码表 / 重试预算 / revoke / 路由 / UI |
| `@walnut/request`     | `packages/business/request` | 响应码策略、重试 / 重放预算、单飞 endSession、陈旧守卫、端点策略、错误归一                                                                                                                           | **不是 SDK**；不认识密码学 / 存储 / 密钥生命周期；零 import 认证 / 签名 SDK；`SessionPort` 归它所有                                                                   |

**不变量**：

1. **auth-sdk 不拥有错误码表、重试预算与 revoke**：40101 / 40120 刷新重放、40112 / 40113 预算、40109 并发单飞 `endSession`、40122 capability 判定都留在 `@walnut/request`；auth-sdk 只做会话记录 / version / refresh 单飞 / 签名材料协调 / 本地清理 / 事件。`endSession` 单飞在 request（revoke once → clear once → onSessionExpired once），`refresh` 单飞在 auth-sdk，本地 `clearSession` 合并也在 auth-sdk；两者不互相复制单飞。
2. **`ensureSignMaterial(false)` 的只读特例属于 admin adapter**（避免 prepare 阶段嵌套 `/security/sign/aes-key` 自等待死锁），不是 SDK 的通用语义；`force` 才进 SDK 协调器。
3. **`crypto-sdk` 的 v1 信封是固定两种形状的兼容 codec，不是通用协议**：请求 `{enc,key,iv,ct,tag}`、响应 `{cipher,key}` + 60B blob；AAD / kid / v2 只进新调用方（storage v2），不塞进 v1。
4. **`aesKey` 实为浏览器签名 secret**（HMAC / HKDF 材料），不是 AES 数据密钥；请求 / 响应信封的一次性 AES key 由 `crypto-sdk` 每次另生成。新 SDK 与新文档使用 `signSecret` / `browserSignSecret` 表述；wire 旧字段原样保留，**不改名、不改 wire**。
5. **不在 SDK 层「顺手统一」三端差异**：miniapp / mobile 的 40102-rotate 仍无宽限重试（`retryRotateRace:false`），admin 保留 60ms 宽限重试一次；miniapp `classifyRefreshFailure` 保留旧「除 40122 外清态」语义；mobile `restore()` / 显式 `clearAuthSession()` 仍走旧恢复矩阵。这些是端语义，由 adapter 显式传入，SDK 不内置码表。
6. **四包均不建 `secure-sdk` / `keystore-sdk` / facade / 通用事件总线**；不新造 platform tag；Android 保留原生 Keystore（mobile adapter 只把 AAD 升级为 storage-sdk 记录 v2 规范，不做 JS 加密 / 双层加密 / 不改 alias / 密文格式 `v1:`）；小程序纯 JS AES-GCM 扩展标准 AAD、同步 API 保留；小程序首轮不做 RSA；40119 不进 crypto-sdk。

## Decision 2: 40122 保留会话、同端替换默认——请求层与 auth-sdk 的分工

- **40122 = capability-denied**：只拒绝本次请求，保留登录态（不 refresh / 不重试 / 不 revoke / 不清态 / 不跳登录页），错误提示保留服务端文案。canonical `TERMINAL_AUTH_ERROR_CODES` 只余 40121 / 40123 / 40124；旧回滚拦截器（`USE_LEGACY_INTERCEPTORS=true`）以独立的 `LEGACY_TERMINAL_AUTH_ERROR_CODES` 保留 40122 终态 + revoke 窗口，不污染 canonical。
- **同账号同 `clientType` 新设备登录默认 `replace`**（`replaceScope=same_client`）：新登录撤销同用户同端所有旧 RT（含同设备旧行）；旧 AT 下一次请求 40101、旧 RT 刷新 40102；不同 `clientType` 不受影响。`onNewLogin` 枚举保留 `reject` / `replace` / `allow`，`allowConcurrent` / `maxSessions` 保留但在 `replace` 分支不消费；显式 `reject` 仍是可选项（40109 只在该模式下触发）。**无需迁移**：`auth_client_policy` 现有行是 `NULL`（继承 contract 默认）或显式 `replace`。
- **`40102-rotate` 的处理分层**：request 负责 canonical 分类与「不终态」（多标签不互踢）；admin 的 auth-sdk 保留一次 60ms 宽限重试；miniapp override 仍是单端 `terminal`，mobile canonical 保留会话。三端既有语义不因统一 SDK 被悄悄改写。
- **登录提交 / 刷新 / 清理归属**：`commitAuthResponse` 校验 `clientType` / AT `ct`、login 不继承旧会话、rotate 缺值回落；`refresh` 带 version / AT 陈旧守卫；`clearSession` 只做本地清理 + 事件，不 revoke / 不导航 / 不清业务 store。admin 的 `SessionPort.clearSession` 在 SDK 清理后再走旧 `Signout(false)`；miniapp / mobile 由 SDK `session:cleared` 事件驱动 `onCleared` / reLaunch。**旧 admin / miniapp 回滚开关保留**，旧拦截器不是默认路径；`USE_LEGACY_INTERCEPTORS` 只影响端内请求链，不改变 canonical 表。
- **真实多标签 / 40011 / 40122 已补真实验证**（2026-12-19，`0d952a7c`）：真实浏览器 + 真实 admin dev + 真实后端 + 隔离 PG/Redis，60/60 checks（多标签 40102-rotate 23/23、40011 真实注入 22/22、40122 保留会话 15/15）。这是**补证据**，不改变上述决策。

## Decision 3: Web 密钥迁移分两期——Phase A 已启用；Phase B 新装默认、旧装显式灰度

- **Phase A（vault 主密钥 non-extractable + 旧数据迁移）**：`@walnut/storage-sdk` 的 Web adapter 新装生成 `extractable:false` 的 vault 根密钥（`vault-keyring-v2`，复用既有 `vault` DB / `keyStore`，**不升 DB version**）；旧 `aes-gcm-master`（extractable）密文按白名单（`WA__RSA_PUBLIC_KEY` / `WA__RSA_PRIVATE_KEY` / `WA__REMEMBER`）迁移为记录 v2 → 校验 → 删旧 key；失败保留旧 key 双读、可重试、幂等；`enhancedAesGcmLocalStorage(true)` 对读透明，`app-security` 逻辑 / PEM 形状 / 30 天 TTL 不变。记录 v2 = `walnut-storage:v2:` + JSON `{v,alg,kid,ns,iv,ct,tag,exp?}`，AAD 绑定 namespace + 记录 key + kid + 版本 + 算法 + exp。**单向升级**：旧版 app 读不了 v2（回滚等价重登 / 重建 RSA）；上线 / 强制升级策略由发布侧负责。
- **Phase B（设备 RSA 私钥 → non-extractable CryptoKey）**：新装默认生成 non-extractable keypair 落 IDB 新 key `rsa-key-pair-v2`（`status: active|pending`、`kid` 仅本机诊断、公钥 PEM 仍登记）；旧装**默认保持 PEM 两字段、不自动迁移**；显式一次性开关 `localStorage.setItem('WA__DEVICE_RSA_KEYPAIR_V2_MIGRATION','1')` 后刷新触发迁移（读取即移除）：生成 pending → `force:true` 登记新公钥 → **只用新私钥**解一次 `/security/sign/aes-key` → active + 清旧 PEM；失败保留 pending + 旧 PEM 续完 / 回滚旧公钥；响应解密 v2 优先 + 旧 PEM 兜底 + 读时 refresh；40012 重发当前公钥、40011 / 40112 / 40113 预算与 wire 不变。**默认自动迁移旧装、真实多标签全链路 E2E、BroadcastChannel 失效通知与放量策略未做**，不得写成已迁移完成态。
- **non-extractable 的口径不夸大**：它降低离线导出面，不防 XSS / 同源脚本调用 CryptoKey、不替代 CSP / 依赖治理 / 服务端撤销 / 短 TTL；Web Locks 缺失时退化为进程内队列（IDB CAS 仍保证首启 / rotate 单 key），不是安全边界。
- **共享 `generateAes256Key` / `generateRsaOaepKeyPairCore` 默认不变**（请求一次性 AES key 必须可导出以 RSA 包裹；旧兼容层显式 `extractable:true`）；vault 专用生成器与 Phase B 作为新路径，不改共享默认。

## Decision 4: 三端请求 / 认证接入与 `./fetch`

- **admin / desktop 渲染层**：默认 `createBusinessAxiosClient` → `@walnut/request` + `auth-sdk`；`USE_LEGACY_INTERCEPTORS` 与旧拦截器保留作回滚。`allowedClientTypes:['admin-desktop']` 必须保留（桌面 AT `ct=admin-desktop`）。
- **miniapp**：默认 `createMiniAppBusinessLayer` → `createBusinessRuntime` + axios 胶水（不走 `./fetch`）；`USE_LEGACY_INTERCEPTORS` 可回滚。auth-sdk 接入 `business/auth-client.ts` / `session.ts` 薄端口；RT 走 `x-refresh-token` 头，`retryRotateRace:false`，`classifyRefreshFailure` 保留「除 40122 外清态」。`@walnut/auth-sdk` 是该端唯一新增依赖（外加 `axios` 直接类型依赖）。
- **mobile-app**：默认 `createBusinessFetchClient`（`@walnut/request/fetch`）→ 真实 `fetch` 适配器；**无 legacy 开关**，回滚 = revert 该接入提交。auth-sdk 接入 `session/auth-client.ts` + `http/business/session.ts` 桥；RT 只走 body（MFA verify 三端点 `x-refresh-token`）；`restore()` / 显式 `clearAuthSession()` 保留旧语义。`@walnut/request` 与 `@walnut/auth-sdk` 是新增依赖。
- **`./fetch` 适配器**：直接复用 `createBusinessRuntime`，`FetchLike` / `AbortController` / `resolveUrl` / `serializeQuery` 可注入，core 不依赖 axios / DOM；不改变既有 `./axios` 行为。
- **回滚窗口**：旧 admin / miniapp 拦截器与 `USE_LEGACY_INTERCEPTORS` 保留；当旧路径与 canonical 冲突时以旧路径显式 legacy 判定为准（40122）；观察期结束后再评估删除。`@walnut/request` 三端接入均无 DB / wire / 服务端协议变更。

## Decision 5: 未做 / 需外部，不写成已落地

| 项                                             | 当前状态（2026-12-19）                                                | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| storage-sdk 的 miniapp / mobile adapter        | **已并入（`feat/storage-minimobile4`，`1d90e755`，HEAD `6b8070bc`）** | miniapp：记录 v2 + keyring + AAD + v1 双读 / 迁移、旧明文 vault 不可用 fail-closed；mobile：原生 Keystore 保根 + 规范 AAD（旧 AAD=key 名记录可读并迁移），kid 固定 `k1-android-keystore`；真实 DevTools / 真机 / APK 重打未做；mobile kid 轮换 / miniapp 异步 `SecureVault` 未做                                                                                                                                                                                                  |
| Phase B 旧装默认自动迁移                       | **未做**                                                              | 旧装默认仍 PEM；显式一次性开关只是灰度 / PoC；真实多标签 + 真实后端全链路 E2E 未跑                                                                                                                                                                                                                                                                                                                                                                                                |
| Admin 旧拦截器删除 / 真实 legacy A/B           | **未做**                                                              | 保留 `USE_LEGACY_INTERCEPTORS` 回滚窗口                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| miniapp / mobile 真机 / 真后端 E2E             | **未做**（本轮仅单测 / 类型 / 构建 / miniapp headless runtime）       | 留 lead 总回归；mobile 未重打 APK / 未上模拟器                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 桌面跨端 / 真实安装版 Round4                   | **替代自动化真实跨端 17/17；CUA 未获授权**                            | CUA `getApp` 等待用户授权超时、未获批准（按规则未重试，也未冒充 CUA）；改用**替代自动化**（Playwright CDP 9371 点真实 Web「使用本机桌面端登录」+ PowerShell UIA 点原生「允许」+ 真实 TOTP）。修复前 **15/17** 暴露 device intent 审计缺口，`5dba86a7` 修复后 **17/17**（required 16/16；intentRef `9bb8153f5f5e`；AuthAudit 7 事件；`sys_log_auth` 69→70；40608/40109/40102=0）；跑在 win-unpacked，**未安装 NSIS**；真实安装版完整登录回归 / 自动更新 / SmartScreen 仍为人工门禁 |
| 日志可观测（L1+） / `auth-flow` / 存储 v2 跨端 | **未开工 / 未做**                                                     | 见 0051 与路线图；`crypto-sdk` 之外的 v2 协议另立项                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 一号码一键登录（运营商号码认证）               | **未做，需外部资质**                                                  | 阿里云 PNVS 方案已调研（方案密钥 / 真实 SIM / 移动数据 / 正式签名，AVD 不可测）；本机无 Android SDK / 密钥 / 登录通道；不进本轮实现                                                                                                                                                                                                                                                                                                                                               |
| 指纹解锁                                       | **已完成 L1 本机应用锁**                                              | `androidx.biometric` + AndroidKeyStore auth-per-use AES 解封 32B 本地令牌；AT/RT/sessionKey/signKey 仍在 `WalnutSecureStorage`，不是服务端认证因子；真机 / OEM 未验证                                                                                                                                                                                                                                                                                                             |
| Electron 45.8.2 / Tauri                        | **45.8.2 已升级**；Tauri 仅调研，**不迁移**                           | 45 支持线到 2027-04-27；46 移除同步 `safeStorage`，本仓先评估异步迁移；Tauri 需重写壳 ≥4–8 人周，内网离线无 WebView2 无体积优势                                                                                                                                                                                                                                                                                                                                                   |

## Alternatives considered

- **继续把 auth-sdk 当暂停原型、只留 request 层**：三端会话重复已实际产生缺陷（40102-rotate、刷新与重新登录竞争、清理重复导航）；用户批准后 auth-sdk 以端口注入落地，且不反向依赖 request。拒绝维持暂停。
- **把错误码表 / 重试预算 / revoke 搬进 auth-sdk 做成「完整 AuthClient」**：会把请求策略与认证状态机绑死，破坏 request 的所有权与三端差异；本仓明确不做通用 `AuthClient` 大框架。拒绝。
- **让 crypto-sdk 负责轮换 / force / 自动重试或认识 40011 / 40119**：违反「机制 vs 策略」两层；这些是 request + 端 adapter 的策略；40119 是服务端 step-up，不是密码学。拒绝。
- **把旧装 RSA 私钥默认自动 force 迁移**：旧标签页可能持有旧 PEM 并发请求、服务端 30 天公钥缓存无 kid；自动迁移会与在途请求 / 多标签互相 force，风险高。改为新装默认 + 旧装显式开关 + pending / 回滚 / 双读，默认自动迁移待真实多标签 E2E 再议。
- **让 miniapp / mobile 也走 `./axios`**：miniapp 运行在 wx 沙箱（`@walnut/http` 已上收），mobile 是原生 fetch 且无 cookie jar；`./fetch` 作为第二适配器比强统一传输更低风险。拒绝为统一而统一。
- **把 storage-sdk 硬接到 miniapp / mobile（纯 JS RSA / 重写 Keystore）**：小程序无 `crypto.subtle` / RSA，Android 已有 Keystore 强实现；跨端统一的是记录 / 端口语义，不强行统一 wire。拒绝。

## Consequences

**正面**

- 四个 SDK + 业务层的分层首次都有真实消费者与可审计边界：crypto 无状态、storage 不懂会话、auth 不碰错误表 / revoke、request 不碰密码学。
- 40122 / 同端替换 / 40102-rotate 从「待裁决 / 三套语义」变为有 canonical 表 + 端 override + 真实 60/60 证据的现行策略。
- Web 主密钥 non-extractable 有可回滚的迁移状态机；Phase B 用显式灰度而非默认自动迁移，旧装不被强行锁出；v1 wire / server / DB 零改动。
- 请求层三端落地后，40011 预算、40122 capability、40109 单飞、40102-rotate 的语义有同一组单测与真实证据；`./fetch` 让 mobile 不引入 axios。
- auth-sdk 的 admin / miniapp / mobile 接入把刷新单飞、陈旧守卫、签名材料协调、清理顺序收敛到一处，同时保留端语义差异（rotate grace / classifier / restore）。

**负面 / 代价**

- 两套路径（admin / miniapp 旧拦截器 + 新管线）与两套 SDK 适配（旧 `SessionPort` 桥 + auth-sdk）在观察期并存；旧拦截器删除、legacy A/B 与端 E2E 是未清债务。
- 旧装 Web 的 RSA 私钥仍为 PEM（extractable），默认自动迁移未做；放量前必须补真实多标签 / 真实后端全链路与回滚演练。
- **三端存储仍是三种实现**：Web vault（WebCrypto + non-extractable）、miniapp（纯 JS AES-GCM-AAD + raw keyring 文件 + wx storage）、mobile（Android Keystore + 规范 AAD）；统一的是记录 v2 / AAD 语义与 keyring 概念，**不是**同一份加密代码或 wire。
- 四个 SDK 的登记面（fixed / commitlint / attribution / knip / turbo 夹具 / 文档 / 测试）与真实多标签 / 多端测试成本显著上升；`crypto-sdk` 仍是单消费者例外，后续如无第二消费者需复核准入。
- 40122 capability 是可见行为变化（旧 admin 的「终态登出」不再）；依赖旧 40122 终态的自定义代码要按 canonical + legacy 开关复核。

**中性 / 进行中**

- 评测口径以 2026-12-19 的本地 `main`（未 push）为准；生产未部署、真实发布门禁（真机 / 商店 / 自动更新 / 多副本）仍待外部。日志线、`auth-flow` 不再另起、`storage-sdk` 跨端、RSA 默认迁移、旧拦截器退役均未做或未验证。

## Implementation Progress

- **2026-12-19 · Round4 落地（本地 `main`，未 push）**：
  - SDK：`@walnut/crypto-sdk`（`1f7a6f3a`）、`@walnut/storage-sdk` + Web vault 迁移（`c163105a`）、`@walnut/auth-sdk` + admin 接入（`fc76ad62`）、auth-sdk miniapp / mobile 接入（`b4bb4edc`）、auth-sdk 桌面 `allowedClientTypes` 修正（随 `fc76ad62` 后 admin 改动）、request miniapp（`b0c09861`）/ mobile + `./fetch`（`2b2c3652` / `1bde4066`）、Web RSA Phase B（`b4469989`）、storage-sdk miniapp / mobile adapter（`1d90e755`，合并 `6b8070bc`）。
  - 策略 / 运行时：`40122` capability + 同端 `replace` 默认（`43f51f67` / `1e093606` / `51233924` 等）、`@walnut/request` 三端与 `./fetch`、PG19 E2E/CI（`77c7aade`）、monitor 去唯一迁移（`1b48d4f0`）、cache-manager 7.2.12 / `@keyv/redis` 6.2.0 白名单（`95803a06`）、Electron 45.8.2（`c9e0576a`）、mobile 指纹应用锁（`a030fd4d`）。
  - 真实证据（gitignored 报告目录）：多标签 40102 / 40011 / 40122 真实集成 60/60（`real-boundary-integration.md`，HEAD `0d952a7c`）；真实相册 QR 闭环（`qr-album-e2e.md`，HEAD `5d8c614d`）；sdk / 策略 / 迁移 / 升级报告见同目录 `crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md`、`web-rsa-nonextractable.md`、`policy-40122-replace.md`、`pg19-upgrade.md`、`monitor-schema-unique-removal.md`、`electron-45.8.2-upgrade.md`、`cache-keyv-upgrade.md`、`mobile-biometric-implementation.md`；汇总见 `final-round4-summary.md`。
- **2026-12-19 · Round4 补记（桌面跨端 + device intent 审计）**：真实桌面跨端一键登录由**替代自动化**完成——CUA `getApp` 等待用户授权超时、未获批准（未重试、未冒充 CUA）；Playwright CDP 9371 点真实 Web「使用本机桌面端登录」、PowerShell UIA 点真实原生「允许」、`finish-after-allow.mjs` 真 TOTP。修复前 **15/17** 暴露 `LoginIntentDeviceService` 未接审计：全程无 `login_intent_*` AuthAudit、无 `sys_log_auth(type='device')`（`sys_log_auth` 总数 67 未变）；`5dba86a7`（`fix(auth): audit desktop device login intent lifecycle`）补齐 create / attach / approve / deny / consume / reuse / expire 与 device exchange（QR 语义不变、无迁移；`device-login.api-spec` 13/13、定向单测 15/15）；重建 server dist 后复跑 **17/17**（required 16/16；intentRef `9bb8153f5f5e`、AuthAudit 7 事件、`sys_log_auth` 69→70、`type=device` / `identifier=device:9bb8153f5f5e` / success=true；developer `admin-desktop` 1 + `admin-web` 1；40608/40109/40102=0；Web `/home` profile 20000）。失败 / 重试如实：首点 helper 过晚 60s 超时 DENY 一次、旧残留原生框致一次过期失败尝试、可选 deviceKey 断言口径修正一次（16/17 → 17/17）。补记时 `git log -1` = `5dba86a7`；证据：`desktop-crossend-cua.md`、`device-intent-audit.md`、`e2e/round4-crossend/logs/finish-summary.json`。
- **与 0051 / 0052 的关系**：本 ADR 记录已落地的四包与策略，**部分修订 0051 的「auth-sdk 暂停 / crypto / storage 未创建」与 0052 的「本期仅 admin、`./fetch` 未写」**；0051 的日志线 / 通用认证框架 / 风控 SDK 不做结论仍有效，0052 的三层 / 端口 / business 目录组结论仍有效。0051 `Status` 保持 `Proposed`（日志与 A1/A2 原路径未全部落地）；0052 `Status` 保持 `Accepted`。
- **未做 / 需补**：见 Decision 5。**真实 CUA 未获授权**（桌面跨端由替代自动化验证 17/17，不写成 CUA 通过；真实安装版完整登录回归仍为人工门禁）；miniapp / mobile 最终 HEAD 真机与后端 E2E 未完成 / 待补；RSA 默认迁移、旧拦截器退役、mobile kid 轮换 / 真机 APK 重打尚未完成，不得写成已通过。

## Related

- [ADR 0051 客户端 SDK 的下沉边界](./0051-client-sdk-auth-and-logging-boundaries.md) — 边界总纲；本条修订其落地状态
- [ADR 0052 客户端业务请求层与 business 目录组](./0052-client-business-request-layer-and-business-group.md) — 三层 / 端口 / 回滚
- [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) — 四包与请求层的现行状态与未做
- [存储 / 加密 / 密钥 SDK 计划](../plans/storage-crypto-sdk-plan.md) · [行业调研](../industry-research/storage-crypto-sdk-research.md)
- [认证台账](../plans/auth-module-audit-2026-12-15-ledger.md) §11–§13 · [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) §11
- [package 级证据 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/README.md)
