# 请求签名与反爬行业调研（2026-12-19）

> **定位**：回答「TikTok / 抖音的多签名层、淘宝 / 京东 / 小红书、海外大厂的请求签名 / Bot Management / 设备证明到底怎么做；
> 哪些值得 Walnut 借鉴、哪些不值得」。工程落点见 [请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md) 与
> [ADR 0054（Proposed）](../adr/0054-request-signing-hardening-v2-and-device-proof.md)。
>
> **方法与边界**：基于截至 2026-12-19 可公开访问的官方文档、公开标准、公开仓库 / 逆向博客与 vendor 文档整理；
> **未**对任何目标站点做实测、抓包或绕过验证，**不提供**可直接复用的绕过代码、密钥或完整算法步骤。
> 来源按可信度标注：【官方】【标准】【vendor】【公开逆向】【推断】。TikTok / 抖音、淘宝 / 京东 / 小红书 的**内部风控签名**没有公开规范，
> 下文相关描述来自第三方逆向资料，算法会变、可能过时，**只用于架构借鉴，不作为事实承诺或实现依据**。
>
> **配套现网基线**：[设备与请求安全](../backend/permissions/request-security.md) §5.4 / §9、[四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md)。
> 本页是冻结语料（不参与 `lint:docs-refs` 路径校验）；如与现行实现冲突，以现行文档与代码为准。

## 0. 结论速览

1. **没有「一个更花的 HMAC」这种银弹。** TikTok / 抖音是多层（Web 多签名 + 设备 / 会话 token + 环境校验 + VM；App 多 header + 设备注册 + 载荷加密）；
   淘宝 / 京东 / 小红书是「公开平台 API 的标准签名」与「C 端 H5 / App 的私有反爬层」两条线并存；海外大厂更多用
   边缘 Bot Management（TLS / HTTP 指纹 + ML / 行为）+ 平台设备证明 + 服务端风险，而不是只靠客户端签名。
2. **公开、可文档化的签名层其实很标准**：淘宝开放平台 / MTOP 的 `appKey + timestamp + nonce + method + path → HMAC-SHA256`、
   `X-Timestamp` / `X-Nonce` / `X-Signature` / `X-Signature-Version` 与「时间戳过期 / nonce 重复 / 签名失败」三类错误，
   与 Walnut v1 的设计**同构**（见 §3.1；MTOP 新签不含 body；`h5st` 属京东，不是淘宝）。v1 不是「不专业的自研 HMAC」；v2 的增量价值在 canonical 确定性、响应完整性、
   版本 / 灰度、epoch 分域、一次性 challenge 与设备 / 风险绑定，而不是换一种更复杂的哈希。
3. **C 端反爬层与「请求完整性签名」是两种东西**：TikTok 的 `a_bogus` / `X-Gnarly`、抖音的 VM / 环境校验、
   京东 `h5st` / JCAP、小红书 `x-s` / Shield、淘宝 `_m_h5_tk` / `x-sign` 都带**设备 / 环境 / 行为 / 版本**信号，
   靠混淆、VM、native .so、频繁变更维持成本；其结论往往是「抓官方 SDK / 起真实浏览器 / 持续跟踪」——
   **1:1 复刻不可持续**，且常与目标平台 ToS 冲突。Walnut 不复制这条路。
4. **海外大厂的设备 / App 证明是平台相关、真机相关、需要服务端校验的信任信号**：Google Play Integrity（app / device / account verdicts）、
   Apple App Attest / DeviceCheck、Android Key Attestation / StrongBox；Web 与小程序**没有**同等级通用证明（微信 SOTER 是生物认证，
   不是通用 App 完整性证明）。证明结果应作为风险 / 信任等级，不是身份或授权（§4.2）。
5. **标准路线（路线 B）**：OAuth DPoP（RFC 9449）、HTTP Message Signatures（RFC 9421）、mTLS（RFC 8705）、WebAuthn（step-up）
   是更标准、更长期的方向（非对称密钥、不共享 secret、响应也可签），但密钥登记 / 轮换 / 吊销 / 多端兼容成本高，
   **不建议作为 80% 首版**；如果未来要求「密钥不出设备 / 标准化」，再单独立 ADR（§4.3）。
6. **对 Walnut 的 80% 建议**：保留 v1；优先做 canonical v2 + raw body hash、显式版本头与双读、epoch / purpose HKDF 分域、
   高风险操作一次性 ticket（**优先替代敏感操作 15 分钟设备级授权重放** + CAP / Risk 绑定）、成功 JSON 响应签名、可灰度 / 可回滚；
   **不做** 1:1 白盒 / VM、不做指纹身份、不默认上第三方 WAF / 设备证明。
   第三方 WAF / Play Integrity / App Attest / WASM signer 是 P2 可选，需预算、合规、真机与账号（详见计划 §3–§4、§7）。

## 1. 先把概念分层（否则会把不同问题混成一个「签名」）

| 层                  | 回答的问题                               | 典型手段                                                       | 本仓现状 / 归属                                        |
| ------------------- | ---------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------ |
| 认证 / 授权         | 你是谁、能做什么                         | OPAQUE / passkeys / AT / RBAC / Policy Center                  | 已有（§[认证与权限](../backend/permissions/index.md)） |
| 传输安全            | 链路是否被窃听 / 篡改                    | TLS、证书校验、pin、mTLS                                       | 已有（TLS；mTLS 未做）                                 |
| 请求完整性 / 防重放 | 请求是否被改、是否新鲜、是否本人持有密钥 | canonical + HMAC / 非对称签名、timestamp、nonce、ticket        | v1 已有；v2 规划（本调研）                             |
| 客户端 / 设备证明   | 是不是正版 App、真机 / 未 root、安装来源 | Play Integrity、App Attest、Key Attestation、SOTER（生物认证） | 未做；P2 可选                                          |
| 反自动化 / 风控     | 是不是机器人、行为是否异常、是否撞库     | 边缘 Bot Management、CAP / PoW、风险分、速率限制、行为分析     | CAP / Risk / Device / Rate 已有；边缘 WAF 未接（P2）   |
| 载荷加密 / 机密性   | 服务端 / 中间层是否不该看到明文          | TLS、字段信封、payload 加密（TTEncrypt 类）、E2E               | 少量字段信封；全量 / E2E 未做（另立线）                |
| 反逆向 / 白盒       | 让读代码 / 改环境更难                    | 混淆、WASM、native .so、VM、反调试、环境校验                   | 仅构建混淆（成本项，不是边界）；不做白盒 / VM          |

> 一个系统可以同时有上面多层，但**签名不是认证，也不是设备证明，更不是反爬的全部**。把这几层分开看，才能判断「还差什么」。

## 2. TikTok / 抖音：多签名层、设备注册与 VM

### 2.1 Web：X-Bogus / X-Gnarly / a_bogus + 环境绑定

公开逆向资料显示（**公开逆向，非官方**）：

- **用户点名的 `spleenish/tiktok-api` 不是「当前可用的签名库」**：它更像「2026-03/05 的算法教学快照 + 付费 `tikapi.dev` 服务客户端」。
  本地 Python 只覆盖 Mobile `X-Argus` / `X-Gorgon` / `X-Ladon` / `X-Khronos`、Web `X-Bogus` 与 `TTEncrypt`；`X-Gnarly`、`msToken`、`verifyFp`、
  DPoP、设备注册 / 激活 / 签名 v1/v2 都走付费 API。仓库无 LICENSE / release / 测试 / CI，`SIGN_KEY` 硬编码、README 与代码有漂移
  （如 X-Argus 写 AES-OFB、代码用 AES-CBC）、存在死代码与无回复 issue；**只能当架构读物，不能作为实现或密钥来源**。
  [spleenish/tiktok-api](https://github.com/spleenish/tiktok-api)（**公开逆向 / 无 LICENSE**，2026-12-19 快照 374★）。
- **X-Bogus（较早）**：公开仓库把它复现为「参数 / body 双重 MD5 + UA 的 RC4/base64/MD5 + 时间 + 移位 base64」等自定义管线；
  `X-Gnarly` / `a_bogus` 等较新参数与 `msToken` / `ttwid` / `device-id` 等 cookie / token 一起出现（不同年代仓库覆盖范围不同）。
  `msToken` / `ttwid` / `webid` 等 token 多由平台**服务端签发**（公开逆向资料显示 msToken 走 mssdk token 接口），不是纯本地算法。
- **浏览器环境是签名输入的一部分**：`carcabot/tiktok-signature` 直接用 **无头浏览器加载 TikTok 官方 SDK（webmssdk）** 生成 `X-Bogus` / `X-Gnarly`；
  返回的 `signed_url` 必须搭配返回的 `user_agent` 使用（「signature is tied to the browser environment」）；
  它按身份维护独立 cookie jar + 代理，签满 500 次 / 30 分钟退役并支持 `/report` 上报，提供 `/fetch` 走真实浏览器兜底。
  [carcabot/tiktok-signature](https://github.com/carcabot/tiktok-signature)（**公开逆向**；README 称 MIT、GitHub API 快照 license 为 null，以仓库为准）。
  这恰好说明：**即使攻击方也倾向「复用官方 SDK + 真实浏览器」而不是 1:1 重写**，因为算法 / 环境校验持续变化。
- **`Evil0ctal/Douyin_TikTok_Download_API` 的 `signing/` 是最值得借鉴的「可运营」设计**：native Python 默认 → 按端点风险率切 browser-rpc 兜底 →
  低比例**影子对拍**（X-Bogus 精确比、a_bogus 结构比、X-Dynosaur 比 SDK build）→ 漂移告警；并把「哪些端点受签名保护」建模成 `protected path` 清单。
  [Evil0ctal/Douyin_TikTok_Download_API](https://github.com/Evil0ctal/Douyin_TikTok_Download_API)（Apache-2.0，活跃）。
- **抖音 Web 的 `a_bogus`（2026-08 版本）**：`hanzheng1954/douyin-abogus-analysis` 记录了 71KB 内联 JSVM 运行时、`webmssdk` 的 `X-Bogus`（webrt VM）、
  `bdms` 的 `a_bogus`（紧凑栈式 VM，796 个程序）；管线含环境校验（如属性可写性 / 原生类型探测）、SM3 × 5 哈希、
  时间戳 / 周序号 / 环境校验和 / 熵 / pageId / aid / 屏幕尺寸、逐字节 XOR / 位运算混合、约 180 字符 base64 输出；
  仓库给出 **L0–L8 九层版本追踪**（内联运行时 → 组件版本 → VM 表 → 算法内核 → 参数面 → 风控策略 → 业务接口 → 环境面）、
  每日 / 每周 / 触发式巡检与固定熵确定性对拍，说明**算法 / 信号会变，需要持续维护**。
  [hanzheng1954/douyin-abogus-analysis](https://github.com/hanzheng1954/douyin-abogus-analysis)（**公开逆向 / 无 LICENSE**）。
- 其他公开仓库（`justscrapeme/tiktok-web-reverse-engineering` 的 X-Gnarly 纯 JS、`ylcangel/douyin_sign` 的 a_bogus / msToken、
  `davidteather/TikTok-Api` 用 Playwright 跑真实浏览器、`iqbalmh18/tiktok-signer` 的移动端 DeviceProfile 等）多把签名封装成
  「可直接调用的 signer 服务 / 库」，并常与代理池、cookie 池、TLS 指纹（如 `curl_cffi`）组合。这些属于生态工具，**不是官方协议**；许可证 / 合规状态各异。
- **确定性不是弱点**：公开资料显示 X-Bogus 同一秒 / 同 query / 同 UA 可复现，而 a_bogus 含毫秒时钟 + 噪声抽取、无法逐字节复现
  （只能按结构不变量对拍）。同一签名在有效期内仍可被重放，平台靠服务端 nonce / 风险 / 身份状态约束；
  **Walnut 的一次性 nonce + 时间窗比它们更严格**，不必为了「像它们」给签名加随机熵。

**架构读法**：TikTok Web 不是「一个 HMAC 保全部」——至少叠了：
① 应用 API 的签名参数（`X-Bogus` / `X-Gnarly` / `a_bogus`，含环境 / 时间 / 页面上下文）；
② 会话 / 设备 token（cookie、msToken、ttwid、device-id 等）；
③ 运行时环境校验（类型 / 可写性 / 原生函数 / 浏览器信号）；
④ 服务端风控 / 验证码 / IP / 账号维度（公开资料难以完整观测）；
⑤ headless 浏览器 / 代理 / 会话刷新等「运营侧」成本。
**收益**：显著提高普通脚本 / 爬虫门槛；**代价**：持续逆向、环境适配、性能、封号 / 法律风险、ToS 冲突。

### 2.2 Mobile：X-Argus / X-Gorgon / X-Ladon / X-Khronos + TTEncrypt + 设备注册

公开逆向仓库（[spleenish/tiktok-api](https://github.com/spleenish/tiktok-api)、[ssovit/x-gorogn-khronos-argus-ladon](https://github.com/ssovit/x-gorogn-khronos-argus-ladon)、
[tr4cex/TikTok-Encryption](https://github.com/tr4cex/TikTok-Encryption)、[iqbalmh18/tiktok-signer](https://github.com/iqbalmh18/tiktok-signer)）的共性描述：

| 层            | 公开资料中的角色                                                   | 备注（公开逆向，可能过时）                                                                                                                                           |
| ------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `X-Argus`     | 主签名 / 设备证明式 header                                         | protobuf 序列化 → SM3 → SIMON → AES → base64（README 写 AES-OFB，公开代码用 AES-CBC —— 文档 / 代码漂移）；含设备 / app / 请求 / 环境字段；有 `dyn_seed` 1–8 / 多版本 |
| `X-Gorgon`    | 次要完整性 header                                                  | 由参数 / payload / cookies 派生                                                                                                                                      |
| `X-Ladon`     | 轻量 token                                                         | 绑定 `app_id` / `license_id` 等应用许可信息                                                                                                                          |
| `X-Khronos`   | 时间戳                                                             | 与 `X-Argus` 等一起发送                                                                                                                                              |
| `TTEncrypt`   | 载荷加密                                                           | AES + 自定义 S-box + gzip 等（不同版本实现有差异）                                                                                                                   |
| 设备 / 账号层 | 设备注册、`deviceId` / `iid`、`license_id`、app version、cookie 等 | App 需先完成设备激活 / 注册，签名输入包含设备 / 版本字段                                                                                                             |
| 运行时        | native 库、环境检测、动态 seed、频繁版本更新                       | 依赖 App 版本 / 机型 / 动态下发的 seed 等                                                                                                                            |

**架构读法**：Mobile 侧是一条「设备注册 → 多 header 签名 → 载荷加密 → 服务端校验」的链路，**不是单个 HMAC**；
它把「设备 / App / 版本 / 许可证 / 动态 seed」都变成签名输入，从而让「拿旧算法重放」「换端重放」更难。
但同样：**没有公开规范、版本一变就要重追**；第三方仓库无法作为生产依赖。

> **可信度校正（来自 Round6 `research-tiktok-signing.md`）**：`spleenish/tiktok-api` 的本地算法只有上述快照，且硬编码 `SIGN_KEY`、无设备注册流程
> （设备 / 激活在付费 API）；它不是一个「拿到就能用」的库。`iqbalmh18/tiktok-signer` 工程化相对好（有测试、显式 `DeviceProfile`），
> 但仍是 2026-08 快照。任何「抄算法」的路线都会先面对「版本 / 密钥 / 设备 / 环境」四重漂移。

### 2.3 对照表（TikTok / 抖音）

| 维度               | Web（TikTok / 抖音）                                                                  | Mobile（TikTok / 抖音）                               |
| ------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 签名形态           | 多参数（X-Bogus / X-Gnarly / a_bogus 等）+ token / cookie                             | 多 header（X-Argus / X-Gorgon / X-Ladon / X-Khronos） |
| 是否含环境 / 设备  | 是（UA、浏览器环境、页面上下文等）                                                    | 是（设备 / app / 版本 / license / dyn seed 等）       |
| 是否含时间 / 熵    | 是（X-Bogus 同秒可复现；a_bogus 含毫秒 + 噪声、不可逐字节复现）                       | 是（X-Khronos + 动态 seed / nonce 类字段）            |
| 载荷加密           | 有 `TTEncrypt` / 压缩等资料（不同端）                                                 | 有 TTEncrypt                                          |
| 白盒 / VM / native | JSVM / VM、混淆 SDK、反调试                                                           | native .so / 加壳 / 环境检测                          |
| 对抗变化           | 频繁；需 trace / 重抓 / 更新基线                                                      | 频繁；依赖 App 版本 / 设备信息                        |
| 运营设计           | 身份池 / 代理池 / browser-rpc fallback / 影子对拍 / `protected path` / L0–L8 版本追踪 | 类似（设备注册、版本 / 机型 / 动态 seed 管理）        |
| 复刻成本           | 极高且持续                                                                            | 极高且依赖真机 / 反调试                               |
| 可借鉴             | 分层、环境绑定、版本化、服务端风险                                                    | 多 header 分层、设备注册、载荷加密（按需）            |
| 不借鉴             | 1:1 复刻算法 / VM / 白盒、抄代码、依赖非官方仓库                                      | 同上；不把「设备指纹」当身份                          |

> 来源等级：本节 TikTok / 抖音 内部算法细节均为【公开逆向】；官方公开文档并未定义这些参数。仓库许可证不一（部分无许可证），
> 不复制其中代码 / 密钥 / 完整算法步骤；如涉及合规场景，请咨询法务并遵守平台条款。

## 3. 淘宝 / 京东 / 小红书：公开平台签名的「标准」，与 C 端反爬的「复杂」

这三家更适合拿来对照 Walnut 的现状：它们同时有**可文档化的开放平台 API 签名**（与 v1 同构）和**不公开的 C 端反爬层**。

### 3.1 淘宝：开放平台 / MTOP 的签名是标准 HMAC

**【官方】淘宝开放平台（TOP）Sign 鉴权**（[官方文档](https://developer.alibaba.com/docs/doc.htm?treeId=837&articleId=121839&docType=1)，页面更新 2024-08-23）：
调用入参新增 `sign_timestamp` 与 `sign`；`sign_timestamp` 是毫秒级时间戳；把参数名和参数值排序拼接后，用 **HMAC-SHA256** 生成签名。文档还强调不要同时配置同名入参。

**【官方】MTOP 签名**（[官方文档](https://open.m.taobao.com/docs/doc.htm?treeId=843&articleId=122185&docType=1)）：

- 签名串：`appKey={appKey}&timestamp={timestamp}&nonce={nonce}&method={method}&path={path}`（可选 `openIdAppKey`）；
- `signature = hmac_sha256(signString, signSecret)`（hex）；旧 appkey 模式会用两个 secret 拼接；
- 请求头：`X-App-Key`、`X-Timestamp`、`X-Nonce`（建议 32 位随机串）、`X-Signature`、`X-Signature-Algorithm: HMAC-SHA256`、`X-Signature-Version: v1`；
- 错误语义：`TIMESTAMP_EXPIRED`、`DUPLICATE_NONCE`、`SIGNATURE_VERIFY_FAILED`。
- 注意：官方 MTOP 新签**不含 body**（只覆盖 appKey / timestamp / nonce / method / path）；Walnut 的 body 覆盖是加分项，应保留并修好 canonical，
  不需要为了补 body 去复刻 C 端私有层。

这与 Walnut v1 的 `X-Sign` / `X-Timestamp` / `X-Nonce`、HMAC-SHA256、时间窗 + nonce 去重、**版本 v1** 几乎同构 ——
说明 v1 的方向是业界公开 API 的标准做法；同时 MTOP 已经把「`X-Signature-Version`」做成显式头，也印证了 v2 做版本协同的合理性。

**【公开逆向】C 端 H5 / App 的额外层**：淘宝 / 天猫至少还有两条私有谱系 ——
① **mtop H5 经典 `sign`**：从 `_m_h5_tk` cookie 取 token 前 32 位，`sign = MD5(token + "&" + t + "&" + appKey + "&" + data)`，`t` 为毫秒时间戳；
`_m_h5_tk` 由服务端在 cookie / 响应中下发并轮换（逆向 / 二手：[1688-Decryptor](https://github.com/ihmily/1688-Decryptor)、[auction-mcp](https://github.com/dayicorp/auction-mcp)）；
② **App 原生安全 SDK**：`TBSDKSecurity factorSign:…` 一次产出 `x-sign`、`x-mini-wua`、`x-sgext`（同一调用返回），由 native 采集设备 / 环境材料；
公开逆向用 iOS 二进制模拟执行（[看雪：淘宝 x-sign 模拟执行](https://bbs.kanxue.com/thread-290932.htm)）。
这些与公开的 MTOP 签名**不是同一层**，也不是给开放平台调用方用的。（**公开逆向，非官方**；具体算法 / 参数会变，仅作分层参考。）

> **纠正**：`h5st` 是**京东**的 H5 风控参数，不是淘宝参数 —— 本轮公开资料（JdApis、h5st 系列博客等）一致指向京东；「淘宝 h5st」未得到可靠官方 / 逆向来源支持。

### 3.2 京东：开放平台 API 的 MD5 / appSecret 规则 + C 端 h5st / JCAP

**【官方】京东联盟开放 API 签名文档**（[官方帮助](https://union.jd.com/searchResultDetail?articleId=108188&keyword=API)）：
系统级参数含 `method`、`timestamp`（`yyyy-MM-dd HH:mm:ss`，允许服务端 **10 分钟**时间误差）、`v`、`sign`、`vender_id` 等；
签名规则是 `md5(appSecret + 排序后的 key+value 串 + appSecret)` 后转大写（key 升序，value 不做 URL encode）。
这是经典、稳定、可文档化的「应用级 API 签名」。京东开放平台帮助页（[question-465](https://help.jd.com/oapihelp/question-465.html)）也描述了同类的系统级参数 / 时间误差 / 签名规则。

**【公开逆向】C 端 H5 / App 的额外层**：逆向仓库 [JdApis](https://github.com/cv-cat/JdApis) 的 README 提到 `h5st`（5.3 / `tk03`）、
device ticket、WebM 指纹、JCAP 运行时、`curl_cffi` TLS 等；公开博客还记录 `h5st 5.0` 分析、登录页 `jcap` wasm 滑块等
（[一篇 h5st 分析](https://hybpjx.cn/posts/%e6%9f%90%e4%b8%9ch5st50%e5%88%86%e6%9e%90%e6%b5%81%e7%a8%8b/)、[52pojie 帖](https://www.52pojie.cn/forum.php?mod=viewthread&tid=2134338)）。
更细的公开分析显示：`h5st` 存在 `tk03` / `tk04` 版本画像（由 `request_algo` 决定分支）；登录 / 验证码链为 `risk.js → jcap_sid → jcap` 三段
（WASM 常驻，成功后下发 `vt` 验证票据）；WebM / 设备画像 / `h5st` / `jcap` 使用**同一套版本画像**，要求全链路自洽。
这些是 **C 端反爬层**：随版本 / 活动变化，依赖浏览器 / 设备 / 行为，且常与 TLS 指纹、代理、账号池结合。
（**公开逆向 / 第三方博客，非官方**；只用于说明「公开 API 签名 ≠ C 端反爬」。）

### 3.3 小红书：x-s / x-t / x-s-common + App Shield

**【公开逆向】Web**：公开逆向仓库 [xhshow](https://github.com/Cloxl/xhshow)（MIT，~1,127★）返回 `x-s`（`XYS_…`）、`x-s-common`、`x-t`（毫秒时间戳）、
`x-b3-traceid` / `x-xray-traceid` / `x-mns` / `xy-direction` 等参数；`x-s` 对 GET 用 `uri + params`、POST 用 `uri + payload`，
只需 `a1` cookie 即可生成；`x-s-common` 需完整 cookies；`x-rap-param` 基于 API 路径 + body 计算，是 feed / 搜索 / 发布等额外风控头；
`a1`（52 位）/ `web_id` 可生成；`SessionManager` 维护「固定页面加载时间戳 + 单调递增计数器」模拟连续操作（README 自述实验性）。
社区分析称 `x-s` 升级引入 WASM（X3 由 124 位数组经 wasm 加密后与 `mns0101_` 前缀组合；[CSDN：xhs x-s 升级后 xys 纯算](https://blog.csdn.net/gaoliang2021/article/details/149666887)）。
**【公开逆向】App**：仓库 [Xiaohongshu-Shield-Algorithm](https://github.com/RedNote/Xiaohongshu-Shield-Algorithm) 描述 App 侧 `libxyass.so` 的原生 Shield 算法：
输入 `URI + QueryString + xy_common_params + xy_direction + xy_platform_info + xy_scene + payload`，经白盒 AES-128-CBC、变种 MD5、变种 RC4 + Base64 等阶段；
密钥 / 材料含 `device_id`、hmac、build_id、TBox 表等；公开仓库自述已纯 Python 还原（测试至 v9.19.2）。
（**公开逆向，非官方**；不展开算法细节，不复制代码。）

### 3.4 对照表（淘宝 / 京东 / 小红书）

| 维度                    | 淘宝                                                                                                                 | 京东                                                                                        | 小红书                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 可文档化的开放 API 签名 | `sign_timestamp` + `sign`（HMAC-SHA256）；MTOP：appKey/timestamp/nonce/method/path → HMAC-SHA256 + 版本头 + 三类错误 | `sign` = MD5(appSecret + sorted params + appSecret) 大写；timestamp 10 分钟容差             | 未见公开的同等开放平台签名规范；C 端为主                                                 |
| 公开 / 官方来源         | 开放平台 / MTOP 官方文档                                                                                             | 联盟 / 开放平台官方文档                                                                     | 主要来自逆向仓库 / 社区                                                                  |
| C 端 H5 / App 额外层    | mtop `_m_h5_tk` + `sign`（MD5）；App `x-sign` / `x-mini-wua` / `x-sgext`（TBSDKSecurity，逆向）                      | `h5st`（`tk03`/`tk04` 版本画像）/ `jcap` / `jcap_sid` / `vt` / WebM 指纹 / TLS 指纹（逆向） | `a1` / `x-s` / `x-t` / `x-s-common` / `x-rap-param`；App `shield`（`libxyass.so`，逆向） |
| 关键教训                | 标准签名（公开 API）与私有反爬分层；不要把私有的复杂层照搬到自有内部系统                                             | 同上；开放 API 签名简单稳定，C 端复杂且频繁变化                                             | 强依赖混淆 / native / 设备 / token；复刻成本高                                           |
| Walnut 可借鉴           | 公开 API 的标准 HMAC + nonce / timestamp / 版本头（v1 已同构；v2 加版本 / 响应 / ticket）                            | 时间容差 / 参数排序 / 密钥包裹等基础规则                                                    | 不借鉴其白盒 / native 强度；只在必要时把**风控信号**和**设备证明**作为可选层             |

### 3.5 其他平台补充（简述）

| 平台          | 公开做法（摘要，均为【公开逆向】/【二手】）                                                                                                                                                                                                                                          | 可借鉴点                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **拼多多**    | 搜索接口 `anti_content` 由混淆 JS（`RiskControl` / `kt()`）根据浏览器环境 / 行为生成不透明串；2019 分析，当前版本未验证（[腾讯云 2019 分析](https://cloud.tencent.cn/developer/article/1558856)、[Review_Reverse](https://github.com/lateautumn4lin/Review_Reverse)）                | 环境 / 行为参数是风控信号，不是请求完整性签名；不要用环境指纹替代签名                                                                                                |
| **微博**      | App `libslib.so` 的 `SLib` native 方法（`nativeInit` / `nativeNewCalculateS` 等）生成 `S` 参数；Web `x-s`/`x-t` 与 App 是两套体系（[看雪：S 参数分析](https://bbs.kanxue.com/thread-287884-1.htm)）                                                                                  | native / 设备绑定提高成本；但 unidbg 等仍可模拟执行                                                                                                                  |
| **B 站**      | WBI：`img_key` + `sub_key` 每日轮换 → `mixin_key`；`wts` + 参数排序 → `w_rid = MD5(query + mixin_key)`；缺 / 错 → `v_voucher` 进入挑战流程（[WBI 文档](https://github.com/SocialSisterYi/bilibili-API-collect/blob/e99f64c9b5c2bbd156e95ca254620378a22697f7/docs/misc/sign/wbi.md)） | 服务端每日下发共享 key + 时间戳 + 挑战升级（`v_voucher`）；无 nonce，Walnut 的 per-request nonce 更严；共享每日 key 可被复刻                                         |
| **Instagram** | 没有单一 HMAC：`X-IG-Device-ID` / Family Device ID / `X-IG-WWW-Claim`（来自响应头 `x-ig-set-www-claim` 回传）/ `X-Pigeon-Session-Id` / `LSD`（来自页面）/ `csrftoken` 等「服务端签发 → 客户端回传」字段 + 服务端 ML（[instagrapi](https://github.com/subzeroid/instagrapi)）         | 多字段设备 / 会话声明 + 服务端判定；server-issued claim 可被脚本回传，不能当身份根                                                                                   |
| **YouTube**   | `visitorData` + **PoToken / BotGuard**：拉取解释器 + bytecode 程序 → 执行 challenge → `GenerateIT` 拿 integrity token → 铸造 PoToken，与 visitor / 上下文绑定（[BgUtils](https://github.com/LuanRT/BgUtils)、[YouTube.js](https://github.com/LuanRT/YouTube.js)）                    | 动态下发 challenge + 运行时 attestation + 与 session 绑定；Walnut 不做自定义 VM，但可借「一次性 challenge + 服务端签发 token」的设计（用 ticket / attestation 近似） |

## 4. 海外大厂 / 反爬 / 设备证明 / 标准

### 4.1 边缘 Bot Management：看的是「连接 + 全局行为 + 环境」，不只是签名

- **Cloudflare Bot Management**（[bot score 文档](https://developers.cloudflare.com/bots/concepts/bot-score/)、[Bot Management 概念](https://developers.cloudflare.com/bots/concepts/bot-management/)、
  [JA3/JA4 文档](https://developers.cloudflare.com/bots/additional-configurations/ja3-ja4-fingerprint/)、[Turnstile](https://developers.cloudflare.com/turnstile/)）：
  bot score 1–99（1 = 很可能自动化，99 = 很可能人类），来自启发式、ML（Adaptive Intelligence）、异常 / 行为检测、JavaScript detections 等；
  JA3/JA4 TLS 指纹识别客户端连接特征；Bot Management 细粒度分数 / JA3/JA4 主要面向 Enterprise 套餐；
  Turnstile 是无感 / 交互式人机验证。Cloudflare 官方也提示 bot score 主要来自其全球网络观测的请求特征（headers、会话、浏览器信号）与匿名数据。
- **DataDome Device Check**（[官方文档](https://docs.datadome.co/docs/device-check)）：在端上运行 JS 收集数百个信号（屏幕 / 环境 / 硬件 / JS 挑战等），
  检测自动化框架、伪造环境 / 设备；无需用户交互；结果回传服务端决定放行 / 拦截 / 升级 CAPTCHA；对可疑请求按需触发，合法用户验证一次后记住结果。
  官方定价页（2026-12-19 抓取）：Essentials **$3,830/月**、Advanced **$8,670/月**（按请求量 / RPS 档；采购需询价）。
- **Akamai Bot Manager**（[产品页](https://www.akamai.com/products/bot-manager)）：bot score 0–100（0 = human，100 = bot）；行为检测为 Premier 档；传感器脚本 + 边缘信号；
  **HUMAN**（[官网](https://www.humansecurity.com/)）、**Kasada**（[官网](https://www.kasada.io/)）：商业 Bot Management 类别，能力大致涵盖客户端 / 设备指纹、行为与 ML、挑战 / 拦截；
  具体内部信号与效果以 vendor 文档 / POC 为准（**vendor 自述，未独立验证**）；HUMAN 官网本次抓取 403，仅二手。
- **国内替代**：阿里云 WAF / 验证码、腾讯云天御、数美、极验等（多为商务询价；部分二手价格仅量级，需以官网 / 商务为准），
  对境内业务在节点可达性、发票 / 数据境内方面可能更合适；同样需要 POC 与合规评估。
- **TLS / HTTP 指纹**：`lexiforest/curl_cffi` 等工具可模拟浏览器 TLS / HTTP2 指纹（[curl_cffi](https://github.com/lexiforest/curl_cffi)，MIT），
  说明单看 TLS 指纹也会被对抗；边缘层需要持续模型 + 多信号。

**读法**：边缘 Bot Management 与 Walnut 的请求签名**不是替代关系**：
边缘在 TLS / HTTP 指纹、IP 信誉、全站流量模型、JS / 行为检测上有全局视角；应用签名在会话 / 业务 / 权限 / 数据上下文上有优势。
真正稳的做法是两者叠加（边缘风险分 → 应用 CAP / step-up / 拒绝），而不是「自研一个比 Cloudflare 还强的签名」。

### 4.2 平台证明（Attestation）：平台相关、真机相关、只能当信任信号

| 平台 / 能力                                                                                                                                                                                                                                                                                                                                                           | 说明（官方来源）                                                                                                                                                                                                                                                                                                                                                                      | 适合做什么                                                                         | 限制 / 不适用                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Google Play Integrity API**（[overview](https://developer.android.com/google/play/integrity/overview)、[verdicts](https://developer.android.com/google/play/integrity/verdicts)）                                                                                                                                                                                   | 服务端校验 app / device / account 等 verdicts（`appIntegrity` / `deviceIntegrity` / `accountDetails` 等），可选 `playProtect`、`appAccessRisk`、`recentDeviceActivity`、`deviceRecall`（beta）等；使用硬件支持的安全信号；**必须核对 `requestPackageName` + `requestHash`/nonce + timestamp**，设备等级 `MEETS_BASIC_INTEGRITY` < `MEETS_DEVICE_INTEGRITY` < `MEETS_STRONG_INTEGRITY` | 检测篡改 App、非认证 / 模拟器环境、异常高频设备等；作为登录 / 高风险操作的信任信号 | 需 Google Play 分发 / Play Console / 云项目；依赖 GMS（国内大量 Android 无 GMS）；AVD、侧载、无 Play 服务设备受限（测试响应 / 降级）；默认每日请求量有限（官方文档示例 10,000/天，可申请提高）；**不是**唯一反滥用手段（官方明确建议配合其他信号） |
| **Android Key Attestation / StrongBox**（[官方](https://source.android.com/docs/security/features/keystore/attestation)）                                                                                                                                                                                                                                             | 硬件支持的密钥证明（KeyStore attestation），可校验密钥在 TEE / StrongBox 中生成；Play Integrity 的底层信号之一                                                                                                                                                                                                                                                                        | 设备密钥 / 签名的硬件绑定（如移动端非对称密钥）                                    | 需要原生开发与设备支持；Web / 小程序不可用；不是「机器人证明」                                                                                                                                                                                     |
| **Apple App Attest**（[服务端校验](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server)、[DCAppAttestService](https://developer.apple.com/documentation/devicecheck/dcappattestservice)）                                                                                                                               | 服务端发一次性 challenge → 客户端 `DCAppAttestService` 生成 / 证明 key → 上传 attestation / keyId → 服务端验证；后续请求用 assertion；receipt 含 risk metric；先 `isSupported`                                                                                                                                                                                                        | iOS 原生 App 的高风险操作信任信号                                                  | 需 entitlement / 真机 / 服务端验证；官方称**并非所有设备支持**（先 `isSupported`、需 fallback）；模拟器 / 部分设备可用性未逐一验证；与 Android 不通用                                                                                              |
| **Apple DeviceCheck**（[官方](https://developer.apple.com/documentation/devicecheck)）                                                                                                                                                                                                                                                                                | 每设备少量持久状态位 + 服务端查询 / 更新（不提供强 App 证明）                                                                                                                                                                                                                                                                                                                         | 轻量「设备已标记 / 已使用」状态、风控备注                                          | 不是请求完整性证明；需 Apple 开发者账号；覆盖能力有限                                                                                                                                                                                              |
| **微信 SOTER**（[生物认证](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/bio-auth.html)、[startSoterAuthentication](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/soter/wx.startSoterAuthentication.html)、[verify_signature](https://developers.weixin.qq.com/miniprogram/dev/server/API/soter/api_verifysignature.html)） | 小程序端调用系统指纹 / 人脸认证，返回 `resultJSON` / `resultJSONSignature`，服务端 `verify_signature` 验签（SHA256withRSA/PSS）；Android root 场景会返回安全状态；**只返回验证结果 / 签名，不给密钥 / 不做 KEK**                                                                                                                                                                      | 小程序内的**用户生物认证 / step-up**（如支付 / 敏感操作确认）                      | **不是** App 完整性 / 设备证明；不防脚本调用；不能替代请求签名 / 风险；仅微信小程序                                                                                                                                                                |
| **Web**                                                                                                                                                                                                                                                                                                                                                               | 没有跨浏览器、可强制执行、普遍可用的设备证明；WebAuthn / passkeys 是用户 / 凭证级认证；各种浏览器 attestation 提案不是可依赖的通用标准                                                                                                                                                                                                                                                | Web 上只能用 CAP / Turnstile / 第三方 WAF 风险分 / 服务端行为等信号                | 不要把 Web 的「指纹」或「混淆」说成设备证明；不承诺防 XSS / 同源脚本                                                                                                                                                                               |

**读法**：Attestation 能提升「这是不是正版 App / 真机 / 未篡改」的置信度，但：
① 只能作为**信任等级 / 风险信号**，不能替代认证 / 授权；② 需要真实设备、平台账号、服务端验签、隐私声明；③ 覆盖不到 Web / 小程序；
④ 攻击者可以「养真机 / 用真机自动化」；⑤ 失败不能直接封号，应降级到 CAP / step-up / 拒绝高风险操作。
Walnut 现状（Android AVD / iOS 模拟器为主、真机未验、miniapp 无 OS 证明）下，**不建议 80% 首版上**，列为 P2 需用户拍板。

### 4.3 标准路线：DPoP / HTTP Message Signatures / mTLS / WebAuthn

- **OAuth DPoP（RFC 9449）**（[RFC](https://www.rfc-editor.org/rfc/rfc9449.txt)）：OAuth 的 sender-constrained token；客户端用非对称私钥对请求做 proof，
  服务端绑定 token 与公钥（`cnf.jkt`）；请求头含 `DPoP`，含 `htm` / `htu` / `iat` / `jti` / nonce 等，支持服务端 nonce 与重放防护。
  与 Walnut 的 v2 有相似目标（per-request proof、nonce、绑定 token），但基于**非对称密钥**而不是共享 HMAC secret；是「密钥不出设备」的正统路线。
- **HTTP Message Signatures（RFC 9421）**（[RFC](https://www.rfc-editor.org/rfc/rfc9421.txt)）：标准化的 HTTP 请求 / 响应成分签名（`Signature-Input` / `Signature`），
  可签 method / path / query / headers / body digest 等，支持对称 / 非对称；比自定义 canonical 更标准，但需要客户端 / 网关 / 工具链生态支持与规范实现成本。
  若未来希望「标准格式 + 可审计」，可作为 v3 / 路线 B 的候选；80% 用自定义 v2 更快落地。
- **mTLS（RFC 8705）**（[RFC](https://www.rfc-editor.org/rfc/rfc8705.txt)）：客户端证书 + 证书绑定 token；适合内部服务 / 原生设备 / 有 PKI 的组织；
  浏览器 / 小程序不可行，证书签发 / 轮换 / 吊销运维成本高。
- **WebAuthn / passkeys**（[W3C](https://www.w3.org/TR/webauthn-3/)）：用户持有的凭证 / 用户存在性验证；适合登录与**高风险操作 step-up**，
  不是每请求的 bot 防御或请求完整性签名；Walnut 已有 WebAuthn MFA 基础（见认证文档）。
- **其他标准**：**RFC 9700** OAuth 2.0 Security BCP（sender-constrain / PKCE / 重定向安全）、**RFC 6238** TOTP（现有 MFA 的时间步防重放）、
  **RFC 9162** Certificate Transparency（Web 端用 CT + HSTS + CSP，不做证书 pinning）、RFC 9458 OHTTP（隐私代理；本仓不涉及）。
- **OWASP API Security Top 10**（[2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)）、**ASVS**（[官网](https://owasp.org/www-project-application-security-verification-standard/)）、
  **MASVS**（[官网](https://mas.owasp.org/MASVS/)）：强调认证 / 授权 / 资源消耗 / 业务流控制、服务端校验、日志 / 监控；MASVS Resilience 讨论反逆向 / 反篡改，
  但也承认其提高成本而非绝对防护；不要用客户端签名替代服务端授权 / 限流。
- **合规**：GDPR Art.32（[条文](https://gdpr-info.eu/art-32-gdpr/)）与《个人信息保护法》（[gov.cn 全文](https://www.gov.cn/xinwen/2021-08/20/content_5632486.htm)）要求安全措施与数据最小化 / 合法处理；
  PIPL 第 28 / 29 / 51 / 55 条涉及敏感个人信息（生物识别等）、单独同意、加密 / 去标识化、个人信息保护影响评估（PIA）；设备指纹 / attestation / 生物识别需
  告知目的 + 必要性 + 同意 / 单独同意 + 保留期 + 共享清单（Google / Apple / 微信 / WAF 厂商）。**GB/T 22239-2019 等保 2.0** 关注身份鉴别 / 访问控制 / 安全审计 /
  入侵防范 / 数据完整性保密性 / 个人信息保护；《网络安全法》要求网络日志留存不少于 6 个月（审计 / 登录 / 风险事件保留策略需对齐）。
  引入第三方 WAF / 设备证明 / 指纹 SDK 可能涉及设备标识、IP、行为数据与跨境传输，需隐私 / 法务 / DPO 评估（**非法律意见**）。

**读法**：DPoP / RFC 9421 / mTLS 是「更强的、标准化的路线 B」；它们能解决共享 secret 被提取 / 服务端拖库的问题，但仍然不直接解决「合法会话自动化」与「风控」。
短期 80% 采用自定义 canonical v2 + 现有 HMAC 体系是工程折中；长期若要求标准化 / 密钥不出设备，再评估 DPoP 或 RFC 9421 + 设备密钥。

## 5. 横向对照：Walnut v1 在哪里、v2 该借什么

| 能力            | TikTok / 抖音                              | 淘宝 / 京东 / 小红书                               | 海外大厂 / 生态                                             | Walnut v1（`main` `c9bbdb39`）                                          | Walnut v2（80% 规划）                                                |
| --------------- | ------------------------------------------ | -------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 请求签名        | 多签名参数 / 多 header + 环境              | 开放 API：HMAC / MD5 标准签名；C 端：h5st / x-s 等 | 主要靠边缘 / 平台，不强调自研应用 HMAC                      | 四端统一 browser-style HMAC（设备 RSA + PoP；旧 native signKey 已退役） | 保留 HMAC；canonical v2 + raw body hash + 版本 + epoch + 响应        |
| 时间戳 / nonce  | 是（时间 + 熵 / 动态字段）                 | 是（timestamp / nonce / 10 分钟 / 错误语义）       | 边缘 / 标准协议各自处理                                     | ±5 分钟；nonce 660s；`SIGN_TICKET` 长期 cookie                          | v2 past 120s / future 60s + 独立 nonce 命名空间；高风险一次性 ticket |
| 设备身份        | device-id / ttwid / 设备注册 / license     | 设备 / 账号 / token / 指纹                         | Play Integrity / App Attest / DeviceCheck / Key Attestation | 服务端签发 deviceId + 设备 RSA（Web / Desktop）                         | 保留；device key 绑定 + R2-B 旧钥 proof（P1）                        |
| App 证明        | native / VM / 环境校验；无公开平台证明细节 | 逆向显示 native 安全 SDK / 盾                      | 平台 attestation 为主                                       | 未做；native browser-only 已合并（旧 signKey 退役）                     | 80% 不做；P2 Play Integrity / App Attest                             |
| 反自动化 / 风控 | 高（VM / 环境 / 服务端 / CAP）             | 高（私有反爬 + 设备 / 行为）                       | 边缘 Bot Management + CAP + 风险                            | 自研 CAP / Device / Risk / Rate + Policy Center                         | 保留；可选 third-party WAF / riskRef（P1/P2）                        |
| 载荷加密        | TTEncrypt 类                               | 部分（HTTPS 为主，私有字段）                       | TLS 为主；少量端到端 / 字段加密                             | 少量字段信封；非全量                                                    | 不做全量；字段信封维持；真 E2E 另立线                                |
| 版本 / 变更     | 算法频繁变、版本追踪                       | h5st 等多版本；开放 API 稳定                       | vendor 模型持续更新                                         | v1 无浏览器版本头；native 有 v1 信封                                    | `X-Sign-Version` 双读 + 灰度 + 回滚 + 指标                           |
| 白盒 / 混淆     | 重（VM / native / 反调试）                 | 重（h5st / x-s / wasm / native）                   | 边缘 JS 检测 / 平台证明                                     | 构建混淆（成本项）                                                      | 明确不做 1:1；WASM / native 仅 P2 可选                               |
| 标准化          | 无公开规范                                 | 开放 API 部分标准；C 端无                          | DPoP / RFC 9421 / mTLS / WebAuthn / OWASP                   | 自研、文档化                                                            | 仍自研 v2；标准路线 B 作为长期选项                                   |
| 主要收益        | 高门槛，但高维护 / 合规风险                | 同左                                               | 强识别 + 平台信任，但成本 / 隐私 / 覆盖有限                 | 已覆盖基本完整性 / 会话绑定                                             | 确定性、响应完整性、版本治理、可灰度；不追求「绝对防爬」             |
| 主要代价        | 持续逆向 / 封号 / 法律                     | 同左                                               | 订阅 / 合规 / 真机 / 平台限制                               | P2-5、无响应签名 / ticket / 版本                                        | 双读 / 兼容 / 测试 / 运维成本                                        |

### 5.1 v1 已经做对的（不要为了「像 TikTok」而推翻）

- 公开 API 风格的标准 HMAC-SHA256 + timestamp + nonce + 版本化思路（MTOP 也这么做），且浏览器 / native 都有服务端强制验签；
- 双因子 `HKDF(sessionKey, aesKey)` 绑会话；设备 RSA + PoP 绑设备；CAP / Device / Risk / Lock / 限流 / 权限链完整；
- 密钥 / 错误码 / 重试预算 / 审计 / 测试 / 文档已是可维护体系。

### 5.2 该补的（80% 内，来自本调研的「缺口」）

1. **canonical 确定性**：raw body hash + 长度前缀 + content-type，修 `P2-5`；去掉 UA。
2. **服务端 challenge + CAP / Risk 绑定**：高风险操作一次性 ticket（`sid/deviceId/kid/method/path/bodyHash`，60s，GETDEL），
   签发以通过 CAP / step-up 为前提并写入 ticket 记录；把 `SIGN_TICKET` 长期 cookie 与一次性凭证区分；用**端点保护清单（sign tier）**决定哪些路由需要。
3. **响应完整性**：成功 JSON 响应签名绑定 requestNonce；客户端 fail-closed。
4. **版本 / 生命周期 / 治理**：显式 `X-Sign-Version`、双读、无静默降级、版本注册表、影子对拍 / 漂移告警、指标、回滚、sunset。
5. **密钥分域 / 轮换**：per-epoch / purpose HKDF + `kid`；无状态、可边界切换。
6. **R2 残余**：旧钥 proof / 已认证会话绑定（B 类）；device key 绑定；这是 PoP-A 之后的下一层。
7. **用户在场 / 风控加分项（P1）**：WebAuthn / passkey step-up 用于高风险操作；请求序列 / 业务幂等键作为风控信号（不做硬拒）。
8. **可观测**：按版本 / 失败原因 / ticket / 响应签名打点；否则无法灰度 / 回滚 / 判断是否继续投入。

### 5.3 不值得照搬的（明确不选）

- 1:1 复刻 TikTok / 抖音的 VM、白盒、自定义密钥调度、反调试、native .so；维护成本高且仍可逆。
- 把浏览器指纹 / 行为埋点当身份；把 CAP 分数当授权；把「混淆」当安全边界。
- 给所有请求上服务端 challenge（每请求 +1 RTT）；只在**高风险操作**做一次性 ticket，普通请求保留 nonce + 时间窗。
- 继续把「敏感操作 15 分钟设备级授权、验证后重放原请求」当一次性凭证；v2 应改为 action / resource / bodyHash 绑定的一次性 step-up ticket。
- 为了「反爬」做全量载荷加密 / 真 E2E；除非威胁模型明确要求「服务端不可信」，否则属另一条线（OPAQUE `exportKey` 等）。
- 直接引入未授权 / 无许可证的逆向仓库或其算法片段；合规风险与可持续性都不可接受。

### 5.4 什么情况下才值得升级到 P2 / 复杂版

| 若主要问题是…                  | 优先考虑                                                            | 而不是                          |
| ------------------------------ | ------------------------------------------------------------------- | ------------------------------- |
| 请求篡改 / 响应被中间层改      | v2 canonical + 响应签名                                             | 换更复杂的 HMAC / 白盒          |
| 无密钥脚本伪造 / 重放          | 现有 v1 + v2 ticket/nonce 已够；先看 40112/40113 指标               | 上第三方 WAF                    |
| 合法会话的自动化 / 撞库 / 爬取 | 服务端 Risk / 行为 / CAP / step-up、边缘 WAF、设备证明（P2）        | 继续加请求签名层                |
| 共享密钥被提取 / 服务端拖库    | DPoP / RFC 9421 / 非对称会话密钥 / mTLS（路线 B）或设备证明         | 只靠混淆 / 白盒 / 更频繁换 HMAC |
| 原生 App 被改包 / 模拟器       | Play Integrity / App Attest（P2，真机 + 平台账号）                  | 纯 JS HMAC 加固                 |
| 管理后台被脚本刷               | 内部系统通常不是爬虫目标；先看威胁模型与账号安全 / MFA / 限流 / WAF | 把 TikTok 级方案搬进后台        |

> **优先级判据**：先用现有监控回答「到底哪类攻击在发生」；没有数据的复杂化往往是过度设计。

## 6. 对 Walnut 的落地建议（与计划 / ADR 对齐）

- **采纳 80% 简化版**（[计划](../plans/request-signing-hardening-plan.md) §3）：canonical v2 + raw body hash、`X-Sign-Version` 双读、
  epoch / purpose HKDF 分域、高风险操作一次性 ticket（**替代敏感操作 15 分钟重放** + CAP / Risk 绑定）、成功 JSON 响应签名、
  端点保护清单、v2 nonce / 非对称时间窗（past 120s / future 60s）、灰度 / 回滚 / 指标。
  native browser-only 已并入 Round6（旧 `signKey` 退役）；v2 首版只覆盖已认证浏览器通道，native 四端 v2 接入放 P1。
- **P1 再评估**：R2-B 旧钥 proof / 设备 key 绑定（需用户拍板恢复路径）；独立 first-party `riskRef`；批量 ticket；错误壳响应签名；native 统一；
  WebAuthn / passkey step-up 与请求序列 / 幂等键（低成本加分项）。
- **P2 可选、需拍板**：Play Integrity / App Attest / DeviceCheck；第三方 WAF / Bot Management / CAPTCHA；
  WASM / native signer（只提逆向成本）；DPoP / RFC 9421 / mTLS 路线 B；全量载荷加密 / 真 E2E 另立线。
- **明确不做**：1:1 白盒 / VM / 自定义算法复刻；指纹身份；把签名当唯一安全边界；把 CAP / attestation 当授权。
- 参考决策：[ADR 0054（Accepted，Round7 已落地 P0 + R2-B）](../adr/0054-request-signing-hardening-v2-and-device-proof.md)；现状 / 已实施与剩余章节：
  [设备与请求安全](../backend/permissions/request-security.md) §9（P1/P2 仅文档、未实施）。

## 7. 来源与可信度

> 访问日期均为 2026-12-19；原始抓取 / 仓库快照保存在 gitignored 的 `verification-artifacts/2026-12-19-round6/research/`
> （`tiktok-signing/`、`bigtech-signing/`），本文不复制其中的密钥 / 完整绕过实现。Round6 另有 gitignored 报告
> `reports/research-tiktok-signing.md`（`spleenish/tiktok-api` 真相、同类仓库对比、80% 阶段建议）与
> `reports/research-bigtech-signing.md`（淘宝 / 京东 / 小红书 / 海外大厂 / 设备证明）；本页按两份报告的结论提炼，逐仓库证据与未验证项以原报告为准。来源等级：
> 【官方】官方文档 / 标准；【vendor】厂商自述（未独立验证）；【公开逆向】第三方仓库 / 博客（非官方、可能过时）；【推断】本文分析。

### 7.1 官方 / 标准 / 监管

| 来源                                | 链接                                                                                                                                                                                                                                                                                            | 用于                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 淘宝开放平台 Sign 鉴权              | <https://developer.alibaba.com/docs/doc.htm?treeId=837&articleId=121839&docType=1>                                                                                                                                                                                                              | 【官方】sign_timestamp + sign + HMAC-SHA256                                 |
| 淘宝 MTOP 签名                      | <https://open.m.taobao.com/docs/doc.htm?treeId=843&articleId=122185&docType=1>                                                                                                                                                                                                                  | 【官方】appKey/timestamp/nonce/method/path、HMAC-SHA256、版本头 / 错误语义  |
| 京东开放平台 API 签名               | <https://union.jd.com/searchResultDetail?articleId=108188&keyword=API> · <https://help.jd.com/oapihelp/question-465.html>                                                                                                                                                                       | 【官方】系统参数、10 分钟时间容差、MD5 + appSecret 规则                     |
| Google Play Integrity API           | <https://developer.android.com/google/play/integrity/overview> · <https://developer.android.com/google/play/integrity/verdicts> · <https://developer.android.com/google/play/integrity/standard>                                                                                                | 【官方】verdicts / 集成边界                                                 |
| Android Key Attestation             | <https://source.android.com/docs/security/features/keystore/attestation>                                                                                                                                                                                                                        | 【官方】硬件密钥证明 / StrongBox                                            |
| Apple App Attest / DeviceCheck      | <https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server> · <https://developer.apple.com/documentation/devicecheck/dcappattestservice> · <https://developer.apple.com/documentation/devicecheck>                                                      | 【官方】App Attest / DeviceCheck                                            |
| 微信 SOTER 生物认证                 | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/bio-auth.html> · <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/soter/wx.startSoterAuthentication.html> · <https://developers.weixin.qq.com/miniprogram/dev/server/API/soter/api_verifysignature.html> | 【官方】小程序生物认证（不是通用设备证明）                                  |
| OAuth DPoP（RFC 9449）              | <https://www.rfc-editor.org/rfc/rfc9449.txt>                                                                                                                                                                                                                                                    | 【标准】sender-constrained token / per-request proof                        |
| HTTP Message Signatures（RFC 9421） | <https://www.rfc-editor.org/rfc/rfc9421.txt>                                                                                                                                                                                                                                                    | 【标准】标准 HTTP 成分签名                                                  |
| mTLS（RFC 8705）                    | <https://www.rfc-editor.org/rfc/rfc8705.txt>                                                                                                                                                                                                                                                    | 【标准】客户端证书 / token 绑定                                             |
| OAuth 2.0 Security BCP（RFC 9700）  | <https://www.rfc-editor.org/rfc/rfc9700.txt>                                                                                                                                                                                                                                                    | 【标准】PKCE / sender-constraint / 重定向与令牌最佳实践                     |
| TOTP（RFC 6238） / CT（RFC 9162）   | <https://www.rfc-editor.org/rfc/rfc6238.txt> · <https://www.rfc-editor.org/rfc/rfc9162.txt>                                                                                                                                                                                                     | 【标准】MFA 时间步 / 证书透明度（Web 用 CT + HSTS + CSP，不做 pinning）     |
| WebAuthn（W3C）                     | <https://www.w3.org/TR/webauthn-3/>                                                                                                                                                                                                                                                             | 【标准】用户认证 / step-up                                                  |
| OWASP API Security Top 10（2023）   | <https://owasp.org/API-Security/editions/2023/en/0x11-t10/>                                                                                                                                                                                                                                     | 【标准】API 安全基线                                                        |
| OWASP ASVS / MASVS                  | <https://owasp.org/www-project-application-security-verification-standard/> · <https://mas.owasp.org/MASVS/>                                                                                                                                                                                    | 【标准】验证标准 / 移动端韧性                                               |
| GDPR Art.32                         | <https://gdpr-info.eu/art-32-gdpr/>                                                                                                                                                                                                                                                             | 【监管】安全处理 / 合规                                                     |
| 《个人信息保护法》                  | <https://www.gov.cn/xinwen/2021-08/20/content_5632486.htm>                                                                                                                                                                                                                                      | 【监管】个人信息 / 跨境合规                                                 |
| 等保 2.0（GB/T 22239-2019）         | <https://std.samr.gov.cn/gb/search/gbDetailed?id=u4L9RvTzWHQ%3d&mode=p>                                                                                                                                                                                                                         | 【监管】身份鉴别 / 访问控制 / 审计 / 数据完整性；《网络安全法》日志留存要求 |

### 7.2 厂商 / 行业

| 来源                                | 链接                                                                                                                                                                                    | 用于                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Cloudflare Bot score                | <https://developers.cloudflare.com/bots/concepts/bot-score/>                                                                                                                            | 【vendor】1–99 分、信号 / 检测引擎                                            |
| Cloudflare Bot Management           | <https://developers.cloudflare.com/bots/concepts/bot-management/>                                                                                                                       | 【vendor】产品能力 / 套餐边界                                                 |
| Cloudflare JA3/JA4                  | <https://developers.cloudflare.com/bots/additional-configurations/ja3-ja4-fingerprint/>                                                                                                 | 【vendor】TLS 指纹                                                            |
| Cloudflare Turnstile                | <https://developers.cloudflare.com/turnstile/>                                                                                                                                          | 【vendor】人机验证                                                            |
| DataDome Device Check               | <https://docs.datadome.co/docs/device-check>                                                                                                                                            | 【vendor】端上信号 / 无感验证                                                 |
| DataDome 官方定价                   | <https://datadome.co/pricing/>                                                                                                                                                          | 【vendor】Essentials $3,830/月、Advanced $8,670/月（2026-12-19 抓取，需询价） |
| Akamai Bot Manager / HUMAN / Kasada | <https://www.akamai.com/products/bot-manager> · <https://techdocs.akamai.com/cloud-security/docs/handle-adversarial-bots> · <https://www.humansecurity.com/> · <https://www.kasada.io/> | 【vendor】商业 Bot Management 类别（自述，未独立验证）                        |
| `curl_cffi`（TLS 指纹模拟）         | <https://github.com/lexiforest/curl_cffi>                                                                                                                                               | 【公开仓库】说明 TLS 指纹也会被对抗                                           |

### 7.3 公开逆向 / 第三方（非官方、可能过时；不复制代码）

| 来源                                                                                                                                                                                                           | 链接                                                                                                                         | 用于                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| carcabot/tiktok-signature                                                                                                                                                                                      | <https://github.com/carcabot/tiktok-signature>                                                                               | 无头浏览器 + 官方 SDK 生成 X-Bogus / X-Gnarly；UA 绑定；`/fetch` 兜底      |
| spleenish/tiktok-api                                                                                                                                                                                           | <https://github.com/spleenish/tiktok-api>                                                                                    | Web X-Bogus / gnarly、Mobile X-Argus / X-Gorgon / X-Ladon / TTEncrypt 概览 |
| hanzheng1954/douyin-abogus-analysis                                                                                                                                                                            | <https://github.com/hanzheng1954/douyin-abogus-analysis>                                                                     | 抖音 Web a_bogus / JSVM / 环境校验 / 版本追踪（2026-08 版）                |
| justscrapeme/tiktok-web-reverse-engineering                                                                                                                                                                    | <https://github.com/justscrapeme/tiktok-web-reverse-engineering>                                                             | X-Gnarly 公开逆向                                                          |
| Evil0ctal/Douyin_TikTok_Download_API · JoeanAmier/TikTokDownloader · davidteather/TikTok-Api · iqbalmh18/tiktok-signer · ssovit/x-gorogn-khronos-argus-ladon · tr4cex/TikTok-Encryption · ylcangel/douyin_sign | <https://github.com/Evil0ctal/Douyin_TikTok_Download_API> 等                                                                 | 生态工具 / 多签名 / 设备注册 / 载荷加密的公开逆向（不逐一引用算法细节）    |
| JdApis（h5st / JCAP / device / TLS）                                                                                                                                                                           | <https://github.com/cv-cat/JdApis>                                                                                           | 京东 C 端反爬层（公开逆向）                                                |
| xhshow（x-s / x-t / x-s-common）                                                                                                                                                                               | <https://github.com/cloxl/xhshow>                                                                                            | 小红书 Web 签名（公开逆向）                                                |
| Xiaohongshu-Shield-Algorithm                                                                                                                                                                                   | <https://github.com/RedNote/Xiaohongshu-Shield-Algorithm>                                                                    | 小红书 App Shield native（公开逆向）                                       |
| B 站 WBI 签名文档                                                                                                                                                                                              | <https://github.com/SocialSisterYi/bilibili-API-collect/blob/e99f64c9b5c2bbd156e95ca254620378a22697f7/docs/misc/sign/wbi.md> | 每日 key + wts / w_rid + `v_voucher` 挑战（公开逆向 / 社区）               |
| Instagram（instagrapi）                                                                                                                                                                                        | <https://github.com/subzeroid/instagrapi>                                                                                    | 设备头 / server-issued claim / 服务端 ML（公开逆向）                       |
| YouTube（BgUtils / YouTube.js）                                                                                                                                                                                | <https://github.com/LuanRT/BgUtils> · <https://github.com/LuanRT/YouTube.js>                                                 | BotGuard / PoToken / challenge + attestation（公开逆向）                   |
| 拼多多 / 微博 / 淘宝 C 端 / 京东 h5st 分析                                                                                                                                                                     | 见 `bigtech-signing/source-urls.json` 中的 `pdd-anti-2019` · `kanxue-weibo-s` · `kanxue-taobao-xsign` · `h5st50-blog` 等     | 仅用于说明 C 端反爬的复杂度与变化；不引用具体绕过步骤                      |
| 看雪 / 社区逆向文章（淘宝 x-sign、京东 h5st、PDD anti_content 等）                                                                                                                                             | 见 `bigtech-signing/source-urls.json` 中的 `kanxue-*` / `h5st50-blog` / `pdd-anti-2019` 等                                   | 仅用于说明 C 端反爬的复杂度与变化；不引用具体绕过步骤                      |

### 7.4 推断与未验证项（明确标注）

- 本文对「TikTok / 抖音多签名为何有效」「淘宝 / 京东 / 小红书 C 端反爬分层」的**架构归纳**属于【推断】；
  没有做线上验证，也没有拿到官方内部规范。
- Cloudflare / DataDome / Akamai / HUMAN / Kasada 的**效果、误报率、成本**属于 vendor 自述 / 市场资料，未独立 POC。
- Play Integrity / App Attest / DeviceCheck / SOTER 的**实际可用性**依赖账号、真机、地区、系统版本；本仓未接入、未实测。
- DPoP / RFC 9421 / mTLS 的**落地成本**是工程评估（推断）；未在本仓做 PoC。
- 第三方仓库的**许可证 / 合规 / 算法有效性**未逐一验证；引用仅作公开资料索引，不构成使用建议。
- 用户若要把 P2（第三方 WAF / 设备证明）或路线 B（DPoP / RFC 9421 / 非对称密钥）推进到实施，需另立决策 / ADR 并做小流量 POC，
  不在本次 80% 方案承诺范围内（见[计划](../plans/request-signing-hardening-plan.md) §4.3、§7）。
