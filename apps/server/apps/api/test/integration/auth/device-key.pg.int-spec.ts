import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AuthDeviceKeyRepositoryService, DeviceKeyStatus } from '@walnut-server/auth'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AuthDeviceKey1793530000000 } from '../../../migrations/1793530000000-AuthDeviceKey'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * `auth_device_key`（真实 PG，本轮集成库由 globalSetup 建库 + 跑全部 migration）：
 * 表结构 / CHECK / 唯一索引、repo 生命周期（插入 / 查询 / 轮换 / 吊销）、迁移 down 护栏。
 * `createIntegrationApp` 走全量 AppModule，管理通道 DataSource 只用于结构断言与迁移回放。
 */

const KEY_ID_PATTERN = /^[\w-]{16}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const seed = randomUUID().replace(/-/g, '').slice(0, 8)
let deviceCounter = 0

function nextDeviceId(): string {
  deviceCounter += 1
  const digest = createHash('sha256').update(`${seed}-device-${deviceCounter}`).digest('hex')
  return `d1_${digest}`
}

/** 与桌面端同形状的材料：base64url 原始 32 字节公钥 + sha256 摘要前 16 字符。 */
function newKeyMaterial() {
  const publicKey = randomBytes(32).toString('base64url')
  const keyId = createHash('sha256')
    .update(Buffer.from(publicKey, 'base64url'))
    .digest('base64url')
    .slice(0, 16)
  return { publicKey, keyId }
}

describe('auth_device_key (on real PG)', () => {
  let app: INestApplication
  let admin: DataSource
  let repo: AuthDeviceKeyRepositoryService

  beforeAll(async () => {
    app = await createIntegrationApp()
    admin = getWalnutPgAdminDataSource(app)
    repo = app.get(AuthDeviceKeyRepositoryService)
  })

  afterAll(async () => {
    await app?.close()
  })

  it('表结构：列 / CHECK / 唯一索引与计划 §4.5 一致', async () => {
    const columns: Array<{ column_name: string; data_type: string; is_nullable: string }> =
      await admin.query(
        `SELECT column_name, data_type, is_nullable
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_device_key'
          ORDER BY ordinal_position`,
      )
    expect(columns.map((column) => column.column_name)).toEqual([
      'id',
      'device_id',
      'key_id',
      'public_key',
      'device_label',
      'alg',
      'status',
      'user_id',
      'created_at',
      'last_used_at',
      'revoked_at',
      'expires_at',
    ])
    const byName = new Map(columns.map((column) => [column.column_name, column]))
    expect(byName.get('device_id')?.is_nullable).toBe('NO')
    expect(byName.get('user_id')?.is_nullable).toBe('YES')

    const constraints: Array<{ conname: string; def: string }> = await admin.query(
      `SELECT conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = 'public.auth_device_key'::regclass
        ORDER BY conname`,
    )
    const constraintNames = constraints.map((row) => row.conname)
    expect(constraintNames).toContain('ck_device_key_alg')
    expect(constraintNames).toContain('ck_device_key_status')
    expect(constraintNames).toContain('ck_device_key_revoked_at')
    expect(constraints.find((row) => row.conname === 'ck_device_key_alg')?.def).toContain(
      "'ed25519'",
    )

    const indexes: Array<{ indexname: string; indexdef: string }> = await admin.query(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'auth_device_key'`,
    )
    const indexMap = new Map(indexes.map((row) => [row.indexname, row.indexdef]))
    expect(indexMap.has('uq_device_key_key_id')).toBe(true)
    expect(indexMap.get('uq_device_key_key_id')).toContain('UNIQUE')
    // 部分唯一索引：同设备只约束 active 行（PG 会把谓词渲染成 (status)::text = 'active'::text）
    expect(indexMap.get('uq_device_key_active_device')).toContain('UNIQUE')
    expect(indexMap.get('uq_device_key_active_device')).toMatch(/WHERE.*status.*= 'active'/)
  })

  it('插入 active key 后可按 keyId / deviceId 查到完整字段', async () => {
    const deviceId = nextDeviceId()
    const material = newKeyMaterial()
    const userId = randomUUID()

    const created = await repo.create({
      deviceId,
      keyId: material.keyId,
      publicKey: material.publicKey,
      deviceLabel: 'Office PC',
      userId,
    })

    expect(created.id).toMatch(UUID_PATTERN)
    expect(created.status).toBe(DeviceKeyStatus.ACTIVE)
    expect(created.alg).toBe('ed25519')
    expect(created.deviceId).toBe(deviceId)
    expect(created.keyId).toMatch(KEY_ID_PATTERN)
    expect(created.publicKey).toBe(material.publicKey)
    expect(created.deviceLabel).toBe('Office PC')
    expect(created.userId).toBe(userId)
    expect(created.lastUsedAt).toBeNull()
    expect(created.revokedAt).toBeNull()
    expect(created.expiresAt).toBeNull()

    const byKeyId = await repo.findByKeyId(material.keyId)
    expect(byKeyId?.id).toBe(created.id)
    const active = await repo.findActiveByKeyIdAndDeviceId(material.keyId, deviceId)
    expect(active?.id).toBe(created.id)
    // keyId 属于别的设备时不算命中（验签读腿必须同时比对 deviceId）
    expect(await repo.findActiveByKeyIdAndDeviceId(material.keyId, nextDeviceId())).toBeNull()
  })

  it('同设备第二把 active 命中部分唯一索引（23505），吊销后可再插', async () => {
    const deviceId = nextDeviceId()
    const first = newKeyMaterial()
    await repo.create({ deviceId, keyId: first.keyId, publicKey: first.publicKey })

    const second = newKeyMaterial()
    let conflict: unknown
    try {
      await repo.create({ deviceId, keyId: second.keyId, publicKey: second.publicKey })
    } catch (error) {
      conflict = error
    }
    const code =
      (conflict as { code?: string } | undefined)?.code ??
      (conflict as { driverError?: { code?: string } } | undefined)?.driverError?.code
    expect(code).toBe('23505')

    expect(await repo.revokeByKeyId(first.keyId)).toBe(true)
    const replacement = await repo.create({
      deviceId,
      keyId: second.keyId,
      publicKey: second.publicKey,
    })
    expect((await repo.findActiveByDeviceId(deviceId))?.keyId).toBe(replacement.keyId)

    const listed = await repo.listByDeviceId(deviceId)
    expect(listed.map((row) => row.keyId).sort()).toEqual([first.keyId, second.keyId].sort())
  })

  it('吊销：active→revoked 写 revoked_at；重复吊销幂等且不改撤销时间', async () => {
    const deviceId = nextDeviceId()
    const material = newKeyMaterial()
    const created = await repo.create({
      deviceId,
      keyId: material.keyId,
      publicKey: material.publicKey,
    })

    expect(await repo.revokeByKeyId(created.keyId)).toBe(true)
    const revoked = await repo.findByKeyId(created.keyId)
    expect(revoked?.status).toBe(DeviceKeyStatus.REVOKED)
    expect(revoked?.revokedAt).toBeInstanceOf(Date)
    expect(await repo.findActiveByKeyIdAndDeviceId(created.keyId, deviceId)).toBeNull()

    const revokedAt = revoked?.revokedAt?.getTime()
    expect(await repo.revokeByKeyId(created.keyId)).toBe(false)
    expect((await repo.findByKeyId(created.keyId))?.revokedAt?.getTime()).toBe(revokedAt)
  })

  it('轮换：active→rotated 后同设备可插新 active；rotated 不再被 markRotated', async () => {
    const deviceId = nextDeviceId()
    const oldMaterial = newKeyMaterial()
    const oldKey = await repo.create({
      deviceId,
      keyId: oldMaterial.keyId,
      publicKey: oldMaterial.publicKey,
    })

    expect(await repo.markRotatedByKeyId(oldKey.keyId)).toBe(true)
    expect((await repo.findByKeyId(oldKey.keyId))?.status).toBe(DeviceKeyStatus.ROTATED)
    expect(await repo.findActiveByKeyIdAndDeviceId(oldKey.keyId, deviceId)).toBeNull()
    expect(await repo.markRotatedByKeyId(oldKey.keyId)).toBe(false)

    const newMaterial = newKeyMaterial()
    const newKey = await repo.create({
      deviceId,
      keyId: newMaterial.keyId,
      publicKey: newMaterial.publicKey,
    })
    expect(await repo.findActiveByDeviceId(deviceId)).toMatchObject({ keyId: newKey.keyId })
    // rotated 行仍在列表里（审计 / 展示），但不占 active 唯一索引
    expect((await repo.listByDeviceId(deviceId)).map((row) => row.status).sort()).toEqual([
      DeviceKeyStatus.ACTIVE,
      DeviceKeyStatus.ROTATED,
    ])
  })

  it('last_used_at 只对 active 行更新', async () => {
    const deviceId = nextDeviceId()
    const material = newKeyMaterial()
    const key = await repo.create({
      deviceId,
      keyId: material.keyId,
      publicKey: material.publicKey,
    })

    expect(await repo.touchLastUsedAt(key.keyId)).toBe(true)
    expect((await repo.findByKeyId(key.keyId))?.lastUsedAt).toBeInstanceOf(Date)

    await repo.markRotatedByKeyId(key.keyId)
    expect(await repo.touchLastUsedAt(key.keyId)).toBe(false)
  })

  it('迁移 down：空表可在事务内删表（回滚后恢复），有数据时响亮失败', async () => {
    const migration = new AuthDeviceKey1793530000000()
    const queryRunner = admin.createQueryRunner()
    await queryRunner.connect()

    try {
      // 1) 空表：down 删表；整个过程在事务里，回滚后表与数据恢复
      await queryRunner.startTransaction()
      try {
        await queryRunner.query('DELETE FROM auth_device_key')
        await migration.down(queryRunner)
        const inside = (await queryRunner.query(
          `SELECT to_regclass('public.auth_device_key') AS name`,
        )) as unknown as Array<{ name: string | null }>
        expect(inside[0]?.name).toBeNull()
      } finally {
        await queryRunner.rollbackTransaction()
      }
      const restored = (await admin.query(
        `SELECT to_regclass('public.auth_device_key') AS name`,
      )) as unknown as Array<{ name: string | null }>
      expect(restored[0]?.name).toBe('auth_device_key')

      // 2) 有数据：护栏先于 DROP 触发（同样在事务里，回滚不影响真实数据）
      const material = newKeyMaterial()
      await repo.create({
        deviceId: nextDeviceId(),
        keyId: material.keyId,
        publicKey: material.publicKey,
      })
      await queryRunner.startTransaction()
      try {
        await expect(migration.down(queryRunner)).rejects.toThrow(/auth_device_key 仍有设备密钥行/)
      } finally {
        await queryRunner.rollbackTransaction()
      }
      const stillThere = (await admin.query(
        `SELECT to_regclass('public.auth_device_key') AS name`,
      )) as unknown as Array<{ name: string | null }>
      expect(stillThere[0]?.name).toBe('auth_device_key')
    } finally {
      await queryRunner.release()
    }
  })
})
