import type { IWalnutAdminClientType, LocaleType } from '@walnut/contract'
import type { IWalnutAdminClientContext } from '../../client/client-context'

/**
 * OAuth（gitee / github）passport strategy 在 guard 阶段产出的**纯解析数据**：
 * 只含外部 provider 身份，不触发任何数据库读写。账号解析/建号/绑定与令牌签发
 * 统一由 controller 调 service 在同一个请求事务内完成。
 */
export interface IWalnutAdminOAuthProfileResolution {
  provider: 'gitee' | 'github'
  providerUserId: string
  userName: string
  email: string
  avatar: string
}

/** OAuth 登录服务入参：解析数据 + 传输事实（state 绑定的端 / 设备 / 语言） */
export interface IWalnutAdminOAuthLoginInput extends IWalnutAdminOAuthProfileResolution {
  language: LocaleType
  deviceId: string
  clientContext: IWalnutAdminClientContext
}

/** OAuth 登录服务返回值（与 generateAuthTokens 对齐，外加登录用户 payload 供审计 / 补偿定位） */
export interface IWalnutAdminOAuthLoginResult {
  userId: string
  accessToken: string
  refreshTokenJti: string
  clientType: IWalnutAdminClientType
  authSessionKey: string
  /** 所有登录方式统一返回的 per-session 加密 key（与 authSessionKey 用途分离；见 AuthSuccessDTO） */
  sessionExportKey?: string
  sessionId: string
  /** 解析后的账号 payload：controller 回填 `req.user` 供 AuthLog 审计记录 userId / userName / realm */
  accessPayload: IWalnutAdminAccessTokenPayload
}
