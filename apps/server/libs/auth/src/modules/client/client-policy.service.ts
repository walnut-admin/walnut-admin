import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminClientType,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientType,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  getRealmByClientType,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
} from '@walnut/contract'
import { AuthClientPolicyEntity } from './entity/client-policy.entity'
import { AuthClientPolicyRepositoryService } from './repo/client-policy.repo.service'

/** 进程内缓存时长：策略改一行最多 60s 生效（登录/刷新各一次索引查询，缓存避免放大） */
const POLICY_CACHE_TTL_MS = 60_000

/**
 * 端级策略读取（P1-3）。
 *
 * 读取顺序：进程内缓存 → `auth_client_policy` 行 → 内置默认（contract）+ env 兜底。
 * 表/查询失败**不阻断登录**：回落内置默认并记 error —— 认证可用性优先于策略新鲜度。
 */
@Injectable()
export class AuthClientPolicyService {
  private readonly logger = new Logger(AuthClientPolicyService.name)
  private readonly cache = new Map<
    string,
    { policy: IWalnutAdminClientPolicy; expiresAt: number }
  >()

  constructor(
    private readonly configService: ConfigService,
    private readonly repo: AuthClientPolicyRepositoryService,
  ) {}

  /** 重新登录入口绑定的 realm 是否强制校验（默认 false = 观察模式） */
  isRealmEnforced(): boolean {
    return this.configService.get<boolean>('auth.client.realmEnforce') === true
  }

  /** AT/RT 的 realm/clientType 与会话记录是否强制一致（默认 false = 观察模式） */
  isClientEnforced(): boolean {
    return this.configService.get<boolean>('auth.client.clientEnforce') === true
  }

  /** 旧 jti 重放的宽限期（秒）：窗口内按并发竞争处理（40102），窗口外才判 reuse */
  getReuseGraceSeconds(): number {
    const value = this.configService.get<number>('auth.client.reuseGraceSeconds')
    return typeof value === 'number' && value >= 0 ? value : 10
  }

  /** 按 realm × clientType 读策略（缓存命中不查库） */
  async resolve(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminClientPolicy> {
    const key = `${realm}:${clientType}`
    const now = Date.now()
    const cached = this.cache.get(key)

    if (cached && cached.expiresAt > now) {
      return cached.policy
    }

    let row: AuthClientPolicyEntity | null = null
    try {
      row = await this.repo.findByRealmAndClientType(realm, clientType)
    } catch (error) {
      this.logger.error(
        `Failed to read auth_client_policy (${key}), falling back to built-in defaults: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    const policy = row ? this.fromRow(row) : this.fromDefaults(realm, clientType)
    this.cache.set(key, { policy, expiresAt: now + POLICY_CACHE_TTL_MS })

    return policy
  }

  /** 按 clientType 读（realm 由映射推导，登录入口最常用） */
  async resolveByClientType(clientType: IWalnutAdminClientType) {
    return this.resolve(getRealmByClientType(clientType), clientType)
  }

  /**
   * P1-3：该端策略是否允许 token 跨端共享（`share_token=true` 且策略启用）。
   *
   * 默认 false —— 跨端混用一律拒绝；开启后只放宽「token 的 ct 与会话记录不一致」，
   * 不改 realm 绑定（跨账号域仍然拒绝）。
   */
  async isShareTokenAllowed(realm: string, clientType: string) {
    const policy = await this.resolve(
      realm as IWalnutAdminRealm,
      clientType as IWalnutAdminClientType,
    )
    return policy.status && policy.shareToken
  }

  /** 绝对上限（秒）：行内显式值优先，否则 D5 / env 默认 */
  async resolveAbsoluteTtlSeconds(policy: IWalnutAdminClientPolicy): Promise<number> {
    if (policy.absoluteTtlSeconds !== null && policy.absoluteTtlSeconds > 0) {
      return policy.absoluteTtlSeconds
    }

    const envValue =
      policy.realm === 'admin'
        ? this.configService.get<number>('auth.client.absoluteTtlAdmin')
        : this.configService.get<number>('auth.client.absoluteTtlApp')

    if (typeof envValue === 'number' && envValue > 0) {
      return envValue
    }

    return DefaultAbsoluteTtlSeconds[policy.realm]
  }

  /**
   * 登录入口的 clientType 白名单见 `assertEndpointClientAllowed`（client-context.ts，
   * 纯函数）；本服务只负责 DB/env 策略解析。
   */

  /** 清缓存（配置写入 / 测试） */
  invalidate(realm?: string, clientType?: string) {
    if (realm !== undefined && realm !== '' && clientType !== undefined && clientType !== '') {
      this.cache.delete(`${realm}:${clientType}`)
      return
    }
    this.cache.clear()
  }

  private fromRow(row: AuthClientPolicyEntity): IWalnutAdminClientPolicy {
    const fallback = this.fromDefaults(
      isWalnutAdminRealm(row.realm) ? row.realm : 'admin',
      isWalnutAdminClientType(row.clientType) ? row.clientType : ClientType.ADMIN_WEB,
    )

    return {
      ...fallback,
      allowConcurrent: row.allowConcurrent,
      shareToken: row.shareToken,
      maxSessions: row.maxSessions,
      onNewLogin: isOnNewLogin(row.onNewLogin) ? row.onNewLogin : fallback.onNewLogin,
      replaceScope: isReplaceScope(row.replaceScope) ? row.replaceScope : fallback.replaceScope,
      absoluteTtlSeconds: row.absoluteTtlSeconds,
      requireDevice: row.requireDevice,
      requireSign: row.requireSign,
      requireCap: row.requireCap,
      requireMfa: row.requireMfa,
      status: row.status,
    }
  }

  private fromDefaults(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): IWalnutAdminClientPolicy {
    const defaults = createDefaultClientPolicy(clientType)

    const envMax = this.configService.get<number>('auth.client.fallbackMaxSessions')
    const envOnNewLogin = this.configService.get<string>('auth.client.fallbackOnNewLogin')
    const envReplaceScope = this.configService.get<string>('auth.client.fallbackReplaceScope')

    return {
      ...defaults,
      realm,
      maxSessions: typeof envMax === 'number' && envMax > 0 ? envMax : defaults.maxSessions,
      onNewLogin: isOnNewLogin(envOnNewLogin) ? envOnNewLogin : defaults.onNewLogin,
      replaceScope: isReplaceScope(envReplaceScope) ? envReplaceScope : defaults.replaceScope,
    }
  }
}

function isOnNewLogin(value: unknown): value is IWalnutAdminClientPolicy['onNewLogin'] {
  return (
    value === ClientPolicyOnNewLogin.REJECT ||
    value === ClientPolicyOnNewLogin.REPLACE ||
    value === ClientPolicyOnNewLogin.ALLOW
  )
}

function isReplaceScope(value: unknown): value is IWalnutAdminClientPolicy['replaceScope'] {
  return (
    value === ClientPolicyReplaceScope.SAME_CLIENT || value === ClientPolicyReplaceScope.ALL_CLIENTS
  )
}
