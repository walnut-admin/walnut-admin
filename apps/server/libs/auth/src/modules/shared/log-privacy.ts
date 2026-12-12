/**
 * 日志标识摘要的唯一真源已下沉 `@walnut-server/utils`（mask 模块）—— `cache` / `sms`
 * 等低层 lib 也需要它，反向 import `@walnut-server/auth` 会破坏 lib 分层。
 * 本文件保留 re-export，维持 auth 内部既有的 `../log-privacy` import 面与测试路径。
 */
export { digestLogIdentifier } from '@walnut-server/utils'
