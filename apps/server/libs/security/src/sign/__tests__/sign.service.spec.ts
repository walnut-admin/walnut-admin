import type { ISignInitialChallengeRecord } from '../sign-pop'
import { Buffer } from 'node:buffer'
import { constants, generateKeyPairSync, privateDecrypt, publicEncrypt } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SIGN_INITIAL_CHALLENGE_TTL_SECONDS, signInitialKeyFingerprint } from '../sign-pop'
import { SecuritySignService, SIGN_RESET_FRESH_LOGIN_WINDOW_MS } from '../sign.service'

/**
 * R2-B PoP 服务层单测（纯内存缓存，不依赖 Redis / PG）：新公钥 PoP + force 换钥旧公钥 proof：
 * - 首次登记必须 PoP（缺 challenge → 40099，不写缓存）；
 * - challenge 绑定 deviceId / 新公钥指纹 / force，一次性消费（fake 里原子 take）；
 * - force 覆盖旧公钥不同：必须同时证明新/旧私钥（缺或错旧 proof → 40099，缓存原样；成功清旧 aesKey/ticket）；
 * - 旧公钥在 challenge 后被并发替换 → 后到者 40099（需要新 challenge）；旧公钥损坏 → 仅新钥 PoP；
 * - 同钥 force 幂等；!force 已登记回吐缓存；非法 deviceId → 40605；非法公钥 → 40099。
 * - R2-B reset：必须是已认证 actor + 高敏验证（授权 / 重新登录证明 / 内联 MFA）；无证明 → 40119；
 *   成功清 RSA + aesKey + ticket、审计、撤销授权、限流。
 */

const DEVICE = `d1_${'a'.repeat(32)}`
const OTHER_DEVICE = `d1_${'b'.repeat(32)}`

interface ClientKey {
  publicKeyPem: string
  privateKeyPem: string
}

function makeKey(): ClientKey {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  // 服务端 `parseSignInitialRsaPubKey` 会 trim 掉 PEM 尾换行后落缓存；测试 key 同口径。
  return { publicKeyPem: publicKey.trim(), privateKeyPem: privateKey.trim() }
}

function decryptChallenge(privateKeyPem: string, challengeBase64: string): string {
  return privateDecrypt(
    {
      key: privateKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(challengeBase64, 'base64'),
  ).toString('utf8')
}

class InMemoryRsaCache {
  keys = new Map<string, string>()

  async findRsaPubKeyCache(deviceId: string) {
    return this.keys.get(deviceId) ?? null
  }

  async getRsaPubKeyCache(deviceId: string) {
    const cached = this.keys.get(deviceId)
    if (cached === undefined) throw new Error('40012 RSA pub key not found')
    return cached
  }

  async setRsaPubKeyCache(deviceId: string, payload: string) {
    this.keys.set(deviceId, payload)
  }

  async delRsaPubKeyCache(deviceId: string) {
    const existed = this.keys.has(deviceId)
    this.keys.delete(deviceId)
    return existed
  }
}

class InMemorySignCache {
  challenges = new Map<string, ISignInitialChallengeRecord>()
  aesKeys = new Map<string, string>()
  tickets = new Map<string, string>()
  issuedTtls: number[] = []
  resetAttempts = new Map<string, number>()
  preAuthKeys = new Map<string, unknown>()

  async setSignInitialChallenge(
    challengeId: string,
    payload: ISignInitialChallengeRecord,
    ttlSeconds: number,
  ) {
    this.issuedTtls.push(ttlSeconds)
    this.challenges.set(challengeId, payload)
  }

  async takeSignInitialChallenge(challengeId: string) {
    const record = this.challenges.get(challengeId) ?? null
    this.challenges.delete(challengeId)
    return record
  }

  async getAesKeyCache(deviceId: string) {
    return this.aesKeys.get(deviceId) ?? null
  }

  async setAesKeyCache(deviceId: string, payload: string) {
    this.aesKeys.set(deviceId, payload)
  }

  async resetSignHandshakeState(deviceId: string) {
    this.aesKeys.delete(deviceId)
    this.tickets.delete(deviceId)
  }

  async setPreAuthKeyCache(deviceId: string, payload: unknown) {
    this.preAuthKeys.set(deviceId, payload)
  }

  async getPreAuthKeyCache(deviceId: string) {
    return this.preAuthKeys.get(deviceId) ?? null
  }

  async delPreAuthKeyCache(deviceId: string) {
    this.preAuthKeys.delete(deviceId)
  }

  async increaseSignResetAttempts(userId: string, deviceId: string) {
    const key = `${userId}:${deviceId}`
    const next = (this.resetAttempts.get(key) ?? 0) + 1
    this.resetAttempts.set(key, next)
    return next
  }
}

interface SensitiveHarness {
  grants: Set<string>
  availableMethods: string[]
  verifyResult: boolean
  verifyCalls: Array<{ userId: string; method: string; credential: string }>
  grantCalls: Array<{ userId: string; deviceId: string; level: string; operationType: string }>
  revokeCalls: Array<{ userId: string; deviceId: string; level: string }>
  futurePermission: boolean
}

function createHarness() {
  const rsa = new InMemoryRsaCache()
  const sign = new InMemorySignCache()
  const lockCalls: string[] = []
  const lock = {
    async runWithLock<T>(lockKey: string, _releaseTimeMs: number, fn: () => Promise<T>) {
      lockCalls.push(lockKey)
      return fn()
    },
  }
  const sensitive: SensitiveHarness = {
    grants: new Set<string>(),
    availableMethods: ['mfa'],
    verifyResult: true,
    verifyCalls: [],
    grantCalls: [],
    revokeCalls: [],
    futurePermission: false,
  }
  const sensitiveService = {
    async hasPermissionForOperation(userId: string, deviceId: string, level: string) {
      return sensitive.grants.has(`${userId}:${deviceId}:${level}`)
    },
    async getUserAvailableMethods() {
      return sensitive.availableMethods
    },
    async performVerification(userId: string, method: string, credential: string) {
      sensitive.verifyCalls.push({ userId, method, credential })
      return sensitive.verifyResult
    },
    async grantPermission(
      userId: string,
      deviceId: string,
      level: string,
      operationType: string,
      _method: string,
    ) {
      sensitive.grantCalls.push({ userId, deviceId, level, operationType })
      sensitive.grants.add(`${userId}:${deviceId}:${level}`)
    },
    async revokePermission(userId: string, deviceId: string, level: string) {
      sensitive.revokeCalls.push({ userId, deviceId, level })
      sensitive.grants.delete(`${userId}:${deviceId}:${level}`)
    },
    async checkVerificationStatus() {
      return {
        needsVerification: true,
        availableMethods: sensitive.availableMethods,
        preferredMethod: sensitive.availableMethods[0],
      }
    },
  }
  const sessions = new Map<string, { createdAt?: number }>()
  const authSessionService = {
    async getAuthSessionRecord(userId: string, deviceId: string, sessionId: string) {
      return sessions.get(`${userId}:${deviceId}:${sessionId}`) ?? null
    },
  }
  const auditEvents: Array<Record<string, unknown>> = []
  const authAuditService = {
    emit(event: Record<string, unknown>) {
      auditEvents.push(event)
    },
  }
  const service = new SecuritySignService(
    sign as never,
    rsa as never,
    lock,
    sensitiveService as never,
    authSessionService as never,
    authAuditService as never,
  )
  return {
    rsa,
    sign,
    service,
    sensitive,
    sessions,
    auditEvents,
    lockCalls,
  }
}

async function expectCode(promise: Promise<unknown>, expected: number): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error, `expected exception with code ${expected}`).not.toBeNull()
  const response = (error as { getResponse?: () => unknown }).getResponse?.()
  expect((response as { errCode?: number } | undefined)?.errCode).toBe(expected)
}

async function proveAndInitial(
  service: SecuritySignService,
  deviceId: string,
  key: ClientKey,
  options: { force?: boolean; previousKey?: ClientKey } = {},
) {
  const force = options.force === true
  const challenge = await service.challenge(deviceId, { rsaPubKey: key.publicKeyPem, force })
  const nonce = decryptChallenge(key.privateKeyPem, challenge.challenge)
  const previousNonce =
    challenge.previousChallenge === undefined
      ? undefined
      : decryptChallenge((options.previousKey ?? key).privateKeyPem, challenge.previousChallenge)

  return {
    challenge,
    nonce,
    initial: await service.initial(deviceId, {
      rsaPubKey: key.publicKeyPem,
      force,
      challengeId: challenge.challengeId,
      nonce,
      ...(previousNonce === undefined ? {} : { previousNonce }),
    }),
  }
}

describe('r2 sign/initial PoP（OAEP challenge，方案 A：新公钥持有证明）', () => {
  it('首次登记缺 challenge → 40099，缓存不写入', async () => {
    const { rsa, service } = createHarness()
    const key = makeKey()

    await expectCode(service.initial(DEVICE, { rsaPubKey: key.publicKeyPem, force: false }), 40099)
    expect(rsa.keys.has(DEVICE)).toBe(false)
  })

  it('首次登记 PoP 通过 → 写入公钥；challenge 一次性（清缓存后重放 → 40099），TTL 生效', async () => {
    const { rsa, sign, service } = createHarness()
    const key = makeKey()

    const challenge = await service.challenge(DEVICE, { rsaPubKey: key.publicKeyPem, force: false })
    expect(sign.issuedTtls).toEqual([SIGN_INITIAL_CHALLENGE_TTL_SECONDS])
    expect(challenge.challengeId).toMatch(/^[\w-]{16,64}$/)
    expect(challenge.challenge).toMatch(/^[A-Z0-9+/]+=*$/i)
    expect(challenge.expiresAt).toBeGreaterThan(Date.now())

    const nonce = decryptChallenge(key.privateKeyPem, challenge.challenge)
    expect(nonce).toMatch(/^[\w-]{43}$/)

    await expect(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: false,
        challengeId: challenge.challengeId,
        nonce,
      }),
    ).resolves.toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(key.publicKeyPem)

    // 同一 challenge 再放行一次：!force 已登记走「回吐缓存」读路径（不写、不验挑战），
    // 不是安全边界；真正的写路径必须验到已消费 → 把缓存清掉后重放同一 challenge 必失败。
    await expect(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: false,
        challengeId: challenge.challengeId,
        nonce,
      }),
    ).resolves.toBe(key.publicKeyPem)
    expect(sign.challenges.has(challenge.challengeId)).toBe(false)

    rsa.keys.delete(DEVICE)
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: false,
        challengeId: challenge.challengeId,
        nonce,
      }),
      40099,
    )
    expect(rsa.keys.has(DEVICE)).toBe(false)
  })

  it('challenge 绑定 deviceId / 新公钥指纹 / force', async () => {
    const { rsa, service } = createHarness()
    const keyA = makeKey()
    const keyB = makeKey()
    const challenge = await service.challenge(DEVICE, {
      rsaPubKey: keyA.publicKeyPem,
      force: false,
    })
    const nonce = decryptChallenge(keyA.privateKeyPem, challenge.challenge)

    // 绑到另一台设备
    await expectCode(
      service.initial(OTHER_DEVICE, {
        rsaPubKey: keyA.publicKeyPem,
        force: false,
        challengeId: challenge.challengeId,
        nonce,
      }),
      40099,
    )
    expect(rsa.keys.size).toBe(0)

    // 换公钥：用 A 的挑战 + A 的 nonce 提交 B 的公钥
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: keyB.publicKeyPem,
        force: false,
        challengeId: challenge.challengeId,
        nonce,
      }),
      40099,
    )
    expect(rsa.keys.size).toBe(0)

    // force 标记不匹配：challenge force=false，initial 发 force=true
    const challenge2 = await service.challenge(DEVICE, {
      rsaPubKey: keyA.publicKeyPem,
      force: false,
    })
    const nonce2 = decryptChallenge(keyA.privateKeyPem, challenge2.challenge)
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: keyA.publicKeyPem,
        force: true,
        challengeId: challenge2.challengeId,
        nonce: nonce2,
      }),
      40099,
    )
    expect(rsa.keys.size).toBe(0)
  })

  it('nonce 错 / 缺失 → 40099，且该 challenge 已被消费（不可再试）', async () => {
    const { rsa, sign, service } = createHarness()
    const key = makeKey()
    const challenge = await service.challenge(DEVICE, { rsaPubKey: key.publicKeyPem, force: false })

    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: false,
        challengeId: challenge.challengeId,
        nonce: 'wrong-nonce',
      }),
      40099,
    )
    expect(rsa.keys.size).toBe(0)
    expect(sign.challenges.size).toBe(0)

    // 缺 nonce 同样拒绝（且不会去消费挑战）
    const challenge2 = await service.challenge(DEVICE, {
      rsaPubKey: key.publicKeyPem,
      force: false,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: false,
        challengeId: challenge2.challengeId,
      }),
      40099,
    )
    expect(sign.challenges.size).toBe(1)
  })

  it('r2-B：force 覆盖（已登记公钥不同）必须新+旧双 proof；只证明新钥的调用方覆盖不了；合法双 proof 覆盖后旧握手态清空', async () => {
    const { rsa, sign, service } = createHarness()
    const oldKey = makeKey()
    const newKey = makeKey()
    const attackerKey = makeKey()

    await proveAndInitial(service, DEVICE, oldKey)
    sign.aesKeys.set(DEVICE, 'old-aes-key')
    sign.tickets.set(DEVICE, 'old-sign-ticket')

    // 攻击者持签名 cookie + 自己的 keypair，但没有**旧**私钥：能解新公钥密文，却解不开旧公钥密文。
    const attackChallenge = await service.challenge(DEVICE, {
      rsaPubKey: attackerKey.publicKeyPem,
      force: true,
    })
    expect(typeof attackChallenge.previousChallenge).toBe('string')
    // 旧公钥密文只有旧私钥能解（攻击者私钥解不开）
    expect(() =>
      decryptChallenge(attackerKey.privateKeyPem, attackChallenge.previousChallenge!),
    ).toThrow()

    // 只证明新私钥（nonce 正确、但不带 previousNonce）→ 40099，旧公钥 / 旧 aesKey / ticket 原封不动。
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: attackerKey.publicKeyPem,
        force: true,
        challengeId: attackChallenge.challengeId,
        nonce: decryptChallenge(attackerKey.privateKeyPem, attackChallenge.challenge),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(oldKey.publicKeyPem)
    expect(sign.aesKeys.get(DEVICE)).toBe('old-aes-key')
    expect(sign.tickets.get(DEVICE)).toBe('old-sign-ticket')

    // 旧 proof 错（新 challenge，因为上一个已 GETDEL 消费）→ 40099，缓存不动
    const attackChallenge2 = await service.challenge(DEVICE, {
      rsaPubKey: attackerKey.publicKeyPem,
      force: true,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: attackerKey.publicKeyPem,
        force: true,
        challengeId: attackChallenge2.challengeId,
        nonce: decryptChallenge(attackerKey.privateKeyPem, attackChallenge2.challenge),
        previousNonce: 'x'.repeat(43),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(oldKey.publicKeyPem)
    expect(sign.aesKeys.get(DEVICE)).toBe('old-aes-key')
    expect(sign.tickets.get(DEVICE)).toBe('old-sign-ticket')

    // 直接不带 challenge 的 force 覆盖 → 40099
    await expectCode(
      service.initial(DEVICE, { rsaPubKey: attackerKey.publicKeyPem, force: true }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(oldKey.publicKeyPem)

    // 真正持有旧私钥 + 新私钥的调用方：双 proof 覆盖成功。
    const rotated = await proveAndInitial(service, DEVICE, newKey, {
      force: true,
      previousKey: oldKey,
    })
    expect(rotated.initial).toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(newKey.publicKeyPem)
    expect(sign.aesKeys.has(DEVICE)).toBe(false)
    expect(sign.tickets.has(DEVICE)).toBe(false)

    const aesKey = await service.getAesKey(DEVICE)
    expect(aesKey.aesKey).not.toBe('old-aes-key')
    expect(aesKey.aesKey).toMatch(/^[\w-]{43}$/)

    // 换钥后：旧私钥已不是现役旧钥 —— 再换钥必须证明的是**当前**公钥（newKey），旧私钥的 proof 不算数。
    const stolenChallenge = await service.challenge(DEVICE, {
      rsaPubKey: attackerKey.publicKeyPem,
      force: true,
    })
    expect(() =>
      decryptChallenge(oldKey.privateKeyPem, stolenChallenge.previousChallenge!),
    ).toThrow()
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: attackerKey.publicKeyPem,
        force: true,
        challengeId: stolenChallenge.challengeId,
        nonce: decryptChallenge(attackerKey.privateKeyPem, stolenChallenge.challenge),
        previousNonce: 'x'.repeat(43),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(newKey.publicKeyPem)
  })

  it('force 用别人的 challenge（公钥/指纹不匹配）→ 40099；旧公钥保持', async () => {
    const { rsa, service } = createHarness()
    const oldKey = makeKey()
    const newKey = makeKey()
    await proveAndInitial(service, DEVICE, oldKey)

    // 用旧公钥申请的挑战 + 旧私钥解出的 nonce，提交新公钥 → 挑战指纹不匹配
    const challenge = await service.challenge(DEVICE, {
      rsaPubKey: oldKey.publicKeyPem,
      force: true,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: newKey.publicKeyPem,
        force: true,
        challengeId: challenge.challengeId,
        nonce: decryptChallenge(oldKey.privateKeyPem, challenge.challenge),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(oldKey.publicKeyPem)

    // 用新公钥申请的挑战 + 旧私钥一方回传的 nonce（解不开新公钥密文，只能瞎填）→ nonce 不匹配
    const challenge2 = await service.challenge(DEVICE, {
      rsaPubKey: newKey.publicKeyPem,
      force: true,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: newKey.publicKeyPem,
        force: true,
        challengeId: challenge2.challengeId,
        nonce: 'x'.repeat(43),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(oldKey.publicKeyPem)
  })

  it('force + 同一把公钥：幂等 no-op（旧调用不带挑战也返回 true）；带挑战时仍验 PoP', async () => {
    const { rsa, service } = createHarness()
    const key = makeKey()
    await proveAndInitial(service, DEVICE, key)

    await expect(
      service.initial(DEVICE, { rsaPubKey: key.publicKeyPem, force: true }),
    ).resolves.toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(key.publicKeyPem)

    await expect(proveAndInitial(service, DEVICE, key, { force: true })).resolves.toMatchObject({
      initial: true,
    })

    // 带挑战但 nonce 错 → 40099（不能拿假证明走『同钥 force』）
    const challenge = await service.challenge(DEVICE, {
      rsaPubKey: key.publicKeyPem,
      force: true,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: true,
        challengeId: challenge.challengeId,
        nonce: 'wrong',
      }),
      40099,
    )
  })

  it('!force 且已登记：原样回吐缓存公钥（即使提交了不同公钥），不写缓存', async () => {
    const { rsa, service } = createHarness()
    const key = makeKey()
    const other = makeKey()
    await proveAndInitial(service, DEVICE, key)

    await expect(
      service.initial(DEVICE, { rsaPubKey: other.publicKeyPem, force: false }),
    ).resolves.toBe(key.publicKeyPem)
    expect(rsa.keys.get(DEVICE)).toBe(key.publicKeyPem)
  })

  it('force=true 首次登记（无缓存）：只需新公钥 PoP；写入成功', async () => {
    const { rsa, service } = createHarness()
    const key = makeKey()
    const result = await proveAndInitial(service, DEVICE, key, { force: true })
    expect(result.initial).toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(key.publicKeyPem)
  })

  it('非法公钥 / 私钥 PEM / 非 RSA → 40099；非法 deviceId → 40605', async () => {
    const { service } = createHarness()
    const key = makeKey()

    // e=3 的 2048 位 RSA 公钥：模数合规但公钥指数不是 65537 → 拒绝
    const weakExponent = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicExponent: 3,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    }).publicKey.trim()

    for (const bad of [
      'not-a-key',
      '',
      '-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----',
      weakExponent,
    ]) {
      await expectCode(service.challenge(DEVICE, { rsaPubKey: bad, force: false }), 40099)
      await expectCode(service.initial(DEVICE, { rsaPubKey: bad, force: false }), 40099)
    }

    await expectCode(
      service.challenge('not-a-device', { rsaPubKey: key.publicKeyPem, force: false }),
      40605,
    )
    await expectCode(service.initial('', { rsaPubKey: key.publicKeyPem, force: false }), 40605)
  })

  it('公钥指纹按 SPKI DER 归一：PEM 文本差异（尾换行）不算换钥', async () => {
    const key = makeKey()
    expect(signInitialKeyFingerprint(key.publicKeyPem)).toBe(
      signInitialKeyFingerprint(`${key.publicKeyPem}\n`),
    )
    expect(signInitialKeyFingerprint(key.publicKeyPem)).not.toBe(
      signInitialKeyFingerprint(makeKey().publicKeyPem),
    )
  })

  it('publicEncrypt 自检：服务端 challenge 口径 = RSA-OAEP-SHA256（Node privateDecrypt 可解）', () => {
    const key = makeKey()
    const cipher = publicEncrypt(
      { key: key.publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from('probe', 'utf8'),
    ).toString('base64')
    expect(decryptChallenge(key.privateKeyPem, cipher)).toBe('probe')
  })

  it('r2-B：首次登记 / 同钥 force 的 challenge 不含 previousChallenge，也不要求 previousNonce', async () => {
    const { service } = createHarness()
    const key = makeKey()

    const first = await service.challenge(DEVICE, { rsaPubKey: key.publicKeyPem, force: true })
    expect(first.previousChallenge).toBeUndefined()

    await proveAndInitial(service, DEVICE, key, { force: true })

    // 同钥 force：幂等，仍不带旧挑战（旧 == 新，旧 proof 无意义）
    const sameKey = await service.challenge(DEVICE, { rsaPubKey: key.publicKeyPem, force: true })
    expect(sameKey.previousChallenge).toBeUndefined()
    await expect(
      service.initial(DEVICE, {
        rsaPubKey: key.publicKeyPem,
        force: true,
        challengeId: sameKey.challengeId,
        nonce: decryptChallenge(key.privateKeyPem, sameKey.challenge),
      }),
    ).resolves.toBe(true)
  })

  it('r2-B：旧公钥损坏（无法解析）→ 只能用新公钥 PoP 覆盖（不要求旧 proof）；覆盖后旧握手态清空', async () => {
    const { rsa, sign, service } = createHarness()
    const oldKey = makeKey()
    const newKey = makeKey()
    await proveAndInitial(service, DEVICE, oldKey)
    sign.aesKeys.set(DEVICE, 'old-aes-key')
    sign.tickets.set(DEVICE, 'old-sign-ticket')

    // 模拟服务端旧公钥缓存损坏（不是合法 SPKI PEM）
    rsa.keys.set(DEVICE, '-----BEGIN PUBLIC KEY-----\ncorrupted\n-----END PUBLIC KEY-----')

    const challenge = await service.challenge(DEVICE, {
      rsaPubKey: newKey.publicKeyPem,
      force: true,
    })
    expect(challenge.previousChallenge).toBeUndefined()

    const result = await proveAndInitial(service, DEVICE, newKey, { force: true })
    expect(result.initial).toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(newKey.publicKeyPem)
    expect(sign.aesKeys.has(DEVICE)).toBe(false)
    expect(sign.tickets.has(DEVICE)).toBe(false)
  })

  it('r2-B 并发：两份 force challenge 先后提交，第二份看到旧公钥已被换掉 → 40099，缓存保持第一个新钥', async () => {
    const { rsa, service } = createHarness()
    const oldKey = makeKey()
    const keyA = makeKey()
    const keyB = makeKey()
    await proveAndInitial(service, DEVICE, oldKey)

    // 两个调用方都从「旧公钥 = oldKey」拿到挑战（同一时刻各自合法）
    const challengeA = await service.challenge(DEVICE, {
      rsaPubKey: keyA.publicKeyPem,
      force: true,
    })
    const challengeB = await service.challenge(DEVICE, {
      rsaPubKey: keyB.publicKeyPem,
      force: true,
    })
    expect(challengeA.previousChallenge).toBeDefined()
    expect(challengeB.previousChallenge).toBeDefined()

    // A 先提交：双 proof 成功 → 旧公钥变 keyA
    await expect(
      service.initial(DEVICE, {
        rsaPubKey: keyA.publicKeyPem,
        force: true,
        challengeId: challengeA.challengeId,
        nonce: decryptChallenge(keyA.privateKeyPem, challengeA.challenge),
        previousNonce: decryptChallenge(oldKey.privateKeyPem, challengeA.previousChallenge!),
      }),
    ).resolves.toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(keyA.publicKeyPem)

    // B 后提交：即使它同时持有 oldKey + keyB，旧公钥已不是 oldKey → 拒绝（需要针对 keyA 的新挑战）
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: keyB.publicKeyPem,
        force: true,
        challengeId: challengeB.challengeId,
        nonce: decryptChallenge(keyB.privateKeyPem, challengeB.challenge),
        previousNonce: decryptChallenge(oldKey.privateKeyPem, challengeB.previousChallenge!),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(keyA.publicKeyPem)
  })

  it('r2-B 并发：无旧钥时拿的 challenge，在别人先登记后被提交 → 40099（不得无旧 proof 覆盖）', async () => {
    const { rsa, service } = createHarness()
    const firstKey = makeKey()
    const lateKey = makeKey()

    // 缓存为空时拿到 force 挑战（没有 previousChallenge）
    const lateChallenge = await service.challenge(DEVICE, {
      rsaPubKey: lateKey.publicKeyPem,
      force: true,
    })
    expect(lateChallenge.previousChallenge).toBeUndefined()

    // 另一个客户端先完成首次登记
    await proveAndInitial(service, DEVICE, firstKey, { force: true })

    // 迟到的 initial：旧公钥已存在（firstKey）而 challenge 里没有旧 proof → 拒绝
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: lateKey.publicKeyPem,
        force: true,
        challengeId: lateChallenge.challengeId,
        nonce: decryptChallenge(lateKey.privateKeyPem, lateChallenge.challenge),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(firstKey.publicKeyPem)
  })

  it('r2-B：force 换钥带 previousNonce 但缺新 nonce / 只带 previousNonce 无 challenge → 40099', async () => {
    const { rsa, service } = createHarness()
    const oldKey = makeKey()
    const newKey = makeKey()
    await proveAndInitial(service, DEVICE, oldKey)

    const challenge = await service.challenge(DEVICE, {
      rsaPubKey: newKey.publicKeyPem,
      force: true,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: newKey.publicKeyPem,
        force: true,
        previousNonce: decryptChallenge(oldKey.privateKeyPem, challenge.previousChallenge!),
      }),
      40099,
    )
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: newKey.publicKeyPem,
        force: true,
        previousNonce: 'x'.repeat(43),
      }),
      40099,
    )
    expect(rsa.keys.get(DEVICE)).toBe(oldKey.publicKeyPem)
  })

  it('r2-B：换钥成功前旧 proof 失败不消费「不知道的旧公钥」；消费后重放同一 challenge → 40099', async () => {
    const { rsa, service } = createHarness()
    const oldKey = makeKey()
    const newKey = makeKey()
    await proveAndInitial(service, DEVICE, oldKey)

    const challenge = await service.challenge(DEVICE, {
      rsaPubKey: newKey.publicKeyPem,
      force: true,
    })
    const body = {
      rsaPubKey: newKey.publicKeyPem,
      force: true,
      challengeId: challenge.challengeId,
      nonce: decryptChallenge(newKey.privateKeyPem, challenge.challenge),
      previousNonce: decryptChallenge(oldKey.privateKeyPem, challenge.previousChallenge!),
    }
    await expect(service.initial(DEVICE, body)).resolves.toBe(true)
    await expectCode(service.initial(DEVICE, body), 40099)
    expect(rsa.keys.get(DEVICE)).toBe(newKey.publicKeyPem)
  })
})

/* ───────────────────────────── R2-B reset ───────────────────────────── */

const RESET_USER = 'user-reset-1'
const RESET_SESSION = 'sid-reset-1'
const RESET_DEVICE = `d1_${'c'.repeat(32)}`

function resetActor(overrides: Partial<Parameters<SecuritySignService['reset']>[0]> = {}) {
  return {
    userId: RESET_USER,
    sessionId: RESET_SESSION,
    deviceId: RESET_DEVICE,
    realm: 'admin' as const,
    clientType: 'admin-web' as const,
    ...overrides,
  }
}

async function seedRegisteredDevice() {
  const harness = createHarness()
  const key = makeKey()
  await proveAndInitial(harness.service, RESET_DEVICE, key)
  harness.sign.aesKeys.set(RESET_DEVICE, 'reset-old-aes-key')
  harness.sign.tickets.set(RESET_DEVICE, 'reset-old-ticket')
  return { ...harness, key }
}

describe('r2-b sign/reset（已认证 + 高敏验证 / 重新登录证明）', () => {
  it('reset 无高敏证明：40119；缓存不清；审计 failure / step-up-required；无凭据泄露', async () => {
    const { rsa, sign, service, auditEvents } = await seedRegisteredDevice()

    await expectCode(service.reset(resetActor(), {} as never), 40119)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
    expect(sign.aesKeys.get(RESET_DEVICE)).toBe('reset-old-aes-key')
    expect(sign.tickets.get(RESET_DEVICE)).toBe('reset-old-ticket')

    expect(auditEvents).toHaveLength(1)
    expect(auditEvents[0]).toMatchObject({
      type: 'sign_key_reset',
      outcome: 'failure',
      reason: 'step-up-required',
      userId: RESET_USER,
      deviceId: RESET_DEVICE,
    })
  })

  it('reset 缺 userId → 40101（不进入清状态）', async () => {
    const { rsa, service } = await seedRegisteredDevice()
    await expectCode(service.reset(resetActor({ userId: '' }), {} as never), 40101)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
  })

  it('reset + 重新登录证明（会话 createdAt 在窗口内）→ 清 RSA / aesKey / ticket；随后首次登记只需新钥 PoP', async () => {
    const { rsa, sign, service, sessions, auditEvents } = await seedRegisteredDevice()
    sessions.set(`${RESET_USER}:${RESET_DEVICE}:${RESET_SESSION}`, {
      createdAt: Date.now() - 1000,
    })

    await expect(service.reset(resetActor(), {} as never)).resolves.toBe(true)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(false)
    expect(sign.aesKeys.has(RESET_DEVICE)).toBe(false)
    expect(sign.tickets.has(RESET_DEVICE)).toBe(false)
    expect(auditEvents.at(-1)).toMatchObject({
      type: 'sign_key_reset',
      outcome: 'success',
      reason: 'fresh-login',
      meta: { stepUp: 'fresh-login', hadRsaKey: true },
    })

    // 重置后：旧 RSA 公钥没了 → 首次登记（只需新钥 PoP），不再要求旧 proof
    const newKey = makeKey()
    await expect(
      proveAndInitial(service, RESET_DEVICE, newKey, { force: true }),
    ).resolves.toMatchObject({ initial: true })
    expect(rsa.keys.get(RESET_DEVICE)).toBe(newKey.publicKeyPem)
  })

  it('reset 拒绝过期重新登录证明（createdAt 超出窗口）→ 40119，不清缓存', async () => {
    const { rsa, service, sessions } = await seedRegisteredDevice()
    sessions.set(`${RESET_USER}:${RESET_DEVICE}:${RESET_SESSION}`, {
      createdAt: Date.now() - SIGN_RESET_FRESH_LOGIN_WINDOW_MS - 1,
    })
    await expectCode(service.reset(resetActor(), {} as never), 40119)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
  })

  it('reset 拒绝 MFA-pending 的刚登录会话（mfaVerified=false & mfaSetup=true）→ 40119', async () => {
    const { rsa, service, sessions } = await seedRegisteredDevice()
    sessions.set(`${RESET_USER}:${RESET_DEVICE}:${RESET_SESSION}`, {
      createdAt: Date.now() - 1000,
    })
    await expectCode(
      service.reset({ ...resetActor(), mfaVerified: false, mfaSetup: true }, {} as never),
      40119,
    )
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
  })

  it('reset：遗留 sensitive 授权（15 分钟 grant）不再放行 → 40119，不消费、不清缓存（P0 一次性 ticket 替代）', async () => {
    const { rsa, service, sensitive, auditEvents } = await seedRegisteredDevice()
    sensitive.grants.add(`${RESET_USER}:${RESET_DEVICE}:account_critical`)

    await expectCode(service.reset(resetActor(), {} as never), 40119)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
    expect(sensitive.grants.size).toBe(1)
    expect(sensitive.revokeCalls).toEqual([])
    expect(auditEvents.at(-1)).toMatchObject({
      type: 'sign_key_reset',
      outcome: 'failure',
      reason: 'step-up-required',
    })
  })

  it('reset + 内联 MFA 凭据：错码 → 40000（审计 failure / verification-failed，不记凭据）；对码 → 成功', async () => {
    const { rsa, service, sensitive, auditEvents } = await seedRegisteredDevice()
    sensitive.verifyResult = false
    await expectCode(
      service.reset(resetActor(), { method: 'mfa', credential: '000000' } as never),
      40000,
    )
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
    expect(sensitive.verifyCalls).toEqual([
      { userId: RESET_USER, method: 'mfa', credential: '000000' },
    ])
    expect(auditEvents.at(-1)).toMatchObject({
      type: 'sign_key_reset',
      outcome: 'failure',
      reason: 'verification-failed',
    })
    // 审计事件里不得出现凭据原文
    expect(JSON.stringify(auditEvents)).not.toContain('000000')

    sensitive.verifyResult = true
    await expect(
      service.reset(resetActor(), { method: 'mfa', credential: '123456' } as never),
    ).resolves.toBe(true)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(false)
    // 新模型：内联凭据仅做单次校验，不写任何持久 sensitive 授权
    expect(sensitive.grantCalls).toEqual([])
  })

  it('reset + 未开放的验证方式（password / 未绑定 mfa）→ 40000 method-not-allowed；不清缓存', async () => {
    const { rsa, service, sensitive } = await seedRegisteredDevice()
    sensitive.availableMethods = ['email']
    await expectCode(
      service.reset(resetActor(), { method: 'password', credential: 'whatever' } as never),
      40000,
    )
    await expectCode(
      service.reset(resetActor(), { method: 'mfa', credential: '123456' } as never),
      40000,
    )
    expect(sensitive.verifyCalls).toHaveLength(0)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
  })

  it('reset 限流：同一 userId + 设备超过每窗口上限 → 42900（之后不触碰缓存）', async () => {
    const { rsa, service } = await seedRegisteredDevice()
    for (let i = 0; i < 8; i++) {
      await expectCode(service.reset(resetActor(), {} as never), 40119)
    }
    await expectCode(service.reset(resetActor(), {} as never), 42900)
    expect(rsa.keys.has(RESET_DEVICE)).toBe(true)
  })
})
