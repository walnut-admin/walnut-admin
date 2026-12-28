import type { INestApplication } from '@nestjs/common'
import type { DataSource, EntityManager } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { ALSRequestService } from '@walnut-server/als'
import {
  AppDemoBasicRepository,
  AppDemoEntity,
  AppErrorBasicRepository,
  AppErrorEntity,
  AppKeyBasicRepository,
  AppKeyEntity,
  AppSettingBasicRepository,
} from '@walnut-server/app-domain'

import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDataScope } from '@walnut-server/const/app/dataScope'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutModelName } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { SysUserEntity } from '@walnut-server/identity'
import { SysDeletedEntity } from '@walnut-server/repository'
import { SysDeletedService } from '@walnut-server/system'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WALNUT_DEFAULT_VISITOR_ROLE_UUID } from '../../api/helpers/auth-login'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'
import { integrationDatabaseName } from '../helpers/integration.const'

/**
 * B9 —— 回收站全链对账基准（sys_deleted 收口 PG 单轨）：
 * 软删[PG]（经 3 个不同业务 repo 的 deleteSoftById，证明写入侧同一 sys_deleted 通道）；
 * 列表/读取（user JOIN、content jsonb ::text 模糊、total）；
 * recover / recoverMine（恢复注册表按 modelName 路由 —— 跨 3 个集合证明路由正确；原行回来且 uuid / created_at / updated_at 形态正确；sys_deleted 行同事务删除）；
 * 事务语义（恢复过程抛错 → 全量回滚无残留 —— 第一步恢复成功、第二步唯一约束冲突，force-rollback 后两边都必须回到原状）；
 * 权限语义（recoverMine 属主校验、id+deletedId 双键定位、未注册 modelName 受控错误）；
 * 彻底删除（deletePermanentlyMany 只清回收站，原表不回来）。
 * 载体选 app_demo / app_error / app_key 三张叶子表（无 FK 牵连、唯一约束可控），服务级驱动（拦截器事务形态由 pg.transaction.int-spec 覆盖）。
 */
describe('sys_deleted recycle full chain (on real PG)', () => {
  let app: INestApplication
  let pgDataSource: DataSource
  let demoRepo: AppDemoBasicRepository
  let errorRepo: AppErrorBasicRepository
  let keyRepo: AppKeyBasicRepository
  let deletedService: SysDeletedService
  let als: ALSRequestService

  /**
   * 数据权限一期：直接调基类仓库（app_demo / sys_deleted 已注册）必须显式进入
   * 系统通道，否则 fail-closed（与生产 cron/脚本同一准入形态）。
   */
  const itSystem = (name: string, fn: () => Promise<void>) =>
    it(name, async () => als.runAsSystem(fn))

  function uniqueDemoPayload(demoString?: string) {
    const seed = randomUUID()

    return {
      demoString: demoString ?? `int-recycle-${seed}`,
      demoPhoneNumber: `139${seed.replaceAll('-', '')}`,
      demoStringArray: [`v-${seed}`],
      demoNumberArray: [1, 2],
      demoBooleanArray: [true],
      demoDateArray: [new Date('2026-01-01T00:00:00Z')],
      demoEnumArray: [1, 2],
      demoMongoIdArray: [seed],
    }
  }

  function uniqueErrorPayload() {
    return { message: `int-recycle-error-${randomUUID()}` }
  }

  function uniqueKeyPayload() {
    return {
      key: `int-recycle-key-${randomUUID()}`,
      type: 'JWT_AT',
      version: 1,
      validStart: new Date('2026-01-01T00:00:00Z'),
    }
  }

  /** 真实 sys_user 行（deletedBy 松引用无 FK，列表 populate 靠 JOIN 命中） */
  async function insertFixtureUser() {
    const userName = `recycle-${randomUUID()}`
    await pgDataSource.manager.insert(SysUserEntity, { userName })
    return pgDataSource.manager.findOneByOrFail(SysUserEntity, { userName })
  }

  /** 唯一约束的受控冲突行：与快照同 demoString 直接插入原表（连接级 manager，已提交） */
  async function insertDemoCollision(demoString: string) {
    return demoRepo.create(uniqueDemoPayload(demoString))
  }

  beforeAll(async () => {
    // 全量 AppModule：demo/error/key 的实体与 PG 仓库、deleted 模块（含恢复注册表）齐备
    app = await createIntegrationApp()
    pgDataSource = getWalnutPgAdminDataSource(app)

    expect(pgDataSource.options.database).toBe(integrationDatabaseName())

    demoRepo = app.get(AppDemoBasicRepository)
    errorRepo = app.get(AppErrorBasicRepository)
    keyRepo = app.get(AppKeyBasicRepository)
    deletedService = app.get(SysDeletedService)
    als = app.get(ALSRequestService)
  })

  afterAll(async () => {
    await app.close()
  })

  /**
   * 事务围栏：service 全程跑在 qr.manager 上。fn 正常返回按 commit 落库或全清；
   * fn 抛错先 rollback 再原样上抛（不等 release 的隐式回滚，语义显式）。
   */
  async function withTx(fn: (em: EntityManager) => Promise<void>, commit: boolean) {
    const queryRunner = pgDataSource.createQueryRunner()
    await queryRunner.connect()

    try {
      await queryRunner.startTransaction()

      try {
        await fn(queryRunner.manager)
      } catch (e) {
        await queryRunner.rollbackTransaction()
        throw e
      }

      if (commit) {
        await queryRunner.commitTransaction()
      } else {
        await queryRunner.rollbackTransaction()
      }
    } finally {
      await queryRunner.release()
    }
  }

  itSystem(
    '全链正路径：软删[PG] → 列表（user / content ::text / total）→ read → recover 跨 3 集合（注册表路由）',
    async () => {
      const user = await insertFixtureUser()

      // --- 软删（三个不同集合，写入侧同一 PG 通道）---
      const demo = await demoRepo.create(uniqueDemoPayload())
      const error = await errorRepo.create(uniqueErrorPayload())
      const key = await keyRepo.create(uniqueKeyPayload())

      // deleteSoftById 返回的是业务行快照（其 id 即 deletedId）；回收站读取/恢复的
      // 定位键是 sys_deleted 行自己的 id —— 按 deletedBy 取回后索引
      await demoRepo.deleteSoftById(demo.id, user.id)
      await errorRepo.deleteSoftById(error.id, user.id)
      await keyRepo.deleteSoftById(key.id, user.id)

      expect(await pgDataSource.manager.count(AppDemoEntity, { where: { id: demo.id } })).toBe(0)

      const snapshots = await pgDataSource.manager.find(SysDeletedEntity, {
        where: { deletedBy: user.id },
      })
      expect(new Set(snapshots.map((i) => i.modelName))).toEqual(
        new Set(['AppDemo', 'AppError', 'AppKey']),
      )
      for (const snapshot of snapshots) {
        expect(typeof snapshot.content).toBe('object')
        expect(snapshot.deletedAt).toBeInstanceOf(Date)
      }
      const snapshotOf = (deletedId: string) => snapshots.find((i) => i.deletedId === deletedId)!

      const demoSnapshot = snapshotOf(demo.id)
      const errorSnapshot = snapshotOf(error.id)
      const keySnapshot = snapshotOf(key.id)

      // --- 列表：user JOIN + total ---
      const list = await deletedService.list({
        filters: [{ field: 'deletedBy', op: 'eq', value: user.id }],
      } as never)
      expect(list.total).toBe(3)
      for (const row of list.data) {
        expect(row.user).toEqual({ id: user.id, userName: user.userName })
      }

      // content 是 jsonb：模糊搜索走 ::text cast（命中 demo 快照一条）
      const byContent = await deletedService.list({
        filters: [{ field: 'content', op: 'like', value: (demo.demoString as string).slice(-12) }],
      } as never)
      expect(byContent.total).toBe(1)
      expect(byContent.data[0]?.deletedId).toBe(demo.id)

      // --- read：user 闭环（B7a 过渡态的 hex→null 分支已随 B9 摘除）---
      const read = await deletedService.read(demoSnapshot.id)
      expect(read.id).toBe(demoSnapshot.id)
      expect(read.deletedId).toBe(demo.id)
      expect(read.content).toEqual(expect.objectContaining({ demoString: demo.demoString }))
      expect(read.user).toEqual({ id: user.id, userName: user.userName })

      // --- recover 跨 3 集合：注册表按 modelName 路由，原行回来且 uuid/时间戳形态正确 ---
      await withTx(async (em) => {
        await expect(
          deletedService.recover({ id: demoSnapshot.id, deletedId: demo.id }, user.id, em),
        ).resolves.toBe(true)
        await expect(
          deletedService.recover({ id: errorSnapshot.id, deletedId: error.id }, user.id, em),
        ).resolves.toBe(true)
        await expect(
          deletedService.recover({ id: keySnapshot.id, deletedId: key.id }, user.id, em),
        ).resolves.toBe(true)
      }, true)

      // 原行回来：uuid 一致、created_at / updated_at 与快照同刻（jsonb 时间戳直存直取）、业务字段原样
      const recoveredDemo = await demoRepo.readById(demo.id)
      expect(recoveredDemo.id).toBe(demo.id)
      expect(recoveredDemo.demoString).toBe(demo.demoString)
      expect(recoveredDemo.createdAt.getTime()).toBe(demo.createdAt.getTime())
      expect(recoveredDemo.updatedAt.getTime()).toBe(demo.updatedAt.getTime())

      const recoveredError = await errorRepo.readById(error.id)
      expect(recoveredError.createdAt.getTime()).toBe(error.createdAt.getTime())
      expect(recoveredError.message).toBe(error.message)

      const recoveredKey = await keyRepo.readById(key.id)
      expect(recoveredKey.createdAt.getTime()).toBe(key.createdAt.getTime())
      expect(recoveredKey.key).toBe(key.key)

      // sys_deleted 行随恢复删除（同事务两步写）
      expect(
        await pgDataSource.manager.count(SysDeletedEntity, { where: { deletedBy: user.id } }),
      ).toBe(0)

      // 清理恢复出来的业务行：集成库串行共享（fileParallelism: false），留下的 ACTIVE
      // JWT_AT key 会污染 app.key.int-spec 的「rotate 无 ACTIVE key → NotFound」前提
      await pgDataSource.manager.delete(AppDemoEntity, { id: demo.id })
      await pgDataSource.manager.delete(AppErrorEntity, { id: error.id })
      await pgDataSource.manager.delete(AppKeyEntity, { id: key.id })
      await pgDataSource.manager.delete(SysUserEntity, { id: user.id })
    },
  )

  itSystem(
    'recover 全量回滚：第一步成功、第二步唯一约束冲突 → force-rollback 后无残留',
    async () => {
      const actor = await insertFixtureUser()
      const first = await demoRepo.create(uniqueDemoPayload())
      const second = await demoRepo.create(uniqueDemoPayload())

      await demoRepo.deleteSoftById(first.id, actor.id)
      await demoRepo.deleteSoftById(second.id, actor.id)

      const firstSnapshot = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
        deletedId: first.id,
      })
      const secondSnapshot = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
        deletedId: second.id,
      })

      // 受控冲突：与第二份快照同 demoString 的行先落回原表（unique 冲突由 DB 把关）
      const collision = await insertDemoCollision(second.demoString as string)

      await withTx(async (em) => {
        // 第一步恢复成功（事务内可见）
        await expect(
          deletedService.recover({ id: firstSnapshot.id, deletedId: first.id }, actor.id, em),
        ).resolves.toBe(true)

        // 第二步撞 demoString 唯一约束 → 受控 recoverFail
        await expect(
          deletedService.recover({ id: secondSnapshot.id, deletedId: second.id }, actor.id, em),
        ).rejects.toThrow(WalnutAdminExceptionBadRequest)
      }, false)

      // force-rollback 后：原表只有手工插入的冲突行（第一步恢复的行不存在），
      // 两份快照原样留在回收站 —— 恢复链路全量回滚、无残留
      expect(await pgDataSource.manager.count(AppDemoEntity, { where: { id: first.id } })).toBe(0)
      expect(await pgDataSource.manager.count(AppDemoEntity, { where: { id: second.id } })).toBe(0)
      expect(
        await pgDataSource.manager.count(AppDemoEntity, {
          where: { demoString: first.demoString! },
        }),
      ).toBe(0)
      expect(
        await pgDataSource.manager.findOne(SysDeletedEntity, { where: { id: firstSnapshot.id } }),
      ).not.toBeNull()
      expect(
        await pgDataSource.manager.findOne(SysDeletedEntity, { where: { id: secondSnapshot.id } }),
      ).not.toBeNull()
      expect(await demoRepo.readById(collision.id)).not.toBeNull()

      // 清理：回收站两份快照 + 冲突行 + fixture 用户
      await deletedService.deletePermanentlyMany([firstSnapshot.id, secondSnapshot.id])
      await pgDataSource.manager.delete(AppDemoEntity, { id: collision.id })
      await pgDataSource.manager.delete(SysUserEntity, { id: actor.id })
    },
  )

  itSystem(
    'app_setting 恢复重跑 defaultRole 校验：脏快照（defaultRole=root）→ 40000，合法快照照常恢复',
    async () => {
      const user = await insertFixtureUser()
      const settingRepo = app.get(AppSettingBasicRepository)
      const safeRootId = WalnutAdminConstSafeRoleId[0]
      if (safeRootId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')

      // —— 脏快照：defaultRole 指向 safe role（高角色提权链形态）——
      const dirty = await settingRepo.create({
        settingName: `recover-dirty-${randomUUID()}`,
        settingKey: WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE,
        settingValue: JSON.stringify({
          scope: 'global',
          globalValue: 'combinable',
          localKey: 'roleMode',
          defaultRole: safeRootId,
        }),
        settingType: 'functional',
      })
      await settingRepo.deleteSoftById(dirty.id, user.id)
      const dirtySnapshot = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
        deletedId: dirty.id,
      })

      await withTx(async (em) => {
        await expect(
          deletedService.recover({ id: dirtySnapshot.id, deletedId: dirty.id }, user.id, em),
        ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
      }, false)

      // 拒绝发生在 insert 之前：原表没有恢复行，回收站快照仍在
      const dirtyRows: Array<{ count: string }> = await pgDataSource.query(
        'SELECT count(*)::text AS count FROM app_setting WHERE id = $1',
        [dirty.id],
      )
      expect(dirtyRows[0]?.count).toBe('0')
      expect(
        await pgDataSource.manager.findOne(SysDeletedEntity, { where: { id: dirtySnapshot.id } }),
      ).not.toBeNull()

      // —— 合法快照（defaultRole=seed visitor）照常恢复 ——
      const valid = await settingRepo.create({
        settingName: `recover-valid-${randomUUID()}`,
        settingKey: WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE,
        settingValue: JSON.stringify({
          scope: 'global',
          globalValue: 'combinable',
          localKey: 'roleMode',
          defaultRole: WALNUT_DEFAULT_VISITOR_ROLE_UUID,
        }),
        settingType: 'functional',
      })
      await settingRepo.deleteSoftById(valid.id, user.id)
      const validSnapshot = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
        deletedId: valid.id,
      })

      await withTx(async (em) => {
        await expect(
          deletedService.recover({ id: validSnapshot.id, deletedId: valid.id }, user.id, em),
        ).resolves.toBe(true)
      }, true)

      expect(await settingRepo.readById(valid.id)).not.toBeNull()

      // 清理：恢复出来的行 + 脏快照 + 用户
      await settingRepo.deleteRealById(valid.id)
      await deletedService.deletePermanentlyMany([dirtySnapshot.id])
      await pgDataSource.manager.delete(SysUserEntity, { id: user.id })
    },
  )

  itSystem(
    'recoverMine：属主可恢复；非属主 BadRequest；id+deletedId 双键定位不命中 DataNotFound',
    async () => {
      const owner = randomUUID()
      const mine = await demoRepo.create(uniqueDemoPayload())
      await demoRepo.deleteSoftById(mine.id, owner)
      const snapshot = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
        deletedId: mine.id,
      })

      // 非属主 → BadRequest（属主校验语义原样）
      await withTx(async (em) => {
        await expect(
          deletedService.recoverMine({ id: snapshot.id, deletedId: mine.id }, randomUUID(), em),
        ).rejects.toThrow(WalnutAdminExceptionBadRequest)
      }, false)

      // 双键定位：deletedId 不匹配 → DataNotFound（与 Mongo 版 findOne 双条件语义一致）
      await expect(
        deletedService.recoverMine(
          { id: snapshot.id, deletedId: randomUUID() },
          owner,
          pgDataSource.manager,
        ),
      ).rejects.toThrow(WalnutAdminExceptionDataNotFound)

      // 属主恢复成功
      await withTx(async (em) => {
        await expect(
          deletedService.recoverMine({ id: snapshot.id, deletedId: mine.id }, owner, em),
        ).resolves.toBe(true)
      }, true)

      expect(await demoRepo.readById(mine.id)).not.toBeNull()
      expect(
        await pgDataSource.manager.count(SysDeletedEntity, { where: { id: snapshot.id } }),
      ).toBe(0)

      await pgDataSource.manager.delete(AppDemoEntity, { id: mine.id })
    },
  )

  itSystem(
    '未注册 modelName → 受控 recoverFail（不再复刻动态模型的 MissingSchemaError）',
    async () => {
      const ghostId = randomUUID()
      const ghostOwner = randomUUID()
      await pgDataSource.manager.insert(SysDeletedEntity, {
        id: randomUUID(),
        content: { spec: ghostId },
        modelName: 'GhostModel',
        collectionName: 'ghost_collection',
        deletedId: ghostId,
        deletedBy: ghostOwner,
        logOperateId: null,
        deletedAt: new Date(),
      })
      const ghost = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
        deletedId: ghostId,
      })

      // 受控错误：errMsg 固定 recoverFail，_devMsg 指明未注册的 modelName
      const err = await deletedService
        .recover({ id: ghost.id, deletedId: ghostId }, ghostOwner, pgDataSource.manager)
        .then(() => null)
        .catch((e: unknown) => e)

      expect(err).toBeInstanceOf(WalnutAdminExceptionBadRequest)
      const response = (err as WalnutAdminExceptionBadRequest).getResponse() as {
        errMsg: string
        _devMsg: string
      }
      expect(response.errMsg).toBe('business.system.delete.recoverFail')
      expect(response._devMsg).toContain('GhostModel')

      // 快照未被误删
      expect(await pgDataSource.manager.count(SysDeletedEntity, { where: { id: ghost.id } })).toBe(
        1,
      )

      await deletedService.deletePermanentlyMany([ghost.id])
    },
  )

  itSystem('彻底删除 deletePermanentlyMany：回收站行消失，原表不回来', async () => {
    const row = await errorRepo.create(uniqueErrorPayload())
    await errorRepo.deleteSoftById(row.id, randomUUID())
    const snapshot = await pgDataSource.manager.findOneByOrFail(SysDeletedEntity, {
      deletedId: row.id,
    })

    expect(await pgDataSource.manager.count(SysDeletedEntity, { where: { id: snapshot.id } })).toBe(
      1,
    )

    const removed = await deletedService.deletePermanentlyMany([snapshot.id])
    expect(removed.map((i) => i.id)).toEqual([snapshot.id])

    expect(await pgDataSource.manager.count(SysDeletedEntity, { where: { id: snapshot.id } })).toBe(
      0,
    )
    expect(await pgDataSource.manager.count(AppErrorEntity, { where: { id: row.id } })).toBe(0)
  })
})

/**
 * R2 批次 B3：管理端 recover / deleteMany 的数据权限门（真实 PG + 真实 DataScopeService）。
 * 规则：自己删的行放行；否则必须 ALL；SysUser 快照另限启用的 root/developer。
 */
describe('sys_deleted 管理端数据权限边界', () => {
  let app2: INestApplication
  let pg2: DataSource
  let deletedService2: SysDeletedService
  let als2: ALSRequestService

  const prefix = `del-scope-${randomUUID().slice(0, 8)}`
  const unique = (label: string) => `${prefix}-${label}`
  const itSystem = (name: string, fn: () => Promise<void>) =>
    it(name, async () => als2.runAsSystem(fn))

  let deptA = ''
  let actorDept = ''
  let actorAll = ''
  let actorRoot = ''
  let otherUser = ''

  async function insertUser(label: string, deptId: string | null): Promise<string> {
    const rows: Array<{ id: string }> = await pg2.query(
      'INSERT INTO sys_user (user_name, dept_id) VALUES ($1, $2) RETURNING id',
      [unique(label), deptId],
    )
    return rows[0]!.id
  }

  async function insertRole(roleName: string, dataScope: number): Promise<string> {
    const rows: Array<{ id: string }> = await pg2.query(
      'INSERT INTO sys_role (role_name, description, data_scope, status) VALUES ($1, $2, $3, true) RETURNING id',
      [unique(roleName), `it deleted scope ${roleName}`, dataScope],
    )
    return rows[0]!.id
  }

  async function bindRole(userId: string, roleId: string) {
    await pg2.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      userId,
      roleId,
    ])
    await pg2.query('UPDATE sys_user SET role_mode = $2, current_role_id = $3 WHERE id = $1', [
      userId,
      'switchable',
      roleId,
    ])
  }

  async function insertSnapshot(options: {
    modelName: string
    deletedBy: string
    content?: Record<string, unknown>
  }): Promise<{ id: string; deletedId: string }> {
    const id = randomUUID()
    const deletedId = randomUUID()
    await pg2.query(
      `INSERT INTO sys_deleted (id, content, model_name, collection_name, deleted_id, deleted_by, deleted_at)
       VALUES ($1, $2::jsonb, $3, $4, $5, $6, now())`,
      [
        id,
        JSON.stringify(options.content ?? { id: deletedId }),
        options.modelName,
        options.modelName.toLowerCase(),
        deletedId,
        options.deletedBy,
      ],
    )
    return { id, deletedId }
  }

  beforeAll(async () => {
    app2 = await createIntegrationApp()
    pg2 = getWalnutPgAdminDataSource(app2)
    deletedService2 = app2.get(SysDeletedService)
    als2 = app2.get(ALSRequestService)

    const deptRows: Array<{ id: string }> = await pg2.query(
      'INSERT INTO sys_dept (dept_code, dept_name) VALUES ($1, $2) RETURNING id',
      [unique('dept-a'), `deleted-scope A ${prefix}`],
    )
    deptA = deptRows[0]!.id

    otherUser = await insertUser('other', deptA)
    actorDept = await insertUser('actor-dept', deptA)
    actorAll = await insertUser('actor-all', deptA)
    actorRoot = await insertUser('actor-root', deptA)

    await bindRole(actorDept, await insertRole('dept-role', WalnutAdminConstDataScope.DEPT))
    await bindRole(actorAll, await insertRole('all-role', WalnutAdminConstDataScope.ALL))

    // root 用 seed 的内置角色行（role_name 全库唯一，不能再造一个同名角色）
    const rootRows: Array<{ id: string }> = await pg2.query(
      "SELECT id FROM sys_role WHERE role_name = 'root' LIMIT 1",
    )
    const rootRoleId = rootRows[0]?.id
    if (rootRoleId === undefined) throw new Error('seed 应包含内置 root 角色')
    await bindRole(actorRoot, rootRoleId)
  })

  afterAll(async () => {
    if (pg2 !== undefined) {
      const userIds = [actorDept, actorAll, actorRoot, otherUser].filter((id) => id !== '')
      await pg2.query('DELETE FROM sys_deleted WHERE deleted_by = ANY($1::uuid[])', [userIds])
      await pg2.query('DELETE FROM sys_user_role WHERE user_id = ANY($1::uuid[])', [userIds])
      await pg2.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await pg2.query('DELETE FROM sys_role WHERE role_name LIKE $1', [`${prefix}%`])
      await pg2.query('DELETE FROM sys_dept WHERE dept_code = $1', [unique('dept-a')])
    }
    await app2?.close()
  })

  itSystem('recover：他人删的行 + DEPT actor → 40105（真实描述符）', async () => {
    const snapshot = await insertSnapshot({
      modelName: WalnutModelName.APP_DEMO,
      deletedBy: otherUser,
    })

    await expect(deletedService2.recover(snapshot, actorDept, pg2.manager)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  itSystem('deleteMany：自己删的行 + DEPT actor → 放行', async () => {
    const snapshot = await insertSnapshot({
      modelName: WalnutModelName.APP_DEMO,
      deletedBy: actorDept,
    })

    await expect(
      deletedService2.deleteMany([snapshot.id], actorDept, pg2.manager),
    ).resolves.toHaveLength(1)
  })

  itSystem('deleteMany：SysUser 快照 + ALL 但非 root/developer → 40105；root → 放行', async () => {
    const sysUserSnapshot = await insertSnapshot({
      modelName: WalnutModelName.SYS_USER,
      deletedBy: otherUser,
      content: { id: randomUUID(), userName: unique('recovered-user') },
    })

    await expect(
      deletedService2.deleteMany([sysUserSnapshot.id], actorAll, pg2.manager),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)

    await expect(
      deletedService2.deleteMany([sysUserSnapshot.id], actorRoot, pg2.manager),
    ).resolves.toHaveLength(1)
  })

  itSystem('recoverMine：SysUser 快照属主非 root/developer → 40105；root 属主成功', async () => {
    // 属主身份不能作为自助恢复账号的依据：快照没有目标用户的角色 junction，
    // 非高角色恢复 = 复活一个权限未知的账号。
    const rejectedUserId = randomUUID()
    const rejected = await insertSnapshot({
      modelName: WalnutModelName.SYS_USER,
      deletedBy: actorDept,
      content: { id: rejectedUserId, userName: unique('rm-rejected') },
    })

    await expect(
      deletedService2.recoverMine(rejected, actorDept, pg2.manager),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)

    // 拒绝发生在恢复之前：快照仍在回收站，原表没有行
    expect(await pg2.manager.count(SysDeletedEntity, { where: { id: rejected.id } })).toBe(1)
    expect(await pg2.manager.count(SysUserEntity, { where: { id: rejectedUserId } })).toBe(0)

    // root 属主：同一路径放行，主行恢复、快照删除
    const recoveredId = randomUUID()
    const accepted = await insertSnapshot({
      modelName: WalnutModelName.SYS_USER,
      deletedBy: actorRoot,
      content: { id: recoveredId, userName: unique('rm-recovered') },
    })

    await expect(deletedService2.recoverMine(accepted, actorRoot, pg2.manager)).resolves.toBe(true)
    expect(await pg2.manager.count(SysUserEntity, { where: { id: recoveredId } })).toBe(1)
    expect(await pg2.manager.count(SysDeletedEntity, { where: { id: accepted.id } })).toBe(0)

    await pg2.query('DELETE FROM sys_user WHERE id = $1', [recoveredId])
  })
})
