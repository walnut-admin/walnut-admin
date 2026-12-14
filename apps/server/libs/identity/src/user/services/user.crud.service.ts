import type { IWalnutAdminRequestList } from '@walnut-server/list'
import type { EntityManager } from 'typeorm'
import type { IIdentityDataScopeInvalidator, IIdentityTargetUserGuard } from '../../identity.ports'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheAuthzService,
  AppTechCacheLockService,
  AppTechCachePermissionsService,
} from '@walnut-server/cache'
import { WalnutAdminConstSafeUserId } from '@walnut-server/const/role'
import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { omitUndefined, retryAsync } from '@walnut-server/utils'
import {
  WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR,
  WALNUT_ADMIN_IDENTITY_TARGET_USER_GUARD,
} from '../../identity.ports'
import { SysUserEntity } from '../entity/user.entity'
import { SysUserRepositoryService } from '../repo/user.repo.service'
import { hasSafeRole } from '../role-assignment'
import { SysUserBasicRepository } from '../user.basic.repository'

/**
 * -B：UUID 比较必须与 PG 同口径 —— `IsUUID` 大小写不敏感、PG uuid 入库归一成小写，
 * 而 `includes` 是大小写敏感的。统一去掉连字符再小写比较，堵住 `3055C85C-...` 绕过。
 */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

const SAFE_USER_UUID_SET = new Set(WalnutAdminConstSafeUserId.map(normalizeUuid))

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
    @Inject(WALNUT_ADMIN_IDENTITY_TARGET_USER_GUARD)
    private readonly targetUserGuard: IIdentityTargetUserGuard,
  ) {}

  // base crud
  async create(dto: Partial<SysUserEntity> & { roles?: string[] }, em?: EntityManager) {
    const functionalRole = await this.cacheAppSettingsSerice.getFunctionalRole()

    // cannot create user with safe role
    // PG 侧 id 是 v5 uuid —— safe id 常量同时持有 hex 与 v5 形态，跨引擎窗口两边都拦得住）
    // -B：比较前做 UUID 归一（去连字符 + 小写），与 PG/IsUUID 同口径
    if (hasSafeRole(dto.roles)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // create 与 update 口径对齐 —— 显式 `roles: []` 得 junction 空 +
    // currentRole=null（不再落 defaultRole 造成「current 指向 junction 外」的脱钩形态）；
    // 只有 roles **未给**（undefined）才走 defaultRole 兜底。
    const roles = dto.roles === undefined ? [functionalRole.defaultRole] : dto.roles

    // 回落之后再判一次：旧实现只在回落前检查 dto.roles，
    // 脏 defaultRole 会被直接写进 junction。
    if (hasSafeRole(roles)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // defaultRole 经 订正脚本后是 v5 uuid（phase3-plan §5 残留窗口 2），直用不再包装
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

    // ③：detail 响应补 `roles`（uuid 数组，与 create/update 回显同型）。
    // `attachPopulatedRoles` 只给 roles_list / roles_count；admin 用户编辑表单的
    // `Extend:RoleSelect` 直接绑 path `roles`，此前编辑时角色回显为空。同一 junction 读腿派生，不额外查库。
    return Object.assign(populated, { roles: populated.roles_list.map((role) => role.id) })
  }

  /**
   * roles 整组替换后由 repo 校正 current_role_id。roles/status/roleMode/userName 任一
   * 授权输入变化 → **事务提交后** bump 版本 + 清本人快照 `AUTH:USER:AUTHZ:<userId>:*`。
   * 数据权限 CUSTOM 的清单与成员无关，所以角色成员变化只影响本人；deptId 变更同理。
   */
  async update(
    id: string,
    dto: Partial<SysUserEntity> & { roles?: string[] },
    actorUserId: string,
    em?: EntityManager,
  ) {
    // 高角色目标保护：目标绑定 root/developer 或就是 safe user id 时，非 root 一律 40105
    // （数据权限 ALL 不能替代）。自操作放行；safe role 授予仍走下面的 40000。
    await this.targetUserGuard.assertTargetUserProtected(actorUserId, id, em)

    // safe role（root / developer）的授予判据必须在**所有**写路径生效。create 一直有拦截，update 的 roles 整组替换却绕过了它 —— 持有
    // `system:user:update` 的委派管理员可以在一次 update 里把自己/他人提升为 root。
    // 判据放在 service（不是 DTO），批量导入 / 未来新入口同样被覆盖。
    if (hasSafeRole(dto.roles)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 真 PATCH（F2）：preserveAbsent 让未提供的键保持 undefined，这里再滤掉
    // —— 未给列不进 UPDATE；`dto.roles !== undefined` 的判据仍按原 dto 走（滤掉不影响）。
    const updated = await this.sysUserBasicRepo.update(id, omitUndefined(dto), em)

    // 授权输入是否变化（角色集合 / 启停 / 角色模式 / 登录名）。只改资料/部门不 bump。
    // 登录名（userName）也是授权输入：AT 里的 userName 是登录 / 口令写腿曾经使用的定位键（已改为 userId，但改名后旧 AT 仍携带旧名），且改名会让旧名可被新账号
    // 复用 —— 任何按旧名回查的路径都必须先随改名失效。统一 bump av（旧 AT 立即 40120）。
    const authorizationChanged =
      dto.roles !== undefined ||
      dto.status !== undefined ||
      dto.roleMode !== undefined ||
      dto.userName !== undefined

    // bump 与快照清理必须在 DB 提交之后：事务内 bump 会出现「新 av + 未提交旧数据」窗口。
    // 回滚则缓存完全不动；提交后 bump 令旧 av 不可达，并清本人快照。
    if (authorizationChanged || dto.roles !== undefined || dto.deptId !== undefined) {
      await runAfterCommit(async () => {
        if (authorizationChanged) {
          await this.cacheAuthzService.bumpVersionAfterCommit(id)
          await this.clearUserSnapshotAfterCommit(id)
        }

        await this.invalidateDataScopeAfterCommit(id)
      })
    }

    return updated
  }

  /** 本人授权快照的显式清理（卫生回收；正确性由 av 键不可达兜底） */
  private async clearUserSnapshotAfterCommit(userId: string): Promise<void> {
    try {
      await retryAsync(async () => this.cachePermissionsService.delPermissionsForUser(userId), {
        attempts: 3,
        delayMs: 25,
      })
    } catch (error) {
      this.logger.error(
        `Failed to clear authz snapshot for user after retries: userId=${userId}`,
        error instanceof Error ? error.message : error,
      )
    }
  }

  /** 数据权限描述符失效：重试并记录，不让缓存抖动把已提交的用户写变成 500 */
  private async invalidateDataScopeAfterCommit(userId: string): Promise<void> {
    try {
      await retryAsync(async () => this.dataScopeInvalidator.invalidateForUser(userId), {
        attempts: 3,
        delayMs: 25,
      })
    } catch (error) {
      this.logger.error(
        `Failed to invalidate data scope for user after retries: userId=${userId}`,
        error instanceof Error ? error.message : error,
      )
    }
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

    // 高角色目标保护：删除 root/developer 目标的账号同样是 root DoS 面 —— 仅 root 可操作。
    await this.targetUserGuard.assertTargetUserProtected(userId, id, em)

    const deleted = await this.sysUserBasicRepo.deleteSoftById(id, userId, em)

    // 软删 = 账号被停用：版本 INCR 与快照清理都放到提交后；回滚不误清。
    await runAfterCommit(async () => {
      await this.cacheAuthzService.bumpVersionAfterCommit(id)
      await this.clearUserSnapshotAfterCommit(id)
      await this.invalidateDataScopeAfterCommit(id)

      // 锁缓存：`SECURITY:LOCK:<uid>:*`（global / 各设备键 / UNLOCK_AUTH）
      // **没有 TTL**，被软删用户若曾置锁就留下孤儿键 —— 以后同 id 复用（恢复删除 / 重建同
      // uuid）会直接读到旧锁定态。随删除一并清；与 data-scope 不同，这不是安全兜底而只是卫生清理，因此 best-effort：缓存抖动不得把已成功的删除变成 500。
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
