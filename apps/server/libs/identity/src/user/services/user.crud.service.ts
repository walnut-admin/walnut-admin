import type { IWalnutAdminRequestList } from '@walnut-server/list'
import type { EntityManager } from 'typeorm'
import type { IIdentityDataScopeInvalidator } from '../../identity.ports'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheLockService,
  AppTechCachePermissionsService,
} from '@walnut-server/cache'
import { WalnutAdminConstSafeRoleId, WalnutAdminConstSafeUserId } from '@walnut-server/const/role'
import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { omitUndefined } from '@walnut-server/utils'
import { WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR } from '../../identity.ports'
import { SysUserEntity } from '../entity/user.entity'
import { SysUserRepositoryService } from '../repo/user.repo.service'
import { SysUserBasicRepository } from '../user.basic.repository'

@Injectable()
export class SysUserCrudService {
  private readonly logger = new Logger(SysUserCrudService.name)

  constructor(
    private readonly sysUserBasicRepo: SysUserBasicRepository,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly cacheAppSettingsSerice: AppTechCacheAppSettingsService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    private readonly cacheLockService: AppTechCacheLockService,
    @Inject(WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR)
    private readonly dataScopeInvalidator: IIdentityDataScopeInvalidator,
  ) {}

  // base crud
  async create(dto: Partial<SysUserEntity> & { roles?: string[] }, em?: EntityManager) {
    const functionalRole = await this.cacheAppSettingsSerice.getFunctionalRole()

    // cannot create user with safe role
    // （B7a：PG 侧 id 是 v5 uuid —— safe id 常量同时持有 hex 与 v5 形态，跨引擎窗口两边都拦得住）
    if (dto.roles?.some((i) => WalnutAdminConstSafeRoleId.includes(i))) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // P1-18（2026-10-28）：create 与 update 口径对齐 —— 显式 `roles: []` 得 junction 空 +
    // currentRole=null（不再落 defaultRole 造成「current 指向 junction 外」的脱钩形态）；
    // 只有 roles **未给**（undefined）才走 defaultRole 兜底。
    const roles = dto.roles === undefined ? [functionalRole.defaultRole] : dto.roles

    // defaultRole 经 B5 订正脚本后是 v5 uuid（phase3-plan §5 残留窗口 2），直用不再包装
    return this.sysUserBasicRepo.create(
      {
        ...dto,
        roles,
        currentRole: roles[0] ?? null,
      },
      em,
    )
  }

  async read(id: string, em?: EntityManager) {
    const user = await this.sysUserBasicRepo.readById(id, em)
    const populated = await this.sysUserRepoService.attachPopulatedRoles(user, em)

    // ③（2026-11）：detail 响应补 `roles`（uuid 数组，与 create/update 回显同型）。
    // `attachPopulatedRoles` 只给 roles_list / roles_count；admin 用户编辑表单的
    // `Extend:RoleSelect` 直接绑 path `roles`，此前编辑时角色回显为空。
    // 同一 junction 读腿派生，不额外查库。
    return Object.assign(populated, { roles: populated.roles_list.map((role) => role.id) })
  }

  /**
   * P1-18（2026-10-28）：roles 整组替换后由 repo 校正 current_role_id（不在新集合 →
   * 新集合首角色 / 空集合 → null）。这里补权限缓存失效：用户的 current role 变了，
   * 旧权限串（permission.guard 只读缓存）必须立即作废 —— 按 `AUTH:PERMISSIONS:<user>:*`
   * 一次清掉该用户全部设备（deviceId 维度由缓存键自带，无需枚举）。
   *
   * 数据权限二期（2026-10-30）：CUSTOM 从「角色成员快照」改为「sys_role_dept 部门清单」，
   * 所以角色成员变化**只影响该用户本人**（不再按角色失效同角色其他成员）；
   * 用户部门（deptId）变更同理只影响本人。
   */
  async update(id: string, dto: Partial<SysUserEntity> & { roles?: string[] }, em?: EntityManager) {
    // 真 PATCH（2026-11 F2）：preserveAbsent 让未提供的键保持 undefined，这里再滤掉
    // —— 未给列不进 UPDATE；`dto.roles !== undefined` 的判据仍按原 dto 走（滤掉不影响）。
    const updated = await this.sysUserBasicRepo.update(id, omitUndefined(dto), em)

    if (dto.roles !== undefined || dto.deptId !== undefined) {
      await runAfterCommit(async () => {
        if (dto.roles !== undefined) {
          await this.cachePermissionsService.delPermissionsForUser(id)
        }
        await this.dataScopeInvalidator.invalidateForUser(id)
      })
    }

    return updated
  }

  async delete(id: string, userId: string, em?: EntityManager) {
    // cannot delete self
    if (id === userId) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // cannot delete safe user
    if (WalnutAdminConstSafeUserId.includes(id)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const deleted = await this.sysUserBasicRepo.deleteSoftById(id, userId, em)

    // junction 随主行 CASCADE；删除后清掉本人 + 任何残留缓存（角色成员快照语义已废除，
    // 同角色其他成员不再受影响）
    await runAfterCommit(async () => {
      await this.dataScopeInvalidator.invalidateForUser(id)

      // 锁缓存（2026-11 P6）：`SECURITY:LOCK:<uid>:*`（global / 各设备键 / UNLOCK_AUTH）
      // **没有 TTL**，被软删用户若曾置锁就留下孤儿键 —— 以后同 id 复用（恢复删除 / 重建同
      // uuid）会直接读到旧锁定态。随删除一并清；与 data-scope 不同，这不是安全兜底而只是
      // 卫生清理，因此 best-effort：缓存抖动不得把已成功的删除变成 500。
      try {
        await this.cacheLockService.clearUserLockCache(id)
      } catch (error) {
        this.logger.warn(
          `Failed to clear lock cache for deleted user ${id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    })

    return deleted
  }

  async list<T>(params: IWalnutAdminRequestList<T>) {
    return this.sysUserBasicRepo.list(params)
  }
}
