import type { EntityManager } from 'typeorm'
import type {
  IIdentityDeviceService,
  IIdentityMonitorRepository,
  IIdentitySignoutService,
} from '../identity.ports'
import { Inject, Injectable } from '@nestjs/common'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import {
  WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE,
  WALNUT_ADMIN_IDENTITY_MONITOR_REPOSITORY,
  WALNUT_ADMIN_IDENTITY_SIGNOUT_SERVICE,
} from '../identity.ports'
import { getDeviceLocationString } from '../shared/device-location'
import { SysUserLockSharedService } from '../user_lock/shared/user_lock.shared.service'
import { SysUserDeviceRepositoryService } from './repo/user_device.repo.service'

/**
 * 迁移：populate 链（user_device → device → monitor_user）两表均已迁 PG，改为按
 * 业务键 device_id 应用层装回（对照 Mongo 版 populate 出参字段，形态不变）；事务句柄
 * `dbSession` → `em`。归一：doSignout 的 refresh 写腿亦迁 PG —— forceQuit /
 * lock / unlock 的双句柄收成单 em。
 */
@Injectable()
export class SysUserDeviceService {
  constructor(
    private readonly userDeviceRepo: SysUserDeviceRepositoryService,
    @Inject(WALNUT_ADMIN_IDENTITY_MONITOR_REPOSITORY)
    private readonly monitorRepo: IIdentityMonitorRepository,

    @Inject(WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE)
    private readonly deviceService: IIdentityDeviceService,
    private readonly userLockSharedService: SysUserLockSharedService,
    @Inject(WALNUT_ADMIN_IDENTITY_SIGNOUT_SERVICE)
    private readonly signoutService: IIdentitySignoutService,
  ) {}

  /**
   * @description get current user device list 性能（user_device 列表 N+1 治理）：旧实现每台设备 2 条点查
   * （`findDeviceByDeviceId` + `findFirstByDeviceId`，后者仅在 device 命中时发），
   * 包在裸全量 `Promise.all` 里 —— N 台设备 = N ~ 2N 条查询，设备多时会打爆连接池。
   * 现在固定「1 条列表读 + 2 条批量读（设备 / monitor）」+ 内存装配。
   */
  async getCurrentUserDeviceList(userId: string, deviceId: string) {
    const list = await this.userDeviceRepo.findAllDevicesForCurrentUser(userId)

    // 空集直接返回：旧实现对空数组的两个 Promise.all 本来就不发查询，这里提前返回
    // 保证「0 设备 = 0 条批量读」（`IN` 在 PG 也是语法错误）
    if (list.length === 0) {
      return []
    }

    // 同一 deviceId 只取一次（uq_user_device 保证列表内本就不会重复，这里作防御）：
    // 旧循环里重复项各自拿到同一行，Map 装配后出参仍逐项展开，语义不变
    const deviceIds = [...new Set(list.map((item) => item.deviceId))]

    // 两条批量读并行。旧实现「device 缺失就不查 monitor 行」，批量腿独立取回后
    // 在装配处用同一门槛收敛（见下）
    const [deviceByDeviceId, monitorUserByDeviceId] = await Promise.all([
      this.deviceService.findDeviceByDeviceIds(deviceIds),
      this.monitorRepo.findFirstByDeviceIds(deviceIds),
    ])

    // 装配按 `list` 原序 + 末尾同一比较器排序：出参与旧实现逐字一致（含同 lastActiveAt
    // 时 Array#sort 稳定性带来的原序保留）
    return list
      .map((item) => {
        const device = deviceByDeviceId.get(item.deviceId) ?? null
        // 与旧实现同门槛：device 缺失时 monitorUser 恒为 null（即使批量读回了残留行）
        const monitorUser = device ? (monitorUserByDeviceId.get(item.deviceId) ?? null) : null

        return {
          deviceId: item?.deviceId,
          deviceName: item?.deviceName,
          locked: item?.locked,
          lastActiveAt: item?.lastActiveAt,
          deviceType: (device?.deviceInfo?.type as string) ?? undefined,
          current: item?.deviceId === deviceId,
          auth: (monitorUser?.auth as boolean) ?? undefined,
          location: device ? getDeviceLocationString(device) : undefined,
        }
      })
      .sort((a, b) => (b.lastActiveAt?.getTime() ?? 0) - (a.lastActiveAt?.getTime() ?? 0))
  }

  /**
   * @description update user device name
   */
  async updateUserDeviceName(userId: string, deviceId: string, deviceName: string) {
    await this.userDeviceRepo.updateUserDeviceName(userId, deviceId, deviceName)
    return true
  }

  /**
   * @description force quit user device
   */
  async forceQuitUserDevice(userId: string, deviceId: string, em?: EntityManager) {
    const monitorUser = await this.monitorRepo.findByUserIdAndDeviceId(userId, deviceId, em)
    if (!monitorUser) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    await this.signoutService.doSignout(
      userId,
      {
        trigger: 'user-kick-other',
        deviceId,
        // visitor_id 可空：缺指纹的行没有可用的 socket 房间，空串 = 不按指纹广播
        // （真正生效的是 doSignout 的 RT revoke + 按 deviceId 清会话/设备缓存）。
        fingerprint: monitorUser.visitorId ?? '',
        isOnline: !monitorUser.left,
      },
      em,
    )
    return true
  }

  /**
   * @description lock user device
   */
  async lockUserDeviceWithUserIdAndDeviceId(userId: string, deviceId: string, em?: EntityManager) {
    const monitorUser = await this.monitorRepo.findByUserIdAndDeviceId(userId, deviceId)
    if (!monitorUser) {
      throw new WalnutAdminExceptionDataNotFound()
    }
    return this.userLockSharedService.lockUserDevice(
      userId,
      deviceId,
      monitorUser.visitorId ?? '',
      {},
      em,
    )
  }

  /**
   * @description unlock user device
   */
  async unlockUserDeviceWithUserIdAndDeviceId(
    userId: string,
    deviceId: string,
    lockHashPwd: string,
    em?: EntityManager,
  ) {
    const monitorUser = await this.monitorRepo.findByUserIdAndDeviceId(userId, deviceId)
    if (!monitorUser) {
      throw new WalnutAdminExceptionDataNotFound()
    }
    return this.userLockSharedService.unLockUserDevice(
      userId,
      deviceId,
      monitorUser.visitorId ?? '',
      lockHashPwd,
      em,
    )
  }
}
