# 存储 / 加密 / 密钥 SDK 行业调研（2026-12-19）

> **调研问题**：三端（Web / Android APP / 微信小程序）的本地存储、加密、密钥与请求信封，哪些是平台能力、哪些是
> 可共享机制、哪些应该是业务策略？是否值得拆出 `crypto-sdk` / `storage-sdk` 两个低层 SDK？「加密两层」「密钥两层」
> 怎么切？行业依据是什么？
>
> **调研时点**：2026-12-19（Asia/Shanghai）。**性质**：公开资料调研 + 本仓代码核查；**不是合规评估，也不是第三方
> 安全审计**；不构成对任何框架 / 产品的认证。
>
> **2026-12-19 Round4 状态**：本页是调研时点快照；依据它落地的 `@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk` 已并入（[ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)），Web / admin / miniapp / mobile 接入与未做项以 [计划](../plans/storage-crypto-sdk-plan.md) 与 [路线图](../roadmap/client-sdk.md) 为准；下文「规划 / 未创建」不再代表现状。
>
> **工程落点**：[存储 / 加密 / 密钥 SDK 调研结论与实施计划](../plans/storage-crypto-sdk-plan.md)（下称「计划」）。
> 完整逐文件证据 / 调用链 / API 草案见 gitignored 的
> `verification-artifacts/2026-12-19-round3/reports/storage-crypto-sdk-design.md`；本页是可长期维护的行业调研版，
> 不复制全文。

## 0. 结论先行

1. **没有跨 Web / Android / 小程序的统一「安全存储」API**：Web 是 WebCrypto + IndexedDB + 同源脚本模型；Android 是
   Keystore（可硬件隔离）+ 原生存储；小程序是用户沙箱内的 storage / 文件 + 纯 JS 或 WXWebAssembly，**没有 OS 级
   Keystore，也没有浏览器式 `crypto.subtle` / RSA**。因此目标只能是「语义 / 端口一致 + 平台 adapter 各自实现」，
   不是「一套 JS 加密跑三端」。
2. **WebCrypto 是低层密码学 API，不是密钥库**：它不保证 key 材料防设备 / 同权限读取、不要求 zeroize；脚本注入
   等价于 RCE。`extractable: false` 只限制 `exportKey` / `wrapKey`，**不防 XSS，也不防恶意脚本调用 decrypt**；
   其价值是降低「读到 profile / 磁盘后可离线导出 raw key」的面。
3. **Android Keystore 是当前三端最强的边界**：不可导出 key、TEE / StrongBox、可要求用户认证；Capacitor 官方建议
   敏感 key / token 只留内存或放 Keychain / Keystore，`@capacitor/preferences`（SharedPreferences / UserDefaults）
   不是密钥库。现有实现应保留为原生 adapter，**不要为了统一降级为 JS 加密**。
4. **小程序侧「加密」只能买到有限纵深**：`USER_DATA_PATH` 文件与 wx storage 同属用户沙箱；`wx.setStorage` 的
   `encrypt` 选项只作用于异步 API 且需读写同时声明，不能当 OS Keystore。首轮不应在小程序做 RSA 请求加密
   （无原生 RSA；纯 JS RSA 风险高、收益不明确）。
5. **TLS 是主边界，请求 / 响应字段加密是补充**：混合信封（每次随机 AES 密钥 + 公钥包裹）是成熟模式；v1 的
   RSA-OAEP-SHA256 + AES-GCM 可作为兼容协议保留，但不应以它为模板把 RSA 握手泛化到三端。现代设计应优先
   HPKE / 标准协议 / 平台加密通道，并为后量子与算法演进留版本位。
6. **密钥应按权威分两层，而不是画成一条「aesKey → 数据」的链**：L1 本地保护层（vault root key / Keystore alias /
   小程序 key 文件 + generation / `kid` + 设备 RSA 私钥，本机生成）与 L2 服务端签发凭据（`sessionKey`、native
   `signKey`、浏览器签名 `aesKey`、AT / RT）。**`aesKey` 实为浏览器签名 secret（HMAC / HKDF），不是 AES 数据密钥**；
   请求 / 响应的一次性 AES-256 DEK 每次新生成、由 RSA 包裹，不进持久 keyring。
7. **加密拆「机制 vs 策略」两层**：机制（AES / RSA / 信封编解码 / 单步握手 / KAT）可共享，但必须无状态、不自动
   重试 / 降级 / force；是否加密、何时轮换、40011 / 40012 / 40119 的预算与 UI 是业务策略。**40119 是服务端授权的
   敏感操作 step-up，不是密码学原语**，不进 `crypto-sdk`。
8. **实施应先评审、修缺陷、做 PoC / 影子，而不是马上大改**：行业与开源实践都显示存储格式 / 密钥迁移是「单向
   升级」；没有非凭据命名空间 PoC、回滚 / 强制重登策略与真实多标签 / 真机验证，直接迁移凭据会把用户锁在门外。

## 1. 调研范围与方法

- **范围**：Web（`admin` / desktop 渲染层）、Android（`mobile-app` / Capacitor）、微信小程序（`miniapp`）的本地
  存储、加密原语、密钥层级、请求 / 响应信封；不覆盖服务端密钥管理、KMS / HSM、证书 / pinning 运维、合规认证。
- **方法**：
  1. 以官方规范、平台文档、OWASP / MASVS / MASTG、RFC 为标准与指南依据；
  2. 以 Capacitor / Expo / Capawesome / Ionic 等官方或维护中的项目文档为工程先例；
  3. 逐条对照本仓实现（admin IDB / WebCrypto、Android `SecureStore.kt`、小程序 `storage-crypto.ts`、服务端
     `rsa.service.ts` / `SignGuard`），只吸收能被本仓代码与威胁模型验证的结论；
  4. 对文档抓取失败或无法独立验证的条目明确标注，不以「读到一个标题」当结论。
- **证据等级**：① 标准 / 规范（W3C、NIST、RFC）；② 平台官方文档（MDN、Android、微信、Capacitor、Expo）；
  ③ OWASP / MASVS / MASTG 社区指南；④ 维护中的开源项目文档（Capawesome、libsodium）；⑤ 本仓代码与报告。
- **时间限制**：所有网页为 2026-12-19 检索；平台 / 库策略会变（尤其微信基础库、Android 版本、Expo / Capacitor
  行为），落地前需按当时版本复核。行业链接只作依据，不替代对目标平台的真机 / 真实浏览器验证。

## 2. 关键结论一览

| 主题          | 行业事实（依据见 §11）                                                                              | 对本仓的结论                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Web 加密      | WebCrypto 低层 API；不保证 key 防设备 / 同权限读取、不 zeroize；脚本注入≈RCE                        | 迁移 non-extractable 降低离线导出面，但不能替代 CSP / 依赖治理；不夸大                         |
| Web 密钥存储  | `CryptoKey` 可结构化克隆存 IDB；`extractable` 只控制导出；IDB 不提供保密性                          | 目标态用 IDB 存 non-extractable `CryptoKey`；密文可留 localStorage / 迁 IDB；IDB 不是 XSS 边界 |
| 并发 / 初始化 | Web Locks 是同源跨标签 / Worker 互斥原语；BroadcastChannel 只广播；IDB 事务原子                     | 初始密钥用事务二次检查；刷新互斥用 Web Locks；BroadcastChannel 仅失效通知                      |
| Android       | Keystore 不可导出、TEE / StrongBox、可要求用户认证；备份需排除；Preferences 不是密钥库              | 保留原生强实现；不重写为 JS；RT 不绑生物识别；备份 / debug / logcat 继续守                     |
| 小程序        | storage / 文件同沙箱；`encrypt` 选项仅异步 API；无 `crypto.subtle` / RSA；`getRandomValues` 2.15.0+ | 首轮不做 RSA 请求加密；storage-sdk 可做格式 + 端口 PoC；不承诺 OS Keystore                     |
| 传输 / 信封   | TLS 是主边界；混合信封成熟；RSA-OAEP 2048 明文上限 190B；RSA 有后量子迁移路线                       | v1 兼容保留（仅 admin 少数字段）；v2 另立项（kid / AAD / HPKE / 微信通道评估）；不做纯 JS RSA  |
| 轮换 / 记录   | AES-GCM 要求 IV 唯一；密钥有生命周期 / 轮换；旧 key 需保留；KEK / DEK 分离                          | 存储 v2 带 `v/alg/kid/nonce/ct/tag` + AAD；generation 轮换；不能 12B 随机 IV 无限复用          |
| pinning       | Web 不做 pin；原生 pin 有轮换 / 可用性风险，需明确威胁与控制两端                                    | 首轮不做；Web / 桌面 renderer 不 pin；Android 保留默认 TLS 校验，后续再评估 CA pin             |
| 敏感操作      | step-up 属认证 / 授权问题（MASWE-0023），不是密码学原语                                             | 40119 不进 crypto-sdk；留 admin / request + UI                                                 |

## 3. Web：WebCrypto、non-extractable、IndexedDB、Web Locks

### 3.1 WebCrypto 的能力与边界

- W3C Web Cryptography API Level 2 说明：规范**不提供新的 key 存储机制**，而是让 `CryptoKey` 可序列化，从而能存进
  IndexedDB 等支持结构化克隆的存储；这样应用可存取 key 而「不把 key 材料暴露给应用 / JS 环境」。但 §6.2 同时明确：
  规范**不保证**底层 key 材料不会被持久化到磁盘、不保证不被同权限的其他应用 / 用户读取，也不要求 zeroize；并指出
  **脚本注入等价于远程代码执行**，需要 CSP / 依赖治理等缓解。
- MDN 对 `CryptoKey.extractable` 的定义：只表示能否被 `exportKey` / `wrapKey` 导出；为 `false` 时导出抛错；API 仅在
  安全上下文可用。`CryptoKey` 可被结构化克隆 / 存 IDB，但浏览器对 IDB 存 `CryptoKey` 的长期行为与容量策略仍需实测。
- OWASP HTML5 Security Cheat Sheet 更直接：localStorage 中任何数据都可被单次 XSS 窃取 / 篡改，不应依赖它做认证 /
  授权；IndexedDB 不提供保密性，「non-extractable CryptoKey 限制导出操作，但不保证持久化 key 免受设备访问，也不能
  阻止恶意脚本使用该 key」。
- **对 Walnut**：当前 Web 主密钥 / 设备 RSA 私钥都是 `extractable=true`（主密钥存 IDB；RSA 私钥 PEM 存 master key
  加密的 localStorage 两字段），拿到 profile + 同源脚本可导出 master key 离线解密。目标态新安装的 vault 主密钥用
  non-extractable；设备 RSA 私钥若迁不可导出 `CryptoKey` 收益更大，但迁移要重建密钥 / 重登记，另立专项。**注意：
  non-extractable 不防 XSS / 不防脚本调用 decrypt，只是降低离线导出面。**

### 3.2 记录格式、IV 纪律与轮换

- MDN `AesGcmParams`：同一 key 下 `iv` 每次加密必须唯一，推荐 96-bit，随机数可以；`additionalData` 不加密但参与
  认证，解密时必须一致。NIST SP 800-38D 对随机 IV 的调用次数与输入长度有上限；OWASP Cryptographic Storage 要求把
  IV 唯一性 / 使用量纳入轮换判据。**不能因为 IV 是 12 字节随机就无限复用同一把 key。**
- OWASP Cryptographic Storage 建议：AES-GCM 等认证模式、CSPRNG 生成 key / IV；密钥要有生命周期 / 轮换；轮换时要么
  重加密，要么每条数据带旧 key ID 并保留旧 key 以解密；旧 key 退役后仍需保留一段时间以防旧备份需要；KEK / DEK
  分离用于「轮换 KEK 而无需重加密大数据」；自定义密码学 / 算法「Don't do this」；RSA 若必须用至少 2048 位并规划
  迁移，当前页面已提示后量子迁移与 RSA 密钥建立 2030 / 2035 的弃用路线。
- **对 Walnut**：当前 Web 同 origin 单 key 无 AAD；小程序 `base64(iv|ct|tag)` 无 AAD / 键绑定；Android 有 AAD=key 名
  但 alias 固定；三端都没有系统化 key rotation。目标 v2 记录：`v / alg / kid / nonce / ct / tag` + AAD（命名空间 +
  记录 key + 版本 / `exp` / key 代）+ generation 轮换。**先做对格式 / `kid` / AAD，再谈 KEK→DEK**（当前凭据量小）。

### 3.3 IndexedDB、Web Locks 与 BroadcastChannel

- IndexedDB 是异步事务存储，可直接存结构化克隆对象（含 `CryptoKey` 句柄）；事务原子，但多标签对同一 key 的
  「读后写」仍会竞态，需要事务内二次检查或 Web Locks。
- Web Locks API：`navigator.locks.request` 提供同源、跨标签 / Worker 的互斥；任务结束自动释放；支持 `ifAvailable` /
  `signal` / `steal` / 诊断；锁不跨 origin，持锁页面消失时释放（不是持久锁）。BroadcastChannel 只负责同源 browsing
  context 间的消息广播，不提供互斥，也不持久。
- **对 Walnut**：多标签首启的 vault 初始化竞态已用「单个 IDB `readwrite` 事务内二次 get + 条件 put」修复（不依赖
  Web Locks，避免可用性分支）；仍需真实 Chromium / Firefox / Safari 双标签冒烟。刷新互斥由 request 层用
  `navigator.locks`（不可用时退回进程内单飞）+ 服务端幂等 / 宽限处理；BroadcastChannel 仅做 sessionKey 同步 / 失效
  通知，不能当锁。

### 3.4 IndexedDB vs localStorage（结论表）

| 维度          | localStorage / sessionStorage                                | IndexedDB                                                            |
| ------------- | ------------------------------------------------------------ | -------------------------------------------------------------------- |
| 值形态        | 字符串；需自行 JSON / 加密封装                               | 结构化克隆；**可直接存 `CryptoKey` 句柄**；也可存二进制 / 记录对象   |
| 同步 / 异步   | 同步；会阻塞主线程                                           | 异步事务；适合 key init / 迁移 / 批量记录                            |
| 并发          | 单 key 写原子；跨 key 无事务；多标签无锁                     | 事务原子；可配 Web Locks；仍要防多标签同 key 初始化竞态              |
| XSS / profile | JS 可读；profile 文件也可读                                  | JS 可读；profile 可读 key 句柄并调 decrypt（non-extractable 也如此） |
| 适合放什么    | 密文小值、非敏感 UI 状态、session 标签页材料（仍需评估 XSS） | vault key 句柄、加密记录、需要事务的元数据 / 迁移状态                |

**建议**：目标态 Web 用 IndexedDB 保存 non-extractable `CryptoKey`（这是 IDB 相对 localStorage 的独有优势：可存
句柄而无需把 raw key 写 localStorage）；密文记录可先留 localStorage（改动最小）或迁 IDB（事务 / 迁移更强）。
不要用 localStorage 存 raw key；`sessionStorage` 只适合标签页内短期材料，不能当加密边界。

## 4. Android / APP：Keystore、原生库、备份

- **Android Keystore** 可生成 / 使用不可导出的密钥；密钥材料可驻留 TEE / StrongBox，OS 不直接访问，但被控 OS 仍可
  调用；MASTG 说明硬件支持密钥（TEE / SE）并要求 Android 7.0+，可通过 KeyInfo / Key Attestation 检查是否硬件支持。
  更严格的用户认证（`setUserAuthenticationRequired`）会提高门槛，但带来后台刷新 / 锁屏不可用等 UX 约束；StrongBox
  仅在支持设备上生效。
- **Capacitor 官方安全指南**：不要把秘密放进应用代码 / 构建环境；对必须持久化的敏感 key / token，首选只留内存
  （不落盘），或使用 iOS Keychain / Android Keystore；不要用普通 Web 存储 / Preferences 承载；CSP、仅 HTTPS 亦被
  强调。`@capacitor/preferences` 映射 `UserDefaults`（iOS）/ `SharedPreferences`（Android），只是轻量 KV，不是
  密钥库。Capawesome Secure Preferences：Android key 在 Keystore、密文在 `SharedPreferences`，iOS 用 Keychain。
- **Expo SecureStore**（React Native，不是本项目依赖）：Android 值存 `SharedPreferences`、由 Android Keystore 加密；
  iOS 走 Keychain（卸载重装同 bundle 仍可能保留）；无 Web 等价；大 payload 可能被平台拒绝；`requireAuthentication:
  'biometry'` 的数据在生物识别设置变更后不可用；Android Auto Backup 需专门排除。它印证了「原生密钥库 + 平台存储 +
  认证 / 备份策略」的惯例与坑。
- **备份**：Android `allowBackup` / dataExtractionRules 应显式处理；MASWE-0006 把「敏感数据未从备份排除」列为弱点。
  当前仓 `allowBackup=false` + 备份规则 + Keystore alias 删除策略方向正确。
- **keytar 已归档**（2022-12-15，只读），且它是 Node / 桌面主进程的 OS keychain 绑定，不适用于 WebView / 小程序；
  不应列为前端 / 移动端方案。桌面若需更高保障，Electron 主进程 `safeStorage` / 原生 keychain 才相关，但它不覆盖
  renderer 的 IDB / localStorage。
- **对 Walnut**：现有 Android `WalnutSecureStorage` 已是三端最强实现（不可导出 Keystore AES-256-GCM、12B IV、
  128-bit tag、AAD=key 名、`commit()`、解密失败清 prefs + alias、备份排除、`loggingBehavior:none` 防 Capacitor
  logcat 泄 token）。保留为原生 adapter / 端口实现，**不重写为 JS 加密**；目标 storage-sdk 只定义能力 / 记录 /
  轮换语义，Android 可以以「强 `SecureVault` adapter」满足，而不要求 key 导出。不要为「统一三端」把 Android
  Keystore 换成 JS 加密 + 普通存储。当前无用户认证 / StrongBox；debug 构建仍可 CDP 读内存。

## 5. 小程序：存储、文件、随机数、加密能力

- `wx.setStorage` 官方文档：数据存本地缓存；**单 key 上限 1MB，总量 10MB**；提供 `encrypt` 选项，开启后
  `setStorage` 与 `getStorage` 必须同时声明 `encrypt:true`；且该选项属于**异步** `wx.setStorage` API（当前项目用
  同步 `wx.getStorageSync/setStorageSync`，不在这个加密接口上）。公开资料 / 本仓此前研究称该平台加密为 AES-128、
  密钥由微信客户端管理；**本次未重新实测其强度与是否可被同沙箱脚本读取，不能把它当 OS Keystore**。
- `wx.env.USER_DATA_PATH` 给开发者一个可自由读写的本地用户文件目录（`wx.getFileSystemManager`）；文件与 storage
  同属小程序用户沙箱。当前「key 独立文件 + 密文 wx storage」能防「只导出 storage」，不能防「同沙箱脚本 / root /
  hook 同时读文件与 storage」。
- `wx.getRandomValues` 提供密码学安全随机数，基础库 2.15.0 起支持，低版本需兼容；当前 `storage-crypto.ts` 已用并
  失败即 fail，不用 `Math.random` 回退。
- 小程序没有浏览器式 `crypto.subtle`；本仓现有代码以纯 JS 实现 AES-GCM / HMAC（用 NIST / Node 向量对拍），没有
  RSA-OAEP / 密钥对生成能力。`wx.getUserCryptoManager` / 「小程序加密网络通道」提供微信维护的用户维度 key，用于
  请求 / 响应包再加密和签名（基础库 2.17.3+）；需要后端对接与协议设计，不是可随意替换的本地 API。
- **对 Walnut**：小程序不能作为「首轮请求加密泛化」的落点——没有现成 RSA-OAEP / 密钥对能力；纯 JS RSA 会引入
  大体积、性能、填充 / 侧信道、随机数等多重风险，且无真实需求验证。首轮保持 TLS + sign-sdk HMAC 请求签名 +
  现有 AES-GCM 存储；若未来业务要求小程序字段加密，先评估微信用户加密通道或专门审计的方案 / 协议 v2。
  storage-sdk 在小程序可做「格式 + 端口」PoC：key 文件作为 `VaultKeyProvider`（明确弱于 Keystore）、`EncryptedRecord`
  v2 加 AAD / `kid`、复用 / 审计现有 AES-GCM（新增 AAD 或选用经审计库需单独评审）；旧明文迁移在 vault 不可用时
  `return raw` 应登记 / 修正；`sessionKey` 只内存、AT / RT / signKey 加密、deviceId 明文的边界与用途正确。

## 6. 请求加密与协议：TLS、混合信封、重放、pinning、后量子

- **TLS 是主边界**，不是可选替代品。请求字段加密 / 响应加密属于应用层补充；W3C 明确脚本注入等价 RCE，TLS 只能防
  恶意网络中间人，不能防 XSS。OWASP MASVS-NETWORK 覆盖网络传输安全（移动端 identity pinning；Web 不适用）。
- **混合信封是成熟模式**：每次随机对称 key（AES-GCM）加密数据，公钥（RSA-OAEP 或现代 KEM / HPKE）只包裹数据 key。
  RSA-OAEP-SHA256 2048 的明文上限为 190B（MDN `SubtleCrypto.encrypt`），适合包 32B key 或 60B `key||iv||tag`，不适合
  直接加密大 payload。OWASP 建议 OAEP 用维护中的库、RSA 至少 2048 位并规划迁移；现代设计应优先 HPKE / 标准协议，
  而非自创握手。
- **RSA 不是长期方向**：OWASP 当前页面已明确「RSA key establishment 在 2030 后弃用、2035 后禁用」的 NIST 迁移
  指引，并提示后量子威胁下「先存密文、后解密」的风险；长期机密数据应考虑 ML-KEM / 标准化混合方案。对短生命周期
  请求字段加密（每次会话 / 请求）风险较低，但协议设计应为算法 / KEM 演进留版本位。libsodium sealed boxes
  （X25519 + XSalsa20-Poly1305）是非交互匿名公钥加密的成熟替代，但官方明确**不是后量子安全**；它适合「给接收方
  公钥发消息」，不是带认证的交互握手替代。
- **握手需要认证，否则只是密钥分发**：公钥加密的机密性取决于「拿到的接收方公钥是否真实」；如果注册 / 获取公钥
  可被主动中间人替换，响应信封 / 密钥下发的机密性失效。当前 `/security/sign/initial` 与 `/security/rsa/public-key`
  都是 `@Public` 且 `SignFree`，没有客户端持有私钥的证明（PoP）或独立认证；实际真实性依赖 TLS + 设备签名 cookie。
  因此不要把 admin 的「RSA 握手」包装成端到端认证，也不要把它作为 TLS 的替代。
- **重放 / 降级**：签名侧 admin 用 `X-Timestamp`（±5min）+ `X-Nonce`（Redis 一次性）+ HMAC，native 时间窗内越窗
  40113，这是防重放的主要应用层机制；**加密信封本身不解决重放**，它不是认证协议。协议降级必须有版本 / 算法白名单，
  服务端拒绝未知 / 过低版本；客户端不能「协商失败就退回明文 / 空签」。当前无 aesKey 时返回空 `X-Sign`、解密失败
  曾静默 null 的行为是历史兼容，不能作为新 SDK 默认策略（响应解密已改 fail-closed；空签 / 无 aesKey 仍属旧兼容）。
  轮换应允许双读（旧 `kid` 解密、新 `kid` 加密），版本字段必须在认证范围内（AAD / 签名）。
- **pinning 的代价**：OWASP Pinning 指南明确「Do not pin in web applications」，浏览器已移除 HPKP；原生端也只建议
  在明确威胁、能控制两端且能可靠发新 pinset 时才 pin；pin 通常选 CA 公钥 + 至少一个备份，单 leaf pin 会因续期
  断裂。当前项目未做 pinning；在没有明确威胁 / 运维能力前，保持默认 TLS 校验是合理默认；若后续加，仅原生 / 桌面，
  先做 CA 公钥 + 备份 pin + 轮换演练，并接受可用性风险。
- **对 Walnut**：v1（RSA-OAEP-SHA256 + AES-GCM）作为兼容协议可保留；它只服务 admin 的少数敏感字段，且受 TLS
  保护，风险可接受。不要以 v1 为模板把 RSA 握手扩成所有端的新协议：小程序没有 RSA 原语、Android 有更强原生能力、
  Web 又不能 pin。v2 若要做，先设计再实现：`v` / `alg` / `kid`、AAD 绑定字段 / 用途 / 版本、服务端双读、旧 kid
  退役、错误码语义；考虑 HPKE / 标准库或服务端评估微信加密通道；必要时引入 PoP。不要在 SDK 里先造一个没有服务端
  接受路径的 v2。签名与加密分开：sign-sdk 已有 HMAC / 时间戳 / nonce 重放防线；加密 SDK 不重新发明 nonce /
  时间戳，也不把仓库入签名 raw（现状加密在签名前，签名覆盖密文；SDK 不应改变顺序）。

## 7. 密钥生命周期、轮换与记录格式

- **OWASP MASVS / MASWE 映射**（工程判据，不意味着本仓要机械宣称合规）：key rotation 未实现是 MASWE-0015；敏感
  数据未从备份排除 MASWE-0006；敏感操作未做 step-up MASWE-0023；存储未加密 / 密钥不在平台 keystore / 日志泄露
  分别对应 MASVS-STORAGE 的弱点。
- **轮换**：密钥应有 generation / `kid`；记录带 `kid` 与版本；先写新 key、再写新记录、再切读、最后退役旧 key；任何
  崩溃点重启后不丢可读数据；不先删旧 key；旧记录双读窗口；退役后拒旧记录。KEK→DEK 可把「轮换 KEK」与「重加密
  数据」解耦，但首轮凭据量小，先做对 `kid` / AAD / generation。
- **迁移是单向升级**：v2 是新前缀 / 新格式；读兼容 v1、写只写 v2；旧 key / 旧数据保留到验证完成；回滚旧 app 读不了
  v2，必须预置强制更新 / 重登策略；不长期双写。这条对小程序的「手动上传发布」尤其关键。
- **日志 / 错误**：不把 key、ticket、aesKey、ticket 原文、口令、OTP 写日志；错误只带 stage / reason 枚举；测试夹具
  只用固定测试向量或运行时生成的假值；报告 / 断言只打摘要。
- **对 Walnut**：服务端 `sign.cache` 的 debug 日志泄露已在 Round3 修复（只记 deviceId + payload length，5 tests）；
  响应解密失败已 fail-closed；Web vault 初始化竞态已用事务二次检查修复。仍缺：v2 记录 / AAD / kid / rotation、
  Web 密钥对单记录、小程序旧明文迁移、cache 面日志门禁覆盖。

## 8. 相近开源 / 行业实践与迁移教训

- **Ionic Secure Storage / Capawesome Secure Preferences / Expo SecureStore**：都验证了「原生密钥库 + 平台存储 +
  备份 / 认证策略」的模式，也显示**没有**跨 Web / 原生 / 小程序统一的安全存储方案；本仓自研 Android 插件方向与
  行业一致，无需新增依赖。
- **Electron `safeStorage` / OS keychain**：桌面主进程可借 DPAPI / Keychain / kwallet 保护设备私钥；但 renderer
  （admin）的 IDB / localStorage 不会自动受保护；Linux `basic_text` 等退化需 fail-closed。当前 desktop 主进程仅
  用于设备密钥，不能把它当 admin 存储保护。
- **keytar**：已归档，只适用于 Node / 桌面主进程；不选。
- **libsodium sealed boxes**：X25519 + XSalsa20-Poly1305，匿名发送方，接收方仅需公钥；API 简单、实现成熟；但非
  后量子、需要接收方静态密钥管理，且与当前 WebCrypto / RSA v1 不同。适合作未来 v2 的候选思路，不适合在无后端 /
  审计的情况下直接替换现协议。
- **HPKE（RFC 9180）**：标准化混合公钥加密框架，支持认证模式；适合作为「请求 / 响应字段信封 v2」的基础，但需
  两端库 / 向量 / 协议状态（重放、上下文绑定）配套；不能只换个库名就当完成。
- **迁移教训**：①先把已知高风险缺陷关掉再搬代码（否则分不清旧 bug 与迁移回归）；②crypto 先做影子不改 wire；
  ③storage 先做新命名空间不碰登录态；④request 层先接端口不反向依赖 SDK；⑤跨端 v2 另立项（没有服务端双读 / 协议 /
  威胁确认就做端侧 v2，只会制造「客户端能加密但服务端不认」的半成品）。

## 9. 本仓映射：四个边界、两层密钥、两套 API

```
apps（UI / 路由 / 平台 adapter / 组合根）
  └─ @walnut/request（packages/business/request；策略、重试、重放、错误表）
        ├─ @walnut/http（机制；不动）
        └─ 端口：SessionPort / SignerPort / RequestCryptoPort / CapPort / StepUpPort …
                 ├─ sign-sdk（已落地）
                 ├─ auth-sdk（规划，建议 sdk/auth；原型暂停、未落地）
                 ├─ crypto-sdk（规划，无状态机制；仅 admin 一个真实消费者 → 先 PoC / 内部 core）
                 └─ storage-sdk（规划，加密 KV / keyring / rotation）→ crypto-sdk
                        └─ 平台 adapter：WebCrypto + IDB / Android Keystore（保留原生）/ 小程序 key 文件 + wx storage
```

- **四个边界**：`crypto-sdk` 无状态；`storage-sdk` 不知道 token / session 语义；认证 SDK 不把 `sessionKey` / `signKey` /
  `aesKey` 放进本地 keyring，也不依赖 storage / crypto；`request` 不实现密码学 / 存储 / 密钥生命周期；app 是唯一
  平台 / UI 组合根。`request` 与认证 SDK 不互相运行时 import（`SessionPort` 由 request 定义，认证 SDK 实现它）。
- **两套 API / 两层**：机制（crypto-sdk）vs 策略（request + adapter）；本地保护层（L1）vs 服务端签发凭据（L2）。
- **40119**：服务端 `SensitiveGuard` 查 Redis `sensitive_op` 15min，客户端弹 VerifyAuth；它是授权 / 认证 step-up，
  **不属密码学**，不进 crypto-sdk；目前仅 admin 实现客户端 40119，移动 / 小程序无处理；出现第二个真实消费者前也
  不建议抽通用 SDK；未来最多把纯描述符 / 状态放认证 SDK，UI / 方式词表 / 重放预算仍归 app / request。
- **`aesKey` 改名**：它是浏览器签名 secret（HMAC / HKDF），不是 AES 数据密钥；建议新 SDK / 文档改称
  `signSecret` / `browserSignSecret`，wire 旧字段兼容保留；否则会把密钥体系误画成「aesKey → 数据」。
- **Android 保留原生**、**小程序首轮不做 RSA**、**不做 pinning / 不做全量加密 / 不做 key escrow**。
- **准入**：`storage-sdk` 有 Web + 小程序两端需求，可先立项；`crypto-sdk` 当前只有 admin 一个真实客户端消费者，
  严格说不满足 SDK 准入第 1 条，先 PoC / 内部 core 或用户明确批准例外；不要为了立 SDK 先把 admin 代码搬过去。

## 10. 威胁模型与对外口径

- **真正的安全边界**：TLS（主通道）＋ CSP / 依赖治理（防 XSS）＋ 服务端撤销 / 短 TTL / 风险守卫＋ OS 密钥库
  （Android）＋ 进程 / 设备隔离；不是客户端字段加密。
- **请求 / 响应信封买到什么**：字段级补充机密性（当前仅 `lockPwdHash` 等少数请求字段、`aesKey` / `B` / Ali STS 等
  响应字段，不是全量）；**不**认证用户、**不**防主动 MITM（TLS 之外）、**不**防 XSS、**不**解决重放 / 回滚、**不**
  提供端到端不可否认。
- **Web 存储加密不是 XSS 防线**：`sessionKey` 在 sessionStorage 明文、AT / aesKey 在内存、BroadcastChannel 传
  sessionKey；XSS 可读可调 decrypt。non-extractable 只降低离线导出面。
- **Android**：debug 构建仍可 CDP 读内存；当前无用户认证 / StrongBox；保护上限是「release 不可调试 + Keystore +
  备份排除 + logcat 脱敏」。
- **小程序**：加密只防「只拿 storage 快照」，不防同沙箱脚本 / root / hook；key 文件与 storage 同沙箱。
- **对外口径**：明确「客户端加密不是 XSS / 认证 / 回滚安全边界」，不夸大、不做合规承诺；对外文档 / 评审写清定位。

## 11. 来源清单（检索 2026-12-19）

### 标准 / 规范

- [W3C Web Cryptography API Level 2 — Key Storage / Security considerations](https://www.w3.org/TR/webcrypto/#key-storage) — `CryptoKey` 可序列化存 IDB；不保证底层 key 防设备 / 同权限访问、不要求 zeroize；脚本注入≈RCE。
- [NIST SP 800-38D — GCM](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf) — GCM IV 唯一性 / 调用次数 / 输入长度要求（本页经 MDN / OWASP 指引引用）。
- [RFC 9180 — HPKE](https://www.rfc-editor.org/rfc/rfc9180.html) — 标准化混合公钥加密框架；v2 候选。
- [OWASP MASVS-NETWORK](https://mas.owasp.org/MASVS/08-MASVS-NETWORK/) — 网络传输安全与 identity pinning 的适用语境。
- [MASWE-0015 Key Rotation Not Implemented](https://mas.owasp.org/MASWE/MASVS-CRYPTO/MASWE-0015/) · [MASWE-0006 Sensitive Data Not Excluded From Backup](https://mas.owasp.org/MASWE/MASVS-STORAGE/MASWE-0006/) · [MASWE-0023 Step-Up Authentication Not Implemented](https://mas.owasp.org/MASWE/MASVS-AUTH/MASWE-0023/) — 轮换 / 备份排除 / step-up 的弱点枚举。
- [MASTG-KNOW-0043 Android KeyStore](https://mas.owasp.org/MASTG/knowledge/android/MASVS-STORAGE/MASTG-KNOW-0043/) · [MASTG-KNOW-0047 Cryptographic Key Storage](https://mas.owasp.org/MASTG/knowledge/android/MASVS-STORAGE/MASTG-KNOW-0047/) — Android Keystore 不可导出 / 硬件支持 / 用户认证与 StrongBox 的边界。

### 平台 / 官方文档

- [MDN — Web Crypto API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API) · [CryptoKey.extractable](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable) · [Structured clone algorithm](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm) — WebCrypto 可用面；`extractable` 只控制 export / wrap；`CryptoKey` 结构化克隆。
- [MDN — IndexedDB API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) · [Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) · [BroadcastChannel](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel) — 事务存储 / 同源互斥 / 消息广播（不是锁 / 不持久）。
- [MDN — AesGcmParams](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) · [SubtleCrypto.encrypt()](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/encrypt) — IV 唯一 / AAD；RSA-OAEP 2048/SHA-256 最大明文 190B。
- [Android Developers — Android Keystore system](https://developer.android.com/privacy-and-security/keystore) · [Auto Backup](https://developer.android.com/identity/data/autobackup) — Keystore / 备份的官方口径（本次抓取超时，供复核；结论以 MASTG、Expo 文档与仓内实现互证）。
- [Capacitor Security Best Practices](https://capacitorjs.com/docs/guides/security) · [Capacitor Preferences](https://capacitorjs.com/docs/apis/preferences) — 敏感 key/token 只内存或 Keychain / Keystore；Preferences 是轻量 KV 不是密钥库。
- [Capawesome Secure Preferences README](https://github.com/capawesome-team/capacitor-plugins/blob/79ac8aa6f3cdfa6f4256dc7974949e53a9d0185d/packages/secure-preferences/README.md) — Android Keystore + SharedPreferences；iOS Keychain。
- [Expo SecureStore](https://docs.expo.dev/versions/unversioned/sdk/securestore/) — Keystore / Keychain 实践；无 Web；payload 限制；生物识别变更 / 备份坑。
- [微信开放文档 — 存储](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/storage.html) · [wx.setStorage](https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorage.html) — wx storage 隔离 / 容量；`encrypt` 选项需读写同时声明且属异步 API；不能当 OS Keystore。
- [微信开放文档 — 文件系统](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/file-system.html) — `USER_DATA_PATH` 可自由读写；与 storage 同沙箱。
- [微信开放文档 — wx.getRandomValues](https://developers.weixin.qq.com/miniprogram/dev/api/device/crypto/wx.getRandomValues.html) — 基础库 2.15.0+ CSPRNG；当前代码已 fail-closed 使用。
- [微信开放文档 — 小程序加密网络通道](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/user-encryptkey.html) — 另有微信维护的用户维度 key；需后端对接，可作未来评估项。

### OWASP / 开源实践

- [OWASP HTML5 Security Cheat Sheet — Storage APIs](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html) — localStorage 可被 XSS 读写；IDB 不保密；non-extractable 不防恶意脚本 / 设备访问。
- [OWASP Cryptographic Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html) — AES-GCM、CSPRNG、轮换、KEK / DEK、OAEP、RSA 迁移 / 后量子提示。
- [OWASP Pinning Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Pinning_Cheat_Sheet.html) — Web 不做 pin；多数 App 默认 TLS 校验；pin 的威胁 / 轮换 / 备份条件。
- [libsodium — Sealed boxes](https://doc.libsodium.org/doc/classical_cryptography/sealed_boxes) — X25519 + XSalsa20-Poly1305；匿名发送；非后量子；替代方向而非直接替换。
- [atom/node-keytar](https://github.com/atom/node-keytar) — 2022-12-15 归档；仅桌面 / Node；不选。

## 12. 局限与复核

- 本文是**公开资料 + 本仓代码**的工程调研，不是渗透测试 / 合规审计 / 第三方认证；「行业常见」不等于「本仓已满足」。
- 部分官方页面（如 Android Keystore / Auto Backup）本次抓取受限，结论以 MASTG、Expo 文档与仓内实现互证；落地前
  需按目标 Android / 微信基础库 / 浏览器版本复核。
- 未在本轮执行：真实浏览器双标签、安全上下文 / 非安全上下文、Safari / Firefox 的 IDB `CryptoKey` 行为、真机
  Keystore / StrongBox、微信真机低版本基础库、HPKE / 后量子实现评估。这些属于计划 §8.4 的真实设备 / 发布门禁。
- 平台行为、库版本与威胁面会变（尤其微信基础库、Android 版本、Expo / Capacitor 与浏览器存储策略）；本页结论应
  随 [计划](../plans/storage-crypto-sdk-plan.md) 的阶段评审与真机证据更新。
