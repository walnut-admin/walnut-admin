import type { EntityManager } from 'typeorm'
import type { IRoleAuthorizationAuditSnapshot } from './role.audit'
import { Injectable, Logger } from '@nestjs/common'
import { ALSRequestService } from '@walnut-server/als'
import { AppTechCacheAuthzService, AppTechCachePermissionsService } from '@walnut-server/cache'
import { WalnutAdminConstDataScope } from '@walnut-server/const/app/dataScope'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'

import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { omitUndefined, retryAsync } from '@walnut-server/utils'
import { Role } from '@walnut/contract'
import { DataScopeService } from '../data-scope/data-scope.service'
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

/**
 * 内置角色名（`Role` 常量）是 `@HasRole(...)` 显式角色门的 wire 值，只能由 seed / 迁移
 * 创建；角色 API 拒绝新建或改名为内置名，避免用普通角色冒充显式角色门满足者。
 * 授权语义本身只看显式角色属性（is_super / is_read_only / require_mfa / is_protected），
 * 不再按这些名字短路。
 */
const RESERVED_ROLE_NAMES: ReadonlySet<string> = new Set(Object.values(Role))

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
   * 新角色一律普通角色：is_super / is_read_only / is_protected 由 seed / 迁移控制（不在
   * create 白名单内），require_mfa 可显式指定（缺省 true 由 DDL 默认值兜底）。
   */
  async create(dto: SysRoleDTOCreateRequest, em?: EntityManager) {
    if (RESERVED_ROLE_NAMES.has(dto.roleName)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 显式列字段（而不是 `{ ...dto }`）：DTO 是类实例，spread 会丢掉原型；这里本来就只需要
    // create 白名单的 8 个数据字段，逐字段映射让「哪些能落库」在调用点一眼可见。
    return this.roleBasicRepo.create(
      {
        roleName: dto.roleName,
        description: dto.description,
        order: dto.order,
        status: dto.status,
        menus: dto.menus,
        requireMfa: dto.requireMfa,
        dataScope: dto.dataScope,
        deptIds: dto.deptIds,
      },
      em,
    )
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
   * 角色授权/启停/改名/requireMfa 会改变成员权限串或 MFA 义务；写腿成功后按 `sys_user_role` 反查受影响 userId，
   * **事务提交后**依次：成员 bump 版本 + 清 `AUTH:USER:AUTHZ:<userId>:*`、清角色
   * 派生缓存、失效成员数据权限描述符。bump 不能在事务内做（并发请求会用未提交旧数据
   * 写新 av 快照）；失败重试并记录，不静默吞掉。
   */
  async update(id: string, dto: SysRoleDTOUpdateRequest, em?: EntityManager) {
    // 内置角色名不可通过角色 API 新建/改名（显式 @HasRole 门只认内置名）。
    if (dto.roleName !== undefined && RESERVED_ROLE_NAMES.has(dto.roleName)) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const role = await this.roleRepoService.findById(id, em)
    // 受保护角色（is_protected / is_super / safe role UUID）不可经角色 API 修改：
    // 改菜单/状态/名字/requireMfa 都能削弱受保护端点或 MFA 义务（架构复审）。
    if (
      role !== null &&
      (SAFE_ROLE_UUID_SET.has(normalizeUuid(role.id)) ||
        role.isProtected === true ||
        role.isSuper === true)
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
      (dto.status !== undefined && role !== null && dto.status !== role.status) ||
      (dto.requireMfa !== undefined && role !== null && dto.requireMfa !== role.requireMfa)

    // 角色名变化同样是授权输入（AT 的 roleNames / @HasRole 显式门都按名字），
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
          await this.clearRoleCachesAfterCommit(id)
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

  /** 角色维度派生缓存清理：重试并记录，失败不阻断后续 data-scope 失效 */
  private async clearRoleCachesAfterCommit(roleId: string): Promise<void> {
    try {
      await retryAsync(async () => this.cachePermissionsService.delRolePermissions(roleId), {
        attempts: 3,
        delayMs: 25,
      })
    } catch (error) {
      this.logger.error(
        `Failed to clear role permission caches after retries: roleId=${roleId}`,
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
