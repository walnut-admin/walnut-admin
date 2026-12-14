import type {
  IWalnutAdminJwtKey,
  IWalnutAdminJwtKeyKind,
  IWalnutAdminJwtKeyResolution,
  IWalnutAdminJwtKeyRing,
  IWalnutAdminJwtKeyRingSummary,
} from '@walnut-server/config/utils/jwt-key-ring'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { buildJwtKeyRing, resolveJwtKey } from '@walnut-server/config/utils/jwt-key-ring'

/**
 * AT / RT 各自独立的 JWT key ring（2A）。
 * 启动期构建两套 ring（非法配置 → 容器构建失败）；签发写当前 kid；
 * 验签按 header kid 选 key（无 kid 回落 current，未知 kid 返回 null → 40101/40102）；
 * `jwt_old_kid_used` / `jwt_kid_unknown` / `jwt_kid_missing` 三个 `[AuthMetrics]` 行，
 * 日志只含 kid、不含 secret。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md
 */
@Injectable()
export class JwtKeyRingService {
  private readonly logger = new Logger(JwtKeyRingService.name)

  private readonly accessRing: IWalnutAdminJwtKeyRing
  private readonly refreshRing: IWalnutAdminJwtKeyRing

  constructor(
    private readonly jwtService: JwtService,
    configService: ConfigService,
  ) {
    this.accessRing = buildJwtKeyRing({
      kind: 'access',
      currentKid: configService.get<string>('jwt.access.kid'),
      currentSecret: configService.get<string>('jwt.access.secret'),
      previousKeys: configService.get<string>('jwt.access.previousKeys'),
    })
    this.refreshRing = buildJwtKeyRing({
      kind: 'refresh',
      currentKid: configService.get<string>('jwt.refresh.kid'),
      currentSecret: configService.get<string>('jwt.refresh.secret'),
      previousKeys: configService.get<string>('jwt.refresh.previousKeys'),
    })
  }

  /** 当前 AT 签发 key（kid 写 header，secret 只在内存） */
  getAccessSigningKey(): IWalnutAdminJwtKey {
    return this.accessRing.current
  }

  /** 当前 RT 签发 key（与 AT 独立命名空间，不共享 secret） */
  getRefreshSigningKey(): IWalnutAdminJwtKey {
    return this.refreshRing.current
  }

  /** 启动摘要面：只有 kid 列表（供 `[AuthKeys]` 行，不含 secret） */
  getSummary(): IWalnutAdminJwtKeyRingSummary {
    return {
      access: {
        currentKid: this.accessRing.current.kid,
        previousKids: this.accessRing.previous.map((key) => key.kid),
      },
      refresh: {
        currentKid: this.refreshRing.current.kid,
        previousKids: this.refreshRing.previous.map((key) => key.kid),
      },
    }
  }

  resolveAccessTokenKey(rawJwtToken: string): IWalnutAdminJwtKeyResolution {
    return this.resolve(rawJwtToken, this.accessRing)
  }

  resolveRefreshTokenKey(rawJwtToken: string): IWalnutAdminJwtKeyResolution {
    return this.resolve(rawJwtToken, this.refreshRing)
  }

  /**
   * passport-jwt 的 `secretOrKeyProvider`：同步回调（decode 是纯同步操作）。
   * 未知 kid 用 `done(Error)` → passport 走 fail → guard 的 handleRequest 收敛成
   * 40101 / 40102；这样不把「未知 kid」提升为新的 wire 错误码。
   */
  createSecretOrKeyProvider(kind: IWalnutAdminJwtKeyKind): WalnutJwtSecretOrKeyProvider {
    return (_request, rawJwtToken, done) => {
      try {
        const resolution =
          kind === 'access'
            ? this.resolveAccessTokenKey(rawJwtToken)
            : this.resolveRefreshTokenKey(rawJwtToken)

        if (resolution.key === null) {
          done(new Error(`unknown kid in ${kind} jwt header`))
          return
        }

        done(null, resolution.key.secret)
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  private resolve(rawJwtToken: string, ring: IWalnutAdminJwtKeyRing): IWalnutAdminJwtKeyResolution {
    const header = this.readHeader(rawJwtToken)
    const resolution = resolveJwtKey(ring, header?.kid)

    if (resolution.state === 'previous') {
      this.logMetric('jwt_old_kid_used', ring.kind, header?.kid)
    } else if (resolution.state === 'unknown') {
      this.logMetric('jwt_kid_unknown', ring.kind, header?.kid)
    } else if (resolution.state === 'missing' && header !== null) {
      // header 可解析但没 kid：两阶段上线的兼容路径。垃圾串（decode 不出 header）
      // 不记 missing，避免把「非 JWT 请求」混进 kid 指标。
      this.logMetric('jwt_kid_missing', ring.kind, undefined)
    }

    return resolution
  }

  /** 只读 header 的 `kid`；无法解析的串返回 null（交给验签层拒绝） */
  private readHeader(rawJwtToken: string): Record<string, unknown> | null {
    try {
      const decoded = this.jwtService.decode(rawJwtToken, { complete: true }) as unknown

      if (decoded === null || typeof decoded !== 'object') {
        return null
      }

      const header = (decoded as { header?: unknown }).header
      return header !== null && typeof header === 'object'
        ? (header as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }

  /** `[AuthMetrics]` 行：kid 截断到 32 字符（未知 kid 可能是攻击者可控长串） */
  private logMetric(metric: string, kind: IWalnutAdminJwtKeyKind, kid: unknown): void {
    const safeKid = typeof kid === 'string' ? kid.slice(0, 32) : null

    this.logger.warn(`[AuthMetrics] ${metric} ${JSON.stringify({ kind, kid: safeKid })}`)
  }
}

/**
 * passport-jwt 的 secret provider 结构类型。
 * 不直接 import 它的 `SecretOrKeyProvider`：该类型在 @types/passport-jwt 的版本间
 * 命名不稳定，这里只约束本服务实际使用的三参形态。
 */
export type WalnutJwtSecretOrKeyProvider = (
  request: unknown,
  rawJwtToken: string,
  done: (error: Error | null, secret?: string) => void,
) => void
