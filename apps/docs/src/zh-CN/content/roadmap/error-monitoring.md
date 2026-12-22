---
docType: roadmap
owner: lead
---

# 轻量错误监控路线图（自建，不采用 Sentry）

> **定位**：四端（Web / Desktop renderer / Miniapp / Mobile WebView）的**自建轻量错误监控**：只做「捕获 → 归一 → 脱敏 → 采样 → 上报 → 聚合 → 告警 → 保留」的最短闭环。服务端复用现有 NestJS（api / worker）+ PostgreSQL + Redis，不新增独立监控栈、不接第三方错误平台。
>
> **状态**：**方向已定，未开工**（E0 起均为「计划」）。仓库当前不包含第三方错误监控 SDK、Vite 上传插件、DSN / authToken 配置或运行时初始化；错误只留在 console / 验收日志。
>
> **与日志 SDK 的分工**：本页只负责**异常事件**；统一日志、认证 / 网络 / 生命周期事件与 RUM 在 [日志与可观测 SDK 路线图](./logging-sdk.md)。两线共用事件 schema、脱敏、fingerprint、transport 与 ingest 管道，不建两套。决策背景见 [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)。

## 1. 为什么不用 Sentry

云端 SaaS 与自部署两条路都不走，理由集中在资源、数据边界与长期成本：

- **云端**：错误上下文（堆栈、路由、requestId、UA 等）会离开自有机房；DSN 是客户端可见的写入凭据，仍需自证「不泄漏、可撤回、可删除」；按量 / 席位计费与长期绑定在演示 / 小团队场景下不划算。
- **自部署**：Sentry 不是单个容器，而是整套服务（web / worker / relay / Snuba / ClickHouse / PostgreSQL / Redis / 消息队列等）。官方自托管对 CPU、内存与磁盘的要求远超本仓 2C4G 演示机；这台机器还要承载 nginx、api、worker、PostgreSQL、Redis，再叠一套数 GB 级栈会直接挤占业务余量，升级、备份、磁盘清理也都是长期运维负担。

因此本路线选择**自建最薄的一层**：复用现有进程与数据层，接受与 Sentry 的能力差距（没有 Replay、Tracing、完整 Issue 工作流），优先解决「有错误可查、可聚合、可告警、默认不泄漏」。若未来机器扩容、出现专职运维，或需要 RUM / Replay / 完整 Tracing，再通过 transport / OTel / 外部平台评估；不在 MVP 预埋复杂抽象。

## 2. 目标与非目标

**目标**

- **G1 默认安全**：白名单字段、客户端与服务端双层脱敏；不采凭据 / PII；payload 有硬大小上限；可 kill switch。
- **G2 可定位**：带 `release` / `environment` / `clientType` / 路由模板 / `requestId`（有则带）的异常；同类错误聚合为 issue，能看到首次 / 最近出现、次数与影响版本。
- **G3 轻量**：不新增常驻进程 / 容器 / 中间件；复用 api、worker、PostgreSQL、Redis；2C4G 上增量预算可控（§11）。
- **G4 可运营**：采样、去重、告警 webhook、保留清理与最小查询入口。
- **G5 可演进**：事件 schema、脱敏、fingerprint、transport 与 logging SDK 同源；不把自建实现锁死成第二个孤岛。

**非目标（明确不做）**

- Sentry 等价替代：Session Replay / DOM 录制、Tracing / 性能监控 / RUM / Web Vitals、全量行为日志、产品分析。
- 原生崩溃符号化（Android / iOS / NDK）与完整 issue 工作流（分派、评论、GitHub issue 同步）；这些归后续登记项。
- 独立监控后台 / 看板、公开状态页、SLA 承诺；MVP 只提供最小查询 / 排障入口。
- 服务端自身 5xx 的统一错误平台：服务端继续走 winston 与既有日志 / 指标；后续可按同一 issue 模型接入，但不在本路线承诺。

## 3. 与 Sentry 的能力对照

| 能力           | Sentry（云 / 自部署）                           | 本方案（规划）                                                                |
| -------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| 异常捕获       | SDK 自动接 window / Promise / 框架 errorHandler | 四端显式接全局错误与路由错误；只报异常与少量白名单 attrs                      |
| 上下文         | 面包屑、设备 / 用户信息、请求上下文             | 最小上下文：release / env / clientType / 路由模板 / requestId；不做自动面包屑 |
| Tracing/RUM    | transactions / spans / Web Vitals               | 不做；归 logging SDK 的 L5/L6 登记                                            |
| Session Replay | DOM 录制 + 隐私 mask                            | 不做；不做 DOM 录制                                                           |
| Sourcemap      | 上传平台或私有 artifact                         | 公开 dist 不产 sourcemap；私有 sourcemap 按 release 保存，有界按需还原        |
| 分组           | 平台 fingerprint + issue 工作流                 | 自建 fingerprint + PostgreSQL issue（open / resolved / ignored）              |
| 采样           | 平台 / SDK 采样 + 配额                          | 客户端首现必报 + 重复采样；服务端限流 / 短去重 / 配额                         |
| 告警           | 平台规则与集成                                  | worker 周期评估 → webhook；Redis 冷却、限流                                   |
| 数据归属       | 第三方云或自有机房全套                          | 自有机房、现有 PostgreSQL / Redis                                             |
| 运维成本       | 自部署需多服务与专职维护                        | 复用现有栈；增量预算见 §11                                                    |
| 查询 / UI      | 完整 Issue 平台                                 | 最小查询 / 排障入口；页面按需后置                                             |

## 4. 采集面与端差异

所有端共用一条「最小事件」契约（候选字段）：`schemaVersion`、`eventId`、`occurredAt`、`level`、`source`、`errorName`、`message`、`stack`、`release`、`environment`、`clientType`、`realm?`、`route`、`requestId?`、`attrs`（白名单扁平字段）。具体 schema、长度上限与 DTO 在 E0 冻结。

| 端               | 捕获点                                                                                                                   | 传输 / 队列                                                                       | 说明 / 差异                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Web（admin-web） | `window` error（有 error 对象时）、`unhandledrejection`、Vue `app.config.errorHandler`、`router.onError`、bootstrap 失败 | `fetch keepalive` / `sendBeacon`；内存队列 + 页隐藏 flush；IndexedDB 有界队列后置 | `main.ts` / `bootstrap.ts` 已收口到 `reportRuntimeFatal`（只 `console.error`）；E1 在该出口后接 reporter；沿用取消请求 / 认证流信号过滤 |
| Desktop renderer | 同 Web（加载同一份 admin 构建）                                                                                          | 同 Web                                                                            | 不复制第二套 SDK；主进程 `uncaughtException` / `unhandledRejection` 作为 E3 可选项                                                      |
| Miniapp          | `wx.onError` / `wx.onUnhandledRejection` / `wx.onLazyLoadError`                                                          | `wx.request` 独立通道（绕开业务拦截器，避免刷新循环）；wx storage 有界队列        | 包体小；无 DOM；只带最小 attrs；DevTools / 真机验收                                                                                     |
| Mobile WebView   | WebView 内 `window` error / `unhandledrejection` / Vue errorHandler                                                      | `fetch` keepalive；本地有界队列                                                   | 原生崩溃（Java / Kotlin）不在 MVP；沿用 `loggingBehavior:'none'` 的 logcat 边界；真机证据后补                                           |
| Desktop main     | `process.on('uncaughtException')` / `unhandledRejection`                                                                 | 经 IPC 交 renderer 或主进程直连 ingest（E3 二选一）                               | 无 DOM；Node 格式堆栈；默认只记录 + 有界发送                                                                                            |
| Server（Web）    | 不在客户端错误监控的 MVP 范围                                                                                            | —                                                                                 | 服务端异常继续走 winston / 现有日志；后续可评估按同一 issue 模型接入 5xx                                                                |

采集排除：业务已处理 / 预期的认证流信号（`main.ts` 的 `AUTH_FLOW_SIGNAL_KINDS`）、请求取消、表单校验、404 等非异常；不接管 `console.*` 全量输出；开发态可 opt-in 调试输出。

## 5. 上报链路与协议

```text
客户端：捕获 → 归一 → 脱敏 → 采样 / 去重 → 有界队列 → 批量 POST
服务端：DTO 校验 → 大小 / 频控 → 二次脱敏 → eventId 幂等 → fingerprint → PG 写入
运营：  worker 周期评估 → 告警 webhook（Redis 冷却）；worker 低峰清理过期数据
```

- **候选端点**：`POST /{APP_API_PREFIX}/v{APP_API_VERSION}/client-errors`（与现有 API 同源同前缀；最终路径、错误码在 E0 与 contract / OpenAPI 一起冻结）。请求体为单事件或小批量；响应 202 且不回敏感细节；按 `eventId` 幂等。
- **鉴权边界（未决 → 建议）**：错误可能发生在登录前、登录中或签名链路本身，因此建议 **Public + SignFree** 的独立通道（不要求 JWT / CAP / v3 签名），靠同源 Origin / Referer 校验、IP + sessionHash 限流、body / 条数上限与服务端脱敏兜底。上线前必须把该端点纳入 auth admission 的 Public 清单并过 guard 矩阵测试；若安全评审不同意 Public，则降级为「登录后 + 签名」通道，并接受登录前错误盲区。
- **限制**：单事件 ≤ 16 KiB、单批 ≤ 20 条或 64 KiB、请求体 ≤ 128 KiB；每 IP / 每 sessionHash 每分钟限额 + 全局每分钟限额（初值 E0 定，配置化）。超限 429 + Retry-After，客户端最多重试 1–2 次后丢弃并本地计数。
- **客户端**：独立 transport，不经过业务请求拦截器；失败不 throw、不触发刷新 / 登出 / toast。`pagehide` 用 `fetch keepalive`，`sendBeacon` 仅兜底；离线队列有界（E1 先内存，E3 再持久化）。
- **幂等与时间**：`eventId`（客户端随机 UUID）唯一索引；以 `occurredAt` 为准但不信任未来时间，偏差过大按服务端时间落库。

## 6. 采样、去重与指纹

- **客户端采样**：同一会话内同一 `fingerprintHint` 首次出现 100% 上报；重复出现按比例采样（生产初值 10%，配置化，事件带 `sampleRate` 以便加权）；每会话有硬上限（初值 20 条 / 5 分钟），超限只本地计数。错误优先于 warn；不做随机丢弃「首次出现」。
- **服务端限流 / 去重**：Redis 短窗口聚合相同 `(fingerprint, sessionHash)` 的重复事件（初值 10 秒），仍累计 issue 计数但不放大写入；`eventId` 唯一索引保证重试幂等；全局小时配额超限后按指纹限流并丢弃最新事件，同时记录丢弃指标。
- **fingerprint 算法（候选）**：`errorName` + 归一化 `message`（剥离 UUID / 数字 / hex / base64url / 构建 hash / query）+ top N 归一化栈帧（源文件路径 + 函数名；剥离行号 / 列号 / chunk hash）+ 路由模板；无栈时退回 `source + route + errorName`。结果取 sha256 截断。
- **issue 维度**：issue 全局唯一（不按 release 拆）；`release` / `environment` / `clientType` 存在事件上，按版本统计可查；「新版本首次出现 / 回归」由查询与告警规则判断。issue 状态：`open` / `resolved` / `ignored`；resolve 后新事件重新 `open` 并触发 regression 告警（可配）；MVP 不自动关闭。
- **防失控**：任何队列 / 重试 / 计数都有上限；服务端写入失败只返回 5xx / 429，不阻塞业务；客户端 SDK 任何路径都不 throw。

## 7. 脱敏与隐私基线

1. **白名单 schema**：只接收契约字段，未知字段直接丢弃；`attrs` 只收扁平标量 + 长度 / 键数上限；对象 / 数组默认丢弃。
2. **禁止采集**：密码 / 口令 / OTP / 备用码、access / refresh token、sessionKey / exportKey / signKey、CAP token、ticket / verifier、Authorization 与所有请求头 / cookie、请求与响应 body、query string、hash、DOM / 表单值 / 剪贴板、原始 IP、raw deviceId、邮箱 / 手机号 / userName。
3. **文本清洗**：`message` / `stack` / 路由 / `attrs` 都过 redactor：Bearer / JWT、cookie 头、长 hex / base64url、邮箱 / 手机号、URL query、敏感 key 样式统一替换为 `<redacted>`；分层限长（如 message ≤ 1 KiB、stack ≤ 8 KiB、attrs ≤ 2 KiB、单事件 ≤ 16 KiB）。
4. **身份只放假名**：`sessionHash` / `userHash` / `deviceHash` 由服务端秘密的 HMAC 派生（可轮换）；不存原始 `deviceId`；限流用的 IP 只在 Redis 短 TTL 出现，不落 PG、不进告警。
5. **双层脱敏**：客户端写队列前脱敏一次；服务端入库前再脱敏一次（不信任客户端）；告警 / 日志 / 导出再按同一规则过滤一次。
6. **路由与请求上下文**：只存路由模板（path），剥 query / hash；`requestId` 仅作关联，不存储完整 URL；不自动采集面包屑 / 用户信息 / 设备指纹。
7. **访问边界**：读取错误数据的 API 仅管理员角色；私有 sourcemap 与错误数据不公开；导出 / 查询走鉴权与审计；保留期与删除见 §9。
8. **同意与开关**：客户端提供总开关（本地缓存，默认按环境开启）；服务端 kill switch；上线前由 owner / 法务确认采集告知、字段与保留期；匿名登录前事件单独评估。
9. **测试要求**：敏感语料（token / cookie / 密码 / OTP / 身份证 / 邮箱 / 手机号 / query / body / deviceId）做正向 + 负向用例，确认 payload、PG、告警 body、日志 0 命中；规则复用 `apps/e2e/lib/redact.ts` 的种子与现有服务端脱敏门禁，不另起一套。

## 8. Sourcemap 与堆栈还原

- **公开产物零 `.map`**：`apps/admin/vite.config.ts` 保持 `sourcemap: false`；`check-bundle-budget` 的 sourcemap 规则继续把残留判红。sourcemap 不属于公开静态文件，也不进前端镜像。
- **私有 sourcemap 产物**：release / CI 额外生成 hidden sourcemap 到私有目录（不写 `sourceMappingURL`），按 `release`（app 版本 + git SHA + build id）归档；由受信 CI 经内部鉴权通道或部署脚本上传，不来自客户端。
- **存储与访问**：私有对象存储（可复用现有 OSS 能力）或本机私有卷；nginx / 静态服务不可访问；仅 owner / 排障角色可读；保留 30 天或最近 N 个 release（预算见 §11），过期删除，访问可审计。
- **还原时机**：不在 ingest 同步做符号化。worker 异步或在查询 / 告警时按需还原，带并发 1、单事件超时与 LRU 缓存；失败 / 无 map 时保留原始帧并标注「未还原」。符号化后的帧可选落库，原始栈始终保留。
- **依赖与成本**：如引入 sourcemap 解析库，需在 E0/E4 评估包体、license 与内存；只进服务端 / worker，不进客户端。Miniapp / Mobile 同样按 `release` 映射；平台无法导出 map 时保留原始栈（在 E0 记录边界）。

## 9. 服务端 ingest、存储与保留

| 数据                        | 主存                                     | 内容 / 索引                                                                                     | 保留与预算                                                                         |
| --------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Issue                       | PostgreSQL（候选 `error_issue`）         | fingerprint 唯一；first / last seen、count、state、affected releases                            | 180 天；行数很小                                                                   |
| Event                       | PostgreSQL（候选 `error_event`）         | `eventId` 唯一；issue / 时间 / release / environment / clientType / route / requestId；脱敏摘要 | **14 天**或 ≤ 300 MiB，先到先删最旧；按 `(issue, time)` / `(release, time)` 建索引 |
| Daily rollup                | PostgreSQL（候选 `error_issue_daily`）   | issue + day + count + release 维度                                                              | 180 天；趋势与告警基线                                                             |
| Raw payload archive（可选） | 对象存储（复用现有 OSS）或本机压缩 JSONL | 完整脱敏 payload；仅用于复现                                                                    | 默认关闭 / 仅采样；14–30 天；≤ 500 MiB；不进主库、不公开                           |
| 限流 / 短去重 / 冷却        | Redis                                    | 计数器与 TTL 键；不含 PII                                                                       | 秒级–1 小时；增量 ≤ 16 MiB                                                         |
| Sourcemap                   | 私有对象存储或本机私有卷                 | release 对应 map                                                                                | 30 天或最近 N 个 release；≤ 250 MiB                                                |
| 告警 / 审计                 | PostgreSQL 小表或现有 winston            | 规则、时间、目标、结果                                                                          | 90 天                                                                              |

- **为什么 PG 是主存**：issue 状态、计数与按 release / route 查询需要结构化约束；复用现有 PostgreSQL，不新增存储引擎。Redis 只做可丢的限流 / 短去重 / 冷却，不能作为唯一真源。
- **原始事件不长期留 PG**：14 天后先删 event，保留 issue 与 daily rollup；行数 / 字节超预算时优先删最旧 event，再关闭 raw archive。
- **清理**：复用 worker cron 在低峰批量删（每次 ≤ 5k 行、走时间索引），不阻塞业务；关注 PG autovacuum；清理失败重试并告警。磁盘水位 > 80% 时停止接收新事件（429）并保留告警。
- **查询 / 排障**：E2 先提供 admin-only 列表 / 详情 API（按 issue / release / 时间 / route 过滤）或 CLI；轻量页面在 E3 之后按需；不做公开看板。
- **数据完整性**：event 写入是 fire-and-forget 语义之外的可重试但有界路径；eventId 冲突视为成功；issue 计数允许近似（去重 / 采样导致），告警阈值按近似口径设计。

## 10. 告警与 webhook

- **评估**：复用现有 worker 周期任务（不新增进程），按固定窗口查询 PG / Redis 聚合；评估失败只计数 + 日志，不阻塞 ingest。
- **规则（初版）**：新 issue 首次出现；5 分钟计数超阈值或相对 7 日基线突增（spike）；新 release 出现新 issue 或错误率明显上升（release regression）；ingest 丢弃率 / 存储水位 / 清理失败等监控自身健康项。
- **冷却与去重**：按 `(issue, rule)` 冷却（初值 30 分钟，Redis TTL + 告警记录）；同一 issue 的多次事件聚合为一条摘要，不逐条发送。
- **投递**：通用 JSON webhook（URL 与可选 token 只存在服务端 env，客户端不可见）；可加飞书 / 企微机器人适配器，但走同一 port。单次超时短、最多重试 3 次退避；失败只记录并计数，不丢事件、不影响告警评估。
- **内容边界**：只发现 issue 摘要（id / title / fingerprint / 计数窗口 / release / environment / clientType / route / 首末时间 / 内部链接），**不带原始栈、用户标识或 attrs 原文**；需要详情走受控后台。
- **与现有监控的关系**：`deploy/monitoring/alerts.yml` 的 Prometheus 规则继续负责基础设施与 auth 指标；错误监控不替换它。E3/E4 可把 ingest 计数导出到 `/internal/metrics` 供既有 Prometheus 抓取（可选）。
- **值守**：目标 webhook、阈值、静默 / 关闭开关、升级责任人在 E4 上线前定；无明确接收人不上线。

## 11. 2C4G 资源预算

**硬约束：不新增常驻进程 / 容器，不新增中间件**（不引入 ClickHouse、Kafka、Elasticsearch、独立监控服务）；只复用现有 api、worker、PostgreSQL、Redis 与磁盘。以下是**验收上限**（不是实测承诺），E4 在 2C4G 同规格环境压测后回填实测值。

| 项                   | 预算上限                                       | 说明 / 降级                                                                |
| -------------------- | ---------------------------------------------- | -------------------------------------------------------------------------- |
| 新增进程 / 容器      | 0                                              | ingest 在 api；清理 / 告警 / 符号化在 worker                               |
| backend RSS 增量     | 稳态 ≤ 64 MiB；峰值 ≤ 96 MiB                   | 不缓存事件体；索引 / 连接沿用现有池                                        |
| worker 峰值          | ≤ 128 MiB                                      | 清理批量 ≤ 5k 行；符号化并发 1、单事件超时                                 |
| CPU 增量             | 平均 ≤ 2%（2 核口径）；ingest 单批 p95 ≤ 20 ms | 不含网络；清理 / 符号化在低峰                                              |
| 磁盘增量             | ≤ 1 GiB                                        | event ≤ 300 MiB；sourcemap ≤ 250 MiB；raw archive ≤ 500 MiB；水位 80% 停收 |
| Redis 增量           | ≤ 16 MiB                                       | 只放短 TTL 计数 / 冷却键                                                   |
| 事件量（初值，可配） | 5,000 条 / 天；500 条 / 分钟                   | 仅演示量级，不是 SLA；超限采样 / 429 / 丢最新                              |
| 单客户端队列         | ≤ 50 条且 ≤ 1 MiB；30 分钟 TTL                 | 超限丢最旧；离线恢复后补发有上限                                           |

**降级顺序**（不扩机、不丢告警）：停 raw archive → 提高重复采样 / 降低客户端队列与批大小 → 服务端 429 并按指纹限流 → 停非关键 attrs。任何阶段都不允许无界队列、无界重试或无上限的 sourcemap 符号化。

## 12. 分期

### E0 · 契约与隐私冻结（计划）

- **目标**：冻结最小事件 schema、字段白名单 / 长度、fingerprint 算法、采样 / 限流默认值、ingest 路径与 Public / SignFree 边界、存储表与保留、sourcemap 方案、威胁模型。
- **产出**：E0 设计记录（PR 说明 + 本页更新）；纯函数（normalize / redact / fingerprint）与 golden 用例可先落 admin 内。
- **验收**：安全 / auth owner 评审通过；敏感语料与 fingerprint 用例齐；新增依赖（若有）有理由与 license 记录；不改变业务行为。
- **依赖**：ADR 0051 的更新记录；`apps/e2e/lib/redact.ts` 与服务端脱敏规则可复用。

### E1 · 客户端采集（Web / Desktop renderer，计划）

- **目标**：错误捕获闭环，默认不联网（先本地调试 sink），网络 transport 由开关控制。
- **范围**：在 `main.ts` 全局错误出口与 `reportRuntimeFatal` 后接 reporter；覆盖 `window` error、`unhandledrejection`、Vue `errorHandler`、`router.onError`；最小上下文（release / env / clientType / 路由模板 / requestId）；客户端脱敏、采样、去重、有界队列与 transport 接口。
- **验收**：四类捕获 + 取消 / 认证流不报的单测；敏感语料 0 命中；关闭开关时零请求、零持久化；bundle gzip 增量有记录（目标 ≤ 5 KiB，超出需评审）；现有 build / types / test 绿。

### E2 · 服务端 ingest、存储与最小查询（计划）

- **目标**：事件进得来、存得住、查得到，且默认关闭。
- **范围**：Nest module / controller / DTO；候选表迁移（issue / event / daily rollup）；限流、大小限制、双层脱敏、`eventId` 幂等；auth admission 的 Public 清单与 guard 矩阵；OpenAPI / api-types；admin-only 查询 API 或 CLI；kill switch。
- **验收**：单测 + 真服务集成（登录前 / 登录中 / 登录后、超限、坏 schema、重复、敏感语料）；迁移幂等 / 可回滚；默认关闭；不破坏现有 guard 矩阵、OpenAPI drift 与 ingress 业务；「监控自身失败不影响业务」有实测。

### E3 · 聚合、告警与多端接入（计划）

- **目标**：从「有事件」到「有 issue、有告警」。
- **范围**：fingerprint → issue → daily rollup；新 issue / spike / release regression 规则；worker 评估 + webhook + 冷却；miniapp / mobile 适配（桌面主进程可选）；第二端出现后把共享纯函数抽到候选 `logging` 包；最小只读查询页按需。
- **验收**：webhook 用 mock 与真实目标各验一次；冷却内不重复；三端事件字段与脱敏结果一致；miniapp 包体预算 / 移动端真机或模拟器证据；测试 / 构建 / 类型绿。

### E4 · Sourcemap、保留清理、压测与上线验收（计划）

- **目标**：可长期运行、可回滚、预算有实测。
- **范围**：私有 sourcemap 生成 / 存储 / 有界还原；worker 保留清理；磁盘水位与降级；压测与 2C4G 预算回填；runbook、告警接收人、kill switch 与回滚演练；stage → prod 灰度。
- **验收**：压测在 §11 预算内；清理 / 超限 / 删除可验证；sourcemap 不可从公网或静态路径访问；Web 真实错误 → PG issue → webhook 全链；关闭开关后客户端零上报、服务端不落库；运营交接完成。

### E5 · 扩展（登记，触发再做）

- 原生崩溃桥、Replay / 完整 Tracing、完整 issue 工作流、看板、5xx 接入；触发条件：真实排障需求 + 隐私评审 + 资源预算证明。不预先承诺。

## 13. 验收清单（端到端）

1. Web / Desktop renderer / Miniapp / Mobile WebView 各触发至少 1 个真实未捕获错误，能按 release / route 查到；miniapp / mobile 至少各 1 条真实端证据（不足则标「未检」）。
2. 同一错误短时间重复 100 次：issue 计数聚合、event 去重 / 采样符合规则；`eventId` 重试不产生重复行。
3. 新 issue / spike / release regression 各触发一次 webhook；冷却内不重复；webhook 失败不影响 ingest 与事件落库。
4. 敏感语料在客户端 payload、PG、告警 body、服务端日志中 0 命中；`attrs` 非白名单字段被丢弃。
5. 公开 dist 0 `.map`；私有 sourcemap 不能被 nginx / 静态路径访问；还原只对有权限角色可用。
6. 2C4G 压测下现有 API / 登录 / 业务无回归；超限走降级；kill switch 生效后客户端零请求、服务端不落库。
7. 超过保留期 / 预算的 event、raw archive、sourcemap 被清理；清理失败有告警与重试记录。
8. 门禁全绿：`types` / `lint` / `test` / `build` / `format` / docs；新增迁移、依赖、OpenAPI 与 auth admission 清单按仓库纪律过闸。

## 14. 与 logging-sdk 的关系

- **共用**：事件信封（`schemaVersion` / `app` / `release` / `environment` / `clientType` / `route` / `requestId` / 假名 hash）、脱敏规则、采样与 fingerprint 纯函数、批量 / 重试 / 队列 / transport、服务端限流 / 二次脱敏 / 保留策略。
- **分工**：错误监控只做异常与少量白名单上下文，带 stack / issue / 告警 / sourcemap；日志 SDK 覆盖 log / auth / network / performance / lifecycle 等更宽事件，含 debug / info 分级，长期目标是统一 logger。错误事件是 `kind: 'error'` 的第一个切片。
- **顺序**：错误监控 E0–E4 先行；日志 SDK 的 `logging` 核心 / Web 采集在其后复用 E0 schema 与客户端纯函数，不复制脱敏 / 采样实现。日志路线图的 L1 收敛为凭证日志门禁与脱敏基线，Sentry 隐私收紧不再成立。
- **不双写**：若日志 SDK 先落地 ingest，错误事件走同一端点（`kind=error`）；若错误监控先落地，其端点 / 表 / schema 按未来并入日志事件的形状设计。合并时只保留一份 ingest 与一套表。

## 15. 未决决策

1. **ingest 鉴权边界**：Public + SignFree（建议，覆盖登录前错误）vs 登录后 + 签名（更保守但盲区大）；需安全 / auth owner 拍板，并同步 admission 清单与 guard 测试。
2. **存储选型**：MVP 是否只做 PG（不启用 raw archive / 对象存储）；生产机可用磁盘与对象存储能力需 owner 确认；sourcemap 放对象存储还是本机私有卷。
3. **sourcemap 流水线**：hidden sourcemap 的生成 / 上传 / 归档位置；符号化在 worker 异步还是查询时；是否引入解析库。
4. **fingerprint 输入**：是否纳入路由模板 / release；栈归一化在有无 sourcemap 时的两套口径要防止 issue 分裂。
5. **采样与配额默认值**：重复采样比例、每会话上限、每 IP 限额、全局每日配额；是否需要服务端按环境动态调整（MVP 不做远程配置）。
6. **告警接收人与渠道**：webhook 目标、阈值、冷却、静默窗口与升级责任人；是否同时接 Prometheus 指标。
7. **纯函数归属**：先落 admin，第二端出现后进候选 `logging` 包还是另立错误监控 core；避免与日志 SDK 重复建包。
8. **保留期与合规**：event / raw / sourcemap / issue 的保留天数、匿名登录前事件、假名 HMAC 秘密轮换、用户删除请求；需 owner / 法务确认。
9. **查询入口**：先 API / CLI 还是直接做轻量 admin 页面；是否复用 `/app/logger` 或新建菜单。

## 16. 相关

- [路线图总览](./index.md) ｜ [日志与可观测 SDK 路线图](./logging-sdk.md) ｜ [四端客户端 JSSDK 路线图](./client-sdk.md)
- [ADR 0051 客户端 SDK 的下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（Sentry L1 的关闭与自建错误监控的接手）
- [真机与真实运行时验证](/content/testing/real-device) ｜ [验证证据地图与复现手册](/content/testing/verification-evidence)（验收与脱敏资产）
- 相关代码：[`apps/admin/src/main.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/admin/src/main.ts) ｜ [`apps/admin/src/App/src/runtime-error.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/admin/src/App/src/runtime-error.ts) ｜ [`apps/e2e/lib/redact.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/lib/redact.ts) ｜ [`deploy/monitoring/alerts.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/monitoring/alerts.yml)
