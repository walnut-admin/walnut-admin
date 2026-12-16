/* eslint-disable no-restricted-syntax -- 在线监控的系统通道：state/心跳/force-quit 走 socket 与守卫旁路（无 ALS 上下文），按 visitorId/deviceId 记账；面向管理端的 list/read 走 AppMonitorUserBasicRepository（已注入数据权限）。 */
import type {
  IIdentityMonitorDeviceActivityRow,
  IIdentityMonitorRepository,
  IIdentityMonitorUserRow,
} from '@walnut-server/identity'
import type {
  ISystemMonitorActiveUser,
  IWalnutAdminSystemMonitorActiveUserReader,
} from '@walnut-server/system'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName, withWalnutSystemManager } from '@walnut-server/db'
import { DataSource, In } from 'typeorm'
import { AppMonitorUserEntity } from '../entity/monitor-user.entity'

export interface IMonitorPopulatedUserBrief {
  id: string
  userName: string | null
}

/**
 * B6 迁移：Mongo model → PG 命名连接 DataSource。
 *
 * - userId / deviceId 是松引用（phase2 4.21 不建 FK）：user 侧查 PG `sys_user` 同源表
 *   （B7 注册实体后换实体 JOIN；ETL 前为空数据窗口，phase3-plan §5）；
 * - 事务句柄 `dbSession?: ClientSession` → `em?: EntityManager`（缺省连接级 manager）。
 */
@Injectable()
/** implements 是端口绑定的编译期守护（user_device 只认端口）。 */
export class AppMonitorUserRepositoryService
  implements IIdentityMonitorRepository, IWalnutAdminSystemMonitorActiveUserReader
{
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  /**
   * 数据权限三期：app_monitor_user / sys_user 都已注册 RLS（缺省 anonymous）。
   * 在线监控的 state/心跳/force-quit 走 socket 与守卫旁路（无请求事务），必须显式
   * system 事务；管理端 list/read 走基类仓库（scoped），不受这里影响。
   */
  private async withSystemManager<T>(
    em: EntityManager | undefined,
    fn: (manager: EntityManager) => Promise<T>,
  ) {
    return withWalnutSystemManager(this.dataSource, em, fn)
  }

  /**
   * @description find monitor by filter and update
   * （Mongo 版 findOneAndUpdate(filter, update, options) 的窄化等价：命中即整体赋值保存，未命中且 upsert 时插入后回读（让 DB 默认值列进实体），未命中且非 upsert 返回 null）
   * ## 行键
   * `filter` 现在是**业务键 device_id**（服务端从签名 Cookie 解析），不再是请求体里的 visitorId —— 后者由客户端自报，拿它当行键等于把别人的行交出去。`visitorId` 的归属校验在 **service** 层做（收尾：判据从「HMAC(指纹) ==deviceId」改成「与本设备已存行的 visitor_id 比」，见 AppMonitorUserService.updateState）：那是策略判定，不是数据访问；repo 只认 filter。
   */
  async findOneAndUpdate(
    filter: { deviceId: string },
    update: Partial<AppMonitorUserEntity>,
    options: { upsert: boolean },
    em?: EntityManager,
  ) {
    const deviceId = typeof filter.deviceId === 'string' ? filter.deviceId.trim() : ''

    // 不变量兜底：monitor 行键不得为空（service 已先行拦截；这里保证任何调用方都不会
    // 写出空 device_id 的幽灵行占住 uq_monitor_visitor）。空键对齐「未命中」语义，
    // 不写库、返回 null。
    if (deviceId === '') {
      return null
    }

    return this.withSystemManager(em, async (manager) => {
      const repository = manager.getRepository(AppMonitorUserEntity)

      // 写集里的 deviceId 同样归一：空/缺省时保持 filter 的行键，避免 update 把列洗空。
      const updateDeviceId =
        typeof update.deviceId === 'string' && update.deviceId.trim() !== ''
          ? update.deviceId.trim()
          : deviceId
      const normalizedUpdate: Partial<AppMonitorUserEntity> = {
        ...update,
        deviceId: updateDeviceId,
      }

      const target = await repository.findOne({ where: { deviceId } })

      if (!target) {
        if (!options.upsert) {
          return null
        }

        // 首行登记：visitorId 由 service 校过（与**本设备已存行**的 visitor_id 比，判据见
        // AppMonitorUserService.updateState）后随 update 一起落库。B5 起不需要 HMAC：行键是
        // 不可伪造的 deviceId（服务端签发、随签名 cookie 携带），指纹只活在请求面、是风控特征而非身份根 —— 判的是「同一设备不许换指纹」，不是「指纹能推出设备」。
        await repository.insert({ ...filter, ...normalizedUpdate, deviceId: updateDeviceId })
        return repository.findOne({ where: { deviceId: updateDeviceId } })
      }

      Object.assign(target, normalizedUpdate)
      return repository.save(target)
    })
  }

  /**
   * @description find monitor by monitor user document id
   */
  async findByMonitorId(id: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(AppMonitorUserEntity).findOne({ where: { id } }),
    )
  }

  /**
   * @description find active monitor by device id (not left)
   * 单键读腿（点查/集成用例）。同一设备可能因脏数据有多行 active，显式排序保证可复现；
   * scope 判定必须走 `findActiveUsersByDeviceId` 全量，不能赌任意一行。
   * TODO: 清理存量多行后补部分唯一索引 `(device_id) WHERE is_left = false`。
   */
  async findActiveByDeviceId(deviceId: string) {
    return this.withSystemManager(undefined, async (manager) =>
      manager
        .getRepository(AppMonitorUserEntity)
        .findOne({ where: { left: false, deviceId }, order: { lastActiveAt: 'DESC', id: 'ASC' } }),
    )
  }

  /**
   * @description 设备全部 active 行对应用户（by-id 写的数据权限判定）
   * 多行时逐一判定、任一越界即拒绝；user_id 松引用，缺失的用户行跳过。
   */
  async findActiveUsersByDeviceId(deviceId: string): Promise<ISystemMonitorActiveUser[]> {
    return this.withSystemManager(undefined, async (manager) => {
      const rows = await manager.getRepository(AppMonitorUserEntity).find({
        where: { left: false, deviceId },
        select: { userId: true },
        order: { lastActiveAt: 'DESC', id: 'ASC' },
      })

      const userIds = [...new Set(rows.flatMap((row) => (row.userId === null ? [] : [row.userId])))]

      if (userIds.length === 0) {
        return []
      }

      const users = await Promise.all(
        userIds.map(async (userId) => this.findUserBriefById(userId, manager)),
      )

      return users.filter((user): user is ISystemMonitorActiveUser => user !== null)
    })
  }

  /**
   * @description 批量取「未离开」监控行的最后活跃时间（设备活性 cron批量批）
   * 旧实现逐设备 `findActiveByDeviceId`：app_monitor_user 在 RLS 表清单里，每条都要单独开一层 system 事务（BEGIN / set_config / SELECT / COMMIT），N 台设备= N 层事务。批量后固定 1 条语句。空集直接返回空数组（`IN ()` 在 PG 是语法错误）。
   */
  async findActiveByDeviceIds(deviceIds: string[]): Promise<IIdentityMonitorDeviceActivityRow[]> {
    if (deviceIds.length === 0) {
      return []
    }

    return this.withSystemManager(undefined, async (manager) => {
      const rows = await manager.getRepository(AppMonitorUserEntity).find({
        where: { left: false, deviceId: In(deviceIds) },
        select: { deviceId: true, lastActiveAt: true },
      })

      // deviceId 列可空（松引用），但 IN 过滤后不可能为空；null 兜底成跳过
      return rows.flatMap((row) =>
        row.deviceId === null ? [] : [{ deviceId: row.deviceId, lastActiveAt: row.lastActiveAt }],
      )
    })
  }

  /**
   * @description find first monitor by device id（对齐 Mongo 版 deviceId virtual
   * justOne 的"任取一行"语义，不筛 left）
   */
  async findFirstByDeviceId(deviceId: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(AppMonitorUserEntity).findOne({ where: { deviceId } }),
    )
  }

  /**
   * @description find monitor row by visitor id（visitor_id 唯一，一访客一行）
   * 用于心跳首落时识别历史「空 deviceId 幽灵行」与检查 visitorId 是否已绑定其它设备。
   */
  async findFirstByVisitorId(visitorId: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(AppMonitorUserEntity).findOne({ where: { visitorId } }),
    )
  }

  /**
   * @description 安全收养历史「空 deviceId 幽灵行」（旧客户端在 device/initial 前写心跳留下的行）
   * 仅当 id / visitorId 命中且 device_id 仍为空白（NULL/''/纯空白）时条件更新为真实 deviceId；
   * 并发已改写时受影响行数为 0 返回 null（由 service 重判归属）；空目标 deviceId 不写库返回 null。
   */
  async adoptPhantomRow(
    id: string,
    visitorId: string,
    deviceId: string,
    update: Partial<AppMonitorUserEntity>,
    em?: EntityManager,
  ) {
    const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : ''

    if (normalizedDeviceId === '') {
      return null
    }

    return this.withSystemManager(em, async (manager) => {
      const repository = manager.getRepository(AppMonitorUserEntity)

      const result = await repository
        .createQueryBuilder()
        .update(AppMonitorUserEntity)
        .set({ ...update, deviceId: normalizedDeviceId, visitorId })
        .where('id = :id', { id })
        .andWhere('visitor_id = :visitorId', { visitorId })
        .andWhere("(device_id IS NULL OR btrim(device_id) = '')")
        .execute()

      if ((result.affected ?? 0) === 0) {
        return null
      }

      return repository.findOne({ where: { id } })
    })
  }

  /**
   * @description 按 deviceId 批量取 monitor 行的窄字段（用户设备列表的批量读腿）
   * 旧实现逐设备 `findFirstByDeviceId`：app_monitor_user 在 RLS 表清单里，无 em 时每条都要单独开一层 system 事务（BEGIN / set_config / SELECT / COMMIT）。这里固定 1 条 IN 读 + Map 索引。
   * 语义与逐条版一致：不筛 left（对齐 `findOne` 任取一行）；同一 deviceId 多行时先到先得（state 按 deviceId upsert，正常不会发生多行）；缺行不进 Map。空集直接返回空 Map（`IN ()` 在 PG 是语法错误）。
   */
  async findFirstByDeviceIds(
    deviceIds: string[],
    em?: EntityManager,
  ): Promise<Map<string, IIdentityMonitorUserRow>> {
    if (deviceIds.length === 0) {
      return new Map()
    }

    return this.withSystemManager(em, async (manager) => {
      const rows = await manager.getRepository(AppMonitorUserEntity).find({
        where: { deviceId: In(deviceIds) },
        select: { deviceId: true, visitorId: true, auth: true, left: true, lastActiveAt: true },
      })

      // deviceId 列可空（松引用），但 IN 过滤后不可能为空；null 兜底成跳过
      const byDeviceId = new Map<string, IIdentityMonitorUserRow>()
      for (const row of rows) {
        if (row.deviceId !== null && !byDeviceId.has(row.deviceId)) {
          byDeviceId.set(row.deviceId, row)
        }
      }

      return byDeviceId
    })
  }

  /**
   * @description 按设备批量删 monitor 行（天留存清理专用）
   * 由留存清理在**同一个 system 事务**里调用（传入 `em`）—— 设备行与监控行要么一起没了、要么都在，否则留下的孤儿 `visitor_id` 会把同指纹的下一次首行登记钉成 23505 → 40000。
   * 空数组直接返回 0（`IN ()` 在 PG 是语法错误，别把它交给数据库判）。
   */
  async deleteByDeviceIds(deviceIds: string[], em?: EntityManager) {
    if (deviceIds.length === 0) {
      return 0
    }

    return this.withSystemManager(em, async (manager) => {
      const result = await manager
        .getRepository(AppMonitorUserEntity)
        .delete({ deviceId: In(deviceIds) })
      return result.affected ?? 0
    })
  }

  /**
   * @description find all monitors by user id
   */
  async findAllByUserId(userId: string) {
    return this.withSystemManager(undefined, async (manager) =>
      manager.getRepository(AppMonitorUserEntity).find({ where: { userId } }),
    )
  }

  /**
   * @description find monitor by user id and device id
   */
  async findByUserIdAndDeviceId(userId: string, deviceId: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(AppMonitorUserEntity).findOne({ where: { userId, deviceId } }),
    )
  }

  /**
   * @description find monitor with populated user
   * （Mongo 版 populate(USER, select nickName userName) → PG 侧按 user_id 查 sys_user
   * 同源表；B7 注册 SysUserEntity 后换实体 JOIN）
   */
  async findActiveUserByDeviceId(deviceId: string) {
    return this.withSystemManager(undefined, async (manager) => {
      const monitorData = await manager
        .getRepository(AppMonitorUserEntity)
        .findOne({ where: { left: false, deviceId }, order: { lastActiveAt: 'DESC', id: 'ASC' } })

      if (monitorData === null || monitorData.userId === null) {
        return null
      }

      return this.findUserBriefById(monitorData.userId, manager)
    })
  }

  /**
   * @description 按行 id 查 sys_user 简要字段（read 的 user 出参）
   */
  async findUserBriefById(userId: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) => {
      const user = await manager
        .createQueryBuilder()
        .select('u.id', 'id')
        .addSelect('u.user_name', 'userName')
        .addSelect('u.nick_name', 'nickName')
        .from('sys_user', 'u')
        .where('u.id = :userId', { userId })
        .getRawOne<{ id: string; userName: string | null; nickName: string | null }>()

      if (!user) {
        return null
      }

      return user
    })
  }

  /**
   * @description 更新 monitor 行（cron 任务把过期访客置为未认证，对照 Mongo 版
   * `monitorData.save()`）
   */
  async updateAuthState(monitor: AppMonitorUserEntity, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) => {
      monitor.auth = false
      monitor.userId = null
      return manager.getRepository(AppMonitorUserEntity).save(monitor)
    })
  }
}
