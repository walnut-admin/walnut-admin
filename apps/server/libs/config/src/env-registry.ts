/**
 * 后端环境变量元数据注册表：登记验证 schema / ProcessEnv / 内部运行时 / 测试夹具的 env 与治理分类，
 * 并保留 retired 账本供漂移门禁核对；新增/删除 env 必须同步本表、validation、process.d.ts 与模板。
 * 安全约束：绝不记录密钥值；secret=true 条目没有 default。细节与交接见
 * apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md。
 * // LINK: apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md
 */

export type EnvGroup =
  | 'runtime'
  | 'http'
  | 'cache'
  | 'redis'
  | 'postgres'
  | 'oauth'
  | 'webauthn'
  | 'wechat'
  | 'auth-admission'
  | 'auth-session'
  | 'cap'
  | 'jwt'
  | 'crypto'
  | 'socket'
  | 'vendor'
  | 'email'
  | 'metrics'
  | 'bootstrap'
  | 'observability'
  | 'cleanup'
  | 'test'

export type EnvValueType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'enum'
  | 'csv'
  | 'url'
  | 'secret-string'
  | 'bcrypt-hash'
  | 'date'

/** 治理分类（对应计划文档 A/B/C/D；运行时只作元数据/门禁，不参与业务判定） */
export type EnvClassification =
  /** A：保留 env（部署 / 密钥 / bootstrap / 应急 / 测试） */
  | 'keep-env'
  /** B：嵌入代码 / 契约默认 / 不变量（不再作为公开 env） */
  | 'embed-default'
  /** C：迁移到 Policy Center 有界策略（过渡期保留内部 env 兜底或代码默认） */
  | 'policy-center'
  /** D：移除 / 重命名重复项 */
  | 'remove'

export type EnvLifecycle =
  /** 进入 EnvironmentVariables + process.d.ts，启动期校验 */
  | 'validated'
  /** 只在 process.d.ts / 进程启动期读取（如 NODE_ENV） */
  | 'process-only'
  /** 生产源码运行时读取的内部 env（不在公开 schema / 模板） */
  | 'internal'
  /** 由运行环境 / 工具链注入，不是部署配置面（如 npm_package_version） */
  | 'runtime-provided'
  /** 进程启动 / CLI 开关（脚本 cross-env 注入，not public .env） */
  | 'bootstrap'
  /** 仅测试 / e2e 夹具使用 */
  | 'test-only'

/** 在 env-encrypted/.env.* 模板中的期望落点 */
export type EnvTemplateMode =
  /** 三个模板都必须含该键 */
  | 'required'
  /** 只在生产模板必须含该键（如 AUTH_ADMISSION_MODE） */
  | 'production'
  /** 可选 / 注释文档；模板缺失不算失败（由计划文档登记为可选配置） */
  | 'optional'
  /** 不进入模板（内部 / 测试 / 运行期注入） */
  | 'none'

export interface IEnvRegistryEntry {
  name: string
  group: EnvGroup
  type: EnvValueType
  /** 是否含密钥 / 凭据：true 时不得记录 default，也不得在诊断中回显值 */
  secret: boolean
  /** 是否启动期必填（仅 validated 有意义） */
  required: boolean
  lifecycle: EnvLifecycle
  classification: EnvClassification
  template: EnvTemplateMode
  inValidation: boolean
  inProcessDts: boolean
  /** 非密钥默认值（密钥不填）；动态默认用文字写在 description */
  default?: string | number | boolean
  owner: string
  consumers: readonly string[]
  description: string
  /** 已登记 / 目标 Policy Center 策略族 */
  policyFamily?: string
}

export interface IRetiredEnvEntry {
  name: string
  /** 原分类（B/C/D） */
  classification: EnvClassification
  replacement: string
  /** 移除日期（YYYY-MM-DD） */
  removedAt: string
  reason: string
}

interface IEnvRegistryInput extends Partial<
  Omit<IEnvRegistryEntry, 'name' | 'group' | 'type' | 'description'>
> {
  name: string
  group: EnvGroup
  type: EnvValueType
  description: string
}

const GROUP_OWNERS: Readonly<Record<EnvGroup, string>> = {
  runtime: 'platform-runtime',
  http: 'platform-runtime',
  cache: 'platform-runtime',
  redis: 'platform-runtime',
  postgres: 'database-owner',
  oauth: 'auth-backend-owner',
  webauthn: 'auth-backend-owner',
  wechat: 'auth-backend-owner',
  'auth-admission': 'auth-backend-owner',
  'auth-session': 'auth-backend-owner',
  cap: 'security-owner',
  jwt: 'security-owner',
  crypto: 'security-owner',
  socket: 'platform-runtime',
  vendor: 'platform-runtime',
  email: 'platform-runtime',
  metrics: 'observability-owner',
  bootstrap: 'platform-runtime',
  observability: 'observability-owner',
  cleanup: 'auth-backend-owner',
  test: 'test-infra',
}

function defineEnv(input: IEnvRegistryInput): IEnvRegistryEntry {
  return Object.freeze({
    secret: false,
    required: false,
    lifecycle: 'validated',
    classification: 'keep-env',
    template: 'optional',
    inValidation: true,
    inProcessDts: true,
    owner: GROUP_OWNERS[input.group],
    consumers: [input.group],
    ...input,
  })
}

/** 必填部署变量（模板 required）的快捷构造：required=true / template='required' */
function requiredEnv(
  name: string,
  group: EnvGroup,
  type: EnvValueType,
  description: string,
  overrides: Partial<IEnvRegistryInput> = {},
): IEnvRegistryEntry {
  return defineEnv({
    name,
    group,
    type,
    description,
    required: true,
    template: 'required',
    ...overrides,
  })
}

/** 可选部署变量（validation 可选；模板可选 / 注释文档） */
function optionalEnv(
  name: string,
  group: EnvGroup,
  type: EnvValueType,
  description: string,
  overrides: Partial<IEnvRegistryInput> = {},
): IEnvRegistryEntry {
  return defineEnv({ name, group, type, description, ...overrides })
}

/** 内部运行时 env（不经 validation / ProcessEnv / 模板） */
function internalEnv(
  name: string,
  group: EnvGroup,
  type: EnvValueType,
  description: string,
  overrides: Partial<IEnvRegistryInput> = {},
): IEnvRegistryEntry {
  return defineEnv({
    name,
    group,
    type,
    description,
    lifecycle: 'internal',
    template: 'none',
    inValidation: false,
    inProcessDts: false,
    ...overrides,
  })
}

function testEnv(name: string, description: string, overrides: Partial<IEnvRegistryInput> = {}) {
  return defineEnv({
    name,
    group: 'test',
    type: 'string',
    description,
    lifecycle: 'test-only',
    template: 'none',
    inValidation: false,
    inProcessDts: false,
    ...overrides,
  })
}

export const ENV_REGISTRY: readonly IEnvRegistryEntry[] = Object.freeze([
  // ── A. runtime / HTTP / cache / Redis / Postgres ─────────────────────────────
  requiredEnv(
    'APP_API_PREFIX',
    'runtime',
    'string',
    'API 路由前缀（URI versioning prefix 的一部分）',
    {
      consumers: ['app.config', 'main.ts', 'swagger.options'],
    },
  ),
  requiredEnv('APP_API_VERSION', 'runtime', 'integer', '默认 API 版本号', {
    consumers: ['app.config', 'main.ts', 'swagger.options'],
  }),
  requiredEnv('APP_PORT', 'runtime', 'integer', 'HTTP 监听端口', {
    consumers: ['app.config', 'main.ts'],
  }),
  optionalEnv(
    'APP_TRUST_PROXY_HOPS',
    'http',
    'integer',
    'Express trust proxy 可信跳数（默认 1；直连填 0；禁止 true）',
    { default: 1, consumers: ['main.ts', 'middleware/ip'] },
  ),
  optionalEnv(
    'APP_CORS_ALLOW_ORIGINS',
    'http',
    'csv',
    'CORS 允许源覆盖（逗号分隔；缺省按 NODE_ENV 内置白名单 / 生产单源）',
    { consumers: ['middleware.config'] },
  ),
  requiredEnv('APP_THROTTLE_TTL', 'http', 'integer', '限流 tracker TTL（秒）', {
    consumers: ['app.config', 'throttle'],
  }),
  requiredEnv('APP_THROTTLE_LIMIT', 'http', 'integer', '限流窗口内最大请求数', {
    consumers: ['app.config', 'throttle'],
  }),
  requiredEnv('APP_CACHE_TTL', 'cache', 'integer', '默认缓存 TTL（毫秒；0 表示不过期）', {
    consumers: ['app.config', 'cache'],
  }),
  requiredEnv('APP_CACHE_MAX', 'cache', 'integer', '缓存最大条目数', {
    consumers: ['app.config', 'cache'],
  }),
  optionalEnv(
    'APP_CACHE_PREFIX',
    'cache',
    'string',
    'Redis 键前缀（默认 WALNUT_CACHE；集成测试设 run 前缀）',
    { default: 'WALNUT_CACHE', consumers: ['app.config', 'cache.service', 'event-bus'] },
  ),
  requiredEnv('APP_I18N_FALLBACK', 'runtime', 'string', 'i18n 回退语言', {
    consumers: ['app.config'],
  }),
  requiredEnv('APP_COOKIE_SECRET', 'runtime', 'secret-string', 'cookie 签名密钥', {
    secret: true,
    consumers: ['app.config', 'cookie'],
  }),
  requiredEnv('APP_SESSION_SECRET', 'runtime', 'secret-string', 'session 密钥', {
    secret: true,
    consumers: ['app.config', 'middleware'],
  }),
  requiredEnv('APP_NAME', 'runtime', 'string', '应用名（OPAQUE 标识 server 的一部分）', {
    consumers: ['app.config'],
  }),
  requiredEnv('APP_REDIS_HOST', 'redis', 'string', 'Redis 主机', {
    consumers: ['app.config', 'redis'],
  }),
  requiredEnv('APP_REDIS_PORT', 'redis', 'integer', 'Redis 端口', {
    consumers: ['app.config', 'redis'],
  }),
  requiredEnv('APP_REDIS_PASS', 'redis', 'secret-string', 'Redis 密码', {
    secret: true,
    consumers: ['app.config', 'redis'],
  }),
  optionalEnv(
    'APP_REDIS_DB',
    'redis',
    'integer',
    'Redis 逻辑库 index（默认 0；集成测试用 1~15 隔离）',
    { default: 0, consumers: ['app.config', 'redis'] },
  ),
  requiredEnv('DATABASE_PG_HOST', 'postgres', 'string', 'PostgreSQL 主机', {
    consumers: ['pg.config', 'data-source.cli'],
  }),
  requiredEnv('DATABASE_PG_PORT', 'postgres', 'integer', 'PostgreSQL 端口', {
    consumers: ['pg.config', 'data-source.cli'],
  }),
  requiredEnv('DATABASE_PG_USER', 'postgres', 'string', 'PostgreSQL 管理 / DDL 角色', {
    consumers: ['pg.config', 'data-source.cli'],
  }),
  requiredEnv('DATABASE_PG_PASS', 'postgres', 'secret-string', 'PostgreSQL 管理角色密码', {
    secret: true,
    consumers: ['pg.config', 'data-source.cli'],
  }),
  requiredEnv('DATABASE_PG_NAME', 'postgres', 'string', 'PostgreSQL 数据库名', {
    consumers: ['pg.config', 'data-source.cli'],
  }),
  requiredEnv(
    'DATABASE_PG_APP_USER',
    'postgres',
    'string',
    'RLS 运行时角色（NOSUPERUSER NOBYPASSRLS；不得回退管理角色）',
    { consumers: ['pg.config', 'validation'] },
  ),
  requiredEnv('DATABASE_PG_APP_PASS', 'postgres', 'secret-string', 'RLS 运行时角色密码', {
    secret: true,
    consumers: ['pg.config', 'validation'],
  }),

  // ── A. 认证通道 / 外部提供方 ────────────────────────────────────────────────
  requiredEnv('AUTH_GITHUB_CLIENTID', 'oauth', 'string', 'GitHub OAuth client id', {
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_GITHUB_CLIENTSECRET', 'oauth', 'secret-string', 'GitHub OAuth client secret', {
    secret: true,
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_GITHUB_CALLBACK', 'oauth', 'url', 'GitHub OAuth 回调 URL', {
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_GITEE_CLIENTID', 'oauth', 'string', 'Gitee OAuth client id', {
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_GITEE_CLIENTSECRET', 'oauth', 'secret-string', 'Gitee OAuth client secret', {
    secret: true,
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_GITEE_CALLBACK', 'oauth', 'url', 'Gitee OAuth 回调 URL', {
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_GOOGLE_CLIENTID', 'oauth', 'string', 'Google OAuth client id', {
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_WEBAUTHN_RPID', 'webauthn', 'string', 'WebAuthn Relying Party ID', {
    consumers: ['auth.config'],
  }),
  requiredEnv('AUTH_WEBAUTHN_ORIGIN', 'webauthn', 'url', 'WebAuthn 允许源', {
    consumers: ['auth.config'],
  }),
  optionalEnv('WECHAT_MINIAPP_APPID', 'wechat', 'string', '小程序 AppID（缺失则微信通道不可用）', {
    consumers: ['auth.config', 'wechat-api'],
  }),
  optionalEnv('WECHAT_MINIAPP_SECRET', 'wechat', 'secret-string', '小程序 AppSecret', {
    secret: true,
    consumers: ['auth.config', 'wechat-api'],
  }),
  optionalEnv(
    'WECHAT_MINIAPP_API_BASE_URL',
    'wechat',
    'url',
    '微信 API base URL（默认 https://api.weixin.qq.com）',
    { default: 'https://api.weixin.qq.com', consumers: ['auth.config', 'wechat-api'] },
  ),
  optionalEnv('WECHAT_MINIAPP_TIMEOUT_MS', 'wechat', 'integer', '微信 API 超时毫秒（默认 5000）', {
    default: 5000,
    consumers: ['auth.config', 'wechat-api'],
  }),
  optionalEnv(
    'AUTH_PASSWORD_BREACH_API_BASE',
    'oauth',
    'url',
    '口令泄露库 range API base（缺省禁用远端，仅本地弱口令语料）',
    { consumers: ['password-strength.service'] },
  ),
  optionalEnv(
    'DESKTOP_SUMMARY_PRIVATE_KEY',
    'auth-session',
    'secret-string',
    '桌面端摘要签名私钥（Ed25519 PKCS#8 DER base64url；缺失关闭设备 intent）',
    { secret: true, consumers: ['auth.config', 'login-intent.summary.service'] },
  ),

  // ── A. 准入 / 应急开关 / 清单闸 ─────────────────────────────────────────────
  optionalEnv(
    'AUTH_ADMISSION_MODE',
    'auth-admission',
    'enum',
    '唯一路由准入开关：observe（默认）/ entry / all / default-deny',
    { template: 'production', consumers: ['auth-enforce', 'realm.guard', 'auth-policy'] },
  ),
  optionalEnv(
    'AUTH_ALLOW_OBSERVE_IN_PROD',
    'auth-admission',
    'boolean',
    '生产显式豁免 observe / entry 启动闸（仅 1/true；限时观察 / 回滚 / 过渡窗口）',
    { consumers: ['auth-enforce', 'validation'] },
  ),
  optionalEnv(
    'AUTH_ADMISSION_COVERAGE_MANIFEST',
    'auth-admission',
    'string',
    '生产 all / default-deny 准入覆盖清单路径（auth:manifest 生成）',
    { template: 'production', consumers: ['auth-enforce', 'validation'] },
  ),
  optionalEnv(
    'AUTH_ADMISSION_MANIFEST_ALLOW_STALE',
    'auth-admission',
    'boolean',
    '临时跳过清单 sourceDigest 校验（必须同时给到期日）',
    { consumers: ['auth-enforce'] },
  ),
  optionalEnv(
    'AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL',
    'auth-admission',
    'date',
    'allow-stale 到期日（严格 YYYY-MM-DD，UTC 日终）',
    { consumers: ['auth-enforce'] },
  ),

  // ── A. JWT / 加密根密钥 ──────────────────────────────────────────────────────
  requiredEnv(
    'JWT_ACCESS_TOKEN_SECRET',
    'jwt',
    'secret-string',
    'JWT access token 签名密钥（>=32 字符）',
    {
      secret: true,
      consumers: ['jwt.config', 'jwt-key-ring'],
    },
  ),
  requiredEnv('JWT_ACCESS_TOKEN_EXPIRE', 'jwt', 'integer', 'JWT access token 过期秒数', {
    consumers: ['jwt.config'],
  }),
  optionalEnv('JWT_ACCESS_TOKEN_KID', 'jwt', 'string', 'AT key ring 当前 kid（缺省 default）', {
    consumers: ['jwt.config', 'jwt-key-ring'],
  }),
  optionalEnv(
    'JWT_ACCESS_TOKEN_PREVIOUS_KEYS',
    'jwt',
    'secret-string',
    'AT 历史 key（kid:secret;kid:secret）',
    { secret: true, consumers: ['jwt.config', 'jwt-key-ring'] },
  ),
  requiredEnv(
    'JWT_REFRESH_TOKEN_SECRET',
    'jwt',
    'secret-string',
    'JWT refresh token 签名密钥（>=32 字符）',
    {
      secret: true,
      consumers: ['jwt.config', 'jwt-key-ring'],
    },
  ),
  requiredEnv('JWT_REFRESH_TOKEN_EXPIRE', 'jwt', 'integer', 'JWT refresh token 过期秒数', {
    consumers: ['jwt.config'],
  }),
  optionalEnv('JWT_REFRESH_TOKEN_KID', 'jwt', 'string', 'RT key ring 当前 kid（缺省 default）', {
    consumers: ['jwt.config', 'jwt-key-ring'],
  }),
  optionalEnv(
    'JWT_REFRESH_TOKEN_PREVIOUS_KEYS',
    'jwt',
    'secret-string',
    'RT 历史 key（kid:secret;kid:secret）',
    { secret: true, consumers: ['jwt.config', 'jwt-key-ring'] },
  ),
  requiredEnv(
    'AUTH_OPAQUE_SECRET',
    'crypto',
    'secret-string',
    'OPAQUE serverSetup 密钥（>=32 字符；部署后勿改）',
    { secret: true, consumers: ['jwt.config', 'opaque'] },
  ),
  requiredEnv('MFA_ENCRYPTION_KEY', 'crypto', 'secret-string', 'MFA 数据加密根密钥（部署后勿改）', {
    secret: true,
    consumers: ['crypto.config'],
  }),
  requiredEnv(
    'RT_ENCRYPTION_KEY',
    'crypto',
    'secret-string',
    'refresh token 加密根密钥（部署后勿改）',
    {
      secret: true,
      consumers: ['crypto.config'],
    },
  ),
  requiredEnv(
    'USER_ID_ENCRYPTION_KEY',
    'crypto',
    'secret-string',
    '用户身份标识加密根密钥（部署后勿改）',
    { secret: true, consumers: ['crypto.config'] },
  ),
  requiredEnv('USER_ID_HASH_SALT', 'crypto', 'secret-string', '用户身份标识哈希盐（部署后勿改）', {
    secret: true,
    consumers: ['crypto.config'],
  }),

  // ── A. Socket / 厂商 / 邮件 / Metrics ───────────────────────────────────────
  requiredEnv('SOCKET_SERVER_PORT', 'socket', 'integer', 'Socket.IO 端口', {
    consumers: ['socket.config', 'socket.adapter'],
  }),
  requiredEnv('SOCKET_SERVER_PATH', 'socket', 'string', 'Socket.IO path', {
    consumers: ['socket.config', 'socket.adapter'],
  }),
  requiredEnv('SOCKET_SERVER_ORIGIN', 'socket', 'string', 'Socket.IO 允许 origin', {
    consumers: ['socket.config', 'socket.adapter'],
  }),
  optionalEnv('SOCKET_ADMIN_UI_USER', 'socket', 'string', 'socket.io Admin UI 用户名（可选对）', {
    consumers: ['socket.gateway'],
  }),
  optionalEnv(
    'SOCKET_ADMIN_UI_PASSWORD',
    'socket',
    'bcrypt-hash',
    'socket.io Admin UI 密码（必须 bcrypt hash；与 USER 同时配置才挂载）',
    { secret: true, consumers: ['socket.gateway'] },
  ),
  requiredEnv('VENDOR_KEYS_BAIDU', 'vendor', 'secret-string', '百度位置服务 AK', {
    secret: true,
    consumers: ['vendor.config'],
  }),
  requiredEnv('EMAIL_HOST', 'email', 'string', 'SMTP 主机', { consumers: ['email.config'] }),
  requiredEnv('EMAIL_PORT', 'email', 'integer', 'SMTP 端口', { consumers: ['email.config'] }),
  requiredEnv('EMAIL_AUTH_USER', 'email', 'string', 'SMTP 认证用户', {
    consumers: ['email.config'],
  }),
  requiredEnv('EMAIL_AUTH_PASS', 'email', 'secret-string', 'SMTP 认证密码', {
    secret: true,
    consumers: ['email.config'],
  }),
  requiredEnv('EMAIL_FROM_ADDRESS', 'email', 'string', '发件人地址', {
    consumers: ['email.config'],
  }),
  requiredEnv('EMAIL_FROM_NAME', 'email', 'string', '发件人名称', { consumers: ['email.config'] }),
  requiredEnv('VENDOR_KEYS_ALI_OSS_REGION', 'vendor', 'string', '阿里云 OSS 区域', {
    consumers: ['vendor.config'],
  }),
  requiredEnv('VENDOR_KEYS_ALI_OSS_BUCKET', 'vendor', 'string', '阿里云 OSS bucket', {
    consumers: ['vendor.config'],
  }),
  requiredEnv('VENDOR_KEYS_ALI_OSS_ID', 'vendor', 'secret-string', '阿里云 OSS AccessKey ID', {
    secret: true,
    consumers: ['vendor.config'],
  }),
  requiredEnv(
    'VENDOR_KEYS_ALI_OSS_SECRET',
    'vendor',
    'secret-string',
    '阿里云 OSS AccessKey Secret',
    {
      secret: true,
      consumers: ['vendor.config'],
    },
  ),
  requiredEnv('VENDOR_KEYS_ALI_OSS_ENDPOINT', 'vendor', 'string', '阿里云 OSS endpoint', {
    consumers: ['vendor.config'],
  }),
  requiredEnv('VENDOR_KEYS_ALI_OSS_ROLE_ARN', 'vendor', 'string', 'STS 角色 ARN', {
    consumers: ['vendor.config'],
  }),
  requiredEnv('VENDOR_KEYS_ALI_OSS_ROLE_SESSION_NAME', 'vendor', 'string', 'STS 会话名', {
    consumers: ['vendor.config'],
  }),
  optionalEnv(
    'AUTH_CAP_TOKEN_STORE',
    'cap',
    'enum',
    'CAP token 存储模式：file（默认，单实例）/ redis（共享 Redis，多副本必须；fail-closed）',
    {
      default: 'file',
      consumers: ['security/cap/cap.service', 'security/cap/cap.storage'],
    },
  ),
  optionalEnv(
    'METRICS_ENABLED',
    'metrics',
    'boolean',
    '/internal/metrics 开关（默认关闭；脏值启动失败）',
    { default: false, consumers: ['metrics', 'app.config'] },
  ),
  optionalEnv(
    'METRICS_TOKEN',
    'metrics',
    'secret-string',
    'metrics Bearer 抓取凭据（启用时必填且 >=32 字符）',
    { secret: true, consumers: ['metrics', 'validation'] },
  ),
  optionalEnv(
    'SIGN_V2_MODE',
    'crypto',
    'enum',
    'Sign v2 版本模式：required（默认，全量 v2，v1 sunset）/ dual（高敏清单强制 v2，其余双读）/ observe（双读不强制）/ off（仅 v1，回滚）',
    {
      default: 'required',
      consumers: ['app.config', 'security/sign/sign-v2', 'guards/sign.guard'],
    },
  ),
  optionalEnv(
    'SIGN_V2_REQUIRED_PATHS',
    'crypto',
    'csv',
    'dual 模式的 required-v2 高敏端点清单覆盖（逗号分隔业务路径，`*` 通配；缺省用内置清单）',
    { consumers: ['app.config', 'security/sign/sign-v2', 'guards/sign.guard'] },
  ),
  optionalEnv(
    'SIGN_V2_SHADOW_SAMPLE_RATE',
    'crypto',
    'number',
    '影子采样率 0..1：对 v1 请求做非阻塞的 v2 前置条件就绪度采样（默认 0 关闭）',
    { default: 0, consumers: ['app.config', 'guards/sign.guard'] },
  ),
  optionalEnv(
    'SIGN_V3_MODE',
    'crypto',
    'enum',
    'Sign v3（每会话 P-256）灰度模式：off（默认，拒 v3 40129）/ observe（接受 v3，recommended=2）/ prefer（recommended=3，v2 仍接受）/ required（已认证只收 v3，v2→40125）',
    {
      default: 'off',
      consumers: ['app.config', 'const/app/sign-v3', 'guards/sign.guard', 'session-key'],
    },
  ),

  // ── A/B. 进程环境 / 内部运行时变量（不在公开 validation / 模板） ──────────────
  defineEnv({
    name: 'NODE_ENV',
    group: 'bootstrap',
    type: 'enum',
    description: '运行环境（development / stage / production；脚本 cross-env 注入）',
    lifecycle: 'process-only',
    template: 'none',
    inValidation: false,
    inProcessDts: true,
    consumers: ['config.module', 'const/app/env'],
  }),
  internalEnv(
    'AUTH_EVENT_BUS_ENABLED',
    'observability',
    'boolean',
    '跨实例事件总线应急回滚开关（false 退化为进程内事件；默认 true）',
    { default: true, consumers: ['event-bus.config', 'event-bus.service'] },
  ),
  defineEnv({
    name: 'HOSTNAME',
    group: 'observability',
    type: 'string',
    description: 'OS 主机名（事件总线实例标识的自动来源；无则 os.hostname() / randomUUID）',
    lifecycle: 'runtime-provided',
    template: 'none',
    inValidation: false,
    inProcessDts: false,
    consumers: ['event-bus.config'],
  }),
  defineEnv({
    name: 'npm_package_version',
    group: 'bootstrap',
    type: 'string',
    description: 'pnpm script 注入的包版本（Swagger / openapi 导出使用）',
    lifecycle: 'runtime-provided',
    template: 'none',
    inValidation: false,
    inProcessDts: false,
    consumers: ['swagger.options', 'export-openapi'],
  }),
  defineEnv({
    name: 'WORKER_STANDALONE',
    group: 'bootstrap',
    type: 'boolean',
    description:
      '进程级启动开关：独立 worker 存在时 api 让出 cron / bootstrap（脚本注入，不进 .env）',
    lifecycle: 'bootstrap',
    template: 'none',
    inValidation: false,
    inProcessDts: false,
    consumers: ['schedule.composition', 'bootstrap-task.module', 'worker.module'],
  }),
  defineEnv({
    name: 'WALNUT_ADMIN_BOOTSTRAP_TASKS',
    group: 'bootstrap',
    type: 'enum',
    description: '进程级 CLI 开关：off 跳过启动 bootstrap 任务（openapi / 维护 CLI 注入）',
    lifecycle: 'bootstrap',
    template: 'none',
    inValidation: false,
    inProcessDts: false,
    consumers: ['bootstrap-task.module', 'cli/auth-session-maintenance'],
  }),

  // ── 测试 / e2e 夹具（不进运行时 schema 与模板） ──────────────────────────────
  testEnv('TEST_DATA', '集成测试数据模式（real 时只跑真实数据只读 suite）', {
    consumers: ['vitest.config.integration', 'integration/global-setup'],
  }),
  testEnv('SERVER_E2E_VERBOSE', '真实 server e2e 详细输出开关（1 开启）', {
    consumers: ['server-e2e/global-setup'],
  }),
  testEnv('SERVER_E2E_AUTH_ADMISSION_MODE', '真实 server e2e 注入的准入模式输入', {
    type: 'enum',
    consumers: ['server-e2e/helpers/const'],
  }),
  testEnv('WALNUT_IT_RUN_ID', '集成测试每轮 run 身份（globalSetup 写入）', {
    consumers: ['integration/helpers/account-matrix'],
  }),
  testEnv('WALNUT_IT_DATABASE_NAME', '集成测试每轮独立数据库名（globalSetup 写入）', {
    consumers: ['integration/helpers/integration.const'],
  }),
  testEnv('WECHAT_MINIAPP_SMOKE', '小程序微信通道 smoke 开关（1 开启）', {
    consumers: ['smoke/wechat-credentials.smoke'],
  }),
])

export const ENV_ENTRY_BY_NAME: ReadonlyMap<string, IEnvRegistryEntry> = new Map(
  ENV_REGISTRY.map((entry) => [entry.name, entry]),
)

export const VALIDATED_ENV_NAMES: readonly string[] = Object.freeze(
  ENV_REGISTRY.filter((entry) => entry.inValidation).map((entry) => entry.name),
)

export const PROCESS_DTS_ENV_NAMES: readonly string[] = Object.freeze(
  ENV_REGISTRY.filter((entry) => entry.inProcessDts).map((entry) => entry.name),
)

export const TEMPLATE_REQUIRED_ENV_NAMES: readonly string[] = Object.freeze(
  ENV_REGISTRY.filter((entry) => entry.template === 'required').map((entry) => entry.name),
)

export const TEMPLATE_PRODUCTION_ENV_NAMES: readonly string[] = Object.freeze(
  ENV_REGISTRY.filter((entry) => entry.template === 'production').map((entry) => entry.name),
)

/** 已移除的废弃 / 重复 env：只作历史账本与漂移门禁，不再被读取 */
export const RETIRED_ENV_REGISTRY: readonly IRetiredEnvEntry[] = Object.freeze([
  {
    name: 'AUTH_REALM_ENFORCE',
    classification: 'remove',
    replacement: 'AUTH_ADMISSION_MODE',
    removedAt: '2026-12-16',
    reason: 'K6 已删除的 R1 旧开关；所有判定只看 AUTH_ADMISSION_MODE。',
  },
  {
    name: 'AUTH_CLIENT_ENFORCE',
    classification: 'remove',
    replacement: 'AUTH_ADMISSION_MODE',
    removedAt: '2026-12-16',
    reason: 'K6 已删除的 R1 旧开关；身份一致性恒 enforce，不再有第二套开关。',
  },
  {
    name: 'AUTH_ADMISSION_OBLIGATIONS',
    classification: 'remove',
    replacement: 'AUTH_ADMISSION_MODE',
    removedAt: '2026-12-16',
    reason: 'K6 已删除的过渡 obligations 模式。',
  },
  {
    name: 'AUTH_CLIENT_ALLOW_CONCURRENT',
    classification: 'policy-center',
    replacement: 'auth_client_policy row / Policy Center auth.client-policy',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / 契约默认重复；行值 > 契约 / Policy Center 默认。',
  },
  {
    name: 'AUTH_CLIENT_SHARE_TOKEN',
    classification: 'policy-center',
    replacement: 'auth_client_policy row / Policy Center auth.client-policy',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / 契约默认重复。',
  },
  {
    name: 'AUTH_CLIENT_MAX_SESSIONS',
    classification: 'policy-center',
    replacement: 'auth_client_policy.max_sessions / createDefaultClientPolicy',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / 契约默认（5）重复。',
  },
  {
    name: 'AUTH_CLIENT_ON_NEW_LOGIN',
    classification: 'policy-center',
    replacement: 'auth_client_policy.on_new_login / createDefaultClientPolicy',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / 契约默认（reject）重复。',
  },
  {
    name: 'AUTH_CLIENT_REPLACE_SCOPE',
    classification: 'policy-center',
    replacement: 'auth_client_policy.replace_scope / createDefaultClientPolicy',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / 契约默认（same_client）重复。',
  },
  {
    name: 'AUTH_CLIENT_REQUIRE_DEVICE',
    classification: 'policy-center',
    replacement: 'auth_client_policy.require_device / REALM_POLICY',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / realm 安全下限重复。',
  },
  {
    name: 'AUTH_CLIENT_REQUIRE_SIGN',
    classification: 'policy-center',
    replacement: 'auth_client_policy.require_sign / REALM_POLICY',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / realm 安全下限重复。',
  },
  {
    name: 'AUTH_CLIENT_REQUIRE_CAP',
    classification: 'policy-center',
    replacement: 'auth_client_policy.require_cap / CLIENT_CAPABILITIES',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / 载体能力默认重复。',
  },
  {
    name: 'AUTH_CLIENT_REQUIRE_MFA',
    classification: 'policy-center',
    replacement: 'auth_client_policy.require_mfa / REALM_POLICY',
    removedAt: '2026-12-16',
    reason: '端级策略 env 兜底与 DB 行 / realm 安全下限重复。',
  },
  {
    name: 'AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN',
    classification: 'policy-center',
    replacement: 'REALM_POLICY.admin.defaultSessionTtlSeconds / auth_client_policy',
    removedAt: '2026-12-16',
    reason: '契约 REALM_POLICY 已有 7 天默认；行值可覆盖。',
  },
  {
    name: 'AUTH_DEFAULT_ABSOLUTE_TTL_APP',
    classification: 'policy-center',
    replacement: 'REALM_POLICY.app.defaultSessionTtlSeconds / auth_client_policy',
    removedAt: '2026-12-16',
    reason: '契约 REALM_POLICY 已有 30 天默认；行值可覆盖。',
  },
  {
    name: 'AUTH_RT_REUSE_GRACE_SECONDS',
    classification: 'embed-default',
    replacement: 'Policy Center auth.session.runtime.reuseGraceSeconds (default 10)',
    removedAt: '2026-12-16',
    reason:
      '安全默认值固定 10 秒；运行时调整由 Policy Center auth.session.runtime 有界策略覆盖（observe 不生效）。',
  },
  {
    name: 'AUTH_DEVICE_TRUST_DAYS',
    classification: 'embed-default',
    replacement: 'Policy Center auth.session.runtime.deviceTrustDays (default 30)',
    removedAt: '2026-12-16',
    reason:
      '默认值固定 30 天；运行时调整由 Policy Center auth.session.runtime 有界策略覆盖（observe 不生效）。',
  },
  {
    name: 'AUTH_RT_RETENTION_DAYS',
    classification: 'policy-center',
    replacement: 'Policy Center auth.cleanup.retention.rtRetentionDays (default 7)',
    removedAt: '2026-12-16',
    reason: 'Phase 1：清理任务接入 Policy Center；过渡内部 env 下线，失败回落代码默认 7 天。',
  },
  {
    name: 'AUTH_LOG_RETENTION_DAYS',
    classification: 'policy-center',
    replacement: 'Policy Center auth.cleanup.retention.logRetentionDays (default 180)',
    removedAt: '2026-12-16',
    reason: 'Phase 1：清理任务接入 Policy Center；过渡内部 env 下线，失败回落代码默认 180 天。',
  },
  {
    name: 'AUTH_CLEANUP_DRY_RUN',
    classification: 'policy-center',
    replacement: 'Policy Center auth.cleanup.retention.dryRun (default false)',
    removedAt: '2026-12-16',
    reason: 'Phase 1：清理任务接入 Policy Center；过渡内部 env 下线，失败回落代码默认 false。',
  },
  {
    name: 'AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS',
    classification: 'policy-center',
    replacement: 'Policy Center auth.event-bus.tunables.publishTimeoutMs (default 500)',
    removedAt: '2026-12-16',
    reason: 'Phase 2：事件总线运行期调参迁入 Policy Center；代码常量保留 fail-closed 默认。',
  },
  {
    name: 'AUTH_SOCKET_RECONCILE_INTERVAL_MS',
    classification: 'policy-center',
    replacement: 'Policy Center auth.event-bus.tunables.socketReconcileIntervalMs (default 60000)',
    removedAt: '2026-12-16',
    reason: 'Phase 2：socket reconcile 周期迁入 Policy Center；代码常量保留 fail-closed 默认。',
  },
  {
    name: 'AUTH_EVENT_BUS_CHANNEL',
    classification: 'embed-default',
    replacement: 'derived from APP_CACHE_PREFIX + _AUTH_EVENTS_V1',
    removedAt: '2026-12-16',
    reason: 'Phase 2：通道名由 APP_CACHE_PREFIX 派生，不再保留独立覆盖 env。',
  },
  {
    name: 'INSTANCE_ID',
    classification: 'embed-default',
    replacement: 'auto-generated HOSTNAME / os.hostname() / randomUUID()',
    removedAt: '2026-12-16',
    reason: 'Phase 2：实例标识自动生成并在启动摘要打印；独立覆盖 env 下线。',
  },
  {
    name: 'APP_INSTANCE_ROLE',
    classification: 'embed-default',
    replacement: 'derived from process entry (api / worker / cli)',
    removedAt: '2026-12-16',
    reason: 'Phase 2：实例角色按进程入口派生，不再需要部署 env。',
  },
])

export const RETIRED_ENV_NAMES: ReadonlySet<string> = new Set(
  RETIRED_ENV_REGISTRY.map((entry) => entry.name),
)

export function getEnvEntry(name: string): IEnvRegistryEntry | undefined {
  return ENV_ENTRY_BY_NAME.get(name)
}
