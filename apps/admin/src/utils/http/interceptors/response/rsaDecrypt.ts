import { SingletonPromise } from '@walnut/client/queue'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

const capJSQueue = new SingletonPromise<string>()

/**
 * 40011 自愈（旧拦截器回滚路径）：清旧 RSA 公钥 → 重新握手取新公钥。
 * 旧实现写 res.config.data 不生效（重放用克隆 config）且污染共享 config → 无限 40011；
 * 现在恢复明文、清 `_encrypted`、扣 `_cryptoRetried` 由调用方在克隆 config 上完成。
 */
export function SingletonPromiseRsaDecryptFailed() {
  return capJSQueue.run(async () => {
    // store 在用到时才解析（顶层取会把它拖进拦截器的模块求值图）
    const appStoreSecurity = useAppStoreSecurity()

    // clear server rsa pub key
    appStoreSecurity.clearServerRsaPubKey()

    const newRsaPubKey = await appStoreSecurity.getServerRsaPubKey()

    return newRsaPubKey
  })
}
