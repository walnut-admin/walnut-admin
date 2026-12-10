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

      JWT_ACCESS_TOKEN_SECRET: string
      JWT_ACCESS_TOKEN_EXPIRE: string
      JWT_REFRESH_TOKEN_SECRET: string
      JWT_REFRESH_TOKEN_EXPIRE: string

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
