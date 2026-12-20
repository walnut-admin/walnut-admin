import * as process from 'node:process'
import { registerAs } from '@nestjs/config'
import { buildMetricsConfig } from '../utils/metrics'

export default registerAs('app', () => ({
  name: process.env.APP_NAME,

  port: Number.parseInt(process.env.APP_PORT, 10),

  api: {
    prefix: process.env.APP_API_PREFIX,
    version: Number.parseInt(process.env.APP_API_VERSION, 10),
  },

  /**
   * `/internal/metrics`（R3-B0）：默认关闭；启用时 token >= 32 字符。
   * 解析口径的唯一真源是 utils/metrics.ts（validateConfig 调用同一份）。
   * **不要**把 token 打进启动日志 —— main.ts 只打印 enabled 状态。
   */
  metrics: buildMetricsConfig(process.env),

  throttle: {
    ttl: Number.parseInt(process.env.APP_THROTTLE_TTL, 10),
    limit: Number.parseInt(process.env.APP_THROTTLE_LIMIT, 10),
  },

  i18n: {
    fallback: process.env.APP_I18N_FALLBACK,
  },

  cache: {
    ttl: Number.parseInt(process.env.APP_CACHE_TTL, 10),
    max: Number.parseInt(process.env.APP_CACHE_MAX, 10),
    /**
     * Redis 键前缀（默认 WALNUT_CACHE，生产行为不变）。
     * 集成测试设为 `WALNUT_CACHE_IT_<runId>`，让每轮键可辨认、可按前缀清理。
     */
    prefix: process.env.APP_CACHE_PREFIX || 'WALNUT_CACHE',
  },

  redis: {
    host: process.env.APP_REDIS_HOST,
    port: Number.parseInt(process.env.APP_REDIS_PORT, 10),
    pass: process.env.APP_REDIS_PASS,
    /** 逻辑库 index（默认 0；集成测试在 1~15 里租一个，与 dev 缓存分离） */
    db: process.env.APP_REDIS_DB ? Number.parseInt(process.env.APP_REDIS_DB, 10) : 0,
  },

  cookie: {
    secret: process.env.APP_COOKIE_SECRET,
  },
  session: {
    secret: process.env.APP_SESSION_SECRET,
  },

  /**
   * Sign v2 版本模式（Round7 灰度 → Round8 v1 sunset）：`SIGN_V2_MODE=off|observe|dual|required`
   * ——**未配置默认 `required`（全量仅收 v2）**；`dual`（高敏清单强制 v2，其余双读）/ `observe` /
   * `off` 仅作为显式回滚/兼容测试开关，不随默认值生效。
   * `SIGN_V2_REQUIRED_PATHS`（逗号分隔，仅 `dual` 生效，覆盖默认高敏清单）、
   * `SIGN_V2_SHADOW_SAMPLE_RATE`（0..1，仅 v1 放行后的影子采样）。
   * 解析 / 默认值真源：`@walnut-server/security` 的 `resolveSignV2Config`。
   */
  signV2: {
    mode: process.env.SIGN_V2_MODE,
    requiredPaths: process.env.SIGN_V2_REQUIRED_PATHS,
    shadowSampleRate: process.env.SIGN_V2_SHADOW_SAMPLE_RATE,
  },
}))
