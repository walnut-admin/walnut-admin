import { SingletonPromise } from '@walnut/client/queue'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

const rsaPubKeyNotFoundQueue = new SingletonPromise<void>()

export function SingletonPromiseRsaPubKeyNotFound() {
  return rsaPubKeyNotFoundQueue.run(async () => {
    // store 在用到时才解析（顶层取会把它拖进拦截器的模块求值图）
    const appStoreSecurity = useAppStoreSecurity()

    return await appStoreSecurity.sendRsaPubKeyToServer(false)
  })
}
