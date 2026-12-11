import type { EntityManager } from 'typeorm'
import type { IRoleAuthorizationAuditSnapshot } from './role.audit'
import { Injectable, Logger } from '@nestjs/common'
import { ALSRequestService } from '@walnut-server/als'
import { AppTechCacheAuthzService, AppTechCachePermissionsService } from '@walnut-server/cache'
import { WalnutAdminConstDataScope } from '@walnut-server/const/app/dataScope'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'

import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { omitUndefined } from '@walnut-server/utils'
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

/** P0-B/P1-4：UUID 归一同 user.crud（去连字符 + 小写） */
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
   */
  async create(dto: SysRoleDTOCreateRequest, em?: EntityManager) {
    // cannot create root/developer role
    if (dto.roleName === Role.ROOT || dto.roleName === Role.DEVELOPER) {
      throw new WalnutAdminExceptionBadRequest()
    }
    return this.roleBasicRepo.create(dto, em)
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
   * @description update role (controller: update)
   *
   * P2-16（2026-10-28）：授权整组替换（menus）或启停（status）会改变该角色下用户的
   * 权限串 —— 写腿成功后按 `sys_user_role` 反查受影响 userId，事务提交后逐个失效
   * `AUTH:PERMISSIONS:<user>:*`（permission.guard 只读缓存，取消权限必须走服务端通道）。
   */
  async update(id: string, dto: SysRoleDTOUpdateRequest, em?: EntityManager) {
    // cannot update safe role（root / developer）：改菜单/状态/名字都能让受保护端点失效，
    // 或把 developer 名字释放后再自建同名角色（P1-4 架构复审）。
    if (dto.roleName === Role.ROOT || dto.roleName === Role.DEVELOPER) {
      throw new WalnutAdminExceptionBadRequest()
    }

    const role = await this.roleRepoService.findById(id, em)
    if (
      role !== null &&
      (SAFE_ROLE_UUID_SET.has(normalizeUuid(role.id)) ||
        role.roleName === Role.ROOT ||
        role.roleName === Role.DEVELOPER)
    ) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 批 7 / L7（P3-35 收口）：授权敏感面的 before 快照。角色行（dataScope/status）由
    // 基类 update 写进 ALS 快照，menus/deptIds 在 junction —— 必须在写腿之前读出，
    // 否则拿到的是替换后的清单。查无此 id 时不读 junction，交给 repo.update 抛
    // DataNotFound（对齐既有路径）。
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

    // P0-2：角色名变化同样是授权输入（root/visitor 判定、AT 的 roleNames 都按名字），
    // 角色名唯一约束保证不会撞名；改名后旧 AT 必须立即失效。
    const roleNameAffected =
      dto.roleName !== undefined && role !== null && dto.roleName !== role.roleName

    const authorizationAffected = permissionsAffected || roleNameAffected

    // 数据权限：dataScope 或 status（停用角色不参与 scope 解析）变化都会
    // 改变成员的行级可见面 —— 与权限缓存同一反查腿失效 `AUTH:DATA_SCOPE:<userId>`。
    //
    // 二期批 2：`sys_role_dept`（CUSTOM 部门清单）整组替换同样是数据权限输入 ——
    // 只在「当前是 CUSTOM」或「本次改成 CUSTOM」时影响执行语义；清单变更也只影响该角色
    // 成员的描述符（成员反查腿同 dataScope 失效）。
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

    // 真 PATCH（2026-11 F2）：preserveAbsent 让未提供的键保持 undefined，这里再滤掉
    // —— 未给列 / junction 不动；显式 null 仍是有意的清空。
    const updated = await this.roleBasicRepo.update(id, omitUndefined(dto), em)

    // 批 7 / L7（P3-35 收口）：把 menus/deptIds 并入操作日志的 ALS 快照（行快照由
    // 基类写入，这里合并而不覆盖）。四个授权敏感面 dataScope/status/deptIds/menus
    // 因此在 sys_log_operate 的 snapshot diff 里可见 before → after。
    if (authorizationBefore !== null) {
      this.attachAuthorizationAuditSnapshot(
        authorizationBefore,
        buildRoleAuthorizationAuditAfter(updated, authorizationBefore, dto),
      )
    }

    // P0-2 / 架构复审：角色授权/启停/改名 ⇒ 成员版本 +1。INCR 在提交前执行，
    // 失败即回滚/5xx（after-commit 钩子里的失败会被 interceptor 吞成日志 = fail-open）。
    if (authorizationAffected) {
      for (const userId of affectedUserIds) {
        await this.cacheAuthzService.bumpVersion(userId)
      }
    }

    if (permissionsAffected || affectedUserIds.length > 0) {
      await runAfterCommit(async () => {
        // P2-3（2026-12-11）：角色授权/停用只清**角色维度**缓存（同角色成员共享一份），
        // 不再按成员逐个清 `AUTH:PERMISSIONS:<userId>:*`。用户维度靠授权版本号失效：
        // 上面的 bumpVersion 已让旧 `AUTH:USER:AUTHZ:<userId>:<av>` 不可达。
        if (permissionsAffected) {
          await this.cachePermissionsService.delRolePermissions(id)
          await this.cachePermissionsService.delRealmPermissions(role?.realm ?? 'admin')
        }

        if (dataScopeAffected || deptScopeAffected) {
          await this.dataScopeService.invalidateForUsers(affectedUserIds)
        }

        this.logger.debug(
          `role ${id} change invalidated role permission cache (${permissionsAffected ? 'on' : 'off'}) / authz version (${authorizationAffected ? 'on' : 'off'}) / data scope (${dataScopeAffected || deptScopeAffected ? 'on' : 'off'}) for ${affectedUserIds.length} user(s)`,
        )
      })
    }

    return updated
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
   * 把授权敏感面并入操作日志的 ALS 快照（`WalnutAdminInterceptorRequestOperateLog`
   * 读取后落 `sys_log_operate.snapshot_before / snapshot_after`）。
   *
   * 基类 `WalnutAdminCommonPgBaseRepository.update` 已写入整行快照；这里**合并**而不是
   * 覆盖，保留行字段的既有审计面，只补 junction 两腿。无 ALS 上下文（直接调用 service
   * 的测试 / 内部任务）直接跳过，不制造噪声告警。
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
