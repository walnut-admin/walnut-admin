# `@walnut/auth-sdk` —— 认证 / 会话编排 SDK（platform-any）

> 纯 TypeScript、平台无关的**会话与签名材料状态机**：凭据记录、版本 / 陈旧守卫、refresh 单飞、
> 签名材料单飞与失效、清理顺序、step-up 标记、生命周期事件。
> 不含 HTTP / axios / fetch、路由、UI、i18n、wx / Capacitor / DOM / localStorage、密码学原语、
> 也不内置 401 错误码表；存储 / 网络 / 时钟 / 锁 / 事件全由宿主以端口注入。
> **Round6 口径（本地未 push）**：`restore()` 已从 SDK **移除**（三端恢复各归端 / request 流程，SDK 不再维护第二套恢复逻辑）；`SessionEndReason` 词表由 **`@walnut/contract`** 唯一拥有（request / auth-sdk 共同 import，不再手抄超集）；A7 跨实例去重由 `lock` + 可选 **`refreshShare`** 端口实现；refresh 新增可选 `timeoutMs` / `signal`；`signMaterial` post-persist 边角与 clear 失败阻断已修。
> **Round5 追补口径（P1-5 已落地，`5d16f00f`）**：错误码匹配器 / 重试 / 失败清态 / cookie 空 RT 分支已迁 **`@walnut/request/refresh-policy`**
> （`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`；三端组合根包装 `refreshAdminAuth` / `refreshMiniAppAuth` / `refreshMobileAuth`）。
> 本包**只做机制**：一次 `issueRefresh` + merge + version / 陈旧守卫 + 单飞（含跨实例锁）+ 清理顺序 + 事件 + signMaterial 协调 + step-up 标记；
> 已删 `retryRotateRace` / `rotateRetryDelayMs` / `clearOnRefreshFailure` / `classifyRefreshFailure` / `refreshTokenMode` / `requireRefreshTokenOnRefresh` / `isRotateRaceError` 选项与 `refresh:rotate-race` 事件；Round6 起 `restore()` 也已删除（见 §3.5）。**仍保留**：`onRetry` 遥测三端未接、真实多标签 / 真机 E2E 未跑等（见 §9）。
> 业务请求层（`@walnut/request`）仍是「响应码 → 动作 / 重试预算 / 重放 / endSession」的唯一 owner；
> 本包**不 import request**，以结构兼容实现它的 `SessionPort`（见 §4）。

目录：`packages/platform-any/sdk/auth` ｜ 包名：`@walnut/auth-sdk` ｜ source-first（`source` 条件读 `src/`；构建产物在 gitignored `dist/`）
｜ 运行时依赖：仅 `@walnut/contract`（type-only）。

---

## 1. 目录与导出面

```
packages/platform-any/sdk/auth/
  package.json          # exports: "." / "./ports" / "./singleflight" / "./step-up" / "./session-port"
  turbo.json            # kind-lib + platform-any + layer-infra；build = tsdown → obfuscate → verify-bundle
  tsconfig.json         # extends @walnut/tsconfig/ts.json
  vitest.config.ts
  src/
    index.ts            # 显式公共面（无 export *）
    types.ts            # AuthSessionRecord / AuthResponsePayload / AuthSnapshot / AuthEvent / 错误 / 原因
    ports.ts            # SessionPersistencePort / AuthStoragePort / RefreshTransportPort / RefreshLockPort / SignMaterialProvider
    session-record.ts   # JWT 只解码不验签、AT 可用性、安全字符串、mergeAuthSessionRecord、视图
    singleflight.ts     # createSingleFlight：并发复用 / 失败释放 / invalidate(generation) / flush
    sign-material.ts    # createSignMaterialCoordinator：TTL skew + force + generation + invalidate
    step-up.ts          # createStepUpTracker：sid + exp 的 UX 标记（非授权）
    auth-client.ts      # createAuthClient：会话状态机（commit / refresh / ensureSignMaterial / clearSession）
    session-port.ts     # AuthSessionPort 结构镜像 + toSessionPort(client, overrides?)
  src/*.test.ts         # 8 files / 77 tests（纯 fake 端口，无 DOM；含 Round6 round6-p2.test.ts 10 条）
```

| 子路径                          | 内容                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/auth-sdk`              | 主入口：`createAuthClient`、`toSessionPort`、`mergeAuthSessionRecord`、`createSignMaterialCoordinator`、`createSingleFlight`、`createStepUpTracker`、端口 / 类型 |
| `@walnut/auth-sdk/ports`        | 端口接口 + `createNoopLock`（`isRotateRaceError` 已在 `@walnut/request/code-policy`，由 request refresh 外壳使用）                                               |
| `@walnut/auth-sdk/singleflight` | 通用单飞                                                                                                                                                         |
| `@walnut/auth-sdk/step-up`      | step-up 标记                                                                                                                                                     |
| `@walnut/auth-sdk/session-port` | `AuthSessionPort` / `toSessionPort` / 覆盖选项                                                                                                                   |

## 2. 分层与边界

```
apps/*（UI / 路由 / store / 登录协议 / 组合根）
  └─ 端 adapter（如 apps/admin/src/utils/http/business/auth-client.ts）：
        存储读写（AT / sessionKey / HAS_SESSION / 广播）、bare refresh 传输、
        签名材料签发 / 落盘（admin AES key / native signKey）、post-refresh 效果、事件桥接
               │ 注入 ports
               ▼
@walnut/auth-sdk（本包）：会话状态机 / 单飞 / 版本与陈旧守卫 / 清理顺序 / 事件
               │ 依赖
               ▼
@walnut/contract（仅类型）
```

**本包不做**（确定不属于认证编排）：

| 不属于本包                                                                                                                        | 归谁                                                            |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 响应码 → 动作表、每请求重试预算、重放、陈旧请求守卫（按请求的 `sentAccessToken` / `sentSessionVersion`）                          | `@walnut/request`                                               |
| `40101/40120` 刷新、`40112/40113` 签名自愈、`40109` 自愈、`40121/40123/40124` 终态、`40122` capability 保留、`40119` step-up 挑战 | `@walnut/request` 码表 + 端 ports（SDK 不吞码、不按码清态）     |
| `endSession` 的 revoke 单飞（revoke once → clear once → onSessionExpired once）                                                   | `@walnut/request/end-session` 协调器 + 端 `revokeServerSession` |
| HTTP 传输、请求头组装、签名原文 / HMAC（`@walnut/sign-sdk`）、加密原语（`@walnut/crypto-sdk`）                                    | 端 adapter / sign-sdk / crypto-sdk                              |
| 加密存储格式、keyring、vault、迁移（storage-sdk / 端）                                                                            | 端 secure store（未来接 storage-sdk 的 `StoragePort`）          |
| 路由 / 弹窗 / i18n / 登录协议 / 错误文案 / store 清理 / socket / keep-alive                                                       | 端 UI / store / effect ports                                    |
| 40119 授权（服务端挑战、弹窗、重放）                                                                                              | 端 `StepUpPort` + 服务端；SDK 只有 UX 标记（§6）                |

**不依赖**：Vue / Pinia / vue-router / i18n / axios / `@walnut/http` / `@walnut/request` / wx / Capacitor / DOM /
Node 内置 / `@walnut/crypto-sdk`（无密码学需求，不建可选依赖；需要原语的端在 adapter 里组合 crypto-sdk / sign-sdk）。

## 3. 状态机与生命周期

`AuthStatus = 'anonymous' | 'restoring' | 'authenticated'`；`version` 每次成功提交 / 清理 `+1`。
快照（`getSnapshot()`）只含无密字段：`status / version / session{userName,userId,realm,clientType,sid,mfaVerified,accessTokenExpiresAt} / deviceId / signMaterialExpiresAt / storageDegraded`。
含密凭据只走 `getCredentials()`（`accessToken / refreshToken / sessionKey / deviceId / version`，禁止日志 / 上报）。
事件（`AuthEvent`）不含任何凭据 / raw / 签名：`session:login|refreshed|cleared`、`sign-material:issued|invalidated`、
`step-up:verified|cleared`。**`refresh:rotate-race` 已删**（`5d16f00f`；重试遥测改由 request `refreshWithPolicy.onRetry`，三端未接）。

### 3.1 提交登录 / 轮换响应 —— `commitAuthResponse(payload, opts)`

- `mode: 'login'`：**先校验**（`clientType` / AT 的 `ct` / 必填项），失败**不清旧会话**；成功则
  `version++` → 作废在途 refresh → `persistence.clearSession()` → （可选）清 sign 材料 → 清 step-up →
  `writeSession()` → `flush()` → 校验已落盘 → emit `session:login`。
- `mode: 'rotate'`（MFA 等）：同会话内轮换，缺 sessionKey / RT 时保留旧值；`session:login reason='rotate'`。
- `mode: 'refresh'`（默认）：`session:refreshed`。
- 合并规则集中在 `mergeAuthSessionRecord`（`@walnut/auth-sdk` 导出）：`login` 不继承旧值；`refresh/rotate`
  缺 RT / sessionKey 回落旧值；`requireRefreshToken` 要求**响应真的回新 RT**；`requireSessionKey`；
  `userName` 优先级：显式 → AT claim → 旧值。安全字符串 / JWT 只解码（**不验签**，验签在服务端）。
- `clientType` 不符 / 缺 AT → `AuthSessionError`（`CLIENT_MISMATCH` / `INVALID_TOKEN_PAYLOAD` / `MISSING_REFRESH_TOKEN`）。

### 3.2 `refresh()` —— 单飞 + 锁 + 陈旧守卫 + 一次 issue（重试 / 清态在 request 外壳）

1. `createSingleFlight`：并发调用共享同一 promise；失败后释放，下次可重试。
2. 进入前记 `startVersion` + 起始 AT；若注入 `RefreshLockPort`（web = `navigator.locks`），在锁内串行；
   等锁期间本实例版本已变 → 直接返回当前快照，不刷新。
   **A7 跨实例去重**：若同时注入 `refreshShare`（admin adapter = 同源 BroadcastChannel，纯内存、不落盘 AT），
   锁内先读其它实例最近一次刷新结果；通过「同一会话（AT `sid` 相同、userId 一致）+ 客户端类型合法 +
   AT 未过期」校验后直接采用并发布 `session:refreshed`，**不再二次 issue**。读到不同会话 / 串端 / 过期 /
   读取失败一律忽略，退回自身刷新；只注入 `lock` 不注入 `refreshShare` 时仍是「串行 + 各自刷新」。
3. `RefreshTransportPort.issueRefresh({refreshToken})` 是 adapter 的 **bare** 通道
   （admin：`refreshTokenAPI()` 走新 request 管线，`/auth/refresh` 端点策略 `refresh:'none'` 不会递归）。
4. 成功：`merge`（`requireRefreshToken` 选项：缺省 `true`、admin cookie 载体传 `false`）→ 版本 / 起始 AT
   不一致则**丢弃旧响应**（刷新期间重新登录 / 清理不会覆盖新会话）→ `writeSession` + `flush` + `version++` →
   可选 `afterCommit(snapshot)`（端 post-refresh 效果，单飞内只跑一次）→ emit。
5. 失败：**原样抛**——不重试、不分类、不清态。**重试一次（rotate 宽限 60ms）/ 失败清态 / afterCommit 错误隔离**
   都在 `@walnut/request/refresh-policy` 的 `refreshWithPolicy`：由三端组合根包装 `refresh()` 调用（admin `refreshAdminAuth`；
   miniapp `refreshMiniAppAuth`；mobile `refreshMobileAuth`；`isRotateRaceError` 来自 `@walnut/request/code-policy`）。
   本包不接收 `retryRotateRace` / `rotateRetryDelayMs` / `clearOnRefreshFailure` / `classifyRefreshFailure` / `isRotateRaceError` 选项。
6. 空 RT 的前置检查在 transport：`issueRefresh` 对 `refreshToken === ''` 抛 `MISSING_REFRESH_TOKEN`（admin cookie 传输忽略 RT）；
   `RefreshOptions.requireRefreshToken`（缺省 true）只控制 merge 是否要求响应回新 RT。`RefreshOptions.afterCommit` 是成功提交后等待的端侧钩子；
   它在 `refreshWithPolicy` 被包装后传入，抛错不参与重试 / 失败分类。
7. 可选 `RefreshOptions.timeoutMs` / `signal`：超时或外部 abort 时以 `TimeoutError` / `AbortError` 拒绝并释放单飞 / 锁；
   `signal` 透传给 `issueRefresh({ signal })`。SDK 不设默认超时；三端 wrapper 注入 `DEFAULT_REFRESH_TIMEOUT_MS = 15_000`
   （`@walnut/request/refresh-policy`），调用方仍可显式传 `timeoutMs` / `signal` 覆盖。transport 忽略 signal 也会被
   `Promise.race` 及时释放（后台请求自行结束）。

### 3.3 `ensureSignMaterial(force?)` / `invalidateSignMaterial()`

`createSignMaterialCoordinator`（TTL skew + 单飞 + generation）：

- 非 force：命中可用材料直接返回；有在途签发复用；否则 `issue → persist`（`flush` 由 adapter 的 `persist` 负责）。
- `force=true`（也接受 `ensureSignMaterial(true)`）：`generation++`、作废旧在途结果（旧结果**不落盘 / 不返回**）、
  新 flight 先 `clear()` 再 `issue()`；旧等待者跟随新 flight 或被 `invalidate()` 作废时抛
  `SignMaterialInvalidatedError`（`code: 'SIGN_MATERIAL_INVALIDATED'`）。
- `invalidateSignMaterial()`：递增 generation → `provider.clear()`（作废在途，不自动重签）；下一次 ensure 再签。
- **40112 / 40113 的预算与重放归 request**：40112 → `invalidateSignMaterial()` → 重试时 ensure(force)；
  40113 → 直接重放。40122 等错误原样抛，不清会话（由 request capability 策略保留）。
- `provider.isUsable` 可覆盖默认（`expiresAt > now + skewMs`；无 `expiresAt` 视为可用）。

### 3.4 `clearSession(reason?)` —— 本地清理（幂等 / 单飞）

`version++` → 作废在途 refresh → 丢弃 refreshShare 缓存 → （可选）作废 sign 材料 → 清 step-up → `persistence.clearSession()`
→ `flush()` → emit `session:cleared`。**不发 HTTP、不导航、不清业务 store**；重复调用无业务副作用（version 递增）。
**revoke 不在 SDK**：`@walnut/request` 的 `SessionEndCoordinator` 已负责 `revoke once → clearSession once →
onSessionExpired once`；SDK 不再做第二个 revoke 单飞（**避免双重单飞**：endSession 单飞归 request，
refresh 单飞 / 本地 clear 合并归 SDK）。

### 3.5 恢复流程不在 SDK（Round6 已移除 `restore()`）

Round5 审计 A4/P2-9 的结论：SDK 的 `restore()` 生产无调用，且与 admin / mobile 的端恢复流程形成三套漂移实现
（cookie 空 AT 语义、`offline` 结果类型都不一致）。Round6 直接从 SDK **删除** `restore()` / `RestoreOptions` /
`SessionRestoreResult` / `canRestore` / `refreshSkewMs`；三端恢复各归其端：

- **admin（含 desktop）**：`router/guard/modules/restore-auth.ts`（无 sessionKey 先向其它标签页要 key；有 key 时
  `GetNewATWithRT` / cookie refresh，失败按 guard 逻辑回登录页）；
- **mobile**：`api/session.ts` 的 `restore()`（可用 AT 直接复用；否则 `refresh({ clearOnFailure:false })`；
  离线 / 非终态保留会话；终态清态）；
- **miniapp**：不单独 restore；冷启动从加密存储读回记录，过期 AT 由请求层 40101 → refresh。

SDK 继续导出 `decodeJwtPayload` / `isAccessTokenUsable` / `isSessionRecordForClientType` 供端恢复复用；
`@walnut/auth-sdk` 不再有「恢复」生命周期方法。

## 4. `SessionPort` 对接（request 层的形状真源）

`@walnut/request` 的 `SessionPort`（`packages/business/request/src/types.ts`）是唯一形状真源；本包不 import 业务层，
提供**结构镜像** `AuthSessionPort`：

```ts
interface AuthSessionPort {
  getSnapshot: () => AuthSnapshot
  getCredentials: () => { accessToken; refreshToken; deviceId: string | null; version }
  refresh: () => Promise<unknown>
  ensureSignMaterial: (force?: boolean) => Promise<unknown>
  invalidateSignMaterial: () => Promise<void>
  clearSession: (reason?: SessionEndReason) => Promise<void>
  subscribe?: (listener: (event: unknown) => void) => () => void
}
```

- `SessionEndReason` 的**唯一真源是 `@walnut/contract`**（`session-end.ts`）：request 的 canonical reasons
  （`refresh-expired / client-mismatch / client-not-allowed / session-absolute-expired / rt-reuse / unauthenticated /
  duplicate-auth / signature-invalid`）与 SDK 本地生命周期（`logout / expired / manual / restore-failed` +
  历史别名 `duplicate / absolute-expired`）在同一联合类型里；`@walnut/request` 与 `@walnut/auth-sdk` 都从
  contract type-only import/re-export，**不再手抄两份**。`client.clearSession(reason)` 可直接被 `SessionPort` 调用。
- `AuthClient` 本身结构上就是 `AuthSessionPort`（`ensureSignMaterial` 接受 boolean）；`toSessionPort(client, overrides?)`
  额外：裁掉 `sessionKey`、`deviceId: '' → null`、转发 `subscribe`、允许端覆盖个别方法。
- **编译期核对**：admin `business/session.ts` 的 `createAdminSessionPort(): SessionPort` 直接返回由 SDK 驱动的实现，
  `vue-tsc` 通过即证明结构兼容；本包 `session-port.test.ts` 另有类型级断言（`AuthClientAsSessionPort`）。
- `getSnapshot().status` 对 admin 的「刷新后 AT 为空、sessionKey 还在」的可恢复记录显示 `authenticated`（记录存在）；
  admin 的恢复决策仍在 `restore-auth.guard.ts`（看 AT / sessionKey / HAS_SESSION），不依赖该 status。

## 5. 三端接入现状（如实）

| 端                             | 状态                              | 说明                                                                                                                                                                                                                                                                   |
| ------------------------------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **admin（含 desktop 渲染层）** | **已接（真实消费）**              | `apps/admin/src/utils/http/business/auth-client.ts`（SDK client + 端口 + 单例）、`business/session.ts`（`SessionPort` 薄适配）、`store/modules/user/user-auth.ts`（`ExecuteCoreFnAfterAuth` → `commitAuthResponse`；`GetNewATWithRT` → `client.refresh()`）。详见 §5.1 |
| miniapp                        | **已接（Round4；Round5/6 追补）** | `apps/miniapp/src/http/business/auth-client.ts` + `business/session.ts`；RT 走 `x-refresh-token` header；`refreshMiniAppAuth` 保留 40122、其余清态；MFA 轮换要求新 RT（Round6）。见 §5.2                                                                               |
| mobile-app                     | **已接（Round4；Round5/6 追补）** | `apps/mobile-app/src/session/auth-client.ts` + `http/business/session.ts`；RT 只走 body；`refreshMobileAuth` / `classifyMobileRefreshFailure`；登录 / MFA 失败经 SDK `clearSession`（Round6）。见 §5.2                                                                 |

### 5.1 admin 接入映射（`apps/admin/src/utils/http/business/`）

| SDK 端口 / 方法                         | admin adapter 实现                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionPersistencePort.readSession`    | `user-auth.getAccessToken`（内存 AT）+ `app-security.getSessionKey`（sessionStorage）+ `user-profile.getUserName`；AT / sessionKey 任一存在即返回记录（刷新页后 AT 空、key 在 → 可 cookie 刷新）；`refreshToken: ''`                                                                                                                                                                                                                                                                            |
| `writeSession`                          | `app-security.setSessionKey`（若变）+ `user-auth.setAccessToken` + `touchSessionKey()`（24h 滑动）+ `setSessionMarker(true)` + `publishSessionKey()`（同源多标签广播）                                                                                                                                                                                                                                                                                                                          |
| `clearSession`（persistence）           | `user-auth.clearTokens()`（AT / HAS_SESSION / 桌面深链待处理票）+ `app-security.clearSessionKey()`                                                                                                                                                                                                                                                                                                                                                                                              |
| `getDeviceId / isDegraded`              | `app-geo-ip.getDeviceId` / `false`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `RefreshTransportPort.issueRefresh`     | `refreshTokenAPI()`（cookie RT；走新 request 管线，`/auth/refresh` 端点策略 `refresh:'none'`、`silent`）                                                                                                                                                                                                                                                                                                                                                                                        |
| `RefreshLockPort`                       | `navigator.locks.request('walnut-admin:refresh', task)`；不可用退回进程内单飞（旧实现同）                                                                                                                                                                                                                                                                                                                                                                                                       |
| `SignMaterialProvider`                  | 设备级 opaque `{kind:'admin-aes', value}`：`read` 读 `app-security.getSignAesSecretKey`；`issue` = 旧 `SingletonPromiseSign()`；`clear` = `clearSignAesKey()`；`persist` no-op（`getSignAesKey()` 已写 store）                                                                                                                                                                                                                                                                                  |
| `policy`                                | `requireRefreshToken:false`（cookie 载体）、`clearSignMaterialOnLogin:false`、`clearSignMaterialOnSessionEnd:false`、`expectedClientType:'admin-web'`、`allowedClientTypes:['admin-desktop']`（桌面壳同一份 admin 产物，AT `ct=admin-desktop`）；**重试 / 失败清态不在 policy**：在 `refreshAdminAuth` → `refreshWithPolicy({ shouldRetry:isRotateRaceError, retryDelayMs:60, clearOnFailure:false })`；Round6 新增 `refreshShare: createAdminRefreshShare()`（A7 去重）与 `timeoutMs` 默认 15s |
| `SessionPort.refresh`                   | `refreshAdminAuth(client, { afterCommit: async () => AppCoreFn1() })`（`getAdminAuthClient()` 已包装）：并发刷新只有一个 flight、`AppCoreFn1` 只跑一次；单飞 + 锁 + 版本 / 陈旧守卫在 SDK，**rotate 重试 + afterCommit 错误隔离在 request `refreshWithPolicy`**（`5d16f00f`）                                                                                                                                                                                                                   |
| `SessionPort.ensureSignMaterial(false)` | **只读** `app-security.getSignAesSecretKey`；为空时返回 `null`（不隐式发 `/security/sign/aes-key`，避免请求准备阶段自等待死锁）；`force=true` → `client.ensureSignMaterial(true)` → 旧 `SingletonPromiseSign()`                                                                                                                                                                                                                                                                                 |
| `SessionPort.invalidateSignMaterial`    | `client.invalidateSignMaterial()` → `clearSignAesKey()`（40112/40113 自愈仍由 request 编排）                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SessionPort.clearSession(reason)`      | `client.clearSession(reason)`（SDK 本地清 + 版本）→ 旧 `user-auth.Signout(false)`（业务 store / 路由 / 广播 / socket 收尾；revoke 已由 request 协调器先做）                                                                                                                                                                                                                                                                                                                                     |

`user-auth.ExecuteCoreFnAfterAuth(at, sessionKey?)`：先 `getAdminAuthClient().commitAuthResponse({accessToken, sessionKey?},
{mode: sessionKey ? 'login' : 'rotate'})`（`login` 清旧会话，`rotate` 保留旧 sessionKey / RT —— MFA 轮换等只回 AT 的路径），
再按原顺序做深链主体切换、`notifyDesktopDeviceLoginAuthReady`、`getProfile` / `AppCoreFn1` / 监控 beacon / 路由跳转。
`user-auth.GetNewATWithRT()`：`client.refresh()` 后返回 `client.getAccessToken()`；`AppCoreFn1` 不在其中（保 restore guard /
角色切换的既有顺序）。

**行为差异（有意，均与共享层收紧一致）**：

- 旧 admin 刷新无版本守卫（刷新期间重新登录可能被旧响应覆盖）→ 现在 SDK 按 `version` + 起始 AT 丢弃迟到响应；
- 旧 `refreshQueue` 的进程内单飞 + Web Locks + 60ms rotate 重试 → 由 SDK `refreshFlight` + `RefreshLockPort` + 策略实现（语义保持）；
- 登录提交先 `clearTokens` 再写回（HAS_SESSION 短暂清掉再置 true；同步操作，同一 tick 内完成）；
- `getCredentials().deviceId` 由 `null` 变为真实 `geo.getDeviceId`（request 层未消费该字段）。
- 设备级 `aesKey` **不**在登录 / 清理时清（`clearSignMaterialOn*: false`，与旧 `Signout` 不清 aesKey 一致）；只有 40112/40113 显式 invalidate。

**回滚**：本次接入无 wire / DB 变更；回滚 = `git revert` 对应提交（旧 `GetNewATWithRT` / 手写 `refreshQueue` 在历史中）。
旧拦截器回滚开关 `USE_LEGACY_INTERCEPTORS` 保留不变（其 `refreshToken.ts` 也走新的 `GetNewATWithRT`，即共用 SDK 单飞）。

### 5.2 miniapp / mobile 适配配方（Round4 已接入；以下保留为历史适配记录）

两者已有可用的旧 `SessionPort` 桥接；Round4 已按同型适配接入（`http/business/auth-client.ts` / `session/auth-client.ts` 等）；以下为历史配方：

- **持久化端口**：miniapp `api/auth-token.ts`（AT / RT 加密存储 + sessionKey 仅内存 + `prepareStorageVault` / `clearPersistedAuthCredentials` / signKey 三件套）；
  mobile `session/session.ts` 的 `SessionStore`（`getSession/setSession/clearAuthSession` + `signKey` + secure storage `flush`）。
  `readSession/writeSession/clearSession/flush` 要保留各自 vault 未就绪 / 不安全写失败 / 内存兜底语义。
- **刷新传输**：miniapp `getClient().post({url: AuthRoutes.REFRESH})`；mobile `request({url: REFRESH, body:{refreshToken}, policy:{auth:'none',sign:'none',endSession:'none',notify:'none'}})`。
  `refreshTokenMode` 已删：`requireRefreshToken:true`（merge 选项）+ `transport.issueRefresh` 在空 RT 时抛 `MISSING_REFRESH_TOKEN`；
  `refreshMiniAppAuth` / `refreshMobileAuth` 由 `@walnut/request/refresh-policy` 的 `refreshWithPolicy` 外壳负责重试 / 失败清态（`5d16f00f`）。
- **签名材料**：miniapp `ensureSignKey`（`api/wechat-sign.ts`）→ `SignMaterialProvider`（`{kind:'native', signKey, signKeyId, expiresAt}`，skew 60s）；
  mobile `store.getSignCredentials/setSignCredentials/clearSignCredentials` + signKey 请求。40122 → adapter 转 `SignChannelUnavailableError` 后抛。
- **失败收口（追补后现状）**：miniapp `refreshMiniAppAuth` 的 `classifyMiniAppRefreshFailure` 保留 40122 / 其余清态；mobile `refreshMobileAuth` 的 `classifyMobileRefreshFailure` 改 request 词表（`refresh-expired`；`bridge.refresh` 默认 `clearOnFailure:true`、`SessionPort.refresh` 传 false）；admin 无 classifier、`clearOnFailure:false`。三端均不重试 rotate（admin 的 60ms 重试在 `refreshAdminAuth`，仅 admin）。auth-sdk `refresh()` 失败只原样抛错、不分类不清态；清态只调显式 `clearSession(reason)`。
- **其它**：miniapp 的 `emitAuthSessionChange('logout')`、mobile 的 `onCleared` / `mfaStepUpTracker` 等用 SDK `subscribe` 或 `stepUp` 端口桥接。
- Round4 已接入；Round5 追补（`5d16f00f`）起三端组合根用 `refreshWithPolicy` 包装 refresh（`refreshAdminAuth` / `refreshMiniAppAuth` / `refreshMobileAuth`），auth-sdk 只留机制。§9 的剩余项（`restore()` 机制 / 词表 / A7 等）仍真实存在。

## 6. step-up（仅 UX 标记）

`createStepUpTracker({storage, key, clock, onEvent})` 与 `AuthClient.markStepUpVerified()/isStepUpVerified()`：
记录 `{sid, expiresAt(exp*1000)}`；`markVerified` 要求当前 AT 带 `sid + exp`；`isVerified` 校验 sid 匹配且未过期。
**仅用于路由 UX 的 fail-closed 提示**；40119 的挑战 / 弹窗 / 重放 / 服务端授权缓存仍归 request + 端 `StepUpPort`。
admin 未启用（无本地 step-up 标记，40119 弹窗仍走旧 `sensitiveVerify`）；mobile 的既有 `mfaStepUpTracker` 未迁。

## 7. 与 request 层边界（决策）

| 事项                                       | 归谁                                                                            | 本包行为                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 40101 / 40120 刷新重放                     | request 码表                                                                    | 只提供 `refresh()`；不读码                                                           |
| 40102 + `meta.revokeReason='rotate'`       | request 判 `refreshRace` 不终态；**request refresh 外壳重试一次**（admin 60ms） | SDK 只做一次 issue；重试 / 失败清态在 `@walnut/request/refresh-policy`（`5d16f00f`） |
| 40101 / 40120 / 其它失败清态               | request 码表 / refresh 外壳 `classifyFailure` → `clearSession(reason)`          | SDK `refresh()` 失败原样抛、不分类不清态；`restore()` 仅机制                         |
| 40102 其它 / 40121 / 40123 / 40124 / 40100 | request 终态 → `endSession` → `clearSession`                                    | 不自动清态；只执行显式 `clearSession`                                                |
| 40122 capability                           | request 不终态、不 revoke、不清态                                               | SDK 不清、不吞；`SignMaterialProvider.issue` 的 40122 由 adapter 抛回                |
| 40109                                      | request 单飞 endSession（revoke + clear + 回调）                                | 不参与                                                                               |
| 40112 / 40113                              | request 预算 + 重放；调 `invalidateSignMaterial` / `ensureSignMaterial(force)`  | 只做材料协调                                                                         |
| 40119 step-up                              | request `StepUpPort` + 端 UI                                                    | 只有可选 UX 标记                                                                     |
| endSession revoke 单飞                     | request `SessionEndCoordinator`                                                 | 不 revoke；本地 clear 单飞 / 幂等                                                    |
| 存储 / 时钟 / 锁 / 事件                    | 端注入                                                                          | 无平台全局                                                                           |

## 8. 安全边界与测试

- 快照 / 事件 / `AuthSessionError` **不含** AT / RT / sessionKey / signKey / raw / 签名；`getCredentials()` 与 `ensureSignMaterial` 返回值是唯一含密出口，文档明确禁止日志 / 上报。
- `AuthSessionRecord` 只在内存、持久化端口、merge 内部流转；`decodeJwtPayload` 只解码不验签（中文 / 非法输入不抛）。
- SDK 无 `console.*`、无 `fetch` / `axios` / `wx` / `localStorage` / `window` / `document`；所有状态 per-client 实例（无模块级可变状态，单例在端 adapter）。
- admin adapter 的 `aesKey` 以 opaque 材料透传（SDK 不打印 / 不进事件 / 不进 snapshot，只读 `.expiresAt`）。

```bash
pnpm --filter @walnut/auth-sdk test        # 8 files / 77 tests（Round6：73 → 77；restore 用例移除，新增 round6-p2 10 条）
pnpm --filter @walnut/auth-sdk build       # tsdown → obfuscate → verify-bundle（任一步失败即非 0）
pnpm --filter @walnut/auth-sdk test:bundle # 只重跑产物验证（需 dist 已存在）
pnpm --filter @walnut/auth-sdk types:check
```

测试覆盖：单飞（并发复用 / 失败重试 / invalidate / flush）、会话记录合并与校验、JWT 解码、AT 可用性、
签名材料（缓存 / skew / 并发 / force / 旧在途作废 / persist 中途 invalidate / post-persist 边角 / flush）、step-up（sid+exp / 过期 / 清理）、
refresh（并发 / 失败释放 / 已登录重登丢弃旧响应 / clear 期间不复活 / 锁内版本变化跳过 /
`afterCommit` 单飞一次 / cookie 模式 / A7 跨实例共享去重 / timeout / abort）、login / clear 顺序与幂等、订阅 / dispose、
`SessionPort` 结构兼容 / `toSessionPort` 裁剪与覆盖；Round5 `audit-fixes.test.ts`（A1–A11 中状态机 / 安全回归；A5 在 request `end-session.test.ts`、A11 在 `runtime.test.ts`）；Round6 `round6-p2.test.ts`（A7 / timeout / abort / signMaterial post-persist / clear 失败 best-effort 10 条）。restore 用例随方法移除。
**追补（`5d16f00f`）**：rotate 重试 / classifier 清态 / 等待期 stale / afterCommit 隔离的等价覆盖改由 `@walnut/request` 的 `refresh-policy.test.ts`（9 tests）承担；auth-sdk 保留单次 issue、afterCommit 外抛与 9 条竞态回归。

## 9. 已知限制 / 未做

- **miniapp / mobile 已接入（Round4）**；`SignMaterialCoordinator` 在 admin 的 AES 材料与 native signKey 路径都有真实消费。
- **admin 恢复流程**仍是端内 `restore-auth.guard.ts` 的「无 sessionKey 不刷新 / 向其它标签页要 key」；SDK 已无 `restore()`（Round6），`session-key-sync` / `session-marker` / `HAS_SESSION` 未迁入 SDK。
- admin `simple` 的 `getSnapshot().status` 在「AT 空、sessionKey 在」时显示 `authenticated`（可恢复记录语义），不是 SDK 缺陷；恢复决策仍看 guard。
- 未做真实 Web / Desktop / 真机 E2E（本轮为单测 + 类型检查；真实回归留 lead 后续总回归）。
- **Round6 已清**：`restore()` 移除（三端自恢复）；`SessionEndReason` 统一到 `@walnut/contract`；A7 跨实例去重（`refreshShare`）；
  refresh `timeoutMs` / `signal`；`signMaterial` post-persist 边角（persist 串行 + 条件 clear）；signMaterial clear 失败不再阻断
  login / clearSession；miniapp MFA 轮换 `requireRefreshToken`（端层）；mobile 登录 / OTP / OPAQUE / MFA 失败改走 SDK
  `clearSession`（端层）。**仍保留**：`onRetry` 遥测三端未接；adapter 的 `refresh` 超时默认值（15s）与 `signal` 透传需各端
  真实 transport 配合（admin axios / miniapp axios / mobile fetch 已传）；真实多标签浏览器 / 真机 / 真实后端 E2E 未跑（本轮为
  单测 + 本地 HTTP 集成 + 既有证据）；见 [Round5 四 SDK 独立审计](../../../../apps/docs/src/zh-CN/content/monorepo/sdk-audit-round5.md)。
- 不依赖 storage-sdk（存储端口是 `SessionPersistencePort`，由端 adapter 包现有 secure store）；文档站 / ADR 已在 Round5 更新（[ADR 0053](../../../../apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md) / [审计摘要](../../../../apps/docs/src/zh-CN/content/monorepo/sdk-audit-round5.md)）。

## 10. 回滚

- admin：`git revert` 本次 `feat(auth-sdk): …` 提交（无 wire / 契约 / 服务端 / DB 变更）；旧拦截器回滚开关 `USE_LEGACY_INTERCEPTORS` 保留。
- 包整体：删除 `packages/platform-any/sdk/auth` + 还原登记面（workspace fixed / commitlint / attribution / knip / turbo 夹具 / admin 依赖）+ lock。

## 11. 构建 / 产物 / 版本（Round5）

与 `@walnut/sign-sdk` 同一套打包口径：`tsdown`（Rolldown）出 ESM + CJS + `.d.ts`（多入口）+ 单文件 IIFE，
`javascript-obfuscator` 后处理单行 `.min.js`，`verify-bundle` 在 Node VM 实测。共享的混淆策略 / 产物基线 /
读数逻辑在 `@walnut/scripts/lib/sdk-bundle`；本包的会话场景 / 单飞行为在 `scripts/verify-bundle.ts`。

| 产物（`dist/`，gitignored）                                                                              | 说明                                                                                      |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `index.js` / `index.cjs` / `index.d.ts` + `ports` / `singleflight` / `step-up` / `session-port` 同名产物 | 保留既有子路径导出（ESM / CJS / d.ts）；`@walnut/contract` 仅 type-only，无运行时外部依赖 |
| `walnut-auth-sdk.iife.js`                                                                                | tsdown 单文件 IIFE（压缩、未混淆；`globalName: WalnutAuthSDK`；覆盖根入口桶全部 API）     |
| `walnut-auth-sdk.min.js`                                                                                 | 单行混淆版（固定 seed 20261219；字符串数组 base64 + 标识符 hex 改名）                     |
| `auth-sdk-artifacts.json`                                                                                | 大小 / gzip / 行数 / sha256 / 验证读数                                                    |

- **IIFE 用途**：无构建工具的页面 / 外部端 / WebView 用 `<script src=".../walnut-auth-sdk.min.js">` 引入，
  取 `globalThis.WalnutAuthSDK`；单文件、无外部依赖、target es2018。`decodeJwtPayload` / step-up 需要标准
  Web API（`atob` / `TextDecoder`）；存储 / 传输 / 锁仍全部由宿主注入端口。
- **verify-bundle**：在 ESM dist 与 VM IIFE 上跑同一最小会话场景并比较观测结果 —— `createAuthClient` 登录
  提交（version=1 / snapshot / 持久化记录 / 清旧 signMaterial + step-up / 事件）、并发 `refresh()` 单飞
  （transport 仅 1 次、共享 version=2 提交）、`clearSession`（version=3 / 清会话 + 材料 + step-up / 凭据清空 /
  事件）；另测 `createSingleFlight` 并发复用 / `invalidate` / `generation` / `flush`、`createNoopLock`、
  `decodeJwtPayload`。混淆后保留 `WalnutAuthSDK` 与公开 API 属性名、不保留内部标识符
  与明文常量（`session:cleared` / `session:refreshed` / `sign-material:invalidated`）。读数写入
  `dist/auth-sdk-artifacts.json`。
- **source-first**：`source` 与 `types` 条件仍指 `src/*.ts`；只有 `import` / `require` / `default` 走 `dist/`；
  admin / miniapp 的 Vite / weapp-vite 配了 `source` 条件，开发与构建仍直接消费源码。
- **版本**：`version: 0.2.8` 与 fixed 组一致；不单独 bump、不引入 SDK 私有 V1/V2 发布字段。
