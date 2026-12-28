import type { IWalnutAdminRequestList } from '@walnut-server/list'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { runAfterCommit, WalnutModelName, WalnutVirtualName } from '@walnut-server/db'

import { WalnutAdminConstDataScopeMode } from '@walnut-server/const/app/dataScope'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { SysUserRepositoryService } from '@walnut-server/identity'
import { SysDeletedEntity, WalnutAdminRecoverableRegistry } from '@walnut-server/repository'
import { DataScopeService } from '../data-scope/data-scope.service'
import { SysDeletedBasicRepository } from './deleted.basic.repository'

/** 恢复定位键（id + deletedId 双键）—— wire DTO 留在 app（依赖 app 的 virtual user DTO） */
export interface ISysDeletedRecoverRequest {
  id: string
  deletedId: string
}

/** 回收站列表请求（wire DTO 留在 app；lib 只认得列表查询的形状） */
export type ISysDeletedListRequest = IWalnutAdminRequestList<Partial<SysDeletedEntity>>

/**
 * 回收站服务（B9 起 PG 单轨）：软删写入在 `SysDeletedPgRepoService.createSoftDelete`（pg-base.repository 的 deleteSoftById 统一走它），本服务承接读腿与恢复编排 ——
 * 恢复按 `modelName` 路由到 `WalnutAdminRecoverableRegistry`（登记制：各域在自己的 Nest module 装配期登记，见 libs/system 各子模块 / libs/identity / app 各域），替代 Mongo 版 `db.model(modelName)` 的运行时动态模型；未注册 modelName 抛受控错误。快照 content 是 jsonb 对象，恢复 = 原表 insert 快照行 + 删除 sys_deleted 行，两步写同一 `em` 事务（recover 端点由 WalnutTxInterceptor 统一 commit/rollback，任何一步抛错全量回滚、无残留）。
 * Mongo 版的 `restoreSnapshotContent`（ObjectId hex 逐字段还原）随双轨退役：B0 起快照即 PG 形态，uuid 引用直存直取，无需还原（phase2 §5.3，sys_deleted 本地存量为 0 已在 Phase 2 定案）。
 */
@Injectable()
export class SysDeletedService {
  constructor(
    private readonly deletedBasicRepo: SysDeletedBasicRepository,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly recoverRegistry: WalnutAdminRecoverableRegistry,
    private readonly dataScopeService: DataScopeService,
  ) {}

  async read(id: string) {
    const doc = await this.deletedBasicRepo.readById(id)

    // B9 归一：deletedBy 全量是 PG uuid（软删写入自 B0 起走 SysDeletedPgRepoService），
    // Mongo 窗口的 hex 分支（B7a 过渡态）摘除 —— populate 直查 PG sys_user 同源表
    const user = await this.sysUserRepoService.findUserByUserId(doc.deletedBy)

    return Object.assign(doc, {
      [WalnutVirtualName.USER]: user ? { id: user.id, userName: user.userName } : null,
    })
  }

  async deletePermanentlyMany(ids: string[]) {
    return this.deletedBasicRepo.deleteRealByIdMany(ids)
  }

  /**
   * 回收站物理删除（管理端 `deleteMany`，R2 批次 B3 的数据权限门）。
   * 逐行按 `recover` 同一规则判定（deletedBy 本人 / ALL；SYS_USER 另限 root/developer），
   * 任一不允许 → 40105（整批拒绝，不部分删除）。真正删除仍走基类的带 scope 路径
   * （不可见的行会在 readById/deleteRealById 处以 40401 收口，不泄露行存在性）。
   */
  async deleteMany(ids: string[], actorUserId: string, em?: EntityManager) {
    for (const id of ids) {
      const deleted = await this.findVisibleSnapshot(id, em)
      if (deleted !== null) {
        await this.assertCanManageSnapshot(deleted, actorUserId, em)
      }
    }

    return this.deletedBasicRepo.deleteRealByIdMany(ids, em)
  }

  async list(payload: ISysDeletedListRequest) {
    return this.deletedBasicRepo.list(payload)
  }

  // recover for me
  async recoverMine(payload: ISysDeletedRecoverRequest, userId: string, em: EntityManager) {
    const { id, deletedId } = payload

    // find the deleted target（id + deletedId 双键定位，命中不了即 DataNotFound ——
    // 与 Mongo 版 findOne 双条件语义一致）
    const deleted = await this.deletedBasicRepo.findByIdAndDeletedId(id, deletedId, em)

    if (!deleted) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    if (deleted.deletedBy !== userId) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // SYS_USER 快照恢复与管理端 `recover` 共用高角色门：快照没有目标用户的角色
    // junction，无法判定「恢复后是否复活高权账号」；属主身份不能成为自助恢复账号的
    // 依据。非 root/developer 一律 40105 —— 即使行是本人删的。
    if (deleted.modelName === WalnutModelName.SYS_USER) {
      await this.assertCanManageSnapshot(deleted, userId, em)
    }

    await this.recoverSnapshot(deleted, em)
    await this.invalidateRecoveredDataScope(deleted)

    return true
  }

  // recover for manage
  async recover(payload: ISysDeletedRecoverRequest, actorUserId: string, em: EntityManager) {
    const { id, deletedId } = payload

    // find the deleted target
    const deleted = await this.deletedBasicRepo.readById(id, em)

    if (deleted.deletedId !== deletedId) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.system.delete.recoverFail',
        _devMsg: 'DeletedId Not Matched',
      })
    }

    // 数据权限门（R2 批次 B3）：自己删的放行；否则必须 ALL。SYS_USER 快照另限
    // root/developer（快照没有 role junction，无法做目标角色判定）。
    await this.assertCanManageSnapshot(deleted, actorUserId, em)

    await this.recoverSnapshot(deleted, em)
    await this.invalidateRecoveredDataScope(deleted)

    return true
  }

  /**
   * 恢复/物理删除的统一数据权限门（R2-B3 / D-10）：自己删的放行，否则必须 ALL；
   * SysUser 快照另限有效的高权限受保护角色（super / protected；快照无 junction，无法判目标角色）。
   */
  private async assertCanManageSnapshot(
    deleted: SysDeletedEntity,
    actorUserId: string,
    em?: EntityManager,
  ): Promise<void> {
    if (deleted.deletedBy !== actorUserId) {
      const descriptor = await this.dataScopeService.resolveForUser(actorUserId, em)
      if (descriptor.mode !== WalnutAdminConstDataScopeMode.ALL) {
        throw new WalnutAdminExceptionNoAccessPermission()
      }
    }

    if (deleted.modelName === WalnutModelName.SYS_USER) {
      const allowed = await this.dataScopeService.isProtectedActor(actorUserId, em)
      if (!allowed) {
        throw new WalnutAdminExceptionNoAccessPermission()
      }
    }
  }

  /** 可见快照读取：不可见 / 不存在返回 null（不把行存在性泄露给无权 actor） */
  private async findVisibleSnapshot(
    id: string,
    em?: EntityManager,
  ): Promise<SysDeletedEntity | null> {
    try {
      return await this.deletedBasicRepo.readById(id, em)
    } catch (error) {
      if (error instanceof WalnutAdminExceptionDataNotFound) {
        return null
      }
      throw error
    }
  }

  /**
   * 数据权限二期：恢复用户时按实时绑定重算其描述符。CUSTOM 改为部门清单后，恢复
   * **不再影响同角色其他成员**（原先的成员快照失效腿随语义演进去除）；删除时已清过，
   * 这里兜底 TTL 内「删除 → 立即恢复」的窗口。
   */
  private async invalidateRecoveredDataScope(deleted: SysDeletedEntity) {
    if (deleted.modelName !== WalnutModelName.SYS_USER) {
      return
    }

    const recoveredUserId = deleted.content.id
    if (typeof recoveredUserId !== 'string' || recoveredUserId === '') {
      return
    }

    await runAfterCommit(async () => {
      await this.dataScopeService.invalidateForUser(recoveredUserId)
    })
  }

  /**
   * 恢复编排（两条恢复路径共用）：注册表路由 → 原表 insert 快照行 → 删除 sys_deleted
   * 行。注册器插入抛错（如唯一约束冲突 / FK 未满足）包装成受控 recoverFail 外抛，
   * 事务由拦截器统一回滚；仅恢复器调用包 try/catch，sys_deleted 删除失败原样上抛
   * （与 Mongo 版一致）。
   */
  private async recoverSnapshot(deleted: SysDeletedEntity, em: EntityManager) {
    const recoverer = this.recoverRegistry.get(deleted.modelName)

    if (!recoverer) {
      // 替代 Mongo 版 `db.model(unknown)` 的 MissingSchemaError（未受控 500）
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.system.delete.recoverFail',
        _devMsg: `no recoverer registered for model "${deleted.modelName}"`,
      })
    }

    try {
      // recover to original collection（快照 jsonb 对象直插，含原 uuid 与时间戳）
      await recoverer.recover(deleted.content, em)
    } catch (e) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.system.delete.recoverFail',
        _devMsg: e instanceof Error ? e.message : String(e),
      })
    }

    // delete from delete collection（同一 em → 与上一步同事务）；：断言恰好命中 1 行
    await this.deletedBasicRepo.deleteRealById(deleted.id, em, { assertAffected: true })
  }
}
