import type { IWalnutAdminConstAppEnv } from '@walnut-server/const/app/env'

declare global {
  namespace NodeJS {
    interface ProcessEnv {
      NODE_ENV: IWalnutAdminConstAppEnv

      APP_API_PREFIX: string
      APP_API_VERSION: string
      APP_PORT: string

      /* 可选：Express trust proxy 跳数（默认 1）；CORS 允许源覆盖（逗号分隔） */
      APP_TRUST_PROXY_HOPS: string
      APP_CORS_ALLOW_ORIGINS: string

      APP_THROTTLE_TTL: string
      APP_THROTTLE_LIMIT: string

      APP_CACHE_TTL: string
      APP_CACHE_MAX: string
      /** 可选：Redis 键前缀（默认 WALNUT_CACHE；集成测试用 run 前缀） */
      APP_CACHE_PREFIX: string

      /* 可选：CAP token 存储 file（默认，单实例）/ redis（共享 Redis，多副本必须） */
      AUTH_CAP_TOKEN_STORE?: string

      /* 可选：/internal/metrics（默认关闭；启用时 token >= 32 字符，只放部署密钥） */
      METRICS_ENABLED?: string
      METRICS_TOKEN?: string

      /* 可选：Sign v2 灰度（off / observe / dual 默认 / required）；高敏清单覆盖；影子采样率 0..1 */
      SIGN_V2_MODE?: string
      SIGN_V2_REQUIRED_PATHS?: string
      SIGN_V2_SHADOW_SAMPLE_RATE?: string

      /* 可选：Sign v3（off / observe / prefer / required，默认 off）；v2 保持兼容 */
      SIGN_V3_MODE?: string

      APP_I18N_FALLBACK: string

      APP_NAME: string
      APP_REDIS_HOST: string
      APP_REDIS_PORT: string
      APP_REDIS_PASS: string
      /** 可选：Redis 逻辑库 index（默认 0；集成测试租 1~15） */
      APP_REDIS_DB: string

      APP_COOKIE_SECRET: string
      APP_SESSION_SECRET: string

      DATABASE_PG_HOST: string
      DATABASE_PG_PORT: string
      DATABASE_PG_USER: string
      DATABASE_PG_PASS: string
      DATABASE_PG_NAME: string
      /* 数据权限三期：运行时连接角色（受 RLS 约束），必填 */
      DATABASE_PG_APP_USER: string
      DATABASE_PG_APP_PASS: string

      AUTH_GITHUB_CLIENTID: string
      AUTH_GITHUB_CLIENTSECRET: string
      AUTH_GITHUB_CALLBACK: string

      AUTH_GITEE_CLIENTID: string
      AUTH_GITEE_CLIENTSECRET: string
      AUTH_GITEE_CALLBACK: string

      AUTH_GOOGLE_CLIENTID: string

      AUTH_WEBAUTHN_RPID: string
      AUTH_WEBAUTHN_ORIGIN: string

      /* 可选：口令强度检查远端泄露库 range API base（缺省禁用远端，仅本地语料） */
      AUTH_PASSWORD_BREACH_API_BASE?: string

      /* 可选：桌面端一键登录摘要签名私钥（Ed25519 PKCS#8 DER base64url；缺失关闭设备 intent） */
      DESKTOP_SUMMARY_PRIVATE_KEY?: string

      /* 可选：生产显式豁免「AUTH_ADMISSION_MODE 未设置」的启动闸（1/true 才生效） */
      AUTH_ALLOW_OBSERVE_IN_PROD?: string
      /* 可选：路由准入模式（K6 唯一准入开关；observe 默认 / entry / all / default-deny） */
      AUTH_ADMISSION_MODE?: string
      /* 生产 all / default-deny 的覆盖清单路径（`pnpm walnut auth:manifest` 生成，带 sourceDigest） */
      AUTH_ADMISSION_COVERAGE_MANIFEST?: string
      /* 可选：只跳过「清单 sourceDigest == 当前代码」校验的临时豁免（1/true 才生效；必须带到期日） */
      AUTH_ADMISSION_MANIFEST_ALLOW_STALE?: string
      /* 可选：allow-stale 到期日（严格 YYYY-MM-DD，UTC 日终；启用时缺省 / 过期即启动失败） */
      AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL?: string

      /* 可选：小程序微信通道（缺失时该通道不可用，不影响服务启动） */
      WECHAT_MINIAPP_APPID: string
      WECHAT_MINIAPP_SECRET: string
      WECHAT_MINIAPP_API_BASE_URL: string
      WECHAT_MINIAPP_TIMEOUT_MS: string

      JWT_ACCESS_TOKEN_SECRET: string
      JWT_ACCESS_TOKEN_EXPIRE: string
      /* 2A key ring：当前 kid（未设置 = default）与历史 key 列表（kid:secret;kid:secret） */
      JWT_ACCESS_TOKEN_KID: string
      JWT_ACCESS_TOKEN_PREVIOUS_KEYS: string
      JWT_REFRESH_TOKEN_SECRET: string
      JWT_REFRESH_TOKEN_EXPIRE: string
      JWT_REFRESH_TOKEN_KID: string
      JWT_REFRESH_TOKEN_PREVIOUS_KEYS: string

      AUTH_OPAQUE_SECRET: string

      /* mfa encryption key, used for encrypting mfa code, do not change easily */
      MFA_ENCRYPTION_KEY: string
      /* refresh token encryption key, used for encrypting refresh token, do not change easily */
      RT_ENCRYPTION_KEY: string
      /* user identity encryption key, used for encrypting user identity, do not change easily */
      USER_ID_ENCRYPTION_KEY: string
      /* user identity hash salt, used for hashing user identity, do not change easily */
      USER_ID_HASH_SALT: string

      SOCKET_SERVER_PORT: string
      SOCKET_SERVER_PATH: string
      SOCKET_SERVER_ORIGIN: string

      /* 可选对：两者同时配置才挂载 @socket.io/admin-ui（fail-closed） */
      SOCKET_ADMIN_UI_USER: string
      SOCKET_ADMIN_UI_PASSWORD: string

      VENDOR_KEYS_BAIDU: string

      EMAIL_HOST: string
      EMAIL_PORT: string
      EMAIL_AUTH_USER: string
      EMAIL_AUTH_PASS: string
      EMAIL_FROM_ADDRESS: string
      EMAIL_FROM_NAME: string

      VENDOR_KEYS_ALI_OSS_REGION: string
      VENDOR_KEYS_ALI_OSS_BUCKET: string
      VENDOR_KEYS_ALI_OSS_ID: string
      VENDOR_KEYS_ALI_OSS_SECRET: string
      VENDOR_KEYS_ALI_OSS_ENDPOINT: string
      VENDOR_KEYS_ALI_OSS_ROLE_ARN: string
      VENDOR_KEYS_ALI_OSS_ROLE_SESSION_NAME: string
    }
  }
}

export {}
