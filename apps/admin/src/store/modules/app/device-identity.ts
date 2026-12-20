import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import type {
  DeviceHandshakeTransport,
  DeviceIdentity,
  DeviceKeyStorePort,
  DeviceResetInput,
  DeviceRsaKeyRecord,
} from '@walnut/device-identity-sdk'
import type { SignInitialAPIInput } from '@/api/security/sign'
import type { IStoreApp } from '@/store/types'
import {
  DeviceRsaKeyPairError,
  getDeviceRsaKeyPairStore,
  isDeviceRsaKeyPairError,
} from '@walnut/client/persistent/rsa-keypair/index'
import {
  createDeviceIdentity,
  createWebCryptoDeviceKeyCryptoPort,
  isDeviceIdentityError,
} from '@walnut/device-identity-sdk'
import { signAesKeyAPI, signChallengeAPI, signInitialAPI, signResetAPI } from '@/api/security/sign'
import { initialDeviceAPI } from '@/api/system/device'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import { toSignInitialProofError } from '@/store/modules/app/device-pop-adapter'

/**
 * admin / desktop 设备身份组合根：`@walnut/device-identity-sdk` 唯一实例 + admin adapter
 * （**不是**第二套状态机）。SDK 拥有 Device ID / 设备 RSA 生命周期 / R2-B PoP / `/aes-key`
 * 解包与自愈 / 材料内存缓存与单飞；本文件只做端口：
 * - `deviceId` → `app-geo-ip` 标记 + `/system/device/initial`；`keyStore` → IDB v2 槽位
 *   （`load({ includeExpired:true })` 交 SDK 旧钥 proof 续期）；`keyCrypto` → WebCrypto 端口；
 * - `transport` → `api/security/sign.ts` 四调用；`toAdminSecurityError` → admin 旧错误面
 *   （`SignInitialProofError` 旧 code / 40119 等业务错误原样）；pre-auth 扩展走
 *   `device-pop-adapter.ts` 的 `runSignInitialPop`（不经本实例 PoP，避免清掉 aesKey 材料）。
 */

const EMPTY_GEO: IStoreApp.GeoIP['geoInfo'] = {
  countryCode: '',
  longitude: 0,
  latitude: 0,
}

let pendingRegistrationGeo: IStoreApp.GeoIP['geoInfo'] | null = null

function toSdkRecord(record: DeviceRsaKeyPairRecord): DeviceRsaKeyRecord<CryptoKey> {
  return {
    v: 1,
    kid: record.kid,
    publicKeyPem: record.publicKeyPem,
    privateKey: record.privateKey,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  }
}

function toPersistedRecord(record: DeviceRsaKeyRecord<CryptoKey>): DeviceRsaKeyPairRecord {
  if (record.kid === undefined) throw new DeviceRsaKeyPairError('corrupt')
  return {
    v: 2,
    kid: record.kid,
    publicKeyPem: record.publicKeyPem,
    privateKey: record.privateKey,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  }
}

async function resolveStore() {
  try {
    return await getDeviceRsaKeyPairStore()
  } catch (error) {
    throw error instanceof DeviceRsaKeyPairError ? error : new DeviceRsaKeyPairError('storage')
  }
}

/**
 * IDB 设备 RSA v2 槽位 → SDK `DeviceKeyStorePort<CryptoKey>`。
 * - `load`：过期记录也返回（SDK 判断 TTL 并走旧钥 proof 续期）；损坏记录清掉后返回 null；
 *   读失败原样抛（SDK 归 `store-unavailable`，不把瞬时失败当损坏）。
 * - `createIfAbsent`：延续 IDB 事务 CAS（已有则返回已有记录）。
 * - `remove(kid?)`：SDK 传 kid 时只在 kid 匹配时删除。
 */
export const adminDeviceKeyStore: DeviceKeyStorePort<CryptoKey> = {
  async load() {
    const store = await resolveStore()
    let record: DeviceRsaKeyPairRecord | null
    try {
      record = await store.load({ includeExpired: true })
    } catch (error) {
      if (isDeviceRsaKeyPairError(error) && error.code === 'corrupt') {
        try {
          await store.remove()
        } catch {
          // 损坏记录清不掉也不阻塞重建；后续写入会再次暴露存储错误（fail-closed）。
        }
        return null
      }
      throw error
    }
    return record === null ? null : toSdkRecord(record)
  },
  async createIfAbsent(candidate) {
    const store = await resolveStore()
    const stored = await store.createIfAbsent(toPersistedRecord(candidate))
    return toSdkRecord(stored)
  },
  async remove(kid) {
    const store = await resolveStore()
    await store.remove(kid)
  },
}

/** 读取当前 IDB 槽位（含已过期；不触发 keygen / 不写盘）。hydrate / 多标签收敛用。 */
export async function loadStoredAdminDeviceKeyRecord(): Promise<DeviceRsaKeyPairRecord | null> {
  const record = await adminDeviceKeyStore.load()
  if (record === null) return null
  return {
    v: 2,
    kid: record.kid ?? '',
    publicKeyPem: record.publicKeyPem,
    privateKey: record.privateKey,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  }
}

const adminDeviceIdPort = {
  read(): string | null {
    try {
      const deviceId = useAppStoreGeoIP().getDeviceId
      return typeof deviceId === 'string' && deviceId !== '' ? deviceId : null
    } catch {
      return null
    }
  },
  write(deviceId: string): void {
    const geoInfo = pendingRegistrationGeo ?? EMPTY_GEO
    pendingRegistrationGeo = null
    try {
      useAppStoreGeoIP().$patch({ deviceId, geoInfo })
    } catch {
      // 无 pinia 上下文（纯单测）时忽略；持久化由 app-geo-ip 的 storage ref watcher 负责。
    }
  },
  clear(): void {
    pendingRegistrationGeo = null
    try {
      useAppStoreGeoIP().$patch({ deviceId: null, geoInfo: { ...EMPTY_GEO } })
    } catch {
      // 同上。
    }
  },
  async register(): Promise<{ deviceId: string }> {
    const res = await initialDeviceAPI()
    pendingRegistrationGeo = {
      countryCode: res.countryCode ?? '',
      longitude: res.longitude ?? 0,
      latitude: res.latitude ?? 0,
    }
    return { deviceId: res.deviceId }
  },
}

const adminHandshakeTransport: DeviceHandshakeTransport = {
  async challenge({ rsaPubKey, force, extra }) {
    const preAuthKey =
      extra !== undefined && extra.preAuthKey !== undefined
        ? (extra.preAuthKey as Parameters<typeof signChallengeAPI>[2])
        : undefined
    // 旧路径（无 pre-auth）保持 2 参调用；pre-auth 才传第三个参数。
    return preAuthKey === undefined
      ? await signChallengeAPI(rsaPubKey, force)
      : await signChallengeAPI(rsaPubKey, force, preAuthKey)
  },
  async initial({ extra, ...core }) {
    const input: SignInitialAPIInput = {
      rsaPubKey: core.rsaPubKey,
      force: core.force,
      challengeId: core.challengeId,
      nonce: core.nonce,
      ...(core.previousNonce === undefined ? {} : { previousNonce: core.previousNonce }),
      ...(extra ?? {}),
    }
    return await signInitialAPI(input)
  },
  async aesKey() {
    return await signAesKeyAPI()
  },
  async reset(input: DeviceResetInput) {
    return await signResetAPI(input)
  },
}

/**
 * SDK `DeviceIdentityError` → admin 既有错误面：错误链里的 `SignInitialProofError` / 数字业务码
 * 原始错误（40119 reset、40099 initial 等）原样抛；旧 PoP 类别 → `SignInitialProofError`；
 * keygen / store / aesKey / rotate 失败 → app-security 旧文案；其它 → 原 typed 错误。
 */
export function toAdminSecurityError(error: unknown): unknown {
  const pop = toSignInitialProofError(error)
  if (pop !== error) return pop
  if (!isDeviceIdentityError(error)) return error
  const operation = error.operation
  if (error.code === 'material-decrypt-failed' || error.code === 'aes-key-rejected') {
    return new Error('Failed to obtain sign AES key after RSA public key re-registration')
  }
  if (error.code === 'crypto-unavailable') {
    return new Error(
      '[app-security] 无法生成不可导出的设备 RSA 密钥对（WebCrypto RSA 不可用）；已拒绝降级为可导出 PEM',
    )
  }
  if (error.code === 'store-unavailable') {
    if (operation === 'commit-key' || operation === 'rotate-key') {
      return new Error(
        '[app-security] 服务端已完成换钥但本地写入新密钥失败；请重新加载或重置签名密钥',
      )
    }
    if (operation === 'remove-key') {
      return new Error('[app-security] 无法清除本机设备 RSA 密钥对')
    }
    return new Error('[app-security] 设备 RSA 密钥对无法写入 IndexedDB；已拒绝降级为可导出 PEM')
  }
  if (error.code === 'key-unavailable' && operation === 'rotate-key') {
    return new Error(
      '[app-security] 没有可用的旧设备密钥，无法执行计划内换钥；旧钥已丢失请走安全重置',
    )
  }
  return error
}

let adminDeviceIdentity: DeviceIdentity<CryptoKey> | null = null

/**
 * 设备 RSA 密码学端口（WebCrypto `CryptoKey`，non-extractable fail-closed + v1 响应字段解包）。
 * 导出仅用于组合根的测试注入（`vi.spyOn(adminDeviceKeyCrypto, 'generateKeyPair')` 模拟 keygen 失败）。
 */
export const adminDeviceKeyCrypto = createWebCryptoDeviceKeyCryptoPort()

/**
 * 创建 admin / desktop 的 `DeviceIdentity<CryptoKey>` 实例（懒单例；组合根只创建一个）。
 * `isValidDeviceId` 缺省即 contract 真源；`hkdfInfo` 缺失时由 `sign-sdk`? 不复制缺省值——
 * admin 的 `/aes-key` 响应始终带 `hkdfInfo`（缺失会 `aes-key-rejected`，不静默造缺省）。
 */
export function getAdminDeviceIdentity(): DeviceIdentity<CryptoKey> {
  adminDeviceIdentity ??= createDeviceIdentity<CryptoKey>({
    deviceId: adminDeviceIdPort,
    keyStore: adminDeviceKeyStore,
    keyCrypto: adminDeviceKeyCrypto,
    transport: adminHandshakeTransport,
  })
  return adminDeviceIdentity
}

/** 测试用：丢弃单例（下次重建；不清 IDB / 内存 SDK 状态由调用方按需 reset）。 */
export function resetAdminDeviceIdentityForTests(): void {
  adminDeviceIdentity = null
  pendingRegistrationGeo = null
}
