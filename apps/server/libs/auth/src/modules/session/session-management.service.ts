import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import { Injectable, Logger } from '@nestjs/common'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { SysUserDeviceRepositoryService } from '@walnut-server/identity'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthRefreshTokenEntity } from '../refresh/entity/refresh-token.entity'
import { AuthRefreshRepositoryService } from '../refresh/repo/refresh.repo.service'
import { AuthSessionService } from './session.service'

/** 会话行补全用的设备元数据（来自 sys_user_device；单次批量读，不逐行点查） */
interface ISessionDeviceMeta {
  deviceName: string | null
  lastActiveAt: Date | null
}

/**
 * 会话管理。
 * 数据源是 `auth_refresh_token` 的现役行（`revoked=false`）：会话列表、按 sid 踢、
 * 全端登出都落在这一张表上，Redis 会话键只负责「AT 存活判定」。
 * 「踢人后旧 AT 下一次请求即失败」的机制：撤 RT 行 + 删 `AUTH:SESSIONS` 键 →
 * `JwtAccessTokenStrategy` 查无会话直接 40101，不等待 AT 过期。
 */
@Injectable()
export class AuthSessionManagementService {
  private readonly logger = new Logger(AuthSessionManagementService.name)

  constructor(
    private readonly authRefreshRepo: AuthRefreshRepositoryService,
    private readonly authSessionService: AuthSessionService,
    private readonly authAuditService: AuthAuditService,
    private readonly userDeviceRepo: SysUserDeviceRepositoryService,
  ) {}

  /** 当前用户的现役会话（按创建时间升序）；realm 由调用方从 AT 取 */
  async listSessions(
    userId: string,
    filter: {
      realm?: IWalnutAdminRealm
      clientType?: IWalnutAdminClientType
      deviceId?: string
      currentSid?: string
    },
  ) {
    const rows = await this.authRefreshRepo.findActiveByUserId(userId)

    const filtered = rows
      .filter((row) => (filter.realm !== undefined ? row.realm === filter.realm : true))
      .filter((row) =>
        filter.clientType !== undefined ? row.clientType === filter.clientType : true,
      )
      .filter((row) =>
        filter.deviceId !== undefined && filter.deviceId !== ''
          ? row.deviceId === filter.deviceId
          : true,
      )

    // 设备名 / 最后活跃按用户一次性批量读（1 条查询，避免每会话 N+1）
    const deviceMeta = await this.loadSessionDeviceMeta(
      userId,
      filtered.map((row) => row.deviceId),
    )

    return filtered.map((row) =>
      this.toSessionView(row, filter.currentSid, deviceMeta.get(row.deviceId)),
    )
  }

  /**
   * 批量装配会话的设备展示信息：一次取当前用户的全部 sys_user_device 行，
   * 只保留本次会话涉及的 deviceId。空会话集不发查询。
   */
  private async loadSessionDeviceMeta(
    userId: string,
    deviceIds: string[],
  ): Promise<Map<string, ISessionDeviceMeta>> {
    const meta = new Map<string, ISessionDeviceMeta>()

    if (deviceIds.length === 0) {
      return meta
    }

    const wanted = new Set(deviceIds)
    const rows = await this.userDeviceRepo.findAllDevicesForCurrentUser(userId)

    for (const row of rows) {
      if (!wanted.has(row.deviceId)) {
        continue
      }

      meta.set(row.deviceId, {
        deviceName: row.deviceName ?? null,
        lastActiveAt: row.lastActiveAt ?? null,
      })
    }

    return meta
  }

  /**
   * 踢掉指定会话（只允许操作当前用户自己的会话）。
   * 一个会话对应一条现役 RT 行；撤销按 (user, device) 维度生效 —— 同设备轮换后的
   * 历史行一并撤销（语义正确：该设备上这个账号的全部现役令牌作废）。
   */
  async revokeSessionBySid(
    userId: string,
    sid: string,
    em?: EntityManager,
  ): Promise<{ deviceId: string; sid: string }> {
    // 与 refresh 轮换共享用户级会话锁：读现役行与撤销都在同一临界区，
    // 防止并发轮换在快照外插入新现役行残留
    await this.authRefreshRepo.lockUserSessionScope(userId, em)

    const target = normalizeSid(sid)
    const rows = await this.authRefreshRepo.findActiveByUserId(userId, em)
    // legacy 行（session_id=NULL）没有 sid 可寻址：空 sid 也不能通配命中它们（受控拒绝 40401）。
    // 按设备自助撤销 legacy 行不在当前契约里（设备维度清理走 revoke-all / 管理员通道）。
    const row =
      target === ''
        ? undefined
        : rows.find(
            (item) =>
              item.sessionId !== null &&
              item.sessionId !== '' &&
              normalizeSid(item.sessionId) === target,
          )

    if (!row) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    await this.authRefreshRepo.updateRevokedAndReason(
      userId,
      row.deviceId,
      true,
      em,
      WalnutAdminConstRevokeRTType.userKickOther,
      // 只撤该 sid 所属端（同设备另一端会话保留）
      row.clientType,
    )

    await runAfterCommit(async () => {
      if (row.sessionId !== null && row.sessionId !== '') {
        await this.authSessionService.revokeSession(userId, row.deviceId, row.sessionId)
      } else {
        // legacy 行没有 session_id：无法精确到 sid，只能按设备清（保守）
        await this.authSessionService.revokeSession(userId, row.deviceId)
      }
    })

    this.logger.log(
      `Session revoked: userId=${userId}, sid=${row.sessionId}, device=${row.deviceId}`,
    )

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.SESSION_KICK,
      outcome: 'success',
      userId,
      deviceId: row.deviceId,
      sessionId: row.sessionId ?? sid,
      clientType: row.clientType,
      reason: WalnutAdminConstRevokeRTType.userKickOther,
    })

    return { deviceId: row.deviceId, sid: row.sessionId ?? sid }
  }

  /**
   * 全端登出；`keepCurrent` 保留当前 AT 的会话（退出其他设备）。
   * legacy 行（session_id NULL）没有 sid，只能按设备兜底：同 currentDeviceId 保留，
   * 其他设备撤销 —— 代价是当前设备残留的 legacy 行也会保留，下次 refresh 回填 sid 后可精确识别。
   */
  async revokeAllSessions(
    userId: string,
    options: { keepCurrent?: boolean; currentSid?: string; currentDeviceId?: string },
    em?: EntityManager,
  ): Promise<{ revoked: number }> {
    // 与 refresh 轮换共享用户级会话锁：先锁再读现役行 + 按设备批量撤销，
    // 保证「轮换先提交 → 撤销看到新行并撤掉；撤销先拿锁 → 轮换等待后读到已撤旧行」
    await this.authRefreshRepo.lockUserSessionScope(userId, em)

    const currentSid =
      options.currentSid !== undefined && options.currentSid !== ''
        ? normalizeSid(options.currentSid)
        : undefined
    const rows = await this.authRefreshRepo.findActiveByUserId(userId, em)

    const targets = rows.filter((row) => {
      if (options.keepCurrent !== true) {
        return true
      }

      if (row.sessionId !== null && row.sessionId !== '') {
        return normalizeSid(row.sessionId) !== currentSid
      }

      // legacy 行没有 session_id，无法按 sid 认当前会话 —— 若设备与本次 AT 一致，
      // 保守保留（否则 keepCurrent 会把当前会话踢掉）。
      return row.deviceId !== options.currentDeviceId
    })

    // 撤销必须按 (device, clientType) 维度：同设备多端会话时，按设备裸撤会连同
    // keepCurrent 保留的当前端一起撤掉。
    const byDeviceClient = new Map<
      string,
      { clientType: IWalnutAdminClientType; rows: AuthRefreshTokenEntity[] }
    >()
    for (const row of targets) {
      const key = `${row.deviceId}\u0000${row.clientType}`
      const group = byDeviceClient.get(key) ?? { clientType: row.clientType, rows: [] }
      group.rows.push(row)
      byDeviceClient.set(key, group)
    }

    for (const [key, group] of byDeviceClient) {
      const [deviceId] = key.split('\u0000') as [string]
      await this.authRefreshRepo.updateRevokedAndReason(
        userId,
        deviceId,
        true,
        em,
        WalnutAdminConstRevokeRTType.userKickOther,
        group.clientType,
      )
    }

    await runAfterCommit(async () => {
      for (const [key, group] of byDeviceClient) {
        const [deviceId] = key.split('\u0000') as [string]
        let legacyHandled = false
        for (const row of group.rows) {
          if (row.sessionId !== null && row.sessionId !== '') {
            await this.authSessionService.revokeSession(userId, deviceId, row.sessionId)
          } else if (!legacyHandled) {
            // legacy 行只能按 clientType 清（同设备另一端会话必须保留）
            await this.authSessionService.revokeSessionByClientType(
              userId,
              deviceId,
              row.clientType ?? 'admin-web',
            )
            legacyHandled = true
          }
        }
      }
    })

    this.logger.log(`All sessions revoked: userId=${userId}, keepCurrent=${!!options.keepCurrent}`)

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.SESSION_REVOKE_ALL,
      outcome: 'success',
      userId,
      sessionId: currentSid ?? null,
      clientType: 'all',
      reason: options.keepCurrent === true ? 'keep-current' : 'revoke-all',
      meta: { revoked: targets.length },
    })

    return { revoked: targets.length }
  }

  private toSessionView(
    row: AuthRefreshTokenEntity,
    currentSid?: string,
    deviceMeta?: ISessionDeviceMeta,
  ) {
    const sid = row.sessionId ?? null

    return {
      sid,
      deviceId: row.deviceId,
      deviceName: deviceMeta?.deviceName ?? null,
      clientType: row.clientType,
      realm: row.realm,
      createdAt: row.createdAt,
      lastActiveAt: deviceMeta?.lastActiveAt ?? null,
      expiresAt: row.expiredAt,
      absoluteExpiresAt: row.absoluteExpiresAt,
      // 墓碑：现役行的撤销原因恒为 null；字段就位后客户端可在同一 DTO 上看到
      // 「这个会话为什么不在现役列表里」的服务端权威口径（列表按现役行过滤）。
      revokeReason: row.revokeReason ?? null,
      current: sid !== null && normalizeSid(sid) === normalizeSid(currentSid ?? ''),
    }
  }
}

/** sid 归一：RT JWT 里是 32 位 hex，PG uuid 列带连字符 —— 比较前统一去连字符小写 */
function normalizeSid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}
