import type { IWalnutAdminPasswordStrengthEntry } from '@walnut/contract/identity'
import { createHash } from 'node:crypto'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { PASSWORD_STRENGTH_LOCAL_CORPUS } from './password-strength.const'

export const PASSWORD_STRENGTH_PREFIX_LENGTH = 5
export const PASSWORD_STRENGTH_SUFFIX_LENGTH = 35
export const PASSWORD_STRENGTH_PREFIX_PATTERN = /^[0-9A-F]{5}$/
export const PASSWORD_STRENGTH_REMOTE_TIMEOUT_MS = 1800
export const PASSWORD_STRENGTH_REMOTE_CACHE_TTL_MS = 10 * 60 * 1000

type LocalIndex = Map<string, Map<string, number>>

function sha1Upper(value: string): string {
  return createHash('sha1').update(value, 'utf8').digest('hex').toUpperCase()
}

/** 模块加载时构建本地弱口令前缀索引：prefix(5) → suffix(35) → count */
function buildLocalIndex(): LocalIndex {
  const index: LocalIndex = new Map()

  for (const password of PASSWORD_STRENGTH_LOCAL_CORPUS) {
    const digest = sha1Upper(password)
    const prefix = digest.slice(0, PASSWORD_STRENGTH_PREFIX_LENGTH)
    const suffix = digest.slice(PASSWORD_STRENGTH_PREFIX_LENGTH)

    let bucket = index.get(prefix)
    if (bucket === undefined) {
      bucket = new Map()
      index.set(prefix, bucket)
    }
    bucket.set(suffix, (bucket.get(suffix) ?? 0) + 1)
  }

  return index
}

const LOCAL_INDEX = buildLocalIndex()

interface IRemoteCacheEntry {
  expiresAt: number
  entries: Map<string, number>
}

/**
 * 口令强度 / 泄露检查（k-anonymity）：
 * - 客户端只发送 SHA-1 前缀（5 位 hex），服务端只返回匹配后缀 + 计数；
 * - 本地内置常见弱口令语料兜底；
 * - 可选远端 HIBP range API（`AUTH_PASSWORD_BREACH_API_BASE`），超时 1.8s，
 *   内存 TTL 缓存；远端失败 / 超时 fail-open，仅告警并返回本地匹配；
 * - 永不记录明文口令 / 完整哈希 / 查询前缀。
 */
@Injectable()
export class PasswordStrengthService {
  private readonly logger = new Logger(PasswordStrengthService.name)
  private readonly remoteCache = new Map<string, IRemoteCacheEntry>()

  constructor(@Optional() private readonly configService?: ConfigService) {}

  /** 归一化并校验前缀（5 位 hex，大写）；非法 → 40099 */
  normalizePrefix(prefix: string): string {
    const normalized = prefix.trim().toUpperCase()

    if (!PASSWORD_STRENGTH_PREFIX_PATTERN.test(normalized)) {
      throw new WalnutAdminExceptionRequestDataError(
        'password strength prefix must be exactly 5 hex characters',
      )
    }

    return normalized
  }

  private resolveRemoteBase(): string | null {
    const configured =
      this.configService?.get<string>('AUTH_PASSWORD_BREACH_API_BASE') ??
      this.configService?.get<string>('auth.passwordBreachApiBase')

    if (typeof configured !== 'string' || configured.trim() === '') {
      return null
    }

    return configured.trim().replace(/\/+$/, '')
  }

  private mergeEntries(
    local: Map<string, number> | undefined,
    remote: Map<string, number> | undefined,
  ): IWalnutAdminPasswordStrengthEntry[] {
    const merged = new Map<string, number>()

    for (const source of [local, remote]) {
      if (source === undefined) continue
      for (const [suffix, count] of source) {
        merged.set(suffix, (merged.get(suffix) ?? 0) + count)
      }
    }

    return [...merged.entries()]
      .map(([suffix, count]) => ({ suffix, count }))
      .sort((a, b) => b.count - a.count || a.suffix.localeCompare(b.suffix))
  }

  private async fetchRemote(prefix: string): Promise<Map<string, number> | undefined> {
    const base = this.resolveRemoteBase()
    if (base === null) {
      return undefined
    }

    const cached = this.remoteCache.get(prefix)
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return cached.entries
    }

    try {
      const response = await fetch(`${base}/${prefix}`, {
        method: 'GET',
        headers: {
          Accept: 'text/plain',
          'Add-Padding': 'true',
        },
        signal: AbortSignal.timeout(PASSWORD_STRENGTH_REMOTE_TIMEOUT_MS),
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const body = await response.text()
      const entries = new Map<string, number>()

      for (const rawLine of body.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (line === '') continue

        const separator = line.indexOf(':')
        if (separator <= 0) continue

        const suffix = line.slice(0, separator).trim().toUpperCase()
        const count = Number(line.slice(separator + 1).trim())

        if (
          !new RegExp(`^[0-9A-F]{${PASSWORD_STRENGTH_SUFFIX_LENGTH}}$`).test(suffix) ||
          !Number.isFinite(count) ||
          count <= 0
        ) {
          continue
        }

        entries.set(suffix, Math.floor(count))
      }

      this.remoteCache.set(prefix, {
        expiresAt: Date.now() + PASSWORD_STRENGTH_REMOTE_CACHE_TTL_MS,
        entries,
      })

      return entries
    } catch (error) {
      // fail-open：远端不可用返回本地匹配；日志不落查询前缀 / 口令 / 完整哈希
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(
        `[PasswordStrength] remote breach check failed; fallback to local corpus (${message.replaceAll(
          prefix,
          '[redacted]',
        )})`,
      )
      return undefined
    }
  }

  async check(prefixInput: string) {
    const prefix = this.normalizePrefix(prefixInput)
    const local = LOCAL_INDEX.get(prefix)
    const remote = await this.fetchRemote(prefix)

    return {
      prefix,
      entries: this.mergeEntries(local, remote),
    }
  }
}
