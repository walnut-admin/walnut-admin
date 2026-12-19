import type { IWalnutAdminRequestList } from '@walnut-server/list'
import type { EntityManager } from 'typeorm'
import { Injectable, Logger } from '@nestjs/common'

import type { AppMonitorUserEntity } from './entity/monitor-user.entity'
import { AuthRefreshSharedService, AuthSignoutService } from '@walnut-server/auth'
import { SysUserDeviceRepositoryService } from '@walnut-server/identity'
import {
  DataScopeService,
  SysDeviceRepositoryService,
  SysDeviceSharedService,
} from '@walnut-server/system'
import isNil from 'lodash/isNil.js'
import { AppMonitorUserDTOBase } from './dto/user.dto'
import { AppMonitorUserRepositoryService } from './repo/user.repo.service'
import { AppMonitorUserBasicRepository } from './user.basic.repository'

function isBlankDeviceId(deviceId: string | null | undefined): boolean {
  return deviceId === null || deviceId === undefined || deviceId.trim() === ''
}

/**
 * 指纹占位值前缀：visitor_id 列是 NOT NULL + 全局唯一（uq_monitor_visitor）。
 * 同一指纹可以合法地出现在多个「设备身份」上（清 cookie / 换隐私窗口 / 并发首写：
 * FingerprintJS 的 visitorId 是浏览器特征摘要，不会随 DEVICE_ID 重置而改变），
 * 但唯一约束只允许一行持有真实指纹。后来者不能抢别人的行（会跨设备篡改监控数据），
 * 也不该因此心跳永远 40099 —— 于是用本设备专属的占位值建自己的行。
 * 占位值不是真实指纹：管理端按 visitorId 过滤时只命中首次登记的那台设备；
 * 彻底修复（允许 visitor_id 非唯一 / 可空）需要 DB migration，本轮不改 schema。
 */
export const MONITOR_UNBOUND_VISITOR_PREFIX = 'unbound-device:'

export function monitorUnboundVisitorId(deviceId: string): string {
  return `${MONITOR_UNBOUND_VISITOR_PREFIX}${deviceId}`
}

function isPgUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; driverError?: { code?: string } } | null | undefined

  return candidate?.code === '23505' || candidate?.driverError?.code === '23505'
}

interface IVisitorBindingResolution {
  /** 已收养的历史空 deviceId 幽灵行；非 null 时 updateState 直接用它，不再 upsert。 */
  adopted: AppMonitorUserEntity | null
  /** 本次 upsert 写入的 visitorId；null = 已有行保留原 visitorId（不从请求体回写）。 */
  visitorId: string | null
}

/**
 * B6 迁移：monitor 列表聚合（$lookup device/user + matchConditions）改 basic repo 的
 * JOIN 版 `list()`；populate（read 的 device/user、updateState 的联动手腿）改按业务键
 * 应用层装回。事务句柄 `dbSession` → `em`。B7b 归一：doSignout 的 refresh 写腿亦迁
 * PG —— forceQuit 的双句柄收成单 em。
 */
@Injectable()
export class AppMonitorUserService {
  private readonly logger = new Logger(AppMonitorUserService.name)

  constructor(
    private readonly appMonitorUserBasicRepo: AppMonitorUserBasicRepository,
    private readonly sysUserDeviceRepo: SysUserDeviceRepositoryService,

    private readonly authRefreshSharedService: AuthRefreshSharedService,
    private readonly deviceSharedService: SysDeviceSharedService,
    private readonly deviceRepoService: SysDeviceRepositoryService,

    private readonly appMonitorUserRepoService: AppMonitorUserRepositoryService,
    private readonly signoutService: AuthSignoutService,
    private readonly dataScopeService: DataScopeService,
  ) {}

  /**
   * 心跳 upsert：行键 = 服务端从 Cookie 解析的 deviceId；visitorId 只作设备画像，不再让心跳 40099。
   * 根因（round2）与现口径（已有行保留原值 / 指纹被占或撞 23505 用 `unbound-device:<deviceId>`
   * 占位值建行 / 幽灵行仍收养）见 report 与 docs/shared/device.md；空 deviceId 直接 false 不读不写。
   */
  async updateState(
    deviceId: string,
    // `visitorId`（原始指纹）已从 AppMonitorUserDTOBase 摘出（响应面不再回显）——
    // 在交叉类型里显式声明，契约不藏在基座里；round3 起只在首写登记 / 收养幽灵行时使用，
    // 已有行不因请求体里的指纹不同而拒绝或回写（见方法注释）。
    dto: Partial<AppMonitorUserDTOBase> & { visitorId?: string },
    em: EntityManager,
  ) {
    const deviceKey = typeof deviceId === 'string' ? deviceId.trim() : ''

    // 不变量：没有服务端 deviceId 就不创建/更新 monitor 行（避免占住 uq_monitor_visitor）。
    if (deviceKey === '') {
      this.logger.debug('[UpdateState] | empty deviceId (pre-device heartbeat), skipped')
      return false
    }

    // auth=false 的清零必须绕开下面的 nil 过滤 —— 旧实现先把
    // dto.userId 置 null 再按 `!isNil` 过滤，null 被丢掉，已存在的行继续挂着上次登录
    // 的用户（在线监控显示「已登出但仍是某人」，最长持续到 02:00 cron）。这里单独记一个显式清零标志，在 payload 里显式写入 null（列可空）。
    const clearUserId = dto.auth === false

    const updatePayload = Object.fromEntries(Object.entries(dto).filter(([_, v]) => !isNil(v)))
    if (clearUserId) {
      updatePayload.userId = null
    }

    const visitorId =
      typeof dto.visitorId === 'string' && dto.visitorId.trim() !== '' ? dto.visitorId : undefined

    // 请求体不得携带 deviceId（wire 层已摘除；这里再挡一次，防止将来谁把字段加回 DTO）
    // —— 行键与写值只有一个真源：入参 deviceId（= 签名 Cookie 解析结果）。
    delete updatePayload.deviceId

    let doc: AppMonitorUserEntity | null = null

    if (!isNil(visitorId)) {
      const boundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(deviceKey, em)

      if (boundRow !== null) {
        // 已有行：保留首次登记的 visitorId（指纹漂移 / 多设备身份共享指纹都只更新状态）。
        delete updatePayload.visitorId
      } else {
        const resolved = await this.resolveVisitorBinding(visitorId, deviceKey, updatePayload, em)

        if (resolved.adopted !== null) {
          doc = resolved.adopted
        } else if (resolved.visitorId === null) {
          // 并发请求已为本设备落地行：交给普通 upsert 更新，不回写 visitorId。
          delete updatePayload.visitorId
        } else {
          updatePayload.visitorId = resolved.visitorId
        }
      }
    } else {
      // 列 NOT NULL + 全局唯一：缺指纹时写设备占位值（正常客户端恒带 visitorId，这里兜底）。
      updatePayload.visitorId = monitorUnboundVisitorId(deviceKey)
    }

    if (doc === null) {
      const upsert = async (payload: Record<string, unknown>) =>
        this.appMonitorUserRepoService.findOneAndUpdate(
          { deviceId: deviceKey },
          { ...payload, deviceId: deviceKey },
          { upsert: true },
          em,
        )

      try {
        // update doc（nil 值剔除；auth=false 的 userId 清零在上面显式补回）
        // 行键 = deviceId（服务端解析）。
        doc = await upsert(updatePayload)
      } catch (error) {
        // 并发首写同一 visitorId：两路都在归属检查时看到「指纹空闲」，一路 insert 撞
        // uq_monitor_visitor（23505）。不把正常心跳判成 40000/40099，改用占位值重试一次。
        const fallback = monitorUnboundVisitorId(deviceKey)
        if (!isPgUniqueViolation(error) || updatePayload.visitorId === fallback) {
          throw error
        }
        doc = await upsert({ ...updatePayload, visitorId: fallback })
      }
    }

    if (!doc) {
      this.logger.error(`[UpdateState] | monitor user not found: ${deviceKey}`)
      return false
    }

    // update user device last active at
    await this.sysUserDeviceRepo.updateUserDeviceLastActiveAt(deviceKey, doc.userId?.toString(), em)

    // update device active status
    await this.deviceSharedService.updateDeviceActive(deviceKey, !doc.left, em)

    return true
  }

  /**
   * 本设备无行时决定首行 visitorId：空闲用真实值；历史空 deviceId 幽灵行条件收养；
   * 已属另一真实设备 / 并发争夺失败 → 本设备占位值（不 40099、不抢旧行）。
   * 并发已落地本设备行时返回 visitorId:null（交给 upsert 保留原值）。
   */
  private async resolveVisitorBinding(
    visitorId: string,
    deviceId: string,
    updatePayload: Record<string, unknown>,
    em: EntityManager,
  ): Promise<IVisitorBindingResolution> {
    const visitorRow = await this.appMonitorUserRepoService.findFirstByVisitorId(visitorId, em)

    if (visitorRow === null) {
      return { adopted: null, visitorId }
    }

    if (!isBlankDeviceId(visitorRow.deviceId)) {
      // 指纹属于另一台真实设备：不接管旧行，也不拒绝本设备心跳 —— 用占位值建自己的行。
      return { adopted: null, visitorId: monitorUnboundVisitorId(deviceId) }
    }

    const adoptPayload = { ...updatePayload, visitorId } as Partial<AppMonitorUserEntity>
    const adopted = await this.appMonitorUserRepoService.adoptPhantomRow(
      visitorRow.id,
      visitorId,
      deviceId,
      adoptPayload,
      em,
    )

    if (adopted !== null) {
      return { adopted, visitorId }
    }

    // 条件更新未命中：幽灵行在两读之间被并发心跳改写了，按最新状态重新收敛。
    const racedBoundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(deviceId, em)

    if (racedBoundRow !== null) {
      // 本设备已被并发请求落地：保留它的 visitorId，交给 upsert 更新其余字段。
      return { adopted: null, visitorId: null }
    }

    const racedVisitorRow = await this.appMonitorUserRepoService.findFirstByVisitorId(visitorId, em)

    if (racedVisitorRow === null) {
      return { adopted: null, visitorId }
    }

    if (!isBlankDeviceId(racedVisitorRow.deviceId)) {
      return { adopted: null, visitorId: monitorUnboundVisitorId(deviceId) }
    }

    // 极端情况（状态仍为空）：再试一次条件收养；仍失败则用占位值建行（不撞唯一键）。
    const retried = await this.appMonitorUserRepoService.adoptPhantomRow(
      racedVisitorRow.id,
      visitorId,
      deviceId,
      adoptPayload,
      em,
    )

    return retried !== null
      ? { adopted: retried, visitorId }
      : { adopted: null, visitorId: monitorUnboundVisitorId(deviceId) }
  }

  /**
   * @description force quit through monitorId（B7b：单 em）
   * 数据权限：按行的 user_id 走 `assertUserInScope(actor, target)` —— 受限管理员踢
   * 部门外 / root/developer/safe user 目标 → 40105；actorId 必填（不得省略成全局放行）。
   * 匿名设备行（user_id 为空）没有用户会话可撤，直接返回 false。
   */
  async forceQuitByMonitorId(
    id: string,
    em: EntityManager | undefined,
    actorId: string,
  ): Promise<boolean> {
    const appMonitor = await this.appMonitorUserRepoService.findByMonitorId(id, em)

    if (appMonitor === null) {
      this.logger.warn(`monitor user not found: ${id}`)
      return false
    }

    const targetUserId = appMonitor.userId
    if (targetUserId === null || targetUserId === '') {
      this.logger.warn(`monitor row has no bound user, nothing to force quit: ${id}`)
      return false
    }

    // 在写路径之前校验：抛 40105 时 doSignout 一行都不会执行
    await this.dataScopeService.assertUserInScope(actorId, targetUserId, em)

    await this.signoutService.doSignout(
      targetUserId,
      {
        trigger: 'admin-kick',
        deviceId: appMonitor.deviceId as string,
        fingerprint: appMonitor.visitorId,
        isOnline: !appMonitor.left,
        // 操作者（发起 force-quit 的管理员）进入 ADMIN_KICK 审计的 actorId
        actorId,
      },
      em,
    )

    return true
  }

  /**
   * @description force quit through userId & deviceId, used for socket initial connection
   */
  async handleSocketInitForceQuit(userId: string, deviceId: string) {
    const { revoked, revokeReason } =
      await this.authRefreshSharedService.getTokenRevokedByDeviceIdAndUserId(deviceId, userId)

    if (revoked) {
      this.logger.log(
        `Device reconnect detected revoked token - user: ${userId}, device: ${deviceId}, reason: ${revokeReason}`,
      )

      // 只返回状态，不触发 doSignout
      return {
        shouldForceQuit: true,
        revokeReason,
      }
    }

    return {
      shouldForceQuit: false,
    }
  }

  /**
   * @description CRUD read
   * （Mongo 版 populate：device（deviceId/deviceName/deviceInfo/locationInfo/ip）与
   * user（_id/userName）→ PG 侧 device 直接按业务键取行；user 查 sys_user 同源表，
   * ETL 前为空数据窗口（phase3-plan §5））
   */
  async read(id: string) {
    const monitor = await this.appMonitorUserBasicRepo.readById(id)

    const device =
      monitor.deviceId !== null
        ? await this.deviceRepoService.findDeviceByDeviceId(monitor.deviceId)
        : null
    const user =
      monitor.userId !== null
        ? await this.appMonitorUserRepoService.findUserBriefById(monitor.userId)
        : null

    // 出参组装：显式取行字段 + populate 结果（类实例展开会丢原型）。visitorId 是
    // 请求面字段，响应面按刻意不回显，所以这里不拷。
    return {
      id: monitor.id,
      userId: monitor.userId,
      deviceId: monitor.deviceId,
      auth: monitor.auth,
      focus: monitor.focus,
      left: monitor.left,
      currentRouter: monitor.currentRouter,
      firstVisitAt: monitor.firstVisitAt,
      lastActiveAt: monitor.lastActiveAt,
      device,
      user,
    }
  }

  /**
   * @description monitor list, support device/user info and filter
   * （Mongo 版 $lookup + matchConditions 聚合 → basic repo 的 JOIN 版 list）
   */
  async list<T>(params: IWalnutAdminRequestList<T>) {
    return this.appMonitorUserBasicRepo.list(params)
  }
}
