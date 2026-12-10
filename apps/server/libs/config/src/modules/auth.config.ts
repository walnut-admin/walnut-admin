import * as process from 'node:process'
import { registerAs } from '@nestjs/config'

function readFlag(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

function readNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export default registerAs('auth', () => ({
  github: {
    clientId: process.env.AUTH_GITHUB_CLIENTID,
    clientSecret: process.env.AUTH_GITHUB_CLIENTSECRET,
    callbackURL: process.env.AUTH_GITHUB_CALLBACK,
  },
  gitee: {
    clientId: process.env.AUTH_GITEE_CLIENTID,
    clientSecret: process.env.AUTH_GITEE_CLIENTSECRET,
    callbackURL: process.env.AUTH_GITEE_CALLBACK,
  },
  google: {
    clientId: process.env.AUTH_GOOGLE_CLIENTID,
  },
  mfa: {
    webauthn: {
      rpId: process.env.AUTH_WEBAUTHN_RPID,
      origin: process.env.AUTH_WEBAUTHN_ORIGIN,
    },
  },
  /**
   * P1 多端内核（2026-12-11）。两个强制开关默认**关闭**（观察模式）：
   * 关闭时 realm/clientType 不一致只记 warn 不拦截，便于先观察一周再切强制。
   * `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 接受 '1' / 'true'。
   */
  client: {
    realmEnforce: readFlag(process.env.AUTH_REALM_ENFORCE),
    clientEnforce: readFlag(process.env.AUTH_CLIENT_ENFORCE),
    /** 旧 jti 重放的判定宽限期（秒）：并发刷新 / 多标签竞争在窗口内仍按 40102 */
    reuseGraceSeconds: readNumber(process.env.AUTH_RT_REUSE_GRACE_SECONDS, 10),
    /** DB 无策略行时的 env 兜底（不改代码即可切「拒绝 / 替换 / 共享」） */
    fallbackMaxSessions: readNumber(process.env.AUTH_CLIENT_MAX_SESSIONS, 5),
    fallbackOnNewLogin: process.env.AUTH_CLIENT_ON_NEW_LOGIN,
    fallbackReplaceScope: process.env.AUTH_CLIENT_REPLACE_SCOPE,
    absoluteTtlAdmin: readNumber(process.env.AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN, 7 * 24 * 60 * 60),
    absoluteTtlApp: readNumber(process.env.AUTH_DEFAULT_ABSOLUTE_TTL_APP, 30 * 24 * 60 * 60),
  },
}))
