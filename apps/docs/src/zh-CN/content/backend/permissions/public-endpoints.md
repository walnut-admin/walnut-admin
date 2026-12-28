---
docType: reference
owner: auth
stability: iterating
stabilityReason: 公共接口 profile 台账与登录页 CAP 耦合仍在收口；运行期鉴权不变，待后续轮次稳定后转稳定
---

# 公共接口与 Guard 边界

> **定位**：哪些接口匿名可达、实际过了哪些 Guard / 拦截器、新增公共接口怎么声明。
> **读者**：接登录链 / 客户端的新功能、排查 401 / 406、评审新公共接口的后端与前端开发者。
> **范围**：Nest Controller HTTP 与 SSE（Anonymously reachable handler）；raw Express 探针 / 指标 / 文档 / 静态资源单列在 §2.4。Guard 实现见 [安全与 guard 链](../modules/security.md)，全链见 [设备与请求安全](./request-security.md)。

## 1. 先分清四个说法 {#terminology}

| 说法              | 含义                                                                                                                             | 本文如何标注                                  | 常见误解                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------- |
| **匿名可达**      | `@Public({ auth })` 声明：`auth:'none'` 为 JWT Free，`auth:'optional'` 为 JwtOptional（带有效 AT 会识别，坏 / 过期 AT 降级匿名） | §7 完整清单                                   | 不等于免所有 Guard                                       |
| **guard-free**    | 请求完全不进入 Nest 的 middleware / Guard / Interceptor / Filter 链                                                              | 只有 raw Express 路由成立（见 §2.4）          | Nest Controller 中**没有**真正的 guard-free 接口         |
| **免拦截器**      | 全局响应包装 / 响应签等拦截器被端点显式跳过                                                                                      | `@FreeResponse` / `@ResponseSignBootstrap` 等 | `@Public` 不会跳过拦截器                                 |
| **40116 / 40117** | CAP 的业务错误码，位于 **HTTP 200** 响应壳的 `body.code`（全局异常过滤器统一成 200）                                             | §4 案例                                       | 不是 HTTP 401；策略不要求挑战时缺 token 仍可能得到 40117 |

核心结论：**匿名可达只代表身份（JWT）层面免认证或可选认证。IP、Security、Risk、Admission、Throttler 以及全局拦截器仍会执行；Device / CAP / Sign / MFA / Lock 是否生效由各端点显式声明决定。**

## 2. 一条请求实际经过什么 {#pipeline}

`apps/server/apps/api/src/main.ts` 顶部注释给出的顺序是：

```text
middleware -> guards -> interceptors -> pipes -> interceptors -> handler
```

### 2.1 中间件与全局 Pipe / Interceptor / Filter

- **中间件**：`middleware.module.ts` 的完整链（Favicon…Logger）对所有路由生效，公共接口同样经过。
- **全局 Pipe / Filter**：`main.ts` 的 `ValidationPipe`（transform / whitelist / forbidNonWhitelisted / forbidUnknownValues）；`error.module.ts` 的唯一 `APP_FILTER` `WalnutAdminFilterExceptionAll` 把异常统一写成 **HTTP 200 + `body.code`**。
- **全局拦截器**：`main.ts` 的 `ClassSerializerInterceptor(excludeExtraneousValues: true)`；`app.module.ts` 的 `APP_INTERCEPTOR` 见 §2.3。
- **URI 版本前缀**：`main.ts` 的 `enableVersioning` 让实际 wire 路径带 `/<APP_API_PREFIX>/v<APP_API_VERSION>`（如 `/w/v1`）；本文清单用 openapi 无前缀形态。

### 2.2 全局 Guard 链 {#guard-chain}

注册顺序真源是 `apps/server/apps/api/src/app/app.module.ts` 的 `APP_GUARD` 数组；阶段登记见
`apps/server/apps/api/test/architecture/auth-pipeline.registry.ts`，顺序由 `guard-order.drift.spec.ts` 机械校验。
当前顺序：

```text
IP -> Security -> Device -> Risk(前) -> CAP(前) -> JWT -> Admission -> Risk(后) -> CAP(后) -> MFA -> Sign -> Lock -> Throttler -> Authorization
```

Risk 与 CAP **各注册两次**（认证前按设备 / IP，认证后叠加用户维度），不是重复注册笔误。各 Guard 的实现、错误码与配置细节以
[安全与 guard 链](../modules/security.md) 为准，本文只描述它们对**匿名端点**的边界：

| Guard           | 匿名端点上的行为                                                                                                                                  | 跳过 / 条件                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| IP              | 始终检查永久 / 临时 IP 黑名单                                                                                                                     | 当前源码没有 `IpFree` 调用；不要为了「公共接口」新增 IP 豁免                                                          |
| Security        | 始终检查 UA、恶意路径、bot、白名单                                                                                                                | 仅 dev 的 Postman 噪声旁路，不是安全边界                                                                              |
| Device          | 校验签名 `DEVICE_ID` cookie / 原生 `x-device-id` 与设备行；封禁 / 锁定 / IP 漂移                                                                  | `@WalnutAdminGuardDeviceFree()` 跳过；**跳过时不会写 `request.auth.device`，`verified` 为 false**                     |
| Risk（前 / 后） | 无单独 Free；能解析设备时评估并写 `request.risk.comprehensive.recommendation`；无设备 / 评估异常按端点敏感度处理                                  | `/auth/**`、`/security/**` 的登记见 `risk.sensitivity.ts`；未登记默认 fail-open                                       |
| CAP（前 / 后）  | 「要不要做」由 `AuthPolicyService.evaluateCap` 决定；有 Risk recommendation 后才真正校验 token                                                    | `@CapFree()` 全端免；`@CapFree('native')` 只对服务端核实的原生会话免；Postman 仅 dev；策略 `require_cap=false` 可关闭 |
| JWT             | `@Public({auth:'none'})`（JwtFree）跳过；`optional` 继续解析 AT，但坏 / 过期 AT 返回 null 降级匿名；受保护端点才返回 40101 等                     | `@Public` 组合装饰器自动写 JWT metadata；不要只写裸 JwtFree/JwtOptional 而缺 `@Public`                                |
| Admission       | 始终运行：非法 clientType 声明 40099；非 AuthFlow 的 Public 若声明了 `@RequireClientType`，仍按声明端收窄；AuthFlow=`login` 才走入口策略 / 白名单 | `AUTH_ADMISSION_MODE` 决定已认证 access 的 enforce 面；Public 端点不会因「匿名」自动跳过本 Guard                      |
| MFA             | 无 `request.user` 时跳过                                                                                                                          | `@MFAFree()` 或策略 / 角色不要求时跳过；带 AT 的 optional 端点仍可能受限                                              |
| Sign            | **无 `SignFree` 时，Public / 匿名也要求 v3-pre 或 v3 请求签**；`@NativePreAuth` 只对原生 pre-auth 免签，浏览器声明不豁免                          | `@WalnutAdminGuardSignFree()`；SignFree 端点上带 sk1 的已认证请求还会 best-effort 验签以准备响应签                    |
| Lock            | 无 `request.user` 时跳过                                                                                                                          | `@LockFree()`                                                                                                         |
| Throttler       | 始终执行；`@WalnutAdminDecoratorThrottle(...)` 覆盖该端点 limit / ttl / blockDuration                                                             | 未发现 `SkipThrottle`；CAP / 设备引导 / 登录链有各自限流                                                              |
| Authorization   | `@HasPermission` / `@HasRole` 的全局唯一执行点；**`@Public` 直接跳过**                                                                            | `@DynamicAuthorization` 跳过静态 PERMISSION；无资源元数据直接放行（缺准入元数据归 Admission）                         |

三个容易踩的隐含规则：

1. **CAP 依赖 Risk 已写 recommendation。** 若 Risk 没留下决策：`risk.sensitivity.ts` 标记为 fail-close 的端点返回 40667；其余 fail-open 并写 `meta.riskDegraded`，此时 CAP 不会要求 token。CAP token 缺失 / 无效时，`shouldChallenge=true` → **40116**，否则 → **40117**（形态非法是 40111）。
2. **`@DeviceFree` 不等于没有设备身份。** Risk 仍可用 `getWalnutAdminDeviceId()` 的签名 cookie / header 回退来做评估；但 `request.auth.device.verified` 不会被 DeviceGuard 写入，因此依赖已核实设备的 CAP `@NativePreAuth` 延迟分支不会成立。
3. **Admission 不是只保护登录态。** 匿名端点上的非法 `x-client-type` 声明仍会得到 40099；非入口 Public 若声明了 `@RequireClientType`，Admission 会在 R1 分支按合法声明端收窄。

### 2.3 全局拦截器与响应通道

`app.module.ts` 的 `APP_INTERCEPTOR` 注册顺序（请求侧先入，响应 map 反向）：`ResponseSign` → `ResponseSuccess` → `AuthContextFinalize` → `ALSRequestInterceptor`；另有 `main.ts` 的 `ClassSerializerInterceptor`。

| 拦截器 / 管道              | 对公共接口的作用                                                                    | 跳过方式                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| ResponseSign               | 有会话 / 设备签名材料即按默认计划签成功响应与安全 4xxxx 错误壳；**无路径白名单**    | `@FreeResponse` 最先短路；`@WalnutAdminDecoratorResponseSignBootstrap()` 只跳响应签（仍走信封 / 准入 / 请求签） |
| ResponseSuccess            | 返回统一 `{ code, msg, data, meta? }` 壳并透出 `meta.riskDegraded`                  | 仅 `@FreeResponse` 跳过                                                                                         |
| AuthContextFinalize        | handler 前冻结 `request.auth`；对 JwtFree / JwtOptional 不做 post-auth subject 断言 | 无 `request.auth` / 非 HTTP                                                                                     |
| ALSRequestInterceptor      | 建立请求级 ALS / 数据权限上下文；匿名进入匿名 RLS 通道                              | 登录链等系统通道需显式 `@WalnutAdminDecoratorDataScopeSystemChannel()`                                          |
| ClassSerializerInterceptor | 按 DTO `@Expose()` 过滤响应字段                                                     | 不随 `@Public` 跳过                                                                                             |

公开端点响应通道例外：

- `@FreeResponse`：`POST /security/cap/challenge`、`POST /security/cap/redeem`、`GET /auth/oauth/gitee/callback`、`GET /auth/oauth/github/callback`；返回 cap.js 原生对象 / 顶层跳转 HTML，不套壳、不响应签。
- `@WalnutAdminDecoratorResponseSignBootstrap()`：`POST /system/device/initial`、`POST /security/sign/challenge`、`POST /security/sign/initial`、`POST /security/sign/aes-key`、`GET /security/rsa/public-key`；仍走正常信封、准入与请求签。
- `GET /auth/oauth/{gitee,github}/sse/:fp` 是 `@Sse` 事件流，频道由签名设备 cookie 绑定；方法级 `@WalnutTx` / `@AuthLog` / `@EncryptResponse` / `@UseGuards(...)` 在全局链之后生效，§7「其余声明面」逐条列出。

### 2.4 真正绕开 Nest 的 raw Express 路由

下面这些路由由 `main.ts` 在 `app.listen()` 调用前用裸 Express 挂载；它们**不进入** Nest middleware / Guard / 全局拦截器 / 全局 Filter / openapi：

| 方法与路径                             | 说明                                                               |
| -------------------------------------- | ------------------------------------------------------------------ |
| GET `/health/live`                     | 存活探针；`probes.composition.ts`，只返回最小 JSON                 |
| GET `/health/ready`                    | 就绪探针；真实依赖探测（PG / Redis），生产由 nginx 隐藏 `/health/` |
| GET `/internal/metrics`                | 默认关闭；启用时要求 Bearer token                                  |
| GET `/api`                             | 非生产环境的 Scalar API Reference（`app.use` raw Express）         |
| GET `/{apiPrefix}/v{version}/static/*` | Express 静态资源；无 Nest Guard / 拦截器                           |

这些是**架构上的 guard-free**；不要在公共接口表里把它们和 `@Public` handler 混在一起，也不要因为某个业务端点「想被探活」就照搬它们绕过 Nest 链。

## 3. 有效链判定：看声明，不看路径前缀 {#effective-chain}

端点是否匿名、是否需要 CAP / 设备 / 签名，必须由装饰器元数据决定，不能按 `/auth/**` 或 `/security/**` 前缀推断：

- `/auth/refresh`：`SignFree` + `MFAFree` + `LockFree`，但 Device / CAP / Risk 生效；
- `/auth/wechat/login`：`CapFree` + `SignFree`，但 Device / Risk / Throttle 生效；
- `/security/sign/*`：`DeviceFree` 只是不做 DeviceGuard；controller 强制设备来源，Risk 为 fail-close；
- `/system/user/preference/read`：Public optional，CAP 未豁免（§4）；`GET /`：Public，Sign / CAP 未豁免（§5）。

路径前缀只用于风险敏感度家族：`/auth` 与 `/security` 的新端点必须在 `risk.sensitivity.ts` 显式归类，否则对应 drift 会红。不要把它扩展成「按路径自动放行 Guard」。

## 4. 重点案例：`GET /system/user/preference/read` 为什么返回 40116 {#preference-40116}

### 4.1 声明

端点（`apps/server/apps/api/src/modules/system/identity/user_preference.controller.ts`）：`@Public({ auth: 'optional' })`（匿名读默认、有效 AT 读本人、坏 / 过期 AT 降级匿名）；`LockFree` / `SignFree` / `MFAFree` / `DeviceFree`；**没有 `CapFree`**；四端 `@RequireClientType`。

### 4.2 登录页的调用链

1. `/auth` 是 Mainout 布局的子路由（`apps/admin/src/router/routes/mainout.ts`）。
2. Mainout 布局（`apps/admin/src/layout/mainout/index.vue`）对 `router.currentRoute` 做 immediate watch，进入路由即调用 `useAppStoreUserPreference().onInitPreference()`。
3. store（`user-preference.ts`）调 `getPreferenceAPI()`；API 文件（`apps/admin/src/api/system/user_preference.ts`）请求 `SystemEndpointRoutes.USER_PREFERENCE_READ`。
4. 登录页首次加载（无 AT、有已引导设备 cookie、无 CAP token）时，这个 Public optional 端点走完整 Guard 链并触发 CAP；前端 40116/40117 效果链负责弹窗 / 处理。

### 4.3 Guard 组合

1. **Device**：`@DeviceFree` 跳过，不写已验证设备；Risk 仍用签名 `DEVICE_ID` cookie（或原生 header）回退评估。
2. **Risk（前）**：有设备时写 `request.risk.comprehensive.recommendation`；无设备 / 异常时本路径未登记于 `risk.sensitivity.ts` → fail-open，**不写 recommendation**。
3. **CAP（前）**：未 CapFree → `AuthPolicyService.evaluateCap` 按 admin-web 默认档位 / 策略要求 CAP。有 recommendation 时：token 缺失 / 无效 + `shouldChallenge=true` → **40116**；false → **40117**（仍要求 CAP，供无感刷新）。无 recommendation → 非敏感端点 fail-open + `riskDegraded`，不要求 token。
4. **JWT**：Optional 通过后无 / 坏 AT 为 null，返回匿名默认偏好；有效 AT 返回本人偏好。CAP 在 JWT 认证前执行；`isPublic=true` 也使原生 pre-auth 的 CAP 延迟分支不适用。
5. **CAP（后）**：同一请求在 JWT / Admission / Risk（后）后再跑；带 AT 时按 AT `ct` 策略。

### 4.4 边界与后续

- **40116 是条件组合**：非 CapFree + 策略未关闭 requireCap + Risk 有 recommendation + `shouldChallenge=true` + 缺有效 CAP token；缺任一条件可能变成 20000、40117、40667 或跳过。
- 端点只返回本人偏好或匿名默认值，fail-open 不泄露他人数据；但登录页 CAP 依赖它是事实契约，当前没有显式 CAP bootstrap 端点。
- **不要为性能给偏好接口加 `CapFree`**，除非先完成登录页 CAP 触发解耦（专用触发端点 + 前端切换 + 四端回归）并经产品 / 安全确认。
- 无 DB 回归：`cap.guard.spec.ts` 的登录页触发组合锁定 40116 / 40117 / fail-open；`public-api.drift.spec.ts` 锁定 profile `self-read-cap-gated` 与 Free 集合。

## 5. 其他必须记住的边界案例 {#cases}

- **`GET /`（Public、仅 DeviceFree）**：Sign 未豁免；e2e 用匿名单因子签名访问，裸请求缺签名 40112；CAP 也未豁免。它不是「设备引导前无防护探活」；探活需求优先评估 raw 探针或明确安全决策。
- **`GET /security/rsa/public-key`**：Cap / MFA / Sign Free，但 **DeviceGuard 未 Free**，带 `@ResponseSignBootstrap`；Risk fail-open。
- **`POST /security/sign/{challenge,initial,aes-key}`**：Device / Cap / Sign / MFA / Lock Free，JwtOptional；controller 强制设备来源（浏览器签名 cookie；原生有效 AT + `x-device-id` 绑定）；Risk fail-close；`challenge` 另有 Throttle。
- **`POST /auth/signout`**：`CapFree('native')` 仅服务端核实的原生会话免 CAP，浏览器仍 CAP；另有 `AuthRequestOriginGuard` + `JwtRefreshGuard` + Tx。
- **`POST /auth/refresh`**：Sign / MFA / Lock Free，AuthFlow=refresh；Device / Risk fail-close / CAP 仍在，另有 Refresh guard + Tx。
- **显式 Cap / Sign / Device Free 的登录入口**（WeChat、QR exchange、device intent claim/summary、Google 的 SignFree）都是 `login-entry` 的 `waiver`；勿复制。

## 6. 公共接口 profile 分类 {#profiles}

以下为治理 / 文档用闭集（`apps/server/apps/api/test/architecture/public-api.registry.ts`）：

| Profile               | 含义 / 默认特征                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `out-of-band`         | 非 Nest raw Express；绕开全部 Nest 链、不进 openapi                                                         |
| `anon-minimal`        | 匿名基础设施 / 引导；JWT Free，通常 Cap/Device/Sign Free；IP/Security/Risk/Admission/Throttler + 拦截器仍在 |
| `sign-bootstrap`      | 签名 / 加密材料引导；JwtOptional 或 JWT Free，Cap/Sign Free；Risk 与 Device 义务按端点不同                  |
| `self-read-cap-gated` | 本人偏好读兼登录页 CAP 触发；JwtOptional，Device/Sign/MFA/Lock Free，**CAP 未 Free**，Risk 默认 fail-open   |
| `login-entry`         | 登录入口；默认 Device+Risk+CAP+Sign；cap/device/sign Free 必须显式 waiver                                   |
| `credential-flow`     | refresh / signout；显式 Free 与凭据 Guard，不是公开 API                                                     |
| `oauth-channel`       | OAuth callback / SSE；Device+CAP+Risk 生效，Sign Free；callback raw HTML，SSE 设备 cookie 绑频道            |
| `sign-gated-probe`    | Public 但 Sign 仍生效的探活；仅 DeviceFree                                                                  |

## 7. 公共接口完整清单 {#inventory}

> **单一真源**：逐条对应 `apps/server/apps/api/test/architecture/public-api.registry.ts`；增删端点或改 AuthMode / Free / 额外声明面必须同步，`public-api.drift.spec.ts` 校验源码与文档完整性。`authMode`：`none` = `@Public()`（JWT Free），`optional` = `@Public({ auth: 'optional' })`（JwtOptional）。「显式 Free」只列源码可见的 Guard Free；`jwtFree` 仅 OAuth / OTP / Google 的类级显式写法。
>
> 未列 `FreeResponse` 的走统一成功壳；未列 `ResponseSignBootstrap` 的按默认响应签（有材料即签）。`login-entry` 未列 Free 的维度均生效；`NativePreAuth` 只对原生 pre-auth 免 Sign。其余声明面包含方法级 `Tx` / `AuthLog` / `EncryptResponse` / `DataScopeSystemChannel` 与 `@UseGuards` 额外 Guard。

### 7.1 `anon-minimal`

| 方法与路径                           | authMode / AuthFlow | 显式 Free                               | 其余声明面                          |
| ------------------------------------ | ------------------- | --------------------------------------- | ----------------------------------- |
| GET `/auth/app/capabilities`         | none / —            | capFree, deviceFree, signFree           | —                                   |
| GET `/auth/capabilities`             | none / —            | capFree, deviceFree, signFree           | —                                   |
| POST `/auth/password/strength/check` | none / —            | capFree, deviceFree, signFree           | —                                   |
| POST `/app/monitor/user/state`       | none / —            | capFree, deviceFree, signFree           | Tx, DataScopeSystemChannel          |
| POST `/system/device/initial`        | none / —            | capFree, deviceFree, signFree           | Tx, Throttle, ResponseSignBootstrap |
| GET `/system/lang/list/public`       | none / —            | capFree, deviceFree, lockFree, signFree | —                                   |
| GET `/system/locale/message/:locale` | none / —            | capFree, deviceFree, lockFree, signFree | —                                   |
| GET `/app/setting/public`            | none / —            | capFree, deviceFree, lockFree, signFree | —                                   |
| POST `/security/cap/challenge`       | none / —            | capFree, deviceFree, lockFree, signFree | Throttle, FreeResponse              |
| POST `/security/cap/redeem`          | none / —            | capFree, deviceFree, lockFree, signFree | Throttle, FreeResponse              |

### 7.2 `sign-bootstrap`

| 方法与路径                      | authMode / AuthFlow | 显式 Free                                        | 其余声明面                                                      |
| ------------------------------- | ------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| GET `/security/rsa/public-key`  | none / —            | capFree, mfaFree, signFree                       | ResponseSignBootstrap；**Device 未 Free**                       |
| POST `/security/sign/challenge` | optional / —        | capFree, deviceFree, lockFree, mfaFree, signFree | Throttle, ResponseSignBootstrap；controller 强制设备来源        |
| POST `/security/sign/initial`   | optional / —        | capFree, deviceFree, lockFree, mfaFree, signFree | ResponseSignBootstrap；controller 强制设备来源                  |
| POST `/security/sign/aes-key`   | optional / —        | capFree, deviceFree, lockFree, mfaFree, signFree | ResponseSignBootstrap, EncryptResponse；controller 强制设备来源 |

### 7.3 `self-read-cap-gated`

| 方法与路径                         | authMode / AuthFlow | 显式 Free                               | 其余声明面                                                  |
| ---------------------------------- | ------------------- | --------------------------------------- | ----------------------------------------------------------- |
| GET `/system/user/preference/read` | optional / —        | deviceFree, lockFree, mfaFree, signFree | **CAP 未 Free**（登录页触发）；Risk 未登记 → 默认 fail-open |

### 7.4 `sign-gated-probe`

| 方法与路径 | authMode / AuthFlow | 显式 Free  | 其余声明面                                             |
| ---------- | ------------------- | ---------- | ------------------------------------------------------ |
| GET `/`    | none / —            | deviceFree | **Sign / CAP 未 Free**（匿名需要请求签；缺签名 40112） |

### 7.5 `oauth-channel`

| 方法与路径                        | authMode / AuthFlow | 显式 Free         | 其余声明面                                                              |
| --------------------------------- | ------------------- | ----------------- | ----------------------------------------------------------------------- |
| GET `/auth/oauth/gitee/callback`  | none / —            | jwtFree, signFree | FreeResponse, AuthLog, DataScopeSystemChannel；Guards: OAuthGiteeGuard  |
| SSE `/auth/oauth/gitee/sse/:fp`   | none / —            | jwtFree, signFree | DataScopeSystemChannel；设备 cookie 绑定频道                            |
| GET `/auth/oauth/github/callback` | none / —            | jwtFree, signFree | FreeResponse, AuthLog, DataScopeSystemChannel；Guards: OAuthGitHubGuard |
| SSE `/auth/oauth/github/sse/:fp`  | none / —            | jwtFree, signFree | DataScopeSystemChannel；设备 cookie 绑定频道                            |

### 7.6 `credential-flow`

| 方法与路径           | authMode / AuthFlow | 显式 Free                           | 其余声明面                                                                                 |
| -------------------- | ------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------ |
| POST `/auth/signout` | none / —            | capFreeNative, deviceFree, signFree | Tx；Guards: AuthRequestOriginGuard, JwtRefreshGuard；浏览器仍要 CAP                        |
| POST `/auth/refresh` | none / refresh      | lockFree, mfaFree, signFree         | Tx, DataScopeSystemChannel, NativePreAuth；Guards: AuthRequestOriginGuard, JwtRefreshGuard |

### 7.7 `login-entry`

| 方法与路径                                      | authMode / AuthFlow | 显式 Free                               | 其余声明面                                                                                                                |
| ----------------------------------------------- | ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| POST `/auth/google`                             | none / login        | jwtFree, signFree（waiver）             | AuthLog, DataScopeSystemChannel；Guards: AuthGoogleGuard                                                                  |
| POST `/auth/opaque/login/finish`                | none / login        | —                                       | NativePreAuth, Tx, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard, AuthOpaqueLoginThrottleGuard                |
| POST `/auth/opaque/login/client-error`          | none / login        | —                                       | NativePreAuth；Guards: AuthOpaqueClientTypeGuard                                                                          |
| POST `/auth/opaque/login/start`                 | none / login        | —                                       | NativePreAuth, Tx, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard, AuthOpaqueLoginThrottleGuard                |
| POST `/auth/opaque/user/login/finish`           | none / login        | —                                       | Tx, AuthLog, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard, AuthOpaqueLoginThrottleGuard, AuthOpaqueUserGuard |
| POST `/auth/opaque/user/password/forget/finish` | none / login        | —                                       | NativePreAuth, Tx, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard                                              |
| POST `/auth/opaque/user/password/forget/send`   | none / login        | —                                       | NativePreAuth, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard                                                  |
| POST `/auth/opaque/user/password/forget/start`  | none / login        | —                                       | NativePreAuth, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard                                                  |
| POST `/auth/opaque/user/login/client-error`     | none / login        | —                                       | Guards: AuthOpaqueClientTypeGuard                                                                                         |
| POST `/auth/opaque/user/login/start`            | none / login        | —                                       | Tx, DataScopeSystemChannel；Guards: AuthOpaqueClientTypeGuard, AuthOpaqueLoginThrottleGuard                               |
| POST `/auth/device/intent/claim`                | none / login        | capFree（waiver）                       | Tx；Guards: AuthRequestOriginGuard                                                                                        |
| POST `/auth/device/intent`                      | none / login        | —                                       | Guards: AuthRequestOriginGuard                                                                                            |
| POST `/auth/device/intent/status`               | none / login        | —                                       | Guards: AuthRequestOriginGuard                                                                                            |
| POST `/auth/device/intent/summary`              | none / login        | capFree, deviceFree, signFree（waiver） | —（桌面主进程摘要，无凭据载荷）                                                                                           |
| GET `/auth/oauth/gitee/url`                     | none / login        | jwtFree                                 | DataScopeSystemChannel                                                                                                    |
| GET `/auth/oauth/github/url`                    | none / login        | jwtFree                                 | DataScopeSystemChannel                                                                                                    |
| POST `/auth/otp/verify`                         | none / login        | jwtFree                                 | Tx, AuthLog, DataScopeSystemChannel, NativePreAuth；Guards: OtpGuard                                                      |
| POST `/auth/otp/send`                           | none / login        | jwtFree                                 | DataScopeSystemChannel, NativePreAuth                                                                                     |
| POST `/auth/qr/cancel`                          | none / login        | —                                       | Guards: AuthRequestOriginGuard                                                                                            |
| POST `/auth/qr/ticket`                          | none / login        | —                                       | Guards: AuthRequestOriginGuard                                                                                            |
| POST `/auth/qr/exchange`                        | none / login        | capFree（waiver）                       | Tx；Guards: AuthRequestOriginGuard                                                                                        |
| POST `/auth/qr/status`                          | none / login        | —                                       | Guards: AuthRequestOriginGuard                                                                                            |
| POST `/auth/wechat/login`                       | none / login        | capFree, signFree（waiver）             | Tx, AuthLog, DataScopeSystemChannel, Throttle                                                                             |
| POST `/auth/wechat/phone`                       | none / login        | capFree, signFree（waiver）             | Tx, AuthLog, DataScopeSystemChannel, Throttle                                                                             |

## 8. 新增公共接口检查清单 {#checklist}

1. 选 profile，登记 owner / reason / reviewBy；新类别先在 PR 讨论并更新闭集与文档。
2. 显式 `@Public({ auth, reason })` 并配 JWT 语义；登录入口加 `@AuthFlow('login')` 并进 `auth-entry.registry.ts`；非入口 Public + `@RequireClientType` 按门禁登记豁免。
3. 默认不 Free CAP / Device / Sign；每个 Free 必须说明理由；`login-entry` 的 cap/device/sign Free 需显式 waiver 与安全评审，勿直接复制 WeChat / QR exchange / device summary。
4. 显式 `@RequireClientType(...)` 或登记全端意图；不要依赖「未声明 = 所有端」。
5. `/auth`、`/security` 端点必须在 `risk.sensitivity.ts` 登记；其它路径若属凭据 / 隐私面，评估 fail-close / fail-open。
6. 检查方法级 Guard / 拦截器（Origin / Refresh / OTP / OAuth、Tx、AuthLog、EncryptResponse、DataScopeSystemChannel 等）；勿绕过既有登录链服务签发凭据。
7. 普通 JSON 走统一壳 + 默认响应签；仅非信封用 `FreeResponse`，仅签名材料引导用 `ResponseSignBootstrap`；同步 OpenAPI / 客户端。
8. 更新台账；跑 `public-api.drift.spec.ts` 等无 DB 测试；若改被 auth digest 覆盖的源码，跑 `pnpm walnut auth:manifest` 并提交清单。
9. 涉及登录 / CAP / refresh / 签名需跑对应 `test/api/**` 或 server e2e（PG + Redis）；纯 test/docs 改动记录未跑原因。
10. 同步本页完整清单；不写会腐烂的数量；跑 docs 门禁（docs-refs、doc-ts、doc-budget、doc-norm、build:docs）。

## 9. 单一真源与门禁 {#sources}

- **运行时事实**：控制器装饰器（`@Public`、`@AuthFlow`、`@RequireClientType`、`WalnutAdminGuard*Free`、`@NativePreAuth`、响应通道装饰器…）+ `AuthPolicyService` + `risk.sensitivity.ts`；不新增运行时放行逻辑。
- **意图台账**：`apps/server/apps/api/test/architecture/public-api.registry.ts`（profile / authMode / expectedFree / extras / waiver / owner / reviewBy）；增删 handler 或修改声明必须同步。
- **源码扫描**：`auth-metadata.scan.ts` 在现有 K2 扫描上增量带出 Free / 额外 Guard / 响应通道 / 方法级标记；与 `auth-entry.registry.ts`、覆盖门禁共用同一扫描面与路由常量。
- **门禁**：`public-api.drift.spec.ts` 校验集合 diff = 0、逐项声明、`@Public` reason、login-entry waiver、owner / reviewBy、profile 闭集、文档完整清单；既有 `auth-metadata-coverage` / `auth-entry` / `guard-order` / `permission-coverage` drift 继续守各自边界。
- **无 DB 回归**：`cap.guard.spec.ts` 的 Public optional + 非 CapFree 组合用例（preference/read 的 40116 / 40117 / 无 recommendation fail-open）。
- **生产启动闸**：改被 digest 覆盖的源码后跑 `pnpm walnut auth:manifest` 更新 `apps/server/auth-admission-coverage.json`；纯 test / docs 变更不需要。

## 10. 相关文档与决策 {#related}

- [安全与 guard 链](../modules/security.md) —— 全局 Guard 职责、实现与失败码
- [设备与请求安全](./request-security.md) —— 全链流程图、CAP / 签名 / 锁定的请求级语义
- [登录与账号](./login-account.md) · [认证全链](../modules/auth.md) —— 登录入口与凭据生命周期
- [签名与加密体系](/content/shared/sign) —— 请求签 v3 / 响应签语义
- [ADR-0044](/content/adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate)（CAP token transport / `CapFree('native')`）· [ADR-0061](/content/adr/0061-response-signing-default-coverage)（响应签默认覆盖与 bootstrap 例外）
