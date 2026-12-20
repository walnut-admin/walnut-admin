---
docType: reference
owner: shared
---

# <WPageTitle></WPageTitle>

:::warning
- 由claude生成
:::

## 介绍

在调研现代密码认证方案的过程中，我最初接触到的是 SRP（Secure Remote Password）协议。
SRP 的核心思想是：密码始终只保存在客户端，登录过程中不会将明文密码发送至服务端，从而降低服务端因数据泄露导致密码被窃取的风险。

基于这一特性，我曾尝试将 SRP 集成到现有系统中。但在 Node.js 生态中，能够实际使用且仍然维护的 SRP 实现非常有限，相关库大多处于不活跃状态，难以满足生产环境的需求。

在进一步的调研中，我了解到 OPAQUE 协议。OPAQUE 可以视为在 SRP 思想基础上的一次重要演进：
它在安全模型上进行了改进，解决了 SRP 已知的一些安全隐患，并采用了更现代的密码学设计，被认为是当前较为先进的 PAKE（Password-Authenticated Key Exchange）协议之一。

与 SRP 不同的是，OPAQUE 在 Node.js 社区中已经出现了较为活跃且可用的第三方实现，并且具有一定的社区关注度。因此，我最终选择将 OPAQUE 协议从前端到后端完整集成到系统中。

从实现角度来看，OPAQUE 底层涉及较为复杂的密码学原语和协议细节；但对于应用开发者而言，实际需要理解和控制的变量与流程是有限的。只要正确处理这些关键参数，即可安全地完成整个认证流程，而无需深入实现底层密码学算法。

下文将提供相关参考链接，便于进一步了解 OPAQUE 协议的设计与原理。同时，也会给出当前系统中已实现部分的流程图，用以直观展示前后端在认证过程中的整体交互与数据流转。

> **2026-12-16 统一 OPAQUE 现状（含 miniapp 全量上线与严格 `opaque-v1`）**：
>
> - 登录端点为 `POST /auth/opaque/login/start` / `POST /auth/opaque/login/finish` /
>   `POST /auth/opaque/login/client-error`；旧 `/auth/opaque/user/login/*` 仅保留为
>   admin-web / admin-desktop 兼容别名。客户端覆盖 **admin-web / admin-desktop / mobile-app /
>   miniapp**：miniapp 经 WXWebAssembly 适配具备 `opaqueClient:true` 与 `capSolver:'cap-wx'`，
>   密码登录 / 设置 / 修改 UI 已落地，不再 OTP-only。
> - start 接受 `identifier`（userName / 已验证邮箱 / 已验证手机号，`identifierType` 可省略自动识别），
>   服务端解析到账号后返回 canonical `userName`，finish 用 canonical `userName` 完成握手；realm 由账号
>   `user.realm` 决定，登录不带 realm。
> - 新写入 / 注册 / 改密 / 重置的口令身份 metadata 为
>   `{ format: 'opaque-v1', algo: 'opaque', version: 1 }`；**只有 `metadata.format === 'opaque-v1'`
>   可按 OPAQUE 读取**（`apps/server/libs/identity/src/user_identity/opaque-format.ts`）——缺失
>   metadata、旧 `app-password-v1` 与任何未知显式格式一律不按 OPAQUE 读取，`GET /auth/opaque/user/status`
>   返回 `{ set, usable, resetRequired }`，需经 OTP 重置 / 首设覆盖为 `opaque-v1`（旧格式识别分支已
>   移除；历史 migration / audit 保留）。
> - 旧 app 账号密码（`/auth/app/password/*`、旧模块 / 设置 / `@node-rs/argon2`）已移除；口令强度由
>   `POST /auth/password/strength/check`（k-anonymity SHA-1 前缀；本地语料 + 可选远端 range、1.8s
>   超时 / TTL 缓存 / fail-open）提供，客户端只发送前缀。
> - 下方登录 / 注册流程保留协议交互示意，端点与「已登录补挂口令」语义以本段为准。

## 相关链接

- [体验地址](https://www.walnut-admin.com/)
- [OPAQUE RFC 规范](https://datatracker.ietf.org/doc/rfc9807/)
- [项目使用的 OPAQUE 库](https://github.com/serenity-kit/opaque)
- [库的官方文档](https://opaque-auth.com/)
- [Facebook 的 OPAQUE 实现（Rust）](https://github.com/facebook/opaque-ke)

## 关键影响维度说明

在 OPAQUE 协议的实际集成与使用过程中，有以下 **三个关键维度** 会直接影响整个密码体系的有效性。这些参数一旦发生变更，将导致现有用户密码整体失效，因此需要格外谨慎对待。

### 1. Username（用户名）

由于 OPAQUE 的认证流程中 **不会将密码发送到服务端**，`username` 成为了整个密钥交换过程中的**核心标识位**之一，用于参与密码相关数据的派生与计算。

因此：

- `username` **不应被轻易修改**
- 如果系统后续确实需要支持用户名变更
  → 则 **必须重新生成对应的 OPAQUE 密码数据**
- 否则会导致用户无法通过原有密码完成认证

从协议角度来看，`username` 并不仅仅是一个业务字段，而是密码学流程中的一部分输入。

---

### 2. Server Setup（服务器初始化参数）

在用户注册或登录流程中，后端会通过 OPAQUE Server 执行一次 `setup` 操作，生成一个 **Server Setup 字符串**。

该参数具有以下特性：

- 由后端 OPAQUE Server 生成
- 强烈建议：
  - 存储在 **后端环境变量** 中
  - 初始化后 **不要随意更改**

⚠️ **重要说明**
一旦该 `Server Setup` 参数发生变化：

- 所有已注册用户的 OPAQUE 密码数据将全部失效
- 通过账号密码方式的登录将无法继续使用

因此，该参数应被视为 **全局、不可变的系统级安全配置**。

---

### 3. Server Identifier（服务端标识 / App Name）

在注册或登录过程中，OPAQUE 协议还会使用一个 `identifier` 作为服务端的唯一标识。

在当前系统中，该字段对应的是：

- 应用的 **App Name**
- 一个固定的英文字符串

推荐实践如下：

- 使用稳定、不易变更的英文字符串
- 将其：
  - 存储在后端环境变量中，或
  - 通过统一的应用管理接口进行下发
- **避免频繁修改 App Name / Identifier**

同样地，一旦该标识发生变更，也会导致：

- 现有用户的所有密码数据失效
- 用户需要重新设置密码

---

### 总结

以下任意一个维度发生变更，都会导致 **整个用户库中的密码全部失效**：

- `Username`
- `Server Setup`
- `Server Identifier（App Name）`

因此，在系统设计阶段，应将上述参数明确标记为 **高风险、强约束配置项**，并在产品与技术层面尽量避免后期变更。

## 流程图

:::tabs
== 登录

```mermaid
sequenceDiagram
    participant Client as 客户端<br/>(Frontend)
    participant Server as 服务器<br/>(Backend)
    participant Cache as Redis缓存
    participant DB as 数据库

    Note over Client,DB: 步骤 1: 开始登录
    Client->>Client: opaque.client.startLogin({ password })
    activate Client
    Client->>Client: 生成 clientLoginState<br/>和 startLoginRequest
    deactivate Client

    Client->>Server: POST /auth/opaque/login/start<br/>{ identifier, identifierType?, start }
    activate Server
    Server->>DB: 解析 identifier（userName / 已验证邮箱 / 已验证手机号）<br/>返回 canonical userName 与账号
    DB-->>Server: 返回用户数据<br/>(包含 registrationRecord；legacy / 未知格式不按 OPAQUE 读取)

    Server->>Server: opaque.server.startLogin()<br/>使用 registrationRecord<br/>生成 loginResponse 和 serverLoginState
    Server->>Cache: 缓存 serverLoginState<br/>(TTL: 30秒)
    Cache-->>Server: 缓存成功
    Server-->>Client: 返回 { start, identifier(canonical userName) }
    deactivate Server

    Note over Client,DB: 步骤 2: 完成登录验证（未解析账号同样等时假计算后 40103）
    Client->>Client: opaque.client.finishLogin()<br/>使用 clientLoginState 和 loginResponse
    activate Client
    Client->>Client: 验证并生成:<br/>- finishLoginRequest<br/>- exportKey<br/>- serverStaticPublicKey
    Client->>Client: 验证 serverStaticPublicKey
    deactivate Client

    Client->>Server: POST /auth/opaque/login/finish<br/>{ userName, finish }
    activate Server

    Note over Server: Guard: AuthOpaqueUserGuard<br/>入口策略 assertLoginEntryAllowed（40137 / 40122）
    Server->>Cache: 获取 serverLoginState
    Cache-->>Server: 返回 serverLoginState

    Server->>Server: opaque.server.finishLogin()<br/>验证 finishLoginRequest
    Server->>Server: 生成 sessionKey
    Server->>Cache: 缓存 sessionKey<br/>(临时存储)
    Cache-->>Server: 缓存成功

    Server->>DB: 查找用户信息<br/>getAccessTokenPayloadWhenUserExisted()
    DB-->>Server: 返回 accessTokenPayload

    Server->>Cache: 删除 serverLoginState

    Note over Server: Controller: finishLogin()
    Server->>Cache: 获取 sessionKey
    Cache-->>Server: 返回 sessionKey

    Server->>Server: generateAuthTokens()<br/>生成 JWT 令牌
    activate Server
    Server->>DB: 保存会话信息<br/>(事务操作)
    DB-->>Server: 保存成功
    deactivate Server

    Server->>Cache: 删除 sessionKey
    Server->>Server: 设置 refreshTokenJti<br/>到 Cookie

    Server-->>Client: 返回认证成功<br/>{ accessToken, sessionKey }
    deactivate Server

    Note over Client: 登录成功,保存令牌
    Client->>Client: 如果 rememberMe<br/>保存用户名和密码（所有用户一致，O-10 残余风险已接受）
    Client->>Client: ExecuteCoreFnAfterAuth()<br/>执行登录后核心逻辑
```

== 注册 / 补挂口令

```mermaid
sequenceDiagram
    participant Client as 客户端<br/>(Frontend)
    participant Server as 服务器<br/>(Backend)
    participant DB as 数据库

    Note over Client,DB: 新账号由共享 OTP 入口自动建号（仅 app realm，newUserSignup=1）
    Note over Client,DB: OPAQUE register 语义 = 已登录用户补挂 / 重设口令（含 legacy 行 OTP 重置）

    Note over Client,DB: 步骤 1: 再认证 + 开始注册
    Client->>Server: 旧口令 OPAQUE reauth 或 OTP reauth<br/>→ { reauthToken }
    Client->>Client: opaque.client.startRegistration({ password })
    Client->>Server: POST /auth/opaque/user/register/start<br/>{ start, reauthToken }（JWT 生效）
    activate Server
    Server->>Server: 验 reauth ticket；createRegistrationResponse()
    Server-->>Client: 返回 registrationResponse
    deactivate Server

    Note over Client,DB: 步骤 2: 完成注册
    Client->>Client: opaque.client.finishRegistration()
    Client->>Client: 生成 registrationRecord / exportKey
    Client->>Server: POST /auth/opaque/user/register/finish<br/>{ finish, reauthToken }（JWT + 事务）
    activate Server
    Server->>DB: 按当前 userId upsert password identity<br/>metadata = { format:'opaque-v1', algo:'opaque', version:1 }
    DB-->>Server: 写入成功
    Server->>Server: 全端下线 + 授权版本 INCR
    Server-->>Client: 返回 { success: true }
    deactivate Server

    Note over Client: 用新口令重新登录（改密 / 注册成功即全端下线）
```

> `GET /auth/opaque/user/status` 可在客户端渲染「已设置 / 可用 / 需重置口令」；
> 仅 `opaque-v1` 行可按 OPAQUE 使用；缺失 / 旧 `app-password-v1` / 未知格式行返回
> `resetRequired=true`，经 OTP 证明后再走 register / forget 重置写入 `opaque-v1`，旧 Argon2
> 口令不会被验证（旧格式识别与历史遗留兼容分支已移除，历史 migration / audit 行保留）。
:::

## 补充说明

### exportKey

登录完成后，客户端持有一个 64B（base64url 86 字符）的 **exportKey**。它的定位是**客户端加密根**，与签名根 `sessionKey` 分离：

- **来源**：OPAQUE 用 `finishOpaqueLogin().exportKey`（客户端本地导出，账号 + 口令稳定）；其他认证方式（OTP / OAuth / 微信 / QR / device claim）成功后由客户端本地 CSPRNG 生成。
- **服务端不参与**：登录响应 / SSE / OpenAPI 不含该字段；服务端不签发、不知道它。
- **当前用途**：客户端内存态保留（refresh / rotate 保留、登出清除）。本地持久 vault 暂未按登录方式分叉、把 exportKey 接成 KEK 根（高价值 vault 走统一 app 级解锁或设备根），KEK 方案待后续拍板；`@walnut/crypto-sdk` 提供通用 `deriveExportKeySubkey`（HKDF，分域）供后续消费。
- **不参与签名**：不得把它当签名 key，也不得派生 `sk1-` / `pk1-` 私钥；它也不是 E2E 密钥。

> 依据：[签名与加密体系](/content/shared/sign) 的材料表与 [ADR 0053](/content/adr/0053-client-sdk-four-packages-and-session-key-policies) §6；客户端状态见 `apps/admin/src/store/modules/user/login-export-key.ts`、`apps/miniapp/src/utils/export-key.ts`、`apps/mobile-app/src/session/session.ts`。
