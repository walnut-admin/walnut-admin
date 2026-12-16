import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './helpers/client'
import type { MatrixUser, MatrixUsers } from './helpers/users'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { countDevDbRunKeys, createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'
import { changePasswordAsAdmin, createMatrixUsers } from './helpers/users'

/**
 * 真实 HTTP 授权矩阵：不同用户 / 角色 / token 打不同接口（K4 / B2 / T2 的底座）。
 *
 * - fixture 用户在 PG 落真实行、经真实 OPAQUE 管理端改密面设口令、真实登录拿 AT/RT；
 * - 与 in-process `authorization-matrix.api-spec.ts` 分工：那边测规则面，这里测端到端；
 * - 每个断言记录 HTTP status + `body.code`，失败信息带角色 + 端点，不打印 token。
 */

const identity = serverE2eIdentity()

type MatrixMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'

interface MatrixObservation {
  role: string
  method: MatrixMethod
  path: string
  status: number
  code: number
}

interface MatrixProbe {
  status: number
  code: number
  response: ServerE2eHttpResponse
}

const observations: MatrixObservation[] = []

function codeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as { code?: unknown } | null
  return typeof body?.code === 'number' ? body.code : response.status
}

/** 发一条真实请求并记录 role × endpoint × (HTTP status, code)；不落 token */
async function probe(
  role: string,
  client: ServerE2eApiClient,
  method: MatrixMethod,
  path: string,
  body?: unknown,
): Promise<MatrixProbe> {
  const response = await client.request({ method, path, body, sign: true })
  const code = codeOf(response)
  observations.push({ role, method, path, status: response.status, code })
  return { status: response.status, code, response }
}

function expectCode(label: string, probeResult: MatrixProbe, allowed: readonly number[]): void {
  const detail =
    `${label} → HTTP ${probeResult.status}, code ${probeResult.code} ` +
    `（期望 ${allowed.join(' / ')}）`
  expect(probeResult.status, detail).toBe(200)
  expect(allowed.includes(probeResult.code), detail).toBe(true)
}

function permissionStringsOf(response: ServerE2eHttpResponse): string[] {
  const body = response.body as { data?: { permissionStrings?: unknown } } | null
  const value = body?.data?.permissionStrings
  if (!Array.isArray(value)) {
    throw new TypeError('[auth-matrix] /auth/permissions 响应缺少 permissionStrings 数组')
  }
  return value.filter((item): item is string => typeof item === 'string')
}

const CREATE_USER_BODY = {
  userName: 'se2e-matrix-should-not-create',
  status: true,
  roles: [],
} as const

describe('auth 授权矩阵（真实子进程 + 真实 HTTP）', () => {
  let pg: Client
  let redis: RedisClientType
  let users: MatrixUsers

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()
    users = await createMatrixUsers({ identity, pg, redis })
  })

  afterAll(async () => {
    const failures: string[] = []

    try {
      await users?.cleanup()
    } catch (error) {
      failures.push(
        `清理 fixture 用户失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }

    try {
      await users?.restoreRootActor()
    } catch (error) {
      failures.push(
        `还原 seed admin 角色失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }

    await pg?.end()
    await redis?.quit()

    // 只读探针：本轮键不能出现在 dev 缓存（DB 0）
    expect(await countDevDbRunKeys(identity.runId)).toBe(0)

    console.log('[server-e2e][auth-matrix] 角色 × 端点 × 业务码（HTTP status 恒 200）')
    for (const row of observations) {
      console.log(
        `  ${row.role.padEnd(20)} ${row.method.padEnd(4)} ${row.path.padEnd(30)} ` +
          `HTTP ${row.status}  code ${row.code}`,
      )
    }

    if (failures.length > 0) {
      throw new Error(`[auth-matrix] afterAll 失败：\n- ${failures.join('\n- ')}`)
    }
  })

  it('真实登录后 AT claims 与 fixture 预期一致（userId / realm / ct / roleNames / mfa）', () => {
    const rows: Array<[string, MatrixUser]> = [
      ['root', users.root],
      ['admin', users.admin],
      ['developer', users.developer],
      ['visitor', users.visitor],
      ['zero', users.zero],
    ]

    for (const [label, user] of rows) {
      const payload = ServerE2eApiClient.decodeAccessToken(user.tokens.accessToken)

      // JWT 没有 `sub` claim：主体（subject）在 `userId`，与契约逐字一致
      expect(payload.userId, `${label} AT userId`).toBe(user.userId)
      expect(payload.userName, `${label} AT userName`).toBe(user.userName)
      expect(payload.realm, `${label} AT realm`).toBe('admin')
      expect(payload.ct, `${label} AT ct`).toBe('admin-web')
      // COMBINE + 单 junction：AT 快照角色恰为该 fixture 的角色
      expect(payload.roleNames, `${label} AT roleNames`).toEqual([user.roleName])
      expect(payload.mfaSetup, `${label} AT mfaSetup`).toBe(true)
      // 可信设备 refresh 后的服务端真实派生值（非测试侧写缓存）
      expect(payload.mfaVerified, `${label} AT mfaVerified`).toBe(true)
      expect(typeof payload.sid, `${label} AT sid`).toBe('string')
    }
  })

  it('未登录：管理端点 40101（未认证）', async () => {
    const list = await probe('guest', users.guest, 'POST', '/system/user/list', {})
    expectCode('guest POST /system/user/list', list, [40101])

    const permissions = await probe('guest', users.guest, 'GET', '/auth/permissions')
    expectCode('guest GET /auth/permissions', permissions, [40101])
  })

  it('root：管理读端点与 /auth/permissions 全部 20000', async () => {
    expectCode(
      'root POST /system/user/list',
      await probe('root', users.root.client, 'POST', '/system/user/list', {}),
      [20000],
    )
    expectCode(
      'root POST /system/role/list',
      await probe('root', users.root.client, 'POST', '/system/role/list', {}),
      [20000],
    )
    expectCode(
      'root GET /auth/permissions',
      await probe('root', users.root.client, 'GET', '/auth/permissions'),
      [20000],
    )
  })

  it('visitor：/auth/permissions 20000；管理读被 visitor 语义拒绝、写 40105', async () => {
    const permissions = await probe('visitor', users.visitor.client, 'GET', '/auth/permissions')
    expectCode('visitor GET /auth/permissions', permissions, [20000])

    // visitor 的权限串只含只读后缀（派生自可见菜单），写权限永远来自其他角色
    const strings = permissionStringsOf(permissions.response)
    expect(strings).not.toContain('system:user:create')
    expect(strings).not.toContain('system:user:pass:update')

    const list = await probe('visitor', users.visitor.client, 'POST', '/system/user/list', {})
    expectCode('visitor POST /system/user/list', list, [40105, 40106])

    const create = await probe(
      'visitor',
      users.visitor.client,
      'POST',
      '/system/user',
      CREATE_USER_BODY,
    )
    expectCode('visitor POST /system/user', create, [40105])
  })

  it('developer：seed 授予的管理读端点 20000；无权限写端点 40105/40106', async () => {
    const permissions = await probe('developer', users.developer.client, 'GET', '/auth/permissions')
    expectCode('developer GET /auth/permissions', permissions, [20000])

    const strings = permissionStringsOf(permissions.response)
    expect(strings).toContain('app:setting:list')
    expect(strings).toContain('system:auth:policy:list')
    expect(strings).not.toContain('system:user:create')

    expectCode(
      'developer POST /app/setting/list',
      await probe('developer', users.developer.client, 'POST', '/app/setting/list', {}),
      [20000],
    )
    expectCode(
      'developer GET /system/auth/policy',
      await probe('developer', users.developer.client, 'GET', '/system/auth/policy'),
      [20000],
    )

    const create = await probe(
      'developer',
      users.developer.client,
      'POST',
      '/system/user',
      CREATE_USER_BODY,
    )
    expectCode('developer POST /system/user', create, [40105, 40106])
  })

  it('admin（seed admin 角色）：/auth/permissions 20000；用户列表放行、策略写 40105', async () => {
    const permissions = await probe('admin', users.admin.client, 'GET', '/auth/permissions')
    expectCode('admin GET /auth/permissions', permissions, [20000])
    const strings = permissionStringsOf(permissions.response)
    expect(strings).toContain('system:auth:policy:list')
    expect(strings).toContain('system:user:list')
    expect(strings).not.toContain('system:auth:policy:update')

    // BE-03 后 seed admin 角色拥有 system:user:list（最小权限矩阵的正常授予）
    expectCode(
      'admin POST /system/user/list',
      await probe('admin', users.admin.client, 'POST', '/system/user/list', {}),
      [20000],
    )

    // 无写入策略权限仍必须被拒（admin 对策略面只读）
    expectCode(
      'admin PATCH /system/auth/policy',
      await probe('admin', users.admin.client, 'PATCH', '/system/auth/policy/admin/admin-web', {
        maxSessions: 5,
        reason: 'matrix admin must not update policy',
      }),
      [40105],
    )
  })

  it('零权限用户：/auth/permissions 20000 且权限串为空；管理端点 40105', async () => {
    const permissions = await probe('zero', users.zero.client, 'GET', '/auth/permissions')
    expectCode('zero GET /auth/permissions', permissions, [20000])
    expect(permissionStringsOf(permissions.response)).toEqual([])

    expectCode(
      'zero POST /system/user/list',
      await probe('zero', users.zero.client, 'POST', '/system/user/list', {}),
      [40105],
    )
    expectCode(
      'zero POST /system/user',
      await probe('zero', users.zero.client, 'POST', '/system/user', CREATE_USER_BODY),
      [40105],
    )
  })

  it('会话：refresh 返回新 AT、RT cookie 轮换；旧 AT 在过期前仍可用', async () => {
    const visitor = users.visitor
    const before = visitor.client.authTokens
    expect(before).not.toBeNull()
    if (before === null) {
      return
    }

    const cookieBefore = visitor.client.cookieValue('RT_JTI')
    expect(cookieBefore).toBeDefined()

    const rotatedAccessToken = await visitor.client.refresh()
    expect(rotatedAccessToken).not.toBe(before.accessToken)

    const cookieAfter = visitor.client.cookieValue('RT_JTI')
    expect(cookieAfter).toBeDefined()
    expect(cookieAfter).not.toBe(cookieBefore)

    // 轮换只换 RT：旧 AT 的 sid / av / 过期时间都没变，仍可继续用
    visitor.client.setAuth({
      accessToken: before.accessToken,
      sessionKey: before.sessionKey,
    })
    const oldAccessToken = await probe('visitor(旧 AT)', visitor.client, 'GET', '/auth/permissions')
    expectCode('visitor 旧 AT GET /auth/permissions', oldAccessToken, [20000])

    visitor.client.setAuth({
      accessToken: rotatedAccessToken,
      sessionKey: before.sessionKey,
    })
  })

  it('会话撤销：root 改 visitor 口令后，visitor 旧 AT 受保护端点 401xx', async () => {
    const visitor = users.visitor

    // 真实管理端改密（target = visitor 角色，非受保护账号，不会 40119 step-up）：
    // finish 内会 bump 授权版本 + `doSignout` 撤销该用户全部 RT / 会话缓存
    await changePasswordAsAdmin(users.root.client, identity, {
      userId: visitor.userId,
      userName: visitor.userName,
      password: `Se2e-kicked-${identity.runId.slice(-8)}`,
    })

    const stale = await probe('visitor(被 root 踢)', visitor.client, 'GET', '/auth/permissions')
    // 40120 = 授权版本落后；40101 = 会话记录已被撤销（两者都是既有会话撤销语义）
    expect([40101, 40120]).toContain(stale.code)
    expect(stale.status, `visitor 被踢后 → HTTP ${stale.status}, code ${stale.code}`).toBe(200)
  })
})
