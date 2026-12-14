# Web/桌面端微信快捷登录与二维码登录调研（2026-12）

> **2026-12-12 方向变更（优先于全文）**：所有者已拍板**不再依赖微信外部登录**。本文的
> 「微信开放平台网站应用 / 微信快速登录 / 微信扫码登录」方案**已取消**，不再作为落地路线；
> Web / 桌面端扫码改为**自建**（见 [自建扫码登录调研](./self-built-qr-login-research.md)）。
> 本文仅保留为历史调研、微信后台配置与失败记录。

> **状态：调研 · 2026-12-11 定版（as-of 快照，不随代码维护）**
>
> **定位**：回答「网页请求寻找附近设备权限 → 检测本机微信 → 弹出微信组件点击授权」到底是什么、
> 是否官方、需要什么凭证与配置；并给出「Web 先行、二维码登录作为 roadmap」的落地方案。
>
> **证据口径**：只把 `weixin.qq.com` / `qq.com` 官方域名的文档标【官方】；开发者社区、技术博客、
> 逆向分析标【社区】；未做真机实测的标「待真机验证」。微信会改接口、灰度与限额，实施前按链接复核，
> 不要把本篇当永久事实库。
>
> **读者**：评审 Web/桌面端微信登录方案、准备在微信后台补配置、排期二维码登录的仓库所有者与 agent。
>
> **一句话结论**：用户描述的是微信开放平台**官方**「网站应用微信登录」内建的**微信快速登录**
> （`fast_login`），不是 Web Bluetooth，也不是第三方 SDK。浏览器弹的是 Chrome 142+ 的
> **本地网络访问（Local Network Access，LNA）**权限；底层是官方登录页/`wxLogin.js` 所在的
> `open.weixin.qq.com` iframe 对本机微信客户端的 loopback 探测（端口与请求路径为【社区】逆向，
> 不是官方 API）。要做它，必须新建**网站应用**并申请微信登录；现有小程序 AppID 不能替代。

## 0. 状态、口径与结论先行

**状态**：调研稿，2026-12-11 定版；基线 HEAD `fcbf6e3b`，同时参考了工作区里并行落地的小程序微信
基座（`sys_user_wechat`、`app.auth.wechat`、`wechat` 审计类型），但本篇不改代码、不把并行改动当已发布。
**口径**：官方文档标【官方】，社区/逆向标【社区】，未真机验证的标「待真机验证」；微信接口与浏览器
权限都可能变，实施前按链接复核。
**结论**：见下。

### 0.1 用户描述的机制判定

| 候选解释                           | 判定         | 依据                                                                                                                                                                                                                            |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 官方「网站应用微信登录」的快速登录 | **是**       | 【官方】文档明确写「微信 3.9.11 for Windows 及以上 / 4.0.0 for Mac 及以上」可用快速登录，无需扫码，在 PC 客户端确认；`WxLogin` 有 `fast_login` 参数，值为 `0` 时禁用                                                            |
| 浏览器「附近设备」= Web Bluetooth  | **不是**     | 微信登录组件不走 `navigator.bluetooth` / BLE；没有蓝牙配对、设备选择器或 GATT 特征。它请求的是本机 **loopback HTTP 服务**，浏览器权限是 Local Network Access，不是 Bluetooth                                                    |
| 第三方「免扫码」SDK                | **不是**     | 官方 `wxLogin.js` / `qrconnect` 页面本身就带快速登录；第三方只是包装同一条官方 OAuth 流程。任何要求装本地插件、hook 微信进程、读内存的「免扫码」都不属于官方能力                                                                |
| 完全逆向、无官方对应物             | **部分细节** | 「能力」是官方的；「本机端口 13013/14013/14014、`/api/check-login`、`/api/authorize`、`apiname=qrconnectfastauthorize`」这些实现细节是【社区】抓包/逆向所得，官方文档只承认「依赖本机微信客户端」与「Chrome 142+ 本地网络权限」 |

**完整链路**（把「附近设备」翻译成工程语言）：

1. 网站应用发起微信登录：整页跳 `open.weixin.qq.com/connect/qrconnect`，或在自有页面用
   `wxLogin.js` 嵌入登录框（本质是 `open.weixin.qq.com` 的 iframe）。
2. 官方页面/iframe 向 `https://localhost.weixin.qq.com:<port>` 发请求（【社区】观测：域名解析到
   `127.0.0.1`，端口常见 13013 / 14013 / 14014 / 14015，路径 `/api/check-login`）。
3. 因为请求从公网源 `open.weixin.qq.com` 指向 loopback，Chrome 142+ 触发 **LNA 权限弹窗**，
   中文文案大意是「查找并连接到本地网络上的任何设备或本地设备上的服务」——这就是用户口中的
   「寻找附近设备」。
4. 用户点「允许」且本机微信客户端满足「Windows 3.9.11+ / Mac 4.0.0+、已登录、未锁定」，登录框
   直接显示当前微信账号头像与「快速登录」，不需要扫码。
5. 用户点击确认后，【社区】观测是本地客户端调 `/api/authorize`（`apiname=qrconnectfastauthorize`），
   由客户端替用户完成「扫码 + 确认」，随后仍走标准 OAuth2.0 回调：`redirect_uri?code=...&state=...`。
6. 后端用 `code` 换 `access_token` / `openid` / `unionid`，建会话。没有客户端、版本过低、客户端锁定、
   用户拒绝 LNA、代理/VPN 干扰时，自动回落到二维码扫码。

**一句话**：不是「网页发现了附近的蓝牙设备」，而是「微信官方登录框在浏览器许可下，访问本机微信
客户端的一个 loopback 端口，确认你已登录」。官方支持「快速登录」，但不支持你自行去探测这个端口。

### 0.2 推荐方案

| 优先级 | 方案                                                            | 说明                                                                                                                                           |
| ------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| P0     | 官方「网站应用微信登录」：`qrconnect` + `wxLogin.js` + 快速登录 | Web/PC 端唯一官方路线。快速登录是默认增强，二维码是同一产品的兜底；二者不可拆开单独接                                                          |
| P0     | 后端 OAuth 回调 + state 一次性校验 + SSE 投递 token             | 复用仓库现有 GitHub/Gitee OAuth 的 state / SSE / RT cookie 机制，不新造会话体系                                                                |
| P1     | 账号绑定：`sys_user_wechat`（`app_id + openid + unionid`）      | 管理端登录是「已存在用户的附加登录方式」，不做微信自动建号；未绑定 unionid 一律拒绝并引导绑定                                                  |
| P2     | 小程序扫码登录（自建，roadmap）                                 | `getUnlimitedQRCode(scene=ticket)` + 小程序确认页 + Web 轮询/SSE；等小程序可发布/可扫码后做，属于官方 API 的自建组合，不是官方「Web 登录」产品 |
| P2     | 桌面端 loopback 回调                                            | 系统浏览器完成授权 + 一次性 ticket + 自定义协议/轮询换 token；不要依赖公网回调给 loopback 种 cookie                                            |

**明确不建议**：

- 自研 Web Bluetooth / WebUSB / NFC 去「找微信」：微信没有暴露任何 BLE/USB 服务，找不到；
- 自研本地端口扫描、hook 微信进程、读内存、模拟协议：非官方、违反微信软件许可与运营规范、版本一升级
  就失效，且有凭据泄露与封号风险；
- 把「快速登录」当成独立 API：没有这样的 API，只有官方登录组件；你只能通过 `fast_login: 0` 关掉它，
  不能主动触发或指定账号。

### 0.3 明天必须去微信后台配置的清单（TL;DR）

1. **确认开放平台账号主体与认证状态**：网站应用实际要求企业/组织主体；官方客服口径「自 2026-09-14
   起不再支持个人主体创建新应用」，个人网站应用此前也不支持。未认证先做开发者资质认证（官方收费页
   口径 300 元人民币 / 99 美元，是否年审以后台为准）。
2. **创建网站应用**：名称 2–40 字节、不能含符号；上传图标；填官网；提交《微信开放平台网站信息登记表》
   （需与 ICP 备案主体一致，不一致要备案授权书）；填**授权回调域**；提交审核（常见 1–7 个工作日，
   官方未承诺时长）。
3. **审核通过后申请「微信登录」权限**并等待通过；只有通过后 `qrconnect` 才能用。
4. **授权回调域**填生产 API 域名（纯域名，不带 `https://`、不带路径、不带端口）；每个网站应用最多 1 个，
   每月最多改 5 次；必须与代码里的 `redirect_uri` 域名完全一致。
5. **准备 HTTPS + ICP 备案**：官网要展示服务详情、用户协议、版权、备案号、联系方式；回调域名必须
   HTTPS 可访问。授权回调域本身在官方文档未单独写「必须备案」，但网站应用审核材料要求 ICP 备案信息，
   实际以审核为准。
6. **拿 AppID / AppSecret**，只写服务端环境变量（`apps/server/env-encrypted/` 密文 + `env-local/`），
   绝不进前端 bundle、日志、截图、命令行历史。
7. **若要和小程序 unionid 打通**：把现有小程序 `wx9028775f9f42e6aa` 绑定到同一个微信开放平台账号；
   否则网站应用与小程序拿到的 unionid 不是同一个，跨端账号无法归并。
8. **小程序侧（roadmap 才需要）**：把后端 API 域名加入小程序「request 合法域名」；隐私保护指引声明
   头像/昵称用途；发布体验版/正式版；`getUnlimitedQRCode` 需要 `access_token`，若小程序后台开了
   IP 白名单，把服务器出口 IP 加进去。

## 1. 官方能力拆解

### 1.1 网站应用微信登录：Web/PC 唯一的官方产品

【官方】[网站应用微信登录开发指南](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)
（页面标注最后编辑 2026-06-25）与
[网站应用授权登录](https://developers.weixin.qq.com/doc/oplatform/developers/dev/auth/web.html)
（2026-05-27）给出的事实：

- 基于 **OAuth 2.0 授权码模式**；前置条件是「注册开发者账号 + 已审核通过的网站应用 + AppID/AppSecret +
  申请微信登录且通过审核」。
- PC 端授权入口：

  ```text
  https://open.weixin.qq.com/connect/qrconnect
    ?appid=APPID
    &redirect_uri=REDIRECT_URI
    &response_type=code
    &scope=snsapi_login
    &state=STATE
    #wechat_redirect
  ```

  `scope` 对网站应用目前只填 `snsapi_login`；`redirect_uri` 必须 URL 编码，域名必须与审核时填的
  授权域名一致，否则报「该链接无法访问」。

- 回调：用户允许后跳 `redirect_uri?code=CODE&state=STATE`；拒绝授权不会重定向。
- `code` 有效期 **10 分钟**，**一个 code 只能成功换一次** `access_token`。
- 换 token：

  ```text
  GET https://api.weixin.qq.com/sns/oauth2/access_token
    ?appid=APPID&secret=SECRET&code=CODE&grant_type=authorization_code
  ```

  返回 `access_token`（7200 秒）、`refresh_token`（30 天，不能续期）、`openid`、`scope`、`unionid?`。

- 刷新：`GET https://api.weixin.qq.com/sns/oauth2/refresh_token?appid=APPID&grant_type=refresh_token&refresh_token=REFRESH_TOKEN`；
  有效期内刷新只延期、不换 token；过期刷新拿新 token。
- 用户信息：`GET https://api.weixin.qq.com/sns/userinfo?access_token=ACCESS_TOKEN&openid=OPENID&lang=zh_CN`，
  需 `snsapi_userinfo` 作用域；返回 `nickname` / `headimgurl` / `unionid` 等。**自 2021-10-20 起不再返回
  性别与地区**。
- UnionID：同一个微信开放平台账号下的移动应用、网站应用、公众号，同一用户 unionid 唯一；跨应用
  识别用户要靠它，不能靠 openid。

**关键工程结论**：网站应用扫码登录**没有对第三方开放的「ticket / 扫码状态查询」接口**。二维码由
`open.weixin.qq.com` 页面自己渲染、自己轮询、自己刷新；接入方唯一能拿到的信号是**回调里的 code**。
所以「轮询/SSE」在官方路线里只用于「把后端换到的 token 投递给发起登录的 SPA」，不是用来轮询微信的
扫码状态——不要抓页面、不要模拟轮询微信接口。

### 1.2 微信快速登录：官方支持，但有客户端与浏览器门槛

【官方】原文（快速登录见登录指南；Chrome LNA 见网站应用授权登录页）：

> 「为了简化用户登录流程，在微信 3.9.11 for Windows 及以上版本与微信 4.0.0 for Mac 及以上版本，
> 用户可使用网站应用快速登录功能。」

> 「当网站应用发起微信登录请求时，如果用户此时在 Windows / Mac 设备已经登录了符合要求的微信客户端，
> 且处于非锁定状态，会优先提示用户使用当前微信客户端已登录的账号进行快速登录。」

> 「快速登录无需扫码，可直接在 Windows / Mac 设备上进行确认。用户仍可切换其他微信账号或二维码登录。」

> 「`fast_login`：启用或禁用快速登录功能，值为 0 时将禁用快速登录，如发现参数不生效可检查
> `redirect_uri` 是否已经正确 encode。」

> 「注意：Chrome 在 142 及以上版本增加了本地网络访问权限的提示。在该环境下如使用嵌入页面的授权框，
> 浏览器将弹窗提醒用户授权。」

> 「如授权框非使用下述的 `wxLogin.js` 引入而是自行嵌入 iframe，则需要明确地在 iframe 增加
> `allow="local-network-access"` 属性。」

**默认行为**：`fast_login` 不传即默认开启；只有显式传 `0` 才禁用。快速登录是否出现还取决于客户端
版本、登录状态、锁定状态、浏览器是否允许 LNA、代理/VPN 是否绕过 `localhost.weixin.qq.com`。它是
「优先提示」，不是「必然出现」。

**官方允许你做的**：

- 用整页 `qrconnect`，或用 `wxLogin.js` 内嵌登录框；
- 用 `fast_login: 0` 禁用快速登录（合规要求强制扫码时）；
- 在自有 iframe 上加 `allow="local-network-access"`（Chrome 142–144）或更细的
  `local-network` / `loopback-network`（Chrome 145+ 拆分后）；
- 用 `navigator.permissions.query({ name: 'local-network-access' })` 探测权限状态（官方 PC OpenSDK
  文档给出的写法；Chrome 145+ 可能改名为 `local-network` / `loopback-network`，需兼容）。

**官方不允许/不提供**：

- 没有「检测本机微信」的公开 JS API；
- 没有「指定账号快速登录」的参数；
- 没有本地端口、协议、鉴权细节的文档；这些是【社区】逆向，随时可能变；
- 不能绕过浏览器权限：用户拒绝 LNA 后，页面脚本无法自行恢复，只能引导用户去站点设置改权限。

**内嵌登录框的 `WxLogin` 参数**（【官方】参数表，取与本方案相关的）：

| 参数            | 必填 | 说明                                                                   |
| --------------- | ---- | ---------------------------------------------------------------------- |
| `self_redirect` | 否   | `true`：手机确认后在 iframe 内跳 `redirect_uri`；`false`：在顶层窗口跳 |
| `id`            | 是   | 显示二维码的容器 id                                                    |
| `appid`         | 是   | 网站应用 AppID                                                         |
| `scope`         | 是   | 固定 `snsapi_login`                                                    |
| `redirect_uri`  | 是   | 回调地址，必须 URL 编码                                                |
| `state`         | 否   | 防 CSRF，原样回传                                                      |
| `style`         | 否   | `black` / `white`                                                      |
| `stylelite`     | 否   | `1` 切新 UI；扫码区建议至少 220×220                                    |
| `fast_login`    | 否   | `0` 禁用快速登录；不传默认开启                                         |
| `color_scheme`  | 否   | `light` / `dark` / `auto`                                              |
| `onReady`       | 否   | iframe 加载成功回调                                                    |
| `onQRcodeReady` | 否   | 二维码加载完成回调                                                     |

脚本地址（官方文档写 `http://res.wx.qq.com/...`，并注明支持 https；生产用 https）：

```text
https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js
```

### 1.3 「附近设备」到底是什么：LNA，不是 Web Bluetooth

【官方】Chrome 的 Local Network Access（LNA）从 Chrome 142 起默认强制执行（Edge 143+ 行为类似【社区】）：

- 当**公网源**页面请求**更私有地址空间**（loopback `127.0.0.1` / `::1` / `localhost`，或局域网
  `192.168.x.x` / `10.x.x.x` / `172.16–31.x.x` / `.local`）时，浏览器弹权限提示；
- 中文提示大意：「查找并连接到本地网络上的任何设备或本地设备上的服务」——这正是用户说的
  「寻找附近设备」；
- 权限名：Chrome 142–144 为 `local-network-access`；Chrome 145+ 拆成 `local-network` 与
  `loopback-network`（旧名保留为别名）；
- iframe 里的请求需要顶层文档通过 `allow` 属性委派；跨源 iframe 默认不允许；
- 只在安全上下文（HTTPS，或 localhost 开发源）可用；
- 用户拒绝后 `fetch` 以网络错误失败，脚本无法自行挽回。

**与 Web Bluetooth 的区别**：

| 维度         | 微信快速登录用的 LNA                        | Web Bluetooth                       |
| ------------ | ------------------------------------------- | ----------------------------------- |
| 目标         | 本机 loopback HTTP 服务                     | BLE 外设（GATT）                    |
| 前端 API     | 无（官方 iframe 内部 `fetch`）              | `navigator.bluetooth.requestDevice` |
| 权限名       | `local-network-access` / `loopback-network` | `bluetooth`                         |
| 用户看到的   | 「查找并连接到本地网络上的任何设备」        | 「查找附近的蓝牙设备」              |
| 微信是否使用 | 是                                          | 否                                  |

用户记忆里的「寻找附近设备」很可能混用了两种弹窗文案；但微信登录这条链路**确定是 LNA**，因为
`localhost.weixin.qq.com` 是域名、走 HTTPS、不需要蓝牙配对。**结论：不要按 Web Bluetooth 去设计**，
浏览器兼容性、企业策略、Electron 权限模型都完全不同。

**兼容性矩阵**（官方只承诺 Chrome 142+ 的提示行为，其余为推断/【社区】，均待真机验证）：

| 环境               | 快速登录预期                                             | 备注                                                                                    |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Chrome 142–144     | 可用；首次弹 LNA，允许后生效                             | 官方文档口径                                                                            |
| Chrome 145+        | 可用；权限拆成 `local-network` / `loopback-network`      | 需要同时兼容旧名；iframe `allow` 可能要写多个 token                                     |
| Edge 143+          | 预期同 Chromium 行为                                     | 【社区】报告与 Chrome 类似                                                              |
| Firefox            | 无 LNA；但本地请求可能受代理/HTTPS 证书/隐私策略影响     | 【社区】有 `network.lna.skip-domains` 之类绕过讨论，非官方承诺                          |
| Safari             | 无 LNA；本地 HTTPS 请求是否放行取决于版本与证书链        | 待真机验证                                                                              |
| Electron（桌面壳） | 取决于内置 Chromium 版本与 `setPermissionRequestHandler` | 当前 `apps/desktop/src/main/security.ts` 只放行 `notifications`，LNA 是否走该回调待验证 |

### 1.4 小程序扫码登录：官方 API 的自建组合，不是官方「Web 登录」产品

微信没有「用小程序扫网页二维码直接登录」的官方产品；能做的是把官方小程序码能力组合成自建流程：

- 【官方】[获取不限制的小程序码](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_getunlimitedqrcode.html)
  （`getUnlimitedQRCode` / `wxacode.getUnlimited`）：
  - `POST https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=ACCESS_TOKEN`
  - `scene` 必填，**最多 32 个可见字符**，只支持数字、大小写英文与
    `!#$&'()*+,/:;=?@-._~`；不支持 `%`，中文不能直接 urlencode；
  - `page` 不要以 `/` 开头、不能带参数（参数放 `scene`）；
  - `check_path` 默认 `true`，要求 page 在已发布版本存在；`false` 可不校验，但有 page 数量上限；
  - `env_version`：`release` / `trial` / `develop`，默认 `release`；
  - 生成的码**永久有效、数量不限**；调用频率 5000 次/分钟；成功直接返回图片二进制；
  - 错误码 `40129`（invalid scene）、`40169`（scene 长度/JSON 问题）、`41030`（invalid page）。
- 【官方】[获取小程序二维码](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_createqrcode.html)
  （`createQRCode` / `wxacode.createQRCode`）：
  - `POST https://api.weixin.qq.com/cgi-bin/wxaapp/createwxaqrcode?access_token=ACCESS_TOKEN`
  - `path` 最长 128 字符；与 `getwxacode` 合计数量上限 10 万个；永久有效；
  - 只适合码数量少的场景；大量登录码用 `getUnlimitedQRCode`。
- 【官方】[小程序登录](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html)
  与 [code2Session](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html)：
  - `wx.login()` 拿临时 `code`（5 分钟、一次性）；
  - `GET https://api.weixin.qq.com/sns/jscode2session?appid=APPID&secret=SECRET&js_code=JS_CODE&grant_type=authorization_code`；
  - 返回 `openid` / `session_key` / `unionid?`；`session_key` 不得下发客户端、不得落库/日志。

**自建扫码登录的关键点**：小程序码本身永久有效，真正控制登录有效期的是你放在 `scene` 里的
**一次性 ticket** 的 Redis TTL；二维码内容只放 ticket，绝不放 token/用户信息。

### 1.5 公众号网页授权：移动端微信内 H5，不是 PC Web

【官方】[微信网页授权](https://developers.weixin.qq.com/doc/service/guide/h5/auth) 的事实：

- 只有**认证服务号**（及部分政府/媒体类认证号）有网页授权权限；
- 在微信公众平台配置「网页授权域名」，只能填域名，不能带协议；
- 授权入口 `https://open.weixin.qq.com/connect/oauth2/authorize?...`，`scope` 为 `snsapi_base`
  （静默，只拿 openid）或 `snsapi_userinfo`（弹授权页，拿昵称头像）；
- 必须在**微信内置浏览器**里打开；普通 PC 浏览器不适用；
- `redirect_uri` 域名与后台配置不一致报 `10003`；
- 2022-07-12 起，不规范发起的 `snsapi_userinfo` 网页授权默认走「网页快照页模式」。

**结论**：公众号网页授权不能替代 PC Web 的网站应用扫码登录；它只适合「微信内 H5」这一条支线，
本仓当前没有这条产品需求，不纳入 P0。

### 1.6 非官方路线：明确排除

| 路线                                       | 为什么不能作为生产方案                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 本地 hook / 注入微信进程（WeChatFerry 等） | 违反微信软件许可与运营规范；版本升级即失效；可被风控/封号；把用户凭据暴露给本地第三方进程，安全与合规双重不可接受       |
| 自研端口扫描 + 模拟 `/api/authorize`       | 依赖未公开协议；微信可随时改端口/鉴权；等于把登录建立在「逆向契约」上；且可能被判定为异常客户端                         |
| 浏览器插件/用户脚本强制放行 LNA            | 只能解决单个用户的环境，不是产品能力；企业策略/浏览器升级会破坏；不能要求所有管理员安装                                 |
| 第三方「免扫码」SaaS                       | 若其底层是官方 `wxLogin.js`，它只是包装，直接接官方即可；若其底层是本地 hook/逆向，风险同上，且多一层数据托管与合规责任 |

## 2. 时序图

### 2.1 Web：官方扫码 + 快速登录 + SSE 投递

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户浏览器
  participant A as Admin SPA
  participant B as 后端
  participant W as open.weixin.qq.com
  participant C as 本机微信客户端

  U->>A: 点击「微信登录」
  A->>B: GET /auth/wechat/web/url（device cookie + x-client-type）
  B->>B: 签发 state（HMAC + Redis nonce，10 分钟，绑定 deviceId/clientType）
  B-->>A: 授权 URL（appid/redirect_uri/scope/state）
  A->>W: window.open(qrconnect) 或 wxLogin.js iframe
  W->>C: LNA 探测 localhost.weixin.qq.com:<port>（社区观测）
  C-->>W: 已登录且未锁定 → 显示快速登录
  W-->>U: Chrome 142+ LNA 权限弹窗
  U->>W: 允许
  U->>W: 点击当前账号确认
  W->>C: 请求本机确认（社区观测 /api/authorize）
  C-->>W: 确认
  W-->>B: 302 redirect_uri?code=CODE&state=STATE
  B->>B: 验 state（签名/一次性/设备/端）
  B->>W: 服务端换 access_token（AppSecret 不出服务端）
  W-->>B: openid/unionid/access_token
  B->>B: unionid → 绑定用户；generateAuthTokens
  B-->>A: SSE token:wechat（AT + sessionKey）
  A->>A: ExecuteCoreFnAfterAuth
```

**说明**：

- 官方扫码没有「扫码状态查询」接口；上图的状态变化发生在 `open.weixin.qq.com` 页面内部。
- SSE 通道只负责把后端换到的 token 投递给发起登录的页面，避免 token 出现在 URL。
- `self_redirect: true` 时回调在 iframe 内加载，SPA 不消失；`false` 时顶层窗口跳走，SPA 会丢，
  所以 Web 端建议用「弹窗 + SSE」或「iframe + self_redirect=true」，不要整页跳转后还想留在 SPA。

### 2.2 小程序扫码登录（roadmap，自建）

```mermaid
sequenceDiagram
  autonumber
  participant W as Web 页面
  participant B as 后端
  participant X as 微信接口
  participant M as 小程序

  W->>B: POST /auth/wechat/web/miniapp/qr（device cookie）
  B->>B: ticket = 32 位随机串；Redis TTL 300s；绑定 deviceId/clientType
  B->>X: getUnlimitedQRCode(scene=ticket, page=pages/login/confirm, env_version)
  X-->>B: PNG 二进制
  B-->>W: 二维码图片（data URL 或对象存储 URL）
  M->>X: 扫码打开 page?scene=ticket
  M->>B: POST /auth/wechat/web/miniapp/scan（wx.login code + ticket）
  B->>X: code2Session
  X-->>B: openid/unionid
  B-->>M: 待确认（掩码账号 + 浏览器/设备信息）
  M->>B: POST /auth/wechat/web/miniapp/confirm（ticket）
  B->>B: ticket 状态 → confirmed(userId)
  W->>B: GET /auth/wechat/web/miniapp/qr/{ticket}（轮询）或 SSE
  B-->>W: confirmed
  W->>B: POST /auth/wechat/web/miniapp/qr/{ticket}/exchange
  B->>B: GETDEL ticket；generateAuthTokens
  B-->>W: AT + sessionKey（RT 走 HttpOnly cookie）
```

### 2.3 桌面端 loopback 回调（建议形态）

```mermaid
sequenceDiagram
  autonumber
  participant D as Desktop（loopback SPA）
  participant B as 后端（公网域名）
  participant R as 系统浏览器

  D->>B: GET /auth/wechat/web/url（admin-desktop + device cookie）
  B-->>D: 授权 URL + state
  D->>R: shell.openExternal(授权 URL)
  R->>B: redirect_uri?code=CODE&state=STATE（公网回调）
  B->>B: 验 state；换 token；生成一次性 desktop ticket（Redis，60s）
  B-->>R: 302 walnut://auth/callback?ticket=...
  R->>D: 自定义协议唤起桌面端
  D->>B: POST /auth/wechat/desktop/exchange（ticket + device cookie，走 loopback 反代）
  B-->>D: AT/sessionKey + Set-Cookie RT_JTI（loopback 反代去掉 Domain）
```

**为什么不让回调直接种 loopback cookie**：微信要求 `redirect_uri` 的域名与授权回调域一致，`127.0.0.1`
不是可登记的域名；公网回调的 `Set-Cookie` 落在系统浏览器/公网域，不会落到桌面壳的 loopback origin。
现有 `apps/desktop/src/main/security.ts` 又把 `window.open` 的外链交给系统浏览器，因此必须用
「一次性 ticket + 自定义协议/轮询」把登录结果交回桌面端。

## 3. 凭证与配置清单

### 3.1 三套 AppID 的分工（不要混用）

| 维度         | 网站应用                        | 小程序                             | 公众号             |
| ------------ | ------------------------------- | ---------------------------------- | ------------------ |
| 用途         | PC Web 扫码 + 快速登录          | 小程序内登录；自建扫码登录的确认端 | 微信内 H5 网页授权 |
| 本仓现状     | **没有**                        | 已有 `wx9028775f9f42e6aa`          | 没有               |
| AppID/Secret | 需要新建                        | 已有                               | 需要认证服务号     |
| 主体         | 企业/组织；个人不支持           | 已有                               | 认证服务号         |
| 认证         | 开发者资质认证（实际必需）      | 微信认证（手机号组件等需要）       | 微信认证           |
| 回调/域名    | 授权回调域 1 个                 | request 合法域名                   | 网页授权域名       |
| 审核         | 网站应用审核 + 微信登录权限审核 | 已发布/体验版                      | 已认证             |
| 能否 PC 扫码 | 能                              | 不能直接；需自建小程序码流程       | 不能；仅微信内     |

### 3.2 网站应用必备配置（官方口径）

【官方】[网站应用产品页](https://developers.weixin.qq.com/doc/oplatform/developers/product/webapp/)：

- **授权回调域名**：每个网站应用最多 **1 个**；每月最多修改 **5 次**；只支持英文大小写字母、数字、
  `-`；**不要加 `http://` 等协议头**；网站应用审核通过后才可编辑；支持「仅域名 / 仅地址 / 兼容」
  三种校验模式。
- **业务域名**（仅 PC OpenSDK 拉起/分享 PC 小程序用，微信登录不需要）：最多 3 个；每月 5 次；
  仅 HTTPS；需 ICP 备案；新备案域名需 24 小时后才可配置。
- **管理员**：1 个微信用户最多绑定 10 个网站应用管理员；一个网站应用只支持一个管理员（可多个开发者）。

【官方】[网站应用审核规范](https://developers.weixin.qq.com/doc/oplatform/Website_App/operation.html)：

- 官网须展示服务功能详情、用户协议、版权所有者、网站备案信息、联系方式；不能是登录页、纯图片/
  文档或只有几行字；不支持手机端小程序、公众号、H5 页面作为官网。
- 《微信开放平台网站信息登记表》的备案主体须与主办单位一致，备案号格式如
  `粤ICP备XXX号/粤ICP备XXX号-1`；公章须与主办单位/认证主体一致。
- 应用名称 2–40 字节、不能含平台/测试/营销字样与微信/腾讯等商标、不能含特殊字符；图标不能含
  腾讯/微信官方标识。
- 游戏、企业内部应用等有额外材料要求。

【官方】腾讯客服[网站应用创建流程](https://kf.qq.com/faq/170824QzAb2m170824e6Bfm2.html)：

- 入口：微信开放平台 → 管理中心 → 网站应用 → 创建；
- 「自 2026 年 9 月 14 日起，不再支持个人主体类型的账号创建新的应用」；
- 如网站 ICP 备案主办单位与开放平台账号主体不一致，需提供《网站应用备案授权书》。

**审核时长**：官方页面没有承诺；PC 小程序插件审核写「预计 1–7 个工作日」。网站应用常见口径也是
1–7 个工作日【社区/客服口径】，以实际后台为准。

**开发者资质认证**：官方登录文档只写「已审核通过的网站应用 + 申请微信登录通过审核」；PC OpenSDK
文档明确要求「网站应用所属的开放平台账号已完成开发者资质认证」。实际创建/审核网站应用时，账号认证
与主体一致性是硬门槛。费用官方收费页口径为 **300 元人民币（中国大陆）/ 99 美元**；「是否每年年审」
社区口径不一，**以开放平台后台缴费页为准**。

**IP 白名单**：网站应用 OAuth 的官方文档**没有**要求服务器 IP 白名单（与公众号 `access_token` 的
IP 白名单不是一回事）。小程序侧若后台开启了 IP 白名单，调用 `stable_token` / `code2Session` 的
服务器出口 IP 必须加入；否则会失败。

### 3.3 小程序侧配置（roadmap 才需要）

- 把后端 API 域名加入小程序后台「开发管理 → 开发设置 → 服务器域名 → request 合法域名」，
  必须是 HTTPS，且不能带端口/路径。
- `apps/miniapp/project.config.json` 当前 `setting.urlCheck=false` 只用于开发期直连本机后端；
  真机/体验版/线上必须改回 `true`。
- 隐私保护指引声明「头像、昵称」等用途；用户拒绝授权时要有分支。
- `getUnlimitedQRCode` 需要 `access_token`；建议用 `stable_token` 普通模式并缓存，失败不要
  force refresh 循环。
- `check_path` 与 `env_version` 要按环境显式传：CI/预发用 `trial`，生产用 `release`；开发期
  页面未发布时用 `check_path: false`，但不要长期滥用。
- 若要手机号快速验证：非个人主体 + 微信认证；自 2023-08-28 起每次成功调用 0.03 元，1000 次
  体验额度；`code` 5 分钟一次性，与 `wx.login` 的 code 不能混用。

### 3.4 环境变量与开关（建议命名）

在 `apps/server/libs/config/src/validation.ts` 与
`apps/server/libs/config/src/modules/auth.config.ts` 增加：

```text
WECHAT_WEB_APPID=
WECHAT_WEB_SECRET=
WECHAT_WEB_CALLBACK=
WECHAT_WEB_FAST_LOGIN=1
WECHAT_MINIAPP_APPID=
WECHAT_MINIAPP_SECRET=
```

- `WECHAT_WEB_SECRET` 只允许出现在 `env-local/`、`env-encrypted/` 密文、CI Secret、运行环境变量；
  不进仓库明文、日志、截图、命令行历史。
- `WECHAT_WEB_FAST_LOGIN` 只是默认值；前端 `WxLogin` 仍可按合规要求传 `fast_login: 0`。
- 现有 `auth.wechat` 命名空间是**小程序**通道（`WECHAT_MINIAPP_*`）；Web 网站应用建议在
  `auth.wechat` 下扩一个 `web` 子对象，或另起 `auth.wechatWeb`，不要和小程序的 `appId/secret`
  混用。现有 `WECHAT_MINIAPP_APPID` / `WECHAT_MINIAPP_SECRET` 已在
  `apps/server/env-local/.env.development` 出现，但不在 `env-encrypted/` 密文里；上线前要补进密文并
  确认 Secret 有效性。

## 4. 安全与合规

### 4.1 state / code / ticket：三条一次性凭据

| 凭据             | 有效期（官方/设计） | 一次性 | 绑定                                                                  | 失败处理                                   |
| ---------------- | ------------------- | ------ | --------------------------------------------------------------------- | ------------------------------------------ |
| OAuth `state`    | 10 分钟（仓库现状） | 是     | HMAC 签名 + Redis nonce + `deviceId` + `clientType`                   | 40000；不进入外部换码                      |
| OAuth `code`     | 10 分钟（官方）     | 是     | 与 `appid` / `redirect_uri` 对应                                      | 40029 / 40030；重新发起                    |
| 小程序 QR ticket | 2–5 分钟（自建）    | 是     | Redis `GETDEL`；绑定 Web `deviceId` + `clientType`；确认端绑定 openid | 过期/已用/设备不符一律拒绝；重新生成二维码 |

**state 的现有实现可直接复用**：`apps/server/libs/auth/src/modules/oauth/shared/oauth-state.service.ts`
已经做了「HMAC-SHA256 签名 + Redis nonce 10 分钟 + 绑定 deviceId + 绑定 clientType + DEL 一次性消费」。
微信模块不要另写一套 state；把 `issueState(lang, deviceId, clientType)` / `consumeState(state, deviceId, clientType)`
接进新 controller 即可。

**code 的交换必须在服务端**：`AppSecret` 不出服务端；不要把 code 换 token 的请求放前端，也不要把
`access_token` 回传前端后再由前端调 `sns/userinfo`。

### 4.2 redirect_uri 与域名白名单

- `redirect_uri` 必须是**服务端配置的常量**，不能从请求参数里取；否则就是开放重定向。
- 域名必须与开放平台「授权回调域」完全一致；子域名要单独配置（`a.example.com` 与 `b.example.com`
  不是同一个）。
- URL 编码要做；如果 `redirect_uri` 自身还带 query，注意双重编码（官方 FAQ 提到 `fast_login`
  不生效时先检查 `redirect_uri` 是否正确 encode）。
- 生产必须 HTTPS；本地开发用 `http://localhost:3100` 属于安全上下文例外，但回调仍要落到已登记域名。
- 不要在 `redirect_uri` 里放 token、sessionKey、用户信息；只放 `code` / `state`。

### 4.3 token 不落 URL、日志脱敏

- AT / sessionKey 通过 SSE 投递（仓库现有 GitHub/Gitee 模式），不拼进 URL、不写 `location.hash`。
- RT 只走 HttpOnly `RT_JTI` cookie；浏览器端 `shouldExposeRefreshTokenInBody` 返回 false，
  响应体不出现 jti。
- 日志禁止出现：`AppSecret`、`code`、`access_token`、`refresh_token`、`session_key`、完整
  `openid` / `unionid`、完整手机号/邮箱。只打掩码或哈希前缀。
- 现有 `apps/server/libs/utils/src/mask.ts` 的 `maskEmail` 是同类做法；微信侧新增
  `maskOpenId` / `maskUnionId`（保留前 4 后 4）。
- 失败登录风控走 `SecurityRiskFailedLoginService.collect`（现有 GitHub 控制器同款），
  fire-and-forget 必须自带 `catch`，避免 Node 24 未处理拒绝打挂进程。

### 4.4 扫码确认与登录 CSRF

**官方网站应用扫码**：

- 二维码由微信页面渲染，用户扫码后手机会显示「登录 <应用名>」，这是微信侧的确认；
- 接入方要防的是「攻击者把自己的授权 code 塞给受害者」：state 绑定 deviceId + 一次性，
  回调不接受跨设备/跨端 state；这是现有 `OAuthStateService` 的强项；
- 若用户在已登录状态下再次微信登录，要显式提示「当前已登录 A，是否切换为 B」，不要静默换号；
- 绑定/解绑微信属于敏感操作，要求已登录 + 再认证（OPAQUE 口令 / OTP / MFA）。

**小程序扫码（自建）**：

- 二维码里的 ticket 必须绑定**发起登录的浏览器设备**（deviceId cookie），且只能由该设备兑换；
- 小程序确认页要显示「即将登录的站点 + 浏览器/系统 + IP 归属地（可选）+ 掩码账号」，用户点确认才生效；
- ticket 一次性、短 TTL；确认后不能再被第二个小程序扫；
- 防止「攻击者把自己的二维码发给受害者扫」：受害者在手机确认页看到的是攻击者的浏览器信息，
  应有足够辨识度；登录成功后 Web 端显示当前账号，异常时要求重新确认；
- 不要把 ticket 当登录凭据直接换 AT；兑换时必须同时校验 deviceId + ticket + 一次性状态。

### 4.5 风控、MFA、审计

- 失败回调/换码/确认都要计数与限流（IP + deviceId + openid/unionid 维度）；不要只依赖微信侧限流。
- 管理端 `admin-web` 的 `auth_client_policy` 目前 `requireCap=true`、`requireDevice=true`、
  `requireSign=true`；微信登录入口仍要过 Device/Sign，登录后照常走 CAP/MFA/Risk 链。
  注意：现有 GitHub/Gitee OAuth 回调是 `@WalnutAdminGuardJwtFree()` + `@WalnutAdminGuardSignFree()`，
  微信控制器应保持同样边界，不要自行放宽。
- 高风险/异地登录：复用 `SecurityRiskFailedLoginService` 与设备封禁；必要时要求 MFA step-up。
- 审计：`sys_log_auth.type` 的 CHECK 已包含 `qrcode`（`apps/server/apps/api/migrations/1792922206018-InitSchema.ts`）；
  并行落地的小程序微信批次（`apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts`）
  已把 `wechat` 加进 CHECK，并新增 `WalnutAdminConstDecoratorLogAuthType.WECHAT`。Web 网站应用登录
  直接用 `WECHAT` 类型即可，不需要再改 CHECK；不要复用 `qrcode` 把两种微信入口混在一起。
- 会话：微信登录与口令登录共用同一套 `auth_refresh_token` / `auth_session`；不要为微信另建会话表。
  `generateAuthTokens` 会把 `client_type` / `realm` 写进 RT 行与会话，`auth_client_policy` 的
  `onNewLogin` / `maxSessions` / `absoluteTtl` 照常生效。

### 4.6 合规

- 个人信息保护：获取昵称/头像前要有隐私政策与授权说明；只取必要字段（unionid/openid/昵称/头像），
  不请求手机号/地理位置；`session_key` 不落库。
- 微信运营规范：不得诱导分享、不得把微信登录用于未审核的业务场景；网站应用名称/图标/官网要与实际
  业务一致。
- ICP/备案：官网与回调域名要能公网访问、备案信息一致；跨境部署要评估数据出境。
- 账号安全：管理端不允许微信自动建号；未绑定 unionid 一律拒绝。绑定关系变更要审计、可解绑、
  可强制下线。

## 5. 与仓库映射

### 5.1 契约层（`packages/platform-any/contract`）

| 文件                                             | 现状                                                                                                                                        | 建议改动                                                                                                                                                                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/platform-any/contract/src/routes.ts`   | `AuthRoutes` 已有 GitHub/Gitee 的 URL/SSE/回调常量；并行批次已加小程序微信的 `WECHAT` / `WECHAT_LOGIN` / `WECHAT_BIND` / `WECHAT_UNBIND` 等 | **不要复用小程序那组 `/auth/wechat/*`**；新增 Web/PC 专用 `WECHAT_WEB_URL` / `WECHAT_WEB_CALLBACK` / `WECHAT_WEB_SSE` / `WECHAT_WEB_BIND` / `WECHAT_WEB_UNBIND`（或统一 `/auth/wechat/web/*` 前缀）；小程序扫码另加 `WECHAT_WEB_MINIAPP_QR_*` |
| `packages/platform-any/contract/src/sse.ts`      | `WalnutAdminSseEvents` 只有 `token:gitee` / `token:github`                                                                                  | 增加 `WECHAT: 'token:wechat'`；payload 复用 `IWalnutAdminSseOAuthPayload`                                                                                                                                                                     |
| `packages/platform-any/contract/src/client.ts`   | `ClientType` 已有 `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`；`admin-web` 是默认端                                            | **不新增 clientType**；微信登录复用 `admin-web`（桌面 `admin-desktop`）                                                                                                                                                                       |
| `packages/platform-any/contract/src/audit.ts`    | 并行批次已新增 `WalnutAdminConstDecoratorLogAuthType.WECHAT = 'wechat'`                                                                     | Web 登录直接用 `WECHAT`；`QR = 'qrcode'` 留给通用扫码/其他场景                                                                                                                                                                                |
| `packages/platform-any/contract/src/identity.ts` | 身份类型只有 `phoneNumber` / `emailAddress` / `idCard` / `password`                                                                         | 不建议加 `wechatUnionId`；微信是「绑定」不是「身份类型」，用 `sys_user_wechat`（见 5.6）                                                                                                                                                      |

### 5.2 服务端（`apps/server`）

服务端已经有一个小程序微信 API 客户端
`apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`（内含 `WechatHttpPort`，负责
code2Session / stable_token / getPhoneNumber，且刻意不记录 secret）。Web 网站应用**不要另起一套
HTTP 客户端**，建议在同一个 `wechat` 模块里扩：

```text
apps/server/libs/auth/src/modules/wechat/
  wechat-api.service.ts      # 已有：小程序 code2Session / stable_token / getPhoneNumber
  wechat-web.service.ts      # 新增：网站应用 code 换 token、sns/userinfo、错误映射
  wechat-web.module.ts       # 或并入现有 wechat 模块
apps/server/apps/api/src/modules/auth/modules/wechat/
  wechat-web.controller.ts   # /auth/wechat/web/url、/callback、/sse
  wechat-web.guard.ts        # 复用 OAuthStateService，校验 code/state/device/clientType
  __tests__/...
```

关键复用点：

- `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`：`WechatHttpPort.request` 可以直接
  复用；新增 `exchangeWebCode` / `getWebUserInfo` 时保持「secret 只在 params、日志只打 errcode 摘要」。
- `apps/server/libs/auth/src/modules/oauth/shared/oauth-state.service.ts`：state 签发/消费。
- `apps/server/libs/auth/src/modules/shared/shared.service.ts`：`generateAuthTokens(payload, deviceId, em, sessionKey?, clientContext?)`。
- `apps/server/libs/auth/src/modules/cookie/cookie.service.ts`：`setRTJtiCookie(req, jti)`。
- `apps/server/libs/sse/src/sse.service.ts`：`AppTechSseService.createClient/sendToClient`；频道键沿用
  「服务端签名 device cookie 推导」，不要用客户端指纹或 URL 段。
- `apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`：回调结果页、
  SSE、`@WalnutAdminDecoratorDataScopeSystemChannel()`、`@WalnutAdminGuardJwtFree()`、
  `@WalnutAdminDecoratorAuthLog(...)` 的完整样板。
- `apps/server/apps/api/src/modules/auth/modules/oauth/oauth-done.page.ts`：静态结果页；可复用或加
  微信文案。

**新增控制器要遵守的边界**：

- `GET /auth/wechat/web/url`：解析 `resolveClientContext(req)`，只允许 `ADMIN_WEB` / `ADMIN_DESKTOP`；
  非法端 40122；用 `OAuthStateService.issueState(req.language, deviceId, clientType)` 签发 state；
  返回拼好的 `qrconnect` URL 或 `{ appid, redirectUri, state }`（给 `wxLogin.js` 用）。
- `GET /auth/wechat/web/callback`：`@WalnutAdminGuardSignFree()` + `@WalnutAdminGuardJwtFree()`；
  先由 guard 校验 `code` 存在、state 一次性/设备/端匹配，再换 token；失败也要返回静态 HTML 结果页，
  真实错误走 SSE 投递（与 GitHub 一致）。
- `GET /auth/wechat/web/sse/:fp`：`@Sse`，频道键由签名 device cookie 推导；`fp` 只为 URL 兼容保留。
- 换 token 的 HTTP 客户端：优先复用 `WechatHttpPort`；超时、重试、错误码映射要写清楚；不要把微信
  `errcode` 原样透给前端（翻译成业务错误码）。
- 配置校验：`apps/server/libs/config/src/validation.ts` 增加 `WECHAT_WEB_*`；
  `apps/server/libs/config/src/modules/auth.config.ts` 在 `auth.wechat` 下扩 `web` 子对象（或
  `auth.wechatWeb`），不要把网站应用的 AppID/Secret 覆盖到小程序的 `appId/secret` 上。
- 功能开关：沿用 `app.auth.*` 设置模式（`apps/server/libs/app-domain/src/setting/setting.service.ts`
  的 `getAuthSettings`）。Web 入口直接用现有 `app.auth.qrcode` 布尔，或在 `app.auth.wechat` 里加
  `webEnable`；默认关闭，未配置时不暴露入口。

### 5.3 管理端（`apps/admin`）

- `apps/admin/src/views/auth/src/common/QR.vue` 目前是**占位桩**：`getUrl()` 返回
  `https://www.baidu.com/?t=...`，二维码指向百度，不能上线。微信登录落地时把它替换为：
  - `getQrcodeEnabled` 为 false：不显示 tab/按钮；
  - 为 true：渲染官方 `wxLogin.js` 容器，或点击后 `window.open` 官方 `qrconnect`；
  - 二维码过期/加载失败：显示刷新按钮与降级提示。
- `apps/admin/src/views/auth/src/index.vue` 已有 `QR` tab，受 `getQrcodeEnabled` 控制；
  可以把 tab 文案改成「微信扫码」，或新增独立的「微信登录」按钮。**Web 入口复用现有
  `app.auth.qrcode` 布尔最省事**，不需要新增公开设置字段。
- `apps/admin/src/views/auth/src/shared/other.vue` 已有 `wechat` 分支，但只是
  `useAppMessage().warning(t('app.base.wip'))`；把这里接到新 API 即可。
- `apps/admin/src/api/auth/third.ts` 增加 `getWeChatURIAPI`；`AuthRoutes.WECHAT_WEB_URL` 用
  `satisfies ApiPath` 保持类型。
- **开关不要串台**：`app.auth.wechat` 键已由并行的小程序批次落地，其中 `authEnable` 是**小程序**
  通道。Web 端不要直接拿它当开关；建议服务端再加一个 `webEnable`（默认 0，扩展
  `apps/server/libs/const/src/app/setting.ts` 的 `IWalnutAdminConstAppSettingAuthWechatKeys`），
  或者直接以 `app.auth.qrcode` 作为 Web 总开关。两者选一个作为真源，不要同时维护两个含义重叠的开关。
- i18n：`apps/admin/src/locales` 增加「微信登录 / 请用微信扫码 / 已扫描，请在手机确认 / 二维码已过期」
  等文案；不要硬编码中文。
- CSP（如果部署层有）：`frame-src https://open.weixin.qq.com`；`script-src https://res.wx.qq.com`；
  `connect-src` 放开 SSE；`img-src` 放开微信头像域名。具体以部署 nginx/头盔配置为准。

### 5.4 桌面端（`apps/desktop`）

现状（按代码推断，需真机验证）：

- `apps/desktop/src/main/security.ts` 的 `will-navigate` 只允许 loopback origin，其他一律
  `preventDefault`；`setWindowOpenHandler` 默认拒绝新窗口，https 外链交给 `shell.openExternal`。
  所以 `window.open(qrconnect)` 会在**系统浏览器**打开，不在壳内。
- `apps/desktop/src/main/loopback.ts` 把 `/api` 反代到后端，`Set-Cookie` 会去掉 `Domain`，
  并注入 `x-walnut-loopback-origin` 信任信号。loopback 页面的 device cookie 与公网回调页面的
  cookie 不是同一份。
- 因此「公网回调直接给桌面壳种 `RT_JTI`」不可行；现有 GitHub/Gitee OAuth 在桌面端也可能有同样的
  RT 落点问题，建议一并验证/修复。

建议：

1. Web 端用「弹窗/iframe + SSE」，不要整页跳走。
2. 桌面端用「系统浏览器授权 + 公网回调 + 一次性 desktop ticket + 自定义协议
   `walnut://auth/callback?ticket=...`」；桌面壳注册协议处理，收到 ticket 后走 loopback
   `/auth/wechat/desktop/exchange` 换 token，后端在 loopback 响应上种 `RT_JTI`。
3. 若不想注册自定义协议，可让桌面端在打开浏览器前订阅 SSE（频道键 = state 里的 deviceId），
   回调成功后由后端把 AT/sessionKey 投递到 SSE；RT 仍需单独解决（ticket 换 RT 更稳）。
4. Electron 的 LNA：当前 `setPermissionRequestHandler` 只放行 `notifications`；若内置 Chromium
   把 LNA 走权限回调，需要为 `open.weixin.qq.com` 放行 `local-network-access`（或
   `local-network` / `loopback-network`）。这一点必须用目标 Electron 版本真机验证，不能假设。

### 5.5 clientType 决策：复用 `admin-web`，不要新增

`clientType` 的语义是**客户端形态**（浏览器 / 桌面壳 / 小程序 / 原生 App），不是登录方式。
`packages/platform-any/contract/src/client.ts` 已经把 `admin-web` 设为默认端，`admin-desktop`
共享 `admin` realm；`apps/server/libs/auth/src/modules/client/client-context.ts` 的
`resolveClientContext` 会从 header / body / query 解析并校验，非法值 40099。

**建议**：

- Web 微信登录：`clientType = admin-web`（默认，不声明也是它）。
- 桌面微信登录：`clientType = admin-desktop`（loopback 反代会补 `x-client-type`）。
- **不要**新增 `wechat` / `wechat-web` clientType：那会要求新增 realm 映射、`auth_client_policy`
  种子行、AT/RT 校验分支、会话唯一索引维度，还会把同一浏览器的微信登录与口令登录拆成两个会话，
  收益为零。若要区分登录方式，用 `sys_log_auth.type` 或审计字段，不要动 clientType。

### 5.6 绑定表与身份模型

现有 `sys_user_identity` 的 `type` CHECK 只有 `phoneNumber` / `emailAddress` / `idCard` / `password`
（见 `apps/server/apps/api/migrations/1792922206018-InitSchema.ts` 与
`apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts` 的注释）。微信不是
「身份类型」，而是「绑定」；不要为了微信去改这个 CHECK。

并行落地的小程序微信批次已经把 `sys_user_wechat` 建出来了（实体
`apps/server/libs/identity/src/user_wechat/entity/user-wechat.entity.ts`、仓库
`apps/server/libs/identity/src/user_wechat/repo/user_wechat.repo.service.ts`、迁移
`apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts`），字段与设计稿一致：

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

**Web 端复用建议**：

- 网站应用的 `app_id` 与小程序 `app_id` 不同，但可以同表：一行 `(website_appid, openid)`，
  另一行 `(miniapp_appid, openid)`；同一开放平台账号下 unionid 相同，可据此做跨端提示。
- **注意语义**：当前实体注释写的是「小程序微信绑定（app realm）」；Web 管理端登录要复用它，需要把
  这张表泛化为「微信绑定」（`app_id` 已能区分来源），并在所有查询里按 `app_id` + `sys_user.realm`
  过滤，避免小程序的 unionid 归并逻辑把 admin 用户卷进来。具体地说：现有
  `SysUserWechatRepositoryService.findByUnionId` 返回**所有**持有该 unionid 的绑定行；如果 Web 也往
  这张表写 admin 用户，同一自然人在 admin/app 两个 realm 都有绑定时，小程序侧会把「两行不同 userId」
  误判成歧义。Web 批次必须同时给 `findByUnionId` 加 realm/app_id 过滤，或改成按 realm 分表。
- 管理端登录只查 `(website_appid, openid)` 或 `unionid` → `user_id`；**未绑定不建号**。
- 绑定入口放在「个人中心 → 安全设置 → 第三方账号绑定」；绑定/解绑都要再认证。
- `sys_user_oauth` 的 CHECK 只有 `google/gitee/github`，不适合塞微信；不要复用。

### 5.7 与现有 OAuth 的差异

| 维度          | GitHub / Gitee OAuth               | 微信网站应用                                       |
| ------------- | ---------------------------------- | -------------------------------------------------- |
| 授权页        | 第三方整页跳转                     | 微信 `qrconnect` 页面 / `wxLogin.js` iframe        |
| 扫码/快速登录 | 无                                 | 有；快速登录依赖本机微信客户端 + LNA               |
| 用户标识      | `id` + `email`                     | `openid` + `unionid`（无邮箱）                     |
| 账号匹配      | 邮箱复用/补绑                      | unionid 绑定；未绑定拒绝，不自动建号               |
| state         | `OAuthStateService`                | 同一套                                             |
| token 投递    | SSE `token:github` / `token:gitee` | SSE `token:wechat`                                 |
| 回调结果页    | `OAUTH_DONE_HTML`                  | 同一页或微信专用页                                 |
| 额外前端依赖  | 无                                 | `wxLogin.js` / iframe / LNA 权限 / CSP `frame-src` |

## 6. 二维码 roadmap 占位设计

### 6.1 阶段

| 阶段 | 内容                                                                   | 前置                              | 验收                                                         |
| ---- | ---------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------ |
| P0   | 契约常量、SSE 事件、功能开关（默认关）、占位 UI                        | 无                                | `pnpm types:check` / lint / 单测通过；未配置时入口不可见     |
| P1   | 网站应用微信登录：`/auth/wechat/web/url` + `/callback` + `/sse` + 绑定 | 网站应用 AppID/Secret、回调域     | 真实扫码 + 快速登录成功；未绑定 unionid 被拒；SSE 收到 token |
| P2   | 小程序扫码登录：`getUnlimitedQRCode` + confirm + 轮询/SSE              | 小程序可发布/可扫码、request 域名 | 扫码 → 手机确认 → Web 登录；ticket 一次性/设备绑定           |
| P3   | 桌面端：系统浏览器 + 一次性 ticket + 自定义协议                        | P1 完成、桌面壳协议注册           | 桌面端登录后 RT 可刷新；LNA 权限真机通过                     |
| P4   | 安全加固：MFA/风控/审计/解绑/强制下线                                  | P1/P2                             | 失败/异地/解绑场景有测试与审计                               |

> **并行批次已落地的东西不要重做**：`sys_user_wechat` 表/实体/仓库、`app.auth.wechat` 设置、
> `sys_log_auth` 的 `wechat` CHECK、`AuthRoutes.WECHAT_*`（小程序登录/绑定）已经在工作区出现。
> Web 批次只补「网站应用 OAuth + Web 路由 + Web 开关」；表直接复用，路由另起
> `/auth/wechat/web/*`，避免和小程序那组端点撞名。

### 6.2 小程序扫码状态机

| 状态        | 含义                                    | 触发                               | 后续                                     |
| ----------- | --------------------------------------- | ---------------------------------- | ---------------------------------------- |
| `PENDING`   | Web 已创建 ticket，未扫描               | `POST /auth/wechat/web/miniapp/qr` | 小程序扫码 → `SCANNED`                   |
| `SCANNED`   | 小程序已打开并完成 `wx.login`           | `POST .../scan`                    | 用户确认 → `CONFIRMED`；超时 → `EXPIRED` |
| `CONFIRMED` | 小程序用户已确认，绑定到 userId/unionid | `POST .../confirm`                 | Web 兑换 → `CONSUMED`                    |
| `CONSUMED`  | Web 已用 ticket 换到 token              | `POST .../exchange`（`GETDEL`）    | 删除；不可复用                           |
| `EXPIRED`   | TTL 到期 / 用户取消                     | Redis TTL / `POST .../cancel`      | 前端显示刷新                             |

Redis key 建议：`AUTH:WECHAT:QR:<ticket>`，value 存 `{ status, deviceId, clientType, userId?, unionid?, createdAt }`，
TTL 300 秒；`exchange` 用 `GETDEL` 原子消费；`scan/confirm` 用 Lua/事务保证状态迁移不被并发穿透。

### 6.3 API 草图

```ts
export const AuthRoutes = {
  WECHAT_WEB_URL: '/auth/wechat/web/url',
  WECHAT_WEB_CALLBACK: '/auth/wechat/web/callback',
  WECHAT_WEB_SSE: '/auth/wechat/web/sse',
  WECHAT_WEB_BIND: '/auth/wechat/web/bind',
  WECHAT_WEB_UNBIND: '/auth/wechat/web/unbind',
  WECHAT_WEB_MINIAPP_QR: '/auth/wechat/web/miniapp/qr',
  WECHAT_WEB_MINIAPP_QR_STATUS: '/auth/wechat/web/miniapp/qr/{ticket}',
  WECHAT_WEB_MINIAPP_QR_SCAN: '/auth/wechat/web/miniapp/qr/{ticket}/scan',
  WECHAT_WEB_MINIAPP_QR_CONFIRM: '/auth/wechat/web/miniapp/qr/{ticket}/confirm',
  WECHAT_WEB_MINIAPP_QR_EXCHANGE: '/auth/wechat/web/miniapp/qr/{ticket}/exchange',
} as const
```

```text
GET  /auth/wechat/web/url
  -> { url, state }                  # 或 { appid, redirectUri, state } 给 wxLogin.js

GET  /auth/wechat/web/callback?code&state
  -> text/html 结果页；真实结果走 SSE

GET  /auth/wechat/web/sse/:fp
  -> text/event-stream
     data: {"success":true,"message":"success","data":{"event":"token:wechat","accessToken":"...","sessionKey":"..."}}

POST /auth/wechat/web/bind          # 已登录 + 再认证
POST /auth/wechat/web/unbind        # 已登录 + 再认证

POST /auth/wechat/web/miniapp/qr
  -> { ticket, imageBase64, expiresIn }

GET  /auth/wechat/web/miniapp/qr/{ticket}
  -> { status: 'PENDING'|'SCANNED'|'CONFIRMED'|'EXPIRED' }

POST /auth/wechat/web/miniapp/qr/{ticket}/scan     # 小程序调用，带 wx.login code
POST /auth/wechat/web/miniapp/qr/{ticket}/confirm  # 小程序调用
POST /auth/wechat/web/miniapp/qr/{ticket}/exchange # Web 调用，带 device cookie
  -> { accessToken, sessionKey }
```

### 6.4 UI 占位

- `apps/admin/src/views/auth/src/common/QR.vue` 是现成挂载点；在拿到真实凭证前，不要渲染指向
  百度的假二维码，改为：
  - `getQrcodeEnabled === false`：不显示 tab/按钮；
  - `getQrcodeEnabled === true` 但 `/auth/wechat/web/url` 返回未配置：显示「微信登录待配置」+ 管理员
    配置指引，不弹错误 toast；
  - 正常：显示官方二维码/快速登录，附「二维码已过期，点击刷新」。
- 新增 i18n key：`app.auth.wechat.title` / `app.auth.wechat.scan` / `app.auth.wechat.scanned` /
  `app.auth.wechat.confirmed` / `app.auth.wechat.expired` / `app.auth.wechat.notBound`。
- 未绑定 unionid 的提示要可操作：引导联系管理员绑定，或跳转「安全设置 → 绑定微信」。

### 6.5 测试与验收

- 单测：`OAuthStateService` 复用（已有测试）；微信 `code` 换 token 的错误映射；未绑定 unionid
  拒绝；feature flag 关闭时 404/受控错误。
- 契约测试：`AuthRoutes` / SSE 常量快照（contract 有快照测试，改动会触发 diff）。
- 集成测试：mock 微信 API（不依赖真实 Secret）；真实 smoke 在 `WECHAT_WEB_APPID/SECRET` 非空时
  执行，缺失时 skip 并记录，不伪造成功。
- 真机：Windows 微信 3.9.11+ / Mac 4.0.0+，已登录未锁定；Chrome 142+/145+；允许/拒绝 LNA 两种
  分支；老版本客户端回落到二维码；代理/VPN 绕过 `localhost.weixin.qq.com`。
- 桌面：系统浏览器 + 自定义协议 + loopback 换 token；RT 刷新；Electron LNA 权限。

## 7. 待验证 / 待配置清单

### 7.1 明天在微信后台要做的（按顺序）

1. 登录 [微信开放平台](https://open.weixin.qq.com)，确认账号主体（企业/组织）与开发者资质认证状态；
   未认证先认证（费用/年审以后台为准）。
2. 管理中心 → 网站应用 → 创建；填名称（2–40 字节、无符号）、图标、官网；下载并填写《网站信息登记表》
   （ICP 备案号、公章、主体一致）；填授权回调域；提交审核。
3. 审核通过后，在网站应用详情里申请「微信登录」权限；等审核通过。
4. 确认授权回调域 = 生产 API 域名（纯域名、无协议/路径/端口）；与后端 `WECHAT_WEB_CALLBACK`
   完全一致；确认 HTTPS 证书有效。
5. 拿 AppID / AppSecret，写入 `apps/server/env-encrypted/.env.production`（dotenvx 加密）与
   `env-local/`；跑 `pnpm setup-env` 验证解密；不要提交明文。
6. 若要与小程序 unionid 打通：在开放平台绑定小程序 `wx9028775f9f42e6aa`；确认 `code2Session`
   返回 unionid。
7. 打开 `app.auth.qrcode`（Web 入口）或新增的 `app.auth.wechat.webEnable`（二选一，不要双开关）；
   部署后先用测试账号验证 `/auth/wechat/web/url` 能拿到 URL、
   回调能到后端、SSE 能收到 token。

### 7.2 需要真机/联调验证

- [ ] Windows 微信 3.9.11+ / Mac 4.0.0+，已登录未锁定，快速登录是否出现；
- [ ] 客户端锁定/未登录/版本过低时是否自动回落二维码；
- [ ] Chrome 142–144 的 `local-network-access` 与 Chrome 145+ 的 `local-network`/`loopback-network`；
- [ ] `wxLogin.js` 生成的 iframe 是否自带 `allow="local-network-access"`；自建 iframe 是否生效；
- [ ] 用户拒绝 LNA 后的 UI 降级与恢复路径；
- [ ] 代理/VPN（Clash/v2ray）下 `localhost.weixin.qq.com` 是否被劫持；是否需要直连规则；
- [ ] Electron 目标版本的 LNA 行为与 `setPermissionRequestHandler`；
- [ ] 桌面端系统浏览器回调 → 自定义协议 → loopback 换 token → RT 刷新闭环；
- [ ] iOS/Android 微信扫码（官方二维码）与小程序扫码（roadmap）；
- [ ] 小程序 `getUnlimitedQRCode` 在 `release` / `trial` / `develop` 下的可扫性；
- [ ] `fast_login: 0` 是否真的强制扫码（社区反馈偶发不生效）。

### 7.3 官方不确定性 / 变更风险

- 快速登录是灰度能力：官方只承诺 Windows 3.9.11+ / Mac 4.0.0+，不保证所有账号/地区/版本都出现；
  微信可能调整版本门槛或默认值。
- 本机端口/路径/`apiname` 是【社区】逆向，不在官方文档；微信可随时改，**不要写进生产契约**。
- Chrome LNA 仍在演进：142 引入、145+ 拆分 token；Edge/Firefox/Safari/Electron 行为不一致。
- 授权回调域「1 个 / 每月 5 次」是官方产品页口径；审核材料、认证费用、个人主体政策以开放平台
  后台与客服页面为准。
- 网站应用 `snsapi_login` 与 `snsapi_userinfo` 的权限边界、unionid 返回条件，官方文档表述有交叉；
  以真实 AppID 的返回为准，必要时在开放平台申请 userinfo 权限。
- 官方二维码有效期没有文档秒数；【社区】常见 5 分钟，页面会自动刷新。不要在前端写死 5 分钟。
- 小程序扫码登录是自建组合，不是官方「Web 登录」产品；小程序码永久有效，登录有效期由你的 ticket
  TTL 控制；`getUnlimitedQRCode` 需要 `access_token`，有 IP 白名单时要加出口 IP。

## 8. 参考来源

### 官方（weixin.qq.com / qq.com）

- [网站应用微信登录开发指南](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)（2026-06-25 版；快速登录、`fast_login`、`WxLogin` 参数）
- [网站应用授权登录](https://developers.weixin.qq.com/doc/oplatform/developers/dev/auth/web.html)（2026-05-27 版；Chrome 142+ LNA、`allow="local-network-access"`）
- [网站应用产品页](https://developers.weixin.qq.com/doc/oplatform/developers/product/webapp/)（授权回调域 1 个/5 次/月、业务域名、管理员限制）
- [网站应用审核规范](https://developers.weixin.qq.com/doc/oplatform/Website_App/operation.html)（ICP 备案、登记表、官网要求、名称规则）
- [网站应用业务域名配置](https://developers.weixin.qq.com/doc/oplatform/Website_App/guide/domain.html)（3 个/5 次/月、HTTPS、ICP、24 小时）
- [网站应用管理员绑定](https://developers.weixin.qq.com/doc/oplatform/Website_App/guide/bind_admin.html)（1 个微信用户最多 10 个网站应用）
- [授权后接口调用（UnionID）](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Authorized_Interface_Calling_UnionID.html)（code 换 token、refresh、userinfo、unionid、频率）
- [PC OpenSDK 接入指南](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_PC_APIs/guideline.html)（`local-network-access`、iframe、ticket、频率）
- [网站应用创建流程（腾讯客服）](https://kf.qq.com/faq/170824QzAb2m170824e6Bfm2.html)（2026-09-14 个人主体限制、ICP 备案授权书）
- [获取不限制的小程序码](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_getunlimitedqrcode.html)（scene 32 字符、page、check_path、env_version、5000/分钟）
- [获取小程序二维码](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_createqrcode.html)（path 128 字符、10 万个上限）
- [小程序登录](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html)（`wx.login` → code2Session）
- [code2Session](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html)（openid/session_key/unionid、错误码）
- [微信网页授权（公众号）](https://developers.weixin.qq.com/doc/service/guide/h5/auth)（认证服务号、`snsapi_base`/`snsapi_userinfo`、微信内浏览器）
- [扫普通链接二维码打开小程序](https://developers.weixin.qq.com/miniprogram/introduction/qrcode.html)（ICP 域名、规则匹配、校验文件）
- [Chrome Local Network Access 公告](https://developer.chrome.com/blog/local-network-access)（Chrome 142、权限名、地址空间；Google 域名，部分网络环境可能不可达）
- [Chrome LNA 指南](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)（iframe `allow`、`local-network` / `loopback-network`；同上）

### 社区 / 逆向（非官方，仅用于解释现象，不作为契约）

- 【社区】`localhost.weixin.qq.com:14013/api/check-login`、端口 13013/14013/14014/14015、
  `/api/authorize`、`apiname=qrconnectfastauthorize` 的抓包分析（技术博客与微信开放社区排障帖；
  不同版本端口可能不同，微信可随时改）。
- 【社区】微信开放社区关于 Chrome 142+ LNA 导致快速登录失败的排障讨论（清理 `wxLogin.js` 缓存、
  iframe `allow`、代理绕过 `localhost.weixin.qq.com`）。
- 【社区】小程序码扫码登录的 ticket + Redis + 轮询实践（腾讯云社区、掘金等；实现细节各异，
  本篇只采用「ticket 短 TTL + 一次性 + 设备绑定 + 手机确认」这一组通用原则）。

---

**最后提醒**：本篇是决策输入，不是实现契约。真正落地前，先拿网站应用凭证在目标浏览器/微信版本上
做一次 spike，把「快速登录是否出现、LNA 提示文案、回调是否带 code、SSE 是否收到 token、RT 是否能
刷新」五个点跑通，再排期。
