import { randomBytes } from 'node:crypto'
import { PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES } from '@walnut/crypto-sdk/rsa-purejs'
import { isEncodedRecord } from '@walnut/storage-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession } from '@/api/auth-token'
import {
  closeDeviceRsaMemory,
  DEVICE_RSA_KEYGEN_RANDOM_BYTES,
  DEVICE_RSA_RANDOM_POOL_BYTES,
  DEVICE_RSA_STORAGE_KEY,
  DeviceRsaError,
  ensureDeviceRsa,
  fillDeviceRandomBytes,
  getDeviceRsaProvider,
  getMiniAppDeviceIdentity,
  resetDeviceRsa,
  resetDeviceRsaModuleForTests,
} from './device-rsa'
import {
  getStorageVault,
  prepareStorageVault,
  DEVICE_RSA_STORAGE_KEY as STORAGE_KEY_EXPORT,
  wxEncryptedStorage,
} from './storage-crypto'

/**
 * 小程序设备身份 adapter（wx 加密槽 ↔ SDK DeviceKeyStorePort / 纯 JS provider）：
 * - 真 node-rsa 纯 JS keygen + v2 密文落盘（不含明文私钥）；SDK key 生命周期（缓存 / 读盘 / 重建）；
 * - 损坏 → 清槽重建；过期记录保留（SDK 旧钥 proof 续期用，不在 load 里静默删）；
 * - vault 不可用 fail-closed（不换 key / 不删旧记录）；显式 reset 删盘 + 丢缓存；随机池耗尽 fail-closed；
 * - `closeDeviceRsaMemory` = SDK `forgetCachedKey`（onHide 只丢内存，磁盘 / deviceId 不动）。
 */

interface WxStubOptions {
  random?: boolean
  fs?: boolean
}

function installWxStub(options: WxStubOptions = {}) {
  const map = new Map<string, string>()
  const files = new Map<string, string>()
  const randomLengths: number[] = []

  vi.stubGlobal('wx', {
    env: { USER_DATA_PATH: '/device-rsa-test' },
    ...(options.fs === false
      ? {}
      : {
          getFileSystemManager: () => ({
            readFileSync: (path: string) => {
              const value = files.get(path)
              if (value === undefined) throw new Error('no such file or directory')
              return value
            },
            writeFileSync: (path: string, value: string) => {
              files.set(path, value)
            },
            renameSync: (from: string, to: string) => {
              const value = files.get(from)
              if (value === undefined) throw new Error('no such file')
              files.set(to, value)
              files.delete(from)
            },
            unlinkSync: (path: string) => {
              files.delete(path)
            },
          }),
        }),
    ...(options.random === false
      ? {}
      : {
          getRandomValues: (input: {
            length: number
            success: (result: { randomValues: ArrayBuffer }) => void
          }) => {
            randomLengths.push(input.length)
            const bytes = randomBytes(input.length)
            input.success({
              randomValues: bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength,
              ) as ArrayBuffer,
            })
          },
        }),
    getStorageSync: (key: string) => map.get(key) ?? '',
    setStorageSync: (key: string, value: string) => {
      map.set(key, value)
    },
    removeStorageSync: (key: string) => {
      map.delete(key)
    },
  })
  return { map, files, randomLengths }
}

function resetStorageState(): void {
  resetDeviceRsaModuleForTests()
  getStorageVault().closeMemory()
  wxEncryptedStorage.clearMemory()
}

afterEach(() => {
  try {
    clearAuthSession()
  } catch {
    // 某些用例故意把 wx 的 fs 拿掉；清态失败不影响断言。
  }
  vi.unstubAllGlobals()
  resetDeviceRsaModuleForTests()
})

describe('device-rsa adapter（wx 加密槽 + 纯 JS provider + SDK 设备身份）', () => {
  it('首次 keygen：SPKI 公钥、纯 JS provider、v2 密文落盘（不含明文私钥）、可重读 / close 后读回', async () => {
    const env = installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)

    // 并发 ensure 共享同一把 key（SDK key manager 单飞；返回同一公钥）。
    const [first, second] = await Promise.all([ensureDeviceRsa(), ensureDeviceRsa()])
    expect(first.publicKeyPem).toBe(second.publicKeyPem)
    expect(first.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')).toBe(true)
    expect(first.publicKeyPem.length).toBeGreaterThan(400)
    expect(first.privateKey.type).toBe('private')
    expect(first.provider.kind).toBe('pure-js')
    expect(first.provider.capabilities).toMatchObject({
      keygen: true,
      oaepSha256: true,
      pssSha256: true,
      nonExportable: false,
    })
    expect(getDeviceRsaProvider().kind).toBe('pure-js')
    expect(first.expiresAt - first.createdAt).toBe(30 * 24 * 60 * 60 * 1000)

    // 落盘记录：storage-sdk v2 密文（isEncodedRecord）；原始 storage 不含私钥 PEM。
    const raw = env.map.get(DEVICE_RSA_STORAGE_KEY) ?? ''
    expect(isEncodedRecord(raw)).toBe(true)
    expect(raw).not.toContain('PRIVATE KEY')
    expect(raw).not.toContain('publicKeyPem')
    const plain = wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY) ?? ''
    const record = JSON.parse(plain) as {
      v: number
      createdAt: number
      expiresAt: number
      publicKeyPem: string
      privateKeyPem: string
    }
    expect(record.v).toBe(1)
    expect(record.publicKeyPem).toBe(first.publicKeyPem)
    expect(record.privateKeyPem.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true)
    expect(record.expiresAt - record.createdAt).toBe(30 * 24 * 60 * 60 * 1000)

    // onHide 只丢内存（SDK forgetCachedKey）→ 回前台重新读盘，公钥不变（没有重新 keygen）。
    closeDeviceRsaMemory()
    expect(getMiniAppDeviceIdentity().peekKeyInfo()).toBeNull()
    const reloaded = await ensureDeviceRsa()
    expect(reloaded.publicKeyPem).toBe(first.publicKeyPem)

    // 登出不清设备密钥（设备身份跨会话）。
    clearAuthSession()
    closeDeviceRsaMemory()
    const afterLogout = await ensureDeviceRsa()
    expect(afterLogout.publicKeyPem).toBe(first.publicKeyPem)
  }, 60_000)

  it('过期记录保留返回（SDK 旧钥 proof 续期用）；损坏记录清槽并重建新 key', async () => {
    installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)

    const first = await ensureDeviceRsa()

    // 过期：合法形状但 expiresAt 已过 → SDK load 仍返回（不静默删旧钥），info.expired=true。
    const original = JSON.parse(
      wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>
    wxEncryptedStorage.setItem(
      DEVICE_RSA_STORAGE_KEY,
      JSON.stringify({ ...original, createdAt: 1, expiresAt: 2 }),
    )
    closeDeviceRsaMemory()
    const afterExpiry = await ensureDeviceRsa()
    expect(afterExpiry.publicKeyPem).toBe(first.publicKeyPem)
    expect((await getMiniAppDeviceIdentity().ensureKeyPair()).expired).toBe(true)
    // 旧钥记录仍在：后续登记由 SDK 用旧钥解 previousChallenge 续期（先旧 proof、不先删钥）。
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).not.toBeNull()

    // 损坏：记录存在但 JSON 非法 → 清槽并重新 keygen（不保留半截）。
    expect(wxEncryptedStorage.setItem(DEVICE_RSA_STORAGE_KEY, 'not-json')).toBe(true)
    closeDeviceRsaMemory()
    const afterCorrupt = await ensureDeviceRsa()
    expect(afterCorrupt.publicKeyPem).not.toBe(first.publicKeyPem)
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).not.toBe('not-json')
  }, 120_000)

  it('vault 不可用 → fail-closed（store-unavailable / storage-unavailable），不重新 keygen、不删旧记录；恢复后可读回同一把 key', async () => {
    const env = installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)
    const first = await ensureDeviceRsa()

    resetDeviceRsaModuleForTests()
    getStorageVault().closeMemory()
    wxEncryptedStorage.clearMemory()
    vi.stubGlobal('wx', {
      env: { USER_DATA_PATH: '/device-rsa-test' },
      getStorageSync: (key: string) => env.map.get(key) ?? '',
      setStorageSync: (key: string, value: string) => {
        env.map.set(key, value)
      },
      removeStorageSync: (key: string) => {
        env.map.delete(key)
      },
    })

    await expect(ensureDeviceRsa()).rejects.toMatchObject({
      code: 'store-unavailable',
      cause: { name: 'DeviceRsaError', code: 'storage-unavailable' },
    })
    // 旧记录仍在 storage（没被当成损坏删除 / 覆盖）。
    expect(env.map.has(DEVICE_RSA_STORAGE_KEY)).toBe(true)

    // 恢复 wx fs / random → 重新读回同一把 key（没有 keygen 换钥）。
    vi.stubGlobal('wx', {
      env: { USER_DATA_PATH: '/device-rsa-test' },
      getFileSystemManager: () => ({
        readFileSync: (path: string) => {
          const value = env.files.get(path)
          if (value === undefined) throw new Error('no such file or directory')
          return value
        },
        writeFileSync: (path: string, value: string) => {
          env.files.set(path, value)
        },
        renameSync: (from: string, to: string) => {
          const value = env.files.get(from)
          if (value === undefined) throw new Error('no such file')
          env.files.set(to, value)
          env.files.delete(from)
        },
        unlinkSync: (path: string) => {
          env.files.delete(path)
        },
      }),
      getRandomValues: (input: {
        length: number
        success: (result: { randomValues: ArrayBuffer }) => void
      }) => {
        const bytes = randomBytes(input.length)
        input.success({
          randomValues: bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer,
        })
      },
      getStorageSync: (key: string) => env.map.get(key) ?? '',
      setStorageSync: (key: string, value: string) => {
        env.map.set(key, value)
      },
      removeStorageSync: (key: string) => {
        env.map.delete(key)
      },
    })
    resetDeviceRsaModuleForTests()
    getStorageVault().closeMemory()
    wxEncryptedStorage.clearMemory()
    const recovered = await ensureDeviceRsa()
    expect(recovered.publicKeyPem).toBe(first.publicKeyPem)
  }, 60_000)

  it('resetDeviceRsa：删盘 + 丢内存 → 下一次 ensure 生成全新设备密钥', async () => {
    installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)
    const first = await ensureDeviceRsa()
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).not.toBeNull()

    await resetDeviceRsa()
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).toBeNull()
    expect(getMiniAppDeviceIdentity().peekKeyInfo()).toBeNull()

    const next = await ensureDeviceRsa()
    expect(next.publicKeyPem).not.toBe(first.publicKeyPem)
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).not.toBeNull()
  }, 90_000)

  it('随机池不可用 → fail-closed（不生成弱 key、不落盘）', async () => {
    const env = installWxStub({ random: false })
    resetStorageState()

    // 随机源缺失时 vault 本身也起不来 → storage-unavailable（同样 fail-closed）。
    await expect(ensureDeviceRsa()).rejects.toMatchObject({
      code: 'store-unavailable',
      cause: { name: 'DeviceRsaError', code: 'storage-unavailable' },
    })
    expect(env.map.has(DEVICE_RSA_STORAGE_KEY)).toBe(false)
    await expect(fillDeviceRandomBytes(16)).rejects.toBeInstanceOf(DeviceRsaError)

    // keygen 随机池不可用（vault 已就绪后的换钥）：不生成弱 key、不落盘 → SDK random-unavailable。
    installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)
    await ensureDeviceRsa()
    await resetDeviceRsa()
    delete (globalThis as { wx?: { getRandomValues?: unknown } }).wx?.getRandomValues
    await expect(ensureDeviceRsa()).rejects.toMatchObject({ code: 'random-unavailable' })
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).toBeNull()
  }, 60_000)

  it('fillDeviceRandomBytes：CSPRNG 输出非全零（wx.getRandomValues 路径）；导出常量一致', async () => {
    const env = installWxStub()
    resetDeviceRsaModuleForTests()
    const bytes = await fillDeviceRandomBytes(16)
    expect(bytes).toHaveLength(16)
    expect(bytes.some((byte) => byte !== 0)).toBe(true)
    expect(env.randomLengths.length).toBeGreaterThan(0)
    expect(env.randomLengths[0]).toBe(DEVICE_RSA_RANDOM_POOL_BYTES)
    expect(STORAGE_KEY_EXPORT).toBe(DEVICE_RSA_STORAGE_KEY)
  })

  it('rsa 随机池常量：512 KiB、keygen 预取整池，并与 SDK 推荐值同步', () => {
    expect(DEVICE_RSA_RANDOM_POOL_BYTES).toBe(512 * 1024)
    expect(DEVICE_RSA_RANDOM_POOL_BYTES).toBe(PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES)
    expect(DEVICE_RSA_KEYGEN_RANDOM_BYTES).toBe(DEVICE_RSA_RANDOM_POOL_BYTES)
  })
})
