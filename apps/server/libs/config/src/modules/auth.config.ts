import type { IWalnutAdminConstAppAuthAdmissionMode } from '@walnut-server/const/app/auth'
import * as process from 'node:process'
import { registerAs } from '@nestjs/config'
import {
  AUTH_DEVICE_TRUST_DAYS_DEFAULT,
  AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT,
} from '@walnut-server/const/app/auth'
import { ClientType, createDefaultClientPolicy, DefaultAbsoluteTtlSeconds } from '@walnut/contract'
import { readAuthAdmissionMode } from '../utils/auth-enforce'

const DEFAULT_ADMIN_CLIENT_POLICY = createDefaultClientPolicy(ClientType.ADMIN_WEB)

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
    /** 已信任设备的保留天数（代码默认 30；运行时覆盖由 Policy Center 接缝接管） */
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
   * 路由准入模式（K6 唯一真源）：`observe` 是默认；`entry` / `all` /
   * `default-deny` 在显式设置时生效。生产（`NODE_ENV=production`）只接受 `all` /
   * `default-deny`，`observe` / 未设置 / `entry` 均启动失败，除非显式设置
   * `AUTH_ALLOW_OBSERVE_IN_PROD=1`（限时观察 / 回滚 / 过渡窗口）。`entry` 只收紧
   * 登录/刷新入口，access 级 clientType 仍不 enforce。
   * CAP / Sign / MFA / Device / Risk 义务始终由 `AuthPolicyService` 裁决，不再有第二套模式开关。
   */
  admission: {
    mode: IWalnutAdminConstAppAuthAdmissionMode
    /** 是否由 env 显式设置（启动摘要 source=env/default 的判据） */
    explicit: boolean
  }
  client: {
    /** 旧 jti 重放判定宽限（秒；代码默认 10，Policy Center 有界策略可覆盖） */
    reuseGraceSeconds: number
    /** 启动摘要展示用的契约默认值（行策略缺失时由 AuthClientPolicyService 兜底） */
    fallbackMaxSessions: number
    /** 契约默认绝对会话上限（秒）：web/desktop 7d，miniapp/mobile-app 30d */
    absoluteTtlWeb: number
    absoluteTtlNative: number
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
  // K6：AUTH_ADMISSION_MODE 是唯一准入开关；旧 env 已删除，不在这里读取。
  const admission = readAuthAdmissionMode(env.AUTH_ADMISSION_MODE, 'AUTH_ADMISSION_MODE')

  return {
    admission: {
      mode: admission.mode,
      explicit: admission.explicit,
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
     * `AUTH_DEVICE_TRUST_DAYS` 已从公开 env 移除：使用代码常量 30，
     * 运行时调整留给 Policy Center 有界策略（交接见 plans/backend-env-config-governance-plan.md）。
     */
    device: {
      trustDays: AUTH_DEVICE_TRUST_DAYS_DEFAULT,
    },
    /**
     * 桌面摘要签名私钥：base64url(PKCS#8 DER)。空串 / 纯空白视同未配置
     * （dotenv 的空键形态）；未配置时设备 intent 端点统一 50301。
     */
    desktop: {
      summaryPrivateKey: readOptionalString(env.DESKTOP_SUMMARY_PRIVATE_KEY),
    },
    /**
     * 多端内核。身份一致性（clientType）始终 enforce，不再有 kill switch。
     * `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` / `AUTH_RT_REUSE_GRACE_SECONDS` 的
     * env 兜底层已移除：策略行 > 契约 / Policy Center 默认。
     */
    client: {
      /** 旧 jti 重放的判定宽限期（秒）：并发刷新 / 多标签竞争在窗口内仍按 40102 */
      reuseGraceSeconds: AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT,
      fallbackMaxSessions: DEFAULT_ADMIN_CLIENT_POLICY.maxSessions,
      absoluteTtlWeb: DefaultAbsoluteTtlSeconds[ClientType.ADMIN_WEB],
      absoluteTtlNative: DefaultAbsoluteTtlSeconds[ClientType.MINIAPP],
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
