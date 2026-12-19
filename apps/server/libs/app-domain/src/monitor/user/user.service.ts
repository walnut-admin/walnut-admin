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
   * 同指纹多设备合法：已有行保留原值；无行先收养空 deviceId 幽灵行，否则用真实 visitorId 建行（无占位值）。
   * 缺失 visitorId → 新行 NULL（HTTP DTO 仍必填）；同 deviceId 并发首写靠事务级 advisory 锁串行。
   * 空 deviceId 直接 false 不读不写。详见 ledger §11 / docs/backend/modules/app-shared.md。
   */
  async updateState(
    deviceId: string,
    // `visitorId`（原始指纹）已从 AppMonitorUserDTOBase 摘出（响应面不再回显）——
    // 在交叉类型里显式声明，契约不藏在基座里；只在首写登记 / 收养幽灵行时使用，
    // 已有行不因请求体里的指纹不同而拒绝或回写（见方法注释）。
    dto: Partial<AppMonitorUserDTOBase> & { visitorId?: string },
    em: EntityManager,
  ) {
    const deviceKey = typeof deviceId === 'string' ? deviceId.trim() : ''

    // 不变量：没有服务端 deviceId 就不创建/更新 monitor 行（否则写成空 device_id 幽灵行）。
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
    // visitorId 只由本方法按语义显式写入（已有行永不回写；空 / 纯空白不落假值）。
    delete updatePayload.visitorId

    // 事务级设备锁：同一 deviceId 的并发首写串行（两路都看到「无行」时不会各插一行）。
    // 活跃事务内才生效（控制器心跳走 @WalnutTx）；单测 / 非事务调用退化为 no-op。
    await this.appMonitorUserRepoService.lockDeviceStateScope(deviceKey, em)

    const upsert = async (payload: Record<string, unknown>) =>
      this.appMonitorUserRepoService.findOneAndUpdate(
        { deviceId: deviceKey },
        { ...payload, deviceId: deviceKey },
        { upsert: true },
        em,
      )

    let doc: AppMonitorUserEntity | null = null
    const boundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(deviceKey, em)

    if (boundRow !== null) {
      // 已有行：保留首次登记的 visitorId（指纹漂移 / 多设备身份共享指纹都只更新状态）。
      delete updatePayload.visitorId
      doc = await upsert(updatePayload)
    } else {
      // 无本设备行：先尝试收养历史「空 deviceId + 同 visitorId」幽灵行（不碰已绑定真实设备的行）。
      if (!isNil(visitorId)) {
        doc = await this.adoptPhantomRowForDevice(visitorId, deviceKey, updatePayload, em)
      }

      if (doc === null) {
        // 并发兜底（锁 no-op 的调用方）：两读之间同设备行可能已被其它请求落地。
        const racedBoundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(
          deviceKey,
          em,
        )

        if (racedBoundRow !== null) {
          // 保留并发落地行的 visitorId，本次请求不回写。
          delete updatePayload.visitorId
          doc = await upsert(updatePayload)
        } else {
          // 同指纹多设备合法：即便该指纹已被别的真实设备登记，也用真实 visitorId 建本设备行
          // （不抢旧行、不 40099）。visitorId 缺失时走列可空（NULL），不再构造假指纹。
          if (!isNil(visitorId)) {
            updatePayload.visitorId = visitorId
          }
          doc = await upsert(updatePayload)
        }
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
   * 尝试收养历史「空 deviceId 幽灵行」：只按 visitorId 找 device_id 为空白的行，条件更新
   * （adoptPhantomRow 的 WHERE 再验一次），并发被抢时重读；重试仍失败或本设备行已被并发
   * 落地则返回 null，由 updateState 决定「按已有行更新 / 用真实 visitorId 新建本设备行」。
   * 注意：visitor_id 非唯一后同一指纹可能有多行，不能按 visitorId 任取行当「已占用」。
   */
  private async adoptPhantomRowForDevice(
    visitorId: string,
    deviceId: string,
    updatePayload: Record<string, unknown>,
    em: EntityManager,
  ): Promise<AppMonitorUserEntity | null> {
    const adoptPayload = { ...updatePayload, visitorId } as Partial<AppMonitorUserEntity>

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const phantomRow = await this.appMonitorUserRepoService.findFirstPhantomByVisitorId(
        visitorId,
        em,
      )

      if (phantomRow === null) {
        return null
      }

      const adopted = await this.appMonitorUserRepoService.adoptPhantomRow(
        phantomRow.id,
        visitorId,
        deviceId,
        adoptPayload,
        em,
      )

      if (adopted !== null) {
        return adopted
      }

      // 条件更新未命中：幽灵行在两读之间被并发改写。本设备若已被并发请求落地，立刻收手
      // （避免再收养另一条幽灵行导致同设备两行）；否则重读（可能还有更早的另一条幽灵行）。
      const racedBoundRow = await this.appMonitorUserRepoService.findFirstByDeviceId(deviceId, em)
      if (racedBoundRow !== null) {
        return null
      }
    }

    return null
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
        // visitor_id 可空：缺指纹的历史行没有可用的 socket 房间，空串等价「不按指纹广播」；
        // 真正生效的撤销是 doSignout 的 RT revoke + 会话/设备缓存清理（按 deviceId）。
        fingerprint: appMonitor.visitorId ?? '',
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
