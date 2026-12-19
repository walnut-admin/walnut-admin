/**
 * 兼容转发：`app.functional.role.defaultRole` 写入判据已下沉到 `@walnut-server/system`
 * （app-domain 的 setting 写通道/回收站恢复与 auth 的 Policy Center 策略更新共用同一口径）。
 * 保留本模块导出路径，避免既有测试 / 消费方 import 断裂。
 */
export {
  assertDefaultRoleAssignable,
  isSafeDefaultRoleId,
  parseDefaultRoleFromSettingValue,
} from '@walnut-server/system'
