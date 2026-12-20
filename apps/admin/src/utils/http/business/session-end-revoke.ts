import type { SessionEndInput } from '@walnut/request/types'
import { signoutAPI } from '@/api/auth'
import { rememberLoginNotice } from './error-flow-state'
import { loginNoticeFromSessionEnd, resolveSessionEndPresentation } from './error-presentation'

/**
 * F5：revoke=true 终态（40109/40121）在撤销服务端会话**之前**先记下 code-specific 原因。
 * 服务端 revokeSession 会立刻 kick socket 推 FORCE_QUIT（可能先于 HTTP 响应）；socket 的本地
 * Signout(false) 清 AT 会让 endSession 判 stale 跳过 onSessionExpired。只写登录页 once 终态
 * （经 resolveSessionEndPresentation）；裸 401 / 设备页等保持原行为。
 */
export function rememberSessionEndNoticeBeforeRevoke(
  input: Pick<SessionEndInput, 'code' | 'meta'>,
): void {
  const presentation = resolveSessionEndPresentation(input.code, input.meta)
  if (presentation.kind !== 'login') return
  rememberLoginNotice(loginNoticeFromSessionEnd(presentation.notice))
}

/**
 * 撤服务端会话（endSession revoke）：signoutAPI（cookie RT + 当前 AT，等价旧 Signout(true)）；
 * `_duplicateAuthRetried` 兼容；`endSession:'none'` 防 40102 重入等待自己；`notify:'none'`
 * best-effort。F5：先 `rememberSessionEndNoticeBeforeRevoke` 再发请求（见其注释）。
 */
export async function revokeAdminServerSession(input: SessionEndInput): Promise<void> {
  rememberSessionEndNoticeBeforeRevoke(input)
  await signoutAPI({
    _duplicateAuthRetried: true,
    _walnut: {
      policy: {
        endSession: 'none',
        notify: 'none',
      },
    },
  })
}
