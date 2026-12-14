/* eslint-disable turbo/no-undeclared-env-vars -- 本文件用进程级 env 验证 key ring 的真实配置接线，afterAll 置空还原 */
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * 2A：JWT key ring + kid 的真实 HTTP 全链。
 * 钉接线：登录 / refresh AT 带当前 kid；previous kid 可用；unknown kid → 40101；
 * 缺 kid 回落 current（previous secret 的缺 kid token 被拒）。
 * env 必须在 createApiApp() 前写入 process.env（ConfigModule 构建期求值），
 * afterAll 置空还原；每个 spec 文件独立 worker。
 */
const CURRENT_KID = 'kcur'
const PREVIOUS_KID = 'kprev'
const PREVIOUS_SECRET = 'auth-r1-keyring-spec-previous-secret-0123456789'

const PROBE_PATH = '/system/user/lock/read'
const KEY_RING_ENV_KEYS = ['JWT_ACCESS_TOKEN_KID', 'JWT_ACCESS_TOKEN_PREVIOUS_KEYS'] as const

describe('2A：JWT key ring / kid（真实 HTTP）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null

  const seed8 = randomUUID().slice(0, 8)
  let tokens: Awaited<ReturnType<typeof performHttpOpaqueLogin>>
  let currentSecret = ''
  let originalEnv: Record<string, string | undefined> = {}

  function decodeHeader(token: string): Record<string, unknown> {
    return JSON.parse(
      Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>
  }

  /** 用服务端 JwtService 重签同一 payload（换 secret / 换 kid / 去掉 kid） */
  async function resign(
    sourceAt: string,
    options: { secret: string; keyid?: string },
  ): Promise<string> {
    const jwtService = app.get(JwtService)
    const {
      iat: _iat,
      exp: _exp,
      ...payload
    } = jwtService.decode<Record<string, unknown>>(sourceAt)

    return jwtService.signAsync(payload, {
      secret: options.secret,
      // jsonwebtoken 对「显式传入 undefined 的 keyid」会报 must be a string；
      // 缺 kid 的用例必须整个省略该字段。
      ...(options.keyid === undefined ? {} : { keyid: options.keyid }),
      expiresIn: '15m',
    })
  }

  async function probeWith(accessToken: string): Promise<number> {
    api.setAuth({ ...tokens, accessToken })
    const res = await api.root('GET', api.apiPath(PROBE_PATH))
    return bodyOf(res).code
  }

  /**
   * env 共享约束：`isolate:false` + `fileParallelism:false` 下 process.env 跨 spec 共享。
   * afterAll 不能写空串（`@Matches` 会拒绝空 kid，且会污染后续 spec 的 AppModule）；
   * 必须按原值还原：原值 undefined → `Reflect.deleteProperty`，否则写回原字符串。
   */
  function snapshotEnv(keys: readonly string[]): Record<string, string | undefined> {
    return Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  }

  function restoreEnv(snapshot: Record<string, string | undefined>): void {
    for (const [key, value] of Object.entries(snapshot)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key)
      } else {
        process.env[key] = value
      }
    }
  }

  beforeAll(async () => {
    originalEnv = snapshotEnv(KEY_RING_ENV_KEYS)
    process.env.JWT_ACCESS_TOKEN_KID = CURRENT_KID
    process.env.JWT_ACCESS_TOKEN_PREVIOUS_KEYS = `${PREVIOUS_KID}:${PREVIOUS_SECRET}`

    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    currentSecret = app.get(ConfigService).get<string>('jwt.access.secret')!

    fixture = await registerRootUserFixture(app, api.pgDataSource, `r1-keyring-${seed8}`)
    tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    // 先还原 env，再关 app：即使清理查询失败，也不把污染留给后续 spec。
    restoreEnv(originalEnv)

    if (api !== undefined && fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app.close()
  })

  it('登录签发的 AT header kid = 当前 kid', () => {
    expect(decodeHeader(tokens.accessToken).kid).toBe(CURRENT_KID)
  })

  it('env 快照/还原：原值 undefined 删除键、字符串原值写回', () => {
    const tempKey = 'WALNUT_KEYRING_SPEC_TEMP_ENV'

    // 原值不存在 → 还原后键不存在（不能留空串污染下一个 spec）
    const missingSnapshot = snapshotEnv([tempKey])
    expect(missingSnapshot[tempKey]).toBeUndefined()
    Reflect.set(process.env, tempKey, 'polluted')
    restoreEnv(missingSnapshot)
    expect(process.env[tempKey]).toBeUndefined()

    // 原值是字符串 → 还原为原字符串
    Reflect.set(process.env, tempKey, 'original')
    const stringSnapshot = snapshotEnv([tempKey])
    Reflect.set(process.env, tempKey, 'polluted')
    restoreEnv(stringSnapshot)
    expect(process.env[tempKey]).toBe('original')

    Reflect.deleteProperty(process.env, tempKey)
  })

  it('refresh 换出的新 AT 仍带当前 kid（轮换后新签发切新 key 的接线）', async () => {
    const res = await api.root('POST', api.apiPath('/auth/refresh'))
    expectOk(res, 'refresh with current kid')

    const newAt = bodyOf<{ accessToken: string }>(res).data.accessToken
    expect(decodeHeader(newAt).kid).toBe(CURRENT_KID)

    // 后续用例回到登录态 AT（refresh 已轮换 RT，但 accessToken 仍可用到过期）
    api.setAuth({ ...tokens, accessToken: newAt })
    tokens = { ...tokens, accessToken: newAt }
  })

  it('previous kid + previous secret 的旧 AT 在保留期内可用 → 20000', async () => {
    const previousAt = await resign(tokens.accessToken, {
      secret: PREVIOUS_SECRET,
      keyid: PREVIOUS_KID,
    })
    expect(decodeHeader(previousAt).kid).toBe(PREVIOUS_KID)

    await expect(probeWith(previousAt)).resolves.toBe(WalnutAdminConstAppResponseCode.SUCCESS)
  })

  it('未知 kid → 40101（复用既有契约码，不新增 40125）', async () => {
    const unknownKidAt = await resign(tokens.accessToken, {
      secret: currentSecret,
      keyid: 'k404',
    })

    await expect(probeWith(unknownKidAt)).resolves.toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })

  it('缺 kid + current secret（阶段一/旧 token）→ 20000', async () => {
    const legacyAt = await resign(tokens.accessToken, { secret: currentSecret })
    expect(decodeHeader(legacyAt).kid).toBeUndefined()

    await expect(probeWith(legacyAt)).resolves.toBe(WalnutAdminConstAppResponseCode.SUCCESS)
  })

  it('缺 kid + previous secret（旧 key 签的 pre-ring token）→ 40101（缺 kid 只回落 current）', async () => {
    const legacyPreviousAt = await resign(tokens.accessToken, { secret: PREVIOUS_SECRET })

    await expect(probeWith(legacyPreviousAt)).resolves.toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })
})
