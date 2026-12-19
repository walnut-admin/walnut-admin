import type { DataSourceOptions, EntityManager } from 'typeorm'
import type {
  ISessionMaintenanceFilter,
  ISessionMaintenanceRawRow,
  ISessionMaintenanceRetryCursor,
  ISessionMaintenanceStats,
} from './session-maintenance.dto'
import { Injectable, OnModuleDestroy } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { ClientTypeList } from '@walnut/contract'
import { DataSource } from 'typeorm'

/** 待清理会话键每批读取行数（游标分页；服务逐批处理，覆盖 >1000 行不遗漏） */
export const SESSION_KEY_RETRY_BATCH_SIZE = 500

/**
 * 存量会话维护的 Repository。
 * 独立成 `.basic.repository.ts`（消费方只有维护服务，不 @Global）；清理是运维动作，
 * `sys_user` 的 FORCE RLS 会让运行时 app 连接 JOIN 空集，所以惰性建一条管理通道
 * （`DATABASE_PG_USER/PASS`，与迁移 / db:export / seed 同源）。
 * SQL 只筛候选；原因分类由 Service 复用 contract 的映射完成。
 */
@Injectable()
export class SessionMaintenanceBasicRepository implements OnModuleDestroy {
  private adminDataSource: DataSource | undefined

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly appDataSource: DataSource,
    private readonly configService: ConfigService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.adminDataSource?.isInitialized === true) {
      await this.adminDataSource.destroy()
    }
    this.adminDataSource = undefined
  }

  /**
   * 管理通道（懒连接）：host / port / database 沿用运行时连接，凭据取 `DATABASE_PG_USER/PASS`
   * （superuser / BYPASSRLS）。缺凭据时受控报错，不回退到 app 角色 —— 回退会让 RLS
   * 静默把 `sys_user` 过滤成空集，dry-run 报告「total=0」看起来像没事。
   */
  private async getMaintenanceDataSource(): Promise<DataSource> {
    if (this.adminDataSource?.isInitialized === true) {
      return this.adminDataSource
    }

    const adminUser = this.configService.get<string>('DATABASE_PG_USER')
    const adminPass = this.configService.get<string>('DATABASE_PG_PASS')

    if (adminUser === undefined || adminPass === undefined) {
      throw new Error(
        '[SessionMaintenance] 缺少 DATABASE_PG_USER / DATABASE_PG_PASS：清理走管理通道' +
          '（与迁移 / db:export 同源），不能用受 RLS 约束的运行时角色。请先 `pnpm setup-env`。',
      )
    }

    const dataSource = this.createAdminDataSource(adminUser, adminPass)

    await dataSource.initialize()
    try {
      // 误配成运行时 RLS 角色时 `sys_user` 会被 FORCE RLS 过滤成空集，dry-run 假报 total=0；
      // 启动即查 current_user 的 BYPASSRLS / SUPERUSER，非管理角色受控报错。
      await assertMaintenanceDataSourcePrivileges(dataSource)
    } catch (error) {
      await dataSource.destroy().catch(() => undefined)
      throw error
    }
    this.adminDataSource = dataSource

    return dataSource
  }

  /** 测试接缝：子类可替换为假 DataSource（不连 PG 验证启动 preflight） */
  protected createAdminDataSource(adminUser: string, adminPass: string): DataSource {
    const options = buildMaintenanceAdminDataSourceOptions(
      this.appDataSource.options as unknown as IMaintenanceRuntimeDataSourceOptions,
      adminUser,
      adminPass,
    )
    return new DataSource(options)
  }

  private async getManager(em?: EntityManager): Promise<EntityManager> {
    return em ?? (await this.getMaintenanceDataSource()).manager
  }

  /** 现役行中的存量异常行（可定向 user / device；apply 事务内传 lock=true） */
  async listLegacy(
    filter: ISessionMaintenanceFilter,
    em?: EntityManager,
    options?: { lock?: boolean },
  ): Promise<ISessionMaintenanceRawRow[]> {
    // 合法端集合从 contract `ClientTypeList` 生成占位符，禁止在 SQL 里硬编码四端，
    // 否则 contract 新增端类型时维护任务会把它判成 unknown 并批量撤销。
    const params: unknown[] = [...ClientTypeList]
    const clientTypePlaceholders = ClientTypeList.map((_, index) => `$${index + 1}`).join(', ')
    const conditions = [
      'rt.revoked = false',
      'rt.expired_at > now()',
      `(
         rt.realm <> u.realm
         OR rt.client_type NOT IN (${clientTypePlaceholders})
       )`,
    ]

    if (filter.userId !== undefined && filter.userId !== '') {
      params.push(normalizeMaintenanceUserId(filter.userId))
      conditions.push(`replace(lower(rt.user_id::text), '-', '') = $${params.length}`)
    }

    if (filter.deviceId !== undefined && filter.deviceId !== '') {
      params.push(filter.deviceId)
      conditions.push(`rt.device_id = $${params.length}`)
    }

    const lockClause = options?.lock === true ? ' FOR UPDATE OF rt' : ''
    const manager = await this.getManager(em)

    return manager.query(
      `SELECT rt.id,
              rt.user_id AS "userId",
              rt.device_id AS "deviceId",
              rt.client_type AS "clientType",
              rt.realm,
              u.realm AS "userRealm",
              rt.session_id AS "sessionId",
              rt.expired_at AS "expiredAt",
              rt.created_at AS "createdAt"
         FROM auth_refresh_token rt
         JOIN sys_user u ON u.id = rt.user_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY rt.created_at ASC${lockClause}`,
      params,
    )
  }

  /**
   * 单事务内「锁读候选 → 按 id 批量撤销」。只动 `revoked=false`：
   * 历轮 rotate 旧行的 `revoke_reason` 不被覆盖；重复 apply 第二次读到空集 →
   * 幂等返回 0。返回的是**实际被撤销**的行（并发下可能少于候选）。
   */
  async revokeLegacy(filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceRawRow[]> {
    const dataSource = await this.getMaintenanceDataSource()

    return dataSource.transaction(async (em) => {
      const candidates = await this.listLegacy(filter, em, { lock: true })

      if (candidates.length === 0) {
        return []
      }

      // TypeORM 1.x 的 PostgresQueryRunner 对 UPDATE/DELETE 返回 `[rows, affectedCount]`
      // （PostgresQueryRunner.query：raw.command === 'UPDATE' → raw = [rows, rowCount]）；
      // 只取第一段 RETURNING 行，别把 rowCount 当行对象。
      const [updatedRows] = await em.query<[Array<{ id: string }>, number]>(
        `UPDATE auth_refresh_token
            SET revoked = true,
                revoke_reason = $2,
                legacy_session_cleanup_pending = (session_id IS NOT NULL)
          WHERE id = ANY($1::uuid[])
            AND revoked = false
        RETURNING id`,
        [candidates.map((row) => row.id), WalnutAdminConstRevokeRTType.forceQuitOnline],
      )

      const updatedIds = new Set(updatedRows.map((row) => row.id))
      return candidates.filter((row) => updatedIds.has(row.id))
    })
  }

  /**
   * 幂等重跑：历史上由维护任务撤销（`forceQuitOnline`）且仍带待清理标记的行。
   * 仅含 `session_id IS NOT NULL` 的现成行；按 `(created_at, id)` 升序游标分页，
   * 覆盖超过 1000 行不遗漏；成功清理后会清掉标记，不再重复处理。
   * 普通管理员 forceQuitOnline 行标记为 false，不在扫描面内。
   */
  async listRevokedForSessionKeyRetry(
    filter: ISessionMaintenanceFilter,
    cursor?: ISessionMaintenanceRetryCursor,
    limit: number = SESSION_KEY_RETRY_BATCH_SIZE,
  ): Promise<ISessionMaintenanceRawRow[]> {
    const params: unknown[] = [WalnutAdminConstRevokeRTType.forceQuitOnline]
    const conditions = [
      'rt.revoked = true',
      'rt.revoke_reason = $1',
      // session_id 是 uuid 列：非 NULL 即非空，不能拿 '' 比较（PG 会把 '' 转入 uuid 报错）
      'rt.session_id IS NOT NULL',
      'rt.legacy_session_cleanup_pending = true',
    ]

    if (filter.userId !== undefined && filter.userId !== '') {
      params.push(normalizeMaintenanceUserId(filter.userId))
      conditions.push(`replace(lower(rt.user_id::text), '-', '') = $${params.length}`)
    }

    if (filter.deviceId !== undefined && filter.deviceId !== '') {
      params.push(filter.deviceId)
      conditions.push(`rt.device_id = $${params.length}`)
    }

    if (cursor !== undefined) {
      params.push(cursor.createdAt, cursor.id)
      conditions.push(
        `(rt.created_at, rt.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
      )
    }

    params.push(Math.max(1, Math.trunc(limit)))
    const manager = await this.getManager()

    return manager.query(
      `SELECT rt.id,
              rt.user_id AS "userId",
              rt.device_id AS "deviceId",
              rt.client_type AS "clientType",
              rt.realm,
              u.realm AS "userRealm",
              rt.session_id AS "sessionId",
              rt.expired_at AS "expiredAt",
              rt.created_at AS "createdAt"
         FROM auth_refresh_token rt
         JOIN sys_user u ON u.id = rt.user_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY rt.created_at ASC, rt.id ASC
        LIMIT $${params.length}`,
      params,
    )
  }

  /** 会话键已成功删除后清除待清理标记（幂等；缺失/已清行不动） */
  async clearSessionKeyCleanupPending(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return
    const manager = await this.getManager()
    await manager.query(
      `UPDATE auth_refresh_token
          SET legacy_session_cleanup_pending = false
        WHERE id = ANY($1::uuid[])
          AND legacy_session_cleanup_pending = true`,
      [ids],
    )
  }

  /** 清理目标（host / port / database / role，不含密码）：--expect-db / --expect-host 的断言源 */
  async getTargetInfo(): Promise<{
    host: string
    port: number
    database: string
    role: string
  }> {
    const dataSource = await this.getMaintenanceDataSource()
    const rows: Array<{ role: string }> = await dataSource.manager.query(
      'SELECT current_user AS role',
    )
    const options = this.appDataSource.options as {
      host?: string
      port?: number
      database?: string
    }

    return {
      host: options.host ?? '',
      port: options.port ?? 0,
      database: options.database ?? '',
      role: rows[0]?.role ?? '',
    }
  }

  /** 活跃会话基线：现役行总数 + 按端 / 域分组（不含任何行级凭据） */
  async getActiveStats(): Promise<ISessionMaintenanceStats> {
    const manager = await this.getManager()
    // GROUP BY 直接按行值分组、不硬编码端集：新增端自动进入 byClientType，
    // 不会像 listLegacy 的 NOT IN / CASE 那样漏改后把新端当 legacy。
    const rows: Array<{ clientType: string; realm: string; count: number | string }> =
      await manager.query(
        `SELECT client_type AS "clientType",
                realm,
                count(*)::int AS count
           FROM auth_refresh_token
          WHERE revoked = false
            AND expired_at > now()
          GROUP BY client_type, realm`,
      )

    const stats: ISessionMaintenanceStats = { total: 0, byClientType: {}, byRealm: {} }

    for (const row of rows) {
      const count = Number(row.count)
      stats.total += count
      stats.byClientType[row.clientType] = (stats.byClientType[row.clientType] ?? 0) + count
      stats.byRealm[row.realm] = (stats.byRealm[row.realm] ?? 0) + count
    }

    return stats
  }
}

/** UUID 归一：去连字符 + 小写（与 `AuthSessionService` 的 sid 归一同口径） */
export function normalizeMaintenanceUserId(value: string): string {
  return value.trim().replaceAll('-', '').toLowerCase()
}

/** 运行时 DataSource.options 里与连接相关的子集（兼容不同 TypeORM 选项形态） */
export interface IMaintenanceRuntimeDataSourceOptions {
  host?: string
  port?: number
  database?: string
  ssl?: boolean | object
  extra?: Record<string, unknown>
  connectTimeoutMS?: number
  applicationName?: string
  poolSize?: number
}

/**
 * 管理通道与运行时连接保持连接选项 parity（SSL / statement_timeout / 超时 / 应用名等）。
 * 只继承连接参数，不继承实体 / 迁移 / 同步配置；凭据固定用 `DATABASE_PG_USER/PASS`（管理角色）。
 */
export function buildMaintenanceAdminDataSourceOptions(
  runtimeOptions: IMaintenanceRuntimeDataSourceOptions,
  adminUser: string,
  adminPass: string,
): DataSourceOptions {
  const options: DataSourceOptions = {
    type: 'postgres',
    host: runtimeOptions.host,
    port: runtimeOptions.port,
    database: runtimeOptions.database,
    username: adminUser,
    password: adminPass,
    entities: [],
    synchronize: false,
    migrations: [],
    logging: ['error'],
    ...(runtimeOptions.ssl !== undefined ? { ssl: runtimeOptions.ssl as never } : {}),
    ...(runtimeOptions.extra !== undefined ? { extra: { ...runtimeOptions.extra } } : {}),
    ...(runtimeOptions.connectTimeoutMS !== undefined
      ? { connectTimeoutMS: runtimeOptions.connectTimeoutMS }
      : {}),
    ...(runtimeOptions.applicationName !== undefined
      ? { applicationName: runtimeOptions.applicationName }
      : {}),
    ...(runtimeOptions.poolSize !== undefined ? { poolSize: runtimeOptions.poolSize } : {}),
  }

  return options
}

interface IMaintenanceRolePrivileges {
  role: string
  rolbypassrls: boolean
  rolsuper: boolean
}

/**
 * 管理通道 preflight —— 当前角色必须 superuser 或 BYPASSRLS，否则 `sys_user` 的
 * FORCE RLS 会把存量候选过滤成空集（dry-run 看起来「没事」）。失败时抛出带角色名的受控错误。
 */
export async function assertMaintenanceDataSourcePrivileges(
  dataSource: Pick<DataSource, 'manager'>,
): Promise<IMaintenanceRolePrivileges> {
  const rows = await dataSource.manager.query<IMaintenanceRolePrivileges[]>(
    `SELECT current_user AS role,
            r.rolbypassrls,
            r.rolsuper
       FROM pg_roles r
      WHERE r.rolname = current_user`,
  )
  const privileges = rows[0]

  if (
    privileges === undefined ||
    (privileges.rolbypassrls !== true && privileges.rolsuper !== true)
  ) {
    throw new Error(
      `[SessionMaintenance] 管理通道角色 ${privileges?.role ?? 'unknown'} 缺少 BYPASSRLS/SUPERUSER：` +
        '请把 DATABASE_PG_USER 配成迁移 / db:export 同源的管理角色，不能用受 FORCE RLS 约束的运行时角色。',
    )
  }

  return {
    role: privileges.role,
    rolbypassrls: privileges.rolbypassrls === true,
    rolsuper: privileges.rolsuper === true,
  }
}
