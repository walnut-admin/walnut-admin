import type { IWalnutAdminRequestList } from '@walnut-server/list'
import type { EntityManager } from 'typeorm'
import { Injectable, Logger } from '@nestjs/common'

import type { AppMonitorUserEntity } from './entity/monitor-user.entity'
import { AuthRefreshSharedService, AuthSignoutService } from '@walnut-server/auth'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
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
   * @description main service to update user state（心跳 upsert）
   * 行键 = 服务端从签名 Cookie 解析的 deviceId（请求体 visitorId 只作校验，已存行不一致 → 40099 不写库）。
   * 空/纯空白 deviceId（device/initial 前匿名心跳）直接返回 false，不查库不写库，避免写出幽灵行占住 uq_monitor_visitor；
   * 历史空 deviceId 幽灵行在真实 deviceId 到达时由 resolveVisitorRowBeforeInsert 条件收养（行键仍为 deviceId）。
   */
  async updateState(
    deviceId: string,
    // `visitorId`（原始指纹）已从 AppMonitorUserDTOBase 摘出（响应面不再回显）——
    // B6 起它是**校验字段**而不是行键，在交叉类型里显式声明，契约不藏在基座里。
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

    const visitorId = dto.visitorId

    // 请求体不得携带 deviceId（wire 层已摘除；这里再挡一次，防止将来谁把字段加回 DTO）
    // —— 行键与写值只有一个真源：入参 deviceId（= 签名 Cookie 解析结果）。
    delete updatePayload.deviceId

    let doc: AppMonitorUserEntity | null = null

    // visitorId 只作校验，判据落在「这台设备已经登记过哪个指纹」—— 行键是不可伪造的
    // deviceId，而 B5 之后指纹与身份之间没有可计算关系，没有比「已存行」更硬的判据。
    // 首写放行（登记），之后不一致即受控 40099，且**不写库**。
    if (!isNil(visitorId)) {
      const boundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(deviceKey, em)

      if (boundRow !== null && boundRow.visitorId !== visitorId) {
        throw new WalnutAdminExceptionRequestDataError(
          `monitor state visitorId does not belong to this device (device ${deviceKey} is already bound to another visitorId)`,
        )
      }

      // 本设备还没有行：先收敛 visitorId 的既有归属（历史幽灵行可收养，别的设备的行拒绝接管）。
      if (boundRow === null) {
        doc = await this.resolveVisitorRowBeforeInsert(visitorId, deviceKey, updatePayload, em)
      }
    }

    if (doc === null) {
      // update doc（nil 值剔除；auth=false 的 userId 清零在上面显式补回）
      // 行键 = deviceId（服务端解析）；visitorId 已过归属校验，随首行登记落库。
      doc = await this.appMonitorUserRepoService.findOneAndUpdate(
        { deviceId: deviceKey },
        { ...updatePayload, deviceId: deviceKey },
        { upsert: true },
        em,
      )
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
   * 真实 deviceId 首次到达且本设备无行：无 visitor 行返回 null；历史空 deviceId 幽灵行条件收养；
   * 已绑定别的真实设备 → 40099。收养并发未命中时重读归属：本设备已落地交给 upsert，
   * 被别的设备抢先收养仍 → 40099，避免直接 insert 撞 uq_monitor_visitor。
   */
  private async resolveVisitorRowBeforeInsert(
    visitorId: string,
    deviceId: string,
    updatePayload: Record<string, unknown>,
    em: EntityManager,
  ): Promise<AppMonitorUserEntity | null> {
    const visitorRow = await this.appMonitorUserRepoService.findFirstByVisitorId(visitorId, em)

    if (visitorRow === null) {
      return null
    }

    const adoptPayload = { ...updatePayload, visitorId } as Partial<AppMonitorUserEntity>

    if (!isBlankDeviceId(visitorRow.deviceId)) {
      throw new WalnutAdminExceptionRequestDataError(
        `monitor state visitorId does not belong to this device (visitorId is already bound to another device)`,
      )
    }

    const adopted = await this.appMonitorUserRepoService.adoptPhantomRow(
      visitorRow.id,
      visitorId,
      deviceId,
      adoptPayload,
      em,
    )

    if (adopted !== null) {
      return adopted
    }

    // 条件更新未命中：幽灵行在两读之间被并发心跳改写了，按最新状态重新收敛。
    const racedBoundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(deviceId, em)

    if (racedBoundRow !== null) {
      if (racedBoundRow.visitorId !== visitorId) {
        throw new WalnutAdminExceptionRequestDataError(
          `monitor state visitorId does not belong to this device (device ${deviceId} is already bound to another visitorId)`,
        )
      }

      return null
    }

    const racedVisitorRow = await this.appMonitorUserRepoService.findFirstByVisitorId(visitorId, em)

    if (racedVisitorRow === null) {
      return null
    }

    if (!isBlankDeviceId(racedVisitorRow.deviceId)) {
      throw new WalnutAdminExceptionRequestDataError(
        `monitor state visitorId does not belong to this device (visitorId is already bound to another device)`,
      )
    }

    // 极端情况（状态仍为空）：再试一次条件收养；仍失败则回落 upsert（由唯一键异常兜底）。
    return this.appMonitorUserRepoService.adoptPhantomRow(
      racedVisitorRow.id,
      visitorId,
      deviceId,
      adoptPayload,
      em,
    )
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
