# 微信小程序快捷登录最新调研（2026-12）

> **2026-12-12 方向变更（优先于全文）**：所有者已拍板**不再依赖微信外部登录**。本文的
> 「微信快捷登录 / 手机号快速验证」链路**已取消**，不再作为登录方案；小程序改为
> 账号密码 + 手机/邮箱 OTP（B2–B4 已落地，见
> [App 登录计划](../plans/auth-app-otp-login-plan.md)）。基础 openid 能力保留，默认关闭。
> 本文仅保留为历史调研与微信后台配置记录。

> **状态：调研 · 2026-12-11 检索（as-of 快照，不随代码维护）**
>
> **口径**：本篇只以 `developers.weixin.qq.com` 的官方文档为事实来源；`developers.weixin.qq.com/community/`
> 下的官方公告单独标【官方社区公告】。第三方文章一律不采信。官方页面大多带「最后一次编辑于」，
> 本篇在参考来源里逐条记录；微信文档更新频繁，落地前请按链接重核。
>
> **范围**：小程序侧「快捷登录」的当前推荐链路、手机号/OpenID/UnionID 的凭证边界、后台配置、
> 安全合规、与本仓 `clientType/RT/40121-40124` 的映射建议。OPAQUE 在微信运行时的可行性、
> WXWebAssembly、签名链移植等问题已在同目录
> [miniapp-login-research.md](./miniapp-login-research.md) 讨论，本篇不重复；只在该文结论影响
> 登录链路时引用一句。
>
> **一句话结论**：小程序没有「运营商本机号码一键登录」的开放 API；当前最现代、风险最低的组合是
> **`wx.login` 静默取 OpenID 做绑定识别 + `getPhoneNumber` 的 code 换手机号做账号主凭证 +
> `chooseAvatar`/`input type="nickname"` 补头像昵称**；`wx.getUserProfile`/`wx.getUserInfo` 已被官方
> 标注为「已回收」，不能再当头像昵称或登录凭据用。

## 0. 状态与口径

### 0.1 检索时间与官方文档版本

检索日期：**2026-12-11**。关键页面的官方「最后一次编辑于」如下（页面未标注的写「未标注」）：

| 官方页面                                | 最后编辑   |
| --------------------------------------- | ---------- |
| 小程序登录                              | 2026-06-16 |
| 手机号快速验证组件                      | 2026-09-03 |
| 手机号实时验证组件                      | 2026-09-03 |
| 头像昵称填写                            | 2026-06-16 |
| UnionID 机制说明                        | 2026-06-16 |
| 小程序隐私协议开发指南                  | 2026-07-28 |
| 小程序用户隐私保护指引内容介绍          | 2026-07-28 |
| 用户隐私保护指引填写说明                | 2026-07-28 |
| 小程序登录凭证校验 `code2Session`       | 2026-07-04 |
| 获取手机号 `getPhoneNumber`             | 2026-07-13 |
| 获取稳定版接口调用凭据                  | 2026-07-04 |
| 网络（服务器域名）                      | 2026-08-21 |
| 业务域名                                | 2026-07-23 |
| 微信小程序认证指引                      | 2026-03-25 |
| 小程序备案操作指引                      | 2026-12-10 |
| `wx.login` / `wx.getUserProfile` API 页 | 未标注     |

### 0.2 三个容易混淆的前提

1. **「微信一键登录」在小程序里不是一个 API。** `wx.login` 是静默的微信身份识别（拿 code 换
   OpenID），用户无感；`getPhoneNumber` 是用户点一下按钮、微信弹半屏授权后拿手机号动态令牌。
   两者组合才是本仓要的「微信一键 + 手机号」。
2. **小程序侧没有运营商「本机号码一键登录」的开放能力。** 官方文档给手机号的办法只有
   `getPhoneNumber` / `getRealtimePhoneNumber` 两个组件；「本机号码一键登录」出现在微信「多端应用」
   的 App 能力里，不是小程序。不要照搬 App 的方案。
3. **本仓的 `sessionKey` 不是微信的 `session_key`。** 前者是 `AuthSuccessDTO.sessionKey`，是本仓
   会话签名根密钥，登录成功回给客户端一次；后者是 `code2Session` 返回的微信数据解密密钥，只能留在
   服务端。两者同名不同物，日志和接口里必须写清楚。

## 1. 结论先行

### 1.1 推荐链路（一句话）

**启动时 `wx.login` 静默换 OpenID 做绑定识别；首次或绑定失效时，用
`<button open-type="getPhoneNumber">` 的 `code` 在服务端换手机号，手机号作为 app 旧账号隔离维度 账号主凭证
完成建号/登录；服务端用 `clientType=miniapp` 签发 AT+RT（RT 走 body/header）；头像昵称只在资料页用
`chooseAvatar` + `input type="nickname"` 补充，`wx.getUserProfile` 不再使用。**

### 1.2 关键判断

| 问题                                 | 结论                                                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wx.login` → `code2Session` 还要不要 | 要。它是拿 OpenID/UnionID 的唯一入口；OpenID 只做绑定识别，不单独作为账号凭证                                                                                                          |
| 手机号新旧两种方式哪个推荐           | **新方式：`bindgetphonenumber` 的 `code` → 服务端 `phonenumber.getPhoneNumber`**。旧方式 `encryptedData`/`iv` 官方仍允许但明确「建议使用新方式」，且依赖 `session_key`，不再用于新代码 |
| 新方式还要不要先 `wx.login`          | 不要。官方明确「新方式不再需要提前调用 `wx.login` 进行登录」；但为了把 OpenID 绑定到手机号账号，业务上仍建议同时拿一次 `wx.login` 的 code（或让用户在已登录态绑定）                    |
| `getUserProfile` 还能不能用          | 不能当头像昵称或登录凭据。官方隐私指引把 `wx.getUserProfile`、`wx.getUserInfo`、`<button open-type="userInfo">` 都标为「已回收」；公告口径是返回默认灰色头像 + 昵称「微信用户」        |
| 头像昵称现在怎么拿                   | `<button open-type="chooseAvatar">` + `<input type="nickname">`；头像拿到的是临时路径，必须立刻上传到自己的存储；昵称由用户确认，微信会做内容安全检测                                  |
| OpenID / UnionID 各能做什么          | OpenID 是「这个微信在这个小程序」的标识，做绑定键；UnionID 是「同一个微信开放平台账号下跨应用」的标识，做跨小程序绑定键；两者都不能单独当密码/主凭证                                   |
| 手机号能不能直接当账号主键           | 能，而且本仓应这样做。微信手机号组件返回的是平台验证过的号码；但「快速验证」不保证实时，换绑/高风险操作要用「实时验证」或短信 OTP 兜底                                                 |
| 后台最关键的硬门槛                   | 手机号组件要求**非个人主体 + 已完成微信认证**；服务器域名要求 **HTTPS + ICP 备案**；小程序发布前要完成**小程序备案**；隐私指引里必须声明「收集你的手机号」和「收集你的昵称、头像」     |

### 1.3 明天需要用户手动做的最小清单

> 详细解释见 §7；这里只列「明天不配就无法联调/上线」的项。

- [ ] 确认小程序是**非个人主体**且**已完成微信认证**（手机号组件硬门槛；个人主体无法认证，也就无法用手机号组件）。
- [ ] 确认/完成**小程序备案**（未备案不能发布上线；服务器域名也要求 ICP 备案）。
- [ ] 在「小程序后台 → 开发管理 → 开发设置 → 服务器域名」登记后端 `https://` 域名（不能是 IP、localhost；不能把 `api.weixin.qq.com` 配进去）。
- [ ] 在「小程序后台 → 设置 → 服务内容声明 → 用户隐私保护指引」声明**收集手机号**、**收集昵称头像**（如果做资料页），填写存储期限和联系方式，提交审核。
- [ ] 确认 **AppID/AppSecret** 可用；AppSecret 只放服务端 env（本仓 `apps/server/env-encrypted/`），如后台开了 IP 白名单，把服务端出口 IP 加进去。
- [ ] 在「微信公众平台 → 付费管理」确认手机号快速验证的**体验额度/资源包**状态（每个小程序有体验额度；超出后按次计费）。
- [ ] 只有要做跨小程序/公众号账号打通时，才需要把小程序绑定到**微信开放平台**账号以获取 UnionID；单小程序可以不做。
- [ ] 不需要 web-view 的话，**业务域名可以先不配**；它不是原生登录的前置条件。

## 2. 官方链路拆解（时序）

### 2.1 全链路时序

```text
小程序（miniapp）                开发者服务器                        微信后台
────────────────────────────────────────────────────────────────────────────────
1. wx.login()
   └─ code（5 分钟、一次性）
2. POST /auth/wechat/phone-login
   { phoneCode, loginCode? }
                                  3. GET /sns/jscode2session
                                     appid+secret+loginCode
                                                                      ────────►
                                  4. ◄──── openid / unionid? / session_key
                                  5. 用 phoneCode 换手机号：
                                     POST /wxa/business/getuserphonenumber
                                     ?access_token=...
                                     { code: phoneCode, openid? }
                                                                      ────────►
                                  6. ◄──── phone_info
                                  7. 按手机号找/建 app 旧账号隔离维度 用户
                                     绑定 openid（冲突则拒绝）
                                     签发 AT + RT(jti) + clientType
   ◄──── AuthSuccessDTO
         { accessToken, refreshToken?, clientType, sessionKey }
8. 本地存 AT / RT / deviceId
   后续请求带：
     x-client-type: miniapp
     x-device-id: d1_...
     x-refresh-token: <jti>（刷新/登出）
```

### 2.2 第一段：`wx.login` → `code2Session`

官方【小程序登录】<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html>：

1. 调用 `wx.login()` 获取**临时登录凭证 code**，回传开发者服务器；
2. 服务端调用 `auth.code2Session`，换取**用户唯一标识 OpenID**、**UnionID（若当前小程序已绑定到
   微信开放平台账号）** 和**会话密钥 session_key**；
3. 服务端据此生成自己的登录态。

官方注意事项：

- `session_key` 是对用户数据进行加密签名的密钥，**不应该下发到小程序，也不应该对外提供**；
- 临时登录凭证 code **只能使用一次**。

`wx.login` API 页补充：code **有效期五分钟**；失败回调从基础库 2.24.0 起带 `errno`。

`code2Session` 官方【小程序登录凭证校验】
<https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html>：

```text
GET https://api.weixin.qq.com/sns/jscode2session
  ?appid=APPID
  &secret=SECRET
  &js_code=JS_CODE
  &grant_type=authorization_code
```

返回 `openid`、`session_key`、`unionid`（条件返回）、`errcode`/`errmsg`。官方错误码：

| 错误码  | 含义                         | 处理                                                            |
| ------- | ---------------------------- | --------------------------------------------------------------- |
| `-1`    | system error                 | 稍后重试                                                        |
| `40029` | code 无效                    | code 过期/已用/伪造；让客户端重新 `wx.login`，不要重试同一 code |
| `40226` | code blocked                 | 高风险等级用户被登录拦截；按风控拒绝并记录                      |
| `45011` | api minute-quota reach limit | 调用太频繁；指数退避，不要打爆                                  |

### 2.3 第二段：手机号快速验证（当前推荐）

官方【手机号快速验证组件】
<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html>：

- 客户端：`<button open-type="getPhoneNumber" bindgetphonenumber="...">`；
- 回调里拿 **`e.detail.code`**（动态令牌），把它传到开发者后台；
- 服务端调用 `phonenumber.getPhoneNumber` 消费 code 换手机号；
- **每个 code 有效期 5 分钟，且只能消费一次**；
- `getPhoneNumber` 返回的 code 与 `wx.login` 返回的 code **作用不同，不能混用**。

官方原话（关键）：

> 从基础库 2.21.2 开始，对步骤 2 中换取手机号信息的方式进行了安全升级，上述为新方式使用指南。
> （旧方式目前可以继续使用，但**建议开发者使用新方式，以增强小程序安全性**）另外，新方式
> **不再**需要提前调用 `wx.login` 进行登录。

服务端官方【获取手机号】
<https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html>：

```text
POST https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=ACCESS_TOKEN
```

请求体：

```json
{
  "code": "手机号获取凭证",
  "openid": "可选：填入后会校验 openid 和 code 的绑定关系"
}
```

返回：

```json
{
  "errcode": 0,
  "errmsg": "ok",
  "phone_info": {
    "phoneNumber": "带区号的号码",
    "purePhoneNumber": "不带区号的号码",
    "countryCode": "86",
    "watermark": {
      "timestamp": 1637744274,
      "appid": "xxxx"
    }
  }
}
```

落地要点：

- `openid` 是**可选**参数，但强烈建议传：它会校验「这个手机号 code 是发给这个 OpenID 的」，
  能挡住「A 的 code 被 B 拿去换手机号」的串号攻击。前提是你已经通过 `wx.login` 拿到了 openid；
- 校验 `watermark.appid` 是否等于自己的 AppID，`timestamp` 是否在合理窗口内；
- 手机号统一成 E.164（中国大陆 `+86` + `purePhoneNumber`），库里只存规范化后的值；
- `access_token` 用**稳定版**接口获取（见 §2.4），不要用旧 `cgi-bin/token` 新起一套；
- 错误码：`40013`（appid 不匹配）、`40029`（code 无效）、`45011`（频率限制）；
- 客户端额度不足时 `e.detail.errno === 1400001`，平台会弹默认半屏提示；要自定义可把
  `phone-number-no-quota-toast` 设为 `false`。

### 2.4 `access_token`：用稳定版，不要用旧版

官方【获取稳定版接口调用凭据】
<https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getstableaccesstoken.html>：

- 接口：`POST https://api.weixin.qq.com/cgi-bin/stable_token`；
- 官方明确「比 `getAccessToken` 更加稳定，推荐使用此接口替代」；
- 与旧 `getAccessToken` 获取的凭证**完全隔离，互不影响**；
- 普通模式下有效期内重复调用不会刷新 token，平台会提前 5 分钟更新；
- 频率：1 万次/分钟、50 万次/天；强制刷新每天限 20 次且间隔 30 秒；
- 有效期 7200 秒，存储至少保留 512 字符。

落地建议：Redis 缓存 `access_token`，TTL 取 `expires_in - 300`；多实例用同一份缓存，避免各自
`force_refresh` 把对方的 token 刷掉。旧版 `getAccessToken` 的文档也直接写了「推荐使用稳定版」。

### 2.5 手机号新旧方式对比

| 维度                | 新方式（code 换取，推荐）              | 旧方式（`encryptedData`/`iv`）                   | 实时验证组件    |
| ------------------- | -------------------------------------- | ------------------------------------------------ | --------------- |
| 客户端回调          | `e.detail.code`                        | `e.detail.encryptedData` + `e.detail.iv`         | `e.detail.code` |
| 服务端              | `phonenumber.getPhoneNumber` 消费 code | 用 `session_key` + `appid` 做 AES 解密           | 同新方式        |
| 是否要先 `wx.login` | 不要求（官方明确）                     | 要求，且 `session_key` 必须与加密时一致          | 不要求          |
| code 有效期         | 5 分钟、一次性                         | 无 code；加密数据随回调                          | 5 分钟、一次性  |
| 安全性              | 高：不把 `session_key` 暴露给解密链路  | 低：依赖 `session_key`，登录态刷新会导致解密失败 | 高              |
| 官方态度            | **建议使用**                           | 「目前可以继续使用」，但建议换新方式             | 高风险场景使用  |
| 费用                | 0.03 元/次成功（有体验额度）           | 同左                                             | 0.04 元/次成功  |

**结论**：新代码一律走 code 换取；旧方式只作为存量兼容，不要在新登录链路里实现。

### 2.6 实时验证组件：什么时候用

官方【手机号实时验证组件】
<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getRealtimePhoneNumber.html>：

- `<button open-type="getRealtimePhoneNumber" bindgetrealtimephonenumber="...">`；
- 每次请求平台都会对用户选择的手机号做**实时验证**；
- 回调**只返回 code**，不返回 `encryptedData`/`iv`；
- 服务端同样调 `phonenumber.getPhoneNumber` 消费 code；
- 0.04 元/次成功；主体/认证门槛与快速验证一致。

建议：

- **登录默认用快速验证**：便宜、体验短、平台已做号码验证；
- **换绑手机号、找回账号、支付/提现等高风险操作**用实时验证，或「旧手机 OTP + 新手机 OTP」双验证；
- 不要把「快速验证」宣传成「实时验证」；官方明确快速验证**不保证实时**。

### 2.7 头像昵称：`chooseAvatar` + `input type="nickname"`

官方【头像昵称填写】
<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/userProfile.html>：

- 基础库 2.21.2 起支持；
- 头像：`<button open-type="chooseAvatar" bind:chooseavatar="...">`，回调 `e.detail.avatarUrl`
  是**临时路径**；
- 昵称：`<input type="nickname">`，用户输入时键盘上方展示微信昵称；
- 从 2.24.4 起接入内容安全：头像未通过检测不触发 `chooseavatar`；昵称在 `onBlur` 异步检测，
  未通过会清空输入，建议用 `form` + `form-type="submit"` 的 button 收集；
- 开发者工具里 `input` 是 Web 组件模拟，真机表现可能不同，**以真机为准**。

落地要点：

- 头像临时路径不能直接存库；拿到后立刻 `wx.uploadFile` 到自己的对象存储，库里存自己的 URL；
- 昵称/头像只是资料，不是凭证；不能用于登录、账号查找、账号合并；
- 仍然要做自己的内容审核（微信的检测是兜底，不是你的合规义务替代品）。

### 2.8 `getUserProfile` / `getUserInfo` 的现状

官方【小程序用户隐私保护指引内容介绍】
<https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html>
在「收集你的昵称、头像」一行写得很清楚：

> `<button open-type="chooseAvatar">`、`<input type="nickname">`、`wx.getUserInfo (已回收)`、
> `wx.getUserProfile (已回收)`、`<button open-type="userInfo">(已回收)`

`wx.getUserProfile` API 页
<https://developers.weixin.qq.com/miniprogram/dev/api/open-api/user-info/wx.getUserProfile.html>
顶部也标注「用户头像昵称获取规则已调整」，并链接官方公告
<https://developers.weixin.qq.com/community/develop/doc/00022c683e8a80b29bed2142b56c01>【官方社区公告】。

公告口径（2022 年起分阶段回收，基础库低于 2.27.1 的兼容分支可能仍返回真实资料，但这是兼容行为）：

- `wx.getUserProfile` 回收后返回**默认灰色头像** + 昵称「微信用户」；
- `wx.getUserInfo` / `<button open-type="userInfo">` 同样回收；
- 要真实头像昵称，改用「头像昵称填写能力」（`chooseAvatar` + `input type="nickname"`）。

**结论**：`getUserProfile` 仍能在文档里搜到，但它是历史 API；不要用它做登录、不要用它拿真实头像
昵称、不要把它返回的 `encryptedData` 当身份凭证。文档页存在不等于能力可用。

## 3. 凭证与账号模型

### 3.1 各凭证能做什么

| 凭证            | 来源                                                     | 能证明                                             | 在本仓的角色                                                            | 不能做什么                                                  |
| --------------- | -------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| 手机号          | `getPhoneNumber` / `getRealtimePhoneNumber` 的 code 换取 | 用户当前控制该微信绑定手机号（快速验证不保证实时） | **app 旧账号隔离维度 账号主凭证**；`sys_user_identity` 的 `phoneNumber` | 不能证明是本人（手机号可能被回收/转手）；不能单独当实时验证 |
| OpenID          | `wx.login` → `code2Session`                              | 这个微信在这个 AppID 下的稳定标识                  | **绑定键**：把微信账号绑到手机号用户                                    | 不能跨小程序；不能当密码；不能单独建号                      |
| UnionID         | `code2Session`（小程序已绑定开放平台时）                 | 同一个微信开放平台账号下跨应用的稳定标识           | **跨应用绑定键**（多小程序/公众号打通时）                               | 不是全局唯一；未绑定开放平台时没有；不能单独当凭证          |
| `session_key`   | `code2Session`                                           | 微信数据解密/签名密钥                              | 仅服务端使用；新手机号 code 流程**不需要**                              | 不能下发客户端；不能落库明文；不能长期保存                  |
| `wx.login` code | `wx.login`                                               | 一次登录凭证                                       | 换 OpenID/UnionID                                                       | 5 分钟、一次性；不能当登录态                                |
| 手机号 code     | 手机号组件                                               | 一次手机号获取凭证                                 | 换手机号                                                                | 5 分钟、一次性；不能和 `wx.login` code 混用                 |
| 昵称/头像       | `chooseAvatar` / `input type="nickname"`                 | 用户自述资料                                       | 展示                                                                    | 不是身份，不参与登录/合并/找回                              |

### 3.2 一个手机号多微信 / 一个微信多手机号

本仓的 `sys_user_identity` 唯一约束是 `(user_id, type, purpose)`，服务层还会用
`assertValueNotExists` 做「同一个 `(type, purpose, value_hash)` 不能被第二个用户占用」的检查
（`apps/server/libs/identity/src/user_identity/shared/user_identity.shared.service.ts`）。也就是说：

- **一个手机号只能对应一个 app 旧账号隔离维度 用户**（登录身份全局唯一）；
- **一个用户可以绑定多个微信 OpenID**（多对一：多个微信账号都指向同一个手机号用户）；
- **一个微信账号可以换绑手机号**，但同一时刻微信只返回当前绑定号码；号码变了就是一次新的手机号
  验证，不能自动把旧账号「搬」过去。

推荐规则：

| 场景                                      | 规则                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 手机号已存在，OpenID 未绑定               | 登录手机号对应用户；把当前 OpenID 绑定到该用户                                                                                 |
| 手机号已存在，OpenID 已绑到同一用户       | 正常登录，幂等                                                                                                                 |
| 手机号已存在，OpenID 已绑到**另一个用户** | **不自动换绑/不自动合并**；返回「绑定冲突」，要求用户显式确认（重新验证旧账号或走客服/人工）                                   |
| 手机号不存在，OpenID 已绑定某用户         | 说明微信换了手机号，或用户在用另一个手机号登录；不要用 OpenID 直接放行，要求手机号验证后再决定「更新手机号」还是「登录旧账号」 |
| 同一 UnionID 跨多个小程序                 | 可以识别为同一个微信主体；但仍以手机号用户为准，UnionID 只做绑定/提示                                                          |
| 手机号被运营商回收                        | 新持有人可以通过微信手机号验证；这是主凭证模型的固有风险，靠风控/设备/敏感操作再验证降低，不能靠 OpenID 兜底                   |
| admin 与 app 同手机号                     | **不自动合并**。`旧账号隔离列` 把两个账号分开；跨端登录会被 40121 拦截                                                         |

### 3.3 `session_key` 与 code 生命周期

| 项                     | 有效期                                                   | 一次性                       | 能否给客户端           | 存储建议                                                                     |
| ---------------------- | -------------------------------------------------------- | ---------------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| `wx.login` code        | 5 分钟                                                   | 是                           | 可以（就是给服务端的） | 不落库、不写日志；消费后即弃                                                 |
| 手机号 code            | 5 分钟                                                   | 是                           | 可以（就是给服务端的） | 同上；可缓存「已消费」哈希做幂等/防重放                                      |
| `session_key`          | 由微信维护；用户久不用会过期，新的 `wx.login` 会顶掉旧的 | 同一用户同一时刻只有一个有效 | **不可以**             | 新手机号流程不需要；如旧解密流程必须用，放 Redis 短 TTL + 加密，绝不落库明文 |
| `access_token`（微信） | 7200 秒                                                  | 否                           | 不可以                 | 服务端 Redis；用稳定版                                                       |
| 本仓 `sessionKey`      | 随本仓会话                                               | 登录时回一次                 | 可以（本仓签名根密钥） | 与微信 `session_key` 严格区分，不要混名                                      |

官方 `wx.checkSession` 文档明确：`session_key` 具有唯一性，同一用户同一时刻只有一个有效；
新的 `wx.login` 可能顶掉旧的。因此**不要把 `session_key` 当长期密钥存**；如果只是走手机号 code
换取，`code2Session` 返回的 `session_key` 可以直接丢弃。

### 3.4 频率限制

| 接口/能力                   | 官方限制                                                       | 失败表现                                  |
| --------------------------- | -------------------------------------------------------------- | ----------------------------------------- |
| `wx.login`                  | 单用户 1 秒不超过 4 次；一天总调用次数不超过该小程序 PV 的两倍 | 平台监控/站内信；业务侧仍应自己节流       |
| `code2Session`              | 未给固定值；错误码 `45011` 表示分钟级配额超限                  | 退避重试；不要在同一 code 上重试          |
| `stable_token`              | 1 万次/分钟、50 万次/天；强制刷新 20 次/天、间隔 30 秒         | `45009`/`45011`；用普通模式 + 缓存        |
| 手机号快速验证              | 每个小程序有体验额度；超出后 0.03 元/次成功                    | 客户端 `errno=1400001`；后台欠费提示      |
| 手机号实时验证              | 同上，0.04 元/次成功                                           | 同上                                      |
| `getPhoneNumber` 服务端接口 | `40013`/`40029`/`45011`                                        | 按错误码区分「配置错」「code 错」「限流」 |

## 4. 安全与合规

### 4.1 威胁与控制

| 风险               | 场景                                              | 控制                                                                                                                      |
| ------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| code 重放          | 攻击者截获 `wx.login` code / 手机号 code 重复提交 | 平台保证一次性；服务端仍记录已消费 code 哈希（TTL 5 分钟）做幂等/告警；失败不重试同一 code                                |
| code 串号          | A 的手机号 code 被 B 拿去换手机号                 | 调 `getuserphonenumber` 时传 `openid`，让微信校验 code 与 openid 绑定；校验 `watermark.appid`/`timestamp`                 |
| `session_key` 泄露 | 落库明文、写日志、回传客户端                      | 不下发、不落库明文、不写日志；新流程不需要它；旧流程用 Redis 短 TTL + 加密                                                |
| 手机号回收/换绑    | 运营商把旧号码给新用户；用户微信换绑手机号        | 敏感操作再验证（实时手机号/短信 OTP/密码）；设备与风控；换绑走双验证并撤销旧会话                                          |
| OpenID 恶意换绑    | 拿到他人 OpenID 后绑到自己账号                    | 绑定必须发生在已认证会话内；换绑要手机号验证；冲突不自动合并；审计                                                        |
| RT 盗用            | 小程序本地存储被读取                              | RT 只存 jti；设备绑定；`x-refresh-token` 不回 URL；40124 时撤销该设备全部会话并告警                                       |
| 账号枚举           | 登录接口对「手机号是否存在」返回不同错误          | 统一错误文案/时序；发送验证码前不泄露账号存在性（本仓 OTP 已有此口径）                                                    |
| 隐私违规           | 未声明就调用手机号/头像组件                       | 隐私指引声明 + `wx.getPrivacySetting`/`agreePrivacyAuthorization`；未声明会被禁用（errno 112 / appid privacy api banned） |
| 日志泄露           | 记录 code、手机号明文、OpenID、AppSecret          | 手机号掩码（本仓 `maskedValue`）；OpenID/UnionID 哈希；code/session_key/access_token 永不入日志                           |
| AppSecret 泄露     | 客户端打包、仓库明文                              | 只放服务端 env（`apps/server/env-encrypted/`）；后台 IP 白名单；泄露立即重置                                              |
| 高风险用户         | 微信返回 `40226`                                  | 拒绝登录并记录风控；不要绕过                                                                                              |
| 额度滥用           | 反复调手机号组件                                  | 服务端按用户/设备/IP 限流；前端按钮防抖；监控 `1400001`                                                                   |
| 伪造 `clientType`  | 客户端自报 `miniapp` 想套策略                     | 服务端以 AT/RT 行/会话记录三方一致为准；40121 拒绝；不要信任请求头                                                        |
| 跨站请求           | 小程序没有 cookie，但仍可能被诱导                 | RT 走 header/body，不放 URL；Origin 校验；设备绑定                                                                        |

### 4.2 与现有 OTP/OPAQUE/Google/OAuth 的账号合并优先级

先分清两个轴：

1. **旧账号隔离维度（账号）**：`admin` 与 `app` 是两个账号。小程序 `clientType=miniapp` 映射到
   `旧账号隔离维度=app`（`packages/platform-any/contract/src/client.ts`）。**不要用小程序登录 admin 用户**，
   也不要把同手机号的 admin 用户自动复制成 app 用户；跨端登录在 `旧准入强制开关` 开启时会
   直接 40121。
2. **provider（凭据）**：同一个 app 用户可以有多个登录方式，但账号合并只认「已验证的手机号完全匹配」。

推荐优先级：

| 优先级 | 凭据                      | 作用                                            | 说明                                                            |
| ------ | ------------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| 1      | 微信手机号（快速/实时）   | 账号主凭证                                      | 平台验证过的当前绑定号码；快速不保证实时                        |
| 1      | 短信 OTP 手机号           | 同一手机号身份的另一种证明                      | 与微信手机号写入同一个 `phoneNumber` 身份；已存在则登录同一用户 |
| 2      | OPAQUE 口令               | app 旧账号隔离维度 的辅助登录方式（若未来开放） | 不能用来「合并」手机号账号；只在已确定的用户上追加/校验         |
| 3      | Google/GitHub/Gitee OAuth | 第三方身份                                      | 不自动合并；必须再用已验证手机号确认                            |
| 4      | OpenID / UnionID          | 绑定键                                          | 只用于找到/绑定用户，不单独签发                                 |
| 5      | 昵称/头像                 | 资料                                            | 不参与任何账号决策                                              |

合并规则：

- **只按「已验证手机号完全匹配」自动合并**；匹配不到就建新 app 用户（受注册开关/角色闸限制）。
- **不按 OpenID/UnionID 自动合并**：OpenID 只能证明「同一个微信」，不能证明「同一个人」；
  UnionID 同理，且可能缺失。
- **不跨 旧账号隔离维度 合并**：admin 与 app 各自独立；如产品确需打通，另做显式的「账号关联」流程，
  不要藏在登录链路里。
- **冲突不自动解决**：手机号与 OpenID 各自指向不同用户时，返回可识别的冲突错误，要求用户
  重新验证/人工处理；绝不静默改绑。

### 4.3 日志脱敏与数据最小化

- 手机号：只记录 `masked_value`（本仓 `sys_user_identity.masked_value`）或后四位；不要记录明文。
- OpenID/UnionID：日志里用 HMAC/哈希摘要；不要记录原文。
- `code`、`session_key`、微信 `access_token`、`AppSecret`：**永不入日志**。
- 请求体审计：登录 DTO 不要把 `phoneCode`/`loginCode` 原样打进审计日志；只记录「有/无」和结果。
- 数据最小化：只存手机号、OpenID/UnionID、必要的资料；不要存微信返回的完整 `phone_info`
  或 `watermark` 原文超过必要期限。
- 隐私指引：写明收集目的、存储期限、联系方式；用户可行使查阅/更正/删除权；本仓已有
  `sys_user_identity` 的掩码与解绑能力，可复用。

## 5. 与仓库契约的映射建议

> 本节只给设计建议，不改代码。所有路径都是仓库里真实存在的文件；「建议新增」会明确标注。

### 5.1 已经就绪的部分

| 关注点               | 现状（真实路径）                                                                                                                                                                                           | 对小程序的含义                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `clientType=miniapp` | `packages/platform-any/contract/src/client.ts` 已定义 `ClientType.MINIAPP`，映射 `旧账号隔离维度=app`，`isBrowserClientType=false`                                                                         | 登录/刷新/登出都声明 `x-client-type: miniapp` 即可 |
| RT 非 cookie 通道    | `packages/platform-any/contract/src/cookie.ts` 定义 `x-device-id`、`x-refresh-token`、`x-client-type` 和 body `refreshToken`                                                                               | 小程序没有 cookie jar，用 header/body              |
| RT 是否回 body       | `apps/server/libs/auth/src/modules/client/client-context.ts` 的 `shouldExposeRefreshTokenInBody` 只看 **RT 行的 `client_type`**                                                                            | 声明 `miniapp` 不会让浏览器行回 body；服务端权威   |
| 刷新                 | `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts` 支持 `X-Refresh-Token` / body，响应回新 jti + `clientType`                                                                   | 小程序直接用                                       |
| 登出                 | `apps/server/apps/api/src/modules/auth/auth.controller.ts` 的 `signout` 用 RT 认身份，支持非 cookie 通道                                                                                                   | 小程序带 `x-refresh-token` 登出                    |
| 设备                 | `apps/miniapp/src/api/device.ts` 已实现 `POST /system/device/initial`、把 `deviceId` 落 storage、后续带 `x-device-id`                                                                                      | 登录前先登记设备                                   |
| 本地凭据             | `apps/miniapp/src/api/auth-token.ts` 已存 AT/RT/deviceId                                                                                                                                                   | 复用，不要新造一套                                 |
| 40121-40124          | `packages/platform-any/contract/src/response-code.ts` 已定义                                                                                                                                               | 客户端按语义处理                                   |
| 端级策略             | `apps/server/apps/api/migrations/1793440000000-MultiClientKernel.ts` 已给 `app/miniapp` 种子行：`require_device=true`、`require_sign=true`、`require_cap=false`、`max_sessions=5`、`on_new_login='reject'` | 登录后还要过签名链；不要以为登录成功就完了         |
| OTP 身份逻辑         | `apps/server/libs/auth/src/modules/otp/otp.service.ts` 的 `validateIdentity` 已实现「按手机号找身份、自动注册、签发 token」                                                                                | 可复用内部服务，但不要直接暴露 OTP HTTP 端点       |

### 5.2 账号与表结构建议

#### 手机号：复用 `sys_user_identity`

`apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts` 已经具备：

- `type='phoneNumber'`、`purpose='login'`；
- `value` 是 AES-256-GCM 密文，`value_hash` 是 HMAC-SHA256 查找键，`masked_value` 是展示掩码；
- `verified`/`verified_at`/`is_primary`/`status`/`metadata`。

建议：

- 微信手机号与短信 OTP 手机号写**同一个** `(type='phoneNumber', purpose='login')` 身份；
  这样「微信手机号登录」和「短信 OTP 登录」天然落到同一个 app 用户；
- `verified=true`、`verified_at=now()`；`metadata` 里可记 `source: 'wechat'`、`appId`、`countryCode`，
  但不要放明文手机号；
- 换绑手机号：更新现有身份（重新加密/哈希/掩码）并写审计；不要新增第二条 `phoneNumber` 身份
  （当前唯一约束不允许）。

**要注意一个数据完整性缺口**：DB 唯一索引是 `(user_id, type, purpose)`，而
`(type, value_hash)` 只是普通索引（`apps/server/apps/api/migrations/1792922206018-InitSchema.ts`）。
服务层 `assertValueNotExists` 是「先查再插」，并发下两个用户可能同时通过检查，写出同一个手机号。
建议加一个部分唯一索引（例如 `(type, purpose, value_hash) WHERE status`），或在登录事务里用
advisory lock/串行化；迁移前先清理潜在重复。

#### OpenID/UnionID：建议独立表，而不是硬塞 `sys_user_oauth`

`apps/server/libs/identity/src/user_oauth/entity/user-oauth.entity.ts` 的现状：

- `provider` 是 `varchar(16)`，DB CHECK 只允许 `google-one-tap`/`gitee`/`github`；
- `provider_id` 是 `text`，唯一约束 `(provider, provider_id)`；
- 没有 `app_id`、`unionid`、`metadata` 列。

如果直接复用：

- 需要把 `wechat-miniapp` 加进 contract 的 `WalnutAdminConstSysUserOAuthProvider`、DB CHECK、
  快照测试；
- `provider_id` 只能放一个值：要么放 openid（丢失 unionid），要么放 unionid（丢失 appid 维度）；
- 多小程序场景下 `(provider, provider_id)` 无法表达「同一个 unionid、不同 appid 的多个 openid」。

**建议新增 `sys_user_wechat`（当前不存在，建议新增）**：

| 列                          | 说明                                  |
| --------------------------- | ------------------------------------- |
| `id`                        | uuid                                  |
| `user_id`                   | FK `sys_user.id`，`ON DELETE CASCADE` |
| `app_id`                    | 小程序 AppID                          |
| `openid`                    | 该 AppID 下的 OpenID                  |
| `unionid`                   | 可空；绑定开放平台后才有              |
| `nickname` / `avatar_url`   | 可空；资料展示用，不作为身份          |
| `metadata`                  | jsonb；来源、最近登录等               |
| `created_at` / `updated_at` | 时间戳                                |

索引：

- 唯一 `(app_id, openid)`：一个微信在一个小程序只能绑一个用户；
- `unionid` 普通索引；**不要直接加全局唯一索引**：多小程序场景下同一个 unionid 会有多行
  （每个 appid 一行），全局唯一会互相冲突。跨应用「一个 unionid 只能对应一个 user」由服务层
  校验（同一 unionid 的所有行必须指向同一 `user_id`）；只有单小程序场景才适合加部分唯一索引；
- `user_id` 普通索引：一个用户可以有多个微信绑定。

如果短期只做单小程序、且不想加表，退而求其次可以复用 `sys_user_oauth`：`provider='wechat-miniapp'`，
`provider_id=openid`；但要把 UnionID 放到单独的 `wechat-unionid` 行或 `metadata`，并接受
「多小程序表达能力弱」的代价。**不推荐**把它作为长期模型。

#### 头像昵称

- 不建议放 `sys_user` 主表（资料可变、非身份）；
- 放 `sys_user_wechat.nickname/avatar_url` 或用户资料表；头像先上传到自己的存储，库里存自己的 URL；
- 不要用昵称/头像做账号查找或合并。

### 5.3 Token / RT 通道

登录响应走 `AuthSuccessDTO`（`apps/server/libs/auth/src/dto/auth.dto.ts`）：

- `accessToken`：AT；
- `refreshToken`：**仅非浏览器 RT 行**返回，值是 jti；
- `clientType`：本次签发所属端；
- `sessionKey`：本仓会话签名根密钥（不是微信 `session_key`），登录成功回一次。

小程序侧：

```text
POST /auth/wechat/phone-login
  body: { phoneCode, loginCode? }
  headers: x-client-type: miniapp

→ 200 {
    accessToken,
    refreshToken,   // miniapp 行才有
    clientType: 'miniapp',
    sessionKey
  }
```

后续：

```text
POST /auth/refresh
  headers:
    x-client-type: miniapp
    x-device-id: d1_...
    x-refresh-token: <jti>
  body: {} 或 { refreshToken: <jti> }

→ 200 { accessToken, refreshToken: <newJti>, clientType: 'miniapp' }
```

登出同理，带 `x-refresh-token` + `x-device-id`。不要把 RT 放 URL、query、日志或错误上报。

### 5.4 40121-40124 的客户端语义

`packages/platform-any/contract/src/response-code.ts` 已定义：

| 错误码 | 名称                                    | 含义                                                | 小程序客户端动作                                          |
| ------ | --------------------------------------- | --------------------------------------------------- | --------------------------------------------------------- |
| 40121  | `UNAUTHORIZED_CLIENT_MISMATCH`          | token 的 clientType 与会话记录/RT 行/端点声明不一致 | 清本地 AT/RT，按 `miniapp` 重新登录；不要重试原请求       |
| 40122  | `UNAUTHORIZED_CLIENT_NOT_ALLOWED`       | 当前入口/端点不允许该 clientType                    | 说明调了 admin-only 端点；阻断并上报，不要重试            |
| 40123  | `UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED` | 会话超过绝对期限（app 旧账号隔离维度 默认 30 天）   | 清本地会话，完整重新登录                                  |
| 40124  | `UNAUTHORIZED_RT_REUSE_DETECTED`        | 旧 RT jti 在轮换后被重放                            | 清本地 RT，强制重新登录；服务端会撤销该设备全部会话并告警 |

另外两个相关错误：

- `40109` `UNAUTHORIZED_DUPLICATE_AUTH`：同设备已有现役会话，当前策略 `on_new_login='reject'`
  会拒绝。小程序要决定是「复用现有会话」还是把策略改成 `replace`/`allow`；不要把它当网络错误重试。
- `40108` `UNAUTHORIZED_SIGNUP_BANNED`：新用户注册被禁；小程序首登很可能撞到本仓的 app 旧账号隔离维度
  闸（见 §5.5）。

### 5.5 需要补的 P0：app 旧账号隔离维度 注册闸与角色

这是本篇最重要的仓库发现：

`apps/server/libs/identity/src/user/shared/user.shared.service.ts` 的
`getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser` 在建用户之前有一道 旧账号隔离维度 闸：

```text
旧账号隔离维度 = clientType ? 按端反推旧隔离维度的函数(clientType) : ...
if (旧账号隔离维度 !== 'admin') throw new WalnutAdminExceptionSignupBanned()
```

注释写得很直白：app 旧账号隔离维度 当前没有可授予的 app 角色（seed 只有 admin 旧账号隔离维度 的 visitor），
所以匿名注册被受控拒绝，避免「有会话、零角色」的半可用状态。

后果：**小程序首次手机号登录（新用户）会直接 40108，除非先把 app 旧账号隔离维度 的角色/权限轴补上，
并把这道闸替换成「授予 app 默认角色」。** 这不是登录模块自己能绕过的；需要产品/权限模型先拍板：

1. 定义 app 旧账号隔离维度 的默认角色（例如 `app-user`）和最小权限集；
2. seed 到 `sys_role`/`sys_role_permission`（旧账号隔离维度='app'）；
3. 把 旧账号隔离维度 闸改成「app 旧账号隔离维度 授予默认角色」；
4. 再打开小程序注册。

在这之前，小程序只能登录「已存在的 app 用户」（且该用户必须有角色），无法自助注册新用户。
明天的联调如果只测已有账号，可以先绕过；要测真实首登，必须先做这一步。

### 5.6 建议的端点与契约

> 以下是建议，当前代码里不存在；命名可按仓库习惯调整。

| 建议端点                         | 用途                                     | 鉴权                    | 关键点                                                                                   |
| -------------------------------- | ---------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| `POST /auth/wechat/phone-login`  | 手机号 code + 可选 `loginCode` 登录/注册 | 匿名                    | 一个事务里完成「换手机号 → 找/建 app 用户 → 绑 openid → 签发 token」；失败不留下半条绑定 |
| `POST /auth/wechat/bind`         | 已登录用户绑定微信                       | JWT                     | 必须带 `loginCode`；OpenID 已绑他人则冲突                                                |
| `POST /auth/wechat/unbind`       | 解绑微信                                 | JWT + 再验证            | 不能解绑最后一个登录方式（可复用 `assertCanUnbind` 口径）                                |
| `GET /auth/wechat/binding`       | 查询绑定状态                             | JWT                     | 只回绑定摘要，不回 openid 原文                                                           |
| `POST /auth/wechat/phone-change` | 换绑手机号                               | JWT + 实时手机号/双 OTP | 高风险；撤销旧会话并审计                                                                 |

契约侧：

- `packages/platform-any/contract/src/routes.ts` 增加 `AuthRoutes.WECHAT_*`；
- DTO 增加 `AuthWechatPhoneLoginDTO`（`phoneCode` 必填、`loginCode` 可选、`clientType` 由统一上下文解析）；
- `packages/generated/api-types` 重新生成（openapi-typescript），不要手写；
- `WalnutAdminConstDecoratorLogAuthType`（`packages/platform-any/contract/src/audit.ts`）增加
  `WECHAT`，并同步 `sys_log_auth.type` 的 DB CHECK 与 contract 快照；
- 如果复用 `sys_user_oauth`，同步 provider 枚举/CHECK/快照；如果走独立表，则不用动 OAuth 枚举。

### 5.7 端级白名单与策略

- 新微信登录端点：`assertEndpointClientAllowed(context, [ClientType.MINIAPP])`；
- 现有 `/auth/otp/send`、`/auth/otp/verify` 明确只允许 `admin-web`/`admin-desktop`
  （`apps/server/apps/api/src/modules/auth/modules/otp/otp.controller.ts`），**不要**为了小程序
  直接把 miniapp 加进去；要么新增小程序专用端点，要么在服务层复用 `OtpService` 的内部方法；
- 现有 OPAQUE 登录入口也不放行 miniapp（`apps/miniapp/src/api/auth.ts` 注释已说明）；小程序不要
  再走 OPAQUE；
- `app/miniapp` 策略默认 `require_sign=true`、`require_cap=false`、`require_device=true`；
  登录之后仍有签名链，登录方案要连同签名方案一起排期（见 `miniapp-login-research.md`）；
- `on_new_login='reject'` + `max_sessions=5`：如果小程序允许同账号多设备，评估是否改成
  `allow` 或 `replace`；这是产品策略，不是登录实现细节；
- `旧准入强制开关` / `AUTH_CLIENT_ENFORCE` 建议在生产开启，确保 40121 真正生效；关闭时只是
  观察日志，跨端 token 可能被放行。

### 5.8 不建议做的事

- 不要用 `wx.getUserProfile` / `wx.getUserInfo` / `<button open-type="userInfo">` 做登录或拿真实头像昵称。
- 不要把微信 `session_key` 回传客户端、落库明文或写日志。
- 不要在小程序里直接调 `api.weixin.qq.com`（官方明确不能配成服务器域名）。
- 不要用 OpenID/UnionID/昵称/头像自动合并账号。
- 不要把 admin 用户和 app 用户按手机号自动打通。
- 不要为了省事把 miniapp 加进 admin-only 的 OTP/OPAQUE 端点白名单。
- 不要用旧的 `encryptedData`/`iv` 写新登录链路。
- 不要把 RT 放 URL/query，或让前端把它拼进分享链接。

## 6. 不确定性与官方文档变更

以下点必须在落地前用真机/后台复核，不能只凭文档推断：

1. **`getUserProfile` 的文档滞后**：API 页仍存在并写「基础库 2.10.4 开始支持」，但官方隐私指引
   明确标「已回收」，公告也说返回匿名资料。以「已回收」为准；API 页存在不代表能力可用。
2. **基础库版本差异**：新手机号 code 方式从 2.21.2 起；隐私同意按钮与手机号组件的组合
   `open-type="getPhoneNumber|agreePrivacyAuthorization"` 从 2.32.3 起；低于这些版本的客户端
   行为可能不同。要么设最低基础库，要么做降级。
3. **快速验证不保证实时**：官方明确「平台会对号码进行验证，但不保证是实时验证」。如果业务要求
   「每次登录都实时验证」，必须用实时组件（0.04 元/次）或短信 OTP。
4. **UnionID 条件返回**：只有小程序绑定到微信开放平台账号才返回；绑定入口是
   `developers.weixin.qq.com/platform` →「我的业务 - 开放平台 - 绑定关系 - 小程序」，不是反过来。
   绑定后是否立即生效、是否需要重新 `wx.login`，以真机为准。
5. **`getuserphonenumber` 的可选 `openid` 校验**：当前文档已列出，但不同账号/接口版本可能行为
   不同；联调时先验证「openid 不匹配是否真的报错」，再决定是否强依赖。
6. **稳定版 token 与旧版隔离**：如果仓库其他系统还在用 `cgi-bin/token`，两套 token 互不影响；
   不要以为换了稳定版会把旧 token 顶掉，也不要两边混用。
7. **开发者工具与真机差异**：手机号组件、`chooseAvatar`、`input type="nickname"`、隐私弹窗在
   开发者工具上都可能是模拟行为；官方明确 `input` 在工具里是 Web 组件模拟，以真机为准。
8. **隐私弹窗**：官方弹窗与自定义弹窗的触发时机、拒绝后 10 秒内不重复弹的逻辑，可能随基础库
   变化；不要写死「一定弹/一定不弹」。
9. **地区/主体差异**：手机号组件境外主体仅部分国家/地区开放；免费规则只覆盖特定主体/类目；
   以小程序后台的实际资格为准。
10. **计费/额度**：体验额度、资源包、扣费节点以「微信公众平台-付费管理」为准；文档给的是
    标准单价，实际账单可能因活动/集采变化。
11. **本仓的 `旧准入强制开关` / `AUTH_CLIENT_ENFORCE`**：默认值取决于 env；测试环境可能
    只观察不拒绝。不要用测试环境的「能登录」推断生产行为。
12. **签名链**：`app/miniapp` 策略 `require_sign=true`；登录成功不等于业务 API 可用。签名方案
    仍是独立阻塞项，详见 `miniapp-login-research.md`。

## 7. 待真机 / 待后台配置清单

### 7.1 后台能力开关判定

| 能力              | 是否需要单独开通                | 判据                                                                                     |
| ----------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| 手机号快速验证    | 否（官方文档只写主体/认证门槛） | 非个人主体 + 已完成微信认证即可用；若后台看不到能力，先排查认证/主体，不要找「申请开关」 |
| 手机号实时验证    | 否（同上）                      | 同一组门槛；单价更高，按高风险场景选用                                                   |
| 用户信息/头像昵称 | 否                              | 用 `chooseAvatar` + `input type="nickname"`；在隐私指引里声明「收集你的昵称、头像」即可  |
| 隐私协议          | 是                              | 必须配置《小程序用户隐私保护指引》，否则手机号/头像组件会被禁用                          |
| 服务器域名        | 是                              | 必须登记后端 `https://` 域名；ICP 备案、不能 IP/localhost、不能 `api.weixin.qq.com`      |
| 业务域名          | 仅 web-view 需要                | 原生登录不需要；个人主体不支持 web-view                                                  |
| UnionID           | 是（可选）                      | 只有绑定微信开放平台账号后才返回；单小程序可不用                                         |

### 7.2 明天必须由用户手动完成

| 事项               | 后台入口                                                                      | 为什么必须                                  | 备注                                                                                        |
| ------------------ | ----------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 主体资格与微信认证 | 小程序后台 → 设置 → 基本信息 → 微信认证                                       | 手机号组件要求「非个人主体 + 已完成认证」   | 个人主体无法认证，也就无法用手机号组件；只能走短信 OTP/其他方案                             |
| 小程序备案         | 小程序后台首页「去备案」/ 设置 → 小程序备案                                   | 未备案不能发布上线；服务器域名要求 ICP 备案 | 五个环节：信息填写 → 平台初审 → 工信部短信核验 → 通管局审核 → 成功；短信核验 24 小时内完成  |
| 服务器域名         | 开发管理 → 开发设置 → 服务器域名                                              | 小程序只能请求已登记域名                    | 必须 HTTPS、ICP 备案、不能 IP/localhost；配了端口就只能用该端口；不能配 `api.weixin.qq.com` |
| 用户隐私保护指引   | 设置 → 服务内容声明 → 用户隐私保护指引                                        | 未声明手机号/头像昵称，对应组件直接禁用     | 声明「收集你的手机号」「收集你的昵称、头像」；填存储期限、联系方式；新增类型约 5 分钟后生效 |
| AppID/AppSecret    | 开发管理 → 开发设置                                                           | 服务端换 openid/手机号                      | AppSecret 只放服务端 env；如开 IP 白名单，加服务端出口 IP                                   |
| 手机号额度         | 微信公众平台 → 付费管理                                                       | 体验额度用完会 `1400001`                    | 每个小程序有体验额度；超出按 0.03/0.04 元每次成功计费                                       |
| UnionID（可选）    | `developers.weixin.qq.com/platform` → 我的业务 → 开放平台 → 绑定关系 → 小程序 | 跨小程序/公众号打通才需要                   | 单小程序可不用；绑定后 `code2Session` 才返回 unionid                                        |
| 业务域名（可选）   | 开发管理 → 开发设置 → 业务域名                                                | 只有 web-view 需要                          | 原生登录不需要；个人主体不支持 web-view                                                     |

### 7.3 真机验证

- [ ] 真机 `wx.login` → 服务端 `code2Session` 能拿到 openid；绑定开放平台后能拿到 unionid。
- [ ] 真机点 `<button open-type="getPhoneNumber">`，回调有 `e.detail.code`；服务端
      `getuserphonenumber` 能换到 `phone_info`；`watermark.appid` 正确。
- [ ] 传入错误 `openid` 时，`getuserphonenumber` 是否按文档报错；确认后再决定是否强依赖。
- [ ] `40029`（code 过期/已用）、`45011`（限流）、`1400001`（额度不足）在客户端有可区分提示。
- [ ] 基础库 2.32.3 以下/以上，隐私弹窗与
      `open-type="getPhoneNumber|agreePrivacyAuthorization"` 的行为；低版本降级是否正常。
- [ ] 未同意隐私协议时，手机号/头像/昵称组件是否被拦截；同意后是否恢复。
- [ ] `chooseAvatar` 返回临时路径后立即上传成功；内容安全不通过时是否不触发回调。
- [ ] `input type="nickname"` 在真机键盘上方是否出现微信昵称；未同意隐私时是否降级为普通 input；
      昵称被清空时表单是否给出提示。
- [ ] iOS/Android 各一台；开发者工具只做冒烟，不作为结论。
- [ ] 登录后刷新/登出：`x-refresh-token` + `x-device-id` 能轮换/撤销；40121-40124 的客户端
      行为符合预期。
- [ ] 同设备重复登录：`40109` 是否符合产品预期（复用/替换/并存）。

### 7.4 后台/运维验证

- [ ] 微信认证状态、小程序备案状态、服务器域名审核状态、隐私指引审核状态。
- [ ] 服务器 HTTPS 证书链完整、TLS 1.2+、域名与证书一致；没有用自签名证书。
- [ ] 服务端出口 IP 与后台 IP 白名单一致；`stable_token` 能正常获取。
- [ ] 手机号体验额度/资源包余量；扣费告警。
- [ ] AppSecret 只在服务端 env；日志/构建产物/客户端包中没有。
- [ ] `api.weixin.qq.com` 没有出现在小程序服务器域名里。

### 7.5 仓库侧验证

- [ ] app 旧账号隔离维度 默认角色/权限已 seed；`getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser`
      的 旧账号隔离维度 闸已按「授予 app 默认角色」改造；否则首登 40108。
- [ ] `sys_user_identity` 增加 `(type, purpose, value_hash)` 的部分唯一索引或等效并发保护。
- [ ] 新微信端点白名单只放 `miniapp`；OTP/OPAQUE 仍保持 admin-only。
- [ ] `WalnutAdminConstDecoratorLogAuthType` 增加 `WECHAT`，DB CHECK/快照同步。
- [ ] `AuthRoutes.WECHAT_*`、DTO、`packages/generated/api-types` 重新生成。
- [ ] `旧准入强制开关`/`AUTH_CLIENT_ENFORCE` 在生产开启；40121 路径有集成测试。
- [ ] `app/miniapp` 策略的 `on_new_login`/`max_sessions` 已按产品拍板。
- [ ] 签名链方案已排期（`require_sign=true`）；不要把登录当成全部。

## 8. 参考来源

> 检索日期：**2026-12-11**。以下均为 `weixin.qq.com` 官方域名；「最后编辑」取自页面标注。

### 8.1 登录与手机号

| 主题                       | 官方链接                                                                                                     | 最后编辑   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| 小程序登录                 | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html>                         | 2026-06-16 |
| `wx.login`                 | <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html>                          | 未标注     |
| `wx.checkSession`          | <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.checkSession.html>                   | 未标注     |
| `code2Session`             | <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html>               | 2026-07-04 |
| 手机号快速验证组件         | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html>                | 2026-09-03 |
| 手机号实时验证组件         | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getRealtimePhoneNumber.html>        | 2026-09-03 |
| 获取手机号（服务端）       | <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html> | 2026-07-13 |
| 旧版手机号组件（兼容参考） | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/deprecatedGetPhoneNumber.html>      | 未标注     |
| 头像昵称填写               | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/userProfile.html>                   | 2026-06-16 |
| `wx.getUserProfile`        | <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/user-info/wx.getUserProfile.html>             | 未标注     |
| `wx.getUserInfo`           | <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/user-info/wx.getUserInfo.html>                | 未标注     |
| UnionID 机制说明           | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html>                      | 2026-06-16 |

### 8.2 隐私与授权

| 主题                           | 官方链接                                                                                         | 最后编辑   |
| ------------------------------ | ------------------------------------------------------------------------------------------------ | ---------- |
| 小程序隐私协议开发指南         | <https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/PrivacyAuthorize.html>  | 2026-07-28 |
| 用户隐私保护指引填写说明       | <https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/>                       | 2026-07-28 |
| 小程序用户隐私保护指引内容介绍 | <https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html> | 2026-07-28 |
| 授权                           | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/authorize.html>         | 未标注     |
| 开放数据校验与解密             | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/signature.html>         | 未标注     |

### 8.3 服务端凭据、网络与后台

| 主题                     | 官方链接                                                                                                    | 最后编辑   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------- |
| 获取稳定版接口调用凭据   | <https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getstableaccesstoken.html> | 2026-07-04 |
| 获取接口调用凭据（旧版） | <https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getaccesstoken.html>       | 未标注     |
| 网络（服务器域名）       | <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html>                           | 2026-08-21 |
| 业务域名                 | <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html>                            | 2026-07-23 |
| 微信小程序认证指引       | <https://developers.weixin.qq.com/miniprogram/product/renzheng.html>                                        | 2026-03-25 |
| 小程序备案操作指引       | <https://developers.weixin.qq.com/miniprogram/product/record/record_guidelines.html>                        | 2026-12-10 |
| 小程序备案常见问答       | <https://developers.weixin.qq.com/miniprogram/product/record/record_faq.html>                               | 2026-09-11 |

### 8.4 官方社区公告

| 主题                               | 链接                                                                                    | 说明                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 小程序用户头像昵称获取规则调整公告 | <https://developers.weixin.qq.com/community/develop/doc/00022c683e8a80b29bed2142b56c01> | 【官方社区公告】头像/昵称回收与 `chooseAvatar` 替代         |
| 用户信息接口调整说明               | <https://developers.weixin.qq.com/community/develop/doc/000cacfa20ce88df04cb468bc52801> | 【官方社区公告】`getUserInfo` → `getUserProfile` 的历史调整 |

### 8.5 仓库内证据文件

- `packages/platform-any/contract/src/client.ts`（`ClientType.MINIAPP`、旧账号隔离维度 映射、RT 通道判据）
- `packages/platform-any/contract/src/cookie.ts`（`x-device-id`、`x-refresh-token`、`x-client-type`）
- `packages/platform-any/contract/src/response-code.ts`（40121-40124）
- `packages/platform-any/contract/src/audit.ts`（登录日志类型枚举）
- `apps/server/libs/auth/src/modules/client/client-context.ts`（端上下文、白名单、RT body 判据）
- `apps/server/libs/auth/src/modules/shared/shared.service.ts`（`generateAuthTokens` 的 策略）
- `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`（AT 三方一致性、40121/40123）
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts`（RT header/body 轮换）
- `apps/server/apps/api/src/modules/auth/auth.controller.ts`（RT 登出）
- `apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts`（手机号身份加密/哈希/掩码）
- `apps/server/libs/identity/src/user_identity/shared/user_identity.shared.service.ts`（全局唯一检查）
- `apps/server/libs/identity/src/user_oauth/entity/user-oauth.entity.ts`（provider/唯一约束现状）
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts`（app 旧账号隔离维度 注册闸 40108）
- `apps/server/libs/auth/src/modules/otp/otp.controller.ts`（OTP 端点 admin-only 白名单）
- `apps/server/apps/api/migrations/1793440000000-MultiClientKernel.ts`（`app/miniapp` 策略种子）
- `apps/server/apps/api/migrations/1792922206018-InitSchema.ts`（`sys_user_identity` 索引现状）
- `apps/miniapp/src/api/auth.ts`（当前仅 OPAQUE；登录未对小程序开放）
- `apps/miniapp/src/api/device.ts`（设备登记与 `x-device-id`）
- `apps/miniapp/src/api/auth-token.ts`（AT/RT/deviceId 本地存储）
- `apps/miniapp/project.config.json`（当前 AppID：`wx9028775f9f42e6aa`，主体/认证状态需后台核对）
