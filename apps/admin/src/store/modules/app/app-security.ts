import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import type { Ref } from 'vue'
import type { IStoreApp } from '@/store/types'
import { getStorageKey } from '@walnut/client/persistent/shared'
import { useAppStorageAsync } from '@walnut/client/persistent/storage/async'
import { asyncSessionStorage } from '@walnut/client/persistent/storage/sessionStorage'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { isBusinessRequestError } from '@walnut/request/errors'
import { clone } from 'lodash-es'
import { defineStore } from 'pinia'
import { getCurrentInstance, ref, shallowRef } from 'vue'
import { rsaPublicKeyAPI } from '@/api/security/rsa'
import { signChallengeAPI, signInitialAPI } from '@/api/security/sign'
import { AppConstPersistKey } from '@/const/persistent'
import {
  adminDeviceKeyStore,
  getAdminDeviceIdentity,
  loadStoredAdminDeviceKeyRecord,
  toAdminSecurityError,
} from '@/store/modules/app/device-identity'
import { registerSignPublicKeyWithProof } from '@/store/modules/app/device-pop-adapter'
import { migrateLegacySessionKeyStorage } from '@/store/modules/app/session-key-storage'
import { setSessionMarker } from '@/store/modules/user/session-marker'
import {
  cleanupPreAuthKeysForDeviceChange,
  clearPreAuthKeyForCurrentDevice,
  getCurrentPreAuthDeviceId,
  loadUsablePreAuthKey,
  preparePreAuthKeyForEnrollment,
  withPreAuthKeyLock,
} from '@/utils/http/business/preauth-key'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

type StorageRef = Ref<string | null>

/**
 * 会话密钥（`sessionKey`）的持久化占位 ref：`hydrateAppSecurityStorage()` 会把
 * `useAppStorageAsync` 返回的、带写穿透 watcher 的 ref 换上来。
 *
 * 改造前这里是模块顶层 `await`：整张 import 图（含 `api/**` → `utils/http` → 拦截器）都要等
 * IndexedDB / storage 读完成后才能求值，模块图里的环全靠这层「隐式同步点」掩盖顺序问题。
 */
let sessionKeyStorage: StorageRef = ref('')
let storageHydrated = false
let storageHydration: Promise<void> | null = null

/**
 * SDK 状态（key / 签名材料）是**非响应式**的；Pinia getter 是 Vue computed，必须读一个响应式
 * 版本号才会在 SDK 状态变化后重算（否则首次读到的 `null` / `''` 会被永久缓存）。每次 SDK 操作后
 * `touchDeviceState()` 递增；getter 开头读 `deviceRevision.value`。
 */
const deviceRevision = shallowRef(0)

function touchDeviceState(): void {
  deviceRevision.value += 1
}

/**
 * 读出本 store 的持久化字段，幂等。**时序**：`setupSign()` 依赖这里先恢复 `sessionKey`；早于
 * hydrate 访问 store 会抛错（见 `requireStorageHydrated`）。设备 RSA 只把 IDB 槽位（含过期记录）
 * 载入 `@walnut/device-identity-sdk` key manager；缺失 / 损坏不在这里 keygen（仍由 setupSign 生成）。
 */
export function hydrateAppSecurityStorage() {
  storageHydration ??= (async () => {
    /**
     * 3A 一次性迁移：旧版本把 sessionKey 存在 localStorage（与 AT 同一层）。这里把它搬进
     * sessionStorage 并删掉磁盘上的旧值；sessionStorage 不可用时只删旧值（宁可要求重登，
     * 也不把签名材料继续留在 localStorage）。这是 sessionKey 存储位置迁移，与设备 RSA 无关。
     */
    migrateLegacySessionKeyStorage({
      local: localStorage,
      session: sessionStorage,
      key: getStorageKey(AppConstPersistKey.AUTH_SESSION_KEY),
      onMigrated: () => setSessionMarker(true),
    })

    // 3A：sessionKey 只存 sessionStorage（同标签页刷新可恢复，关标签页即消失），
    // TTL 仍是 24h 滑动。**不要**换回 localStorage。
    sessionKeyStorage = await useAppStorageAsync(AppConstPersistKey.AUTH_SESSION_KEY, '', {
      expire: 24 * 60 * 60 * 1000,
      ttlMode: 'sliding',
      storage: asyncSessionStorage,
    })

    // 设备 RSA：读 `rsa-key-pair-v2`（非可导出 CryptoKey）并让 SDK 载入内存；缺失 / 过期 / 损坏 →
    // 不预生成，由 setupSign 生成新 non-extractable keypair 并登记公钥；不读写任何旧 PEM 字段。
    try {
      const stored = await loadStoredAdminDeviceKeyRecord()
      if (stored !== null) await getAdminDeviceIdentity().ensureKeyPair()
    } catch {
      console.warn(
        '[app-security] device RSA v2 slot unreadable; next setup will generate a new non-extractable key pair',
      )
    }
    touchDeviceState()

    storageHydrated = true
  })()

  return storageHydration
}

/** `state()` 的前置条件（见 `hydrateAppSecurityStorage` 的注释：早于它就换密钥对） */
function requireStorageHydrated() {
  if (!storageHydrated) {
    throw new Error(
      '[app-security] 持久化状态尚未 hydrate：bootstrap 必须先 await hydrateAppSecurityStorage() 再用本 store',
    )
  }
}

/**
 * F6：`/aes-key` 40012（服务端没有本设备 RSA 公钥）。典型来源：上次启动「keypair 已落盘、
 * `initial` 尚未完成就被刷新 / 中断」→ 这次启动本地 key 仍有效、`prepareDeviceRsaKeyPairForSign`
 * 不再登记 → 首取 aesKey 命中 40012。由 `getSignAesKey` 在 SDK 队列释放后重登记一次再重取。
 */
function isRsaPubKeyNotFoundError(error: unknown): boolean {
  return isBusinessRequestError(error) && error.code === Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND
}

const useAppStoreSecurityInside = defineStore(StoreKeys.APP_SECURITY, {
  state: (): IStoreApp.Security => {
    requireStorageHydrated()

    return {
      // get from API
      serverRsaPubKey: '',
      // in memory（兼容字段：真实材料由 SDK 内存持有，getter 直读 SDK）
      signAesSecretKey: '',
      // in memory
      signHKDFInfo: '',
      // in memory only：登录时下发 / 派生的 per-session 会话加密 key（不落 storage / 日志）
      exportKey: '',
      // 1 day sliding
      sessionKey: sessionKeyStorage,
    }
  },

  getters: {
    getSeverRsaPubKey(state) {
      return state.serverRsaPubKey
    },

    /** 当前登记 / 40012 重发的公钥：只来自设备身份 SDK 的 key manager（IDB v2 槽位）。 */
    getClientRsaPubKey(): string {
      void deviceRevision.value
      return getAdminDeviceIdentity().peekKeyInfo()?.publicKeyPem || ''
    },

    /** 设备 RSA 记录视图（由 SDK 状态投影，不是第二份状态）：`CryptoKey` non-extractable。 */
    getClientRsaKeyPair(): DeviceRsaKeyPairRecord | null {
      void deviceRevision.value
      const identity = getAdminDeviceIdentity()
      const info = identity.peekKeyInfo()
      const privateKey = identity.getActivePrivateKey()
      if (info === null || privateKey === null || info.kid === undefined) return null
      return {
        v: 2,
        kid: info.kid,
        publicKeyPem: info.publicKeyPem,
        privateKey,
        createdAt: info.createdAt,
        expiresAt: info.expiresAt,
      }
    },

    /** 响应受保护字段解密的唯一私钥：SDK 活动 key 的 non-extractable CryptoKey（不再接受 PEM）。 */
    getClientResponsePrivateKey(): CryptoKey | null {
      void deviceRevision.value
      return getAdminDeviceIdentity().getActivePrivateKey()
    },

    getSignAesSecretKey(): string {
      void deviceRevision.value
      return getAdminDeviceIdentity().readSigningMaterial()?.aesKey ?? ''
    },

    getSignHKDFInfo(): string {
      void deviceRevision.value
      return getAdminDeviceIdentity().readSigningMaterial()?.hkdfInfo ?? ''
    },

    getSessionKey(state) {
      return state.sessionKey!
    },

    /** 登录时下发的会话加密 key（内存态；未登录 / 已清理时为空串）。 */
    getExportKey(state) {
      return state.exportKey
    },
  },

  actions: {
    clearServerRsaPubKey() {
      this.serverRsaPubKey = ''
    },

    clearSessionKey() {
      this.sessionKey = ''
    },

    /** 登出 / 会话清理：只清内存里的会话加密 key（不触碰其它设备级材料）。 */
    clearExportKey() {
      this.exportKey = ''
    },

    /** 40112 签名无效：丢掉旧 signKey/HKDF 材料，下一次 `getSignAesKey()` 会重新签发。 */
    clearSignAesKey() {
      getAdminDeviceIdentity().clearSigningMaterial()
      touchDeviceState()
    },

    setSessionKey(payload: string) {
      this.sessionKey = payload
    },

    /** 登录成功（或 MFA 轮换后的同会话刷新）写入会话加密 key；不落盘、不广播、不记日志。 */
    setExportKey(payload: string) {
      this.exportKey = payload
    },

    touchSessionKey() {
      const sessionKey = clone(this.getSessionKey)
      this.clearSessionKey()
      this.setSessionKey(sessionKey!)
    },

    async getServerRsaPubKey() {
      if (this.getSeverRsaPubKey) {
        return this.getSeverRsaPubKey
      }
      const resPubKey = await rsaPublicKeyAPI()
      this.serverRsaPubKey = resPubKey
      return resPubKey
    },

    /**
     * 读一次 IDB 槽位并让 SDK key manager 收敛（另一标签新建 / 重建密钥后，本页读时收敛；
     * 也在响应解密失败时重读一次）。旧 PEM 不参与；无槽位时保持当前状态。
     */
    async refreshDeviceRsaKeyPairFromStorage(): Promise<DeviceRsaKeyPairRecord | null> {
      try {
        const stored = await adminDeviceKeyStore.load()
        if (stored !== null) await getAdminDeviceIdentity().ensureKeyPair()
      } catch {
        touchDeviceState()
        return this.getClientRsaKeyPair
      }
      touchDeviceState()
      return this.getClientRsaKeyPair
    },

    /**
     * 显式重置本机设备 RSA 密钥对：删 v2 槽位并清内存 / 材料（bootstrap 错误屏「重置本机密钥」出口；
     * 下次 setupSign 会重新生成 non-extractable keypair 并登记公钥）。不动其它本机数据。
     */
    async resetDeviceRsaKeyPair(): Promise<void> {
      try {
        await getAdminDeviceIdentity().removeLocalKey()
      } finally {
        getAdminDeviceIdentity().clearSigningMaterial()
        touchDeviceState()
      }
    },

    /**
     * 新装 / 过期 / 损坏后重建的唯一路径：生成 non-extractable keypair（`extractable:false`）并
     * 写入 v2 槽位（多标签 CAS 只留一份）。生成或落盘失败**直接抛错**（fail-closed）：
     * 不再回退到可导出 PEM 私钥。
     */
    async createFreshDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord> {
      try {
        await getAdminDeviceIdentity().ensureKeyPair()
      } catch (error) {
        touchDeviceState()
        throw toAdminSecurityError(error)
      }
      touchDeviceState()
      const record = this.getClientRsaKeyPair
      if (record === null) {
        throw new Error('[app-security] 无法创建设备 RSA 密钥对')
      }
      return record
    },

    /**
     * `setupSign()` 的密钥对准备：本地已有 v2 keypair → 复用（不重复登记；服务端丢公钥时由 40012
     * 自愈重发当前公钥）；本地 TTL 到期 → SDK 旧钥 proof 续期；没有 → 生成 non-extractable
     * keypair 并登记公钥。
     */
    async prepareDeviceRsaKeyPairForSign(): Promise<void> {
      const identity = getAdminDeviceIdentity()
      if (identity.peekKeyInfo() === null) {
        await this.refreshDeviceRsaKeyPairFromStorage()
      }
      const info = identity.peekKeyInfo()
      if (info !== null) {
        if (info.expired) {
          try {
            await identity.registerKey({ force: false })
          } catch (error) {
            touchDeviceState()
            throw toAdminSecurityError(error)
          }
          touchDeviceState()
        }
        return
      }

      await this.createFreshDeviceRsaKeyPair()
      await this.sendRsaPubKeyToServer(false)
    },

    /**
     * 登记 / 重发当前客户端公钥。`force=true` 用于 `/aes-key` 解密失败：用当前公钥覆盖服务端
     * 缓存（R2 PoP：challenge → 本机私钥解 nonce → initial；首次 / force 都要求）。R2-B：覆盖
     * 不同的已登记公钥还要旧私钥 proof；自动自愈只有当前密钥（≠ 旧钥）→ `old-key-proof-unavailable`
     * （走 reset / 新设备身份，不重试空转）；计划内换钥用 `rotateDeviceRsaKeyPair()`。
     */
    async sendRsaPubKeyToServer(force: boolean) {
      const identity = getAdminDeviceIdentity()
      if (identity.peekKeyInfo() === null) {
        await this.createFreshDeviceRsaKeyPair()
      }

      try {
        await identity.registerKey({ force })
      } catch (error) {
        touchDeviceState()
        throw toAdminSecurityError(error)
      } finally {
        touchDeviceState()
      }
    },

    /**
     * pre-auth B2：登记 / 重新登记当前设备的 P-256 `pk1-` key（同一 RSA challenge/initial 的
     * `preAuthKey` 可选字段；`force=true` 走同 RSA force 幂等 / 首次 / 换钥路径）。新候选登记成功后
     * 才落盘；PoP 由 SDK `runSignInitialPop` + `popExtensions` 执行，不清已缓存的 aesKey 材料。
     */
    async ensurePreAuthKeyRegistered(options: { forceNew?: boolean } = {}): Promise<void> {
      const deviceId = getCurrentPreAuthDeviceId()
      if (deviceId === null) {
        throw new Error('[app-security] 当前没有可用的 deviceId，无法登记 pre-auth P-256 key')
      }
      const identity = getAdminDeviceIdentity()
      await withPreAuthKeyLock(deviceId, async () => {
        const handle = await preparePreAuthKeyForEnrollment({
          deviceId,
          forceNew: options.forceNew === true,
        })
        if (handle === null) {
          throw new Error('[app-security] 无法准备 pre-auth P-256 key（无 deviceId / 存储不可用）')
        }
        const info = await identity.ensureKeyPair()
        const privateKey = identity.getActivePrivateKey()
        if (privateKey === null) {
          throw new Error('[app-security] 设备 RSA 私钥不可用，无法完成 pre-auth P-256 key 登记')
        }
        await registerSignPublicKeyWithProof({
          rsaPubKey: info.publicKeyPem,
          privateKey,
          force: true,
          requestChallenge: signChallengeAPI,
          requestInitial: signInitialAPI,
          preAuthKey: {
            kid: handle.record.kid,
            spki: handle.record.spki,
            fp: handle.record.fp,
            material: handle.record.material,
            deviceId,
          },
        })
        await handle.persist()
      })
      touchDeviceState()
    },

    /**
     * 启动期（`setupSign`）best-effort 登记：本地已有可用 pre-auth key → 直接复用（0 RTT）；
     * 新装 / 升级旧装 / 过期 / 损坏 / R2-B reset 后 → 同 RSA force 幂等登记（`preAuthKey`）。
     * 失败不抛出（调用方 catch 后继续 v2；`required` 下首个请求 40125 → heal 再登记）。
     */
    async ensurePreAuthKeyEnrolledAtBoot(): Promise<void> {
      const deviceId = getCurrentPreAuthDeviceId()
      if (deviceId === null) return
      await cleanupPreAuthKeysForDeviceChange(deviceId)
      const existing = await loadUsablePreAuthKey(deviceId)
      if (existing !== null) return
      await this.ensurePreAuthKeyRegistered()
    },

    /**
     * R2-B 计划内换钥（新旧私钥都在手）：SDK `rotateKey` 生成候选 → 旧私钥解 `previousChallenge`、
     * 新私钥解 `challenge` → initial 双 proof → 服务端接受后再切本地槽位。
     * 失败时服务端缓存不动、本地仍用旧钥（不产生半换钥态）。旧钥已丢失请走 `resetSignKey`。
     */
    async rotateDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord> {
      const identity = getAdminDeviceIdentity()
      try {
        await identity.rotateKey()
      } catch (error) {
        touchDeviceState()
        throw toAdminSecurityError(error)
      } finally {
        touchDeviceState()
      }

      // pre-auth B2：RSA 换钥后旧 pk1 已被服务端清除；本地换新候选（同 RSA force 登记）。
      // 失败不使 RSA 换钥回滚（服务端已完成）；下次启动 / 40125 heal 会再次登记。
      try {
        await clearPreAuthKeyForCurrentDevice()
        await this.ensurePreAuthKeyRegistered({ forceNew: true })
      } catch (error) {
        console.warn(
          '[app-security] RSA 已换钥但 pre-auth P-256 key 换新失败；将在下次启动 / 40125 时重新登记',
          error,
        )
      }

      const record = this.getClientRsaKeyPair
      if (record === null) {
        throw new Error('[app-security] 服务端已完成换钥但本机密钥不可用；请重新加载或重置签名密钥')
      }
      return record
    },

    /**
     * R2-B 丢钥安全重置（需已登录 AT + 高敏验证）：SDK `resetKey` → `POST /security/sign/reset`
     * 清服务端 RSA 公钥 / aesKey / sign ticket → 旧 cookie 继续有效 → 用本机当前（新）公钥走**首次登记**
     * → 重取 aesKey。缺 AT / 缺高敏验证时服务端返回 40101 / 40119（原样抛出，由调用方引导）。
     */
    async resetSignKey(
      input: { method?: 'mfa' | 'sms' | 'email'; credential?: string } = {},
    ): Promise<void> {
      try {
        await getAdminDeviceIdentity().resetKey(input)
      } catch (error) {
        touchDeviceState()
        throw toAdminSecurityError(error)
      } finally {
        touchDeviceState()
      }
      // R2-B reset 同时清掉服务端 pre-auth key：本机旧 pk1 作废，重新登记一把新 key。
      await clearPreAuthKeyForCurrentDevice()
      try {
        await this.ensurePreAuthKeyRegistered()
      } catch (error) {
        console.warn(
          '[app-security] reset 后 pre-auth P-256 key 重登记失败；将在下次启动 / 40125 时重试',
          error,
        )
      }
    },

    async setupSign() {
      await this.prepareDeviceRsaKeyPairForSign()

      if (!this.getSignAesSecretKey) {
        await this.getSignAesKey()
      }

      // pre-auth B2：设备 RSA / aesKey 就绪后 best-effort 登记设备级 P-256（`pk1-`）。
      // 不影响既有启动成败：失败继续 v2，`required` 下由 40125 → heal 重试。
      try {
        await this.ensurePreAuthKeyEnrolledAtBoot()
      } catch (error) {
        console.warn(
          '[app-security] pre-auth P-256 key 启动登记失败；暂以 v2 继续，收到 40125 再登记',
          error,
        )
      }
    },

    async getSignAesKey() {
      // SDK 负责：`/aes-key`（v1 响应信封）用活动设备私钥解包 + 明文校验；解包失败内置「强制重登记
      // 当前公钥 → 只重取一次」自愈（最多一次，不无限重试）。`ensureRegistered:false` 保留 admin
      // 旧时序：本地 key 已在 setup 就绪，正常路径只取 /aes-key，不额外做一轮 PoP。
      const identity = getAdminDeviceIdentity()
      const fetchMaterial = async (): Promise<string> =>
        (await identity.ensureSigningMaterial({ force: true, ensureRegistered: false })).aesKey
      try {
        try {
          return await fetchMaterial()
        } catch (error) {
          const mapped = toAdminSecurityError(error)
          if (!isRsaPubKeyNotFoundError(mapped)) throw mapped
          // F6：40012 = 服务端无本设备 RSA 公钥（上次 initial 被中断 / 缓存丢失）。不能交给请求层
          // recoverCrypto：那会 registerKey 排队到当前 ensureSigningMaterial 任务之后（自等待 20s）。
          // 本次任务已失败、队列已释放 → 重登记一次（force=false PoP）后只重取一次；仍失败原样抛。
          await this.sendRsaPubKeyToServer(false)
          return await fetchMaterial()
        }
      } catch (error) {
        throw toAdminSecurityError(error)
      } finally {
        touchDeviceState()
      }
    },
  },
})

const useAppStoreSecurityOutside = () => useAppStoreSecurityInside(store)

export function useAppStoreSecurity() {
  if (getCurrentInstance()) return useAppStoreSecurityInside()
  return useAppStoreSecurityOutside()
}
