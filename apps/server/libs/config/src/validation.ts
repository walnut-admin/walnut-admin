import { plainToClass, Transform } from 'class-transformer'
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Min,
  MinLength,
  validateSync,
} from 'class-validator'
import {
  assertAuthAdmissionCoverageManifest,
  assertAuthEnforceEnv,
  assertAuthObserveAllowedInProd,
} from './utils/auth-enforce'
import { assertJwtKeyRingEnv, WALNUT_JWT_KID_PATTERN } from './utils/jwt-key-ring'
import { assertMetricsEnv } from './utils/metrics'
import { assertWalnutPgAppBootstrapPassword } from './utils/pg-app-password'

/** 供测试与调用方复用同一解析口径（真源在 utils/auth-enforce.ts） */
export { assertAuthEnforceEnv, assertAuthObserveAllowedInProd } from './utils/auth-enforce'

/**
 * F-42：密钥类 env 的**最小长度**下限（字符数）。
 * 为什么必须有下限：这 7 个值此前只有 `@IsString()` —— 一个 `"1"` 也能启动成功。
 * 它们全部是密码学根材料（对称签名密钥 / 数据加密根 / OPAQUE serverSetup），长度是唯一的「常识底线」可机械校验项：太短意味着可暴力枚举、或根本不是随机生成出来的密钥（手敲的短串、占位符）。
 * 口径（32 字符 = 32 字节在常见编码下的保守下限）：
 * hex 编码的 32 字节 = 64 字符；
 * base64 编码的 32 字节 = 44 字符（带 padding，去掉 `=` 是 43）；
 * 取 32 是**下限**而不是目标值 —— 它挡的是「短到不可能是随机密钥」的值，不校验编码形式（历史值里既有 base64、也有 hex 与 dotenvx 生成的随机串，编码形式不是本仓库能统一的口径）。
 * 不会自伤（核对 `apps/server/env-local/`，dev / stage / production 三份）：MFA/RT/DEVICE_ID/USER_ID 四个加密根 = 44 字符（正好 base64(32B)），AUTH_OPAQUE_SECRET =171 字符（`opaque.server.createSetup()` 的固定长度），stage/prod 的 JWT 两个 secret =128 字符；**最短的是 dev 的 JWT_REFRESH_TOKEN_SECRET = 38 字符**，仍在 32 之上。
 */
const SECRET_MIN_LENGTH = 32

/** 每条消息都点名变量名 —— 类校验器的通用文案只列属性名，排障时看不出该去改哪个 env */
function SECRET_MIN_LENGTH_MESSAGE(name: string) {
  return `${name} 长度不足：最小 ${SECRET_MIN_LENGTH} 字符（32 字节密钥的 base64/hex 保守下限，见 validation.ts 顶部注释）`
}

/**
 * 可选数值 env 的统一转换：空串视同未配置，数字字符串转 number，非数字原样留给 IsInt 报错。
 * 显式 Transform 的理由同 APP_TRUST_PROXY_HOPS：不依赖 design:type 元数据（SWC / vitest 两条链路行为一致）。
 */
function toOptionalNumber(value: unknown): number | unknown {
  if (value === undefined || value === null || value === '') return undefined

  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : value
}

/** 可选枚举 / 布尔类字符串：去首尾空白 + 小写；空串视同未配置 */
function toOptionalNormalizedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return value as string | undefined

  const normalized = value.trim().toLowerCase()
  return normalized === '' ? undefined : normalized
}

export class EnvironmentVariables {
  @IsString()
  APP_API_PREFIX: string

  @IsNumber()
  APP_API_VERSION: number

  @IsNumber()
  APP_PORT: number

  /**
   * 反向代理可信跳数（Express app.set('trust proxy', n)，F-11）。
   * **可选，默认 1** —— 默认值对应 docker 单层 nginx：deploy/docker-compose.yml 只发布 80/443，容器内 nginx 以 $remote_addr **覆写** X-Forwarded-For / X-Real-IP（见 deploy/nginx/conf.d/api.conf:50-57），应用前面恰好一跳代理。
   * 为什么不允许 trust proxy = true：那等于信任任意长度的代理跳，客户端自带 X-Forwarded-For 即可伪造 req.ip / req.ips，而 IP 黑名单、限流 tracker、失败登录拉黑、设备 IP 变更跟踪、风控全部按 IP 维度判定（详见 main.ts 与 middleware/src/ip.middleware.ts 的同主题注释）。
   * 多层代理（如 CDN + LB + nginx）时按**真实跳数**填；直连部署（无代理）填 0，表示一律取 socket 对端地址。取值非整数/负数时 main.ts 回落为默认 1。
   * 为什么显式 `@Transform` 而不是只靠 enableImplicitConversion：隐式转换依赖装饰器元数据（design:type）—— nest build 的 SWC 配置里开了 decoratorMetadata，但 vitest / 其他非 tsc 链路不一定有；缺元数据时 '2' 会停在字符串形态被 IsInt 拒掉（等于启动失败）。显式转换让两条链路行为一致：数字字符串转 number，空串视同未配置（回落上面的默认 1），非数字原样留给 IsInt 报错。
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined

    const parsed = Number(value)
    // 非有限值原样返回：让 IsInt 把它当「不是整数」拒掉，而不是静默变成 NaN
    return Number.isFinite(parsed) ? parsed : value
  })
  @IsInt()
  APP_TRUST_PROXY_HOPS: number = 1

  /**
   * F-43：CORS 允许源覆盖（逗号分隔，**优先于**内置的 dev 白名单 / prod 单源）。
   *
   * 可选：不配置时按 NODE_ENV 取默认值（dev / stage = 127.0.0.1 与 localhost 的常用端口
   * 白名单，prod = https://www.<config.domain>）—— 见 middleware.config.ts 的
   * resolveAllowOrigin。**不要**在这里写 `*`：全站 cookie 认证 + credentials:true，
   * 通配源会被浏览器直接拒绝。
   */
  @IsOptional()
  @IsString()
  APP_CORS_ALLOW_ORIGINS: string

  @IsNumber()
  APP_THROTTLE_TTL: number

  @IsNumber()
  APP_THROTTLE_LIMIT: number

  @IsNumber()
  APP_CACHE_TTL: number

  @IsNumber()
  APP_CACHE_MAX: number

  /**
   * 可选：Redis 键前缀（默认 `WALNUT_CACHE`）。**生产不要改** —— 监控页/清理逻辑与
   * 既有部署的键空间都按这个前缀识别。集成测试设为 `WALNUT_CACHE_IT_<runId>`，
   * 让每轮键可辨认、可按前缀清理（APP_REDIS_DB 提供逻辑库隔离，这一层提供同库内隔离）。
   */
  @IsOptional()
  @IsString()
  APP_CACHE_PREFIX: string

  /**
   * `/internal/metrics` 开关（R3-B0）：`0/1/true/false`，默认关闭。
   * 脏值启动失败（与 `AUTH_ALLOW_OBSERVE_IN_PROD` 同口径），不静默回落。
   * 启用时 `METRICS_TOKEN` 的 >= 32 字符约束由 `assertMetricsEnv` 在启动期守住
   * （类校验器无法表达「仅当另一个字段为真时才必填」）。
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @IsIn(['0', '1', 'true', 'false'])
  METRICS_ENABLED: string

  /** Bearer 抓取凭据（启用时必填；只允许来自部署密钥 / CI Secret，不进仓库明文） */
  @IsOptional()
  @IsString()
  METRICS_TOKEN: string

  @IsString()
  APP_I18N_FALLBACK: string

  @IsString()
  APP_COOKIE_SECRET: string

  @IsString()
  APP_SESSION_SECRET: string

  @IsString()
  APP_NAME: string

  /* redis */
  @IsString()
  APP_REDIS_HOST: string

  @IsNumber()
  APP_REDIS_PORT: number

  @IsString()
  APP_REDIS_PASS: string

  /**
   * 可选：Redis 逻辑库 index（默认 0，生产行为不变）。
   *
   * 集成测试设为 15，把测试键与 dev 缓存（DB 0）分开 —— 配合 `APP_CACHE_PREFIX`
   * 的 run 前缀，清理只按前缀 SCAN，绝不 FLUSHDB。取值为 0~15（Redis 默认 databases 数）；
   * 只有测试会显式设置，部署环境不需要它。
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined

    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : value
  })
  @IsInt()
  APP_REDIS_DB: number

  /* postgres database relatives */
  @IsString()
  DATABASE_PG_HOST: string

  @IsNumber()
  DATABASE_PG_PORT: number

  @IsString()
  DATABASE_PG_USER: string

  @IsString()
  DATABASE_PG_PASS: string

  @IsString()
  DATABASE_PG_NAME: string

  /**
   * 数据权限三期：运行时连接角色（NOSUPERUSER NOBYPASSRLS，受 RLS 约束）。
   * **显式必填**（不允许回退管理角色 —— 回退会让 RLS 静默失效）。缺失时
   * `validateConfig` 会给出指向 `pnpm setup-env` 与迁移的明确报错。
   */
  @IsString()
  DATABASE_PG_APP_USER: string

  @IsString()
  DATABASE_PG_APP_PASS: string

  /* auth github */
  @IsString()
  AUTH_GITHUB_CLIENTID: string

  @IsString()
  AUTH_GITHUB_CLIENTSECRET: string

  @IsString()
  AUTH_GITHUB_CALLBACK: string

  /* auth gitee */
  @IsString()
  AUTH_GITEE_CLIENTID: string

  @IsString()
  AUTH_GITEE_CLIENTSECRET: string

  @IsString()
  AUTH_GITEE_CALLBACK: string

  /* auth google */
  @IsString()
  AUTH_GOOGLE_CLIENTID: string

  /* auth webauthn */
  @IsString()
  AUTH_WEBAUTHN_RPID: string

  @IsString()
  AUTH_WEBAUTHN_ORIGIN: string

  /**
   * 小程序微信通道（全部可选）。缺失时微信登录 / 绑定端点不可用（受控 50301），
   * 但服务照常启动 —— 没有小程序部署的环境不应因为少两个变量而启动失败。
   * `WECHAT_MINIAPP_SECRET` 只允许出现在 env-local / CI Secret / 运行环境变量。
   */
  @IsOptional()
  @IsString()
  WECHAT_MINIAPP_APPID: string

  @IsOptional()
  @IsString()
  WECHAT_MINIAPP_SECRET: string

  @IsOptional()
  @IsString()
  WECHAT_MINIAPP_API_BASE_URL: string

  @IsOptional()
  @IsString()
  WECHAT_MINIAPP_TIMEOUT_MS: string

  /**
   * 已信任设备保留天数（可选，默认 30）。旧实现硬编码在 user_device repo；
   * 这里显式接进启动校验，避免 `AUTH_DEVICE_TRUST_DAYS=abc` 静默变成 30 而无人知道。
   * 显式 Transform 的理由同 APP_TRUST_PROXY_HOPS：不依赖 design:type 元数据。
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined

    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : value
  })
  @IsInt()
  @Min(1)
  AUTH_DEVICE_TRUST_DAYS: number

  /**
   * 口令强度检查可选远端泄露库 range API base（如 https://api.pwnedpasswords.com/range）。
   * 缺省 / 空串 = 禁用远端，仅使用本地弱口令语料。只接受 http(s) base，路径由服务拼接 5 位前缀。
   */
  @IsOptional()
  @IsString()
  AUTH_PASSWORD_BREACH_API_BASE: string

  /**
   * 路由准入模式（K6 唯一准入开关）：`observe`（默认）/ `entry` / `all` / `default-deny`。
   * 解析口径的唯一真源是 `utils/auth-enforce.ts` 的 `readAuthAdmissionMode`。
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @IsIn(['observe', 'entry', 'all', 'default-deny'])
  AUTH_ADMISSION_MODE: string

  /** 生产显式豁免「AUTH_ADMISSION_MODE 未设置」的启动闸（1/true 才生效；临时观察窗口用） */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @IsIn(['0', '1', 'true', 'false'])
  AUTH_ALLOW_OBSERVE_IN_PROD: string

  /**
   * 生产 `all` / `default-deny` 的覆盖清单路径（`pnpm walnut auth:manifest` 生成）。
   * 缺文件 / 计数非零 / digest 不匹配由 `assertAuthAdmissionCoverageManifest` 拒绝启动。
   */
  @IsOptional()
  @IsString()
  AUTH_ADMISSION_COVERAGE_MANIFEST: string

  /** 只跳过「清单 sourceDigest == 当前代码」校验的临时豁免（1/true 才生效；必须带到期日） */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @IsIn(['0', '1', 'true', 'false'])
  AUTH_ADMISSION_MANIFEST_ALLOW_STALE: string

  /**
   * `AUTH_ADMISSION_MANIFEST_ALLOW_STALE` 的到期日：严格 `YYYY-MM-DD`（真实日历日期）。
   * 有效期到 UTC 当日日终；`ALLOW_STALE=1` 时缺省 / 过期都会让生产启动失败。
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: string

  /** 旧 jti 重放的宽限期（秒）：0 = 无宽限；负数 / 非数字启动失败 */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNumber(value))
  @IsInt()
  @Min(0)
  AUTH_RT_REUSE_GRACE_SECONDS: number

  /** DB 无策略行时的每端最大会话数兜底：0 合法（消费方按 >0 判断是否生效） */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNumber(value))
  @IsInt()
  @Min(0)
  AUTH_CLIENT_MAX_SESSIONS: number

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @IsIn(['reject', 'replace', 'allow'])
  AUTH_CLIENT_ON_NEW_LOGIN: string

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNormalizedString(value))
  @IsIn(['same_client', 'all_clients'])
  AUTH_CLIENT_REPLACE_SCOPE: string

  /** 绝对上限（秒）：admin 默认 7 天 / app 默认 30 天；0 合法（消费方按 >0 判断） */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNumber(value))
  @IsInt()
  @Min(0)
  AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN: number

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toOptionalNumber(value))
  @IsInt()
  @Min(0)
  AUTH_DEFAULT_ABSOLUTE_TTL_APP: number

  /* jwt secrets */
  @IsString()
  @MinLength(SECRET_MIN_LENGTH, { message: SECRET_MIN_LENGTH_MESSAGE('JWT_ACCESS_TOKEN_SECRET') })
  JWT_ACCESS_TOKEN_SECRET: string

  @IsNumber()
  JWT_ACCESS_TOKEN_EXPIRE: number

  /**
   * 2A key ring：当前 AT / RT 的 kid（可选，未设置 = `default`）。
   * 形态 / 重复 / current-vs-previous 互斥由 `assertJwtKeyRingEnv` 在类校验前判定
   * （类校验器无法表达「字符串列表里逐个解析」这类跨字段规则）。
   */
  @IsOptional()
  @IsString()
  @Matches(WALNUT_JWT_KID_PATTERN, {
    message: 'JWT_ACCESS_TOKEN_KID 只允许 [A-Za-z0-9_-]，长度 1–16',
  })
  JWT_ACCESS_TOKEN_KID: string

  /** 历史 AT key（`kid:secret;kid:secret`）；保留期口径见 R1 计划 §5.1 */
  @IsOptional()
  @IsString()
  JWT_ACCESS_TOKEN_PREVIOUS_KEYS: string

  @IsString()
  @MinLength(SECRET_MIN_LENGTH, { message: SECRET_MIN_LENGTH_MESSAGE('JWT_REFRESH_TOKEN_SECRET') })
  JWT_REFRESH_TOKEN_SECRET: string

  @IsNumber()
  JWT_REFRESH_TOKEN_EXPIRE: number

  @IsOptional()
  @IsString()
  @Matches(WALNUT_JWT_KID_PATTERN, {
    message: 'JWT_REFRESH_TOKEN_KID 只允许 [A-Za-z0-9_-]，长度 1–16',
  })
  JWT_REFRESH_TOKEN_KID: string

  @IsOptional()
  @IsString()
  JWT_REFRESH_TOKEN_PREVIOUS_KEYS: string

  /* auth opaque */
  @IsString()
  @MinLength(SECRET_MIN_LENGTH, { message: SECRET_MIN_LENGTH_MESSAGE('AUTH_OPAQUE_SECRET') })
  AUTH_OPAQUE_SECRET: string

  /* mfa encryption key, used for encrypting mfa code, do not change easily */
  @IsString()
  @MinLength(SECRET_MIN_LENGTH, { message: SECRET_MIN_LENGTH_MESSAGE('MFA_ENCRYPTION_KEY') })
  MFA_ENCRYPTION_KEY: string

  /* refresh token encryption key, used for encrypting refresh token, do not change easily */
  @IsString()
  @MinLength(SECRET_MIN_LENGTH, { message: SECRET_MIN_LENGTH_MESSAGE('RT_ENCRYPTION_KEY') })
  RT_ENCRYPTION_KEY: string

  /* user identity encryption key, used for encrypting user identity, do not change easily */
  @IsString()
  @MinLength(SECRET_MIN_LENGTH, { message: SECRET_MIN_LENGTH_MESSAGE('USER_ID_ENCRYPTION_KEY') })
  USER_ID_ENCRYPTION_KEY: string

  /* user identity hash salt, used for hashing user identity, do not change easily */
  @IsString()
  USER_ID_HASH_SALT: string

  /* socket config */
  @IsNumber()
  SOCKET_SERVER_PORT: number

  @IsString()
  SOCKET_SERVER_PATH: string

  @IsString()
  SOCKET_SERVER_ORIGIN: string

  /* socket admin ui（F-01）：**可选** —— 三个环境（dev / stage / production）均可不配；
     不配则 @socket.io/admin-ui **永不挂载**（fail-closed），不是配置缺失。两者同时配置才挂载。
     注意：@socket.io/admin-ui 0.5.1 只接受 **bcrypt hash** 作 password（明文会在
     instrument() 时被拒、启动即崩）—— 先定强口令（>= 8 位），再用
     bcryptjs.hash(强口令, 10) 生成 hash 填入 env。 */
  @IsOptional()
  @IsString()
  SOCKET_ADMIN_UI_USER: string

  @IsOptional()
  @IsString()
  @MinLength(8, {
    message: 'SOCKET_ADMIN_UI_PASSWORD 对应的强口令最少 8 位（admin UI 强口令下限）',
  })
  @Matches(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/, {
    message:
      'SOCKET_ADMIN_UI_PASSWORD 必须是 bcrypt hash（$2a/$2b/$2y 开头、共 60 位）' +
      '—— 用 bcryptjs.hash(强口令, 10) 生成；明文会被 @socket.io/admin-ui 启动拒绝',
  })
  SOCKET_ADMIN_UI_PASSWORD: string

  /* baidu ak */
  @IsString()
  VENDOR_KEYS_BAIDU: string

  /* email */
  @IsString()
  EMAIL_HOST: string

  @IsNumber()
  EMAIL_PORT: number

  @IsString()
  EMAIL_AUTH_USER: string

  @IsString()
  EMAIL_AUTH_PASS: string

  @IsString()
  EMAIL_FROM_ADDRESS: string

  @IsString()
  EMAIL_FROM_NAME: string

  /* ali oss */
  @IsString()
  VENDOR_KEYS_ALI_OSS_REGION: string

  @IsString()
  VENDOR_KEYS_ALI_OSS_BUCKET: string

  @IsString()
  VENDOR_KEYS_ALI_OSS_ID: string

  @IsString()
  VENDOR_KEYS_ALI_OSS_SECRET: string

  @IsString()
  VENDOR_KEYS_ALI_OSS_ENDPOINT: string

  @IsString()
  VENDOR_KEYS_ALI_OSS_ROLE_ARN: string

  @IsString()
  VENDOR_KEYS_ALI_OSS_ROLE_SESSION_NAME: string
}

export function validateConfig(config: Record<string, unknown>) {
  // 数据权限三期：运行时角色必须显式配置 —— 回退管理角色会让 RLS 静默失效。
  // 提前给出可执行的报错（类校验器的通用文案只列字段名，不指向修复步骤）。
  const appUser = config.DATABASE_PG_APP_USER
  const appPass = config.DATABASE_PG_APP_PASS

  if (
    typeof appUser !== 'string' ||
    appUser === '' ||
    typeof appPass !== 'string' ||
    appPass === ''
  ) {
    throw new Error(
      '[config] 缺少 DATABASE_PG_APP_USER / DATABASE_PG_APP_PASS（数据权限三期 RLS 运行时角色）。' +
        '请先执行 `pnpm setup-env` 解密 env-local；确认迁移 1793360000000-DataScopePhase3Rls ' +
        '已创建 walnut_app 角色，或按部署文档预建该角色并配置强密码。',
    )
  }

  // L5：dev 引导密码不得上 stage / production（缺失必填之外的第二道防呆）
  assertWalnutPgAppBootstrapPassword(
    typeof config.NODE_ENV === 'string' ? config.NODE_ENV : undefined,
    appPass,
  )

  // K6：只校验 `AUTH_ADMISSION_MODE`；旧开关被忽略（启动日志 warn，不失败）。
  // 先于类校验执行，错误信息点名 env 与合法值域（类校验器只列字段名）。
  assertAuthEnforceEnv(config)

  // 生产 fail-closed：AUTH_ADMISSION_MODE 为 observe（含未设置 / 显式 observe）时启动失败
  // （AUTH_ALLOW_OBSERVE_IN_PROD=1 是唯一显式豁免，仅临时观察 / 回滚窗口）。
  assertAuthObserveAllowedInProd(config)

  // 生产 all / default-deny：覆盖清单必须存在且零缺失（K6）。
  assertAuthAdmissionCoverageManifest(config)

  // 2A：JWT key ring 的跨字段规则（kid 形态 / 重复 / current 与 previous 互斥 /
  // previous secret 长度）也必须在启动时炸 —— 等到第一枚旧 token 验签失败太晚。
  assertJwtKeyRingEnv(config)

  // R3-B0：指标端点启用时 token 必须 >= 32 字符（缺失 / 过短 fail-closed）。
  // 错误信息只点名变量，不回显 token 值。
  assertMetricsEnv(config)

  const validatedConfig = plainToClass(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  })

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  })

  if (errors.length > 0) {
    throw new Error(errors.toString())
  }

  return validatedConfig
}
