---
docType: reference
owner: backend
stability: iterating
stabilityReason: 后端配置随 env 治理演进，页内含轮次与日期注记，待收口后转稳定
---

# 环境配置

## 密文随仓库提交

环境文件用 **dotenvx** 加密（AES-256）后提交，明文从不进 git —— `env-encrypted/` 里的文件本身就是
模板，改配置时照着里面的注释加 key 即可。完整机制见
[环境变量加密管理](../monorepo/env-management.md)。

日常两条命令，都在**仓库根**执行：

- `pnpm setup-env` —— 解密 `env-encrypted/` → `env-local/`（新成员初始化，需要根目录的 `.env.keys`，
  私钥经 1Password 共享）
- `pnpm walnut encrypt-env` —— 改完密钥后把 `env-local/` 重新加密回 `env-encrypted/`

`apps/server/env-local/` 是 gitignored 的。所以「改了 env 却不生效」的第一嫌疑永远是这个顺序问题：
先 `setup-env`，并且**后端必须从 `apps/server/` 目录启动**（ConfigModule 用 `process.cwd()` 定位 env；
从仓库根起后端走 `pnpm dev` 或 `pnpm walnut dev:server` —— 它们由 turbo 在 `apps/server/` 下执行，cwd 正确）。

CI 里通过 GitHub Secret `ENV_KEYS`（内容就是 `.env.keys` 全文）自动解密；旧文档里的
`DOTENVX_KEYS_FILE` 已废弃。

## 加载哪几个文件

| 文件               | 用途              |
| ------------------ | ----------------- |
| `.env.development` | 开发配置          |
| `.env.production`  | 生产配置          |
| `.env.stage`       | 预发（stage）配置 |

## 部署后绝不能改的 4 个 key

下面这几个 key 只在首次部署时确定一次；改动之后，用旧 key 加密过的历史数据
（OPAQUE 凭据、MFA 密钥、refresh token、用户身份标识）**再也解不开** ——
不是「要迁移」，是直接不可读。

| key                      | 加密的是什么    |
| ------------------------ | --------------- |
| `AUTH_OPAQUE_SECRET`     | OPAQUE 协议密钥 |
| `MFA_ENCRYPTION_KEY`     | MFA 数据        |
| `RT_ENCRYPTION_KEY`      | refresh token   |
| `USER_ID_ENCRYPTION_KEY` | 用户身份标识    |

> 这张表里原本还有一个 `DEVICE_ID_ENCRYPTION_KEY`，2026-11-04 **已删除**：env 模板、dotenvx 密文、
> 启动必填校验、类型声明与命名空间注册同一批删干净。它只在 B5 之前当过「指纹 → device_id」的
> **单向 HMAC 盐**，从来没有加密过数据；设备 ID 改为服务端随机签发后它就是 0 个消费者，所以直接
> 退役，而不是留在清单里当部署契约。改造前后的来龙去脉见
> `apps/server/libs/system/src/device/device-id.ts` 的注释。

这几个 key 的名字也抄在常驻指引 `apps/server/AGENTS.md` 里 —— 它们属于「改之前必须想起来」的那一类，
不该只躺在参考文档里。

## 认证与会话（Auth R1）

准入开关与 key ring 的完整操作流程见 [认证运维 Runbook](./permissions/runbook.md)；这里只列键、默认值与生产口径。必填 / 可选部署键、内部过渡键与 retired 账本以 `apps/server/libs/config/src/env-registry.ts` 为单一元数据真源（见 [ADR 0046](../adr/0046-backend-env-config-governance.md) 与 [后端 env / config 治理专项计划](../plans/backend-env-config-governance-plan.md)）；运行期校验真源是 `apps/server/libs/config/src/modules/auth.config.ts` / `validation.ts`，迁移到 Policy Center 的配置键见 [app_setting ↔ Policy Center 配置迁移计划](../plans/auth-config-policy-center-migration-plan.md)。

| key                                                                                                                                    | 默认 / 取值                                                                                                                                                                              | 说明                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AUTH_ADMISSION_MODE`                                                                                                                  | 未设置 = `observe`（dev / test / stage）；`observe/entry/all/default-deny`                                                                                                               | **唯一**准入开关：路由准入 / default-deny；K6 后不再有旧开关。`NODE_ENV=production` 时只允许 `all` / `default-deny` —— 未设置、`observe` 或 `entry` 都会启动失败（fail-closed），除非临时设置 `AUTH_ALLOW_OBSERVE_IN_PROD=1`                                                   |
| `AUTH_ADMISSION_COVERAGE_MANIFEST`                                                                                                     | 未设置 = 不校验                                                                                                                                                                          | 生产 `all` / `default-deny` 必须指向 `pnpm walnut auth:manifest` 生成、且 `sourceDigest` 匹配当前代码的零缺失清单，否则启动失败（仓库内为 `apps/server/auth-admission-coverage.json`）                                                                                         |
| `AUTH_ADMISSION_MANIFEST_ALLOW_STALE`                                                                                                  | 未设置 = 不豁免                                                                                                                                                                          | **只**跳过「清单 `sourceDigest` == 当前代码」这一项（启动 warn）；必须同时设置未过期的 `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL`，否则启动失败；缺失计数 / 零值扫描面 / 非法形态仍拒绝启动                                                                                   |
| `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL`                                                                                            | 未设置 = 无到期日（启用 allow-stale 时启动失败）                                                                                                                                         | allow-stale 的到期日，严格 `YYYY-MM-DD`（真实日历日期，UTC 日终到期）；过期即启动失败，未启用时出现只 warn                                                                                                                                                                     |
| `AUTH_ALLOW_OBSERVE_IN_PROD`                                                                                                           | 未设置 = 不豁免；`1` / `true` 才生效（其他布尔值启动失败）                                                                                                                               | **仅**观察 / 回滚窗口内临时用：`NODE_ENV=production` 且 `AUTH_ADMISSION_MODE` 未设置、为 `observe` 或 `entry` 时，它是唯一启动豁免；dev / test / stage 不需要它，生产 `all` / `default-deny` 无需设置它                                                                        |
| `AUTH_RT_REUSE_GRACE_SECONDS`（已移除）                                                                                                | Policy Center `auth.session.runtime.reuseGraceSeconds`（0..300，默认 10 秒；代码常量 `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10` 兜底）                                                   | 旧 RT 重放宽限：窗口内按并发竞争 40102，窗口外 40124；公开 env 已删除，运行期由 preview 族策略控制（observe 仅预览 / 记录，enforce 才生效）。见 ADR 0046 / ADR 0045                                                                                                            |
| `AUTH_DEVICE_TRUST_DAYS`（已移除）                                                                                                     | Policy Center `auth.session.runtime.deviceTrustDays`（1..365，默认 30 天；代码常量 `AUTH_DEVICE_TRUST_DAYS_DEFAULT = 30` 兜底）                                                          | 设备信任期由 preview 族策略控制（observe 不生效 / enforce 生效）；公开 env 已删除                                                                                                                                                                                              |
| `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*`（已移除）                                                                              | 策略行 > contract / Policy Center 默认；admin 7 天 / app 30 天从 `REALM_POLICY` 派生                                                                                                     | `AUTH_CLIENT_MAX_SESSIONS` / `ON_NEW_LOGIN` / `REPLACE_SCOPE` / `REQUIRE_*` / `ALLOW_CONCURRENT` / `SHARE_TOKEN` 与 `AUTH_DEFAULT_ABSOLUTE_TTL_{ADMIN,APP}` 的 env 兜底层已删除；`client-policy.env.ts` 已移除，只保留策略行与静态默认；`auth.client-policy` 族为 enforce-only |
| `AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN`（已移除）                                                | Policy Center `auth.cleanup.retention`（RT 默认 7 天 / 日志 180 天 / dry-run 默认 false）                                                                                                | 清理任务（refresh purge / legacy 报告 / 孤儿会话 / `sys_log_auth` purge / client policy audit）统一读策略，失败回落代码默认（fail-closed）；旧 env 已进 retired 账本并按未知 env 忽略                                                                                          |
| `AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS` / `AUTH_SOCKET_RECONCILE_INTERVAL_MS`（已移除）                                                    | Policy Center `auth.event-bus.tunables`（publish 超时 1..60000ms 默认 500；reconcile 周期 5000..3600000ms 默认 60000）                                                                   | 事件总线 / socket reconcile 运行期调参统一读策略（observe 仅预览）；旧 env 已 retired                                                                                                                                                                                          |
| `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE`（已移除）                                                               | 派生值：通道 `${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`（默认 `WALNUT_CACHE_AUTH_EVENTS_V1`）；实例标识 `HOSTNAME` / `os.hostname()` / `randomUUID()`；角色按进程入口 `api` / `worker` / `cli` | 不再保留独立 env；启动摘要 `[AuthConfig]` 打印计算后的 `instanceId` / `instanceRole` / `eventBusChannel`（不含密钥）；`AUTH_EVENT_BUS_ENABLED` 保留为唯一应急回滚 env（`false` 退化为进程内事件）                                                                              |
| `auth.cleanup.retention` / `auth.observation.thresholds` / `auth.risk.thresholds` / `auth.session.runtime` / `auth.event-bus.tunables` | 五个 preview 族（值以 Policy Center 目录 / `sys_policy_value` 为准）                                                                                                                     | 唯一允许 observe 的运行期调参族；observe 期间只记录 `would_apply` / `would_deny` 并使用代码 / 契约 fail-closed 基准，enforce（含过期 observe 回落）才应用候选值。安全族 / 不变量 / 例外 / bootstrap 开关恒 enforce（拒绝 observe；库中遗留 observe 行按 enforce 生效）         |
| `JWT_ACCESS_TOKEN_KID`                                                                                                                 | 未设置 = `default`                                                                                                                                                                       | 当前 AT 签名 key id；轮换时先显式设置阶段一 kid                                                                                                                                                                                                                                |
| `JWT_ACCESS_TOKEN_PREVIOUS_KEYS`                                                                                                       | 空                                                                                                                                                                                       | `kid:secret;kid:secret`；只保护**带 kid** 的旧 AT                                                                                                                                                                                                                              |
| `JWT_REFRESH_TOKEN_KID`                                                                                                                | 未设置 = `default`                                                                                                                                                                       | 当前 RT 签名 key id（与 AT ring 独立）                                                                                                                                                                                                                                         |
| `JWT_REFRESH_TOKEN_PREVIOUS_KEYS`                                                                                                      | 空                                                                                                                                                                                       | 同形；RT 的切换前闸是「等满一个 RT TTL + `jwt_kid_missing` 归零」                                                                                                                                                                                                              |

> **已删除的旧开关与过渡 env**：`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS`、
> `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*`、cleanup 三个内部过渡 env（`AUTH_RT_RETENTION_DAYS` /
> `AUTH_LOG_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN`）、event-bus 调参 env 与
> `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` 均已从代码 / schema / 模板移除（名字只留在
> `env-registry.ts` 的 `RETIRED_ENV_REGISTRY` 账本，2026-12-16 快照 91 条活跃 / 24 条 retired）；部署环境残留它们
> 不会启动失败，按未知 env 忽略。身份一致性（AT/RT × 会话）与 CAP / Sign / MFA / Device / Risk 义务已是唯一路径，
> 不再有开关。
>
> **Policy Center / 代码不变量**：`app_setting` 的 16 个安全 / 策略键（`app.auth.*`、`app.global.*`、
> `app.functional.role`）权威存储为 `sys_policy_value`，由 Policy Center 管理（策略表 / revision /
> 模式 / simulate / rollback）；`app.crypto.hkdfInfo` 改为代码常量 `WalnutAdminConstCryptoHKDFInfo`
> （不可由 DB / env 放宽）；`app_setting` seed 只剩 5 个前端配置键。通用 `/app/setting` 写迁移 / 退役键返回
> 40000 并委托 Policy Center。**legacy `app_setting` 迁移键回读已移除**：`APP:SETTING` 投影只来自 Policy Center
> 策略值（旧 `app_setting` 迁移键行被跳过 / 忽略，不再作为影子配置）；`OtpSettingService.getAdminSignupEnabled`
> 已删除（`adminSignup` 字段由 schema 丢弃）。
>
> **运行期 observe / enforce**：仅 `auth.cleanup.retention` / `auth.observation.thresholds` /
> `auth.risk.thresholds` / `auth.session.runtime` / `auth.event-bus.tunables` 为 `preview` 族；observe 只做
> 预览与观测（`would_apply` / `would_deny`），返回代码 / 契约 fail-closed 基准；enforce（含过期 observe 自动回落
> enforce）才应用候选值；读取失败 / 非法值 / 未知键回落基准值。安全拒绝路径、`auth.client-policy`、`app.*`、
> 不变量、限时例外与 bootstrap 开关恒 `enforce-only`（更新 observe 被拒 40099；库中遗留 observe 行在 effective /
> 运行期按 enforce 处理）。运行期读取统一走 `PolicyCenterRuntimeService` / `decidePolicyRuntimeValue`（2s 进程内缓存，
> 本地写值 / 模式 / rollback 立即失效；跨实例缓存失效仍待多实例批次），记录有界指标
> `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}` 与去重日志
> `[PolicyCenterRuntime]`（仅 key / version / mode / decision / reason / source，不含值、PII 或密钥）。观察窗口评估由
> `PolicyCenterObservationService` + 纯函数 `evaluateObservationWindow` 提供，**只读评估、不自动晋升**；simulate 接受
> `observation` 事实样本做对比（不写库 / 不产生 revision）。详见 [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md)。

**生产建议**：

- `NODE_ENV=production` 必须显式设置 `AUTH_ADMISSION_MODE` 为 `all` / `default-deny`；未设置、显式 `observe` 或 `entry` 都会**启动失败**（fail-closed），错误信息点名 env 与合法取值。dev / test / stage 保持默认 `observe` 不变。仅临时观察 / 回滚窗口可设置 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（同时必须写清窗口到期日并在到期前撤掉，见 [认证运维 Runbook](./permissions/runbook.md)）；不要长期顶替。
- 生产切到 `all` / `default-deny` 前必须设置 `AUTH_ADMISSION_COVERAGE_MANIFEST`：清单由 `pnpm walnut auth:manifest` 从源码生成并随改动提交（扫描面：`apps/api/src`、`libs`、`packages/platform-any/contract/src`），启动闸要求 `handlers/controllers > 0`、五个缺失计数全 0、`allZero` 与实算一致、`sourceDigest` 等于当前代码（源码树存在时现算优先，只有镜像内缺源码树才读 `pnpm build` 写出的 `dist/auth-admission-source-digest.json`；两者不一致按 digest 不可用拒绝启动）。手写零值 JSON / 过期清单都会被拒绝；只有 `AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1` 加未过期的 `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL=YYYY-MM-DD` 才能把 digest 不匹配降级为 warn（缺有效期 / 已过期都启动失败）。
- key ring 阶段一必须显式设置 `*_KID`（否则实际生效是 `default`，`PREVIOUS_KEYS` 要写 `default:<old>`）；先部署 ring 代码、后换 secret。
- 长期值写在仓库 `apps/server/env-encrypted/.env.production`，随 `deploy.yml` 解密同步到服务器 `env/.env.production`（每次部署覆盖，只改服务器会被冲掉）；`all` / `default-deny` 还必须带 `AUTH_ADMISSION_COVERAGE_MANIFEST`。`deploy.yml` 在解密后、上传前有同源 preflight：正常发版只放行 `all` / `default-deny` + 非空 manifest + 未启用 `AUTH_ALLOW_OBSERVE_IN_PROD`；`observe` / `entry` 回滚必须直接手动触发 `workflow_dispatch` 并勾选 `allow_auth_observe_exemption=true`（env 同时须有 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 且 mode 匹配）。临时回滚走限时 `AUTH_ALLOW_OBSERVE_IN_PROD=1`，并在到期前撤掉。

## 网络边界：与部署拓扑耦合的开关

两个都是**可选**项，默认值就是本仓的部署形态（容器前面恰好一层 nginx）。也都不在 `env-encrypted/`
的模板注释里 —— 需要时手动写进 `env-local/.env.<环境>`（文件名后缀见上面「加载哪几个文件」），
再 `pnpm walnut encrypt-env` 回写密文（`setup-env` 只负责解密，不会替你补 key）。两者都进
`apps/server/libs/config/src/validation.ts` 的 env schema，由 `ConfigModule` 在**启动时**校验：
值不合法是**起不来**，不是静默降级。

### `APP_TRUST_PROXY_HOPS`

| 项     | 值                                                                              |
| ------ | ------------------------------------------------------------------------------- |
| 默认   | `1`（恰好一层 nginx）                                                           |
| 取值   | 整数；空串等同未配置（回落默认），非整数启动即失败，负数在 `main.ts` 里回落默认 |
| 作用点 | `apps/server/apps/api/src/main.ts` 的 `app.set('trust proxy', N)`               |

**为什么不是一个布尔值**：`trust proxy = true` 等于信任**任意长度**的代理跳，客户端自带
`X-Forwarded-For` 就能把 `req.ip` 改成任意值。而本项目的 IP 维度控制全都吃真实客户端 IP
（IP 黑名单、限流 tracker、失败登录临时拉黑与扫描路径永久拉黑、设备 IP 变更跟踪、风控）——
伪造 XFF 的后果不只是绕过，还包括**嫁祸**：把任意 IP 打进永久黑名单。

**默认 1 的含义是「信任几跳」而不是「信任全部」**：`deploy/docker-compose.yml` 只发布 80/443，
容器前面正好一层 nginx，而 `deploy/nginx/conf.d/api.conf` 用 `$remote_addr` **覆写**
`X-Forwarded-For` / `X-Real-IP`。所以拓扑一变就得跟着改：

- 再加一层（CDN / 云负载均衡）→ 往上加跳数；
- nginx 改成**不覆写**（透传客户端自带的 XFF）→ 先修 nginx，把这个数改大没有意义。

> 另有一条**并存**的取 IP 通道：`apps/server/apps/api/src/middleware/src/ip.middleware.ts` 用
> `@supercharge/request-ip` 取 IP，**header 优先**，它不看 `trust proxy`。两套口径必须一起成立，
> 该文件头注释里写着同一段警示。

### `APP_CORS_ALLOW_ORIGINS`

| 项     | 值                                                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认   | 不配置 —— dev / stage 用内置的本地白名单，prod 用 `https://www.walnut-admin.com` 单源（域名取 `apps/server/package.json` 的 `config.domain`） |
| 取值   | 逗号分隔的**完整源**（含协议与端口），允许空白与空项                                                                                          |
| 作用点 | `apps/server/libs/config/src/modules/middleware.config.ts` 的 `resolveAllowOrigin()`                                                          |

它是**覆盖**而不是追加：只要解析出非空数组，内置列表就整体让位 —— 想额外放行一个源，要把原来那些
源一起写进去。

**不要写 `*`**：本项目全站走 cookie（`DEVICE_ID` / `SIGN_TICKET` / `CAPJS_TOKEN`）且中间件固定
`credentials: true`，而 CORS 规范里 `Access-Control-Allow-Origin: *` 与凭据**互斥** —— 浏览器会
直接拒绝这种组合的跨源响应（开发下表现为「登录态跨源请求拿不到响应」，线上是静默失效）。
真配了 `*`，`CorsMiddleware` 启动时会打一条 warn，但**浏览器那侧照拒**：能修的地方在 env，
不在 HTTP 层。[跨域](./cors.md)那一篇讲的五种解决方式，与这里的代码真源是同一处。

## socket.io Admin UI：两个可选 key

| key                        | 说明                              |
| -------------------------- | --------------------------------- |
| `SOCKET_ADMIN_UI_USER`     | 登录用户名                        |
| `SOCKET_ADMIN_UI_PASSWORD` | **bcrypt hash**（不是明文，见下） |

**两者同时配置才会挂载** `@socket.io/admin-ui`（`apps/server/apps/api/src/socket/socket.gateway.ts`
的 `afterInit`）；只配一个或都不配 = **不挂载**（fail-closed），启动时打一条 warn。这是有意的：
此前是 `auth: false` 的无鉴权裸奔。**dev / stage / production 均可不配** —— 不配的结果就是
admin UI 永不挂载，不是部署缺陷；需要用时再补。

`SOCKET_ADMIN_UI_PASSWORD` 必须是 **bcrypt hash**（`$2a$` / `$2b$` / `$2y$` 开头、共 60 位）：
上游包只接受 hash，明文会在 `instrument()` 时被拒、**启动即崩**，env schema 里另有一道格式校验兜住
（连同一句「对应的强口令最少 8 位」的提示）。做法是先定一个强口令 —— 8 位只是 schema 的下限，
别真按下限配 —— 再用 bcryptjs 生成 hash（`bcryptjs` 是 `apps/server` 自己的依赖）：

```bash
# 在 apps/server/ 下执行（这样 require('bcryptjs') 能解析到）
node -e "console.log(require('bcryptjs').hash('你的强口令', 10))"
```

> 这个口令与 admin 的**登录口令是两套东西**：管理 UI 的口令不进数据库，只存在于 env。
> 生产环境另外建议在边缘把 `/socket/admin` 直接 404 ——
> `deploy/nginx/conf.d/frontend.conf` 已有对应的两条 location，别让管理面板成为对外的第二个入口。
