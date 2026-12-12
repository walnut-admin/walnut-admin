import type {
  IWalnutAdminConstAppAuthAdmissionMode,
  IWalnutAdminConstAppAuthAdmissionObligations,
} from '@walnut-server/const/app/auth'
import * as process from 'node:process'
import { registerAs } from '@nestjs/config'
import {
  readAuthAdmissionMode,
  readAuthAdmissionObligations,
  readAuthEnforceFlag,
} from '../utils/auth-enforce'

function readNumber(value: string | undefined, fallback: number): number {
  // 空串 / 纯空白 = 未配置（dotenv 的空键形态），必须回落默认值：
  // Number('') === 0，若不先拦会把 AUTH_RT_REUSE_GRACE_SECONDS= 解析成「无宽限」。
  if (value === undefined || value.trim() === '') return fallback

  // 0 是合法值（如 AUTH_RT_REUSE_GRACE_SECONDS=0 表示「无宽限」）；只拒绝负数 / 非数字。
  // 各消费方再按语义决定是否把 0 当「未配置」（如 max_sessions / absolute_ttl 用 > 0 判定）。
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

/** 必须为正数的配置（0 / 负数 / 非数字都是脏配置，回落默认值） */
function readPositiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/** 可选字符串：空串 / 纯空白视同未配置（dotenv 的空键形态） */
function readOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

export interface IWalnutAuthConfig {
  github: {
    clientId: string | undefined
    clientSecret: string | undefined
    callbackURL: string | undefined
  }
  gitee: {
    clientId: string | undefined
    clientSecret: string | undefined
    callbackURL: string | undefined
  }
  google: { clientId: string | undefined }
  mfa: { webauthn: { rpId: string | undefined; origin: string | undefined } }
  device: {
    /** 已信任设备的保留天数（默认 30；0 / 负数 / 非数字回落默认值） */
    trustDays: number
  }
  /**
   * 本机桌面端一键登录。`summaryPrivateKey` 是服务端摘要签名的 Ed25519
   * PKCS#8 DER 的 base64url 文本（env `DESKTOP_SUMMARY_PRIVATE_KEY`）。
   * **缺失 / 非法时设备 intent 整体按关闭处理（50301）**，不静默降级到不签名。
   */
  desktop: {
    summaryPrivateKey: string | undefined
  }
  /**
   * 路由准入模式（K2）。`observe` 是默认；`entry` 只在显式设置时生效；
   * `all` / `default-deny` 先解析、留给 K4 / K5 enforce。
   */
  admission: {
    mode: IWalnutAdminConstAppAuthAdmissionMode
    /** 是否由 env 显式设置（`mode` 的来源判据；不做旧开关推导） */
    explicit: boolean
    /**
     * 义务决策模式（K3）：`legacy` 保持 guard 内判定（默认）；`policy` 由
     * `AuthPolicyService` 统一裁决 CAP / Sign / MFA / Device / Risk。
     * 独立开关，**不从 `mode` / 两个旧开关推导**。
     */
    obligations: IWalnutAdminConstAppAuthAdmissionObligations
    /** 是否由 env 显式设置（启动摘要 source=env/default 的判据） */
    obligationsExplicit: boolean
  }
  client: {
    realmEnforce: boolean
    /** 是否由 env 显式设置（启动摘要 source=env/default 的判据） */
    realmEnforceExplicit: boolean
    clientEnforce: boolean
    /** 是否由 env 显式设置（启动摘要 source=env/default 的判据） */
    clientEnforceExplicit: boolean
    reuseGraceSeconds: number
    fallbackMaxSessions: number
    fallbackOnNewLogin: string | undefined
    fallbackReplaceScope: string | undefined
    absoluteTtlAdmin: number
    absoluteTtlApp: number
  }
  /**
   * 小程序微信通道（全部可选）。`appId` / `secret` 缺失时通道不可用（受控 50301）；
   * `apiBaseUrl` / `timeoutMs` 有稳定默认，测试用本地 HTTP stub 只覆盖 base URL。
   */
  wechat: {
    appId: string | undefined
    secret: string | undefined
    apiBaseUrl: string
    timeoutMs: number
  }
}

/** 纯函数入口（测试可注入 env；registerAs 只是把它挂到 ConfigService 命名空间） */
export function buildAuthConfig(
  env: Record<string, string | undefined> = process.env,
): IWalnutAuthConfig {
  // 两个强制开关的解析口径唯一：0/1/true/false（大小写不敏感），脏值抛错。
  // 未设置 = observe；显式 0/false 也是 observe，但 explicit=true（启动摘要可见来源）。
  const realmEnforce = readAuthEnforceFlag(env.AUTH_REALM_ENFORCE, 'AUTH_REALM_ENFORCE')
  const clientEnforce = readAuthEnforceFlag(env.AUTH_CLIENT_ENFORCE, 'AUTH_CLIENT_ENFORCE')
  // K2：默认 observe；只有显式设置才生效，且**不从两个旧开关推导** mode。
  const admission = readAuthAdmissionMode(env.AUTH_ADMISSION_MODE, 'AUTH_ADMISSION_MODE')
  // K3：义务决策模式，默认 legacy；脏值在启动期抛错；与 mode / 旧开关完全独立。
  const obligations = readAuthAdmissionObligations(
    env.AUTH_ADMISSION_OBLIGATIONS,
    'AUTH_ADMISSION_OBLIGATIONS',
  )

  return {
    admission: {
      mode: admission.mode,
      explicit: admission.explicit,
      obligations: obligations.mode,
      obligationsExplicit: obligations.explicit,
    },
    github: {
      clientId: env.AUTH_GITHUB_CLIENTID,
      clientSecret: env.AUTH_GITHUB_CLIENTSECRET,
      callbackURL: env.AUTH_GITHUB_CALLBACK,
    },
    gitee: {
      clientId: env.AUTH_GITEE_CLIENTID,
      clientSecret: env.AUTH_GITEE_CLIENTSECRET,
      callbackURL: env.AUTH_GITEE_CALLBACK,
    },
    google: {
      clientId: env.AUTH_GOOGLE_CLIENTID,
    },
    mfa: {
      webauthn: {
        rpId: env.AUTH_WEBAUTHN_RPID,
        origin: env.AUTH_WEBAUTHN_ORIGIN,
      },
    },
    /**
     * 设备信任期：`sys_user_device.trusted_expired_at` 的跨度。
     * 旧实现硬编码 30 天；默认仍是 30，部署可用 `AUTH_DEVICE_TRUST_DAYS` 覆盖。
     */
    device: {
      trustDays: readPositiveNumber(env.AUTH_DEVICE_TRUST_DAYS, 30),
    },
    /**
     * 桌面摘要签名私钥：base64url(PKCS#8 DER)。空串 / 纯空白视同未配置
     * （dotenv 的空键形态）；未配置时设备 intent 端点统一 50301。
     */
    desktop: {
      summaryPrivateKey: readOptionalString(env.DESKTOP_SUMMARY_PRIVATE_KEY),
    },
    /**
     * 多端内核。两个强制开关默认**关闭**（观察模式）：
     * 关闭时 realm/clientType 不一致只记 warn 不拦截，便于先观察一周再切强制。
     * `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 接受 '1' / 'true'。
     */
    client: {
      realmEnforce: realmEnforce.enabled,
      realmEnforceExplicit: realmEnforce.explicit,
      clientEnforce: clientEnforce.enabled,
      clientEnforceExplicit: clientEnforce.explicit,
      /** 旧 jti 重放的判定宽限期（秒）：并发刷新 / 多标签竞争在窗口内仍按 40102；0 = 无宽限 */
      reuseGraceSeconds: readNumber(env.AUTH_RT_REUSE_GRACE_SECONDS, 10),
      /** DB 无策略行时的 env 兜底（不改代码即可切「拒绝 / 替换 / 共享」） */
      fallbackMaxSessions: readNumber(env.AUTH_CLIENT_MAX_SESSIONS, 5),
      fallbackOnNewLogin: env.AUTH_CLIENT_ON_NEW_LOGIN,
      fallbackReplaceScope: env.AUTH_CLIENT_REPLACE_SCOPE,
      absoluteTtlAdmin: readNumber(env.AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN, 7 * 24 * 60 * 60),
      absoluteTtlApp: readNumber(env.AUTH_DEFAULT_ABSOLUTE_TTL_APP, 30 * 24 * 60 * 60),
    },
    wechat: {
      // 空串视同未配置（dotenv 的空键形态）
      appId: readOptionalString(env.WECHAT_MINIAPP_APPID),
      secret: readOptionalString(env.WECHAT_MINIAPP_SECRET),
      apiBaseUrl:
        readOptionalString(env.WECHAT_MINIAPP_API_BASE_URL) ?? 'https://api.weixin.qq.com',
      timeoutMs: readPositiveNumber(env.WECHAT_MINIAPP_TIMEOUT_MS, 5000),
    },
  }
}

export default registerAs('auth', () => buildAuthConfig())
