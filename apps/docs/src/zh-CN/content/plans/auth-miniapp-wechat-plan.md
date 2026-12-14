# 小程序微信 Auth 子模块：调研与实施计划（2026-12）

> **2026-12-12 方向变更（优先于全文）**：不再依赖微信外部登录。微信手机号快速验证、
> 微信一键登录、openid 建号/绑定不再作为登录主路径；小程序登录改为**账号密码 + 手机验证码
>
> - 邮箱验证码**。本文件保留 Batch A/B 的历史实施与 Review 记录；微信后端代码保留但标记
>   legacy、默认关闭。新方向见 [App realm 登录计划](./auth-app-realm-otp-plan.md)（B2–B4 已落地）与
>   [自建扫码登录调研](../industry-research/self-built-qr-login-research.md)。

> **状态：历史计划（Batch A/B 已落地；微信链路 legacy / 默认关闭）· 2026-12-11 立项**。本计划保留
> 「调研事实、决策、批次、文件级改动、测试与验收」的实施与 Review 记录；不得再按本计划扩展微信入口。
>
> **权威边界**：批次拆分与验收口径以本篇为真源；微信接口事实以官方文档为准（本篇标注抓取日期）；
> 与代码冲突时以代码为准并回改本篇。
>
> **前置阅读**：[权限与认证路线图](../roadmap/auth.md)（R5）、
> [小程序账号登录技术方案调研](../industry-research/miniapp-login-research.md)、
> [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)（P1-8 / P3-3）、
> [小程序路线图](./miniapp-roadmap.md)。
>
> **一句话目标**：把「手机号为主凭证、微信一键/手机号快速验证优先、openid 只做绑定」落地为
> `app` realm 的登录子模块，并让小程序在**不绕过 Device/Sign** 的前提下完成
> 登录 → 刷新 → 权限 → 踢人 → 绝对过期闭环。

## 0. 状态、基线与范围

### 0.1 仓库基线

| 项           | 值                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------- |
| HEAD         | `fcbf6e3b`（2026-12-11 读取；工作区有并行 Agent 改动，本计划不改代码）                             |
| 后端内核     | realm / clientType / `auth_client_policy` / RT body·header·cookie 三通道 / 绝对 TTL / reuse 已落地 |
| 小程序       | weapp-vite + wevu 骨架、登录页、OPAQUE 四步实现、token store、设备登记、三层路由守卫、i18n / 主题  |
| 当前登录阻塞 | 小程序运行期无标准 `WebAssembly` / `crypto.subtle`；OPAQUE 不可用；OTP 入口只对 admin 端开放       |
| 微信相关代码 | 后端**完全没有**微信模块、配置、表或身份类型；只有 UA 白名单里的 `WeChat`（仅用于 Security guard） |
| 文档基线     | 调研篇（2026-12-10 定版）、路线图 R5、升级计划 P1-8 / P3-3 均把小程序真实登录列为待落地            |

### 0.2 已具备、可直接复用的内核能力

| 能力           | 现状                                                                                                      | 对本子模块的意义                                       |
| -------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 账号域         | `sys_user.realm`、`sys_role.realm`、`sys_menu.realm`；`clientType → realm` 映射在 contract                | 小程序固定 `app` realm，不与 admin 角色轴混用          |
| 端类型         | `ClientType.MINIAPP = 'miniapp'`；AT `ct`、RT 行 `client_type`、审计 `client_type` 已贯通                 | 登录入口只需声明 `clientType=miniapp`                  |
| 端策略         | `auth_client_policy` 已有 miniapp 种子行：`require_device=true`、`require_sign=true`、`require_cap=false` | 设备与签名必须保留；CAP 不在小程序上做 PoW             |
| RT 通道        | 浏览器 cookie；非浏览器 `x-refresh-token` / body.refreshToken；登录响应体对非浏览器端回 `refreshToken`    | 小程序可直接复用，不需要 cookie jar                    |
| 会话/撤销      | `AUTH:SESSIONS`、按 sid 踢、全端登出、绝对 TTL、reuse detection、40101/40102/40121-40124                  | 登录后闭环已有服务端语义                               |
| 身份           | `sys_user_identity`（phoneNumber / emailAddress / password，AES-GCM + HMAC 查找）                         | 手机号直接复用 phoneNumber 身份，不新造身份类型        |
| OAuth 绑定     | `sys_user_oauth`（provider/provider_id，CHECK 只含 google/gitee/github）                                  | **不建议**塞微信；见 §2.2                              |
| 授权           | `AuthorizationProvider` + 权限覆盖门禁；app realm 菜单可为空但角色必须存在                                | 新用户必须授予 app realm 默认角色，不能零角色签发会话  |
| 登录链系统通道 | OTP / OAuth / Google 的 controller 用 `@WalnutAdminDecoratorDataScopeSystemChannel()`                     | 微信登录链同样在 ALS 之前读写 `sys_user`，必须同款声明 |

### 0.3 当前缺口（本计划要补的）

1. **后端没有微信 API 客户端**：code2Session、stable access_token、getPhoneNumber、错误映射都没有。
2. **没有 openid/unionid 绑定载体**：`sys_user_oauth` 的 CHECK 与语义都不适合微信。
3. **app realm 自助注册被受控拒绝**：`getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser`
   在**建号之前**对非 admin realm 抛 40108；没有 app 默认角色。
4. **小程序没有微信登录入口**：登录页只有 OPAQUE 表单；没有 `wx.login` / `getPhoneNumber`。
5. **签名通道没有原生端分支**：SignGuard 只认 cookie + RSA/AES/SIGN_TICKET，原生端不能签名。
6. **敏感操作 step-up 没有小程序通道**：SensitiveGuard 只读 DEVICE_ID cookie。
7. **真实凭证未验证**：见 §0.4。

### 0.4 环境凭证事实（重要）

- `apps/server/env-local/.env.development` 里**已经存在** `WECHAT_MINIAPP_APPID` 与
  `WECHAT_MINIAPP_SECRET` 两项；AppID 与 `apps/miniapp/project.config.json` 的
  `wx9028775f9f42e6aa` 一致，Secret 非空但**来源与有效性未验证**。
- `apps/server/env-encrypted/` 的三份密文里**没有**这两个键；也就是说它们目前只在本机
  `env-local`，不是随仓库发布的配置。
- 因此本计划把 Secret 当作「**待提供/待验证**」：mock 测试必须不依赖它；真实 smoke 在
  非空时执行、为空时 skip；Secret 无效时 smoke **失败并给出可定位的微信 errcode**，不伪造成功。
- Secret 只允许出现在 `env-local` / CI Secret / 运行环境变量；不得进仓库、日志、截图、
  命令行历史或 smoke 报告原文。报告只记录 `SHA-256(secret)` 前 8 位作为指纹。

### 0.5 范围

**In scope（本计划）**

- 微信 `wx.login` → code2Session → openid/unionid；手机号快速验证 code → 手机号。
- app realm 用户 + 手机号 identity + `sys_user_wechat` 绑定；默认 app 角色。
- 登录、绑定、解绑、手机号换绑；敏感操作 step-up（新手机号 quick-verify code）。
- 小程序端登录 UI、API 模块、RT/签名凭证存储、错误映射。
- miniapp 签名通道（per-session signKey + HMAC-SHA256），保证**不能无签名放行**。
- mock 测试、真实凭证 smoke、真机联调清单、文档与留痕。

**Out of scope（本计划不做）**

- OPAQUE-on-WXWebAssembly、小程序独立密码 / 微信安全键盘 SM2、web-view H5 桥。
- mobile-app 的 OPAQUE 原生模块与安全存储。
- 多小程序（多 AppID）的产品化运营、unionid 跨应用合并的完整产品规则。
- admin 侧微信绑定管理 UI、账号合并审批流。
- 微信头像昵称、开放数据解密、订阅消息、支付。
- 把 OTP 开放给 app realm（若手机号快速验证不可用，另立计划）。

### 0.6 决策摘要（推荐默认，需拍板项见 §12）

| 编号    | 决策                    | 推荐默认                                                                 |
| ------- | ----------------------- | ------------------------------------------------------------------------ |
| D-MP-1  | openid 已绑定用户的登录 | 允许 `wx.login` 直接签发会话；**未绑定 openid 绝不建号**                 |
| D-MP-2  | 绑定表                  | **新增 `sys_user_wechat`**，不复用 `sys_user_oauth`                      |
| D-MP-3  | 默认角色                | app realm 新用户授予 `app-user`（dataScope=SELF，无菜单授权）            |
| D-MP-4  | 签名通道                | per-session `signKey` + HMAC-SHA256；**不做 SignFree**                   |
| D-MP-5  | 冲突处理                | 不自动合并；openid/phone 冲突 40133，跨 realm 冲突 40136                 |
| D-MP-6  | 小程序新登录策略        | `on_new_login=replace`、`replace_scope=same_client`（避免 40109 死锁）   |
| D-MP-7  | 新用户注册              | `newUserSignup=1`（仅 app realm，手机号由微信验证）；`authEnable` 默认 0 |
| D-MP-8  | unionid                 | 仅做**无歧义**的二次归并提示；不单独建号、不单独登录                     |
| D-MP-9  | 手机号换绑 step-up      | 新手机号 quick-verify code + 已绑定 openid 的 `wx.login` code            |
| D-MP-10 | 小程序会话绝对上限      | 沿用 app realm 默认 30 天；按端策略可调，不另设                          |

## 1. 微信事实基线（as-of 2026-12-11）

> 口径：以下事实来自微信官方文档页面（2026-12-11 抓取/阅读）。微信会改接口与限额，实施前
> 必须按链接复核；不要把本篇当永久事实库。

### 1.1 `wx.login` → code2Session

官方流程：

1. 小程序调用 `wx.login()` 获取临时登录凭证 `code`；**code 有效期 5 分钟、只能使用一次**。
2. 开发者服务器调用 `auth.code2Session`：

```text
GET https://api.weixin.qq.com/sns/jscode2session
  ?appid=APPID
  &secret=SECRET
  &js_code=JS_CODE
  &grant_type=authorization_code
```

3. 成功返回 `openid`、`session_key`，绑定开放平台时另有 `unionid`；失败返回 `errcode` / `errmsg`。

官方错误码（该接口页面列出的全集）：

| errcode | 含义                   | 处理口径                               |
| ------- | ---------------------- | -------------------------------------- |
| -1      | system error           | 上游繁忙；服务端 50302，客户端退避重试 |
| 40029   | code 无效              | 40131；客户端重新 `wx.login`           |
| 40226   | code blocked（高风险） | 40132；提示用户走人工/客服，不自动重试 |
| 45011   | API 调用太频繁         | 42901；按 `Retry-After` 退避           |

**安全边界**：`session_key` 是对用户数据加密签名的密钥，**不得下发到小程序，也不得对外提供**；
服务端只应在 code2Session 的调用栈内使用它，随后丢弃。`code` 一次性由微信保证，但服务端仍要
做「失败可重试、成功不重复消费」的幂等与限流。

官方页面：

- <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html>
- <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html>
- <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html>

### 1.2 手机号快速验证（新版 code 换取）

官方流程（基础库 **2.21.2** 起的新方式）：

1. 页面放 `<button open-type="getPhoneNumber" bindgetphonenumber="...">`；
2. 用户同意后回调 `e.detail.code`（动态令牌）、`e.detail.errMsg`、失败时 `e.detail.errno`；
3. 小程序把 `code` 传到开发者后台；
4. 服务端调用：

```text
POST https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=ACCESS_TOKEN
Body: { "code": "<phone code>", "openid": "<optional openid>" }
```

5. 返回 `phone_info.phoneNumber` / `purePhoneNumber` / `countryCode` / `watermark.{timestamp,appid}`；
6. `code` **5 分钟有效、只能消费一次**；与 `wx.login` 的 code **不能混用**。

关键事实：

| 事实          | 官方口径                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| 旧方式        | `encryptedData` + `iv` 仍可用，但官方建议新方式；新方式不再需要先调 `wx.login`                       |
| 前置条件      | **非个人主体，且完成微信认证**的小程序；境外主体仅部分国家/地区开放                                  |
| 收费          | 自 2023-08-28 起，每次组件调用成功 **0.03 元**；每个小程序 **1000 次体验额度**（正式/体验/开发共用） |
| 免费类别      | 政府、非营利组织、事业单位（政务民生类目）、公立医疗机构、学历教育（学校）等符合条件的小程序         |
| 额度不足      | 组件回调 `e.detail.errno === 1400001`；用户侧默认半屏提示，可关 `phone-number-no-quota-toast`        |
| 扣费节点      | 开发者收到 `bindgetphonenumber` 的 success 回调时扣费                                                |
| 服务端错误码  | -1 / 40013 / 40029 / 45011（该接口页面列出的全集）                                                   |
| 可选 `openid` | 请求体可带 `openid`，服务端会校验 code 与 openid 的绑定关系，不匹配时报错                            |
| 水印          | 响应带 `watermark.appid`，服务端必须校验它等于本部署的 AppID                                         |

官方页面：

- <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html>
- <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html>

### 1.3 access_token（stable_token）

手机号换取需要 `access_token`。官方推荐 `getStableAccessToken`：

```text
POST https://api.weixin.qq.com/cgi-bin/stable_token
Body: { "grant_type": "client_credential", "appid": "APPID", "secret": "APPSECRET", "force_refresh": false }
```

事实：

- `expires_in` 约 7200 秒；普通模式下有效期内重复调用不会刷新 token；平台会提前约 5 分钟更新。
- 调用频率限制：**1 万次/分钟、50 万次/天**；强制刷新模式每天 20 次且间隔 ≥30 秒。
- 与旧 `GET /cgi-bin/token` 的 token **互相隔离**；本计划只用 stable_token 普通模式，不用 force refresh。
- 服务端缓存 key 至少保留 512 字符；本计划缓存 `access_token` 原文（Redis，TTL = `expires_in - 300`）。

官方页面：<https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getstableaccesstoken.html>

### 1.4 openid / unionid / session_key 的边界

| 标识          | 作用域                                     | 本计划用法                                                          |
| ------------- | ------------------------------------------ | ------------------------------------------------------------------- |
| `openid`      | 用户在当前小程序内的唯一标识               | 绑定键：`(app_id, openid)` 唯一；**不单独建号、不单独作为账号主键** |
| `unionid`     | 同一微信开放平台账号下跨应用唯一（需绑定） | 可选二次归并提示；无歧义时才用于「同一微信用户的另一个小程序绑定」  |
| `session_key` | 微信会话密钥，用于解密/验签用户数据        | **不落库、不返回、不进日志**；只在 code2Session 调用栈内短暂存在    |

`unionid` 获取条件：小程序已绑定到微信开放平台账号；`wx.login` + code2Session 可直接拿到，
**无需用户额外授权**。未绑定开放平台时响应里没有 `unionid`，不能假设它一定存在。

官方页面：<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html>

### 1.5 频率、错误与真机限制

- **code2Session / getPhoneNumber**：官方未给固定 QPS 数值；以 45011 为准，服务端必须自行做
  IP + 设备 + openid/phone 维度限流。不要把「微信没限」当作「可以无限打」。
- **stable_token**：按 §1.3 的 1 万/分钟、50 万/天执行；失败时不要 force refresh 循环。
- **真机**：
  - DevTools 可以调 `wx.login`，但手机号组件在 DevTools 的行为与真机不完全一致；**手机号链路必须真机验收**。
  - 当前 `apps/miniapp/project.config.json` 的 `setting.urlCheck=false` 只用于开发期直连本机后端；
    真机 / 体验版 / 线上必须改回 `true`，并在微信后台登记 `request` 合法域名（HTTPS）。
  - 手机号组件需要用户隐私授权；隐私保护指引里必须声明「手机号」用途。用户拒绝时
    `errMsg` 形如 `getPhoneNumber:fail user deny`，客户端要能分支。
  - 若小程序后台开启了 IP 白名单，服务器出口 IP 必须加入；否则 stable_token / 手机号接口会失败。
  - AppSecret 只放服务端；怀疑泄露时在微信后台重置，并同步更新部署环境。

### 1.6 对本计划的硬约束

1. **手机号是主凭证**：新账号只能由「微信验证过的手机号」创建；openid 不能单独建号。
2. **openid 只做绑定**：未绑定 openid 的 `/login` 只能返回「需要手机号」+ 一次性 bindTicket，
   不得签发 AT/RT。
3. **session_key 不落库/不返回**：任何表、Redis 键、响应 DTO、日志都不出现它。
4. **一个 code 一次**：微信保证 code 一次性；服务端仍要做 bindTicket 一次性、nonce 一次性、
   RT 轮换/reuse 检测，防重放。
5. **不能无签名放行**：miniapp 业务请求必须走签名通道；`require_sign=true` 不降级。
6. **手机号组件有主体/费用门槛**：若当前 AppID 是个人主体或未认证，手机号快速验证不可用；
   这是产品前置，不是代码能绕过的。

## 2. 账号模型

### 2.1 账号域与身份分层

```text
sys_user (realm='app')
  ├─ sys_user_identity (type='phoneNumber', purpose='login')  ← 主凭证；AES-GCM 密文 + HMAC 查找
  ├─ sys_user_wechat   (app_id + openid + unionid?)           ← 微信绑定；只做绑定
  └─ sys_user_role     (role='app-user')                      ← app 默认角色；不能零角色
```

规则：

1. **realm 由 clientType 推导**（历史口径；K7a 起改为账号 `user.realm` + 载体 / 通道允许域）：
   `miniapp → app`；微信模块不接受 admin realm 的登录入口。
2. **phone 是主凭证**：`sys_user_identity` 的 phoneNumber/login 行是账号归属的唯一权威。
3. **openid 是绑定**：一个 openid 只能绑定一个 app 用户；一个 app 用户可以绑定多个 openid
   （同一手机号多微信），但每个 `(app_id, openid)` 只能出现一次。
4. **unionid 是提示**：同一开放平台下同一微信用户的另一个小程序 openid，可作为「归并到同一
   app 用户」的辅助证据；必须在无歧义时才使用，不能单独建号或单独登录。
5. **admin realm 不参与**：admin 用户的 phone identity 不能被小程序登录复用；跨 realm 冲突
   返回 40136，不做自动桥接。

### 2.2 表选型：新增 `sys_user_wechat`（推荐）

| 方案                   | 结论       | 理由                                                                                                                                                                                                                                      |
| ---------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 复用 `sys_user_oauth`  | **不推荐** | ① CHECK 只允许 google/gitee/github，扩值需要改约束；② 没有 `app_id` / `unionid` / `last_login_at`；③ `(user_id, provider)` 一对一 upsert 语义与「一手机号多微信」冲突；④ 把 `provider_id` 拼成 `appid:openid` 是隐式编码，查询/索引都别扭 |
| 新增 `sys_user_wechat` | **推荐**   | 显式 `app_id` / `openid` / `unionid`；`(app_id, openid)` 唯一；`user_id` 普通索引；支持多 AppID 演进；与 OAuth 的邮箱/IdP 语义解耦                                                                                                        |

**不新增 `sys_user_identity` 的 type 值**：微信不是「身份类型」，而是「绑定」；手机号继续用
phoneNumber，openid 放新表。这样不需要改 `ck_user_identity_type`。

### 2.3 表结构（DDL 设计稿）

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

**刻意不建 `session_key` 列**（含密文列）：本计划不消费它；未来若做 `encryptedData` 解密，
另立表/另立密钥设计，不要在本表加列。

### 2.4 手机号 identity 规范化

微信返回 `phone_info`：

- `countryCode`：区号（如 `86`）；
- `purePhoneNumber`：不带区号；
- `phoneNumber`：带区号（国外号码）。

本计划统一规范化为「**登录查找键**」：

| 场景    | 规范化值                          |
| ------- | --------------------------------- |
| `86`    | `purePhoneNumber`（11 位）        |
| 非 `86` | `+{countryCode}{purePhoneNumber}` |

落地要求：

1. 用规范化值调用 `SysUserIdentitySharedService.prepareIdentityValue` 生成 `value`（AES-GCM）、
   `valueHash`（HMAC）、`maskedValue`。
2. 写入 `sys_user_identity` 时 `type='phoneNumber'`、`purpose='login'`、`verified=true`、
   `verifiedAt=now`、`isPrimary=true`、`status=true`；`metadata` 只放
   `{ source: 'wechat-miniapp', appId, countryCode }`（不含明文手机号）。
3. **查重**：`findByValueHash(type='phoneNumber', purpose='login', hash)`；同时用
   `pg_advisory_xact_lock(hashtextextended(hash, 0))` 串行化「查 → 建/绑」窗口，防并发双建。
4. **唯一性加固（建议，风险登记）**：现有 `idx_identity_type_hash` 不是唯一索引，理论上同一
   手机号可挂在两个用户上。Batch A 先做只读审计；若审计干净，追加部分唯一索引
   `(type, value_hash) WHERE purpose='login' AND type IN ('phoneNumber','emailAddress')`。
   审计有重复时**不要**加索引，先清理/登记。

### 2.5 默认角色 / 权限集

新增 app realm 角色（固定 UUID，建议由仓库 uuid5 规则派生）：

```sql
INSERT INTO sys_role (id, role_name, realm, description, sort_order, status, data_scope)
VALUES ('<app-user-role-uuid>', 'app-user', 'app', '小程序默认用户', 0, true, 5)
ON CONFLICT (realm, role_name) DO NOTHING;
```

约定：

- `data_scope=5`（SELF）：app 用户只能看自己的数据；不继承 admin 的 visitor/admin 角色。
- **不授予任何 `sys_menu`**：小程序导航由 `apps/miniapp/src/app-page-registry.ts` 的构建期
  registry 决定（方案 C），app realm 菜单可以为空；`checkUserAndRoleStatus` 只要求角色存在且
  启用，不会因零菜单拒绝登录。
- 后续新增 app realm 权限码时，按 `sys_menu`（realm='app'）+ `sys_role_menu` 授予，不走 admin
  的菜单树。
- 不要把 `app-user` 加进 contract 的 `Role`：那是 admin UI 的内置角色集合；app 默认角色用
  server-only 常量（`WalnutAdminConstAppRealmDefaultRole`）。

### 2.6 合并 / 冲突规则

| 场景                                       | 规则                                                                                 | 错误码              |
| ------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------- |
| openid 已绑定 + 手机号属于同一用户         | 正常登录                                                                             | —                   |
| openid 未绑定 + 手机号属于 **app** 用户    | 把 openid 绑定到该用户；登录                                                         | —                   |
| openid 未绑定 + 手机号全新                 | 建 app 用户 + phone identity + openid 绑定 + `app-user` 角色（需 `newUserSignup=1`） | 40108（关闭注册时） |
| openid 未绑定 + 手机号属于 **admin** 用户  | **拒绝**；不跨 realm 自动合并                                                        | 40136               |
| openid 已绑定用户 A + 手机号属于用户 B     | **拒绝**；不自动换绑/合并                                                            | 40133               |
| openid 已绑定用户 A + 手机号全新           | **拒绝**；提示走「换绑手机号」流程                                                   | 40133               |
| 同一手机号已有多个 identity 行             | 数据完整性错误；不自动选一个；告警                                                   | 50001               |
| unionid 指向用户 A，phone 指向用户 B       | **拒绝**；记录摘要；不自动合并                                                       | 40133               |
| unionid 指向用户 A（唯一），phone 全新     | 可把 phone 绑到 A（仅 app realm）；否则按「phone 是主凭证」建新号并记录 unionid 歧义 | 40133 / —           |
| unionid 指向多个用户                       | **拒绝**；告警                                                                       | 40133               |
| 用户被禁用 / 角色全停用                    | **拒绝**                                                                             | 40104               |
| 手机号属于同一用户但 openid 已绑另一个用户 | 拒绝                                                                                 | 40133               |

**原则**：自动合并只做「同一个人的确定证据」——手机号。openid/unionid 只做绑定提示；任何
「A 的证据指向 B」都拒绝并留痕，不做静默搬家。

### 2.7 与现有 OTP / OPAQUE / Google / OAuth 的优先级

| 通道               | realm         | 账号解析优先级                                                              | 与微信的关系                                   |
| ------------------ | ------------- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| OPAQUE             | admin         | 用户名 → password identity                                                  | 不参与 app realm；小程序不移植                 |
| OTP                | admin（当前） | phone/email identity → 自动注册（受开关）                                   | app realm 未开放；手机号 identity 可被微信复用 |
| Google             | admin         | Google sub 绑定 → 同邮箱复用 → 建号                                         | 不参与 app realm                               |
| GitHub / Gitee     | admin         | provider 绑定 → 邮箱占用拒绝 → 建号                                         | 不参与 app realm                               |
| **微信（本计划）** | **app**       | `(app_id, openid)` 绑定 → 规范化手机号 identity → unionid 无歧义提示 → 建号 | 手机号是唯一建号依据；openid 只绑定            |

**跨通道规则**：同一个手机号在 admin realm 已有 identity 时，app realm 不自动复用；返回 40136，
提示「该手机号已用于管理端账号，请使用管理端或联系管理员」。这是有意的账号域隔离，不是缺陷。

## 3. 接口、契约与数据表

### 3.1 端点总表

控制器建议落点：apps/server/apps/api/src/modules/auth/modules/wechat/wechat.controller.ts（建议新增），
类级 `@Controller(AuthRoutes.WECHAT)`、`@ApiTags('auth/wechat')`、
`@WalnutAdminDecoratorDataScopeSystemChannel()`。

| 方法 / 路径                       | 认证与守卫                                                           | 请求                                          | 响应                                                         | 主要错误码                                                            |
| --------------------------------- | -------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| `POST /auth/wechat/login`         | JwtFree + SignFree + CapFree；Device 必须；动态限流；AuthLog(WECHAT) | `{ code }`                                    | 已绑定：AT/RT/signKey；未绑定：`phone_required` + bindTicket | 40131 / 40132 / 40133 / 40136 / 40108 / 40104 / 42901 / 50302         |
| `POST /auth/wechat/phone`         | JwtFree + SignFree + CapFree；Device 必须；动态限流；AuthLog(WECHAT) | `{ phoneCode, bindTicket?, loginCode? }`      | `AuthSuccessDTO`（AT/RT/signKey）                            | 40131 / 40133 / 40134 / 40135 / 40136 / 40108 / 40104 / 42901 / 50302 |
| `POST /auth/wechat/bind`          | JWT + Device + Sign(miniapp)；step-up；AuthLog(WECHAT)               | `{ loginCode, phoneCode }`                    | 绑定状态                                                     | 40131 / 40133 / 40136 / 40104                                         |
| `POST /auth/wechat/unbind`        | JWT + Device + Sign(miniapp)；step-up；AuthLog(WECHAT)               | `{ phoneCode }`                               | `boolean`                                                    | 40131 / 40133 / 40104                                                 |
| `POST /auth/wechat/phone/change`  | JWT + Device + Sign(miniapp)；step-up；AuthLog(WECHAT)               | `{ newPhoneCode, loginCode?, oldPhoneCode? }` | `AuthSuccessDTO`（新 AT/RT/signKey）                         | 40131 / 40133 / 40108 / 40104                                         |
| `GET /auth/wechat/status`         | JWT + Device + Sign(miniapp)                                         | —                                             | 绑定状态（masked）                                           | 40101                                                                 |
| `POST /security/sign/miniapp/key` | JWT + Device；SignFree（尚无 signKey 时签发）                        | —                                             | `{ signKey, signKeyId, expiresAt }`                          | 40101 / 40122 / 50302                                                 |

守卫说明：

- `@WalnutAdminGuardSignFree()` / `@WalnutAdminGuardCapFree()` **只加在登录/绑定票据端点**；
  业务端点不加，miniapp 策略 `require_sign=true` 继续生效。
- `@WalnutAdminGuardJwtFree()` 加在 `/login`、`/phone`；其余需要 AT。
- 所有写端点 `@WalnutTx()`；controller 级 `@WalnutAdminDecoratorDataScopeSystemChannel()`。
- 动态限流用 `@WalnutAdminDecoratorThrottle(WechatSettingService)`（`getThrottleLimit` /
  `getThrottleTtl`），与 OTP 的 `OtpDecoratorThrottle` 同款；不要只依赖全局 IP 限流。
- `@WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.WECHAT)` 加在
  login/phone/bind/unbind/phone-change；`sys_log_auth.type` 增加 `wechat` 值（迁移改 CHECK）。

### 3.2 首次登录 / 首绑流程

```mermaid
sequenceDiagram
    participant MP as 小程序
    participant API as Walnut API
    participant WX as 微信服务端
    participant DB as PostgreSQL / Redis

    MP->>MP: wx.login() 取 code
    MP->>API: POST /auth/wechat/login { code }
    API->>WX: GET /sns/jscode2session
    WX-->>API: openid + session_key + unionid?
    API->>API: 丢弃 session_key（不落库/不返回/不记日志）
    API->>DB: 查 sys_user_wechat(app_id, openid)

    alt openid 已绑定
        API->>DB: 查用户 / 校验 status + 角色
        API->>DB: 生成会话 + RT + signKey
        API-->>MP: AT + RT + signKey + clientType=miniapp
    else openid 未绑定
        API->>DB: 写 bindTicket（SHA-256, TTL 300s, 绑定 deviceId + openid）
        API-->>MP: { status: "phone_required", bindTicket, expiresIn: 300 }
        MP->>MP: 用户点手机号按钮（open-type=getPhoneNumber）
        MP->>API: POST /auth/wechat/phone { phoneCode, bindTicket }
        API->>DB: GETDEL bindTicket（一次性）
        API->>WX: POST /wxa/business/getuserphonenumber { code, openid }
        WX-->>API: phone_info + watermark.appid
        API->>API: 校验 watermark.appid == 配置 AppID
        API->>DB: 规范化手机号 → 查 identity
        alt 手机号属于 app 用户
            API->>DB: 绑定 openid 到该用户
        else 手机号全新且 newUserSignup=1
            API->>DB: 建 app 用户 + phone identity + openid + app-user 角色
        else 手机号属于 admin 用户 / 冲突
            API-->>MP: 40133 / 40136
        end
        API->>DB: 生成会话 + RT + signKey
        API-->>MP: AT + RT + signKey + clientType=miniapp
    end
```

实现要点：

1. `/login` 未绑定**不建号**；只写 bindTicket。bindTicket 值只存 SHA-256（Redis），
   TTL 300 秒，绑定 `appId + openid + unionid? + deviceId + clientType`；消费用 `GETDEL` 原子一次。
2. `/phone` 必须提供 `bindTicket` 或 `loginCode` 之一（二选一）；两者都给时以 `bindTicket`
   为准并校验 openid 一致。`loginCode` 直接换取 openid，适合「用户很快点了手机号按钮」的短路径。
3. 调 `getuserphonenumber` 时带 `openid`（官方可选参数），让微信校验 code 与 openid 的绑定关系；
   服务端再校验 `watermark.appid === 配置 AppID`。
4. 手机号规范化、identity 写入、openid 绑定、用户创建、角色授予必须在**同一个 PG 事务**里；
   事务内先取 `pg_advisory_xact_lock(hashtextextended(phoneHash, 0))` 防并发双建。
5. 事务成功后调用 `AuthSharedService.generateAuthTokens(payload, deviceId, em, undefined, clientContext)`；
   `clientContext = { clientType: MINIAPP, realm: APP, isBrowser: false, declared: true }`。
6. 响应体对非浏览器端回 `refreshToken`（jti）、`clientType`、`signKey`；`sessionKey` 是
   **应用会话密钥**（`authSessionKey`），不是微信 `session_key`。DTO 描述里要写清这一点。

### 3.3 已绑定用户的返回登录

```mermaid
sequenceDiagram
    participant MP as 小程序
    participant API as Walnut API
    participant WX as 微信服务端

    MP->>MP: wx.login() 取 code
    MP->>API: POST /auth/wechat/login { code }
    API->>WX: code2Session
    WX-->>API: openid
    API->>API: 查绑定 + 用户 status + app 角色
    API-->>MP: AT + RT + signKey
    MP->>API: POST /security/sign/miniapp/key（若响应未带 signKey 或丢失）
    API-->>MP: 新 signKey（hash-only 存储）
```

- 已绑定 openid 的用户**不需要每次再付 0.03 元手机号费用**；手机号只在首绑/换绑/解绑 step-up 时使用。
- 这是 D-MP-1 的推荐默认：openid 已绑定到「手机号已验证的 app 账号」，所以它不是「唯一登录凭证」；
  未绑定 openid 仍然不能建号/登录。

### 3.4 绑定 / 解绑 / 手机号换绑

| 操作        | 前置                             | 服务端动作                                                                  | 会话影响                                       |
| ----------- | -------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| 绑定 openid | 已登录 + 当前手机号 quick-verify | code2Session 取新 openid → 若已被他人绑定 40133；否则插入 `sys_user_wechat` | 当前会话保留；可选返回新 AT/RT                 |
| 解绑 openid | 已登录 + 当前手机号 quick-verify | 删除该 `(app_id, openid)` 行；审计事件                                      | **撤销该用户全部会话**（防被绑定的微信继续用） |
| 换绑手机号  | 已登录 + 新手机号 quick-verify   | 规范化 → 查重 → 更新 phone identity；若新号属于他人 40133                   | 全端下线后为当前设备签发新 AT/RT/signKey       |

Step-up 口径（D-MP-9）：

- 绑定/解绑：必须提供**当前账号手机号**的 `phoneCode`（微信 quick-verify 一次，0.03 元）；
  绑定另外提供 `loginCode`（要绑的微信）。
- 换绑：必须提供**新手机号**的 `phoneCode`；另外提供以下之一：
  - `loginCode` 且其 openid 已绑定当前用户（证明微信侧身份）；
  - `oldPhoneCode`（当前手机号 quick-verify，证明旧号控制权）。
- 不满足 step-up 返回 40134 / 40131；不要用 cookie-based `SensitiveGuard`（它只读 DEVICE_ID
  cookie，小程序永远过不了），本批也不改它的语义。

### 3.5 刷新 / 踢人 / 绝对过期

```mermaid
sequenceDiagram
    participant MP as 小程序
    participant API as Walnut API
    participant PG as PostgreSQL
    participant Redis as Redis

    MP->>API: POST /auth/refresh（x-refresh-token + x-device-id + x-client-type）
    API->>PG: 校验 RT 行（client_type=miniapp）
    API->>Redis: 校验会话存在 + 绝对上限
    API->>API: 轮换 RT（旧行 revoked=rotate）
    API-->>MP: 新 AT + 新 RT（body）
    Note over API: 旧 RT 在宽限期外重放 → 40124 + 撤销该设备会话
    Note over API: 绝对上限到点 → 40123 + 撤销该设备 RT/会话
```

踢人/全端登出复用现有 `/auth/sessions/:sid` 与 `/auth/sessions/revoke-all`；小程序在
40101/40123/40124 时清 AT/RT/signKey 并回登录页（现有 axios 拦截器已实现大部分）。

### 3.6 契约新增

建议在 `packages/platform-any/contract/src/routes.ts` 增加：

```ts
export const AuthRoutes = {
  // ...existing
  WECHAT: '/auth/wechat',
  WECHAT_LOGIN: '/auth/wechat/login',
  WECHAT_PHONE: '/auth/wechat/phone',
  WECHAT_BIND: '/auth/wechat/bind',
  WECHAT_UNBIND: '/auth/wechat/unbind',
  WECHAT_PHONE_CHANGE: '/auth/wechat/phone/change',
  WECHAT_STATUS: '/auth/wechat/status',
} as const

export const SecurityRoutes = {
  // ...existing
  SIGN_MINIAPP_KEY: '/security/sign/miniapp/key',
} as const
```

> 实现时不要把上面两段整对象覆盖原文件；只追加键，并同步 `contract:routes` 快照。

`packages/platform-any/contract/src/response-code.ts` 增加：

```ts
export const WalnutAdminConstAppResponseCode = {
  // ...existing
  UNAUTHORIZED_WECHAT_CODE_INVALID: 40131,
  UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED: 40132,
  UNAUTHORIZED_WECHAT_BINDING_CONFLICT: 40133,
  UNAUTHORIZED_WECHAT_PHONE_REQUIRED: 40134,
  UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID: 40135,
  UNAUTHORIZED_WECHAT_REALM_CONFLICT: 40136,
} as const
```

`packages/platform-any/contract/src/audit.ts` 的登录类型增加：

```ts
export const WalnutAdminConstDecoratorLogAuthType = {
  // ...existing
  WECHAT: 'wechat',
} as const
```

`packages/platform-any/utils-core/src/sign-raw.ts` 增加：

```ts
/** 小程序签名通道的固定 UA 段：不依赖 wx.request 与 renderer UA 的一致性 */
export const MINIAPP_SIGN_UA = 'walnut-miniapp'
```

（`buildSignRaw` 原文规则不变；小程序侧与服务端都传 `ua: MINIAPP_SIGN_UA`。）

### 3.7 错误码与微信错误码映射

| 内部码 | 常量名                                    | 含义                                        | 客户端动作                         |
| ------ | ----------------------------------------- | ------------------------------------------- | ---------------------------------- |
| 40131  | `UNAUTHORIZED_WECHAT_CODE_INVALID`        | 微信 code / 手机号 code 无效、过期、已使用  | 重新 `wx.login` / 重新点手机号按钮 |
| 40132  | `UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED`   | 微信拒绝（高风险 40226、风控拦截）          | 提示走客服/人工，不自动重试        |
| 40133  | `UNAUTHORIZED_WECHAT_BINDING_CONFLICT`    | openid / 手机号绑定冲突，需人工或换绑       | 展示冲突说明，引导换绑/客服        |
| 40134  | `UNAUTHORIZED_WECHAT_PHONE_REQUIRED`      | 需要手机号验证（未绑定 openid、缺 step-up） | 拉起手机号按钮 / 补 step-up        |
| 40135  | `UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID` | bindTicket 过期/已用/设备不符               | 重新走 `/login`                    |
| 40136  | `UNAUTHORIZED_WECHAT_REALM_CONFLICT`      | 手机号属于 admin realm 用户                 | 提示使用管理端 / 联系管理员        |

微信 errcode 映射：

| 微信 errcode         | 来源接口              | 内部处理                                                                  |
| -------------------- | --------------------- | ------------------------------------------------------------------------- |
| -1                   | code2Session / phone  | `WalnutAdminExceptionServiceUnavailableDependencyDown`（50302），退避重试 |
| 40029                | code2Session / phone  | 40131                                                                     |
| 40163                | code2Session（常见）  | 40131                                                                     |
| 40226                | code2Session          | 40132                                                                     |
| 45011                | code2Session / phone  | 42901，`meta.retryAfter` 按官方建议的下一分钟                             |
| 40013                | phone                 | 50302，记 error（appid 配置错误，不向用户暴露细节）                       |
| 40001 / 42001        | phone（access_token） | 刷新一次 access_token 后重试；仍失败 50302                                |
| 41002 / 40125        | stable_token / phone  | 50302，记 error（appid/secret 配置错误，绝不回显 secret）                 |
| 组件 `errno=1400001` | 手机号组件（客户端）  | 42901 / 40132；提示额度不足/稍后再试                                      |

**日志规则**：微信 `errmsg` 只能以摘要/枚举形式进日志；`code`、`secret`、`session_key`、
完整 `openid` / 手机号一律不进日志。axios 的请求错误可能带完整 URL（含 `secret` 查询参数），
`WechatApiService` 必须自己构造安全错误信息，**不要直接抛/记 axios error**。

### 3.8 DTO 与 OpenAPI

DTO 放在 app 的 wire 层（apps/server/apps/api/src/modules/auth/modules/wechat/dto/wechat.dto.ts，建议新增），
字段装饰器用 `@walnut-server/decorators/field`；**不要写 `?` / `!`**，可选性用
`validateOptions.optional`。

| DTO                             | 字段                                                                                                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthWechatLoginDTO`            | `code: string`                                                                                                                                                                           |
| `AuthWechatPhoneDTO`            | `phoneCode: string`；`bindTicket?: string`；`loginCode?: string`（二选一，运行时校验）                                                                                                   |
| `AuthWechatBindDTO`             | `loginCode: string`；`phoneCode: string`                                                                                                                                                 |
| `AuthWechatUnbindDTO`           | `phoneCode: string`                                                                                                                                                                      |
| `AuthWechatPhoneChangeDTO`      | `newPhoneCode: string`；`loginCode?: string`；`oldPhoneCode?: string`                                                                                                                    |
| `AuthWechatLoginResponseDTO`    | `status: 'bound'｜'phone_required'`；`bindTicket?`；`bindTicketExpiresIn?`；`accessToken?`；`sessionKey?`；`refreshToken?`；`clientType?`；`signKey?`；`signKeyId?`；`signKeyExpiresAt?` |
| `AuthWechatStatusResponseDTO`   | `bound: boolean`；`appId`；`openidMasked`；`unionidBound: boolean`；`phoneMasked`；`boundAt?`                                                                                            |
| `AuthMiniAppSignKeyResponseDTO` | `signKey: string`；`signKeyId: string`；`expiresAt: number`                                                                                                                              |

OpenAPI：

- 每个 handler 加 `@ApiWalnutOkResponse({ description, DTO })`；错误码在 description 里列出。
- `@ApiTags('auth/wechat')`；`SecurityRoutes.SIGN_MINIAPP_KEY` 归 `security/sign` 标签。
- 新增/变更后跑 `pnpm walnut openapi:check`（导出 + 生成 + git diff）；`packages/generated/api-types`
  重新生成，小程序与 admin 的 `AuthRoutes` 常量同步。
- 新 DTO 不要叫 `*DTOBase`（避免被 `dto-entity.drift.spec` 的 `DTOBase` 注册清单收走）；
  wire DTO 用 `*DTO` / `*ResponseDTO`。

### 3.9 迁移与种子

建议新增迁移：apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts（建议新增；编号以当时
最新迁移为准）。

迁移内容（按顺序，全部幂等/可回滚）：

1. `CREATE TABLE IF NOT EXISTS sys_user_wechat` + 索引（§2.3）。
2. `sys_log_auth` 的 `ck_log_auth_type` 增加 `'wechat'`（DROP + ADD；DOWN 恢复原值集）。
3. app 默认角色 `app-user`（固定 UUID；`ON CONFLICT (realm, role_name) DO NOTHING`）。
4. app 设置 `app.auth.wechat`（`ON CONFLICT (setting_key) DO NOTHING`）：
   `{"authEnable":0,"newUserSignup":1,"loginLimit":20,"loginTtl":60}`。
5. miniapp 端策略（可选，见 D-MP-6）：
   `UPDATE auth_client_policy SET on_new_login='replace', replace_scope='same_client' WHERE client_type='miniapp'`。
6. DOWN：删除设置/角色/表，恢复 CHECK；**不自动删用户/identity**（避免误删业务数据）。

种子同步：

- `apps/server/db/seed/sys_role.json` 增加 `app-user` 行（`realm: "app"`、`data_scope: 5`）。
- `apps/server/db/seed/app_setting.json` 增加 `app.auth.wechat` 行（值与迁移一致）。
- `apps/server/db/seed/README.md` 的「进了哪些表」判据不变；如新增说明，只写判据不写行数。
- 注意 seed 是「整行 upsert」：角色/设置行必须与迁移的固定 UUID、默认值一致，避免两套真源。

### 3.10 配置与环境变量

新增（全部可选，缺失时微信通道不可用但不影响服务启动）：

| 变量                          | 默认值                      | 说明                                                       |
| ----------------------------- | --------------------------- | ---------------------------------------------------------- |
| `WECHAT_MINIAPP_APPID`        | 空                          | 小程序 AppID（公开信息；与 project.config.json 对齐）      |
| `WECHAT_MINIAPP_SECRET`       | 空                          | AppSecret（**只放 env-local / CI Secret / 运行环境**）     |
| `WECHAT_MINIAPP_API_BASE_URL` | `https://api.weixin.qq.com` | 仅测试/沙箱覆盖；生产不要改                                |
| `WECHAT_MINIAPP_TIMEOUT_MS`   | `5000`                      | 出站 HTTP 超时                                             |
| `WECHAT_MINIAPP_SMOKE`        | 空                          | `1` = 允许真实凭证 smoke；空 = 有凭证也 skip（防误打生产） |

落地：

- `apps/server/libs/config/src/validation.ts`：加 `@IsOptional() @IsString()` 的四个变量（不要设成
  必填，避免没有微信部署启动失败）。
- `apps/server/libs/config/src/modules/auth.config.ts`：加 `wechat: { appId, secret, apiBaseUrl, timeoutMs }`。
- `apps/server/env-encrypted/.env.{development,stage,production}`：只加注释与空键/占位，
  用 `pnpm walnut encrypt-env` 产出密文；**不要把真实 Secret 提交**。
- 本机 `env-local` 已有值但未验证；Batch C 确认有效后，再决定是否写入加密模板（仍由部署环境覆盖）。

## 4. 安全档位

### 4.1 miniapp 端策略

| 维度       | 策略                                              | 说明                                                                       |
| ---------- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| Device     | `require_device=true`                             | 登录前 `POST /system/device/initial` 拿 `deviceId`；后续 `x-device-id`     |
| Sign       | `require_sign=true`                               | 见 §4.2；**不降级为 SignFree**                                             |
| CAP        | `require_cap=false`                               | 种子行已是 false；登录端点另加 `@CapFree`，避免匿名守卫按 admin-web 误判   |
| MFA        | `require_mfa=false`                               | app 用户默认不配置 MFA；若账号有 MFA，按账号级基线处理，小程序暂不提供因子 |
| Risk       | 认证前/后均参与；设备 id 用 `x-device-id` 兜底    | 建议 Batch A 顺手让 RiskGuard 在无 cookie 时读 header（不改变安全边界）    |
| Lock       | 设备锁仍按 cookie；小程序暂不覆盖                 | 登记为残余：app 用户锁屏策略不作用于小程序（不影响登录）                   |
| RT         | `refreshToken` body/header + 端侧存储             | 不用 cookie；绝对上限 30 天、滑动轮换、reuse detection                     |
| session    | 每设备一条现役 RT；`on_new_login=replace`（建议） | 避免同设备重登撞 40109；替换范围 `same_client`                             |
| 并发       | `max_sessions=5`（种子）                          | 超过策略由 `applyNewLoginPolicy` 处理                                      |
| shareToken | `false`                                           | 禁止跨端 token 混用                                                        |

### 4.2 miniapp 签名通道（D-MP-4）

**目标**：小程序业务请求不能裸奔；不移植 RSA 握手，也不 SignFree。

协议：

```text
请求头：
  X-Sign-Mode: miniapp
  X-Sign-Key-Id: <signKeyId>
  X-Sign: <hex(HMAC-SHA256(raw, signKey))>
  X-Nonce: <32 hex>
  X-Timestamp: <毫秒时间戳>
  x-device-id: <deviceId>
  x-client-type: miniapp

raw = buildSignRaw({
  method, path, query, body,
  timestamp, nonce,
  ua: MINIAPP_SIGN_UA,   // 固定常量，不用网络 UA
})
```

服务端：

1. SignGuard 在 `signFree` / Postman 判断之后，按 `resolveGuardRequestClientType(req)` 取端；
   非浏览器端（miniapp / mobile-app）走 native 分支，浏览器分支保持原样。
2. native 分支：
   - `deviceId = getWalnutAdminDeviceId(req)`（cookie 优先、header 回落；native 允许 header）。
   - 读 `X-Sign-Key-Id` → Redis `SECURITY:SIGN:MINIAPP:<keyId>`，值含 `userId / deviceId /
     sessionId / keyHash / expiresAt`；校验与 AT 的 `userId`、`sid`、deviceId 一致。
   - 时间戳 5 分钟窗口；nonce 复用现有 `SECURITY:SIGN:NONCE:<nonce>` 原子写入防重放。
   - `raw` 用 `buildSignRaw` + `MINIAPP_SIGN_UA`；`HMAC-SHA256(raw, signKey)` 与 `X-Sign`
     timing-safe 比较。
   - 失败一律 40112（签名无效）/ 40113（时间戳过期），**不回落浏览器分支**。
3. signKey 生命周期：
   - 登录/手机号登录成功时生成 32 字节随机 key；Redis 只存 SHA-256；
     返回 `signKey + signKeyId + expiresAt`（仅非浏览器 RT 行）。
   - TTL = min(刷新 TTL, 会话绝对上限)；刷新不轮换 signKey。
   - `POST /security/sign/miniapp/key`（JWT + Device + SignFree）可重发；要求当前会话有效。
   - 登出 / 踢人 / 全端登出 / 改手机号：按 `sessionId` 删除 signKey。
   - Redis 丢 key → 40112；客户端调重发端点或重新登录；**不允许**无签名继续。

客户端：

- `src/api/wechat-sign.ts`（建议新增）：`ensureSignKey()` 单飞、`buildMiniAppSignHeaders()`、
  `MINIAPP_SIGN_UA` 引用共享常量。
- HMAC-SHA256：优先用 `@noble/hashes`（catalog 钉版，体积小、审计充分）；若依赖/体积评估不通过，
  用本地纯 JS 实现 + Node `crypto.createHmac` 交叉测试向量。**不要用 `Math.random` 生成签名密钥**。
- `axios-client.ts` 的 request 拦截器：对非 SignFree 端点自动加签名头；登录/刷新/登出/设备登记/
  signKey 签发端点跳过。signKey 缺失时先 `ensureSignKey()`，失败则清会话回登录。
- nonce：`wx.getRandomValues` 优先；不可用时用时间戳 + 计数器兜底（nonce 不是秘密，只要求唯一）。

**为什么不用网络 UA**：调研篇 §4.4 已指出 `wx.getRendererUserAgent()` 不保证等于 `wx.request`
的 UA；把 UA 放进 raw 会造成「客户端签的和服务端算的不一致」。固定 `MINIAPP_SIGN_UA` 消除这个
不确定性；签名密钥本身已绑定用户/设备/会话，UA 不构成额外安全边界。

**为什么不做 SignFree**：用户明确要求「不能无签名放行」；SignFree 会放弃请求完整性/重放保护，
与 miniapp 端策略 `require_sign=true` 冲突。

### 4.3 code / ticket / nonce 一次性

| 凭据            | 一次性由谁保证                  | 服务端补充                                                               |
| --------------- | ------------------------------- | ------------------------------------------------------------------------ |
| `wx.login` code | 微信                            | 失败映射 40131；客户端重新取码；不缓存 code                              |
| phone code      | 微信                            | 失败映射 40131；不缓存；`watermark.appid` 校验                           |
| bindTicket      | 服务端 Redis `GETDEL`           | TTL 300s；绑定 `appId+openid+unionid?+deviceId+clientType`；只存 SHA-256 |
| sign nonce      | 服务端 Redis 原子写入           | TTL 5 分钟；失败 40112                                                   |
| RT jti          | 服务端轮换 + reuse 检测         | 旧 jti 宽限期外重放 → 40124 + 撤销设备会话                               |
| MFA/step-up     | 现有 ticket / 本计划 phone code | 本计划敏感操作用 fresh phone code，不新造第二套 ticket                   |

### 4.4 session_key 边界

- 只在 `WechatApiService.code2Session` 的局部变量里存在；解析出 openid/unionid 后立即丢弃。
- **不写** `sys_user_wechat` / Redis / DTO / 日志 / 审计 `meta`。
- 单测断言：响应 JSON、logger 输出、Redis 写入参数都不含 session_key 原文。
- 未来若要做 `encryptedData` 解密，必须单独设计加密存储与密钥轮换；本计划不做。

### 4.5 RT / signKey 端侧存储

| 项       | 存储                                       | 清理时机                                      |
| -------- | ------------------------------------------ | --------------------------------------------- |
| AT       | 现有 `WalnutAdminConstAppTokenKey.ACCESS`  | 40101/40102/40121-40124、登出、外部清 storage |
| RT jti   | 现有 `WalnutAdminConstAppTokenKey.REFRESH` | 同上；刷新成功后替换                          |
| deviceId | `WALNUT_MINI_DEVICE_ID`                    | 跨会话复用；只在显式重置设备时清              |
| signKey  | 新键（建议 `WALNUT_MINI_SIGN_KEY`）        | 登出/踢人/401xx/重发失败/会话终态             |

微信没有 OS 级 keychain；安全下限是：不落口令、AT/RT/signKey 分键、会话终态一起清、
不返回微信 `session_key`。这是接受的残余风险，不在本计划用自制加密「看起来更安全」。

### 4.6 日志 / 审计 / PII

- 登录成功/失败：`@WalnutAdminDecoratorAuthLog(WECHAT)` 写 `sys_log_auth`，`type='wechat'`；
  失败原因用枚举，不写 code/openid/手机号原文。
- `AuthAuditService` 增加 `WECHAT_BIND` / `WECHAT_UNBIND` / `WECHAT_PHONE_CHANGE` 事件；
  只记 `userId / deviceId / sessionId / appId` 与枚举原因。
- 日志里的 openid / 手机号 / deviceId / jti 用 `digestLogIdentifier` 摘要；不打印完整值。
- 出站 HTTP 错误自己构造安全信息（见 §3.7），不直接记 axios config/URL。
- smoke 报告只记录 `SHA-256(secret)` 前 8 位与 appid 前缀。

### 4.7 限流 / 风控

- `/auth/wechat/login`、`/auth/wechat/phone`、`/auth/wechat/bind|unbind|phone/change`、
  `/security/sign/miniapp/key` 全部挂动态限流（IP + deviceId 维度）。
- 建议值：`loginLimit=20 / loginTtl=60`（每分钟每 IP）；`app.auth.wechat` 可调。
- 微信 45011 → 42901；不要在服务端重试循环里放大调用。
- 失败登录计入现有 failed-login risk（如果 `WechatAuthService` 能拿到 `req` 上下文）；
  失败原因写枚举，不写 PII。
- 登录/绑定冲突尝试记 `[AuthMetrics] wechat_binding_conflict`（日志指标），便于发现攻击。

### 4.8 残余风险（本计划接受/登记）

1. 手机号快速验证依赖非个人主体 + 认证；不满足时功能不可用（产品前置）。
2. 0.03 元/次与 1000 次体验额度是运营成本；解绑/换绑 step-up 也会消耗额度。
3. 小程序 storage 无 OS keychain；AT/RT/signKey 明文存储（现有 miniapp 安全下限）。
4. LockGuard / SensitiveGuard 仍只读 cookie；app 用户锁屏与通用 step-up 暂不覆盖小程序。
5. RiskGuard 认证前拿不到 deviceId 时降级；建议顺手加 header 兜底，但不作为本计划阻塞项。
6. unionid 跨小程序归并只做「无歧义提示」，不承诺完整多应用账号合并。
7. 多实例部署下 stable_token 缓存可能重复获取（普通模式不会互相失效），可接受；
   如需严格单飞，另加 Redis 锁。

## 5. 批次拆分

> 三个批次可独立验收；Batch C 依赖真实 AppSecret 与主体资质，缺凭证时**阻塞而不是伪造**。
> 今晚的合理目标是 Batch A 完成 + Batch B 的客户端 mock/构建部分；Batch C 视凭证到位情况执行。

### 5.1 Batch A · 后端基座 + mock 测试

**目标**：后端能力完整、可被 mock 微信驱动；不依赖真实 Secret。

**交付**

1. contract：路由、错误码、audit 类型、`MINIAPP_SIGN_UA`。
2. 配置/env：四个可选变量 + `auth.wechat` 配置段。
3. 迁移/seed：`sys_user_wechat`、app 角色、`app.auth.wechat`、`sys_log_auth` CHECK。
4. identity：`user_wechat` entity/repo/module；data-scope 豁免登记。
5. auth：`WechatApiService`（code2Session / stable_token / getPhoneNumber）、
   `WechatAuthService`（查/绑/建/合并/手机号换绑）、`WechatTicketService`（bindTicket）、
   `WechatSettingService`（开关/限流）、`MiniAppSignService`（signKey 签发/校验/撤销）。
6. SignGuard native 分支 + `POST /security/sign/miniapp/key`。
7. controller / DTO / OpenAPI / i18n 错误文案。
8. 单测 + API 测试（本地 HTTP stub 模拟微信）；不跑真实微信。
9. 文档骨架：auth-wechat 模块页、流程图页（可先占位，Batch C 补全）。

**验收**

- `pnpm -C apps/server test` 全绿（新增单测 + 既有回归）。
- 定向 `test:integration`（真实 PG/Redis）里的微信 API spec 全绿；微信 HTTP 用本地 stub。
- `pnpm walnut openapi:check` / `contract:routes` / `contract:coverage` / `contract:i18n` 全绿。
- 代码审查确认：无 `session_key` 落库/返回/日志；无 secret 日志；无 SignFree 业务端点。
- 迁移在独立库 `up → 重复 up → down → up` 通过。

**依赖**：无真实凭证；只需要本地 PG/Redis。

### 5.2 Batch B · 小程序端接入 + 签名联调

**目标**：小程序能完成「微信登录/手机号绑定」的 mock 闭环；签名请求能在本地后端通过。

**交付**

1. `src/api/wechat.ts`：`/login`、`/phone`、`/bind`、`/unbind`、`/phone/change`、`/status`。
2. `src/api/wechat-sign.ts`：HMAC-SHA256、signKey 存储、`ensureSignKey`、签名头。
3. `src/pages/login/index.vue`：微信一键/手机号按钮、绑定状态、错误分支；保留 OPAQUE
   不可用提示（不删除现有实现）。
4. `src/http/axios-client.ts`：自动签名、40131-40136 错误映射、会话终态清 signKey。
5. `src/api/auth-token.ts`：signKey 存储槽；`clearAuthSession` 一并清。
6. 单测：wx.login 端口注入、手机号事件解析、错误映射、token/signKey 落盘、签名向量。
7. `test:runtime` / `build:weapp` / `check:size` / `types:check` 回归。
8. DevTools 手工：用 automator `mp.evaluate` stub `wx.login` / 触发手机号事件，验证页面分支。

**验收**

- `pnpm -C apps/miniapp test`、`test:runtime`、`types:check`、`lint`、`build:weapp`、
  `check:size`、`check:analyze` 全绿。
- 本地后端 + stub 微信：小程序完成「未绑定 → phone_required → 手机号 → tokens → 签名请求」闭环。
- 不出现无签名业务请求；未签名请求被服务端 40112 拒绝（单测/API spec 断言）。
- 主包体积不超过现有门禁；新增 HMAC 依赖需记录体积变化。

**依赖**：Batch A 合并/可用；本地 PG/Redis；DevTools（可选）。

### 5.3 Batch C · 真实凭证 + 真机验收 + 文档收口

**目标**：用真实 AppID/Secret 验证微信接口与真机链路；完成文档与留痕。

**交付**

1. 真实 Secret 注入 `env-local`（不提交）；`env-encrypted` 只保留空键/注释。
2. `test:wechat:smoke`：真实 code2Session 无效 code → 受控 40029/40163；缺 Secret skip；
   Secret 无效失败并给出 errcode。
3. 开启 `app.auth.wechat.authEnable=1`（测试环境），真机完成：
   首登/绑定 → 刷新 → 权限 → 踢人 → 绝对过期 → 解绑/换绑。
4. 真机清单（iOS/Android/DevTools）+ 截图；记录主体资质、额度、错误分支。
5. 文档：调研 addendum、架构/流程图、失败模式、安全边界、真机验收记录。
6. 回写路线图 R5 / 升级计划 P1-8 / P3-3 进度与偏差；worklog 留痕。

**验收**

- smoke 报告有真实 errcode 与结论；缺 Secret 时明确写「skipped，未验证」，不写「通过」。
- 真机清单逐项有结果；手机号组件扣费/额度行为符合预期。
- 未签名/重放/跨端/绝对过期/踢人全部有可复现证据。
- 文档门禁：`lint:docs-refs`、`lint:doc-ts`、docs build（死链）全绿。

**依赖**：有效 AppSecret、非个人主体 + 认证、手机号组件额度、真机与合法域名。

## 6. 文件级改动

> 标记「建议新增」的路径尚不存在；实施时按批次创建。测试文件只列代表项，具体命名可按仓库惯例调整。

### 6.1 契约 / 共享工具

| 文件                                                              | 状态 | 改动                                                         |
| ----------------------------------------------------------------- | ---- | ------------------------------------------------------------ |
| `packages/platform-any/contract/src/routes.ts`                    | 现有 | 追加 `AuthRoutes.WECHAT*`、`SecurityRoutes.SIGN_MINIAPP_KEY` |
| `packages/platform-any/contract/src/response-code.ts`             | 现有 | 追加 40131-40136                                             |
| `packages/platform-any/contract/src/audit.ts`                     | 现有 | 追加 `WECHAT: 'wechat'`                                      |
| `packages/platform-any/utils-core/src/sign-raw.ts`                | 现有 | 追加 `MINIAPP_SIGN_UA`；补/改测试                            |
| `packages/platform-any/utils-core/src/__tests__/sign-raw.test.ts` | 现有 | 固定 UA 常量与中文/嵌套 body 向量                            |

### 6.2 后端 libs / app

| 文件                                                                | 状态 | 改动                                                                 |
| ------------------------------------------------------------------- | ---- | -------------------------------------------------------------------- |
| `apps/server/libs/config/src/validation.ts`                         | 现有 | 四个可选微信变量                                                     |
| `apps/server/libs/config/src/modules/auth.config.ts`                | 现有 | `wechat` 配置段                                                      |
| `apps/server/libs/const/src/app/cache.ts`                           | 现有 | bindTicket / access_token / signKey 缓存键；`APP_AUTH_WECHAT` 设置键 |
| `apps/server/libs/const/src/app/setting.ts`                         | 现有 | `IWalnutAdminConstAppSettingAuthWechatKeys`                          |
| `apps/server/libs/const/src/role/index.ts`                          | 现有 | `WalnutAdminConstAppRealmDefaultRole`（id/name）                     |
| `apps/server/libs/cache/src/service/appSettings.cache.ts`           | 现有 | `getAuthWechatConfig`                                                |
| `apps/server/libs/exceptions/src/business/auth.ts`                  | 现有 | 40131-40136 异常类                                                   |
| `apps/server/libs/identity/src/user/shared/user.shared.service.ts`  | 现有 | app realm 默认角色；移除/替换 app 建号前的 40108 闸                  |
| `apps/server/libs/identity/src/index.ts`                            | 现有 | 导出 user_wechat                                                     |
| `apps/server/libs/identity/src/identity.module.ts`                  | 现有 | import UserWechatModule                                              |
| `apps/server/libs/auth/src/auth.module.ts`                          | 现有 | import AuthWechatModule / MiniAppSignModule                          |
| `apps/server/libs/auth/src/index.ts`                                | 现有 | 导出新模块/service                                                   |
| `apps/server/libs/guards/src/guards/sign.guard.ts`                  | 现有 | native sign 分支；deviceId 按端解析；**不改守卫顺序**                |
| `apps/server/libs/guards/src/guards/risk.guard.ts`                  | 现有 | 可选：无 cookie 时读 `x-device-id`（风险观测）                       |
| `apps/server/apps/api/src/modules/auth/auth-http.module.ts`         | 现有 | 注册 WechatController / provider                                     |
| `apps/server/apps/api/src/modules/auth/auth.module.ts`              | 现有 | 导出面（如需要）                                                     |
| `apps/server/apps/api/src/modules/security/sign/sign.controller.ts` | 现有 | `POST /security/sign/miniapp/key`                                    |
| `apps/server/apps/api/src/common/repository/data-scope.ts`          | 现有 | `SysUserWechatEntity` 加入豁免清单（安全面）                         |
| `apps/server/apps/api/src/i18n/zh_CN/business.json`                 | 现有 | 40131-40136 文案                                                     |
| `apps/server/apps/api/src/i18n/en_US/business.json`                 | 现有 | 同上                                                                 |
| `apps/server/package.json`                                          | 现有 | `test:wechat:smoke` 脚本                                             |
| `apps/server/openapi.json`                                          | 现有 | 重新导出                                                             |
| `packages/generated/api-types/src/schema.d.ts`                      | 现有 | 重新生成                                                             |
| `apps/server/db/seed/sys_role.json`                                 | 现有 | `app-user` 行                                                        |
| `apps/server/db/seed/app_setting.json`                              | 现有 | `app.auth.wechat` 行                                                 |

建议新增（后端）：

- apps/server/libs/identity/src/user_wechat/entity/user-wechat.entity.ts
- apps/server/libs/identity/src/user_wechat/repo/user_wechat.repo.service.ts
- apps/server/libs/identity/src/user_wechat/user_wechat.module.ts
- apps/server/libs/identity/src/user_wechat/index.ts
- apps/server/libs/auth/src/modules/wechat/wechat.module.ts
- apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts
- apps/server/libs/auth/src/modules/wechat/wechat-auth.service.ts
- apps/server/libs/auth/src/modules/wechat/wechat-ticket.service.ts
- apps/server/libs/auth/src/modules/wechat/wechat.setting.service.ts
- apps/server/libs/auth/src/modules/wechat/dto/wechat.dto.ts
- apps/server/libs/auth/src/modules/sign/miniapp-sign.module.ts
- apps/server/libs/auth/src/modules/sign/miniapp-sign.service.ts
- apps/server/apps/api/src/modules/auth/modules/wechat/wechat.controller.ts
- apps/server/apps/api/src/modules/auth/modules/wechat/dto/wechat.dto.ts
- apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts
- apps/server/apps/api/test/api/auth/wechat/wechat-login.api-spec.ts
- apps/server/apps/api/test/api/auth/wechat/wechat-sign.api-spec.ts
- apps/server/apps/api/test/smoke/wechat-credentials.smoke.ts
- apps/server/apps/api/vitest.config.smoke.ts

### 6.3 小程序

| 文件                                       | 状态 | 改动                                                      |
| ------------------------------------------ | ---- | --------------------------------------------------------- |
| `apps/miniapp/src/pages/login/index.vue`   | 现有 | 微信登录/手机号按钮、绑定状态、错误分支；保留 OPAQUE 提示 |
| `apps/miniapp/src/api/auth-token.ts`       | 现有 | signKey 存储槽；`clearAuthSession` 一并清                 |
| `apps/miniapp/src/http/axios-client.ts`    | 现有 | 自动签名、40131-40136 映射、signKey 清理                  |
| `apps/miniapp/src/api/auth.ts`             | 现有 | 复用 `applyAuthTokenPayload`；补 signKey 应用             |
| `apps/miniapp/src/pages/profile/index.vue` | 现有 | 展示微信绑定/手机号状态（可选，Batch B）                  |
| `apps/miniapp/src/pages/login/guard.ts`    | 现有 | 无改动（会话终态复用）                                    |

建议新增（小程序）：

- apps/miniapp/src/api/wechat.ts
- apps/miniapp/src/api/wechat-sign.ts
- apps/miniapp/src/api/wechat.test.ts
- apps/miniapp/src/api/wechat-sign.test.ts
- apps/miniapp/src/utils/hmac-sha256.ts（若不用 `@noble/hashes`）
- apps/miniapp/src/pages/login/wechat.ts（事件解析/端口注入的纯逻辑）

### 6.4 文档 / 留痕（详见 §8）

- apps/docs/src/zh-CN/content/plans/auth-miniapp-wechat-plan.md（本篇）
- apps/docs/src/zh-CN/content/backend/modules/auth-wechat.md（建议新增）
- apps/docs/src/zh-CN/content/backend/modules/auth-wechat-flow.md（建议新增）
- apps/docs/src/zh-CN/content/industry-research/miniapp-wechat-facts.md（建议新增）
- `apps/docs/src/zh-CN/content/backend/modules/auth.md`（现有，补链接/摘要）
- `apps/docs/src/zh-CN/content/backend/schema.md` / `apps/docs/src/zh-CN/content/backend/postgresql.md`（现有，补表/角色/设置）
- `apps/docs/src/zh-CN/content/backend/permissions/token-session.md`（现有，补 signKey/RT）
- `apps/docs/src/zh-CN/content/backend/permissions/request-security.md`（现有，补 native 签名分支）
- `apps/docs/src/zh-CN/content/plans/overnight-worklog.md`（现有，追加留痕）
- `apps/docs/src/zh-CN/content/roadmap/auth.md` / `apps/docs/src/zh-CN/content/plans/auth-multi-client-upgrade-plan.md`（现有，回写进度）
- `apps/miniapp/MIGRATION-DECISIONS.md`（现有，追加 D29+ 决策）

## 7. 测试矩阵

### 7.1 Mock 微信 HTTP（单测 / API 测试）

**方式**：`WechatApiService` 依赖注入 `HttpService`（或窄端口 `WechatHttpPort`）。单测直接给 fake；
API/集成测试启动本地 `http.createServer` stub，设置 `WECHAT_MINIAPP_API_BASE_URL=http://127.0.0.1:<port>`，
不引入 nock/msw，不改生产代码。

| 用例                                   | 输入 / 断言                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| code2Session 成功                      | 返回 openid/session_key/unionid；服务层拿到 openid；session_key 不落库/不进日志 |
| code2Session -1                        | 50302；无用户/绑定写入                                                          |
| code2Session 40029                     | 40131；客户端提示重新登录                                                       |
| code2Session 40226                     | 40132；不重试                                                                   |
| code2Session 45011                     | 42901；meta.retryAfter                                                          |
| code2Session 超时 / 非 JSON / HTTP 500 | 50302；错误信息不含 secret/code                                                 |
| stable_token 成功                      | access_token 缓存；TTL = expires_in - 300                                       |
| stable_token 缓存命中                  | 不重复请求                                                                      |
| stable_token 40001/42001               | 刷新一次后重试；仍失败 50302                                                    |
| stable_token 40125/40013               | 50302；日志只记 errcode，不记 secret                                            |
| getPhoneNumber 成功                    | phone_info 解析；watermark.appid 匹配                                           |
| getPhoneNumber watermark 不匹配        | 40132 / 50302；不建号                                                           |
| getPhoneNumber 40029                   | 40131                                                                           |
| getPhoneNumber 45011                   | 42901                                                                           |
| 组件 errno=1400001                     | 客户端错误映射为额度不足；服务端不收到 code                                     |

### 7.2 领域 / API 测试

| 用例                            | 断言                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| 未绑定 openid → `/login`        | 200 `phone_required` + bindTicket；**不建 user/identity**；bindTicket 只存 SHA-256     |
| bindTicket 过期/重放            | 40135；第二次 GETDEL 失败                                                              |
| bindTicket 设备不符             | 40135                                                                                  |
| 已绑定 openid → `/login`        | AT `realm=app`、`ct=miniapp`；RT 行 `client_type=miniapp`；响应含 refreshToken/signKey |
| 新手机号 + signup=1 → `/phone`  | 建 app 用户 + phone identity(verified) + openid + `app-user` 角色；AT/RT/signKey       |
| signup=0 → `/phone`             | 40108；不建 user/identity                                                              |
| 手机号属于 app 用户 → `/phone`  | 绑定 openid；不新建用户                                                                |
| 手机号属于 admin 用户           | 40136；不建/不绑                                                                       |
| openid 属于 A + 手机号属于 B    | 40133；不自动合并                                                                      |
| openid 属于 A + 手机号全新      | 40133；引导换绑                                                                        |
| 同手机号第二个 openid           | 绑定到同一用户；不新建用户                                                             |
| 同 openid 第二个手机号          | 40133                                                                                  |
| unionid 唯一指向 A + 手机号全新 | 绑到 A（app realm）或按冲突处理；有测试覆盖                                            |
| unionid 指向多个用户            | 40133；告警                                                                            |
| 禁用用户 / 角色停用             | 40104                                                                                  |
| `/auth/wechat/bind` 缺 step-up  | 40134；不写绑定                                                                        |
| `/auth/wechat/unbind`           | 删除绑定 + 撤销会话；审计事件                                                          |
| `/auth/wechat/phone/change`     | 更新 identity + 全端下线 + 新 AT/RT；旧 AT 40120/40101                                 |
| 未签名业务请求                  | 40112                                                                                  |
| 错误 signKey / 过期 signKey     | 40112                                                                                  |
| nonce 重放                      | 40112                                                                                  |
| timestamp 超出 5 分钟           | 40113                                                                                  |
| 跨端混用                        | miniapp AT 调 admin-only → 40122；admin AT 调 miniapp 端点 → 40122                     |
| 刷新 / 轮换                     | 新 AT + 新 RT；旧 jti 宽限期外 → 40124；绝对上限 → 40123                               |
| 踢人 / 全端登出                 | 旧 AT 下一次请求 40101；signKey 失效                                                   |
| 日志/响应脱敏                   | 不含 secret/code/session_key/完整 openid/phone/jti                                     |

### 7.3 小程序单测

| 用例                         | 断言                                                           |
| ---------------------------- | -------------------------------------------------------------- |
| `requestLoginCode` 成功/失败 | 端口注入 `wx.login`；失败映射为 `MiniAppWechatError`           |
| 手机号事件解析               | `detail.code` / `errMsg` / `errno=1400001` / user deny 分支    |
| `/login` 已绑定              | AT/RT/signKey 落盘；userName 保持                              |
| `/login` 未绑定              | bindTicket 存页面状态（不落 storage）；进入手机号步骤          |
| `/phone` 成功                | AT/RT/signKey 落盘；保留/更新 RT                               |
| 40131-40136 映射             | 页面展示对应文案；40131 重新取码                               |
| 错误映射不泄露               | 不在 storage/日志里出现 session_key/code/openid/phone          |
| signKey 存储/清理            | 登录写入；`clearAuthSession` 清除；401xx 清除                  |
| 签名向量                     | 固定 body/method/path/nonce/timestamp 与 Node 侧 HMAC 结果一致 |
| 自动签名拦截器               | SignFree 端点不加签名；业务端点加签名；signKey 缺失时单飞签发  |
| 刷新                         | 新 RT 替换旧 RT；失败清会话回登录                              |

### 7.4 真实凭证 smoke

**目标**：只验证「AppID/Secret 能到微信、错误码受控」，不伪造成功。

```bash
# 方式一：环境变量已注入（推荐，不落命令行历史）
pnpm -C apps/server test:wechat:smoke

# 方式二：从 env-local 注入（本机已 setup-env）
pnpm --filter @walnut/scripts exec dotenvx run -f apps/server/env-local/.env.development -- \
  pnpm -C apps/server test:wechat:smoke
```

规则：

- `WECHAT_MINIAPP_APPID` / `WECHAT_MINIAPP_SECRET` 任一为空 → `describe.skip`，输出
  「skipped: credential missing」，退出码 0。
- `WECHAT_MINIAPP_SMOKE` 非 `1` → 有凭证也 skip（防止误打生产）；报告写明。
- 两个都有且 `=1`：调用真实 code2Session，`js_code` 用随机无效值（如
  `smoke-invalid-<uuid>`）；预期 `errcode ∈ {40029, 40163}`。
- 若返回其他 errcode（40013 / 40125 / 41002 / -1）：smoke **失败**，报告 appid 前缀、
  `SHA-256(secret)` 前 8 位、errcode、errmsg 摘要；不打印 secret。
- 可选：调用 stable_token 普通模式确认凭证（不 force refresh）；失败按错误码判定。
- 不调用真实手机号接口（会产生费用）；手机号真实验证只在真机清单里做。

### 7.5 真机联调清单

| 项            | 前置 / 操作                                                      | 预期                                         |
| ------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| 主体与认证    | 微信后台确认非个人主体 + 已认证；手机号快速验证组件可用          | 组件可拉起；否则记录阻塞                     |
| 隐私协议      | 配置隐私保护指引（手机号用途）；`__usePrivacyCheck__` 按官方要求 | 用户同意后可拿到 code；拒绝有分支            |
| 合法域名      | `request` 域名 HTTPS 且已登记；`urlCheck=true`                   | 真机请求不被拦截                             |
| 首次登录      | 新用户：wx.login → 手机号按钮 → `/phone`                         | 建号 + app-user 角色；进入首页               |
| 返回登录      | 杀进程/重开 → wx.login → `/login`                                | 直接登录；不再扣手机号费用                   |
| 刷新          | AT 过期后触发刷新                                                | 新 AT/RT；无 40102 死循环                    |
| 权限          | 调 `/auth/permissions` 或受保护业务接口                          | app realm 角色/权限符合预期；未授权 40105    |
| 踢人          | 管理端 `/auth/sessions` 踢 sid 或 revoke-all                     | 小程序下一次请求 40101，回登录页             |
| 绝对过期      | 缩短 `absolute_ttl_seconds`（测试环境）                          | 40123，清会话回登录                          |
| 解绑          | 我的 → 解绑微信（step-up 手机号）                                | 绑定删除；会话撤销；再用该微信登录要求手机号 |
| 换绑          | 我的 → 换绑手机号（新号 quick-verify）                           | identity 更新；全端下线；新 AT/RT            |
| 额度不足      | 用尽体验额度或模拟 `errno=1400001`                               | 提示额度不足；不崩溃                         |
| 用户拒绝      | 手机号按钮点拒绝                                                 | 提示可重试/使用其他方式；不建号              |
| iOS / Android | 各至少一台真机                                                   | 全流程一致；记录微信版本/基础库              |
| DevTools      | 仅作 UI/路由/构建验证                                            | 手机号链路不作为通过依据                     |

### 7.6 命令清单

```bash
# 后端
pnpm -C apps/server test
pnpm -C apps/server test:integration        # 需要 PG + Redis；可按文件过滤
pnpm -C apps/server test:wechat:smoke       # 缺凭证 skip；带 WECHAT_MINIAPP_SMOKE=1 才真跑
pnpm -C apps/server types:check
pnpm -C apps/server lint

# 契约 / OpenAPI
pnpm walnut openapi:check
pnpm walnut contract:routes
pnpm walnut contract:coverage
pnpm walnut contract:i18n

# 小程序
pnpm -C apps/miniapp test
pnpm -C apps/miniapp test:runtime
pnpm -C apps/miniapp types:check
pnpm -C apps/miniapp lint
pnpm -C apps/miniapp build:weapp
pnpm -C apps/miniapp check:size
pnpm -C apps/miniapp check:analyze

# 仓库门禁
pnpm walnut boundaries
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm walnut format:check
```

## 8. 文档清单

| 文档 / 位置                                                           | 类型             | 内容                                                               |
| --------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------ |
| `apps/docs/src/zh-CN/content/plans/auth-miniapp-wechat-plan.md`       | 计划             | 本篇：事实基线、决策、批次、测试、验收、留痕                       |
| apps/docs/src/zh-CN/content/industry-research/miniapp-wechat-facts.md | 调研（建议新增） | 微信官方接口事实、错误码、限额、真机限制；标注抓取日期             |
| apps/docs/src/zh-CN/content/backend/modules/auth-wechat.md            | 架构（建议新增） | 模块地图、端点、表、配置、错误码、与 OTP/OAuth 的关系              |
| apps/docs/src/zh-CN/content/backend/modules/auth-wechat-flow.md       | 流程（建议新增） | 登录/首绑/绑定/换绑/刷新/踢人/绝对过期 Mermaid + 数据流 + 失败模式 |
| `apps/docs/src/zh-CN/content/backend/modules/auth.md`                 | 架构（现有）     | 补微信子模块入口与链接                                             |
| `apps/docs/src/zh-CN/content/backend/schema.md`                       | 数据（现有）     | `sys_user_wechat`、`app-user` 角色、`app.auth.wechat` 设置         |
| `apps/docs/src/zh-CN/content/backend/postgresql.md`                   | 数据（现有）     | 迁移、索引、回滚                                                   |
| `apps/docs/src/zh-CN/content/backend/permissions/token-session.md`    | 安全（现有）     | RT body/header、signKey、绝对上限、reuse                           |
| `apps/docs/src/zh-CN/content/backend/permissions/request-security.md` | 安全（现有）     | native 签名分支、MINIAPP_SIGN_UA、SignFree 边界                    |
| `apps/docs/src/zh-CN/content/roadmap/auth.md`                         | 路线图（现有）   | R5 进度与触发条件                                                  |
| `apps/docs/src/zh-CN/content/plans/auth-multi-client-upgrade-plan.md` | 计划（现有）     | P1-8 / P3-3 进度、偏差登记                                         |
| `apps/docs/src/zh-CN/content/plans/overnight-worklog.md`              | 留痕（现有）     | 批次、门禁、smoke、真机、遗留                                      |
| `apps/miniapp/README.md`                                              | 使用（现有）     | 登录方式、环境变量、真机域名/隐私前置                              |
| `apps/miniapp/MIGRATION-DECISIONS.md`                                 | 决策（现有）     | D29+：微信路线拍板、signKey、RT/session_key 边界                   |

文档规则：

- 新增页面最终要在 `apps/docs/.vitepress/config/zh.ts` 登记侧边栏（本计划任务明确不改侧边栏，
  由 Batch C 或后续文档批次补）。
- 不写会腐烂的计数（包数/bin 数/依赖条目数/接口总数）；写判据与路径。
- Mermaid 图在亮/暗主题下都要能渲染；`ts` 围栏必须是可解析 TypeScript，伪代码用
  `// @pseudo` 或改 `text`。
- 正文不要写原始 `${{ }}`；需要展示时用围栏代码块。

## 9. 验收判据

### 9.1 功能

- [ ] 未绑定 openid 的 `/login` 只返回 `phone_required` + bindTicket，不建号、不发 token。
- [ ] 手机号属于 app 用户时绑定 openid 并登录；手机号全新时按开关建号并授予 `app-user`。
- [ ] 已绑定 openid 可直接登录；刷新、踢人、绝对过期、reuse 全部符合现有语义。
- [ ] 绑定/解绑/换绑有 step-up；解绑撤销会话；换绑全端下线并签发新 token。
- [ ] 跨 realm 手机号冲突 40136；openid/phone 冲突 40133；不自动合并。
- [ ] 小程序登录页可完成微信/手机号流程（mock + 真机）；OPAQUE 不可用提示保留。

### 9.2 安全

- [ ] miniapp 业务请求未签名 → 40112；signKey 绑定 user/device/session；登出/踢人后失效。
- [ ] 微信 `session_key` 不在 DB/Redis/响应/日志；`code`/secret/openid/phone 不进日志原文。
- [ ] 微信接口错误码映射正确；45011 → 42901；40226 → 40132；40013/40125 → 50302。
- [ ] bindTicket / nonce 一次性；并发重放只有一个赢家。
- [ ] 跨端 token 混用 40121/40122；绝对过期 40123；RT reuse 40124。
- [ ] `require_sign` 对 miniapp 保持 true；没有任何业务端点被 SignFree。

### 9.3 工程质量

- [ ] `pnpm -C apps/server test` 全绿；定向 integration 全绿。
- [ ] `pnpm walnut openapi:check`、`contract:routes`、`contract:coverage`、`contract:i18n` 全绿。
- [ ] `pnpm -C apps/miniapp test`、`test:runtime`、`types:check`、`lint`、`build:weapp`、
      `check:size`、`check:analyze` 全绿。
- [ ] `pnpm walnut boundaries`、`lint:docs-refs`、`lint:doc-ts`、`format:check` 全绿。
- [ ] 迁移 `up → 重复 up → down → up` 通过；seed 幂等。
- [ ] 无新增隐式全局、无 `.mjs`/`.cjs`、无手写 DTO 可选性 `?`/`!`。

### 9.4 真实凭证 / 真机

- [ ] 有凭证时 smoke 返回受控 40029/40163；报告记录 appid 前缀 + secret 指纹 + errcode。
- [ ] 无凭证时 smoke skip 并明确记录「未验证」，不写成通过。
- [ ] 真机 iOS/Android 各完成一次首登、返回登录、刷新、踢人、绝对过期、解绑/换绑。
- [ ] 手机号组件额度/拒绝/收费行为有记录；主体资质与域名前置有结论。

## 10. 风险与回滚

| 风险                               | 影响 | 缓解 / 回滚                                                          |
| ---------------------------------- | ---- | -------------------------------------------------------------------- |
| AppSecret 缺失/无效/泄露           | 高   | 只放服务端；smoke 失败即停；后台重置并更新部署；报告只留指纹         |
| 手机号组件主体/额度不满足          | 高   | 产品前置确认；额度不足提示 42901/40132；不把功能上线到不满足的 AppID |
| 微信接口变更（字段/错误码）        | 中   | `WechatApiService` 隔离；mock 覆盖错误映射；上线前复核官方文档       |
| 账号误合并 / 跨 realm 串号         | 高   | 只按手机号自动归并；冲突 40133/40136；不自动搬家；审计事件           |
| 手机号 identity 重复（历史脏数据） | 中   | Batch A 只读审计；有重复先清理；唯一索引作为加固项，不在脏库上强加   |
| signKey 丢失 / Redis 故障          | 中   | 重发端点；失败 40112 回登录；不降级无签名                            |
| 策略被误配为 `require_sign=false`  | 高   | 默认 true；单测断言；代码评审检查；不提供 SignFree 业务端点          |
| app 默认角色缺失                   | 中   | 迁移 + seed 双写；登录前校验角色；40104 明确提示                     |
| 多实例 access_token 缓存重复       | 低   | stable_token 普通模式幂等；可接受；必要时 Redis 锁                   |
| DevTools 手机号行为与真机不一致    | 中   | 真机验收为准；DevTools 只做 UI/构建                                  |
| 小程序 storage 明文                | 中   | 分键、终态清理、短 RT、不落口令；登记残余风险                        |

回滚步骤：

1. **先关通道**：`app.auth.wechat.authEnable=0`（或设置服务刷新缓存）→ 端点 50301；
   已有会话按 TTL 自然过期；需要立即失效时用 `/auth/sessions/revoke-all` 或管理端踢人。
2. **回退代码**：按批次 revert；contract 新增是加法，旧客户端不受影响；SignGuard 浏览器分支
   不变，miniapp 分支只影响带 `X-Sign-Key-Id` 的请求。
3. **回退迁移**（仅开发/测试库）：down 删除表/角色/设置、恢复 CHECK；**生产不自动删绑定数据**，
   先导出备份再人工决策。
4. **保留证据**：smoke/真机/审计日志保留；在 worklog 记录回滚原因与影响面。

## 11. 留痕模板

### 11.1 批次记录

```text
### <YYYY-MM-DD> · Batch <A|B|C> · <一句话>
- 分支 / HEAD：
- 提交（scope）：feat(contract) / feat(server) / feat(miniapp) / docs
- 门禁：
  - server test / integration：
  - miniapp test / runtime / build / size：
  - openapi / contract / boundaries：
  - docs-refs / doc-ts / format：
- 迁移：up / 重复 up / down / up
- mock 覆盖：
- 真实凭证 smoke：
- 真机：
- 偏差 / 遗留：
- 下一步：
```

### 11.2 真实凭证 smoke 记录

| 项             | 值                                                            |
| -------------- | ------------------------------------------------------------- |
| 时间           | `<ISO>`                                                       |
| 环境           | `development / stage / production`                            |
| AppID 前缀     | `<前 6 位>`                                                   |
| Secret 指纹    | `sha256:<前 8 位>`（**不写 secret 原文**）                    |
| 接口           | `code2Session` / `stable_token`                               |
| 输入           | `js_code=smoke-invalid-<uuid>`（无效 code）                   |
| 微信 errcode   | `<40029 / 40163 / ...>`                                       |
| errmsg（摘要） | `<截断/脱敏>`                                                 |
| 结论           | `credential-ok / credential-invalid / skipped-missing-secret` |
| 备注           | 手机号接口未调用（避免费用）；真机另测                        |

### 11.3 真机清单记录

| 平台    | 微信版本 | 基础库 | 用例                      | 结果 | 证据 |
| ------- | -------- | ------ | ------------------------- | ---- | ---- |
| iOS     |          |        | 首登 / 返回 / 刷新 / 踢人 |      | 截图 |
| Android |          |        | 首登 / 返回 / 刷新 / 踢人 |      | 截图 |
| iOS     |          |        | 解绑 / 换绑 / 额度不足    |      | 截图 |
| Android |          |        | 解绑 / 换绑 / 额度不足    |      | 截图 |

## 12. 需拍板项

> 以下决策会改变产品语义或表结构；未拍板前按「推荐默认」做 PoC，不合并生产迁移。

| 编号    | 问题                                                             | 推荐默认                                                                  | 备选 / 影响                                             |
| ------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| Q-MP-1  | 已绑定 openid 是否可只凭 `wx.login` 登录（不再每次手机号验证）？ | **可以**：绑定已建立、账号有已验证手机号；未绑定绝不建号                  | 严格版：每次登录都要手机号 code，成本 0.03/次且体验差   |
| Q-MP-2  | 绑定表用 `sys_user_wechat` 还是复用 `sys_user_oauth`？           | **新增表**                                                                | 复用需改 CHECK、无 app_id/unionid，多微信语义冲突       |
| Q-MP-3  | miniapp 签名通道采用哪种？                                       | **per-session signKey + HMAC-SHA256**                                     | 完整 RSA 移植（成本高）/ SignFree（违反「不能无签名」） |
| Q-MP-4  | app 默认角色名称/权限                                            | **`app-user`，SELF，零菜单**                                              | 其他名称/权限集需同步 seed、迁移、contract              |
| Q-MP-5  | 手机号已在 admin realm 时如何处理？                              | **40136 拒绝，不自动桥接**                                                | 允许跨 realm 绑定会影响 admin 权限边界，需单独设计      |
| Q-MP-6  | openid/phone 冲突是否允许自动合并？                              | **不自动合并**；40133 + 客服/换绑                                         | 自动合并风险高；如需合并应做 step-up 双证明 + 审计      |
| Q-MP-7  | miniapp `on_new_login` 策略                                      | **replace / same_client**，避免同设备重登 40109                           | 保持 reject 更严格，但客户端需要先 signout；体验差      |
| Q-MP-8  | `newUserSignup` 默认值                                           | **1**（仅 app realm，手机号已验证）；`authEnable=0` 直到上线              | 邀请制可设 0；需要管理端建号/导入                       |
| Q-MP-9  | unionid 是否参与归并                                             | **仅无歧义提示，不单独建号/登录**                                         | 完整多小程序账号合并需产品规则与更多表                  |
| Q-MP-10 | 换绑 step-up 证明                                                | **新手机号 code + 已绑定 openid 的 loginCode**（无绑定时用旧手机号 code） | 只凭 AT 不够；双手机号 code 成本更高                    |
| Q-MP-11 | 真实 AppSecret 的归属/轮换/IP 白名单                             | 所有者提供并登记 IP 白名单；泄露即重置                                    | 无 Secret 则 Batch C 阻塞                               |
| Q-MP-12 | 手机号组件主体资质与额度                                         | 上线前确认非个人主体 + 认证 + 额度/预算                                   | 不满足则只能做 openid 绑定，不能建号/登录               |

## Batch A 实施记录

> 2026-12-12 · Batch A（后端基座 + mock 测试）· 未 commit / 未 push。
> 基线 `fcbf6e3b`；工作区有其它 Agent 在途改动，本批只落 Batch A 需要的文件。

### 交付范围

- **contract**：`AuthRoutes.WECHAT*` / `SecurityRoutes.SIGN_MINIAPP_KEY`、40131-40136、
  `WalnutAdminConstDecoratorLogAuthType.WECHAT`、`MINIAPP_SIGN_UA`（含快照与向量测试）。
- **配置**：`WECHAT_MINIAPP_APPID/SECRET/API_BASE_URL/TIMEOUT_MS`（可选，缺失只关通道不阻启动）
  - `auth.wechat` 配置段；三份 `env-encrypted` 模板只追加注释与空键。
- **迁移**：`1793490000000-AuthWechatMiniapp` —— `sys_user_wechat`（`(app_id, openid)` 唯一、
  optional unionid、status、last_login_at、**无 session_key 列**）、`sys_log_auth` CHECK 加
  `wechat`、`app-user` 角色、`app.auth.wechat` 设置、miniapp 策略 `on_new_login=replace`、
  登录手机号/邮箱 identity 的 `(type, purpose, value_hash)` 部分唯一兜底（有重复先审计失败）。
- **identity**：`user_wechat` entity/repo/module/barrel + data-scope 豁免；app realm 默认角色
  `app-user`（SELF、零菜单），`getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser`
  的 app 40108 临时闸由「授予默认角色」取代。
- **auth**：`WechatApiService`（code2Session / stable_token 缓存 / getPhoneNumber / watermark /
  errcode 映射 / 安全日志）、`WechatTicketService`（bindTicket，Redis 只存 SHA-256，GETDEL）、
  `WechatSettingService`（开关 / 动态限流）、`WechatAuthService`（login / phone / bind / unbind /
  phone-change / status；手机号规范化 + advisory lock）、`MiniAppSignService`（per-session signKey）。
- **守卫**：SignGuard native 分支（miniapp/mobile-app，per-session signKey + HMAC-SHA256 +
  nonce + timestamp，**不回落浏览器分支**）；MFA guard 对「未配置 MFA 的原生端 + require_mfa=false」
  放行（小程序无因子通道），已配置 MFA 仍走账号级基线。
- **HTTP**：`WechatController` + DTO、`SecuritySignMiniAppController`（`POST /security/sign/miniapp/key`，
  独立 controller 因原 Sign 控制器类级 JwtFree/DeviceFree 无法在方法级反解除）；i18n/OpenAPI
  生成物同步；error-map / 权限豁免 / 系统通道登记表同步。
- **测试**：unit（微信 API 22 / phone 工具 4 / ticket 4 / signKey 7 / sign guard native 8 /
  MFA native 2 / app 默认角色 2 等）+ 定向 integration（真实 PG/Redis + 本地微信 HTTP stub，
  9 用例）+ 真实凭证 smoke 脚本（缺凭证 skip）。

### 命令与结果

| 命令                                                                                                                                                                | 结果                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm -C apps/server exec vitest run libs/auth/src/modules/wechat/__tests__ libs/auth/src/modules/sign/__tests__ libs/guards/... libs/identity/... libs/config/...` | 234 passed（含 architecture 141）                                                                       |
| `pnpm -C apps/server test:integration -- apps/api/test/api/auth/wechat/wechat-login.api-spec.ts`                                                                    | 9 passed（含迁移 up→重复 up→down→up）                                                                   |
| `pnpm -C apps/server types:check`                                                                                                                                   | 本批文件 0 错；剩余 3 错在其它 Agent 在途文件（`client-account.api-spec.ts` 2 / `mfa.cache.spec.ts` 1） |
| `pnpm walnut contract:routes` / `contract:i18n` / `contract:permissions` / `contract:coverage` / `contract:lint`                                                    | 全绿                                                                                                    |
| `pnpm -C apps/server openapi:export` + `openapi:generate`                                                                                                           | 已重导出 `openapi.json` / `schema.d.ts`（包含其它在途 DTO 变更，无法拆分为本批单独 diff）               |
| `pnpm -C apps/server test:wechat:smoke`（无凭证）                                                                                                                   | skipped: `WECHAT_MINIAPP_SMOKE != 1`；env 注入后 skipped: `WECHAT_MINIAPP_APPID missing`                |
| 定向 `oxfmt --write` + 定向 `eslint`                                                                                                                                | 0 error（测试文件剩余 `no-unsafe-*` warnings）                                                          |

### 与计划的偏差 / 已解决冲突（安全优先）

1. **signKey 的「只存 hash」与 HMAC 验证冲突**：服务端要用 HMAC 校验就必须持有签名密钥。
   本批实现为 `signKey = hex(会话根密钥的 SHA-256)`（会话记录本来就只存该 hash）——
   客户端拿返回的 signKey 做 HMAC，服务端从会话记录还原同一字符串；Redis 的 signKey 记录
   只存 keyId → user/device/session 与过期时间，**不存任何密钥材料**，也不在每次请求回传密钥。
2. **SignFree 类级冲突**：`SecuritySignController` 类级 JwtFree/DeviceFree（RSA 握手引导）
   无法在方法级反解除；新增独立 `SecuritySignMiniAppController`（前缀常量
   `SecurityRoutes.SIGN_MINIAPP`）承载 `/security/sign/miniapp/key`（JWT + Device + SignFree）。
3. **MFA guard**：原实现对非 visitor 且 `mfaSetup=false` 一律 40114 —— 小程序无 TOTP/WebAuthn/
   短信 step-up，首登必死。本批只在「原生端 + 端策略 require_mfa=false + 未配置 MFA」放行；
   `mfaSetup=true` 仍按账号级基线校验，浏览器端与 require_mfa=true 零放宽。
4. **字符串字段装饰器缺 `optional`**：enum/boolean/number 有、string 没有；本批补齐
   `validateOptions.optional`（`@IsOptional` + ApiPropertyOptional），并用
   `transformOptions.req.booleanString=false` 防止缺省可选字段被物化成 `null`（否则
   `loginCode != null` 会误判为「传了 loginCode」）。
5. **手机号唯一性**：迁移前对 dev 库做只读审计（phone/email 均 0 组重复），随后加部分唯一索引
   `uq_identity_login_hash`；重复时迁移响亮失败而不是在脏库上强加。
6. **解绑语义**：`/unbind` 请求体没有 openid，本批删除该用户的全部 `sys_user_wechat` 行
   （“解绑微信”），并撤销全部会话；如需按 openid 精确解绑，Batch B/C 再扩参。
7. **登出/踢人与 signKey**：会话撤销后 JWT 先行 40101，signKey 即使仍在 TTL 内也无法使用；
   换绑/解绑由服务显式 `revokeForSession`。未额外改 signout/session 代码（J 正在收口）。
8. **真实凭证 smoke**：执行时 `env-local` 已被其它流程重建，`WECHAT_MINIAPP_APPID/SECRET`
   均缺失 → smoke skip（如实记录「未验证」，未伪造成功；未打印任何 secret）。
9. **InitSchema 同步**：`dto-entity.drift.spec` 的枚举三方守卫只读 `InitSchema.ts` 的 CHECK，
   所以 `ck_log_auth_type` 在 InitSchema 也补了 `'wechat'`（存量库仍由 179349 的 DROP+ADD
   负责；DOWN 恢复原值集）。
10. **OpenAPI diff 含在途变更**：`openapi.json` / `schema.d.ts` 从当前工作区整体重导出，
    包含其它 Agent 在途 DTO 变更，无法拆成 Batch A 单独 diff；`contract:coverage` / `lint`
    以此生成物为准全绿。

### 未完成 / 阻塞

- 真实 AppID/Secret 的 smoke 与真机验收（Batch C）：本机凭证缺失，阻塞。
- Batch B：小程序登录页 / `wx.login` / 手机号按钮 / 自动签名拦截器 / signKey 存储（未做）。
- 文档站 `auth-wechat` 架构与流程图页（计划 §8，Batch C 收口，未新增侧边栏）。
- 全量 `pnpm -C apps/server test` 未作为本批门禁执行（其它 Agent 在途改动导致既有用例暂时红；
  本批目标用例与 architecture 全绿）。

## Batch A Review

> 2026-12-12 · 第三轮复审 · **未 commit / 未 push**。只修 P0/P1（均带测试）；P2 登记不修。
> 复审基线：Batch A 实施记录的工作区；并行 Agent 的在途改动未计入本批。

### 结论

安全主链**成立**，无 P0：

- `session_key` 只在 `WechatApiService.code2Session` 的局部变量里；返回值、DTO、Redis、日志均无它
  （单测断言响应/日志/缓存参数不含原文）。
- bindTicket 值只存 SHA-256、TTL 300、`GETDEL` 一次性、绑定 `appId+openid+unionid+deviceId+clientType`
  （设备/端不符同 40135）；nonce 原子一次性；`wx.login` code / 手机号 code 不缓存、失败映射 40131。
- 签名通道不可伪造：native 分支要求 `X-Sign-Mode: miniapp` + keyId + HMAC-SHA256(raw, signKey)，
  加上 5 分钟时间窗与 nonce；且 `signKey = hex(会话根密钥 hash)` 只能由「已登录 + 设备/sid 与会话
  记录一致」的 `/security/sign/miniapp/key` 或登录响应取得；失败一律 40112，**不回落浏览器分支**。
  Redis 只存 `keyId → user/device/session + 过期` 与 keyHash；真正的 HMAC key 是会话记录里的
  `authSessionKeyHash`（Redis 读权限 = 该会话可伪造，属服务端失陷口径，不是本批缺陷）。
- MFA 对原生端只在「端策略 `require_mfa=false` + 未配置 MFA」放行；`mfaSetup=true` 仍走账号级基线，
  浏览器端零放宽。

但发现 4 个 P1（其中 2 个让已交付端点/门禁直接失败），已修复：

### P1（已修，均带测试）

1. **`/auth/wechat/phone/change` 的常见分支必然失败** — `apps/server/libs/auth/src/modules/wechat/wechat-auth.service.ts:461-480`。
   - 影响：换到「尚未被任何人使用」的新手机号时走 `createPhoneIdentity`，与
     `uq_identity (user_id, type, purpose)`（InitSchema 413 行）冲突 → 响应 40000（修复前实测），
     换绑功能不可用；实施记录里的测试矩阵没有覆盖该端点。
   - 修复：改用 `upsertPhoneIdentity`（`ON CONFLICT (user_id, type, purpose)` 原地更新 value/hash/mask），
     冲突检查（新号属于他人 → 40133）保留。
   - 测试：integration「换绑手机号：新号未被占用…」断言唯一 identity 行被更新、旧 AT 40101、
     新 AT/signKey 可用；**把修复临时回退后该用例实测失败（40000）**，证明用例是真守卫。

2. **unionid 唯一归并会撞唯一键 / 静默换绑** — `wechat-auth.service.ts:285-300`。
   - 影响：unionid 唯一指向用户 A、手机号全新，但 A 已有 login 手机号时，`createPhoneIdentity`
     同样撞 `uq_identity`（若改成 upsert 则等于无 step-up 静默换绑，违反 §2.6「不自动换绑」）。
   - 修复：该分支先查 A 的 login 手机号行，存在即 40133（`meta.reason='unionid-user-has-phone'`）；
     换绑只允许走 `/phone/change` 的 step-up。
   - 测试：integration「unionid 指向一个已有手机号的 app 用户 + 手机号全新 → 40133」，
     断言不新增绑定行。

3. **bind / unbind / phone-change 接受非 app realm 用户** — `wechat-auth.service.ts:357,399,432`
   （新 `assertAppRealmUser` 在 746 行）+ `wechat.controller.ts:133,162`。
   - 影响：admin-web AT（JWT + Device + 浏览器签名）能调用 `/bind`，把 openid 挂到 admin 用户上：
     该 openid 之后 `/login` 固定 40136、其他 app 用户也再无法绑定它（40133）；`/unbind` 会撤销
     管理员的全部会话；`/phone/change` 还可能给 realm=admin 的用户签出 ct=miniapp 的 AT。
     与 §2.1「微信模块不接受 admin realm 的登录入口」冲突。
   - 修复：服务层 `assertAppRealmUser`（非 app realm → 40122，与入口白名单同码）；
     controller 的 bind/unbind 补 `assertEndpointClientAllowed(..., [MINIAPP])`。
   - 测试：unit `wechat-auth.realm-and-phone.spec.ts`（bind/unbind/changePhone 三条负路径 +
     app 用户放行正路径）。

4. **`sys_auth_type` 字典缺 `wechat`，`pnpm walnut lint:seed` 变红** —
   `apps/server/db/seed/sys_dict_data.json` / `sys_locale.json`。
   - 影响：contract 的 `WalnutAdminConstDecoratorLogAuthType` 已含 `WECHAT='wechat'`（审计日志 CHECK
     与迁移 179349 同源），字典 parity 双向全等失败；该门禁在 prepush / CI 上，属阻断项。
   - 修复：补 `sys_dict_data` 行（`sys_auth_type` / `wechat` / `sort_order=9`）与 zh_CN/en_US
     两条 `dict.sys_auth_type.wechat` 翻译；`pnpm walnut lint:seed` 已绿。
   - 一致性核对：`ck_log_auth_type` 在 InitSchema 与 179349 均含 `wechat`，DOWN 恢复原值集。

### P2（登记，不修）

| #   | 位置                                                                                                                       | 说明                                                                                                                                                                                                                        | 建议                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | `apps/server/apps/api/src/modules/auth/modules/wechat/dto/wechat.dto.ts:58,70,117,128,156,162,169,179,190,196,208,215,221` | 新 DTO 用 `?` 声明可选；§3.8 / `apps/server/AGENTS.md` 的口径是「可选性只有一个真源：`validateOptions.optional`」。仓库既有 `AuthOpaqueAdminReasonDTO` 也带 `?`，非本批独有                                                 | 后续统一收口时可一起改；不要只改本模块造成两套风格                                        |
| 2   | `wechat-auth.service.ts:413,483`                                                                                           | unbind / changePhone 只删 Redis 会话，不撤销 RT 行。缺会话时 refresh 仍返回 200（签出的 AT 下一次请求 40101），DB 里 RT 仍是未撤销态                                                                                        | 改用 `AuthRefreshSharedService.revokeRTForUser(userId, em, reason)`（与全端登出同一条腿） |
| 3   | `libs/auth/src/modules/sign/miniapp-sign.service.ts:197`                                                                   | `revokeForSession` 只在单测里被调用，登录/解绑/换绑都没有显式清 signKey 记录                                                                                                                                                | 在 unbind / changePhone / 踢人链路接上；当前 JWT 先行，记录残留不可用，只是脏数据         |
| 4   | `wechat-auth.service.ts:521`                                                                                               | bindTicket 在手机号 code 校验**之前**被 GETDEL；一次坏 code 就烧掉票据（客户端需重走 `/login`），票据持有者也能主动烧掉                                                                                                     | 若要更好体验，可先校验 phone code 再消费票据（注意「失败可重试、成功不重复」的语义）      |
| 5   | `libs/guards/src/guards/mfa.guard.ts:143` + `isMfaRequiredForClient`                                                       | 客户端策略读取异常时 `requireMfa=false`，原生端「未配置 MFA」直接放行（fail-open）。只影响 app realm 无 MFA 账号，admin-web 不受影响                                                                                        | 策略异常时对原生端保持 40114 或记显式告警；等 Batch B 有因子通道后再收紧                  |
| 6   | `libs/guards/src/guards/sign.guard.ts:140` / `miniapp-sign.controller.ts:56`                                               | `mobile-app` 与 miniapp 同走 native 分支，但 `signKey` 签发端点只认 miniapp AT → mobile-app 的所有签名端点只能 40112                                                                                                        | mobile-app 批次补独立签发端点或复用它（需先定义端策略）                                   |
| 7   | `wechat-auth.service.ts:490-507`                                                                                           | `/status` 不校验 `authEnable`，多绑定时只用 `bindings[0]` 报 openidMasked/boundAt                                                                                                                                           | 状态面可回 `bindings` 摘要；开关关闭时也可保留只读状态（产品口径待定）                    |
| 8   | `libs/auth/src/modules/wechat/wechat-api.service.ts:338`                                                                   | 只校验 `watermark.appid`，不校验 `watermark.timestamp` 新鲜度                                                                                                                                                               | 与官方建议对齐时可加时间窗（需要容忍时钟偏差）                                            |
| 9   | `wechat-auth.service.ts:558`                                                                                               | step-up 只比对 valueHash 归属，不检查 identity `status`；被停用的手机号仍可完成 step-up                                                                                                                                     | 读取行后加 `status !== true → 40134`                                                      |
| 10  | `wechat.controller.ts:70,97,131,158,179`                                                                                   | 失败登录风控的 `identifier` 固定为 `wechat-miniapp`：同设备 5 次失败即把出口 IP 临时拉黑 15 分钟（NAT 下会误伤同网用户）。integration spec 因此在每例前清 `risk:failed_login:*` / `risk:ip_blacklist:*`（只影响隔离 Redis） | 产品/安全口径待定：可保留（更严）或在 risk 侧按 clientType + device 单独设阈值            |
| 11  | `apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts:47-49`                                                 | 角色 `ON CONFLICT (realm, role_name) DO NOTHING` 不保证固定 UUID 行存在：若库里已有同名 `app-user`（另一个 id），新用户 junction 会因 FK 失败                                                                               | 运营前置校验或 `ON CONFLICT (id) DO NOTHING` + 名称冲突时响亮失败                         |
| 12  | `libs/identity/src/user_wechat/repo/user_wechat.repo.service.ts:40,87`                                                     | `countByUserId` / `existsByUserIdType` 无生产调用方（死代码）                                                                                                                                                               | 删除，或等「至少保留一种登录方式」策略落地再用                                            |
| 13  | `wechat-auth.service.ts:375-399`                                                                                           | `/unbind` 删除该用户**全部**微信绑定（实施记录偏差 6）；多微信用户无法只解绑其中一个                                                                                                                                        | Batch B/C 扩 `openid` 参数；当前产品语义是「解绑微信」整体                                |

### 测试与门禁（本轮复跑）

| 命令                                                                                                                                                                                                                       | 结果                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @walnut/server exec vitest run … apps/api/test/architecture libs/auth/…/wechat libs/auth/…/sign libs/guards/…/sign.guard.spec.ts libs/guards/…/mfa.guard.spec.ts libs/identity/…/user.shared.authz.spec.ts` | 27 文件 / 227 用例全绿（含全部 architecture spec）                                                                                                   |
| `vitest run --config apps/api/vitest.config.integration.ts wechat-login`（真实 PG/Redis + 本地微信 HTTP stub）                                                                                                             | 15/15 通过（新增 bind / unbind / phone-change / 重放 40135 / 40029→40131 / unionid 冲突）                                                            |
| 反向对照：临时回退 P1-1 的修复                                                                                                                                                                                             | change-phone 用例失败（40000），恢复后绿 —— 证明测试有效                                                                                             |
| `pnpm -C apps/server test:wechat:smoke`                                                                                                                                                                                    | `skipped: WECHAT_MINIAPP_SMOKE != 1`（env-local 无 WECHAT_MINIAPP_APPID/SECRET；未打印任何 secret，未伪造成功）                                      |
| `pnpm -C apps/server types:check`                                                                                                                                                                                          | 0 error（本轮开始时并行文件的 8 个错误已由对应批次修掉）                                                                                             |
| `pnpm walnut contract:routes` / `contract:i18n` / `contract:permissions` / `contract:coverage`                                                                                                                             | 全绿                                                                                                                                                 |
| `pnpm walnut lint:seed`                                                                                                                                                                                                    | 修复前红（缺 `wechat`），修复后绿                                                                                                                    |
| `pnpm walnut lint:docs-refs` / `lint:doc-ts` / `boundaries`                                                                                                                                                                | 全绿                                                                                                                                                 |
| `oxfmt --check`（本批改动文件）                                                                                                                                                                                            | 全绿；ESLint 本批源码 0 error（测试文件仅 `no-unsafe-*` warning）                                                                                    |
| 未过滤的 `test:integration`（全量口径）                                                                                                                                                                                    | 10 条失败全部在并行 Agent 的 spec（user-lock-password / user / opaque 等，`No verification method available` 等），与本批无关；定向 wechat spec 全绿 |

### 遗留 / 建议

- 真实凭证 smoke 与真机验收仍阻塞（`env-local` 的 `WECHAT_MINIAPP_APPID/SECRET` 已被重建丢失，
  `env-encrypted` 只有空占位）；本轮未尝试恢复/打印 secret，smoke 继续 skip。缺凭证时
  `WechatApiService.resolveConfig` 受控 50301（单测覆盖），不影响服务启动。
- 小程序端（Batch B）尚未消费 login 响应里的 `signKey/signKeyId/signKeyExpiresAt`；
  `/security/sign/miniapp/key` 也还没有客户端调用方。
- 建议 Batch B 一并处理 P2-2/3/4（RT 撤销、signKey 清理、票据消费顺序），它们都在客户端接入后
  才会被真实放大。

### 收口：最终全量单测暴露的两处残留

- **风控降级分级漏登记**：`apps/server/libs/guards/src/guards/risk.sensitivity.ts` 补 7 条微信路由 ——
  `POST /auth/wechat/login|phone|bind|unbind|phone/change` 与 `POST /security/sign/miniapp/key` 归
  **fail-close**（登录/绑定/换绑/签名密钥签发都是凭据面）；`GET /auth/wechat/status` 归 **fail-open**
  （已认证只读本人掩码状态，与 `GET /auth/mfa/status` 同口径）。`risk.sensitivity.spec.ts` 的
  fail-close 固定集合与 fail-open 抽样同步更新。
- **字典计数哨兵过期**：`tooling/scripts/src/ci/__tests__/check-seed.test.ts` 的 `sys_auth_type`
  解析值计数 8 → 9，并显式断言包含 `wechat`；`DICT_CONTRACT_PARITY` 走 contract 常量解析，
  已自动覆盖，不需要改表。
- 复跑：`risk.sensitivity.spec.ts` 13/13、`pnpm -C tooling/scripts test` 66 文件 / 1156 用例全绿、
  `pnpm walnut lint:seed` 绿、`pnpm -C apps/server test` 228 文件 / 1998 passed + 1 skipped（0 失败）。

## 最终 integration 收口（2026-12-12）

> 范围：Batch A 的 app realm 建号、native signKey 与 identity 登录唯一兜底对既有 integration spec 的影响。**只改测试夹具/断言，未改 Batch A 生产代码，未 commit / 未 push。**

- **app realm 自助注册**（`client-account.api-spec.ts`）：旧断言「建号前 40108」是 Batch A 之前的
  realm 闸口径。Batch A 已用「授予 `app-user`」取代该临时闸：测试改为断言建号成功、`realm=app`、
  `app-user` junction 且不写 identity 行。admin realm 的注册开关 40108 仍在登录入口
  `newUserSignup` 判定（wechat / otp / google 的入口级 spec 覆盖），不在本服务方法内。
- **native MFA fidelity**（`authz-p0.api-spec.ts`）：miniapp / mobile-app 的 SignGuard 已不回落
  浏览器分支，合成 miniapp 会话缺 per-session signKey 时 40112 是 fail-closed 的正确行为。夹具改为
  `MiniAppSignService.issue(...)` 派生 signKey，并按 `buildSignRaw` + `MINIAPP_SIGN_UA` 签
  `POST /auth/mfa/verify` 的 native 头；MFA 轮换与 clientType 一致性断言不变。
- **identity 登录唯一兜底**（`user.identity.oauth.pg.int-spec.ts`）：179349 的
  `uq_identity_login_hash (type, purpose, value_hash)` 使「换 user 同 (type, purpose) 且同
  `value_hash`」不再放行。测试改为换 hash 后放行，并新增「同 hash 挂第二个用户 → 23505」断言。
- **复跑**：全量 integration 命令 62 files / 571 tests 全绿；server 全量单测 228 files / 1998 passed + 1 skipped；`types:check` 0 error；docs 门禁与 `oxfmt --check` 全绿。**未 commit / 未 push。**

## Batch B 实施记录

> 2026-12-12 · Batch B（小程序端登录 + 签名联调 · mock）· **未 commit / 未 push**。
> 只改 `apps/miniapp/**`（另有本篇与 worklog 留痕）；后端 / desktop / admin / R1/R2 在途文件未动。
> 真实凭证 smoke 与真机仍归 Batch C；本批不依赖也不读取任何微信 secret。

### 交付范围

- **登录页**（`apps/miniapp/src/pages/login/index.vue`）：新增「微信一键登录」（`wx.login` →
  `/auth/wechat/login`）与「手机号快速验证」原生按钮（`open-type="getPhoneNumber"`）；
  未绑定 openid 时展示 `phone_required` 提示并保留 bindTicket（**只放页面状态，不落 storage**）；
  40131-40136 各有独立文案与动作（40131/40135 清票据重取码、40134 拉起手机号按钮、
  40133/40136 引导换绑/管理端）。原 OPAQUE 表单与「运行时不支持」提示保留。
- **API 客户端**（`src/api/wechat.ts`）：`wechatLoginAPI` / `wechatPhoneAPI` / `wechatBindAPI` /
  `wechatUnbindAPI` / `wechatPhoneChangeAPI` / `wechatStatusAPI`；`WxLoginPort` 注入；
  `parsePhoneNumberEvent`（code / 拒绝 / `errno=1400001` 额度不足 / 其他失败）；
  `MiniAppWechatError` 映射 40131-40136、40108、40104、42901。
- **签名**（`src/api/wechat-sign.ts` + `src/utils/hmac-sha256.ts`）：per-session signKey +
  `buildSignRaw` + `MINIAPP_SIGN_UA`；`buildMiniAppSignHeaders` 输出
  `X-Sign-Mode / X-Sign-Key-Id / X-Sign / X-Nonce / X-Timestamp`；`ensureSignKey` 单飞签发、
  距过期 1 分钟提前重签；纯 JS SHA-256/HMAC-SHA256（无新依赖）。
- **凭证存储**（`src/api/auth-token.ts`）：新增 `SIGN_KEY_STORAGE_KEY = WALNUT_MINI_SIGN_KEY`
  （JSON：`signKey / signKeyId / expiresAt`），与 AT/RT 分键；`clearAuthSession` 一并清 signKey，
  deviceId 保留；`applyAuthTokenPayload` 接受 clientType/refreshToken/signKey 三件套。
- **拦截器**（`src/http/axios-client.ts`）：已登录业务请求自动签名；登录/手机号/刷新/登出/
  设备登记/signKey 签发/Opaque 登录端点跳过；40112 清 signKey 重签后重放一次、40113 重放一次，
  两次仍失败清会话回登录；signKey 签发端点自身 40112 不重试（防单飞死锁）。
- **测试**（mock `wx.login` / `getPhoneNumber` detail / storage / `wx.request` 等价 adapter）：
  `wechat.test.ts` 35、`wechat-sign.test.ts` 15、`wechat-error.test.ts` 10、`hmac-sha256.test.ts` 13、
  `axios-client.test.ts` 新增 8、`auth.test.ts` / `auth-token.test.ts` 增量；含固定签名向量
  （RFC 4231 + Node `crypto.createHmac` 生成值）、首登未绑定→手机号→tokens、bindTicket 重放
  40135、换绑、解绑清会话、signKey 持久化/清理、40112/40113 重放、40131-40136 文案与动作。

### 命令与结果

| 命令                                 | 结果                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `pnpm -C apps/miniapp test`          | 16 文件 / 189 passed + 1 skipped（原 OPAQUE 整组 skip 保留）               |
| `pnpm -C apps/miniapp test:runtime`  | 5 文件 / 9 passed（登录页新增两个微信入口在真实产物中渲染）                |
| `pnpm -C apps/miniapp types:check`   | 0 error                                                                    |
| `pnpm -C apps/miniapp lint`          | 0 error                                                                    |
| `pnpm -C apps/miniapp build`         | 成功；主包 1521.6 KB / 上限 2048 KB（同批两次 1520.8–1521.6，±1KB 属波动） |
| `pnpm -C apps/miniapp check:size`    | 1521.6 KB < 2048 KB                                                        |
| `pnpm -C apps/miniapp check:analyze` | `包体预算检查通过`                                                         |
| 定向 `oxfmt --write`（本批文件）     | 已格式化（未跑全仓 write，避免触碰在途文件）                               |

### 决策与偏差

1. **HMAC 用本地纯函数，不引 `@noble/hashes`**：本批约束「不引入新依赖」；`hmac-sha256.ts`
   只用 `Uint8Array`/`DataView`，以 RFC 4231 官方向量 + Node `crypto.createHmac` 生成的两条
   业务原文向量锁定字节一致。
2. **nonce 走同步兜底**：`wx.getRandomValues` 是异步 API，塞进每笔请求的同步签名路径收益为零；
   用「毫秒时间戳 + 进程内自增 + 随机尾」组成 32 位 hex，服务端 Redis 原子 nonce 才是防重放边界。
   **签名密钥**只来自服务端 signKey，未用 `Math.random` 生成。
3. **signKey 存储为单键 JSON**：`WALNUT_MINI_SIGN_KEY = { signKey, signKeyId, expiresAt }`；
   与 AT / RT 分键，登出/踢人/换绑/401 终态随 `clearAuthSession` 一起清。计划 §4.5 的
   「signKey 新键」按此落地（未拆 key/keyId 两键，避免半套凭据）。
4. **40112 可恢复一次**：清本地 signKey → 拦截器重签 → 重放一次；第二次仍 40112 才清会话回登录。
   这比「40112 直接回登录」多一次自愈机会，仍满足「不允许无签名继续」；40113 只重放（不重签）。
5. **signKey 签发端点失败不重试**：若 `/security/sign/miniapp/key` 自身 40112，走「重签」会
   等 `ensureSignKey` 的单飞 Promise（自己），形成死锁；该端点固定 SignFree，40112 直接按会话
   不可用处理。
6. **bindTicket 生命周期**：只存在于登录页 ref；成功后清空，40131/40133/40135 按文案清空并让用户
   重走 `/login`；测试断言 storage 中不出现 ticket 原文。
7. **`applyAuthTokenPayload` 收紧端校验**：响应带 `clientType` 且不是 `miniapp` 时抛
   `CLIENT_MISMATCH`，不落 AT/RT；缺 `accessToken` 时抛错，不伪造登录态。
8. **i18n 词条仍走 fallback**：`miniapp.auth.wechat*` 与现有 `miniapp.*` 同口径（后端语言包
   暂无词条）；页面 `t(key, fallback)` 已就位，Batch C 补 zh_CN/en_US 词条即可，无需改码。
9. **未做 `profile` 绑定状态展示**：计划 §6.3 标为可选；本批聚焦登录闭环，`GET /auth/wechat/status`
   的 API 与测试已就绪，留给 Batch C 的「我的 → 绑定管理」UI。

### 未完成 / 留给 Batch C

- 真实 AppID/Secret 的 smoke（`test:wechat:smoke`）与真机 iOS/Android 全流程（含手机号组件
  扣费/额度/主体资质/合法域名）——本批全部用 mock，不声称真机通过。
- 本地后端 + 真实 stub 的端到端联调（本批为单位/运行时测试；未启动后端）。
- 解绑按单个 openid 精确操作（后端当前语义是解绑该用户全部微信）。
- 「我的」页绑定/换绑入口；微信绑定状态展示。
- 40133 冲突后的自动换绑引导（当前只给文案与客服/管理端指引）。

## Batch B Review

> 2026-12-12 · 第三轮复审 · **未 commit / 未 push**。只改 `apps/miniapp/**` 与本篇；
> 后端 / desktop / admin / R1·R2 在途文件未动。复审基线：Batch B 实施记录的工作区
> （并行 Agent 的在途改动未计入本批）。

### 结论

**无 P0、无 P1**。本轮**未改任何生产代码**（结论来自复算与探针，不是「没看」）：

- **密码学**：`src/utils/hmac-sha256.ts` 的 SHA-256 / HMAC-SHA256 覆盖 RFC 4231 的
  case 1/2/3/4/6/7（case 5 是截断输出，不适用）；复审另用一次性脚本与 Node
  `crypto.createHmac` 逐字节交叉复算 **64 字节 key（生产 key 恰为 block size）、65 字节
  key、10 万字符消息、emoji / 中文 / 孤立代理项**，全部一致。padding 公式（`len+9+63`）
  在 55/56 字节边界正确；`utf8Bytes` 对非法代理项输出 U+FFFD，与 `TextEncoder` 同口径。
- **与后端逐字节一致**：native 分支**不用 HKDF**，而是
  `HMAC-SHA256(raw, hex(authSessionKeyHash))`；客户端 `signKey` 就是登录 / 重发响应里的
  64 位 hex（UTF-8 字节 = 64，不触发 key hash），与服务端 `MiniAppSignService.verify`
  同一算法；raw 由同一个 `buildSignRaw` + `MINIAPP_SIGN_UA` 组装，path 不含 `/w/v1`
  （服务端 `stripApiPrefix` 剥除）；服务端 `wechat-login.api-spec.ts` 的
  `nativeSignHeaders` 与客户端实现同口径，`signKey` 断言 `/^[0-9a-f]{64}$/`。
- **签名通道不可绕过**：`bind / unbind / phone/change / status` 一律自动签名；
  `/login`、`/phone`、刷新、登出、设备登记、signKey 签发本身跳过，与服务端
  `@WalnutAdminGuardSignFree` 一致。40112 → 清 key 重签 + 重放一次；40113 → 重放一次
  （新时间戳 / nonce）；二次失败清会话回登录；签发端点自身 40112 不重试
  （`isSignKeyRequest`），与 `ensureSignKey` 的 `pendingIssue` 单飞组合**不会自锁**。
- **生命周期**：AT（contract `ACCESS`）/ RT jti（`REFRESH`）/ signKey
  （`WALNUT_MINI_SIGN_KEY`）分键；`clearAuthSession` 三件一起清、deviceId 保留；
  登出、踢人（40101 → 刷新失败 / 40102）、换绑、解绑、40112 终态都清 signKey。
- **登录链路**：`wx.login` code → `/login` → `phone_required + bindTicket`（只在页面
  ref，不落 storage）→ `getPhoneNumber` code → `/phone` → AT/RT/signKey；40131-40136 与
  40108 / 40104 / 42901 各有文案与动作；全程无 `session_key` / secret / code / 手机号
  落盘或打印（源码无 console / 无日志）。
- **构建产物**：`dist/pages/login/index.__scoped-slot-default-0.wxml` 里确认
  `open-type="getPhoneNumber"` + `bindgetphonenumber` 真的编译出来（不是只查文案）；
  两次构建主包均为 1521.6 KB。

### P0

无（安全主链、签名一致性、凭证清理均无阻断项）。

### P1

无（逐项复核见上；未发现「必须修」的功能/安全缺陷，因此本轮不动生产代码）。

### P2（登记，不修）

| #   | 位置                                                                               | 说明 / 影响                                                                                                                                                                                         | 建议                                                                   |
| --- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1   | `apps/miniapp/src/utils/hmac-sha256.ts:183`                                        | 生产 key 恰为 64 字节（`hex(authSessionKeyHash)`），而阈值是 `> BLOCK_SIZE`；现有向量用 20/131/15 字节 key，**唯一能锁住 64 字节边界的只有生产数据**。把 `>` 误改成 `>=` 会全量签名失败且无测试报警 | 补一条 64 字节 key 的 RFC 2104 边界向量（与 65 字节成对）              |
| 2   | `apps/miniapp/src/api/wechat-sign.ts:70-80`                                        | `normalizeBody` 只对字符串 body 做 JSON 解析；对象里的 `undefined` / `Date` / `NaN` 会与 wire 上 `JSON.stringify` 后的 body 不同 → 40112。当前调用方全部用条件展开，无实际触发                      | 若出现此类调用方，签名前做一次 `JSON.parse(JSON.stringify(data))` 归一 |
| 3   | `apps/miniapp/src/http/axios-client.ts:219-224` + `wechat-sign.ts:163-181`         | signKey 签发失败（网络抖动 / 42901）一律 `endAuthSession()` 登出；签发只在 key 缺失或临近过期时发生，概率低但失败代价大（有效 AT/RT 被清）                                                          | 区分「可重试网络错误」与终态 401xx；至少把 42901 按可重试处理          |
| 4   | `apps/miniapp/src/api/wechat-sign.ts:166-180`                                      | `ensureSignKey(..., { force })` 无生产调用方（40112 走「先清存储再签」），属未被使用的 API 面                                                                                                       | 删除 `force` 或让 40112 分支显式用它                                   |
| 5   | `apps/miniapp/src/pages/login/wechat-error.ts:24-32`                               | 40131 的文案固定为「重新点击微信一键登录」，但 `/phone` 的 phone code 失效同样返回 40131；此时正确动作是重点手机号按钮（客户端可自动取 loginCode 走短路径）                                         | 文案同时提「手机号快速验证」与「微信一键登录」两个按钮                 |
| 6   | `apps/miniapp/src/api/wechat.ts:68-80`                                             | 40121 / 40122 / 40105 / 40109 未映射，落到 `UNKNOWN` 并透出服务端英文 message；40122 在 admin AT 误入小程序存储时才可达                                                                             | 至少把 40121/40122 映射为「当前端不可用，请重新登录」                  |
| 7   | `apps/miniapp/src/http/axios-client.ts:93-103`                                     | skip 列表含 `AuthRoutes.OPAQUE_USER_LOGIN_*`，但服务端这三个端点**不是** SignFree（native 无 AT 必 40112）；今天 OPAQUE 在小程序不可用所以无影响，但列表注释「服务端 SignFree」不成立               | 从列表移除并注明「无 AT 无法签」，或等 OPAQUE 端策略落地再对齐         |
| 8   | `apps/miniapp/src/http/axios-client.ts:279-297`                                    | 本地登出后迟到的 40112/40113：`isCurrentSession` 在「当前无 AT」时返回 true，会**无签名重放一次**原请求；服务端在 handler 前拒绝，无副作用，只是多一笔请求 / 无谓日志                               | 重放分支要求「发出去的 AT 非空且仍等于当前 AT」                        |
| 9   | `apps/miniapp/src/api/auth-token.ts:194-204`                                       | `createSignCredentialSlot.get` 在 storage 里是坏 JSON / 旧值时直接返回 `null`，忽略内存兜底值（只有 `setItem` 失败过才相关）                                                                        | 先校验 storage 值，非法时回落到 `unsavedValue`                         |
| 10  | `apps/miniapp/src/api/wechat.ts:280-306,350-374`                                   | `phoneCode` / `loginCode` 空串不在本地拦截，直送服务端 DTO 校验 → 400xx → `UNKNOWN`（提示不友好）                                                                                                   | 本地空值守卫，复用现有文案                                             |
| 11  | `apps/miniapp/src/pages/login/index.vue:206-224`                                   | `wechatLoading` 为 true 时手机号事件被直接丢弃——此时微信已发出（并计费）code；另 `suggestPhoneStep` 字段页面未消费                                                                                  | 至少提示「稍后再试」；或把 code 暂存到 loading 结束                    |
| 12  | `apps/miniapp/test/runtime/login.spec.ts:57-70`                                    | runtime 只断言文案；计划 §5.2 第 8 项（automator stub `wx.login` / 触发手机号事件验证页面分支）**未交付也未登记**                                                                                   | 列入 Batch C（真机前）或补一条 `test:weapp` automator 用例             |
| 13  | `apps/miniapp/src/api/wechat.test.ts:99-113`                                       | 用例名「get 无 body（手机号登录端点向量）」实际是 POST `/auth/wechat/phone`，名称误导                                                                                                               | 改名                                                                   |
| 14  | `apps/miniapp/src/api/wechat.test.ts`（bind/unbind/change 组）                     | 这些 API 在 `httpClient` 层被 mock，**没有测试钉住「它们会被签名」**；只有 `/auth/wechat/status` 在 `axios-client.test.ts` 覆盖                                                                     | 加一条「bind 请求带 X-Sign」的 adapter 替身用例                        |
| 15  | `apps/miniapp/src/api/wechat.test.ts:165-187`                                      | 计划 §7.3 要求「userName 保持」，该用例只断言 AT/RT/signKey，未断言 `getAuthSession()?.userName`（JWT 里是 admin）                                                                                  | 补一条断言                                                             |
| 16  | `apps/miniapp/src/api/device.ts:73-81`                                             | `ensureDeviceRegistered` 无单飞：两个并发登录入口可能登记两个 deviceId（UI 的 loading 守卫使概率极低）                                                                                              | 加模块级 pending 单飞（与 `ensureSignKey` 同款）                       |
| 17  | `apps/miniapp/README.md`                                                           | 没有微信登录方式 / 环境变量 / 真机前置（合法域名、隐私指引、主体资质）段；计划 §8 把它列为交付物                                                                                                    | 归 Batch C 文档收口                                                    |
| 18  | Batch A 遗留（`apps/server/libs/auth/.../wechat-auth.service.ts:375-399`、`:521`） | 解绑仍是「删该用户全部微信绑定」；手机号 code 校验前已 GETDEL bindTicket（一次坏 code 烧票）。客户端已按文案清 ticket，不在本批修                                                                   | 见 Batch A Review P2-13 / P2-4；Batch C 若扩 `openid` 参数再改         |

### 测试与门禁（本轮复跑）

| 命令                                                | 结果                                                                                                                                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm -C apps/miniapp test`                         | 16 文件 / 189 passed + 1 skipped（OPAQUE 整组 skip 保留）                                                                                                                              |
| `pnpm -C apps/miniapp test:runtime`                 | 5 文件 / 9 passed（真实编译产物 + headless 登录页）                                                                                                                                    |
| `pnpm -C apps/miniapp types:check`                  | 0 error                                                                                                                                                                                |
| `pnpm -C apps/miniapp lint`                         | 0 error                                                                                                                                                                                |
| `pnpm -C apps/miniapp build` / `build:weapp` ×2     | 成功；主包 1521.6 KB **两次一致**（无 ±KB 漂移）                                                                                                                                       |
| `pnpm -C apps/miniapp check:size` / `check:analyze` | 1521.6 KB < 2048 KB；包体预算检查通过                                                                                                                                                  |
| `pnpm walnut boundaries`                            | 无问题（turbo boundaries 全量扫描）                                                                                                                                                    |
| `pnpm walnut lint:docs-refs` / `lint:doc-ts`        | 全绿                                                                                                                                                                                   |
| `pnpm walnut build:docs`                            | VitePress 渲染与死链阶段通过；pagefind 后处理本机失败（既有 R1-3C-4 环境问题，非本批文档；2026-12-14 已修：`indexingCommand` 直调 workspace 内 pagefind CLI，本地 exit 0 / 298 pages） |
| `oxfmt --check`（本批 11 个文件）                   | 通过                                                                                                                                                                                   |
| `pnpm walnut format:check`（全仓）                  | **红**：5 个文件全在 `apps/server`（observability / metrics，R3 在途），**不在本批改动面**；本批文件均绿                                                                               |
| 一次性探针（未落测试）                              | Node `createHmac` 交叉：64/65 字节 key、长消息、emoji/中文、两条业务向量、RFC 4231 六条——全部一致                                                                                      |

### 遗留

- 真实凭证 smoke 已恢复：2026-12-12 所有者重新提供 Secret，写入 `env-local` 并跑
  `WECHAT_MINIAPP_SMOKE=1` 的真实 `code2Session` smoke，1 test passed
  （appIdPrefix `wx9028`，errcode 40029）。真机验收仍阻塞：**`accountbasicinfo` 实测
  `principal_type=0`（个人主体）**，微信手机号快速验证组件不可用（见路线图 §6.1.1），
  需要短信 OTP 兜底或主体升级。
- 本地后端 + stub 微信的小程序端到端联调（计划 §5.2 验收项）仍未做；本轮以单位/运行时测试
  与构建产物核对代替，不声称端到端通过。
- 计划 §5.2 第 8 项（DevTools automator stub `wx.login` / 手机号事件）未交付，已登记为 P2-12，
  建议并入 Batch C 的真机前清单。
- P2-1（64 字节 HMAC key 边界向量）是唯一「离生产最近」的测试缺口：生产 key 恒为 64 字节，
  建议下一次触碰 `hmac-sha256.ts` 时顺手补上；本轮按「P2 不修」口径未改。
- 个人主体下手机号组件不可用，OTP 兜底计划见
  [App realm OTP 计划](./auth-app-realm-otp-plan.md)（编写中）。
- 本轮未 commit / 未 push；工作区仍含 R1 批次 3 / R2 批次 B / R3 等在途改动，未触碰。
