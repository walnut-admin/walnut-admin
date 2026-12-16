import type { EntityManager } from 'typeorm'
import type { IIdentityDeviceService, IIdentityMonitorRepository } from '../../identity.ports'
import type { IUserDevicePopulatedUser } from '../repo/user_device.repo.service'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { isDev } from '@walnut-server/config/utils/env'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import isNil from 'lodash/isNil.js'
import {
  WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE,
  WALNUT_ADMIN_IDENTITY_MONITOR_REPOSITORY,
} from '../../identity.ports'
import { SysUserDeviceRepositoryService } from '../repo/user_device.repo.service'

/**
 * 迁移：事务句柄签名 `dbSession?: ClientSession` → `em?: EntityManager`
 * （本模块数据面已全量在 PG；仍有 Mongo 写腿的消费方（auth 系）经编译期红点逐一把
 * session 参数摘除，见各消费方适配注释）。
 */
@Injectable()
export class SysUserDeviceSharedService {
  private readonly logger = new Logger(SysUserDeviceSharedService.name)

  constructor(
    private readonly userDeviceRepo: SysUserDeviceRepositoryService,
    @Inject(WALNUT_ADMIN_IDENTITY_MONITOR_REPOSITORY)
    private readonly monitorRepo: IIdentityMonitorRepository,

    @Inject(WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE)
    private readonly deviceService: IIdentityDeviceService,
  ) {}

  /**
   * @description get trusted devices of user
   */
  async getUserDeviceTrusted(userId: string, deviceId: string, em?: EntityManager) {
    const device = await this.userDeviceRepo.findTrustedDevice(userId, deviceId, em)
    return this.userDeviceRepo.isTrustedAndValid(device)
  }

  /**
   * @description get all users by device id sys_user_device 没有解绑标记、绑定也不删行（bind 是
   * `ON CONFLICT DO UPDATE` 幂等 upsert，全仓无 unbind/delete 通道）—— 表里现存行
   * 就是该设备的**全部绑定历史**。旧实现在 Mongo 时代只放行 user populate 缺失的行
   * （悬空引用），PG 侧 populate 恒命中 → 恒空数组；现在改为返回绑定行上的真实用户，按 lastActiveAt 降序（repo 查询序）。
   */
  async getAllUsersByDeviceId(
    deviceId: string,
  ): Promise<Array<IUserDevicePopulatedUser & { lastActiveAt: Date | null }>> {
    const docs = await this.userDeviceRepo.findAllUserInCurrentDevice(deviceId)
    return docs
      .filter((i): i is typeof i & { user: IUserDevicePopulatedUser } => !isNil(i.user?.id))
      .map((i) => Object.assign({}, i.user, { lastActiveAt: i.lastActiveAt }))
  }

  /**
   * @description bind device for user
   * @returns new document
   */
  async bindDeviceForUser(userId: string, deviceId: string, em?: EntityManager) {
    this.logger.log(`Bind device for user, userId: ${userId}, deviceId: ${deviceId}`)
    const deviceName = await this.deviceService.getDeviceNameByDeviceId(deviceId, em)

    this.logger.log(`Extracted Device name: ${deviceName}`)

    return this.userDeviceRepo.upsertDevice(userId, deviceId, deviceName, em)
  }

  /**
   * @description update trusted status for user device
   */
  async updateTrustedStatusForUserDevice(
    userId: string,
    deviceId: string,
    trusted: boolean,
    em?: EntityManager,
  ) {
    const trustedExpiredAt = trusted ? await this.userDeviceRepo.resolveTrustedExpiredAt() : null

    return this.userDeviceRepo.updateTrustedStatus(userId, deviceId, trusted, trustedExpiredAt, em)
  }

  /**
   * @description update device active status for cron jobs violently deactivate devices that have not been active for last 5 minutes
   * execute this method every 5 minutes （设备追踪）：残留设备行**只标记 stale、不再物理删除**。删行会让「cookie 还在、行没了」变成 40605 死胡同，也会把 banned / locked 一起抹掉
   * （= 等一个 cron tick 就能重置换掉封禁）。计数口径随之从 deletedCount 改为 staleCount。性能（cron N+1 批）：旧实现逐设备 `findActiveByDeviceId` + `updateDeviceActive` / `markDeviceStale` + `delMonitorByDeviceId`
   * —— 每台设备 2~4 条语句、且 monitor 那两条各自单开一层 system 事务（N 台设备 = 3N 层事务）。现在：**1 条批量读**（活跃时间）→ 内存分组（Map 索引，O(n)）→「应停用」「应标 stale」两组各一次批量写 + 一次批量删 monitor 行。语句数：1 + 1 + 1 + 1 + 1，与设备数无关。
   */
  async updateDeviceActiveStatusForCronJob() {
    if (isDev) {
      return {
        matchedCount: 0,
        modifiedCount: 0,
        staleCount: 0,
      }
    }

    const thresholdTime = AppDayjs().subtract(5, 'minute').toDate()
    const activeDevices = await this.deviceService.getAllActiveDevices()

    // 1. 一次批量取活跃时间（空集不发查询：`IN` 在 PG 是语法错误，也没必要往返一次）
    const monitorRows =
      activeDevices.length > 0
        ? await this.monitorRepo.findActiveByDeviceIds(
            activeDevices.map((device) => device.deviceId),
          )
        : []

    // 2. 建 deviceId → lastActiveAt 索引：旧实现是逐设备 findOne（N 条查询），
    // 这里一条查询 + O(n) 建表；同一 deviceId 多行时先到先得（对齐 findOne 任取语义）
    const lastActiveAtByDevice = new Map<string, Date | null>()
    for (const row of monitorRows) {
      if (!lastActiveAtByDevice.has(row.deviceId)) {
        lastActiveAtByDevice.set(row.deviceId, row.lastActiveAt)
      }
    }

    // 3. 内存分组（O(n)），产出两个待批量写的 id 集合
    const deviceIdsToDeactivate: string[] = []
    const deviceIdsToMarkStale: string[] = []

    for (const device of activeDevices) {
      const hasMonitorRecord = lastActiveAtByDevice.has(device.deviceId)
      const lastActiveAt = lastActiveAtByDevice.get(device.deviceId) ?? null

      if (hasMonitorRecord && lastActiveAt !== null) {
        const isInactiveTooLong = AppDayjs(lastActiveAt).isBefore(thresholdTime)

        if (isInactiveTooLong) {
          deviceIdsToDeactivate.push(device.deviceId)
        }
      } else {
        // no last active at, this means this device may been generated by api but not real browser activity
        // 只打 stale 标记，不删 sys_device 行（行与 cookie 生命周期解耦）
        // monitor record 仍然清掉 —— 设备真回来时心跳会按 visitorId 重新 upsert
        deviceIdsToMarkStale.push(device.deviceId)
      }
    }

    // 4. 批量写：停用组
    let modifiedCount = 0
    if (deviceIdsToDeactivate.length > 0) {
      await this.deviceService.updateDeviceActiveByIds(deviceIdsToDeactivate, false)
      // 计数口径与原实现一致：进入分支即计一次（旧实现的 ++ 发生在 updateDeviceActive 返回之前）
      modifiedCount = deviceIdsToDeactivate.length
    }

    // 5. 批量写：stale 组（标记行数按实际落库行计，对齐旧实现「返回快照才 ++」的语义）
    let staleCount = 0
    if (deviceIdsToMarkStale.length > 0) {
      staleCount = await this.deviceService.markDeviceStaleByIds(deviceIdsToMarkStale)
      await this.monitorRepo.deleteByDeviceIds(deviceIdsToMarkStale)
    }

    return {
      matchedCount: activeDevices.length,
      modifiedCount,
      staleCount,
    }
  }
}
