# 后端 env / config 治理专项计划（2026-12-16）

> **状态：Phase 0 已落地（工作区，未提交）；文档收口已登记；Phase 1–2 仍交接给 Policy Center / 部署 owner（cleanup 过渡 env 与 event-bus / 会话运行期调参尚未接入策略消费）**。
> 基线：`feat/auth-module-audit` 工作区（并行改动：miniapp WXWebAssembly、严格 opaque-v1、Policy Center v1、app_setting 迁移、旧 app-password 清理）。
> 范围：`apps/server` 环境变量（validation / `process.d.ts` / 模板 / 运行时读取）与配置治理；
> 不重复设计 Policy Center 与 app_setting 迁移本身，只给出 env 侧的边界、分类、目标策略族与交接点。
> 所有者请求：「后端这些大写环境变量有点多有点乱，值得开专项优化；现在 env 里有没有哪些可以嵌入代码当中或者新做的策略中心的？」
> 本文与 [app_setting ↔ Policy Center 配置迁移计划](./auth-config-policy-center-migration-plan.md) 已登记到 sidebar 与 [plans index](./index.md)；架构决策见 [ADR 0046](../adr/0046-backend-env-config-governance.md)。
> 2026-12-16 文档收口补记：Phase 0 的代码 / 门禁已在工作区落地；本文未重跑服务端完整测试，文档门禁结果见 [夜间任务留痕](./overnight-worklog.md) 对应节。

## 0. 结论摘要

**有，而且已经先落地了无冲突的第一批。**

- 后端环境变量按压力面分四类：
  - **A 保留 env**（部署 / 密钥 / bootstrap / 应急 / 测试）：数据库、Redis、OAuth / 微信 / WebAuthn / Email / OSS / Socket / JWT / 加密根 / 指标 / 准入 kill switch / 测试夹具等。
  - **B 嵌入代码 / 契约默认**（不再作为公开 env）：旧开关、`AUTH_CLIENT_*` 策略兜底、`AUTH_DEFAULT_ABSOLUTE_TTL_*`、`AUTH_RT_REUSE_GRACE_SECONDS`、`AUTH_DEVICE_TRUST_DAYS`、cleanup 默认值、event-bus / reconcile 默认值、内部 runner 开关的「公开 env」属性。
  - **C 迁移到 Policy Center 有界策略**：策略行已有 `auth.client-policy`；清理保留期 / dry-run 已有 `auth.cleanup.retention` 族注册但尚未接读腿；event-bus / reconcile / 会话运行期调参需要新增有界策略族（见 §3）。**不把安全不变量 / 密钥 / 应急 kill switch 搬进 Policy Center。**
  - **D 移除 / 重命名重复项**：历史 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 与 9 个 `AUTH_CLIENT_*`、2 个 `AUTH_DEFAULT_ABSOLUTE_TTL_*` 已从代码 / schema / 模板 / 测试移除；名字保留在 `RETIRED_ENV_REGISTRY` 账本里供门禁核对。
- **当前计数（以 `apps/server/libs/config/src/env-registry.ts` 为准）**：
  - validation `EnvironmentVariables`：**79** 个字段（56 必填 + 23 可选；本次移除 7 个、补登记 1 个原本漏声明的 `DESKTOP_SUMMARY_PRIVATE_KEY`）。
  - `process.d.ts`：**80** 个键（79 validation + 仅进程侧声明的 `NODE_ENV`）。
  - `env-encrypted/.env.*`：development **60** / stage **60** / production **61** 个应用键（不含 `DOTENV_PUBLIC_KEY_*`；已删除 2 个废弃键 / 模板）。
  - env registry：**99** 条当前条目（79 validated + 14 internal / runtime-provided / bootstrap + 6 test-only）+ **16** 条 retired 账本。
  - 生产源码裸读 `process.env`：仅保留配置层 `libs/config/src/**`、低层访问器 `libs/const/src/app/env.ts`、TypeORM migration CLI `apps/cli/src/data-source.cli.ts` 三处明确 allowlist。
- **本次行为变化**：默认值不变（reuse grace 10s、device trust 30d、cleanup RT 7d / log 180d、绝对 TTL admin 7d / app 30d）；只是**不再从公开 env 读取**，遗留 env 会被静默忽略（未知 env 不报错），策略行 / 契约默认继续生效。

## 1. 完整 env 清单与分类

分类口径（与 `env-registry.ts` 的 `classification` / `lifecycle` 对应）：

| 分类                     | 含义                                                                         | registry 字段                                  |
| ------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------- |
| A 保留 env               | 部署 / 密钥 / 外部提供方 / 应急 / bootstrap / 测试夹具；必须保留进程级配置面 | `classification: 'keep-env'`                   |
| B 嵌入代码 / 契约默认    | 默认值已在代码 / contract；不再作为公开 env                                  | `classification: 'embed-default'` 或 `retired` |
| C Policy Center 有界策略 | 运行期可调但需 schema / 范围 / 审计 / 生效模式                               | `classification: 'policy-center'`              |
| D 移除 / 重命名重复项    | 已废弃 / 与策略行重复 / 命名重复，彻底移除                                   | `RETIRED_ENV_REGISTRY`                         |

### 1.1 A 类：保留的公开部署 env（validated，79 项）

所有 79 项都进入 `validation.ts` 的 `EnvironmentVariables` 与 `process.d.ts`；**56 个必填键必须出现在三份模板**，`AUTH_ADMISSION_MODE` 为生产模板专属（`template: production`），其余 22 个为可选（`template: optional`，允许模板缺省 / 仅注释文档）。

#### 运行时 / HTTP / 缓存 / 存储（25 项）

| 变量                     | 类型    | 必填 | 模板                 | 分类 | 说明 / 消费方                                     |
| ------------------------ | ------- | ---- | -------------------- | ---- | ------------------------------------------------- |
| `APP_API_PREFIX`         | string  | 是   | required             | A    | API 前缀（URI versioning / Swagger）              |
| `APP_API_VERSION`        | integer | 是   | required             | A    | API 版本                                          |
| `APP_PORT`               | integer | 是   | required             | A    | HTTP 端口                                         |
| `APP_I18N_FALLBACK`      | string  | 是   | required             | A    | i18n 回退语言                                     |
| `APP_COOKIE_SECRET`      | secret  | 是   | required             | A    | cookie 签名密钥                                   |
| `APP_SESSION_SECRET`     | secret  | 是   | required             | A    | session 密钥                                      |
| `APP_NAME`               | string  | 是   | required             | A    | 应用名（OPAQUE 标识）                             |
| `APP_TRUST_PROXY_HOPS`   | integer | 否   | optional（模板注释） | A    | trust proxy 跳数，默认 1；禁止 true               |
| `APP_CORS_ALLOW_ORIGINS` | csv     | 否   | optional（模板注释） | A    | CORS 源覆盖                                       |
| `APP_THROTTLE_TTL`       | integer | 是   | required             | A    | 限流 tracker TTL                                  |
| `APP_THROTTLE_LIMIT`     | integer | 是   | required             | A    | 限流窗口上限                                      |
| `APP_CACHE_TTL`          | integer | 是   | required             | A    | 默认缓存 TTL                                      |
| `APP_CACHE_MAX`          | integer | 是   | required             | A    | 缓存最大条目数                                    |
| `APP_CACHE_PREFIX`       | string  | 否   | optional（模板注释） | A    | Redis 键前缀，默认 `WALNUT_CACHE`；集成测试隔离用 |
| `APP_REDIS_HOST`         | string  | 是   | required             | A    | Redis 主机                                        |
| `APP_REDIS_PORT`         | integer | 是   | required             | A    | Redis 端口                                        |
| `APP_REDIS_PASS`         | secret  | 是   | required             | A    | Redis 密码                                        |
| `APP_REDIS_DB`           | integer | 否   | optional（模板注释） | A    | Redis 逻辑库，默认 0；集成测试租用                |
| `DATABASE_PG_HOST`       | string  | 是   | required             | A    | PostgreSQL 主机                                   |
| `DATABASE_PG_PORT`       | integer | 是   | required             | A    | PostgreSQL 端口                                   |
| `DATABASE_PG_USER`       | string  | 是   | required             | A    | 管理 / DDL 角色                                   |
| `DATABASE_PG_PASS`       | secret  | 是   | required             | A    | 管理角色密码                                      |
| `DATABASE_PG_NAME`       | string  | 是   | required             | A    | 数据库名                                          |
| `DATABASE_PG_APP_USER`   | string  | 是   | required             | A    | RLS 运行时角色（不得回退管理角色）                |
| `DATABASE_PG_APP_PASS`   | secret  | 是   | required             | A    | RLS 运行时角色密码                                |

#### 认证通道 / 外部提供方 / 会话签名（15 项）

| 变量                            | 类型    | 必填 | 模板     | 分类 | 说明                                                       |
| ------------------------------- | ------- | ---- | -------- | ---- | ---------------------------------------------------------- |
| `AUTH_GITHUB_CLIENTID`          | string  | 是   | required | A    | GitHub OAuth                                               |
| `AUTH_GITHUB_CLIENTSECRET`      | secret  | 是   | required | A    | GitHub OAuth                                               |
| `AUTH_GITHUB_CALLBACK`          | url     | 是   | required | A    | GitHub 回调                                                |
| `AUTH_GITEE_CLIENTID`           | string  | 是   | required | A    | Gitee OAuth                                                |
| `AUTH_GITEE_CLIENTSECRET`       | secret  | 是   | required | A    | Gitee OAuth                                                |
| `AUTH_GITEE_CALLBACK`           | url     | 是   | required | A    | Gitee 回调                                                 |
| `AUTH_GOOGLE_CLIENTID`          | string  | 是   | required | A    | Google OAuth                                               |
| `AUTH_WEBAUTHN_RPID`            | string  | 是   | required | A    | WebAuthn RP ID                                             |
| `AUTH_WEBAUTHN_ORIGIN`          | url     | 是   | required | A    | WebAuthn origin                                            |
| `WECHAT_MINIAPP_APPID`          | string  | 否   | optional | A    | 小程序 AppID（缺失通道不可用）                             |
| `WECHAT_MINIAPP_SECRET`         | secret  | 否   | optional | A    | 小程序 AppSecret                                           |
| `WECHAT_MINIAPP_API_BASE_URL`   | url     | 否   | optional | A    | 默认 `https://api.weixin.qq.com`                           |
| `WECHAT_MINIAPP_TIMEOUT_MS`     | integer | 否   | optional | A    | 默认 5000ms                                                |
| `AUTH_PASSWORD_BREACH_API_BASE` | url     | 否   | optional | A    | 口令泄露库 range API base（外部提供方）                    |
| `DESKTOP_SUMMARY_PRIVATE_KEY`   | secret  | 否   | optional | A    | 桌面一键登录摘要私钥（本次补进 validation / process.d.ts） |

#### 准入开关 / 应急 / 清单闸（5 项）

| 变量                                        | 类型    | 必填 | 模板       | 分类 | 说明                                     |
| ------------------------------------------- | ------- | ---- | ---------- | ---- | ---------------------------------------- |
| `AUTH_ADMISSION_MODE`                       | enum    | 否   | production | A    | 唯一准入开关；生产禁止 observe（除豁免） |
| `AUTH_ALLOW_OBSERVE_IN_PROD`                | boolean | 否   | optional   | A    | 生产 observe 临时豁免（应急 / 回滚窗口） |
| `AUTH_ADMISSION_COVERAGE_MANIFEST`          | string  | 否   | optional   | A    | 生产 all / default-deny 覆盖清单路径     |
| `AUTH_ADMISSION_MANIFEST_ALLOW_STALE`       | boolean | 否   | optional   | A    | 临时跳过 digest 校验（必须带到期日）     |
| `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL` | date    | 否   | optional   | A    | allow-stale 到期日（UTC 日终）           |

#### JWT / 加密根 / Socket / 厂商 / 邮件 / 指标（34 项）

| 变量                                    | 类型        | 必填 | 模板                 | 分类 | 说明                                     |
| --------------------------------------- | ----------- | ---- | -------------------- | ---- | ---------------------------------------- |
| `JWT_ACCESS_TOKEN_SECRET`               | secret      | 是   | required             | A    | AT 签名密钥（>=32 字符）                 |
| `JWT_ACCESS_TOKEN_EXPIRE`               | integer     | 是   | required             | A    | AT 过期秒数                              |
| `JWT_ACCESS_TOKEN_KID`                  | string      | 否   | optional             | A    | AT key ring 当前 kid                     |
| `JWT_ACCESS_TOKEN_PREVIOUS_KEYS`        | secret      | 否   | optional             | A    | AT 历史 key 列表                         |
| `JWT_REFRESH_TOKEN_SECRET`              | secret      | 是   | required             | A    | RT 签名密钥（>=32 字符）                 |
| `JWT_REFRESH_TOKEN_EXPIRE`              | integer     | 是   | required             | A    | RT 过期秒数                              |
| `JWT_REFRESH_TOKEN_KID`                 | string      | 否   | optional             | A    | RT key ring 当前 kid                     |
| `JWT_REFRESH_TOKEN_PREVIOUS_KEYS`       | secret      | 否   | optional             | A    | RT 历史 key 列表                         |
| `AUTH_OPAQUE_SECRET`                    | secret      | 是   | required             | A    | OPAQUE serverSetup（部署后勿改）         |
| `MFA_ENCRYPTION_KEY`                    | secret      | 是   | required             | A    | MFA 加密根（勿改）                       |
| `RT_ENCRYPTION_KEY`                     | secret      | 是   | required             | A    | RT 加密根（勿改）                        |
| `USER_ID_ENCRYPTION_KEY`                | secret      | 是   | required             | A    | 身份标识加密根（勿改）                   |
| `USER_ID_HASH_SALT`                     | secret      | 是   | required             | A    | 身份标识哈希盐（勿改）                   |
| `SOCKET_SERVER_PORT`                    | integer     | 是   | required             | A    | Socket.IO 端口                           |
| `SOCKET_SERVER_PATH`                    | string      | 是   | required             | A    | Socket.IO path                           |
| `SOCKET_SERVER_ORIGIN`                  | string      | 是   | required             | A    | Socket.IO origin                         |
| `SOCKET_ADMIN_UI_USER`                  | string      | 否   | optional（模板注释） | A    | admin UI 用户名（可选对）                |
| `SOCKET_ADMIN_UI_PASSWORD`              | bcrypt-hash | 否   | optional（模板注释） | A    | 必须 bcrypt hash                         |
| `VENDOR_KEYS_BAIDU`                     | secret      | 是   | required             | A    | 百度位置 AK                              |
| `VENDOR_KEYS_ALI_OSS_REGION`            | string      | 是   | required             | A    | 阿里云 OSS 区域                          |
| `VENDOR_KEYS_ALI_OSS_BUCKET`            | string      | 是   | required             | A    | OSS bucket                               |
| `VENDOR_KEYS_ALI_OSS_ID`                | secret      | 是   | required             | A    | OSS AccessKey ID                         |
| `VENDOR_KEYS_ALI_OSS_SECRET`            | secret      | 是   | required             | A    | OSS AccessKey Secret                     |
| `VENDOR_KEYS_ALI_OSS_ENDPOINT`          | string      | 是   | required             | A    | OSS endpoint                             |
| `VENDOR_KEYS_ALI_OSS_ROLE_ARN`          | string      | 是   | required             | A    | STS Role ARN                             |
| `VENDOR_KEYS_ALI_OSS_ROLE_SESSION_NAME` | string      | 是   | required             | A    | STS 会话名                               |
| `EMAIL_HOST`                            | string      | 是   | required             | A    | SMTP 主机                                |
| `EMAIL_PORT`                            | integer     | 是   | required             | A    | SMTP 端口                                |
| `EMAIL_AUTH_USER`                       | string      | 是   | required             | A    | SMTP 用户                                |
| `EMAIL_AUTH_PASS`                       | secret      | 是   | required             | A    | SMTP 密码                                |
| `EMAIL_FROM_ADDRESS`                    | string      | 是   | required             | A    | 发件地址                                 |
| `EMAIL_FROM_NAME`                       | string      | 是   | required             | A    | 发件人                                   |
| `METRICS_ENABLED`                       | boolean     | 否   | optional（模板注释） | A    | `/internal/metrics` 开关                 |
| `METRICS_TOKEN`                         | secret      | 否   | optional（模板注释） | A    | metrics Bearer token（启用时 >=32 字符） |

> 注：公开部署变量按四张表合计 25 + 15 + 5 + 34 = **79**；逐项名称、类型、必填 / 模板 / 分类以 `env-registry.ts` 为准（本表为人工可读清单，门禁以 registry 与 validation / process.d.ts / 模板的对账为准）。

### 1.2 A 类：进程 / 内部 / 测试 env（不在公开 validation 与模板）

| 变量                             | lifecycle        | 分类 | 模板 | 说明 / 当前处理                                                               |
| -------------------------------- | ---------------- | ---- | ---- | ----------------------------------------------------------------------------- |
| `NODE_ENV`                       | process-only     | A    | none | 运行环境；脚本 cross-env 注入，唯一仅进 `process.d.ts` 的键                   |
| `HOSTNAME`                       | runtime-provided | A    | none | `INSTANCE_ID` 缺失时的 OS 主机名回退                                          |
| `npm_package_version`            | runtime-provided | A    | none | pnpm 脚本注入；Swagger / openapi 导出                                         |
| `WORKER_STANDALONE`              | bootstrap        | A    | none | 进程级启动开关（api 让出 cron / bootstrap）；**内部 CLI 旗标，不是公开 .env** |
| `WALNUT_ADMIN_BOOTSTRAP_TASKS`   | bootstrap        | A    | none | 进程级 CLI 开关 `off`；**内部 CLI 旗标，不是公开 .env**                       |
| `AUTH_EVENT_BUS_ENABLED`         | internal         | A    | none | 跨实例事件总线回滚开关（默认 true；退化为进程内）                             |
| `TEST_DATA`                      | test-only        | A    | none | 集成测试数据模式（real 只跑真实数据 suite）                                   |
| `SERVER_E2E_VERBOSE`             | test-only        | A    | none | server e2e 详细输出                                                           |
| `SERVER_E2E_AUTH_ADMISSION_MODE` | test-only        | A    | none | server e2e 准入模式输入                                                       |
| `WALNUT_IT_RUN_ID`               | test-only        | A    | none | 集成测试 run 身份                                                             |
| `WALNUT_IT_DATABASE_NAME`        | test-only        | A    | none | 集成测试独立库名                                                              |
| `WECHAT_MINIAPP_SMOKE`           | test-only        | A    | none | 微信通道 smoke 开关                                                           |

### 1.3 B/C 类：内嵌默认 / 迁移 Policy Center / 移除项

#### 已移除（retired 账本，16 项）

| 变量                              | 分类     | 替代口径                                                     | 处理状态                                                            |
| --------------------------------- | -------- | ------------------------------------------------------------ | ------------------------------------------------------------------- |
| `AUTH_REALM_ENFORCE`              | D remove | `AUTH_ADMISSION_MODE`                                        | 从模板 / 代码 / 测试移除；出现即按未知 env 忽略                     |
| `AUTH_CLIENT_ENFORCE`             | D remove | `AUTH_ADMISSION_MODE`                                        | 同上                                                                |
| `AUTH_ADMISSION_OBLIGATIONS`      | D remove | `AUTH_ADMISSION_MODE`                                        | 同上                                                                |
| `AUTH_CLIENT_ALLOW_CONCURRENT`    | C/D      | `auth_client_policy` 行 / Policy Center `auth.client-policy` | 从 `client-policy.env.ts` 移除（文件删除）                          |
| `AUTH_CLIENT_SHARE_TOKEN`         | C/D      | 同上                                                         | 同上                                                                |
| `AUTH_CLIENT_MAX_SESSIONS`        | C/D      | 行值 > `createDefaultClientPolicy`（默认 5）                 | 从 validation / process.d.ts / service / tests 移除                 |
| `AUTH_CLIENT_ON_NEW_LOGIN`        | C/D      | 行值 > 默认 `reject`                                         | 同上                                                                |
| `AUTH_CLIENT_REPLACE_SCOPE`       | C/D      | 行值 > 默认 `same_client`                                    | 同上                                                                |
| `AUTH_CLIENT_REQUIRE_DEVICE`      | C/D      | 行值 > `REALM_POLICY.securityFloor`                          | 同上                                                                |
| `AUTH_CLIENT_REQUIRE_SIGN`        | C/D      | 行值 > `REALM_POLICY.securityFloor`                          | 同上                                                                |
| `AUTH_CLIENT_REQUIRE_CAP`         | C/D      | 行值 > `CLIENT_CAPABILITIES`                                 | 同上                                                                |
| `AUTH_CLIENT_REQUIRE_MFA`         | C/D      | 行值 > `REALM_POLICY.securityFloor`                          | 同上                                                                |
| `AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN` | C/B      | `REALM_POLICY.admin.defaultSessionTtlSeconds`（7 天）        | 从 validation / process.d.ts / auth.config 移除                     |
| `AUTH_DEFAULT_ABSOLUTE_TTL_APP`   | C/B      | `REALM_POLICY.app.defaultSessionTtlSeconds`（30 天）         | 同上                                                                |
| `AUTH_RT_REUSE_GRACE_SECONDS`     | B        | `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10`                   | 从 validation / process.d.ts / auth.config 移除；Policy Center 交接 |
| `AUTH_DEVICE_TRUST_DAYS`          | B        | `AUTH_DEVICE_TRUST_DAYS_DEFAULT = 30`                        | 同上                                                                |

#### 当前内部过渡项（目标 C；Policy Center store 未就绪前保留内部读取）

| 变量                                | 分类              | 代码默认                                | 目标策略族                          | 说明                                                              |
| ----------------------------------- | ----------------- | --------------------------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| `AUTH_RT_RETENTION_DAYS`            | C                 | 7                                       | `auth.cleanup.retention`            | 过渡内部 env（不在 validation / 模板），经 `getProcessEnv()` 读取 |
| `AUTH_LOG_RETENTION_DAYS`           | C                 | 180                                     | `auth.cleanup.retention`            | 同上                                                              |
| `AUTH_CLEANUP_DRY_RUN`              | C                 | false                                   | `auth.cleanup.retention`            | 同上                                                              |
| `AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS` | C                 | 500                                     | `auth.event-bus.tunables`（拟新增） | 同上                                                              |
| `AUTH_SOCKET_RECONCILE_INTERVAL_MS` | C                 | 60000（最小 5000）                      | `auth.event-bus.tunables`（拟新增） | 同上                                                              |
| `AUTH_EVENT_BUS_CHANNEL`            | B                 | `${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`    | —                                   | 目标：由 `APP_CACHE_PREFIX` 派生，移除独立覆盖                    |
| `INSTANCE_ID`                       | B                 | HOSTNAME / os.hostname() / randomUUID() | —                                   | 目标：自动生成；仅多实例排障可临时显式设置                        |
| `APP_INSTANCE_ROLE`                 | B                 | `api`                                   | —                                   | 目标：按进程入口（api / worker）派生；日志 / 指标使用             |
| `AUTH_EVENT_BUS_ENABLED`            | A（保留回滚开关） | true                                    | —                                   | 应急回滚用，保留内部 env，不进公开 schema / 模板                  |

> 覆盖缺口（可选文档，不阻塞启动）：22 个可选 validated 变量中，模板已含 `WECHAT_MINIAPP_*` 4 个；`AUTH_ADMISSION_MODE` 在生产模板；其余 18 个（`APP_TRUST_PROXY_HOPS`、`APP_CORS_ALLOW_ORIGINS`、`APP_CACHE_PREFIX`、`APP_REDIS_DB`、`METRICS_ENABLED`、`METRICS_TOKEN`、`AUTH_PASSWORD_BREACH_API_BASE`、`DESKTOP_SUMMARY_PRIVATE_KEY`、`AUTH_ALLOW_OBSERVE_IN_PROD`、`AUTH_ADMISSION_COVERAGE_MANIFEST`、`AUTH_ADMISSION_MANIFEST_ALLOW_STALE`、`AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL`、`JWT_ACCESS_TOKEN_KID`、`JWT_ACCESS_TOKEN_PREVIOUS_KEYS`、`JWT_REFRESH_TOKEN_KID`、`JWT_REFRESH_TOKEN_PREVIOUS_KEYS`、`SOCKET_ADMIN_UI_USER`、`SOCKET_ADMIN_UI_PASSWORD`）已在模板以注释或留空形式出现 / 由计划登记为可选，**不要求补密文键**；必填 56 键由模板门禁强制。

## 2. 目标架构：单一 env 注册表 + 机械门禁

### 2.1 注册表 schema

真源：`apps/server/libs/config/src/env-registry.ts`（导出 `ENV_REGISTRY` / `ENV_ENTRY_BY_NAME` / `RETIRED_ENV_REGISTRY`）。

字段（均已在类型中强制）：

- `name`：变量名；
- `group`：runtime / http / cache / redis / postgres / oauth / webauthn / wechat / auth-admission / auth-session / jwt / crypto / socket / vendor / email / metrics / bootstrap / observability / cleanup / test；
- `type`：string / number / integer / boolean / enum / csv / url / secret-string / bcrypt-hash / date；
- `secret`：是否密钥 / 凭据；`true` 时禁止登记 `default`，诊断只能暴露存在性 / 名称，不得回显值；
- `required`：是否启动必填；
- `lifecycle`：validated / process-only / internal / runtime-provided / bootstrap / test-only；
- `classification`：keep-env（A）/ embed-default（B）/ policy-center（C）/ remove（D）；
- `template`：required / production / optional / none；
- `inValidation` / `inProcessDts`：schema 与类型声明投影；
- `default`：仅非密钥代码默认值；
- `owner` / `consumers` / `description` / 可选 `policyFamily`。

### 2.2 校验与模板门禁（已落地）

1. `libs/config/src/__tests__/env-registry.spec.ts`：
   - registry 元数据完整性（唯一键、owner / consumers / description、secret 无 default、retired 日期与重复）；
   - **registry ↔ validation ↔ process.d.ts 双向全等**：新增 / 删除 env 不改 registry 会直接红；新增 process-only 也会红；
   - **模板对账**：每份模板无重复键；不得出现未知 / retired / internal / test 键；`template=required` 的 56 个必填部署键三份模板必须全在；生产专属键在 production 模板；可选缺省仅允许 `required=false`；
   - **源码读取对账**：生产源码里的 `process.env.X` 字面量读取必须都已登记（含配置层），不得读 retired / 未登记键。
2. `apps/api/test/architecture/env-access.drift.spec.ts`：
   - 除 `libs/config/src/**`、`libs/const/src/app/env.ts`、`apps/cli/src/data-source.cli.ts` 三个明确 allowlist 外，生产源码禁止裸写 `process.env`；
   - allowlist 条目必须真实存在且仍有读取（防止 allowlist 腐烂）；
   - cleanup / event-bus / cache / bootstrap / swagger 已迁到 `getProcessEnv()`；
   - `client-policy.env.ts` 已删除（禁止 env 兜底层回流）。
3. 既有 `process-env.drift.spec.ts` 继续守住 validation ↔ process.d.ts 装饰器与键集；新 spec 与它互补，不重复。
4. 未来可选（Phase 2）：由 registry 生成 `ProcessEnv` / validation 草表或文档表；当前保留手写 schema 以便 class-validator 反射，先由双 spec 强制同步。

### 2.3 模板与部署规则

- `env-encrypted/.env.{development,stage,production}` 由 dotenvx 加密；**本次只删除废弃键行（`AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 及其注释），其余密文逐字节保持不变**。密钥所有者重新加密时再补可选键。
- 必填部署键必须进入三份模板；可选键可只注释 / 文档登记；内部 / 测试 / bootstrap 键不得进模板。
- `DOTENV_PUBLIC_KEY_<ENV>` 是 dotenvx 元数据，不属于应用 env，模板解析时排除。
- 不读取、不打印 `apps/server/env-local/` 与 `.env.keys` 的密钥值；`pnpm setup-env` 解密流程不变。

## 3. Policy Center 有界策略设计（C 类目标）

原则：**env 只保留「部署前确定 / 启动期必须可见 / 应急 kill switch / 密钥」；运行期可调且影响行为的值归 Policy Center 有界策略**，必须带 schema、范围、默认值、owner、observe / enforce 规则与审计。

| 策略族                                                          | 状态 / 归属                                                                        | scope / schema / 默认                                                                                                                                     | 允许模式                                                                                                                        | 消费方 / 迁移动作                                                                                                                      |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.client-policy`                                            | 已在 Policy Center v1 registry 登记；owner `auth-backend-owner`                    | `(realm, clientType)`；字段 / 范围同 `auth_client_policy` 行与管理面 DTO；默认由 `createDefaultClientPolicy` / `REALM_POLICY` 提供                        | `observeAllowed: true`；不变量 / 安全下限恒 enforce                                                                             | 本次已移除全部 `AUTH_CLIENT_*` / TTL env 兜底；Policy Center 侧请把 priority 更新为 `realm-floor > row > default`（去掉 `env`）        |
| `auth.cleanup.retention`                                        | 已在 registry 登记；owner `auth-backend-owner`                                     | `global`；`rtRetentionDays` 1..3650（默认 7）、`logRetentionDays` 30..3650（默认 180）、`orphanMinAgeMs` 60000..604800000、`dryRun` boolean（默认 false） | `observeAllowed: true`；dry-run 可作为 observe 形态；正式删除前必须 enforce 审计                                                | 等 PC store 读腿就绪后接入 cleanup / refresh purge / auth log purge / client-policy audit；随后删除 3 个内部过渡 env                   |
| `auth.event-bus.tunables`（拟新增）                             | 待与 Policy Center v1 批次登记；owner `auth-backend-owner` / `observability-owner` | `global`；`publishTimeoutMs` 1..60000（默认 500）、`socketReconcileIntervalMs` 5000..3600000（默认 60000）、可选 `channelSuffix` 只读/不可改              | `observeAllowed: true`（仅日志 / 指标）；通道名与 `ENABLED` 回滚开关不放入策略                                                  | 接入后删除 `AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS` / `AUTH_SOCKET_RECONCILE_INTERVAL_MS` 内部 env；`AUTH_EVENT_BUS_ENABLED` 保留为应急 env |
| `auth.session.runtime`（拟新增，或并入 client-policy 扩展字段） | 待登记；owner `auth-backend-owner`                                                 | `global`；`reuseGraceSeconds` 0..300（默认 10）、`deviceTrustDays` 1..365（默认 30）                                                                      | `observeAllowed: true` 仅预览 / 告警；实际生效必须 enforce，且不得低于安全下限 0 / 1                                            | 接入前代码常量为真源（本次已内嵌）；接入后删除临时覆盖入口，保留常量作为 fail-closed 默认                                              |
| `auth.observation.thresholds` / `auth.risk.thresholds`          | 已在 registry 登记（来自 app_setting / security defaults）                         | 保持既有 schema / 默认                                                                                                                                    | 观察阈值可 observe；风控安全阈值 enforce                                                                                        | 不新增 env；由 app_setting 迁移 / Policy Center 批次接线                                                                               |
| `auth.admission-overrides` / `auth.bootstrap.*`                 | 已在 registry 登记（只读 / env 投影）                                              | 保持既有                                                                                                                                                  | override 为限时例外；`AUTH_ADMISSION_MODE` / `AUTH_ALLOW_OBSERVE_IN_PROD` 为 bootstrap kill switch，**不迁 Policy Center 写入** | 只读展示；启动闸继续读 env                                                                                                             |

### 3.1 与 Policy Center v1 / app_setting 迁移的协作边界（不重复）

- **Policy Center 负责**：`sys_policy_value` 存储、revision、mode（observe/enforce + 到期）、仿真、effective 视图、catalog 描述符与既有 `auth.*` / app_setting 策略族的值读写。
- **env 治理负责**：提供 `env-registry.ts` 元数据与 env → 策略族映射、删除被策略替代的公开 env、保证启动期 fail-closed 默认值、补 parity / drift 门禁。
- **app_setting 迁移负责**：把仍存于 `app_setting` 的设置迁入 `sys_policy_value` 并保留 legacy 读腿；**不要为本次 env 治理新建与 app_setting 同名 / 同义的策略族**。
- **明确交接给 Policy Center / AppSetting agent**：
  1. `auth.client-policy` 的 priority / floor 描述去掉 `env`（注册表文件当前由 PC agent 持有，本次未改其文件）；
  2. `auth.cleanup.retention` 读腿接线与 3 个 cleanup 内部 env 的下线；
  3. 新增 `auth.event-bus.tunables` / `auth.session.runtime` 族的 schema、owner、observe-enforce 与消费方接线（如选择并入已有族而非新增，需要同步更新 `env-registry.ts` 的 `policyFamily`）；
  4. 观测阈值 / 风险阈值已有族不新增 env，仅消费既有 `sys_policy_value`。
- **不迁入 Policy Center 的边界**：任何密钥 / 凭据、数据库连接、Redis、外部供应商、JWT/加密根、OPAQUE、CORS/trust proxy、`AUTH_ADMISSION_*` 启动闸、内部 runner 开关、测试夹具。

## 4. 迁移批次、门禁与回滚

### Phase 0（本次已落地，工作区未提交）

- 新增 `env-registry.ts`（99 当前 + 16 retired）与 `env-registry.spec.ts`、`env-access.drift.spec.ts`。
- 删除 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE`（+ `AUTH_ADMISSION_OBLIGATIONS` 遗留告警面）及模板 key / 注释 / 测试；`main.ts` 不再输出 legacy warn。
- 删除 `client-policy.env.ts` 及其 spec；`AuthClientPolicyService` 行值 > 契约 / Policy Center 默认；移除 11 个 `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` env 兜底及 5 个 validation / process.d.ts 字段。
- `AUTH_RT_REUSE_GRACE_SECONDS`（默认 10）→ `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT`；`AUTH_DEVICE_TRUST_DAYS`（默认 30）→ `AUTH_DEVICE_TRUST_DAYS_DEFAULT`（放 `libs/const/src/app/auth.ts`），从 validation / process.d.ts / auth.config env 读取移除；绝对 TTL 默认从 `@walnut/contract` 的 `REALM_POLICY` / `DefaultAbsoluteTtlSeconds` 派生。
- 补登记 `DESKTOP_SUMMARY_PRIVATE_KEY`（原 auth.config 已读取但不在 validation / process.d.ts）；模板三份删除 2 个废弃 key 行；密文值未改。
- 运行时裸读迁到 `libs/const/src/app/env.ts` 的 `getProcessEnv()`：cleanup、event-bus.config、cache.service、schedule/bootstrap 开关、swagger、CLI 维护 / openapi 入口；仅 `libs/config/**`、`const/app/env.ts`、`data-source.cli.ts` 允许裸 `process.env`。
- cleanup 保留期 / dry-run 仍保留内部过渡 env（并经 `getProcessEnv()` 读取），默认值在 `WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS`；不在公开 schema / 模板，待 Policy Center `auth.cleanup.retention` 读腿接线。
- 门禁：`env-registry.spec.ts` / `env-access.drift.spec.ts` / `process-env.drift.spec.ts` / `auth-cleanup.drift.spec.ts` + 相关配置 / cleanup / client-policy / event-bus 单测。

### Phase 1：cleanup 策略族接读 + 下线过渡 env

1. Policy Center 提供 `auth.cleanup.retention` effective 读接口（或统一服务 facade），清理任务优先读策略值，失败回落代码默认（fail-closed / 不静默放宽）。
2. 保留 `AUTH_*_RETENTION_DAYS` / DRY_RUN 兼容一个发布窗口，并在日志 / 诊断中标注 deprecated（不回显值）。
3. 删除内部 env 读取与对应测试；`resolveAuthCleanupConfig` 改为接受 policy-provided overrides 而非 env；更新 `env-registry.ts` 为 retired（或内部条目移除）。
4. 验收：cleanup 单测 / 集成（dry-run / 保留窗口 / 日志保留）+ Policy Center 仿真；确认默认值仍为 7d / 180d / false。

### Phase 2：event-bus / 会话运行期调参迁入策略

1. 登记 `auth.event-bus.tunables` / `auth.session.runtime`（或扩展既有族），写清 schema / 范围 / 默认值 / owner / observe 允许项 / enforce 条件。
2. 消费方接策略 facade；代码常量保留为 fail-closed 默认；`AUTH_EVENT_BUS_ENABLED` 与 `AUTH_ADMISSION_*` 仍只走 env 应急面。
3. 下线 `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` 的独立 env（改为派生 / 自动生成）前，先在启动摘要打印计算后的实例标识（不打印密钥），并保留一个回滚开关。
4. 验收：多实例事件总线 / reconcile 集成测试、Policy Center effective / revision / 仿真测试；env registry 迁移对应条目为 retired。

### Phase 3：可选配置与文档收口

1. 模板可选键由密钥所有者按需补密文（本次不补，避免无密钥加密）；补完后把 `template` 从 optional 提升 / 更新可选文档表。
2. 文档页（`backend/configuration.md` / runbook）引用本计划与 registry 作为真源；文档侧边栏 / index 已随 2026-12-16 文档收口登记（与 app_setting 迁移计划同批）。
3. 收紧门禁：新增 env PR 必须走 registry spec + template spec + env-access drift；可把 registry 生成文档表作为后续自动化。

### 回滚策略

- 移除的环境变量被未知键忽略，不回退到旧解析；若线上确有通过旧 env 调参的部署，回滚方式是把值迁到策略行 / 代码默认后重新部署，而不是恢复 env 兜底（避免再次分叉）。
- 模板仅删除不需要的废弃键；如需临时回滚，从 git 恢复模板并**仅保留密文原值**，不要重写其他密文。
- 每阶段独立可回滚：Phase 1–2 读策略失败一律回落代码默认（cleanup 保持保守窗口 / event-bus 默认启用本地优先），不阻断启动。

## 5. 命名规范与运维 / 变更指引

### 5.1 命名约定（D 类）

- 公开部署变量：全大写下划线，按子系统前缀：`APP_`（运行时 / HTTP / 缓存 / Redis）、`DATABASE_PG_`、`AUTH_`（认证 / 准入 / 提供方）、`WECHAT_MINIAPP_`、`JWT_`、`SOCKET_`、`VENDOR_KEYS_`、`EMAIL_`、`METRICS_`。
- 密钥 / 凭据后缀：`_SECRET` / `_PASS` / `_PASSWORD` / `_KEY` / `_TOKEN` / `_CLIENTSECRET`；布尔用 `_ENABLED` / `_ALLOW_*`（统一 `0/1/true/false`）。
- **不再新增 `WALNUT_ADMIN_*` 公开 env**；进程级内部旗标（如 `WORKER_STANDALONE` / `WALNUT_ADMIN_BOOTSTRAP_TASKS`）只允许脚本注入，不进公开 schema（除非需要启动期强校验并登记为 bootstrap）。
- 新策略可调值不新增 env，直接登记 Policy Center 族；env 只保留过期前的过渡读取并在 registry 标 `policy-center` + `policyFamily`。
- 禁止重复 / 同义 env（例如两个名字控制同一开关）；需要兼容旧名时放到 `RETIRED_ENV_REGISTRY` 并在一个窗口后删除读取。

### 5.2 新增 / 废弃 env 的步骤

1. **新增**：先判断是否真属于 A（部署 / 密钥 / 应急 / bootstrap / 测试）。若是，更新 `env-registry.ts` → `validation.ts` → `process.d.ts` → 若 required 更新三份模板（需密钥时由密钥所有者加密，不在 PR 里写明文）→ 消费者改用 `ConfigService` / `getProcessEnv()`（禁止裸 `process.env`）→ 跑 registry / drift / 单测。
2. **废弃**：从代码消费者移除 → 从 validation / process.d.ts 移除 → 从三份模板删除 key 行（不改其他密文）→ 从测试改为「遗留 env 被忽略」断言 → 在 `RETIRED_ENV_REGISTRY` 记账（replacement / reason / date）。
3. **密钥轮换**：只改部署密钥 / env-local 密文；启动日志、诊断、错误信息只允许出现变量名与指纹 / 存在性，不打印值；`secret=true` 的 registry 条目禁止 default。配置测试显式断言密钥不出现在摘要中（既有 `auth-runtime-summary.spec` / `metrics.spec` 保留）。
4. **模板校验**：任何改模板的 PR 跑 registry template spec；环境检查只读取 key 名 / 是否加密，不输出值，也不把 `env-local/` 或 `.env.keys` 内容写入日志 / 文档。

## 6. Phase 0 文件与测试记录

- 新增：`apps/server/libs/config/src/env-registry.ts`、
  `apps/server/libs/config/src/__tests__/env-registry.spec.ts`、
  `apps/server/apps/api/test/architecture/env-access.drift.spec.ts`、本计划。
- 修改：`validation.ts`、`process.d.ts`、`auth.config.ts`、`auth-enforce.ts`、`const/app/env.ts`、`const/app/auth.ts`、`const/app/cleanup.ts`、`client-policy.service.ts`、（删除）`client-policy.env.ts` 及 spec、`cache.service.ts`、`event-bus.config.ts`、`main.ts`、`schedule.composition.ts`、`bootstrap-task.module.ts`、`swagger.options.ts`、CLI 入口、三份 env 模板、相关配置 / 行为测试与 `auth-cleanup.drift.spec.ts`。`client-policy.service.spec.ts` 的并行改动（miniapp CAP / OPAQUE）已保留，仅适配 env 兜底移除部分。
- 未修改（并行持有）：`libs/auth/src/modules/policy-center/**`、`packages/platform-any/contract/src/policy-center.ts`、app_setting 迁移 / seed JSON、`libs/identity` opaque、miniapp 相关文件；文档侧边栏 / 计划索引由 2026-12-16 文档收口批次统一登记（已登记）。
- 验收命令（工作区已验证）：定向 vitest（config / const cleanup / client-policy / event-bus / architecture drift）、`pnpm --filter @walnut/server types:check`、lint / format（变更文件）。文档收口批次只做文档变更并运行文档门禁，不重跑完整服务端测试 / integration。
