# 扫码登录的抗截图 / 抗翻拍 / 抗重放防护调研（2026-12）

> **状态：调研 · 2026-12-12 定版（as-of 快照，不随代码维护）。**
>
> **后续事实（2026-12-14）**：`admin-mobile` 已在 K7c 完全移除（无兼容层，不再签发）；本文中的
> `admin-mobile` 确认端现由 `miniapp` / `mobile-app` 的 admin 会话承担
> （见 [账号定权限模型（K7）计划](../plans/auth-account-authority-plan.md)）。
>
> **范围**：只讨论「Web 生成二维码，已登录的 admin 旧账号隔离维度 客户端确认，Web 换取自己的会话」这条
> 自建扫码链路。小程序 app 旧账号隔离维度 扫码（Q-App）只在边界处提及，不展开。**不讨论**微信外部登录，
> 也不把「检测截图」当成登录安全的兜底。
>
> **证据口径**：平台 / 浏览器 / 微信官方文档标【官方】；RFC、W3C、OWASP、NIST 标【标准】；
> 同行评审论文标【论文】；产品行为与第三方观测标【产品】/【社区】。OS、浏览器、微信的接口与
> 限额会随版本变化，落地前按文末来源复核，不要把本篇当永久事实库。
>
> **读者**：仓库所有者、负责自建扫码（Q0–Q3 / M2）的实现与 Review Agent、后续 Q5 设计者。
>
> **一句话结论**：**不能把「检测截图」当安全边界。** 真正兜底的是**短时一次性 ticket +
> 发起端设备 / Origin 绑定 + 确认端上下文 + 显式确认**；抗截图、抗翻拍、相机-only、OS 检测
> 只能做**风险提示或提高攻击成本**，不能替代服务端状态机，也不能阻止「用户被诱导确认攻击者
> 二维码」这类社会工程。

## 0. 结论先行

### 0.1 五条结论

1. **截屏检测不是安全边界。** 普通 Web 页面没有可靠的「用户截屏」事件；Android / iOS 只能
   检测部分截图或录屏，不能阻止另一台相机翻拍；采集卡、虚拟机、远程共享、ADB、OEM 私有通道
   都能绕过。把「检测到截图就拒绝登录」写进安全需求，会得到一个**误报高、可绕过、无法验收**的
   控制。
2. **要分开「票据被偷」和「用户被骗确认」。** 前者可以靠一次性 + 短 TTL + 发起端绑定做到
   技术兜底；后者在协议层看起来和正常登录一样，只能靠确认端上下文、显式确认、教育和 step-up
   降低成功率。
3. **一次性 ticket + 服务端 intent 状态机是底座。** 没有它，滚动二维码、matchCode、截屏提示
   都只是 UI；有了它，攻击者拿到截图也很难兑换，重放和双重登录会被状态机拒绝。
4. **抗截图 / 抗翻拍只能提高成本。** 动态 QR、动画、摩尔纹、活体挑战都有真实研究价值，但
   实时视频中继、当前帧拍照、高质量相机和定制扫码器都能绕；合法扫码本身就是「用相机拍屏幕」，
   光学上区分「正常扫码」和「恶意翻拍」非常困难。
5. **Walnut 的 P0 不依赖这些增强。** P0 已经计划短 TTL、一次性、发起端绑定、matchCode、
   确认页和限流；Q5 只做后期 backlog，不阻塞 Q0–Q3、M2，也不承诺上线时间。

### 0.2 Walnut 判断表

| 能力                                   | 判断                                                | 阶段               |
| -------------------------------------- | --------------------------------------------------- | ------------------ |
| 短 TTL + 一次性 ticket + 服务端状态机  | 必须；防重放、双重登录、竞态                        | P0（计划内）       |
| 发起端 `DEVICE_ID` / Origin / 会话绑定 | 必须；防第三方拿截图 ticket 兑换                    | P0（计划内）       |
| `matchCode` + 确认页上下文 + 显式确认  | 必须；降低误确认与 UI redress，但不能防被钓鱼的用户 | P0（计划内）       |
| 二维码过期刷新                         | 有帮助；P0 是「过期重绘」，不是每帧变 payload       | P0（计划内）       |
| 扫码端相机-only                        | 可选策略；挡相册静态图，不挡实时翻拍                | P1（feature flag） |
| OS 截屏 / 录屏检测                     | 仅确认端提示 / 遮蔽；不是安全边界                   | P1（按平台）       |
| 动态 QR payload / 动画 / 活体          | 仅提高成本；需要自定义扫码器与 UX 评估              | P2（有攻击面再做） |
| Web 截屏检测                           | 不可行；不做                                        | 不做               |
| 把 `matchCode` 当密码学因子            | 不应做；它只是人眼比对                              | 不做               |
| 把「防翻拍」当登录准入条件             | 不应做；误伤正常扫码且可绕过                        | 不做               |

### 0.3 与现有文档的关系

- **威胁模型与方案取舍**：[自建扫码登录调研](./self-built-qr-login-research.md)。
- **接口、状态机、TTL、错误码、测试矩阵**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **执行顺序与风险**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **路线图条目**：[Auth 路线图](../roadmap/auth.md) 的 Q5（backlog / 后期）。

本篇只回答「哪些防护真的有用、边界在哪、Walnut 什么时候值得做」，不替代上述计划的契约。

## 1. 威胁模型

### 1.1 术语

| 术语        | 含义                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------ |
| ticket      | 二维码里携带的一次性票据；只用于找到这次登录请求，不是 Web 会话令牌。                            |
| intent      | 服务端的登录意图；ticket 是它的外部引用，状态机是它的权威状态。                                  |
| `matchCode` | 服务端生成的短码，同时展示在发起端与确认端；人眼比对，不是密码学因子。                           |
| `DEVICE_ID` | 发起端浏览器持有的签名 HttpOnly cookie；兑换时证明「还是这台浏览器」。                           |
| QRLJacking  | 攻击者创建自己的登录二维码，诱导受害者扫码确认，从而让攻击者的浏览器拿到受害者账号会话。         |
| step-up     | 确认前的再次认证（TOTP / passkey / 口令 / MFA ticket），证明「人还在」。                         |
| 相机-only   | 扫码端只允许实时相机，不提供相册选图；是客户端输入源策略，不是身份认证。                         |
| 抗翻拍      | 用动态 QR、动画、摩尔纹、活体挑战等提高「拍屏/翻拍」成本；本篇结论是只能提高成本，不能当硬边界。 |

### 1.2 资产与信任边界

- **A（发起端）**：未登录的 Web 浏览器。它创建 ticket，最终用 ticket + `DEVICE_ID` + Origin 兑换
  自己的 AT / RT。
- **B（确认端）**：已登录的 admin 旧账号隔离维度 客户端（`admin-mobile` 正式；`admin-desktop` 可作为
  桌面确认端）。B 的确认是对「A 这台浏览器」的一次授权，不是把自己的令牌复制给 A。
- **S（Auth 服务端）**：唯一签发点；ticket 状态、旧账号隔离维度、clientType、确认端绑定、限流和审计都在
  服务端。**QR 只是跨设备通道，本身不认证任何人。**
- **X（攻击者）**：可能拿到 A 的截图，也可能让受害者看到 X 自己的 QR；前者是「票据泄露」，后者是
  「确认钓鱼 / QRLJacking」，两者的防线不同。

```mermaid
flowchart LR
  A["发起端 A<br/>未登录 Web 浏览器"] -->|"创建 ticket"| S["Auth 服务端<br/>intent 状态机 + 唯一签发点"]
  B["确认端 B<br/>已登录 admin 旧账号隔离维度"] -->|"scan / confirm"| S
  S -->|"APPROVED"| A
  X["攻击者 X"] -.->|"截图 / 翻拍 / 转发"| A
  X -.->|"伪造确认页 / 远程共享"| B
  A -->|"exchange：ticket + DEVICE_ID + Origin"| S
  S -->|"AT / RT 只给 A"| A
```

### 1.3 攻击清单

| 攻击                   | 攻击者做什么                                                     | 成功后果                                                       | 关键约束                                                    |
| ---------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------- |
| 截图                   | 从 A 的屏幕、恶意软件、远控或浏览器扩展抓取二维码                | 拿到 ticket；若同时拿到 A 的 `DEVICE_ID` 才能兑换              | ticket 不含 token；兑换要 cookie；短 TTL；一次性            |
| 翻拍                   | 用另一台相机拍 A 的屏幕，绕过 `FLAG_SECURE` / 截屏检测           | 同截图，且可拍动态 QR 的单帧或视频                             | 需要时机；动态 QR / TTL 降低成功率                          |
| 录屏                   | 连续录制 A 的屏幕或确认页                                        | 可回放滚动 QR；可泄露确认上下文                                | OS 录屏检测可能发现，但可被采集卡、虚拟机、OEM 私有通道绕过 |
| 远程共享               | 通过远控 / 视频会议看 A 的屏幕，或让 A 看 X 的屏幕               | 实时中继，TTL / 动态 QR 失效                                   | Web 无法检测；确认端上下文是主要提示                        |
| 二维码转发             | 把 QR 图片 / 链接发给别人                                        | 受害者扫 X 的 QR → QRLJacking；X 拿 A 的 QR → 仍需 A 的 cookie | 设备绑定 + 一次性 + TTL                                     |
| QRLJacking             | X 自己创建 ticket，把 QR 放到钓鱼页 / 聊天里，诱导受害者扫码确认 | X 的浏览器用受害者的确认换到受害者账号会话                     | 确认端上下文 + 用户拒绝；短 TTL 无效（X 可以刷新自己的 QR） |
| 钓鱼确认               | 假确认页 / 假客服 /「验证账号」                                  | 受害者亲手确认 X 的会话                                        | 原生确认框 / 服务端签名摘要 / 教育；不能靠隐藏 QR           |
| 重放 / 双重登录        | 重放 ticket / confirm / exchange，或并发兑换                     | 多会话、重复登录                                               | 服务端状态机 CAS + tombstone + 一次性                       |
| 暴力 / 枚举            | 猜 ticket、`matchCode`、status                                   | 猜测成功 / 枚举状态                                            | ticket 高熵；`matchCode` 不是服务端因子；限流               |
| 伪造确认页             | iframe / 弹窗仿冒确认页；恶意 renderer 伪造上下文                | 用户确认错误会话                                               | 原生对话框、服务端签名摘要、`X-Frame-Options`               |
| 跨 旧账号隔离维度 确认 | app 旧账号隔离维度 客户端扫 admin QR                             | 破坏 旧账号隔离维度 隔离                                       | 服务端显式 旧账号隔离维度 校验，不靠 UI                     |
| 设备 / 浏览器被控      | 恶意软件、XSS、共享浏览器配置文件                                | 直接以 A 的身份兑换                                            | 端点安全不在 QR 协议内；设备绑定不是对抗被控浏览器的边界    |

设备绑定 QR 不只是登录入口：CISA 也警告攻击者用恶意 device-linking QR 把受害者账号链到攻击者
设备【S21】。这和 QRLJacking 同源——用户以为在「验证」，实际在授权。

### 1.4 三类问题不要混为一谈

| 问题                    | 攻击者位置                                | 主要防线                                                       | 不能靠什么                                |
| ----------------------- | ----------------------------------------- | -------------------------------------------------------------- | ----------------------------------------- |
| 票据被第三方拿到        | 拿到截图 / 日志 / 转发，但没有 A 的浏览器 | 一次性 + 短 TTL + `DEVICE_ID` / Origin 绑定 + 不把 token 放 QR | 隐藏 QR、截屏检测、单独的动态 QR          |
| 用户被诱导确认 X 的会话 | X 的 QR 出现在受害者面前                  | 确认端上下文 + 显式确认 + 教育 + step-up                       | 短 TTL、动态 QR、单独 matchCode、截屏检测 |
| 重放 / 双重登录 / 竞态  | 重放请求或并发兑换                        | 服务端状态机 + CAS + tombstone + 限流                          | 任何客户端 UI 检查                        |

**核心判断**：第一类可以做到「技术兜底」；第二类只能「降低成功率」，因为合法流程和攻击流程在
协议层看起来一样；第三类必须由服务端状态机兜底。

## 2. 防护手段逐层拆解

### 2.1 动态 / 滚动二维码与短 TTL

| 维度          | 说明                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| 机制          | 二维码 payload 定期变化（TOTP / HOTP 或服务端下发新的 display token）；旧值在窗口外失效；配合倒计时与过期刷新。   |
| 防什么        | 静态截图在窗口外重放；长期转发；部分录屏回放；降低 ticket 被截获后的价值。                                        |
| 不防什么      | 实时中继 / QRLJacking（攻击者可刷新自己的 QR）；受害者在窗口内确认；相机翻拍当前帧；视频通话实时展示。            |
| 可用性代价    | 扫码器要能快速解码；动态画面可能扫不出；用户困惑；无障碍 / 低光；测试复杂度。                                     |
| 平台限制      | 微信 `wx.scanCode` 是单次扫码，能否稳定抓到动态帧需实测；原生相机插件需连续解码；Web `BarcodeDetector` 支持不一。 |
| Walnut 可行性 | P0 只做「过期刷新」（短 TTL 的展示层滚动）；真正的动态 payload 放 P2，且要先证明扫码器能稳定读取。                |

**不要把「滚动」做成「多张有效票」。** 如果每次刷新都新建 ticket，必须原子取消旧票，否则攻击面
变大；更稳的做法是同一个 intent 配一个短期 display token，服务端只接受当前窗口。具体契约留给
Q5 设计，不在本篇定。

**短 TTL 不是 QRLJacking 的解。** OWASP 描述的攻击流程本身就带「QR Code Refreshing Script」：
攻击者可以持续刷新自己的有效二维码【S1】。TTL 限制的是「票被偷走后还能用多久」，不是
「受害者会不会确认」。

行业对照：Google Wallet 的 rotating barcode 用 TOTP，通常每分钟变化，并明确「静态 fallback
会抵消大部分安全收益」【S14】；Telegram 的 `auth.loginToken` 带服务端 `expires`，过期 / 已接受
有独立错误【S13】；RFC 6238 是这类时间窗算法的规范基础【S18】。

**结论：P0 做短 TTL + 过期刷新即可；动态 payload 不是 P0 的必需品。**

### 2.2 一次性 ticket + 服务端 intent 状态机

| 维度          | 说明                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 机制          | 高熵 ticket；Redis 存状态；合法迁移白名单；Lua CAS；tombstone；deadline；单设备活跃票；只存 hash；exchange 最多成功一次。 |
| 防什么        | 重放、双重登录、并发 confirm / exchange、late exchange、ticket 复用、状态枚举（配合通用错误）。                           |
| 不防什么      | QRLJacking、钓鱼确认、被控浏览器 + 有效 ticket、服务端被攻破、用户自愿确认。                                              |
| 可用性代价    | Redis / 多实例一致性、时钟、状态机复杂度、测试矩阵、运维。                                                                |
| 平台限制      | 纯服务端；无 OS 依赖。                                                                                                    |
| Walnut 可行性 | P0 Q0 / Q1 已计划；是全部增强项的地基。Q5 只能在其上加信号，不能另起一套状态。                                            |

USENIX Security 2025 的论文对真实 QRLogin 部署做了系统研究：测试数百个站点，约四成样本存在
至少一类设计或实现缺陷，攻击类型包括 Authorization Hijacking、Double Login、Brute-force
Login、Universal Account Takeover 与 Privacy Abuse【S2】。这些问题的共同点不是「UI 不够花」，
而是**状态机、绑定和一次性语义**没有做对。OWASP / ASVS 也把「一次性、短生命周期、防重放、
不在 URL 暴露会话令牌」作为会话与令牌的基本要求【S19】。

Walnut 的计划已经给出 `PENDING → ATTACHED → APPROVED → CONSUMING → CONSUMED`、tombstone、
`CONSUMING` 租约 fail-closed、单设备活跃票等约束（见实施计划 §2）。**Q5 不得削弱这些约束**；
如果未来做动态 QR，也不能为了「滚动」引入多张同时有效的票。

### 2.3 发起端设备绑定（`DEVICE_ID` / Origin / 会话）

| 维度          | 说明                                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 机制          | 签名 HttpOnly `DEVICE_ID` cookie；ticket 写入 `web.deviceId` / `web.origin` / `web.clientType`；exchange 同时校验 ticket、cookie、Origin；ticket 只进内存。 |
| 防什么        | 第三方拿截图 / 转发 ticket 兑换；跨浏览器兑换；跨站兑换；ticket 从日志泄露后被直接使用（只存 hash）。                                                       |
| 不防什么      | 攻击者自己的浏览器（QRLJacking）；共享浏览器配置文件（同一 cookie）；cookie 被窃 / XSS / 恶意软件；用户自愿确认攻击者；服务端被攻破。                       |
| 可用性代价    | 清 cookie / 隐私模式 / 换浏览器 → fail-closed；共享机器；e2e 需要第二上下文；SameSite / Origin 配置；用户支持成本。                                         |
| 平台限制      | Web cookie；admin-mobile / admin-desktop 用自己的会话，不共用这套 cookie 语义；不是通用设备证明。                                                           |
| Walnut 可行性 | P0 计划内（I2 / I15）；必须保留。不要用「QR 里放密钥」替代设备绑定。                                                                                        |

**设备绑定不是用户在场证明。** 它证明「还是创建 ticket 的那台浏览器在兑换」，不证明「坐在键盘前的
是账号所有者」。Origin 是浏览器侧信号，不是密码学证明；非浏览器客户端可以伪造，服务端必须自己判。
如果攻击者已经控制 A 的浏览器（恶意软件 / XSS），设备绑定会被绕过；这是端点被控，不是 QR 协议
能解决的。

### 2.4 确认端上下文、`matchCode` 与显式确认

| 维度          | 说明                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 机制          | 确认页展示站点 / 域名、浏览器 / 设备标签、粗粒度地点、时间、脱敏账号、6 位 `matchCode`、操作上下文；默认焦点在「拒绝」；显式点击；按策略 step-up；桌面端只显示服务端签名摘要；禁止 renderer 伪造字段。 |
| 防什么        | 静默 / 误触确认；iframe / 弹窗 UI redress；错账号、错站点；展示与确认的 QR 被替换（`matchCode`）；部分钓鱼（用户能看出「这不是我的浏览器」）。                                                         |
| 不防什么      | QRLJacking（攻击者的 QR + 攻击者的上下文，受害者仍可能确认）；有决心的社会工程；服务端被攻破；伪造原生 App；`matchCode` 可被钓鱼页原样展示；地点是粗粒度。                                             |
| 可用性代价    | 摩擦；i18n；隐私（不要显示精确 IP / 坐标）；数据来源；无障碍；客服解释成本。                                                                                                                           |
| 平台限制      | 手机确认页；桌面原生对话框；Web 确认页只用于 e2e / 内部。                                                                                                                                              |
| Walnut 可行性 | P0 计划内（I14 / I15、确认页 §3.4）；桌面摘要必须服务端签名。保留「默认拒绝」和「显式确认」。                                                                                                          |

**`matchCode` 的准确定位**：人眼比对，防「展示的 QR 与确认的 intent 不是同一个」（例如恶意页面
换码 / 覆盖）；它不是密码学因子，不能证明会话属于用户，也不能阻止 QRLJacking。6 位数字可以被
钓鱼页原样展示；不要把它当第二因素，也不要为了「更强」让用户输入它——输入仍然可以被钓鱼页转发。

**确认端上下文的准确定位**：它把「这是谁的浏览器 / 哪里 / 什么时候」摆到用户面前，让用户拒绝。
它是人因防线，不是技术边界。

行业对照：OWASP QRLJacking 的缓解建议包括「session confirmation showing characteristic
session details」「IP / location restrictions」「sound-based same-location proof」【S1】；
Microsoft 的 number matching 用「在认证器里输入发起端显示的数字」对抗 MFA fatigue，但它仍不是
phishing-resistant【S15】【S22】；NIST SP 800-63B-4 明确 OTP / out-of-band 不能算
phishing-resistant【S22】。所以：**上下文 + 显式确认值得做，但不要宣称它能让扫码登录变成
抗钓鱼认证。**

### 2.5 扫码端输入源区分（相机 vs 相册）

| 维度          | 说明                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 机制          | 微信 `wx.scanCode({ onlyFromCamera: true })`；`wx.chooseMedia({ sourceType: ['camera'] })`；原生相机插件；Web 只用 `getUserMedia`，不提供文件上传入口。 |
| 防什么        | 相册里的静态截图 / 转发图片；自动化注入相册；部分「发图让同事扫」的转发。                                                                               |
| 不防什么      | 对着另一块屏幕实时拍；相机画面注入 / root / 模拟器；视频通话中继；打印出来的 QR；如果 UI 允许手动输入 ticket。                                          |
| 可用性代价    | 无障碍 / 低光 / 共享截图场景；用户不能从相册选；测试路径断裂；平台差异；相机权限与隐私声明。                                                            |
| 平台限制      | 微信 `onlyFromCamera` 自 1.2.0 起；`chooseMedia` 的 `sourceType`；Android / iOS 原生；Web 相机权限。                                                    |
| Walnut 可行性 | P1 feature flag；默认 `both`；高风险策略可强制 camera-only；需要能力协商与清晰错误；测试矩阵同时覆盖两种策略。                                          |

**相机-only 不是认证。** 它只是客户端 UI 限制。被篡改的客户端 / 模拟器可以伪造；服务端无法从
请求中可靠判断「这张图是相机拍的还是相册选的」。如果服务端信任客户端上报的 `scanSource`，攻击者
可以撒谎。它可以作为**风险信号**，不能作为**准入条件**。

当前测试路径：Web 截图 → 小程序相册选图扫码是合法的，因为 ticket 仍绑定 Web 的 `DEVICE_ID`；
没有 cookie 的第三方兑换会失败（实施计划的安全用例里对应 40056）。相机-only 会让这条路径不可
用，所以必须 feature flag，且测试矩阵同时覆盖「允许相册」和「仅相机」。

微信文档：`wx.scanCode` 的 `onlyFromCamera` 默认 `false`，设为 `true` 时不允许从相册选择
【S11】；`wx.chooseMedia` 的 `sourceType` 默认 `['album', 'camera']`，可只传 `['camera']`
【S12】。`onlyFromCamera` 是微信客户端的行为，不是服务端可验证的证明。

**结论：P1 可选；不要为了「抗截图」把相册一刀切掉，先看真实攻击面和可访问性成本。**

### 2.6 OS 级截屏 / 录屏检测

#### Android

| 能力                | 能做什么                                                                                                         | 不能做什么                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `FLAG_SECURE`       | 阻止窗口内容出现在截图 / 最近任务 / 非安全显示器；录屏通常黑屏。                                                 | 不防相机翻拍；不防被攻破的系统；OEM 实现有差异。                            |
| Android 14 截屏检测 | `DETECT_SCREEN_CAPTURE` + `Activity.ScreenCaptureCallback`，检测硬件按键截屏（Activity 可见时）。                | 不检测 ADB / instrumentation；不阻止截屏；只对特定截屏路径生效。            |
| Android 15 录屏检测 | `DETECT_SCREEN_RECORDING` + `WindowManager.addScreenRecordingCallback`，检测 App 在 MediaProjection 录制中可见。 | 不阻止录制；不覆盖所有录制路径 / OEM 私有通道；注册前已开始的录制可能漏报。 |

Walnut 可行性：`admin-mobile` 的确认页可以在检测到截屏 / 录屏时**遮蔽账号 / matchCode 或提示**；
不要用它阻止登录。`admin-web` 发起端无法使用这些能力。

#### iOS

| 能力                                              | 能做什么                                                                  | 不能做什么                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `UIApplication.userDidTakeScreenshotNotification` | 截图**之后**发通知（前台）；可提示 / 记录。                               | 不能阻止截图；后台不触发。                                 |
| `UIScreen.isCaptured`                             | 检测录制 / 镜像 / AirPlay；iOS 11+；Apple 文档标注 iOS 27 起 deprecated。 | 不检测静态截图；不能阻止；替代方案是 `sceneCaptureState`。 |
| `UITraitCollection.sceneCaptureState`             | 表示场景是否正在被镜像 / 录制；iOS 17+；可观察变化。                      | 不能阻止；非 scene-based App 的启动值可能不准。            |

Walnut 可行性：同 Android，只做确认端提示 / 遮蔽。`isCaptured` 是「正在被克隆到另一个目的地」，
不是「用户按了截图键」；不要把它当截屏检测。

#### Web / Electron

- **普通 Web 页面没有截屏检测 API。** `Page Visibility`、`blur`、`keydown` 都不是可靠信号；
  `getDisplayMedia` 是用户主动授权的屏幕共享，不是检测用户截屏；DRM（EME）只对加密视频有效，
  不能保护普通 DOM。Chromium 的截屏检测请求被明确拒绝，理由包括沙箱与「模拟漏洞永远存在」
  【S23】。**不要为 Web 发起端设计「防截屏」安全控制。**
- **Electron 桌面确认窗**可以用 `win.setContentProtection(true)`：Windows 走
  `WDA_EXCLUDEFROMCAPTURE`，macOS 走 `NSWindowSharingNone`；能降低被其他应用截取 / 录制的
  概率。注意 macOS 上使用 ScreenCaptureKit 的新应用仍可能捕获，且远程会话行为不同；它也不防
  相机翻拍【S20】。

**结论：OS 检测是「提示 / 遮蔽」，不是「阻止」。它不防 QRLJacking（攻击者自己的屏幕），不防
相机，不防远程中继。**

### 2.7 抗翻拍

| 手段            | 防什么                 | 不防什么                        | 代价 / 限制                                    | Walnut 判断      |
| --------------- | ---------------------- | ------------------------------- | ---------------------------------------------- | ---------------- |
| 动态 QR / 多帧  | 静态照片、简单录屏回放 | 实时视频 / 录屏重放、当前帧拍照 | 扫码器兼容、UX、无障碍；微信单次扫码可能抓不到 | P2               |
| 动画 / 摩尔纹   | 静态翻拍、部分屏幕翻拍 | 高质量相机、特定角度、计算摄影  | 需要定制显示 / 解码；位置敏感；研究阶段        | 不做 / P2 研究   |
| 相机挑战 / 活体 | 预录视频、静态图       | 实时视频中继、注入 / Deepfake   | 需要活体 SDK；误拒、隐私、合规                 | P2，仅高价值场景 |
| 水印 / 指纹     | 不防，只追溯           | 任何阻止                        | 隐私 / UX；可跨平台                            | P1 / P2 追溯     |

**合法流程本身就是「用相机拍屏幕」。** 抗翻拍技术必须区分「用户正常扫码」和「攻击者拍同一块
屏幕」，这在光学和行为上几乎不可判定。任何「检测到翻拍就拒绝」的方案都会误伤正常用户，或者被
高质量相机 / 视频中继绕过。

研究参考：SQR 让二维码随机角度旋转，要求连续三个角度与服务端匹配，录制 / 翻拍难以通过；但它
需要自定义扫码器与序列配合【S16】。mQRCode 用空间频率 / 摩尔纹把 QR 伪装起来，只有相机在指定
位置才解码，偏离位置解码率为 0；这是研究原型，位置约束不适合通用登录【S17】。Google Wallet 的
`FOIL_SHIMMER` 是给人眼看的动态防伪动画，不是密码学因子，也不适用于登录扫码【S14】。

**结论：P2 只在有真实攻击面时做；不要把它写成 P0 / P1 的验收项。**

### 2.8 风险信号与 step-up

| 信号                         | 说明                                     | 可采取的动作          | 注意                                           |
| ---------------------------- | ---------------------------------------- | --------------------- | ---------------------------------------------- |
| 扫码来源（相机 / 相册）      | 相册扫码是弱信号，不是罪证               | 提示 / step-up        | 可被伪造；无障碍用户；不要当准入条件           |
| 创建到扫码的时间             | 极短 / 极长都可能是异常                  | 风险评分              | 网络、时区、用户犹豫                           |
| Web 会话与确认端地理位置距离 | 粗粒度地区 / IP 距离                     | 提示 / step-up / 拒绝 | 代理、VPN、移动网络、企业出口                  |
| 端类型 / 设备不匹配          | 确认端与发起端 clientType / 设备标签异常 | 提示 / 拒绝           | 企业代理、桌面壳                               |
| 新设备                       | 首次在该设备确认                         | step-up / 通知        | 误报；新员工                                   |
| 重复 scan / confirm 失败     | 多次尝试、`matchCode` 不匹配             | 限流 / 锁定 / 审计    | NAT、共享出口                                  |
| 已有现役会话                 | `onNewLogin` 策略（reject / kick）       | 拒绝或提示换账号      | 产品选择                                       |
| 高角色 / 敏感操作            | 管理员、财务、生产环境                   | 强制 step-up          | 运营成本                                       |
| `matchCode` 不匹配           | 人眼比对失败                             | 提示重新核对          | 不是服务端因子；不要自动拒绝（可能是用户看错） |

**防什么**：让用户在确认前看到「这不是我的浏览器 / 地区 / 时间」，并对高风险会话要求再次认证；
能降低误确认、部分 QRLJacking 和账号被盗后的损失。

**不防什么**：有决心的钓鱼、用户主动确认攻击者 QR、被控设备、伪造上下文。

**可用性代价**：额外提示 / 摩擦、误报、隐私数据采集、客服解释成本。

**平台限制**：服务端可做；客户端信号（相机 / 相册）可被伪造，不能当准入条件。

**Walnut 可行性**：已有 Risk / Device / Sign / CAP 的执行链；Q5 把上述信号接进既有策略，而不是
新造一套风控。**step-up 不是硬边界**：如果用户已经被说服确认攻击者的会话，step-up 仍然发生在
用户自己的设备上；它提高的是成本，不是不可逾越的墙。

### 2.9 限流与重放防护

| 维度          | 说明                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 机制          | ticket 高熵；按 IP / 设备 / 账号 / 租户限流；create / status / scan / confirm / exchange 分开预算；失败计数与退避；一次性消费；tombstone；幂等返回。 |
| 防什么        | ticket 猜测、状态枚举、确认轰炸、DoS、并发竞态、重复兑换。                                                                                           |
| 不防什么      | 持有有效会话的攻击者、QRLJacking、社会工程、分布式低频攻击。                                                                                         |
| 可用性代价    | Redis 计数、误伤 NAT / 共享出口、轮询预算、测试复杂度。                                                                                              |
| 平台限制      | 纯服务端；多实例必须共享 Redis 计数。                                                                                                                |
| Walnut 可行性 | Q3 已计划审计 / 限流 / 40109 / 指标；Q5 不重复造，只补 QR 特有的来源 / 时间信号。                                                                    |

注意：`status` 轮询是正常行为，不能按 `confirm` 的预算限流；要分开预算，否则正常用户会被误伤。
日志和审计里不能出现 ticket / verifier / token 原文，只留 digest 或长度 + 前缀。

## 3. 手段 × 威胁总表

> 读法：**强** = 在该威胁下能显著降低成功率；**部分** = 有条件 / 依赖人；**弱** = 只提高成本；
> **无** = 不是该威胁的主要控制。空白不代表「没用」，只代表「不是这一列负责」。

| 威胁             | 短 TTL + 一次性 | 发起端绑定 | 确认上下文 + 显式确认 | 相机-only | OS 检测 / 遮蔽 | 动态 QR / 抗翻拍 |
| ---------------- | --------------- | ---------- | --------------------- | --------- | -------------- | ---------------- |
| 截图后第三方兑换 | 强              | 强         | 无                    | 部分      | 无             | 部分             |
| 票据重放         | 强              | 强         | 无                    | 无        | 无             | 部分             |
| 双重登录 / 竞态  | 强              | 部分       | 无                    | 无        | 无             | 无               |
| QRLJacking       | 无              | 无         | 部分                  | 无        | 无             | 无               |
| 钓鱼确认         | 无              | 无         | 部分                  | 无        | 无             | 无               |
| 录屏 / 远程共享  | 部分            | 部分       | 部分                  | 无        | 部分           | 部分             |
| 相册转发         | 部分            | 部分       | 无                    | 强        | 无             | 无               |
| 相机翻拍         | 无              | 无         | 部分                  | 无        | 无             | 部分             |
| 暴力 / 枚举      | 强              | 部分       | 无                    | 无        | 无             | 无               |
| 伪造确认页       | 无              | 无         | 强                    | 无        | 无             | 无               |

**这张表最重要的两行是 QRLJacking 与钓鱼确认**：没有任何一列是「强」。这不是实现不够，而是
协议层无法区分「用户确认自己的会话」和「用户确认攻击者的会话」。承认这一点，才能把预算放在
正确的防线（上下文、显式确认、教育、step-up）上，而不是追逐「防截图」。

## 4. 行业实现对照

| 产品 / 研究      | 机制                                                                                                                  | 对抗什么                               | 不解决什么                              | 对 Walnut 的启示                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------- | ----------------------------------------------------------- |
| Telegram         | `auth.exportLoginToken` 返回 token 与服务端 `expires`；轮询；`AUTH_TOKEN_EXPIRED` / `AUTH_TOKEN_ALREADY_ACCEPTED`。   | 过期重放、重复使用、客户端时钟偏差     | 用户确认攻击者 token 的社会工程         | 过期时间用服务端时间；一次性错误要明确；轮询不要睡过 expiry |
| Google Wallet    | rotating barcode：TOTP 周期变化（通常每分钟）；静态 fallback 会抵消安全收益；`FOIL_SHIMMER` 供人眼防伪。              | 截图 / 转售票券；静态码复用            | 实时中继；不是登录协议                  | 滚动码适合线下核销；登录不能只靠「码在变」                  |
| Microsoft Entra  | number matching：认证器里输入发起端显示的数字；默认启用。                                                             | MFA fatigue / 误批 push                | phishing-resistant；被诱导的用户        | 确认端展示上下文 + 显式动作有效，但不是硬边界               |
| WhatsApp         | linked devices：手机扫 Web QR；短周期刷新；设备列表可审计；OWASP 将其列为历史 QRLJacking 目标。                       | 过期 QR、长期未授权设备                | 社会工程 / 假客服；用户主动扫攻击者的码 | 提供设备列表、登录通知、撤销；教育「只扫自己发起的码」      |
| 微信小程序       | `wx.scanCode({ onlyFromCamera })`；`wx.chooseMedia({ sourceType })`。                                                 | 相册静态图、部分转发                   | 实时翻拍、相机注入、视频中继            | 输入源只做策略与风险信号，不做认证                          |
| USENIX 2025 研究 | 对真实 QRLogin 部署做系统测试；约四成样本存在至少一类缺陷；攻击含 Authorization Hijacking / Double Login 等。         | 揭示状态机、绑定、一次性语义的常见错误 | 不提供产品级方案                        | 先审计状态机与绑定，再谈 UI 增强                            |
| OWASP QRLJacking | 攻击者克隆 / 刷新 QR，诱导受害者扫码；缓解包括会话特征展示、IP / 地点限制、同地点声音证明；并建议非必要不用 QR 登录。 | 说明 QR 登录的社会工程本质             | 没有「检测截图」这种银弹                | 把 QR 登录当风险接受；上下文 + 绑定 + 教育是主线            |

## 5. 对 Walnut 的分期建议

### 5.1 P0（已有 / 计划内，不改范围）

- **短 TTL + 一次性 ticket + 服务端 intent 状态机 + tombstone。** 以实施计划 §2 为准；Q5 不改
  这些语义。
- **发起端 `DEVICE_ID` + Origin + clientType 绑定。** ticket 不进 URL / 日志；只存 hash；exchange
  必须同时有 ticket + cookie + Origin。
- **`matchCode` + 确认页上下文 + 显式确认。** 站点、浏览器 / 设备、粗粒度地点、时间、脱敏账号、
  短码；默认焦点在「拒绝」；桌面端只显示服务端签名摘要。
- **二维码过期刷新。** P0 的「滚动」是过期重绘，不是每帧变 payload；后者放 P2。
- **限流 / 审计 / 指标 / 日志脱敏。** 按 Q3 计划；不新增第二套会话或令牌。
- **P0 不依赖任何截屏检测、相机-only、抗翻拍。** 这些不是 Q0–Q3 / M2 的验收前提。

### 5.2 P1（增强，不阻塞 P0 / M2）

1. **相机-only 模式（feature flag）。** 默认 `both`；高风险策略 / 租户可强制 `camera-only`；
   客户端上报能力，服务端只把它当风险信号；错误文案要给出「改用相机」或「改用密码 / OTP」的出口。
2. **确认端 OS 捕获提示 / 遮蔽。** `admin-mobile` 用 Android 14/15 回调、iOS 截图通知 /
   `sceneCaptureState`；`admin-desktop` 可用 Electron `setContentProtection` 保护确认窗；只在
   检测到捕获时遮蔽账号 / 短码或提示，不阻止登录。
3. **QR 风险信号。** 扫码来源、创建到扫码时间、Web 与确认端地理距离、新设备、重复失败；接入既有
   Risk / Device / Sign / CAP 链，高风险时 step-up 或拒绝。
4. **登录通知 / 会话列表 / 撤销。** 让用户能发现「不是我发起的扫码」，并提供一键撤销；这比
   「防截图」更接近真实损失控制。
5. **测试矩阵双策略。** flag 关 = P0 行为；flag 开 = camera-only 行为；两者都不能破坏
   scan → confirm → exchange。

### 5.3 P2（仅在有明确攻击面时）

- **动态 QR payload / TOTP 轮换**：需要自定义扫码器或确认微信 / 原生相机能稳定读取；先做原型和
  真机测试，再谈上线。
- **动画 / 多帧 / 摩尔纹 / 活体挑战**：只有在出现真实的翻拍、录屏中继、自动化攻击，并且所有者
  明确要求时才评估；需要评估误拒、无障碍、隐私、包体和合规。
- **水印 / 指纹追溯**：不防，只用于事后追溯；需要隐私评审，不能把用户标识直接放进二维码。
- **前置条件**：Q3 + M2 真实扫码链路稳定；有事件 / 遥测 / 租户需求作为触发；不承诺具体时间。
- **触发示例**：生产出现扫码劫持、截图传播后尝试兑换、冒充确认的真实事件；或高风险租户 /
  合规要求明确要求。没有证据时不做。

### 5.4 不做 / 反模式

- **不要把 Web 截屏检测当安全边界。** 没有可靠 API；不要用 `blur` / `visibilitychange` /
  `keydown` 猜。
- **不要把「防翻拍」当登录准入。** 合法扫码就是拍屏幕；误伤和绕过都不可避免。
- **不要把 `matchCode` 当密码学因子。** 它只是人眼比对；不要用它替代 ticket 绑定或 step-up。
- **不要用隐藏 QR、禁用右键、CSS 覆盖层、`user-select: none` 当安全。** 这些只增加摩擦，不增加
  安全性。
- **不要信任客户端上报的 `scanSource` 做准入。** 它可以被伪造；只能做风险信号。
- **不要长 TTL、可复用 ticket、把 token 放进 QR / URL / 日志。**
- **不要为扫码新增第二套会话 / 令牌类型。** 只调用既有 `generateAuthTokens`。
- **不要为了「抗截图」把相册一刀切掉。** 先看真实攻击面、可访问性和测试成本。

### 5.5 决策判据

| 条件                                  | 建议                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| 没有事件 / 遥测，也没有高风险租户要求 | 保持 P0；不做 P2。                                                                      |
| 高风险租户 / 合规要求                 | P1 相机-only + step-up + OS 遮蔽；仍不承诺「防截图」。                                  |
| 真实 QRLJacking / 钓鱼确认事件        | 先做事件响应、用户教育、上下文与 step-up；只有确认存在技术缺口才评估 P2。               |
| 无障碍 / 低光 / 共享截图投诉          | 保留相册 fallback，加风险信号；不要全局强制相机-only。                                  |
| 产品要求「防止截图」                  | 说明边界；可做水印 / 追溯 / 提示，不承诺阻止。                                          |
| 桌面确认窗                            | P1 评估 Electron `setContentProtection`；测试 macOS ScreenCaptureKit 与远程会话的边界。 |

## 6. 对测试的影响

### 6.1 当前测试路径是合法的

「Web 截图 → 小程序相册选图扫码」是当前真实链路验收的合法路径：它验证 scan → confirm →
exchange、`matchCode` 展示、确认端无 token、重复兑换等行为。ticket 仍绑定 Web 的 `DEVICE_ID`，
第三方没有 cookie 时兑换会失败（实施计划安全用例里的 40056）。**不要因为「抗截图」在 P0 删除
这条路径**，否则会失去一条低成本、可重复的真实链路验收手段。

测试截图里不要放真实 token / 长期 ticket；用测试栈的一次性 ticket，并在结束后清理。

### 6.2 Feature flag 设计

- 示意名：`QR_SCAN_SOURCE`（不是契约，具体命名以 Q5 设计为准），取值 `both` / `camera-only` /
  `album-only`（仅测试）。
- 默认 `both`；高风险策略可要求 `camera-only`；客户端上报能力，服务端只做风险判断，不做准入。
- flag 必须同时覆盖 API / UI / 错误文案 / i18n；关闭时行为与 P0 完全一致。
- **flag 不是安全边界**：服务端仍然校验 ticket、`DEVICE_ID`、Origin、状态机；不能因为
  `camera-only` 就放宽兑换。

### 6.3 测试矩阵

| 策略                   | 相册截图            | 相机实时 | 翻拍     | 预期                         | 测试方式                               |
| ---------------------- | ------------------- | -------- | -------- | ---------------------------- | -------------------------------------- |
| `both`（P0 默认）      | 允许，需 Web cookie | 允许     | 可能成功 | P0 全链；无 cookie 兑换失败  | e2e + 真机相册 / 相机                  |
| `camera-only`（P1）    | 拒绝，明确错误      | 允许     | 可能成功 | 策略生效；不破坏服务端状态机 | 真机相机；e2e 注入测试相机流或人工证据 |
| `album-only`（仅测试） | 允许                | 不适用   | 不适用   | 仅测试夹具；生产不提供       | 测试专用；不得成为生产默认             |

补充：

- 相机-only 的 e2e 如果无法注入相机流，就用真机人工证据，**不要在生产代码里加测试旁路**。
- 同时跑「flag 关」和「flag 开」两组；flag 关必须与 P0 基线逐项一致。
- OS 捕获检测的测试只断言「提示 / 遮蔽 / 审计」，**不要断言「截图被阻止」**；不同 OS / OEM
  行为不同。

### 6.4 不要做的测试

- 不要把「截图被阻止」作为通过标准；Android / iOS / Web 的能力和版本差异会让它变成 flaky。
- 不要依赖模拟器的截图 / 录屏行为；OEM 和模拟器实现不同。
- 不要把实时 ticket / token / cookie 放进仓库里的截图、日志或测试报告。
- 不要用「相册扫码成功」证明安全；它只证明链路可用，安全性仍由 ticket 绑定与状态机决定。

## 7. 未决问题（需所有者拍板）

1. **相机-only 的范围**：全局默认、仅高风险租户 / 策略，还是永不做？默认建议是 `both`，
   高风险才强制。
2. **是否要防「用户自愿确认攻击者的 QR」**：如果答案是「要」，只能靠上下文、显式确认、教育和
   step-up；不存在技术硬边界。所有者是否接受这个残余风险？
3. **哪些确认端上 OS 捕获保护**：`admin-mobile`、`admin-desktop`，还是两者？Electron
   `setContentProtection` 是否默认开？
4. **P2 动态 QR 是否值得自定义扫码器 / UX 成本**：先做哪个平台？微信 `scanCode` 能否稳定读取
   动态帧？需要原型数据。
5. **是否采集扫码来源 / 时间 / 地理信号**：隐私评审、保留周期、误报处理由谁负责？
6. **`matchCode` 的形态**：保持 6 位人眼比对，还是要求用户输入？输入仍然可被钓鱼页转发，
   收益有限，摩擦更高。
7. **水印 / 追溯**：是否在二维码或确认页加入用户 / 时间水印？隐私与截图追溯的边界在哪？
8. **相册扫码的定位**：作为无障碍 fallback 保留，还是只在高风险策略下关闭？需要产品与合规一起定。
9. **成功度量**：无 cookie 兑换失败率、确认拒绝率、扫码劫持事件数、用户投诉；不要用「截屏
   检测命中数」当安全 KPI。
10. **跨 旧账号隔离维度 的 Q-App**：不在本篇范围；不要因为「小程序能扫码」就把 app 旧账号隔离维度 确认端混进
    admin-web。

## 8. 参考来源

> 访问日期均为 **2026-12-12**。可信度：**高** = 官方文档 / 标准 / 同行评审；**中高** = 单篇
> 论文 / 研究原型；**中** = issue tracker / 社区文档。平台文档会变化，实施前请复核。

| ID  | 来源                                                                                                                                                                                                                 | 类型 / 可信度      | 用途                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------ |
| S1  | [OWASP QRLJacking](https://community.owasp.org/attacks/Qrljacking)                                                                                                                                                   | OWASP 社区 / 高    | 攻击流程、刷新脚本、会话特征展示 / IP / 地点 / 声音等缓解建议      |
| S2  | [USENIX Security 2025: Demystifying the (In)Security of QR Code-based Login in Real-world Deployments](https://www.usenix.org/conference/usenixsecurity25/presentation/zhang-xin)                                    | 同行评审 / 高      | 真实 QRLogin 部署的系统研究、攻击分类、状态机与绑定缺陷            |
| S3  | [OWASP MASVS-PLATFORM-3](https://mas.owasp.org/MASVS/controls/MASVS-PLATFORM-3/) / [MASWE-0038](https://mas.owasp.org/MASWE/MASVS-PLATFORM/MASWE-0038/)                                                              | 标准 / 高          | 截图 / 录屏 / 背景化时的敏感数据保护                               |
| S4  | [Android 14: Detect when users take device screenshots](https://developer.android.com/about/versions/14/features/screenshot-detection)                                                                               | 官方 / 高          | `DETECT_SCREEN_CAPTURE`、检测范围与限制                            |
| S5  | [Android 15 features: screen recording detection](https://developer.android.com/about/versions/15/features)                                                                                                          | 官方 / 高          | `addScreenRecordingCallback` / `DETECT_SCREEN_RECORDING`（API 35） |
| S6  | [Android `WindowManager.LayoutParams.FLAG_SECURE`](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#FLAG_SECURE)                                                                      | 官方 / 高          | 安全窗口、截图 / 非安全显示器                                      |
| S7  | [Apple `UIScreen.isCaptured`](https://developer.apple.com/documentation/uikit/uiscreen/iscaptured)                                                                                                                   | 官方 / 高          | 录制 / 镜像 / AirPlay 检测；iOS 27 deprecated 与替代说明           |
| S8  | [Apple `UIApplication.userDidTakeScreenshotNotification`](https://developer.apple.com/documentation/UIKit/UIApplication/userDidTakeScreenshotNotification)                                                           | 官方 / 高          | 截图后的通知；不能阻止                                             |
| S9  | [Apple `UITraitCollection.sceneCaptureState`](https://developer.apple.com/documentation/uikit/uitraitcollection/scenecapturestate)                                                                                   | 官方 / 高          | `isCaptured` 的替代 trait；iOS 17+                                 |
| S10 | [W3C Screen Capture](https://www.w3.org/TR/screen-capture/)                                                                                                                                                          | 规范 / 高          | `getDisplayMedia` 是用户授权共享，不是截屏检测                     |
| S11 | [微信小程序 `wx.scanCode`](https://developers.weixin.qq.com/miniprogram/dev/api/device/scan/wx.scanCode.html)                                                                                                        | 官方 / 高          | `onlyFromCamera`、`scanType`、相册 / 相机行为                      |
| S12 | [微信小程序 `wx.chooseMedia`](https://developers.weixin.qq.com/miniprogram/dev/api/media/video/wx.chooseMedia.html)                                                                                                  | 官方 / 高          | `sourceType: ['album', 'camera']` 与只选相机                       |
| S13 | [Telegram QR login](https://core.telegram.org/api/qr-login)                                                                                                                                                          | 官方 / 高          | `expires`、一次性 token、`AUTH_TOKEN_EXPIRED` / `ALREADY_ACCEPTED` |
| S14 | [Google Wallet rotating barcodes](https://developers.google.com/wallet/retail/gift-cards/resources/rotating-barcodes)                                                                                                | 官方 / 高          | TOTP 滚动码、静态 fallback 的风险、`FOIL_SHIMMER`                  |
| S15 | [Microsoft Entra: number matching](https://learn.microsoft.com/en-us/entra/identity/authentication/how-to-mfa-number-match)                                                                                          | 官方 / 高          | 确认端数字匹配、MFA fatigue                                        |
| S16 | [SQR: Secure QR Transaction with Randomized Rotation](https://doi.org/10.1109/ICTC55196.2022.9952603)                                                                                                                | 论文 / 中高        | 随机角度旋转、连续三帧匹配、抗录制                                 |
| S17 | [mQRCode: Secure QR Code Scheme Using Nonlinearity of Spatial Frequency](https://doi.org/10.1145/3267305.3267626)                                                                                                    | 论文 / 中高        | 摩尔纹伪装、指定相机位置才解码；研究原型                           |
| S18 | [RFC 6238: TOTP](https://www.rfc-editor.org/rfc/rfc6238)                                                                                                                                                             | 标准 / 高          | 时间窗一次性码                                                     |
| S19 | [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) / [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) | 标准 / 高          | 会话令牌、一次性、防重放、不在 URL 暴露                            |
| S20 | [Electron `BrowserWindow.setContentProtection`](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows)                                                               | 官方 / 高          | 桌面确认窗防其他应用截取；Windows / macOS 边界                     |
| S21 | [CISA: Spyware Allows Cyber Threat Actors to Target Users of Messaging Applications](https://www.cisa.gov/news-events/alerts/2025/11/24/spyware-allows-cyber-threat-actors-target-users-messaging-applications)      | 官方 / 高          | 恶意 device-linking QR、冒充 Signal / WhatsApp                     |
| S22 | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html)                                                                                                                                                  | 标准 / 高          | phishing resistance 定义；OTP / out-of-band 不算抗钓鱼             |
| S23 | [Chromium issue 41461179](https://issues.chromium.org/issues/41461179)                                                                                                                                               | issue tracker / 中 | Web 截屏检测请求被拒；沙箱与 analog hole                           |
| S24 | [MDN Screen Capture API](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Capture_API)                                                                                                                        | 文档 / 中高        | `getDisplayMedia` 的授权模型与限制                                 |

**未决的资料来源**：WhatsApp 官方帮助中心的具体 QR 刷新秒数没有统一公开口径，本篇只把它当作
「短周期刷新 + 手机确认 + 设备列表」的产品观察，不写具体秒数；Discord 的确认页字段也未在官方
文档中逐项核实，故不列入硬结论。两者都不影响本篇的核心判断。
