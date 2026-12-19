# 存储 / 加密 / 密钥 SDK 调研结论与实施计划

> **状态**：**调研完成、计划待评审；SDK 未实施**（2026-12-19 Round3）。
> 本文是 [存储 / 加密 / 密钥 SDK 行业调研](../industry-research/storage-crypto-sdk-research.md) 的工程落点：
> 回答「目标包结构与分层、加密两层、密钥两层、现状缺陷与已修前置、未做项、分阶段路线、测试矩阵、
> 工作量、待用户拍板」。
>
> **口径**：本轮只写 tracked 文档；**未新增 SDK 包、未改业务源码 / 依赖 / DB / wire**。auth-sdk 原型已暂停并移出
> workspace（未落地）；只有 `@walnut/sign-sdk` 与 `@walnut/request` 已实现。详细逐文件证据、调用链行号与威胁模型在
> gitignored 的 `verification-artifacts/2026-12-19-round3/reports/storage-crypto-sdk-design.md`（下称「设计报告」）
> 与 `storage-crypto-summary.md`；本文不复制全文。
>
> **相关决策**：[ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（客户端 SDK 下沉边界，`Proposed`）、
> [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)（业务请求层，`Accepted`）。
> 本计划**不是 ADR**：SDK 包结构、准入例外与「永不进 SDK」修订等，待用户拍板后再按需立 ADR。

## 0. 结论速览

1. **业务层放 `packages/business/request` 是对的**（已由 ADR 0052 固化）；SDK 目标态是 **sign + auth + crypto + storage 四个包 + 一个业务层**，不做 `secure-sdk` / `keystore-sdk` / 聚合 facade，不新造 platform tag。
   - **已有**：`@walnut/sign-sdk`（`packages/platform-any/sdk/sign`，已落地）、`@walnut/request`（业务层，不是 SDK，已落地）。
   - **未落地 / 规划**：认证 SDK（原型已暂停并移出 workspace，建议落 `sdk/auth`）、`crypto-sdk`（无状态机制，PoC/内部 core 优先）、`storage-sdk`（加密 KV / keyring / 记录 / rotation）。
2. **加密两层合理，但切分轴是「机制 vs 策略」**，不是「低风险 vs 高风险」：`crypto-sdk` 只做密码学原语、信封编解码、单步握手与 KAT；哪些端点 / 字段加密、何时加密与签名、40011 / 40012 / 40112 / 40113 的重试预算、`force` / 重登记 / 轮换 / fail-closed、40119 的 UI 与重放，全部归 `@walnut/request` + 端适配。
3. **40119 不是密码学**：它是服务端 `SensitiveGuard` 授权的敏感操作 step-up（Redis `sensitive_op` 15min），客户端弹 VerifyAuth；**不进 crypto-sdk**，近期留 admin / request + UI；出现第二个真实消费者前不抽通用 SDK。
4. **密钥是两层，不是一条链**：L1 本地保护层（vault root key、generation / kid、客户端设备 RSA 私钥，本机生成）与 L2 服务端签发凭据 / 协议材料（`sessionKey`、native `signKey` / kid、浏览器签名 `aesKey`、AT / RT；`deviceId` 是绑定标识非密钥）。**`aesKey` 实为浏览器签名 secret**（HMAC / HKDF），不是 AES 数据密钥，新 SDK / 文档建议改名 `signSecret` / `browserSignSecret`，wire 旧字段兼容保留。
5. **不要借 SDK 化顺手大改**：先用户评审与拍板（§10），再做 PoC / 影子（§7）；`crypto-sdk` 目前只有 admin 一个真实客户端消费者，按 SDK 准入应先做 PoC / 内部 core（或由用户明确批准例外）；`storage-sdk` 有 Web + 小程序多端需求，可先立项。Android 保留原生 Keystore 实现，不重写为 JS 加密；小程序首轮不做 RSA 请求加密。
6. **Round3 已修的前置缺陷**：服务端 sign.cache 日志脱敏、响应解密 fail-closed、Web vault 初始化竞态、40011（由 request 层修，新旧路径都修）；**未改** `extractable=true`、密钥对单记录、存储格式 v2 / AAD / kid / rotation、小程序旧明文迁移。已修的写入 §1，未做的写入 §6。

## 1. 现状：已修前置与仍未做（截至 2026-12-19 Round3）

> 设计报告 §2.6 列出的风险中，本轮修复了高优先级的 4 项（其中 40011 由 request 层完成）；其余仍登记，不写成已关闭。

### 1.1 已修前置（有提交与测试证据）

| 项                                                                       | 状态                                 | 修复 / 证据                                                                                                                                                                                                                                            | 边界                                                                                                                                           |
| ------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 40011 自愈重放（旧 bug：克隆 config 的密文串 + 无预算 → 可能无限 40011） | **已修**（request 层；新旧路径都修） | 新层重放恢复 `plainBody` / `encrypted=false` 并用新公钥重新加密；`spendRetry` 先扣预算（每类 1 次）；旧回滚路径克隆 config 恢复 `_plainData`、共享 `_cryptoRetried`。单测覆盖「k0 信封 → 40011 → k1 新信封、只包一层、预算 1、持久失败只 notify 一次」 | 真实浏览器注入 40011 **未做**（仅单测）；见 `request-layer-implementation.md` §5                                                               |
| 服务端 debug 日志泄露 sign ticket / aesKey                               | **已修**（`a7a59a48`）               | `sign.cache.ts` 的 `setSignTicketCache` / `setAesKeyCache` 只记 deviceId + payload length；新增 `sign.cache.spec.ts` 5 tests（红绿验证：回退旧日志 3 failed）                                                                                          | `log-redaction.drift.spec.ts` 的 `SCAN_ROOTS` 不含 `libs/cache/src`，该类回归仍只有单测兜底；`cache.rsa.ts` 的 payload 是 RSA 公钥，不在范围内 |
| 响应字段解密失败被吞成 `null`                                            | **已修**（`178f7008`）               | 新增 `ResponseDecryptError`，fail-closed；`/sign/aes-key` 既有 RSA 公钥自愈显式保留（`sign-aes-key-recovery.ts`）；新增 6 + 4 tests（真实 WebCrypto 信封；回退旧实现 4 failed）                                                                        | 真实 E2E 未注入解密失败；不与 40011 循环混淆                                                                                                   |
| Web vault 初始密钥多标签竞态（两标签首启生成两把 master key）            | **已修**（`babbf722`）               | 单个 IDB `readwrite` 事务内「二次 get + 条件 put」原子化，不依赖 `navigator.locks`；新增 5 tests（双连接 fake IDB + 栅栏；回退无锁实现 4 failed）                                                                                                      | **未做真实浏览器双标签**（Chromium / Firefox / Safari）与混合版本窗口验证；`dbPromise` rejected 缓存等既有行为未改                             |

### 1.2 仍未做 / 继续登记

| 项                                                                        | 现状                                                                                                                                                              | 处置建议                                                                                                                                            |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web 主密钥 / 设备 RSA 私钥 `extractable=true`                             | 未改（按 lead 指示只评估）；共享 `generateAes256Key` 同时服务「请求一次性 AES key（必须可导出以 RSA 包裹）」                                                      | 见 §6.1：先做方案 A（新 vault 主密钥 non-extractable），方案 B（设备 RSA 私钥）另立专项                                                             |
| 设备 RSA 密钥对两字段独立写 + debounce（崩溃可留半对）                    | 未做                                                                                                                                                              | B 的前置：单记录、写后校验、先写新再切读                                                                                                            |
| 多标签刷新无互斥                                                          | request 层已做 `refreshRace`（40102-rotate 不终态）+ `SessionPort.refresh` 进程内单飞 + `navigator.locks` 跨标签串行；`auth-sdk` 原型暂停未落地                   | 真实多标签验证未做；auth-sdk 若要恢复，必须实现 `SessionPort`（ADR 0052），不反向依赖 request                                                       |
| 存储格式无版本 / `kid` / AAD / 轮换                                       | 未做；Web 同 origin 单 key 无 AAD，小程序 `base64(iv\|ct\|tag)` 无 AAD，Android 有 AAD=key 名但 alias 固定                                                        | storage-sdk 的 P2 核心（记录 v2：`v/alg/kid/nonce/ct/tag` + AAD + generation 轮换）                                                                 |
| 小程序旧明文迁移在 vault 不可用时 `return raw`；key 文件与 storage 同沙箱 | 未做                                                                                                                                                              | 登记；新写入 fail-closed、无明文回退；是否修正旧迁移单独评审                                                                                        |
| Android 无用户认证 / StrongBox / 系统化 rotation                          | 现状保留（Keystore AES-256-GCM、不可导出、备份排除、`loggingBehavior:none` 已做得不错）                                                                           | 不重写为 JS 加密；可包 `SecureVault` 端口 / 加 `kid`；生物识别不要绑定 RT（后台刷新会失效）                                                         |
| 认证 SDK / 会话编排                                                       | **未落地**：原型（5 files / 55 tests，当时全绿）已暂停并移到 gitignored `prototypes/auth-sdk/`，workspace 登记面全部还原为 0 diff，SDK 组的 `sdk/auth` 目录不存在 | 认证编排需求另见 [路线图 client-sdk](../roadmap/client-sdk.md) / [roadmap/auth](../roadmap/auth.md)；本计划的 `sdk/auth` 只是目标落点，不代表已创建 |
| 服务端 / DB                                                               | 本计划不纳入：v1 无服务端改动；v2 / 跨端若需服务端双读，另立项（server 先上线 → 客户端 → 旧端退场）                                                               | 不与 SDK 重构绑在同一发布                                                                                                                           |

## 2. 目标架构：四个 SDK 包 + 业务层

```text
apps（UI / 路由 / 平台 adapter / 组合根）
  └─ @walnut/request（packages/business/request；策略、重试、重放、错误表；已落地）
        ├─ @walnut/http（机制；不动）
        └─ 端口：SessionPort / SignerPort / RequestCryptoPort / CapPort / StepUpPort …
                 ├─ sign-sdk（已落地；即 @walnut/sign-sdk）
                 ├─ auth-sdk（规划，建议 sdk/auth；仅端口/编排；原型暂停）
                 ├─ crypto-sdk（规划，建议 sdk/crypto；无状态机制）
                 └─ storage-sdk（规划，建议 sdk/storage；加密 KV / keyring / rotation）
                        └─ crypto-sdk
                 └─ 平台 adapter：WebCrypto + IDB / Android Keystore（保留原生）/ 小程序 key 文件 + wx storage
```

| 包 / 位置                                              | 状态                                                   | 职责                                                                                                                                                                      | 准入 / 约束                                                                                                                                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/sign-sdk`（`packages/platform-any/sdk/sign`） | **已落地**（0.2.8；native v1 三头已收口）              | 签名原文规范化、HMAC-SHA256（WebCrypto 优先 / 纯 JS 回退）、native 会话签名、浏览器 AES/HKDF 签名原语；多形态产物                                                         | 已有 admin / mobile / miniapp 真实消费；不因新 SDK 改包名或挪位置                                                                                                                                           |
| 认证 SDK（建议 `sdk/auth`；包名待拍板）                | **未落地**（原型暂停；SDK 组的 `sdk/auth` 目录不存在） | 会话 / 刷新 / 签名材料编排、单飞、step-up 状态；仅端口，不接 HTTP / 路由 / UI / 存储实现                                                                                  | 保持 `sdk/auth` 而不是 `business/auth`（ADR 0051/0052）；若它将来拥有错误表 / 重试 / UI，那部分才拆 business                                                                                                |
| `crypto-sdk`（建议 `sdk/crypto`）                      | **未创建 / 未实施**；当前只建议 PoC 或内部 core        | AES-GCM / RSA-OAEP-SHA256 / CSPRNG / 编码；v1 字段信封编解码；混合信封 seal/open；单步握手命令（生成 / 登记设备密钥、取 / 失效服务端公钥、解保护字段）；KAT、typed errors | **无状态**：不读存储、不发 HTTP、不自动 force、不自动重试、不自动降级、不认识 40011 / 40012 / 40119 / 端点 / UI；当前只有 admin 一个真实客户端消费者 → 不满足准入第 1 条，先 PoC / 内部 core 或用户批准例外 |
| `storage-sdk`（建议 `sdk/storage`）                    | **未创建 / 未实施**；可先立项做 core + PoC             | 加密 KV / keyring / `EncryptedRecord` v2（`v/alg/kid/nonce/ct/tag` + AAD）、generation 轮换、并发 / 崩溃恢复、迁移                                                        | **不知道 token / session 语义**；Web + 小程序至少两端有本地加密存储事实，基本满足准入；Android 只作强 adapter，不强制统一                                                                                   |
| `@walnut/request`（`packages/business/request`）       | **已落地**（ADR 0052；admin 默认启用）                 | 请求生命周期策略与编排（响应码、预算、单飞、陈旧守卫、`40102-rotate`、`40122` override、notify / effect）                                                                 | **不是 SDK**；不实现密码学 / 存储 / 密钥生命周期；源码直消费；端口由业务层定义                                                                                                                              |

**不变量（评审 / 测试逐条验）**：

- `crypto-sdk` 无状态；`storage-sdk` 不知道 token / session 语义；认证 SDK 不把 `sessionKey` / `signKey` / `aesKey` 放进本地 keyring，也不依赖 storage / crypto；`request` 不实现密码学 / 存储 / 密钥生命周期；app 是唯一平台 / UI 组合根。
- `request` 与认证 SDK **不互相运行时 import**：`SessionPort` 由 `request` 定义并拥有，认证 SDK 实现它；`request` 零 import auth / sign SDK。
- **硬顺序不变**：请求「字段加密 → 签名 → token」；服务端 `SignGuard` 先于 decrypt 拦截器；签名覆盖密文网络形态。加密信封本身不解决重放，重放防线仍是时间戳 + nonce + HMAC（签名侧）。
- 不建 `secure-sdk` / `keystore-sdk` / facade / 聚合桶；不新造 platform tag；各包 tag 只 `kind-lib` + `platform-any`（+ `layer-infra`），与 `packages/business` 目录组无冲突。
- 三端不可迁移的密文**不强行统一 wire**：统一的是能力 / 记录语义 / 端口；Android 保留原生强实现，小程序不强凑 RSA。

## 3. 加密两层：机制（crypto-sdk）vs 策略（request + adapter）

| 关注点        | 机制层（crypto-sdk，规划）                                                                                           | 策略层（`@walnut/request` + 端 adapter，已落地一部分）                                                    |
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

## 6. 未做 / `extractable` 评估

### 6.1 Web 主密钥 / 设备 RSA 私钥 `extractable=true`

现状：`generateAes256Key()` 与 `generateRsaOaepKeyPairCore()` 均以 `extractable = true` 生成；vault master key 存 IDB，设备 RSA 私钥导成 PEM 存在 master key 加密的 localStorage 两字段；响应解密时 `importRsaPrivateKey(pem)` 已按 `extractable=false` 导入。

| 方案                                                                                  | 改动范围                                                                                              | 旧数据兼容                                                          | 风险 / 代价                                                                   | 建议                                        |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------- |
| **A. 仅新安装 vault 主密钥改 non-extractable**（新增 vault 专用生成器，不改共享默认） | 小                                                                                                    | 旧 IDB 里的 `CryptoKey` 保留自身 flag，仍可加解密；新安装才不可导出 | 旧安装仍 extractable；需确认无主密钥导出 / 备份流程；请求临时 key 仍须可导出  | **先做**：最小、无迁移 / 无重登风险、可灰度 |
| **B. 设备 RSA 私钥迁 non-extractable `CryptoKey`（新 IDB 槽位）**                     | 中到大：生成 / 存储 / 读取 / 响应解密 / 登记 / 轮换；需双读（新槽位优先、旧 PEM 兜底）与 force 重登记 | 旧 PEM 不能直接转成不可导出 key；需重新生成密钥对并 force 重登记    | 涉及 wire 密钥登记时序、多标签、旧公钥失效；可能短时 40011 / 错误屏           | **另立专项**；前置：密钥对单记录 + 写后校验 |
| C. 生成后用 master key 包装 pkcs8 存旧字段                                            | 中                                                                                                    | 需迁移 / 双读                                                       | 原始私钥字节仍出现在 JS 内存，离线提取面改善有限                              | 不建议                                      |
| D. 保持现状                                                                           | 无                                                                                                    | —                                                                   | 拿到 profile + 同源脚本可导出 master key 离线解 RSA 私钥；但 XSS 本就可调 key | 仅作基线                                    |

**关键约束**：共享 `generateAes256Key()` 的默认不能改成不可导出——请求字段加密的一次性 AES key 必须 `exportKey` 才能被服务端 RSA 公钥包裹。因此 A 必须新增 vault 专用生成器 / 参数，不能动共享默认。non-extractable 不防 XSS / 不防恶意脚本调用 decrypt；迁移可能需重登 / 重建设备密钥，须先定发布与回滚策略。

### 6.2 其它未做

- 存储格式 v2（`v/alg/kid/nonce/ct/tag` + AAD 绑定命名空间 / 记录 key / 版本 / key 代）+ generation 轮换；双读单写迁移。
- Web RSA 密钥对单记录、写后校验、`debounce` 写入原子化。
- 小程序旧明文迁移 `return raw` 修正；v1 → v2 迁移与回滚 / 强制更新策略。
- Android `kid` / rotation / StrongBox / 用户认证评估（不改写现有加密；RT 不绑生物识别）。
- cache 面日志脱敏门禁覆盖（`libs/cache/src` 未在 `log-redaction.drift.spec.ts` 的 `SCAN_ROOTS`）；`cache.service` 错误日志的 cacheKey / verifyCode identifier PII。
- 真实浏览器多标签 / 真实设备矩阵 / 外部安全审计。

## 7. 分阶段迁移路线

> 推荐顺序与设计报告 §6 一致，按 Round3 已落地情况调整状态。**不马上三端大改**；每阶段独立可回滚、有退出标准。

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

## 8. 测试矩阵（实施阶段最低验收）

> 本轮未运行实现测试；以下为实施阶段的最低验收矩阵。测试夹具不得含真实密钥 / token；固定测试向量明确标注，生产 key 一律生成，日志 / 断言只打摘要。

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

**最小可交付 PoC**（不迁移凭据、不改线上 wire）：P0.5 余项 + crypto core + admin shadow + storage core + Web 非凭据 PoC ≈ **24–40 人日**（量级估计，含本轮已修项则略低）。**完整目标态**（admin 加密切换 + Web / miniapp 凭据迁移）≈ **40–70+ 人日**，不含 v2 / 跨端泛化 / Android 原生升级 / 外部审计。用于排期讨论，不是承诺。

## 10. 待用户拍板

| #   | 决策                                                                                  | 建议                                                                                                        | 不拍板的后果                                      |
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

## 11. 不做 / 触发条件

- **不做**：全量加密（当前只少数端点 / 字段）；把 40119 放进 crypto-sdk；把请求 / 响应信封扩成三端统一 RSA 协议；小程序首轮纯 JS RSA；Web pinning；key escrow / 备份；用 JS storage-sdk 替换 Android Keystore；建 `keystore-sdk` / facade / 通用 AuthClient 大框架；把 admin v1 的 `force` / 无 aesKey 空签 / 无 AAD 当 SDK 默认。
- **改主意 / 重开评估的触发条件**：出现第二个真实请求加密客户端消费者（可议 crypto-sdk 转正 / 改准入）；真实威胁 / 合规要求跨端字段加密或 v2；Android 需要 `kid` / rotation / 用户认证；Web 真实浏览器验证显示 non-extractable / IDB / Web Locks 兼容性或性能不可接受；外部审计指出机制 / 协议缺陷；用户明确批准例外或预算。

## 12. 相关文档与证据

- [存储 / 加密 / 密钥 SDK 行业调研](../industry-research/storage-crypto-sdk-research.md) — 行业依据、来源与结论（本计划的依据）。
- [ADR 0051 客户端 SDK 下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md) · [ADR 0052 业务请求层](../adr/0052-client-business-request-layer-and-business-group.md)。
- [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) — 认证 / 日志 / 签名 / 请求层总图；[Auth 路线图](../roadmap/auth.md) · [日志与可观测 SDK 路线图](../roadmap/logging-sdk.md)。
- [最终收口计划](./auth-permission-audit-final-closure-plan.md) · [审计台账](./auth-module-audit-2026-12-15-ledger.md) · [Auth 内核重构计划](./auth-kernel-refactor-plan.md)。
- 逐文件证据与完整设计：gitignored 的 `verification-artifacts/2026-12-19-round3/reports/storage-crypto-sdk-design.md`、`storage-crypto-summary.md`、`crypto-prefixes.md`、`sdk-layout.md`、`request-layer-implementation.md`、`remaining-issues.md`；本轮收口索引见同目录 `final-round3-summary.md`。
