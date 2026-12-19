import { AuthRoutes, RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { clearAuthSession, getAccessToken, getRefreshToken } from './auth-token'

/**
 * 登出（app realm）。
 *
 * 服务端 `POST /auth/signout` 标了 `@CapFree('native')`：只有携带仍现役的 RT + 匹配的
 * deviceId 才能被 `isVerifiedNativeSessionRequest` 核实为原生会话、免 CAP 撤 RT。因此凭据
 * 必须在本地清态前同步快照，并作为显式请求头发出（见 `signout()` / `signoutAPI()`）。
 * 服务端失败（网络 / 端策略 / 已撤销）不阻断本地清态（best-effort）。
 * 登录方式见 `api/otp.ts` / `api/wechat.ts`；OPAQUE 登录已移除（小程序无标准 WebAssembly）。
 */

/** 登出请求凭据快照：在本地清态前读取，之后即使 storage 已清也照常回传。 */
export interface SignoutCredentials {
  accessToken: string
  refreshToken: string
}

function snapshotSignoutCredentials(): SignoutCredentials {
  return { accessToken: getAccessToken(), refreshToken: getRefreshToken() }
}

/**
 * 发 `POST /auth/signout`：只把非空快照写为显式头（RT → `x-refresh-token`，AT →
 * `Authorization: Bearer`），两者都空则不带凭据头。本函数不读 store，只认传入快照；
 * 调用方必须在 `clearAuthSession()` 之前调用 `signout()`，否则服务端无法核实原生会话。
 */
export function signoutAPI(credentials?: Partial<SignoutCredentials>) {
  const headers: Record<string, string> = {}
  if (credentials?.refreshToken) {
    headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN] = credentials.refreshToken
  }
  if (credentials?.accessToken) {
    headers[RequestHeaders.AUTHORIZATION] = `Bearer ${credentials.accessToken}`
  }

  return httpClient.post<boolean>({
    url: AuthRoutes.SIGNOUT,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  })
}

async function revokeAndClear(credentials: SignoutCredentials): Promise<void> {
  try {
    // 没有任何凭据：没有可撤销的 RT，也没有可回传的原生会话证明。此时不发请求（避免
    // 无 RT 的 signout 被 CAP 挡成 40117 / 触发无意义的 CAP 求解），只做本地清态。
    if (!credentials.refreshToken && !credentials.accessToken) return
    await signoutAPI(credentials)
  } catch {
    // 见文件注释：服务端撤 RT 失败不阻断本地登出。
  } finally {
    clearAuthSession()
  }
}

/**
 * 登出：第一个 `await` 之前同步快照 AT/RT，再 best-effort 撤服务端 RT、`finally` 清本地。
 * 调用方可以紧接着同步 `clearAuthSession()` + 回登录页；请求仍带快照 RT/AT，服务端可核实
 * 原生会话并撤销 RT。本地已清后再次调用快照为空：不再发请求，仅重复清态（幂等）。
 */
export async function signout(): Promise<void> {
  const credentials = snapshotSignoutCredentials()
  await revokeAndClear(credentials)
}
