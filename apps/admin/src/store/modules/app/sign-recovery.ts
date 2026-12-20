/**
 * R2-B：admin / desktop「本机签名私钥丢失（IDB 被清 / 换机 / 损坏）」的恢复编排（纯函数 + 依赖注入）。
 * 服务端仍登记旧公钥而本机没有旧私钥（force 被 `previousChallenge` 拦住）时：
 * - 已登录 / 能 refresh 出 AT → `POST /security/sign/reset`（SignFree；服务端强制有效 AT +
 *   设备绑定 + 高敏验证：已有授权 / 重新登录证明直接成，否则 40119 → 用 TOTP 重试）；
 * - 登录前丢钥（无 AT）→ 无法匿名 reset → 放弃旧设备身份（新 deviceId + 签名 cookie → 首次登记）
 *   后重新登录。两条路都不清其它本地数据 / 不降级签名（绝不匿名 reset、绝不跳过旧 proof 登记）。
 */

export interface SignRecoveryDeps {
  /** 同步读当前内存 AT（空串 = 没有） */
  getAccessToken: () => string
  /** 用 RT cookie 换新 AT（SignFree 的 `/auth/refresh`） */
  refreshAccessToken: () => Promise<string>
  /** `app-security.resetSignKey`：调 reset → 首次登记 → 重取 aesKey */
  resetSignKey: (input?: { method?: 'mfa' | 'sms' | 'email'; credential?: string }) => Promise<void>
  /** 换一台新设备身份（匿名 `/system/device/initial` → 新 deviceId + 签名 cookie） */
  resetDeviceIdentity: () => Promise<void>
  /** 删本机设备 RSA 密钥对（新设备身份下首次登记会重新生成） */
  resetLocalKeyPair: () => Promise<void>
}

export type SignRecoveryStartResult =
  | { kind: 'reset-done' }
  | { kind: 'mfa-required'; availableMethods: string[] }
  | { kind: 'relogin-required' }
  | { kind: 'failed'; message: string }

function errorCodeOf(error: unknown): number | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined
}

/**
 * 启动期 sign 失败自愈判据（0.3.1）：旧 deviceId 在本地、cookie 已失效 → sign 40667 / 40605。
 * 仅当本地有旧 deviceId 或 device-id 步骤失败时允许重建设备身份；干净首次启动不触发。
 */
export function shouldRecoverBootstrapDeviceIdentity(
  error: unknown,
  hasStoredOrFailedDeviceId: boolean,
): boolean {
  if (!hasStoredOrFailedDeviceId) return false
  const code = errorCodeOf(error)
  return code === 40667 || code === 40605
}

function errorMetaOf(error: unknown): Record<string, unknown> | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const meta = (error as { meta?: unknown }).meta
  return meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : undefined
}

function availableMethodsOf(meta: Record<string, unknown> | undefined): string[] {
  const methods = meta?.availableMethods
  return Array.isArray(methods) ? methods.filter((m): m is string => typeof m === 'string') : []
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return '重置失败，请稍后重试'
}

function classifyFailure(error: unknown): SignRecoveryStartResult {
  const code = errorCodeOf(error)
  if (code === 40119) {
    return { kind: 'mfa-required', availableMethods: availableMethodsOf(errorMetaOf(error)) }
  }
  if (code === 40101 || code === 40112) {
    return { kind: 'relogin-required' }
  }
  return { kind: 'failed', message: messageOf(error) }
}

/**
 * 尝试用「已登录 AT（或 RT refresh 换来的 AT）+ 既有高敏授权」直接 reset。
 * 返回 `mfa-required` 时调用方应提示输入 TOTP，再走 `submitSignRecoveryMfa`。
 */
export async function startSignRecovery(deps: SignRecoveryDeps): Promise<SignRecoveryStartResult> {
  let accessToken = deps.getAccessToken()
  if (accessToken === '') {
    try {
      accessToken = await deps.refreshAccessToken()
    } catch {
      return { kind: 'relogin-required' }
    }
  }
  if (accessToken === '') return { kind: 'relogin-required' }

  try {
    await deps.resetSignKey({})
    return { kind: 'reset-done' }
  } catch (error) {
    return classifyFailure(error)
  }
}

/** 提交 TOTP / 备用码：`reset` 内联 `method: 'mfa'`（复用登录链同一验证内核）。 */
export async function submitSignRecoveryMfa(
  deps: SignRecoveryDeps,
  credential: string,
): Promise<SignRecoveryStartResult> {
  const code = credential.trim()
  if (code === '') return { kind: 'failed', message: '请输入验证码' }
  try {
    await deps.resetSignKey({ method: 'mfa', credential: code })
    return { kind: 'reset-done' }
  } catch (error) {
    return classifyFailure(error)
  }
}

/**
 * 登录前丢钥的唯一安全出口：放弃旧设备身份（新 deviceId + 新签名 cookie），清本机旧 keypair，
 * 下次启动按「首次登记」登记新公钥（服务端无旧公钥 → 不需要旧 proof），随后正常登录。
 * 这不是匿名 reset：旧设备上的公钥 / 会话不会被它清掉（服务端旧设备记录保留，仅不再使用）。
 */
export async function resetDeviceIdentityForSignRecovery(deps: SignRecoveryDeps): Promise<void> {
  await deps.resetDeviceIdentity()
  await deps.resetLocalKeyPair()
}
