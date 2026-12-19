# 四端客户端 JSSDK 路线图（业务请求层 / 认证编排 / 日志可观测 / 签名与风控边界）

> **定位**：回答「四端技术栈不同，哪些客户端逻辑可以下沉到 `packages`、哪些不能、先后怎么排」。
> 它是 [路线图总览](./index.md) 的共享层子路线图：**认证编排**的详细阶段挂在 [Auth 路线图](./auth.md)，
> **日志与错误上报**的详细阶段单独成页 [日志与可观测 SDK 路线图](./logging-sdk.md)；本页只做总体边界、
> 包分层、跨模块顺序与「不做清单」。
>
> **状态（2026-12-19 Round5 更新）**：**四个 SDK 已落地——`@walnut/sign-sdk`、`@walnut/crypto-sdk`、`@walnut/storage-sdk`、`@walnut/auth-sdk`；`@walnut/request` 已三端接入**（admin `./axios`、mobile-app `./fetch`、miniapp `createBusinessRuntime` + axios 胶水）。`crypto-sdk` 仅 admin / Web 真实消费（用户批准例外）；`storage-sdk` 的 Web adapter + 旧主密钥迁移已接 admin，**miniapp / mobile adapter 已并入**（`1d90e755`，合并 `6b8070bc`：miniapp 记录 v2 / keyring / AAD + v1 双读迁移；mobile 原生 Keystore + 规范 AAD）；`auth-sdk` 已在 admin / miniapp / mobile 真实接入；**Web 设备 RSA 私钥 non-extractable 为唯一新装路径**（Round5 已删除旧装迁移 / 旧 PEM 双读 / 显式开关）；**RSA 只在 Web / Desktop**，miniapp / mobile 走 native `signKey`（[四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md)）。日志可观测（L1+）与风控 SDK 未开工 / 不立项；A3 仍登记。**现行决策见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)**；miniapp / mobile 最终 HEAD 真实端 E2E 已补（DevTools / AVD；非真机，见 §5）；真机 / 旧拦截器退役见 §4 与 §5。
>
> **2026-12-19 Round4 更新（细节）**：
> ① **四 SDK 落地**：`@walnut/crypto-sdk`（`sdk/crypto`；无状态 AES-GCM / RSA-OAEP-SHA256 / 编码 / v1 信封 / KAT；admin + `@walnut/client` 兼容层真实消费）；`@walnut/storage-sdk`（`sdk/storage`；记录 v2 + AAD、keyring / rotation、SecureVault、Web adapter；`@walnut/client` 的 `persistent/idb` / `enhance` 接入，admin 经 enhanced store 自动走新层；miniapp 同步记录层 / raw keyring + 纯 JS AES-GCM-AAD，mobile native Keystore + 规范 AAD）；`@walnut/auth-sdk`（`sdk/auth`；会话记录 / version / refresh 单飞 / 签名材料协调 / 清理 / step-up 事件；三端 `SessionPort` 接入）。三包登记面（fixed / commitlint / attribution / knip / turbo 夹具）与包 README 已落地。
> ② **各端接入矩阵**（按 2026-12-19 报告）：
>
> - **crypto**：admin / Web 真实（请求 / 响应字段信封、RSA / AES 原语；`@walnut/client` 兼容层委托）；miniapp / mobile **未接 crypto-sdk**（各自既有实现；miniapp 无 RSA）。
> - **storage**：Web / admin 真实（vault v2 / keyring / 旧 extractable 迁移 / Phase B RSA 新槽位）；miniapp 已接 storage-sdk 记录 v2 + keyring + AAD（`WALNUT_MINI_ENC_V1:` 双读迁移、旧明文 vault 不可用 fail-closed、纯 JS AES-GCM-AAD、同步 API 保留）；mobile 已接 native adapter（Android Keystore 保根、AAD 升级为 `buildRecordAad` 规范、旧 AAD=key 名记录可读并迁移，不重写加密；kid 固定 `k1-android-keystore`）。报告读数：storage-sdk 5/57；miniapp 59/597（+runtime 7/25）；mobile 34/295；web client 19/103。**Round4 最终 HEAD 已补真实 DevTools（miniapp）与 AVD APK 重打（mobile）E2E；真机未做**。
> - **auth**：admin（含 desktop 渲染层）+ miniapp + mobile-app 真实接入。报告读数（2026-12-19）：auth-sdk 6 files / 65 tests；admin 51 files / 427 tests（后续 Web RSA 分支到 52 / 438）；miniapp 59 files / 583 tests；mobile 33 files / 287 tests（后续指纹锁分支到 36 / 361）；auth-sdk miniapp / mobile 适配报告含 miniapp runtime 7 files / 25 tests。**数字是当日口径，不替代当前测试**。
> - **request**：三端真实接入（admin / mobile / miniapp 默认启用）；`./fetch` 适配器已落地（`@walnut/request/fetch`），mobile 无 legacy 开关；admin / miniapp 旧拦截器保留 `USE_LEGACY_INTERCEPTORS` 回滚窗口。真实多标签 40102 / 40011 / 40122 集成 **60/60**；真实相册 QR 闭环 PASS。
>   ③ **会话 / 密钥策略**：`40122` capability 保留会话（canonical 终态 40121/40123/40124）；同账号同 `clientType` 新设备默认 `replace`（`replace_scope=same_client`，无迁移）；Web vault 主密钥 non-extractable（Phase A，新装 + 旧数据迁移 / 双读 / 失败重试）已启用；设备 RSA 私钥（Phase B）**Round5 起只有新装 non-extractable 唯一路径**（旧装迁移 / `WA__DEVICE_RSA_KEYPAIR_V2_MIGRATION` 开关 / 旧 PEM 双读已删除；生成或落盘失败 fail-closed）；RSA 只在 Web / Desktop，miniapp / mobile 走 native `signKey`（[四端覆盖矩阵](../shared/sign-four-end-coverage.md)）；v1 wire / server / DB 未改。
>   ④ **运行 / 桌面 / 移动**：PG19 铺到 E2E / CI（本地 5433）与 dev（5432），**生产仍 18**；Monitor 去 `visitor_id` 唯一（migration 后 36）；cache-manager 7.2.12 / `@keyv/redis` 6.2.0 白名单升级；Electron 45.8.2（45 支持线）已升；mobile 指纹 App 锁（L1）真实 AVD 验证；一号码（运营商）一键登录只做了调研，**未做、需外部资质**。
>   ⑤ **未做 / 风险**：RSA 旧装迁移按用户口径**不做并已删除**（旧安装重新生成密钥）；真实多标签 / 真实后端全链路 E2E 未做；旧 admin / miniapp 拦截器与 legacy A/B 未退役；storage adapter 的微信 DevTools（miniapp）与 AVD APK 重打（mobile）最终 HEAD E2E 已通过（非真机；miniapp 发现并修复 keyring 真实 bug `bfd5b2b0`）；**真机（iOS / Android 实机）与 mobile kid 轮换未做**；**桌面跨端一键登录经替代自动化（非 CUA；CUA 授权超时未获批准）真实回归 17/17**——修复前 15/17 暴露 device intent 审计缺口，`5dba86a7` 修复后 17/17（`login_intent_*` / `sys_log_auth(type=device)` 全链；win-unpacked，未安装 NSIS）；miniapp `40122` 真实 DevTools 注入 / TOTP `mfa_verify` 未做；日志 L1+ 未开工；F-09 大文件仅边界登记、未拆。**证据**：gitignored `verification-artifacts/2026-12-19-round3/reports/`（`crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`storage-sdk-miniapp-mobile.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md`、`web-rsa-nonextractable.md`、`policy-40122-replace.md`、`real-boundary-integration.md`、`qr-album-e2e.md`、`desktop-crossend-cua.md`、`device-intent-audit.md`、`e2e-round4-miniapp.md`、`e2e-round4-mobile.md`、`final-round4-summary.md`）；Round5 四端覆盖与去 legacy：`verification-artifacts/2026-12-19-round5/reports/rsa-four-end-coverage.md`。
>
> **2026-12-19 更新（Round2）**：签名 SDK 试点已落地并随 Round2 集成并入 `main`（未 push）—— 新增 `@walnut/sign-sdk`，mobile-app / miniapp 的 native 会话签名与
> admin 的纯签名原语改为消费 SDK（构建 / 文档 / 测试见 [请求签名 SDK](../shared/sign-sdk.md) 与
> [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md) 的 Implementation Progress）；A1 起的认证批次与 L1 起的日志批次仍未开工。
>
> **2026-12-19 Round3 更新**：
> ① **业务请求层已落地**：新增 `@walnut/request` @ `packages/business/request`（与 platform-any / platform-web 同级的 `business` 目录组；不是 SDK、不新增 platform tag），admin（含 desktop 渲染层）默认接入；**真实 Web 28/28、signed-request-probe 4/4、analyzer 7/7；Desktop 安装版 18/18 + 12/12**；40011 自愈、40102-rotate、重放预算、陈旧守卫、`40122` 兼容 override、`USE_LEGACY_INTERCEPTORS` 回滚见 [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)。**真实阻断**：Web 首跑暴露 `ensureSignMaterial(false)` 自等待死锁（登录表单不出现），经 `9bef81e9` 修复后 28/28；ADR 0051 Decision 1 / 2 的落地路径被 **部分取代**（认证编排暂停、请求层改由 business 承担）。**miniapp / mobile-app 尚未接入 request 层**。
> ② **native 签名头收口为 v1 最小三头**：`X-Sign: v1.<kid>.<hmac>` + `X-Nonce` + `X-Timestamp`，不再发 `X-Sign-Mode` / `X-Sign-Key-Id`；服务端双解析（旧五头兼容窗口）；mobile 新 APK 冷设备全链路 + legacy 兼容 PASS、v1 4/4；miniapp auth-wasm 1/1、capture 10/10、v1 12/12、服务端 native 验签 52 + 浏览器 30；两端 40112 / 40113 = 0。
> ③ **认证 SDK 原型暂停**：`auth-sdk` 原型（5 files / 55 tests）已移出 workspace（仅存于 gitignored `prototypes/auth-sdk/`），SDK 组的 auth 子目录不存在、未接入任何端；A1 / A2 仍为计划，不得写成已落地。
> ④ **存储 / 加密 / 密钥 SDK 先调研后实施**：`crypto-sdk` / `storage-sdk` 只有调研与计划（[计划](../plans/storage-crypto-sdk-plan.md)、[行业调研](../industry-research/storage-crypto-sdk-research.md)），未创建包；前置已修：服务端 sign.cache 日志脱敏、响应解密 fail-closed、IDB vault 初始化竞态、40011；`extractable` / 存储 v2 / 密钥对单记录未做。
> ⑤ **miniapp 既有缺陷已修复并真实验证**：Round3 miniapp 回归发现页面 `handleSignout` 先清本地再发 signout（无 RT header → CAP 40117 → 服务端 RT 未撤销；无重复 40102 但「仅本地登出」）；`miniapp-signout-2` 修复为 `signout()` 首个 `await` 前同步快照 AT / RT + 显式头 + 后台 best-effort（`apps/miniapp` 5 modified + 3 new，已提交 `28f339fd`）。真实 DevTools 复测（`9bef81e9` + 工作树修复）：`POST /auth/signout` 恰 1 次 HTTP 200、触发后 0 次 CAP、`AuthAudit signout/success=1`、RT `revoked=true`、40102 / 40117=0；miniapp 全量 56 files / 559 tests。边界：DevTools 非真机、CDP 未直接读到响应体 20000、未模拟断网、未重跑完整 `test:weapp` / 全量 `test:runtime`；见 `miniapp-signout-fix.md`。
> ⑥ **桌面瘦身**：安装态 378.97 → 323.28 MiB、NSIS 126.02 → 111.17 MiB（Electron 壳占 94–96%；opt-in 可再评估）；见 [桌面端路线图](./desktop.md) 与 gitignored 的 `desktop-size.md`。证据：gitignored `verification-artifacts/2026-12-19-round3/reports/`（`request-layer-implementation.md`、`e2e-round3-web.md`、`e2e-round3-desktop.md`、`e2e-round3-mobile.md`、`e2e-round3-miniapp.md`、`sign-headers.md`、`storage-crypto-summary.md`、`final-round3-summary.md`）。
>
> **Round2 发现（2026-12-19，已记录）**：① **CORS 头契约**——`RequestHeaders` 成为签名头唯一真源（`SIGN_MODE` /
> `SIGN_KEY_ID`），CORS `allowHeader` 由 `Object.values(RequestHeaders)` 自动派生；新增签名头必须先进契约，否则
> 移动端原生预检会被浏览器拒；重建 contract + server dist 后 Android stock 真机预检 / MFA / profile 全链路通过
> （`cors-sign-headers-round2.md`）。② **日志敏感泄露**——mobile debug 构建的 Capacitor 桥 `methodData` 会打印
> session JWT / RT / signKey，F4 以 `loggingBehavior:'none'` 关闭（不是日志 SDK，见 [logging-sdk](./logging-sdk.md) §0.2）。
> ③ **mobile step-up**——`trusted=false` 的 TOTP 会话轮换 AT 仍 `mfaVerified=false`（设备信任语义）；客户端以按
> `sid` + AT `exp` 的本地 step-up 标记（`apps/mobile-app/src/session/mfa-step-up.ts`）做 UX fail-closed 放行，
> 服务端 `AUTH:MFA:VERIFIED` 缓存 / MFA Guard 仍是安全权威。这只说明认证编排的端内差异，不改变 A1 尚未开工与
> 「40122 先裁决」的结论；见 `mobile-defects-round2.md` §9、`qr-trust-round2.md`。
>
> **证据口径**：现状与代码证据来自 2026-12-18 的 `main` @ `72986db6` 快照；调研全文（含逐文件证据、
> 接口草案、风险 / 测试 / ROI）在 gitignored 的夜间留痕目录，不随仓库发布；本页是可长期维护的结论。

## 0. 先读：四端不等于四份认证代码

- **四端是四个载体**（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`），但**只有三份前端认证代码**：
  `apps/admin` 与 `apps/desktop` 共用同一份 admin 渲染产物；desktop 的认证相关增量在主进程（设备密钥、
  loopback 反代、深链、原生确认）与 loopback 的 `x-client-type` 纠正。**不要为 desktop 复制一套认证实现**。
- **共享下沉的判据**沿用 [ADR 0037](../adr/0037-component-sinking-criteria.md)（通用性 / 可参数化 / 真实消费）
  与 [ADR 0035](../adr/0035-platform-any-purity-admission.md)（platform-any 必须零平台专有 API）；
  认证域额外两条硬门槛：**跨端安全语义已对齐**、**可独立回滚**。
- **路由获取 / 构造不下沉**：vue-router 动态路由、构建期 page registry、`wx.reLaunch`、静态 hash 路由表
  是三种不同运行时；可下沉的只有「认证边界决策」的纯函数。
- **UI 不进入共享层**：不建弹窗 / toast / 导航 port 给共享包调用；共享层只返回决策与事件，由宿主执行。
- **不做「大而全 auth-core」**：包名、分层都以「内容」命名（[ADR 0001](../adr/0001-package-naming.md) 反对
  `core` / `shared` 这类空泛名）；业务请求编排已由 `@walnut/request`（`packages/business/request`，不是 SDK）承担；
  认证 SDK 已落 `sdk/auth`（`@walnut/auth-sdk`，三端接入；[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)）。

## 1. 现状与关键发现（2026-12-18）

| 面                        | 现状（有代码证据）                                                                                                                                                                                                                                                           | 结论                                                                                                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 认证 / 刷新 / 重试 / 守卫 | admin（含 desktop 渲染层）、miniapp、mobile-app 各自实现「错误码分类 → 刷新 / 重签 / 清态 / 跳转」；三套常量与三套 `if` 顺序，语义高度相似；admin 的 `authRetry` 已是「纯函数 + 依赖注入」的正面样板                                                                         | **可下沉**：错误语义、重试规划、守卫决策、刷新单飞；**不可**：拦截器、传输、存储、路由、UI                                                                                                                                          |
| 账户 / 会话安全语义       | **已对齐（2026-12-19 裁决）**：`@walnut/client/auth-error.ts` + admin 新管线把 `40122` 当「能力拒绝、保留会话」（capability-denied；不 revoke/清态/跳登录）；miniapp / mobile-app 同口径；仅旧回滚拦截器经 `LEGACY_*` 保留 40122 legacy 终态窗口                             | **已裁决**：admin 删除 legacy override；详见 [Auth 路线图](./auth.md) §2.8 / §5、ADR 0052 追记、台账 §11                                                                                                                            |
| 启动恢复 / 守卫           | admin 有纯恢复决策（跨标签页 sessionKey + refresh）；miniapp 是 page registry + onShow + 重定向循环保护；mobile 是静态路由 + realm 能力门控                                                                                                                                  | 只共享「登录边界判断」；动态路由 / 权限投影 / 锁屏 / MFA 留宿主                                                                                                                                                                     |
| 日志 / 错误上报           | Web：可选 Sentry（异常 / tracing / replay）；开发态 `unplugin-turbo-console` 只增强 console、**不落盘**；验收脚本的 Playwright `console` 采集只写测试日志；客户端无统一日志、无落盘、无采集端点。miniapp / mobile-app 几乎无日志与全局错误捕获；desktop 主进程仅 `console.*` | **另一条更高优先级线**：先收紧现有 Sentry 的 v11 数据采集面，再建统一日志核心、Web 采集与薄 ingest；详见 [日志与可观测 SDK 路线图](./logging-sdk.md)                                                                                |
| 请求签名 / 风控           | 2026-12-19 起已有 `@walnut/sign-sdk` 试点（native 会话签名 + admin 单 / 双因子纯签名原语，消费 `@walnut/utils/sign-raw` 与 `RequestHeaders`）；CAP / device / 密钥生命周期 / 拦截器仍在各端；服务端 CAP / Device / Sign / Risk 守卫与 Policy Center 不变；仍无「风控 SDK」包 | **签名已部分下沉**（canonical 组装 + HMAC + 协议头，见 §3.3；Round3 native 头收敛为 `X-Sign: v1.<kid>.<hmac>` 三头 + 服务端双解析）；**不造风控 SDK**：风控判定仍在服务端，客户端只做信号与挑战求解；签名头改 `RequestHeaders` 契约 |

**一句话**：可下沉的是「**纯决策与端口编排**」，不是「认证整套」；而当前最值得先做的，是**统一错误语义**与**日志隐私 / 可观测补齐**，不是重写认证框架。

## 2. 包分层（已落地 / 规划对照）

| 包 / 位置                                                               | 内容                                                                                                                                                                                                                                         | 约束                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **已落地** `@walnut/request` @ `packages/business/request`              | 请求组装顺序、响应码 canonical 表 + 端点策略、重试 / 重放预算、单飞 `endSession`、陈旧守卫、`40102-rotate`、错误归一；端口 `SessionPort` / `SignerPort` / `CapPort` / `StepUpPort` / `DeviceResetPort` / `RequestTransforms` / `EffectPorts` | **业务层，不是 SDK**；源码直消费；`kind-lib` + `platform-any` + `layer-infra`；只依赖 `@walnut/contract` / `@walnut/utils` / `@walnut/http`；零 import 认证 / 签名 SDK；**admin（`./axios`）/ mobile-app（`./fetch`）/ miniapp（runtime + axios 胶水）三端已接**。见 [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md) / [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) |
| **已落地** SDK 组 `sdk/auth`（`@walnut/auth-sdk`）                      | 会话记录 / version / 刷新单飞（锁 + 40102-rotate 重试）/ 签名材料协调 / 清理 / step-up 标记 / 事件；实现 `SessionPort` 结构镜像，不接 HTTP / 路由 / UI / 存储实现                                                                            | 纯 TS、端口注入；**不依赖** crypto / storage / request / sign；不拥有错误码表 / 重试预算 / revoke / `endSession`（留 request）；**admin / miniapp / mobile 三端已接**；miniapp / mobile 的 rotate 宽限 / classifier / restore 差异由 adapter 显式传入。见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)                                                                                          |
| **已落地** SDK 组 `sdk/crypto` + `sdk/storage`                          | crypto：AES-GCM / RSA-OAEP-SHA256 / 编码 / v1 信封 / 单步握手 / KAT（无状态）；storage：记录 v2（AAD / `kid` / rotation）、keyring、SecureVault、Web adapter + 旧主密钥迁移                                                                  | 不建 `secure-sdk` / `keystore-sdk` / facade；crypto 仅 admin / Web 真实消费（用户批准例外）；storage 已接 Web / admin / miniapp / mobile；Android 保留原生、小程序首轮不做 RSA；40119 不进 crypto。见 [计划](../plans/storage-crypto-sdk-plan.md)                                                                                                                                                                               |
| 认证 / 会话 SDK 之外的原 `auth-flow` 候选（`errors` + `retry`；未创建） | 错误语义表 + 每类最多一次的重试规划；**2026-12-19 起这类请求策略已由 `@walnut/request` 的 `code-policy` / `request-state` 承担**，不再另起 `auth-flow` 包                                                                                    | 纯 TS；只依赖 `@walnut/contract`；不依赖 `@walnut/http` / `@walnut/client` / Vue / axios / wx；若未来认证 SDK 需要自己的错误表，按认证域单独评审                                                                                                                                                                                                                                                                                |
| platform-any 候选目录 `logging`（候选包名 `logging`，未创建）           | 事件 schema、脱敏、采样 / 去重、批量 / 队列 / 重试、`beforeSend`、ports（transport / buffer / clock）                                                                                                                                        | 纯 TS；不依赖 DOM / Vue / Node / wx / 某个第三方 SDK；不依赖 auth-flow                                                                                                                                                                                                                                                                                                                                                          |
| platform-web 候选目录 `logging`（候选包名 `logging-web`，后置，未创建） | Web / Desktop renderer / Mobile WebView 的全局错误、生命周期 flush、fetch / beacon 传输、IndexedDB 缓冲、可选 Web Vitals                                                                                                                     | 等 Web 适配稳定、出现第二个真实消费者后再升包；MVP 可先放 app 内薄适配，不进 `@walnut/client` 主包                                                                                                                                                                                                                                                                                                                              |
| 既有 `@walnut/http`                                                     | 实例 + 拦截器接缝 + 信封解包                                                                                                                                                                                                                 | **不把认证 / 业务策略 / 日志写进 `@walnut/http`**；业务策略在 `@walnut/request`，日志钩子由宿主接进拦截器 / 适配器                                                                                                                                                                                                                                                                                                              |
| 既有 `@walnut/client`                                                   | 浏览器 / Vue 工具；`auth/opaque`、`auth/password`、`auth-error` 等；`persistent/idb` / `persistent/enhance` 接 storage-sdk；`persistent/rsa-keypair` 是设备 RSA non-extractable 唯一槽位（无 pending / 旧 PEM 迁移）                         | miniapp 不可依赖（platform-web）；`auth-error` 的 canonical 已收窄（40122 非终态），旧 legacy 判定单独保留                                                                                                                                                                                                                                                                                                                      |
| 既有 `@walnut/utils` / `@walnut/contract`                               | 纯函数（`sign-raw`、`http-envelope` 等） / 错误码与路由契约                                                                                                                                                                                  | 不把领域编排塞进 `@walnut/utils`；契约仍是唯一前后端真源                                                                                                                                                                                                                                                                                                                                                                        |
| 端内适配                                                                | miniapp 端内 `logging` 目录（wx，候选）、mobile-app 端内 `logging` 目录（候选）、`apps/desktop/src/main`（Node 日志）、`apps/admin` 的 Web 日志适配                                                                                          | 平台能力（WASM、wx API、Keystore、Electron）留端                                                                                                                                                                                                                                                                                                                                                                                |

**依赖方向**：`contract → http → request（business）→ 各端`；`crypto ← storage ← client`；`auth-sdk` 实现 request 定义的 `SessionPort`（由端 adapter 注入），**不反向依赖 request / crypto / storage / sign**；`logging`（platform-any，未创建）订阅认证 / 请求事件并上传；**不建通用事件总线**。

**包落地检查**（实现时做，本次不做）：workspace 自动纳入、`walnut` 元数据与 turbo tags、类型 / 单测脚本、boundaries 门禁、release 归属；**不改 catalog / lockfile**。

## 3. 阶段总览（两条主线 + 一条边界线）

### 3.1 Track A · 认证编排（详见 [Auth 路线图](./auth.md) §2.8）

> **2026-12-19 Round4 口径**：认证 SDK 已以 `@walnut/auth-sdk` 落地并接 admin / miniapp / mobile（会话 / 刷新单飞 / 签名材料 / 清理 / step-up 事件，**不拥有**错误码表 / 预算 / revoke）；请求层错误语义 / 重试规划由 Track R 的 `@walnut/request` 承担，A1 不再另起 `auth-flow` 包。A2 的 session 能力由 auth-sdk 承接，guard 决策仍留端；A3 仍登记，A4 依赖日志线（未开工）。

| 批次   | 目标                                                                                              | 状态                                               | 依赖 / 备注                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **A0** | 四端现状矩阵、可下沉边界、包分层与接口草案、风险 / 测试 / ROI、ADR 草案                           | **已完成（2026-12-18，调研）**                     | 未改业务代码；见本页与 Auth 路线图                                                                       |
| **A1** | `auth-flow`（候选包名）的 `errors` + `retry`；admin / miniapp / mobile 三端接线；跨端决策矩阵测试 | **已被取代（不另起包）**                           | 错误语义 / 重试规划由 `@walnut/request` 承担；`auth-flow` 不再创建；40122 已裁决（capability-denied）    |
| **A2** | `guard` 认证边界决策 + `session` 刷新单飞 / 版本协调                                              | **部分落地（`session` → auth-sdk；`guard` 留端）** | `@walnut/auth-sdk` 已接三端；`guard` / 路由 / 恢复决策仍在各端；原「先一端试点」已由 Round4 三端接入覆盖 |
| **A3** | OPAQUE 登录多步协议编排（ports；不做加密实现）                                                    | **登记**                                           | 触发：A1/A2 稳定后重复成本仍高，或新端 / 新流程出现                                                      |
| **A4** | 认证事件接入日志 SDK（不含凭据），用于排障 / 4012x 观察                                           | **计划（与日志 L2/L3 同步）**                      | auth-sdk 已提供 typed 事件（无凭据）；日志线未开工；不建通用事件总线                                     |

**MVP（A1）范围**：只做错误语义分类 + 重试规划与三端接线；**不改**传输、拦截器结构、UI、存储；不包含 CAP 重试（admin 处理方式不同）、40109 自愈流程、MFA 跳转、OPAQUE。验收：跨端同一 code → 同一语义；决策矩阵 / parity 测试；三端既有 auth 测试全绿；admin 的 40122 变化单独测试；`boundaries` 绿。

**明确不做（长期）**：全量 `AuthClient` 框架、拦截器通用化、transport / storage 抽象统一、路由对象 / 动态路由下沉、UI port、通用事件总线、**风控** SDK（签名已单独以 `@walnut/sign-sdk` 试点收口，见 §3.3）。

### 3.2 Track L · 日志与可观测（详见 [日志与可观测 SDK 路线图](./logging-sdk.md)）

| 批次   | 目标                                                                                                  | 状态                           | 备注                                            |
| ------ | ----------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| **L0** | 四端日志盘点、行业调研、方案与隐私基线、阶段计划                                                      | **已完成（2026-12-18，调研）** | 本页与 [日志路线图](./logging-sdk.md)           |
| **L1** | Sentry v11 隐私收紧（`dataCollection` / `beforeSend` / Replay 敏感区 / 开关语义）+ 客户端凭证日志门禁 | **计划（P0，优先小 PR）**      | 现有 Sentry 已在 stage/prod 启用；见日志路线图  |
| **L2** | `logging`（候选包名）纯核心 + Web 采集（全局错误 / 认证关键事件 / 关键网络失败）+ 本地缓冲            | **计划（P0）**                 | 先 Web；Desktop renderer 共用                   |
| **L3** | 服务端 `client-logs` ingest、校验 / 限流 / 二次脱敏 / 保留 / 查询；`requestId` 关联                   | **计划（P0）**                 | 与现有 winston 体系衔接；DB 迁移如涉及另批      |
| **L4** | Miniapp / Mobile / Desktop main 适配；平台实时日志作为补充 sink                                       | **计划（P1）**                 | 小程序包体预算、真机门禁；先全局错误 + 关键事件 |
| **L5** | 看板 / 告警 / 采样调优 / 隐私复核 / 用户反馈日志包                                                    | **计划（P1/P2）**              | 运营闭环                                        |
| **L6** | RUM / Web Vitals、sourcemap CI、Replay 扩大、OTel、原生崩溃桥、风控行为信号                           | **登记**                       | 触发 + 隐私评审后再立项                         |

**总顺序建议**：L1（隐私止血）与 A1（认证语义对齐）可并行，都是小批次；随后 L2 → L3 打通 Web 日志闭环；A2 与 L4 按人力排；A3 / L6 登记。

### 3.3 Track S · 请求签名与风控模块（边界线）

- **2026-12-19 试点落地 `@walnut/sign-sdk` 并随 Round2 集成**：触发条件「同一签名通道被 2+ 客户端复用且 header 组装高度重复」已成立（native 通道在 miniapp / mobile-app 各一份，admin 也有独立 HKDF/HMAC 链路）。试点只收口「签名原文规范化 + HMAC-SHA256（WebCrypto / 纯 JS 回退）+ 协议头 + 可插拔 keyProvider/signer」；`@walnut/utils/sign-raw` 仍是 wire 同源最底层，密钥生命周期 / 加密 / 拦截器仍在各端。**不建风控 SDK**；`X-Sign-Mode` / `X-Sign-Key-Id` 已进 `RequestHeaders`，CORS allowlist 自动带出。tsdown 产出 ESM / CJS / `.d.ts` / 单文件 IIFE，javascript-obfuscator 后处理单行 `.min.js`；集成后 Android stock 真机与三端单测 / 构建通过（`sign-sdk-round2.md`、`cors-sign-headers-round2.md`）。
- **2026-12-19 Round3 · 头精简 v1 与兼容窗口**：native 默认只发 3 个签名头——`X-Sign: v1.<kid>.<hmac>`、`X-Nonce`、`X-Timestamp`，不再发 `X-Sign-Mode` / `X-Sign-Key-Id`；`kid` 折进 `X-Sign` 信封（`[A-Za-z0-9_-]{1,64}`，服务端签发为 32 hex），`raw` 与 HMAC 不变。服务端 `SignGuard` **双解析**：`v1.` 前缀走新信封，否则按旧「裸 64 hex + `X-Sign-Key-Id`」；`X-Sign-Mode` 可缺省（旧值 `native` / `miniapp` 仍接受），非法 / 冲突 kid / 畸形 → 40112，时间窗越界 → 40113，nonce 重放 → 40112。旧客户端兼容窗口保留（`RequestHeaders.SIGN_MODE` / `SIGN_KEY_ID` 与 CORS allowHeader 暂留，sunset 分窗口，先停发后删 CORS）。mobile RT 去重：`refresh` / `signout` 只走 body `refreshToken`，MFA verify 三端点仍只能 header。验证：sign-sdk 65/65、utils 117/117、server sign 定向 55/55、mobile 全量 257/257、miniapp 543/543、`mobile-app-sign.api-spec` 10/10；真机 / DevTools 见 `sign-headers.md`、`e2e-round3-mobile.md`、`e2e-round3-miniapp.md`。
- **不做独立「风控模块 SDK」**：CAP / 设备指纹 / signKey / 服务端 Risk 守卫与 Policy Center 已在；风控的可信判定在服务端，客户端只是信号与挑战求解。行业共识（OWASP）是指纹「是信号不是身份」、可伪造 / 会漂移，不能作为在线封禁唯一依据；CAPTCHA 是最后手段，token 必须服务端校验。
- **可以做的**：把风控 / 认证的**结果事件**（如能力拒绝、CAP 挑战失败、4012x）接入日志（不含凭据）用于观察；签名 / 风控策略继续由服务端 Policy Center 与既有守卫承担。
- **触发条件**：同一签名通道被 2+ 客户端复用且 header 组装高度重复 → 评估仅含 canonical 组装与策略的 `request-sign` 候选包；出现真实的行为风控需求且隐私评审通过 → 评估信号采集，先登记。

### 3.4 Track R · 业务请求层（已落地；三端接入）

> 2026-12-19 新增。**不是 SDK**：`@walnut/request` @ `packages/business/request`（`business` 目录组与 platform-any / platform-web 同级），
> 三层 `@walnut/http` → `@walnut/request` → UI。决策见 [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)；
> 它**部分取代** ADR 0051 Decision 1 / 2 的落地路径，Round4 三端接入与 SDK 关系见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)。

| 批次   | 目标                                                                                                                                    | 状态                 | 证据 / 备注                                                                                                                                                                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R0** | 三端请求链调研、策略表、端口与重放 / 单飞 / 陈旧守卫设计                                                                                | **已完成（调研）**   | `business-layer-design.md`、`session-sdk-design.md`                                                                                                                                                                                                                                                                                       |
| **R1** | `@walnut/request` 包 + admin 接入默认启用（旧拦截器保留、`USE_LEGACY_INTERCEPTORS` 一行回滚）；40011、40102-rotate、40122 兼容 override | **已落地**           | `491b5534`；request 6 files / 147 tests；admin 定向 / 回归通过；见 `request-layer-implementation.md`                                                                                                                                                                                                                                      |
| **R2** | 真实 Web / Desktop 验证                                                                                                                 | **已通过**（修复版） | Web 28/28、probe 4/4、analyzer 7/7、monitor 40099=0、signout 40102=0、signature verified 116；Desktop 18/18 + 12/12、monitor 17×20000、signout 1×20000、40102=0、verified 21。**真实阻断**：Web 首跑 `ensureSignMaterial(false)` 自等待死锁（卡 splash），`9bef81e9` 修复后 28/28；见 `e2e-round3-web.md` §2 / `e2e-round3-desktop.md` §3 |
| **R3** | miniapp / mobile 接入、`./fetch` 适配器                                                                                                 | **已落地**           | mobile 走 `./fetch`（默认、无 legacy 开关）；miniapp 走 `createBusinessRuntime` + axios 胶水（`USE_LEGACY_INTERCEPTORS` 可回滚）；admin 保持 `./axios`。`./fetch` 适配器单测 17 条、mobile 接入单测 16 条；miniapp 新增 2 files / 13 tests；见 `request-miniapp-integration.md` / `request-mobile-integration.md`                         |
| **R4** | notify 去重窗口、真实多标签 40102-rotate / 40011 / 40012 / 40122 / legacy A/B E2E                                                       | **部分通过**         | **真实多标签 40102 / 40011 / 40122 集成 60/60**（23 + 22 + 15；`real-boundary-integration.md`，HEAD `0d952a7c`）；40012 / legacy A/B 未跑；notify 去重窗口未做。同端替换默认 + 40122 capability 已裁决（`policy-40122-replace.md`）                                                                                                       |
| **R5** | 旧拦截器删除 / 观察期结束                                                                                                               | **登记**             | 待观察 + legacy A/B；admin / miniapp 旧拦截器与 `USE_LEGACY_INTERCEPTORS` 保留；mobile 无 legacy 开关；旧回滚拦截器保留 40122 legacy 终态窗口                                                                                                                                                                                             |

## 4. 暂缓与触发条件

| 项                                 | 处置                               | 触发条件 / 说明                                                                                                                                                                                                                                                                                   |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全量 auth-core / 通用认证框架重写  | **不做（或长期登记）**             | 出现新端 / 新登录协议且现有包化边界无法承接，或现有三端重复成本被证明高于抽象成本；不是本轮方向                                                                                                                                                                                                   |
| 通用事件总线包                     | **不做**                           | 3 个消费点用 typed callback / 端口即可；日志 SDK 订阅 auth 事件不反向依赖                                                                                                                                                                                                                         |
| 路由对象 / 动态路由 / 守卫整链下沉 | **不做**                           | 各端运行时不同；只能共享认证边界纯决策；动态路由 / 权限 / 锁屏 / MFA 留宿主                                                                                                                                                                                                                       |
| OPAQUE 全流程编排（A3）            | **登记**                           | A1/A2 稳定后仍重复显著，或新端 / 新流程出现；加密 / WASM 资产留端                                                                                                                                                                                                                                 |
| 请求签名 SDK                       | **已落地**（v1 头精简 + 兼容窗口） | 触发条件成立：native 会话签名与 admin 签名原语已收口到 `@walnut/sign-sdk`；Round3 收敛为 `X-Sign: v1.<kid>.<hmac>` 三头 + 服务端双解析；见 ADR 0051 / `sign-headers.md`                                                                                                                           |
| 业务请求层 `@walnut/request`       | **已落地（三端）**                 | `packages/business/request`；admin / mobile / miniapp 默认接入；真实边界 60/60；见 ADR 0052 / 0053 / Track R                                                                                                                                                                                      |
| 认证 SDK（`auth-sdk`）             | **已落地（三端）**                 | `@walnut/auth-sdk` @ `sdk/auth`；admin / miniapp / mobile 接入；不拥有码表 / 预算 / revoke；见 ADR 0053 与 `auth-sdk-implementation.md` / `auth-sdk-miniapp-mobile.md`                                                                                                                            |
| 存储 / 加密 / 密钥 SDK             | **已落地（crypto / storage）**     | `crypto-sdk`（admin / Web 真实，用户批准例外）、`storage-sdk`（Web / admin / miniapp / mobile 已接）；RSA 只在 Web / Desktop（Phase B 唯一新装 non-extractable；旧装迁移已删除）；见 [计划](../plans/storage-crypto-sdk-plan.md) / ADR 0053 / [四端覆盖矩阵](../shared/sign-four-end-coverage.md) |
| 风控模块 SDK                       | **登记（不立项）**                 | 行为风控需求 + 隐私评审通过；客户端只是信号，判定仍在服务端                                                                                                                                                                                                                                       |
| 全量 transport / storage 抽象      | **不做**                           | `@walnut/http` 已给机制层；fetch / axios / wx / Keystore 差异真实；只为统一而统一会造出低价值大框架                                                                                                                                                                                               |
| Session Replay / 全量行为埋点扩大  | **暂缓**                           | 先完成 L1 隐私审计（含现有 Sentry Replay 的 mask / 采样）；无明确排障需求不做                                                                                                                                                                                                                     |
| 用户反馈附带本地日志包             | **登记**                           | 有用户反馈渠道与隐私流程后；参考本地优先 + 触发式上报思路                                                                                                                                                                                                                                         |
| 日志平台 / 看板采购                | **暂缓**                           | 先自建薄 ingest + 现有 Sentry；数据量或运营需求证明不足时再评估                                                                                                                                                                                                                                   |

## 5. 未决决策（需 lead / 所有者拍板）

1. ~~**40122 终态语义**~~ **已裁决（2026-12-19）**：admin 与 miniapp / mobile 对齐为 capability-denied（保留会话、只拒本次请求）；admin 已删除 `overrides.ts` 的 legacy override，canonical 终态集合 = 40121/40123/40124；旧回滚拦截器（`USE_LEGACY_INTERCEPTORS=true`）经 `LEGACY_*` 保留 40122 legacy 终态 + revoke 窗口。详见 ADR 0052 追记 / 台账 §11。
2. **包名 / 位置**：已落地并登记：`@walnut/request` @ `packages/business/request`、`@walnut/auth-sdk` @ `sdk/auth`、`@walnut/crypto-sdk` @ `sdk/crypto`、`@walnut/storage-sdk` @ `sdk/storage`（[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)）；`logging` 候选未创建。避开 ADR 0001 反对的 `core` / `shared`；后续新增包仍按 SDK 目录组 README 的登记面执行。
3. **ADR 0051**：已以 [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（`Proposed`）登记边界；**2026-12-19 签名 SDK 试点已实现（部分修订 Decision 5）；ADR 0052 / 0053 部分取代其 Decision 1 / 2 的落地路径并记录四包落地**；`Status` 仍 `Proposed`（日志 L1+ 未开工；通用认证框架不做）。
4. **L1 排期与 owner**：L1 是隐私止血小 PR；认证 SDK 已以 `@walnut/auth-sdk` 落地（A1 的 `auth-flow` 不再另起），日志线仍未开工。两条线都不应对业务做「大改」。
5. **日志采集边界**：是否采集假名化 `userHash` / `sessionHash` / `deviceHash`、匿名登录前事件、保留期与删除、隐私声明 / 同意；建议默认最小化 + 法务确认（详见日志路线图 §7）。
6. **Sentry Replay / Tracing 保留**：现有 `tracesSampleRate: 1.0`、Replay 10% / 错误 100% 的成本与合规需 owner 复核；若不能证明安全，先关闭或大幅采样。
7. **A2 刷新协调器是否必须三端统一**：由 `@walnut/auth-sdk` 统一提供刷新单飞 / 版本 / 签名材料协调，三端已接；`40102-rotate` 宽限重试保持端语义（admin 60ms 一次；miniapp / mobile 无宽限）；真实多标签已证 60/60。剩余差异（restore / classifier / 显式 clearAuthSession）由 adapter 显式传入，不强行写死统一。
8. **A3 / 认证 SDK / 存储加密 / 风控是否立项**：签名、crypto、storage、auth 四个 SDK 已落地（ADR 0053）；A3（OPAQUE 全流程编排）仍登记；风控 SDK 仍不立项；日志 L1+ 未开工。RSA 旧装迁移已按用户口径删除；旧拦截器退役、真机验证 / mobile kid 轮换待后续批次（DevTools / AVD 真实端已补）；四端 RSA 覆盖与缺口见 [四端覆盖矩阵](../shared/sign-four-end-coverage.md)。

## 6. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **认证模块**：[权限与认证（Auth）路线图](./auth.md)（§2.8 客户端认证编排 SDK）。
- **日志**：[日志与可观测 SDK 路线图](./logging-sdk.md)（收集 / 整理 / 脱敏 / 上传与四端适配）。
- **各端**：[浏览器端](./admin-web.md) ｜ [桌面端](./desktop.md) ｜ [移动端](./mobile-app.md) ｜ [小程序](./miniapp.md)。
- **判据 / 决策**：[ADR 0001 包命名](../adr/0001-package-naming.md) ｜
  [ADR 0035 platform-any 纯度](../adr/0035-platform-any-purity-admission.md) ｜
  [ADR 0037 组件下沉判据](../adr/0037-component-sinking-criteria.md) ｜
  [ADR 0041 HTTP 上收](../adr/0041-http-uplift-to-platform-any.md) ｜
  [ADR 0039 多端选型](../adr/0039-multi-end-client-selection.md) ｜
  [ADR 0051 客户端 SDK 下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md) ｜
  [ADR 0052 业务请求层与 business 目录组](../adr/0052-client-business-request-layer-and-business-group.md) ｜
  [ADR 0053 客户端 SDK 四包落地](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)。
- **相关计划**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)、
  [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)、
  [存储 / 加密 / 密钥 SDK 计划](../plans/storage-crypto-sdk-plan.md) · [行业调研](../industry-research/storage-crypto-sdk-research.md)。
- **证据留痕**：2026-12-18 夜间 task-7（可行性报告与行业调研在 gitignored 的 `verification-artifacts/`，不入库）；
  Round2 的签名 SDK / CORS / mobile step-up 证据见同目录 `reports/sign-sdk-round2.md`、`cors-sign-headers-round2.md`、
  `mobile-defects-round2.md`、`qr-trust-round2.md`；Round3 证据见 `verification-artifacts/2026-12-19-round3/reports/`
  （`request-layer-implementation.md`、`e2e-round3-web.md`、`e2e-round3-desktop.md`、`e2e-round3-mobile.md`、
  `e2e-round3-miniapp.md`、`sign-headers.md`、`crypto-prefixes.md`、`storage-crypto-summary.md`、`final-round3-summary.md`）；
  Round4 证据：`crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`auth-sdk-implementation.md`、
  `auth-sdk-miniapp-mobile.md`、`web-rsa-nonextractable.md`、`policy-40122-replace.md`、`real-boundary-integration.md`、
  `qr-album-e2e.md`、`e2e-round4-miniapp.md`、`e2e-round4-mobile.md`、`final-round4-summary.md`。
