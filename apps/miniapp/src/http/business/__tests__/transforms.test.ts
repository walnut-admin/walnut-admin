import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import {
  aesGcmEncrypt,
  createRsaProvider,
  decodeV1RequestEnvelope,
  encodeV1ResponseEnvelope,
  exportAesKeyToRaw,
  generateAes256Key,
  generateRsaOaepKeyPairPem,
  openV1Envelope,
  wrapV1KeyMaterial,
} from '@walnut/crypto-sdk'
import { createPureJsRsaProvider } from '@walnut/crypto-sdk/rsa-purejs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearCachedServerRsaPubKey,
  createMiniAppTransforms as createTransforms,
  createServerRsaPubKeyLoader,
} from '../transforms'

/**
 * 字段加密 transforms 单测（v1 信封 + 40011/40012 自愈）：
 * - beforeSign 用 server RSA 公钥加密 → wire body 密文（随后签名签密文）；
 * - afterSuccess 用设备 RSA 私钥解 v1 响应信封；
 * - 40011 清/重取 server 公钥；40012 重新 PoP 登记；40012 由 `/sign/aes-key` 嵌套请求走
 *   runtime 的 crypto replay（预算 1）。
 * 设备端口 / 重新登记用依赖注入替身（不跑真实 keygen）；RSA/AES 用真实纯 JS / WebCrypto 对拍。
 */

const hoisted = vi.hoisted(() => ({
  provider: null as unknown,
  session: null as unknown,
  recoverDeviceRegistration: vi.fn(
    async () => '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
  ),
}))

/**
 * 依赖注入替身（isolate:false 下 vi.mock 是共享的、会随文件顺序失效；按 vitest-config
 * 指引改由 `createMiniAppTransforms(deps)` 注入真实端口；真实 `device-rsa` 模块不再被 mock）。
 */
function createMiniAppTransforms(deps: { getServerRsaPubKey: () => Promise<string> }) {
  return createTransforms({
    ...deps,
    getDeviceRsaProvider: () => hoisted.provider as never,
    fillDeviceRandomBytes: async (length: number) => {
      const { randomBytes: nodeRandomBytes } = await import('node:crypto')
      return new Uint8Array(nodeRandomBytes(length))
    },
    ensureDeviceRsa: async () => hoisted.session as never,
    recoverDeviceRegistration: () => hoisted.recoverDeviceRegistration(),
  })
}

function state() {
  return {
    attempts: {},
    sentAccessToken: null,
    sentSessionVersion: null,
  } as {
    attempts: Record<string, number>
    sentAccessToken: string | null
    sentSessionVersion: number | null
    encrypted?: boolean
    plainBody?: unknown
  }
}

function draft(data: unknown, flags: Record<string, unknown>) {
  return {
    method: 'POST',
    url: '/x',
    path: '/x',
    data,
    headers: {},
    source: { data, ...flags },
  } as never
}

async function makeResponseEnvelope(publicKeyPem: string, plaintext: string): Promise<string> {
  const rawKey = await generateAes256Key({ extractable: true })
  const keyBytes = await exportAesKeyToRaw(rawKey)
  const parts = await aesGcmEncrypt({ key: rawKey, plaintext })
  const wrapped = await wrapV1KeyMaterial(
    { key: keyBytes, iv: parts.iv, tag: parts.tag },
    publicKeyPem,
  )
  return encodeV1ResponseEnvelope({
    cipher: Buffer.from(parts.ct).toString('base64'),
    key: wrapped,
  })
}

let serverKeyPair: { publicKey: string; privateKey: string }
let deviceKeyPair: { publicKey: string; privateKey: string }

beforeEach(async () => {
  clearCachedServerRsaPubKey()
  hoisted.recoverDeviceRegistration.mockClear()
  hoisted.provider ??= createRsaProvider({
    prefer: 'pure-js',
    fallback: () =>
      createPureJsRsaProvider({
        random: {
          ensureCapacity: async () => undefined,
          fillRandom: (target: Uint8Array) => target.set(randomBytes(target.length)),
        },
      }),
  })
  if (serverKeyPair === undefined) {
    serverKeyPair = await generateRsaOaepKeyPairPem()
    deviceKeyPair = await generateRsaOaepKeyPairPem()
  }
  const provider = hoisted.provider as ReturnType<typeof createRsaProvider>
  hoisted.session = {
    provider,
    publicKeyPem: deviceKeyPair.publicKey,
    privateKey: await provider.importPrivateKey(deviceKeyPair.privateKey),
  }
})

describe('beforeSign（server 公钥 v1 请求信封，先加密后签名）', () => {
  it('点路径字段加密成 base64(JSON{enc,key,iv,ct,tag})；state 保存明文；其他字段原样', async () => {
    const transforms = createMiniAppTransforms({
      getServerRsaPubKey: async () => serverKeyPair.publicKey,
    })
    const requestState = state()
    const request = draft(
      { secret: 'lock-pwd-hash', nested: { token: 'otp-123' }, keep: 'plain' },
      { _autoEncryptRequestData: ['secret', 'nested.token'] },
    )

    await transforms.beforeSign?.(request, requestState as never)

    const sent = (request as { data: Record<string, unknown> }).data
    expect(requestState.encrypted).toBe(true)
    expect(requestState.plainBody).toEqual({
      secret: 'lock-pwd-hash',
      nested: { token: 'otp-123' },
      keep: 'plain',
    })
    expect(sent.keep).toBe('plain')
    for (const [path, expected] of [
      ['secret', 'lock-pwd-hash'],
      ['nested.token', 'otp-123'],
    ] as const) {
      const cipher =
        path === 'secret'
          ? (sent.secret as string)
          : ((sent.nested as Record<string, unknown>).token as string)
      expect(typeof cipher).toBe('string')
      expect(cipher).not.toContain(expected)
      const envelope = decodeV1RequestEnvelope(cipher)
      expect(envelope.enc).toBe('AES_256_GCM')
      await expect(openV1Envelope(envelope, serverKeyPair.privateKey)).resolves.toBe(expected)
    }
    // 已加密标记：重复 beforeSign 不二次加密。
    const before = JSON.stringify(sent)
    await transforms.beforeSign?.(request, requestState as never)
    expect(JSON.stringify((request as { data: unknown }).data)).toBe(before)
  }, 30_000)

  it('缺键 / null / 空串不加密；无 _autoEncryptRequestData 的请求完全不动', async () => {
    const transforms = createMiniAppTransforms({
      getServerRsaPubKey: async () => serverKeyPair.publicKey,
    })
    const requestState = state()
    const request = draft(
      { empty: '', nil: null, missing: undefined, keep: 'plain' },
      { _autoEncryptRequestData: ['empty', 'nil', 'missing'] },
    )
    await transforms.beforeSign?.(request, requestState as never)
    expect((request as { data: unknown }).data).toEqual({
      empty: '',
      nil: null,
      missing: undefined,
      keep: 'plain',
    })

    const untouched = draft({ secret: 'plain' }, {})
    const untouchedState = state()
    await transforms.beforeSign?.(untouched, untouchedState as never)
    expect((untouched as { data: unknown }).data).toEqual({ secret: 'plain' })
    expect(untouchedState.encrypted).toBeUndefined()
  })

  it('40011 后的重放：state.plainBody 恢复明文并用新 server 公钥重新加密（不重复加密旧密文）', async () => {
    let publicKey = (await generateRsaOaepKeyPairPem()).publicKey
    const keyPairA = await generateRsaOaepKeyPairPem()
    const keyPairB = await generateRsaOaepKeyPairPem()
    publicKey = keyPairA.publicKey
    const getServerRsaPubKey = vi.fn(async () => publicKey)
    const transforms = createMiniAppTransforms({ getServerRsaPubKey })
    const requestState = state()
    const request = draft({ secret: 'retry-me' }, { _autoEncryptRequestData: 'secret' })

    await transforms.beforeSign?.(request, requestState as never)
    const firstCipher = (request as { data: { secret: string } }).data.secret

    // 模拟 40011：recoverCrypto 清加密标记并保持 plainBody；重放时 draft.data 还是旧密文。
    await expect(
      transforms.recoverCrypto?.({
        state: requestState as never,
        error: { code: 40011 } as never,
        method: 'POST',
        path: '/x',
      }),
    ).resolves.toBe(true)
    expect(requestState.encrypted).toBe(false)
    publicKey = keyPairB.publicKey
    const replay = draft({ secret: firstCipher }, { _autoEncryptRequestData: 'secret' })
    await transforms.beforeSign?.(replay, requestState as never)
    const secondCipher = (replay as { data: { secret: string } }).data.secret
    expect(secondCipher).not.toBe(firstCipher)
    await expect(
      openV1Envelope(decodeV1RequestEnvelope(secondCipher), keyPairB.privateKey),
    ).resolves.toBe('retry-me')
    // 首轮加密 1 次 + recoverCrypto 重取 1 次 + 重放重新加密 1 次。
    expect(getServerRsaPubKey).toHaveBeenCalledTimes(3)
  }, 30_000)
})

describe('afterSuccess（设备 RSA 私钥解 v1 响应信封）', () => {
  it('解出受保护字段，其它字段保持不变', async () => {
    const transforms = createMiniAppTransforms({
      getServerRsaPubKey: async () => serverKeyPair.publicKey,
    })
    const encoded = await makeResponseEnvelope(deviceKeyPair.publicKey, 'sensitive-value')
    const result = (await transforms.afterSuccess?.({ secret: encoded, other: 'ok' }, {
      method: 'GET',
      path: '/x',
      state: state() as never,
      source: { _autoDecryptResponseData: ['secret'] },
    } as never)) as Record<string, unknown>
    expect(result).toEqual({ secret: 'sensitive-value', other: 'ok' })
  }, 30_000)

  it('响应密文被篡改 → fail-closed 抛 V1EnvelopeError（不返回密文冒充明文）', async () => {
    const transforms = createMiniAppTransforms({
      getServerRsaPubKey: async () => serverKeyPair.publicKey,
    })
    const encoded = await makeResponseEnvelope(deviceKeyPair.publicKey, 'sensitive-value')
    const parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as {
      cipher: string
      key: string
    }
    const cipher = Buffer.from(parsed.cipher, 'base64')
    cipher[0] = (cipher[0] ?? 0) ^ 0xff
    const tampered = encodeV1ResponseEnvelope({
      cipher: cipher.toString('base64'),
      key: parsed.key,
    })
    await expect(
      transforms.afterSuccess?.({ secret: tampered }, {
        method: 'GET',
        path: '/x',
        state: state() as never,
        source: { _autoDecryptResponseData: 'secret' },
      } as never),
    ).rejects.toMatchObject({ name: 'V1EnvelopeError', stage: 'aes' })
  }, 30_000)

  it('无 _autoDecryptResponseData 时不触碰设备 RSA、原样返回', async () => {
    const transforms = createMiniAppTransforms({
      getServerRsaPubKey: async () => serverKeyPair.publicKey,
    })
    const data = { a: 1 }
    await expect(
      transforms.afterSuccess?.(data, {
        method: 'GET',
        path: '/x',
        state: state() as never,
        source: {},
      } as never),
    ).resolves.toBe(data)
  })
})

describe('recoverCrypto（40011 / 40012）', () => {
  it('40011：无 plainBody → false（不重放）；有 plainBody → 清缓存 + 重取公钥 + encrypted=false', async () => {
    const getServerRsaPubKey = vi.fn(async () => serverKeyPair.publicKey)
    const transforms = createMiniAppTransforms({ getServerRsaPubKey })
    const noPlain = state()
    await expect(
      transforms.recoverCrypto?.({
        state: noPlain as never,
        error: { code: 40011 } as never,
        method: 'POST',
        path: '/x',
      }),
    ).resolves.toBe(false)

    const withPlain = state()
    withPlain.plainBody = { secret: 'x' }
    withPlain.encrypted = true
    await expect(
      transforms.recoverCrypto?.({
        state: withPlain as never,
        error: { code: 40011 } as never,
        method: 'POST',
        path: '/x',
      }),
    ).resolves.toBe(true)
    expect(withPlain.encrypted).toBe(false)
    expect(getServerRsaPubKey).toHaveBeenCalledTimes(1)
  })

  it('40012：调用 recoverDeviceRegistration（PoP 重新登记）→ true；其它码 → false', async () => {
    const transforms = createMiniAppTransforms({
      getServerRsaPubKey: async () => serverKeyPair.publicKey,
    })
    await expect(
      transforms.recoverCrypto?.({
        state: state() as never,
        error: { code: 40012 } as never,
        method: 'GET',
        path: '/x',
      }),
    ).resolves.toBe(true)
    expect(hoisted.recoverDeviceRegistration).toHaveBeenCalledTimes(1)
    await expect(
      transforms.recoverCrypto?.({
        state: state() as never,
        error: { code: 40112 } as never,
        method: 'GET',
        path: '/x',
      }),
    ).resolves.toBe(false)
  })
})

describe('createServerRsaPubKeyLoader', () => {
  it('gET /security/rsa/public-key 取一次并缓存；畸形 PEM 拒绝；clear 后可重取', async () => {
    const get = vi.fn(async () => serverKeyPair.publicKey)
    const load = createServerRsaPubKeyLoader((() => ({ get })) as never)
    await expect(load()).resolves.toBe(serverKeyPair.publicKey)
    await expect(load()).resolves.toBe(serverKeyPair.publicKey)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith({ url: '/security/rsa/public-key' })

    clearCachedServerRsaPubKey()
    get.mockResolvedValueOnce('not-a-pem')
    await expect(load()).rejects.toMatchObject({ name: 'V1EnvelopeError', stage: 'parse' })
  })
})
