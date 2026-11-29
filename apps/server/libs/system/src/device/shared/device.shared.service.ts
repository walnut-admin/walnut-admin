import type { EntityManager } from 'typeorm'
import type { IDeviceCacheRow } from '../repo/device.repo.service'
import { Injectable } from '@nestjs/common'
import { AppTechCacheDeviceService } from '@walnut-server/cache'
import { runAfterCommit } from '@walnut-server/db'
import chunk from 'lodash/chunk.js'
import { IDeviceLocationHistoryItem, SysDeviceEntity } from '../entity/device.entity'
import { SysDeviceRepositoryService } from '../repo/device.repo.service'

/**
 * 缓存双写的并发块大小。
 *
 * 判据：Redis SET 是亚毫秒级操作，20 路并发一轮就能把尾延迟摊平，又远小于
 * 「全量 Promise.all」会把事件循环 / Redis 连接占满的量级；逐块 await 保证
 * 同时最多 20 个在飞。
 */
const DEVICE_CACHE_WRITE_CHUNK_SIZE = 20

/**
 * B6 迁移：事务句柄签名 `dbSession?: ClientSession` → `em?: EntityManager`（纯透传）；
 * 位置历史的元素形状随 PG jsonb 列换成实体的 IDeviceLocationHistoryItem。
 */
@Injectable()
export class SysDeviceSharedService {
  constructor(
    private readonly sysDeviceRepoService: SysDeviceRepositoryService,
    private readonly cacheDeviceService: AppTechCacheDeviceService,
  ) {}

  /**
   * @description update device active status
   */
  async updateDeviceActive(deviceId: string, active: boolean, em?: EntityManager) {
    const target = await this.sysDeviceRepoService.findDeviceByDeviceIdAndUpdate(
      deviceId,
      { active },
      em,
    )

    if (!target) {
      return false
    }

    // update cache after transaction commit
    await runAfterCommit(async () => {
      await this.cacheDeviceService.setSysDeviceCache(target)
    })

    return target
  }

  /**
   * @description 批量启用/停用设备（设备活性 cron 的批量腿）
   *
   * DB 写入与缓存双写都是「与设备数无关的固定次数」：DB 按块 UPDATE，缓存按 20 路
   * 有界并发写（不允许 `Promise.all(全量)` 把连接池打爆）。
   *
   * @returns 实际更新行数
   */
  async updateDeviceActiveByIds(deviceIds: string[], active: boolean) {
    const rows = await this.sysDeviceRepoService.updateActiveByIds(deviceIds, active)
    await this.writeDeviceCaches(rows)
    return rows.length
  }

  /**
   * @description 批量标记设备 stale（拍板-5：不物理删行）
   * @returns 实际标记行数
   */
  async markDeviceStaleByIds(deviceIds: string[]) {
    const rows = await this.sysDeviceRepoService.markDeviceStaleByIds(deviceIds)
    await this.writeDeviceCaches(rows)
    return rows.length
  }

  /**
   * @description 按块双写 SYSTEM:DEVICE 缓存（提交后执行；无事务上下文时立即执行）
   */
  private async writeDeviceCaches(rows: IDeviceCacheRow[]) {
    if (rows.length === 0) {
      return
    }

    await runAfterCommit(async () => {
      for (const group of chunk(rows, DEVICE_CACHE_WRITE_CHUNK_SIZE)) {
        await Promise.all(group.map(async (row) => this.cacheDeviceService.setSysDeviceCache(row)))
      }
    })
  }

  /**
   * 获取设备的 IP 位置历史
   */
  async getIpLocationHistory(deviceId: string): Promise<IDeviceLocationHistoryItem[]> {
    return this.sysDeviceRepoService.getDeviceLocationHistory(deviceId)
  }

  /**
   * 获取设备当前位置信息
   */
  async getCurrentLocation(deviceId: string): Promise<SysDeviceEntity['locationInfo']> {
    return this.sysDeviceRepoService.getDeviceCurrentLocation(deviceId)
  }

  /**
   * 检查设备是否有位置跳变（异地登录检测）
   *
   * @param deviceId - Device ID
   * @param threshold - 位置变化阈值（默认：国家不同即为跳变）
   * @returns 是否发生位置跳变
   */
  async hasLocationJump(
    deviceId: string,
    threshold: 'country' | 'region' | 'city' = 'country',
  ): Promise<{
    hasJump: boolean
    from?: IDeviceLocationHistoryItem['location']
    to?: IDeviceLocationHistoryItem['location']
  }> {
    const history = await this.getIpLocationHistory(deviceId)

    if (history.length < 2) {
      return { hasJump: false }
    }

    // 比较最后两次位置
    const latest = history.at(-1)
    const previous = history.at(-2)

    if (!latest || !previous) {
      return { hasJump: false }
    }

    const latestLocation = latest.location ?? {}
    const previousLocation = previous.location ?? {}

    let hasJump = false

    switch (threshold) {
      case 'country':
        hasJump = latestLocation.country !== previousLocation.country
        break
      case 'region':
        hasJump =
          latestLocation.country !== previousLocation.country ||
          latestLocation.region !== previousLocation.region
        break
      case 'city':
        hasJump =
          latestLocation.country !== previousLocation.country ||
          latestLocation.region !== previousLocation.region ||
          latestLocation.city !== previousLocation.city
        break
    }

    return {
      hasJump,
      from: hasJump ? previous.location : undefined,
      to: hasJump ? latest.location : undefined,
    }
  }
}
