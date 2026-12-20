import type { P256PrivateKeyInput } from '@walnut/crypto-sdk/p256'
import type { SessionKeyHealPort, SignVersionFallbackPort } from '@walnut/request/types'
import type {
  SessionKeyManager,
  SessionKeySignVersions,
  SessionKeyStatus,
  SessionKeyTransportPort,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import { getSessionKeyStore } from '@walnut/client/persistent/session-key/index'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SIGN_V3_SID_PATTERN,
} from '@walnut/contract'
import { createP256Provider } from '@walnut/crypto-sdk/p256'
import { createSessionKeyManager, isSessionKeyError } from '@walnut/session-key-sdk'
import { generateNonce } from '@walnut/sign-sdk/nonce'
import { buildSignV3RequestHeaders, prepareSignV3Request } from '@walnut/sign-sdk/protocol'
import {
  sessionKeyChallengeAPI,
  sessionKeyRegisterAPI,
  sessionKeyRevokeAPI,
  sessionKeyRotateAPI,
  sessionKeyStatusAPI,
} from '@/api/auth/session-key'
import { getAccessTokenValue } from '@/store/modules/user/access-token'
import { decodeAccessTokenPayload } from '@/utils/auth/session-realm'

/**
 * admin / desktop Sign v3（每会话 P-256 / ES256）组合根（ADR 0055 / Round12）：
 * - manager（WebCrypto provider、IDB `session-key-v1:<sid>`、`/auth/session-key/*` transport、Web Locks）。
 * - 登录 / MFA 后 `prepareAdminSessionKeyAfterAuth()`：status → ensureRegistered；MFA 未完成由服务端
 *   MFA guard 拒绝（40114/40115）→ 跳过、MFA 后再试；终态清会话回登录；非终态继续 v2（40125 heal）。
 * - 40125/40129 端口；登出 best-effort revoke + 本地清；40127 仅非 rotation 终态清 key。
 * - 选版在 `session-key-signer.ts`（含 pre-auth `v3-pre`）；生命周期 rotate/challenge/revoke 由
 *   `signAdminSessionKeyLifecycleRequest` 预签（避免 rotate 持锁时 signer reconcile 死锁）。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export type AdminSessionKeyLoginOutcome = 'active' | 'skipped' | 'relogin'

/** 会话级状态（按 sid；换会话 / 清理即删）。 */
const suppressedV2Sids = new Set<string>()
const signVersionsBySid = new Map<string, SessionKeySignVersions>()
/** 未登录 v3-pre 粘性回退 v2（`SIGN_V3_MODE=off` 的 40129；页面生命周期内记住）。 */
let preAuthV3Suppressed = false
/** 40112 回退的 status 探针计数：期间 status 请求用静默 policy（旧服务端 404 不弹 toast）。 */
let quietStatusProbeCount = 0

/* -------------------------------------------------------------------------- */
/* manager 单例                                                                */
/* -------------------------------------------------------------------------- */

let managerPromise: Promise<SessionKeyManager> | null = null
let managerOverride: SessionKeyManager | null | undefined

interface WebLocksLike {
  request: <T>(name: string, callback: () => Promise<T> | T) => Promise<T>
}

/** Web Locks 跨标签互斥（可用则注入；旧浏览器 / jsdom 返回 undefined → manager 仅单实例单飞）。 */
export function createAdminSessionKeyLockPort() {
  const locks = (globalThis as { navigator?: { locks?: WebLocksLike } }).navigator?.locks
  if (!locks || typeof locks.request !== 'function') return undefined
  return {
    runExclusive: <T>(name: string, task: () => Promise<T>): Promise<T> =>
      locks.request(name, task),
  }
}

/**
 * 会话 key 生命周期请求（rotate / challenge(rotate) / revoke）的 v3 预签名：直接读 IDB 的基准
 * active 记录（忽略 rotation 候选），用共享 protocol 签头并以 `sign:'none'` 发出。不能用 manager
 * signer：`manager.rotate` 持 sid 串行锁期间 transport 再进 `manager.signRequest` 会因 `rotation`
 * 触发 reconcile 的同一把 `withSidLock` → 死锁（V3R-02 跨层测试发现）；40127/40126/40125 交回 SDK。
 */
export async function signAdminSessionKeyLifecycleRequest(input: {
  method: 'POST' | 'DELETE'
  url: string
  data?: unknown
  loadRecord?: (sid: string) => Promise<StoredSessionKey | null>
}): Promise<Record<string, string> | null> {
  const sid = readCurrentSessionKeySid()
  if (sid === null) return null
  let record: StoredSessionKey | null
  try {
    record =
      input.loadRecord !== undefined
        ? await input.loadRecord(sid)
        : await (await getSessionKeyStore()).load(sid)
  } catch {
    return null
  }
  if (record === null || (record.state ?? 'active') !== 'active') return null
  if (typeof record.kid !== 'string' || record.material === null || record.material === undefined) {
    return null
  }
  const hasBody = input.method !== 'DELETE' && input.data !== undefined
  const wireBody = hasBody ? JSON.stringify(input.data) : null
  const headers: Record<string, string> = hasBody ? { 'Content-Type': 'application/json' } : {}
  const timestamp = Date.now()
  const nonce = generateNonce()
  try {
    const prepared = prepareSignV3Request(
      { method: input.method, path: input.url, wireBody, headers },
      { timestamp, nonce, kid: record.kid, sid },
      navigator.userAgent,
    )
    const provider = createP256Provider()
    const signature = await provider.sign({
      privateKey: record.material as P256PrivateKeyInput,
      message: prepared.raw,
    })
    return { ...buildSignV3RequestHeaders(prepared, signature) }
  } catch {
    return null
  }
}

export function createAdminSessionKeyTransport(
  options: {
    /** 单测：与注入 manager 相同的 store（生产缺省 = `getSessionKeyStore()` IDB 单例）。 */
    loadRecord?: (sid: string) => Promise<StoredSessionKey | null>
  } = {},
): SessionKeyTransportPort {
  return {
    async challenge(input) {
      if (input.purpose === 'rotate') {
        const signed = await signAdminSessionKeyLifecycleRequest({
          method: 'POST',
          url: AuthRoutes.SESSION_KEY_CHALLENGE,
          data: input,
          ...(options.loadRecord === undefined ? {} : { loadRecord: options.loadRecord }),
        })
        if (signed !== null) return await sessionKeyChallengeAPI(input, signed)
      }
      return await sessionKeyChallengeAPI(input)
    },
    register: (input) => sessionKeyRegisterAPI(input),
    async rotate(input) {
      const signed = await signAdminSessionKeyLifecycleRequest({
        method: 'POST',
        url: AuthRoutes.SESSION_KEY_ROTATE,
        data: input,
        ...(options.loadRecord === undefined ? {} : { loadRecord: options.loadRecord }),
      })
      return signed === null
        ? await sessionKeyRotateAPI(input)
        : await sessionKeyRotateAPI(input, signed)
    },
    // server 返回 primitive boolean；必须严格 true 才算撤销成功（SDK 约定）。
    revoke: async () => {
      const signed = await signAdminSessionKeyLifecycleRequest({
        method: 'DELETE',
        url: AuthRoutes.SESSION_KEY,
        ...(options.loadRecord === undefined ? {} : { loadRecord: options.loadRecord }),
      })
      return (
        (await (signed === null ? sessionKeyRevokeAPI() : sessionKeyRevokeAPI(signed))) === true
      )
    },
    status: () => sessionKeyStatusAPI(quietStatusProbeCount > 0 ? { quiet: true } : {}),
  }
}

/**
 * 懒创建 manager（不在模块求值期打开 IDB / 生成 provider）：IDB / WebCrypto 不可用 →
 * reject，调用方（signer / 登录钩子）按「v2 继续 / 跳过登记」处理，不阻断登录。
 */
export function getAdminSessionKeyManager(): Promise<SessionKeyManager> {
  if (managerOverride !== undefined) {
    return managerOverride === null
      ? Promise.reject(new Error('[admin] session-key manager unavailable (test override)'))
      : Promise.resolve(managerOverride)
  }
  managerPromise ??= (async () => {
    const store = await getSessionKeyStore()
    const provider = createP256Provider()
    const locks = createAdminSessionKeyLockPort()
    return createSessionKeyManager({
      provider,
      store,
      transport: createAdminSessionKeyTransport(),
      now: () => Date.now(),
      ...(locks === undefined ? {} : { locks }),
    })
  })().catch((error: unknown) => {
    managerPromise = null
    throw error
  })
  return managerPromise
}

export async function getAdminSessionKeyManagerOrNull(): Promise<SessionKeyManager | null> {
  try {
    return await getAdminSessionKeyManager()
  } catch {
    return null
  }
}

/* -------------------------------------------------------------------------- */
/* 会话 / 状态读取                                                             */
/* -------------------------------------------------------------------------- */

/** 当前内存 AT 的 sid（32 位小写 hex）；未登录 / 旧 AT 无 sid → null。 */
export function readCurrentSessionKeySid(token?: string | null): string | null {
  let payload: ReturnType<typeof decodeAccessTokenPayload>
  try {
    payload = decodeAccessTokenPayload(token === undefined ? getAccessTokenValue() : token)
  } catch {
    return null
  }
  const sid = payload?.sid
  return typeof sid === 'string' && SIGN_V3_SID_PATTERN.test(sid) ? sid : null
}

/**
 * MFA guard 拒绝（40114 MFA Required / 40115 MFA Verify Failed）——MFA 尚未完成 / 设备待验证。
 * 客户端不能用 AT `mfaVerified`（设备信任 `isTrusted`）预判 MFA 状态（V3R-01）：先尝试 status →
 * ensureRegistered，由服务端 MFA guard 裁决；被拒 → 本次不登记，MFA 完成后
 * `ExecuteCoreFnAfterAuth` 会再次尝试（post-MFA 不可信设备此时 cache 已命中 → 可登记）。
 */
export function isMfaGateRejection(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const code = (error as { code?: unknown }).code
  return code === Code.UNAUTHORIZED_MFA_REQUIRED || code === Code.UNAUTHORIZED_MFA_VERIFY_FAILED
}

/** 本会话是否已粘性回退 v2（40129 / status 明确不支持 v3）。 */
export function isAdminV3Suppressed(sid: string): boolean {
  return suppressedV2Sids.has(sid)
}

/** 未登录 v3-pre 是否已粘性回退 v2（40129；admin 固定 auto）。 */
export function isAdminPreAuthV3Suppressed(): boolean {
  return preAuthV3Suppressed
}

export function getAdminSignVersions(sid: string): SessionKeySignVersions | null {
  return signVersionsBySid.get(sid) ?? null
}

function supportsV3(capabilities: SessionKeySignVersions): boolean {
  return (
    capabilities.mode !== 'off' &&
    Array.isArray(capabilities.accepted) &&
    capabilities.accepted.includes(3)
  )
}

function applySignVersions(sid: string, capabilities: SessionKeySignVersions): void {
  signVersionsBySid.set(sid, capabilities)
  if (supportsV3(capabilities)) suppressedV2Sids.delete(sid)
  else suppressedV2Sids.add(sid)
}

function forgetSessionKeyState(sid: string | null): void {
  if (sid !== null) {
    suppressedV2Sids.delete(sid)
    signVersionsBySid.delete(sid)
  } else {
    suppressedV2Sids.clear()
    signVersionsBySid.clear()
  }
}

/* -------------------------------------------------------------------------- */
/* 终态清理（丢失 / revoked / 非 fresh / 会话失效）                              */
/* -------------------------------------------------------------------------- */

/** 需要重登的本地 / 服务端会话 key 错误（key-lost、register 40127、已 revoked、会话失效）。 */
export function isTerminalSessionKeyError(error: unknown): boolean {
  if (!isSessionKeyError(error)) return false
  return (
    error.code === 'key-lost' ||
    error.code === 'session-revoked' ||
    error.code === 'register-rejected' ||
    error.code === 'session-invalid'
  )
}

/**
 * 清会话并回登录页：优先走 `@walnut/auth-sdk` 清理（触发我们挂的本地 key 清理），再
 * `Signout(false)` 收尾（与 40127 终态同一路径）；错误吞掉（清理必须 best-effort）。
 * 动态 import 避免 http 组合根 ↔ store 的静态环。
 */
async function forceReloginAfterSessionKeyLoss(): Promise<void> {
  try {
    const { useAppStoreUserAuth } = await import('@/store/modules/user/user-auth')
    await useAppStoreUserAuth().Signout(false)
    return
  } catch {
    // 继续尝试 auth-sdk 清理（下面兜底）
  }
  try {
    const { getAdminAuthClient } = await import('./auth-client')
    await getAdminAuthClient().clearSession('session-key-revoked')
  } catch {
    // 清理失败不抛：调用方仍返回 relogin，让路由守卫 / 下一次请求收口。
  }
}

/* -------------------------------------------------------------------------- */
/* 登录后登记                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 登录完成（含 MFA / 同 sid 换 AT）后登记会话 key：status 能力 → `ensureRegistered(sid)`。
 * 返回 `active`（v3 可用）/ `skipped`（MFA-pending、v3 off、非终态失败 → v2 继续）/
 * `relogin`（non-fresh / already_registered / key-lost / revoked → 已清会话回登录）。
 */
export async function prepareAdminSessionKeyAfterAuth(
  accessToken?: string | null,
): Promise<AdminSessionKeyLoginOutcome> {
  const token = accessToken === undefined ? getAccessTokenValue() : accessToken
  let payload: ReturnType<typeof decodeAccessTokenPayload>
  try {
    payload = decodeAccessTokenPayload(token)
  } catch {
    return 'skipped'
  }
  const sid = readCurrentSessionKeySid(token)
  if (sid === null || payload === null) return 'skipped'

  const manager = await getAdminSessionKeyManagerOrNull()
  if (manager === null) {
    console.warn('[session-key] manager unavailable; keep v2 for this login')
    return 'skipped'
  }

  try {
    const status: SessionKeyStatus = await manager.status(sid)
    applySignVersions(sid, status.signVersions)
    if (!supportsV3(status.signVersions)) return 'skipped'

    // 不可登记会话（MFA-pending 等）：status 是 MFAFree 只读端点，预检 allowed=false（fresh + state
    // none + verified cache 未命中）→ 不能继续 ensure：challenge/register 仍受 MFA guard，40115 会触发
    // 全局 MFA 路由 + profile 40115 force replace 取消 mfa 页请求（登录死锁）；MFA 后再进即登记。
    if (status.key.state === 'none' && status.registration?.allowed === false) return 'skipped'

    await manager.ensureRegistered(sid)
    suppressedV2Sids.delete(sid)
    // 清掉旧会话 / 换号遗留的本地记录（只保留当前 sid；不误删其它标签页当前会话的 key）。
    try {
      await manager.clearAllExcept(sid)
    } catch {
      // best-effort：遗留记录清理失败不阻断登录。
    }
    return 'active'
  } catch (error) {
    // 服务端 MFA guard 拒绝（MFA 未完成 / 设备待验证）：不登记、不清会话；等 MFA 完成后再进入。
    if (isMfaGateRejection(error)) return 'skipped'
    if (isTerminalSessionKeyError(error)) {
      console.warn('[session-key] registration rejected; re-login required', {
        ...(isSessionKeyError(error)
          ? { code: error.code, reason: error.reason, serverCode: error.serverCode }
          : {}),
      })
      // 40127 经请求层 terminal 已清会话；仅当会话还在（key-lost 等本地终态）时才主动清。
      if (readCurrentSessionKeySid() === sid) await forceReloginAfterSessionKeyLoss()
      return 'relogin'
    }
    if (isSessionKeyError(error) && error.code === 'sign-version-unsupported') {
      suppressedV2Sids.add(sid)
      return 'skipped'
    }
    console.warn('[session-key] registration failed (non-terminal); continue with v2', {
      ...(isSessionKeyError(error)
        ? { code: error.code, reason: error.reason, serverCode: error.serverCode }
        : {}),
    })
    return 'skipped'
  }
}

/* -------------------------------------------------------------------------- */
/* 40125 / 40129 端口                                                          */
/* -------------------------------------------------------------------------- */

/**
 * 40125 `sessionKeyHeal` 端口：ensure 当前 sid 的会话 key（幂等复用；必要时重新登记），
 * 成功后请求层重放一次（新 ts/nonce 的 v3 重签）。终态错误 → 清会话回登录后原样抛出。
 */
export function createAdminSessionKeyHealPort(): SessionKeyHealPort {
  return {
    async ensure() {
      const sid = readCurrentSessionKeySid()
      if (sid === null) {
        // 未登录 40125（preauth_key_required / v3_required）：走设备级 `pk1-` 重登记
        //（RSA PoP `/sign/challenge` + `/initial` 的 preAuthKey；不需要 AT / fresh-login），
        // 成功后解除 40129 粘性回退并让请求层重放（signer 重新签 v3-pre）。
        try {
          const { useAppStoreSecurity } = await import('@/store/modules/app/app-security')
          await useAppStoreSecurity().ensurePreAuthKeyRegistered()
          preAuthV3Suppressed = false
          return
        } catch (error) {
          throw error instanceof Error ? error : new Error('[admin] pre-auth P-256 key 登记失败')
        }
      }
      const manager = await getAdminSessionKeyManagerOrNull()
      if (manager === null) {
        throw new Error('[admin] 当前环境无法访问会话密钥存储或 WebCrypto')
      }
      try {
        await manager.ensureRegistered(sid)
        suppressedV2Sids.delete(sid)
      } catch (error) {
        if (isTerminalSessionKeyError(error)) {
          if (readCurrentSessionKeySid() === sid) await forceReloginAfterSessionKeyLoss()
        }
        throw error
      }
    },
  }
}

/**
 * 40129 `signVersionFallback` 端口：仅 `auto`（admin 固定）且服务端 status 明确
 * 仍接受 v2、非 required 时，粘性切回 v2 并允许重放一次。40129 已由服务端明确告知 v3
 * 不可用，不会形成「v3 验签失败 → 静默降级」。
 */
export async function fallbackAdminSignVersionToV2(
  context: { code?: number; meta?: Record<string, unknown> } = {},
): Promise<boolean> {
  const sid = readCurrentSessionKeySid()
  if (sid === null) {
    // 未登录 40129 只来自 `SIGN_V3_MODE=off`（服务端明确 v3 不可用）；admin 固定 auto →
    // 粘性切回匿名 v2 并允许重放一次；后续请求直接 v2（页面生命周期内不再发 v3-pre）。
    preAuthV3Suppressed = true
    return true
  }
  // V3R-06：v3/v3-pre 请求收到 40112 —— 旧服务端不识别 v3；auto 下切 v2。旧服务端可能没有
  // `/auth/session-key/status`（404/网络/业务错误）→ status 查不到也允许回退；40129 仍要求
  // status 明确 offline。
  const unsupported40112 = context.code === Code.UNAUTHORIZED_INVALID_SIGNATURE
  const manager = await getAdminSessionKeyManagerOrNull()
  if (manager === null) {
    if (unsupported40112) {
      suppressedV2Sids.add(sid)
      return true
    }
    return false
  }
  const wasSuppressed = suppressedV2Sids.has(sid)
  // status 探针本身必须走 v2：旧服务端对任何 v3 请求（含 status）都回 40112；若探针仍用 v3
  // → 再次进入 signVersionFallback → 又调 status → 递归。status 是 SignFree，v2 探测在新旧
  // 服务端都成立；探测结束若未切换/未确认则恢复原抑制状态（不把 required 误记成已回退）。
  suppressedV2Sids.add(sid)
  if (unsupported40112) quietStatusProbeCount += 1
  try {
    try {
      const status = await manager.status(sid)
      const capabilities = status.signVersions
      applySignVersions(sid, capabilities)
      if (capabilities.required === true || capabilities.mode === 'required') {
        if (!wasSuppressed) suppressedV2Sids.delete(sid)
        return false
      }
      if (!Array.isArray(capabilities.accepted) || !capabilities.accepted.includes(2)) {
        if (!wasSuppressed) suppressedV2Sids.delete(sid)
        return false
      }
      // status=prefer 时 applySignVersions 会按「支持 v3」清掉抑制；回退决定是切 v2，重新置上。
      suppressedV2Sids.add(sid)
      return true
    } catch {
      if (unsupported40112) {
        return true
      }
      if (!wasSuppressed) suppressedV2Sids.delete(sid)
      return false
    }
  } finally {
    if (unsupported40112) quietStatusProbeCount -= 1
  }
}

export function createAdminSignVersionFallbackPort(): SignVersionFallbackPort {
  return { fallbackToV2: (context) => fallbackAdminSignVersionToV2(context) }
}

export function createAdminSessionKeyPorts(): {
  sessionKeyHeal: SessionKeyHealPort
  signVersionFallback: SignVersionFallbackPort
} {
  return {
    sessionKeyHeal: createAdminSessionKeyHealPort(),
    signVersionFallback: createAdminSignVersionFallbackPort(),
  }
}

/* -------------------------------------------------------------------------- */
/* 登出 / 会话清理                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 普通登出前的 best-effort revoke：`manager.revoke(sid)`（`DELETE /auth/session-key`，正常签名链）。
 * 失败忽略；随后一定本地 `clear(sid)`（erase handle / 状态），绝不因撤销网络失败阻断登出。
 * 该请求的 `_walnut` 策略已收窄（endSession:'none' / heal off / notify none），避免嵌套
 * `endSession → clearSession → Signout(false)` 与正在进行的 Signout 单飞互等。
 */
export async function revokeAndClearAdminSessionKey(): Promise<void> {
  const sid = readCurrentSessionKeySid()
  if (sid === null) {
    forgetSessionKeyState(null)
    return
  }
  const manager = await getAdminSessionKeyManagerOrNull()
  if (manager !== null) {
    try {
      await manager.revoke(sid)
    } catch {
      // best-effort：撤销失败（网络 / 已撤销 / 非 fresh 等）不影响本地清理与登出。
    }
    try {
      await manager.clear(sid)
    } catch {
      // 本地清理失败也必须继续登出；下一次登录 / 清理会再次尝试（丢失按 key-lost → 重登）。
    }
  }
  forgetSessionKeyState(sid)
}

/**
 * 会话结束（40127 terminal / peer 登出 / clearSession）时的本地清理：只清本地 key + 状态，
 * 不发网络请求（服务端会话已结束或由发起端负责）。`sid` 未知时（AT 已清）清所有。
 */
export async function clearAdminSessionKeyAfterSessionEnd(sid?: string | null): Promise<void> {
  const targetSid = sid === undefined ? readCurrentSessionKeySid() : sid
  const manager = await getAdminSessionKeyManagerOrNull()
  if (manager !== null) {
    try {
      if (targetSid === null) await manager.clearAll()
      else await manager.clear(targetSid)
    } catch {
      // best-effort：管理器不可用时也清理内存状态。
    }
  }
  forgetSessionKeyState(targetSid)
}

/* -------------------------------------------------------------------------- */
/* 测试辅助                                                                    */
/* -------------------------------------------------------------------------- */

/** 单测：替换 manager（null = 强制不可用 / 走 v2 分支；undefined = 恢复真实懒单例）。 */
export function setAdminSessionKeyManagerForTests(
  manager: SessionKeyManager | null | undefined,
): void {
  managerOverride = manager
}

/** 单测：复位 manager 单例 / 会话级状态（生产代码不要调用）。 */
export function resetAdminSessionKeyRuntimeForTests(): void {
  managerOverride = undefined
  managerPromise = null
  suppressedV2Sids.clear()
  signVersionsBySid.clear()
  preAuthV3Suppressed = false
}
