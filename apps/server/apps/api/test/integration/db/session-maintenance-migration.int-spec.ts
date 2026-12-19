import type { QueryRunner } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SessionMaintenanceRetry1793620000000 } from '../../../migrations/1793620000000-SessionMaintenanceRetry'

/**
 * 179362 会话维护待清理标记迁移（真实集成库，事务内执行并回滚）：
 * UP 加列/回填/部分索引幂等；只有历史 legacy 异常且 session_id 非空的
 * forceQuitOnline 行被标记；普通管理员 forceQuitOnline 行保持 false；DOWN 可逆；
 * 重新 UP 重新回填。不触碰 dev 库。
 */

function envValue(key: string): string {
  const envPath = resolve(process.cwd(), 'env-local', '.env.development')
  const text = readFileSync(envPath, 'utf8')
  const line = text.split(/\r?\n/).find((item) => item.startsWith(`${key}=`))
  if (line === undefined) throw new Error(`[session-maintenance-migration] ${envPath} 缺少 ${key}`)
  return line.slice(key.length + 1).trim()
}

const database = process.env.DATABASE_PG_NAME ?? ''
if (!database.startsWith('walnut_admin_it_')) {
  throw new Error(`[session-maintenance-migration] 拒绝连接非本轮集成库：${database}`)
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

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await runner.query(
    `SELECT count(*)::int AS c
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column],
  )
  return Number(rows[0]?.c ?? 0) > 0
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await runner.query(
    `SELECT count(*)::int AS c FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'auth_refresh_token' AND indexname = $1`,
    [name],
  )
  return Number(rows[0]?.c ?? 0) > 0
}

async function indexDef(name: string): Promise<string> {
  const rows = await runner.query(
    `SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'auth_refresh_token' AND indexname = $1`,
    [name],
  )
  return String(rows[0]?.indexdef ?? '')
}

async function seedFixtures() {
  const userId = randomUUID()
  const deviceId = `d1_${randomUUID().replaceAll('-', '')}`
  await runner.query(`INSERT INTO sys_user (id, user_name, realm) VALUES ($1, $2, 'admin')`, [
    userId,
    `sm-migration-${userId.slice(0, 8)}`,
  ])
  await runner.query(
    `INSERT INTO sys_device (device_name, device_id, device_info, ip_history)
     VALUES ($1, $2, '{}'::jsonb, '{}'::text[])`,
    [`sm-device-${deviceId.slice(3, 11)}`, deviceId],
  )
  return { userId, deviceId }
}

async function insertRt(input: {
  userId: string
  deviceId: string
  jti: string
  revoked: boolean
  revokeReason: string | null
  sessionId: string | null
  realm: string
  clientType?: string
}) {
  const id = randomUUID()
  await runner.query(
    `INSERT INTO auth_refresh_token
       (id, jti, user_id, device_id, encrypted_token, expired_at, revoked, revoke_reason,
        session_id, realm, client_type)
     VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', $6, $7, $8, $9, $10)`,
    [
      id,
      input.jti,
      input.userId,
      input.deviceId,
      `enc-${input.jti}`,
      input.revoked,
      input.revokeReason,
      input.sessionId,
      input.realm,
      input.clientType ?? 'admin-web',
    ],
  )
  return id
}

async function pendingOf(id: string): Promise<boolean | null> {
  const rows = await runner.query(
    `SELECT legacy_session_cleanup_pending AS pending
       FROM auth_refresh_token WHERE id = $1`,
    [id],
  )
  if (rows[0] === undefined) return null
  return rows[0].pending as boolean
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

describe('179362 会话维护待清理标记迁移（真实 PG，事务回滚）', () => {
  it('up 建列/索引并只回填 legacy 历史行；重复 up 幂等；down 可逆；重新 up 重新回填', async () => {
    const migration = new SessionMaintenanceRetry1793620000000()

    await withTransaction(async () => {
      // 回到迁移前形态
      await migration.down(runner)
      expect(await columnExists('auth_refresh_token', 'legacy_session_cleanup_pending')).toBe(false)
      expect(await indexExists('idx_rt_legacy_cleanup_pending')).toBe(false)

      const { userId, deviceId } = await seedFixtures()
      const legacyId = await insertRt({
        userId,
        deviceId,
        jti: `sm-legacy-${randomUUID()}`,
        revoked: true,
        revokeReason: 'forceQuitOnline',
        sessionId: randomUUID(),
        realm: 'app',
      })
      const normalForceQuitId = await insertRt({
        userId,
        deviceId,
        jti: `sm-normal-${randomUUID()}`,
        revoked: true,
        revokeReason: 'forceQuitOnline',
        sessionId: randomUUID(),
        realm: 'admin',
      })
      const legacyNoSessionId = await insertRt({
        userId,
        deviceId,
        jti: `sm-no-session-${randomUUID()}`,
        revoked: true,
        revokeReason: 'forceQuitOnline',
        sessionId: null,
        realm: 'app',
      })
      const legacyRotateId = await insertRt({
        userId,
        deviceId,
        jti: `sm-rotate-${randomUUID()}`,
        revoked: true,
        revokeReason: 'rotate',
        sessionId: randomUUID(),
        realm: 'app',
      })
      const activeLegacyId = await insertRt({
        userId,
        deviceId,
        jti: `sm-active-${randomUUID()}`,
        revoked: false,
        revokeReason: null,
        sessionId: randomUUID(),
        realm: 'app',
        clientType: 'admin-desktop',
      })

      await migration.up(runner)
      expect(await columnExists('auth_refresh_token', 'legacy_session_cleanup_pending')).toBe(true)
      expect(await indexExists('idx_rt_legacy_cleanup_pending')).toBe(true)
      expect(await indexDef('idx_rt_legacy_cleanup_pending')).toMatch(
        /WHERE \(?legacy_session_cleanup_pending = true\)?/,
      )

      expect(await pendingOf(legacyId)).toBe(true)
      expect(await pendingOf(normalForceQuitId)).toBe(false)
      expect(await pendingOf(legacyNoSessionId)).toBe(false)
      expect(await pendingOf(legacyRotateId)).toBe(false)
      expect(await pendingOf(activeLegacyId)).toBe(false)

      // 重复 up 幂等，不改变既有标记
      await migration.up(runner)
      expect(await pendingOf(legacyId)).toBe(true)
      expect(await pendingOf(normalForceQuitId)).toBe(false)

      // down 可逆：列与索引一起消失，行本身保留
      await migration.down(runner)
      expect(await columnExists('auth_refresh_token', 'legacy_session_cleanup_pending')).toBe(false)
      expect(await indexExists('idx_rt_legacy_cleanup_pending')).toBe(false)
      const remaining = await runner.query(
        'SELECT count(*)::int AS c FROM auth_refresh_token WHERE id = ANY($1::uuid[])',
        [[legacyId, normalForceQuitId]],
      )
      expect(Number(remaining[0]?.c ?? 0)).toBe(2)

      // 重新 up 重新回填同一判据
      await migration.up(runner)
      expect(await pendingOf(legacyId)).toBe(true)
      expect(await pendingOf(normalForceQuitId)).toBe(false)

      // 迁移后新插入的行默认未标记（无残余默认 true）
      const newRowId = await insertRt({
        userId,
        deviceId,
        jti: `sm-new-${randomUUID()}`,
        revoked: true,
        revokeReason: 'forceQuitOnline',
        sessionId: randomUUID(),
        realm: 'app',
      })
      expect(await pendingOf(newRowId)).toBe(false)
    })
  })
})
