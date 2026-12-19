import { randomBytes } from 'node:crypto'
import { isEncodedRecord } from '@walnut/storage-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession } from '@/api/auth-token'
import {
  closeDeviceRsaMemory,
  DEVICE_RSA_STORAGE_KEY,
  DeviceRsaError,
  ensureDeviceRsa,
  fillDeviceRandomBytes,
  getDeviceRsaProvider,
  getDeviceRsaStatus,
  resetDeviceRsa,
  resetDeviceRsaModuleForTests,
} from './device-rsa'
import {
  getStorageVault,
  prepareStorageVault,
  DEVICE_RSA_STORAGE_KEY as STORAGE_KEY_EXPORT,
  wxEncryptedStorage,
} from './storage-crypto'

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

describe('device-rsa（M1 设备级 RSA 身份）', () => {
  it('首次 keygen：2048/e=65537 SPKI+PKCS8 PEM、纯 JS provider、v2 密文落盘（不含明文私钥）、可重读', async () => {
    const env = installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)

    // 并发 ensure 只跑一次 keygen（同一 Promise / 同一 session 对象）。
    const [first, second] = await Promise.all([ensureDeviceRsa(), ensureDeviceRsa()])
    expect(first).toBe(second)
    expect(first.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')).toBe(true)
    expect(first.publicKeyPem.length).toBeGreaterThan(400)
    expect(first.privateKey.extractable).toBe(true)
    expect(first.provider.kind).toBe('pure-js')
    expect(first.provider.capabilities).toMatchObject({
      keygen: true,
      oaepSha256: true,
      pssSha256: true,
      nonExportable: false,
    })
    expect(getDeviceRsaStatus()).toBe('ready')
    expect(getDeviceRsaProvider().kind).toBe('pure-js')

    // 落盘记录：storage-sdk v2 密文（isEncodedRecord），含 AAD/kid；原始 storage 不含私钥 PEM。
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

    // 生成先落盘：落盘后才返回可登记公钥（这里记录已存在）。
    expect(env.map.has(DEVICE_RSA_STORAGE_KEY)).toBe(true)

    // onHide 丢内存引用 → 回前台重新读盘解密，公钥不变（没有重新 keygen）。
    closeDeviceRsaMemory()
    expect(getDeviceRsaStatus()).toBe('idle')
    const reloaded = await ensureDeviceRsa()
    expect(reloaded.publicKeyPem).toBe(first.publicKeyPem)

    // 登出不清设备密钥（设备身份跨会话）。
    clearAuthSession()
    closeDeviceRsaMemory()
    const afterLogout = await ensureDeviceRsa()
    expect(afterLogout.publicKeyPem).toBe(first.publicKeyPem)
  }, 60_000)

  it('记录损坏 / 过期 → 删除并按 fail-closed 重新生成新 key（公钥改变并重新落盘）', async () => {
    installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)

    const first = await ensureDeviceRsa()

    // 过期：保留合法形状但 expiresAt 已过 → 删除并重新 keygen。
    const original = JSON.parse(
      wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>
    wxEncryptedStorage.setItem(
      DEVICE_RSA_STORAGE_KEY,
      JSON.stringify({ ...original, createdAt: 1, expiresAt: 2 }),
    )
    closeDeviceRsaMemory()
    const afterExpiry = await ensureDeviceRsa()
    expect(afterExpiry.publicKeyPem).not.toBe(first.publicKeyPem)

    // 损坏：记录存在但 JSON 非法 → 删除并重新 keygen（不保留半截）。
    expect(wxEncryptedStorage.setItem(DEVICE_RSA_STORAGE_KEY, 'not-json')).toBe(true)
    closeDeviceRsaMemory()
    const afterCorrupt = await ensureDeviceRsa()
    expect(afterCorrupt.publicKeyPem).not.toBe(afterExpiry.publicKeyPem)
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).not.toBe('not-json')
  }, 120_000)

  it('vault 不可用 → fail-closed（storage-unavailable），不重新 keygen、不删旧记录；恢复后可读回同一把 key', async () => {
    const env = installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)
    const first = await ensureDeviceRsa()

    // 模拟 wx 文件系统不可用（vault 读 keyring 失败）：不能当成“损坏”换 key。
    // 用同一份 map / files 重新 stub（只把 fs / random 拿掉），模拟“存储还在、fs 坏了”。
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
      name: 'DeviceRsaError',
      code: 'storage-unavailable',
    })
    expect(getDeviceRsaStatus()).toBe('error')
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

    resetDeviceRsa()
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).toBeNull()
    expect(getDeviceRsaStatus()).toBe('idle')

    const next = await ensureDeviceRsa()
    expect(next.publicKeyPem).not.toBe(first.publicKeyPem)
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).not.toBeNull()
  }, 90_000)

  it('随机池不可用 → random-unavailable（fail-closed，不生成弱 key、不落盘）', async () => {
    const env = installWxStub({ random: false })
    resetStorageState()

    // 随机源缺失时 vault 本身也起不来 → 先走 storage-unavailable（同样 fail-closed）。
    await expect(ensureDeviceRsa()).rejects.toMatchObject({
      name: 'DeviceRsaError',
      code: 'storage-unavailable',
    })
    expect(env.map.has(DEVICE_RSA_STORAGE_KEY)).toBe(false)
    await expect(fillDeviceRandomBytes(16)).rejects.toBeInstanceOf(DeviceRsaError)

    // keygen 随机池不可用（vault 已就绪后的换钥）：不生成弱 key、不落盘。
    installWxStub()
    resetStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)
    await ensureDeviceRsa()
    resetDeviceRsa()
    delete (globalThis as { wx?: { getRandomValues?: unknown } }).wx?.getRandomValues
    await expect(ensureDeviceRsa()).rejects.toMatchObject({
      name: 'DeviceRsaError',
      code: 'random-unavailable',
    })
    expect(wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)).toBeNull()
  }, 60_000)

  it('fillDeviceRandomBytes：CSPRNG 输出非全零（wx.getRandomValues 路径）；导出常量一致', async () => {
    const env = installWxStub()
    resetDeviceRsaModuleForTests()
    const bytes = await fillDeviceRandomBytes(16)
    expect(bytes).toHaveLength(16)
    expect(bytes.some((byte) => byte !== 0)).toBe(true)
    expect(env.randomLengths.length).toBeGreaterThan(0)
    expect(STORAGE_KEY_EXPORT).toBe(DEVICE_RSA_STORAGE_KEY)
  })
})
