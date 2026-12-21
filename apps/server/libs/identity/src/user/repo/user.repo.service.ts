/* eslint-disable no-restricted-syntax -- 登录/鉴权系统通道：本服务是 user 的「系统读腿」（AT payload 组装、junction 实时 membership、角色切换校验、恢复），必须在无 ALS 上下文的 guard 链里直连库；行级数据权限只覆盖 HTTP 处理器内的基类仓库，见 common/repository/data-scope.ts 豁免清单。*/
import type { IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName, withWalnutSystemManager } from '@walnut-server/db'
import chunk from 'lodash/chunk.js'
import { DataSource, In } from 'typeorm'
import { SysRoleEntity } from '../../shared/sys-role.entity'
import { SysUserRoleEntity } from '../entity/user-role.entity'
import { SysUserEntity } from '../entity/user.entity'
import { assertNoSafeRoleAssignment } from '../role-assignment'

/**
 * 批量写 `IN (...)` 的分块大小。
 * 判据：PG 的绑定参数上限是 65535，500 个 id / 语句远低于上限；同时把单条 UPDATE 的
 * 行锁范围与语句耗时压成「可预测的小块」（cron 没有外层事务，逐块提交即可）。
 */
const USER_ID_CHUNK_SIZE = 500

/**
 * user 行 + Mongo 版 populate virtual 的读出形态（roles_list 为 PG sys_role
 * 行数组；roles_count 与之同步组装 —— 对照 Mongo 版 `user.populate(ROLES_LIST)`
 * + virtual 注入）
 */
export interface ISysUserPopulated extends SysUserEntity {
  roles_list: SysRoleEntity[]
  roles_count: number
}

/**
 * 迁移：Mongo model → PG 命名连接 DataSource。
 * - 跨模块消费的仓库服务直持 DataSource（lang.repo.service / user_device 同款形态）；
 * - 方法面与 Mongo 版一一对齐，事务句柄 `dbSession?: ClientSession` → `em?: EntityManager`
 * （缺省连接级 manager）；auth 系消费方在 归一前传 `ctx.em`；
 * - `new Types.ObjectId(userId)` 包装全部摘除（phase3-plan §4 项）：uuid 直传；
 * - roles_list：Mongo 版 populate virtual → sys_user_role junction JOIN
 * （phase2 4.1；Mongo 版读出的是 sys_role 文档数组，PG 侧为 sys_role 行数组，字段同名）。
 */
@Injectable()
export class SysUserRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  /**
   * 数据权限三期：sys_user 已注册 RLS（缺省 anonymous）。系统读腿在无 em 时必须
   * 开一条 system 事务（登录链 / guard / 缓存失效反查都不在请求事务里）；带 em
   * 的调用沿用调用方事务（会计入当前用户天花板）。
   */
  private async withSystemManager<T>(
    em: EntityManager | undefined,
    fn: (manager: EntityManager) => Promise<T>,
  ) {
    return withWalnutSystemManager(this.dataSource, em, fn)
  }

  /**
   * @description find all users
   */
  async findAllUsers(em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(SysUserEntity).find(),
    )
  }

  /**
   * @description find user by user id
   */
  async findUserByUserId(userId: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(SysUserEntity).findOne({ where: { id: userId } }),
    )
  }

  /**
   * @description find user by user name
   */
  async findUserByUserName(userName: string, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(SysUserEntity).findOne({ where: { userName } }),
    )
  }

  /**
   * @description 某部门集合下的全部 userId（数据权限：部门移动/删除时的
   * 缓存失效反查腿 —— dept.service 经 DataScopeService.invalidateForDept* 调用）
   */
  async findUserIdsByDeptIds(deptIds: string[], em?: EntityManager): Promise<string[]> {
    if (deptIds.length === 0) {
      return []
    }

    return this.withSystemManager(em, async (manager) => {
      const rows = await manager.getRepository(SysUserEntity).find({
        where: { deptId: In(deptIds) },
        select: { id: true },
      })
      return rows.map((i) => i.id)
    })
  }

  /**
   * @description find user by id and update（returnDocument: 'after' 语义：返回更新后行）
   *
   * 只 SET 传入字段（原子部分更新）。旧实现 `findOne → 改字段 → save` 会把读取时的整行
   * 旧值写回：并发 `currentRole` 与 `roleMode` 切换时后写方覆盖先写方（lost update）。
   */
  async findUserByIdAndUpdate(id: string, update: Partial<SysUserEntity>, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) => {
      const repository = manager.getRepository(SysUserEntity)

      const patch: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(update)) {
        if (k !== 'id' && v !== undefined) patch[k] = v
      }
      if (Object.keys(patch).length > 0) {
        const result = await repository.update({ id }, patch as never)
        if ((result.affected ?? 0) === 0) return null
      }
      return repository.findOne({ where: { id } })
    })
  }

  /**
   * @description 用户维度已开启 `mfa_setup` 的 id 集合（MFA 收敛 cron 的候选集）
   * 只取主键：旧实现 `findAllUsers` 把 sys_user 整行（含密码散列、jsonb 配置等）
   * 全表载入内存后再 filter —— 用户量大时既费 IO 也费 GC，判据只需要 id。
   */
  async findUserIdsWithMfaSetup(em?: EntityManager): Promise<string[]> {
    return this.withSystemManager(em, async (manager) => {
      const rows = await manager.getRepository(SysUserEntity).find({
        where: { mfaSetup: true },
        select: { id: true },
      })
      return rows.map((row) => row.id)
    })
  }

  /**
   * @description 按 id 集合批量写 `mfa_setup`（MFA 收敛 cron）旧实现逐用户 `findOne + save`：每个用户 2 条语句、且各自包一层 system 事务
   * （BEGIN / set_config / SELECT / UPDATE / COMMIT）。这里一条 UPDATE 覆盖一块 id，
   * 语句数与用户数无关；分块的理由见 `USER_ID_CHUNK_SIZE`。
   * @returns 实际更新行数（不存在的 id 不计数 —— 对齐 `findUserByIdAndUpdate` 命中不到就返回 null、静默跳过的语义）
   */
  async updateMfaSetupByIds(ids: string[], mfaSetup: boolean, em?: EntityManager): Promise<number> {
    if (ids.length === 0) {
      return 0
    }

    return this.withSystemManager(em, async (manager) => {
      const repository = manager.getRepository(SysUserEntity)

      let affected = 0
      for (const idChunk of chunk(ids, USER_ID_CHUNK_SIZE)) {
        const result = await repository.update({ id: In(idChunk) }, { mfaSetup })
        affected += result.affected ?? 0
      }

      return affected
    })
  }

  /**
   * @description check user existence by payload, return user if existed, otherwise return null
   */
  async checkUserExistence(payload: Partial<SysUserEntity>, em?: EntityManager) {
    return this.withSystemManager(em, async (manager) =>
      manager.getRepository(SysUserEntity).findOne({ where: payload as never }),
    )
  }

  /**
   * @description create a new user（主行 + roles junction 同一事务写入，对齐 Mongo 版
   * create 的数组默认值语义；形参 em 已是事务内句柄时直接复用，缺省才自起事务 ——
   * 分支形态对照 Mongo 版 `if (dbSession)`）
   */
  async createUser(payload: Partial<SysUserEntity> & { roles?: string[] }, em?: EntityManager) {
    // junction 赋值点：显式 roles 与 defaultRole 回落最终都到这里，
    // safe role 在任何入口都不允许写进用户。
    assertNoSafeRoleAssignment(payload.roles)

    const run = async (manager: EntityManager) => {
      const repository = manager.getRepository(SysUserEntity)
      const { roles, ...userData } = payload

      const created = await repository.save(repository.create(userData))

      const finalRoles = roles ?? []
      const junction = manager.getRepository(SysUserRoleEntity)
      await junction.delete({ userId: created.id })
      if (finalRoles.length > 0) {
        await junction.insert(finalRoles.map((roleId) => ({ userId: created.id, roleId })))
      }

      return Object.assign(created, { roles: finalRoles })
    }

    // 无 em 时必须是 system 事务（不是裸 dataSource.transaction）：事务里要有
    // set_config，否则 sys_user 的 INSERT 会撞 fail-closed 策略。
    return this.withSystemManager(em, run)
  }

  /**
   * @description 某 user 的角色行（Mongo 版 populate virtual 的 junction 读腿）。
   * 对照 Mongo 版 populate 无 match —— 不筛 role.status，状态判定在业务层
   * （user.shared.checkUserAndRoleStatus）。传入 `realm` 时只返回该账号域的角色 —— app 用户不会进入 admin 角色轴
   * （junction 里若残留跨域绑定，也不参与 AT 快照 / root 短路 / 权限计算）。
   */
  async populatedRolesList(
    userId: string,
    em?: EntityManager,
    realm?: IWalnutAdminRealm | null,
  ): Promise<SysRoleEntity[]> {
    // sys_role / sys_user_role 都是 RLS 豁免表（junction 与全局配置），池级 manager 安全
    // 显式按 junction 的 role_id 排序 —— 旧实现没有 ORDER BY，`roleNames[0]` 由数据库返回顺序决定（不同查询计划/不同库可能不同）。`role_id ASC`
    // 是 junction 复合主键的第二列，等价于「junction 内的稳定顺序」；root 短路已改成 `roleNames.includes(root)`（不再依赖首位），这里的顺序只影响展示与回退取首角色。
    const query = (em ?? this.dataSource.manager)
      .createQueryBuilder(SysRoleEntity, 'role')
      .innerJoin(SysUserRoleEntity, 'user_role', 'user_role.roleId = role.id')
      .where('user_role.userId = :userId', { userId })
      .orderBy('user_role.roleId', 'ASC')

    if (realm !== undefined && realm !== null) {
      query.andWhere('role.realm = :realm', { realm })
    }

    return query.getMany()
  }

  /**
   * @description 给 user 行组装 roles_list / roles_count
   * （对照 Mongo 版 `user.populate({ path: ROLES_LIST })` 的读出形态）
   */
  async attachPopulatedRoles<T extends SysUserEntity>(
    user: T,
    em?: EntityManager,
  ): Promise<T & ISysUserPopulated> {
    const roles = await this.populatedRolesList(user.id, em, user.realm)

    return Object.assign(user, {
      roles_list: roles,
      roles_count: roles.length,
    })
  }
}
