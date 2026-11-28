import type { ResponseBase } from '@walnut/contract'
import type { AxiosResponse } from 'axios'
import { SingletonPromise } from '@walnut/client/queue'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

const capJSQueue = new SingletonPromise<string>()

export function SingletonPromiseRsaDecryptFailed(
  res: AxiosResponse<ResponseBase<{ id: string }>, any>,
) {
  return capJSQueue.run(async () => {
    // store 在用到时才解析（顶层取会把它拖进拦截器的模块求值图）
    const appStoreSecurity = useAppStoreSecurity()

    // clear server rsa pub key
    appStoreSecurity.clearServerRsaPubKey()

    const newRsaPubKey = await appStoreSecurity.getServerRsaPubKey()

    // put back original post data
    res.config.data = res.config._plainData

    return newRsaPubKey
  })
}
