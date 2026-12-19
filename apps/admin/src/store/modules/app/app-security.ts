import type { AxiosRequestConfig } from 'axios'
import type { Ref } from 'vue'
import type { IStoreApp } from '@/store/types'
import { enhancedAesGcmLocalStorage } from '@walnut/client/persistent/enhance/index'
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
import { getCurrentInstance, ref } from 'vue'
import { rsaPublicKeyAPI } from '@/api/security/rsa'
import { signAesKeyAPI, signInitialAPI } from '@/api/security/sign'
import { AppConstRequestHeaders } from '@/const/app'
import { AppConstPersistKey } from '@/const/persistent'
import { migrateLegacySessionKeyStorage } from '@/store/modules/app/session-key-storage'
import { fetchSignAesKeyPayload } from '@/store/modules/app/sign-aes-key-recovery'
import { setSessionMarker } from '@/store/modules/user/session-marker'
import { AxiosQsParamsSerializer } from '@/utils/http/params'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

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

    // RSA 两字段经 `enhancedAesGcmLocalStorage(true)` 落到 storage-sdk Web vault：新装 non-extractable
    // keyring + v2；旧装首读把 `aes-gcm-master` 密文迁移成 v2 并删旧 key。PEM 形状 / 30 天 TTL / 字段名不变。
    ;[clientRsaPubKeyStorage, clientRsaPrivKeyStorage, sessionKeyStorage] = await Promise.all([
      useAppStorageAsync(AppConstPersistKey.RSA_PUBLIC_KEY, '', {
        expire: 30 * 24 * 60 * 60 * 1000,
        storage: enhancedAesGcmLocalStorage(true),
      }),
      useAppStorageAsync(AppConstPersistKey.RSA_PRIVATE_KEY, '', {
        expire: 30 * 24 * 60 * 60 * 1000,
        storage: enhancedAesGcmLocalStorage(true),
      }),
      // 3A：sessionKey 只存 sessionStorage（同标签页刷新可恢复，关标签页即消失），
      // TTL 仍是 24h 滑动。**不要**换回 localStorage。
      useAppStorageAsync(AppConstPersistKey.AUTH_SESSION_KEY, '', {
        expire: 24 * 60 * 60 * 1000,
        ttlMode: 'sliding',
        storage: asyncSessionStorage,
      }),
    ])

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
    await appStoreSecurity.getSignAesKey()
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

    getClientRsaPubKey(state) {
      return state.clientRsaPubKey!
    },

    getClientPrivKey(state) {
      return state.clientRsaPrivKey!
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

    async sendRsaPubKeyToServer(force: boolean) {
      // call handshake API to save rsa pub key in backend redis
      await signInitialAPI(this.getClientRsaPubKey, force)
    },

    async setupSign() {
      if (!this.getClientPrivKey || !this.getClientRsaPubKey) {
        // setup RSA key pair（SDK 生成 2048-bit RSA-OAEP-SHA256 并导出既有 PEM 记录形状）
        const keyPair = await generateRsaOaepKeyPairPem()
        this.clientRsaPrivKey = keyPair.privateKey
        this.clientRsaPubKey = keyPair.publicKey

        await this.sendRsaPubKeyToServer(false)
      }

      if (!this.getSignAesSecretKey) {
        await this.getSignAesKey()
      }
    },

    async getSignAesKey() {
      // 响应解密失败（服务端缓存的客户端 RSA 公钥与本机私钥不匹配）按「aesKey 为空」
      // 处理：沿用下面的 force 重登记公钥自愈。其它错误（网络 / 业务码）继续抛出。
      const payload = await fetchSignAesKeyPayload(signAesKeyAPI)
      const aesKey = payload?.aesKey
      const hkdfInfo = payload?.hkdfInfo
      if (!aesKey) {
        // if logic go here, is mostly like user has a new rsa pair key that does not match ths rsa pub key in backend redis
        // we need to call initial rsa pub key again to update the rsa pub key in backend redis
        await SingletonPromiseRsaPubKeyOutDated()
        return null
      }
      this.signAesSecretKey = aesKey
      this.signHKDFInfo = hkdfInfo!
      return aesKey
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
