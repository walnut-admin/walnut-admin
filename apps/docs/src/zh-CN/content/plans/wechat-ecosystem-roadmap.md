# 微信生态接入路线图与架构（小程序 / Web-PC / 二维码）

> **2026-12-12 方向变更（优先于全文）**：所有者已拍板**不再依赖微信外部登录**。
> 以下能力全部取消，不再投入：微信开放平台网站应用、Web/PC 微信 OAuth 与快速登录、
> 微信「手机号快速验证」组件、`WECHAT_WEB_APPID` / `WECHAT_WEB_SECRET`。
> 登录收敛为**账号密码 + 手机验证码 + 邮箱验证码**；扫码登录改为**自建**（Web 生成二维码，
> 已登录的 **admin realm** 客户端确认；K7c 后确认端是 `admin-web` / `admin-desktop` /
> `miniapp` / `mobile-app` 的 admin 会话，`admin-mobile` 已完全删除、不再是现役载体，
> app 账号仍不能确认 admin-web）；桌面端做 **Web 发现本机桌面端 + 一键登录**，
> 不做局域网其他设备扫描。
> 本文件保留为历史调研、后台配置与失败记录；新方向见
> [自建扫码登录调研](../industry-research/self-built-qr-login-research.md)、
> [桌面设备发现调研](../industry-research/nearby-device-one-click-login-research.md) 与
> [App realm 登录计划](./auth-app-realm-otp-plan.md)（B2–B4 已落地）。文内所有「微信登录为唯一路线」
> 的结论按此变更作废；小程序 Batch A/B 的微信链路代码保留但标注 legacy、默认关闭。

> **状态：路线图 + 架构判定 · 2026-12-12 定稿（供所有者早晨决策）**
>
> **基线**：已提交 `HEAD fcbf6e3b` + 当前工作区并行改动（小程序 Batch A 已落到工作区，**未提交、待 review**）。
> 工作区里同时有其它 Agent 的在途改动，合并前必须以最终代码复核；本篇不把工作区半成品当已上线能力。
>
> **输入**：[小程序微信登录最新调研](../industry-research/wechat-miniapp-login-latest-research.md)（W1）、
> [Web/PC 微信快捷登录与二维码调研](../industry-research/wechat-web-pc-qr-login-research.md)（W2）、
> [微信生态接入现状评估](./wechat-ecosystem-integration-assessment.md)（W3）、
> [小程序微信 Auth 计划](./auth-miniapp-wechat-plan.md)（A/B/C 批次 + Batch A 实施记录）、
> [权限与认证路线图](../roadmap/auth.md)（R5）、[小程序路线图](./miniapp-roadmap.md)、
> [夜间任务留痕](./overnight-worklog.md)。
>
> **口径**：微信接口与后台规则以 `developers.weixin.qq.com` / `weixin.qq.com` 官方页面为准（检索日
> 2026-12-11，页面会变，落地前按链接重核）；代码现状以工作区文件为准；「已完成」只表示代码与测试存在，
> 不表示真实凭证、真机或线上可用。
>
> **本篇不含任何 Secret / token / openid 原文**；涉及凭证只写「变量名 + 存放位置」。

## 0. 状态与口径

### 0.1 三条链路的当前判断（先看这张表）

| 链路                               | 可行性                                                                         | 凭证 / 资质门槛                                                                                                                              | 当前完成度                                                                                                                                                | 阻塞项                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 小程序微信登录（手机号为主凭证）   | **有条件可行**：个人主体必须用短信 OTP 兜底；微信手机号组件需非个人主体 + 认证 | 小程序 AppID/Secret；request 合法域名（HTTPS + ICP 备案）；隐私指引声明手机号；**短信 OTP 通道**；微信手机号组件另需非个人主体 + 认证 + 额度 | 后端 Batch A 在工作区（微信 API / 登录绑定 / bindTicket / 迁移 / signKey / controller / 定向测试）；小程序 Batch B 只有 `getPhoneNumber`，未实现 OTP 表单 | 真实 Secret 已恢复并过 smoke；**`principal_type=0` 已实测确认个人主体 → 手机号组件不可用**（§6.1.1）；app realm OTP 未落地 |
| Web/PC 网站应用微信登录 + 快速登录 | **可行**，Web/PC 唯一官方路线                                                  | 网站应用 AppID/Secret；**企业/组织主体 + 开发者资质认证**；网站应用审核 + 微信登录权限审核；授权回调域；官网 + ICP + HTTPS                   | **零基础**：无 `/auth/wechat/web/*`、无 `token:wechat` SSE、无网站应用配置、无前端入口；`QR.vue` 仍是百度占位                                             | **已实测确认阻塞**：开放平台是个人主体、未认证、创建网站应用按钮禁用（§6.2.1）；网站应用/密钥尚不存在                      |
| 二维码登录                         | **可行但分两种**：网站应用扫码（官方）/ 小程序扫码（自建组合）                 | 网站应用扫码复用 Web 凭证；小程序扫码另需可发布的小程序 + `getUnlimitedQRCode` 的 `access_token`                                             | 产品级零基础：只有 `app.auth.qrcode` 开关、QR tab 与指向百度的占位组件；无 ticket / 状态机 / 扫码端 / 兑换端点                                            | Web 首发不依赖小程序扫码；小程序扫码要等小程序可发布/可扫码，且需 `getUnlimitedQRCode` 环境                                |

### 0.2 两个基线的差异（避免把 W3 的旧结论当现状）

W3（2026-12-11 评估快照）判定「微信 HTTP 面仍无 controller、smoke 脚本未落地」。当前工作区已经补齐
Batch A 的 controller / service / ticket / signKey / 迁移 / 定向测试与 `test:wechat:smoke` 脚本：
W3 的 **P0-1（HTTP 面缺失）已由 Batch A 补上**，P0-2 只补了服务端 native 分支、**客户端签名仍缺**，
P0-3（小程序客户端入口）**仍未做**。因此运行时闭环仍不成立：没有客户端入口、没有自动签名头，
登录成功也无法完成业务闭环。

| 维度            | 已提交基线 `fcbf6e3b` | 当前工作区（Batch A）                                        | 本篇判断（历史快照）        |
| --------------- | --------------------- | ------------------------------------------------------------ | --------------------------- |
| 微信绑定表      | 无                    | `sys_user_wechat` 实体/仓库/迁移                             | 有代码，未提交，需 review   |
| 小程序微信 HTTP | 无                    | `/auth/wechat/{login,phone,bind,unbind,phone/change,status}` | 有代码，未提交，需 API 回归 |
| 小程序客户端    | 仅 OPAQUE 表单        | 无 `wx.login` / 手机号按钮 / 自动签名                        | **仍缺（Batch B）**         |
| 小程序签名通道  | 无 native 分支        | SignGuard native 分支 + `POST /security/sign/miniapp/key`    | 有代码，未做客户端联调      |
| Web 微信登录    | 无                    | 无                                                           | **零基础（P0 起）**         |
| 二维码登录      | 百度占位              | 同左                                                         | **零基础（P0 占位治理）**   |
| 真实凭证 smoke  | 无                    | 脚本存在；凭证缺失 → skip                                    | **未验证，不得写成通过**    |

### 0.3 阅读顺序

想先做决定看 §1、§6、§11；想理解机制看 §2；想评审实现看 §3–§5、§9；想排期看 §7–§8；
早晨先补环境看 §10。

## 1. 执行摘要

### 1.1 一句话结论（三条链路）

- **小程序微信登录**：机制成熟、后端骨架已就位；真正缺的是**小程序客户端接线（Batch B）**与
  **可用的 AppID/Secret + 主体资质（Batch C）**。手机号是主凭证，openid 只做绑定；未绑定 openid
  绝不建号。
- **Web/PC 快捷登录**：官方路线只有「网站应用微信登录 + 快速登录」，快速登录是二维码登录的增强，
  **不能只做快速登录**；前置是新建网站应用并过审，当前代码零基础，先解决资质与凭证，再谈实现。
- **二维码登录**：网站应用扫码会随 Web P1 自然获得（二维码由微信渲染，没有扫码状态 API）；
  小程序扫码是自建组合（`getUnlimitedQRCode` + ticket + 确认页 + 轮询/SSE），必须等小程序可发布，
  不能作为 Web 首发的唯一依赖。

### 1.2 可行性、凭证与完成度

| 问题                                 | 答案                                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 小程序能不能不填手机号登录？         | 不能。`wx.login` 只给 openid；openid 只做绑定，**不能单独建号或签发会话**。手机号由微信手机号组件验证后作为账号主凭证。                                   |
| Web 能不能只做「快速登录」？         | 不能。快速登录依赖 Windows 微信 3.9.11+ / Mac 4.0.0+、客户端已登录未锁定、Chrome 142+ 的 LNA 权限；任一不满足就回落二维码。二维码是底座，快速登录是增强。 |
| 能不能复用小程序 AppID 做 Web 登录？ | 不能。网站应用与小程序的 AppID/Secret、审核、回调域都是两套；跨端账号归并只能靠同一开放平台账号下的 `unionid`。                                           |
| 现在能不能端到端联调？               | 小程序：不能（Batch B 未做 + Secret 丢失）。Web：不能（网站应用不存在）。二维码：不能（无后端链路）。                                                     |
| 最快能看到什么？                     | 补齐 Secret 后，先用后端测试/本地 stub 验证 Batch A；再做 Batch B，让小程序在 DevTools/真机完成「未绑定 → 手机号 → 登录 → 签名请求」。                    |

### 1.3 明天（2026-12-12）必须由所有者做的事

1. 确认小程序主体是**非个人主体**且**已完成微信认证**（手机号组件硬门槛）；确认小程序备案状态。
2. 找回/重置小程序 **AppSecret**，只写回 `apps/server/env-local/`（不要进仓库、日志、截图、命令行历史）；
   同时确认后台 IP 白名单是否需要加入服务器出口 IP。
3. 在「小程序后台 → 开发管理 → 开发设置 → 服务器域名」登记后端 `https://` 域名；
   隐私保护指引声明「收集手机号」（做资料页再加昵称头像）。
4. 若决定做 Web/PC：登录微信开放平台，确认主体与开发者资质认证状态，创建**网站应用**，
   填授权回调域并提交审核；审核通过后申请「微信登录」权限。
5. 把小程序绑定到同一个微信开放平台账号（只有要做 unionid 跨端归并时才必须）。
6. 决定 Web 端功能开关单一真源（`app.auth.qrcode` 还是新增 `webEnable`），不要两个开关并存。

详细清单与后台入口见 §6。

## 2. 官方机制判定

### 2.1 小程序：`wx.login` + `code2Session` + 手机号 code + `stable_token`

**官方链路（唯一推荐）**：

```text
① wx.login() → code（5 分钟、一次性）
② 服务端 GET https://api.weixin.qq.com/sns/jscode2session
     ?appid=APPID&secret=SECRET&js_code=CODE&grant_type=authorization_code
   → openid + unionid?（+ session_key，服务端用完即弃）
③ <button open-type="getPhoneNumber"> → e.detail.code（5 分钟、一次性）
④ 服务端 POST https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=...
     body: { code: phoneCode, openid?: openid }
   → phone_info.{phoneNumber,purePhoneNumber,countryCode} + watermark.appid
⑤ 服务端用 stable_token 获取 access_token（7200s，Redis 缓存 TTL=expires_in-300）
```

**关键事实**：

| 事实                      | 结论                                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 手机号是不是主凭证        | 是。微信验证过的手机号写入 `sys_user_identity(type=phoneNumber, purpose=login)`，是 app realm 唯一建号依据                                                       |
| openid 能做什么           | 只能做绑定键：`(app_id, openid)` 唯一；**不能单独建号、不能单独登录**                                                                                            |
| unionid 能做什么          | 小程序绑定开放平台后才返回；只做「同一微信主体」的跨应用提示，不单独建号/登录                                                                                    |
| `session_key` 能存吗      | **不能**。只允许在 `code2Session` 调用栈内存在；不落库、不返回、不进日志、不进审计 `meta`；`sys_user_wechat` 刻意没有该列                                        |
| `getUserProfile` 能用吗   | 不能。`wx.getUserProfile` / `wx.getUserInfo` / `<button open-type="userInfo">` 均已被官方标注「已回收」；头像昵称改用 `chooseAvatar` + `<input type="nickname">` |
| 旧手机号方式能用吗        | 官方仍允许 `encryptedData + iv`，但明确建议新方式；新代码一律走 code 换取，不依赖 `session_key` 解密                                                             |
| 手机号 code 与登录 code   | 作用不同，**不能混用**；各自 5 分钟、一次性                                                                                                                      |
| `stable_token` 与旧 token | 两套 token 互相隔离；只用稳定版普通模式（`force_refresh=false`），失败不要 force refresh 循环                                                                    |

**官方错误码与内部映射**：

| 微信 errcode                | 来源                 | 内部处理                                              |
| --------------------------- | -------------------- | ----------------------------------------------------- |
| `-1`                        | code2Session / phone | 50302（依赖不可用），客户端退避重试                   |
| `40029` / `40163`           | code2Session / phone | 40131（code 无效/过期/已用）                          |
| `40226`                     | code2Session         | 40132（高风险拦截），提示人工/客服，不自动重试        |
| `45011`                     | code2Session / phone | 42901（限流），`meta.retryAfter` 按下一分钟           |
| `40013` / `40125` / `41002` | phone / stable_token | 50302，记 error（配置错误，不回显 appid/secret 细节） |
| 组件 `errno=1400001`        | 手机号组件（客户端） | 额度不足；客户端提示稍后再试/走客服                   |

**后台配置清单（详见 §6）**：主体/认证、小程序备案、服务器域名（HTTPS + ICP）、隐私保护指引、
AppID/Secret、手机号额度、可选 UnionID 绑定。

### 2.2 Web/PC：网站应用微信登录 + 微信快速登录（Chrome LNA）

**判定**：用户描述的「网页寻找附近设备 → 检测本机微信 → 弹出微信组件授权」是微信开放平台
**官方「网站应用微信登录」内建的微信快速登录**（`fast_login`），不是 Web Bluetooth、WebUSB，
也不是第三方 SDK。浏览器弹的是 Chrome 142+ 的**本地网络访问（LNA）**权限，底层是
`open.weixin.qq.com` 页面/iframe 对本机微信客户端 loopback 服务的探测（端口与路径属社区逆向，
不是官方契约）。

| 候选解释                          | 判定     | 依据                                                                                                        |
| --------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| 官方网站应用微信登录的快速登录    | **是**   | 官方文档写明微信 3.9.11 for Windows+ / 4.0.0 for Mac+ 可快速登录；`WxLogin` 的 `fast_login: 0` 可禁用       |
| 浏览器「附近设备」= Web Bluetooth | **不是** | 微信登录不走 `navigator.bluetooth`/BLE；请求的是本机 loopback HTTP 服务，权限是 Local Network Access        |
| 第三方「免扫码」SDK               | **不是** | 官方 `wxLogin.js` / `qrconnect` 本身带快速登录；第三方只是包装同一条 OAuth 流程                             |
| 完全逆向、无官方对应物            | **部分** | 能力是官方的；端口 13013/14013/14014、`/api/check-login`、`/api/authorize` 等细节来自社区抓包，微信可随时改 |

**官方能力边界**：

- 基于 OAuth 2.0 授权码模式；PC 入口 `https://open.weixin.qq.com/connect/qrconnect` 或 `wxLogin.js` iframe；
  `scope` 对网站应用只填 `snsapi_login`；`redirect_uri` 必须 URL 编码且域名与后台授权回调域完全一致。
- 回调 `redirect_uri?code=CODE&state=STATE`；`code` 有效期 **10 分钟、只能成功换一次** `access_token`。
- 服务端换 token：`https://api.weixin.qq.com/sns/oauth2/access_token`，返回 `access_token`(7200s)、
  `refresh_token`(30 天，不能续期)、`openid`、`scope`、`unionid?`。
- `sns/userinfo` 需要 `snsapi_userinfo` 作用域；自 2021-10-20 起不再返回性别与地区。
- **没有对第三方开放的扫码状态/ticket 接口**：二维码由 `open.weixin.qq.com` 自己渲染、自己轮询；
  接入方唯一信号是回调 `code`。SSE 只用于把后端换到的 token 投递给发起登录的 SPA，不能用来轮询微信。

**快速登录的硬门槛**：

| 维度         | 要求 / 事实                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| 客户端       | Windows 微信 3.9.11+ / Mac 微信 4.0.0+；已登录且**未锁定**                                                        |
| 浏览器       | Chrome 142+ 默认强制 LNA；Chrome 145+ 权限名拆成 `local-network` / `loopback-network`；Edge 143+ 类似（社区口径） |
| iframe       | 自建 iframe 需 `allow="local-network-access"`（Chrome 145+ 可能要写多个 token）；官方 `wxLogin.js` 自带处理       |
| 失败回落     | 无客户端、版本过低、客户端锁定、用户拒绝 LNA、代理/VPN 劫持 `localhost.weixin.qq.com` 时，自动回落二维码          |
| 能否主动触发 | 不能。没有「检测本机微信」的公开 JS API，也没有指定账号快速登录的参数；只能通过 `fast_login: 0` 关掉              |

**必须有的凭证与配置**：网站应用 AppID/Secret、企业/组织主体、开发者资质认证、网站应用审核通过、
「微信登录」权限审核通过、授权回调域（每个网站应用最多 1 个，每月最多改 5 次，纯域名、不带协议/路径/端口）、
官网 + ICP 备案 + HTTPS。2026-09-14 起个人主体不能再创建新的网站应用。

**产品结论**：二维码登录是底座，快速登录是二维码页面的增强；只做快速登录会导致大量用户
（老版本客户端、Mac 低版本、拒绝 LNA、代理环境）完全无法登录，因此不可接受。

**明确不做**：公众号网页授权只适用于微信内 H5，不是 PC Web 方案；本地 hook 微信进程、
自研端口扫描、模拟 `/api/authorize`、浏览器插件强制放行 LNA、第三方「免扫码」SaaS 均不作为生产方案。

### 2.3 二维码：网站应用扫码 vs 小程序扫码

| 维度         | 网站应用扫码（官方）                        | 小程序扫码（自建组合）                                                      |
| ------------ | ------------------------------------------- | --------------------------------------------------------------------------- |
| 二维码谁生成 | `open.weixin.qq.com` 页面/`wxLogin.js`      | 后端调 `getUnlimitedQRCode`（`wxacode.getUnlimited`）生成小程序码           |
| 谁轮询状态   | 微信页面自己轮询；接入方只等回调 `code`     | 自建 ticket 状态机；Web 轮询或 SSE                                          |
| 关键凭据     | 网站应用 AppID/Secret、授权回调域、state    | 小程序 `access_token`、`scene`（≤32 字符）、ticket                          |
| 一次性控制   | OAuth `code`（10 分钟、一次）+ 自建 `state` | ticket（建议 TTL 300s、`GETDEL` 原子消费、绑定 Web deviceId）               |
| 前置         | 网站应用审核 + 微信登录权限                 | 小程序已发布/体验版、`page` 存在（或 `check_path=false`）、request 域名合法 |
| 本仓现状     | 零基础                                      | 零基础；`QR.vue` 指向百度，`app.auth.qrcode` 默认 0                         |

**`getUnlimitedQRCode` 的官方约束**：`scene` 最多 32 个可见字符，只支持数字/大小写英文与
`!#$&'()*+,/:;=?@-._~`；`page` 不以 `/` 开头、不带参数（参数放 `scene`）；`check_path` 默认 true；
`env_version` 为 `release` / `trial` / `develop`；生成的码永久有效、数量不限；调用频率 5000 次/分钟；
错误码 `40129` / `40169` / `41030`。**二维码内容只放 ticket，绝不放 token、openid 或用户信息。**

**当前仓库事实**：`apps/admin/src/views/auth/src/common/QR.vue` 的 `getUrl()` 返回
`https://www.baidu.com/?t=...`；`app.auth.qrcode` 只控制 tab 显隐；没有二维码 route/controller/
service/DTO、没有 ticket Redis 键、没有状态机、没有小程序确认页、没有兑换端点。**把开关打开只会
让用户看到一个指向百度的二维码，属于不可上线状态。**

> **2026-12-12 方向变更**：小程序 app-user 扫 admin-web 已被新方向否定；扫码端改为 admin realm 的
> `admin-mobile`，契约见[自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md)。
> 本章只保留历史调研，不要再按「小程序扫码」落地。

## 3. 账号模型与表

### 3.1 分层

```text
sys_user (realm = 'app')
  ├─ sys_user_identity (type='phoneNumber', purpose='login')   ← 主凭证；AES-GCM 密文 + HMAC 查找 + 掩码
  ├─ sys_user_wechat   (app_id + openid + unionid?)            ← 微信绑定；只做绑定，不做身份类型
  └─ sys_user_role     (role='app-user', data_scope=SELF)      ← app 默认角色；不能零角色签发会话
```

**规则**：

1. **realm 由 clientType 推导**（历史口径；K7a 起改为账号 `user.realm` + 载体 / 通道允许域）：
   `miniapp → app`；微信小程序入口只接受 `miniapp`，admin 端 AT 调
   微信绑定端点直接 40122（Batch A 的 `assertAppRealmUser` 还会再按 `sys_user.realm` 拒绝）。
2. **手机号是主凭证**：`sys_user_identity` 的 phoneNumber/login 行是账号归属唯一权威。
3. **openid 是绑定**：一个 openid 只能绑一个 app 用户；一个 app 用户可绑多个 openid（同一手机号多微信）；
   每个 `(app_id, openid)` 只出现一次。
4. **unionid 是提示**：只做「同一开放平台账号下同一微信主体」的无歧义二次归并；不单独建号、不单独登录。
5. **admin realm 不参与小程序登录**：admin 用户的手机号不能被小程序自动复用；跨 realm 冲突 40136。

### 3.2 `sys_user_wechat`（Batch A 已建，工作区）

```sql
CREATE TABLE sys_user_wechat (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sys_user(id) ON DELETE CASCADE,
  app_id varchar(64) NOT NULL,
  openid varchar(128) NOT NULL,
  unionid varchar(128),
  status boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_user_wechat_app_openid ON sys_user_wechat (app_id, openid);
CREATE INDEX idx_user_wechat_user ON sys_user_wechat (user_id);
CREATE INDEX idx_user_wechat_unionid ON sys_user_wechat (unionid) WHERE unionid IS NOT NULL;
```

**刻意没有 `session_key` 列**（也不允许以后加）：微信会话密钥不属于业务数据。

**已知局限（Web 批次必须处理）**：

- 表没有 `realm` 列。要区分 admin 用户与 app 用户，必须 join `sys_user.realm` 并按 `app_id` 过滤。
- `unionid` 不是全局唯一（多小程序场景同一 unionid 多行）；跨应用归并只能靠服务层规则。
- 当前 `findByUnionId` 返回**所有**持有该 unionid 的绑定行。Web 若往同表写 admin 用户，同一自然人在
  admin/app 两个 realm 都有绑定时，小程序侧会把「两行不同 userId」误判为歧义。Web 批次必须给
  `findByUnionId` 加 realm/app_id 过滤，或按 realm 分表。

### 3.3 `sys_user_identity`：手机号复用与唯一性

- 微信手机号与短信 OTP 手机号写**同一个** `(type='phoneNumber', purpose='login')` 身份；`verified=true`、
  `verifiedAt=now()`、`isPrimary=true`；`metadata` 只放 `{ source: 'wechat-miniapp', appId, countryCode }`，
  不放明文手机号。
- 规范化：`countryCode=86` 用 `purePhoneNumber`（11 位）；非 86 用 `+{countryCode}{purePhoneNumber}`。
- 并发保护：写入前 `pg_advisory_xact_lock(hashtextextended(valueHash, 0))`；Batch A 迁移追加部分唯一索引
  `uq_identity_login_hash (type, purpose, value_hash) WHERE purpose='login' AND type IN ('phoneNumber','emailAddress')`，
  迁移前若发现重复会**响亮失败**，不在脏库上强加索引。
- 换绑是**更新当前用户的唯一 login 手机号行**，不是新增第二行（`uq_identity (user_id, type, purpose)`）。

### 3.4 app 默认角色

- `app-user`：`realm='app'`、`data_scope=5`（SELF）、**零菜单**；固定 UUID 由迁移、seed、
  `WalnutAdminConstAppRealmDefaultRole` 三处同源。
- 小程序导航由 `apps/miniapp/src/app-page-registry.ts` 的构建期 registry 决定，app realm 菜单可以为空；
  `checkUserAndRoleStatus` 只要求角色存在且启用。
- 不要把 `app-user` 加进 contract 的 `Role`（那是 admin UI 的内置角色集合）。

### 3.5 合并 / 冲突规则（一个手机号多微信、一个微信多手机号）

| 场景                                  | 规则                                                                       | 错误码              |
| ------------------------------------- | -------------------------------------------------------------------------- | ------------------- |
| openid 已绑定 + 手机号属于同一用户    | 正常登录（幂等）                                                           | —                   |
| openid 未绑定 + 手机号属于 app 用户   | 把 openid 绑到该用户并登录                                                 | —                   |
| openid 未绑定 + 手机号全新            | 建 app 用户 + phone identity + openid + `app-user`（需 `newUserSignup=1`） | 40108（关闭注册时） |
| openid 未绑定 + 手机号属于 admin 用户 | **拒绝**，不跨 realm 自动合并                                              | 40136               |
| openid 已绑定 A + 手机号属于 B        | **拒绝**，不自动换绑/合并                                                  | 40133               |
| openid 已绑定 A + 手机号全新          | **拒绝**，提示走「换绑手机号」                                             | 40133               |
| 同一手机号出现多个 identity 行        | 数据完整性错误；不自动选一个；告警                                         | 50001               |
| unionid 指向 A，phone 指向 B          | **拒绝**，记录摘要，不自动合并                                             | 40133               |
| unionid 唯一指向 A + 手机号全新       | 可把手机号绑到 A（仅 app realm）；A 已有手机号则拒绝（静默换绑不允许）     | 40133 / —           |
| unionid 指向多个用户                  | **拒绝**，告警                                                             | 40133               |
| 用户被禁用 / 角色全停用               | **拒绝**                                                                   | 40104               |

**原则**：自动合并只认「已验证手机号完全匹配」；openid/unionid 只做绑定提示；任何「A 的证据指向 B」
都拒绝并留痕，不做静默搬家。一个微信换手机号时，旧号码不会被「搬」到新账号——新号码就是一次新的
手机号验证，按上表重新判定。

### 3.6 Web/PC 的账号映射（admin realm）

- Web 微信登录**不自动建号**：只允许已存在的 admin 用户绑定后登录；未绑定 `unionid`/`openid` 一律拒绝，
  引导「个人中心 → 安全设置 → 第三方账号绑定」。
- 网站应用 `app_id` 与小程序 `app_id` 不同，但可以同表：一行 `(website_appid, openid)`，另一行
  `(miniapp_appid, openid)`；同一开放平台账号下 `unionid` 相同，可据此做跨端提示。
- 绑定/解绑属于敏感操作：已登录 + 再认证（OPAQUE / OTP / MFA）；解绑应撤销相关会话。
- clientType 复用 `admin-web` / `admin-desktop`，**不新增 `wechat` / `wechat-web`**；登录方式进
  `sys_log_auth.type` 与审计事件，不改变客户端形态维度。

## 4. 数据流（Mermaid）

### 4.1 账号与 realm 数据流

```mermaid
flowchart LR
  subgraph WX["微信侧"]
    MP["小程序 AppID"]
    WEB["网站应用 AppID"]
    UNION["开放平台 unionid"]
  end

  subgraph BIND["绑定层"]
    UW["sys_user_wechat<br/>app_id + openid + unionid?"]
  end

  subgraph ACC["账号层"]
    APPU["sys_user<br/>realm = app"]
    ADMU["sys_user<br/>realm = admin"]
    PH["sys_user_identity<br/>phoneNumber / login"]
    ROLE["sys_role app-user<br/>SELF / 零菜单"]
  end

  MP -->|"openid（绑定键）"| UW
  WEB -->|"openid（绑定键）"| UW
  UNION -.->|"仅无歧义归并提示"| UW
  UW --> APPU
  UW -. "Web P1 才允许写 admin 行<br/>必须按 app_id / realm 过滤" .-> ADMU
  PH --> APPU
  APPU --> ROLE
  APPU -. "40136：不自动桥接" .-> ADMU
```

### 4.2 小程序：从微信 API 到业务 API

```mermaid
flowchart LR
  MP["小程序"] -->|"wx.login code"| API["Walnut API"]
  API -->|"code2Session"| WX["api.weixin.qq.com"]
  WX -->|"openid / unionid?"| API
  API -->|"bindTicket（SHA-256 键，TTL 300s）"| REDIS["Redis"]
  API -->|"phone_required + bindTicket"| MP

  MP -->|"phone code + bindTicket"| API
  API -->|"getuserphonenumber"| WX
  WX -->|"phone_info + watermark"| API
  API -->|"user + identity + wechat + role（同一事务）"| PG["PostgreSQL"]
  API -->|"会话 / RT 行 / signKey 记录（无密钥材料）"| PG
  API -->|"AT + RT + signKey"| MP

  MP -->|"业务请求 + X-Sign / X-Nonce / X-Timestamp / x-device-id"| API
  API -->|"nonce 原子写入 / signKey 绑定校验"| REDIS
  API -->|"业务数据"| PG
```

**边界**：微信 `session_key` 不出现在任何箭头终点；`code` 只出现在出站请求参数；`secret` 只在服务端
出站参数；日志只打 errcode / errmsg 摘要。

### 4.3 Web：网站应用 OAuth + SSE

```mermaid
flowchart LR
  SPA["Admin SPA"] -->|"GET /auth/wechat/web/url"| API["Walnut API"]
  API -->|"state（HMAC + Redis nonce）"| REDIS["Redis"]
  API -->|"授权 URL / appid + redirectUri"| SPA
  SPA -->|"qrconnect / wxLogin.js"| WXW["open.weixin.qq.com"]
  WXW -->|"302 redirect_uri?code&state"| API
  API -->|"state 一次性消费"| REDIS
  API -->|"code 换 access_token（secret 不出服务端）"| WXAPI["api.weixin.qq.com"]
  WXAPI -->|"openid / unionid"| API
  API -->|"绑定映射（仅已存在 admin 用户）"| PG["PostgreSQL"]
  API -->|"SSE token:wechat（AT + sessionKey）"| SPA
  API -->|"RT_JTI HttpOnly cookie"| SPA
```

**注意**：SSE 只负责把 token 投递给发起登录的页面；扫码状态变化发生在微信页面内部，本仓无法也
不应轮询微信的扫码状态。

## 5. 三条链路架构与时序（Mermaid）

### 5.1 小程序首次登录（未绑定 openid）

```mermaid
sequenceDiagram
  autonumber
  participant MP as 小程序
  participant API as Walnut API
  participant WX as 微信服务端
  participant DB as PostgreSQL / Redis

  MP->>MP: wx.login() 取 code
  MP->>API: POST /auth/wechat/login<br/>x-client-type: miniapp + x-device-id
  API->>WX: GET /sns/jscode2session
  WX-->>API: openid + session_key + unionid?
  Note over API: session_key 只在本调用栈；解析 openid 后立即丢弃
  API->>DB: 查 sys_user_wechat(app_id, openid)
  alt 已绑定且用户为 app realm
    API->>DB: 校验用户状态 / app 角色 / 会话策略
    API->>DB: 生成会话 + RT + signKey（Redis 不含密钥材料）
    API-->>MP: AT + RT + signKey + clientType=miniapp
  else 未绑定 openid
    API->>DB: 写 bindTicket（Redis 键 = SHA-256，TTL 300s，绑定 deviceId + openid）
    API-->>MP: status=phone_required + bindTicket
    MP->>MP: 用户点 getPhoneNumber 按钮
    MP->>API: POST /auth/wechat/phone { phoneCode, bindTicket }
    API->>DB: GETDEL bindTicket（一次性）
    API->>WX: POST /wxa/business/getuserphonenumber
    WX-->>API: phone_info + watermark.appid
    API->>API: 校验 watermark.appid == 本部署 AppID
    API->>DB: 规范化手机号 → 查 identity（advisory lock 串行化）
    alt 手机号属于 app 用户
      API->>DB: 绑定 openid；签发会话
      API-->>MP: AT + RT + signKey
    else 手机号全新且 newUserSignup=1
      API->>DB: 建 app 用户 + phone identity + openid + app-user 角色
      API-->>MP: AT + RT + signKey
    else 手机号属于 admin 用户或绑定冲突
      API-->>MP: 40136 / 40133（不建号、不发 token）
    end
  end
```

### 5.2 小程序绑定 / 换绑 / 解绑（step-up）

```mermaid
sequenceDiagram
  autonumber
  participant MP as 小程序
  participant API as Walnut API
  participant WX as 微信服务端
  participant DB as PostgreSQL / Redis

  MP->>API: 已登录请求 + AT + X-Sign + x-device-id
  alt 绑定新微信
    MP->>API: POST /auth/wechat/bind { loginCode, phoneCode }
    API->>WX: code2Session(loginCode)
    WX-->>API: 新 openid
    API->>WX: getuserphonenumber(phoneCode, openid)
    WX-->>API: 当前账号手机号
    API->>DB: 校验手机号 identity 属于当前用户
    alt 新 openid 已被他人绑定
      API-->>MP: 40133
    else 可绑定
      API->>DB: 插入 sys_user_wechat
      API-->>MP: 绑定状态（掩码）
    end
  else 解绑
    MP->>API: POST /auth/wechat/unbind { phoneCode }
    API->>DB: 校验当前手机号 identity
    API->>DB: 删除该用户全部微信绑定
    API->>DB: 撤销该用户全部会话
    API-->>MP: true
  else 换绑手机号
    MP->>API: POST /auth/wechat/phone/change { newPhoneCode, loginCode?, oldPhoneCode? }
    API->>DB: 校验 loginCode 对应的 openid 已绑定当前用户（或旧手机号 code）
    API->>WX: getuserphonenumber(newPhoneCode, openid)
    WX-->>API: 新手机号
    API->>DB: 查重（新号属于他人 → 40133）
    API->>DB: 更新当前用户的 login 手机号行
    API->>DB: 全端下线 + 为当前设备签发新 AT/RT/signKey
    API-->>MP: 新 AT + RT + signKey
  end
```

### 5.3 已绑定用户返回登录 + 刷新 / 踢人 / 绝对过期

```mermaid
sequenceDiagram
  autonumber
  participant MP as 小程序
  participant API as Walnut API
  participant PG as PostgreSQL
  participant Redis as Redis

  MP->>API: POST /auth/wechat/login { code }
  API->>API: code2Session → openid（session_key 丢弃）
  API->>PG: 查绑定 + 用户 status + app 角色
  API-->>MP: AT + RT + signKey（每次登录重新签发）
  MP->>API: POST /auth/refresh（x-refresh-token + x-device-id + x-client-type）
  API->>PG: 校验 RT 行（client_type=miniapp）
  API->>Redis: 校验会话存在 + 绝对上限
  API->>API: 轮换 RT（旧行 revoked=rotate）
  API-->>MP: 新 AT + 新 RT（body）
  Note over API: 旧 RT 宽限期外重放 → 40124 + 撤销该设备会话
  Note over API: 绝对上限到点 → 40123 + 撤销该设备 RT/会话
```

### 5.4 Web：网站应用扫码 + 快速登录 + SSE

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户浏览器
  participant S as Admin SPA
  participant B as 后端
  participant W as open.weixin.qq.com
  participant C as 本机微信客户端

  U->>S: 点击「微信登录」
  S->>B: GET /auth/wechat/web/url（device cookie + x-client-type）
  B->>B: OAuthStateService.issueState（HMAC + Redis nonce + deviceId + clientType）
  B-->>S: { url, state } 或 { appid, redirectUri, state }
  S->>W: wxLogin.js iframe 或 qrconnect 弹窗
  W->>C: loopback 探测 localhost.weixin.qq.com（社区观测）
  C-->>W: 已登录且未锁定 → 显示快速登录
  W-->>U: Chrome 142+ LNA 权限提示
  U->>W: 允许 + 确认当前账号
  W-->>B: 302 redirect_uri?code=CODE&state=STATE
  B->>B: 验 state（签名 / 一次性 / 设备 / 端）
  B->>W: 服务端 code 换 access_token（secret 不出服务端）
  W-->>B: openid / unionid
  B->>B: unionid/openid → 已绑定 admin 用户（未绑定拒绝）
  B->>B: generateAuthTokens + RT_JTI cookie
  B-->>S: SSE token:wechat（AT + sessionKey）
  S->>S: ExecuteCoreFnAfterAuth
```

**关键点**：

- 二维码由微信页面渲染并自己轮询；本仓不实现「扫码状态查询」，也不抓页面。
- `self_redirect: true` 时回调在 iframe 内加载，SPA 不消失；`false` 时顶层窗口跳走。Web 建议
  「弹窗/iframe + SSE」，不要整页跳转后还想留在 SPA。
- 回调 `redirect_uri` 必须是服务端配置常量，不能从请求参数里取（否则是开放重定向）。

### 5.5 小程序扫码登录（Web 展示 QR，手机确认，Web 轮询/SSE）

```mermaid
sequenceDiagram
  autonumber
  participant W as Web 页面
  participant B as 后端
  participant X as 微信接口
  participant M as 小程序

  W->>B: POST /auth/wechat/web/miniapp/qr（device cookie）
  B->>B: ticket = 32 字节随机；Redis TTL 300s；绑定 deviceId + clientType
  B->>X: getUnlimitedQRCode(scene=ticket, page, env_version)
  X-->>B: PNG 二进制
  B-->>W: ticket + 二维码图片
  M->>X: 扫码打开 page?scene=ticket
  M->>B: POST /auth/wechat/web/miniapp/qr/{ticket}/scan（wx.login code）
  B->>X: code2Session
  X-->>B: openid / unionid
  B-->>M: 待确认（站点 + 浏览器/设备 + 掩码账号）
  M->>B: POST /auth/wechat/web/miniapp/qr/{ticket}/confirm
  B->>B: 状态 SCANNED → CONFIRMED(userId)
  W->>B: SSE 或轮询 GET /auth/wechat/web/miniapp/qr/{ticket}
  B-->>W: confirmed
  W->>B: POST /auth/wechat/web/miniapp/qr/{ticket}/exchange（device cookie）
  B->>B: GETDEL ticket + device 校验
  B-->>W: AT + sessionKey；RT 走 HttpOnly cookie
```

### 5.6 桌面端（P3，建议形态）

桌面壳不能复用「弹窗 + 公网 callback 直接种 cookie」：系统浏览器没有 loopback 页面的签名 device
cookie，`redirect_uri` 也不能登记 `127.0.0.1`。建议：系统浏览器完成授权 → 后端验 state 并换 token →
生成一次性 desktop ticket（Redis，短 TTL）→ 302 到 `walnut-admin://auth/callback?ticket=...` →
桌面壳通过 loopback 反代 `POST /auth/wechat/desktop/exchange` 兑换 AT/RT。现有
`apps/desktop/src/main/deeplink.ts` 已注册 `walnut-admin://`，但只有聚焦主窗逻辑，需要新增业务路由。

## 6. 后台配置清单（明天由所有者执行）

> 代码不能替代这些配置；缺失时对应能力必须保持关闭/不可见，并给出可诊断提示。

### 6.1 小程序后台（微信公众平台）

| #   | 事项              | 入口                                                | 判据 / 说明                                                                                              | 明天做 |
| --- | ----------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------ |
| 1   | 主体与微信认证    | 设置 → 基本信息 → 微信认证                          | 手机号快速验证要求**非个人主体 + 已完成认证**；个人主体无法使用手机号组件                                | 是     |
| 2   | 小程序备案        | 首页「去备案」/ 设置 → 小程序备案                   | 未备案不能发布上线；服务器域名要求 ICP 备案                                                              | 是     |
| 3   | 服务器域名        | 开发管理 → 开发设置 → 服务器域名 → request 合法域名 | 必须 HTTPS + ICP 备案；不能 IP/localhost；不能把 `api.weixin.qq.com` 配进去；配了端口就只能用该端口      | 是     |
| 4   | 用户隐私保护指引  | 设置 → 服务内容声明 → 用户隐私保护指引              | 声明「收集你的手机号」；做资料页再加「昵称、头像」；填存储期限与联系方式；未声明对应组件会被禁用         | 是     |
| 5   | AppID / AppSecret | 开发管理 → 开发设置                                 | AppID 公开（与 `apps/miniapp/project.config.json` 一致）；Secret 只放服务端 env；开 IP 白名单则加出口 IP | 是     |
| 6   | 手机号组件额度    | 微信公众平台 → 付费管理                             | 快速验证 0.03 元/次成功，有体验额度；额度不足客户端 `errno=1400001`；确认预算/资源包                     | 是     |
| 7   | UnionID（可选）   | 开放平台 → 我的业务 → 绑定关系 → 小程序             | 只有跨小程序/公众号打通才需要；绑定后 `code2Session` 才返回 unionid                                      | 视需要 |
| 8   | 业务域名（可选）  | 开发管理 → 开发设置 → 业务域名                      | 只有 web-view 需要；原生登录不需要；个人主体不支持 web-view                                              | 否     |
| 9   | 合法域名校验      | `apps/miniapp/project.config.json`                  | 开发期 `urlCheck=false` 只用于直连本机；真机/体验/线上必须改回 `true`                                    | 上线前 |

#### 6.1.1 实测现状（2026-12-12）

用真实 Secret 调 `cgi-bin/stable_token` + `cgi-bin/account/getaccountbasicinfo`（不打印 token/secret）：

```json
{ "errcode": 0, "principal_type": 0, "nickname": "核桃仁中后台" }
```

`principal_type=0` 即**个人主体**。结论：

- 个人主体小程序**不能用「手机号快速验证」组件**，也不能完成微信认证；`getPhoneNumber`
  在真机会直接失败（常见 `errno=1400001` 或权限类错误）。这不是代码能绕过的。
- 个人主体小程序仍可正常 `wx.login` 拿 `code` 换 openid；但手机号只能靠 **短信 OTP**
  或用户手输 + 服务端校验，不能把微信手机号组件当主路径。
- 当前小程序端只实现了 `open-type="getPhoneNumber"`（`apps/miniapp/src/pages/login/index.vue`），
  没有 OTP 表单；后端 `/auth/otp/*` 也把客户端白名单限死在 `admin-web` / `admin-desktop`，
  **app realm 的 OTP 登录尚未落地**。因此「个人主体小程序 + 手机号主凭证」目前是断的。

**决策**：小程序登录必须补一条不依赖微信手机号组件的路径。优先级：

1. **短信 OTP + 手机号主凭证**（不依赖主体资质；复用现有 SMS 通道，补 app realm 白名单、
   realm 隔离、发送/校验限流与审计）。这是个人主体下唯一可上线的主路径。
2. 微信手机号组件作为**可选增强**：主体升级为企业/个体工商户并完成认证后自动可用；
   代码保留入口，但按 `app.auth.wechat.phoneComponent` 开关或能力探测隐藏。
3. 主体升级不是代码任务：需要企业/个体工商户资质、微信认证（300 元/年，以后台为准）、
   小程序备案；升级后再做 Batch C 真机手机号组件验证。

### 6.2 微信开放平台（Web/PC）

| #   | 事项                  | 入口 / 材料                                    | 判据 / 说明                                                                                                        | 明天做 |
| --- | --------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------ |
| 1   | 账号主体              | 开放平台账号信息                               | 网站应用要求企业/组织主体；2026-09-14 起个人主体不能创建新应用                                                     | 是     |
| 2   | 开发者资质认证        | 开放平台 → 开发者资质认证                      | 网站应用审核实际要求；费用/年审以开放平台后台为准                                                                  | 是     |
| 3   | 创建网站应用          | 管理中心 → 网站应用 → 创建                     | 名称 2–40 字节、不含符号；上传图标；填官网；提交《网站信息登记表》（ICP 备案主体一致，不一致要授权书）             | 是     |
| 4   | 授权回调域            | 网站应用详情 → 开发信息                        | 每个网站应用最多 1 个；每月最多改 5 次；纯域名、不带协议/路径/端口；必须与代码 `redirect_uri` 域名完全一致         | 是     |
| 5   | 微信登录权限          | 网站应用审核通过后申请                         | 只有通过后 `qrconnect` 才能用；审核常见 1–7 个工作日（官方未承诺时长）                                             | 是     |
| 6   | 官网 / ICP / HTTPS    | 网站应用审核材料                               | 官网展示服务详情、用户协议、版权、备案号、联系方式；回调域必须 HTTPS 可访问                                        | 是     |
| 7   | 小程序绑定开放平台    | 开放平台 → 我的业务 → 绑定关系 → 小程序        | 要做 unionid 跨端归并才必须；否则网站应用与小程序拿到的 unionid 不是同一个                                         | 视需要 |
| 8   | 网站应用 AppID/Secret | 网站应用详情                                   | Secret 只写服务端 env（`apps/server/env-encrypted/` 密文 + `env-local/`）；不进前端 bundle、日志、截图、命令行历史 | 审核后 |
| 9   | 功能开关单一真源      | `app.auth.qrcode` 或新增 `webEnable`（二选一） | 不要同时维护两个含义重叠的开关；默认关闭，未配置时入口不可见                                                       | 拍板   |

#### 6.2.1 实测现状（2026-12-12）

在内置浏览器登录开放平台后台逐页核对，结论是**凭证链路被主体资质卡死，不是代码能绕过的**：

- 当前登录账号：`zhaocl97@foxmail.com`，开放平台账号 AppID `wx3da6fbaf23deb429`。
- 账号中心 → 基本资料：**主体类型 = 个人**，主体名称与管理员均为个人实名信息。
- 账号中心 → 开发者资质认证：**未认证**；「现在申请」弹出的材料清单是
  微信认证公函、运营授权书、资质证明文件（企业法人《企业注册证》/《商业许可证书》）、
  联系人手机电话对账单、联系人身份证正反面、微信支付/银行卡，费用 300 元（中国大陆）。
  这套材料个人主体无法提供。
- 管理中心 → 网站应用：列表长期停在「加载中...」，「创建网站应用」按钮带
  `btn_primary_disabled`，点击无响应；新控制台 `developers.weixin.qq.com/console/product/web/create`
  需要另一次扫码登录，登录后也只有空壳页。
- 公开规则与后台表现一致：2026-09-14 起个人主体不能再创建新应用；
  网站应用与「微信登录」权限要求企业/组织（或个体工商户，以审核为准）主体 +
  开发者资质认证 + 网站应用审核 + 授权回调域 + 官网 ICP 备案主体一致。

**因此 `WECHAT_WEB_APPID` / `WECHAT_WEB_SECRET` 目前不存在，也不能伪造。**
要解锁 Web/PC 微信登录（含扫码与快速登录），所有者需要：

1. 用**企业/个体工商户**主体注册或迁移开放平台账号（个人主体不能直接升级，通常要新账号；
   新账号需未绑定过公众平台/开放平台的邮箱）。
2. 完成开发者资质认证（300 元，审核约 1–7 个工作日），材料见上。
3. 创建网站应用：名称、图标、官网、`api.walnut-admin.com` 的 ICP 备案信息
   （备案主体必须与开放平台主体一致，不一致要授权书）。
4. 审核通过后申请「微信登录」权限；在网站应用详情把**授权回调域**设为
   `api.walnut-admin.com`（纯域名，不带协议/路径/端口；每月最多改 5 次）。
5. 拿到 AppID/Secret 后写入 `apps/server/env-local/.env.development` 与备份，
   再实现 `WECHAT_WEB_*` 后端路由（当前代码零基础，见 §7.2）。

> 在这五步完成前，前端 `QR.vue` 必须保持「微信登录待配置」或隐藏入口，
> 不得出现假二维码、假跳转或把小程序 AppID 当网站应用 AppID 用。

### 6.3 部署 / 前端配套（非微信后台，但缺一不可）

| 项            | 需要                                                                                                                                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 环境变量      | 小程序：`WECHAT_MINIAPP_APPID` / `WECHAT_MINIAPP_SECRET`（可选 `WECHAT_MINIAPP_API_BASE_URL` / `WECHAT_MINIAPP_TIMEOUT_MS` / `WECHAT_MINIAPP_SMOKE`）；Web：建议 `WECHAT_WEB_APPID` / `WECHAT_WEB_SECRET` / `WECHAT_WEB_CALLBACK` / `WECHAT_WEB_FAST_LOGIN` |
| 应用设置      | `app.auth.wechat`（小程序，默认 `authEnable=0`、`newUserSignup=1`）；Web 开关见 6.2 #9                                                                                                                                                                      |
| CSP           | 如启用：`frame-src https://open.weixin.qq.com`、`script-src https://res.wx.qq.com`、`connect-src` 放开 SSE、`img-src` 放开微信头像域                                                                                                                        |
| 反代 / Cookie | Web 回调域与 API 同站；桌面 loopback 的 Set-Cookie 去 Domain 已有；不要依赖公网 callback 给 loopback 种 cookie                                                                                                                                              |
| 桌面协议      | `walnut-admin://` 已注册；新增 `walnut-admin://auth/callback` 需主进程解析并做单实例/DNS rebinding 校验                                                                                                                                                     |
| Electron LNA  | 需为目标 Electron 版本真机验证 `local-network-access`；当前 `apps/desktop/src/main/security.ts` 的权限处理器只放行 `notifications`                                                                                                                          |

## 7. 批次路线图

### 7.1 小程序 Batch A / B / C

| 批次                     | 范围                                                                                                                                                   | 状态                                  | 关键交付                                                                                                                                 | 验收 / 依赖                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A · 后端基座 + mock 测试 | contract、配置、迁移/seed、`user_wechat`、微信 API 客户端、登录/绑定服务、bindTicket、signKey、SignGuard native 分支、controller/DTO/OpenAPI、定向测试 | **已完成（工作区未提交，待 review）** | `sys_user_wechat`、`app-user`、`app.auth.wechat`、40131–40136、`MINIAPP_SIGN_UA`、`POST /security/sign/miniapp/key`、`test:wechat:smoke` | 定向单测 + integration 全绿；迁移 `up → 重复 up → down → up`；contract/openapi 全绿；**无 session_key 落库/返回/日志**；无 SignFree 业务端点                             |
| B · 小程序端             | `wx.login` / 手机号按钮、API 模块、signKey 存储、自动签名拦截器、40131–40136 文案、单测                                                                | **未开始**                            | 登录页微信入口；`wechat.ts` / `wechat-sign.ts`；HMAC-SHA256；`auth-token` signKey 槽；`axios-client` 自动签名                            | `test` / `test:runtime` / `types:check` / `build:weapp` / `check:size` 全绿；本地后端 + 微信 HTTP stub 完成「未绑定 → 手机号 → tokens → 签名请求」闭环；无未签名业务请求 |
| C · 真实凭证 + 真机      | 真实 Secret 注入、真实 smoke、app realm OTP、真机首登/绑定/刷新/踢人/过期/解绑/换绑、文档收口                                                          | **部分阻塞**                          | smoke 报告（appid 前缀 + secret 指纹 + errcode）、真机清单与截图、失败模式记录                                                           | 有效 AppSecret（已过 smoke）、**个人主体导致微信手机号组件不可用**（§6.1.1）、需补 app realm OTP、合法域名、iOS/Android 真机；缺项时明确写「skipped，未验证」            |

**Batch A review 重点（明天可直接照单核）**：

1. `sys_user_wechat` 是否真的没有 `session_key` 列；任何 DTO / Redis / 日志 / 审计是否都不含它。
2. `WechatApiService` 的错误路径是否可能把 axios error（含 secret 查询参数）抛出或记录。
3. `phoneLogin` 的「查 → 建/绑」是否在同一事务 + advisory lock 内；冲突时是否真的不建号。
4. `unbind` 删除全部绑定并撤销全部会话的语义是否符合产品预期（当前无 openid 参数）。
5. `MiniAppSignService` 的 signKey 派生方式（会话根密钥 SHA-256）是否被接受；Redis 是否确实不含密钥材料。
6. MFA guard 对「未配置 MFA 的原生端 + `require_mfa=false`」放行是否只限该组合。
7. 迁移在脏库上是否按设计「有重复就失败」；seed 与迁移的固定 UUID/默认值是否同源。
8. `openapi.json` / `schema.d.ts` 是否只包含本批预期变更（工作区有并行 Agent 改动，需拆分复核）。

### 7.2 Web/PC P0–P4

| 阶段                        | 范围                                                                                                                                                                                                                             | 前置                                                         | 验收                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| P0 · 契约 / 开关 / 占位治理 | `AuthRoutes.WECHAT_WEB_*`、`WalnutAdminSseEvents.WECHAT`、40131–40136 前端分支、`app.auth.qrcode` 或 `webEnable` 单一真源；`QR.vue` 不再指向百度：开关关闭→隐藏 tab，开启但未配置→「微信登录待配置」+ 管理员指引，不弹错误 toast | 无                                                           | `types:check` / lint / 单测通过；未配置时入口不可见；不存在假二维码；契约快照更新                |
| P1 · 网站应用 OAuth         | `GET /auth/wechat/web/url`、`/callback`、`/sse/:fp`、bind/unbind；复用 `OAuthStateService` / `generateAuthTokens` / `RT_JTI` cookie / SSE；未绑定 unionid 拒绝，不自动建号                                                       | 网站应用 AppID/Secret、授权回调域、微信登录权限审核通过      | 真实扫码 + 快速登录成功；state 篡改/重放/跨设备被拒；SSE 收到 `token:wechat`；未绑定有可操作提示 |
| P2 · 小程序扫码             | `POST /auth/wechat/web/miniapp/qr`、status/scan/confirm/exchange；`getUnlimitedQRCode(scene=ticket)`；小程序确认页；Web 轮询/SSE                                                                                                 | P1；小程序可发布/体验版；request 域名；`access_token` 可获取 | 扫码 → 手机确认 → Web 登录；ticket 一次性/设备绑定/过期；并发兑换只有一个赢家                    |
| P3 · 桌面端                 | 系统浏览器授权 + 一次性 desktop ticket + `walnut-admin://auth/callback` + loopback 兑换；修复现有 OAuth 在桌面「callback 设备不一致 40000」风险；Electron LNA 放行验证                                                           | P1；桌面壳协议路由；目标 Electron 版本                       | 桌面登录后 RT 可刷新；LNA 允许/拒绝两分支；自定义协议冷启动可用                                  |
| P4 · 安全加固               | MFA step-up、失败登录风控、审计、解绑/强制下线、限流与指标（登录失败、绑定冲突、code 失败率、ticket 消费失败、LNA 拒绝率）                                                                                                       | P1 / P2                                                      | 失败/异地/解绑场景有测试与审计；指标可抓取；无 secret/PII 明文                                   |

**依赖顺序**：P0 可立即做（不依赖微信凭证）；P1 依赖网站应用；P2 依赖 P1 + 小程序可发布；
P3 依赖 P1；P4 跟随 P1/P2。小程序 Batch B 与 Web P0/P1 可并行（不同端、不同文件）。

## 8. 二维码 roadmap

### 8.1 先分清两个产品

| 产品           | 是什么                                          | 何时做 | 依赖                                        |
| -------------- | ----------------------------------------------- | ------ | ------------------------------------------- |
| 网站应用扫码   | 官方微信登录二维码，微信页面自己渲染/轮询       | P1     | 网站应用 AppID/Secret、回调域、微信登录权限 |
| 小程序扫码登录 | 自建：小程序码 + ticket + 确认页 + Web 轮询/SSE | P2     | P1 + 小程序可发布 + `getUnlimitedQRCode`    |

**不要把两者塞进同一个状态机**：网站应用扫码没有本仓可控的 ticket；小程序扫码才有
`PENDING/SCANNED/CONFIRMED/CONSUMED/EXPIRED`。

### 8.2 小程序扫码状态机

```mermaid
stateDiagram-v2
  [*] --> PENDING: 创建 ticket
  PENDING --> SCANNED: 小程序扫码 + wx.login
  PENDING --> EXPIRED: TTL 到期 / 取消
  SCANNED --> CONFIRMED: 手机确认
  SCANNED --> EXPIRED: TTL 到期 / 取消
  CONFIRMED --> CONSUMED: Web GETDEL 兑换
  CONFIRMED --> EXPIRED: TTL 到期
  CONSUMED --> [*]
  EXPIRED --> [*]
```

| 状态        | 含义                                    | 触发                               | 后续                                     |
| ----------- | --------------------------------------- | ---------------------------------- | ---------------------------------------- |
| `PENDING`   | Web 已创建 ticket，未扫描               | `POST /auth/wechat/web/miniapp/qr` | 小程序扫码 → `SCANNED`                   |
| `SCANNED`   | 小程序已打开并完成 `wx.login`           | `POST .../scan`                    | 用户确认 → `CONFIRMED`；超时 → `EXPIRED` |
| `CONFIRMED` | 小程序用户已确认，绑定到 userId/unionid | `POST .../confirm`                 | Web 兑换 → `CONSUMED`                    |
| `CONSUMED`  | Web 已用 ticket 换到 token              | `POST .../exchange`（`GETDEL`）    | 删除；不可复用                           |
| `EXPIRED`   | TTL 到期 / 用户取消                     | Redis TTL / `POST .../cancel`      | 前端显示刷新                             |

### 8.3 ticket 设计与防重放

- Redis 键：`AUTH:WECHAT:QR:<ticket>`；value 存 `{ status, deviceId, clientType, userId?, unionid?, createdAt }`；
  TTL 300 秒（可配置，但不要做成「小程序码永久有效 = 登录永久有效」）。
- `exchange` 用 `GETDEL` 原子消费；`scan/confirm` 用 Lua 脚本或事务保证状态迁移不被并发穿透。
- 兑换必须同时校验 `ticket + deviceId + 一次性状态`；设备不符/已用/过期一律拒绝，不区分原因（防探测）。
- 二维码内容只放 ticket；**不放 token / openid / 手机号 / 用户信息**。
- 确认页显示「即将登录的站点 + 浏览器/系统 + 掩码账号」，用户点确认才生效；防止「攻击者把自己的
  二维码发给受害者扫」。
- 限流维度：IP + deviceId + openid；失败计入风控与审计。

### 8.4 没有扫码端时的占位与验收

在 P2 之前（小程序还不能发布/扫码），二维码入口必须满足：

1. `app.auth.qrcode`（或 `webEnable`）为 0：**不显示 tab/按钮**，不请求任何后端。
2. 开关为 1 但网站应用/小程序码未配置：显示「微信登录待配置」+ 管理员配置指引；**不弹错误 toast**，
   不渲染指向百度的假二维码。
3. 开关为 1 且 P1 已完成：渲染官方 `wxLogin.js` 容器或 `window.open(qrconnect)`；二维码过期/加载失败
   显示刷新按钮与降级提示。
4. P0 验收（无扫码端也能做）：契约/SSE 常量快照、开关关闭/开启两种 UI、40131–40136 文案、
   `QR.vue` 无百度 URL、`types:check` / lint / 单测全绿。
5. P2 验收（有扫码端）：扫码 → 确认 → 兑换闭环；重放/设备不符/过期/并发兑换全部有测试；
   小程序确认页显示正确的浏览器/设备信息。

## 9. 安全与测试

### 9.1 凭据边界

| 凭据               | 存哪里                                            | 能回客户端吗           | 能进日志吗 | 备注                                                                |
| ------------------ | ------------------------------------------------- | ---------------------- | ---------- | ------------------------------------------------------------------- |
| 微信 AppSecret     | 服务端 env（`env-local/` / CI Secret / 运行环境） | 否                     | 否         | 只出现在出站请求参数；axios error 不得原样记录                      |
| 微信 `session_key` | 不存                                              | 否                     | 否         | 只在 `code2Session` 调用栈；解析 openid 后立即丢弃                  |
| `wx.login` code    | 不存                                              | 只回传服务端           | 否         | 5 分钟、一次性；失败不重试同一 code                                 |
| 手机号 code        | 不存                                              | 只回传服务端           | 否         | 5 分钟、一次性；与 login code 不能混用                              |
| bindTicket         | Redis 键 = SHA-256(ticket)，值不含原文            | 只回一次               | 否         | TTL 300s；`GETDEL`；绑定 `appId+openid+unionid+deviceId+clientType` |
| signKey            | 客户端存储；服务端 Redis 只存 keyId → 绑定与过期  | 登录/重发时回一次      | 否         | `signKey = hex(会话根密钥 SHA-256)`；Redis 不含密钥材料             |
| AT / RT            | 小程序 storage（分键）；浏览器 RT HttpOnly cookie | AT 是；RT 仅非浏览器端 | 否         | 40101/40102/40121–40124 清会话；RT 不放 URL                         |
| openid / unionid   | DB；日志只存摘要                                  | 只回掩码               | 否         | `maskWechatIdentifier` / `digestLogIdentifier`                      |
| 手机号             | `sys_user_identity` AES-GCM + HMAC + 掩码         | 只回掩码               | 否         | 审计只记「有/无」与枚举原因                                         |

### 9.2 signKey / HMAC 通道（小程序）

```text
请求头：
  X-Sign-Mode: miniapp
  X-Sign-Key-Id: <signKeyId>
  X-Sign: hex(HMAC-SHA256(raw, signKey))
  X-Nonce: <32 hex>
  X-Timestamp: <毫秒>
  x-device-id: <deviceId>
  x-client-type: miniapp

raw = buildSignRaw({ method, path, query, body, timestamp, nonce, ua: MINIAPP_SIGN_UA })
```

- 服务端 signKey 记录绑定 `userId / deviceId / sessionId / expiresAt`；时间戳 5 分钟窗口；nonce 原子写入
  防重放；HMAC 用 timing-safe 比较；失败 40112 / 40113，**不回落浏览器分支**。
- 不使用网络 UA 进 raw：`wx.getRendererUserAgent()` 不保证等于 `wx.request` 的 UA；固定
  `MINIAPP_SIGN_UA` 消除「客户端签的与服务端算的不一致」。
- 不做 SignFree：miniapp 策略 `require_sign=true` 不降级；登录/绑定票据端点才允许 SignFree。
- signKey 缺失/Redis 丢键 → 40112；客户端调 `POST /security/sign/miniapp/key` 重发或重新登录。

### 9.3 错误码与上游映射

| 内部码 | 含义                                           | 客户端动作                         |
| ------ | ---------------------------------------------- | ---------------------------------- |
| 40131  | 微信 code / 手机号 code 无效、过期、已使用     | 重新 `wx.login` / 重新点手机号按钮 |
| 40132  | 微信拒绝（高风险 40226、风控、watermark 不符） | 提示走客服/人工，不自动重试        |
| 40133  | openid / 手机号绑定冲突，需人工或换绑          | 展示冲突说明，引导换绑/客服        |
| 40134  | 需要手机号验证（未绑定、缺 step-up）           | 拉起手机号按钮 / 补 step-up        |
| 40135  | bindTicket 过期/已用/设备不符                  | 重新走 `/auth/wechat/login`        |
| 40136  | 手机号属于 admin realm 用户                    | 提示使用管理端 / 联系管理员        |
| 42901  | 微信 45011 / 组件额度不足                      | 按 `Retry-After` 退避              |
| 50302  | 微信依赖不可用 / 配置错误                      | 稍后重试，不暴露 errcode 细节      |

### 9.4 跨 realm / 跨端隔离

- 小程序微信端点只允许 `miniapp`；admin-web/admin-desktop AT 调绑定端点 → 40122；服务层再按
  `sys_user.realm` 拒绝。
- 手机号属于 admin 用户 → 40136，不自动桥接；如需打通另做显式「账号关联」流程，不藏在登录链路里。
- 不新增 clientType；登录方式进 `sys_log_auth.type`（`wechat`）与 `AuthAuditService` 事件
  （`wechat_bind` / `wechat_unbind` / `wechat_phone_change`）。
- `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 生产应开启；测试环境可能只观察不拒绝，不能用测试
  环境的「能登录」推断生产行为。

### 9.5 测试矩阵

| 层             | 做法                                                                                                             | 覆盖                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 微信 HTTP stub | 本地 `http.createServer`，通过 `WECHAT_MINIAPP_API_BASE_URL` 覆盖；不引入 nock/msw                               | code2Session / stable_token / getPhoneNumber 的成功、错误码、超时、非 JSON、watermark                  |
| 后端单测       | `WechatApiService` 注入窄 HTTP 端口 fake；`WechatAuthService` 注入 repo/cache/identity/token fake                | 未绑定不建号、手机号属于 admin 40136、openid 冲突 40133、新号建号 + app-user、bindTicket 过期/设备不符 |
| PG/Redis 集成  | 真实 HTTP + 临时库/Redis；迁移 `up → 重复 up → down → up`                                                        | 唯一约束、级联删除、unionid 多行、app-user seed/迁移幂等、事务回滚                                     |
| 契约           | `contract:routes` / `contract:coverage` / `contract:i18n` / OpenAPI 生成物                                       | 路由/错误码/审计类型/`MINIAPP_SIGN_UA` 快照；`openapi:check`                                           |
| 小程序单测     | 端口注入 `wx.login` / 手机号事件；HMAC 向量与 Node 侧一致                                                        | 错误映射、token/signKey 落盘、自动签名拦截器、40131–40136 文案                                         |
| 真实凭证 smoke | `pnpm -C apps/server test:wechat:smoke`；`WECHAT_MINIAPP_SMOKE=1` 且凭证非空才跑                                 | 无效 code 预期 40029/40163；缺凭证 skip 并写「未验证」；不调用真实手机号接口（避免费用）               |
| 真机           | iOS/Android 各一台 + DevTools 仅做 UI/构建                                                                       | 首登、返回登录、刷新、踢人、绝对过期、解绑、换绑、额度不足、用户拒绝                                   |
| Web（P1 起）   | 单测：state 复用/错误映射/未绑定拒绝；集成：mock 微信；真机：Chrome 142+/145+、LNA 允许/拒绝、老客户端回落二维码 | 真实扫码 + 快速登录、SSE 收 token、未绑定提示、桌面 ticket 兑换                                        |

### 9.6 真机清单（Batch C / P1 共用）

- 主体与认证：非个人主体 + 已认证；手机号组件可拉起；否则记录阻塞。
- 隐私协议：声明手机号（和昵称头像）；拒绝后有分支，不建号。
- 合法域名：`request` 为 HTTPS 且已登记；`urlCheck=true`；服务端出口 IP 与白名单一致。
- 小程序：首登建号 + app-user；杀进程重开直接登录（不再扣手机号费用）；刷新无 40102 死循环；
  权限符合 app realm；踢人 40101；绝对过期 40123；解绑撤销会话；换绑全端下线。
- Web：Windows 微信 3.9.11+ / Mac 4.0.0+ 已登录未锁定；Chrome 142–144 / 145+ 的 LNA 权限名；
  拒绝 LNA 后的降级；代理/VPN 下 `localhost.weixin.qq.com` 是否被劫持；iframe `allow` 是否生效。
- 桌面：系统浏览器回调 → 自定义协议 → loopback 兑换 → RT 刷新；Electron LNA 权限。

### 9.7 命令清单

```bash
# 文档门禁（本篇）
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm exec oxfmt --write apps/docs/src/zh-CN/content/plans/wechat-ecosystem-roadmap.md

# 后端 / 契约
pnpm -C apps/server test
pnpm -C apps/server test:integration
pnpm -C apps/server test:wechat:smoke
pnpm walnut openapi:check
pnpm walnut contract:routes
pnpm walnut contract:coverage
pnpm walnut contract:i18n

# 小程序
pnpm -C apps/miniapp test
pnpm -C apps/miniapp test:runtime
pnpm -C apps/miniapp types:check
pnpm -C apps/miniapp build:weapp
pnpm -C apps/miniapp check:size
```

## 10. 已知事故与前置

### 10.1 2026-12-12 00:24：`env-local` 的微信 AppID/Secret 被覆盖丢失

- `apps/server/env-local/` 是 `pnpm setup-env` 从 `apps/server/env-encrypted/` 解密生成的 gitignored 目录；
  该命令会整文件重建 `env-local`。
- 2026-12-12 00:24 执行 `pnpm setup-env` 后，`apps/server/env-local/.env.development` 被重建；
  原先只存在于本机 `env-local` 的 `WECHAT_MINIAPP_APPID` / `WECHAT_MINIAPP_SECRET` 被覆盖/清空。
  当前文件里已无这两个键（已核对，未打印任何值）。
- `apps/server/env-encrypted/` 的三份密文里虽然有 `WECHAT_MINIAPP_*` 键，但**值都是空占位**；
  因此解密只能得到空值，不能恢复原 Secret。
- 影响：`test:wechat:smoke` 只能 skip；Batch C 的真实凭证验证继续阻塞。**没有任何 secret 进入 git
  或文档**（`env-local` 被 gitignore，`env-encrypted` 是空占位），不构成泄露事故。
- 恢复方式：由所有者在微信后台确认/重置 AppSecret，重新写入 `env-local`（必要时同步到
  `env-encrypted` 密文与 CI Secret）；不要从聊天记录/截图/命令行历史里找旧值。

### 10.2 其它前置事实

| 事实                                      | 影响                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| Batch A 未提交                            | 所有「已完成」需要 review 后才算数；合并前以最终代码复核，不要以本篇代替 code review    |
| W3 是 2026-12-11 快照                     | 它说「无 controller / 无 smoke 脚本」已过时；但「Batch B 未做、Web/二维码零基础」仍成立 |
| 小程序未发布/未真机                       | 小程序扫码（P2）不能开始；Batch C 真机验收也不能开始                                    |
| 网站应用不存在                            | Web P1 完全阻塞；没有网站应用就没有 Web 扫码/快速登录                                   |
| 主体/认证/备案状态未知                    | 手机号组件与网站应用都可能卡在资质；这是产品前置，不是代码能绕过                        |
| `project.config.json` 的 `urlCheck=false` | 只用于开发期直连本机；真机/体验/线上必须改回 `true` 并登记 HTTPS 域名                   |
| 工作区有并行 Agent 改动                   | `openapi.json` / `schema.d.ts` / types 可能混入其它批次变更；review 时要拆分            |
| 手机号组件按次计费                        | 首绑/换绑/解绑 step-up 都会消耗额度；不要把「快速验证」当免费实时验证                   |

## 11. 未完成 / 需拍板

| 编号 | 事项                                   | 推荐默认                                                                      | 谁 / 何时                           |
| ---- | -------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- |
| Q1   | Web 网站应用凭证与主体                 | 企业/组织主体 + 开发者资质认证；尽快创建网站应用并提交审核                    | 所有者；明天启动，审核 1–7 个工作日 |
| Q2   | 小程序 Batch B 排期                    | 作为下一个实施批次；先做 `wx.login`/手机号端口与自动签名，再做 UI             | Agent；Batch A review 后            |
| Q3   | Batch C 真实凭证与真机                 | Secret 恢复后先跑 smoke，再做 iOS/Android 真机清单                            | 所有者提供凭证；Batch B 后          |
| Q4   | 桌面 OAuth 回调形态                    | 系统浏览器 + 一次性 ticket + `walnut-admin://auth/callback` + loopback 兑换   | 拍板后随 P3                         |
| Q5   | 二维码验收依赖                         | 网站应用扫码随 P1 验收；小程序扫码必须等小程序可发布 + 确认页 + ticket 状态机 | 产品/所有者；P2 前                  |
| Q6   | Web 功能开关真源                       | MVP 复用 `app.auth.qrcode`；若要独立控制再加 `webEnable`，二选一              | 所有者；P0                          |
| Q7   | Web 是否允许微信自动建号               | **不允许**；只允许已绑定 admin 用户登录                                       | 所有者；P1 前                       |
| Q8   | openid/手机号/unionid 冲突是否自动合并 | **不自动合并**；40133/40136 + 人工/换绑                                       | 已按推荐默认实现，确认即可          |
| Q9   | `newUserSignup` 默认值                 | `1`（仅 app realm，手机号由微信验证）；上线前 `authEnable=0`                  | 已按推荐默认实现，确认即可          |
| Q10  | 小程序同设备重登策略                   | `on_new_login=replace`、`replace_scope=same_client`（避免 40109 死锁）        | 已按推荐默认实现，确认即可          |
| Q11  | QR ticket TTL / 轮询频率               | TTL 300s；优先 SSE，轮询 2s 作为降级                                          | P2 前拍板                           |
| Q12  | `fast_login` 默认值                    | 默认开启；合规要求强制扫码时前端传 `fast_login: 0`                            | P1 前确认                           |

**仍未完成的功能清单**（按依赖排序）：

1. 小程序 Batch B：`wx.login` / 手机号按钮 / `wechat.ts` / `wechat-sign.ts` / 自动签名 / signKey 存储 /
   40131–40136 文案 / 单测。
2. 小程序 Batch C：真实 smoke、真机清单、文档收口。
3. Web P0：契约常量、`token:wechat`、开关单一真源、QR 占位治理。
4. Web P1：网站应用 OAuth + SSE + 绑定/解绑。
5. Web P2：小程序扫码 + ticket 状态机 + 确认页 + 兑换。
6. Web P3：桌面 ticket + 自定义协议 + loopback 兑换 + LNA。
7. Web P4：MFA/风控/审计/解绑/强制下线/指标。
8. 文档站：`auth-wechat` 架构与流程图页（Batch C / Web P1 收口；新增页面要登记侧边栏，本篇不改）。

## 12. 参考来源

### 12.1 微信官方（检索日 2026-12-11）

| 主题                        | 链接                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 小程序登录                  | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html>                                |
| `wx.login`                  | <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html>                                 |
| `code2Session`              | <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html>                      |
| 手机号快速验证组件          | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html>                       |
| 手机号实时验证组件          | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getRealtimePhoneNumber.html>               |
| 获取手机号（服务端）        | <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html>        |
| 获取稳定版接口调用凭据      | <https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getstableaccesstoken.html>         |
| UnionID 机制                | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html>                             |
| 头像昵称填写                | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/userProfile.html>                          |
| 用户隐私保护指引内容介绍    | <https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html>                    |
| 服务器域名                  | <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html>                                   |
| 小程序备案                  | <https://developers.weixin.qq.com/miniprogram/product/record/record_guidelines.html>                                |
| 网站应用微信登录开发指南    | <https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html>                         |
| 网站应用授权登录（LNA）     | <https://developers.weixin.qq.com/doc/oplatform/developers/dev/auth/web.html>                                       |
| 网站应用产品页              | <https://developers.weixin.qq.com/doc/oplatform/developers/product/webapp/>                                         |
| 网站应用审核规范            | <https://developers.weixin.qq.com/doc/oplatform/Website_App/operation.html>                                         |
| 授权后接口调用（UnionID）   | <https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Authorized_Interface_Calling_UnionID.html> |
| 网站应用创建流程（客服）    | <https://kf.qq.com/faq/170824QzAb2m170824e6Bfm2.html>                                                               |
| 获取不限制的小程序码        | <https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_getunlimitedqrcode.html>       |
| 获取小程序二维码            | <https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_createqrcode.html>             |
| 微信网页授权（公众号）      | <https://developers.weixin.qq.com/doc/service/guide/h5/auth>                                                        |
| Chrome Local Network Access | <https://developer.chrome.com/blog/local-network-access>                                                            |

### 12.2 仓库内输入与证据

- [小程序微信登录最新调研](../industry-research/wechat-miniapp-login-latest-research.md)（W1：机制、凭证边界、后台清单）
- [Web/PC 微信快捷登录与二维码调研](../industry-research/wechat-web-pc-qr-login-research.md)（W2：快速登录/LNA、网站应用、二维码 roadmap）
- [微信生态接入现状评估](./wechat-ecosystem-integration-assessment.md)（W3：2026-12-11 只读盘点，含 P0/P1/P2 差距）
- [小程序微信 Auth 计划](./auth-miniapp-wechat-plan.md)（决策 D-MP-1..10、端点总表、批次 A/B/C、Batch A 实施记录）
- [权限与认证路线图](../roadmap/auth.md)（R5 小程序子模块、触发条件）
- [小程序路线图](./miniapp-roadmap.md)（M4 登录可用、R2 小程序后端模块）
- [夜间任务留痕](./overnight-worklog.md)（并行批次与门禁记录）

### 12.3 代码落点（只列真实存在）

后端：

- `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`（code2Session / stable_token / getPhoneNumber）
- `apps/server/libs/auth/src/modules/wechat/wechat-auth.service.ts`（login / phone / bind / unbind / phone-change / status）
- `apps/server/libs/auth/src/modules/wechat/wechat-ticket.service.ts`（bindTicket，SHA-256 + GETDEL）
- `apps/server/libs/auth/src/modules/wechat/wechat.setting.service.ts`（开关 / 限流）
- `apps/server/libs/auth/src/modules/sign/miniapp-sign.service.ts`（per-session signKey）
- `apps/server/libs/identity/src/user_wechat/entity/user-wechat.entity.ts`（绑定表实体）
- `apps/server/apps/api/src/modules/auth/modules/wechat/wechat.controller.ts`（小程序 HTTP 面）
- `apps/server/apps/api/src/modules/security/sign/miniapp-sign.controller.ts`（signKey 重发）
- `apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts`（表/角色/设置/CHECK/唯一索引）
- `apps/server/libs/guards/src/guards/sign.guard.ts`（native 签名分支）
- `apps/server/apps/api/src/modules/auth/auth-http.module.ts`（controller 注册）

契约 / 前端：

- `packages/platform-any/contract/src/routes.ts`（`AuthRoutes.WECHAT*`、`SIGN_MINIAPP_KEY`）
- `packages/platform-any/contract/src/response-code.ts`（40131–40136）
- `packages/platform-any/contract/src/client.ts`（`ClientType.MINIAPP → realm app`）
- `packages/platform-any/contract/src/audit.ts`（`WECHAT` 登录类型）
- `packages/platform-any/contract/src/sse.ts`（当前只有 gitee/github，Web 需加 `token:wechat`）
- `apps/miniapp/src/api/auth.ts`、`apps/miniapp/src/api/auth-token.ts`、`apps/miniapp/src/api/device.ts`、
  `apps/miniapp/src/http/axios-client.ts`、`apps/miniapp/src/pages/login/index.vue`
- `apps/admin/src/views/auth/src/common/QR.vue`（百度占位）、`apps/admin/src/views/auth/src/shared/other.vue`
  （`wechat` WIP 分支）、`apps/admin/src/store/modules/user/user-auth.ts`
- `packages/platform-web/ui/composite/src/components/QRCode/index.vue`（二维码渲染组件）
- `apps/desktop/src/main/loopback.ts`、`apps/desktop/src/main/deeplink.ts`、`apps/desktop/src/main/security.ts`
