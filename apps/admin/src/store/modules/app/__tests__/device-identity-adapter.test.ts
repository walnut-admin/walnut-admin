import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import { webcrypto } from 'node:crypto'
import { generateDeviceRsaKeyPairCandidate } from '@walnut/client/persistent/rsa-keypair/index'
import { DeviceIdentityError } from '@walnut/device-identity-sdk'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminDeviceKeyStore, toAdminSecurityError } from '../device-identity'
import { SignInitialProofError } from '../device-pop-adapter'

/**
 * admin 设备身份 adapter 的单测（**不是**状态机测试；SDK 状态机在 device 包 80 用例）：
 * - IDB v2 槽位 ↔ SDK v1 内存合同映射（`load({ includeExpired: true })`、corrupt 清理、CAS、remove(kid)）；
 * - SDK `DeviceIdentityError` → admin 既有错误面（`SignInitialProofError` 旧 code / app-security 旧文案 /
 *   40119 等原始业务错误原样抛出）；
 * - contract 判据单一真源（`@walnut/contract` 与新包 re-export 一致）。
 */

const h = vi.hoisted(() => ({
  record: null as DeviceRsaKeyPairRecord | null,
  loadOptions: null as { includeExpired?: boolean } | null | undefined,
  corrupt: false,
  removed: [] as Array<string | undefined>,
  createCalls: 0,
}))

vi.mock('@walnut/client/persistent/rsa-keypair/index', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@walnut/client/persistent/rsa-keypair/index')>()
  return {
    ...actual,
    getDeviceRsaKeyPairStore: async () => ({
      async load(options?: { includeExpired?: boolean }) {
        h.loadOptions = options
        if (h.corrupt) throw new actual.DeviceRsaKeyPairError('corrupt')
        return h.record
      },
      async createIfAbsent(candidate: DeviceRsaKeyPairRecord) {
        h.createCalls += 1
        if (h.record === null) h.record = candidate
        return h.record
      },
      async remove(kid?: string) {
        h.removed.push(kid)
        h.record = null
        return true
      },
    }),
  }
})

let candidate: DeviceRsaKeyPairRecord

beforeAll(async () => {
  vi.stubGlobal('crypto', webcrypto)
  candidate = await generateDeviceRsaKeyPairCandidate()
})

beforeEach(() => {
  h.record = candidate
  h.loadOptions = undefined
  h.corrupt = false
  h.removed = []
  h.createCalls = 0
})

describe('adminDeviceKeyStore：IDB v2 槽位 ↔ SDK v1 记录合同', () => {
  it('load 传 includeExpired:true 并映射 v2→v1（不丢 kid / 时间戳 / 私钥句柄）', async () => {
    const record = await adminDeviceKeyStore.load()
    expect(h.loadOptions).toEqual({ includeExpired: true })
    expect(record).not.toBeNull()
    expect(record).toMatchObject({
      v: 1,
      kid: candidate.kid,
      publicKeyPem: candidate.publicKeyPem,
      createdAt: candidate.createdAt,
      expiresAt: candidate.expiresAt,
    })
    expect(record?.privateKey).toBe(candidate.privateKey)
    expect('v' in (record as object) && (record as { v: number }).v).toBe(1)
  })

  it('createIfAbsent 映射 v1→v2 写槽位并回读 v1；remove(kid) 原样透传', async () => {
    h.record = null
    const sdkRecord = {
      v: 1 as const,
      kid: 'dk1-0011223344556677',
      publicKeyPem: candidate.publicKeyPem,
      privateKey: candidate.privateKey,
      createdAt: 1_800_000_000_000,
      expiresAt: 1_800_000_000_000 + 30 * 24 * 60 * 60 * 1000,
    }
    const stored = await adminDeviceKeyStore.createIfAbsent(sdkRecord)
    expect(h.createCalls).toBe(1)
    expect(h.record).toMatchObject({
      v: 2,
      kid: sdkRecord.kid,
      publicKeyPem: sdkRecord.publicKeyPem,
      createdAt: sdkRecord.createdAt,
      expiresAt: sdkRecord.expiresAt,
    })
    expect(stored).toMatchObject({ v: 1, kid: sdkRecord.kid })
    expect(stored.privateKey).toBe(sdkRecord.privateKey)

    await adminDeviceKeyStore.remove('dk1-0011223344556677')
    expect(h.removed).toEqual(['dk1-0011223344556677'])
  })

  it('损坏记录 → 清槽位并返回 null（SDK 随后重建，不把 corrupt 当瞬时存储失败）', async () => {
    h.corrupt = true
    await expect(adminDeviceKeyStore.load()).resolves.toBeNull()
    expect(h.removed).toEqual([undefined])
  })
})

describe('toAdminSecurityError：SDK 错误 → admin 旧错误面', () => {
  it('旧钥 proof 类 → SignInitialProofError（旧 code；bootstrap / 恢复页依赖）', () => {
    const missing = toAdminSecurityError(
      new DeviceIdentityError('old-key-proof-required', undefined, {
        operation: 'register-key',
        reason: 'old-key-unavailable',
      }),
    )
    expect(missing).toBeInstanceOf(SignInitialProofError)
    expect((missing as SignInitialProofError).code).toBe('old-key-proof-unavailable')

    const prev = toAdminSecurityError(
      new DeviceIdentityError('previous-challenge-decrypt-failed', undefined, {
        operation: 'rotate-key',
      }),
    )
    expect((prev as SignInitialProofError).code).toBe('previous-challenge-decrypt-failed')

    const challenge = toAdminSecurityError(
      new DeviceIdentityError('challenge-decrypt-failed', undefined, { operation: 'register-key' }),
    )
    expect((challenge as SignInitialProofError).code).toBe('challenge-decrypt-failed')
  })

  it('原始业务码错误（40119 / 40099）与 pre-auth 扩展错误从 cause 链原样抛出', () => {
    const business = Object.assign(new Error('sensitive verification required'), {
      code: 40119,
      meta: { availableMethods: ['mfa'] },
    })
    const wrappedReset = new DeviceIdentityError('transport-failed', undefined, {
      operation: 'reset-key',
      cause: business,
    })
    expect(toAdminSecurityError(wrappedReset)).toBe(business)

    const signError = new SignInitialProofError(
      'preauth-pop-sign-failed',
      'pre-auth signing failed',
    )
    const wrappedExtension = new DeviceIdentityError('extension-failed', undefined, {
      operation: 'register-key',
      cause: new DeviceIdentityError('transport-failed', undefined, { cause: signError }),
    })
    expect(toAdminSecurityError(wrappedExtension)).toBe(signError)
  })

  it('aesKey / keygen / IDB / 换钥失败映射到 app-security 旧文案（测试与错误屏依赖）', () => {
    const aes = toAdminSecurityError(
      new DeviceIdentityError('material-decrypt-failed', undefined, {
        operation: 'ensure-signing-material',
      }),
    )
    expect((aes as Error).message).toMatch(
      /Failed to obtain sign AES key after RSA public key re-registration/,
    )

    const keygen = toAdminSecurityError(
      new DeviceIdentityError('crypto-unavailable', undefined, { operation: 'generate-key' }),
    )
    expect((keygen as Error).message).toMatch(/无法生成不可导出/)

    const persist = toAdminSecurityError(
      new DeviceIdentityError('store-unavailable', undefined, { operation: 'ensure-key' }),
    )
    expect((persist as Error).message).toMatch(/无法写入 IndexedDB/)

    const commit = toAdminSecurityError(
      new DeviceIdentityError('store-unavailable', undefined, { operation: 'commit-key' }),
    )
    expect((commit as Error).message).toMatch(/服务端已完成换钥但本地写入新密钥失败/)

    const rotateMissing = toAdminSecurityError(
      new DeviceIdentityError('key-unavailable', undefined, { operation: 'rotate-key' }),
    )
    expect((rotateMissing as Error).message).toMatch(/没有可用的旧设备密钥/)

    // 未知 SDK 错误原样返回（保留 typed DeviceIdentityError，不伪造旧 code）。
    const other = new DeviceIdentityError('initial-rejected', undefined, {
      operation: 'register-key',
    })
    expect(toAdminSecurityError(other)).toBe(other)
  })
})

describe('device id 判据上提 contract（admin 消费面）', () => {
  it('@walnut/contract 导出共享 predicate / 前缀 / 正则', async () => {
    const contract = await import('@walnut/contract')
    expect(contract.WALNUT_DEVICE_ID_PREFIX).toBe('d1_')
    expect(contract.isValidDeviceId(`d1_${'a'.repeat(32)}`)).toBe(true)
    expect(contract.isValidDeviceId('a'.repeat(64))).toBe(false)
    expect(contract.DEVICE_ID_PATTERN.test(`d1_${'0123456789abcdef'.repeat(2)}`)).toBe(true)
  })
})
