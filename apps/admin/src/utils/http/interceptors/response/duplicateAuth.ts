import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 40109（同设备已有现役会话）的客户端自愈：它不是终态，典型来源是启动恢复失败 /
 * signout 失败时只清了本地、服务端 RT 仍现役，用户下次登录会一直撞 40109。
 * 顺序：best-effort signout 撤 RT（无 RT / 离线不阻断）→ 清本地回登录页 → 提示
 * 「已结束本设备旧会话，请重新登录」。并发调用单飞；每个请求另由
 * `_duplicateAuthRetried` 只自愈一次，signout 也返回 40109 时不会递归。
 */
export const DUPLICATE_AUTH_HEALED_MESSAGE = '已结束本设备旧会话，请重新登录'

export interface IDuplicateAuthHealerDeps {
  /** 调 signout API 撤当前设备 RT（可失败：无 RT / 离线 / 5xx） */
  revokeServerSession: () => Promise<void>
  /** 只清本地会话 + 回登录页（`Signout(false)`） */
  signoutLocally: () => Promise<void>
  /** 给用户的可操作提示 */
  notify: (message: string) => void
}

/** 当前请求是否该走 40109 自愈（已自愈过就不再进，防递归） */
export function shouldHealDuplicateAuth(code: number, retried: boolean): boolean {
  return code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH && !retried
}

export function createDuplicateAuthHealer(deps: IDuplicateAuthHealerDeps): () => Promise<void> {
  let inflight: Promise<void> | null = null

  return function heal(): Promise<void> {
    inflight ??= (async () => {
      try {
        await deps.revokeServerSession()
      } catch {
        // 无 RT / 离线 / 后端不可达：撤不掉也必须继续清本地，否则用户会卡在登录页。
      }

      await deps.signoutLocally()
      deps.notify(DUPLICATE_AUTH_HEALED_MESSAGE)
    })().finally(() => {
      inflight = null
    })

    return inflight
  }
}
