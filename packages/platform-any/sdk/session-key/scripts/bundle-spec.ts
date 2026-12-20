import type { SdkBundleSpec } from '@walnut/scripts/lib/sdk-bundle'

/**
 * 本包产物命名真源（obfuscate / verify 两侧共用）。
 * 共享的 `SDK_BUNDLE_SPECS` 目前登记的是四个既有 SDK；新包的 spec 先在这里声明，后续可在
 * `@walnut/scripts/lib/sdk-bundle` 统一收编（不影响本包构建 / 验证）。
 */
export const SESSION_KEY_BUNDLE_SPEC: SdkBundleSpec = {
  package: '@walnut/session-key-sdk',
  label: 'session-key-sdk',
  basename: 'walnut-session-key-sdk',
  globalName: 'WalnutSessionKeySdk',
}
