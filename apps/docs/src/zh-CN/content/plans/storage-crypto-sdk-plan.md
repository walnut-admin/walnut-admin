# 存储 / 加密 / 密钥 SDK 调研结论与实施计划

> **状态（2026-12-19 Round5）**：**Round4 已实施**——`@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk` 三个包已落地（加上既有的 `@walnut/sign-sdk` 即四 SDK）；Web / admin 已接 crypto + storage（non-extractable vault 主密钥迁移）；storage 的 miniapp / mobile adapter 也已并入（`1d90e755`，合并 `6b8070bc`）；auth 已接 admin / miniapp / mobile；request 已三端接入。**Round5 变更**：按用户口径「开发阶段不考虑 RSA 旧装」，**删除 admin 侧全部旧 PEM 迁移 / 双读 / 显式开关**，设备 RSA 只保留新装 non-extractable 唯一路径（`rsa-key-pair-v2`，无 pending / 无旧 PEM fallback；生成或落盘失败 fail-closed）。**四端覆盖结论**（RSA 只在 Web / Desktop；miniapp / mobile 走 native `signKey`）见 [四端请求签名与字段加密覆盖矩阵](../shared/sign-four-end-coverage.md)。**仍待 / 未做**：真实多标签 / 真实后端 RSA E2E、旧拦截器退役、日志线、真机；一号码 / 指纹调研另见行研页（指纹已做 L1；一号码需外部资质）。**Round4 最终 HEAD 真实端已补**（`e2e-round4-miniapp.md` / `e2e-round4-mobile.md`）：miniapp DevTools 记录 v2 / keyring 230 B / v1→v2 真实迁移（发现并修复 keyring `not found` bug `bfd5b2b0`，单测 59 / 598）；mobile AVD 重打 APK 冷设备全链路 + storage v2 AAD 14/14 + 无明文（单测 38 / 383）；**均为模拟器，非真机**。**用户已批准**四包、Web 密钥迁移、40122 capability 与同端 replace 默认（[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)）。
>
> 本文是 [存储 / 加密 / 密钥 SDK 行业调研](../industry-research/storage-crypto-sdk-research.md) 的工程落点：
> 回答「目标包结构与分层、加密两层、密钥两层、现状缺陷与已修前置、未做项、分阶段路线、测试矩阵、
> 工作量、待用户拍板」。**现行状态以本节 + §1.2 / §6 / §7 的 Round4 标注为准**；Round3 的「未实施」段落仅作历史设计依据。
> 本文是 [存储 / 加密 / 密钥 SDK 行业调研](../industry-research/storage-crypto-sdk-research.md) 的工程落点：
> 回答「目标包结构与分层、加密两层、密钥两层、现状缺陷与已修前置、未做项、分阶段路线、测试矩阵、
> 工作量、待用户拍板」。
>
> **Round4 / Round5 口径（2026-12-19）**：crypto / storage / auth 三包已实现并登记（[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)）；v1 wire / server / DB **未改**；Web 存储从 extractable 主密钥升级到 non-extractable + 记录 v2（Phase A）；设备 RSA 私钥为 Phase B —— **Round5 起只有新装 non-extractable 唯一路径**（旧装迁移 / pending / 旧 PEM 双读 / `WA__DEVICE_RSA_KEYPAIR_V2_MIGRATION` 开关已删除）。详细逐文件证据在 gitignored 的 `verification-artifacts/2026-12-19-round3/reports/`：`storage-crypto-sdk-design.md`（设计）、`crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md`、`web-rsa-nonextractable.md`、`final-round4-summary.md`；Round5 四端覆盖与去 legacy 证据见 `verification-artifacts/2026-12-19-round5/reports/rsa-four-end-coverage.md`；本文不复制全文。
>
> **相关决策**：[ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（客户端 SDK 下沉边界，`Proposed`）、
> [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)（业务请求层，`Accepted`）。
> 本计划**不是 ADR**：SDK 包结构 / 准入例外 / 四包落地与 40122 / 同端替换已由 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) 固化；本文保留设计与分期依据。

> **Round5 审计与加固速览（2026-12-19，追补 HEAD `aea31caa`）**：四包独立审计（sign / crypto 无 P0/P1；storage P0-1 + P1-1/2；auth 5 P1 + 12 P2）；**storage P0-1 已修**（mobile `SecureStore.get` 解密失败不再 `reset()` 清空全部；显式 `clear()`；`b0e5f9df`，AVD instrumentation 7/7）、**P1-1 已修**（admin 单条坏值按缺失重建，`837c953d`）、**P1-2 已修**（miniapp 空 / 截断 keyring fail-closed + 原子写 / `.bak`，`e0fb1d24`）；**crypto 高优 P2 已修**（`8d1a626f`：RSA import profile 2048+/65537、运行时严格类型、RNG 校验、KAT 门控、错误归一、清零；`eb2259da`：跨 realm `Uint8Array`）；**Web adapter 迁出** `@walnut/storage-sdk` → `@walnut/client/src/persistent/storage-vault/`（`af240b4d`）；四包统一 tsdown 打包（`ec1c561e`；version **0.2.8**；ESM / CJS / `.d.ts` / IIFE / 混淆单行 `.min.js` / verify）；**auth P1-5 已落地**（`5d16f00f`：`@walnut/request/refresh-policy`；auth-sdk 只留机制）；**RSA R1 已落地**（`2d0f8b16`：3 个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；miniapp / mobile → 40122；R1b 候选 `/auth/keys`、`/shared/ali/sts`；锁屏 `@DecryptRequest` 不盲目收窄；`x-client-type` 仍是自报）。**仍未做**：旧 v0.2.8 APK → 新桥接完整升级 E2E、miniapp `.bak` 自动恢复、mobile kid 轮换 / 零化 / anti-rollback、真实多标签 + 真实后端 RSA 新装 E2E、R1b / R2–R4、crypto 严格解析 / 大小上限 / contract 元数据、storage 残余 P2。逐项见 [Round5 四 SDK 独立审计与加固摘要](../monorepo/sdk-audit-round5.md) 与 `verification-artifacts/2026-12-19-round5/reports/`（gitignored）。

## 0. 结论速览

1. **业务层放 `packages/business/request` 是对的**（已由 ADR 0052 固化）；SDK 目标态是 **sign + auth + crypto + storage 四个包 + 一个业务层**，不做 `secure-sdk` / `keystore-sdk` / 聚合 facade，不新造 platform tag。
   - **已落地（Round4）**：`@walnut/sign-sdk`（`sdk/sign`）、`@walnut/crypto-sdk`（`sdk/crypto`，无状态机制）、`@walnut/storage-sdk`（`sdk/storage`，记录 v2 / AAD / keyring / rotation 核心；**Web adapter 在 `@walnut/client/persistent/storage-vault`**，Round5 迁出）、`@walnut/auth-sdk`（`sdk/auth`，会话编排；admin / miniapp / mobile 接入）、`@walnut/request`（业务层，三端接入）。
   - **已并入**：`storage-sdk` 的 miniapp / mobile adapter（`1d90e755`：miniapp 记录 v2 / keyring / AAD + v1 双读迁移；mobile native Keystore + 规范 AAD）。
   - **未落地 / 未做**：日志 `sdk/logging`（不在本计划）；真机；miniapp `40122` 真 DevTools 注入。RSA 四端覆盖与「只有 Web / Desktop 走 RSA」的口径见 [四端请求签名与字段加密覆盖矩阵](../shared/sign-four-end-coverage.md)；旧装 RSA 迁移已按用户要求删除，不再作为未做项。storage adapter 的 DevTools（miniapp）与 AVD 重打 APK（mobile）已在 Round4 最终 HEAD 验过（`e2e-round4-miniapp.md` / `e2e-round4-mobile.md`）。
2. **加密两层合理，但切分轴是「机制 vs 策略」**，不是「低风险 vs 高风险」：`crypto-sdk` 只做密码学原语、信封编解码、单步握手与 KAT；哪些端点 / 字段加密、何时加密与签名、40011 / 40012 / 40112 / 40113 的重试预算、`force` / 重登记 / 轮换 / fail-closed、40119 的 UI 与重放，全部归 `@walnut/request` + 端适配。
3. **40119 不是密码学**：它是服务端 `SensitiveGuard` 授权的敏感操作 step-up（Redis `sensitive_op` 15min），客户端弹 VerifyAuth；**不进 crypto-sdk**，近期留 admin / request + UI；出现第二个真实消费者前不抽通用 SDK。
4. **密钥是两层，不是一条链**：L1 本地保护层（vault root key、generation / kid、客户端设备 RSA 私钥，本机生成）与 L2 服务端签发凭据 / 协议材料（`sessionKey`、native `signKey` / kid、浏览器签名 `aesKey`、AT / RT；`deviceId` 是绑定标识非密钥）。**`aesKey` 实为浏览器签名 secret**（HMAC / HKDF），不是 AES 数据密钥，新 SDK / 文档建议改名 `signSecret` / `browserSignSecret`，wire 旧字段兼容保留。
5. **不要借 SDK 化顺手大改**：用户已批准（Round4）落地；`crypto-sdk` 只有 admin 一个真实客户端消费者，按 SDK 准入属**用户批准的例外**（后续若无第二消费者需复核准入）；`storage-sdk` 有 Web + 小程序多端需求，已先落 Web；Android 保留原生 Keystore 实现，不重写为 JS 加密；小程序首轮不做 RSA 请求加密。
6. **Round3 已修的前置缺陷 + Round4 落地 + Round5 去 legacy**：服务端 sign.cache 日志脱敏、响应解密 fail-closed、Web vault 初始化竞态、40011（request 层）；Round4 进一步完成 `extractable` 主密钥迁移（Phase A）与设备 RSA 私钥 Phase B、存储 v2 / AAD / kid / rotation、Web 旧数据迁移；**Round5 按用户口径删除 Phase B 旧装迁移 / 双读 / 开关**（唯一 non-extractable 新装路径，fail-closed）；**仍未做**：真机验证、外部审计；小程序 v1→v2 迁移 / mobile adapter 已并入（`1d90e755`）并在 Round4 最终 HEAD 真实端验证（见 §6.2）。已做的写入 §1.2，未做的写入 §6。

## 1. 现状：已修前置与仍未做（截至 2026-12-19 Round4）

> 设计报告 §2.6 列出的风险中，本轮修复了高优先级的 4 项（其中 40011 由 request 层完成）；其余仍登记，不写成已关闭。

### 1.1 已修前置（有提交与测试证据）

| 项                                                                       | 状态                                 | 修复 / 证据                                                                                                                                                                                                                                            | 边界                                                                                                                                           |
| ------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 40011 自愈重放（旧 bug：克隆 config 的密文串 + 无预算 → 可能无限 40011） | **已修**（request 层；新旧路径都修） | 新层重放恢复 `plainBody` / `encrypted=false` 并用新公钥重新加密；`spendRetry` 先扣预算（每类 1 次）；旧回滚路径克隆 config 恢复 `_plainData`、共享 `_cryptoRetried`。单测覆盖「k0 信封 → 40011 → k1 新信封、只包一层、预算 1、持久失败只 notify 一次」 | 真实浏览器注入 40011 **未做**（仅单测）；见 `request-layer-implementation.md` §5                                                               |
| 服务端 debug 日志泄露 sign ticket / aesKey                               | **已修**（`a7a59a48`）               | `sign.cache.ts` 的 `setSignTicketCache` / `setAesKeyCache` 只记 deviceId + payload length；新增 `sign.cache.spec.ts` 5 tests（红绿验证：回退旧日志 3 failed）                                                                                          | `log-redaction.drift.spec.ts` 的 `SCAN_ROOTS` 不含 `libs/cache/src`，该类回归仍只有单测兜底；`cache.rsa.ts` 的 payload 是 RSA 公钥，不在范围内 |
| 响应字段解密失败被吞成 `null`                                            | **已修**（`178f7008`）               | 新增 `ResponseDecryptError`，fail-closed；`/sign/aes-key` 既有 RSA 公钥自愈显式保留（`sign-aes-key-recovery.ts`）；新增 6 + 4 tests（真实 WebCrypto 信封；回退旧实现 4 failed）                                                                        | 真实 E2E 未注入解密失败；不与 40011 循环混淆                                                                                                   |
| Web vault 初始密钥多标签竞态（两标签首启生成两把 master key）            | **已修**（`babbf722`）               | 单个 IDB `readwrite` 事务内「二次 get + 条件 put」原子化，不依赖 `navigator.locks`；新增 5 tests（双连接 fake IDB + 栅栏；回退无锁实现 4 failed）                                                                                                      | **未做真实浏览器双标签**（Chromium / Firefox / Safari）与混合版本窗口验证；`dbPromise` rejected 缓存等既有行为未改                             |

### 1.2 仍未做 / 继续登记

| 项                                                                        | 现状                                                                                                                                                                                                                                                                                                                                          | 处置建议                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web 主密钥 / 设备 RSA 私钥 `extractable=true`                             | **Phase A 已做**：vault 主密钥改 non-extractable + 旧 extractable 数据迁移 / 双读 / 失败重试（Web / admin）。**Phase B 已做（Round5 起唯一新装路径）**：设备 RSA 私钥只存 `rsa-key-pair-v2` 的 non-extractable `CryptoKey`；旧装迁移 / 开关 / 旧 PEM 双读已删除；生成 / 落盘失败 fail-closed                                                  | 真实多标签 E2E 未做；共享 `generateAes256Key` 默认仍 `extractable:true`（请求一次性 key 必须可导出）；RSA 只在 Web / Desktop，miniapp / mobile 走 native `signKey`（见 [四端覆盖矩阵](../shared/sign-four-end-coverage.md)）            |
| 设备 RSA 密钥对两字段独立写 + debounce（崩溃可留半对）                    | **已替代**：`rsa-key-pair-v2` 单记录 + `createIfAbsent` CAS + 30 天 TTL；无 pending / 旧 PEM 双字段 / 迁移状态；`app-security` 响应解密只用 `CryptoKey`，读时 refresh 收敛多标签                                                                                                                                                              | 真实多标签 + 真实后端 E2E 未跑；旧 dev 浏览器残留旧 PEM 密文不再读取（清站点数据即可）                                                                                                                                                  |
| 多标签刷新无互斥                                                          | request 层 `refreshRace`（40102-rotate 不终态）+ `navigator.locks` + auth-sdk 三端接入（refresh 单飞 / 版本 / 陈旧守卫）                                                                                                                                                                                                                      | 真实多标签 40102 / 40011 / 40122 已 60/60；**RSA 迁移多标签全链路 E2E 未做**；Web Locks 缺失退化为进程内队列（IDB CAS 仍保首启 / rotate 单 key）                                                                                        |
| 存储格式无版本 / `kid` / AAD / 轮换                                       | **已做（三端）**：Web 记录 v2（`v/alg/kid/ns/iv/ct/tag/exp?`，AAD 绑定 ns + key + kid + 版本 + 算法 + exp）、keyring generation 轮换 / retire、双读单写、旧 extractable 迁移；miniapp 记录 v2 + keyring + AAD + v1 双读迁移；mobile Keystore 保根 + AAD 升级为 `buildRecordAad` 规范（旧 AAD=key 名可读迁移，kid 固定 `k1-android-keystore`） | Android 有 AAD=key 名但 alias 固定；小程序旧 v1 双读迁移已做（单向 v2）；mobile kid 轮换 / 多代未做                                                                                                                                     |
| 小程序旧明文迁移在 vault 不可用时 `return raw`；key 文件与 storage 同沙箱 | **已改**（`1d90e755`）：旧明文在 vault 不可用 / 写失败 / 回读不一致时 **fail-closed 返回 null 且保留旧值**；prepare 后读即迁移 v2；v1 损坏值不删；keyring 文件含 raw key hex（同沙箱，未降级）                                                                                                                                                | `storage-crypto.test.ts` 21 → 22 条（+1 `not found` 回归）；runtime 种子改 v2；**Round4 最终 HEAD 真实 DevTools 已验证 keyring 生成与 v1→v2 迁移**（发现并修复 `not found` 缺文件文案 bug，`bfd5b2b0`）；真机 / 清缓存 / 旧安装升级未跑 |
| Android 无用户认证 / StrongBox / 系统化 rotation                          | 现状保留（Keystore AES-256-GCM、不可导出、备份排除、`loggingBehavior:none` 已做得不错）；**指纹 App 锁（L1）已在 `walnut_biometric_v1` 独立 key 落地**（不绑 AT/RT）                                                                                                                                                                          | 不重写为 JS 加密；可包 `SecureVault` 端口 / 加 `kid`；生物识别不要绑定 RT（后台刷新会失效）；真机 / OEM 未验证                                                                                                                          |
| 认证 SDK / 会话编排                                                       | **已落地（Round4）**：`@walnut/auth-sdk` @ `sdk/auth`；admin / miniapp / mobile 三端真实接入；不拥有错误码表 / 预算 / revoke / `endSession`                                                                                                                                                                                                   | 详见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) / [路线图 client-sdk](../roadmap/client-sdk.md)；本计划不再把 `sdk/auth` 写成目标落点                                                                 |
| 服务端 / DB                                                               | **未改**：v1 wire / server / DB 零改动；40122 / 同端 replace 属策略变更（不在本计划）；v2 / 跨端若需服务端双读，另立项（server 先上线 → 客户端 → 旧端退场）                                                                                                                                                                                   | 不与 SDK 重构绑在同一发布                                                                                                                                                                                                               |

## 2. 目标架构：四个 SDK 包 + 业务层

```text
apps（UI / 路由 / 平台 adapter / 组合根）
  └─ @walnut/request（packages/business/request；策略、重试、重放、错误表；已落地）
        ├─ @walnut/http（机制；不动）
        └─ 端口：SessionPort / SignerPort / RequestCryptoPort / CapPort / StepUpPort …
                 ├─ sign-sdk（已落地；@walnut/sign-sdk）
                 ├─ auth-sdk（已落地；@walnut/auth-sdk；仅端口/编排；三端接）
                 ├─ crypto-sdk（已落地；@walnut/crypto-sdk；无状态机制；admin/Web）
                 └─ storage-sdk（已落地；@walnut/storage-sdk；加密 KV / keyring / rotation；Web/admin）
                        └─ crypto-sdk
                 ├─ 端 adapter 注入：auth-sdk 实现 SessionPort；不反向依赖 request
                 └─ 平台 adapter：WebCrypto + IDB / Android Keystore（保留原生）/ 小程序 key 文件 + wx storage
```

| 包 / 位置                                              | 状态                                                        | 职责                                                                                                                                                                                                                                              | 准入 / 约束                                                                                                                                                                   |
| ------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/sign-sdk`（`packages/platform-any/sdk/sign`） | **已落地**（0.2.8；native v1 三头已收口）                   | 签名原文规范化、HMAC-SHA256（WebCrypto 优先 / 纯 JS 回退）、native 会话签名、浏览器 AES/HKDF 签名原语；多形态产物                                                                                                                                 | 已有 admin / mobile / miniapp 真实消费；不因新 SDK 改包名或挪位置                                                                                                             |
| 认证 SDK（`sdk/auth` → `@walnut/auth-sdk`）            | **已落地（Round4）**；admin / miniapp / mobile 真实接入     | 会话 / 刷新 / 签名材料编排、单飞、step-up 状态；仅端口，不接 HTTP / 路由 / UI / 存储实现；**不拥有错误码表 / 预算 / revoke / endSession**                                                                                                         | 保持 `sdk/auth` 而不是 `business/auth`（ADR 0051/0052/0053）；不依赖 crypto / storage / request / sign；若它将来拥有错误表 / 重试 / UI，那部分才拆 business                   |
| `@walnut/crypto-sdk`（`sdk/crypto`）                   | **已落地（Round4）**；admin / Web 真实消费（用户批准例外）  | AES-GCM / RSA-OAEP-SHA256 / CSPRNG / 编码；v1 字段信封编解码；混合信封 seal/open；单步握手命令；KAT、typed errors                                                                                                                                 | **无状态**：不读存储、不发 HTTP、不自动 force、不自动重试、不自动降级、不认识 40011 / 40012 / 40119 / 端点 / UI；当前只有 admin 一个真实客户端消费者 → 用户批准例外，后续复核 |
| `@walnut/storage-sdk`（`sdk/storage`）                 | **已落地（Round4）**；Web / admin / miniapp / mobile 均已接 | 加密 KV / keyring / 记录 v2（`v/alg/kid/ns/iv/ct/tag/exp?` + AAD）、generation 轮换、并发 / 崩溃恢复；raw key 泛型 / `Keyring.restore`、`buildRecordAad`；**Web adapter / 旧数据迁移在 `@walnut/client/persistent/storage-vault`（Round5 迁出）** | **不知道 token / session 语义**；仅依赖 crypto-sdk；Android 只作强 adapter（Keystore 保根），不强制统一；小程序纯 JS AES-GCM + sync API                                       |
| `@walnut/request`（`packages/business/request`）       | **已落地**（ADR 0052 / 0053；三端默认启用）                 | 请求生命周期策略与编排（响应码、预算、单飞、陈旧守卫、`40102-rotate`、notify / effect）                                                                                                                                                           | **不是 SDK**；不实现密码学 / 存储 / 密钥生命周期；源码直消费；端口由业务层定义；零 import 认证 / 签名 SDK                                                                     |

**不变量（评审 / 测试逐条验）**：

- `crypto-sdk` 无状态；`storage-sdk` 不知道 token / session 语义；认证 SDK 不把 `sessionKey` / `signKey` / `aesKey` 放进本地 keyring，也不依赖 storage / crypto；`request` 不实现密码学 / 存储 / 密钥生命周期；app 是唯一平台 / UI 组合根。
- `request` 与认证 SDK **不互相运行时 import**：`SessionPort` 由 `request` 定义并拥有，认证 SDK 实现它；`request` 零 import auth / sign SDK（**Round7 F1 修订**：仅 `response-sign.ts` 可 import `@walnut/sign-sdk` 纯 crypto 原语，见 ADR 0052 Decision 2 追记）。
- **硬顺序不变**：请求「字段加密 → 签名 → token」；服务端 `SignGuard` 先于 decrypt 拦截器；签名覆盖密文网络形态。加密信封本身不解决重放，重放防线仍是时间戳 + nonce + HMAC（签名侧）。
- 不建 `secure-sdk` / `keystore-sdk` / facade / 聚合桶；不新造 platform tag；各包 tag 只 `kind-lib` + `platform-any`（+ `layer-infra`），与 `packages/business` 目录组无冲突。
- 三端不可迁移的密文**不强行统一 wire**：统一的是能力 / 记录语义 / 端口；Android 保留原生强实现，小程序不强凑 RSA。

## 3. 加密两层：机制（crypto-sdk）vs 策略（request + adapter）

> **Round4 状态**：机制层 `crypto-sdk` 已落地（admin / Web 真实消费）；策略层由 `@walnut/request` + 端 adapter 承担。**三层边界**：storage-sdk（记录 / keyring / 迁移，不知道会话语义）→ crypto-sdk（无状态原语 / v1 编解码）；auth-sdk（会话状态机）与 crypto / storage 互不依赖，只由端 adapter 组合。`aesKey` 是**会话 / 签名材料**（auth-sdk 的 SignMaterialProvider 管其协调；实际是浏览器 HMAC / HKDF 签名 secret，不是 AES 密钥），不进 L1 keyring。

| 关注点        | 机制层（crypto-sdk，已落地）                                                                                         | 策略层（`@walnut/request` + 端 adapter）                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 原语          | AES-GCM、RSA-OAEP-SHA256、CSPRNG、编码、KAT / 向量                                                                   | 不实现原语                                                                                                |
| 信封          | v1 字段信封编解码（请求 `{enc,key,iv,ct,tag}` / 响应 `{cipher,key}` 60B blob）、混合信封 seal/open、版本 / AAD 支持  | 哪些端点 / 字段加密（当前只有 `lockPwdHash` 等少数，响应仅 `aesKey` / `B` / Ali STS 等，不是全量）        |
| 握手          | 单步显式命令（load-or-create、rotate、register(force)、ensure / invalidate、openProtectedValue）；**不隐式网络调用** | 何时调用、何时 `force` / 重登记、公钥失效与重取、失败提示                                                 |
| 错误码 / 重试 | 只抛 typed errors；**不认识** 40011 / 40012 / 40112 / 40113 / 40119                                                  | 40011 / 40012 每请求各 ≤1 次、40112 / 40113 语义、重放改用新密文、不自动降级 / 明文回退                   |
| 40119         | **不进 crypto-sdk**（不是密码学）                                                                                    | SensitiveGuard step-up：admin / request 的 `StepUpPort` + UI 弹窗、并发只弹一次、成功重放一次、取消不重放 |
| 轮换 / 失效   | 提供能力；何时轮换 / 失效由策略决定                                                                                  | capability 缺失时 fail-closed；不自动切明文 / 纯 JS RSA                                                   |
| 顺序          | 提供 seal/open 单步                                                                                                  | 字段加密 → 签名 → token；服务端 SignGuard 先于 decrypt                                                    |

**修正先前报告**：`session-sdk-design.md` 说「AES / RSA / 握手永不进 SDK」过宽——它把 admin 的耦合策略（`force`、无 aesKey 空签、无版本 / 无 AAD 的 v1、固定 UA）与可复用机制混在一起。可以拆；但**不能把 admin 现有 v1 的权宜假设当通用默认**，否则只是把高风险耦合换个位置。若拆后仍带隐式重试 / 降级，就不是 SDK 化。

## 4. 密钥两层与命名修正

| 层                               | 内容                                                                                                                                                            | 权威 / 归属                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **L1 本地保护层**                | vault root key（Web 非可导出 CryptoKey / Android Keystore alias / 小程序 key 文件）；generation / `kid`；客户端设备 RSA 私钥（受 vault 保护、跨会话按设备保留） | 客户端本机生成；`storage-sdk` 管记录 / keyring，`crypto-sdk` 供原语 / 握手，adapter 持平台根 |
| **L2 服务端签发凭据 / 协议材料** | `sessionKey`、native `signKey` / kid、浏览器签名 `aesKey`、AT、RT；`deviceId` 是绑定标识非密钥；40119 授权是服务端状态                                          | 服务端生成 / 校验 / 轮换 / 撤销；认证 SDK 编排，request 决策；storage 仅作容器               |

- **`aesKey` 不是 AES 加密密钥**：它是 32B 随机数、服务端下发、只用于浏览器签名 HMAC / HKDF；请求 / 响应信封每次另生成随机 AES-256 key（RSA 包裹，一次性，不进持久 keyring）。新 SDK / 文档建议改称 `signSecret` / `browserSignSecret`，wire 旧字段兼容保留；否则会把密钥体系误画成「aesKey → 数据」。
- `signKey = hex(SHA256(sessionKey))` 属 L2；本地 vault key 与 `sessionKey` 互不派生；存储内可选 KEK → DEK 是另一个子层级，首轮不强制（凭据量小，先做对 generation / `kid` / AAD）。
- 登出清 L2（AT / RT / sessionKey / signKey / aesKey、step-up），**不删 vault key / deviceId**；密钥丢失 → 重登 / 重建设备密钥，不做 key escrow / 备份（Android 备份已排除）。

## 5. 行业依据与安全边界（详见行业调研页）

完整来源与逐条结论见 [存储 / 加密 / 密钥 SDK 行业调研](../industry-research/storage-crypto-sdk-research.md)。对本仓最关键的几条：

| 依据                                                                                                                                                                                       | 对本仓的结论                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| WebCrypto 是低层 API，不提供硬件隔离；脚本注入≈RCE；non-extractable 只限制导出，不防 XSS / 设备访问（W3C / OWASP）                                                                         | 迁移 non-extractable 降低离线导出面，但不能替代 CSP / 依赖治理；不能因此把更多长期秘密留在浏览器                                    |
| AES-GCM 要求同 key 的 IV 唯一 + 使用量上限；轮换需要 `kid` / 旧 key 保留 / 双读（MDN / NIST / OWASP）                                                                                      | 存储 v2 必须带 `kid` / AAD / 版本；不能 12B 随机 IV 无限复用同一 key；Android 保留原生                                              |
| Web Locks / IDB 事务是跨标签互斥 / 原子初始化手段；BroadcastChannel 不是锁（MDN）                                                                                                          | 竞态修复用单事务二次检查；刷新互斥用 `navigator.locks`；BroadcastChannel 仅失效通知                                                 |
| Android Keystore 不可导出、TEE / StrongBox、备份排除；Capacitor Preferences 不是密钥库；Expo SecureStore 印证「原生库 + 平台存储 + 认证 / 备份策略」（Android / MASTG / Capacitor / Expo） | 保留现有 Android 实现；可包 `SecureVault` 端口；不要把 RT 绑生物识别；释放 / debug 配置继续守                                       |
| 小程序 wx storage / 文件同沙箱、1MB 单 key / 10MB 总量、`encrypt` 选项仅异步 API、无 `crypto.subtle` / RSA；`wx.getRandomValues` 基础库 2.15.0+（微信官方）                                | 小程序首轮不做 RSA 请求加密；storage-sdk 可做格式 + 端口 PoC；纯 JS AES 需 KAT / AAD 评审；加密只是防「只拿 storage 快照」          |
| TLS 是主边界；混合信封成熟（每次随机对称 key + 公钥包裹）；RSA-OAEP 2048 明文上限 190B；HPKE 标准化；RSA 有后量子迁移路线（OWASP / RFC 9180 / NIST）                                       | v1 作为兼容协议保留（只服务 admin 少数敏感字段）；v2 另立项并先设计 `kid` / AAD / 双读 / HPKE 或微信通道；不新写 RSA、不做纯 JS RSA |
| Web 不做 pinning；pinning 有轮换 / 续期代价；MASVS / MASTG 要求密钥库、备份排除、轮换、step-up（OWASP）                                                                                    | 首轮不做 pinning；Android 保留默认 TLS 校验 + 后续 CA pin 评估；40119 归认证而非加密                                                |

**威胁模型口径（不可夸大）**：客户端字段加密是**字段级补充机密性**，当前只覆盖少数端点 / 字段，不是全量加密、不是用户认证、不防主动 MITM（TLS 之外）、不防 XSS、不解决重放 / 回滚。真正的安全边界是 TLS + CSP / 依赖治理 + 服务端撤销 / 短 TTL + OS 密钥库；Android 保留原生；小程序首轮不为「统一」硬凑 RSA。

## 6. `extractable` 迁移（Round4 状态）与其它未做

### 6.1 Web 主密钥 / 设备 RSA 私钥 `extractable=true`

**Round3 现状（历史）**：`generateAes256Key()` 与 `generateRsaOaepKeyPairCore()` 均以 `extractable = true` 生成；vault master key 存 IDB，设备 RSA 私钥导成 PEM 存在 master key 加密的 localStorage 两字段。**Round4 已实施**：

- **Phase A（已启用，Web / admin）**：`@walnut/client` 的 Web storage vault adapter（Round5 自 `@walnut/storage-sdk` 迁出，`packages/platform-web/client/src/persistent/storage-vault/`）新装生成 `extractable:false` vault 根密钥（`vault-keyring-v2`，复用现有 IDB `vault` / `keyStore`，不升 DB version）；旧 `aes-gcm-master` 密文按白名单（RSA 两 PEM + `WA__REMEMBER`）迁移到记录 v2、校验后删旧 key，失败保留旧 key 双读 / 可重试 / 幂等；`enhancedAesGcmLocalStorage(true)` + `app-security` 经 enhanced store 自动接入，逻辑 / PEM 形状 / 30 天 TTL 不变。
- **Phase B（Round5 起：仅新装 non-extractable 唯一路径）**：设备 RSA 私钥新槽位 `rsa-key-pair-v2`（`v`/`kid`/`publicKeyPem`/`privateKey: CryptoKey extractable:false`/`createdAt`/`expiresAt`），复用 IDB `vault` / `keyStore`，不升版本。新装 / 过期 / 损坏重建：生成 non-extractable keypair → `createIfAbsent` CAS 写入 → `POST /security/sign/initial {force:false}` 登记公钥 → `/security/sign/aes-key` RSA 包裹下发，客户端仅用 `CryptoKey` 解密；响应解密仅用 `CryptoKey`（读时 refresh 只用于多标签收敛）。**旧装迁移 / 旧 PEM 双读 / pending 状态 / `WA__DEVICE_RSA_KEYPAIR_V2_MIGRATION` 开关已全部删除**（按用户口径：开发阶段不考虑旧装）；生成或 IDB 落盘失败直接抛错（fail-closed），不再回退可导出 PEM。40011（服务端 RSA_PAIR 轮换）/ 40012 / 40112 / 40113 / 40122 预算与 wire 不变；`force:true` 仅由 `/security/sign/aes-key` 响应解密失败路径使用。
- **未做 / 不动**：真实多标签 / 真实后端全链路 E2E、BroadcastChannel 失效通知；共享 `generateAes256Key` / `generateRsaOaepKeyPairCore` 默认保持 `extractable:true`（请求一次性 AES key 必须可导出以 RSA 包裹）；non-extractable 不防 XSS，不替代 CSP / 服务端撤销 / 短 TTL。**RSA 只在 Web / Desktop**：miniapp / mobile 没有设备 RSA、没有字段加密，走 TLS + per-session `signKey` HMAC；是否补齐需另立项，见 [四端请求签名与字段加密覆盖矩阵](../shared/sign-four-end-coverage.md)。

| 方案（原设计）                                                                  | Round4 状态                                                                                                      | 旧数据兼容                                                                       | 风险 / 代价                                                                                      | 结论                                     |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| **A. 新 vault 主密钥改 non-extractable**（新增 vault 专用生成器，不改共享默认） | **已实施**：新装 non-extractable；旧 extractable 主密钥数据迁移 / 双读 / 重试；记录 v2 + AAD / kid               | 旧 `aes-gcm-master` 经白名单迁移，失败保留旧 key 双读；`WA__REMEMBER` 自动走新层 | 迁移失败会保留旧 key；损坏 v2 记录会 fail-closed（bootstrap 报错屏）；v2 单向升级（回滚 = 重登） | 已做；真实浏览器多标签仍建议发布前补 E2E |
| **B. 设备 RSA 私钥迁 non-extractable `CryptoKey`（新 IDB 槽位）**               | **已实施（Round5 简化）**：唯一新装路径；旧装迁移 / 开关 / 旧 PEM 双读已删除；仅 `CryptoKey` 解密 + 读时 refresh | 旧 PEM 不是支持路径（开发阶段不迁）；旧 dev 数据不再读取；新装重新生成           | 多标签 / 旧公钥失效靠 40011 / 40012 / force + 读时 refresh；生成 / 落盘失败 boot 报错（可重置）  | 唯一不可导出路径；E2E 待补               |
| C. 生成后用 master key 包装 pkcs8 存旧字段                                      | 中                                                                                                               | 需迁移 / 双读                                                                    | 原始私钥字节仍出现在 JS 内存，离线提取面改善有限                                                 | 不建议                                   |
| D. 保持现状                                                                     | 无                                                                                                               | —                                                                                | 拿到 profile + 同源脚本可导出 master key 离线解 RSA 私钥；但 XSS 本就可调 key                    | 仅作基线                                 |

**关键约束**：共享 `generateAes256Key()` 的默认不能改成不可导出——请求字段加密的一次性 AES key 必须 `exportKey` 才能被服务端 RSA 公钥包裹。因此 A 必须新增 vault 专用生成器 / 参数，不能动共享默认。non-extractable 不防 XSS / 不防恶意脚本调用 decrypt；旧装不迁移，设备密钥损坏 / 过期 → 重新生成并登记（可重置本机密钥）。四端职责边界与缺口见 [四端请求签名与字段加密覆盖矩阵](../shared/sign-four-end-coverage.md)。

### 6.2 其它未做

- **`storage-sdk` 的 miniapp / mobile adapter 已并入（`1d90e755`，合并 `6b8070bc`），Round4 最终 HEAD 真实端已验（DevTools / AVD，非真机）**：miniapp 记录 v2 + keyring + AAD + v1 双读迁移、旧明文 vault 不可用 fail-closed、纯 JS AES-GCM-AAD（同步 API 保留，未用异步 `SecureVault`）——真实 DevTools keyring 230 B、v1→v2 迁移 PASS；**期间发现并修复关键 bug**：DevTools 缺文件文案 `not found` 不被 `isMissingFileError` 识别 → keyring 永不生成 → vault 永久 fail-closed（`bfd5b2b0`，正则 + 回归单测；单测 59 / 598）。mobile native Keystore 保根 + `buildRecordAad` 规范 AAD（旧 AAD=key 名可读迁移；kid 固定 `k1-android-keystore`，无轮换）——AVD 重打 APK 冷设备全链路 + storage v2 AAD 14/14 + 无明文 PASS。**未做**：iOS / Android 真机（随机数、文件 API、清缓存、v1 旧安装升级）；Android 真机 / 真实指纹启用 / 与指纹 App 锁合并后联调；小程序 v1→v2 回滚 / 强制更新策略；mobile 旧 v1 AAD 迁移实机路径 / kid 轮换 / 多代 / 渐进重加密。
- **RSA 旧装迁移**：按用户口径（2026-12-19 Round5）**不做**——旧迁移 / 显式开关 / 旧 PEM 双读已删除；旧安装视为重新生成密钥并登记。真实多标签 + 真实后端全链路 E2E 仍待补；无 BroadcastChannel，跨标签靠 IDB CAS + 读时 refresh。
- **Android `kid` / rotation / StrongBox / 用户认证评估**：未做（不改写现有加密；RT 不绑生物识别）；指纹 App 锁独立 key 另见行研页。
- **Web 兼容 / 损坏启动体验**：v2 损坏记录 fail-closed；是否在 app 层加「重置本机密钥 / 清本地加密字段」入口未定。
- **性能**：每次 `resolveKey` 读一次 IDB（换取跨标签权威）；记录仍存 localStorage（略大于旧格式）；可接受，未压测。
- cache 面日志脱敏门禁覆盖（`libs/cache/src` 未在 `log-redaction.drift.spec.ts` 的 `SCAN_ROOTS`）；`cache.service` 错误日志的 cacheKey / verifyCode identifier PII。
- 真实浏览器多标签 / 真实设备矩阵 / 外部安全审计。

## 7. 分阶段迁移路线

> 推荐顺序与设计报告 §6 一致。**Round4 状态**：P0（ADR 0053 已接受）、P0.5（四项前置 + 密钥对 / 多标签补齐）、P1（crypto-sdk 落地 + admin 真实消费）、P2（storage-sdk + Web adapter + Phase A）、P3（admin 加密切换到 crypto-sdk / v1 wire 保持）均已完成；**P4**：Web 旧主密钥 + 设备 RSA（新装默认 / 旧装灰度）已做；**小程序 v1 → v2 / mobile native adapter 已并入**（`1d90e755`：miniapp 记录 v2 + 双读迁移；mobile Keystore + 规范 AAD；**Round4 最终 HEAD 真实端 E2E 已做：DevTools / AVD，非真机**）；**P5** 未动。每阶段独立可回滚、有退出标准；未做项不写成完成。

| 阶段                                 | 范围                                                                                                                                                                 | 入口条件                                                    | 退出条件 / 证据                                                                                                        | 回滚                                                                                          |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **P0 评审 / ADR**（本轮）            | 本计划 + 行业调研 + 待拍板项；按需补 ADR（新 SDK 边界、修订「永不进 SDK」）                                                                                          | 用户确认结论与范围                                          | 包结构 / 落点 / 首期范围明确；不写业务代码                                                                             | 文档回退                                                                                      |
| **P0.5 前置修复**（大部分已完成）    | 40011（已由 request 修）、响应解密 fail-closed（已修）、Web vault 初始化竞态（已修）、服务端日志脱敏（已修）；剩余：失败用例补齐、密钥对单记录、真实浏览器多标签冒烟 | 用户拍板；独立 PR；不改 wire                                | 失败用例先红后绿；无真实密钥入日志；多标签 / 中断测试可复现；既有 E2E 不回归                                           | 独立提交逐个回退                                                                              |
| **P1 crypto 机制 PoC + admin 影子**  | crypto-sdk 纯 core / v1 codec / KAT；admin 测试 / 诊断模式用新实现对照旧实现；**不改线上加密路径**                                                                   | P0.5 完成；v1 向量与服务端对拍；准入例外 / 内部 core 获认可 | KAT / 篡改 / 长度 / 随机往返通过；新旧 v1 密文互解；admin shadow 无差异；无新增网络请求 / 日志                         | 删除 PoC / 关开关；零线上影响                                                                 |
| **P2 storage core + Web 非凭据 PoC** | storage-sdk core（记录 v2 / AAD / kid / rotation / 并发 / 恢复）；Web adapter（non-extractable）；新的独立命名空间（不放 AT / RT / sessionKey）；多标签初始化 / 轮换 | P0 决策；P1 原语通过；回滚方案确认                          | 多标签首启只生成一把 key；AAD 跨记录 / 命名空间绑定被拒；轮换崩溃点可恢复；旧数据不丢；性能可接受                      | 新命名空间可整体丢弃；不改 auth 凭据；开关关闭                                                |
| **P3 admin 加密切换到 crypto-sdk**   | `RequestCryptoPort` adapter；字段加密 / 响应解密迁移；保留旧路径一个版本；40011 / 40012 预算；shadow 观测                                                            | P1 / P2 通过；request 层接缝；feature flag；发布 / 回滚演练 | v1 wire 与旧实现互通；40011 / 40012 各 ≤1 次且第二次为真实新密文；无明文降级；错误 / 日志合格；admin 真实回归 + 多标签 | 开关切回旧路径（wire 不变）；保留旧函数                                                       |
| **P4 存储凭据迁移（Web → 小程序）**  | Web RSA 密钥对 / 凭据迁移；小程序 v1 → v2；双读单写；旧 key 保留 / 退役；强制升级 / 重登策略                                                                         | P2 证明；用户批准迁移代价（可能重登）；回滚 / 升级下限明确  | 旧数据可读迁移、新写只 v2、断电 / 写失败不丢会话、回滚规则演练；凭据不落明文；DevTools / 真机验证                      | **不能简单回滚旧 app 读 v2**：必须预置强制更新 / 重登；保留旧数据副本到验证后；不建议长期双写 |
| **P5 跨端加密泛化（可选、另立）**    | 仅在真实需求 / 威胁确认后：小程序 / APP 的字段加密；协议 v2（kid / AAD / HPKE / 微信通道评估）；服务端双读                                                           | 安全 owner / 用户批准；能力评估；服务端改造预算             | 端点 / 字段策略、能力探测、fail-closed、双读 / 轮换测试；外部审计（如需）                                              | 未启用前零影响；v2 服务端双读可回退                                                           |

**Android 存储迁移**：不在 P4 首批强推；保留为强 adapter；只有当 `SecureVault` 语义稳定且原生插件确需 `kid` / 轮换时，再单独做原生迭代（不重写 key 为可导出、不改用 JS 加密）。

**回滚 / 兼容 / 发布注意**：

- **v1 wire 不变的前提**：crypto-sdk 的 v1 编解码必须与 `rsa.service.ts` / `request/crypto.ts` / `response/crypto.ts` 逐字节兼容；任何可选字段、base64 标准 / URL-safe / padding / JSON 空格都要在开关前用真实服务端对拍，不以「差不多能解」通过。
- **Storage v2 是单向升级**：旧 app 读不了 v2；一旦写 v2，回滚旧版本等价于重登 / 丢本地密文。非凭据 PoC 可自由回滚；凭据迁移必须用户批准回滚代价并先定发布 / 升级策略（小程序手动发布需更保守）。不长期双写 v1 + v2。
- **不删旧 key / 旧数据直到验证完成**；迁移失败保留旧数据可重试；记录摘要 / 进度不含密钥。
- **不把服务端 / DB 纳入本路线**：v1 无服务端改动；v2 / 跨端双读另立项（先服务端、再客户端、再旧端退场）。

## 8. 测试矩阵（实施阶段最低验收；Round4 已跑读数）

> **Round5 最终读数**（2026-12-19；主收口 `29736f64`，追补 `aea31caa`，文档 `58804ef8`；gitignored `final-round5-summary.md`）：主收口 `pnpm prepush` **40/40（151.9s）**、`types:check` 30/30、`build` 26/26、`lint` 30/30（0 errors / 155 warnings）、`boundaries` / format / audit / docs / exports / turbo-cache / migrations 全过。**追补后 `pnpm test` 40/40**（55.5s，18 cached）：crypto-sdk **5 / 60**、storage-sdk **4 / 48**（Web adapter 11 条迁入 client）、auth-sdk **7 / 73**、sign-sdk **6 / 69**、client **22 / 128**、request **8 / 181**；admin **52 / 450**、miniapp **61 / 610**、mobile **39 / 390**；server **3631 passed / 6 skipped**；定向 request / auth-sdk / server types 与 lint / build / API 见 `auth-layer-complete.md` / `rsa-r1-client-type.md`；**文档提交后 lead 最终复跑 `pnpm prepush` 40/40（173.0s）**。**真实端**：Round5 只补了截图 / 录屏（Web / Desktop / Mobile；miniapp 未录），**没有重跑真实多标签 RSA 新装全链路 E2E**；旧 v0.2.8 APK 数据 → 新桥接完整升级 E2E、真机仍未做（Round5 的 Kotlin instrumentation 7/7 与 JS 单测不是端到端升级证据）。真实浏览器能力 smoke 与真实多标签 60/60 是 Round4 历史证据，不能当本轮新装 E2E。
>
> **Round4 已执行的读数**（2026-12-19，gitignored 报告）：crypto-sdk 5 files / 43 tests（后 Web RSA 分支到 44）；storage-sdk 5 files / 54 → 57 tests（storage adapter 分支）；client 19 files / 103 tests（后 RSA 分支 20 / 109）；admin 50 files / 418 tests（后 auth-sdk 51 / 427、Web RSA 52 / 438）；auth-sdk 6 / 65；miniapp 59 / 583 → 597（storage adapter；runtime 7 / 25）；mobile 33 / 287 → 295（storage adapter；指纹锁分支另为 36 / 361，合并后未统一重跑；**Round4 最终 HEAD：mobile 38 / 383、miniapp 59 / 598（`bfd5b2b0` 修复后）**）；`boundaries`、types / lint / oxfmt、admin build、release 登记与 turbo-cache 夹具均通过。真实浏览器：Web RSA 能力级 smoke（non-extractable RSA CryptoKey 存 IDB、重开连接仍不可导出、60B RSA-OAEP 往返、Web Locks 可用）；**真实多标签 RSA 迁移 / 真实后端全链路 E2E 未跑**。以下矩阵仍是后续（尤其小程序 / mobile adapter 与 Phase B 放量）的最低验收口径；测试夹具不得含真实密钥 / token；固定测试向量明确标注，生产 key 一律生成，日志 / 断言只打摘要。

### 8.1 单元 / 协议向量（无平台）

| 类别            | 必测                                                                                                                | 通过判据                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| AES-GCM         | NIST / 公开向量；12B IV、16B tag、空 / 长 / UTF-8 明文；错 key / IV / tag / AAD；篡改；nonce 重用检测（测试模式）   | 往返一致；任何篡改拒绝；AAD 不同拒绝；不泄漏明文；异常不返回明文            |
| RSA-OAEP-SHA256 | 2048 生成 / 加解密；>190B 拒绝；错 key / 篡改；v1 32B / 60B 包裹                                                    | 与 Node / WebCrypto / 服务端 v1 对拍；长度限制 / 错误语义一致；不生成弱 key |
| v1 信封         | 请求 `{enc,key,iv,ct,tag}`、响应 `{cipher,key}` 60B blob 与服务端双向对拍；非法 base64 / JSON / 长度 / enc          | 旧实现能解新实现密文、新实现能解服务端密文；typed error；无静默 null        |
| 握手命令        | load-or-create、rotate、register(force)、ensure / invalidate、openProtectedValue                                    | 步骤显式、错误透传、无隐式网络调用；不记录 secret                           |
| 签名 / KDF 边界 | 与 sign-sdk `deriveAdminSignKey` / server 向量对拍（若 crypto-sdk 提供）                                            | 一致；不改变 admin 协议                                                     |
| SDK 红线        | 静态扫描：无 HTTP、无 DOM / wx / Capacitor、无业务错误码 / 端点 / UI import；无 `console` 打 secret；依赖仅允许列表 | 违规即红；准入判据可审计                                                    |

### 8.2 存储 / 密钥环（Web adapter + fake 端口）

| 类别          | 必测                                                                                                                    | 通过判据                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 记录 v2       | 读写删、空 / 中文 / 长值、过期、未知版本 / 算法、损坏、缺字段、超限                                                     | 非法一律拒绝且无明文返回；不回退旧明文                                          |
| AAD 绑定      | 密文搬到别的命名空间 / 记录 key / 改 `kid` / 版本 / `exp` / 算法                                                        | 全部认证失败                                                                    |
| 密钥环 / 轮换 | current / createNext / seal / open / retire；双读；轮换中读；崩溃点（新 key 写后 / 部分记录重写 / 旧 key 删除前）；恢复 | 任一崩溃点重启后不丢可读数据；不先删旧 key；重复轮换幂等；旧 key 退役后拒旧记录 |
| 失败恢复      | 加密抛错不写；写失败不覆盖旧值；解密失败不返回 null；key 丢失；后端不可用；不无限重试                                   | 失败方向是显式错误 / 重登；无明文回退；degraded / unavailable 可观测            |
| 并发 / 多标签 | 同 key 并发写；慢写晚到；登出后迟到写；clear 与 set 竞争；两标签同时首启 / rotate；Web Locks 不可用降级                 | 旧值不复活；最终一致；只生成一把 current key；不静默无锁                        |
| 迁移          | Web localStorage / IDB、小程序前缀 v1 → v2；旧 key 保留；迁移中崩溃；回滚规则；旧明文清理                               | 旧数据可迁移；写只 v2；回滚需重登的规则被测试 / 文档确认                        |

### 8.3 request / auth 集成

| 场景                | 期望                                                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40011 首次 → 第二次 | 第二次为新密文；服务端能解；第三次 40011 不重放；每请求预算 1                                                                                                                             |
| 40012 首次 → 第二次 | 用现有设备密钥对重新登记；不换 keypair；重复不循环；不 `force=true` 除非策略明确                                                                                                          |
| 40112 / 40113       | 每请求一次；不触发 refresh / 40011                                                                                                                                                        |
| 40119               | 并发只弹一次；成功重放一次；取消不重放；描述符非法走统一错误；不循环                                                                                                                      |
| 响应解密失败        | 业务拿到 typed error，不收到 null；不误触发 40011 循环；日志无密                                                                                                                          |
| 加密 / 签名顺序     | 假 signer 看到的是加密后 body；服务端 SignGuard 签密文；解密后 DTO 正确                                                                                                                   |
| capability 缺失     | required 字段不发、错误可读；optional 按策略跳过并记录（无密）；不自动明文 / 纯 JS RSA                                                                                                    |
| 多标签刷新          | Web Locks 下只一轮 refresh；无 40102 rotate 误登出；锁失败有保护（当前 request 单测已覆盖一部分）                                                                                         |
| 登出 / 换账号       | 清 AT / RT / sessionKey / signKey / aesKey 内存与持久化；vault key 按策略保留 / 清理；迟到响应不清新会话                                                                                  |
| 真实 E2E            | admin Web：加密字段 + 签名 / 双因子 + 40011 注入 + 40119；mobile：Keystore 重启 / 刷新 / logcat；miniapp：storage 加解密 / vault 不可用 / 清态；按三端闭环手册留操作 / 日志（脱敏）/ 截图 |

### 8.4 真实设备 / 人工与发布门禁（不能只靠单测）

- **Web / desktop**：Chromium 真实浏览器 + desktop 安装态；多标签首启 / 刷新 / 登出 / 重载；HTTPS / loopback 源；非安全上下文负测（subtle 不可用应被能力探测拒绝）；CSP 下第三方脚本审查。
- **Android**：模拟器 + 真机；冷启动 / 杀进程 / 重启；Keystore 解密失败；`adb backup` / 换机排除；release 包 `debuggable=false`、cleartext 禁用；logcat / 崩溃日志 grep 无 token；`loggingBehavior:none` 回归；Capacitor 升级回归。
- **小程序**：微信 DevTools + iOS / Android 真机；基础库 2.15.0 附近；`wx.getRandomValues` / 文件 API 失败；存储配额 / 删失败；冷启动 / 清缓存；手动发布 / 回滚演练。
- **发布门禁**：密钥 / 凭据扫描、日志扫描、CSP / 依赖审计、类型 / 边界 / 文档门禁；新包登记面（versioning.fixed、commitlint、attribution、knip、turbo、docs）全过；发布 / 回滚清单演练。

## 9. 工作量（熟悉本仓的工程师；含单测，不含外部审计 / 真机排期）

| 工作                                                              | 粗估（人日） | 说明                                                                                                      |
| ----------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------- |
| P0.5 前置修复 + 失败用例                                          | 3–6          | 本轮已修 40011 / 响应 fail-closed / IDB 初始化 / 服务端日志；剩余密钥对单记录、补失败用例、真实多标签冒烟 |
| crypto-sdk core + v1 codecs + KAT / 对拍                          | 5–8          | 不含 v2 / HPKE；不含纯 JS RSA                                                                             |
| admin shadow / 诊断对拍                                           | 3–5          | 不改线上路径；可随 P1                                                                                     |
| admin 加密切换 + 回滚演练                                         | 4–7          | 依赖 request 接缝；含 40011 / 40012 预算                                                                  |
| storage-sdk core（记录 / AAD / keyring / rotation / 并发 / 测试） | 8–12         | 仅 core + ports；不含平台迁移                                                                             |
| Web adapter + v2 非凭据 PoC                                       | 5–8          | non-extractable、IDB、Web Locks；不含凭据迁移                                                             |
| 小程序 adapter + v1 → v2 PoC                                      | 4–7          | 纯 JS AES / AAD、key 文件；真机 / 手动发布另计                                                            |
| admin 凭据 / RSA 密钥迁移                                         | 5–9          | 高风险；需回滚 / 重登策略                                                                                 |
| Android `SecureVault` 适配（只包端口 / 不重写）                   | 2–4          | 可后置；native keyId / rotation 另算                                                                      |
| 集成 / E2E / 真机 / 文档 / 评审                                   | 5–10         | 不含外部审计 / 发布排期                                                                                   |

**Round4 已投入的实际范围**（crypto + storage + auth 三包、Web / admin 接入、auth 三端、RSA Phase B、v1 检查与测试 / 真实边界）大于原「最小 PoC」；**完整目标态的未做部分**（RSA 自动迁移 / 放量、跨端 v2 / 外部审计、真机验证 / mobile kid 轮换）仍按原估，不做新的承诺。上表估时仅作后续排期参考。

## 10. 决策记录（Round4 已拍板项标注）

> **Round4 结论**：D1（分开 crypto + storage）、D2（crypto 例外落地）、D3（`sdk/auth`）、D4（40119 不进 crypto）、D5（首期 admin + Web）、D7（Web non-extractable 分阶段）、D8（v2 单向升级 / 回滚需重登）、D11（前置优先）、D12（business 目录组）、D13（不夸大安全口径）均已按建议落地 / 接受；D6（v1 兼容）保持；D9 / D10 / D14 仍待后续（轮换 / Android / 小程序需求 / 外部审计）。详见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) 与台账 §13。

| #   | 决策                                                                                  | 建议 / Round4 状态                                                                                          | 不拍板的后果                                      |
| --- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| D1  | 目标包结构：分开 crypto-sdk + storage-sdk，还是合并 secure-sdk？                      | **分开为主**；预算只够一个时次选 `secure-sdk` 的 `/crypto`、`/storage` 子路径；不建 `keystore-sdk` / facade | 包名 / 路径 / 发布面未定，无法开工                |
| D2  | crypto-sdk 准入：当前只有 admin 一个真实客户端消费者，是否作例外先做 PoC？            | **先 PoC / 内部 core，不承诺稳定公开 SDK API**；等第二消费者或用户明确例外；storage-sdk 可先立项            | 违反 SDK 准入或阻塞验证                           |
| D3  | 认证 SDK 落点：保持 `sdk/auth` 还是 `business/auth`？                                 | **保持 `sdk/auth`**（当前端口 / 编排已定型）；只有错误表 / UI / 传输下沉时才拆 business                     | 两个 auth owner；与暂停的原型口径冲突             |
| D4  | 40119 是否纳入近期 SDK 规划？                                                         | **不进 crypto-sdk**；近期留 admin / request + UI；不强行跨端                                                | 过度设计、错误混入密码学层                        |
| D5  | 首期范围：只做 admin 加密抽取 + storage Web / mini PoC，不做跨端信封 / 不迁 Android？ | **是**；跨端 v2 另立项                                                                                      | 范围爆炸 / 真机排期不可控                         |
| D6  | 协议 v1 / v2：保持 v1，v2 用 kid / AAD / HPKE / 微信通道？                            | **保持 v1 兼容**；v2 先 ADR / 服务端双读；不新写 RSA，不做纯 JS RSA                                         | 破坏现有客户端或引入高风险临时协议                |
| D7  | Web 是否接受 non-extractable 迁移（可能需重新登录 / 重建设备密钥）？                  | **接受并分阶段**；先方案 A（新安装 vault 主密钥），B 另专项                                                 | 继续 extractable master key，或迁移把用户锁在外面 |
| D8  | 存储 v2 回滚 / 升级下限：是否接受「回滚旧版本需重登」？                               | **接受**；不做长期双写；迁移前明确发布 / 升级策略                                                           | 迁移后回滚读不到数据，或双写放大暴露              |
| D9  | 轮换周期 / 旧 key 退役、强制重登；Android 是否上用户认证 / StrongBox？                | 存储 generation 随版本 / 风险轮换；Android 先评估（RT 不被生物识别锁死）；不自动轮换高价值凭据              | 密钥长期不换或改了不兼容                          |
| D10 | 小程序 / APP 请求加密的真实需求与威胁；是否评估微信加密网络通道？                     | **暂缓**；先做能力 / 威胁评估；小程序优先不落长期秘密                                                       | 为不明确需求引入纯 JS RSA / 大改协议              |
| D11 | 前置修复（40011、Web 初始化竞态、服务端日志等）是否单独立项优先做？                   | **是，P0.5 优先**；不借 SDK 化顺手改（本轮已修四项）                                                        | 带着缺陷搬迁，回归难定位                          |
| D12 | 是否为 `@walnut/request` 新增 `packages/business` 目录组？                            | **已由 ADR 0052 落地（Accepted）**；只收真实跨端业务编排，不造新 platform tag                               | —                                                 |
| D13 | 是否接受「客户端加密不是 XSS / 认证 / 回滚安全边界」的对外口径？                      | **接受并写进文档 / 评审**；不宣传为强安全承诺                                                               | 错误安全感，审计 / 用户预期冲突                   |
| D14 | 是否投入外部安全审计（v2 / 跨端前）？                                                 | 建议跨端 / v2 前做独立审计；本轮只做工程评审                                                                | 自定义协议 / 多端实现风险缺独立验证               |

**请优先拍板**：D1、D2、D3、D4、D5、D7、D8、D11（其余可后置；完整 14 项见设计报告 §8.3）。

> **Round4 更新**：上表「请优先拍板」的项已按用户 2026-12-19 决定落地（见本节顶部）；D9 / D10 / D14 仍待后续。D6（v1 兼容）继续有效。

## 11. 不做 / 触发条件

- **不做**：全量加密（当前只少数端点 / 字段）；把 40119 放进 crypto-sdk；把请求 / 响应信封扩成三端统一 RSA 协议；小程序首轮纯 JS RSA；Web pinning；key escrow / 备份；用 JS storage-sdk 替换 Android Keystore；建 `keystore-sdk` / facade / 通用 AuthClient 大框架；把 admin v1 的 `force` / 无 aesKey 空签 / 无 AAD 当 SDK 默认。
- **改主意 / 重开评估的触发条件**：出现第二个真实请求加密客户端消费者（可议 crypto-sdk 转正 / 改准入）；真实威胁 / 合规要求跨端字段加密或 v2；Android 需要 `kid` / rotation / 用户认证；Web 真实浏览器验证显示 non-extractable / IDB / Web Locks 兼容性或性能不可接受；外部审计指出机制 / 协议缺陷；用户明确批准例外或预算。

## 12. 相关文档与证据

- [存储 / 加密 / 密钥 SDK 行业调研](../industry-research/storage-crypto-sdk-research.md) — 行业依据、来源与结论（本计划的依据）。
- [ADR 0051 客户端 SDK 下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md) · [ADR 0052 业务请求层](../adr/0052-client-business-request-layer-and-business-group.md) · [ADR 0053 四包落地与会话 / 密钥策略](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)。
- [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) — 认证 / 日志 / 签名 / 请求层总图；[Auth 路线图](../roadmap/auth.md) · [日志与可观测 SDK 路线图](../roadmap/logging-sdk.md)。
- [最终收口计划](./auth-permission-audit-final-closure-plan.md) · [审计台账](./auth-module-audit-2026-12-15-ledger.md) · [Auth 内核重构计划](./auth-kernel-refactor-plan.md)。
- 逐文件证据与完整设计：gitignored 的 `verification-artifacts/2026-12-19-round3/reports/storage-crypto-sdk-design.md`、`storage-crypto-summary.md`、`crypto-prefixes.md`、`sdk-layout.md`、`request-layer-implementation.md`、`remaining-issues.md`；Round4 实现与收口：`crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md`、`web-rsa-nonextractable.md`、`final-round4-summary.md`。
