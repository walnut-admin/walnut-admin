import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import type { AxiosRequestConfig } from 'axios'
import type { Ref } from 'vue'
import type { IStoreApp } from '@/store/types'
import {
  generateDeviceRsaKeyPairCandidate,
  getDeviceRsaKeyPairStore,
  isDeviceRsaKeyPairError,
} from '@walnut/client/persistent/rsa-keypair/index'
import { getStorageKey } from '@walnut/client/persistent/shared'
import { useAppStorageAsync } from '@walnut/client/persistent/storage/async'
import { asyncSessionStorage } from '@walnut/client/persistent/storage/sessionStorage'
import { SingletonPromise } from '@walnut/client/queue'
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
import { signAesKeyAPI, signChallengeAPI, signInitialAPI, signResetAPI } from '@/api/security/sign'
import { AppConstRequestHeaders } from '@/const/app'
import { AppConstPersistKey } from '@/const/persistent'
import { migrateLegacySessionKeyStorage } from '@/store/modules/app/session-key-storage'
import { fetchSignAesKeyPayload } from '@/store/modules/app/sign-aes-key-recovery'
import { registerSignPublicKeyWithProof } from '@/store/modules/app/sign-initial-pop'
import { setSessionMarker } from '@/store/modules/user/session-marker'
import { AxiosQsParamsSerializer } from '@/utils/http/params'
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
 * 设备 RSA non-extractable 槽位（`vault/keyStore` → `rsa-key-pair-v2`）的**运行时**状态。
 * 不用 Pinia state 持有：`DeviceRsaKeyPairRecord.privateKey` 是 `CryptoKey`，不能被 Vue
 * proxy 包一层；`shallowRef` 只替换整个 record 引用，且 getter 可正常追踪。
 *
 * 这是设备 RSA 私钥的**唯一来源**：没有旧 PEM 字段、没有 pending 迁移态、没有字符串私钥回退。
 */
const clientRsaKeyPairState = shallowRef<DeviceRsaKeyPairRecord | null>(null)

async function loadStoredDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord | null> {
  try {
    return await (await getDeviceRsaKeyPairStore()).load()
  } catch (error) {
    if (isDeviceRsaKeyPairError(error) && error.code === 'corrupt') {
      // 损坏的 v2 记录无法使用；清掉后由下一次 setupSign 重新生成 / 登记（错误对象不含密钥材料）。
      try {
        await (await getDeviceRsaKeyPairStore()).remove()
      } catch {
        // 清不掉也不阻塞启动；后续生成 / 写入会再次失败并让启动失败（不降级到可导出 PEM）。
      }
    }
    throw error
  }
}

/**
 * 读出本 store 的持久化字段，幂等。
 *
 * **时序**：`setupSign()`（bootstrap 的 blocking 步骤）依赖这里先恢复 `sessionKey` 与设备 RSA
 * 槽位；早于 hydrate 访问 store 会抛错（见 `requireStorageHydrated`）。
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

    // 设备 RSA：读 `rsa-key-pair-v2`（非可导出 CryptoKey）。缺失 / 过期 / 损坏 → null，
    // 由 setupSign 生成新 non-extractable keypair 并登记公钥；不读写任何旧 PEM 字段。
    clientRsaKeyPairState.value = null
    try {
      clientRsaKeyPairState.value = await loadStoredDeviceRsaKeyPair()
    } catch {
      console.warn(
        '[app-security] device RSA v2 slot unreadable; next setup will generate a new non-extractable key pair',
      )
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
      // in memory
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

    /** 当前登记 / 40012 重发的公钥：只来自 v2 槽位的公钥 PEM（服务端加密响应字段用）。 */
    getClientRsaPubKey(): string {
      return clientRsaKeyPairState.value?.publicKeyPem || ''
    },

    getClientRsaKeyPair(): DeviceRsaKeyPairRecord | null {
      return clientRsaKeyPairState.value
    },

    /** 响应受保护字段解密的唯一私钥：v2 的非可导出 CryptoKey（不再接受 PEM 字符串）。 */
    getClientResponsePrivateKey(): CryptoKey | null {
      return clientRsaKeyPairState.value?.privateKey ?? null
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
      this.signAesSecretKey = ''
      this.signHKDFInfo = ''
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
     * 读一次 IDB 新槽位并采用（另一标签新建 / 重建密钥后，本页读时收敛；也在响应解密失败时
     * 重读一次）。旧 PEM 不参与；无槽位时保持现有状态。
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
      if (!current || current.kid !== stored.kid) {
        clientRsaKeyPairState.value = stored
      }
      return clientRsaKeyPairState.value
    },

    /**
     * 显式重置本机设备 RSA 密钥对：删 v2 槽位并清内存态（bootstrap 错误屏「重置本机密钥」出口；
     * 下次 setupSign 会重新生成 non-extractable keypair 并登记公钥）。不动其它本机数据。
     */
    async resetDeviceRsaKeyPair(): Promise<void> {
      try {
        await (await getDeviceRsaKeyPairStore()).remove()
      } finally {
        clientRsaKeyPairState.value = null
        this.clearSignAesKey()
      }
    },

    /**
     * 新装 / 过期 / 损坏后重建的唯一路径：生成 non-extractable keypair（`extractable:false`）并
     * 写入 v2 槽位（多标签 CAS 只留一份）。生成或落盘失败**直接抛错**（fail-closed）：
     * 不再回退到可导出 PEM 私钥。
     */
    async createFreshDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord> {
      let candidate: DeviceRsaKeyPairRecord
      try {
        candidate = await generateDeviceRsaKeyPairCandidate()
      } catch {
        throw new Error(
          '[app-security] 无法生成不可导出的设备 RSA 密钥对（WebCrypto RSA 不可用）；已拒绝降级为可导出 PEM',
        )
      }

      let record: DeviceRsaKeyPairRecord
      try {
        record = await (await getDeviceRsaKeyPairStore()).createIfAbsent(candidate)
      } catch {
        throw new Error('[app-security] 设备 RSA 密钥对无法写入 IndexedDB；已拒绝降级为可导出 PEM')
      }

      clientRsaKeyPairState.value = record
      return record
    },

    /**
     * `setupSign()` 的密钥对准备：本地已有 v2 keypair → 复用（服务端丢公钥时由 40012 自愈
     * 重发当前公钥）；没有 → 生成 non-extractable keypair 并登记公钥。
     */
    async prepareDeviceRsaKeyPairForSign(): Promise<void> {
      await this.refreshDeviceRsaKeyPairFromStorage()
      if (clientRsaKeyPairState.value) return

      await this.createFreshDeviceRsaKeyPair()
      await this.sendRsaPubKeyToServer(false)
    },

    /**
     * 登记 / 重发当前客户端公钥。`force=true` 用于 `/aes-key` 解密失败：用当前公钥覆盖服务端
     * 缓存（R2 PoP：challenge → 本机私钥解 nonce → initial；首次 / force 都要求）。R2-B：覆盖
     * 不同的已登记公钥还要旧私钥 proof；自动自愈只有当前密钥（≠ 旧钥）→ `old-key-proof-unavailable`
     * （走 reset / 新设备身份，不重试空转）；计划内换钥用 `rotateDeviceRsaKeyPair()`。
     */
    async sendRsaPubKeyToServer(
      force: boolean,
      options: { previousPrivateKey?: CryptoKey | null } = {},
    ) {
      await this.refreshDeviceRsaKeyPairFromStorage()
      if (!clientRsaKeyPairState.value) {
        await this.createFreshDeviceRsaKeyPair()
      }

      const privateKey = this.getClientResponsePrivateKey
      if (privateKey === null) {
        throw new Error('[app-security] 设备 RSA 私钥不可用，无法完成签名初始化持有证明（PoP）')
      }

      await registerSignPublicKeyWithProof({
        rsaPubKey: this.getClientRsaPubKey,
        privateKey,
        force,
        previousPrivateKey: options.previousPrivateKey ?? null,
        requestChallenge: signChallengeAPI,
        requestInitial: signInitialAPI,
      })
    },

    /**
     * R2-B 计划内换钥（新旧私钥都在手）：生成新的 non-extractable keypair → 旧私钥解
     * `previousChallenge`、新私钥解 `challenge` → initial 双 proof → 服务端接受后再切本地槽位。
     * 失败时服务端缓存不动、本地仍用旧钥（不产生半换钥态）。旧钥已丢失请走 `resetSignKey`。
     */
    async rotateDeviceRsaKeyPair(): Promise<DeviceRsaKeyPairRecord> {
      await this.refreshDeviceRsaKeyPairFromStorage()
      const previous = clientRsaKeyPairState.value
      if (previous === null) {
        throw new Error(
          '[app-security] 没有可用的旧设备密钥，无法执行计划内换钥；旧钥已丢失请走安全重置',
        )
      }

      let candidate: DeviceRsaKeyPairRecord
      try {
        candidate = await generateDeviceRsaKeyPairCandidate()
      } catch {
        throw new Error('[app-security] 无法生成新的不可导出设备 RSA 密钥对；未改变任何状态')
      }

      await registerSignPublicKeyWithProof({
        rsaPubKey: candidate.publicKeyPem,
        privateKey: candidate.privateKey,
        previousPrivateKey: previous.privateKey,
        force: true,
        requestChallenge: signChallengeAPI,
        requestInitial: signInitialAPI,
      })

      // 服务端已接受双 proof：把本地槽位换成新钥（旧钥作废）。
      try {
        const store = await getDeviceRsaKeyPairStore()
        await store.remove(previous.kid)
        const stored = await store.createIfAbsent(candidate)
        clientRsaKeyPairState.value = stored
        this.clearSignAesKey()
        return stored
      } catch {
        throw new Error(
          '[app-security] 服务端已完成换钥但本地写入新密钥失败；请重新加载或重置签名密钥',
        )
      }
    },

    /**
     * R2-B 丢钥安全重置（需已登录 AT + 高敏验证）：`POST /security/sign/reset` 清服务端
     * RSA 公钥 / aesKey / sign ticket → 旧 cookie 继续有效 → 用本机当前（新）公钥走**首次登记**
     * → 重取 aesKey。缺 AT / 缺高敏验证时服务端返回 40101 / 40119（原样抛出，由调用方引导）。
     */
    async resetSignKey(
      input: { method?: 'mfa' | 'sms' | 'email'; credential?: string } = {},
    ): Promise<void> {
      this.clearSignAesKey()
      await signResetAPI(input)
      await this.sendRsaPubKeyToServer(false)
      await this.getSignAesKey()
    },

    async setupSign() {
      await this.prepareDeviceRsaKeyPairForSign()

      if (!this.getSignAesSecretKey) {
        await this.getSignAesKey()
      }
    },

    async getSignAesKey() {
      // 响应解密失败＝服务端缓存公钥不匹配：force 登记当前公钥后只重取一次；两次都失败抛受控错误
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
