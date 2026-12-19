import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import type { EntityManager } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { InjectDataSource } from '@nestjs/typeorm'
import {
  AUTH_DEVICE_TRUST_DAYS_DEFAULT,
  AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT,
} from '@walnut-server/const/app/auth'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { WalnutPGConnectionName, withWalnutSystemManager } from '@walnut-server/db'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import isNil from 'lodash/isNil.js'
import { DataSource } from 'typeorm'
import { SysUserDeviceEntity } from '../entity/user-device.entity'

export interface IUserDevicePopulatedUser {
  id: string
  userName: string | null
  nickName: string | null
}

/** 设备信任期默认值：旧实现的硬编码 30 天，配置缺失/脏值时保持同一语义 */
export const DEFAULT_TRUSTED_EXPIRED_DAYS = AUTH_DEVICE_TRUST_DAYS_DEFAULT

/** 信任期天数归一：只接受正数，其余（含 0 / 负数 / NaN）一律回落默认 30 天 */
export function resolveTrustedExpiredDays(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TRUSTED_EXPIRED_DAYS
}

/**
 * 迁移：Mongo model → PG 命名连接 DataSource。
 *
 * - **deviceId 是业务键**：本表 device_id 存的是 sys_device.device_id
 * （字符串业务键，FK → sys_device(device_id)），全部引用与校验按业务键走，不是行 id；
 * - user_id 是 PG uuid（FK → sys_user(id)）：user 迁移 + ETL 前为空数据窗口
 * （phase3-plan §5），user 一律查 PG 侧 sys_user 同源表；
 * - 事务句柄 `dbSession?: ClientSession` → `em?: EntityManager`（缺省连接级 manager）。
 */
@Injectable()
export class SysUserDeviceRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    // Policy Center auth.session.runtime.deviceTrustDays（observe 仅预览；enforce 才应用）
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  private getManager(em?: EntityManager) {
    return em ?? this.dataSource.manager
  }

  private getRepository(em?: EntityManager) {
    return this.getManager(em).getRepository(SysUserDeviceEntity)
  }

  private get trustedExpiredDays() {
    return resolveTrustedExpiredDays(this.configService.get('auth.device.trustDays'))
  }

  /**
   * @description calculate trusted expired date (configured days, default 30, from now)
   */
  getTrustedExpiredAt(expiredAt?: Date): Date {
    return this.addTrustedDays(expiredAt, this.trustedExpiredDays)
  }

  private addTrustedDays(expiredAt: Date | undefined, days: number): Date {
    const start = expiredAt || AppDayjs().toDate()
    return AppDayjs(start).add(days, 'day').toDate()
  }

  /**
   * 解析生效设备信任期（Policy Center auth.session.runtime.deviceTrustDays）：
   * enforce 应用候选值；observe 仅记录 would_apply，使用代码默认 30；失败 / 越界回落默认。
   */
  async resolveTrustedExpiredDays(): Promise<number> {
    if (this.policyRuntime === undefined) {
      return resolveTrustedExpiredDays(this.configService.get('auth.device.trustDays'))
    }
    const decision = await this.policyRuntime.resolveRuntimePolicy<{
      reuseGraceSeconds: number
      deviceTrustDays: number
    }>('auth.session.runtime', {
      baseline: {
        reuseGraceSeconds: AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT,
        deviceTrustDays: DEFAULT_TRUSTED_EXPIRED_DAYS,
      },
    })
    const value = decision.value.deviceTrustDays
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 365
      ? value
      : DEFAULT_TRUSTED_EXPIRED_DAYS
  }

  async resolveTrustedExpiredAt(expiredAt?: Date): Promise<Date> {
    return this.addTrustedDays(expiredAt, await this.resolveTrustedExpiredDays())
  }

  /**
   * @description check if device is expired
   */
  getIsDeviceExpired(trustedExpiredAt?: Date | null) {
    if (!trustedExpiredAt) {
      return false
    }
    return AppDayjs(trustedExpiredAt).isBefore()
  }

  /**
   * @description check if device is trusted and valid
   * fail-closed：trusted=true、trustedExpiredAt 存在且未过期、lastActiveAt 非空三者缺一不可
   * （null / 无效到期时间不能按「未过期」放行）。授予信任时 updateTrustedStatus 会同步记
   * lastActiveAt；旧数据 lastActiveAt=NULL 仍判不可信（重新 MFA 授予即修复），不放宽「从未活跃」。
   */
  isTrustedAndValid(device: SysUserDeviceEntity | null): boolean {
    if (!device) {
      return false
    }

    if (!device.trusted) {
      return false
    }

    if (device.lastActiveAt === null) {
      return false
    }

    // check if trusted expired（null / Invalid Date 一律视为不可信：
    // dayjs(null).isBefore(now) 返回 false，若不显式拦就会把「没有到期时间」放行成永久信任）
    if (!device.trustedExpiredAt) {
      return false
    }

    const trustedExpiredAt = AppDayjs(device.trustedExpiredAt)

    if (!trustedExpiredAt.isValid() || trustedExpiredAt.isBefore(AppDayjs())) {
      return false
    }

    return true
  }

  /**
   * @description check if device is inactive for specified days
   */
  getIsDeviceInactive(lastActiveAt?: Date | null, offsetDays = 7) {
    // If no last active time, consider it inactive
    if (!lastActiveAt) {
      return true
    }

    // Check if the cutoff time (X days ago) is after the last active time
    // If true, it means the device hasn't been active for X days
    return AppDayjs().subtract(offsetDays, 'day').isAfter(lastActiveAt)
  }

  /**
   * @description find all devices for current user
   */
  async findAllDevicesForCurrentUser(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({ where: { userId } })
  }

  /**
   * @description update user device name
   * （Mongo 版 findOneAndUpdate：命中即改，未命中返回 null，不抛）
   */
  async updateUserDeviceName(
    userId: string,
    deviceId: string,
    deviceName: string,
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)

    const target = await repository.findOne({ where: { userId, deviceId } })
    if (!target) {
      return null
    }

    target.deviceName = deviceName
    return repository.save(target)
  }

  /**
   * @description find all devices by device id with populated user
   * （Mongo 版 populate(USER, select userName nickName) → PG 侧按 user_id 批查 sys_user
   * 同源表并回 user；注册 SysUserEntity 后可换实体 JOIN）
   */
  async findAllUserInCurrentDevice(deviceId: string, em?: EntityManager) {
    // 数据权限三期：设备视角的用户补全（sys_user 已注册 RLS）；无 em 时走 system 事务，
    // 与 RLS 之前的“系统读腿”语义一致（设备管理端不看部门天花板）。
    return withWalnutSystemManager(this.dataSource, em, async (manager) => {
      const rows = await manager.getRepository(SysUserDeviceEntity).find({
        where: { deviceId },
        order: { lastActiveAt: 'DESC' },
      })

      const userIds = [...new Set(rows.map((r) => r.userId))]
      let users: IUserDevicePopulatedUser[] = []
      if (userIds.length > 0) {
        const rawUsers = await manager
          .createQueryBuilder()
          .select('u.id', 'id')
          .addSelect('u.user_name', 'userName')
          .addSelect('u.nick_name', 'nickName')
          .from('sys_user', 'u')
          .where('u.id IN (:...userIds)', { userIds })
          .getRawMany<{ id: string; userName: string | null; nickName: string | null }>()
        users = rawUsers
      }

      // 一次建 id → user 的 Map：旧实现在 rows.map 里 `users.find(...)`，是
      // O(设备行数 × 用户数) 的两两匹配（与 MFA cron 的同类缺陷同源）；这里降到 O(n + m)
      const userById = new Map(users.map((user) => [user.id, user]))

      return rows.map((row) => {
        const user = userById.get(row.userId) ?? null
        return Object.assign(row, { user })
      })
    })
  }

  /**
   * @description update last active at for device
   * Mongo 版原样镜像（含 isNil 分支的原始语义，勿"修正"）：userId 为 nil 时走
   * `{ userId, deviceId }` 分支 —— Mongo 里 `new Types.ObjectId(undefined)` 生成一个
   * 全新 id 恒匹配空集；PG 侧等价用一次性随机 uuid。userId 非 nil 时只按 deviceId 更新命中到的第一行（findOneAndUpdate 单行语义）。
   */
  async updateUserDeviceLastActiveAt(deviceId: string, userId?: string, em?: EntityManager) {
    const repository = this.getRepository(em)

    const where = isNil(userId) ? { userId: randomUUID(), deviceId } : { deviceId }

    const target = await repository.findOne({ where })
    if (!target) {
      return null
    }

    target.lastActiveAt = AppDayjs().toDate()
    return repository.save(target)
  }

  /**
   * @description touch last active at for the exact (user, device) row
   * 精确按 (userId, deviceId) 更新，不改 trusted / 到期 / locked；供已证明设备活跃的写腿
   * （QR exchange）调用，避免复用 updateUserDeviceLastActiveAt（userId 非 nil 仍只按 deviceId
   * 取首行）误更新同设备其他用户的行。无行返回 null、不造行（首次设备由登录绑定 upsert 建立）。
   */
  async touchUserDeviceLastActiveAt(userId: string, deviceId: string, em?: EntityManager) {
    const repository = this.getRepository(em)

    const target = await repository.findOne({ where: { userId, deviceId } })
    if (!target) {
      return null
    }

    target.lastActiveAt = AppDayjs().toDate()
    return repository.save(target)
  }

  /**
   * @description upsert device for user：check-then-insert 有并发首绑竞态（两请求同时 miss 后双插，
   * 一条撞 uq_user_device 拒绝）—— 改 `ON CONFLICT (user_id, device_id) DO UPDATE`
   * 幂等化：冲突即回写 device_name 并 RETURNING 既有行（TypeORM orUpdate + returning，
   * 不拼原生 SQL）。返回行恒为落库后的唯一一行。
   */
  async upsertDevice(userId: string, deviceId: string, deviceName: string, em?: EntityManager) {
    await this.getManager(em)
      .createQueryBuilder()
      .insert()
      .into(SysUserDeviceEntity)
      .values({ userId, deviceId, deviceName })
      .orUpdate(['device_name'], ['user_id', 'device_id'])
      .execute()

    // RETURNING 语义由复查承接（raw 列名是 snake_case，不经实体映射）：冲突路径
    // UPDATE 后行即唯一行，点查便宜且拿到的是受管实体
    return this.findByUserAndDevice(userId, deviceId, em) as Promise<SysUserDeviceEntity>
  }

  /**
   * @description find device by user and device id
   */
  async findByUserAndDevice(userId: string, deviceId: string, em?: EntityManager) {
    return this.getRepository(em).findOne({ where: { userId, deviceId } })
  }

  /**
   * @description update lock status for specific device
   */
  async updateLockStatusForThisUserAndThisDevice(
    userId: string,
    deviceId: string,
    locked: boolean,
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)

    const doc = await this.findByUserAndDevice(userId, deviceId, em)
    if (!doc) {
      return false
    }

    doc.locked = locked
    await repository.save(doc)
    return true
  }

  /**
   * @description update lock status for all user devices
   * （Mongo 版 updateMany({ userId, locked: { $ne: locked } }, { locked }) → QueryBuilder）
   */
  async updateLockStatusForAllDevices(userId: string, locked: boolean, em?: EntityManager) {
    await this.getRepository(em)
      .createQueryBuilder()
      .update(SysUserDeviceEntity)
      .set({ locked })
      .where('user_id = :userId AND locked <> :locked', { userId, locked })
      .execute()
    return true
  }

  /**
   * @description check if any device is locked for user
   */
  async isAnyDeviceLockedForUser(userId: string) {
    const doc = await this.findAnyLockedDevice(userId)
    return !!doc
  }

  /**
   * @description check if device is locked for user
   */
  async isDeviceLockedForUser(userId: string, deviceId: string) {
    const doc = await this.findLockedDevice(userId, deviceId)
    return !!doc
  }

  /**
   * @description find any locked device for user
   */
  async findAnyLockedDevice(userId: string) {
    return this.getRepository().findOne({
      where: { userId, locked: true },
    })
  }

  /**
   * @description find locked device by user and device id
   */
  async findLockedDevice(userId: string, deviceId: string) {
    return this.getRepository().findOne({
      where: { userId, deviceId, locked: true },
    })
  }

  /**
   * @description update trusted status for device
   * 授予信任（trusted=true）时同步把 lastActiveAt 记为此刻：MFA 刚在这台设备通过，它必然活跃；
   * 旧实现只写 trust 字段，Web 心跳缺失时 last_active_at 恒 NULL，isTrustedAndValid 永不成立。
   * 取消信任只清信任字段，不动 lastActiveAt（活跃 ≠ 可信）。
   */
  async updateTrustedStatus(
    userId: string,
    deviceId: string,
    trusted: boolean,
    trustedExpiredAt: Date | null,
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)

    const doc = await this.findByUserAndDevice(userId, deviceId, em)
    if (!doc) {
      return false
    }

    doc.trusted = trusted
    doc.trustedExpiredAt = trustedExpiredAt!
    if (trusted) {
      doc.lastActiveAt = AppDayjs().toDate()
    }
    await repository.save(doc)
    return true
  }

  /**
   * @description find trusted device for user
   */
  async findTrustedDevice(userId: string, deviceId: string, em?: EntityManager) {
    return this.getRepository(em).findOne({
      where: { userId, deviceId, trusted: true },
    })
  }
}
