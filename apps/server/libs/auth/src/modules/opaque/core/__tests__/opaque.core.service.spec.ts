import type { EntityManager } from 'typeorm'
import type { MockInstance } from 'vitest'
import { Buffer } from 'node:buffer'
import { Logger } from '@nestjs/common'
import * as opaque from '@serenity-kit/opaque'
import { WalnutAdminExceptionCacheError } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { digestLogIdentifier } from '../../../shared/log-privacy'
import { AuthOpaqueCoreService } from '../opaque.core.service'

/**
 * （用户枚举时序侧信道）：`startLogin` 旧实现在「用户不存在」/「用户存在但没口令凭据」
 * 时提前 throw —— 两条路径差着一次 OPAQUE 计算（~2-3ms）与一次 Redis 写，攻击者打几次
 * 取中位数即可判定账号是否存在。本文件不测墙钟时间（CI 抖动会让时间断言变成假红/假绿），而是钉**结构性等价**：
 * 1) 两条路径的 DB 读次数相同（user 1 次 + identity 1 次，不存在的用户查 nil uuid）；
 * 2) 两条路径的 Redis 写次数相同（各 1 次 SERVER_STATE），且假路径写进去的 state 非空
 * —— 证明它真的跑完了 OPAQUE 计算（null registrationRecord ⇒ 库内 fake record），
 * 而不是写了个占位符空转；3) 失败路径统一 40103（同一异常类），不泄露「存在但无口令」这一子状态；
 * 4) 成功路径的行为不变（返回 loginResponse 字符串）。
 */

const APP_NAME = 'spec-app'
const PASSWORD = 'spec-password-for-opaque'
const USER_NAME = 'alice'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NIL_USER_ID = '00000000-0000-0000-0000-000000000000'
const DEVICE_ID = 'spec-device'

let serverSetup = ''
let registrationRecord = ''

/** 方案 a 的 warn 日志断言面（Nest Logger 是实例方法，按原型 spy 能抓到服务里的那一个） */
let warnSpy: MockInstance<typeof Logger.prototype.warn>

/** 造一份**真实**的 registration record（等价于用户注册时落库的那一条） */
function createRegistrationRecord(password: string) {
  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
    password,
  })
  const { registrationResponse } = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier: USER_NAME,
    registrationRequest,
  })
  return opaque.client.finishRegistration({
    clientRegistrationState,
    registrationResponse,
    password,
    identifiers: { client: USER_NAME, server: APP_NAME },
  }).registrationRecord
}

beforeAll(async () => {
  await opaque.ready

  serverSetup = opaque.server.createSetup()
  registrationRecord = createRegistrationRecord(PASSWORD)
})

beforeEach(() => {
  // 共享预设的 restoreMocks 会在每个用例前还原原型 spy，所以按用例重建（不再是 mockClear）
  warnSpy = vi.spyOn(Logger.prototype, 'warn')
})

const EM = { marker: 'entity-manager' } as unknown as EntityManager

interface IServiceOptions {
  user: { id: string; userName: string } | null
  identity: string | null
  /** ConfigService 可见的 NODE_ENV（方案 a：meta hint 只在 development / stage 出现） */
  nodeEnv?: string
}

/**
 * ① 的 shared service 替身：record → `enc:<base64>` → record。用可逆标记而不是真 AES：本文件测的是 auth 侧的**调用口径**（落库前加密 / 读回必解密），
 * AES-GCM 本身由 `crypto.service.spec.ts` 与 identity 侧负责。`decryptValue` 对非密文
 * （= ① 之前的旧明文行）直接抛 —— 与真实实现一致，用来钉「旧明文行 ⇒ 40103」。三个函数同时给「vi 断言用的 spy」与「直接算值用的纯函数」两副面孔：seed 假库时用纯函数，
 * 免得把 spy 的调用次数提前打脏（断言 `toHaveBeenCalledExactlyOnceWith` 会假红）。
 */
function encryptStub(value: string) {
  return `enc:${Buffer.from(value, 'utf8').toString('base64')}`
}

function hashStub(value: string) {
  return `hash:${value}`
}

function identityCryptoStub() {
  return {
    encryptValue: vi.fn(encryptStub),
    decryptValue: vi.fn((value: string) => {
      if (!value.startsWith('enc:')) {
        throw new Error('Invalid encrypted data: missing ① envelope')
      }
      return Buffer.from(value.slice(4), 'base64').toString('utf8')
    }),
    generateValueHash: vi.fn(hashStub),
  }
}

interface IIdentityRow {
  userId: string
  type: string
  purpose: string
  value: string
  valueHash: string
  maskedValue: string
  verified: boolean
  verifiedAt: Date
  status: boolean
  metadata: Record<string, unknown>
}

/** 登录 finder 读腿的实体形状（BE-06 需要 value + status + verified） */
function identityRowStub(value: string, patch: Partial<IIdentityRow> = {}): IIdentityRow {
  return {
    userId: USER_ID,
    type: 'password',
    purpose: 'login',
    value,
    valueHash: hashStub(value),
    maskedValue: '********',
    verified: true,
    verifiedAt: new Date(),
    status: true,
    metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
    ...patch,
  }
}

const rowKey = (userId: string, type: string, purpose: string) => `${userId}:${type}:${purpose}`

function createService(options: IServiceOptions) {
  const identityCrypto = identityCryptoStub()
  const findUserByUserName = vi.fn(async () => options.user)
  // 改密两腿改为按 userId 定位 —— 与 findUserByUserName 分开计次，
  // 用例可断言「没有按旧 userName 回查」。
  const findUserByUserId = vi.fn(async () => options.user)
  // 假库：(user_id, type, purpose) 唯一 —— upsert 命中即覆盖、未命中建行，读腿等价
  const rows = new Map<string, IIdentityRow>()
  if (options.user !== null && options.identity !== null) {
    rows.set(rowKey(options.user.id, 'password', 'login'), {
      userId: options.user.id,
      type: 'password',
      purpose: 'login',
      value: encryptStub(options.identity),
      valueHash: hashStub(options.identity),
      maskedValue: '********',
      verified: true,
      verifiedAt: new Date(),
      status: true,
      metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
    })
  }
  // 读腿返回**密文**（① 之后库里的真实形态；BE-06 单次查询带 status/verified）
  const findByUserIdTypeAndPurposeWithValue = vi.fn(
    async (userId: string, type: string, purpose: string) => {
      return rows.get(rowKey(userId, type, purpose)) ?? null
    },
  )
  const upsertIdentity = vi.fn(async (payload: IIdentityRow) => {
    const key = rowKey(payload.userId, payload.type, payload.purpose)
    const next = { ...rows.get(key), ...payload }
    rows.set(key, next)
    return next
  })
  const findByUserIdTypeAndPurpose = vi.fn(
    async (userId: string, type: string, purpose: string) =>
      rows.get(rowKey(userId, type, purpose)) ?? null,
  )
  const takeOpaqueServerStateCache = vi.fn(async () => 'server-login-state')
  const getOpaqueServerStateCache = takeOpaqueServerStateCache
  const delOpaqueServerStateCache = vi.fn(async () => undefined)
  const setOpaqueServerStateCache = vi.fn(async () => undefined)

  const configService = {
    get: (key: string) =>
      key === 'jwt.opaque.secret'
        ? serverSetup
        : key === 'app.name'
          ? APP_NAME
          : key === 'NODE_ENV'
            ? (options.nodeEnv ?? 'production')
            : undefined,
  }

  const service = new AuthOpaqueCoreService(
    {
      takeOpaqueServerStateCache,
      getOpaqueServerStateCache,
      setOpaqueServerStateCache,
      delOpaqueServerStateCache,
    } as never,
    configService as never,
    {} as never,
    { findUserByUserName, findUserByUserId } as never,
    { findByUserIdTypeAndPurposeWithValue, findByUserIdTypeAndPurpose, upsertIdentity } as never,
    identityCrypto as never,
    { bumpVersion: async () => 1 } as never,
    {
      assertIdentifierNotLocked: async () => undefined,
      clearIdentifierFailures: async () => undefined,
    },
  )

  return {
    service,
    findUserByUserName,
    findUserByUserId,
    findByUserIdTypeAndPurposeWithValue,
    findByUserIdTypeAndPurpose,
    upsertIdentity,
    setOpaqueServerStateCache,
    takeOpaqueServerStateCache,
    identityCrypto,
    /** 假库直读（断言「建行 / 替换」用；userId 固定 password/login 行） */
    getIdentityRow: (userId = USER_ID) => rows.get(rowKey(userId, 'password', 'login')) ?? null,
  }
}

function startLoginRequest() {
  return opaque.client.startLogin({ password: PASSWORD }).startLoginRequest
}

describe('opaque.core：login identity status/verified 统一判据', () => {
  it.each([
    { label: 'status=false', patch: { status: false, verified: true } },
    { label: 'verified=false', patch: { status: true, verified: false } },
  ])('password identity $label → 仍等量跑完 OPAQUE 计算与写缓存，最后 40103', async ({ patch }) => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })
    ctx.findByUserIdTypeAndPurposeWithValue.mockResolvedValueOnce(
      identityRowStub(encryptStub(registrationRecord), patch),
    )

    const caught = await ctx.service
      .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.setOpaqueServerStateCache).toHaveBeenCalledOnce()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('reason: credential-unusable'))
  })

  it('verifyLoginProof（再认证 / 锁屏兜底）：password identity 禁用 → 40103', async () => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })
    ctx.findByUserIdTypeAndPurpose.mockResolvedValueOnce(
      identityRowStub(encryptStub(registrationRecord), { status: false, verified: true }),
    )

    await expect(
      ctx.service.verifyLoginProof(USER_NAME, 'finish', DEVICE_ID, EM, 'reauth'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
  })

  it('verifyLoginProof：state 消费遇 Redis 故障 → 受控 50002，不伪装成 40103', async () => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })
    ctx.takeOpaqueServerStateCache.mockRejectedValueOnce(new WalnutAdminExceptionCacheError())

    const caught = await ctx.service
      .verifyLoginProof(USER_NAME, 'finish', DEVICE_ID, EM, 'reauth')
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionCacheError)
    expect((caught as WalnutAdminExceptionCacheError).getResponse()).toMatchObject({
      errCode: 50002,
    })
    expect(ctx.findUserByUserName).not.toHaveBeenCalled()
  })
})

describe('opaque.core.startLogin：用户枚举等时化', () => {
  it('存在的用户：返回 loginResponse，identity 按真实 userId 读一次，Redis 写一次', async () => {
    const {
      service,
      findUserByUserName,
      findByUserIdTypeAndPurposeWithValue,
      setOpaqueServerStateCache,
    } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })

    const response = await service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)

    expect(typeof response).toBe('string')
    expect(response.length).toBeGreaterThan(0)
    expect(findUserByUserName).toHaveBeenCalledExactlyOnceWith(USER_NAME, EM)
    expect(findByUserIdTypeAndPurposeWithValue).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'password',
      'login',
      EM,
    )
    expect(setOpaqueServerStateCache).toHaveBeenCalledOnce()
  })

  it('不存在的用户：DB 读次数与 Redis 写次数与存在路径**相同**，随后统一 40103', async () => {
    const {
      service,
      findUserByUserName,
      findByUserIdTypeAndPurposeWithValue,
      setOpaqueServerStateCache,
    } = createService({
      user: null,
      identity: null,
    })

    await expect(
      service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    // 等量 DB 读：user 1 次 + identity 1 次（假读腿查 nil uuid）
    expect(findUserByUserName).toHaveBeenCalledExactlyOnceWith(USER_NAME, EM)
    expect(findByUserIdTypeAndPurposeWithValue).toHaveBeenCalledExactlyOnceWith(
      NIL_USER_ID,
      'password',
      'login',
      EM,
    )

    // 等量 Redis 写：假路径**也**写了一次 SERVER_STATE，且写的是真计算出来的 state
    expect(setOpaqueServerStateCache).toHaveBeenCalledOnce()
    const [writtenUserName, writtenDeviceId, writtenState] = setOpaqueServerStateCache.mock
      .calls[0] as unknown as [string, string, string]
    expect(writtenUserName).toBe(USER_NAME)
    expect(writtenDeviceId).toBe(DEVICE_ID)
    expect(typeof writtenState).toBe('string')
    expect(writtenState.length).toBeGreaterThan(0)
  })

  it('存在用户但无口令凭据：同样跑完假计算 + 一次 Redis 写，再抛 40103（不泄露子状态）', async () => {
    const { service, setOpaqueServerStateCache, findByUserIdTypeAndPurposeWithValue } =
      createService({
        user: { id: USER_ID, userName: USER_NAME },
        identity: null,
      })

    await expect(
      service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(findByUserIdTypeAndPurposeWithValue).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'password',
      'login',
      EM,
    )
    expect(setOpaqueServerStateCache).toHaveBeenCalledOnce()
  })

  it('三种入口的 Redis 写次数恒为 1（结构等价的直接断言）', async () => {
    const scenarios = [
      { user: { id: USER_ID, userName: USER_NAME }, identity: registrationRecord, throws: false },
      { user: null, identity: null, throws: true },
      { user: { id: USER_ID, userName: USER_NAME }, identity: null, throws: true },
    ] as const

    for (const scenario of scenarios) {
      const { service, setOpaqueServerStateCache } = createService({
        user: scenario.user,
        identity: scenario.identity,
      })

      if (scenario.throws) {
        await expect(
          service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
        ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
      } else {
        await expect(
          service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
        ).resolves.toEqual(expect.any(String))
      }

      expect(setOpaqueServerStateCache).toHaveBeenCalledTimes(1)
    }
  })

  it('startLoginRequest 是垃圾（客户端没按协议发）：仍然只抛 40103，不会把库错误冒出去', async () => {
    const { service, setOpaqueServerStateCache } = createService({ user: null, identity: null })

    await expect(
      service.startLogin(USER_NAME, 'not-a-valid-start-login-request', DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    // 计算阶段就炸了 ⇒ 没有写缓存（与「存在用户 + 坏请求」的失败形态一致）
    expect(setOpaqueServerStateCache).not.toHaveBeenCalled()
  })
})

/**
 * ①：password 身份的落库形态与读回路径。
 * 判据：
 * 1) 写：value 是 `encryptValue(record)`、valueHash 是 `generateValueHash(record)` ——
 * **不再**是裸 record；
 * 2) 读：`startLogin` 先 decrypt 再交给 opaque（stub 能算通 OPAQUE ⇒ 喂进去的是原文，
 * 否则 server.startLogin 会因 registration record 非法而抛 40103）；
 * 3) 旧明文行（① 之前本地库的残留）：解密失败收敛为 40103，不把 crypto 错误冒出去。
 */
describe('opaque.core：password 身份加密落库与读回（①）', () => {
  it('finishRegister：value/valueHash 分别过 encryptValue / generateValueHash，maskedValue 仍是 ********', async () => {
    const { service, upsertIdentity, identityCrypto } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: null,
    })

    await expect(service.finishRegister(USER_ID, registrationRecord, EM)).resolves.toBe(true)

    expect(identityCrypto.encryptValue).toHaveBeenCalledExactlyOnceWith(registrationRecord)
    expect(identityCrypto.generateValueHash).toHaveBeenCalledExactlyOnceWith(registrationRecord)
    expect(upsertIdentity).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        userId: USER_ID,
        type: 'password',
        purpose: 'login',
        value: `enc:${Buffer.from(registrationRecord, 'utf8').toString('base64')}`,
        valueHash: `hash:${registrationRecord}`,
        maskedValue: '********',
        verified: true,
      }),
      EM,
    )

    // 负对照锚点：落库的 value **不等于**明文 record（① 之前的形态）
    const payload = (upsertIdentity.mock.calls[0] as unknown as [{ value: string }])[0]
    expect(payload.value).not.toBe(registrationRecord)
  })

  it('finishChangePassword：已有口令用户 ⇒ upsert 替换原行（不新增第二行），加密 + 盐化哈希同 finishRegister', async () => {
    const oldRecord = createRegistrationRecord('spec-old-password')
    const newRecord = createRegistrationRecord('spec-new-password')
    const { service, upsertIdentity, identityCrypto, getIdentityRow } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: oldRecord,
    })

    await expect(service.finishChangePassword(USER_ID, newRecord, EM)).resolves.toBe(true)

    expect(identityCrypto.encryptValue).toHaveBeenCalledExactlyOnceWith(newRecord)
    expect(identityCrypto.generateValueHash).toHaveBeenCalledExactlyOnceWith(newRecord)
    expect(upsertIdentity).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        userId: USER_ID,
        type: 'password',
        purpose: 'login',
        value: encryptStub(newRecord),
        valueHash: hashStub(newRecord),
        maskedValue: '********',
        verified: true,
        metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
      }),
      EM,
    )

    // 假库判据：仍是同一行（替换，不是又建一行），且值换成新 record 的密文/哈希
    const row = getIdentityRow()
    expect(row).not.toBeNull()
    expect(row!.value).toBe(encryptStub(newRecord))
    expect(row!.valueHash).toBe(hashStub(newRecord))
    expect(row!.value).not.toBe(encryptStub(oldRecord))
    expect(identityCrypto.decryptValue(row!.value)).toBe(newRecord)
  })

  it('finishChangePassword：无口令用户（管理端设初始口令）⇒ upsert 建 identity 行并返回 true（修复静默 no-op）', async () => {
    const record = createRegistrationRecord('spec-initial-password')
    const { service, upsertIdentity, identityCrypto, getIdentityRow } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: null,
    })

    // 该用户没有 password identity 行（旧实现 update 未命中仍返回 true = 静默 no-op）
    expect(getIdentityRow()).toBeNull()

    await expect(service.finishChangePassword(USER_ID, record, EM)).resolves.toBe(true)

    expect(upsertIdentity).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        userId: USER_ID,
        type: 'password',
        purpose: 'login',
        value: encryptStub(record),
        valueHash: hashStub(record),
        maskedValue: '********',
        verified: true,
        metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
      }),
      EM,
    )

    const row = getIdentityRow()
    expect(row).not.toBeNull()
    expect(row!.value).toBe(encryptStub(record))
    expect(row!.valueHash).toBe(hashStub(record))
    expect(identityCrypto.decryptValue(row!.value)).toBe(record)
    expect(row!.verified).toBe(true)
    expect(row!.verifiedAt).toBeInstanceOf(Date)
  })

  it('startLogin 读回密文并解密：OPAQUE 握手能跑通（喂进 opaque 的必须是原文）', async () => {
    const { service, identityCrypto } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })

    await expect(
      service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
    ).resolves.toEqual(expect.any(String))
    expect(identityCrypto.decryptValue).toHaveBeenCalledOnce()
  })

  it('旧明文行（无存量迁移的本地库）：解密失败 ⇒ 统一 40103，不泄露 crypto 错误', async () => {
    const { service, findByUserIdTypeAndPurposeWithValue, setOpaqueServerStateCache } =
      createService({
        user: { id: USER_ID, userName: USER_NAME },
        identity: registrationRecord,
      })
    // 把读腿换回 ① 之前的明文形态
    findByUserIdTypeAndPurposeWithValue.mockResolvedValueOnce(identityRowStub(registrationRecord))

    await expect(
      service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    // 方案 a：解密失败也走完 fake 等量计算 + 一次 SERVER_STATE 写（结构等价）
    expect(setOpaqueServerStateCache).toHaveBeenCalledOnce()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('reason: credential-format-stale'))
  })
})

/**
 * 口令写腿按 **userId** 定位。
 * 攻击面：AT 里的 `userName` 是登录时快照。管理员把账号 A 改名后，旧名可以被
 * 新账号 B 复用；A 的旧 AT 仍带旧名 —— 任何「按 userName 回查」的写腿都会落到 B
 * 上（用 A 的 AT 改 B 的口令，或把 A 的新口令写进 B 的 identity）。
 */
describe('opaque.core.changePassword：按 userId 定位（改名 / 旧名复用）', () => {
  const RENAMED = 'alice-renamed'
  const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999'

  it('startChangePassword：AT 旧名被他人复用也不影响 —— 按 userId 取当前 userName 作为 OPAQUE identifier', async () => {
    const { service, findUserByUserId, findUserByUserName } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: null,
    })

    // 服务端真实状态：USER_ID 已改名；旧名此时属于另一个账号
    findUserByUserId.mockResolvedValueOnce({ id: USER_ID, userName: RENAMED })
    findUserByUserName.mockResolvedValueOnce({ id: OTHER_USER_ID, userName: USER_NAME })

    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: 'spec-renamed-password',
    })

    const registrationResponse = await service.startChangePassword(USER_ID, registrationRequest)

    expect(typeof registrationResponse).toBe('string')
    expect(findUserByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID)
    expect(findUserByUserName).not.toHaveBeenCalled()

    // 强判据：服务端用**当前** userName（RENAMED）作为 userIdentifier —— 用旧名
    // 完成 registration 会逐字不一致而失败。
    expect(() =>
      opaque.client.finishRegistration({
        clientRegistrationState,
        registrationResponse,
        password: 'spec-renamed-password',
        identifiers: { client: RENAMED, server: APP_NAME },
      }),
    ).not.toThrow()
  })

  it('finishChangePassword：按 userId 写 identity（旧名属于他人也不串号）', async () => {
    const record = createRegistrationRecord('spec-renamed-finish')
    const { service, findUserByUserId, findUserByUserName, upsertIdentity } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: null,
    })

    findUserByUserId.mockResolvedValueOnce({ id: USER_ID, userName: RENAMED })
    findUserByUserName.mockResolvedValueOnce({ id: OTHER_USER_ID, userName: USER_NAME })

    await expect(service.finishChangePassword(USER_ID, record, EM)).resolves.toBe(true)

    expect(findUserByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(findUserByUserName).not.toHaveBeenCalled()
    expect(upsertIdentity).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: USER_ID, type: 'password', purpose: 'login' }),
      EM,
    )
  })
})

/**
 * 方案 a：凭证静默变砖的**可诊断化**。
 * 三条硬约束：
 * 1) 日志分类可执行（reason 分类 + userName 摘要 + 修复命令占位符）；
 * 2) `meta.hint` 只在 development / stage 出现，production 响应零变化；
 * 3) 等时性不退化 —— 解密失败路径同样跑完 OPAQUE 计算并写一次 SERVER_STATE。
 */
describe('opaque.core.startLogin：凭证陈旧的可诊断化（方案 a）', () => {
  /** 断言异常响应壳里的 meta（Nest HttpException 的 getResponse） */
  function metaOf(error: unknown): Record<string, string> | undefined {
    return (error as { getResponse: () => { meta?: Record<string, string> } }).getResponse().meta
  }

  /** 造一个「value 是旧明文（非 enc: 信封）」的服务：读腿 mock 成 registrationRecord 原文 */
  function createStaleFormatService(nodeEnv: string) {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
      nodeEnv,
    })
    ctx.findByUserIdTypeAndPurposeWithValue.mockResolvedValueOnce(
      identityRowStub(registrationRecord),
    )
    return ctx
  }

  it('解密失败（格式陈旧）：fake 计算 + 一次 SERVER_STATE 写，warn 带 reason/修复命令，dev 附 hint', async () => {
    const ctx = createStaleFormatService('development')

    const caught = await ctx.service
      .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.setOpaqueServerStateCache).toHaveBeenCalledOnce()
    const meta = metaOf(caught)!
    expect(meta.reason).toBe('credential-format-stale')
    expect(meta.hint).toContain(`pnpm walnut db:seed:pg --admin ${USER_NAME}`)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('reason: credential-format-stale'))
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`userName: ${digestLogIdentifier(USER_NAME)}`),
    )

    const logs = warnSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).not.toContain(`userName: ${USER_NAME}`)
    expect(logs).not.toContain(`--admin ${USER_NAME}`)
  })

  it('解密失败：production 响应没有 meta（生产零变化），日志仍然给出修复命令', async () => {
    const ctx = createStaleFormatService('production')

    const caught = await ctx.service
      .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(metaOf(caught)).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('credential-format-stale'))
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('db:seed:pg --admin <userName>'))

    const logs = warnSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).not.toContain(USER_NAME)
  })

  it('记录不存在（用户存在但没有 password 身份行）：fake 计算 + 一次写，reason=credential-missing', async () => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: null,
      nodeEnv: 'development',
    })

    const caught = await ctx.service
      .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.setOpaqueServerStateCache).toHaveBeenCalledOnce()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('reason: credential-missing'))
    expect(metaOf(caught)).toMatchObject({ reason: 'credential-missing' })
  })

  it('用户不存在：不附 hint（开发环境也不把枚举面变成可行动信息）', async () => {
    const ctx = createService({ user: null, identity: null, nodeEnv: 'development' })

    const caught = await ctx.service
      .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.setOpaqueServerStateCache).toHaveBeenCalledOnce()
    expect(metaOf(caught)).toBeUndefined()
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('value 能解开但 OPAQUE 不认记录（握手抛错）：reason=credential-opaque-incompatible，dev 附 hint', async () => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      // 能过 decrypt stub，但不是合法的 OPAQUE registration record ⇒ server.startLogin 抛
      identity: 'not-a-valid-opaque-record',
      nodeEnv: 'development',
    })

    const caught = await ctx.service
      .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('reason: credential-opaque-incompatible'),
    )
    expect(metaOf(caught)).toMatchObject({ reason: 'credential-opaque-incompatible' })
  })

  // 「OPAQUE 握手返回 undefined」这一支在真实库里类型上不可达，必须 mock 整个包才能
  // 触发 —— 单独一份文件的 `vi.mock` 不会污染本文件其余的真实密码学用例。
  // 见 __tests__/opaque.core.service.handshake-undefined.spec.ts。

  it('格式陈旧 / 记录缺失与成功路径的 SERVER_STATE 写次数一致（各 1 次，结构断言）', async () => {
    const scenarios = [
      // 格式陈旧：读腿返回旧明文 ⇒ decrypt 抛，但仍走 fake 等量计算 + 写缓存
      { identity: registrationRecord, plaintext: true, throws: true },
      // 记录缺失：fake 等量计算 + 写缓存
      { identity: null, plaintext: false, throws: true },
      // 正常凭证：对照组
      { identity: registrationRecord, plaintext: false, throws: false },
    ]

    for (const scenario of scenarios) {
      const ctx = createService({
        user: { id: USER_ID, userName: USER_NAME },
        identity: scenario.identity,
        nodeEnv: 'development',
      })
      if (scenario.plaintext)
        ctx.findByUserIdTypeAndPurposeWithValue.mockResolvedValueOnce(
          identityRowStub(registrationRecord),
        )

      if (scenario.throws) {
        await expect(
          ctx.service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
        ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
      } else {
        await expect(
          ctx.service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
        ).resolves.toEqual(expect.any(String))
      }

      expect(ctx.setOpaqueServerStateCache).toHaveBeenCalledTimes(1)
    }
  })
})

/**
 * `startRegister` 的失败日志同样只允许 userName 摘要 —— 注册请求畸形时
 * 旧实现把登录标识原文写进 error 日志。
 */
describe('opaque.core.startRegister：日志脱敏', () => {
  it('注册请求畸形（40103）：error 日志只含 userName 摘要', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error')
    const { service } = createService({ user: null, identity: null })

    await expect(service.startRegister(USER_NAME, 'not-a-valid-request')).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidCredential,
    )

    const logs = errorSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).toContain(digestLogIdentifier(USER_NAME))
    expect(logs).not.toContain(USER_NAME)
  })
})

/**
 * 统一口令格式：仅 `opaque-v1` 可按 OPAQUE 读取；
 * 缺失 format / 未知格式一律不可用（需 OTP 重置）。
 */
describe('opaque.core：口令身份 format 门禁', () => {
  it.each([
    ['缺失 format', {}],
    ['空 format 字符串', { format: '' }],
    ['未知显式 format', { format: 'future-format-v9' }],
  ])(
    'startLogin：%s → 不调用 decrypt、等时 fake 计算 + 写一次缓存、40103',
    async (_label, metadata) => {
      const ctx = createService({
        user: { id: USER_ID, userName: USER_NAME },
        identity: registrationRecord,
        nodeEnv: 'development',
      })
      ctx.findByUserIdTypeAndPurposeWithValue.mockResolvedValueOnce(
        identityRowStub(encryptStub(registrationRecord), { metadata }),
      )

      const caught = await ctx.service
        .startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM)
        .catch((e: unknown) => e)

      expect(caught).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
      expect(ctx.identityCrypto.decryptValue).not.toHaveBeenCalled()
      expect(ctx.setOpaqueServerStateCache).toHaveBeenCalledOnce()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('reason: credential-format-unsupported'),
      )
    },
  )

  it('startLogin：opaque-v1 可读并返回 loginResponse', async () => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })
    ctx.findByUserIdTypeAndPurposeWithValue.mockResolvedValueOnce(
      identityRowStub(encryptStub(registrationRecord), {
        metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
      }),
    )

    await expect(
      ctx.service.startLogin(USER_NAME, startLoginRequest(), DEVICE_ID, EM),
    ).resolves.toEqual(expect.any(String))
    expect(ctx.identityCrypto.decryptValue).toHaveBeenCalledOnce()
  })

  it.each([
    ['缺失 format', {}],
    ['未知显式 format', { format: 'future-format-v9' }],
  ])('verifyLoginProof（再认证 / 锁屏兜底）：%s → 40103', async (_label, metadata) => {
    const ctx = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: registrationRecord,
    })
    ctx.findByUserIdTypeAndPurpose.mockResolvedValueOnce(
      identityRowStub(encryptStub(registrationRecord), { metadata }),
    )

    await expect(
      ctx.service.verifyLoginProof(USER_NAME, 'finish', DEVICE_ID, EM, 'reauth'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
  })

  it('writeOpaquePasswordIdentity：所有写腿落 metadata.format=opaque-v1', async () => {
    const { service, upsertIdentity } = createService({
      user: { id: USER_ID, userName: USER_NAME },
      identity: null,
    })

    await service.writeOpaquePasswordIdentity(USER_ID, registrationRecord, EM)

    expect(upsertIdentity).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
        verified: true,
        status: true,
      }),
      EM,
    )
  })
})
