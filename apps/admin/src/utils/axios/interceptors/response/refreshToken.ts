import type { AxiosRequestConfig } from 'axios'
import { SingletonPromise } from '@walnut/client/queue'
import { AppCoreFn1 } from '@/core'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { setTokenHeaderWithConfig } from '../../utils'

// 队列是模块级单例（并发自愈要收敛成一次），store 则**在用到时**才解析：
// 顶层 `useAppStoreUserAuth()` 会把 store 拖进拦截器的模块求值图。
const refreshQueue = new SingletonPromise<string>()

export function SingletonPromiseRefreshToken(config: AxiosRequestConfig) {
  return refreshQueue.run(async () => {
    const userStoreAuth = useAppStoreUserAuth()
    const newAccessToken = await userStoreAuth.GetNewATWithRT()

    setTokenHeaderWithConfig(config, newAccessToken)

    // Authentication and Authorization should seperate, so when new access token is get, need to call permisison endpoint again
    await AppCoreFn1()

    return newAccessToken
  })
}
