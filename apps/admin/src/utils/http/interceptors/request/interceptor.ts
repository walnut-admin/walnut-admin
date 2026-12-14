import type { InternalAxiosRequestConfig } from 'axios'
import { ClientType } from '@walnut/contract'
import { cloneDeep, get, isArray, set } from 'lodash-es'
import { AppConstRequestHeaders } from '@/const/app'
import { useAppStoreFingerprint } from '@/store/modules/app/app-fingerprint'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { setTokenHeaderWithConfig } from '../../utils'
import { encryptRequestValue } from './crypto'

export async function requestInterceptors(config: InternalAxiosRequestConfig) {
  // 这四个 store 只在**真正发请求时**才需要：模块顶层取会把 store 拖进拦截器的模块求值图
  // （store → api → axios → 拦截器 → store 的环），而且顶层取值依赖「被依赖模块恰好先求值」
  // 的求值顺序（改成 store 内惰性解析后，那种侥幸不再存在）。顺序沿用改造前顶层声明的顺序，
  const userStoreAuth = useAppStoreUserAuth()
  const appStoreLocale = useAppStoreLocale()
  const appStoreSecurity = useAppStoreSecurity()
  const appStoreFingerprint = useAppStoreFingerprint()

  // custom headers
  // 多端身份：admin Web 固定声明 admin-web（服务端据此选端级策略 / 绑定 realm；
  // 桌面壳反代会在缺失时补 admin-desktop，声明头不参与请求签名原文）。
  config.headers[AppConstRequestHeaders.CLIENT_TYPE] = ClientType.ADMIN_WEB
  config.headers[AppConstRequestHeaders.LANGUAGE] = appStoreLocale.getLocale

  // fingerprint
  config.headers[AppConstRequestHeaders.FINGERPRINT] =
    appStoreFingerprint.axiosReqInterceptorBuildFingerprint(config)

  // request data encrypt（**必须在 sign 之前**，Q10 / L1 修复）
  //
  // 服务端 sign.guard 签的是 `req.body` 的**网络形态**（拦截器不在 guard 链上、解密发生在
  if (config._autoEncryptRequestData && !config._encrypted) {
    // tag this request to avoid encrypt again
    config._encrypted = true

    // we only handle request body data
    if (config.data) {
      // put original post data in _plainData
      config._plainData = cloneDeep(config.data)

      const keys = config._autoEncryptRequestData

      if (keys && (Array.isArray(keys) ? keys.length : true)) {
        const keyList = isArray(keys) ? keys : [keys]

        for (const key of keyList) {
          const plain = get(config.data, key)
          // 缺键 / null / 空串都不加密：锁屏偏好在 default 模式下可以不带新密码，
          // 旧条件只挡 null，undefined 会被 encryptRequestValue 变成「空串信封」，
          // 服务端解出 '' 后撞 DTO 的 minLen（40099）。
          if (plain !== null && plain !== undefined && plain !== '') {
            const cipher = await encryptRequestValue(plain)
            set(config.data, key, cipher)
          }
        }
      }
    }
  }

  // sign（签到的就是上面**已经加密完成**的 config.data）
  config.headers[AppConstRequestHeaders.SIGN] =
    await appStoreSecurity.axiosReqInterceptorBuildSign(config)

  // carry token
  if (userStoreAuth.getAccessToken) setTokenHeaderWithConfig(config, userStoreAuth.getAccessToken)

  // add timestamp
  if (config._timestamp) {
    if (config.params) {
      config.params = Object.assign(config.params, { t: Date.now() })
    } else {
      config.params = {
        t: Date.now(),
      }
    }
  }

  return config
}
