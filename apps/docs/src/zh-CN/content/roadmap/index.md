# 路线图总览（共享大纲）

> **定位**：跨载体的**中长期路线图入口**。回答「每个载体做什么、共享层还差什么、先后与依赖」；
> 不替代实施计划（批次 / 任务 / 验收细节）与调研篇（选型论证）。
>
> **与其他章节的分工**：
>
> - [行业调研](../industry-research/)：为什么选这条路（证据、对比、外部资料）
> - [计划与设计](../plans/auth-full-chain-delivery-roadmap.md)：当前正在执行 / 已拍板的批次与验收口径
> - 路线图（本章）：跨批次的方向、优先级、依赖与暂缓项
> - [评审](../review/backend/index.md)：对现状的独立审查与问题清单
> - [ADR](../adr/)：已经拍板且长期有效的架构决策
>
> **状态口径**：`已完成` / `进行中` / `计划` / `暂缓` / `登记`（暂不实施，保留触发条件）；
> 证据不足时加限定词 `已完成（自动化；真机证据待补）`，不把「代码已落地」写成「真机已验收」。
>
> **维护方式**：阶段状态变化时同时更新载体页与本页；技术细节引用计划 / 评审 / ADR，不在这里复制。

## 0. 先读：realm 与 clientType 是两个维度

- **realm 是账号域 / 权限域**（`admin` / `app`），不是端类型。它回答「这个账号属于哪套权限模型」，
  不回答「用户从哪个客户端进来」。
- **clientType 是载体 / 传输形态**（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`），
  决定请求通道、签名 / CAP 策略、RT 交付方式与审计标签。K7c 起只有这四个值；旧的
  `admin-mobile` 已完全移除，不是合法值。
- **目标形态：一个载体一份客户端、一个载体一份路线图。** 不为「管理员端」和「客户端」各做一个包，
  也不为同一载体维护第二套 UI、路由与发布链。
- **目标形态下 realm 由登录账号决定**，不由载体或构建形态决定。这项能力是 **K7「账号定 realm」**：
  **已完成** —— K7a（契约 + 登录 / 会话权威）、K7b（策略 / 守卫 / 义务）与 K7c（放开
  miniapp / mobile-app 的 admin realm、MFA / 扫码、移除 admin-mobile）都已完成（K7c 为
  自动化完成，真机 / DevTools 证据待补）；设计真源见
  [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。三段依赖为
  **K7a 契约 + 登录 / 会话权威 → K7b 策略 / 守卫 / 义务 → K7c 放开 admin realm、移除 admin-mobile**；
  客户端单载体化已完成；服务端 `admin-mobile` 已删除（无兼容层）。
- **登录页不让用户选 realm**：登录页只提供账号标识与登录方式；realm 由账号在服务端决定。
  **2026-12-16 已实现（ADR 0043）**：`admin-web` 与 `admin-desktop` 都同时承载 `admin` + `app`
  两个 realm；登录页保留按登录方式独立的既有表单，不重构成单一自动识别输入框。
- **现状（客户端与服务端都已单载体化）**：`apps/mobile-app` 只产出 `mobile-app` 一种客户端
  （`VITE_MOBILE_APP_TARGET` 已删除）；服务端 `admin-mobile` 载体、策略行、签名通道、e2e suite
  都已删除，统一 `mobile-app` / `admin-native`。小程序与手机 APP 的管理员账号走 OTP + MFA，
  可确认 admin-web 二维码；**2026-12-16 已实现**：扫码改为中立票 + 同域确认，app 会话可确认 app 域票；
  跨 realm 确认仍禁止；**2026-12-16 新波次**：小程序经 WXWebAssembly 全量接入 `cap-wx` 标准 CAP 与统一
  OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI），CAP 等价例外与 2027 门禁移除（例外登记表
  为空），DevTools 闭环通过，iOS / Android 真机兼容性待人工（ADR 0044）。

## 1. 载体表

| 载体                  | 包 / 目录         | 客户端形态（clientType）                    | 账号域（realm）                  | 路线图                     | 状态   |
| --------------------- | ----------------- | ------------------------------------------- | -------------------------------- | -------------------------- | ------ |
| 浏览器端（admin-web） | `apps/admin`      | `admin-web`                                 | 双域 admin + app（已实现）       | [浏览器端](./admin-web.md) | 进行中 |
| 桌面端（desktop）     | `apps/desktop`    | `admin-desktop`                             | 双域 admin + app（已实现）       | [桌面端](./desktop.md)     | 进行中 |
| 移动端（mobile-app）  | `apps/mobile-app` | `mobile-app`（唯一；`admin-mobile` 已删除） | 由账号决定（admin 需 OTP + MFA） | [移动端](./mobile-app.md)  | 进行中 |
| 小程序（miniapp）     | `apps/miniapp`    | `miniapp`                                   | 由账号决定（admin 需 OTP + MFA） | [小程序](./miniapp.md)     | 进行中 |

> 新增载体时，在 `apps/docs/src/zh-CN/content/roadmap/` 下新建 `<carrier>.md`，并更新本表与侧边栏。
> 没有真实基线、阶段与依赖的载体不要预建空页。移动端本轮不做商店发布，真机验收见
> [mobile-app 真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)。

## 2. 共享层

共享层不单独占一份载体路线图，但它是各载体阶段的硬依赖；改动共享层必须按「所有载体零回归」验收。

| 共享面      | 负责什么                                                                                                                | 现状                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 真源 / 证据                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth 内核   | realm / clientType 判定、AT / RT 与会话、MFA、扫码 login intent、设备密钥与摘要签名、跨 realm 拒绝                      | K0–K6 已完成；K7a / K7b / K7c 已完成（K7c 自动化；真机 / DevTools 证据待补）；扫码 Q0–Q3、桌面快捷登录 H/D 主路径已落地；2026-12-16 双域 / 统一 OPAQUE（仅 `opaque-v1`）/ 中立 QR / 四端标准 CAP（含 miniapp `cap-wx`）/ Policy Center v1 后端 + Admin UI + `app_setting` 迁移 / env 治理 Phase 0–2 已实现并本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次 `55c65056..cef6ef77`，其后含清理、文档与新波次，详见 git log）；DevTools 闭环通过，真机待补；**2026-12-17 收口**：AU-01..04 架构收敛、TOTP / app 账号互联 / app MFA / 资料扩展、多实例工程前置、桌面 D4b 已实现（修复波次前基线）；三端手工证据见[三端手册](../monorepo/three-end-closed-loop-verification.md) §8；真机 / OS / LNA / 多副本部署 / 30 天生产观察为外部发布门禁；最终验证（定向分批，修复前基线）已完成，2026-12-17 复审修复波次已完成（本地未提交）且修复后自动化最终门禁通过，push / CI 待执行 | [Auth 路线图](./auth.md)、[K7 计划](../plans/auth-realm-from-account-plan.md)、[realm 计划 §12](../plans/auth-realm-capability-unification-plan.md)、[最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)、[app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md)、[env 治理计划](../plans/backend-env-config-governance-plan.md) |
| 共享契约    | realm / clientType 联合类型、错误码、扫码路由、桌面固定端口与签名域、OpenAPI 生成物、类型化策略声明（`auth-policy.ts`） | 已落地并由快照测试守护                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `packages/platform-any/contract/src`                                                                                                                                                                                                                                                                                                                                    |
| 测试基建    | 真实 server 子进程 + 真实 HTTP + 隔离 PG / Redis + 全链矩阵                                                             | T 已完成；T2 自动化部分完成；真机 / DevTools / 桌面人工证据待补                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | [全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)                                                                                                                                                                                                                                                                                                        |
| 发布 / CI   | desktop NSIS 安装器与更新元数据、Android debug APK 资产、文档站构建与门禁                                               | 已接线；桌面真实更新链待首发 tag 验证，移动端商店签名未做                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `.github/workflows/release.yml`                                                                                                                                                                                                                                                                                                                                         |
| 文档 / 决策 | 路线图、计划、ADR、评审与夜间留痕的口径                                                                                 | 活跃维护；ADR 0039 / 0040 / 0042 约束多端与桌面形态；2026-12-16 ADR 0043 / 0044 / 0045 / 0046 已登记实施状态与残余项（realm 能力矩阵、miniapp 全量接入、Policy Center v1 后端 + Admin UI、env 治理）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | [ADR 索引](../adr/index.md)                                                                                                                                                                                                                                                                                                                                             |

### 2.1 客户端共享层（2026-12-19 Round5：四 SDK 已审计加固；request 三端已接；日志未开工）

> 四端技术栈不同；可下沉的是**请求 / 业务编排、纯决策与端口**，路由构造、UI、传输实现、存储 / 加密 / 密钥策略留端或分线规划。
> **2026-12-19 Round4**：四个 SDK `@walnut/sign-sdk` / `@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk` 已落地；
> `@walnut/request` 已接 admin（`./axios`）/ mobile-app（`./fetch`）/ miniapp（runtime + axios 胶水）；Web 主密钥 non-extractable（Phase A）已启用、
> 设备 RSA Phase B **Round5 起只有新装 non-extractable 唯一路径**（旧装迁移 / 开关 / 旧 PEM 双读已删除）；**RSA 只在 Web / Desktop**，miniapp / mobile 走 native `signKey`（[四端覆盖矩阵](/content/shared/sign)）；`40122` capability / 同端 `replace` 已落地。storage 三端均已接（miniapp / mobile adapter 已并入 `1d90e755`）；**Round4 最终 HEAD 真实端已补**：miniapp（DevTools）auth-wasm 1/1、capture 10/10、v1 12/12、native verified 29、storage v2 keyring 迁移（并修复 keyring `not found` 真实 bug `bfd5b2b0`）；mobile（AVD）重打 APK 冷设备全链路 PASS + 旧 APK 兼容 PASS（**均为模拟器，非真机**）；仍待：日志线、真机、miniapp 40122 真 DevTools 注入。详见
> [四端客户端 JSSDK 路线图](./client-sdk.md)、[日志与可观测 SDK 路线图](./logging-sdk.md)、
> [存储 / 加密 / 密钥 SDK 计划](/content/shared/sign)、[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) 与 [行业调研](/content/shared/sign)。
>
> **2026-12-19 Round5 摘要（含追补，HEAD `aea31caa`）**：四 SDK 独立审计（sign / crypto 无 P0/P1；storage P0-1 + P1-1/2 已修；auth P1-1~4 已修）；**auth P1-5 已落地**（`5d16f00f`：`@walnut/request/refresh-policy`；auth-sdk 只留机制；40102-rotate 重试 / 失败清态归 request）；四包统一 tsdown 打包（ESM / CJS / `.d.ts` / IIFE / 混淆单行 `.min.js` / `verify-bundle`，version 0.2.8，`ec1c561e`）；storage Web adapter 迁 `@walnut/client`（`af240b4d`）；85 码错误码矩阵（`f276dbf4`）；RSA 去旧装（`479026ec`，**不是四端都 RSA**）；**RSA R1 已落地**（`2d0f8b16`：3 个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；miniapp / mobile → 40122；R1b 候选 `/auth/keys`、`/shared/ali/sts`）；35 张截图 + 3 段录屏（miniapp 未录）。逐项见 [Round5 四 SDK 独立审计与加固摘要](/content/shared/sign)；**仍保留**：`restore()` 机制 / `SessionEndReason` 词表、A7 跨实例锁、R1b / R2–R4、旧 APK 升级 E2E、真机、miniapp 录屏、旧拦截器、日志 L1+。**追补后 `pnpm test` 40/40**（request 8 / 181、auth-sdk 7 / 73、server 3631 / 6 skipped）。
>
> **2026-12-19 Round6 摘要（最终 HEAD `fa6d86a3`）**：native 四端 browser-only（crypto-sdk `RsaProvider` + 纯 JS fallback；miniapp / mobile 设备 RSA + PoP + `/aes-key`；旧 `signKey` 退役）；**`exportKey` 统一为客户端加密根**（服务端不签发；旧 `sessionDataKey` / `sessionExportKey` 移除；`sessionKey` 仍为签名根）；R2 PoP / R1b 同 controller 跨 realm（`/auth/keys` → `app:shared:vendor:keys`，默认拒绝）/ R4 锁屏 strict；auth P2 已清（A7 跨实例 refresh 共享、`restore()` 移出、`SessionEndReason`、15s timeout、MFA RT、mobile 清态走 SDK）；storage `.bak` / `.anchor` / 轮换接线 + 旧 v0.2.8 APK → 新桥接 AVD 升级 E2E PASS（升级后需重验 TOTP；CAP 未覆盖）；error P2（40118 锁定页、40119 `StepUpPort`、40100 三端 `business`、notify 3s 去重）；签名 v2 调研 / 计划 / ADR 0054（Proposed，未实施）。`pnpm prepush` **40/40（202.9s）**、`pnpm test` **40/40**（server 363 files / 3659 passed / 6 skipped；admin 56 / 494；miniapp 66 / 665；mobile 44 / 447；request 10 / 196；auth-sdk 8 / 77；sign-sdk 7 / 78；crypto-sdk 7 / 91；storage-sdk 4 / 52；client 22 / 130）。逐项见 [Round6 实现摘要](/content/shared/sign)；**仍未做**：真实 DevTools / 真机 / 真实后端全链、R2-B、app realm 授权拍板、mobile 真 Keystore RSA / kid 轮换、旧拦截器退役、miniapp 录屏、日志 L1+。
>
> **2026-12-20 Round7 追记（已落地，收口 `b6c56772`；详见 [Round7 实现摘要](/content/shared/sign)）**：**Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 **UA** / `ticketId`；wire body SHA-256；Round7 时点默认 `dual` + 高敏清单（Round8 起 `required`）；四端全量 + 匿名单因子）、**一次性 step-up ticket**（40119 → `/security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 原子消费；旧 15 分钟 `sensitive_op:*` 下线）、**响应签名**（`X-Response-Sign` + 共享白名单 + `no-store` + 客户端 fail-closed 40099）、**R2-B**（旧钥 proof；reset 只认 fresh-login / 内联凭据，不读旧 grant）、**旧签名退役**（`/security/sign/miniapp/key` 40400；旧拦截器 / `SIGN_CREDENTIALS` 删除）已实施。
> 同日新增并保留（**未实施、不是必选**）：[四端 SDK 架构与 Sign v2 数据流](/content/shared/sign)（已改为实现事实）、[P1/P2 与长期路线](/content/shared/sign)（per-session 非对称 / mTLS / 开源自托管 / R1b 权限范围，**待用户拍板 / 条件触发，不是必选**）、
> [DPoP 计划](/content/shared/sign)（**Round8 决策：A 暂不立项；B′ refresh-token-only 条件触发、不排期**，AT 仍 Bearer、不改 X-Sign v2）、
> [RFC 9421 迁移计划](/content/shared/sign)（**Round8 决策：A 暂不立项；Profile 迁移条件触发、不排期**；先 profile + 双读 PoC）、
> [开源自托管反滥用调研](/content/shared/sign)（**不做云端第三方**）。长期路线详见 [client-sdk §3.3 / §4](./client-sdk.md) 与 [长期路线](/content/shared/sign)。
> **2026-12-20 Round8 收尾**：默认 `SIGN_V2_MODE=required`（v1 sunset）、SEC-5（nonce 验签后记录 + `/security/sign/challenge` 20 次 / 60s / IP 限流）、OTP-only 改密 reauth ticket 等价 proof（仅 `change-password/finish`，且仅账号无可用 step-up 方式时）、sign / 响应签名指标；P1 其余项仍未做，见 [Round7 实现摘要 §13](/content/shared/sign)。
>
> **2026-12-20 Round12 追记（工作区 WIP，未提交 / 未发布）**：**每会话 P-256 v3（`sk1-`）与 pre-auth B2（`pk1-` / `v3-pre`，仅 admin / desktop 未登录；native 未登录 sign-free）已落盘**；`@walnut/session-key-sdk` 已建包并由 admin / miniapp / mobile 消费；`@walnut/crypto-sdk` 增 P-256（WebCrypto + noble 纯 JS）；`@walnut/request` 增 40125–40129；服务端新增 5 个 session-key 端点与 v3 / v3-pre 验签。**`SIGN_V3_MODE` 默认 `off`，v2 仍是生产默认；未切 `required`、未发布。** 独立 review 发现 3 P1 + 4 P2（V3R-01…07，含 MFA-pending 只看 `mfaVerified`、rotate `40127` 误终态、歧义丢私钥），**7 项中 5 项已修（V3R-01 服务端 / 03 / 04 / 05 / 07）；V3R-02 请求层 / admin、V3R-06、V3R-01 客户端 helper 在途（task-110）；preauth 客户端（task-106）已交报告（真实 WebCrypto + 真实 HTTP 3/3，无真实浏览器 E2E）**；**`@walnut/device-identity-sdk` 仍未建包（设计）**，legacy 清理 / SDK 四端全量迁移仍未做。另交付只读运维总览 `GET /app/monitor/ops/overview` + 服务监控页区域（零 seed、复用 `app:monitor:server:system`）。真机基线为 v3 前 HEAD `8fb49160`：Web 11/11、risk 3/3、miniapp 真实 DevTools R2-B（暖会话自动导航未触发）、mobile AVD 6/6；**无 v3 真运行端 E2E**；miniapp 压缩产物 boot 失败（task-105 修复中）。详见 [Round12 验证快照](../monorepo/round12-v3-preauth-validation.md)。

| 线                     | 范围                                                                                                                                  | 现状（2026-12-19 Round3）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 真源                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 业务请求层（Track R）  | 响应码策略 / 重试预算 / 单飞 / 陈旧守卫 / 40102-rotate / 40122（canonical capability）；不是 SDK                                      | **已落地；三端接入**：`@walnut/request` @ `packages/business/request`；admin `./axios`、mobile `./fetch`、miniapp runtime + axios 胶水；旧 admin / miniapp 拦截器保留回滚窗口；真实多标签 40102 / 40011 / 40122 = **60/60**；Web 28/28、Desktop 18/18 + 12/12（Round3）；`40122` 已裁决 capability 保留会话、同端默认 `replace`；**Round5**：`DEFAULT_CODE_POLICY` 39 → **85** 码全覆盖 + [决策矩阵](../backend/permissions/error-code-matrix.md)、`isRotateRaceError` 迁入（`f276dbf4`）；**追补 `5d16f00f`**：新增 `refresh-policy`（`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`），40102-rotate 重试 / 失败清态归本层；auth-sdk 只留机制                                                                                                                                                                                                     | [client-sdk §3.4](./client-sdk.md)、[ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)、[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) |
| 认证编排（Track A）    | 会话 / 刷新 / 签名材料编排、守卫决策、认证事件；**40122 口径已裁决**                                                                  | **`@walnut/auth-sdk` 已落地；admin / miniapp / mobile 三端接入**；不拥有错误码表 / revoke，`endSession` 单飞留 request；A0 调研完成；A1 不再另起 `auth-flow` 包；A2 session 已由 auth-sdk 承接、guard 留端；A3 登记；`40122` capability、同端 `replace` 默认已落地；**Round5 审计**：P1-1~4 已修；**P1-5 已落地**（`5d16f00f`：重试 / 失败清态 / cookie 空 RT 迁 `@walnut/request/refresh-policy`；三端组合根包装 refresh；auth-sdk 只留机制）；`restore()` 留作机制无生产调用、`SessionEndReason` 词表 / A7 等 P2 未做                                                                                                                                                                                                                                                                                                                                               | [client-sdk](./client-sdk.md)、[auth §2.8](./auth.md)、[Round5 审计摘要](/content/shared/sign)                                                                                                |
| 日志可观测（Track L）  | 采集 → 整理 → 脱敏 → 缓冲 → 上传 → 服务端采集 / 保留 / 运营；四端适配                                                                 | L0 调研完成；L1 Sentry 隐私收紧 + 凭证日志门禁计划（P0）；L2 核心 + Web 采集计划；L3 服务端 ingest 计划；L4 四端适配计划；L6 登记；未改业务代码                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | [logging-sdk](./logging-sdk.md)                                                                                                                                                               |
| 签名 / 风控（Track S） | 边界线：签名原语已收口 `@walnut/sign-sdk`；风控仍不造 SDK                                                                             | **已落地**（`packages/platform-any/sdk/sign`）：native 会话签名 + admin 纯签名原语；Round3 native 头收敛为 `X-Sign: v1.<kid>.<hmac>` + `X-Nonce` + `X-Timestamp` 三头、服务端双解析；mobile 新 APK 冷设备全链路 + legacy 兼容 PASS、miniapp auth-wasm 1/1 + capture 10/10 + v1 12/12；**风控 SDK 仍不立项**，服务端 CAP / 设备 / Risk 守卫与 Policy Center 维持边界                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | [client-sdk §3.3](./client-sdk.md)                                                                                                                                                            |
| 存储 / 加密 / 密钥 SDK | `@walnut/crypto-sdk`（无状态机制）/ `@walnut/storage-sdk`（记录 v2 / AAD / keyring / rotation 核心；Web adapter 在 `@walnut/client`） | **已落地（Round4 / Round5）**：crypto 仅 admin / Web 真实消费（用户批准例外）；storage Web / admin 已接（主密钥 non-extractable + 旧数据迁移；**Web adapter 迁 `@walnut/client/persistent/storage-vault`**）；RSA Phase B 只有新装 non-extractable 唯一路径（Round5 删除旧装迁移 / 双读 / 开关）；storage 三端已接（miniapp 记录 v2 / keyring / AAD；mobile Keystore + 规范 AAD；`1d90e755`）；**Round5 审计修复**：storage P0-1（mobile AAD 失败不再清空）+ P1-1/2（admin 坏值自愈、miniapp 空 keyring fail-closed）；**最终 HEAD 真实端已验**（miniapp DevTools：keyring 230 B、v1→v2 迁移；mobile AVD：AAD 14/14；修 keyring `not found` bug `bfd5b2b0`）；`extractable` Phase A 已做、真机未做；**RSA 只在 Web / Desktop**（**R1 已落地**：3 端点收窄 Web / Desktop；**R1b 候选** `/auth/keys`、`/shared/ali/sts`；R2–R4 见[四端覆盖矩阵](/content/shared/sign)） | [计划](/content/shared/sign)、[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)、[行业调研](/content/shared/sign)、[审计摘要](/content/shared/sign)                |

## 3. 端级路线图导航

- [浏览器端（admin-web）](./admin-web.md)：admin + app 双 realm 的 Web 入口（已实现）；统一 OPAQUE、
  扫码登录 / realm 感知确认页、`AppSelfService` 自助页；C 端独立 Web 站点暂不做（ADR 0043）。
- [桌面端（desktop）](./desktop.md)：Electron 薄壳、固定端口 loopback、深链、设备密钥、
  summary / 原生确认与发布；admin + app 双 realm（已实现）与标准 CAP（ADR 0043 / 0044）。
- [移动端（mobile-app）](./mobile-app.md)：Capacitor Android；客户端单载体化已完成、服务端
  `admin-mobile` 已删除（无兼容层）、安全存储已完成（真机 Keystore 证据待补）、管理员 OTP + MFA
  与 app 会话扫码确认已放开、统一 OPAQUE / 标准 CAP 已实现、内部 debug APK；**Round4 最终 HEAD 重打 APK + AVD 冷设备全链路 PASS**（旧 APK 兼容 PASS；真机 Keystore / 指纹启用 / 真机验收待补）；
  本轮不做商店发布，真机验收见 [验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)。
- [小程序（miniapp）](./miniapp.md)：weapp-vite / wevu；OTP / openid、统一 OPAQUE（WXWebAssembly
  `opaqueClient:true`）、管理员 OTP / OPAQUE + MFA 与扫码确认、标准 CAP（`cap-wx`）、旧密码页已移除、
  `admin-mobile` 已移除；CAP 等价例外与 2027 门禁已移除（例外登记表为空）；**Round4 最终 HEAD DevTools 重跑通过**（auth-wasm 1/1、capture 10/10、v1 12/12、native verified 29、signout 1×200；修 storage v2 keyring `not found` 真实 bug `bfd5b2b0`），iOS /
  Android 真机兼容性待人工（ADR 0044）。
- [权限与认证（Auth）](./auth.md)：模块路线图；K 重构、app realm 登录、扫码、桌面快捷登录的
  统一批次与依赖；2026-12-17 工程收口（AU-01..33 关闭；三端手工证据已记录；外部发布门禁未执行），
  见 [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)。
- [四端客户端 JSSDK](./client-sdk.md)：业务请求层 / 认证编排 / 日志可观测 / 签名与风控边界；**2026-12-19 Round4**：
  sign / crypto / storage / auth 四个 SDK 已落地；`@walnut/request` 三端接入；日志未开工；含可下沉 / 不可下沉清单与不做清单。
- [Round5 四 SDK 独立审计与加固摘要](/content/shared/sign)：审计 P0/P1/P2、已修 / 未修、四包打包与版本、分层移动、85 码错误码、RSA 四端、截图与视频入口；**已含追补**：auth P1-5（`5d16f00f`）与 RSA R1（`2d0f8b16`）已落地，剩余见审计页 §8。
- [Round6 实现摘要](/content/shared/sign)：native RSA / 四端 browser-only、`exportKey` 客户端加密根、R1b realm、R2 PoP、R4、auth P2、storage 旧 APK E2E、error P2、签名调研 / ADR 0054。
- [存储 / 加密 / 密钥 SDK 计划](/content/shared/sign) · [行业调研](/content/shared/sign)：
  Round4 已实施（crypto / storage / auth + Web 迁移 / RSA 灰度）；两层加密、两层密钥、分期与未做清单；[F-09 大文件清单](../plans/f09-large-files-inventory.md) 同批落 tracked。
- [日志与可观测 SDK](./logging-sdk.md)：四端日志与错误上报（采集、整理、脱敏、缓冲、上传、服务端采集 / 运营）；
  含 Sentry v11 隐私审计、事件模型、隐私基线与 L0–L6 阶段。

## 4. 状态口径

| 状态                           | 判据                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| 已完成                         | 代码与自动化门禁通过，且该阶段要求的真实链路证据已齐                                |
| 已完成（自动化；真机证据待补） | 代码与自动化通过；真实设备 / DevTools / Electron 人工验收尚未留证，不能用自动化代替 |
| 进行中                         | 已有代码或批次在途，但阶段验收未闭合                                                |
| 计划                           | 目标、依赖与验收已明确，尚未开工；依赖未满足时不得提前开工                          |
| 暂缓                           | 明确不做当前阶段，但保留触发条件；触发条件不成立时不要重新排期                      |
| 登记                           | 长期方向，暂不排期；只在有真实需求时升级为「计划」                                  |

`待建` 不再是路线图状态：载体页未建时先在载体表登记，建好后把「待建」替换为页面链接。

## 5. 暂缓项与触发条件（跨载体）

| 项                                              | 处置                                     | 触发条件 / 说明                                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K7「账号定 realm」                              | 已完成（K7a / K7b / K7c；K7c 自动化）    | K7a 契约 + 登录 / 会话权威（零用户可见、无 DB 迁移）→ K7b 策略 / 守卫 / 义务 → K7c 放开 admin realm 与移除 admin-mobile；三段都已落地，`miniapp` / `mobile-app` 的管理员账号走 OTP + MFA；DevTools automator 已补（10/10，含扫码 mock）；真机（相机 / 相册 / 原生扫码 UI / 权限弹窗）证据待补 |
| `admin-mobile` clientType 收敛                  | 已完成（K7c 移除）                       | **完全移除，不做兼容层 / 老会话兼容**；统一 `mobile-app`；开发阶段直接删，不保留过渡；审计历史值保留但不再签发                                                                                                                                                                                |
| MFA 第一因子偏差                                | 登记（已知实现偏差）                     | 第一因子仍先签发 AT / RT（`mfaVerified=false`），业务端点由 MFA guard 拦截（40115）；「未完成 MFA 不签发 AT / RT」尚未闭合，见 [K7 计划 §7.5.1](../plans/auth-realm-from-account-plan.md)；非越权，后续认证加固批次处理                                                                       |
| 桌面 Electron smoke 隔离                        | 登记                                     | `apps/desktop/test/smoke` 当前使用本机 dev PG / Redis，并会给账号绑定 MFA（TOTP secret 落 `.smoke/`），不能作为 CI / 本地自动证据；需补隔离 profile（独立 PG / Redis 与测试账号）后再纳入自动化；OS 深链 / 原生确认 / 托盘仍人工验证                                                          |
| C 端 Web（app realm 独立站点）                  | 暂缓                                     | 出现真实的 app realm Web 产品入口需求（含 Q-App 的生产入口）；当前仓库没有 app realm 生产 Web 站点                                                                                                                                                                                            |
| iOS / App Store / 正式签名                      | 暂缓                                     | Apple 开发者账号、macOS 构建资源与商店资质到位；当前只做 Android debug APK                                                                                                                                                                                                                    |
| 移动端端侧安全存储                              | 已完成（客户端；真机 Keystore 证据待补） | 自研 Capacitor 插件 + Android Keystore AES-256-GCM，fail-closed；真机解密 / 重启恢复证据待补                                                                                                                                                                                                  |
| 小程序后端独立 module / 多端统一菜单            | 登记                                     | 现有菜单投影与 page registry 无法满足页面 / 导航配置需求时                                                                                                                                                                                                                                    |
| Q4 SSE 推送                                     | 正式 won't-do（O-19）                    | 轮询 P0 已满足功能 / 安全；事件总线已就绪但无强体验需求，未来另立项；见 [Auth 路线图](./auth.md)                                                                                                                                                                                              |
| D4b loopback 探测 UI                            | 已实现（2026-12-17，ADR 0049）           | 显式点击触发的渐进增强 / 诊断 / 兜底页修复已落地；真实 Chromium / Windows LNA 弹窗、OS 深链 / SmartScreen 仍是人工发布门禁（AU-22），不声称已验收                                                                                                                                             |
| 微信高级生态（开放平台网站应用 / Web OAuth 等） | 已取消                                   | 不恢复；基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认开关控制                                                                                                                                                                                                                   |
| app realm 用户确认 admin-web                    | 不做（跨 realm）                         | 不打开；K7 只解决「管理员账号登录小程序后成为 admin realm 客户端」，不改变 app 用户不能确认 admin-web 的边界                                                                                                                                                                                  |

### 5.1 客户端 SDK 相关暂缓项（2026-12-18）

| 项                                                | 处置                                                                 | 触发条件 / 说明                                                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全量 auth-core 重写 / 通用认证框架                | **不做（或长期登记）**                                               | 出现新端 / 新登录协议且现有边界无法承接；只做 A1 / A2 的纯决策与端口编排                                                                                       |
| 通用事件总线包                                    | **不做**                                                             | 认证事件用 typed callback / 端口；日志订阅 auth 事件，不反向依赖                                                                                               |
| 路由构造 / 动态路由 / 整链守卫下沉                | **不做**                                                             | 各端运行时不同；只共享认证边界纯决策                                                                                                                           |
| 请求签名 SDK / 风控模块 SDK                       | **签名 SDK 已试点落地（2026-12-19）；风控模块 SDK 仍登记（不立项）** | 签名只收口 canonical 组装 + HMAC + 协议头（`@walnut/sign-sdk`，见 [客户端 JSSDK 路线图](./client-sdk.md) §3.3）；行为风控需求 + 隐私评审；服务端仍是安全判定方 |
| OPAQUE 全流程编排 / 风控实现统一                  | **登记**                                                             | A1 / A2 稳定后重复成本仍高，或新端 / 新流程出现；加密 / WASM 留端；签名原语已单独试点                                                                          |
| Session Replay 扩大 / 全量行为埋点 / 产品分析平台 | **暂缓 / 不做**                                                      | 先完成 Sentry 隐私审计；日志 SDK 不做产品分析；有明确排障或运营需求再评估                                                                                      |

## 6. 与其他文档 / ADR 的关系

- **执行顺序真源**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)（批次、依赖、
  真实验收、回滚、风险）。
- **账号定 realm**：[账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)（K7a / K7b / K7c
  的范围、验收、回滚与 admin-mobile 移除清单）。
- **Auth 模块**：[权限与认证（Auth）路线图](./auth.md)。
- **客户端 SDK**：[四端客户端 JSSDK 路线图](./client-sdk.md) ｜ [日志与可观测 SDK 路线图](./logging-sdk.md)。
- **各端批次 / 实施计划**（它们是计划，不是路线图入口）：
  [桌面端计划](../plans/desktop-app-plan.md)、
  [mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)、
  [小程序路线图（计划口径）](../plans/miniapp-roadmap.md)、
  [自建扫码 + 本机桌面端一键登录](../plans/self-built-qr-device-login-plan.md)。
- **多端与壳形态**：[ADR 0039 多端客户端选型](../adr/0039-multi-end-client-selection.md)、
  [ADR 0040 桌面壳 loopback 集成](../adr/0040-desktop-shell-loopback-integration.md)、
  [ADR 0042 桌面固定端口与设备密钥](../adr/0042-desktop-quick-login-fixed-port-device-key.md)。
- **现状审查**：[认证与权限复审](../review/backend/auth-audit-2026-12-11.md)。
- **留痕**：[夜间任务留痕](../plans/overnight-worklog.md)。

## 7. 载体路线图模板

```text
# <载体>路线图
## 0. 定位与边界
## 1. 现状基线（有代码证据）
## 2. 阶段
### R1 · <目标>（状态）
   目标 / 范围 / 依赖 / 验收
### R2 · <目标>（状态）
### R3 · <目标>（状态）
## 3. 暂缓与触发条件
## 4. 未决决策
## 5. 与其他文档的关系
```

## 8. 维护约定

1. **路线图不写实施批次细节**：批次与门禁在计划与决策日志里；路线图只写阶段目标、依赖、验收与优先级。
2. **不写会腐烂的计数**：包数、端点数、用例数、tab 数等只在门禁记录出现；路线图用判据描述。
3. **暂缓项必须写触发条件**：避免变成永久搁置，也避免在触发条件未成立时重新开工。
4. **不把计划当现状**：代码已有但未验收的写「代码已落地、证据待补」；未设计的写「调研中 / 待设计」。
5. **每次阶段切换同步**：更新载体页状态、本页载体表，并在夜间任务留痕记录提交与门禁。
