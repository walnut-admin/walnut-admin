import type { P256Provider } from '@walnut/crypto-sdk/p256-purejs'
import type {
  SessionKeyRevokeResult,
  SessionKeyRotateResult,
  SessionKeySignedHeaders,
  SessionKeySignInput,
} from '@walnut/session-key-sdk'
import type {
  MiniAppSessionKeyController,
  MiniAppSignVersionFallbackContext,
  SessionKeyLoginOutcome,
} from './session-key-controller'
import type { MiniAppSessionKeyHttp } from './session-key-transport'
import {
  createPureJsP256Provider,
  PURE_JS_P256_SIGN_RANDOM_BYTES,
} from '@walnut/crypto-sdk/p256-purejs'
import { SessionKeyError } from '@walnut/session-key-sdk'
import { clearAuthSession, getCurrentSessionSid } from '@/api/auth-token'
import { onAuthSessionClearing } from '@/api/session-events'
import { getMiniAppAuthClient } from '@/http/business/auth-client'
import { getDeviceRandomSource } from '@/utils/device-rsa'
import { createMiniAppSessionKeyController } from './session-key-controller'
import { createMiniAppSessionKeyStore } from './session-key-store'
import { createMiniAppSessionKeyTransport } from './session-key-transport'

/**
 * 小程序 Sign v3 组合根（单例）：pure-JS P-256 + 封存槽 + HTTP transport + 生命周期。
 * RNG 复用设备 RSA 的 wx 同步随机池（`getDeviceRandomSource`；耗尽 / 缺失 fail-closed，绝不 Math.random）。
 * 私钥经 noble 句柄只在内存；写盘前导出 JWK 交 `wxEncryptedStorage`（AES-GCM + AAD），冷启动导入复原。
 * 诚实边界：小程序无 non-extractable / OS Keystore，JS 内存标量可导出；封存槽只防 storage 快照。
 * 生命周期：会话清除 → 按旧 sid 清本地 key；40127 / 非 fresh / 丢钥 → 清 key + 清会话重登。
 */

/** 签名前从共享池预留：16B nonce + 128B noble sign 余量（provider 自己还会 ensureCapacity(128)）。 */
export const MINIAPP_SESSION_KEY_SIGN_RANDOM_BYTES = PURE_JS_P256_SIGN_RANDOM_BYTES + 32
/** 客户端版本偏好：当前只有 auto（按服务端 `status.signVersions.recommended` 选；40129 仅 auto 可回退）。 */
export const MINIAPP_SIGN_VERSION_PREFERENCE = 'auto' as const

let configuredHttp: MiniAppSessionKeyHttp | null = null
let overrideController: MiniAppSessionKeyController | null = null
let defaultController: MiniAppSessionKeyController | null = null
let sharedProvider: P256Provider | null = null
let sharedStore: ReturnType<typeof createMiniAppSessionKeyStore> | null = null

function getSharedProvider(): P256Provider {
  sharedProvider ??= createPureJsP256Provider({
    random: {
      ensureCapacity: (needed: number) => getDeviceRandomSource().ensureCapacity(needed),
      fillRandom: (target: Uint8Array) => getDeviceRandomSource().fillRandom(target),
    },
  })
  return sharedProvider
}

/** 组合根（`http/business/layer.ts`）注入同一 axios 实例的 HTTP 通道。 */
export function configureMiniAppSessionKeyHttp(http: MiniAppSessionKeyHttp): void {
  configuredHttp = http
}

async function defaultReloginRequired(): Promise<void> {
  // 清本地 key 后清 auth 会话（auth-sdk 递增 version / 清签名材料 / 发 session:cleared →
  // 端侧事件桥接会 reLaunch 回登录页）。失败退化为直接清本地。
  try {
    await getMiniAppAuthClient().clearSession('session-key-revoked')
  } catch {
    try {
      clearAuthSession()
    } catch {
      // 最坏情况：会话清不掉也由下一次请求的 401 / 登录覆盖。
    }
  }
}

function buildDefaultController(): MiniAppSessionKeyController {
  const provider = getSharedProvider()
  sharedStore ??= createMiniAppSessionKeyStore({ provider })
  // 生命周期预签（rotate / revoke）走 store 基准 active 记录 + `sign:'none'`，不经 manager signer
  // → 避免 rotate 持 sid 锁时 signer 的 reconcile 重入同锁死锁（V3R-02）。
  let built: MiniAppSessionKeyController | null = null
  const transport = createMiniAppSessionKeyTransport(
    async (config) => {
      if (configuredHttp === null) {
        throw new Error('[miniapp] session-key http transport is not configured')
      }
      return await configuredHttp(config)
    },
    {
      lifecycle: {
        signLifecycle: async (input) =>
          built === null ? null : await built.signLifecycleRequest(input),
      },
    },
  )
  built = createMiniAppSessionKeyController({
    provider,
    store: sharedStore,
    transport,
    getSid: getCurrentSessionSid,
    randomBytes: (length: number) => {
      const bytes = new Uint8Array(length)
      getDeviceRandomSource().fillRandom(bytes)
      return bytes
    },
    onReloginRequired: () => defaultReloginRequired(),
  })
  return built
}

/** 当前组合根控制器（单例；测试可用 `setMiniAppSessionKeyControllerForTests` 替换）。 */
export function getMiniAppSessionKeyController(): MiniAppSessionKeyController {
  if (overrideController !== null) return overrideController
  defaultController ??= buildDefaultController()
  return defaultController
}

/** 测试用：注入替身控制器（真实纯 JS provider + 内存 store + 假 transport）；传 null 恢复默认。 */
export function setMiniAppSessionKeyControllerForTests(
  controller: MiniAppSessionKeyController | null,
): void {
  overrideController = controller
}

/** 测试用：丢弃单例（下一次访问重建）。 */
export function resetMiniAppSessionKeyForTests(): void {
  overrideController = null
  defaultController = null
}

/**
 * 登录 / MFA 完成后的会话密钥收口（永不抛；按 outcome 分流）。
 * 页面：`active` / `v2` 正常进首页；`relogin-required` 时 auth 会话已被清，留在 / 回到登录页。
 */
export function ensureMiniAppSessionKeyAfterLogin(): Promise<SessionKeyLoginOutcome> {
  return getMiniAppSessionKeyController().ensureAfterLogin()
}

/**
 * 等待在途的登录 ensure（无在途 → 立即返回）。请求 signer 在「刚登录、key 尚未落盘」的窗口
 * 用它避免把 `session:login` 触发的首个业务请求抢签成 v2。
 */
export function awaitMiniAppSessionKeyLoginEnsure(): Promise<void> {
  return getMiniAppSessionKeyController().waitForPendingLoginEnsure()
}

/** 40125 `sessionKeyHeal.ensure()`：幂等登记；失败抛（runtime 落 40125 错误）。 */
export function healMiniAppSessionKey(): Promise<void> {
  return getMiniAppSessionKeyController().heal()
}

/**
 * `signVersionFallback.fallbackToV2(context)`：40129 需 status 确认 recommended=2 / mode=off；
 * v3 40112（旧服务端）在 status 探针失败时也粘性切 v2；required / 不接受 v2 → false。
 */
export function fallbackMiniAppSignVersionToV2(
  context?: MiniAppSignVersionFallbackContext,
): Promise<boolean> {
  return getMiniAppSessionKeyController().fallbackToV2(context)
}

/** 当前 sid 的版本选择（未记录 → undefined；调用方冷启动按「本地有 active key 即 v3」）。 */
export function resolveMiniAppSignVersion(sid: string): 2 | 3 | undefined {
  return getMiniAppSessionKeyController().resolveSignVersion(sid)
}

/** 本地 active kid（无 / pending → null；损坏 → 抛 `key-lost`）。 */
export function getMiniAppSessionKeyActiveKid(sid: string): Promise<string | null> {
  return getMiniAppSessionKeyController().getActiveKid(sid)
}

/**
 * 用本地 active P-256 key 生成 v3 请求头（`X-Sign-Version: 3` / `v3.<kid>.<sig>` /
 * `X-Timestamp` / `X-Nonce`，有 ticket 时带 `X-Sign-Ticket`）。签名前把共享随机池补到足够容量，
 * 池不可用 → `random-unavailable`（不落 v2、不静默降级）。
 */
export async function signMiniAppV3Request(
  sid: string,
  input: SessionKeySignInput,
): Promise<SessionKeySignedHeaders> {
  try {
    await getDeviceRandomSource().ensureCapacity(MINIAPP_SESSION_KEY_SIGN_RANDOM_BYTES)
  } catch {
    throw new SessionKeyError(
      'random-unavailable',
      '[miniapp] wx random pool unavailable for session-key signing',
      { operation: 'sign', reason: 'rng-pool-unavailable', retryable: true },
    )
  }
  return getMiniAppSessionKeyController().signRequest(sid, input)
}

/** 丢钥 / 记录损坏 / 被撤销 / 40127 → 清本地 key 并交给会话层重登。 */
export function terminateMiniAppSessionKeyForRelogin(sid: string, reason: string): Promise<void> {
  return getMiniAppSessionKeyController().terminateForRelogin(sid, reason)
}

/**
 * 显式撤销当前会话 key（安全事件 / 主动清钥；「revoke 模式」）：`DELETE /auth/session-key`
 * （正常签名请求）→ 服务端标 revoked + 清本地 + tombstone；调用方随后应清会话重登。
 * 普通登出走 `clearAuthSession` → 本地清理（signout 撤会话，key 随会话失效），不额外发签名请求。
 */
export function revokeMiniAppSessionKey(): Promise<SessionKeyRevokeResult> {
  return getMiniAppSessionKeyController().revoke()
}

/** 主动轮换当前会话 key（无 UI 调用；`manager.rotate`，预签 + 宽限由 SDK / server 负责）。 */
export function rotateMiniAppSessionKey(): Promise<SessionKeyRotateResult> {
  return getMiniAppSessionKeyController().rotate()
}

// 会话清除（登出 / 换会话 / 40127 终态）→ 按旧 sid 清本地封存 key（auth-token 清 AT 之前广播）。
onAuthSessionClearing((previousSid) => {
  getMiniAppSessionKeyController().enqueueSessionCleared(previousSid)
})

export type {
  MiniAppSessionKeyController,
  MiniAppSignVersionFallbackContext,
  SessionKeyLoginOutcome,
}
export { createMiniAppSessionKeyController } from './session-key-controller'
export { createMiniAppSessionKeyStore } from './session-key-store'
export { createMiniAppSessionKeyTransport } from './session-key-transport'
export type { MiniAppSessionKeyHttp } from './session-key-transport'
