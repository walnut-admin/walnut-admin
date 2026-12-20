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
   * Sign v3（每会话 P-256）灰度模式：`SIGN_V3_MODE=off|observe|prefer|required`，**默认 off**。
   * 缺省 / 非法值 → `off`（解析真源：`@walnut-server/const/app/sign-v3` 的 `resolveSignV3Mode`）。
   * v2 始终是回退版本（`SIGN_V2_MODE` 已删除）；改开关 = 改 env + 滚动重启，不支持按请求 / 按端指定模式。
   */
  signV3: {
    mode: process.env.SIGN_V3_MODE,
  },
}))
