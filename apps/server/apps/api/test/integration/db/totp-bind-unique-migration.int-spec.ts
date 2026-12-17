import type { QueryRunner } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TotpBindUnique1793640000000 } from '../../../migrations/1793640000000-TotpBindUnique'

/**
 * 179364 TOTP 绑定唯一索引迁移（真实集成库，事务内执行并回滚）：
 * - UP 先收敛存量重复：同 user/device/type='totp' 保留启用优先、最近使用、最近更新的一行；
 * - 部分唯一索引 uq_user_mfa_totp_device 只约束 totp（webauthn / 不同设备不受限）；
 * - DOWN 可逆（删索引后可再插重复行），重新 UP 再次收敛且幂等；
 * - 不触碰 dev 库。
 */

function envValue(key: string): string {
  const envPath = resolve(process.cwd(), 'env-local', '.env.development')
  const text = readFileSync(envPath, 'utf8')
  const line = text.split(/\r?\n/).find((item) => item.startsWith(`${key}=`))
  if (line === undefined) throw new Error(`[totp-bind-unique-migration] ${envPath} 缺少 ${key}`)
  return line.slice(key.length + 1).trim()
}

const database = process.env.DATABASE_PG_NAME ?? ''
if (!database.startsWith('walnut_admin_it_')) {
  throw new Error(`[totp-bind-unique-migration] 拒绝连接非本轮集成库：${database}`)
}

const dataSource = new DataSource({
  type: 'postgres',
  host: envValue('DATABASE_PG_HOST'),
  port: Number.parseInt(envValue('DATABASE_PG_PORT'), 10),
  username: envValue('DATABASE_PG_USER'),
  password: envValue('DATABASE_PG_PASS'),
  database,
  entities: [],
  synchronize: false,
  migrations: [],
  logging: ['error'],
})

let runner: QueryRunner

async function withTransaction<T>(fn: () => Promise<T>): Promise<T> {
  await runner.startTransaction()
  try {
    return await fn()
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction()
  }
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await runner.query(
    `SELECT count(*)::int AS c FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'sys_user_mfa' AND indexname = $1`,
    [name],
  )
  return Number(rows[0]?.c ?? 0) > 0
}

async function indexDef(name: string): Promise<string> {
  const rows = await runner.query(
    `SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'sys_user_mfa' AND indexname = $1`,
    [name],
  )
  return String(rows[0]?.indexdef ?? '')
}

async function insertMfa(input: {
  id?: string
  userId: string
  type?: 'totp' | 'webauthn'
  deviceId: string
  status: boolean
  lastUsedAt?: string | null
}): Promise<string> {
  const id = input.id ?? randomUUID()
  await runner.query(
    `INSERT INTO sys_user_mfa
       (id, user_id, type, device_id, name, status, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      input.userId,
      input.type ?? 'totp',
      input.deviceId,
      `totp-${id.slice(0, 8)}`,
      input.status,
      input.lastUsedAt ?? null,
    ],
  )
  return id
}

async function expectDuplicateRejects(sql: string, params: unknown[]): Promise<void> {
  await runner.query('SAVEPOINT sp_totp_unique')
  let caught: unknown = null
  try {
    await runner.query(sql, params)
  } catch (error) {
    caught = error
  }
  await runner.query('ROLLBACK TO SAVEPOINT sp_totp_unique')
  await runner.query('RELEASE SAVEPOINT sp_totp_unique')
  if (caught === null) throw new Error('expected duplicate insert to fail with 23505')
  expect(caught).toMatchObject({ code: '23505' })
}

beforeAll(async () => {
  await dataSource.initialize()
  runner = dataSource.createQueryRunner()
  await runner.connect()
})

afterAll(async () => {
  await runner?.release()
  await dataSource.destroy()
})

describe('179364 TOTP 绑定唯一索引迁移（真实 PG，事务回滚）', () => {
  it('up 收敛重复行并建部分唯一索引；down 可逆；重复 up 幂等', async () => {
    const migration = new TotpBindUnique1793640000000()

    await withTransaction(async () => {
      // 回到迁移前形态
      await migration.down(runner)
      expect(await indexExists('uq_user_mfa_totp_device')).toBe(false)

      const userId = randomUUID()
      const otherUserId = randomUUID()
      await runner.query(
        `INSERT INTO sys_user (id, user_name, realm) VALUES ($1, $2, 'admin'), ($3, $4, 'admin')`,
        [
          userId,
          `totp-uniq-${userId.slice(0, 8)}`,
          otherUserId,
          `totp-uniq-${otherUserId.slice(0, 8)}`,
        ],
      )

      const deviceId = `d1_${randomUUID().replaceAll('-', '')}`
      const otherDeviceId = `d1_${randomUUID().replaceAll('-', '')}`

      // 同 user/device 三条重复：无 last_used 的 disabled、旧 last_used active、最新 last_used active（应保留）
      const disabledId = await insertMfa({
        userId,
        deviceId,
        status: false,
        lastUsedAt: '2026-12-01T00:00:00.000Z',
      })
      const oldActiveId = await insertMfa({
        userId,
        deviceId,
        status: true,
        lastUsedAt: '2026-12-02T00:00:00.000Z',
      })
      const keepId = await insertMfa({
        userId,
        deviceId,
        status: true,
        lastUsedAt: '2026-12-10T00:00:00.000Z',
      })
      // 不同设备 / 不同 user 的同类型行不在收敛范围
      const otherDeviceIdRow = await insertMfa({
        userId,
        deviceId: otherDeviceId,
        status: true,
        lastUsedAt: null,
      })
      const otherUserRow = await insertMfa({
        userId: otherUserId,
        deviceId,
        status: true,
        lastUsedAt: null,
      })

      await migration.up(runner)

      expect(await indexExists('uq_user_mfa_totp_device')).toBe(true)
      const def = await indexDef('uq_user_mfa_totp_device')
      expect(def).toContain('UNIQUE INDEX')
      expect(def).toContain('user_id')
      expect(def).toContain('device_id')
      expect(def).toContain('totp')

      const rows: Array<{ id: string }> = await runner.query(
        `SELECT id FROM sys_user_mfa
          WHERE user_id = $1 AND device_id = $2 AND type = 'totp'
          ORDER BY id`,
        [userId, deviceId],
      )
      expect(rows.map((row) => row.id)).toEqual([keepId])
      expect([disabledId, oldActiveId]).not.toContain(rows[0]?.id)

      const sameUserOtherDevice: Array<{ id: string }> = await runner.query(
        `SELECT id FROM sys_user_mfa WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[otherDeviceIdRow, otherUserRow]],
      )
      expect(sameUserOtherDevice).toHaveLength(2)

      // 唯一索引生效：同 user/device/type 再插 totp → 23505
      await expectDuplicateRejects(
        `INSERT INTO sys_user_mfa (user_id, type, device_id, name, status)
         VALUES ($1, 'totp', $2, 'dup', true)`,
        [userId, deviceId],
      )
      // webauthn 行不受 totp 部分唯一索引限制（同名设备可插）
      await runner.query(
        `INSERT INTO sys_user_mfa (user_id, type, device_id, name, status)
         VALUES ($1, 'webauthn', $2, 'wa', true)`,
        [userId, deviceId],
      )

      // 重复 up 幂等
      await migration.up(runner)
      const afterReUp: Array<{ c: number }> = await runner.query(
        `SELECT count(*)::int AS c FROM sys_user_mfa
          WHERE user_id = $1 AND device_id = $2 AND type = 'totp'`,
        [userId, deviceId],
      )
      expect(afterReUp[0]?.c).toBe(1)

      // down 可逆：索引删除后可再插重复 totp
      await migration.down(runner)
      expect(await indexExists('uq_user_mfa_totp_device')).toBe(false)
      await runner.query(
        `INSERT INTO sys_user_mfa (user_id, type, device_id, name, status)
         VALUES ($1, 'totp', $2, 'dup-after-down', true)`,
        [userId, deviceId],
      )

      // 再次 up 重新收敛（保留 active 且最近使用的新行）
      await migration.up(runner)
      const afterSecondUp: Array<{ id: string }> = await runner.query(
        `SELECT id FROM sys_user_mfa
          WHERE user_id = $1 AND device_id = $2 AND type = 'totp'`,
        [userId, deviceId],
      )
      expect(afterSecondUp).toHaveLength(1)
      expect(afterSecondUp[0]?.id).toBe(keepId)
    })
  })
})
