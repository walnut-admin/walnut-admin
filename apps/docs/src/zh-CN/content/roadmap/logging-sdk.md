---
docType: roadmap
owner: lead
---

# 日志与可观测 SDK 路线图（四端统一日志 / 错误上报）

> **定位**：四端（Web / Desktop / Miniapp / Mobile-App）客户端日志与错误上报的中长期路线图。
> 回答「现在有什么、缺什么、行业怎么做、我们做哪几层、先做什么」。覆盖**采集 → 整理 → 脱敏 → 缓冲 → 上传 → 服务端采集与运营**；
> 并给出请求签名 / 风控模块的边界（签名 SDK 已试点落地、风控不另造 SDK）。总体 SDK 边界见 [四端客户端 JSSDK 路线图](./client-sdk.md)。
>
> **状态**：**调研完成（2026-12-18），未开工**。L0 已完成；L1 起均为「计划 / 登记」，没有改业务源码。
> 行业依据与来源见 §10；本页只保留长期有用的结论，不写会腐烂的计数。
>
> **2026-12-19 Round2 更新**：日志 / 可观测 SDK **仍按方向、未开工**（L1 起的 Sentry 隐私收紧、日志核心 / Web 采集、
> 服务端 ingest 未做）。Round2 修掉了 mobile debug logcat 的凭据泄露（F4：`loggingBehavior:'none'`，属既有日志
> 通道止血，**不是**日志 SDK 落地）；签名 SDK 试点已实现（见 [client-sdk](./client-sdk.md) §3.3），日志 SDK 与
> 它独立。CORS 契约头 / mobile step-up 等 Round2 发现见 [client-sdk](./client-sdk.md) 顶部。
>
> **与其他章节的分工**：本页 = 日志可观测的路线图；[行业调研（外部来源与逐条证据）] 不入库；
> [Auth 路线图](./auth.md) 管认证语义；[路线图总览](./index.md) 管跨载体依赖。

## 0. 现状盘点（2026-12-18）

> 计数与文件行为当次快照；结论以代码 / 配置证据为准。

| 端                                  | 采集 / 日志现状                                                                                                                                                                                                                                                | 落盘 / 缓冲                                                      | 错误上报                                                                                                                                                                        | 主要缺口                                                                                                             |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **admin-web**（`apps/admin`）       | 源码有大量散落 `console.*`（含 demo / AI 页），无统一 logger / 分级 / 上下文；`withErrorBoundary`、`reportRuntimeFatal` 只 `console.error`                                                                                                                     | **无**产品化落盘；浏览器 console 仅在用户本机                    | 可选 **Sentry**（`@sentry/vue` + `@sentry/replay` + `@sentry/vite-plugin`）；stage/prod env 已开启；Tracing / Replay 采样硬编码；`sendUserMonitorBeacon` 只是在线心跳，不是日志 | 无客户端日志采集端点；无统一事件 / 关联 id；**Sentry v11 的 `dataCollection` / `beforeSend` 未配置**（隐私面待审查） |
| **admin-desktop**（`apps/desktop`） | 渲染层同 admin（同一份构建产物）；**主进程**（`src/main/**`）只有 `console.log/warn/error`，无 `electron-log` 等持久化依赖                                                                                                                                     | 产品不落盘；验收 / 冒烟脚本把 stdout 重定向为 `desktop-main.log` | 渲染层同 admin（取决于 DSN）；主进程无                                                                                                                                          | 主进程日志不可查、无轮转；renderer ↔ main 无 `requestId` 关联；GUI 启动拿不到 stdout                                 |
| **miniapp**（`apps/miniapp`）       | 源码几乎无日志（仅少量 `console.*` 在 navigation / session-events）；**未使用** `wx.getRealtimeLogManager` / `wx.getLogManager`；**未注册** `wx.onError` / `wx.onUnhandledRejection` / `wx.onLazyLoadError`                                                    | 无                                                               | 无                                                                                                                                                                              | 平台实时日志能力未接；无全局错误捕获；无结构化事件；包体积门禁下需控制 SDK 体积                                      |
| **mobile-app**（`apps/mobile-app`） | 源码 `console.*` 为 0；无 logger / 崩溃上报依赖；Capacitor WebView 的 console 只能靠 adb / logcat / 调试；**Round2 发现 debug 构建的 Capacitor 桥 `methodData` 会把 session JWT / RT / signKey 打进 logcat**，F4 已以 `loggingBehavior:'none'` 关闭（见 §0.2） | 无产品落盘；debug logcat 通道已关（原生诊断改 CDP）              | 无                                                                                                                                                                              | 四端缺口最大；无全局错误捕获；无原生日志桥；F4 仅关 logcat，**不是**日志 SDK                                         |
| **server**（`apps/server`）         | NestJS + **winston**：dailyRotate 到 `logs/application`、`logs/error`，控制台 transport，请求日志中间件；`/app/logger/:logType/:fileName` + admin `views/app/logger/log.vue` 只读展示**服务端文件日志**；Auth 日志脱敏静态门禁                                 | 有（服务端文件 + 轮转）                                          | 无客户端上报入口                                                                                                                                                                | **没有客户端日志 ingest**；无 requestId / client event 关联；无客户端日志保留 / 分级策略                             |
| **e2e / 验收**                      | `apps/e2e/lib/redact.ts`（`redactText` / `redactDeep`、幂等、按敏感 key 丢弃）+ e2e 的 `redact-log` 脚本；`verification-artifacts/**/web/scripts/web-driver.ts` 用 Playwright `page.on('console'                                                               | 'pageerror'                                                      | ...)`写`web-console.log`                                                                                                                                                        | 仅人工验收产物                                                                                                       | 仅验收脚本 | 是验收手段，**不是产品遥测**；脱敏规则可复用为 `log-core` 种子 |

### 0.1 「Web 已有浏览器插件控制台日志落盘」核对

**结论：当前没有这条产品化能力，不能把它当作已有日志体系。**

- **`unplugin-turbo-console`**：dev-only Vite 插件（`tooling/vite-config/src/plugins/index.ts` 的 `if (dev)` 分支才挂载；
  `tooling/vite-config/src/plugins/turbo-console.ts`），只是把 `console` 输出高亮 / 加前缀 / 可定位到编辑器；
  **不落盘**，生产构建不加载。
- **Playwright `web-console.log`**：验收 / 排障脚本在人工运行时的采集（`web-driver.ts` 监听 `console` / `pageerror` /
  `requestfailed` / `response`），只写 `verification-artifacts/`；**不是运行时能力**。
- **Sentry**：第三方上报（可选、stage/prod 启用），不是本地落盘；数据去向取决于 Sentry 项目。
- 仓库内**没有**浏览器扩展 / content script / 扩展 manifest。
- 因此 roadmap 把「Web 日志采集」列为**待建**；如果本机另有非仓库的浏览器扩展，也不应作为产品遥测依据
  （用户环境 / 隐私 / 跨端一致性都不可控）。

### 0.2 已发现的风险（先行处理）

1. **Sentry v11 默认采集面**：`apps/admin/src/App/src/scripts/sentry.ts` 的 `Sentry.init` 未配置 `dataCollection`、
   `beforeSend`、`beforeBreadcrumb`。按 Sentry v11 文档，未设置 `dataCollection` 时默认采集较丰富上下文
   （userInfo、cookies、HTTP headers、HTTP bodies、URL query 等；内置 denylist 只按 key 替换，不能覆盖全部 PII / 凭据）。
   本仓请求头里有 `Authorization`、`x-refresh-token`、cookie、CAP token 等，**存在把凭据 / PII 发给第三方的风险**。
2. **配置开关语义**：`useAppEnvSentry()` 返回 `import.meta.env.VITE_BUILD_SENTRY`（字符串），`setupSentry` 用真值判断；
   Vite 的 `"false"` 字符串是真值；构建插件却是 `=== 'true'`。需统一（见 L1）。
3. **Tracing / Replay 采样硬编码**：`tracesSampleRate: 1.0`、`replaysSessionSampleRate: 0.1`、`replaysOnErrorSampleRate: 1.0`。
   Replay 默认 `maskAllText` / `maskAllInputs` / `blockAllMedia` 为 true（据 Sentry 文档），但仍需复核 TOTP 码、备用码、
   个人资料、Policy Center、密钥字段等区域；生产全量 tracing 的成本与合规需 owner 评估。
4. **`console.*` 可能带凭据**：错误对象 / axios error 的 config 可能含 headers / body；目前客户端没有脱敏门禁
   （服务端有 `log-redaction.drift.spec.ts`，e2e 有 `redact.ts`）。
5. **没有 `requestId` 贯穿**：前端错误、Sentry、服务端 winston、验收日志之间无法对账。
6. **mobile debug logcat 凭据泄露（Round2 F4，已止血）**：`apps/mobile-app` 的 Capacitor 桥在 debug 构建下会把插件入参
   `methodData`（含 session JWT / RT / signKey）写入 logcat；加密存储本身不打印，泄露来自桥的通用入参日志。已把
   `capacitor.config.ts` 的 `loggingBehavior` 显式设为 `'none'`（Android `loggingEnabled=false`，Bridge / WebView
   console 原生日志恒关），真机 raw logcat 复核 0 敏感命中；代价是 debug 构建也看不到 Capacitor / WebView console
   日志（改走 `chrome://inspect` / CDP，原生崩溃仍看 `AndroidRuntime`）。**残余**：debug 构建的 WebView 远程调试
   仍可读页面 / 存储；release 关闭调试面另评。此为既有日志通道止血，不替代统一日志 SDK 的脱敏 / 采集设计
   （`mobile-defects-round2.md`、`cors-sign-headers-round2.md` §8.4）。

## 1. 行业参考（摘要，来源见 §10）

| 方向        | 代表做法                                                                                                                                                                                                                                                                                                                          | 对本方案的启示                                                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 错误 / 异常 | **Sentry JS**：DSN 门控；v11 `dataCollection` 分项 + 默认采集面；`beforeSend*` / `beforeBreadcrumb`；`makeBrowserOfflineTransport`（IndexedDB，`maxQueueSize` 默认 30）；Replay 默认 mask 文本 / 输入 / 媒体                                                                                                                      | 已有 Sentry 不重造；先收紧 `dataCollection` 与 `beforeSend`；把 Sentry 当异常 / 性能 / 可选 replay 后端                                                                                                                          |
| 日志 / RUM  | **Datadog Browser Logs**：浏览器只能用 client token（不能用 API key）；自动 bulk；`beforeSend` 可脱敏 / 丢弃；`trackingConsent`；`batchSize` / `flushInterval` / `proxy`；上下文 API                                                                                                                                              | 客户端凭据都不是秘密；必须有脱敏钩子、同意开关、同源代理 / 批量 / flush；API 形状参考 logger + context                                                                                                                           |
| 国内云 RUM  | **阿里云 ARMS** `@arms/js-sdk`：`singleton` + `prePipe` 预初始化队列；`sample` 1/N；`release` / `environment` / `uid` / `behavior`；**腾讯云 Aegis**：`info` 白名单 / 错误才报、`reportEvent` / `reportTime`、`setConfig` 后补用户；**火山引擎 APMPlus**：`sendLog(level, content, extra, where)`，平台可能截断过长日志           | 事件 schema 要有一等的 `release / environment / sample`；初始化前的错误要能排队；业务日志默认不全量（白名单 / 采样 / 错误触发）；客户端必须有长度 / 条数预算                                                                     |
| 本地优先    | **美团 Logan**：日志落本地 → 用户反馈 / 异常触发上报；Web 用 IndexedDB + `idb-managed`（TTL / 原子操作 / 容量）；AES-CTR + RSA 混合加密；跨端 JS Bridge 串联 H5 与客户端日志                                                                                                                                                      | 本地环形缓冲 + 触发式上报比「全量实时」更适合四端；Web 持久缓冲要 TTL / 配额；用户反馈附带日志包是有价值场景（先登记）                                                                                                           |
| 小程序      | **微信实时日志**：`wx.getRealtimeLogManager` / `RealtimeLogManager` / `LogManager`；保留期随版本配置（7 / 14 / 30 天）；小程序后台按页面搜；有配额 / 使用规则                                                                                                                                                                     | 先接平台实时日志作补充 sink，不把它当唯一后端（保留期 / 只能在微信后台 / 无法四端统一）；需真机 / DevTools 验证                                                                                                                  |
| 请求签名    | **AWS SigV4**：canonical request（method / URI / 排好序的 query / canonical headers / signed headers / payload hash）→ string to sign → 派生签名 key → HMAC；推荐临时凭据；不签会被代理改写的 hop-by-hop headers。**阿里云 ACS3-HMAC-SHA256** 同类 Authorization 形态                                                             | 本仓 `@walnut/utils/sign-raw` 仍是 wire 同源最底层；**2026-12-19 已以 `@walnut/sign-sdk` 试点收口 canonical 组装 + HMAC + 协议头**（密钥生命周期 / 加密 / 拦截器留端）；风控 SDK 仍不造（见 [client-sdk](./client-sdk.md) §3.3） |
| 风控        | **OWASP Bot Management**：边缘 + 应用 + 业务分层；指纹是信号不是身份（可伪造 / 漂移 / 碰撞），短保留、隐私披露；CAPTCHA 是最后手段；Turnstile 等 token 必须服务端校验、单次消费；敏感端点记录 decision + signals                                                                                                                  | 本仓 CAP / 设备指纹 / 服务端 Risk 守卫与 Policy Center 已覆盖；不造「客户端风控 SDK」；只把风控结果事件接入日志用于观察                                                                                                          |
| 隐私 / 合规 | **OWASP Logging**：会话 ID、access token、密码、PII、敏感 query / 表单字段、密钥等不应直接记录；防日志注入；脱敏 / 保留 / 处置 / 测试；**Sentry** 的 `beforeSend*` + 服务端清洗双层；**Datadog** client token + consent；**网络安全法** 第 21 条网络运行 / 安全日志留存 ≥ 6 个月；**个人信息保护法** 最小必要、告知、保存期限最短 | 默认安全：不采凭据 / PII；本地写缓冲前脱敏一次、服务端入库前再脱敏；可关 / 采样 / 保留期 / 删除；匿名事件最小化；法务确认                                                                                                        |

## 2. 目标架构（建议，未创建）

```
应用 / 页面 / 拦截器 / 全局错误 / 认证事件
        │  ① 采集（自动 + 手动 API；白名单）
        ▼
  logging（候选，platform-any，纯）
    ② 规范化（schema / level / scope / 有界字段）
    ③ 脱敏（beforeSend / redact；deny 字段 + 规则兜底）
    ④ 采样 / 去重 / 限流（error 高采样 + fingerprint 合并）
    ⑤ 缓冲 / 批量（内存 ring；可选持久队列；batch + flush）
    ⑥ 重试 / 丢弃（退避 + 上限；SDK 永不 throw）
        │  ⑦ transport port
        ├── Web / Desktop renderer / Mobile WebView 适配（fetch keepalive / sendBeacon / IndexedDB）
        ├── Miniapp 适配（wx.request + wx storage；wx.getRealtimeLogManager 作为补充 sink）
        └── Desktop main（Node 文件 / 轮转）
        ▼
  服务端 client-logs ingest（schema 校验 / 大小 / 限流 / 来源校验 / 二次脱敏）
        ├── 现有 winston 日志 / 文件 / 表（按量评估）
        ├── Sentry（错误 / 性能 / Replay，可选并行）
        └── 看板 / 告警 / 用户反馈附件（后续）
```

| 层           | 位置（候选）                                                                                        | 内容                                                                                                                                         | 约束                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 核心         | platform-any 候选目录 `logging`（候选包名 `logging`，未创建）                                       | 事件 schema、脱敏（复用 e2e 规则）、采样 / 去重、批量 / 队列 / 重试、`beforeSend`、ports（clock / buffer / transport / consent）             | 纯 TS；无 DOM / Vue / Node / wx；不依赖 `@walnut/http` / `@walnut/client` / Sentry；不依赖 auth-flow |
| Web 适配     | platform-web 候选目录 `logging`（候选包名 `logging-web`，未创建）；MVP 可先放 `apps/admin` 内薄适配 | 全局错误 / `unhandledrejection` / 生命周期 flush / fetch / beacon / IndexedDB 缓冲 / 可选 Web Vitals                                         | 等 Web 稳定 + 第二个消费者再升包；不进 `@walnut/client` 主包                                         |
| Miniapp 适配 | miniapp 端内 `logging` 目录（候选）                                                                 | `wx.onError` / `wx.onUnhandledRejection`、独立 `wx.request` 通道（**绕开业务拦截器，避免刷新循环**）、wx storage 缓冲、平台实时日志补充 sink | 仅依赖 platform-any；包体门禁；不把凭据写日志缓冲                                                    |
| Mobile 适配  | mobile-app 端内 `logging` 目录（候选）                                                              | 全局错误 / 关键事件、fetch transport、本地队列（不以安全存储承载大量日志）；原生日志桥登记                                                   | 真机验收；WebView 与原生边界                                                                         |
| Desktop main | `apps/desktop/src/main/**`                                                                          | Node 结构化日志 + 文件轮转 / 主进程异常；与 renderer 的 `requestId`                                                                          | 可评估复用 `logging` 纯核心；先不引新依赖                                                            |
| 服务端       | `apps/server` 新 module/controller                                                                  | `POST` 客户端日志 ingest：DTO 校验、大小 / 条数 / 频率限制、来源与鉴权、二次脱敏、保留 / 清理、查询；接入 winston                            | 不建第二套日志平台；匿名登录前日志单独评估；DB 迁移如涉及另批                                        |
| 可选 sink    | Sentry / 后续 OTel / 云 RUM                                                                         | 通过 transport / sink 端口接入                                                                                                               | 不在 core 硬编码第三方；不替换 Sentry 的异常 / replay                                                |

> 签名的边界：**请求签名 SDK 已以 `@walnut/sign-sdk` 试点落地**（v3 / v3-pre canonical + ES256 验签 / PoP + `resp-v3` 协议头；见
> [四端客户端 JSSDK 路线图](./client-sdk.md) §3.3）；**风控模块 SDK 仍不建**。日志 SDK 与签名 SDK 独立。
> 认证只向日志发结构化事件（枚举 + reason，**无 token**）；日志订阅 auth 事件，不反向依赖。

## 3. 事件模型与 API（草案）

```ts
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogKind = 'log' | 'error' | 'network' | 'performance' | 'auth' | 'lifecycle'

export interface LogEvent {
  schemaVersion: 1
  id: string
  ts: number
  level: LogLevel
  kind: LogKind
  scope: string
  message: string
  error?: { name: string; message: string; stack?: string; fingerprint?: string }
  attrs?: Record<string, string | number | boolean | null>
  app: {
    name: string
    version: string
    build?: string
    environment: string
    clientType: string
    realm?: string
  }
  route?: { path: string; name?: string }
  requestId?: string
  sessionHash?: string
  userHash?: string
  deviceHash?: string
  sampleRate?: number
}
```

- **禁止字段（硬 deny）**：`password` / `passwd` / `pwd`、`otp` / `verifyCode` / `totp`、`secret`、`sessionKey`、
  `accessToken` / `refreshToken` / `token`、`Authorization` / `cookie` / `set-cookie`、`x-sign` / `x-refresh-token` /
  `x-cap-token` / `capToken`、`ticket` / `verifier`、`signKey` / `signKeyId`、`privateKey`、`apiKey`、
  原始 `deviceId`（`d1_...`）与手机号 / 邮箱（除非法务确认且哈希 / 掩码）。
- `attrs` 只收扁平原语 + 长度 / 键数 / 总大小上限；**对象默认丢弃**，避免意外带出 token。
- `error.stack` 也走脱敏；`route` 只存 path，剥 query / hash；任何 URL / 文本都要过 redactor（宁可多杀不可漏）。
- 事件字段的语义：`scope`（模块 / 页面）、`kind`（log / error / network / auth / performance / lifecycle）、
  `release` / `environment` / `clientType` / `realm` 是过滤与对比的一等公民；用户 / 设备 / 会话只放**假名 hash**。

```ts
export interface CreateLoggerOptions {
  app: LogEvent['app']
  scope?: string
  level?: LogLevel
  transport: (batch: LogEvent[]) => Promise<void>
  bufferStore?: {
    load: () => Promise<LogEvent[]>
    save: (batch: LogEvent[]) => Promise<void>
  }
  flushIntervalMs?: number
  maxBatchSize?: number
  maxQueueSize?: number
  sample?: { log?: number; error?: number }
  beforeSend?: (event: LogEvent) => LogEvent | null
  consent?: () => boolean | Promise<boolean>
}
```

- 公开 API 建议：`debug / info / warn / error`、`captureException`、`setContext`（`route` / `requestId` / `*Hash`）、
  `flush`、`dispose`；**所有方法永不 throw**，内部失败只做有界计数（不递归上报）。
- 不拦截 / 重写 `console.log` 做全量采集（副作用 / 循环 / 性能）；console 采集仅 dev 或 `console.warn/error` 显式 opt-in。
- `flush` 用于 `pagehide` / `visibilitychange` / 致命错误 / 用户反馈；`pagehide` 优先 `sendBeacon` 或 `fetch keepalive`。

**采集源优先级**

| 优先级 | 采集源                 | 内容                                                                                                                                                                                                         |
| ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0     | 未捕获异常             | Web `window.onerror` / `unhandledrejection` / Vue `errorHandler` / `router.onError`；miniapp `wx.onError` / `onUnhandledRejection`；mobile 全局错误；desktop main `uncaughtException` / `unhandledRejection` |
| P0     | 认证 / 会话事件        | `auth.refresh.failed`、`auth.session.cleared(reason)`、`auth.capability-denied`、4012x 计数；**不含 token**                                                                                                  |
| P0     | 关键网络失败           | 非 2xx / 业务非成功码的 `code`、method、路径模板、耗时；**不含 body / header / query**                                                                                                                       |
| P1     | 关键业务动作（白名单） | 登录方式 / OTP / OPAQUE 步骤结果码、MFA 步骤、设备登记、Policy Center 关键动作成功 / 失败；不含内容                                                                                                          |
| P1     | 启动 / 生命周期        | 冷启动耗时、首屏 ready、前后台切换、版本 / 路由切换；Web Vitals 可选                                                                                                                                         |
| P2     | 用户反馈附带日志包     | 用户主动提交问题 → 上传最近 N 条脱敏日志（参考 Logan 触发式）                                                                                                                                                |

## 4. 隐私与安全基线（硬约束）

1. **默认安全**：默认不采凭据 / PII；`debug` / `info` 生产默认不上报（dev console 或采样）；错误与关键认证事件优先。
2. **双层脱敏**：本地写缓冲前脱敏一次（`redact` + `beforeSend`），服务端入库前再脱敏一次（防客户端绕过）；
   脱敏规则以 `apps/e2e/lib/redact.ts` 为种子，服务端现有 `log-redaction.drift.spec.ts` 门禁继续保留。
3. **防注入**：message / attrs 清 CR / LF / 控制字符；结构化存储，不拼原始日志行；不 `eval` / 不解析导入日志。
4. **凭据不进日志**：前端 `*_API_KEY` 硬编码禁令（`apps/admin/AGENTS.md`）同样适用于日志；Sentry DSN / ingest token
   按「客户端可见、非秘密」设计（Datadog 文档明确浏览器不能用 API key，只能用 client token）；服务端校验来源 / 配额 / 大小。
5. **最小化与假名化**：用户 / 设备 / 会话只放可轮换 HMAC 的假名 hash；不存邮箱 / 手机号 / userName；`deviceId`
   原始值不进日志（服务端已有 `d1_...` 脱敏规则）；`route` 不带 query / hash。
6. **同意与可撤回**：参考 Datadog `trackingConsent`；提供运行时开关（用户 / 环境 / 灰度）；隐私声明覆盖采集目的、字段、保留期。
7. **保留期与删除**：客户端缓冲 TTL + 容量上限；服务端按类型设置保留期与清理任务（error 长于 debug）；支持 DSF / 删除请求；
   网络运行 / 安全日志的法定留存（《网络安全法》第二十一条：不少于六个月）与客户端业务日志分开设计，不混为一谈。
8. **成本 / 防失控**：单条大小、批次字节、队列长度、每分钟总量、每 scope 上限；超限丢弃并内部计数；无界队列禁止。
9. **失败隔离**：日志 / 上报失败不得影响业务；SDK 永不 throw；日志请求不经过业务拦截器（避免 401 / 刷新 / 重试循环）。
10. **测试要求**：对敏感字段 / 凭据 / PII 用例做正向 + 负向测试（确认被脱敏 / 丢弃）；检查实际导出的 payload 与 replay
    payload，而不只信 SDK 默认值（OWASP Logging / Sentry 建议）；每阶段做隐私复核。
11. **合规**：涉及个人信息处理按《个人信息保护法》最小必要 / 告知 / 保存期限；日志设计需法务 / 所有者确认。
12. **现有 Sentry 的专项审计**（L1）：`dataCollection` 显式配置（默认关 headers / bodies / query / userInfo，按最小需要开）；
    `beforeSend` / `beforeBreadcrumb` 兜底；Replay 敏感区域 `blockSelector` / 采样调整；`VITE_BUILD_SENTRY === 'true'`
    字符串开关；确认 `@sentry/replay` 懒加载 / sourcemap 上传路径。

## 5. 阶段计划

> 状态口径：`已完成` / `计划` / `暂缓` / `登记`。除 L0 外均未开工；批次的时长为量级估计，不是承诺。

### L0 · 盘点、边界与行业调研（**已完成**，2026-12-18）

- 产出：四端现状与缺口、Sentry 配置审计清单、脱敏资产、行业参考与来源、方案与阶段计划；
  tracked roadmap（本页 / [client-sdk](./client-sdk.md) / [index](./index.md) / 四端）。
- 验收：来源有链接与日期；现状有文件证据；未把开发插件 / 验收脚本 / 第三方上报写成「已有落盘」；无业务改动。

### L1 · 隐私与凭证日志快速修复（**计划**，P0；量级 1–2 天，独立小 PR）

- **目标**：先堵住现有 Sentry 遥测的凭据 / PII 风险，建立客户端日志门禁；不新建 SDK。
- **范围**：
  - `apps/admin` Sentry：显式 `dataCollection`（最小化默认值）+ `beforeSend` / `beforeBreadcrumb` 脱敏 +
    `VITE_BUILD_SENTRY === 'true'` 开关统一；评估 `tracesSampleRate` / Replay 采样与敏感区域 mask / block；
    确认 sourcemap 上传不会泄漏（`@sentry/vite-plugin` 已删 sourcemap）。
  - 客户端凭证日志静态门禁（参考 `log-redaction.drift.spec.ts`）：禁止 `console.*` / 未来 logger 直接插值敏感字段；
    `withErrorBoundary` / `reportRuntimeFatal` 的 error 输出脱敏；脱敏规则与 `apps/e2e/lib/redact.ts` 对齐。
  - 文档：把「console 插件 / 验收脚本不是产品落盘」写清（本页 §0.1）。
- **依赖**：无。**验收**：配置 diff + 脱敏单测 + grep 门禁 + 构建 / 类型检查；不改变业务行为；Sentry 实际 payload 检查。
- **风险**：收紧后排障上下文变少 → 用 `requestId` / 白名单事件逐步补，不启用 raw header / body。

### L2 · 日志核心 `logging`（候选包名）+ Web 采集（**计划**，P0；量级 1–2 周）

- **目标**：纯核心 SDK 可单测；admin 接全局错误、认证关键事件、关键网络失败；本地 ring buffer + 批量 / flush；
  先接调试 sink 或 Sentry；`beforeSend` + 脱敏可用。
- **范围**：事件 schema、redaction、sampling、dedupe、fingerprint、batcher、queue、重试 / 丢弃策略、ports、`flush` / `setContext`；
  Web 适配（Vue errorHandler / window error / unhandledrejection / pagehide / transport）；admin 接线；单测（Node 优先，不依赖 jsdom）。
- **依赖**：L1 脱敏规则定稿；`@walnut/utils` 已有；`requestId` 透传方案（可与 L3 一起）。
- **验收**：纯核心 Node 单测；admin 关键错误 / 认证事件在生产开关下按采样可见；敏感字段 100% 脱敏；队列有界；
  无页面错误 / 无性能回退；包体 / 构建预算；`boundaries` 绿。
- **不做**：服务端 ingest（L3）；miniapp / mobile 适配（L4）；RUM。

### L3 · 服务端采集、存储与查询（**计划**，P0；量级 1–2 周）

- **目标**：`client-logs` ingest 端点 + DTO 校验 + 大小 / 频率限制 + 二次脱敏 + 保留 / 清理；与现有 winston、
  `requestId` / Auth 日志关联；最小查询 / 排障入口（先文件 / CLI / 现有日志页，后 UI）。
- **范围**：server module / controller / DTO；限流（复用 device / IP / 会话键）；存储（winston / 文件，按量再评估表）；
  retention / 清理；`requestId` 生成 / 回传 / 透传；最小指标（错误率、4012x、上报量）；集成测试。
- **依赖**：L2 schema 稳定；auth 侧 `requestId`；如涉及 DB 迁移另批（本次不碰 DB）。
- **验收**：匿名 / 登录 / 超限 / 超大 / 坏 schema / 敏感字段用例；保留与删除验证；能按 `requestId` 串起前后端；
  token 不落库；对业务延迟无可测影响；真实 server 集成测试。
- **不做**：全量 tracing / 产品分析平台。

### L4 · 四端补齐（**计划**，P1）

- **Miniapp**：`wx.onError` / `onUnhandledRejection` / 关键认证事件；独立 `wx.request` 通道；wx storage 缓冲；
  `wx.getRealtimeLogManager` 作为补充 sink；**包体预算**与 DevTools / runtime 验证；真机兼容性按既有门禁。
- **Mobile**：全局错误 / 关键事件 / fetch 通道 / 本地缓冲（安全存储只放最小元信息）；原生崩溃 / 日志桥（登记）；真机验收。
- **Desktop main**：结构化文件日志 + 轮转 + 主进程异常；与 renderer `requestId` / 版本关联；验收脚本产物可追溯。
- **验收**：各端单测 / 构建 / 现有门禁；miniapp 主包体积不超预算；DevTools / 真机证据；四端字段一致；跨端脱敏用例通过。

### L5 · 运营闭环（**计划**，P1/P2）

- 看板（错误率、crash-free、登录失败、4012x、版本回归）、告警、采样 / 保留期 / 成本调优、隐私复核（含 PIPL 影响评估）、
  Sentry 与自建事件对齐、sourcemap CI、用户反馈附带脱敏日志包（可选）。
- **验收**：值班可查、告警可行动、无敏感字段；季度隐私 / 保留复核。

### L6 · 扩展（**登记**，触发再做）

- RUM / Web Vitals 完整版、Session Replay 扩大、OpenTelemetry 格式桥接、移动端原生崩溃（Crashlytics / Sentry Native 等）、
  行为风控信号（隐私评审后）；请求签名 SDK 已作为独立试点落地（`@walnut/sign-sdk`，不属日志线）。
- **触发条件**：有明确排障 / 运营需求、隐私法务通过、成本可接受。

## 6. ROI 排序

| 排名 | 项                                      | 收益                                         | 成本 | 风险 | 结论                      |
| ---- | --------------------------------------- | -------------------------------------------- | ---- | ---- | ------------------------- |
| 1    | L1 Sentry 隐私收紧 + 凭证日志门禁       | 高（现有遥测已在生产启用，v11 默认采集面大） | 低   | 低   | **先做，小 PR**           |
| 2    | L2 日志核心 + Web 采集                  | 高（Web 无统一日志；Desktop renderer 共用）  | 中   | 中   | P0                        |
| 3    | L3 服务端 ingest + 关联 / 保留          | 高（闭环才能排障 / 审计）                    | 中高 | 中   | P0，与 L2 连续            |
| 4    | L4 miniapp / mobile / desktop main 适配 | 高（缺口语义最大）                           | 中高 | 中   | P1，先全局错误 + 关键事件 |
| 5    | L5 运营闭环                             | 中高                                         | 中   | 低   | P1/P2，有数据后再投       |
| 6    | L6 RUM / Replay / 原生崩溃 / 风控信号   | 中                                           | 高   | 中高 | 登记                      |
| —    | 风控模块 SDK（签名 SDK 已试点落地）     | 低                                           | 高   | 高   | **风控不做**；签名见 §3.3 |

## 7. 暂缓与触发条件

| 项                                  | 处置                                             | 触发条件 / 说明                                                                                                        |
| ----------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 全量实时日志 / 全量行为埋点         | **暂缓**                                         | 先本地缓冲 + 采样 + 白名单；Logan 式「本地上报」更适合四端；全量成本高且噪声大                                         |
| Session Replay 扩大 / 全量 DOM 录制 | **暂缓**                                         | 先完成 L1 隐私审计（现有 Sentry Replay 的 mask / 采样）；无明确排障需求不做                                            |
| 产品分析 / 埋点平台                 | **不做**                                         | 不是日志 SDK 的目标；转化 / 实验另立项                                                                                 |
| 移动端原生崩溃 / 日志桥             | **登记**                                         | 有真机排障需求、Capacitor 原生插件评审通过；先做 WebView 侧全局错误                                                    |
| 用户反馈附带本地日志包              | **登记**                                         | 有用户反馈渠道与隐私同意 / 删除流程后；参考 Logan 触发式                                                               |
| OpenTelemetry 格式桥接              | **登记**                                         | 后端 tracing 体系明确采用 OTel，或需要对接云观测；MVP 不预埋复杂抽象                                                   |
| 独立日志平台 / 看板采购             | **暂缓**                                         | 先自建薄 ingest + 现有 Sentry；数据量或运营需求证明不足时再评估                                                        |
| 请求签名 SDK / 风控模块 SDK         | 签名 SDK 已试点落地；风控 SDK **登记（不立项）** | 签名只收口 canonical 组装 / ES256 签名 / PoP / 协议头（`@walnut/sign-sdk`）；风控见 [client-sdk](./client-sdk.md) §3.3 |
| 浏览器扩展 / dev-only 本地落盘工具  | **不做（产品遥测）/ 可作开发诊断**               | 仅 dev、显式开关、脱敏、短期；不作为生产遥测依据                                                                       |

## 8. 未决决策（需 lead / 所有者拍板）

1. **Sentry 隐私收紧是否立即做**（L1）：建议是，P0 小 PR；先只读审计现有环境配置，不改变业务行为。
2. **日志 SDK 建包与顺序**：建议候选包名 `logging`（platform-any 纯核心）+ 先 Web 适配 + 服务端薄 ingest；
   miniapp 先接平台实时日志兜底；mobile 后置；与认证 A1 并行但独立 owner。
3. **自建 ingest vs 第三方 / OTel**：建议 MVP 自建薄 ingest + 现有 Sentry 做异常 / 性能 / 可选 replay，transport 可替换；
   不先买整套平台。
4. **采集边界与保留期**：是否允许假名 `userHash` / `sessionHash` / `deviceHash`、是否收匿名登录前事件、保留期与删除、
   隐私声明 / 同意 / 法务确认。默认最小化，不采 PII。
5. **Sentry Replay / Tracing 的保留与采样**：现有 `tracesSampleRate: 1.0`、Replay 10% / 错误 100%；需 owner 复核成本与合规；
   不能证明安全则关闭或大幅采样。
6. **服务端存储 / 查询与 owner**：日志放 winston 文件还是表 / 对象存储；谁看、谁清理、保留多久；与现有 `/app/logger` 的关系。
7. **`requestId` 的生成 / 透传 / 回传**：由网关、前端还是后端生成；响应头 / 日志字段如何与 Sentry 关联；与 auth 侧协同。
8. **ADR 0051**：已以 [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（`Proposed`）与认证共用一篇登记；
   覆盖 SDK 分层、日志核心 / 采集 / 上传、隐私基线、不做什么；L1 起未开工。
9. **签名 / 风控 SDK 是否不立项**：请求签名 SDK 已于 2026-12-19 以 `@walnut/sign-sdk` 试点落地（只收口签名原语；
   ADR 0051 仍 `Proposed`，是否升格待评审）；风控 SDK 仍建议不立项；日志 SDK 独立，不依赖签名 SDK
   （与 [Auth 路线图](./auth.md) 同步）。

## 9. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **客户端 SDK 总路线**：[四端客户端 JSSDK 路线图](./client-sdk.md)（认证编排 / 签名与风控边界）。
- **Auth**：[权限与认证（Auth）路线图](./auth.md)（认证事件、4012x、刷新失败率是日志首批用例）。
- **各端**：[浏览器端](./admin-web.md) ｜ [桌面端](./desktop.md) ｜ [移动端](./mobile-app.md) ｜ [小程序](./miniapp.md)。
- **验收 / 排障**：[三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md)（浏览器 console / 验收日志采集的现有做法与脱敏要求）。
- **安全 / 合规**：[认证与权限复审](../reports/review/backend/auth-audit-2026-12-11.md)、`backend/permissions/audit-metrics.md`（服务端可观测口径）。
- **ADR**：[ADR 0001](../adr/0001-package-naming.md) ｜ [ADR 0035](../adr/0035-platform-any-purity-admission.md) ｜
  [ADR 0037](../adr/0037-component-sinking-criteria.md) ｜ [ADR 0041](../adr/0041-http-uplift-to-platform-any.md) ｜
  [ADR 0051 客户端 SDK 下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md)。
- **证据留痕**：2026-12-18 夜间 task-7 行业调研（gitignored，不入库）；Round2 的 F4 logcat 修复与 CORS / mobile
  step-up 见同目录 `reports/mobile-defects-round2.md`、`cors-sign-headers-round2.md`、`sign-sdk-round2.md`。

## 10. 外部来源（抓取日 2026-12-18；页面日期以原文为准）

- Sentry：[Options for Browser JavaScript](https://docs.sentry.io/platforms/javascript/configuration/options/)（Last updated 2026-12-14）、
  [Scrubbing Sensitive Data](https://docs.sentry.io/platforms/javascript/data-management/sensitive-data/)（2026-11-10）、
  [Data Management](https://docs.sentry.io/platforms/javascript/data-management/)（2025-11-19）、
  [Offline Caching](https://docs.sentry.io/platforms/javascript/guides/tanstackstart-react/best-practices/offline-caching/)（2026-10-01）、
  [Session Replay Privacy](https://docs.sentry.io/platforms/javascript/session-replay/privacy/)、
  [v10→v11 迁移](https://docs.sentry.io/platforms/javascript/guides/wasm/migration/v10-to-v11/interactive/)。
- Datadog：[Browser Log Collection](https://docs.datadoghq.com/logs/log_collection/javascript/)、
  [RUM Advanced Configuration](https://docs.datadoghq.com/real_user_monitoring/setup/enable_rum/advanced_configuration/)、
  [RumInitConfiguration](https://datadoghq.dev/browser-sdk/interfaces/_datadog_browser-rum.RumInitConfiguration.html)。
- 阿里云 ARMS：[npm 接入浏览器监控](https://www.alibabacloud.com/help/en/arms/browser-monitoring/getting-started/implement-browser-monitoring-by-using-npm)（2026-03-11）、
  [其他类别小程序监控](https://www.alibabacloud.com/help/zh/arms/browser-monitoring/getting-started/monitor-other-mini-programs)（2026-04-25）。
- 腾讯云 RUM：[实例方法](https://cloud.tencent.com/document/product/248/87190)（2025-09-19）、[RN 实例方法](https://cloud.tencent.cn/document/product/248/138871)（2026-09-28）。
- 火山引擎 APMPlus：[自定义监控](https://docs.volcengine.com/docs/apmplus/custom-monitor?lang=zh)、
  [使用 SDK 调用 API](https://docs.volcengine.com/docs/apmplus/use-the-sdk-to-call-an-api?lang=zh)（2026-10-30）。
- 美团 Logan：[Logan Web](https://tech.meituan.com/2020/01/09/logan.html)（2020-01-09）、[Logan 开源](https://tech.meituan.com/2018/10/11/logan-open-source.html)（2018-10-11）。
- 微信：[实时日志指南](https://developers.weixin.qq.com/miniprogram/dev/framework/realtimelog/)（Last edited 2026-07-28）、
  [wx.getRealtimeLogManager](https://developers.weixin.qq.com/miniprogram/dev/api/base/debug/wx.getRealtimeLogManager.html)、
  [RealtimeLogManager](https://developers.weixin.qq.com/miniprogram/dev/api/base/debug/RealtimeLogManager.html)。
- OWASP：[Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)、
  [Bot Management and Anti-Automation Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Bot_Management_and_Anti-Automation_Cheat_Sheet.html)。
- AWS：[Create a signed AWS API request（SigV4）](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html)；
  阿里云：[Signature mechanism（ACS3-HMAC-SHA256）](https://www.alibabacloud.com/help/en/functioncompute/signature-mechanism)；
  GeeTest：[v4 客户端接入](https://docs.geetest.com/gt4/deploy/client/web)；
  Cloudflare：[Turnstile Login pages](https://developers.cloudflare.com/turnstile/tutorials/login-pages/)。
- 法规：全国人大 / 国家网信办：[网络安全法](https://www.cac.gov.cn/2016-11/07/c_1119867116_2.htm)（2016-11-07，第二十一条网络日志 ≥ 6 个月）、
  [个人信息保护法](https://flk.npc.gov.cn/detail?title=%E4%B8%AD%E5%8D%8E%E4%BA%BA%E6%B0%91%E5%85%B1%E5%92%8C%E5%9B%BD%E4%B8%AA%E4%BA%BA%E4%BF%A1%E6%81%AF%E4%BF%9D%E6%8A%A4%E6%B3%95&id=ff8081817b6472a3017b656cc2040044)（2021-08-20 公布 / 2021-11-01 施行）。

> 完整来源清单、页面日期、抓取说明与逐条证据（含本仓文件 / 行号）见夜间留痕调研文档（gitignored）。
