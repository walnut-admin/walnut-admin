import { SingletonPromise } from '@walnut/client/queue'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

const signQueue = new SingletonPromise<string | null>()

export function SingletonPromiseSign() {
  return signQueue.run(async () => {
    // store 在用到时才解析（顶层取会把它拖进拦截器的模块求值图）
    return await useAppStoreSecurity().getSignAesKey()
  })
}
