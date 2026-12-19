import type { ISignInitialChallengeRecord } from '../sign-pop'
import { Buffer } from 'node:buffer'
import { constants, generateKeyPairSync, privateDecrypt, publicEncrypt } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SIGN_INITIAL_CHALLENGE_TTL_SECONDS, signInitialKeyFingerprint } from '../sign-pop'
import { SecuritySignService } from '../sign.service'

/**
 * R2 PoP 服务层单测（纯内存缓存，不依赖 Redis / PG），按用户拍板 A（新公钥 PoP）：
 * - 首次登记必须 PoP（缺 challenge → 40099，不写缓存）；
 * - challenge 绑定 deviceId / 新公钥指纹 / force，一次性消费（fake 里原子 take）；
 * - force 覆盖也必须新公钥 PoP（不要求旧公钥 proof）；不合法的 nonce / 解不开 challenge 的
 *   调用方不能覆盖；覆盖成功后旧 aesKey / sign ticket 清空；
 * - 同钥 force 幂等；!force 已登记回吐缓存；非法 deviceId → 40605；非法公钥 → 40099。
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
}

class InMemorySignCache {
  challenges = new Map<string, ISignInitialChallengeRecord>()
  aesKeys = new Map<string, string>()
  tickets = new Map<string, string>()
  issuedTtls: number[] = []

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
}

function createHarness() {
  const rsa = new InMemoryRsaCache()
  const sign = new InMemorySignCache()
  const service = new SecuritySignService(sign as never, rsa as never)
  return { rsa, sign, service }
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
  options: { force?: boolean } = {},
) {
  const force = options.force === true
  const challenge = await service.challenge(deviceId, { rsaPubKey: key.publicKeyPem, force })
  const nonce = decryptChallenge(key.privateKeyPem, challenge.challenge)

  return {
    challenge,
    nonce,
    initial: await service.initial(deviceId, {
      rsaPubKey: key.publicKeyPem,
      force,
      challengeId: challenge.challengeId,
      nonce,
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

  it('force 覆盖（已登记公钥不同）：必须新公钥 PoP；解不开 challenge 的调用方覆盖不了；合法 PoP 覆盖后旧握手态清空', async () => {
    const { rsa, sign, service } = createHarness()
    const oldKey = makeKey()
    const newKey = makeKey()
    const attackerKey = makeKey()

    await proveAndInitial(service, DEVICE, oldKey)
    sign.aesKeys.set(DEVICE, 'old-aes-key')
    sign.tickets.set(DEVICE, 'old-sign-ticket')

    // 攻击者知道 deviceId，但没有新私钥：challenge 是用攻击者提交的公钥加密的，他解不开；
    // 随便回一个 nonce → 40099，旧公钥 / 旧 aesKey / ticket 原封不动。
    const attackChallenge = await service.challenge(DEVICE, {
      rsaPubKey: attackerKey.publicKeyPem,
      force: true,
    })
    await expectCode(
      service.initial(DEVICE, {
        rsaPubKey: attackerKey.publicKeyPem,
        force: true,
        challengeId: attackChallenge.challengeId,
        nonce: 'x'.repeat(43),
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

    // 方案 A 的确认边界：持有新私钥并完成 PoP 的调用方可以覆盖（不要求旧公钥 proof）。
    const rotated = await proveAndInitial(service, DEVICE, newKey, { force: true })
    expect(rotated.initial).toBe(true)
    expect(rsa.keys.get(DEVICE)).toBe(newKey.publicKeyPem)
    expect(sign.aesKeys.has(DEVICE)).toBe(false)
    expect(sign.tickets.has(DEVICE)).toBe(false)

    const aesKey = await service.getAesKey(DEVICE)
    expect(aesKey.aesKey).not.toBe('old-aes-key')
    expect(aesKey.aesKey).toMatch(/^[\w-]{43}$/)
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
})
