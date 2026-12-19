import type {
  RequestDraft,
  RequestEnvPort,
  RequestTransforms,
  SignerPort,
} from '@walnut/request/types'
import type { AxiosRequestConfig } from 'axios'
import { SingletonPromise } from '@walnut/client/queue'
import { ClientType } from '@walnut/contract'
import { cloneDeep, get, isArray, set } from 'lodash-es'
import { AppConstRequestHeaders } from '@/const/app'
import { useAppStoreFingerprint } from '@/store/modules/app/app-fingerprint'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { encryptRequestValue } from '../interceptors/request/crypto'
import { decryptResponseValue } from '../interceptors/response/crypto'
import { SingletonPromiseRsaPubKeyNotFound } from '../interceptors/response/rsaPubKeyNotFound'
import { AxiosQsParamsSerializer } from '../params'

function sourceConfig(draft: RequestDraft): AxiosRequestConfig | undefined {
  return draft.source as AxiosRequestConfig | undefined
}

/**
 * admin 请求环境端口：client-type / language / fingerprint 头（顺序沿用旧 request 拦截器）。
 * 签名原文里的 query 序列化必须与真正发出的 query 字节一致 → 复用 `AxiosQsParamsSerializer`。
 */
export function createAdminEnvPort(): RequestEnvPort {
  return {
    profile: 'admin-web',
    clientType: ClientType.ADMIN_WEB,
    authTransport: 'bearer',
    language: () => useAppStoreLocale().getLocale,
    fingerprint: () => useAppStoreFingerprint().getFingerprint,
    serializeQuery: (params) => AxiosQsParamsSerializer(params),
    requestHeaders: () => ({
      // 多端身份：admin Web 固定声明 admin-web（桌面壳反代在缺失时补 admin-desktop）。
      [AppConstRequestHeaders.CLIENT_TYPE]: ClientType.ADMIN_WEB,
      [AppConstRequestHeaders.LANGUAGE]: useAppStoreLocale().getLocale,
      [AppConstRequestHeaders.FINGERPRINT]:
        useAppStoreFingerprint().axiosReqInterceptorBuildFingerprint({}),
    }),
  }
}

/**
 * admin 签名端口：包旧 `axiosReqInterceptorBuildSign(config)`（写 TIMESTAMP/NONCE 并返回签名串）。
 * 签名原文 = method | path | 加密后 body | query（url query + params，不含 afterSign 才补的 `t`）| ts | nonce | ua。
 */
export function createAdminSigner(): SignerPort {
  return {
    async sign(input) {
      const security = useAppStoreSecurity()
      const headers: Record<string, string> = { ...input.headers }
      const miniConfig = {
        method: input.method,
        url: input.url,
        params: input.params,
        data: input.body,
        headers,
      } as AxiosRequestConfig
      const signature = await security.axiosReqInterceptorBuildSign(miniConfig)

      const result: Record<string, string> = {}
      const timestamp = headers[AppConstRequestHeaders.TIMESTAMP]
      const nonce = headers[AppConstRequestHeaders.NONCE]
      if (timestamp !== undefined) result[AppConstRequestHeaders.TIMESTAMP] = String(timestamp)
      if (nonce !== undefined) result[AppConstRequestHeaders.NONCE] = String(nonce)
      // 旧实现无 AES key 时也写空串 SIGN 头；保持 wire 形态。
      result[AppConstRequestHeaders.SIGN] = signature ?? ''
      return result
    },
  }
}

/** RSA 公钥自愈单飞（40011：清旧公钥 → 重新握手取公钥；与旧 `SingletonPromiseRsaDecryptFailed` 同义）。 */
const rsaRecoverQueue = new SingletonPromise<void>()

function recoverRsaKey(): Promise<void> {
  return rsaRecoverQueue.run(async () => {
    const security = useAppStoreSecurity()
    security.clearServerRsaPubKey()
    await security.getServerRsaPubKey()
  })
}

/**
 * admin 变换：beforeSign 加密（先于签名，明文进 state.plainBody）；afterSign 补 `t`（签名之后）；
 * afterSuccess 字段解密；recoverCrypto：40011 清/重取 RSA 公钥 + **重放 state** 恢复明文并置
 * encrypted=false（下一轮用新公钥重新加密，不再改 res.config）；40012 重发公钥；都只重放一次。
 */
export function createAdminTransforms(): RequestTransforms {
  return {
    async beforeSign(draft, state) {
      const config = sourceConfig(draft)
      const keys = config?._autoEncryptRequestData
      if (!keys || state.encrypted === true) return
      // 与旧实现一致：先打标记（本轮已加密）再加密；下一轮（crypto 恢复后）会重新走这里。
      state.encrypted = true
      if (draft.data === undefined || draft.data === null || draft.data === '') return

      // 明文只存在 state（重放用的 ctx）里：不依赖 res.config / 共享 config。
      state.plainBody = cloneDeep(draft.data)
      const body = draft.data as Record<string, unknown>
      const keyList = isArray(keys) ? keys : [keys]
      for (const key of keyList) {
        const plain = get(body, key)
        // 缺键 / null / 空串都不加密（锁屏偏好在 default 模式下可不带新密码，旧条件见 request/interceptor.ts）。
        if (plain !== null && plain !== undefined && plain !== '') {
          const cipher = await encryptRequestValue(plain as string)
          set(body, key, cipher)
        }
      }
      draft.data = body
    },

    afterSign(draft) {
      const config = sourceConfig(draft)
      if (!config?._timestamp) return
      const now = Date.now()
      draft.params = draft.params ? { ...draft.params, t: now } : { t: now }
    },

    async afterSuccess(data, context) {
      const config = context.source as AxiosRequestConfig | undefined
      const keys = config?._autoDecryptResponseData as string[] | string | undefined
      if (!keys || !(Array.isArray(keys) ? keys.length : true)) return data
      const keyList = isArray(keys) ? keys : [keys]
      const decryptedData = { ...(data as Record<string, unknown>) }
      for (const key of keyList) {
        const encryptedVal = get(decryptedData, key)
        if (encryptedVal !== null) {
          const decryptedVal = await decryptResponseValue(encryptedVal as string)
          set(decryptedData, key, decryptedVal)
        }
      }
      return decryptedData
    },

    async recoverCrypto({ state, error }) {
      if (error.code === 40011) {
        // 没有明文可恢复（未走加密 / 空 body）→ 不重放，避免无限 40011。
        if (state.plainBody === undefined) return false
        await recoverRsaKey()
        // 关键：恢复的是「重放用的 state」，且标记未加密 → 下一轮 beforeSign 用新公钥重新加密
        //（旧实现改 res.config.data，而重放用的是克隆 config → 旧密文重放 → 无限 40011）。
        state.encrypted = false
        return true
      }
      if (error.code === 40012) {
        await SingletonPromiseRsaPubKeyNotFound()
        return true
      }
      return false
    },
  }
}
