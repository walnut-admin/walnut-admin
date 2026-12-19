import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import type { AxiosRequestConfig } from 'axios'
import type { Ref } from 'vue'
import type {
  DeviceRsaKeyPairMigrationPorts,
  DeviceRsaKeyPairMigrationResult,
  LegacyDeviceRsaKeyPair,
} from './device-rsa-keypair-migration'
import type { IStoreApp } from '@/store/types'
import type { ResponseDecryptKey } from '@/utils/http/interceptors/response/decrypt-key-override'
import { enhancedAesGcmLocalStorage } from '@walnut/client/persistent/enhance/index'
import {
  generateDeviceRsaKeyPairCandidate,
  getDeviceRsaKeyPairStore,
  isDeviceRsaKeyPairError,
  runWithDeviceRsaKeyPairLock,
} from '@walnut/client/persistent/rsa-keypair/index'
import { getStorageKey } from '@walnut/client/persistent/shared'
import { useAppStorageAsync } from '@walnut/client/persistent/storage/async'
import { asyncSessionStorage } from '@walnut/client/persistent/storage/sessionStorage'
import { SingletonPromise } from '@walnut/client/queue'
import { generateRsaOaepKeyPairPem } from '@walnut/crypto-sdk'
import {
  buildSignRaw,
  deriveAdminSignKey,
  signHmacSha256Hex,
  splitPathAndQuery,
} from '@walnut/sign-sdk'
import { generateNonce } from '@walnut/utils/nonce'
import { clone, isUndefined, omitBy } from 'lodash-es'
import { defineStore } from 'pinia'
import { getCurrentInstance, ref, shallowRef } from 'vue'
import { rsaPublicKeyAPI } from '@/api/security/rsa'
import { signAesKeyAPI, signInitialAPI } from '@/api/security/sign'
import { AppConstRequestHeaders } from '@/const/app'
import { AppConstPersistKey } from '@/const/persistent'
import { migrateLegacySessionKeyStorage } from '@/store/modules/app/session-key-storage'
import { fetchSignAesKeyPayload } from '@/store/modules/app/sign-aes-key-recovery'
import { setSessionMarker } from '@/store/modules/user/session-marker'
import { withResponseDecryptKeys } from '@/utils/http/interceptors/response/decrypt-key-override'
import { AxiosQsParamsSerializer } from '@/utils/http/params'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'
import { takeDeviceRsaKeyPairMigrationFlag } from './device-rsa-keypair-flag'
import { migrateLegacyDeviceRsaKeyPair as runLegacyDeviceRsaKeyPairMigration } from './device-rsa-keypair-migration'

type StorageRef = Ref<string | null>

/**
 * 三个持久化字段（客户端 RSA 密钥对 / 会话密钥）的 **占位 ref**：
 * `hydrateAppSecurityStorage()` 会把 `useAppStorageAsync` 返回的、带写穿透 watcher 的 ref 换上来
 * （与原实现「state 里直接放 storage ref」同一形态）。
 *
 * 改造前这里是模块顶层 `await`：整张 import 图（含 `api/**` → `utils/http` → 拦截器）都要等
 * IndexedDB + AES 读完成后才能求值，模块图里的环全靠这层「隐式同步点」掩盖顺序问题。
 */
let clientRsaPubKeyStorage: StorageRef = ref('')
let clientRsaPrivKeyStorage: StorageRef = ref('')
let sessionKeyStorage: StorageRef = ref('')

let storageHydrated = false
let storageHydration: Promise<void> | null = null

/**
 * 设备 RSA non-extractable 槽位（`vault/keyStore` → `rsa-key-pair-v2`）的**运行时**状态。
 * 不用 Pinia state 持有：`DeviceRsaKeyPairRecord.privateKey` 是 `CryptoKey`，不能被 Vue
 * proxy 包一层；`shallowRef` 只替换整个 record 引用，且 getter 可正常追踪。
 */
let vaultStorage: ReturnType<typeof enhancedAesGcmLocalStorage> | null = null
const clientRsaKeyPairState = shallowRef<DeviceRsaKeyPairRecord | null>(null)
/** 成功迁移后仍为**本页在途响应**保留的旧 PEM（只在内存；刷新页面即消失）。 */
const legacyRsaPrivateKeyFallbackState = shallowRef('')

async function loadStoredDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord | null> {
  try {
    return await (await getDeviceRsaKeyPairStore()).load()
  } catch (error) {
    if (isDeviceRsaKeyPairError(error) && error.code === 'corrupt') {
      // 损坏的 v2 记录无法使用；清掉后走旧 PEM / 新装路径。错误对象不含密钥材料。
      try {
        await (await getDeviceRsaKeyPairStore()).remove()
      } catch {
        // 清不掉也不阻塞启动；后续写槽位会再次失败并回退旧路径。
      }
    }
    throw error
  }
}

/**
 * 读出本 store 的持久化字段，幂等。
 *
 * **语义与改造前的三处模块顶层 await 完全等价**：同样的 key / 初始值 / 过期策略 / 加密存储。
 * 关键在**时机**：`setupSign()`（bootstrap 的 blocking 步骤）会先读 `getClientPrivKey` /
 */
export function hydrateAppSecurityStorage() {
  storageHydration ??= (async () => {
    /**
     * 3A 一次性迁移：旧版本把 sessionKey 存在 localStorage（与 AT 同一层）。这里把它搬进
     * sessionStorage 并删掉磁盘上的旧值；sessionStorage 不可用时只删旧值（宁可要求重登，
     * 也不把签名材料继续留在 localStorage）。
     */
    migrateLegacySessionKeyStorage({
      local: localStorage,
      session: sessionStorage,
      key: getStorageKey(AppConstPersistKey.AUTH_SESSION_KEY),
      onMigrated: () => setSessionMarker(true),
    })

    // RSA 两字段经 `enhancedAesGcmLocalStorage(true)` 落到 Web 端 storage vault（`@walnut/client` adapter + storage-sdk 核心）：新装 non-extractable
    // keyring + v2；旧装首读把 `aes-gcm-master` 密文迁移成 v2 并删旧 key。PEM 形状 / 30 天 TTL / 字段名不变。
    const secureStorage = enhancedAesGcmLocalStorage(true)
    const [rsaPubStorage, rsaPrivStorage, sessionStorageRef] = await Promise.all([
      useAppStorageAsync(AppConstPersistKey.RSA_PUBLIC_KEY, '', {
        expire: 30 * 24 * 60 * 60 * 1000,
        storage: secureStorage,
      }),
      useAppStorageAsync(AppConstPersistKey.RSA_PRIVATE_KEY, '', {
        expire: 30 * 24 * 60 * 60 * 1000,
        storage: secureStorage,
      }),
      // 3A：sessionKey 只存 sessionStorage（同标签页刷新可恢复，关标签页即消失），
      // TTL 仍是 24h 滑动。**不要**换回 localStorage。
      useAppStorageAsync(AppConstPersistKey.AUTH_SESSION_KEY, '', {
        expire: 24 * 60 * 60 * 1000,
        ttlMode: 'sliding',
        storage: asyncSessionStorage,
      }),
    ])
    clientRsaPubKeyStorage = rsaPubStorage
    clientRsaPrivKeyStorage = rsaPrivStorage
    sessionKeyStorage = sessionStorageRef
    vaultStorage = secureStorage

    // Phase B：读新 non-extractable 槽位（不升 IDB version；缺失/过期/损坏 → null）。
    legacyRsaPrivateKeyFallbackState.value = ''
    try {
      clientRsaKeyPairState.value = await loadStoredDeviceRsaKeyPair()
    } catch {
      clientRsaKeyPairState.value = null
      console.warn('[app-security] device RSA v2 slot unreadable; fallback to legacy PEM path')
    }

    // 旧 PEM 只在「v2 pending 迁移中」或「迁移成功但本页仍有在途响应」时作内存兜底；
    // 新装（无旧 PEM）不产生任何 fallback，旧 PEM 成功清理后也不再被持久化。
    const legacyPrivate = clientRsaPrivKeyStorage.value ?? ''
    if (legacyPrivate && (clientRsaPubKeyStorage.value || clientRsaKeyPairState.value)) {
      legacyRsaPrivateKeyFallbackState.value = legacyPrivate
    }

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

const rsaPubKeyOutDatedQueue = new SingletonPromise<void>()

function SingletonPromiseRsaPubKeyOutDated() {
  return rsaPubKeyOutDatedQueue.run(async () => {
    const appStoreSecurity = useAppStoreSecurity()
    await appStoreSecurity.sendRsaPubKeyToServer(true)
  })
}

const useAppStoreSecurityInside = defineStore(StoreKeys.APP_SECURITY, {
  state: (): IStoreApp.Security => {
    requireStorageHydrated()

    return {
      // get from API
      serverRsaPubKey: '',
      // 30 days
      clientRsaPubKey: clientRsaPubKeyStorage,
      // 30 days
      clientRsaPrivKey: clientRsaPrivKeyStorage,
      // in memory
      signAesSecretKey: '',
      // in memory
      signHKDFInfo: '',
      // 1 day sliding
      sessionKey: sessionKeyStorage,
    }
  },

  getters: {
    getSeverRsaPubKey(state) {
      return state.serverRsaPubKey
    },

    /** 当前用于登记 / 40012 重发的公钥：v2（active 或迁移 pending）优先，旧 PEM 兜底。 */
    getClientRsaPubKey(state) {
      return clientRsaKeyPairState.value?.publicKeyPem || state.clientRsaPubKey || ''
    },

    /** 仅旧 PEM 路径的私钥（兼容旧调用/测试）；双读请用 `getClientResponsePrivateKeys`。 */
    getClientPrivKey(state) {
      return state.clientRsaPrivKey || ''
    },

    getClientRsaKeyPair() {
      return clientRsaKeyPairState.value
    },

    /**
     * 响应解密候选私钥（按优先级）：v2 non-extractable CryptoKey → 旧 PEM 兜底。
     * 旧 PEM 来自持久化旧字段；成功迁移后旧字段被清空，仅本页在途响应仍可用内存副本。
     */
    getClientResponsePrivateKeys(state): ResponseDecryptKey[] {
      const keys: ResponseDecryptKey[] = []
      if (clientRsaKeyPairState.value) keys.push(clientRsaKeyPairState.value.privateKey)
      const legacyFallback = legacyRsaPrivateKeyFallbackState.value || state.clientRsaPrivKey || ''
      if (legacyFallback) keys.push(legacyFallback)
      return keys
    },

    getSignAesSecretKey(state) {
      return state.signAesSecretKey!
    },

    getSignHKDFInfo(state) {
      return state.signHKDFInfo!
    },

    getSessionKey(state) {
      return state.sessionKey!
    },
  },

  actions: {
    clearServerRsaPubKey() {
      this.serverRsaPubKey = ''
    },

    clearSessionKey() {
      this.sessionKey = ''
    },

    /** 40112 签名无效：丢掉旧 signKey/HKDF 材料，下一次 `getSignAesKey()` 会重新签发。 */
    clearSignAesKey() {
      this.signAesSecretKey = ''
      this.signHKDFInfo = ''
    },

    setSessionKey(payload: string) {
      this.sessionKey = payload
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
     * 读一次 IDB 新槽位并采用（另一标签完成迁移 / 新装并发首启后的读时收敛）。
     * 旧 PEM 在内存中转为 fallback，供本页在途（仍用旧公钥加密的）响应解密。
     */
    async refreshDeviceRsaKeyPairFromStorage(): Promise<DeviceRsaKeyPairRecord | null> {
      let stored: DeviceRsaKeyPairRecord | null
      try {
        stored = await loadStoredDeviceRsaKeyPair()
      } catch {
        return clientRsaKeyPairState.value
      }
      if (!stored) return clientRsaKeyPairState.value

      const current = clientRsaKeyPairState.value
      if (!current || current.kid !== stored.kid || current.status !== stored.status) {
        if (!current) {
          const legacyPrivate = this.getClientPrivKey
          if (legacyPrivate) legacyRsaPrivateKeyFallbackState.value = legacyPrivate
        }
        clientRsaKeyPairState.value = stored
      }
      return clientRsaKeyPairState.value
    },

    getLegacyDeviceRsaKeyPair(): LegacyDeviceRsaKeyPair | null {
      const publicKeyPem = this.clientRsaPubKey ?? ''
      const privateKeyPem = this.clientRsaPrivKey ?? ''
      return publicKeyPem && privateKeyPem ? { publicKeyPem, privateKeyPem } : null
    },

    /**
     * 清掉持久化的旧 PEM 字段。`keepFallback=true` 时保留内存副本（本页在途响应）；
     * 新装清理半对旧字段时用 `keepFallback=false`，不把无效旧值带进候选。
     */
    async clearLegacyRsaKeyPairStorage(options: { keepFallback?: boolean } = {}) {
      const privatePem = this.getClientPrivKey
      if (options.keepFallback !== false) {
        if (privatePem) legacyRsaPrivateKeyFallbackState.value = privatePem
      } else {
        legacyRsaPrivateKeyFallbackState.value = ''
      }

      this.clientRsaPubKey = null
      this.clientRsaPrivKey = null
      if (vaultStorage) {
        await Promise.all([
          vaultStorage.removeItem(getStorageKey(AppConstPersistKey.RSA_PUBLIC_KEY)),
          vaultStorage.removeItem(getStorageKey(AppConstPersistKey.RSA_PRIVATE_KEY)),
        ]).catch(() => undefined)
      }
    },

    /**
     * 迁移验证/回滚专用：只允许给定单把私钥解 `/security/sign/aes-key` 响应。
     * 成功则把新签发的 aesKey/hkdfInfo 写回内存。任何失败（含网络/40012）→ false。
     */
    async verifySignAesKeyWithPrivateKey(privateKey: CryptoKey | string): Promise<boolean> {
      return await withResponseDecryptKeys([privateKey], async () => {
        try {
          const payload = await fetchSignAesKeyPayload(signAesKeyAPI)
          if (!payload?.aesKey) return false
          this.signAesSecretKey = payload.aesKey
          this.signHKDFInfo = payload.hkdfInfo!
          return true
        } catch {
          return false
        }
      })
    },

    /**
     * Phase B 迁移状态机（显式开关 / pending 续完）：旧 PEM → 新 non-extractable keypair。
     * 详细顺序与回滚见 `device-rsa-keypair-migration.ts` 顶部注释。
     */
    async migrateLegacyDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairMigrationResult> {
      const ports: DeviceRsaKeyPairMigrationPorts = {
        runExclusive: runWithDeviceRsaKeyPairLock,
        readLegacy: async () => this.getLegacyDeviceRsaKeyPair(),
        readStored: async () => {
          const stored = await loadStoredDeviceRsaKeyPair()
          if (stored) {
            if (!clientRsaKeyPairState.value) {
              const legacyPrivate = this.getClientPrivKey
              if (legacyPrivate) legacyRsaPrivateKeyFallbackState.value = legacyPrivate
            }
            clientRsaKeyPairState.value = stored
          }
          return stored
        },
        createPendingCandidate: async () =>
          await generateDeviceRsaKeyPairCandidate({ status: 'pending' }),
        storePendingIfAbsent: async (candidate) => {
          const record = await (await getDeviceRsaKeyPairStore()).createIfAbsent(candidate)
          clientRsaKeyPairState.value = record
          return record
        },
        forceRegister: async (publicKeyPem) => {
          await signInitialAPI(publicKeyPem, true)
        },
        verifyPrivateKey: async (privateKey) =>
          await this.verifySignAesKeyWithPrivateKey(privateKey),
        activate: async (record, legacyPrivateKeyPem) => {
          const updated = await (await getDeviceRsaKeyPairStore()).setStatus(record.kid, 'active')
          if (!updated) throw new Error('device RSA key pair activation CAS conflict')
          clientRsaKeyPairState.value = updated
          if (legacyPrivateKeyPem) legacyRsaPrivateKeyFallbackState.value = legacyPrivateKeyPem
          await this.clearLegacyRsaKeyPairStorage({ keepFallback: true })
        },
        rollback: async (kid, legacyPrivateKeyPem) => {
          await (await getDeviceRsaKeyPairStore()).remove(kid)
          clientRsaKeyPairState.value = null
          if (legacyPrivateKeyPem) legacyRsaPrivateKeyFallbackState.value = legacyPrivateKeyPem
        },
      }
      return await runLegacyDeviceRsaKeyPairMigration(ports)
    },

    /** 新装：直接生成 non-extractable keypair 并写入 v2 槽位（多标签 CAS 只留一份）。 */
    async createFreshDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord | null> {
      try {
        const candidate = await generateDeviceRsaKeyPairCandidate({ status: 'active' })
        const record = await (await getDeviceRsaKeyPairStore()).createIfAbsent(candidate)
        clientRsaKeyPairState.value = record
        return record
      } catch {
        console.warn(
          '[app-security] device RSA v2 generation/storage failed; falling back to legacy extractable PEM',
        )
        return null
      }
    },

    /**
     * `setupSign()` 的密钥对准备：pending → 续完；active → 清残留旧 PEM；完整旧 PEM 默认不迁；
     * 都没有 → 新装 non-extractable v2（失败才回退旧 PEM）。灰度开关只对完整旧 PEM 生效。
     */
    async prepareDeviceRsaKeyPairForSign(): Promise<void> {
      if (clientRsaKeyPairState.value?.status === 'pending') {
        await this.migrateLegacyDeviceRsaKeyPair()
      }

      if (clientRsaKeyPairState.value?.status === 'active') {
        if (this.getLegacyDeviceRsaKeyPair()) {
          await this.clearLegacyRsaKeyPairStorage({ keepFallback: true })
        }
        return
      }

      const legacy = this.getLegacyDeviceRsaKeyPair()
      if (legacy && !clientRsaKeyPairState.value) {
        if (takeDeviceRsaKeyPairMigrationFlag()) {
          await this.migrateLegacyDeviceRsaKeyPair()
        }
        return
      }

      if (clientRsaKeyPairState.value) return

      const created = await this.createFreshDeviceRsaKeyPair()
      if (created) {
        // 半对/过期旧字段不能留作 fallback（旧代码在此场景会重新生成一对）。
        if (this.clientRsaPubKey || this.clientRsaPrivKey) {
          await this.clearLegacyRsaKeyPairStorage({ keepFallback: false })
        }
        if (created.status === 'pending') {
          await this.migrateLegacyDeviceRsaKeyPair()
          return
        }
        await this.sendRsaPubKeyToServer(false)
        return
      }

      // 仅当新槽位生成/持久化失败（旧浏览器 / IDB 不可用）才回退旧的可导出 PEM 生成。
      const keyPair = await generateRsaOaepKeyPairPem()
      this.clientRsaPrivKey = keyPair.privateKey
      this.clientRsaPubKey = keyPair.publicKey
      legacyRsaPrivateKeyFallbackState.value = keyPair.privateKey
      await this.sendRsaPubKeyToServer(false)
    },

    async sendRsaPubKeyToServer(force: boolean) {
      // 先读持久槽位：另一个标签可能已完成迁移；pending 时续完迁移（而不是把旧公钥 force 回去）。
      await this.refreshDeviceRsaKeyPairFromStorage()
      if (clientRsaKeyPairState.value?.status === 'pending') {
        await this.migrateLegacyDeviceRsaKeyPair()
        return
      }
      await signInitialAPI(this.getClientRsaPubKey, force)
    },

    async setupSign() {
      await this.prepareDeviceRsaKeyPairForSign()

      if (!this.getSignAesSecretKey) {
        await this.getSignAesKey()
      }
    },

    async getSignAesKey() {
      // 响应解密失败＝服务端公钥不匹配：force 当前公钥后只重取一次；两次都失败抛受控错误
      // （不在 SingletonPromise 任务内递归，避免旧实现的自我等待死锁）。
      let payload = await fetchSignAesKeyPayload(signAesKeyAPI)
      if (!payload?.aesKey) {
        await SingletonPromiseRsaPubKeyOutDated()
        payload = await fetchSignAesKeyPayload(signAesKeyAPI)
      }
      if (!payload?.aesKey) {
        throw new Error('Failed to obtain sign AES key after RSA public key re-registration')
      }
      this.signAesSecretKey = payload.aesKey
      this.signHKDFInfo = payload.hkdfInfo!
      return payload.aesKey
    },

    /**
     * 构建签名原文
     *
     * 格式: METHOD|PATH|BODY_PARAMS|timestamp=xxx|nonce=xxx|ua=xxx
     * 与服务端验证侧同一纯函数（SDK 转出 `@walnut/utils/sign-raw`，逐字节同源）。
     */
    buildSignRaw(config: AxiosRequestConfig, timestamp: number, nonce: string) {
      const ua = navigator.userAgent

      // fix request again would cause sign `config.data` error
      const bodyData = typeof config.data === 'string' ? JSON.parse(config.data) : config.data

      // need to manually put the query string params after url（与真正发出的 query 字节一致）
      const cleanParams = omitBy(config.params, isUndefined)
      const paramsStr = Object.keys(cleanParams).length ? AxiosQsParamsSerializer(cleanParams) : ''

      // config.url 理论上可能自带 query（如 logger 的 ?page=N）：先拆开，
      // 与 params 序列化结果合并，避免「path 含 ? 又拼 query」的双 ? 签名错位
      const { path: rawPath, query: urlQuery } = splitPathAndQuery(config.url!)
      const mergedQuery = [urlQuery, paramsStr].filter(Boolean).join('&')

      return buildSignRaw({
        method: config.method!,
        path: rawPath,
        query: mergedQuery || undefined,
        body: bodyData,
        timestamp,
        nonce,
        ua,
      })
    },

    /**
     * 计算单因子签名（未登录模式）
     *
     * 公式：HMAC-SHA256(raw, aesKey)
     * 纯签名原语走 `@walnut/sign-sdk`（WebCrypto 优先 / 纯 JS 回退，与服务端同口径）。
     */
    async computeSingleFactorSignature(raw: string, aesKey: string) {
      return await signHmacSha256Hex(raw, aesKey)
    },

    /**
     * 计算双因子签名（已登录）：HMAC-SHA256(raw, HKDF(sessionKeyHash, aesKey, info))。
     * 派生 + HMAC 走 `@walnut/sign-sdk`（与服务端 `deriveApiSignKey` 逐字节对齐，Node crypto 对拍）。
     */
    async computeDualFactorSignature(
      raw: string,
      sessionKey: string,
      aesKey: string,
      hkdfInfo: string,
    ) {
      // 1. 派生签名密钥
      const derivedKey = deriveAdminSignKey(sessionKey, aesKey, hkdfInfo)

      // 2. 使用派生密钥计算 HMAC
      return await signHmacSha256Hex(raw, derivedKey)
    },

    /**
     * Axios 请求拦截器：自动添加签名
     */
    async axiosReqInterceptorBuildSign(config: AxiosRequestConfig) {
      // 1. 生成时间戳和 Nonce
      const timestamp = Date.now()
      const nonce = generateNonce()
      config.headers![AppConstRequestHeaders.TIMESTAMP] = timestamp
      config.headers![AppConstRequestHeaders.NONCE] = nonce

      // 2. 构建签名原文
      const raw = this.buildSignRaw(config, timestamp, nonce)

      // 3. 获取 AES Key
      const aesKey = this.getSignAesSecretKey

      // 3.1. 如果没有 AES Key，直接返回空字符串
      if (!aesKey) {
        return ''
      }

      // 4. 判断签名模式
      const sessionKey = this.getSessionKey
      let signature: string

      if (sessionKey) {
        // 【已登录】双因子签名
        signature = await this.computeDualFactorSignature(
          raw,
          sessionKey,
          aesKey,
          this.getSignHKDFInfo,
        )
      } else {
        // 【未登录】单因子签名
        signature = await this.computeSingleFactorSignature(raw, aesKey)
      }

      return signature
    },
  },
})

const useAppStoreSecurityOutside = () => useAppStoreSecurityInside(store)

export function useAppStoreSecurity() {
  if (getCurrentInstance()) return useAppStoreSecurityInside()
  return useAppStoreSecurityOutside()
}
