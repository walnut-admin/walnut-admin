import type { IWalnutAdminRequestList } from '@walnut-server/list'
import type { EntityManager } from 'typeorm'
import type { IIdentityDataScopeInvalidator } from '../../identity.ports'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheAuthzService,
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

/**
 * P0-B：UUID 比较必须与 PG 同口径 —— `IsUUID` 大小写不敏感、PG uuid 入库归一成小写，
 * 而 `includes` 是大小写敏感的。统一去掉连字符再小写比较，堵住 `3055C85C-...` 绕过。
 */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

const SAFE_ROLE_UUID_SET = new Set(WalnutAdminConstSafeRoleId.map(normalizeUuid))
const SAFE_USER_UUID_SET = new Set(WalnutAdminConstSafeUserId.map(normalizeUuid))

function hasSafeRole(roles: string[] | undefined): boolean {
  return roles?.some((roleId) => SAFE_ROLE_UUID_SET.has(normalizeUuid(roleId))) ?? false
}

@Injectable()
export class SysUserCrudService {
  private readonly logger = new Logger(SysUserCrudService.name)

  constructor(
    private readonly sysUserBasicRepo: SysUserBasicRepository,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly cacheAppSettingsSerice: AppTechCacheAppSettingsService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    private readonly cacheLockService: AppTechCacheLockService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    @Inject(WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR)
    private readonly dataScopeInvalidator: IIdentityDataScopeInvalidator,
  ) {}

  // base crud
  async create(dto: Partial<SysUserEntity> & { roles?: string[] }, em?: EntityManager) {
    const functionalRole = await this.cacheAppSettingsSerice.getFunctionalRole()

    // cannot create user with safe role
    // （B7a：PG 侧 id 是 v5 uuid —— safe id 常量同时持有 hex 与 v5 形态，跨引擎窗口两边都拦得住）
    // P0-B：比较前做 UUID 归一（去连字符 + 小写），与 PG/IsUUID 同口径
    if (hasSafeRole(dto.roles)) {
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
    // AUTHZ-07（P0，2026-12-10）：safe role（root / developer）的授予判据必须在**所有**
    // 写路径生效。create 一直有拦截，update 的 roles 整组替换却绕过了它 —— 持有
    // `system:user:update` 的委派管理员可以在一次 update 里把自己/他人提升为 root。
    // 判据放在 service（不是 DTO），批量导入 / 未来新入口同样被覆盖。
    if (hasSafeRole(dto.roles)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 真 PATCH（2026-11 F2）：preserveAbsent 让未提供的键保持 undefined，这里再滤掉
    // —— 未给列不进 UPDATE；`dto.roles !== undefined` 的判据仍按原 dto 走（滤掉不影响）。
    const updated = await this.sysUserBasicRepo.update(id, omitUndefined(dto), em)

    // P0-2：授权输入是否变化（角色集合 / 启停 / 角色模式 / 登录名）。只改资料/部门不 bump。
    //
    // 登录名（userName）也是授权输入：AT 里的 userName 是登录 / 口令写腿曾经使用的
    // 定位键（P1 已改为 userId，但改名后旧 AT 仍携带旧名），且改名会让旧名可被新账号
    // 复用 —— 任何按旧名回查的路径都必须先随改名失效。统一 bump av（旧 AT 立即 40120）。
    const authorizationChanged =
      dto.roles !== undefined ||
      dto.status !== undefined ||
      dto.roleMode !== undefined ||
      dto.userName !== undefined

    // 架构复审 P0：版本 INCR 必须在事务提交**之前**（失败即回滚/5xx，不得 fail-open）。
    // 若 DB 稍后回滚，版本多涨一次是 fail-closed（旧 AT 被多拒一次），可接受。
    if (authorizationChanged) {
      await this.cacheAuthzService.bumpVersion(id)
    }

    if (dto.roles !== undefined || dto.deptId !== undefined || authorizationChanged) {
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
    if (SAFE_USER_UUID_SET.has(normalizeUuid(id))) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const deleted = await this.sysUserBasicRepo.deleteSoftById(id, userId, em)

    // P0-2：软删 = 账号被停用。版本 INCR 在提交前（失败即回滚，不 fail-open）。
    await this.cacheAuthzService.bumpVersion(id)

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
