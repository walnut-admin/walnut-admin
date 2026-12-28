# `@walnut/request` —— 客户端业务请求层

> 放在传输机制（`@walnut/http` / 原生 fetch）之上、各端 UI 之下的**跨端业务请求编排运行时**。
> 它认识业务码（`20000` / `40102` / `40122`…），负责「请求怎么组装、响应码变成什么动作、失败后怎么自愈/清态/提示」；
> 它**不是** SDK、不打包、不含 UI，源码直消费（`exports: { "./*": "./src/*.ts" }`、`sideEffects: false`）。
>
> **2026-12-19 Round4 状态**：**admin（`./axios`）、mobile-app（`./fetch`）、miniapp（`createBusinessRuntime` + axios 胶水）三端已默认接入**；
> **Round7**：admin / miniapp 旧拦截器与 `USE_LEGACY_INTERCEPTORS` 回滚窗口已**删除**，本包是唯一管线。`@walnut/auth-sdk` 已落地并实现 `SessionPort`
> （admin / miniapp / mobile adapter 注入），本包**不 import `@walnut/auth-sdk`**；**C2 收敛（2026-12-20）**：响应签纯协议（kResp / kRespDevice / resp-v3 raw / envelope / HMAC 比对）收归 `@walnut/sign-sdk/response`；`src/response-sign.ts` 是 request 内**唯一**可 import `@walnut/sign-sdk` 的文件，且只允许 `/response` 子路径（旧的「仅 response-sign 可 import 5 个 crypto 原语」例外已删除；本包不直接依赖 `@walnut/crypto-sdk`）；不 import 签名编排 / session / transport / 状态（边界测试守护）。`40122` 已裁决为 capability 保留会话，同端新设备默认 `replace`。
> **响应签 v3-only**：runtime 恒发 `X-Response-Sign-Version: 3` 与 `X-Nonce`；验签只接受 `v3.<e-kid>.<64hex>`（`resp-v3` + METHOD + 归一化 path + nonce + status + body hash），v2 信封 / v2 raw 已删除；**没有**客户端响应签模式 / accept / `mode` 参数、也没有路径白名单。已签名 v3 会话请求的成功壳全路径缺头 / 验签失败 → 40099 `response-signature`（不 refresh / 不重签 / 不清态 / 不重试）；设备层 `kRespDevice` 与错误壳是带签必验层（缺头走原流程；无签名材料是协议客观例外）。配置响应验签的请求同时禁用 `_cache` 与 `_throttle` 复用，避免缓存响应绕过本次验签。
> **Round7 功能**：`responseSign` 端口（响应验签 fail-closed `40099 / response-signature`）、`wireBody` 归一、`X-Sign-Ticket` 重放编排；miniapp / mobile 的 `POST /security/sign/reset` 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`（mobile 另 `notify:'none'`；reset 40119 无 `challengeId`，不进通用 step-up）。
> 决策见 [ADR 0052](../../../apps/docs/src/zh-CN/content/adr/0052-client-business-request-layer-and-business-group.md) / [ADR 0053](../../../apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md)。
>
> **2026-12-19 Round5 状态**：contract 全部码在 `DEFAULT_CODE_POLICY` 显式决策（exhaustive 测试守护，未知码才落默认 `business`）；
> 逐码「类型 → 自动动作 → Web / Desktop / 小程序 / 手机 APP 表现」见
> [四端错误码决策矩阵](../../../apps/docs/src/zh-CN/content/backend/permissions/error-code-matrix.md)（文档真源）。
> **2026-12-19 Round5 追补（`5d16f00f`，auth P1-5）**：新增 **`@walnut/request/refresh-policy`**（`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`）——40102-rotate 重试（admin 60ms 一次）、失败清态、afterCommit 错误隔离归本包；auth-sdk 只做一次 issue + merge + version / stale 守卫 + 单飞 + 清理 + 事件 + signMaterial；三端组合根包装 `refreshAdminAuth` / `refreshMiniAppAuth` / `refreshMobileAuth`。`isRotateRaceError` 在本包 `code-policy`，由 request refresh 外壳使用（不再注入 SDK）；`retryRotateRace` / `classifyRefreshFailure` / `clearOnRefreshFailure` / `refreshTokenMode` 等 SDK 选项已删除。
> **2026-12-19 Round6 追补（本地未 push）**：`SessionEndReason` 词表移到 **`@walnut/contract`**（`session-end.ts`；本包 `types.ts` re-export，auth-sdk 同源），不再手抄两份；`refresh-policy` 导出 `DEFAULT_REFRESH_TIMEOUT_MS = 15_000`，三端 wrapper 缺省注入 `timeoutMs`（可覆盖 / 可传 `AbortSignal`）；auth-sdk 的 `restore()` 已移除（三端恢复各归端）。Round6 真实 request 层 + 真实 auth-sdk + 本地 HTTP 的三端 refresh 集成测试见 `apps/admin/src/utils/http/business/__tests__/refresh-token.integration.test.ts`（报告 `verification-artifacts/2026-12-19-round6/reports/auth-p2-refresh.md`）。

目录组与职责分层见 [`packages/business/README.md`](../README.md)；架构设计与决策记录见本轮报告
`verification-artifacts/2026-12-19-round3/reports/business-layer-design.md` 与 `request-layer-implementation.md`
（ADR 0052 草案随后由文档批次收口）。

## 1. 分层与边界

```
apps/admin（UI：路由/通知/弹窗/store/i18n/登录协议/业务 API 函数）
   │   只提供 typed ports（SessionPort / SignerPort / CapPort / StepUpPort / DeviceResetPort /
   │   RequestTransforms / EffectPorts），组合根 createBusinessAxiosClient({...})
   ▼
@walnut/request（本包，业务层）
   │   core（transport-agnostic）：prepare / interpret / 码策略 / 重试预算 / 单飞 endSession /
   │   陈旧守卫 / 端点策略 / 错误归一 / 通知决策 / telemetry
   │   ./axios 适配器：建在 @walnut/http 的 Axios 上；重放走 replayWithoutDedup
   │   ./fetch 适配器：注入 FetchLike / AbortController（缺省标准全局）；重放构造新 config
   ▼
@walnut/http（机制层：Axios 实例 + 拦截器钩子 + id/cancel/cache/throttle + replayWithoutDedup；
              不认识任何业务码）
原生 fetch（mobile WebView / Node；不认识任何业务码）
```

- **依赖** `@walnut/contract`（码 / 路由常量 / ResponseBase）、`@walnut/utils`（`http-envelope` 纯函数）、
  `@walnut/http`（仅 `./axios` 入口）、**`@walnut/sign-sdk/response`（仅 `src/response-sign.ts`：kResp / kRespDevice / resp-v3 raw / envelope / epoch / HMAC 比对纯函数；`@walnut/contract/response-sign` 仍拥有白名单与 resp-v3 raw；边界测试守护）**。**不依赖** Vue / Naive UI / vue-router / Pinia / vue-i18n / `@walnut/client` /
  认证/会话 SDK（`@walnut/auth-sdk` 由端适配器注入，不在本包 import）/ 签名编排（v3 签名由 `SignerPort` 注入）/ session / transport / 状态 / `apps/*`。
- **core 零 axios / 零 DOM**：`code-policy / endpoints / envelope / request-state / errors / end-session / runtime` 不 import axios、
  `@walnut/http` 或 DOM 全局；`src/axios.ts` 只接触 `@walnut/http` 与 axios 类型，`src/fetch.ts` 只用可注入的
  `FetchLike` / `AbortController`（缺省时读标准 `globalThis.fetch` / `AbortController`，不依赖 DOM 对象模型）。
- **无模块级可变状态**：`createBusinessRuntime` / `createSessionEndCoordinator` 都是 per-client 实例；
  刷新 / 签名材料的单飞在 `SessionPort` 实现里（admin / miniapp / mobile 已由各端 adapter 接 `@walnut/auth-sdk`；`endSession` 单飞仍在本包）。
- **UI 副作用全部经 typed callbacks/ports**：通知文案、路由名、弹窗、i18n、CAP 交互、VerifyAuth、store 清理都在端；
  共享层只给 `code / kind / reason / meta`。

## 2. 导出面（子路径入口）

| 子路径                                             | 内容                                                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/request/axios`                            | `createBusinessAxiosClient(options): Axios`（返回 `@walnut/http` 的 `Axios`；`AppAxios` 形状不变）；axios 模块增强 `_walnut`                                                                                    |
| `@walnut/request/fetch`                            | `createBusinessFetchClient(options): BusinessFetchClient`（`request/get/post/put/patch/delete` + `runtime`）；`FetchLike` / `AbortController` / `resolveUrl` / `serializeQuery` 可注入；`_walnut` 与 axios 同义 |
| `@walnut/request/runtime`                          | `createBusinessRuntime(options)`（transport-agnostic 的 `prepare / interpret / handleTransportError / isStale / endSession`）                                                                                   |
| `@walnut/request/code-policy`                      | `DEFAULT_CODE_POLICY`、`resolveCodePolicy`、`classifyHttpStatus`、`isSuccessEnvelope`、`errorKindForPolicy`                                                                                                     |
| `@walnut/request/refresh-policy`                   | `refreshWithPolicy`（重试一次 / 失败清态 / afterCommit 隔离）、`RefreshFailureClassifier`、`RefreshGuard`、`RefreshWithPolicyOptions`（Round5 追补 `5d16f00f`；auth-sdk 的 retry / clear 策略迁入）             |
| `@walnut/request/endpoints`                        | `DEFAULT_ENDPOINT_RULES`、`createEndpointResolver`、`resolveEndpointPolicy`、`isRetryAllowed`                                                                                                                   |
| `@walnut/request/end-session`                      | `createSessionEndCoordinator`（单飞 revoke once → clear once → onSessionExpired once）                                                                                                                          |
| `@walnut/request/request-state`                    | `createRequestState` / `cloneRequestState` / `spendRetry` / `isStaleAttempt` / `withSentSession`                                                                                                                |
| `@walnut/request/envelope`                         | `decodeEnvelope`（复用 `@walnut/utils/http-envelope`；保留 `meta / requestId / hasEnvelope`）                                                                                                                   |
| `@walnut/request/errors`                           | `BusinessRequestError`、`isBusinessRequestError`、`isCanceledError`、`patchBusinessError`                                                                                                                       |
| `@walnut/request/types` / `ports` / `session-port` | `RequestPolicy` / `RequestState` / `SessionPort` / `EffectPorts` 等类型                                                                                                                                         |

## 3. 请求元数据（调用方 API）

沿用 `@walnut/http` 的 `_cache / _throttle / _cancelOnRouteChange / _autoEncryptRequestData / _autoDecryptResponseData` 等字段；
新策略挂独立命名空间 `_walnut`：

```ts
// 后台静默（失败不 toast）
getAppAxios().get({ url, _walnut: { policy: { notify: 'none' } } })

// 自己处理 40109（QR 兑换 / 桌面登录 claim）
getAppAxios().post({ url, data, _walnut: { policy: { heal: { duplicateAuth: false } } } })

// 禁止自动刷新（收窄）
getAppAxios().post({ url, data, _walnut: { policy: { retry: { refresh: 0 } } } })

// raw 响应（不解信封；CAP raw 等）
getAppAxios().request({ url, _walnut: { policy: { response: 'raw', auth: 'none', sign: 'none' } } })
```

旧 flag 兼容（新层读取，旧调用点不改即可工作）：
`_duplicateAuthRetried: true` → `heal.duplicateAuth = false`；`_carryToken: false` → `auth: 'none'`。
旧的 `_*Retried` 布尔位不再由新层写入；重试预算在 `RequestState.attempts`（不可变 state，每次 clone）。

## 4. 响应码策略（canonical）

`DEFAULT_CODE_POLICY` 是唯一「码 → 类型 + 自动动作 + notify」表。**contract 的每个码都显式登记**
（`code-policy.test.ts` 的 exhaustive 测试断言无遗漏、无表外键）；只有「未来新增、尚未决策」的未知码默认 `business`
（不自动清态 / 刷新 / 重试 —— **新码不会把用户登出**）。端差异走 `codeOverrides`（按顺序累积），端点差异走 `endpoints`。
**四端用户侧表现（Web / Desktop / 小程序 / 手机 APP、notify、文案来源）的逐码决策见
[四端错误码决策矩阵](../../../apps/docs/src/zh-CN/content/backend/permissions/error-code-matrix.md)**。

`CodeClass` 除认证 / 权限类外新增业务细分类：`request-invalid`（40000–40003 / 40099）、`login-intent`
（40050–40066，`business` + `notify:never`，页面状态机内联承接）、`not-found`（404xx）、`server-error`
（500xx / 50500）、`service-unavailable`（503xx）、`timeout`（40800 / 50400）；`errorKindForPolicy` 把这类
`class` 直接映射成同名 `ErrorKind`，流程可按 `kind` 分流而不依赖 message。

| 码                                                    | canonical 动作                                                                 | 自动行为                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `20000`                                               | `success`                                                                      | 解包（admin 再按 `_autoDecryptResponseData` 解密）                                                                        |
| `40101 / 40120`                                       | `refresh`                                                                      | 端点允许时 `session.refresh()` → 重放 1 次；刷新失败按矩阵处理                                                            |
| `40112 / 40113`                                       | `sign`                                                                         | 40112 失效材料 + 重新确保材料 → 重放 1 次；40113 只重放（端可覆盖为 re-key）；耗尽 canonical 清态                         |
| `40125`（Sign v3）                                    | `sessionKey`                                                                   | `sessionKeyHeal.ensure()`（challenge + PoP 登记，已 active 幂等）→ 重放重签 1 次；缺端口 / 耗尽 → notify + 抛错（不清态） |
| `40126`（Sign v3）                                    | `resign`                                                                       | 只重签（新 ts + new nonce，重新走 prepare/sign）1 次；不失效 / 不重取材料、不换 key、不降级、不清态；耗尽只 notify + 抛错 |
| `40127`（Sign v3）                                    | `terminal(session-key-revoked, no revoke)`                                     | 清 key + 清会话 → 登录页（不自动重试、不降级）                                                                            |
| `40128`（Sign v3）                                    | `business`                                                                     | ensure 内部已重试一次；业务请求层只 notify + 抛错，不自动重试 / 不清态                                                    |
| `40129`（Sign v3，reserved）                          | `business`                                                                     | 保留错误词表；服务端不 emit，无 v2 回退（不重放、不清态）                                                                 |
| `40102` 非 rotate                                     | `terminal(refresh-expired, no revoke)`                                         | 单飞清态 → 回调                                                                                                           |
| **`40102` + `meta.revokeReason='rotate'`**            | **`refreshRace`**                                                              | **不清、不 revoke、不 notify、不重放**（refresh 原语内部重试一次；仍抛出则原样抛）                                        |
| `40121`                                               | `terminal(client-mismatch, revoke)`                                            | best-effort 撤 RT → 清 → 回调                                                                                             |
| `40122`                                               | **`capability`（保留会话）**                                                   | `onCapabilityDenied`；不重试不清态（D1；admin 首版 legacy override）                                                      |
| `40123 / 40124 / 40100`                               | `terminal`（不 revoke）                                                        | 清 → 回调（`rt-reuse` / `session-absolute-expired` / `unauthenticated`）                                                  |
| `40109`                                               | `duplicateAuth`                                                                | 单飞 `endSession(reason=duplicate-auth, revoke)`；端点 / 请求可 opt-out                                                   |
| `40111 / 40116 / 40117`                               | `cap`                                                                          | `cap.solve()` 一次 → 重放（admin 40111 override 为 not-allowed）                                                          |
| `40119`                                               | `stepUp`                                                                       | `stepUp.verify(meta)` → 重放 1 次；失败/取消 → notify + 抛错                                                              |
| `40114 / 40115 / 40118`                               | `mfaRequired / mfaVerifyFailed / accountLocked`                                | 端口路由 + 固定文案 + 不 notify、不清态                                                                                   |
| `40105 / 40106 / 40300 / 406xx / 429xx`               | `forbidden` / `rateLimited`                                                    | `onForbidden`；未处理 → notify（admin 路由集合见下）                                                                      |
| `40605`                                               | `deviceReset`                                                                  | `deviceReset.reset()` 一次 → 重放；失败回落 `forbidden('device')`                                                         |
| `40011 / 40012`                                       | `crypto`                                                                       | `transforms.recoverCrypto` → 重放 1 次（**重放 state 恢复明文 + 重新加密**）                                              |
| `40000–40003 / 40099`                                 | `business` / `request-invalid`                                                 | 不重试、不清态；Web toast 服务端 msg；native 页面 inline                                                                  |
| `40400–40402 / 40800 / 500xx / 503xx / 50400 / 50500` | `business`（`not-found` / `timeout` / `server-error` / `service-unavailable`） | 不重试、不清态；Web toast 服务端 msg；native 页面 inline                                                                  |
| `40050–40066`                                         | `business` / `login-intent`（`notify: never`）                                 | 登录意图页状态机 inline（QR / device）；admin 这些端点再设 `silent:true` 防重复 toast                                     |
| 无信封 / 非 2xx                                       | `classifyHttpStatus`                                                           | 401 → terminal(revoke)；403 → forbidden；429 → rate-limited；5xx → http/business                                          |
| 网络 / 超时                                           | `transport`                                                                    | 不重试、不清态；`onTransportError`；admin：network → `/500`，超时 → 502 通知                                              |
| cancel / abort                                        | `canceled`                                                                     | 原样透传 axios `CanceledError`；无任何 effect                                                                             |

**预算**：每请求每类自愈默认最多 1 次（`spendRetry` 返回新 state 或 `null`），所有类合计默认 5 次（`maxTotalRetries`）；
`request.policy.retry.<kind> = 0` / `heal.<kind> = false` 可收窄；端点 `none` 不可被请求级放开。
**notify**：只在最终失败且策略允许时触发；中间重试 / stale / cancel / 端口已处理的 forbidden 一律不 notify。
`notify: auto` 只表示策略允许调用 `effects.notify`：Web 的 `effects.notify` 是 toast（服务端 msg），
miniapp 的 notify 是 no-op、mobile 的 `onNotify` 是可选宿主回调（默认未接）——「无全局 toast」由端端口决定。
**notify 短窗口去重（Round6）**：`notify-dedupe.ts` 按 `METHOD + path + code` 分桶（默认 3000ms，`notifyDedupeMs` 可配 / `<=0` 关闭）；
同桶同文案窗口内只提示一次，**文案变化**（含 `retryAfterSec` 倒计时）/ 窗口过期 / 强制操作类码（40122、40118、40119、40114、40115）
不抑制；只作用于最终失败 notify。去重表是单 runtime 内存级（单标签 / 单端实例），不跨标签 / 跨端；40122 走 `onCapabilityDenied` 直接提示。
**陈旧守卫**：`sentAccessToken`（与 `sentSessionVersion`）≠ 当前会话 → 迟到响应不做任何副作用（refresh / 重放 / 清态 / toast），
以 `kind: 'stale-session'` 抛原 code/meta。匿名发出、当前仍匿名不 stale（40109 登录自愈 / 恢复期 40102 仍处理）。
**迟到终态原因（F5 残余①，2026-12-22）**：终态 / duplicateAuth 响应命中 stale、且当前会话已匿名（旧会话被 FORCE_QUIT 等本地清掉）时，
额外回调可选的 `EffectPorts.onStaleSessionEnd({ reason, code, msg, meta })`；端据此保留 `40102 + meta.revokeReason` 的具体原因
（admin 复用同一 `resolveSessionEndPresentation` → 登录 banner / 设备页）。仍然不清态 / 不 onSessionExpired / 不 notify；新会话已建立时不回调。

### 4.1 刷新重试 / 失败清态外壳（`@walnut/request/refresh-policy`）

`refreshWithPolicy<TResult>(options)`（Round5 追补 `5d16f00f`；从 `@walnut/auth-sdk` 迁出的业务策略）：

- `refresh`：调用 SDK 的**一次** `client.refresh()`（单飞 / 锁 / version / stale 守卫 / 落盘 / 事件仍在 SDK）；`afterCommit` 由外壳包装传入，抛错用 `WeakSet` 标记，**不重试 / 不分类 / 不清态**。
- **重试**：`shouldRetry(error)` 命中 → `onRetry(1)` → 等 `retryDelayMs` → 若 `readGuard()` 的 version / AT 已变（新登录 / 清理）→ **不再发第二次**，有 `readSnapshot` 则返回当前快照；否则重试一次；第二次失败进入失败处理。
- **失败清态**：最终失败若 guard 已陈旧 → 不清态；否则 `classifyFailure(error, { clearOnFailure })` 返回 reason → `clearSession(reason)`；无 classifier 时 `clearOnFailure:true` → `refresh-expired`（request 词表），否则保留。**只调 SDK 显式 `clearSession`**，SDK 的 `refresh()` 失败只原样抛错。
- **三端组合根**：admin `refreshAdminAuth`（`shouldRetry: isRotateRaceError` + 60ms + 一次；`clearOnFailure:false`）；miniapp `refreshMiniAppAuth`（`classifyMiniAppRefreshFailure`：40122 保留 / 其余清；不重试）；mobile `refreshMobileAuth`（`classifyMobileRefreshFailure`：`refresh-expired` 词表；不重试；`bridge.refresh` 默认 `clearOnFailure:true`、`SessionPort.refresh` false）。
- **超时 / 取消**：`RefreshOptions` 支持 `timeoutMs` / `signal`（SDK 层实现并释放单飞 / 锁）；三端 wrapper 缺省注入 `DEFAULT_REFRESH_TIMEOUT_MS = 15_000`，并把 `signal` 透传到 admin axios / miniapp axios / mobile fetch；调用方传 `timeoutMs: 0` 可关闭默认超时。
- **测试**：`refresh-policy.test.ts` 9 条（重试 / 等待期 stale 返回快照 / 二次失败清态一次 / classifier 收到 `clearOnFailure` / 无 classifier 清与留 / 失败时 guard 已变不清 / afterCommit 抛 rotate 形状错误不重试不分类不清 / 成功 afterCommit 一次）。

## 5. 端口清单

- `SessionPort`（形状真源在本包）：`getSnapshot()` 无密快照、`getCredentials()` 含密凭据、`refresh()` 单飞刷新
  （含 40102-rotate 原语内重试一次）、`ensureSignMaterial(force?)`、`invalidateSignMaterial()`、`clearSession(reason?)`（只清本地）。
- `RequestEnvPort`：`requestHeaders`（client-type / language / fingerprint 等签名前头）、`authTransport`、`serializeQuery`、
  `assertRequestAllowed`、可选 `language/fingerprint`。
- `SignerPort`：`sign({ method, url, path, query, params, body, headers, material, now }) → headers`（admin 包旧 `axiosReqInterceptorBuildSign`）。
- `RequestTransforms`：`beforeSign`（加密，先于签名）、`afterSign`（签名后遗留后处理：admin `_timestamp` 的 `t`）、
  `afterSuccess`（字段解密）、`recoverCrypto`（40011/40012：**改重放用的 state**，返回 true 才重放）。
- `CapPort` / `StepUpPort` / `DeviceResetPort`：挑战求解 / 二次验证 / 设备重置（单飞在 admin 旧 helper）；40119 `meta` 的
  契约校验解析在 `sensitive-challenge.ts`（admin 另映射 VerifyAuth 组件词表；native 用来渲染 step-up 指引页）。
- `SessionKeyHealPort`（`sessionKeyHeal.ensure()`，40125）：Sign v3 会话 key 升级端口，由组合根注入（`@walnut/session-key-sdk` manager）；40129 为 reserved，没有版本回退端口 / v2 回退；
  缺省 = 不做对应动作（只 notify + 抛错）。40126 的 `resign` 不需要端口（runtime 直接用同一 signer 重新 prepare/sign）。
- `EffectPorts`：`notify`、`onSessionExpired`、`onStaleSessionEnd`（迟到终态只保留原因；见陈旧守卫）、
  `onMfaRequired`、`onMfaVerifyFailed`、`onAccountLocked`、
  `onForbidden`（返回 true = 已处理，runtime 不再 toast）、`onCapabilityDenied`、`onTransportError`、`telemetry`。
- `revokeServerSession`（`BusinessRuntimeOptions`）：endSession 的 best-effort 撤 RT 步骤；实现必须带 `endSession: 'none'`
  （admin 的 `signoutAPI` 已带），否则 signout 自身返回 40102 会重入 endSession 等待自己（死锁）。

所有端口可缺省；缺省 = 不做对应动作 / 回落通用错误。effect 抛错不改变业务结论。

## 6. 与 `@walnut/http` 配合的不变量

1. `createBusinessAxiosClient` 返回 `@walnut/http` 的 `Axios` 实例（`get/post/put/patch/delete/request/isCancel`）；
   `getAppAxios()` / `BaseAPI` / 149 个 API 函数 / `_cache/_throttle/_autoEncrypt…` 调用面不变。
2. 默认 `validateStatus: () => true`：所有 HTTP 状态进统一 `interpret`（信封解码 / raw status 映射）；raw 端点用 `policy.response='raw'`。
3. **重放走 `replayWithoutDedup`**（`_cache_force_update: true`、`_throttle: 0`），绕开 cache / throttle 的按 URL 去重。
4. **不写共享 config**：响应入口从 `res.config._walnut.state` **克隆** state；重放构造新 config（含新 state / data）。
   cache/throttle 并发同 URL 共享 AxiosResponse / config 时，各消费者预算独立（admin R-D §3.4 的泛化）。
5. **加密/签名顺序**：env → auth → `beforeSign`（加密）→ `ensureSignMaterial` + `signer.sign`（签最终 wire body/query）→
   `afterSign`（admin `t` 在签名之后补，不污染签名原文）→ 写回 config。
6. `isSuccessEnvelope`（本包）是 cache/throttle 的 `isBusinessSuccess` 与响应策略共享的 SUCCESS 来源（`@walnut/contract`）。
7. `_cancelOnRouteChange` 保留；cancel 原样抛 axios `CanceledError`（admin `main.ts` 兼容）。
8. 无隐式全局、无模块级单例；`@walnut/http` 不因本包改动（除本包新增）。

## 7. admin 首版接入（含 desktop 渲染层）

- 组合根：`apps/admin/src/utils/http/index.ts` → `createBusinessAxiosClient({ originalConfig, ...createAdminBusinessOptions() })`
  （`originalConfig` 仍在 `core/config.ts`，`isBusinessSuccess` 改用本包 `isSuccessEnvelope`）。
- 适配器：`apps/admin/src/utils/http/business/{runtime,session,request,effects,overrides}.ts`（端口实现薄封装，复用旧 store / helper / router / message；
  不复制算法与文案表）。
- **旧拦截器已删除（Round7）**：`interceptors/request/interceptor.ts`、`interceptors/response/{interceptor,catch}.ts`、
  `authRetry` / `refreshToken` / `rsaDecrypt`、`replay.ts` 与 `USE_LEGACY_INTERCEPTORS` 开关均已移除；
  `interceptors/response/*` 只保留新管线仍复用的自愈/加密 helper。旧 `authRetry` 测试一并删除，新 policy/runtime 的
  等价决策由 `packages/business/request/src/*.test.ts` 覆盖。
- **admin 兼容覆盖**（`business/overrides.ts`；D1/D4 裁决后逐项删）：
  - ~~40122 legacy：终态 + revoke + `Session Ended`~~ **已删**（2026-12-19 D1 裁决：canonical capability 保留会话；Round7 旧回滚拦截器与 `LEGACY_*` 终态集合也已删除）；
  - 40100 legacy：business（只提示 + 抛错，不主动清态）；
  - 40111 → `forbidden('capjsTokenInvalid')`、42900 → `forbidden('tooManyRequests')`：保留旧 not-allowed 路由；
  - 40113 → re-key（`invalidateSignMaterial: true`），与旧 admin 一致；
  - 固定文案：`MFA Required` / `MFA Verified` / `User Locked` / `Not Allowed` / `Refresh Token Expired` / `Session Ended` /
    `Refresh Token Reuse Detected` / 40109 自愈文案 —— `main.ts`、`user-auth.ts`、`UnlockPanel` 的兼容面；
  - `signRetryExhausted: 'business'`：40112/40113 重放耗尽不清态（D4 legacy）；
  - 旧 not-allowed 路由集合（12 码）由 `onForbidden` 按 `ADMIN_NOT_ALLOWED_ROUTE_MAP` 路由；`onForbidden` 返回 false 的
    forbidden 码（40105/40106/40300/40609/40610/40667/42901）仍 toast —— 与旧行为一致。
  - **QR / device 端点静默**（2026-12-19 四端矩阵）：`ADMIN_PAGE_OWNED_ERROR_PATHS`（`/auth/qr/*`、`/auth/device/intent/*`、
    `/auth/device/key*`）加 `silent:true` —— 错误由二维码 / 设备确认 / 扫码确认 / 设备密钥对账页面 inline 承接，
    请求层不重复 toast（含 40109 / 42901 / 50301）。
- **共享层安全收紧**（不走 override）：40102-rotate 不终态（多标签不互踢）；陈旧会话守卫；40116/40011/40012 每类预算 1；
  中间重试不 notify；40109 并发单飞 endSession；signout 端点不递归自愈；refresh 端点不递归刷新。
- **admin 专项**：`business/session.ts` 刷新单飞 + `navigator.locks` 跨标签串行（不可用则退回进程内单飞）+
  40102-rotate 宽限期重试一次；`recoverCrypto` 在重放 state 恢复明文（40011 修复）；`readConfigPolicy` 兼容
  `_duplicateAuthRetried` / `_carryToken`。
- `main.ts` 的 `isAuthFlowSignal` 增加 `BusinessRequestError.kind` 判断（保留 message 集合过渡）。

### 7.1 mobile-app 接入（fetch 适配器，默认启用）

- 组合根：`apps/mobile-app/src/http/http.ts` → `createFetchHttpClient({ baseURL, sessionStore, capSolver })`；
  `apps/mobile-app/src/http/fetch-client.ts` 只保留 fetch 传输 / mobile typed ports / 组合根。
- 适配器：`createBusinessFetchClient`（`@walnut/request/fetch`）承接响应码 → 动作、每类一次重试预算、单飞
  endSession、陈旧会话守卫、端点策略、错误归一、notify 决策；`refresh` / `signKey` 单飞在端 `SessionPort` 实现
  （与 admin `business/session.ts` 同构），40101 的动作仍由 core 判定。
- 端侧端口：`apps/mobile-app/src/http/business/session.ts`（SessionPort → 旧 session store / secure storage /
  MFA step-up 标记）；`.../business/policy.ts`（unsigned 端点 → `sign:'none'`、CAP 例外、40100 legacy override）；
  `.../business/flows.ts`（Round6：40118 `onAccountLocked` → `/account-locked`；40119 `StepUpPort` → `/step-up`；
  导航由 `main.ts` 晚绑定 router，`http.ts` 注入 `onAccountLocked` / `stepUp`）；
  `src/http/errors.ts` 把 `BusinessRequestError` 出口归一为既有 `FetchHttpError`（仍是子类，保留 `kind/meta/...`）。
- 保留：fetch 传输（无 cookie jar、JSON、`credentials: 'omit'`）、CAP token / 求解单飞、native signKey / 三头
  `X-Sign v1` + `X-Nonce` + `X-Timestamp`、RT 只走 body（仅 MFA verify 三端点 `x-refresh-token`）、secure storage
  flush、MFA step-up 标记、session restore、端点准入；wire 不变（unsigned 端点仍不带 `X-Sign`，
  `Authorization` 规则沿用旧行为）。
- **默认启用，无 legacy 开关**：回滚 = `git revert` 本次移动端接入提交（新增 `./fetch` 为 additive；无 DB / 契约 /
  服务端 / wire 变更）。接入深度 / 行为对照 / 未接点见报告
  `verification-artifacts/2026-12-19-round3/reports/request-mobile-integration.md`。
- **40102-rotate 匹配器 / 重试 / 清态**：`isRotateRaceError` 由本包 `code-policy` 提供，三端由 `refreshMobileAuth` / `refreshMiniAppAuth` / `refreshAdminAuth` → `refreshWithPolicy` 外壳使用（`5d16f00f`；不再注入 auth-sdk）；mobile 不重试 rotate，保持 canonical `refreshRace`（保留会话），失败清态按 `classifyMobileRefreshFailure`。
- 行为差异（共享层收紧，既有 mobile 用例全绿）：`40102 + meta.revokeReason='rotate'` 不再清态；40101 触发的 refresh
  遇到 5xx / 网络错误保留会话（旧实现 `clearOnFailure:true` 会清）；`40100` 由 override 保留旧「只抛错不清态」；
  直接 `client.refresh()` 现在**失败只抛错、不分类不清态**，恢复 / 刷新外壳由 `refreshMobileAuth` → `refreshWithPolicy` 负责（`bridge.refresh` 默认 `clearOnFailure:true`、`SessionPort.refresh` false）。
- 端上仍未接：`onNotify` 只提供可选回调（mobile 旧端没有 toast，默认不展示）；`onMfaRequired` 等 MFA 路由仍由
  登录页按错误码分流（`onMfaVerifyFailed` 同）；Round6 已接 `onAccountLocked` / `stepUp`。Android 真机 / 真后端 e2e
  未在本轮重跑（见 §9）。

### 7.2 miniapp 接入（runtime + axios 胶水，默认启用）

- 组合根：`apps/miniapp/src/http/business/layer.ts` 的 `createMiniAppBusinessLayer(getAxiosInstance)` →
  `createBusinessRuntime` + 请求 / 响应 / catch 三拦截器；旧拦截器 / `USE_LEGACY_INTERCEPTORS` 已删除，这是唯一管线。
- 端侧 ports：`business/{request,session,effects,overrides,routes,context,policy,errors,account-lock,step-up}.ts`；
  `session.ts` 现为 auth-sdk 驱动的 `SessionPort` 薄适配；签名材料改走设备 RSA/browser-style 握手（`sign-handshake.ts`），`ensureSignKey` 已删；CAP / 路由 / 页面文案仍在端。
- `MINIAPP_CODE_OVERRIDES`：**`40100` Round6 补 `business`（三端对齐）**；`40102 + revokeReason=rotate` 仍为单端 `terminal`（无宽限重试）；`40122` 保留会话；
  `SIGNOUT` 走 `duplicateAuthHeal:'auto'`；`40112` / `40113` 预算与重签由 request 判定。
- Round6：`effects.ts` 接 `onAccountLocked`（→ `reLaunch` `/pages/account-locked/index`，主操作 auth-sdk 清态回登录）与
  `createMiniAppStepUpPort()`（→ `navigateTo` `/pages/step-up/index`；确认重放 1 次 / 取消不重放；`meta` 非法不弹页）；
  `layer.ts` 传入 `stepUp`。
- 与 mobile 的差别：miniapp 复用 `@walnut/http` 的 axios 实例、CAP raw 通道、`x-refresh-token` 头；不消费 `./fetch`。
  见 `request-miniapp-integration.md` / `auth-sdk-miniapp-mobile.md`（gitignored）。

## 8. 测试与门禁

```bash
pnpm --filter @walnut/request test        # 13 files / 263 tests（Round12 口径；含 90 码 exhaustive、
                                          # 类型 / login-intent / rotate 匹配器、refresh-policy 9 条、notify-dedupe 6 条、
                                          # sensitive-challenge 5 条、runtime 73 条等）
pnpm --filter @walnut/request types:check
pnpm --filter @walnut/mobile-app test     # 44 files / 447 tests（2026-12-19 Round6 最终口径）
pnpm --filter @walnut/mobile-app types:check
pnpm --filter @walnut/mobile-app build
pnpm --filter @walnut/admin test          # 56 files / 494 tests（2026-12-19 Round6 最终口径）
pnpm --filter @walnut/admin types:check
pnpm --filter @walnut/admin build
pnpm walnut boundaries
pnpm walnut lint:turbo-cache
```

> 直接 `pnpm --filter @walnut/request test` 需要先构建 `@walnut/contract` / `@walnut/utils`（根 `pnpm test` 经 turbo `^build` 自动做）。

40011 回归证据：`apps/admin/src/utils/http/business/__tests__/request-40011.test.ts`（真实 `createAdminTransforms` + 新 axios 适配器 +
mock 传输）：首次 `enc:k0:p@ss` → 40011 → 重放 `enc:k1:p@ss`（新公钥 k1、只包一层、非旧密文/双层）→ 成功；持久 40011 只重放一次 + notify 一次；
外加 `packages/business/request/src/axios.test.ts` 的纯 transforms 版本（新密钥 k1、`_cache_force_update`/`_throttle:0`）。

## 9. 未做 / 后续

- **三端已接**：admin `./axios`；mobile `./fetch`（§7.1）；miniapp `createBusinessRuntime` + axios 胶水（§7.2）；`./axios` 只被 admin 消费。
- **认证 / 会话 SDK 已落地并接入；P1-5 追补（`5d16f00f`）**：`@walnut/auth-sdk` 只做一次 issue + merge + version / stale 守卫 + 单飞 + 清理 + 事件 + signMaterial；**重试 / 失败清态 / cookie 空 RT 已迁本包 `@walnut/request/refresh-policy`**（`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`），三端组合根 `refreshAdminAuth` / `refreshMiniAppAuth` / `refreshMobileAuth` 包装 `client.refresh()`；`isRotateRaceError` 由本包 `code-policy` 提供并在 refresh 外壳使用（不再注入 SDK）；`endSession` 单飞 / revoke / 错误码表 / 重试预算仍在 request。Round6：SDK `restore()` 移除；`SessionEndReason` 统一到 `@walnut/contract`；A7 跨实例去重（`refreshShare`）、refresh 超时 / 取消、signMaterial post-persist 边角已修（见 auth README §9）。
- **四端错误码决策矩阵（2026-12-19）**：contract 全量码显式登记 + 端 override 差异 + 页面 UI 词表 / 文案来源 / 预算 / 未知码默认
  见 [matrix](../../../apps/docs/src/zh-CN/content/backend/permissions/error-code-matrix.md)；盘点脚本与报告在
  `verification-artifacts/2026-12-19-round5/{scripts,reports}`。
- **真实边界已补**：多标签 40102-rotate 23/23、40011 真实注入 22/22、40122 保留会话 15/15，合计 **60/60**
  （真实浏览器 + 真实 dev + 真实后端 + 隔离 PG / Redis；`real-boundary-integration.md`）；同端替换默认 + 40122 裁决见 `policy-40122-replace.md`。
- **未做**：notify 去重的跨标签 / 跨端共享存储（Round6 已实现单 runtime 3000ms 窗口，默认开启）；
  40012 / 40122 之外的注入矩阵与 stale-session 真实 E2E；`_autoEncrypt*` 等旧字段迁入 `_walnut.policy`；
  共享默认表尚未含 mobile 的 unsigned / RT-header 白名单（mobile 端内 `business/policy.ts` 维护；miniapp 自有表）；
  miniapp / mobile 真机与真实后端 E2E；桌面跨端 CUA（待报告）。`restore()` 移出 SDK / `SessionEndReason` 词表统一 / A7 跨实例锁去重已在 Round6 auth 侧完成（真实浏览器多标签 / 真机 E2E 仍未跑）。
- **Round7**：admin / miniapp 旧拦截器与 `USE_LEGACY_INTERCEPTORS` 已删除；回滚只能 `git revert` 对应提交。mobile 无 legacy 开关（一直如此）。
- **已知边界**：无信封非 2xx 的展示文案由 admin `notify` 用 `msg`（`HTTP 502`）而非旧 i18n `app.ajax.502`（网关异常页路径；
  业务码信封路径文案不变）；40109 在 heal 被禁用时的 reject 文案统一为 `DUPLICATE_AUTH_HEALED_MESSAGE`（旧为 `[40109] msg`，
  当前无调用方依赖该字符串）；40116 交互取消 / 40011 自愈失败的 notify 时机较旧实现略保守（失败才提示）。
- **回滚**：三端均 `git revert` 对应接入提交（旧拦截器代码已不存在）。新包为 additive，无 DB / 契约 / 服务端变更。
