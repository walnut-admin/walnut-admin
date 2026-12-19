import type { IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { WalnutRealmWriteActor } from '../realm-write'
import type { IRoleAuthorizationAuditSnapshot } from './role.audit'
import { Injectable, Logger } from '@nestjs/common'
import { ALSRequestService } from '@walnut-server/als'
import { AppTechCacheAuthzService, AppTechCachePermissionsService } from '@walnut-server/cache'
import { WalnutAdminConstDataScope } from '@walnut-server/const/app/dataScope'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'

import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { omitUndefined, retryAsync } from '@walnut-server/utils'
import { Realm, Role } from '@walnut/contract'
import { DataScopeService } from '../data-scope/data-scope.service'
import { assertRealmWriteAllowed } from '../realm-write'
import {
  SysRoleDTOCreateRequest,
  SysRoleDTOListRequest,
  SysRoleDTOUpdateRequest,
} from './dto/role.dto'
import { SysRoleRepoService } from './repo/role.repo.service'
import { buildRoleAuthorizationAuditAfter, buildRoleAuthorizationAuditSnapshot } from './role.audit'
import { SysRoleBasicRepository } from './role.basic.repository'

/** /：UUID 归一同 user.crud（去连字符 + 小写） */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

const SAFE_ROLE_UUID_SET = new Set(WalnutAdminConstSafeRoleId.map(normalizeUuid))

@Injectable()
export class SysRoleService {
  private readonly logger = new Logger(SysRoleService.name)

  constructor(
    private readonly roleBasicRepo: SysRoleBasicRepository,
    private readonly roleRepoService: SysRoleRepoService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly dataScopeService: DataScopeService,
    private readonly alsRequestService: ALSRequestService,
  ) {}

  /**
   * @description create role (controller: create)
   *
   * `realm` 缺省 admin；非 admin 域（当前只有 app）只允许 root / 系统通道
   * （`actor === undefined`）写入。判据在 service 层，控制器之外的内部调用同样受约束。
   */
  async create(dto: SysRoleDTOCreateRequest, em?: EntityManager, actor?: WalnutRealmWriteActor) {
    // cannot create root/developer role
    if (dto.roleName === Role.ROOT || dto.roleName === Role.DEVELOPER) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const realm = dto.realm ?? Realm.ADMIN
    await this.assertRealmWrite(actor, realm, em)

    return this.roleBasicRepo.create({ ...dto, realm }, em)
  }

  /** realm-write 判据（BE-09）：有 userId 时用 effective 角色解析 root，缺省回退 AT 快照 */
  private async assertRealmWrite(
    actor: WalnutRealmWriteActor,
    realm: IWalnutAdminRealm,
    em?: EntityManager,
  ): Promise<void> {
    if (realm === Realm.ADMIN || actor === undefined) {
      assertRealmWriteAllowed(actor, realm)
      return
    }

    const effectiveIsRoot =
      actor.userId !== undefined
        ? await this.dataScopeService.isRootActor(actor.userId, em)
        : undefined
    assertRealmWriteAllowed(actor, realm, effectiveIsRoot)
  }

  /**
   * @description read role by id (controller: read)
   *
   * B5：usersCount 由 sys_user_role 计数子查询承接（Mongo 版 count virtual），
   * menus 由 junction 读出（uuid 数组）。
   */
  async read(id: string) {
    return this.roleRepoService.findByIdWithUsersCount(id)
  }

  /**
   * 角色授权/启停/改名会改变成员权限串；写腿成功后按 `sys_user_role` 反查受影响 userId，
   * **事务提交后**依次：成员 bump 版本 + 清 `AUTH:USER:AUTHZ:<userId>:*`、清角色/realm
   * 派生缓存、失效成员数据权限描述符。bump 不能在事务内做（并发请求会用未提交旧数据
   * 写新 av 快照）；失败重试并记录，不静默吞掉。
   */
  async update(
    id: string,
    dto: SysRoleDTOUpdateRequest,
    em?: EntityManager,
    actor?: WalnutRealmWriteActor,
  ) {
    // cannot update safe role（root / developer）：改菜单/状态/名字都能让受保护端点失效，
    // 或把 developer 名字释放后再自建同名角色（架构复审）。
    if (dto.roleName === Role.ROOT || dto.roleName === Role.DEVELOPER) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const role = await this.roleRepoService.findById(id, em)
    // BE-09：按目标行当前 realm 判写权限（非 root / 非系统通道不可改 app realm 行）。
    if (role !== null) {
      await this.assertRealmWrite(actor, role.realm ?? Realm.ADMIN, em)
    }
    if (
      role !== null &&
      (SAFE_ROLE_UUID_SET.has(normalizeUuid(role.id)) ||
        role.roleName === Role.ROOT ||
        role.roleName === Role.DEVELOPER)
    ) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // / L7（收口）：授权敏感面的 before 快照。角色行（dataScope/status）由
    // 基类 update 写进 ALS 快照，menus/deptIds 在 junction —— 必须在写腿之前读出，
    // 否则拿到的是替换后的清单。查无此 id 时不读 junction，交给 repo.update 抛 DataNotFound（对齐既有路径）。
    const authorizationBefore =
      role === null
        ? null
        : buildRoleAuthorizationAuditSnapshot(
            role,
            await this.roleRepoService.findDeptIdsByRoleId(id, em),
            await this.roleRepoService.findMenuIdsByRoleId(id, em),
          )

    const permissionsAffected =
      dto.menus !== undefined ||
      (dto.status !== undefined && role !== null && dto.status !== role.status)

    // 角色名变化同样是授权输入（root/visitor 判定、AT 的 roleNames 都按名字），
    // 角色名唯一约束保证不会撞名；改名后旧 AT 必须立即失效。
    const roleNameAffected =
      dto.roleName !== undefined && role !== null && dto.roleName !== role.roleName

    const authorizationAffected = permissionsAffected || roleNameAffected

    // 数据权限：dataScope 或 status（停用角色不参与 scope 解析）变化都会改变成员的行级可见面 —— 与权限缓存同一反查腿失效 `AUTH:DATA_SCOPE:<userId>`。
    // 二期：`sys_role_dept`（CUSTOM 部门清单）整组替换同样是数据权限输入 ——
    // 只在「当前是 CUSTOM」或「本次改成 CUSTOM」时影响执行语义；清单变更也只影响该角色成员的描述符（成员反查腿同 dataScope 失效）。
    const dataScopeAffected =
      (dto.dataScope !== undefined && role !== null && dto.dataScope !== role.dataScope) ||
      (dto.status !== undefined && role !== null && dto.status !== role.status)

    const deptScopeAffected =
      dto.deptIds !== undefined &&
      (role?.dataScope === WalnutAdminConstDataScope.CUSTOM ||
        dto.dataScope === WalnutAdminConstDataScope.CUSTOM)

    const affectedUserIds =
      authorizationAffected || dataScopeAffected || deptScopeAffected
        ? await this.roleRepoService.findUserIdsByRoleId(id, em)
        : []

    // 真 PATCH（F2）：preserveAbsent 让未提供的键保持 undefined，这里再滤掉
    // —— 未给列 / junction 不动；显式 null 仍是有意的清空。
    const updated = await this.roleBasicRepo.update(id, omitUndefined(dto), em)

    // / L7（收口）：把 menus/deptIds 并入操作日志的 ALS 快照（行快照由
    // 基类写入，这里合并而不覆盖）。四个授权敏感面 dataScope/status/deptIds/menus
    // 因此在 sys_log_operate 的 snapshot diff 里可见 before → after。
    if (authorizationBefore !== null) {
      this.attachAuthorizationAuditSnapshot(
        authorizationBefore,
        buildRoleAuthorizationAuditAfter(updated, authorizationBefore, dto),
      )
    }

    // 失效全部放到 after-commit：事务内 bump 会出现「新 av + 未提交旧数据」窗口；
    // 提交后对每个成员 bump + 显式清快照（卫生回收，正确性仍由 av 键不可达兜底）。
    // 失败重试并记录 —— bump 失败时旧 AT 可能继续有效，必须可观测。
    if (authorizationAffected || permissionsAffected || affectedUserIds.length > 0) {
      await runAfterCommit(async () => {
        for (const userId of affectedUserIds) {
          if (authorizationAffected) {
            await this.bumpVersionAfterCommit(userId)
          }
          await this.clearUserSnapshotAfterCommit(userId)
        }

        if (permissionsAffected || roleNameAffected) {
          await this.clearRoleCachesAfterCommit(id, role?.realm ?? 'admin')
        }

        if (dataScopeAffected || deptScopeAffected) {
          await this.invalidateDataScopeAfterCommit(affectedUserIds)
        }

        this.logger.debug(
          `role ${id} change invalidated role permission cache (${permissionsAffected ? 'on' : 'off'}) / authz version (${authorizationAffected ? 'on' : 'off'}) / data scope (${dataScopeAffected || deptScopeAffected ? 'on' : 'off'}) for ${affectedUserIds.length} user(s)`,
        )
      })
    }

    return updated
  }

  /**
   * 成员版本 INCR 必须发生在 DB 提交之后；事务内直接 bump 会把未提交的旧 membership
   * 算进新 av 快照。
   */
  private async bumpVersionAfterCommit(userId: string): Promise<void> {
    await this.cacheAuthzService.bumpVersionAfterCommit(userId)
  }

  /**
   * 成员用户级快照的显式清理（卫生回收；正确性由 av 键不可达兜底）。
   * 失败重试 3 次并记录 error —— 不让一次缓存抖动把已提交的角色写变成 500。
   */
  private async clearUserSnapshotAfterCommit(userId: string): Promise<void> {
    try {
      await retryAsync(async () => this.cachePermissionsService.delPermissionsForUser(userId), {
        attempts: 3,
        delayMs: 25,
      })
    } catch (error) {
      this.logger.error(
        `Failed to clear authz snapshot for role member after retries: userId=${userId}`,
        error instanceof Error ? error.message : error,
      )
    }
  }

  /** 角色/realm 维度派生缓存清理：重试并记录，失败不阻断后续 data-scope 失效 */
  private async clearRoleCachesAfterCommit(
    roleId: string,
    realm: IWalnutAdminRealm,
  ): Promise<void> {
    try {
      await retryAsync(
        async () => {
          await this.cachePermissionsService.delRolePermissions(roleId)
          await this.cachePermissionsService.delRealmPermissions(realm)
        },
        { attempts: 3, delayMs: 25 },
      )
    } catch (error) {
      this.logger.error(
        `Failed to clear role permission caches after retries: roleId=${roleId}, realm=${realm}`,
        error instanceof Error ? error.message : error,
      )
    }
  }

  /** 成员数据权限描述符失效：重试并记录，不阻断已提交的角色写 */
  private async invalidateDataScopeAfterCommit(userIds: string[]): Promise<void> {
    try {
      await retryAsync(async () => this.dataScopeService.invalidateForUsers(userIds), {
        attempts: 3,
        delayMs: 25,
      })
    } catch (error) {
      this.logger.error(
        `Failed to invalidate data scope for role members after retries: count=${userIds.length}`,
        error instanceof Error ? error.message : error,
      )
    }
  }

  /**
   * @description list roles (controller: list)
   *
   * B5：usersCount 改 junction 计数子查询（role.basic.repository list 覆写，
   * 对齐 Mongo 版 $lookup + $size 出参字段）。
   */
  async list(params: SysRoleDTOListRequest) {
    return this.roleBasicRepo.list(params)
  }

  /**
   * 把授权敏感面并入操作日志的 ALS 快照（`WalnutAdminInterceptorRequestOperateLog` 读取后落 `sys_log_operate.snapshot_before / snapshot_after`）。
   * 基类 `WalnutAdminCommonPgBaseRepository.update` 已写入整行快照；这里**合并**而不是覆盖，保留行字段的既有审计面，只补 junction 两腿。无 ALS 上下文（直接调用 service 的测试 / 内部任务）直接跳过，不制造噪声告警。
   */
  private attachAuthorizationAuditSnapshot(
    before: IRoleAuthorizationAuditSnapshot,
    after: IRoleAuthorizationAuditSnapshot,
  ) {
    if (!this.alsRequestService.hasActiveContext()) {
      return
    }

    const merge = (
      key: 'snapshotBefore' | 'snapshotAfter',
      audit: IRoleAuthorizationAuditSnapshot,
    ) => {
      const existing = this.alsRequestService.get(key) ?? {}
      this.alsRequestService.set(key, Object.assign({}, existing, audit))
    }

    merge('snapshotBefore', before)
    merge('snapshotAfter', after)
  }
}
